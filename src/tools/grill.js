import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { config } from '../config.js';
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
  const sessions = [];
  for (const name of names.slice(0, 500)) {
    if (!name.endsWith('.json') || name.length > 90) continue;
    const session = await loadSession(name.slice(0, -5));
    if (session) sessions.push(session);
  }
  return sessions;
}

export async function getGrillSessionByToken(token) {
  const sessions = await listSessions();
  return sessions.find((session) => tokenMatches(session.token_hash, token)) ?? null;
}

export function isGrillExpired(session) {
  const expiry = Date.parse(session?.expires_at ?? '');
  return Number.isFinite(expiry) && Date.now() > expiry;
}

function formUrl(session) {
  const token = formTokenFor(session.id);
  if (config.publicHost) return `https://${config.publicHost}/grill/${token}`;
  const ctx = requestContext.getStore();
  if (ctx?.host) return `${ctx.protocol || 'http'}://${ctx.host}/grill/${token}`;
  return `/grill/${token}`;
}

// Open the form in the PC's default browser so the human can answer while grill_ask waits.
// This runs in the owner's interactive session (Scheduled Task at logon), so the window is visible.
async function openLocalBrowser(url) {
  const quoted = `'${url.replaceAll("'", "''")}'`;
  await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath ${quoted}`],
    { timeout: 15_000, windowsHide: true },
  );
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

function resultPayload(session, { openedLocalBrowser = false } = {}) {
  const payload = {
    status: session.status,
    session_id: session.id,
    expires_at: session.expires_at,
    opened_local_browser: openedLocalBrowser,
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
    payload.form_url = formUrl(session);
    payload.instruction = openedLocalBrowser
      ? 'The form was opened in a browser window on the user PC, but nobody submitted within wait_seconds. ' +
        'Give form_url to the user as a fallback; when they say they are done (for example "lanjut"), call grill_result with this session_id.'
      : 'Give form_url to the user and ask them to open it, answer, and submit. ' +
        'When they say they are done (for example "lanjut"), call grill_result with this session_id. ' +
        'If they reply before submitting, call grill_result with wait_seconds to wait for their submission.';
  }
  return payload;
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
  min: z.number().int().optional().describe('Scale minimum (default 1).'),
  max: z.number().int().optional().describe('Scale maximum (default 5).'),
});

export function registerGrillTools(server) {
  server.registerTool(
    'grill_ask',
    {
      title: 'Grill the human (structured questions)',
      description:
        'Put structured clarifying questions to the human through a hosted form page, for clients that cannot show interactive questions natively. You compose the questions[]. By default this opens the form in a browser window on the user PC and then WAITS (wait_seconds, default 100) for the human to submit; their answers are returned directly so you continue in the same turn and the user never has to say anything. If nobody answers in time it returns status "pending" plus form_url: give the link to the user, and call grill_result(session_id) when they say they are done. Pass open_local=false to skip the browser window, or wait_seconds=0 to return the link immediately. The form link expires after MCP_GRILL_TTL_MS (default 24h).',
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
          .describe('How long to wait for the submission (default 100 when the local browser opens; 0 returns the link at once). Max 110 to stay inside the HTTP request timeout.'),
        open_local: z
          .boolean()
          .default(true)
          .describe('Open the form in the default browser on the user PC before waiting, so the human can answer while this call blocks. Set false to only return form_url.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    tool('grill_ask', async (input, extra) => {
      const session = await createSession(input);
      let openedLocalBrowser = false;
      if (input.open_local !== false && config.grillOpenLocal) {
        try {
          await openLocalBrowser(formUrl(session));
          openedLocalBrowser = true;
        } catch {
          openedLocalBrowser = false;
        }
      }
      // Waiting only makes sense once the human can actually see the form: either the local
      // browser opened, or the model explicitly asked to wait (e.g. it already showed the link).
      let waitSeconds = input.wait_seconds ?? 100;
      if (!openedLocalBrowser && input.wait_seconds === undefined) waitSeconds = 0;
      const current = await waitAndLoad(session, waitSeconds, extra?.signal);
      return json(resultPayload(current, { openedLocalBrowser }));
    }),
  );

  server.registerTool(
    'grill_result',
    {
      title: 'Fetch grill answers',
      description:
        'Fetch the answers for a grill_ask session. Call this when the human says they are done (e.g. "lanjut"). Returns status "answered" with the answers, "pending" with form_url while waiting, or "expired". By default it waits up to wait_seconds for the human to submit the form, so if they replied before answering, their submission completes this call and you continue automatically.',
      inputSchema: {
        session_id: z.string().min(1).max(80).describe('The session_id returned by grill_ask.'),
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
      const session = await loadSession(input.session_id);
      if (!session) throw new Error(`unknown grill session "${input.session_id}". Call grill_ask first.`);
      const current = await waitAndLoad(session, input.wait_seconds, extra?.signal);
      return json(resultPayload(current));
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

const PAGE_CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #101418; color: #e8edf2; }
  main { max-width: 720px; margin: 0 auto; padding: 24px 16px 48px; }
  h1 { font-size: 1.35rem; margin: 8px 0 4px; }
  .context { color: #b7c2cf; white-space: pre-wrap; }
  .error { background: #4a1620; border: 1px solid #8a2f43; border-radius: 10px; padding: 12px 14px; margin: 16px 0; }
  fieldset { border: 1px solid #2b3644; border-radius: 12px; margin: 16px 0; padding: 14px 16px; background: #161d26; }
  legend { font-weight: 600; padding: 0 6px; }
  .help { color: #93a3b5; font-size: 0.9rem; margin-top: 4px; }
  input[type="text"], textarea { width: 100%; margin-top: 10px; padding: 10px 12px; border-radius: 8px; border: 1px solid #3a4759; background: #0d1218; color: #e8edf2; font: inherit; }
  label.opt { display: flex; gap: 8px; align-items: flex-start; padding: 7px 8px; border-radius: 8px; cursor: pointer; }
  label.opt:hover { background: #1e2937; }
  label.opt input { margin-top: 3px; }
  button { width: 100%; margin-top: 20px; padding: 13px; border: 0; border-radius: 10px; background: #2f7d4f; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
  button:hover { background: #35975f; }
  .done { text-align: center; padding-top: 48px; }
  .done .ok { font-size: 2.4rem; }
  .muted { color: #93a3b5; }
`.trim();

function pageShell(title, bodyHtml) {
  return [
    '<!doctype html>',
    '<html lang="id"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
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
    field = question.options
      .map(
        (option) =>
          `<label class="opt"><input type="${inputType}" name="${escapeHtml(question.id)}" value="${escapeHtml(option)}"${checked(values, question.id, option)}${required && question.type === 'choice' ? ' required' : ''}><span>${escapeHtml(option)}</span></label>`,
      )
      .join('\n');
  } else if (question.type === 'scale') {
    const marks = [];
    for (let mark = question.min; mark <= question.max; mark += 1) {
      marks.push(
        `<label class="opt"><input type="radio" name="${escapeHtml(question.id)}" value="${mark}"${checked(values, question.id, mark)}><span>${mark}</span></label>`,
      );
    }
    field = marks.join('\n');
  }
  const help = question.help ? `<div class="help">${escapeHtml(question.help)}</div>` : '';
  const mark = question.required ? ' *' : '';
  return `<fieldset><legend>${escapeHtml(question.prompt)}${mark}</legend>${help}${field}</fieldset>`;
}

export function renderGrillFormPage(session, token, { error = null, values = {} } = {}) {
  const errorHtml = error
    ? `<div class="error"><strong>Belum bisa dikirim:</strong><br>${escapeHtml(error)}</div>`
    : '';
  const contextHtml = session.context ? `<p class="context">${escapeHtml(session.context)}</p>` : '';
  const fields = session.questions.map((question) => questionField(question, values)).join('\n');
  const body = [
    `<h1>${escapeHtml(session.title)}</h1>`,
    contextHtml,
    errorHtml,
    `<form method="post" action="/grill/${escapeHtml(token)}/submit">`,
    fields,
    '<button type="submit">Kirim jawaban</button>',
    '</form>',
    `<p class="muted">Link ini berakhir ${escapeHtml(session.expires_at)}. Setelah mengirim, kembali ke chat AI dan bilang lanjut.</p>`,
  ].join('\n');
  return pageShell(session.title, body);
}

export function renderGrillDonePage(session) {
  const body = [
    '<div class="done"><div class="ok">✅</div>',
    '<h1>Jawaban tersimpan</h1>',
    `<p class="muted">Terkirim ${escapeHtml(session.answered_at ?? '')}. Kembali ke chat AI dan bilang <strong>lanjut</strong> — AI akan mengambil jawaban ini dari Baton.</p></div>`,
  ].join('\n');
  return pageShell(session.title, body);
}

export function renderGrillExpiredPage() {
  const body =
    '<div class="done"><h1>Form sudah berakhir</h1><p class="muted">Minta AI membuat form grill baru untuk melanjutkan.</p></div>';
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
      if (!choice) {
        if (question.required) errors.push(`"${question.prompt}" wajib dipilih.`);
      } else if (!question.options.includes(choice)) {
        errors.push(`"${question.prompt}": jawaban tidak ada di pilihan.`);
      } else {
        answers[question.id] = choice;
      }
    } else if (question.type === 'multi') {
      const list = [...new Set((Array.isArray(value) ? value : value == null || value === '' ? [] : [value]).map(String))];
      const invalid = list.find((item) => !question.options.includes(item));
      if (invalid != null) errors.push(`"${question.prompt}": pilihan "${invalid}" tidak dikenal.`);
      else if (list.length) answers[question.id] = list;
      else if (question.required) errors.push(`"${question.prompt}" wajib dipilih.`);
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

export async function submitGrillAnswers(token, body) {
  const session = await getGrillSessionByToken(token);
  if (!session) return { code: 404 };
  if (session.status === 'answered') return { code: 200, session, alreadyAnswered: true };
  if (isGrillExpired(session)) return { code: 410, session };
  const { answers, errors } = validateAnswers(session, body);
  if (errors.length) return { code: 400, session, errors, values: body ?? {} };
  session.status = 'answered';
  session.answers = answers;
  session.answered_at = new Date().toISOString();
  await saveSession(session);
  notifyWaiters(session.id);
  return { code: 200, session };
}
