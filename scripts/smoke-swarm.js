import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(projectRoot, '.env') });

const base = process.env.BASE_URL || `http://127.0.0.1:${process.env.PORT || 8787}`;

function urlFor(token) {
  return `${base}/t/${token}/mcp`;
}

async function rpc(token, body) {
  const response = await fetch(urlFor(token), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 800)}`);
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('text/event-stream')) {
    const line = text.split(/\r?\n/).find((candidate) => candidate.startsWith('data:'));
    if (!line) throw new Error(`Empty SSE response: ${text.slice(0, 300)}`);
    return JSON.parse(line.slice(5).trim());
  }
  return JSON.parse(text);
}

async function initialize(token, name) {
  return rpc(token, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name, version: '0.1.0' },
    },
  });
}

async function call(token, name, args, id = 2) {
  const response = await rpc(token, {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args ?? {} },
  });
  if (response.result?.isError) throw new Error(`${name} failed: ${response.result.content?.[0]?.text}`);
  return response.result;
}

function parse(result) {
  try {
    return JSON.parse(result.content[0].text);
  } catch {
    return result.content[0].text;
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const ownerToken = process.env.MCP_TOKEN;
if (!ownerToken) throw new Error('MCP_TOKEN is missing in .env');
if (process.env.MCP_ENABLE_SWARM !== '1') throw new Error('Set MCP_ENABLE_SWARM=1 before running this test.');

const workerToken = `test-worker-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
const agentId = `test-worker-${Date.now()}`;

await initialize(ownerToken, 'pc-mcp-swarm-owner-test');
const ownerTools = await rpc(ownerToken, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
const ownerNames = ownerTools.result.tools.map((tool) => tool.name);
assert(ownerNames.includes('swarm_job_create'), 'owner is missing swarm_job_create');
assert(ownerNames.includes('swarm_agent_register'), 'owner is missing swarm_agent_register');
console.log('owner tools ok');

await call(ownerToken, 'swarm_agent_register', {
  agent_id: agentId,
  token: workerToken,
  name: 'Smoke Worker',
  role: 'worker',
  provider: 'test',
});
console.log('agent registered');

const job = parse(
  await call(
    ownerToken,
    'swarm_job_create',
    {
      goal: 'smoke test swarm',
      job_id: `job_smoke_${Date.now()}`,
      tasks: [{ task_id: `task_smoke_${Date.now()}`, role: 'worker', goal: 'produce one verified result' }],
      max_concurrency: 1,
      mode: 'read-only',
    },
    3,
  ),
);
assert(job.status === 'queued', 'job not queued');
console.log('job created:', job.job_id);

await initialize(workerToken, 'pc-mcp-swarm-worker-test');
const workerTools = await rpc(workerToken, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
const workerNames = workerTools.result.tools.map((tool) => tool.name);
assert(workerNames.includes('swarm_task_claim'), 'worker is missing swarm_task_claim');
assert(!workerNames.includes('swarm_job_create'), 'worker must not see swarm_job_create');
assert(!workerNames.includes('swarm_task_manual_complete'), 'worker must not see owner manual completion');
assert(!workerNames.includes('shell_run'), 'worker must not see shell_run');
console.log('worker tool filtering ok');

const claimed = parse(await call(workerToken, 'swarm_task_claim', {}, 3));
assert(claimed.status === 'running', 'task was not claimed');
assert(claimed.assigned_agent_id === agentId, 'task assigned to the wrong agent');
console.log('task claimed:', claimed.task_id);

const completed = parse(
  await call(
    workerToken,
    'swarm_task_complete',
    {
      task_id: claimed.task_id,
      summary: 'smoke test result',
      result: { ok: true },
      evidence: ['smoke-swarm.js ran against the local server'],
      tests: ['smoke-swarm'],
    },
    4,
  ),
);
assert(completed.status === 'succeeded', 'task was not completed');
console.log('task completed');

const final = parse(await call(ownerToken, 'swarm_job_result', { job_id: job.job_id }, 5));
assert(final.status === 'completed', `job status is ${final.status}`);
assert(final.evidence.length === 1, 'expected exactly one evidence item');
console.log('job result ok:', final.status);

const manualTaskId = `task_manual_${Date.now()}`;
const manualJob = parse(
  await call(
    ownerToken,
    'swarm_job_create',
    {
      goal: 'manual handoff smoke test',
      job_id: `job_manual_${Date.now()}`,
      tasks: [{ task_id: manualTaskId, role: 'worker', goal: 'manual worker result' }],
      mode: 'read-only',
    },
    6,
  ),
);
const handoff = await call(ownerToken, 'swarm_handoff', { task_id: manualTaskId }, 7);
assert(handoff.content[0].text.includes('pc-mcp-swarm/1'), 'handoff is missing the protocol header');
const manual = parse(
  await call(
    ownerToken,
    'swarm_task_manual_complete',
    {
      task_id: manualTaskId,
      summary: 'pasted web AI result',
      evidence: ['manual handoff smoke test'],
    },
    8,
  ),
);
assert(manual.status === 'succeeded', 'manual task was not completed');
const manualFinal = parse(await call(ownerToken, 'swarm_job_result', { job_id: manualJob.job_id }, 9));
assert(manualFinal.status === 'completed', `manual job status is ${manualFinal.status}`);
console.log('manual handoff ok:', manualFinal.status);

console.log('\nALL SWARM SMOKE TESTS PASSED');
