// v0.5 checks: mode presets, capabilities vs tools/list, handoff board, image results, single token.
// Starts its own server processes on test ports; it does not touch a running server.
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = path.join(root, 'test-root');
const BASE_PORT = 18870;

let pass = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${detail ? `\n       ${String(detail).slice(0, 400)}` : ''}`);
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function startServer(port, token, env) {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      MCP_TOKEN: token,
      MCP_ROOT: sandbox,
      MCP_LOG_DIR: path.join(root, 'test-logs'),
      MCP_BROWSER_HEADLESS: '1',
      MCP_ENABLE_WRITE: '',
      MCP_ENABLE_SHELL: '',
      MCP_ENABLE_BROWSER: '',
      MCP_ENABLE_SCREEN: '',
      MCP_ALLOW_OUTSIDE_ROOT: '',
      MCP_ALLOW_SECRETS: '',
      MCP_GRILL_OPEN_LOCAL: '0',
      MCP_TOOL_MODE: 'full',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, exited, output: () => output };
}

async function waitHealthy(port) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (res.ok) return await res.json();
    } catch {
      // not up yet
    }
    await sleep(250);
  }
  return null;
}

function client(port, token) {
  let id = 0;
  async function rpc(method, params = {}, extraHeaders = {}) {
    id += 1;
    const res = await fetch(`http://127.0.0.1:${port}/t/${token}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...extraHeaders,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const text = await res.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      const line = text.split('\n').find((entry) => entry.startsWith('data:'));
      if (line) body = JSON.parse(line.slice(5));
    }
    return { status: res.status, body };
  }
  async function call(name, args = {}, extraHeaders = {}) {
    const { body } = await rpc('tools/call', { name, arguments: args }, extraHeaders);
    const result = body?.result;
    const text = (result?.content ?? []).find((block) => block.type === 'text')?.text ?? body?.error?.message ?? '';
    return { ok: !!result && !result.isError, text, content: result?.content ?? [] };
  }
  return { rpc, call };
}

async function tools(api) {
  const { body } = await api.rpc('tools/list');
  return (body?.result?.tools ?? []).map((entry) => entry.name);
}

const has = (list, ...names) => names.every((name) => list.includes(name));
const lacks = (list, ...names) => names.every((name) => !list.includes(name));

const servers = [];
async function run(label, index, env, body) {
  console.log(`\n[${label}]`);
  const port = BASE_PORT + index;
  const token = crypto.randomBytes(32).toString('base64url');
  const server = startServer(port, token, env);
  servers.push(server);
  const health = await waitHealthy(port);
  check(`${label}: server starts`, !!health, server.output());
  if (!health) return;
  await body({ port, token, health, api: client(port, token), server });
  server.child.kill();
  await server.exited;
}

await fs.mkdir(sandbox, { recursive: true });

// --- restricted ---
await run('restricted', 0, { MCP_MODE: 'restricted' }, async ({ health, api }) => {
  const init = await api.rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'smoke-v05', version: '0' },
  });
  const list = await tools(api);
  check('healthz reports mode', health.mode === 'restricted', JSON.stringify(health));
  check('instructions state the mode', /Mode: restricted\./.test(init.body?.result?.instructions ?? ''));
  check('read tools present', has(list, 'ping', 'capabilities', 'fs_read', 'fs_list', 'code_search', 'git_status', 'project_open'), list.join(','));
  check('no write/shell/browser/screen tools', lacks(list, 'fs_write', 'fs_edit', 'fs_delete', 'git_commit', 'shell_run', 'browser_open', 'screen_capture', 'project_checkpoint', 'grill_ask', 'grill_result', 'grill_submit'), list.join(','));
  check('swarm tools are gone', !list.some((name) => name.startsWith('swarm_')));
  const caps = JSON.parse((await api.call('capabilities')).text);
  check('capabilities.tools equals tools/list', JSON.stringify(caps.tools) === JSON.stringify([...list].sort()), JSON.stringify(caps.tools));
  const blocked = await api.call('fs_read', { path: '../../.env' });
  check('fs_read cannot leave the sandbox', !blocked.ok, blocked.text);
  const open = await api.call('project_open', { path: '.' });
  check('project_open works read-only', open.ok, open.text);
});

// --- standard ---
await run('standard', 1, { MCP_MODE: 'standard', MCP_BACKUP_KEEP: '2' }, async ({ port, token, health, api }) => {
  await api.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke-v05', version: '0' } });
  const list = await tools(api);
  check('healthz reports mode', health.mode === 'standard', JSON.stringify(health));
  check('write, shell, browser and handoff tools present', has(list, 'fs_write', 'fs_edit', 'git_commit', 'shell_run', 'browser_open', 'browser_screenshot', 'project_checkpoint'), list.join(','));
  check('no screen_capture, no browser_screenshot_image', lacks(list, 'screen_capture', 'browser_screenshot_image'), list.join(','));
  const caps = JSON.parse((await api.call('capabilities')).text);
  check('capabilities.tools equals tools/list', JSON.stringify(caps.tools) === JSON.stringify([...list].sort()));
  check('capabilities reports image settings', caps.images?.format === 'jpeg', JSON.stringify(caps.images));

  // Handoff board in a throw-away git repository.
  const demo = path.join(sandbox, 'handoff-demo');
  await fs.rm(demo, { recursive: true, force: true });
  await fs.mkdir(demo, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: demo });
  await fs.writeFile(path.join(demo, 'app.txt'), 'hello\n');

  const first = await api.call('project_open', { path: 'handoff-demo' });
  check('project_open on a fresh project says no handoff yet', first.ok && /no handoff yet/i.test(first.text), first.text);

  const cp1 = await api.call('project_checkpoint', {
    path: 'handoff-demo',
    agent: 'claude-web',
    summary: 'set up the skeleton',
    goal: 'ship the demo',
    status: 'skeleton done',
    run: 'npm test',
    done: ['skeleton'],
    next: ['write login', 'write tests'],
    blockers: ['need API key'],
    decisions: ['use SQLite'],
    tasks: [
      { text: 'write login', status: 'doing' },
      { text: 'write tests', status: 'todo' },
    ],
  });
  check('project_checkpoint saves', cp1.ok && /checkpoint saved/.test(cp1.text), cp1.text);
  check('checkpoint reports git-exclude', /git-exclude: yes/.test(cp1.text), cp1.text);
  const handoff = await fs.readFile(path.join(demo, '.mymcp', 'HANDOFF.md'), 'utf8').catch(() => '');
  check('HANDOFF.md written', /ship the demo/.test(handoff) && /write login/.test(handoff), handoff);
  const board = await fs.readFile(path.join(demo, '.mymcp', 'board.md'), 'utf8').catch(() => '');
  check('board.md written with status marks', /\[~\] write login/.test(board) && /\[ \] write tests/.test(board), board);

  const exclude = await fs.readFile(path.join(demo, '.git', 'info', 'exclude'), 'utf8').catch(() => '');
  check('.mymcp/ is in .git/info/exclude', /^\.mymcp\/$/m.test(exclude), exclude);
  const status = execFileSync('git', ['status', '--short'], { cwd: demo, encoding: 'utf8' });
  check('git does not see .mymcp/', !/\.mymcp/.test(status) && /app\.txt/.test(status), status);
  const gitignore = await fs.stat(path.join(demo, '.gitignore')).catch(() => null);
  check('project .gitignore untouched', gitignore === null);

  await api.call('fs_write', { path: 'handoff-demo/after.txt', content: 'written after the checkpoint\n' });
  await sleep(400);
  const second = await api.call('project_open', { path: 'handoff-demo' });
  check('project_open shows goal, next steps and blockers', /ship the demo/.test(second.text) && /1\. write login/.test(second.text) && /need API key/.test(second.text), second.text);
  check('project_open shows the log and the board', /claude-web \| set up the skeleton/.test(second.text) && /\[~\] write login/.test(second.text), second.text);
  check('project_open lists activity after the checkpoint', /fs_write/.test(second.text) && /Activity since last checkpoint/.test(second.text), second.text);
  check('project_open shows git changes', /Changed \(/.test(second.text) && /after\.txt/.test(second.text), second.text);

  const cp2 = await api.call('project_checkpoint', {
    path: 'handoff-demo',
    agent: 'chatgpt',
    summary: 'login written',
    done: ['login'],
    blockers: [],
  });
  check('second checkpoint (another AI) saves', cp2.ok, cp2.text);
  const merged = await fs.readFile(path.join(demo, '.mymcp', 'HANDOFF.md'), 'utf8');
  check('lists merge: done appended, goal kept, blockers cleared', /skeleton/.test(merged) && /login/.test(merged) && /ship the demo/.test(merged) && !/need API key/.test(merged), merged);
  const log = (await fs.readFile(path.join(demo, '.mymcp', 'log.md'), 'utf8')).trim().split('\n');
  check('log.md is append-only with both agents', log.length === 2 && /claude-web/.test(log[0]) && /chatgpt/.test(log[1]), log.join(' || '));

  // --- relay safety: age reporting, optimistic `since`, and backup pruning ---------------
  const reopened = await api.call('project_open', { path: 'handoff-demo' });
  const updatedAt = (reopened.text.match(/updated_at: ([0-9TZ:.\-]+)/) ?? [])[1];
  check('project_open reports checkpoint age and author', /Checkpoint .* ago by chatgpt/.test(reopened.text), reopened.text);
  check('project_open exposes updated_at for since', !!updatedAt, reopened.text);

  const stale = await api.call('project_checkpoint', {
    path: 'handoff-demo',
    agent: 'gemini',
    summary: 'write based on an old handoff',
    since: '2020-01-01T00:00:00.000Z',
  });
  check('checkpoint refuses a stale since', !stale.ok && /handoff changed since you opened it/.test(stale.text), stale.text);

  const fresh = await api.call('project_checkpoint', {
    path: 'handoff-demo',
    agent: 'gemini',
    summary: 'relay continues from an up-to-date view',
    since: updatedAt,
  });
  check('checkpoint accepts the current since', fresh.ok && /updated_at:/.test(fresh.text), fresh.text);

  await fs.writeFile(path.join(demo, 'edit-me.txt'), 'value1\n');
  for (const [before, after] of [
    ['value1', 'value2'],
    ['value2', 'value3'],
    ['value3', 'value4'],
  ]) {
    const edited = await api.call('fs_edit', {
      path: 'handoff-demo/edit-me.txt',
      old_string: before,
      new_string: after,
    });
    if (!edited.ok) {
      check('fs_edit works for the backup pruning test', false, edited.text);
      break;
    }
  }
  const backupDirs = await fs.readdir(path.join(root, 'test-logs', 'backups'), { withFileTypes: true }).catch(() => []);
  let keptForFile = 0;
  for (const entry of backupDirs) {
    if (!entry.isDirectory()) continue;
    try {
      const meta = JSON.parse(
        await fs.readFile(path.join(root, 'test-logs', 'backups', entry.name, 'meta.json'), 'utf8'),
      );
      if (meta.path === 'handoff-demo/edit-me.txt') keptForFile += 1;
    } catch {
      // Ignore foreign folders.
    }
  }
  check('backups are pruned per file (MCP_BACKUP_KEEP=2)', keptForFile === 2, `kept=${keptForFile}`);

  const outside = await api.call('project_open', { path: '../..' });
  check('project_open respects the sandbox', !outside.ok, outside.text);
  const shot = await api.call('screen_capture', {});
  check('screen_capture is not callable in standard mode', !shot.ok);

  // --- grill: hosted form page, submit, then fetch (and wait) -----------------------------------
  check('grill tools present', has(list, 'grill_ask', 'grill_result', 'grill_submit'), list.join(','));

  const pendingCall = await api.call('grill_ask', {
    title: 'Grill test',
    wait_seconds: 0,
    questions: [
      { id: 'goal', prompt: 'Apa tujuanmu?', type: 'text', required: true },
      { id: 'mode', prompt: 'Mode mana?', type: 'choice', options: ['cepat', 'aman'], required: true },
      { id: 'tags', prompt: 'Tag?', type: 'multi', options: ['ui', 'api'] },
      { id: 'score', prompt: 'Skor?', type: 'scale', min: 1, max: 5 },
    ],
  });
  check(
    'grill_ask returns pending + form_url at once',
    pendingCall.ok && /"status":"pending"/.test(pendingCall.text) && /"form_url":/.test(pendingCall.text),
    pendingCall.text,
  );
  let pending = {};
  try {
    pending = JSON.parse(pendingCall.text);
  } catch {
    // checked below
  }
  const formToken = String(pending.form_url ?? '').split('/grill-launch/')[1] ?? '';
  check('grill session id present', /^grill_/.test(pending.session_id ?? ''), pendingCall.text);

  const page = await fetch(`http://127.0.0.1:${port}/grill/${formToken}`);
  const pageHtml = await page.text();
  check(
    'grill form page shows the questions',
    page.status === 200 && pageHtml.includes('Apa tujuanmu?') && pageHtml.includes('Mode mana?'),
    pageHtml.slice(0, 200),
  );
  check(
    'grill form is one question per screen with Enter/Lanjut',
    pageHtml.includes('id="nextBtn"') && pageHtml.includes('class="step"') && pageHtml.includes('Pertanyaan 1 dari'),
    pageHtml.slice(0, 200),
  );
  check('choice questions offer a custom Lainnya option', pageHtml.includes('__custom__') && pageHtml.includes('Lainnya') && pageHtml.includes('Tulis jawaban kamu'));
  const launch = await fetch(`http://127.0.0.1:${port}/grill-launch/${formToken}`);
  const launchHtml = await launch.text();
  check('launcher opens the form script-created so it can close back to the chat', launch.status === 200 && launchHtml.includes('window.open'), launchHtml.slice(0, 200));

  check('grill_result (wait 0) still pending before submit', (await api.call('grill_result', { session_id: pending.session_id, wait_seconds: 0 })).text.includes('"status":"pending"'));

  const badSubmit = await fetch(`http://127.0.0.1:${port}/grill/${formToken}/submit`, {
    method: 'POST',
    body: new URLSearchParams({ goal: 'x' }),
  });
  check('grill submit rejects missing required answers', badSubmit.status === 400, String(badSubmit.status));
  await badSubmit.text();

  const body = new URLSearchParams({ goal: 'ship the demo', mode: 'cepat', score: '4' });
  body.append('tags', 'ui');
  body.append('tags', 'api');
  const submit = await fetch(`http://127.0.0.1:${port}/grill/${formToken}/submit`, {
    method: 'POST',
    body,
    redirect: 'manual',
  });
  check('grill submit redirects to the done page', submit.status === 303, String(submit.status));

  const doneHtml = await (await fetch(`http://127.0.0.1:${port}/grill/${formToken}`)).text();
  check('grill form becomes a done page after submit', doneHtml.includes('Jawaban tersimpan'), doneHtml.slice(0, 200));
  check(
    'done page closes itself back to Gemini',
    doneHtml.includes('window.close') && doneHtml.includes('gemini.google.com') && !doneHtml.includes('location.replace'),
    doneHtml.slice(-300),
  );

  const fetched = await api.call('grill_result', { session_id: pending.session_id, wait_seconds: 0 });
  check(
    'grill_result returns the answers',
    fetched.ok && /"status":"answered"/.test(fetched.text) && fetched.text.includes('ship the demo') && fetched.text.includes('cepat'),
    fetched.text,
  );

  // --- MCP Apps UI: resource + tool meta, structured content, inline submit ---------------------
  const listRaw = await api.rpc('tools/list');
  const askTool = (listRaw.body?.result?.tools ?? []).find((entry) => entry.name === 'grill_ask');
  check('grill_ask advertises the MCP Apps UI resource', askTool?._meta?.ui?.resourceUri === 'ui://baton/grill-form', JSON.stringify(askTool?._meta));
  const resources = await api.rpc('resources/list');
  const uiResource = (resources.body?.result?.resources ?? []).find((entry) => entry.uri === 'ui://baton/grill-form');
  check('grill UI resource listed with mcp-app mime type', uiResource?.mimeType === 'text/html;profile=mcp-app', JSON.stringify(uiResource));
  const uiRead = await api.rpc('resources/read', { uri: 'ui://baton/grill-form' });
  const uiText = uiRead.body?.result?.contents?.[0]?.text ?? '';
  check(
    'grill UI html submits via grill_submit and nudges the chat',
    uiRead.body?.result?.contents?.[0]?.mimeType === 'text/html;profile=mcp-app' &&
      uiText.includes('grill_submit') &&
      uiText.includes('sendFollowUpMessage'),
    uiText.slice(0, 120),
  );
  const structuredCall = await api.rpc('tools/call', {
    name: 'grill_ask',
    arguments: { wait_seconds: 0, surface: 'inline', questions: [{ id: 'scq', prompt: 'Structured?', type: 'text' }] },
  });
  const structured = structuredCall.body?.result?.structuredContent;
  check(
    'grill_ask returns structuredContent with questions',
    structured?.status === 'pending' && Array.isArray(structured?.questions) && structured.questions[0]?.id === 'scq',
    JSON.stringify(structured).slice(0, 200),
  );
  const nativeCall = await api.rpc('tools/call', {
    name: 'grill_ask',
    arguments: {
      surface: 'inline',
      wait_seconds: 0,
      questions: [
        { id: 'n1', prompt: 'Pilih satu', type: 'choice', options: ['A', 'B'], required: true },
        { id: 'n2', prompt: 'Pilih banyak', type: 'multi', options: ['X', 'Y', 'Z'] },
        { id: 'n3', prompt: 'Tulis bebas', type: 'text' },
        { id: 'n4', prompt: 'Skor', type: 'scale', min: 1, max: 5 },
        { id: 'n5', prompt: 'Pilih lagi', type: 'choice', options: ['C', 'D'] },
        { id: 'n6', prompt: 'Terakhir', type: 'choice', options: ['E', 'F'] },
      ],
    },
  });
  const native = nativeCall.body?.result?.structuredContent;
  const flatNative = (native?.native_questions ?? []).flat();
  check(
    'native_questions map choice/multi and exclude text/scale',
    JSON.stringify(flatNative.map((q) => q.id)) === JSON.stringify(['n1', 'n2', 'n5', 'n6']) &&
      flatNative[0]?.type === 'single_select' &&
      flatNative[1]?.type === 'multi_select',
    JSON.stringify(native?.native_questions).slice(0, 300),
  );
  check(
    'native batches respect max 3 questions per ask_user_input_v0 call',
    Array.isArray(native?.native_questions) && native.native_questions.length === 2 && native.native_questions.every((b) => b.length >= 1 && b.length <= 3),
    JSON.stringify(native?.native_questions).slice(0, 200),
  );
  check(
    'payload instructs native rendering via ask_user_input_v0',
    String(native?.native_instruction ?? '').includes('ask_user_input_v0') && String(native?.instruction ?? '').includes('native'),
    String(native?.instruction ?? '').slice(0, 200),
  );

  // >4 options cannot use a native picker: listed in native_skipped so the model asks in text.
  const skipCall = await api.rpc('tools/call', {
    name: 'grill_ask',
    arguments: {
      surface: 'inline',
      wait_seconds: 0,
      questions: [
        { id: 'many', prompt: 'Pilih satu dari lima', type: 'choice', options: ['1', '2', '3', '4', '5'] },
        { id: 'few', prompt: 'Pilih satu dari dua', type: 'choice', options: ['a', 'b'] },
      ],
    },
  });
  const skippedPayload = skipCall.body?.result?.structuredContent;
  check(
    'questions with more than four options are listed in native_skipped',
    JSON.stringify((skippedPayload?.native_skipped ?? []).map((q) => q.id)) === JSON.stringify(['many']) &&
      JSON.stringify((skippedPayload?.native_questions ?? []).flat().map((q) => q.id)) === JSON.stringify(['few']),
    JSON.stringify({ q: skippedPayload?.native_questions, s: skippedPayload?.native_skipped }).slice(0, 300),
  );

  // The host is detected from the user agent; Claude/ChatGPT get native instructions and the
  // inline surface by default, Gemini keeps the web form.
  const hostAsk = { wait_seconds: 0, questions: [{ id: 'hq', prompt: 'Pilih', type: 'choice', options: ['a', 'b'] }] };
  const claudePayload = (await api.rpc('tools/call', { name: 'grill_ask', arguments: hostAsk }, { 'user-agent': 'Claude-User' }))
    .body?.result?.structuredContent;
  check(
    'Claude is detected and told to use ask_user_input_v0 with the inline surface',
    claudePayload?.client === 'claude' && claudePayload?.surface === 'inline' &&
      String(claudePayload?.next_action ?? '').includes('ask_user_input_v0'),
    JSON.stringify({ c: claudePayload?.client, s: claudePayload?.surface, n: claudePayload?.next_action }).slice(0, 300),
  );
  const gptPayload = (await api.rpc('tools/call', { name: 'grill_ask', arguments: hostAsk }, { 'user-agent': 'openai-mcp/1.0.0' }))
    .body?.result?.structuredContent;
  check(
    'ChatGPT is detected and told to render native components',
    gptPayload?.client === 'chatgpt' && gptPayload?.surface === 'inline' &&
      String(gptPayload?.next_action ?? '').includes('radio-group'),
    JSON.stringify({ c: gptPayload?.client, n: gptPayload?.next_action }).slice(0, 300),
  );
  const geminiPayload = (await api.rpc('tools/call', { name: 'grill_ask', arguments: hostAsk }, { 'user-agent': 'Google' }))
    .body?.result?.structuredContent;
  check(
    'Gemini is detected and told to use the web form',
    geminiPayload?.client === 'gemini' && geminiPayload?.surface === 'auto' &&
      String(geminiPayload?.next_action ?? '').includes('form_url'),
    JSON.stringify({ c: geminiPayload?.client, s: geminiPayload?.surface }).slice(0, 200),
  );

  // The form posts in the background (x-grill-ajax) so its tab can close back to the chat.
  const ajaxAsk = await api.call('grill_ask', {
    wait_seconds: 0,
    questions: [{ id: 'ajaxq', prompt: 'Ajax?', type: 'choice', options: ['ya', 'tidak'], required: true }],
  });
  const ajaxSession = JSON.parse(ajaxAsk.text);
  const ajaxToken = String(ajaxSession.form_url ?? '').split('/grill-launch/')[1] ?? '';
  const ajaxSubmit = await fetch(`http://127.0.0.1:${port}/grill/${ajaxToken}/submit`, {
    method: 'POST',
    headers: { 'x-grill-ajax': '1', accept: 'application/json' },
    body: new URLSearchParams({ ajaxq: 'ya' }),
  });
  const ajaxBody = await ajaxSubmit.json().catch(() => ({}));
  check(
    'ajax submit answers with JSON and a done-page redirect',
    ajaxSubmit.status === 200 && ajaxBody.ok === true && String(ajaxBody.redirect ?? '').includes(`/grill/${ajaxToken}`),
    JSON.stringify(ajaxBody).slice(0, 200),
  );
  const ajaxBadAsk = await api.call('grill_ask', {
    wait_seconds: 0,
    questions: [{ id: 'reqq', prompt: 'Wajib?', type: 'choice', options: ['ya', 'tidak'], required: true }],
  });
  const ajaxBadToken = String(JSON.parse(ajaxBadAsk.text).form_url ?? '').split('/grill-launch/')[1] ?? '';
  const ajaxBad = await fetch(`http://127.0.0.1:${port}/grill/${ajaxBadToken}/submit`, {
    method: 'POST',
    headers: { 'x-grill-ajax': '1', accept: 'application/json' },
    body: new URLSearchParams({}),
  });
  check(
    'ajax submit reports a rejected answer as JSON errors',
    ajaxBad.status === 400 && Array.isArray((await ajaxBad.json().catch(() => ({}))).errors),
    String(ajaxBad.status),
  );

  // Waiting path: grill_result blocks until the form is submitted, then returns the answers.
  const waitingCall = await api.call('grill_ask', {
    questions: [{ id: 'pick', prompt: 'Pilih satu', type: 'choice', options: ['a', 'b'], required: true }],
  });
  let waitingSession = {};
  try {
    waitingSession = JSON.parse(waitingCall.text);
  } catch {
    // checked below
  }
  const waitingToken = String(waitingSession.form_url ?? '').split('/grill-launch/')[1] ?? '';
  const waiting = api.call('grill_result', { session_id: waitingSession.session_id, wait_seconds: 10 });
  await sleep(400);
  await fetch(`http://127.0.0.1:${port}/grill/${waitingToken}/submit`, {
    method: 'POST',
    body: new URLSearchParams({ pick: 'b' }),
    redirect: 'manual',
  });
  const waited = await waiting;
  check('grill_result waits for the submission and returns it', waited.ok && /"status":"answered"/.test(waited.text) && waited.text.includes('"b"'), waited.text);

  // Waiting first call: grill_ask blocks until the form is submitted, then returns the answers
  // (in production the form is opened in the local browser first; in tests the session token is
  // derived from the stored session file, exactly like the server derives it).
  const askStartedAt = Date.now() - 5000;
  const askWaiting = api.call('grill_ask', {
    wait_seconds: 10,
    open_local: false,
    questions: [{ id: 'waitask', prompt: 'Setuju?', type: 'choice', options: ['ya', 'tidak'], required: true }],
  });
  let askToken = '';
  for (let attempt = 0; attempt < 25 && !askToken; attempt += 1) {
    await sleep(200);
    const files = await fs.readdir(path.join(root, 'test-logs', 'grill-sessions')).catch(() => []);
    let newest = null;
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const stored = JSON.parse(await fs.readFile(path.join(root, 'test-logs', 'grill-sessions', file), 'utf8'));
        if (
          stored.status === 'pending' &&
          stored.questions?.[0]?.id === 'waitask' &&
          Date.parse(stored.created_at ?? '') >= askStartedAt &&
          (!newest || stored.created_at > newest.created_at)
        ) {
          newest = stored;
        }
      } catch {
        // not yet written
      }
    }
    if (newest) askToken = crypto.createHmac('sha256', token).update(`grill:${newest.id}`).digest('base64url');
  }
  check('waiting grill_ask session is stored', !!askToken);
  await fetch(`http://127.0.0.1:${port}/grill/${askToken}/submit`, {
    method: 'POST',
    body: new URLSearchParams({ waitask: 'ya' }),
    redirect: 'manual',
  });
  const askWaited = await askWaiting;
  check(
    'grill_ask waits for the submission and returns it',
    askWaited.ok && /"status":"answered"/.test(askWaited.text) && askWaited.text.includes('"ya"'),
    askWaited.text,
  );

  // Inline default: returns at once (pending) instead of blocking - client tool timeouts
  // (ChatGPT/Claude) kill long waits, and the in-chat form stays usable after the return.
  const inlineFastStart = Date.now();
  const inlineFast = await api.call('grill_ask', {
    surface: 'inline',
    questions: [{ id: 'fastq', prompt: 'Cepat?', type: 'text' }],
  });
  const inlineFastMs = Date.now() - inlineFastStart;
  check(
    'inline grill_ask returns at once by default',
    inlineFast.ok && /"status":"pending"/.test(inlineFast.text) && inlineFastMs < 5000 && inlineFast.text.includes('rendered inline'),
    `${inlineFastMs}ms ${inlineFast.text}`,
  );

  // Inline surface: grill_ask waits while answers arrive through grill_submit (what the
  // MCP Apps form in Claude/ChatGPT does through its host bridge).
  const inlineStartedAt = Date.now() - 5000;
  const inlineAsk = api.call('grill_ask', {
    surface: 'inline',
    wait_seconds: 10,
    questions: [{ id: 'inlineq', prompt: 'Setuju inline?', type: 'choice', options: ['ya', 'tidak'], required: true }],
  });
  let inlineId = '';
  for (let attempt = 0; attempt < 25 && !inlineId; attempt += 1) {
    await sleep(200);
    const files = await fs.readdir(path.join(root, 'test-logs', 'grill-sessions')).catch(() => []);
    let newest = null;
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const stored = JSON.parse(await fs.readFile(path.join(root, 'test-logs', 'grill-sessions', file), 'utf8'));
        if (
          stored.status === 'pending' &&
          stored.questions?.[0]?.id === 'inlineq' &&
          Date.parse(stored.created_at ?? '') >= inlineStartedAt &&
          (!newest || stored.created_at > newest.created_at)
        ) {
          newest = stored;
        }
      } catch {
        // not yet written
      }
    }
    if (newest) inlineId = newest.id;
  }
  check('inline grill session is stored', !!inlineId);
  const inlineSubmitted = await api.call('grill_submit', { session_id: inlineId, answers: { inlineq: 'ya' } });
  check('grill_submit stores the answers', inlineSubmitted.ok && /"status":"answered"/.test(inlineSubmitted.text), inlineSubmitted.text);
  const inlineResult = await inlineAsk;
  check(
    'inline grill_ask returns answered in the same call',
    inlineResult.ok && /"status":"answered"/.test(inlineResult.text) && inlineResult.text.includes('"ya"'),
    inlineResult.text,
  );

  // Session-store only: answers live in logs/grill-sessions/, never in the project folder.
  const savedAsk = await api.call('grill_ask', {
    agent: 'gemini',
    title: 'Grill tujuan',
    wait_seconds: 0,
    open_local: false,
    questions: [{ id: 'dest', prompt: 'Tujuan?', type: 'text', required: true }],
  });
  check('grill_ask returns pending', savedAsk.ok && /"status":"pending"/.test(savedAsk.text), savedAsk.text);
  let savedPayload = {};
  try {
    savedPayload = JSON.parse(savedAsk.text);
  } catch {
    // checked below
  }
  const savedToken = String(savedPayload.form_url ?? '').split('/grill-launch/')[1] ?? '';
  await fetch(`http://127.0.0.1:${port}/grill/${savedToken}/submit`, {
    method: 'POST',
    body: new URLSearchParams({ dest: 'rapikan relay' }),
    redirect: 'manual',
  });
  const savedFetched = await api.call('grill_result', { session_id: savedPayload.session_id, wait_seconds: 0 });
  check(
    'grill_result returns the answers from the session store',
    savedFetched.ok && savedFetched.text.includes('rapikan relay'),
    savedFetched.text,
  );
  const grillFiles = await fs.readdir(path.join(demo, '.mymcp', 'grill')).catch(() => []);
  check('grill answers are not written into the project', grillFiles.length === 0, grillFiles.join(','));
  const sessionOnDisk = await fs.readFile(path.join(root, 'test-logs', 'grill-sessions', `${savedPayload.session_id}.json`), 'utf8').catch(() => '');
  check('answered session persists in the session store', sessionOnDisk.includes('rapikan relay'), sessionOnDisk.slice(0, 200));

  const latest = await api.call('grill_result', { wait_seconds: 0 });
  check('grill_result without session_id fetches the latest session', latest.ok && latest.text.includes('rapikan relay'), latest.text.slice(0, 300));

  // Custom "Lainnya" answer on a choice question.
  const customAsk = await api.call('grill_ask', {
    wait_seconds: 0,
    open_local: false,
    questions: [{ id: 'idea', prompt: 'Pilih ide', type: 'choice', options: ['A', 'B'], required: true }],
  });
  let customPayload = {};
  try {
    customPayload = JSON.parse(customAsk.text);
  } catch {
    // checked below
  }
  const customToken = String(customPayload.form_url ?? '').split('/grill-launch/')[1] ?? '';
  await fetch(`http://127.0.0.1:${port}/grill/${customToken}/submit`, {
    method: 'POST',
    body: new URLSearchParams({ idea: '__custom__', idea__custom_text: 'ide sendiri' }),
    redirect: 'manual',
  });
  const customFetched = await api.call('grill_result', { session_id: customPayload.session_id, wait_seconds: 0 });
  check('custom Lainnya answer is stored as the answer', customFetched.ok && customFetched.text.includes('ide sendiri'), customFetched.text);

  const wrongToken = await fetch(`http://127.0.0.1:${port}/grill/${'x'.repeat(43)}`);
  check('a wrong grill token gets 404', wrongToken.status === 404, String(wrongToken.status));
  await wrongToken.text();

  await fs.rm(demo, { recursive: true, force: true });
});

// --- unrestricted ---
await run('unrestricted', 2, { MCP_MODE: 'unrestricted' }, async ({ health, api }) => {
  await api.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke-v05', version: '0' } });
  const list = await tools(api);
  check('healthz reports mode', health.mode === 'unrestricted', JSON.stringify(health));
  check('screen_capture present', has(list, 'screen_capture'), list.join(','));

  const shot = await api.call('screen_capture', {});
  const image = shot.content.find((block) => block.type === 'image');
  if (!shot.ok && /display|screen|handle|Win32|Drawing/i.test(shot.text)) {
    console.log(`  skip screen_capture image checks (no desktop session): ${shot.text.slice(0, 160)}`);
  } else {
    check('screen_capture returns an image block', shot.ok && !!image, shot.text);
    if (image) {
      const bytes = Buffer.from(image.data, 'base64');
      check('image is JPEG', image.mimeType === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8, `${image.mimeType} ${bytes.subarray(0, 4).toString('hex')}`);
      check('image is small enough for web clients', bytes.length < 2.5 * 1024 * 1024, `${bytes.length} bytes`);
      const dims = /(\d+)x(\d+) from/.exec(shot.text);
      check('image is downscaled to the max width', !!dims && Number(dims[1]) <= 1568, shot.text);
      const zoom = await api.call('screen_capture', { region: { x: 0, y: 0, width: 320, height: 200 } });
      const zoomImage = zoom.content.find((block) => block.type === 'image');
      check('region capture is smaller than the full screen', !!zoomImage && Buffer.from(zoomImage.data, 'base64').length < bytes.length, zoom.text);
    }
    const png = await api.call('screen_capture', { save_path: 'v05-shot.png' });
    check('save_path must be .jpg', !png.ok, png.text);
    const saved = await api.call('screen_capture', { save_path: 'v05-shot.jpg', region: { x: 0, y: 0, width: 160, height: 100 } });
    check('save_path saves a copy', saved.ok && /saved=/.test(saved.text), saved.text);
    const again = await api.call('screen_capture', { save_path: 'v05-shot.jpg', region: { x: 0, y: 0, width: 160, height: 100 } });
    check('save_path never overwrites', !again.ok && /already exists/.test(again.text), again.text);
    await fs.rm(path.join(sandbox, 'v05-shot.jpg'), { force: true });
  }

  const outside = await api.call('fs_stat', { path: root });
  check('fs_* may leave the sandbox in unrestricted mode', outside.ok, outside.text);
});

// --- preset + override, bad mode, bad token ---
await run('standard with MCP_ENABLE_SHELL=0', 3, { MCP_MODE: 'standard', MCP_ENABLE_SHELL: '0' }, async ({ health, api }) => {
  await api.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke-v05', version: '0' } });
  const list = await tools(api);
  check('override is reported as +custom', health.mode === 'standard+custom', JSON.stringify(health));
  check('override removes shell_run only', lacks(list, 'shell_run') && has(list, 'fs_write', 'browser_open'), list.join(','));
});

await run('single token', 4, { MCP_MODE: 'restricted' }, async ({ port, token }) => {
  const wrong = await fetch(`http://127.0.0.1:${port}/t/${'x'.repeat(43)}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  check('a wrong token gets 404', wrong.status === 404, String(wrong.status));
  const header = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  check('the bearer header also works', header.status === 200, String(header.status));
});

console.log('\n[bad mode]');
const bad = startServer(BASE_PORT + 5, crypto.randomBytes(32).toString('base64url'), { MCP_MODE: 'bogus' });
const code = await Promise.race([bad.exited, sleep(8000).then(() => 'timeout')]);
check('an unknown MCP_MODE refuses to start', code === 1 && /Unknown MCP_MODE/.test(bad.output()), `${code} ${bad.output()}`);
if (code === 'timeout') bad.child.kill();

for (const server of servers) server.child.kill();
console.log(`\n${failed === 0 ? 'ALL V0.5 TESTS PASSED' : 'SOME TESTS FAILED'} (${pass} passed, ${failed} failed)`);
process.exit(failed === 0 ? 0 : 1);
