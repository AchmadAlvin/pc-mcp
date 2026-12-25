import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const projectRoot = path.resolve(__dirname, '..');
export const version = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')).version;

// Launcher preference set by `baton rasah takon` (marker present) and cleared by `baton takon`.
// It is read on every MCP initialize, so a new chat picks it up without restarting the server.
export const rasahTakonMarker = path.join(projectRoot, '.baton-rasah-takon');
export function isAskBeforeUseEnabled() {
  return !fs.existsSync(rasahTakonMarker);
}

dotenv.config({ path: path.join(projectRoot, '.env') });

function numberFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

// Mode presets. Any individual MCP_* switch in .env overrides the preset for that switch only.
export const PROFILES = {
  restricted: { write: false, shell: false, browser: false, outside: false, secrets: false, screen: false },
  standard: { write: true, shell: true, browser: true, outside: false, secrets: false, screen: false },
  unrestricted: { write: true, shell: true, browser: true, outside: true, secrets: true, screen: true },
};

// An unset MCP_MODE falls back to "restricted", so an old or half-configured .env never gains
// shell or write access by accident.
const profileName = (process.env.MCP_MODE || 'restricted').trim().toLowerCase();

// Lite exposes two small tools (baton, grill_ask) and routes every
// other capability through baton({command, args}). Full is the legacy 1-tool-per-capability list.
const toolMode = (process.env.MCP_TOOL_MODE || 'lite').trim().toLowerCase();
if (toolMode !== 'lite' && toolMode !== 'full') {
  console.error(`[pc-mcp] Unknown MCP_TOOL_MODE "${toolMode}". Use "lite" or "full".`);
  process.exit(1);
}
const profile = PROFILES[profileName];
if (!profile) {
  console.error(`[pc-mcp] Unknown MCP_MODE "${profileName}". Use one of: ${Object.keys(PROFILES).join(', ')}.`);
  process.exit(1);
}

function flag(name, fallback) {
  const raw = (process.env[name] ?? '').trim();
  return raw === '' ? fallback : raw === '1';
}

const effective = {
  write: flag('MCP_ENABLE_WRITE', profile.write),
  shell: flag('MCP_ENABLE_SHELL', profile.shell),
  browser: flag('MCP_ENABLE_BROWSER', profile.browser),
  outside: flag('MCP_ALLOW_OUTSIDE_ROOT', profile.outside),
  secrets: flag('MCP_ALLOW_SECRETS', profile.secrets),
  screen: flag('MCP_ENABLE_SCREEN', profile.screen),
};

export const config = {
  name: (process.env.MCP_NAME || 'Baton').trim() || 'Baton',
  toolMode,
  host: process.env.HOST || '127.0.0.1',
  port: numberFromEnv('PORT', 8787),
  token: process.env.MCP_TOKEN || '',
  root: path.resolve(process.env.MCP_ROOT || path.join(projectRoot, 'workspace')),
  maxOutputChars: numberFromEnv('MAX_OUTPUT_CHARS', 24000),
  maxReadBytes: numberFromEnv('MAX_READ_BYTES', 2 * 1024 * 1024),
  maxListEntries: numberFromEnv('MAX_LIST_ENTRIES', 500),
  rateLimitPerMinute: numberFromEnv('RATE_LIMIT_PER_MINUTE', 120),
  allowSecrets: effective.secrets,
  allowOutsideRoot: effective.outside,
  jsonResponse: process.env.MCP_JSON_RESPONSE !== '0',
  notifyEnabled: flag('MCP_NOTIFY', true),
  publicHost: (process.env.PUBLIC_HOST || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
  grillTtlMs: numberFromEnv('MCP_GRILL_TTL_MS', 24 * 3600_000),
  grillOpenLocal: process.env.MCP_GRILL_OPEN_LOCAL !== '0',
  logDir: path.resolve(process.env.MCP_LOG_DIR || path.join(projectRoot, 'logs')),
  // Concurrency hints for the handoff board: a checkpoint younger than this is treated as
  // "someone may still be typing", and a handoff older than staleHandoffHours gets a warning.
  lockTtlMs: numberFromEnv('MCP_LOCK_TTL_MS', 120_000),
  staleHandoffHours: numberFromEnv('MCP_STALE_HOURS', 12),
  // fs_edit keeps this many backups per file; older ones are pruned to keep logs/ bounded.
  backupKeep: Math.max(1, Math.floor(numberFromEnv('MCP_BACKUP_KEEP', 10))),
  writeEnabled: effective.write,
  shellEnabled: effective.shell,
  browserEnabled: effective.browser,
  screenEnabled: effective.screen,
  browserHeadless: process.env.MCP_BROWSER_HEADLESS === '1',
  browserProfile: path.resolve(
    process.env.MCP_BROWSER_PROFILE ||
      (process.platform === 'win32'
        ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.pc-mcp'), 'pc-mcp', 'browser-profile')
        : process.platform === 'darwin'
          ? path.join(os.homedir(), 'Library', 'Application Support', 'pc-mcp', 'browser-profile')
          : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'pc-mcp', 'browser-profile')),
  ),
  browserTimeoutMs: numberFromEnv('MCP_BROWSER_TIMEOUT_MS', 30_000),
  maxWriteBytes: numberFromEnv('MAX_WRITE_BYTES', 1_500_000),
  shellTimeoutMs: numberFromEnv('MCP_SHELL_TIMEOUT_MS', 60_000),
  // Owner-installed CLI bridge (CLI-Anything packages or local CLIs). The manifest is local-only
  // state, not shipped in the repo; remote MCP clients can only run aliases listed there.
  cliRegistryFile: path.resolve(process.env.MCP_CLI_REGISTRY || path.join(projectRoot, 'cli-registry.json')),
  cliEnvsDir: path.resolve(process.env.MCP_CLI_ENVS_DIR || path.join(projectRoot, 'cli-envs')),
  // Screenshots are downscaled and sent as JPEG so they stay small enough for web AI clients.
  imageMaxWidth: numberFromEnv('MCP_IMAGE_MAX_WIDTH', 1568),
  imageQuality: Math.min(95, numberFromEnv('MCP_IMAGE_QUALITY', 75)),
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

const customized = Object.keys(effective).some((key) => effective[key] !== profile[key]);
export const mode = customized ? `${profileName}+custom` : profileName;
