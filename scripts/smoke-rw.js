// CRUD + shell test through MCP (local by default, to avoid edge rate limits).
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve('.env') });

const base = process.env.BASE_URL || `http://127.0.0.1:${process.env.PORT}`;
const url = `${base}/t/${process.env.MCP_TOKEN}/mcp`;

let id = 0;
let lite = false;
const visible = new Set();
async function rpc(method, params) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
  });
  const text = await response.text();
  if (text.startsWith('event:')) {
    const line = text.split('\n').find((l) => l.startsWith('data:'));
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

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

await rpc('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'smoke-rw', version: '0' },
});

const list = await rpc('tools/list', {});
const names = list.result.tools.map((t) => t.name);
for (const name of names) visible.add(name);
lite = visible.has('baton') && !visible.has('fs_read');
let commands = new Set(names);
if (lite) {
  const capsResp = await rpc('tools/call', { name: 'baton', arguments: { command: 'capabilities', args: {} } });
  const caps = parse(capsResp.result?.content?.[0]?.text ?? '');
  commands = new Set(caps?.commands ?? []);
}
for (const tool of [
  'fs_write',
  'fs_append',
  'fs_mkdir',
  'fs_move',
  'fs_copy',
  'fs_delete',
  'fs_edit',
  'fs_restore',
  'code_search',
  'git_log',
  'git_commit',
  'capabilities',
  'shell_run',
]) {
  check(
    `${lite ? 'command available' : 'tool registered'}: ${tool}`,
    visible.has(tool) || commands.has(tool),
    `${names.join(',')} | ${[...commands].join(',')}`,
  );
}

// Remove leftovers from an interrupted earlier run.
await call('fs_delete', { path: '.mcp-test', recursive: true, confirm: true });
await call('fs_delete', { path: '.mcp-test-git', recursive: true, confirm: true });

const w1 = await call('fs_write', { path: '.mcp-test/hello.txt', content: 'halo dari smoke-rw\n' });
check('fs_write creates file', w1.ok && /created|overwritten/.test(w1.text), w1.text);
const w1Json = parse(w1.text);
check(
  'fs_write verifies and hashes',
  w1.ok && w1Json?.verified === true && /^[a-f0-9]{64}$/.test(w1Json?.sha256 ?? ''),
  w1.text,
);

const r1 = await call('fs_read', { path: '.mcp-test/hello.txt' });
check('fs_read sees content', r1.ok && r1.text.includes('halo dari smoke-rw'), r1.text);

const a1 = await call('fs_append', { path: '.mcp-test/hello.txt', content: 'baris kedua\n' });
check('fs_append works', a1.ok, a1.text);

const c1 = await call('fs_copy', { from: '.mcp-test/hello.txt', to: '.mcp-test/copy.txt' });
check('fs_copy works', c1.ok, c1.text);

const m1 = await call('fs_move', { from: '.mcp-test/copy.txt', to: '.mcp-test/moved.txt' });
check('fs_move works', m1.ok, m1.text);

const shellCommand =
  process.platform === 'win32'
    ? 'Get-Location; Get-Content .mcp-test/moved.txt; node -v'
    : 'pwd; cat .mcp-test/moved.txt; node -v';
const s1 = await call('shell_run', { command: shellCommand, cwd: '.' });
check(
  'shell_run executes',
  s1.ok && /baris kedua/.test(s1.text) && /v\d+\./.test(s1.text),
  s1.text,
);

const blocked = await call('shell_run', { command: 'shutdown /s /t 0' });
check('shell blocks shutdown', !blocked.ok && /blocked/i.test(blocked.text), blocked.text);

const noConfirm = await call('fs_delete', { path: '.mcp-test/moved.txt' });
check('fs_delete requires confirm', !noConfirm.ok, noConfirm.text);

const d1 = await call('fs_delete', { path: '.mcp-test/moved.txt', confirm: true });
check('fs_delete file', d1.ok, d1.text);

const emptyDir = await call('fs_delete', { path: '.mcp-test', confirm: true });
check('fs_delete non-empty folder needs recursive', !emptyDir.ok, emptyDir.text);

const d2 = await call('fs_delete', { path: '.mcp-test', recursive: true, confirm: true });
check('fs_delete folder recursive', d2.ok, d2.text);

const escape = await call('fs_write', { path: '../escape.txt', content: 'nope' });
check('write outside sandbox blocked', !escape.ok, escape.text);

const secret = await call('fs_write', { path: '.env', content: 'nope' });
check('.env write blocked', !secret.ok && /secret-file/i.test(secret.text), secret.text);

const rootDelete = await call('fs_delete', { path: '.', recursive: true, confirm: true });
check('sandbox root delete blocked', !rootDelete.ok, rootDelete.text);

// --- fs_edit / fs_restore ---
await call('fs_write', { path: '.mcp-test/edit.txt', content: 'alpha\nbeta\ngamma\n' });

const editDry = await call('fs_edit', {
  path: '.mcp-test/edit.txt',
  old_string: 'beta',
  new_string: 'BETA',
  dry_run: true,
});
const dryJson = parse(editDry.text);
check('fs_edit dry_run does not write', editDry.ok && dryJson?.applied === false, editDry.text);

const afterDry = await call('fs_read', { path: '.mcp-test/edit.txt' });
check('fs_edit dry_run left file unchanged', afterDry.text.includes('beta'), afterDry.text);

const edit1 = await call('fs_edit', { path: '.mcp-test/edit.txt', old_string: 'beta', new_string: 'BETA' });
const edit1Json = parse(edit1.text);
check(
  'fs_edit applies unique change and verifies',
  edit1.ok && edit1Json?.verified === true && edit1Json?.replacements === 1,
  edit1.text,
);
check('fs_edit returns backup id', Boolean(edit1Json?.backup_id), edit1.text);
check('fs_edit returns sha256', /^[a-f0-9]{64}$/.test(edit1Json?.sha256_after ?? ''), edit1.text);

const readAfterEdit = await call('fs_read', { path: '.mcp-test/edit.txt' });
check(
  'fs_edit content persisted',
  readAfterEdit.text.includes('BETA') && !readAfterEdit.text.includes('beta'),
  readAfterEdit.text,
);

await call('fs_write', { path: '.mcp-test/ambiguous.txt', content: 'TODO one\nTODO two\n' });
const ambiguous = await call('fs_edit', {
  path: '.mcp-test/ambiguous.txt',
  old_string: 'TODO',
  new_string: 'DONE',
});
check('fs_edit refuses ambiguous match', !ambiguous.ok && /matches 2/.test(ambiguous.text), ambiguous.text);

const restore = await call('fs_restore', { path: '.mcp-test/edit.txt' });
const restoreJson = parse(restore.text);
check('fs_restore reverts latest backup', restore.ok && restoreJson?.verified === true, restore.text);

const readRestored = await call('fs_read', { path: '.mcp-test/edit.txt' });
check(
  'fs_restore content is original',
  readRestored.text.includes('beta') && !readRestored.text.includes('BETA'),
  readRestored.text,
);

const statHash = await call('fs_stat', { path: '.mcp-test/edit.txt', hash: true });
const statJson = parse(statHash.text);
check('fs_stat returns sha256 when asked', /^[a-f0-9]{64}$/.test(statJson?.sha256 ?? ''), statHash.text);

await call('fs_write', { path: '.mcp-test/crlf.txt', content: 'line one\r\nline two\r\nline three\r\n' });
const crlfEdit = await call('fs_edit', {
  path: '.mcp-test/crlf.txt',
  old_string: 'line two\nline three',
  new_string: 'LINE TWO\nLINE THREE',
});
check(
  'fs_edit handles CRLF file with LF input',
  crlfEdit.ok && parse(crlfEdit.text)?.verified === true,
  crlfEdit.text,
);

// --- code_search ---
await call('fs_write', { path: '.mcp-test/code/a.js', content: 'const needleFunction = 1;\n' });
await call('fs_write', { path: '.mcp-test/code/b.ts', content: 'const needleFunction = 2;\n' });

const search = await call('code_search', { query: 'needleFunction', path: '.mcp-test/code', glob: '*.js' });
const searchJson = parse(search.text);
check('code_search finds match', search.ok && searchJson?.count === 1, search.text);
check(
  'code_search honors glob',
  (searchJson?.matches ?? []).every((match) => match.file.endsWith('.js')),
  search.text,
);

const contextSearch = await call('code_search', {
  query: 'needleFunction',
  path: '.mcp-test/code',
  glob: '*.js',
  context_lines: 1,
});
const contextJson = parse(contextSearch.text);
check(
  'code_search returns context lines',
  contextSearch.ok && (contextJson?.matches?.[0]?.context ?? []).length > 0,
  contextSearch.text,
);

const literal = await call('code_search', {
  query: 'needleFunction',
  path: '.mcp-test/code',
  fixed_strings: true,
  case_sensitive: true,
});
const literalJson = parse(literal.text);
check('code_search literal mode finds both files', literal.ok && literalJson?.count === 2, literal.text);

fs.mkdirSync(path.join(process.env.MCP_ROOT, '.mcp-test', 'secret'), { recursive: true });
fs.writeFileSync(
  path.join(process.env.MCP_ROOT, '.mcp-test', 'secret', 'credentials.json'),
  'MCP_TOKEN=should-not-be-searchable\n',
  'utf8',
);

const secretSearch = await call('code_search', {
  query: 'MCP_TOKEN=',
  path: '.mcp-test/secret',
  fixed_strings: true,
});
const secretJson = parse(secretSearch.text);
check(
  'code_search hides secret files',
  secretSearch.ok && !(secretJson?.matches ?? []).some((match) => /(^|\/)\.env$/.test(match.file)),
  secretSearch.text,
);

// --- git ---
await call('shell_run', {
  command:
    'git init .mcp-test-git; git -C .mcp-test-git config user.email smoke@example.test; git -C .mcp-test-git config user.name Smoke',
});

const emptyLog = await call('git_log', { repo: '.mcp-test-git' });
check('git_log handles empty repo', emptyLog.ok && /no commits/i.test(emptyLog.text), emptyLog.text);

await call('fs_write', { path: '.mcp-test-git/app.js', content: 'export const value = 1;\n' });
const commit = await call('git_commit', { repo: '.mcp-test-git', message: 'test: initial commit' });
const commitJson = parse(commit.text);
check(
  'git_commit creates commit',
  commit.ok && /^[a-f0-9]{7,}$/.test(commitJson?.commit ?? ''),
  commit.text,
);

const log = await call('git_log', { repo: '.mcp-test-git' });
const logJson = parse(log.text);
check(
  'git_log lists commit',
  log.ok && logJson?.count === 1 && logJson?.commits?.[0]?.subject === 'test: initial commit',
  log.text,
);

const emptyCommit = await call('git_commit', { repo: '.mcp-test-git', message: 'test: nothing' });
check('git_commit refuses empty commit', !emptyCommit.ok && /nothing to commit/i.test(emptyCommit.text), emptyCommit.text);

// --- capabilities ---
const caps = await call('capabilities', {});
const capsJson = parse(caps.text);
check(
  'capabilities lists tools',
  caps.ok &&
    Array.isArray(capsJson?.tools) &&
    (capsJson.tools.includes('fs_edit') || (capsJson.commands ?? []).includes('fs_edit')),
  caps.text,
);
check(
  'capabilities notes image display caveat',
  (capsJson?.not_supported ?? []).some((line) => /image/i.test(line)),
  caps.text,
);

// Cleanup.
await call('fs_delete', { path: '.mcp-test-git', recursive: true, confirm: true });
await call('fs_delete', { path: '.mcp-test', recursive: true, confirm: true });

console.log(`\n${fail === 0 ? 'ALL RW TESTS PASSED' : 'SOME TESTS FAILED'} (${pass} passed, ${fail} failed)`);
process.exit(fail === 0 ? 0 : 1);
