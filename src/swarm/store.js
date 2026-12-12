import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';

const statePath = path.join(config.swarmDataDir, 'state.json');

const EMPTY = {
  version: 1,
  agents: {},
  jobs: {},
  tasks: {},
  messages: [],
  events: [],
  paused: false,
  updatedAt: null,
};

let state = null;
let writeChain = Promise.resolve();

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

async function load() {
  if (state) return state;
  await fsp.mkdir(config.swarmDataDir, { recursive: true });
  try {
    const raw = await fsp.readFile(statePath, 'utf8');
    const parsed = JSON.parse(raw);
    state = {
      ...clone(EMPTY),
      ...parsed,
      agents: parsed.agents || {},
      jobs: parsed.jobs || {},
      tasks: parsed.tasks || {},
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      events: Array.isArray(parsed.events) ? parsed.events : [],
    };
  } catch {
    state = clone(EMPTY);
    await persist(state);
  }
  return state;
}

async function persist(snapshot) {
  snapshot.updatedAt = new Date().toISOString();
  await fsp.mkdir(config.swarmDataDir, { recursive: true });
  const temp = `${statePath}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(snapshot, null, 2), 'utf8');
  await fsp.rename(temp, statePath);
}

async function mutate(fn) {
  const run = async () => {
    const current = await load();
    const draft = clone(current);
    const result = await fn(draft);
    if (draft.events.length > 5000) draft.events = draft.events.slice(-5000);
    if (draft.messages.length > 5000) draft.messages = draft.messages.slice(-5000);
    await persist(draft);
    state = draft;
    return result;
  };
  writeChain = writeChain.then(run, run);
  return writeChain;
}

export async function readState() {
  const current = await load();
  return clone(current);
}

export async function readSwarmStatus() {
  const current = await load();
  const jobs = Object.values(current.jobs);
  const tasks = Object.values(current.tasks);
  const count = (status) => tasks.filter((task) => task.status === status).length;
  return {
    path: statePath,
    version: current.version,
    paused: current.paused,
    updatedAt: current.updatedAt,
    counts: {
      agents: Object.keys(current.agents).length,
      jobs: jobs.length,
      tasks: tasks.length,
      queued: count('queued'),
      running: count('running'),
      succeeded: count('succeeded'),
      failed: count('failed'),
      cancelled: count('cancelled'),
    },
    jobs: jobs.slice(-20).map((job) => ({
      job_id: job.job_id,
      status: job.status,
      goal: job.goal,
      created_at: job.created_at,
      updated_at: job.updated_at,
    })),
  };
}

export { clone, mutate, newId, statePath };
