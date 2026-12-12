import { z } from 'zod';
import { json, ok, tool } from '../result.js';
import {
  cancelJob,
  claimTask,
  completeTask,
  createJob,
  dispatchTask,
  failTask,
  finalResult,
  heartbeat,
  jobStatus,
  listAgents,
  listJobs,
  manualCompleteTask,
  postMessage,
  registerAgent,
  setPaused,
  swarmInfo,
  waitForJob,
} from './service.js';

const roleSchema = z.record(z.string(), z.string());

export function registerSwarmTools(server, actor) {
  server.registerTool(
    'swarm_capabilities',
    {
      title: 'Swarm capabilities',
      description: 'Describe the local swarm mode: protocol, limits, supported adapters, and current state.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    tool('swarm_capabilities', async () => json(await swarmInfo())),
  );

  server.registerTool(
    'swarm_agent_register',
    {
      title: 'Register swarm agent',
      description: 'Owner-only. Register a worker agent with a token, role and tool allowlist. Treat the token as a password.',
      inputSchema: {
        agent_id: z.string().min(2).max(64).regex(/^[a-zA-Z0-9._-]+$/),
        token: z.string().min(32).describe('Secret token for this agent (32+ chars). It will be hashed in the swarm state file.'),
        name: z.string().max(120).optional(),
        role: z.string().min(1).max(40).default('worker'),
        roles: z.array(z.string().min(1).max(40)).max(20).optional(),
        provider: z.string().max(40).optional(),
        adapter: z.string().max(40).optional(),
        allowed_tools: z.array(z.string()).max(50).optional(),
        root: z.string().max(500).optional(),
      },
      annotations: { readOnlyHint: false },
    },
    tool('swarm_agent_register', async (args) => json(await registerAgent(actor, args))),
  );

  server.registerTool(
    'swarm_agent_list',
    {
      title: 'List swarm agents',
      description: 'List agents visible to the current token. Owners see all agents; workers see only themselves.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    tool('swarm_agent_list', async () => json(await listAgents(actor))),
  );

  server.registerTool(
    'swarm_agent_heartbeat',
    {
      title: 'Swarm agent heartbeat',
      description: 'Worker-only. Refresh the registered agent heartbeat.',
      inputSchema: {},
      annotations: { readOnlyHint: false },
    },
    tool('swarm_agent_heartbeat', async () => json(await heartbeat(actor))),
  );

  server.registerTool(
    'swarm_job_create',
    {
      title: 'Create swarm job',
      description:
        'Owner/coordinator/architect only. Create an asynchronous swarm job with a DAG of tasks. Returns job_id; poll swarm_job_status.',
      inputSchema: {
        goal: z.string().min(3).max(8000),
        job_id: z.string().min(2).max(80).optional(),
        roles: roleSchema.optional(),
        tasks: z
          .array(
            z.object({
              task_id: z.string().min(1).max(80).optional(),
              role: z.string().min(1).max(40).optional(),
              goal: z.string().min(3).max(8000),
              context: z.record(z.string(), z.unknown()).optional(),
              depends_on: z.array(z.string()).max(50).optional(),
              agent_id: z.string().max(64).optional(),
              max_attempts: z.number().int().min(1).max(3).optional(),
              timeout_ms: z.number().int().min(1000).optional(),
            }),
          )
          .max(50)
          .optional(),
        max_agents: z.number().int().min(1).max(64).optional(),
        max_concurrency: z.number().int().min(1).max(16).optional(),
        mode: z.enum(['read-only', 'write']).default('read-only'),
        human_approval: z.boolean().default(true),
      },
      annotations: { readOnlyHint: false },
    },
    tool('swarm_job_create', async (args) => json(await createJob(actor, args))),
  );

  server.registerTool(
    'swarm_job_status',
    {
      title: 'Swarm job status',
      description: 'Get the full state of a job: tasks, dependencies, assignments and messages.',
      inputSchema: { job_id: z.string().min(1) },
      annotations: { readOnlyHint: true },
    },
    tool('swarm_job_status', async ({ job_id }) => json(await jobStatus(actor, job_id))),
  );

  server.registerTool(
    'swarm_wait',
    {
      title: 'Wait for swarm job',
      description:
        'Owner/coordinator/architect only. Long-poll until job completed, failed, cancelled or timeout. Does not trigger web chats; it returns state.',
      inputSchema: {
        job_id: z.string().min(1),
        timeout_ms: z.number().int().min(0).max(25_000).optional(),
        wait_ms: z.number().int().min(0).max(25_000).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    tool('swarm_wait', async (args) => json(await waitForJob(actor, args))),
  );

  server.registerTool(
    'swarm_trigger',
    {
      title: 'Build provider-agnostic worker trigger',
      description:
        'Owner/coordinator/architect only. Return a trigger packet for a ready task. Does not send keystrokes to a web chat or message another worker directly.',
      inputSchema: {
        task_id: z.string().min(1),
        agent_id: z.string().max(64).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    tool('swarm_trigger', async (args) => json(await dispatchTask(actor, args))),
  );

  server.registerTool(
    'swarm_job_result',
    {
      title: 'Swarm job result',
      description: 'Get a compact final result with task summaries and evidence.',
      inputSchema: { job_id: z.string().min(1) },
      annotations: { readOnlyHint: true },
    },
    tool('swarm_job_result', async ({ job_id }) => json(await finalResult(actor, job_id))),
  );

  server.registerTool(
    'swarm_job_list',
    {
      title: 'List swarm jobs',
      description: 'List jobs visible to the current token.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    tool('swarm_job_list', async () => json(await listJobs(actor))),
  );

  server.registerTool(
    'swarm_job_cancel',
    {
      title: 'Cancel swarm job',
      description: 'Owner/coordinator/architect only. Cancel a job and all unfinished tasks.',
      inputSchema: { job_id: z.string().min(1) },
      annotations: { readOnlyHint: false },
    },
    tool('swarm_job_cancel', async ({ job_id }) => json(await cancelJob(actor, job_id))),
  );

  server.registerTool(
    'swarm_task_claim',
    {
      title: 'Claim swarm task',
      description:
        'Worker-only. Atomically claim the next ready task, or a specific task_id. Optional wait_ms long-polls until a task is ready.',
      inputSchema: {
        task_id: z.string().min(1).optional(),
        wait_ms: z.number().int().min(0).max(25_000).optional(),
      },
      annotations: { readOnlyHint: false },
    },
    tool('swarm_task_claim', async (args) => json(await claimTask(actor, args))),
  );

  server.registerTool(
    'swarm_task_complete',
    {
      title: 'Complete swarm task',
      description: 'Worker-only. Submit a successful result with evidence. Never invent evidence.',
      inputSchema: {
        task_id: z.string().min(1),
        summary: z.string().min(3).max(8000),
        result: z.record(z.string(), z.unknown()).optional(),
        artifacts: z.array(z.string()).max(50).optional(),
        changed_files: z.array(z.string()).max(100).optional(),
        tests: z.array(z.string()).max(50).optional(),
        evidence: z.array(z.string()).max(100).optional(),
        truncated: z.boolean().default(false),
        needs_review: z.boolean().default(true),
      },
      annotations: { readOnlyHint: false },
    },
    tool('swarm_task_complete', async (args) => json(await completeTask(actor, args))),
  );

  server.registerTool(
    'swarm_task_fail',
    {
      title: 'Fail swarm task',
      description: 'Worker-only. Report a task failure with a concrete error message.',
      inputSchema: {
        task_id: z.string().min(1),
        error: z.string().min(1).max(8000),
        evidence: z.array(z.string()).max(100).optional(),
      },
      annotations: { readOnlyHint: false },
    },
    tool('swarm_task_fail', async (args) => json(await failTask(actor, args))),
  );

  server.registerTool(
    'swarm_task_manual_complete',
    {
      title: 'Owner manual task completion',
      description:
        'Owner-only manual fallback. Submit a result for any ready task when a web AI cannot call MCP directly. Evidence is still required.',
      inputSchema: {
        task_id: z.string().min(1),
        summary: z.string().min(3).max(8000),
        result: z.record(z.string(), z.unknown()).optional(),
        artifacts: z.array(z.string()).max(50).optional(),
        changed_files: z.array(z.string()).max(100).optional(),
        tests: z.array(z.string()).max(50).optional(),
        evidence: z.array(z.string()).max(100).optional(),
        truncated: z.boolean().default(false),
        needs_review: z.boolean().default(true),
      },
      annotations: { readOnlyHint: false },
    },
    tool('swarm_task_manual_complete', async (args) => json(await manualCompleteTask(actor, args))),
  );

  server.registerTool(
    'swarm_task_message',
    {
      title: 'Post swarm message',
      description: 'Send a hub-mediated message for a job. No direct worker-to-worker messaging.',
      inputSchema: {
        job_id: z.string().min(1),
        task_id: z.string().min(1).optional(),
        to_agent_id: z.string().max(64).optional(),
        body: z.string().min(1).max(8000),
      },
      annotations: { readOnlyHint: false },
    },
    tool('swarm_task_message', async (args) => json(await postMessage(actor, args))),
  );

  server.registerTool(
    'swarm_pause',
    {
      title: 'Pause swarm',
      description: 'Owner-only emergency stop for swarm jobs. Running tasks are returned to the queue.',
      inputSchema: {},
      annotations: { readOnlyHint: false },
    },
    tool('swarm_pause', async () => json(await setPaused(actor, true))),
  );

  server.registerTool(
    'swarm_resume',
    {
      title: 'Resume swarm',
      description: 'Owner-only. Resume a paused swarm.',
      inputSchema: {},
      annotations: { readOnlyHint: false },
    },
    tool('swarm_resume', async () => json(await setPaused(actor, false))),
  );

  server.registerTool(
    'swarm_handoff',
    {
      title: 'Swarm worker handoff',
      description:
        'Manual fallback for web AIs without an API adapter. Give this text to a worker AI, then paste its JSON result into swarm_task_complete.',
      inputSchema: { task_id: z.string().min(1) },
      annotations: { readOnlyHint: true },
    },
    tool('swarm_handoff', async ({ task_id }) => {
      const { readState } = await import('./store.js');
      const current = await readState();
      const task = current.tasks[task_id];
      if (!task) throw new Error('Task not found.');
      if (actor.role !== 'owner' && task.assigned_agent_id !== actor.agent_id) {
        throw new Error('Task is not assigned to this agent.');
      }
      return ok(
        [
          `Protocol: pc-mcp-swarm/1`,
          `job_id: ${task.job_id}`,
          `task_id: ${task.task_id}`,
          `role: ${task.role}`,
          `goal: ${task.goal}`,
          `depends_on: ${task.depends_on.join(', ') || '(none)'}`,
          '',
          'Return ONLY JSON with this shape:',
          JSON.stringify(
            {
              task_id: task.task_id,
              summary: '...',
              result: {},
              artifacts: [],
              changed_files: [],
              tests: [],
              evidence: [],
              truncated: false,
              needs_review: true,
            },
            null,
            2,
          ),
        ].join('\n'),
      );
    }),
  );
}
