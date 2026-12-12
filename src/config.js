import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const projectRoot = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(projectRoot, '.env') });

function numberFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export const config = {
  host: process.env.HOST || '127.0.0.1',
  port: numberFromEnv('PORT', 8787),
  token: process.env.MCP_TOKEN || '',
  root: path.resolve(process.env.MCP_ROOT || path.join(projectRoot, 'workspace')),
  maxOutputChars: numberFromEnv('MAX_OUTPUT_CHARS', 24000),
  maxReadBytes: numberFromEnv('MAX_READ_BYTES', 2 * 1024 * 1024),
  maxListEntries: numberFromEnv('MAX_LIST_ENTRIES', 500),
  rateLimitPerMinute: numberFromEnv('RATE_LIMIT_PER_MINUTE', 120),
  allowSecrets: process.env.MCP_ALLOW_SECRETS === '1',
  allowOutsideRoot: process.env.MCP_ALLOW_OUTSIDE_ROOT === '1',
  jsonResponse: process.env.MCP_JSON_RESPONSE !== '0',
  logDir: path.join(projectRoot, 'logs'),
  writeEnabled: process.env.MCP_ENABLE_WRITE === '1',
  shellEnabled: process.env.MCP_ENABLE_SHELL === '1',
  browserEnabled: process.env.MCP_ENABLE_BROWSER === '1',
  browserHeadless: process.env.MCP_BROWSER_HEADLESS === '1',
  browserProfile: path.resolve(
    process.env.MCP_BROWSER_PROFILE ||
      path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.pc-mcp'), 'pc-mcp', 'browser-profile'),
  ),
  browserTimeoutMs: numberFromEnv('MCP_BROWSER_TIMEOUT_MS', 30_000),
  maxWriteBytes: numberFromEnv('MAX_WRITE_BYTES', 1_500_000),
  shellTimeoutMs: numberFromEnv('MCP_SHELL_TIMEOUT_MS', 60_000),
  swarmEnabled: process.env.MCP_ENABLE_SWARM === '1',
  swarmDataDir: path.resolve(process.env.SWARM_DATA_DIR || path.join(projectRoot, 'logs', 'swarm')),
  swarmMaxAgents: numberFromEnv('SWARM_MAX_AGENTS', 4),
  swarmMaxConcurrency: numberFromEnv('SWARM_MAX_CONCURRENCY', 2),
  swarmTaskTimeoutMs: numberFromEnv('SWARM_TASK_TIMEOUT_MS', 120_000),
  swarmLeaseMs: numberFromEnv('SWARM_LEASE_MS', 60_000),
  swarmAgentsJson: process.env.SWARM_AGENTS_JSON || '',
};

if (config.token.length < 32) {
  console.error('[pc-mcp] MCP_TOKEN is missing or too short (need at least 32 chars).');
  process.exit(1);
}

if (!fs.existsSync(config.root)) {
  fs.mkdirSync(config.root, { recursive: true });
}

// Real path of the sandbox root, used to defeat junctions/symlinks that point elsewhere.
export const realRoot = fs.realpathSync.native(config.root);

export const mode = config.shellEnabled ? 'read-write + shell' : config.writeEnabled ? 'read-write' : 'read-only';
