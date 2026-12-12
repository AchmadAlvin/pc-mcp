// Create worker tokens and register role-named workers with the local swarm.
// Tokens are written to .swarm-agents.local.json (gitignored) instead of stdout.
//
// Usage:
//   node scripts/setup-agents.js
//   node scripts/setup-agents.js --reset   (rotate tokens for the default workers)
//
// Default workers:
//   architect / architect / mcp
//   executor  / executor  / mcp
//   reviewer  / reviewer  / mcp
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(projectRoot, '.env') });

const port = process.env.PORT || 8787;
const base = process.env.BASE_URL || `http://127.0.0.1:${port}`;
const publicHost = (process.env.PUBLIC_HOST || '').trim();
const ownerToken = process.env.MCP_TOKEN;
if (!ownerToken) {
  console.error('.env has no MCP_TOKEN. Run scripts/setup.ps1 first.');
  process.exit(1);
}

const DEFAULT_WORKERS = [
  { agent_id: 'architect', name: 'architect', role: 'architect', provider: 'mcp' },
  { agent_id: 'executor', name: 'executor', role: 'executor', provider: 'mcp' },
  { agent_id: 'reviewer', name: 'reviewer', role: 'reviewer', provider: 'mcp' },
];

const outFile = path.join(projectRoot, '.swarm-agents.local.json');
const reset = process.argv.includes('--reset');

let sessionId = null;
let nextId = 1;

async function rpc(method, params) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  const response = await fetch(`${base}/t/${ownerToken}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  });
  const newSession = response.headers.get('mcp-session-id');
  if (newSession) sessionId = newSession;
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('text/event-stream')) {
    const line = text.split(/\r?\n/).find((row) => row.startsWith('data:'));
    if (!line) throw new Error(`Empty SSE response: ${text.slice(0, 300)}`);
    return JSON.parse(line.slice(5).trim());
  }
  return JSON.parse(text);
}

async function callTool(name, args) {
  const reply = await rpc('tools/call', { name, arguments: args });
  if (reply.result?.isError) {
    throw new Error(reply.result.content?.[0]?.text || `${name} failed`);
  }
  const text = reply.result?.content?.[0]?.text;
  return text ? JSON.parse(text) : null;
}

function loadExisting() {
  try {
    const parsed = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const init = await rpc('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'pc-mcp-setup-agents', version: '1.0.0' },
});
if (init.result?.serverInfo?.name !== 'pc-mcp') {
  throw new Error('initialize failed: the local pc-mcp server did not answer as expected');
}

const existing = loadExisting();
const saved = [];
for (const worker of DEFAULT_WORKERS) {
  const previous = existing.find((row) => row.agent_id === worker.agent_id);
  const token = !reset && previous?.token ? previous.token : crypto.randomBytes(32).toString('base64url');
  await callTool('swarm_agent_register', {
    agent_id: worker.agent_id,
    token,
    name: worker.name,
    role: worker.role,
    provider: worker.provider,
    adapter: 'mcp-worker',
    allowed_tools: ['*'],
  });
  const url = publicHost
    ? `https://${publicHost}/t/${token}/mcp`
    : `${base}/t/${token}/mcp`;
  saved.push({ ...worker, url, token, registered_at: new Date().toISOString() });

  if (previous?.token && !reset) {
    console.log(`- ${worker.agent_id}: re-registered (kept existing token)`);
  } else {
    console.log(`- ${worker.agent_id}: ${worker.role} ok`);
  }
}

fs.writeFileSync(outFile, `${JSON.stringify(saved, null, 2)}\n`, 'utf8');
console.log('');
console.log(`Saved worker tokens and URLs to: ${outFile}`);
console.log('Open that file and copy each URL into the matching web AI MCP connector.');
console.log('Do not commit or share the file. Worker tokens grant the access set in .env.');
