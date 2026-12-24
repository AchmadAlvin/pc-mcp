import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { config } from '../config.js';
import { isWindows, isMac, findExecutable } from '../platform.js';
import { requestContext } from '../safety.js';
import { json, tool } from '../result.js';

// Grill: the model composes structured questions, this server hosts a small form page for them,
// and the answers come back through grill_ask / grill_result. Because the human cannot answer
// before seeing the form URL, grill_ask opens the form in the PC's default browser itself and
// only then waits for the submission, so the model continues automatically in the same turn.
// If that wait times out it returns the form_url as a fallback and grill_result takes over.
// Sessions live in <logDir>/grill-sessions/ so they survive a watchdog restart. The form URL
// carries a per-session token derived from the owner token + session id; only its hash is stored.
const MAX_QUESTIONS = 20;
const MAX_OPTIONS = 12;
const MAX_TEXT_ANSWER = 5000;
const MAX_WAIT_SECONDS = 110; // stays below the HTTP request timeout (120s)
const QUESTION_TYPES = ['text', 'textarea', 'choice', 'multi', 'scale'];

const execFileAsync = promisify(execFile);
const sessionDir = () => path.join(config.logDir, 'grill-sessions');
const sessionFile = (id) => path.join(sessionDir(), `${id}.json`);
const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const IS_LITE = config.toolMode === 'lite';

// In lite mode grill_result is a baton command (not a visible MCP tool), so every instruction
// that tells the model to fetch answers has to name the baton call instead.
function liteGrillText(text) {
  if (!IS_LITE) return text;
  return String(text)
    .replaceAll('grill_submit(session_id, answers)', 'baton({command:"grill_submit",args:{session_id,answers}})')
    .replaceAll('via grill_submit', 'via baton({command:"grill_submit",args:{session_id,answers}})')
    .replaceAll('and grill_submit again', 'and baton({command:"grill_submit",args:{session_id,answers}}) again')
    .replaceAll('grill_result without session_id', 'baton({command:"grill_result",args:{}})')
    .replaceAll('grill_result with this session_id', 'baton({command:"grill_result",args:{session_id}})')
    .replaceAll('grill_result with wait_seconds', 'baton({command:"grill_result",args:{session_id,wait_seconds}})')
    .replaceAll('grill_result(session_id)', 'baton({command:"grill_result",args:{session_id}})');
}

function localizeGrillPayload(payload) {
  if (!IS_LITE) return payload;
  for (const key of ['instruction', 'next_action', 'native_instruction']) {
    if (typeof payload[key] === 'string') payload[key] = liteGrillText(payload[key]);
  }
  return payload;
}

// Form pages carry an opaque token, so the server must map that token back to a session id.
// Reading every session file for every page view gets slow once sessions accumulate (and the
// old 500-file cap could hide the latest session). Build the token -> id map once, then keep
// it current on save/prune. Tokens are still compared through their SHA-256 hash.
const sessionTokenIndex = new Map();
let sessionIndexReady = false;
let sessionIndexBuild = null;

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function formTokenFor(sessionId) {
  return crypto.createHmac('sha256', config.token).update(`grill:${sessionId}`).digest('base64url');
}

function tokenMatches(storedHash, candidate) {
  const a = Buffer.from(storedHash ?? '', 'utf8');
  const b = Buffer.from(hashToken(candidate ?? ''), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function saveSession(session) {
  await fsp.mkdir(sessionDir(), { recursive: true });
  const file = sessionFile(session.id);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  await fsp.writeFile(tmp, JSON.stringify(session, null, 2), 'utf8');
  await fsp.rename(tmp, file);
  if (session.token_hash && session.id) sessionTokenIndex.set(session.token_hash, session.id);
}

export async function loadSession(id) {
  if (!ID_PATTERN.test(id ?? '')) return null;
  try {
    return JSON.parse(await fsp.readFile(sessionFile(id), 'utf8'));
  } catch {
    return null;
  }
}

async function listSessions() {
  let names = [];
  try {
    names = await fsp.readdir(sessionDir());
  } catch {
    return [];
  }
  const files = names.filter((name) => name.endsWith('.json') && name.length <= 90);
  const sessions = [];
  // Read in small batches: enough parallelism to stay fast, without opening hundreds of
  // handles at once when the store has grown.
  for (let index = 0; index < files.length; index += 64) {
    const batch = await Promise.all(
      files.slice(index, index + 64).map((name) => loadSession(name.slice(0, -5))),
    );
    for (const session of batch) {
      if (session) sessions.push(session);
    }
  }
  return sessions;
}

async function ensureSessionIndex() {
  if (sessionIndexReady) return;
  if (sessionIndexBuild) return sessionIndexBuild;
  sessionIndexBuild = (async () => {
    for (const session of await listSessions()) {
      if (session?.id && session?.token_hash) sessionTokenIndex.set(session.token_hash, session.id);
    }
    sessionIndexReady = true;
  })().finally(() => {
    sessionIndexBuild = null;
  });
  return sessionIndexBuild;
}

export async function getGrillSessionByToken(token) {
  if (typeof token !== 'string' || !token) return null;
  await ensureSessionIndex();
  const tokenHash = hashToken(token);
  const id = sessionTokenIndex.get(tokenHash);
  if (!id) return null;
  const session = await loadSession(id);
  if (!session) {
    sessionTokenIndex.delete(tokenHash);
    return null;
  }
  return tokenMatches(session.token_hash, token) ? session : null;
}

export function isGrillExpired(session) {
  const expiry = Date.parse(session?.expires_at ?? '');
  return Number.isFinite(expiry) && Date.now() > expiry;
}

function allowedHost(rawHost) {
  const host = String(rawHost ?? '').trim().toLowerCase();
  if (!host || host.length > 255) return null;
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(host)) return null;
  const hostname = host.replace(/:\d+$/, '');
  const publicHost = config.publicHost.split(':')[0].toLowerCase();
  if (publicHost && hostname === publicHost) return host;
  if (hostname === 'localhost' || hostname === '127.0.0.1') return host;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.trycloudflare\.com$/.test(hostname)) return host;
  return null;
}

function formUrl(session) {
  // Point at the launcher page: it opens the actual form in a script-created tab, which is
  // what lets the done page close itself and hand focus back to the exact chat tab (opener
  // chain: chat -> launcher -> form -> back). Direct /grill/<token> links keep working too.
  const token = formTokenFor(session.id);
  if (config.publicHost) return `https://${config.publicHost}/grill-launch/${token}`;
  const ctx = requestContext.getStore();
  const host = allowedHost(ctx?.host);
  if (host) {
    const protocol = String(ctx?.protocol ?? '').toLowerCase() === 'https' ? 'https' : 'http';
    return `${protocol}://${host}/grill-launch/${token}`;
  }
  return `/grill-launch/${token}`;
}

// Open the form in the PC's default browser so the human can answer while grill_ask waits.
// This runs in the owner's interactive session (Scheduled Task at logon), so the window is visible.
async function openLocalBrowser(url) {
  if (isWindows) {
    const quoted = `'${url.replaceAll("'", "''")}'`;
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath ${quoted}`],
      { timeout: 15_000, windowsHide: true },
    );
    return;
  }

  const candidates = isMac
    ? [findExecutable('open') && { bin: findExecutable('open'), args: [url] }]
    : [
        findExecutable('xdg-open') && { bin: findExecutable('xdg-open'), args: [url] },
        findExecutable('gio') && { bin: findExecutable('gio'), args: ['open', url] },
        findExecutable('sensible-browser') && { bin: findExecutable('sensible-browser'), args: [url] },
      ];
  const opener = candidates.find(Boolean);
  if (!opener) throw new Error('No browser opener found (install xdg-utils for xdg-open).');
  await execFileAsync(opener.bin, opener.args, { timeout: 15_000 });
}

function normalizeQuestions(questions) {
  const seen = new Set();
  return questions.map((raw, index) => {
    const type = raw.type ?? 'text';
    if (!QUESTION_TYPES.includes(type)) throw new Error(`question ${index + 1}: unknown type "${type}".`);
    let id = String(raw.id ?? '').trim();
    if (!id) id = `q${index + 1}`;
    if (!ID_PATTERN.test(id)) throw new Error(`question id "${id}" may only contain letters, digits, _ and -.`);
    if (seen.has(id)) throw new Error(`duplicate question id "${id}".`);
    seen.add(id);

    const prompt = String(raw.prompt ?? '').trim();
    if (!prompt) throw new Error(`question ${id}: prompt is empty.`);
    const help = String(raw.help ?? '').trim();
    const options = [...new Set((raw.options ?? []).map((option) => String(option).trim()).filter(Boolean))];
    const question = { id, prompt, type, required: raw.required === true };
    if (help) question.help = help;
    if (type === 'choice' || type === 'multi') {
      if (options.length < 2 || options.length > MAX_OPTIONS) {
        throw new Error(`question ${id}: ${type} needs 2-${MAX_OPTIONS} options.`);
      }
      question.options = options;
    }
    if (type === 'scale') {
      const min = Number.isFinite(raw.min) ? Math.trunc(raw.min) : 1;
      const max = Number.isFinite(raw.max) ? Math.trunc(raw.max) : 5;
      if (max <= min || max - min > 20) throw new Error(`question ${id}: scale needs min < max within a range of 20.`);
      question.min = min;
      question.max = max;
    }
    return question;
  });
}

async function pruneOldSessions() {
  const cutoff = Date.now() - 7 * 24 * 3600_000;
  for (const session of await listSessions()) {
    const expiry = Date.parse(session.expires_at ?? '');
    if (Number.isFinite(expiry) && expiry < cutoff) {
      await fsp.rm(sessionFile(session.id), { force: true }).catch(() => {});
      if (session.token_hash) sessionTokenIndex.delete(session.token_hash);
    }
  }
}

async function createSession(input) {
  await pruneOldSessions();
  const id = `grill_${crypto.randomBytes(9).toString('base64url')}`;
  const now = new Date();
  const session = {
    id,
    token_hash: hashToken(formTokenFor(id)),
    title: String(input.title ?? '').trim() || 'Grill',
    context: String(input.context ?? '').trim(),
    agent: String(input.agent ?? 'ai').trim() || 'ai',
    questions: normalizeQuestions(input.questions),
    status: 'pending',
    answers: null,
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + config.grillTtlMs).toISOString(),
    answered_at: null,
  };
  await saveSession(session);
  return session;
}

async function loadLatestSession() {
  const sessions = await listSessions();
  sessions.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
  return sessions[0] ?? null;
}

// In-process wakeup for a grill_ask that is currently waiting on this session.
const waiters = new Map();
function notifyWaiters(sessionId) {
  const set = waiters.get(sessionId);
  if (!set) return;
  waiters.delete(sessionId);
  for (const resolve of set) resolve();
}

async function waitForAnswers(sessionId, timeoutMs, signal) {
  if (timeoutMs <= 0) return loadSession(sessionId);
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(poll);
      signal?.removeEventListener?.('abort', finish);
      const set = waiters.get(sessionId);
      if (set) {
        set.delete(finish);
        if (!set.size) waiters.delete(sessionId);
      }
      resolve(loadSession(sessionId));
    };
    const timer = setTimeout(finish, timeoutMs);
    const poll = setInterval(async () => {
      const session = await loadSession(sessionId);
      if (!session || session.status === 'answered' || isGrillExpired(session)) finish();
    }, 1000);
    poll.unref?.();
    if (!waiters.has(sessionId)) waiters.set(sessionId, new Set());
    waiters.get(sessionId).add(finish);
    if (signal) {
      if (signal.aborted) finish();
      else signal.addEventListener('abort', finish, { once: true });
    }
  });
}

// Which host is asking? The user agent is the only reliable hint a stateless server gets
// (Claude sends "Claude-User", ChatGPT "openai-mcp/1.0.0", Gemini "Google").
function detectHost() {
  const ua = String(requestContext.getStore()?.userAgent ?? '');
  if (/openai|chatgpt/i.test(ua)) return 'chatgpt';
  if (/claude/i.test(ua)) return 'claude';
  if (/google|gemini/i.test(ua)) return 'gemini';
  return 'unknown';
}

// Questions reshaped for host-native asking tools (Claude ask_user_input_v0 takes
// 1-3 questions with 2-4 options each; ChatGPT renders components from the same data).
// Text/textarea/scale questions are left out: the model asks those itself. Questions with
// more than four options cannot use Claude's picker, so they are listed in native_skipped.
function nativeBatches(questions) {
  const selectable = [];
  const skipped = [];
  for (const question of questions) {
    if (question.type !== 'choice' && question.type !== 'multi') continue;
    const options = [...(question.options ?? [])];
    if (options.length < 2) {
      skipped.push({ id: question.id, reason: 'fewer than 2 options' });
    } else if (options.length > 4) {
      skipped.push({ id: question.id, reason: 'more than 4 options; ask this one in text or split it' });
    } else {
      selectable.push({
        id: question.id,
        question: question.prompt,
        type: question.type === 'choice' ? 'single_select' : 'multi_select',
        options,
      });
    }
  }
  const batches = [];
  for (let i = 0; i < selectable.length; i += 3) {
    batches.push(selectable.slice(i, i + 3));
  }
  return { batches, skipped };
}

function hostInstruction(host, session) {
  if (host === 'claude') {
    return (
      'This request comes from Claude. Use ask_user_input_v0 now with the batches in native_questions ' +
      '(1-3 questions and 2-4 options per call) instead of sending the user to form_url. ' +
      'Tapped answers arrive as the next user message: forward them with grill_submit(session_id, answers) ' +
      'using the original ids, then grill_result(session_id). Only fall back to form_url if ask_user_input_v0 ' +
      'is not in your tool list.'
    );
  }
  if (host === 'chatgpt') {
    return (
      'This request comes from ChatGPT. Render the questions now with native interactive components ' +
      '(choice = radio-group, multi = checkbox, text = input, textarea = textarea, scale = slider) ' +
      'instead of sending the user to form_url. Collect the answers and forward them with ' +
      'grill_submit(session_id, answers) using the original ids, then grill_result(session_id). ' +
      'Only fall back to form_url if native rendering is unavailable.'
    );
  }
  if (host === 'gemini') {
    return (
      'This request comes from Gemini. Use the web form: give the user form_url and ask them to answer it. ' +
      'The form opens in a new tab and closes itself after submit, returning to this chat. ' +
      'When the user says they are done (for example "lanjut"), call grill_result(session_id). ' +
      `Current session: ${session.id}.`
    );
  }
  return (
    'Prefer a native interactive asking tool if your host has one; otherwise use form_url or ask in text. ' +
    `Then forward answers with grill_submit(session_id, answers) and fetch them with grill_result(session_id).`
  );
}

function resultPayload(session, { openedLocalBrowser = false, surface = 'auto' } = {}) {
  const host = detectHost();
  const payload = {
    status: session.status,
    session_id: session.id,
    client: host,
    surface,
    expires_at: session.expires_at,
    opened_local_browser: openedLocalBrowser,
    title: session.title,
    questions: session.questions,
  };
  if (session.status === 'answered') {
    payload.answered_at = session.answered_at;
    payload.answers = session.questions.map((question) => ({
      id: question.id,
      prompt: question.prompt,
      answer: session.answers?.[question.id] ?? null,
    }));
    payload.instruction =
      'Answers received from the human. Use them now and continue the task; do not ask the same questions again.';
  } else if (isGrillExpired(session)) {
    payload.status = 'expired';
    payload.instruction = 'This grill session expired before the human answered. Create a new one with grill_ask if you still need answers.';
  } else {
    const native = nativeBatches(session.questions);
    payload.form_url = formUrl(session);
    payload.native_questions = native.batches;
    payload.native_skipped = native.skipped;
    payload.native_instruction =
      'If your host offers a native interactive asking tool, render the questions with it instead of any form page: ' +
      'Claude (claude.ai/app): call ask_user_input_v0 once per batch in native_questions (max 3 questions, max 4 options per call). ' +
      'ChatGPT: render choice as radio-group, multi as checkbox, text as input, textarea as textarea, scale as slider. ' +
      'Preserve the question ids. Tapped answers arrive as the next user message, not a tool result: forward them with ' +
      'grill_submit(session_id, answers) using the original ids, then grill_result(session_id). ' +
      'Text/textarea/scale questions and every id in native_skipped are not in native_questions: ask those in text ' +
      '(or with a slider where the host supports it).';
    payload.next_action = hostInstruction(host, session);
    payload.instruction = surface === 'inline'
      ? 'The form may also be rendered inline in this chat. Prefer your host native interactive asking tool when you have one (see next_action); otherwise ask the user to answer and submit the inline form (it also nudges this chat after submitting where the host supports it). ' +
        'Then call grill_result with this session_id to fetch the answers (or grill_result without session_id for the latest session).'
      : openedLocalBrowser
        ? 'The form was opened in a browser window on the user PC, but nobody submitted within wait_seconds. ' +
          'If you actually have a native asking tool (ask_user_input_v0 / ChatGPT components), prefer it over the pop-up. ' +
          'Give form_url to the user as a fallback; when they say they are done (for example "lanjut"), call grill_result with this session_id. ' +
          'If this call was cut off on your side, grill_result without session_id fetches the latest session.'
        : 'First check for a native interactive asking tool (ask_user_input_v0 batches in native_questions, or ChatGPT native components) and prefer it; forward tapped answers via grill_submit. ' +
          'Otherwise give form_url to the user and ask them to open it, answer, and submit. ' +
          'When they say they are done (for example "lanjut"), call grill_result with this session_id. ' +
          'If they reply before submitting, call grill_result with wait_seconds to wait for their submission. ' +
          'If this call was cut off on your side, grill_result without session_id fetches the latest session.';
  }
  return localizeGrillPayload(payload);
}

async function waitAndLoad(session, waitSeconds, signal) {
  const waitMs = Math.max(0, Math.min(MAX_WAIT_SECONDS, Math.trunc(waitSeconds ?? 90))) * 1000;
  if (session.status === 'answered' || isGrillExpired(session) || waitMs === 0) return session;
  return (await waitForAnswers(session.id, waitMs, signal)) ?? session;
}

const questionSchema = z.object({
  id: z.string().max(40).optional().describe('Stable answer key, e.g. "db_choice". Assigned as q1, q2, ... when omitted.'),
  prompt: z.string().min(1).max(1000).describe('The question shown to the human.'),
  help: z.string().max(500).optional().describe('Optional short hint under the question.'),
  type: z.enum(QUESTION_TYPES).default('text').describe('text, textarea, choice (one), multi (several), scale.'),
  options: z
    .array(z.string().min(1).max(300))
    .max(MAX_OPTIONS)
    .optional()
    .describe('Required for choice/multi: the options shown to the human.'),
  required: z.boolean().default(false).describe('Must the human answer this question?'),
  min: z.number().int().min(-1000).max(1000).optional().describe('Scale minimum (default 1).'),
  max: z.number().int().min(-1000).max(1000).optional().describe('Scale maximum (default 5).'),
});

const GRILL_UI_URI = 'ui://baton/grill-form';

// Inline MCP Apps form for hosts that render UI in chat (Claude, ChatGPT). It speaks the
// ext-apps postMessage bridge (plus ChatGPT's window.openai shim when present) and submits
// answers through the host (grill_submit tool in full mode, or baton({command:"grill_submit"})
// in lite mode), which wakes the waiting grill_ask call. Clients without UI support just use
// the text result (form_url fallback).
function grillUiHtml() {
  const submitViaOpenai = IS_LITE
    ? "await window.openai.callTool('baton', { command: 'grill_submit', args: { session_id: state.session_id, answers: answers } });"
    : "await window.openai.callTool('grill_submit', { session_id: state.session_id, answers: answers });";
  const submitViaBridge = IS_LITE
    ? "await callTool('baton', { command: 'grill_submit', args: { session_id: state.session_id, answers: answers } });"
    : "await callTool('grill_submit', { session_id: state.session_id, answers: answers });";
  const clientScript = `
var state = null;
var pending = {};
var nextId = 1;
var SPARKLE = ${JSON.stringify(SPARKLE_SVG)};
var CHECK = ${JSON.stringify(CHECK_SVG)};
function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function send(msg) { window.parent.postMessage(msg, '*'); }
function resize() {
  try {
    send({ jsonrpc: '2.0', method: 'ui/notifications/resize', params: { height: Math.ceil(document.documentElement.scrollHeight || 0) } });
  } catch (e) {}
}
function callTool(name, args) {
  return new Promise(function (resolve, reject) {
    var id = nextId++;
    pending[id] = { resolve: resolve, reject: reject };
    send({ jsonrpc: '2.0', id: id, method: 'tools/call', params: { name: name, arguments: args } });
    setTimeout(function () {
      if (pending[id]) { delete pending[id]; reject(new Error('timeout')); }
    }, 20000);
  });
}
function extract(params) {
  if (!params) return null;
  if (params.session_id || params.questions) return params;
  var sc = (params.tool && params.tool.structuredContent) || params.structuredContent || (params.result && params.result.structuredContent);
  if (sc) return sc;
  var content = (params.tool && params.tool.content) || params.content || [];
  for (var i = 0; i < content.length; i++) {
    if (content[i].type === 'text') { try { return JSON.parse(content[i].text); } catch (e) {} }
  }
  return null;
}
window.addEventListener('message', function (ev) {
  var m = ev.data;
  if (!m || m.jsonrpc !== '2.0') return;
  if (m.method === 'initialize' && m.id !== undefined) {
    var proto = (m.params && m.params.protocolVersion) || '2025-11-25';
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: proto, capabilities: { tools: {} }, appInfo: { name: 'baton-grill', version: '1.0.0' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return;
  }
  if (m.method === 'ui/notifications/tool-result') {
    var sc = extract(m.params);
    if (sc) render(sc);
    return;
  }
  if (m.id !== undefined && pending[m.id]) {
    var p = pending[m.id];
    delete pending[m.id];
    if (m.error) p.reject(new Error(JSON.stringify(m.error)));
    else p.resolve(m.result);
  }
});
function fieldHtml(q) {
  var reqMark = q.required ? ' <span class="req">*</span>' : '';
  var help = q.help ? '<div class="help">' + esc(q.help) + '</div>' : '';
  var field = '';
  if (q.type === 'textarea') {
    field = '<textarea name="' + esc(q.id) + '" rows="4"></textarea>';
  } else if (q.type === 'choice' || q.type === 'multi') {
    var inputType = q.type === 'choice' ? 'radio' : 'checkbox';
    field = '<div class="opts">' + (q.options || []).map(function (option) {
      return '<label class="opt"><input type="' + inputType + '" name="' + esc(q.id) + '" value="' + esc(option) + '"><span>' + esc(option) + '</span></label>';
    }).join('') + '<label class="opt"><input type="' + inputType + '" name="' + esc(q.id) + '" value="__custom__"><span>Lainnya</span></label></div>'
      + '<input type="text" class="custom-text" name="' + esc(q.id) + '__custom_text" placeholder="Tulis jawaban kamu">';
  } else if (q.type === 'scale') {
    var marks = '';
    for (var mark = q.min || 1; mark <= (q.max || 5); mark++) {
      marks += '<label class="opt"><input type="radio" name="' + esc(q.id) + '" value="' + mark + '"><span>' + mark + '</span></label>';
    }
    field = '<div class="opts scale">' + marks + '</div>';
  } else {
    field = '<input type="text" name="' + esc(q.id) + '">';
  }
  return '<fieldset><legend>' + esc(q.prompt) + reqMark + '</legend>' + help + field + '</fieldset>';
}
function render(sc) {
  state = sc;
  var root = document.getElementById('ui-root');
  if (!sc || !sc.questions) { root.innerHTML = '<p class="muted">Menunggu pertanyaan…</p>'; return; }
  if (sc.status === 'answered') { showDone(); return; }
  var html = '<div class="head">' + SPARKLE + '<h1>' + esc(sc.title || 'Grill') + '</h1></div>';
  if (sc.context) html += '<p class="context">' + esc(sc.context) + '</p>';
  html += '<form id="gform">';
  sc.questions.forEach(function (q) { html += fieldHtml(q); });
  html += '<div class="actions"><button type="submit">Kirim jawaban</button></div></form>';
  html += '<p class="foot">Jawabanmu langsung diteruskan ke AI di chat ini.</p>';
  root.innerHTML = html;
  document.getElementById('gform').addEventListener('submit', onSubmit);
  resize();
}
function showDone() {
  document.getElementById('ui-root').innerHTML =
    '<div class="done">' + CHECK + '<h1>Jawaban tersimpan</h1><p>Jawaban ini langsung diteruskan ke AI di chat ini.</p></div>';
  resize();
}
function showError(text) {
  var old = document.getElementById('gerror');
  if (old) old.remove();
  var box = document.createElement('div');
  box.className = 'error';
  box.id = 'gerror';
  box.textContent = text;
  var form = document.getElementById('gform');
  if (form) form.parentNode.insertBefore(box, form);
  resize();
}
async function onSubmit(ev) {
  ev.preventDefault();
  if (!state || !state.session_id) return;
  var fd = new FormData(ev.target);
  var answers = {};
  var missing = [];
  state.questions.forEach(function (q) {
    var values = fd.getAll(q.id);
    if (q.type === 'multi') {
      if (values.length) answers[q.id] = values;
      else if (q.required) missing.push(q.prompt);
      if (values.includes('__custom__')) answers[q.id + '__custom_text'] = String(fd.get(q.id + '__custom_text') || '').trim();
    } else if (q.type === 'scale') {
      if (values.length && values[0] !== '') answers[q.id] = Number(values[0]);
      else if (q.required) missing.push(q.prompt);
    } else if (q.type === 'choice') {
      var picked = String(values[0] || '');
      if (picked) answers[q.id] = picked;
      else if (q.required) missing.push(q.prompt);
      if (picked === '__custom__') answers[q.id + '__custom_text'] = String(fd.get(q.id + '__custom_text') || '').trim();
    } else {
      var text = String(values[0] || '').trim();
      if (text) answers[q.id] = text;
      else if (q.required) missing.push(q.prompt);
    }
  });
  if (missing.length) { showError('Belum dijawab: ' + missing.join(', ')); return; }
  try {
    if (window.openai && typeof window.openai.callTool === 'function') {
      ${submitViaOpenai}
    } else {
      ${submitViaBridge}
    }
    showDone();
    // Nudge the conversation so the model continues without the user typing anything:
    // ChatGPT triggers a new turn from sendFollowUpMessage; other hosts accept a ui/message.
    try {
      var note = ${JSON.stringify(IS_LITE ? 'Jawaban grill sudah saya kirim. Panggil baton({command:"grill_result",args:{session_id:"' : 'Jawaban grill sudah saya kirim. Panggil grill_result(session_id="')} + state.session_id + ${JSON.stringify(IS_LITE ? '"}}) untuk mengambilnya.' : '") untuk mengambilnya.')};
      if (window.openai && typeof window.openai.sendFollowUpMessage === 'function') {
        await window.openai.sendFollowUpMessage({ role: 'user', content: [{ type: 'text', text: note }] });
      } else {
        send({ jsonrpc: '2.0', method: 'ui/message', params: { role: 'user', content: [{ type: 'text', text: note }] } });
      }
    } catch (e) {}
  } catch (e) {
    showError('Gagal mengirim jawaban. Coba lagi.');
  }
}
function tryOpenaiOutput() {
  if (state || !window.openai || !window.openai.toolOutput) return;
  var sc = extract(window.openai.toolOutput);
  if (sc) render(sc);
}
window.addEventListener('load', function () {
  tryOpenaiOutput();
  resize();
});
setInterval(tryOpenaiOutput, 700);
`;
  return [
    '<!doctype html>',
    '<html lang="id"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Grill</title><style>' + PAGE_CSS + '\nmain { padding: 20px 8px 12px; }\n.muted { color: var(--muted); }</style></head><body>',
    '<main id="ui-root"><p class="muted">Memuat form…</p></main>',
    '<script>' + clientScript + '</script>',
    '</body></html>',
  ].join('\n');
}

export function registerGrillTools(server) {
  // Inline form for MCP Apps hosts (Claude, ChatGPT). Clients without UI support ignore it
  // and use the text result / form_url fallback instead.
  server.registerResource(
    'grill-form',
    GRILL_UI_URI,
    {
      mimeType: 'text/html;profile=mcp-app',
      description: IS_LITE
        ? 'Inline grill form rendered by MCP Apps hosts. Submits answers via baton({command:"grill_submit"}).'
        : 'Inline grill form rendered by MCP Apps hosts. Submits answers via the grill_submit tool.',
      _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } },
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/html;profile=mcp-app', text: grillUiHtml() }],
    }),
  );

  server.registerTool(
    'grill_ask',
    {
      title: 'Grill the human (structured questions)',
      description:
        'Put structured clarifying questions to the human. You compose the questions[]. The result tells you next_action for the calling host (Claude, ChatGPT or Gemini are detected automatically) and carries native_questions batches plus a fallback form_url. PREFER THE HOST\'S OWN INTERACTIVE UI: Claude (claude.ai/app) -> call ask_user_input_v0 with each batch in native_questions (1-3 questions, 2-4 short options per call; ids preserved); ChatGPT -> render choice as radio-group, multi as checkbox, text as input, textarea as textarea, scale as slider. Tapped answers arrive as the next user message, so forward them with grill_submit(session_id, answers) using the original ids, then grill_result(session_id). Gemini -> the web form: give form_url (it opens in a new tab and returns to this chat after submit) and call grill_result when the user says they are done. On Claude/ChatGPT the default surface is inline: the call returns at once (status pending) and the MCP Apps form (ui://baton/grill-form) is the fallback if the host cannot render native questions; pass wait_seconds > 0 only to block for the submission. Text/textarea/scale questions are not in native_questions: ask those in text or with the host slider. Keep choice/multi questions to 2-4 options when you plan to use a native picker; larger sets go to native_skipped and are asked in text. The link expires after MCP_GRILL_TTL_MS (default 24h). If this call is cut off on your client, the session still survives server-side; then call grill_result without session_id to fetch the latest session.',
      _meta: { ui: { resourceUri: GRILL_UI_URI } },
      inputSchema: {
        title: z.string().max(120).optional().describe('Form heading, e.g. "Grill: SSO login". Default "Grill".'),
        context: z.string().max(2000).optional().describe('Optional paragraph shown above the questions.'),
        agent: z.string().max(60).default('ai').describe('Who you are, e.g. "gemini".'),
        questions: z
          .array(questionSchema)
          .min(1)
          .max(MAX_QUESTIONS)
          .describe('The questions to ask the human. Ask few, sharp questions; group choices as options.'),
        wait_seconds: z
          .number()
          .int()
          .min(0)
          .max(MAX_WAIT_SECONDS)
          .optional()
          .describe('How long to wait for the submission (default 110 for link/pop-up surfaces, 0 for inline; 0 returns at once). Max 110 to stay inside the HTTP request timeout.'),
        open_local: z
          .boolean()
          .default(true)
          .describe('Open the form in the default browser on the user PC before waiting, so the human can answer while this call blocks. Set false to only return form_url. Ignored when surface is \'inline\'.'),
        surface: z
          .enum(['auto', 'inline', 'link'])
          .optional()
          .describe("Where the form is shown. Omit it: Claude and ChatGPT default to 'inline' (MCP Apps UI inside the chat, no pop-up), Gemini defaults to 'auto' (web form + wait). 'link' forces the web form."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    tool('grill_ask', async (input, extra) => {
      const host = detectHost();
      // Claude and ChatGPT have their own interactive pickers and can render MCP Apps inline;
      // opening a browser window on the user PC there would be wrong. Gemini takes the web form.
      const surface = input.surface ?? (host === 'claude' || host === 'chatgpt' ? 'inline' : 'auto');
      const session = await createSession(input);
      let openedLocalBrowser = false;
      if (surface !== 'inline' && input.open_local !== false && config.grillOpenLocal) {
        try {
          await openLocalBrowser(formUrl(session));
          openedLocalBrowser = true;
        } catch {
          openedLocalBrowser = false;
        }
      }
      // Waiting only makes sense once the human can actually see the form: inline UI in chat,
      // the local browser opened, or the model explicitly asked to wait.
      let waitSeconds = input.wait_seconds ?? (surface === 'inline' ? 0 : 110);
      if (!openedLocalBrowser && surface !== 'inline' && input.wait_seconds === undefined) waitSeconds = 0;
      const current = await waitAndLoad(session, waitSeconds, extra?.signal);
      const payload = resultPayload(current, { openedLocalBrowser, surface });
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        structuredContent: payload,
      };
    }),
  );

  server.registerTool(
    'grill_submit',
    {
      title: 'Submit grill answers (inline UI)',
      description: IS_LITE
        ? 'Submit answers for a grill_ask session (used by the inline MCP Apps form or to forward host-native answers). session_id + answers {question_id: value}.'
        : 'Store the human answers for a grill session created by grill_ask. The inline MCP Apps form calls this through the host when the human submits in chat; it wakes the waiting grill_ask call, which then returns the answers to the model. Also call this to forward answers the user gave through your host native asking UI (e.g. tapped options from ask_user_input_v0, or ChatGPT native components), mapping them by the original question ids from grill_ask. answers maps question id to a string, string array (multi), or number (scale).',
      inputSchema: {
        session_id: z.string().min(1).max(80).describe(IS_LITE ? 'Session id from grill_ask.' : 'The session_id returned by grill_ask.'),
        answers: z.looseObject({}).describe(IS_LITE ? 'Question id -> answer value.' : 'Question id -> answer value (string, number, or string array).'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    tool('grill_submit', async (input) => {
      const session = await loadSession(input.session_id);
      if (!session) throw new Error(`unknown grill session "${input.session_id}".`);
      const result = await applyAnswersToSession(session, { answers: input.answers ?? {} });
      if (result.code === 410) return json({ status: 'expired', session_id: session.id });
      if (result.code === 400) return json({ status: 'invalid', session_id: session.id, errors: result.errors });
      return json({ status: 'answered', session_id: session.id, already: result.alreadyAnswered === true });
    }),
  );

  server.registerTool(
    'grill_result',
    {
      title: 'Fetch grill answers',
      description:
        'Fetch the answers for a grill_ask session. Call this when the human says they are done (e.g. "lanjut"). Returns status "answered" with the answers, "pending" with form_url while waiting, or "expired". session_id is optional: omit it to fetch the most recent session — use that when a grill_ask call was cut off by your client timeout and you no longer have its result. By default it waits up to wait_seconds for the human to submit the form, so if they replied before answering, their submission completes this call and you continue automatically. If the session is still pending and further questions remain, ask the next batch the same way (native tool if available) and grill_submit again.',
      inputSchema: {
        session_id: z.string().min(1).max(80).optional().describe('The session_id returned by grill_ask. Omit to fetch the latest session.'),
        wait_seconds: z
          .number()
          .int()
          .min(0)
          .max(MAX_WAIT_SECONDS)
          .default(60)
          .describe('How long to wait for the submission before returning pending. Already-answered sessions return immediately.'),
      },
      annotations: { readOnlyHint: true },
    },
    tool('grill_result', async (input, extra) => {
      const session = input.session_id ? await loadSession(input.session_id) : await loadLatestSession();
      if (!session) {
        throw new Error(
          input.session_id
            ? `unknown grill session "${input.session_id}". Call grill_ask first.`
            : 'no grill sessions yet. Call grill_ask first.',
        );
      }
      const current = await waitAndLoad(session, input.wait_seconds, extra?.signal);
      const payload = resultPayload(current);
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        structuredContent: payload,
      };
    }),
  );
}

// ---------------------------------------------------------------------------
// Hosted form page (routes are wired in server.js)
// ---------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Gemini-flavoured Material page: flat surfaces, pill composer fields, one blue accent.
// No gradients, no shadows-as-decoration, no emoji, no entrance animation.
const PAGE_CSS = `
  :root {
    --bg: #ffffff; --fg: #1f1f1f; --muted: #5f6368; --faint: #80868b;
    --surface: #f0f4f9; --line: #dadce0;
    --accent: #0b57d0; --accent-hover: #0842a0; --on-accent: #ffffff;
    --chosen: #d3e3fd; --chosen-fg: #041e49;
    --error-bg: #f9dedc; --error-fg: #410e0b;
    --ring: rgba(11, 87, 208, 0.16); --focus-bg: #ffffff;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #131314; --fg: #e3e3e3; --muted: #9aa0a6; --faint: #80868b;
      --surface: #282a2c; --line: #3c4043;
      --accent: #a8c7fa; --accent-hover: #c2d7fb; --on-accent: #062e6f;
      --chosen: #d3e3fd; --chosen-fg: #041e49;
      --error-bg: #3d2321; --error-fg: #f2b8b5;
      --ring: rgba(168, 199, 250, 0.22); --focus-bg: #1e1f20;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg);
    font-family: "Google Sans", Roboto, "Segoe UI", system-ui, -apple-system, sans-serif;
    font-size: 15px; line-height: 1.55; -webkit-font-smoothing: antialiased; }
  main { max-width: 720px; margin: 0 auto; padding: 40px 20px 64px; }
  .head { display: flex; align-items: center; gap: 12px; }
  .sparkle { flex: none; color: #4285f4; }
  h1 { font-size: 26px; line-height: 1.25; font-weight: 500; letter-spacing: -0.01em; margin: 0; }
  .context { color: var(--muted); white-space: pre-wrap; margin: 12px 0 0 36px; }
  .error { background: var(--error-bg); color: var(--error-fg); border-radius: 16px; padding: 14px 18px; margin: 24px 0 0; }
  fieldset { border: 0; margin: 30px 0 0; padding: 0; }
  legend { font-size: 16px; font-weight: 500; padding: 0; }
  .req { color: #d93025; }
  .help { color: var(--muted); font-size: 13.5px; margin-top: 4px; }
  input[type="text"], textarea {
    width: 100%; margin-top: 12px; padding: 13px 20px; color: var(--fg);
    background: var(--surface); border: 1px solid transparent; border-radius: 24px;
    font: inherit; transition: background-color 120ms ease, border-color 120ms ease;
  }
  textarea { border-radius: 20px; resize: vertical; min-height: 96px; }
  input[type="text"]::placeholder, textarea::placeholder { color: var(--faint); }
  input[type="text"]:focus, textarea:focus {
    outline: none; background: var(--focus-bg); border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--ring);
  }
  .opts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  label.opt {
    position: relative; display: inline-flex; align-items: center; justify-content: center;
    min-height: 44px; padding: 9px 18px; border-radius: 999px; cursor: pointer;
    border: 1px solid var(--line); color: var(--fg); font-size: 14.5px; line-height: 1.3;
    transition: background-color 120ms ease, border-color 120ms ease;
  }
  label.opt:hover { background: var(--surface); }
  label.opt input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
  label.opt:has(input:checked) { background: var(--chosen); border-color: transparent; color: var(--chosen-fg); font-weight: 500; }
  label.opt:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
  .opts.scale label.opt { min-width: 48px; width: 48px; height: 48px; padding: 0; border-radius: 50%; font-size: 15px; }
  .opts.scale label.opt:has(input:checked) { background: var(--accent); color: var(--on-accent); }
  .actions { display: flex; justify-content: flex-end; margin-top: 36px; }
  button {
    min-height: 48px; padding: 0 30px; border: 0; border-radius: 999px; cursor: pointer;
    background: var(--accent); color: var(--on-accent);
    font: inherit; font-size: 15px; font-weight: 500;
    transition: background-color 120ms ease;
  }
  button:hover { background: var(--accent-hover); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .foot { color: var(--faint); font-size: 13px; margin-top: 28px; padding-top: 18px; border-top: 1px solid var(--line); }
  .done { text-align: center; padding-top: 56px; }
  .done h1 { font-size: 24px; margin-top: 20px; }
  .done p { color: var(--muted); max-width: 440px; margin: 12px auto 0; line-height: 1.65; }
  .done a { color: var(--accent); font-weight: 500; text-decoration: none; }
  .done a:hover { text-decoration: underline; }
  .progress { height: 4px; background: var(--surface); border-radius: 999px; overflow: hidden; margin: 26px 0 10px; }
  .bar { height: 100%; width: 12.5%; background: var(--accent); border-radius: 999px; transition: width 220ms ease; }
  .stepcount { color: var(--muted); font-size: 13px; margin: 0; }
  .step { display: none; margin-top: 22px; }
  .step.active { display: block; }
  .step legend { font-size: 21px; line-height: 1.35; }
  .step-error { color: #d93025; font-size: 13.5px; font-weight: 500; margin-top: 10px; }
  .opts:not(.scale) { flex-direction: column; flex-wrap: nowrap; }
  .opts:not(.scale) label.opt { justify-content: flex-start; min-height: 52px; padding: 12px 18px; border-radius: 16px; font-size: 15.5px; text-align: left; }
  .custom-text { margin-top: 10px; }
  .actions { justify-content: space-between; }
  button.ghost { background: transparent; color: var(--accent); border: 1px solid var(--line); }
  button.ghost:hover { background: var(--surface); }
  button[hidden] { display: none; }
  @media (max-width: 560px) { #pnav { flex-direction: column-reverse; } }
  @media (max-width: 560px) {
    main { padding: 28px 18px 48px; }
    h1 { font-size: 23px; }
    .context { margin-left: 0; }
    .actions { justify-content: stretch; }
    button { width: 100%; }
    .opts.scale label.opt { width: 44px; min-width: 44px; height: 44px; }
  }
`.trim();

const SPARKLE_SVG =
  '<svg class="sparkle" width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2c.7 5 2.4 8.3 10 10-7.6 1.7-9.3 5-10 10-.7-5-2.4-8.3-10-10C9.6 10.3 11.3 7 12 2z"/></svg>';
const CHECK_SVG =
  '<svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#d3e3fd"/><path d="M20 33.5 28.5 42 44 24" fill="none" stroke="#0b57d0" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function pageShell(title, bodyHtml) {
  return [
    '<!doctype html>',
    '<html lang="id"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27%3E%3Cpath fill=%27%234285f4%27 d=%27M12 2c.7 5 2.4 8.3 10 10-7.6 1.7-9.3 5-10 10-.7-5-2.4-8.3-10-10C9.6 10.3 11.3 7 12 2z%27/%3E%3C/svg%3E">',
    `<title>${escapeHtml(title)}</title><style>${PAGE_CSS}</style></head><body><main>`,
    bodyHtml,
    '</main></body></html>',
  ].join('\n');
}

function checked(values, questionId, option) {
  const current = values?.[questionId];
  const list = Array.isArray(current) ? current : current == null ? [] : [current];
  return list.some((item) => String(item) === String(option)) ? ' checked' : '';
}

function questionField(question, values) {
  const required = question.required ? ' required' : '';
  const valueOf = (name) => {
    const raw = values?.[name];
    return Array.isArray(raw) ? String(raw[0] ?? '') : String(raw ?? '');
  };
  let field = '';
  if (question.type === 'textarea') {
    field = `<textarea name="${escapeHtml(question.id)}" rows="4" maxlength="${MAX_TEXT_ANSWER}"${required}>${escapeHtml(valueOf(question.id))}</textarea>`;
  } else if (question.type === 'text') {
    field = `<input type="text" name="${escapeHtml(question.id)}" maxlength="${MAX_TEXT_ANSWER}" value="${escapeHtml(valueOf(question.id))}"${required}>`;
  } else if (question.type === 'choice' || question.type === 'multi') {
    const inputType = question.type === 'choice' ? 'radio' : 'checkbox';
    const options = question.options
      .map(
        (option) =>
          `<label class="opt"><input type="${inputType}" name="${escapeHtml(question.id)}" value="${escapeHtml(option)}"${checked(values, question.id, option)}${required && question.type === 'choice' ? ' required' : ''}><span>${escapeHtml(option)}</span></label>`,
      )
      .join('\n');
    const customChecked = checked(values, question.id, '__custom__');
    const customOption = `<label class="opt"><input type="${inputType}" name="${escapeHtml(question.id)}" value="__custom__"${customChecked}><span>Lainnya</span></label>`;
    const customText = `<input type="text" class="custom-text" name="${escapeHtml(question.id)}__custom_text" placeholder="Tulis jawaban kamu" maxlength="${MAX_TEXT_ANSWER}" value="${escapeHtml(valueOf(`${question.id}__custom_text`))}"${customChecked ? '' : ' hidden'}>`;
    field = `<div class="opts">${options}\n${customOption}</div>${customText}`;
  } else if (question.type === 'scale') {
    const marks = [];
    for (let mark = question.min; mark <= question.max; mark += 1) {
      marks.push(
        `<label class="opt"><input type="radio" name="${escapeHtml(question.id)}" value="${mark}"${checked(values, question.id, mark)}><span>${mark}</span></label>`,
      );
    }
    field = `<div class="opts scale">${marks.join('\n')}</div>`;
  }
  const help = question.help ? `<div class="help">${escapeHtml(question.help)}</div>` : '';
  const mark = question.required ? ' <span class="req">*</span>' : '';
  return `<fieldset class="step" data-required="${question.required ? '1' : '0'}"><legend>${escapeHtml(question.prompt)}${mark}</legend>${help}${field}<div class="step-error" hidden></div></fieldset>`;
}

export function renderGrillFormPage(session, token, { error = null, values = {} } = {}) {
  const errorHtml = error
    ? `<div class="error"><strong>Belum bisa dikirim:</strong><br>${escapeHtml(error)}</div>`
    : '';
  const contextHtml = session.context ? `<p class="context">${escapeHtml(session.context)}</p>` : '';
  const fields = session.questions.map((question) => questionField(question, values)).join('\n');
  // One question per screen: Enter (or the Lanjut button) advances after a quick check,
  // Kembali goes back, and the last step submits. Without JS every step stays visible.
  const wizardScript = [
    '<script>(function () {',
    '  var form = document.getElementById("grill-form");',
    '  if (!form) return;',
    '  var steps = Array.prototype.slice.call(form.querySelectorAll(".step"));',
    '  var bar = document.getElementById("pbar");',
    '  var count = document.getElementById("pcount");',
    '  var prevBtn = document.getElementById("prevBtn");',
    '  var nextBtn = document.getElementById("nextBtn");',
    '  var submitBtn = document.getElementById("submitBtn");',
    '  var idx = 0;',
    '  function setError(step, msg) { var e = step.querySelector(".step-error"); if (e) { e.textContent = msg; e.hidden = !msg; } }',
    '  function stepValid(step) {',
    '    var required = step.getAttribute("data-required") === "1";',
    '    var answered = false, customPicked = false, customEmpty = false;',
    '    var radios = step.querySelectorAll("input[type=radio],input[type=checkbox]");',
    '    for (var i = 0; i < radios.length; i++) { if (radios[i].checked) { answered = true; if (radios[i].value === "__custom__") customPicked = true; } }',
    '    var texts = step.querySelectorAll("input[type=text],textarea");',
    '    for (var j = 0; j < texts.length; j++) {',
    '      var isCustom = texts[j].classList.contains("custom-text");',
    '      if (isCustom) { if (customPicked && !texts[j].value.trim()) customEmpty = true; }',
    '      else if (texts[j].value.trim()) answered = true;',
    '    }',
    '    if (customPicked && customEmpty) { setError(step, "Isi jawaban lainnya dulu ya."); return false; }',
    '    if (required && !answered) { setError(step, "Pilih atau isi dulu ya."); return false; }',
    '    setError(step, ""); return true;',
    '  }',
    '  function show() {',
    '    steps.forEach(function (s, i) { s.classList.toggle("active", i === idx); });',
    '    if (bar) bar.style.width = ((idx + 1) / steps.length * 100) + "%";',
    '    if (count) count.textContent = "Pertanyaan " + (idx + 1) + " dari " + steps.length;',
    '    if (prevBtn) prevBtn.hidden = idx === 0;',
    '    if (nextBtn) nextBtn.hidden = idx === steps.length - 1;',
    '    if (submitBtn) submitBtn.hidden = idx !== steps.length - 1;',
    '    var f = steps[idx].querySelector("input:not([type=hidden]),textarea");',
    '    if (f) f.focus();',
    '  }',
    '  function advance() {',
    '    if (!stepValid(steps[idx])) return;',
    '    if (idx < steps.length - 1) { idx++; show(); }',
    '    else if (form.requestSubmit) form.requestSubmit(); else form.submit();',
    '  }',
    '  if (nextBtn) nextBtn.addEventListener("click", advance);',
    '  if (prevBtn) prevBtn.addEventListener("click", function () { if (idx > 0) { idx--; show(); } });',
    '  form.addEventListener("keydown", function (ev) {',
    '    if (ev.key !== "Enter") return;',
    '    var t = ev.target;',
    '    if (t && t.tagName === "TEXTAREA") { if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); advance(); } return; }',
    '    ev.preventDefault(); advance();',
    '  });',
    '  form.addEventListener("change", function (ev) {',
    '    var input = ev.target;',
    '    if (!input || (input.type !== "radio" && input.type !== "checkbox")) return;',
    '    var step = input.closest ? input.closest(".step") : null;',
    '    if (!step) return;',
    '    var customRadio = step.querySelector("input[value=__custom__]");',
    '    var customText = step.querySelector(".custom-text");',
    '    if (customRadio && customText) { customText.hidden = !customRadio.checked; if (customRadio.checked) customText.focus(); }',
    '  });',
    '  // Submit without a page navigation so this tab keeps a single history entry. The done',
    '  // page can then close itself (and the Gemini chat tab is the one that becomes active),',
    '  // instead of landing on a fresh Gemini homepage.',
    '  form.addEventListener("submit", function (ev) {',
    '    if (!window.fetch || !window.URLSearchParams || !window.FormData) return;',
    '    ev.preventDefault();',
    '    for (var k = 0; k < steps.length; k++) {',
    '      if (!stepValid(steps[k])) { idx = k; show(); return; }',
    '    }',
    '    var box = document.getElementById("ajax-error");',
    '    if (box) { box.hidden = true; box.textContent = ""; }',
    '    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Mengirim..."; }',
    '    var payload = new URLSearchParams(new FormData(form)).toString();',
    '    fetch(form.action, {',
    '      method: "POST",',
    '      headers: { "content-type": "application/x-www-form-urlencoded", "accept": "application/json", "x-grill-ajax": "1" },',
    '      body: payload,',
    '      credentials: "same-origin"',
    '    }).then(function (res) {',
    '      return res.json().then(function (data) { return { ok: res.ok, data: data }; });',
    '    }).then(function (r) {',
    '      if (r.ok && r.data && r.data.ok) {',
    '        window.location.replace(r.data.redirect || form.action.replace(/\\/submit$/, ""));',
    '        return;',
    '      }',
    '      var msg = (r.data && r.data.errors && r.data.errors.join(" ")) || "Jawaban belum bisa dikirim. Coba lagi.";',
    '      if (box) { box.textContent = msg; box.hidden = false; box.scrollIntoView({ block: "nearest" }); }',
    '      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Kirim jawaban"; }',
    '    }).catch(function () {',
    '      form.dataset.ajax = "off";',
    '      form.submit();',
    '    });',
    '  });',
    '  show();',
    '})();</script>',
  ].join('\n');
  const body = [
    `<div class="head">${SPARKLE_SVG}<h1>${escapeHtml(session.title)}</h1></div>`,
    contextHtml,
    errorHtml,
    '<div class="error" id="ajax-error" hidden></div>',
    '<div class="progress" id="pbarwrap"><div class="bar" id="pbar"></div></div>',
    `<p class="stepcount" id="pcount">Pertanyaan 1 dari ${session.questions.length}</p>`,
    `<form method="post" id="grill-form" action="/grill/${escapeHtml(token)}/submit">`,
    fields,
    '<div class="actions" id="pnav"><button type="button" class="ghost" id="prevBtn" hidden>Kembali</button><button type="button" id="nextBtn">Lanjut</button><button type="submit" id="submitBtn" hidden>Kirim jawaban</button></div>',
    '</form>',
    '<noscript><style>.step{display:block !important}#pbarwrap,#pcount,#pnav{display:none !important}</style></noscript>',
    `<p class="foot">Berakhir ${escapeHtml(session.expires_at)}. Tekan Enter atau Lanjut untuk pertanyaan berikutnya.</p>`,
    wizardScript,
  ].join('\n');
  return pageShell(session.title, body);
}

export function renderGrillLaunchPage(session, token) {
  // Launcher hop: chat tab -> this page -> form tab. The form tab is script-opened by this
  // page, so on submit it can close itself and focus this page, which then focuses the chat
  // tab that opened the launcher (window.opener chain) - landing the user back on the exact
  // conversation instead of a fresh Gemini homepage.
  const launchScript = [
    '<script>(function () {',
    '  var token = ' + JSON.stringify(token) + ';',
    '  var fallback = document.getElementById("launch-fallback");',
    '  var done = document.getElementById("launch-done");',
    '  var button = document.getElementById("launch-open");',
    '  var child = null;',
    '  function watch() {',
    '    var iv = setInterval(function () {',
    '      if (!child || child.closed) {',
    '        clearInterval(iv);',
    '        try { if (window.opener && !window.opener.closed) window.opener.focus(); } catch (e) {}',
    '        if (done) done.hidden = false;',
    '        window.close();',
    '      }',
    '    }, 250);',
    '  }',
    '  function openForm() {',
    '    try { child = window.open("/grill/" + token, "_blank"); } catch (e) { child = null; }',
    '    if (!child) { if (fallback) fallback.hidden = false; return false; }',
    '    if (fallback) fallback.hidden = true;',
    '    watch();',
    '    return true;',
    '  }',
    '  if (button) button.addEventListener("click", openForm);',
    '  openForm();',
    '})();</script>',
  ].join('\n');
  const body = [
    `<div class="done">${SPARKLE_SVG}`,
    '<h1>Membuka form…</h1>',
    `<p id="launch-fallback" hidden>Popup diblokir browser. <button type="button" class="ghost" id="launch-open">Buka form</button> atau <a href="/grill/${escapeHtml(token)}">buka di tab ini</a>.</p>`,
    '<p id="launch-done" hidden>Selesai. Kamu kembali ke chat tadi.</p></div>',
    launchScript,
  ].join('\n');
  return pageShell(session.title, body);
}

export function renderGrillDonePage(session) {
  // After submitting from the Gemini link flow, bring the user back: focus the opener tab
  // (the Gemini chat that opened this one) and close this tab. Browsers only allow closing
  // script-opened tabs; when there is no opener (e.g. the pop-opened browser tab) we stay on
  // this done page instead of navigating away — opening a fresh Gemini homepage here would
  // land the user in the wrong chat while the original one is still waiting.
  const returnScript = [
    '<script>(function () {',
    '  var fallback = document.getElementById("return-fallback");',
    '  function showFallback() { if (fallback) fallback.hidden = false; }',
    '  var opener = null;',
    '  try { opener = window.opener; } catch (e) {}',
    '  if (opener && !opener.closed) {',
    '    try { opener.focus(); } catch (e) {}',
    '    setTimeout(function () { window.close(); }, 350);',
    '    setTimeout(function () { if (!window.closed) showFallback(); }, 1000);',
    '  } else {',
    '    setTimeout(function () { window.close(); showFallback(); }, 600);',
    '  }',
    '})();</script>',
  ].join('\n');
  const body = [
    `<div class="done">${CHECK_SVG}`,
    '<h1>Jawaban tersimpan</h1>',
    `<p>Terkirim ${escapeHtml(session.answered_at ?? '')}. Jawaban ini langsung diteruskan ke AI, jadi kamu bisa menutup halaman ini dan kembali ke chat.</p>`,
    '<p id="return-fallback" hidden>Jawabanmu sudah terkirim. Kembali ke tab Gemini yang tadi meminta grill ini (jangan chat baru), lalu tutup tab ini. Kalau tab aslinya hilang, <a href="https://gemini.google.com/" target="_self">buka Gemini</a> secara manual.</p></div>',
    returnScript,
  ].join('\n');
  return pageShell(session.title, body);
}

export function renderGrillExpiredPage() {
  const body =
    `<div class="done">${SPARKLE_SVG}<h1>Form sudah berakhir</h1><p>Minta AI membuat form grill baru untuk melanjutkan.</p></div>`;
  return pageShell('Form berakhir', body);
}

function validateAnswers(session, body) {
  const raw = body && typeof body === 'object' && body.answers && typeof body.answers === 'object' ? body.answers : body ?? {};
  const answers = {};
  const errors = [];
  for (const question of session.questions) {
    const value = raw[question.id];
    if (question.type === 'text' || question.type === 'textarea') {
      const text = (Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '')).trim();
      if (text.length > MAX_TEXT_ANSWER) errors.push(`"${question.prompt}" terlalu panjang (maks ${MAX_TEXT_ANSWER} karakter).`);
      else if (text) answers[question.id] = text;
      else if (question.required) errors.push(`"${question.prompt}" wajib diisi.`);
    } else if (question.type === 'choice') {
      const choice = Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '');
      const customRaw = raw[`${question.id}__custom_text`];
      const customText = (Array.isArray(customRaw) ? String(customRaw[0] ?? '') : String(customRaw ?? '')).trim();
      if (choice === '__custom__') {
        if (!customText) errors.push(`"${question.prompt}": isi jawaban lainnya dulu.`);
        else if (customText.length > MAX_TEXT_ANSWER) errors.push(`"${question.prompt}" terlalu panjang (maks ${MAX_TEXT_ANSWER} karakter).`);
        else answers[question.id] = customText;
      } else if (!choice) {
        if (question.required) errors.push(`"${question.prompt}" wajib dipilih.`);
      } else if (!question.options.includes(choice)) {
        errors.push(`"${question.prompt}": jawaban tidak ada di pilihan.`);
      } else {
        answers[question.id] = choice;
      }
    } else if (question.type === 'multi') {
      let list = [...new Set((Array.isArray(value) ? value : value == null || value === '' ? [] : [value]).map(String))];
      const customRaw = raw[`${question.id}__custom_text`];
      const customText = (Array.isArray(customRaw) ? String(customRaw[0] ?? '') : String(customRaw ?? '')).trim();
      if (list.includes('__custom__')) {
        if (!customText) errors.push(`"${question.prompt}": isi jawaban lainnya dulu.`);
        else if (customText.length > MAX_TEXT_ANSWER) errors.push(`"${question.prompt}" terlalu panjang (maks ${MAX_TEXT_ANSWER} karakter).`);
        else list = list.map((item) => (item === '__custom__' ? customText : item));
      }
      const invalid = errors.length ? 'x' : list.find((item) => item !== '__custom__' && !question.options.includes(item));
      if (!errors.length && invalid != null) errors.push(`"${question.prompt}": pilihan "${invalid}" tidak dikenal.`);
      else if (!errors.length && list.length) answers[question.id] = list;
      else if (!errors.length && question.required) errors.push(`"${question.prompt}" wajib dipilih.`);
    } else if (question.type === 'scale') {
      if (value == null || value === '') {
        if (question.required) errors.push(`"${question.prompt}" wajib dipilih.`);
      } else {
        const mark = Number(Array.isArray(value) ? value[0] : value);
        if (!Number.isInteger(mark) || mark < question.min || mark > question.max) {
          errors.push(`"${question.prompt}": pilih angka ${question.min}-${question.max}.`);
        } else {
          answers[question.id] = mark;
        }
      }
    }
  }
  return { answers, errors };
}

export async function applyAnswersToSession(session, body) {
  if (session.status === 'answered') return { code: 200, alreadyAnswered: true };
  if (isGrillExpired(session)) return { code: 410 };
  const { answers, errors } = validateAnswers(session, body);
  if (errors.length) return { code: 400, errors };
  session.status = 'answered';
  session.answers = answers;
  session.answered_at = new Date().toISOString();
  await saveSession(session);
  notifyWaiters(session.id);
  return { code: 200 };
}

export async function submitGrillAnswers(token, body) {
  const session = await getGrillSessionByToken(token);
  if (!session) return { code: 404 };
  const result = await applyAnswersToSession(session, body);
  if (result.code === 400) return { ...result, session, values: body ?? {} };
  return { ...result, session };
}
