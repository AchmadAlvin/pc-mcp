import crypto from 'node:crypto';
import { config } from '../config.js';
import { auditSafe } from '../safety.js';
import { clone, mutate, newId, readState, readSwarmStatus } from './store.js';

const PROTOCOL = 'pc-mcp-swarm/1';
const OWNER_ROLE = 'owner';
const COORDINATOR_ROLES = new Set(['owner', 'coordinator', 'architect']);
const WORKER_ROLES = new Set(['worker', 'architect', 'executor', 'reviewer', 'tester', 'integrator']);

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function safeObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value;
}

function normalizeRoles(input) {
  const roles = safeObject(input);
  const output = {};
  for (const [key, value] of Object.entries(roles)) {
    if (typeof value === 'string' && value.trim()) output[key] = value.trim();
  }
  return output;
}

function makeTask(job, spec, index) {
  const role = String(spec.role || 'worker').trim();
  const dependsOn = Array.isArray(spec.depends_on) ? spec.depends_on.filter((item) => typeof item === 'string') : [];
  const now = new Date().toISOString();
  return {
    protocol_version: PROTOCOL,
    job_id: job.job_id,
    task_id: spec.task_id || `${job.job_id}_t${index + 1}`,
    parent_task_id: spec.parent_task_id || null,
    sequence: index + 1,
    role,
    assigned_agent_id: spec.agent_id || null,
    goal: String(spec.goal || '').trim(),
    context: safeObject(spec.context),
    depends_on: dependsOn,
    status: dependsOn.length ? 'blocked' : 'queued',
    attempt: 0,
    max_attempts: Math.max(1, Math.min(3, Number(spec.max_attempts) || 1)),
    timeout_ms: Math.max(1000, Number(spec.timeout_ms) || config.swarmTaskTimeoutMs),
    lease_until: null,
    fencing_token: 0,
    idempotency_key: spec.idempotency_key || `${job.job_id}:${index + 1}`,
    created_at: now,
    updated_at: now,
    started_at: null,
    finished_at: null,
    result: null,
    error: null,
    evidence: [],
  };
}

function defaultTasks(goal) {
  return [
    { role: 'architect', goal: `Analyze the goal and produce a concrete plan: ${goal}` },
    { role: 'executor', goal: `Implement the approved plan: ${goal}`, depends_on: ['plan'] },
    { role: 'reviewer', goal: `Review the implementation and list defects or risks: ${goal}`, depends_on: ['implement'] },
    { role: 'tester', goal: `Verify the implementation with tests or concrete checks: ${goal}`, depends_on: ['implement'] },
  ].map((task, index) => ({ ...task, task_id: ['plan', 'implement', 'review', 'test'][index] }));
}

function canRunTask(agent, task) {
  if (!agent || agent.paused) return false;
  if (!WORKER_ROLES.has(agent.role)) return false;
  if (task.assigned_agent_id) return task.assigned_agent_id === agent.agent_id;
  if (task.role && agent.role !== task.role && !agent.roles?.includes(task.role)) return false;
  return true;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampTimeoutMs(value, fallback, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.max(0, Math.min(max, Math.floor(parsed)));
}

function isTerminalJob(job) {
  return ['completed', 'failed', 'cancelled'].includes(job?.status);
}

function unlockDependentTasks(state, jobId) {
  const tasks = Object.values(state.tasks).filter((task) => !jobId || task.job_id === jobId);
  for (const task of tasks) {
    if (task.status !== 'blocked') continue;
    const ready = task.depends_on.every((id) => state.tasks[id]?.status === 'succeeded');
    if (ready) {
      task.status = 'queued';
      task.updated_at = new Date().toISOString();
      state.events.push({ ts: task.updated_at, type: 'task_ready', job_id: task.job_id, task_id: task.task_id });
    }
  }
}

function refreshJob(state, jobId) {
  const job = state.jobs[jobId];
  if (!job) return;
  const tasks = Object.values(state.tasks).filter((task) => task.job_id === jobId);
  if (!tasks.length) return;
  const done = tasks.every((task) => ['succeeded', 'cancelled'].includes(task.status));
  const failed = tasks.some((task) => task.status === 'failed');
  const active = tasks.some((task) => ['queued', 'blocked', 'running'].includes(task.status));
  job.updated_at = new Date().toISOString();

  if (state.paused) {
    job.status = 'paused';
  } else if (failed) {
    job.status = 'failed';
  } else if (!active && done) {
    job.status = 'completed';
  } else if (active) {
    job.status = 'running';
  }
}

function agentPublic(agent) {
  return {
    agent_id: agent.agent_id,
    name: agent.name,
    role: agent.role,
    roles: agent.roles || [],
    provider: agent.provider,
    adapter: agent.adapter,
    status: agent.status,
    paused: agent.paused,
    allowed_tools: agent.allowed_tools,
    root: agent.root,
    last_heartbeat: agent.last_heartbeat,
    registered_at: agent.registered_at,
  };
}

function taskPublic(task) {
  return clone(task);
}

function jobPublic(state, jobId) {
  const job = state.jobs[jobId];
  if (!job) return null;
  const tasks = Object.values(state.tasks)
    .filter((task) => task.job_id === jobId)
    .map(taskPublic);
  return {
    ...clone(job),
    tasks,
    messages: state.messages.filter((message) => message.job_id === jobId).slice(-50),
  };
}

function parseAgentConfig() {
  if (!config.swarmAgentsJson.trim()) return [];
  try {
    const parsed = JSON.parse(config.swarmAgentsJson);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function ensureConfiguredAgents(state) {
  for (const entry of parseAgentConfig()) {
    const agentId = String(entry.agent_id || '').trim();
    if (!agentId || !entry.token || entry.token.length < 32) continue;
    if (entry.role === 'owner') continue;
    if (!state.agents[agentId]) {
      state.agents[agentId] = {
        agent_id: agentId,
        name: entry.name || agentId,
        role: entry.role || 'worker',
        roles: Array.isArray(entry.roles) ? entry.roles : [],
        provider: entry.provider || 'mcp',
        adapter: entry.adapter || 'mcp-worker',
        token_hash: hashToken(entry.token),
        allowed_tools: Array.isArray(entry.allowed_tools) ? entry.allowed_tools : [],
        root: entry.root || null,
        status: 'idle',
        paused: false,
        last_heartbeat: null,
        registered_at: new Date().toISOString(),
        source: 'config',
      };
      state.events.push({ ts: new Date().toISOString(), type: 'agent_registered', agent_id: agentId, source: 'config' });
    }
  }
}

export async function initSwarm() {
  return mutate(async (state) => {
    await ensureConfiguredAgents(state);
    const now = Date.now();
    for (const task of Object.values(state.tasks)) {
      if (task.status === 'running' && task.lease_until && Date.parse(task.lease_until) < now) {
        task.status = 'queued';
        task.assigned_agent_id = null;
        task.lease_until = null;
        task.fencing_token += 1;
        task.updated_at = new Date().toISOString();
        state.events.push({ ts: task.updated_at, type: 'task_lease_expired', job_id: task.job_id, task_id: task.task_id });
      }
    }
  });
}

export async function resolveAgentByToken(token) {
  if (!token) return null;
  if (token === config.token) {
    return {
      agent_id: OWNER_ROLE,
      name: 'owner',
      role: OWNER_ROLE,
      roles: [...COORDINATOR_ROLES],
      provider: 'local',
      adapter: 'owner',
      allowed_tools: ['*'],
      root: null,
      source: 'owner-token',
    };
  }

  const hash = hashToken(token);
  const state = await readState();
  const match = Object.values(state.agents).find((agent) => agent.token_hash === hash);
  return match ? clone(match) : null;
}

export async function swarmInfo() {
  const status = await readSwarmStatus();
  return {
    protocol_version: PROTOCOL,
    enabled: config.swarmEnabled,
    coordinator: OWNER_ROLE,
    supported_adapters: ['mcp-worker', 'manual-handoff'],
    not_supported: ['web-ui-automation', 'agent-to-agent-direct', 'git-push', 'worker-shell-by-default'],
    max_agents: config.swarmMaxAgents,
    max_concurrency: config.swarmMaxConcurrency,
    task_timeout_ms: config.swarmTaskTimeoutMs,
    lease_ms: config.swarmLeaseMs,
    state_path: status.path,
    paused: status.paused,
    counts: status.counts,
  };
}

export async function registerAgent(actor, args) {
  if (actor.role !== OWNER_ROLE) throw new Error('Only the owner can register agents.');
  const agentId = String(args.agent_id || '').trim();
  if (!/^[a-zA-Z0-9._-]{2,64}$/.test(agentId)) throw new Error('Invalid agent_id.');
  const token = String(args.token || '').trim();
  const role = String(args.role || 'worker').slice(0, 40);
  if (role === OWNER_ROLE) throw new Error('An agent cannot use the owner role; use a coordinator role instead.');
  if (token.length < 32) throw new Error('Agent token must be at least 32 characters.');

  return mutate(async (state) => {
    await ensureConfiguredAgents(state);
    if (Object.keys(state.agents).length >= config.swarmMaxAgents && !state.agents[agentId]) {
      throw new Error(`Agent limit reached (${config.swarmMaxAgents}).`);
    }
    const existing = state.agents[agentId];
    state.agents[agentId] = {
      agent_id: agentId,
      name: String(args.name || agentId).slice(0, 120),
      role,
      roles: Array.isArray(args.roles) ? args.roles.slice(0, 20).map(String) : [],
      provider: String(args.provider || 'mcp').slice(0, 40),
      adapter: String(args.adapter || 'mcp-worker').slice(0, 40),
      token_hash: hashToken(token),
      allowed_tools: Array.isArray(args.allowed_tools) ? args.allowed_tools.slice(0, 50).map(String) : [],
      root: args.root ? String(args.root).slice(0, 500) : null,
      status: existing?.status || 'idle',
      paused: false,
      last_heartbeat: null,
      registered_at: existing?.registered_at || new Date().toISOString(),
      source: 'tool',
    };
    state.events.push({ ts: new Date().toISOString(), type: 'agent_registered', agent_id: agentId, actor: actor.agent_id });
    auditSafe({ event: 'swarm_agent_registered', agent_id: agentId, actor: actor.agent_id, ip: actor.ip });
    return agentPublic(state.agents[agentId]);
  });
}

export async function listAgents(actor) {
  const state = await readState();
  await ensureConfiguredAgents(state);
  if (actor.role !== OWNER_ROLE) {
    return Object.values(state.agents).filter((agent) => agent.agent_id === actor.agent_id).map(agentPublic);
  }
  return Object.values(state.agents).map(agentPublic);
}

export async function heartbeat(actor) {
  if (actor.source === 'owner-token') throw new Error('Owner token does not need a heartbeat.');
  return mutate(async (state) => {
    const agent = state.agents[actor.agent_id];
    if (!agent) throw new Error('Agent is not registered.');
    agent.last_heartbeat = new Date().toISOString();
    agent.status = agent.status === 'running' ? 'running' : 'idle';
    return agentPublic(agent);
  });
}

export async function setPaused(actor, paused) {
  if (actor.role !== OWNER_ROLE) throw new Error('Only the owner can pause or resume the swarm.');
  return mutate(async (state) => {
    state.paused = paused;
    state.events.push({ ts: new Date().toISOString(), type: paused ? 'swarm_paused' : 'swarm_resumed', actor: actor.agent_id });
    if (paused) {
      for (const task of Object.values(state.tasks)) {
        if (task.status === 'running') {
          task.status = 'queued';
          task.lease_until = null;
          task.fencing_token += 1;
          task.updated_at = new Date().toISOString();
        }
      }
      for (const job of Object.values(state.jobs)) {
        if (['queued', 'running'].includes(job.status)) job.status = 'paused';
      }
      for (const agent of Object.values(state.agents)) {
        if (agent.status === 'running') agent.status = 'idle';
      }
    } else {
      unlockDependentTasks(state, null);
      for (const job of Object.values(state.jobs)) {
        if (job.status === 'paused') job.status = 'running';
      }
    }
    auditSafe({ event: paused ? 'swarm_paused' : 'swarm_resumed', actor: actor.agent_id, ip: actor.ip });
    return { paused: state.paused };
  });
}

export async function createJob(actor, args) {
  if (!COORDINATOR_ROLES.has(actor.role)) throw new Error('Only owner/coordinator/architect can create swarm jobs.');
  const goal = String(args.goal || '').trim();
  if (goal.length < 3) throw new Error('Goal must be at least 3 characters.');
  const roles = normalizeRoles(args.roles);
  const supplied = Array.isArray(args.tasks) ? args.tasks : [];
  const taskSpecs = supplied.length ? supplied : defaultTasks(goal);

  if (!supplied.length && taskSpecs.some((spec) => !spec.depends_on?.length && spec.task_id !== 'plan')) {
    throw new Error('Invalid default task graph.');
  }

  return mutate(async (state) => {
    await ensureConfiguredAgents(state);
    if (state.paused) throw new Error('Swarm is paused. Resume it first.');
    const jobId = args.job_id ? String(args.job_id) : newId('job');
    if (state.jobs[jobId]) throw new Error(`Job already exists: ${jobId}`);
    const now = new Date().toISOString();
    const job = {
      protocol_version: PROTOCOL,
      job_id: jobId,
      goal,
      roles,
      mode: String(args.mode || 'read-only'),
      max_agents: Math.max(1, Math.min(config.swarmMaxAgents, Number(args.max_agents) || config.swarmMaxAgents)),
      max_concurrency: Math.max(
        1,
        Math.min(config.swarmMaxConcurrency, Number(args.max_concurrency) || config.swarmMaxConcurrency),
      ),
      max_depth: 1,
      human_approval: args.human_approval !== false,
      status: 'queued',
      created_by: actor.agent_id,
      created_at: now,
      updated_at: now,
      result: null,
    };
    state.jobs[jobId] = job;

    taskSpecs.slice(0, 50).forEach((spec, index) => {
      const assigned = roles[spec.role];
      const normalized = {
        ...spec,
        role: String(spec.role || 'worker'),
        agent_id: spec.agent_id || (assigned && assigned !== spec.role ? assigned : null),
      };
      const task = makeTask(job, normalized, index);
      if (state.tasks[task.task_id]) throw new Error(`Task already exists: ${task.task_id}`);
      state.tasks[task.task_id] = task;
    });
    for (const task of Object.values(state.tasks).filter((task) => task.job_id === jobId)) {
      if (task.status === 'blocked' && task.depends_on.every((id) => state.tasks[id]?.status === 'succeeded')) {
        task.status = 'queued';
      }
    }
    state.events.push({ ts: now, type: 'job_created', job_id: jobId, actor: actor.agent_id, goal });
    auditSafe({ event: 'swarm_job_created', job_id: jobId, actor: actor.agent_id, ip: actor.ip });
    return jobPublic(state, jobId);
  });
}

export async function jobStatus(actor, jobId) {
  const state = await readState();
  const job = jobPublic(state, String(jobId || ''));
  if (!job) throw new Error('Job not found.');
  if (actor.role !== OWNER_ROLE && job.created_by !== actor.agent_id) throw new Error('Job not found.');
  return job;
}

export async function waitForJob(actor, args) {
  const jobId = String(args.job_id || '').trim();
  if (!jobId) throw new Error('job_id is required.');
  const timeoutMs = clampTimeoutMs(args.timeout_ms ?? args.wait_ms, 15_000, 25_000);
  const started = Date.now();

  while (true) {
    const job = await jobStatus(actor, jobId);
    if (isTerminalJob(job)) return { ...job, timed_out: false, waited_ms: Date.now() - started };
    if (Date.now() - started >= timeoutMs) return { ...job, timed_out: true, waited_ms: Date.now() - started };
    await sleep(250);
  }
}

export async function dispatchTask(actor, args) {
  if (!COORDINATOR_ROLES.has(actor.role)) throw new Error('Only owner/coordinator/architect can dispatch tasks.');
  const taskId = String(args.task_id || '').trim();
  if (!taskId) throw new Error('task_id is required.');

  const state = await readState();
  const task = state.tasks[taskId];
  if (!task) throw new Error('Task not found.');
  if (task.status !== 'queued') throw new Error(`Task is not ready: status=${task.status}.`);
  const dependenciesReady = task.depends_on.every((id) => state.tasks[id]?.status === 'succeeded');
  if (!dependenciesReady) throw new Error('Task dependencies are not satisfied.');

  const requestedAgentId = args.agent_id || task.assigned_agent_id || null;
  const agent = requestedAgentId
    ? state.agents[requestedAgentId]
    : Object.values(state.agents).find((candidate) => canRunTask(candidate, task));
  if (!agent) throw new Error('No matching registered agent for this task.');
  if (!canRunTask(agent, task)) throw new Error('Agent role/assignment cannot run this task.');

  const agentId = agent.agent_id;
  const role = task.role || 'worker';
  const prompt = [
    `You are agent "${agentId}", role "${role}". Connector name: "${agentId}".`,
    `1. Call swarm_capabilities to confirm agent_id and role. Do not guess.`,
    `2. Call swarm_task_claim with task_id="${task.task_id}" and wait_ms=25000. If it returns an error, report it; do not invent a task.`,
    `3. Work only on the claimed task. Use only allowed tools.`,
    `4. Call swarm_task_complete with task_id="${task.task_id}", summary and real evidence. If blocked, call swarm_task_fail.`,
    `5. Do not contact workers directly. Use swarm_task_message to the hub/owner only. Do not reveal tokens.`,
    `Task goal: ${task.goal}`,
    `Job id: ${task.job_id}. Task id: ${task.task_id}. Role: ${role}.`,
  ].join('\n');

  return {
    trigger: 'task_ready',
    trigger_id: `${task.task_id}:${task.fencing_token}`,
    job_id: task.job_id,
    task_id: task.task_id,
    agent_id: agentId,
    role,
    connector_name: agentId,
    depends_on: task.depends_on,
    prompt,
    note: 'Provider-agnostic trigger packet. pc-mcp does not inject keystrokes into a web chat; paste/forward prompt to the matching connector conversation or use a local dispatcher.',
    next: {
      worker: ['swarm_capabilities', 'swarm_task_claim', 'swarm_task_complete'],
      owner: ['swarm_wait', 'swarm_job_status', 'swarm_job_result'],
    },
  };
}

export async function listJobs(actor) {
  const state = await readState();
  const jobs = Object.values(state.jobs);
  if (actor.role === OWNER_ROLE) return jobs.map((job) => jobPublic(state, job.job_id));
  return jobs.filter((job) => job.created_by === actor.agent_id).map((job) => jobPublic(state, job.job_id));
}

async function claimTaskOnce(actor, args) {
  if (!WORKER_ROLES.has(actor.role)) throw new Error('Worker role required to claim tasks.');
  const requested = args.task_id ? String(args.task_id) : null;

  return mutate(async (state) => {
    await ensureConfiguredAgents(state);
    if (state.paused) throw new Error('Swarm is paused.');
    const agent = state.agents[actor.agent_id];
    if (!agent) throw new Error('Agent is not registered.');
    if (agent.paused) throw new Error('Agent is paused.');

    const now = Date.now();
    for (const candidate of Object.values(state.tasks)) {
      if (candidate.status === 'running' && candidate.lease_until && Date.parse(candidate.lease_until) < now) {
        candidate.status = 'queued';
        candidate.assigned_agent_id = null;
        candidate.lease_until = null;
        candidate.fencing_token += 1;
        candidate.updated_at = new Date().toISOString();
        state.events.push({ ts: candidate.updated_at, type: 'task_lease_expired', job_id: candidate.job_id, task_id: candidate.task_id });
      }
    }

    const activeForAgent = Object.values(state.tasks).filter(
      (task) => task.assigned_agent_id === actor.agent_id && task.status === 'running',
    ).length;
    if (activeForAgent >= 1) throw new Error('Agent already has a running task.');

    const candidates = requested
      ? [state.tasks[requested]].filter(Boolean)
      : Object.values(state.tasks).sort((a, b) => a.sequence - b.sequence);
    const task = candidates.find(
      (candidate) => candidate.status === 'queued' && canRunTask(agent, candidate) && candidate.depends_on.every((id) => state.tasks[id]?.status === 'succeeded'),
    );
    if (!task) throw new Error('No claimable task.');

    const job = state.jobs[task.job_id];
    const running = Object.values(state.tasks).filter((candidate) => candidate.status === 'running').length;
    if (running >= job.max_concurrency) throw new Error('Job concurrency limit reached.');

    task.status = 'running';
    task.assigned_agent_id = actor.agent_id;
    task.attempt += 1;
    task.fencing_token += 1;
    task.lease_until = new Date(Date.now() + task.timeout_ms).toISOString();
    task.started_at = new Date().toISOString();
    task.updated_at = task.started_at;
    agent.status = 'running';
    agent.last_heartbeat = task.started_at;
    job.status = 'running';
    state.events.push({
      ts: task.started_at,
      type: 'task_claimed',
      job_id: task.job_id,
      task_id: task.task_id,
      agent_id: actor.agent_id,
      fencing_token: task.fencing_token,
    });
    return taskPublic(task);
  });
}

export async function claimTask(actor, args) {
  if (!WORKER_ROLES.has(actor.role)) throw new Error('Worker role required to claim tasks.');
  const waitMs = clampTimeoutMs(args.wait_ms, 0, 25_000);
  const started = Date.now();

  while (true) {
    try {
      return await claimTaskOnce(actor, args);
    } catch (error) {
      const retryable = error instanceof Error && ['No claimable task.', 'Job concurrency limit reached.'].includes(error.message);
      if (!retryable || Date.now() - started >= waitMs) throw error;
      await sleep(Math.min(500, Math.max(50, waitMs - (Date.now() - started))));
    }
  }
}

function assertTaskOwner(actor, task) {
  if (task.assigned_agent_id !== actor.agent_id) throw new Error('Task is not assigned to this agent.');
  if (task.status !== 'running') throw new Error('Task is not running.');
}

export async function completeTask(actor, args) {
  return mutate(async (state) => {
    const task = state.tasks[String(args.task_id || '')];
    if (!task) throw new Error('Task not found.');
    assertTaskOwner(actor, task);
    const summary = String(args.summary || '').trim();
    if (summary.length < 3) throw new Error('A non-empty summary is required.');

    task.status = 'succeeded';
    task.result = {
      summary,
      result: safeObject(args.result),
      artifacts: Array.isArray(args.artifacts) ? args.artifacts.slice(0, 50).map(String) : [],
      changed_files: Array.isArray(args.changed_files) ? args.changed_files.slice(0, 100).map(String) : [],
      tests: Array.isArray(args.tests) ? args.tests.slice(0, 50).map(String) : [],
      truncated: args.truncated === true,
      needs_review: args.needs_review !== false,
    };
    task.evidence = Array.isArray(args.evidence) ? args.evidence.slice(0, 100).map(String) : [];
    task.finished_at = new Date().toISOString();
    task.updated_at = task.finished_at;
    task.lease_until = null;

    const agent = state.agents[actor.agent_id];
    if (agent) agent.status = 'idle';
    state.events.push({ ts: task.finished_at, type: 'task_succeeded', job_id: task.job_id, task_id: task.task_id, agent_id: actor.agent_id });
    state.messages.push({
      ts: task.finished_at,
      job_id: task.job_id,
      task_id: task.task_id,
      from_agent_id: actor.agent_id,
      to_agent_id: 'owner',
      body: summary.slice(0, 4000),
      kind: 'result',
    });
    unlockDependentTasks(state, task.job_id);
    refreshJob(state, task.job_id);
    auditSafe({ event: 'swarm_task_succeeded', task_id: task.task_id, agent_id: actor.agent_id, ip: actor.ip });
    return taskPublic(task);
  });
}

export async function failTask(actor, args) {
  return mutate(async (state) => {
    const task = state.tasks[String(args.task_id || '')];
    if (!task) throw new Error('Task not found.');
    assertTaskOwner(actor, task);
    const error = String(args.error || '').trim();
    if (!error) throw new Error('An error message is required.');

    task.error = error.slice(0, 4000);
    task.attempt += 0;
    if (task.attempt < task.max_attempts) {
      task.status = 'queued';
      task.assigned_agent_id = null;
      task.lease_until = null;
      task.fencing_token += 1;
    } else {
      task.status = 'failed';
      task.finished_at = new Date().toISOString();
      task.lease_until = null;
    }
    task.updated_at = new Date().toISOString();
    const agent = state.agents[actor.agent_id];
    if (agent) agent.status = 'idle';
    state.messages.push({
      ts: task.updated_at,
      job_id: task.job_id,
      task_id: task.task_id,
      from_agent_id: actor.agent_id,
      to_agent_id: 'owner',
      body: error.slice(0, 4000),
      kind: 'error',
    });
    state.events.push({ ts: task.updated_at, type: task.status === 'failed' ? 'task_failed' : 'task_retry', job_id: task.job_id, task_id: task.task_id, agent_id: actor.agent_id });
    refreshJob(state, task.job_id);
    auditSafe({ event: 'swarm_task_failed', task_id: task.task_id, agent_id: actor.agent_id, ip: actor.ip });
    return taskPublic(task);
  });
}

export async function manualCompleteTask(actor, args) {
  if (actor.role !== OWNER_ROLE) throw new Error('Only the owner can submit a manual task result.');
  return mutate(async (state) => {
    const task = state.tasks[String(args.task_id || '')];
    if (!task) throw new Error('Task not found.');
    if (task.status === 'succeeded') throw new Error('Task is already completed.');
    if (task.status === 'cancelled') throw new Error('Task is cancelled.');
    if (!task.depends_on.every((id) => state.tasks[id]?.status === 'succeeded')) {
      throw new Error('Task dependencies are not satisfied.');
    }
    const summary = String(args.summary || '').trim();
    if (summary.length < 3) throw new Error('A non-empty summary is required.');

    task.status = 'succeeded';
    task.assigned_agent_id = 'owner-manual';
    task.attempt += 1;
    task.fencing_token += 1;
    task.result = {
      summary,
      manual: true,
      result: safeObject(args.result),
      artifacts: Array.isArray(args.artifacts) ? args.artifacts.slice(0, 50).map(String) : [],
      changed_files: Array.isArray(args.changed_files) ? args.changed_files.slice(0, 100).map(String) : [],
      tests: Array.isArray(args.tests) ? args.tests.slice(0, 50).map(String) : [],
      truncated: args.truncated === true,
      needs_review: args.needs_review !== false,
    };
    task.evidence = Array.isArray(args.evidence) ? args.evidence.slice(0, 100).map(String) : [];
    task.finished_at = new Date().toISOString();
    task.updated_at = task.finished_at;
    task.lease_until = null;
    state.events.push({ ts: task.finished_at, type: 'task_manual_succeeded', job_id: task.job_id, task_id: task.task_id });
    state.messages.push({
      ts: task.finished_at,
      job_id: task.job_id,
      task_id: task.task_id,
      from_agent_id: 'owner-manual',
      to_agent_id: 'owner',
      body: summary.slice(0, 4000),
      kind: 'result',
    });
    unlockDependentTasks(state, task.job_id);
    refreshJob(state, task.job_id);
    auditSafe({ event: 'swarm_task_manual_succeeded', task_id: task.task_id, actor: actor.agent_id, ip: actor.ip });
    return taskPublic(task);
  });
}

export async function postMessage(actor, args) {
  const jobId = String(args.job_id || '').trim();
  const body = String(args.body || '').trim();
  if (!jobId || !body) throw new Error('job_id and body are required.');
  const state = await readState();
  if (!state.jobs[jobId]) throw new Error('Job not found.');
  const involved = Object.values(state.tasks).some(
    (task) => task.job_id === jobId && task.assigned_agent_id === actor.agent_id,
  );
  if (actor.role !== OWNER_ROLE && state.jobs[jobId].created_by !== actor.agent_id && !involved) {
    throw new Error('Job not found.');
  }

  return mutate(async (current) => {
    const message = {
      ts: new Date().toISOString(),
      job_id: jobId,
      task_id: args.task_id ? String(args.task_id) : null,
      from_agent_id: actor.agent_id,
      to_agent_id: args.to_agent_id ? String(args.to_agent_id) : 'owner',
      body: body.slice(0, 8000),
      kind: 'message',
    };
    current.messages.push(message);
    current.events.push({ ts: message.ts, type: 'message', job_id: jobId, from: actor.agent_id, to: message.to_agent_id });
    return message;
  });
}

export async function cancelJob(actor, jobId) {
  if (!COORDINATOR_ROLES.has(actor.role)) throw new Error('Only owner/coordinator/architect can cancel jobs.');
  return mutate(async (state) => {
    const job = state.jobs[String(jobId || '')];
    if (!job) throw new Error('Job not found.');
    if (actor.role !== OWNER_ROLE && job.created_by !== actor.agent_id) throw new Error('Job not found.');
    job.status = 'cancelled';
    job.updated_at = new Date().toISOString();
    job.result = { reason: 'cancelled_by_actor', actor: actor.agent_id };
    for (const task of Object.values(state.tasks).filter((task) => task.job_id === job.job_id)) {
      if (!['succeeded', 'failed'].includes(task.status)) {
        task.status = 'cancelled';
        task.updated_at = job.updated_at;
        task.lease_until = null;
        task.fencing_token += 1;
      }
    }
    state.events.push({ ts: job.updated_at, type: 'job_cancelled', job_id: job.job_id, actor: actor.agent_id });
    auditSafe({ event: 'swarm_job_cancelled', job_id: job.job_id, actor: actor.agent_id, ip: actor.ip });
    return jobPublic(state, job.job_id);
  });
}

export async function finalResult(actor, jobId) {
  const job = await jobStatus(actor, jobId);
  const completed = job.tasks.filter((task) => task.status === 'succeeded');
  const evidence = completed.flatMap((task) => task.evidence || []);
  return {
    job_id: job.job_id,
    status: job.status,
    goal: job.goal,
    created_by: job.created_by,
    roles: job.roles,
    task_summary: job.tasks.map((task) => ({
      task_id: task.task_id,
      role: task.role,
      status: task.status,
      agent_id: task.assigned_agent_id,
      summary: task.result?.summary || task.error || null,
    })),
    evidence,
    messages: job.messages.filter((message) => message.kind === 'result' || message.kind === 'error'),
    note: job.status === 'completed' ? 'All tasks completed. Review evidence before applying changes.' : 'Job is not completed.',
  };
}
