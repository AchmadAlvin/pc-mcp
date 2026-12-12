import crypto from 'node:crypto';
import fs from 'node:fs';

function readPublicHost() {
  try {
    const env = fs.readFileSync('.env', 'utf8');
    const line = env.split(/\r?\n/).find((row) => row.startsWith('PUBLIC_HOST='));
    if (line) return line.slice('PUBLIC_HOST='.length).trim().replace(/^["']|["']$/g, '');
  } catch {
    // .env is optional here; fall back to the placeholder below.
  }
  return '';
}

const agentId = process.argv[2] || 'worker-1';
const publicHost = readPublicHost();
if (!/^[a-zA-Z0-9._-]{2,64}$/.test(agentId)) {
  console.error('Usage: node scripts/new-agent-token.js <agent-id>');
  process.exit(1);
}

const token = crypto.randomBytes(32).toString('base64url');

console.log(`agent_id: ${agentId}`);
console.log(`token: ${token}`);
console.log('');
console.log('Register it from the owner/coordinator session with swarm_agent_register:');
console.log(
  JSON.stringify(
    {
      agent_id: agentId,
      token,
      name: agentId,
      role: 'worker',
      provider: 'manual',
      adapter: 'mcp-worker',
      allowed_tools: ['fs_read', 'code_search', 'git_status', 'git_diff', 'swarm_task_claim', 'swarm_task_complete', 'swarm_task_fail', 'swarm_task_message'],
    },
    null,
    2,
  ),
);
console.log('');
console.log(
  publicHost
    ? `Worker MCP URL: https://${publicHost}/t/${token}/mcp`
    : `Worker MCP URL: <public-url>/t/${token}/mcp  (set PUBLIC_HOST in .env to print the full URL)`,
);
console.log('Treat this token like a password.');
