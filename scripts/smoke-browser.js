// Browser automation smoke test through MCP (local by default).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve('.env') });

const base = process.env.BASE_URL || `http://127.0.0.1:${process.env.PORT}`;
const url = `${base}/t/${process.env.MCP_TOKEN}/mcp`;
const fixtureSource = path.join(process.cwd(), 'scripts', 'browser-fixture.html');
const fixtureDir = path.join(process.env.MCP_ROOT, '.browser-test');
const fixturePath = path.join(fixtureDir, 'fixture.html');

let id = 0;
let lite = false;
const visible = new Set();
async function rpc(method, params) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
  });
  const text = await response.text();
  if (text.startsWith('event:')) {
    const line = text.split('\n').find((item) => item.startsWith('data:'));
    return JSON.parse(line.slice(5));
  }
  return JSON.parse(text);
}

async function call(name, args) {
  const direct = !lite || visible.has(name);
  const response = await rpc('tools/call', direct ? { name, arguments: args } : { name: 'baton', arguments: { command: name, args } });
  if (response.error) return { ok: false, text: `RPC error: ${response.error.message}` };
  const text = response.result?.content?.[0]?.text ?? '';
  return { ok: !response.result?.isError, text };
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

let pass = 0;
let fail = 0;
function check(label, condition, detail = '') {
  if (condition) {
    pass += 1;
    console.log(`PASS  ${label}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${label}${detail ? ` :: ${String(detail).slice(0, 300)}` : ''}`);
  }
}

await rpc('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'smoke-browser', version: '0' },
});

const list = await rpc('tools/list', {});
const names = list.result.tools.map((tool) => tool.name);
for (const name of names) visible.add(name);
lite = visible.has('baton') && !visible.has('browser_open');
let commands = new Set(names);
if (lite) {
  const capsResp = await rpc('tools/call', { name: 'baton', arguments: { command: 'capabilities', args: {} } });
  const caps = parse(capsResp.result?.content?.[0]?.text ?? '');
  commands = new Set(caps?.commands ?? []);
}
for (const tool of [
  'browser_open',
  'browser_snapshot',
  'browser_action',
  'browser_text',
  'browser_tabs',
  'browser_screenshot',
  'browser_eval',
  'browser_close',
]) {
  check(
    `${lite ? 'command available' : 'tool registered'}: ${tool}`,
    visible.has(tool) || commands.has(tool),
    `${names.join(',')} | ${[...commands].join(',')}`,
  );
}

await call('fs_delete', { path: '.browser-test', recursive: true, confirm: true });
await call('browser_close', {});

fs.mkdirSync(fixtureDir, { recursive: true });
fs.copyFileSync(fixtureSource, fixturePath);
const fixture = pathToFileURL(fixturePath).href;

const opened = await call('browser_open', { url: fixture });
const openJson = parse(opened.text);
check('browser_open loads fixture', opened.ok && openJson?.title === 'PC MCP Browser Fixture', opened.text);
check('browser_open returns elements', (openJson?.elements ?? []).length >= 4, opened.text);

const input = (openJson?.elements ?? []).find((element) => element.tag === 'input' && /your name/i.test(element.name));
const button = (openJson?.elements ?? []).find((element) => element.tag === 'button' && /greet/i.test(element.name));
const link = (openJson?.elements ?? []).find((element) => element.tag === 'a' && /details/i.test(element.name));

check('snapshot finds name input', Boolean(input), opened.text);
check('snapshot finds greet button', Boolean(button), opened.text);
check('snapshot finds details link', Boolean(link), opened.text);

const filled = await call('browser_action', { action: 'fill', ref: input?.ref, text: 'Gemini' });
check('browser_action fills input', filled.ok, filled.text);

const clicked = await call('browser_action', { action: 'click', ref: button?.ref });
check('browser_action clicks button', clicked.ok, clicked.text);

const text = await call('browser_text', {});
check('browser_text sees dynamic result', text.ok && /Hello Gemini/.test(text.text), text.text);

const evalExpression = await call('browser_eval', { script: 'document.title' });
check('browser_eval handles expression', evalExpression.ok && /PC MCP Browser Fixture/.test(evalExpression.text), evalExpression.text);

const evalStatements = await call('browser_eval', {
  script: "const links = document.querySelectorAll('a').length; return links;",
});
check('browser_eval handles statements', evalStatements.ok && /"result":\s*"1"/.test(evalStatements.text), evalStatements.text);

const clickedLink = await call('browser_action', { action: 'click', ref: link?.ref });
const afterLink = await call('browser_text', {});
check('click reveals hidden content', clickedLink.ok && /Details opened/.test(afterLink.text), afterLink.text);

const shot = await call('browser_screenshot', { path: '.browser-test/shot.jpg' });
const shotJson = parse(shot.text);
check('browser_screenshot writes file', shot.ok && (shotJson?.bytes ?? 0) > 0, shot.text);
const stat = await call('fs_stat', { path: '.browser-test/shot.jpg' });
check('screenshot exists in sandbox', stat.ok, stat.text);

const newTab = await call('browser_tabs', { action: 'new', url: fixture });
const newJson = parse(newTab.text);
check('browser_tabs opens tab', newTab.ok && (newJson?.tabs ?? []).length >= 2, newTab.text);

const tabList = await call('browser_tabs', { action: 'list' });
const tabJson = parse(tabList.text);
check('browser_tabs lists tabs', tabList.ok && (tabJson?.tabs ?? []).length >= 2, tabList.text);

const selected = await call('browser_tabs', { action: 'select', index: 0 });
check('browser_tabs selects tab', selected.ok, selected.text);

const closedTab = await call('browser_tabs', { action: 'close', index: 1 });
check('browser_tabs closes tab', closedTab.ok, closedTab.text);

const badRef = await call('browser_action', { action: 'click', ref: 'e999' });
check('browser_action rejects stale ref', !badRef.ok && /snapshot/i.test(badRef.text), badRef.text);

const blocked = await call('browser_open', { url: 'chrome://settings' });
check('browser_open blocks chrome://', !blocked.ok && /blocked protocol/i.test(blocked.text), blocked.text);

const close = await call('browser_close', {});
check('browser_close works', close.ok, close.text);

await call('fs_delete', { path: '.browser-test', recursive: true, confirm: true });

console.log(`\n${fail === 0 ? 'ALL BROWSER TESTS PASSED' : 'SOME TESTS FAILED'} (${pass} passed, ${fail} failed)`);
process.exit(fail === 0 ? 0 : 1);
