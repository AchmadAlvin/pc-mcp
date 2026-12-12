import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { config } from '../config.js';
import { resolveInside, toRelative } from '../safety.js';
import { ok, tool } from '../result.js';

const execFileAsync = promisify(execFile);

// Handoff board: a .mymcp/ folder inside each project, kept out of git through .git/info/exclude
// (a local file that is never committed or pushed), so nothing changes in the project's own repo.
const STORE = '.mymcp';
const MAX_LOG_LINES = 300;
const ACTIVITY_TOOLS = new Set([
  'fs_write',
  'fs_append',
  'fs_edit',
  'fs_move',
  'fs_copy',
  'fs_delete',
  'fs_restore',
  'git_commit',
  'shell_run',
]);

async function readText(file) {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch {
    return '';
  }
}

async function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  await fsp.writeFile(tmp, text, 'utf8');
  await fsp.rename(tmp, file);
}

async function git(cwd, args) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      timeout: 10_000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    return stdout.trimEnd();
  } catch {
    return '';
  }
}

async function loadState(store) {
  try {
    return JSON.parse(await fsp.readFile(path.join(store, 'state.json'), 'utf8'));
  } catch {
    return {};
  }
}

async function ensureExcluded(projectDir) {
  const rel = (await git(projectDir, ['rev-parse', '--git-path', 'info/exclude'])).trim();
  if (!rel) return false; // not a git repository: nothing can be pushed anyway
  const file = path.resolve(projectDir, rel);
  const current = await readText(file);
  if (current.split(/\r?\n/).some((line) => line.trim() === `${STORE}/` || line.trim() === STORE)) return true;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.appendFile(file, `${current && !current.endsWith('\n') ? '\n' : ''}${STORE}/\n`, 'utf8');
  return true;
}

function pushUnique(list, items, limit) {
  const merged = [...(list ?? [])];
  for (const item of items ?? []) {
    const text = String(item).trim();
    if (text && !merged.includes(text)) merged.push(text);
  }
  return merged.slice(-limit);
}

function mergeState(prev, input) {
  const next = { ...prev };
  for (const key of ['goal', 'status', 'run']) {
    if (typeof input[key] === 'string' && input[key].trim()) next[key] = input[key].trim();
  }
  next.last = input.summary.trim();
  next.done = pushUnique(prev.done, input.done, 30);
  next.decisions = pushUnique(prev.decisions, input.decisions, 30);
  if (input.next) next.next = input.next.map((item) => item.trim()).filter(Boolean);
  if (input.blockers) next.blockers = input.blockers.map((item) => item.trim()).filter(Boolean);
  if (input.tasks) next.tasks = input.tasks;
  next.updated_at = new Date().toISOString();
  next.updated_by = input.agent;
  return next;
}

function section(lines, title, items, numbered = false) {
  if (!items?.length) return;
  lines.push('', `## ${title}`);
  items.forEach((item, index) => lines.push(numbered ? `${index + 1}. ${item}` : `- ${item}`));
}

function renderHandoff(name, state) {
  const lines = [`# Handoff: ${name}`, `Updated ${state.updated_at} by ${state.updated_by || 'unknown'}`, ''];
  if (state.goal) lines.push(`**Goal:** ${state.goal}`);
  if (state.status) lines.push(`**Status:** ${state.status}`);
  if (state.last) lines.push(`**Last action:** ${state.last}`);
  if (state.run) lines.push(`**Run/test:** ${state.run}`);
  section(lines, 'Next', state.next, true);
  section(lines, 'Blockers', state.blockers);
  section(lines, 'Decisions', state.decisions);
  section(lines, 'Done (recent)', (state.done ?? []).slice(-10).reverse());
  return `${lines.join('\n')}\n`;
}

const MARK = { todo: '[ ]', doing: '[~]', done: '[x]' };

function renderBoard(tasks) {
  return `${['# Board', '', ...tasks.map((task) => `- ${MARK[task.status] ?? '[ ]'} ${task.text}`)].join('\n')}\n`;
}

// One checkpoint write at a time per project. Without this, two clients that checkpoint at
// the same moment read the same state.json and one of the two updates silently disappears.
const chains = new Map();

function serialize(key, fn) {
  const previous = chains.get(key) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const tail = run.catch(() => {}).then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  chains.set(key, tail);
  return run;
}

function humanAge(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

// What the next AI needs to know about the age of the handoff and about recent writers.
function stateNotes(state) {
  if (!state.updated_at) return [];
  const age = Date.now() - Date.parse(state.updated_at);
  if (!Number.isFinite(age)) return [];
  const notes = [
    `Checkpoint ${humanAge(age)} ago by ${state.updated_by || 'unknown'} (updated_at: ${state.updated_at}).`,
  ];
  if (age > config.staleHandoffHours * 3600_000) {
    notes.push(
      `This handoff is older than ${config.staleHandoffHours}h: check the files and the git state before trusting "Next".`,
    );
  } else if (age < config.lockTtlMs) {
    notes.push(
      'Recent checkpoint: if two AI clients are connected, let one finish instead of both editing.',
    );
  }
  return notes;
}

// Work the previous AI did after its last checkpoint (or before it ever wrote one), taken from the audit log.
// This is what makes a handoff survive an AI that ran out of tokens without saying goodbye.
async function recentActivity(dir, since) {
  let text = '';
  try {
    const handle = await fsp.open(path.join(config.logDir, 'audit.jsonl'), 'r');
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, 600 * 1024);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      text = buffer.toString('utf8');
    } finally {
      await handle.close();
    }
  } catch {
    return [];
  }

  const projectNorm = dir.replace(/\\/g, '/').toLowerCase();
  const base = path.basename(dir).toLowerCase();
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!ACTIVITY_TOOLS.has(entry.tool) || entry.ok === false) continue;
    if (since && entry.ts <= since) continue;
    const args = String(entry.args ?? '').replace(/\\\\/g, '/').toLowerCase();
    if (!args.includes(projectNorm) && !args.includes(`${base}/`)) continue;
    out.push(`${entry.ts.slice(5, 16).replace('T', ' ')} ${entry.tool} ${String(entry.args).slice(0, 110)}`);
  }
  return out.slice(-12);
}

async function resolveProject(inputPath) {
  const dir = resolveInside(inputPath);
  const stat = await fsp.stat(dir);
  if (!stat.isDirectory()) throw new Error(`${toRelative(dir)} is a file, not a project folder.`);
  return dir;
}

export function registerProjectTools(server) {
  server.registerTool(
    'project_open',
    {
      title: 'Open project (handoff)',
      description:
        'Call this first when you start on a project folder. One compact answer: how old the handoff is and who wrote it, the handoff itself (goal, status, next steps, blockers), the board, the recent log, file/command activity since the last checkpoint, and git branch, commits and changes. Read-only. Keep updated_at: pass it as since to project_checkpoint to detect another AI writing in between.',
      inputSchema: {
        path: z.string().default('.').describe('Project folder.'),
        log_lines: z.number().int().min(0).max(50).default(8).describe('How many recent log lines to include.'),
      },
      annotations: { readOnlyHint: true },
    },
    tool('project_open', async ({ path: inputPath, log_lines }) => {
      const dir = await resolveProject(inputPath);
      const store = path.join(dir, STORE);
      const state = await loadState(store);
      const handoff = (await readText(path.join(store, 'HANDOFF.md'))).trim();
      const board = (await readText(path.join(store, 'board.md'))).trim();
      const log = (await readText(path.join(store, 'log.md'))).trim().split('\n').filter(Boolean);

      const branch = (await git(dir, ['branch', '--show-current'])).trim();
      const commits = await git(dir, ['log', '--oneline', '-3']);
      const changes = (await git(dir, ['status', '--short'])).split('\n').filter(Boolean);
      const activity = await recentActivity(dir, state.updated_at);

      const parts = [`# ${path.basename(dir)}${branch ? ` @ ${branch}` : ''}`];
      const notes = stateNotes(state);
      if (notes.length) parts.push(notes.join('\n'));
      parts.push(
        handoff || '(no handoff yet: call project_checkpoint after your first finished sub-task)',
      );
      if (board) parts.push(board);
      if (log_lines > 0 && log.length) parts.push(`## Recent log\n${log.slice(-log_lines).join('\n')}`);
      if (activity.length) {
        parts.push(
          `## Activity since last checkpoint (from audit log)\n${activity.join('\n')}`,
        );
      }
      if (commits || changes.length) {
        const shown = changes.slice(0, 15);
        const more = changes.length > shown.length ? `\n... +${changes.length - shown.length} more` : '';
        parts.push(
          `## Git\n${commits}${shown.length ? `\n\nChanged (${changes.length}):\n${shown.join('\n')}${more}` : '\n\nWorking tree clean.'}`,
        );
      }
      return ok(parts.join('\n\n'));
    }),
  );

  if (!config.writeEnabled) return;

  server.registerTool(
    'project_checkpoint',
    {
      title: 'Save project checkpoint (handoff)',
      description:
        'Save where the work stands so another AI (or you in a new chat) can continue. Call it after every finished sub-task, not only at the end: you may run out of tokens without warning. Writes .mymcp/ in the project folder and keeps it out of git through .git/info/exclude. Lists you omit are left as they were; next, blockers and tasks replace the old list when given. Pass since with the updated_at from project_open to refuse a checkpoint when another AI wrote in between.',
      inputSchema: {
        path: z.string().default('.').describe('Project folder.'),
        summary: z.string().min(3).max(400).describe('One line: what you just did.'),
        agent: z.string().max(60).default('ai').describe('Who you are, e.g. "claude-web", "chatgpt", "gemini".'),
        since: z
          .string()
          .max(40)
          .optional()
          .describe(
            'Optional optimistic check: the updated_at value you saw in project_open. If the handoff changed since then, the checkpoint is refused so you can re-read it.',
          ),
        goal: z.string().max(600).optional().describe('What the project or current job is for.'),
        status: z.string().max(600).optional().describe('Overall state right now.'),
        run: z.string().max(400).optional().describe('How to run or test it.'),
        done: z.array(z.string().max(300)).max(30).optional().describe('Things finished (appended).'),
        next: z.array(z.string().max(300)).max(30).optional().describe('Next steps in order (replaces the list).'),
        blockers: z.array(z.string().max(300)).max(30).optional().describe('Open problems (replaces the list; [] clears).'),
        decisions: z.array(z.string().max(300)).max(30).optional().describe('Decisions worth keeping (appended).'),
        tasks: z
          .array(
            z.object({
              text: z.string().min(1).max(300),
              status: z.enum(['todo', 'doing', 'done']).default('todo'),
            }),
          )
          .max(60)
          .optional()
          .describe('Board tasks (replaces the board).'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    tool('project_checkpoint', async (input) => {
      const dir = await resolveProject(input.path);
      const store = resolveInside(path.join(dir, STORE));
      await fsp.mkdir(store, { recursive: true });

      // Serialize read-merge-write per project so two simultaneous checkpoints cannot lose one.
      return serialize(dir, async () => {
        const previous = await loadState(store);

        if (input.since && previous.updated_at && input.since !== previous.updated_at) {
          throw new Error(
            `handoff changed since you opened it (you saw ${input.since}; now ${previous.updated_at} by ${previous.updated_by || 'unknown'}). Call project_open again and redo this checkpoint.`,
          );
        }

        const notes = [];
        if (previous.updated_at && previous.updated_by && previous.updated_by !== input.agent) {
          const age = Date.now() - Date.parse(previous.updated_at);
          if (Number.isFinite(age) && age < config.lockTtlMs) {
            notes.push(
              `warning: ${previous.updated_by} checkpointed ${humanAge(age)} ago; if you are both working, stop and let one finish.`,
            );
          }
        }

        const state = mergeState(previous, input);
        const handoff = renderHandoff(path.basename(dir), state);
        await writeAtomic(path.join(store, 'state.json'), JSON.stringify(state, null, 2));
        await writeAtomic(path.join(store, 'HANDOFF.md'), handoff);
        if (state.tasks?.length) await writeAtomic(path.join(store, 'board.md'), renderBoard(state.tasks));

        const logFile = path.join(store, 'log.md');
        const logLines = (await readText(logFile)).split('\n').filter(Boolean);
        logLines.push(`${state.updated_at.slice(0, 16).replace('T', ' ')}Z | ${input.agent} | ${state.last}`);
        await writeAtomic(logFile, `${logLines.slice(-MAX_LOG_LINES).join('\n')}\n`);

        const excluded = await ensureExcluded(dir);
        const lines = [
          `checkpoint saved: ${toRelative(store)}/HANDOFF.md (${Buffer.byteLength(handoff)} bytes); updated_at: ${state.updated_at}; git-exclude: ${excluded ? 'yes, .mymcp/ will not be committed' : 'n/a (not a git repository)'}`,
          ...notes,
        ];
        return ok(lines.join('\n'));
      });
    }),
  );
}
