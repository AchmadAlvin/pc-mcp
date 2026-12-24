import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(projectRoot, '.env') });

const base = process.env.BASE_URL || `http://127.0.0.1:${process.env.PORT || 8787}`;
const url = `${base}/t/${process.env.MCP_TOKEN}/mcp`;

async function rpc(body, sessionId) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['mcp-session-id'] = sessionId;

  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await response.text();
  const contentType = response.headers.get('content-type') || '';

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${text.slice(0, 500)}`);
  }

  if (contentType.includes('text/event-stream')) {
    const line = text
      .split(/\r?\n/)
      .find((candidate) => candidate.startsWith('data:'));
    if (!line) throw new Error(`Empty SSE response: ${text.slice(0, 300)}`);
    return JSON.parse(line.slice(5).trim());
  }

  return JSON.parse(text);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const init = await rpc({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'pc-mcp-smoke-test', version: '0.1.0' },
  },
});

const expectedName = (process.env.MCP_NAME || 'Baton').trim() || 'Baton';
assert(init.result?.serverInfo?.name === expectedName, 'initialize failed');
console.log('initialize ok:', JSON.stringify(init.result.serverInfo));

const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
const names = list.result.tools.map((tool) => tool.name).sort();
console.log('tools:', names.join(', '));
const lite = names.includes('baton') && !names.includes('fs_read');
if (lite) {
  assert(names.includes('grill_ask') || names.length === 1, 'unexpected lite tool surface');
  const capsResp = await rpc({
    jsonrpc: '2.0',
    id: 20,
    method: 'tools/call',
    params: { name: 'baton', arguments: { command: 'capabilities', args: {} } },
  });
  const caps = JSON.parse(capsResp.result.content[0].text);
  assert(caps.commands?.includes('ping'), 'ping command missing');
  assert(caps.commands?.includes('fs_read'), 'fs_read command missing');
  console.log('tool mode:', caps.tool_mode);
} else {
  assert(names.includes('ping'), 'ping tool missing');
  assert(names.includes('fs_read'), 'fs_read tool missing');
}

let nextId = 3;
async function callTool(name, args) {
  const params = lite
    ? { name: 'baton', arguments: { command: name, args } }
    : { name, arguments: args };
  return rpc({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params });
}

const ping = await callTool('ping', {});
console.log('ping:', ping.result.content[0].text);

const listing = await callTool('fs_list', { path: '.' });
console.log('fs_list:', listing.result.content[0].text);

fs.writeFileSync(path.join(process.env.MCP_ROOT, 'smoke-test.txt'), 'hello from smoke test\nsecond line\n', 'utf8');

const read = await callTool('fs_read', { path: 'smoke-test.txt' });
console.log('fs_read:', read.result.content[0].text);

const search = await callTool('fs_search', { pattern: 'smoke test' });
console.log('fs_search:', search.result.content[0].text);

const escaped = await callTool('fs_read', { path: '../.env' });
assert(escaped.result.isError === true, 'path escape was not blocked');
console.log('escape blocked:', escaped.result.content[0].text);

const secret = await callTool('fs_read', { path: '.env' });
assert(secret.result.isError === true, 'secret policy did not block .env');
console.log('secret policy blocked .env');

console.log('\nALL SMOKE TESTS PASSED');
