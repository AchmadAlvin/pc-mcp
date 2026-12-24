import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { config, projectRoot } from './config.js';
import { resolveInside, toRelative } from './safety.js';
import { sanitizedEnv, killTree } from './process.js';

const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,40}$/i;
const MAX_OUTPUT_CHARS = 512 * 1024;

export function normalizeCliName(raw) {
  const name = String(raw ?? '').trim().toLowerCase();
  if (!NAME_PATTERN.test(name)) {
    throw new Error('CLI name must start with a letter/digit and contain only letters, digits, dot, _ or - (max 41 chars).');
  }
  return name;
}

export function loadCliRegistry() {
  try {
    const raw = fs.readFileSync(config.cliRegistryFile, 'utf8');
    const parsed = JSON.parse(raw);
    const clis = parsed?.clis;
    return clis && typeof clis === 'object' && !Array.isArray(clis) ? clis : {};
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    return {};
  }
}

export function saveCliRegistry(clis) {
  fs.mkdirSync(path.dirname(config.cliRegistryFile), { recursive: true });
  const tmp = `${config.cliRegistryFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ clis }, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, config.cliRegistryFile);
}

export function listCliEntries() {
  return Object.values(loadCliRegistry()).sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

export function getCliEntry(rawName) {
  let name;
  try {
    name = normalizeCliName(rawName);
  } catch {
    return null;
  }
  return loadCliRegistry()[name] ?? null;
}

export function resolveCliExecutable(entry) {
  const exe = String(entry?.executable ?? '').trim();
  if (!exe) return '';
  if (path.isAbsolute(exe)) return exe;
  if (exe.includes('/') || exe.includes('\\')) return path.resolve(projectRoot, exe);
  return exe;
}

function readCliHelp(entry) {
  const inline = typeof entry?.help_text === 'string' ? entry.help_text : '';
  const helpFile = typeof entry?.help_file === 'string' ? entry.help_file : '';
  if (helpFile) {
    try {
      const resolved = path.isAbsolute(helpFile) ? helpFile : path.resolve(projectRoot, helpFile);
      return fs.readFileSync(resolved, 'utf8').trim();
    } catch {
      // fall through to inline help
    }
  }
  return inline.trim();
}

export function describeCli(entry) {
  const lines = [];
  lines.push(`${entry.name}${entry.title ? ` - ${entry.title}` : ''}`);
  if (entry.description) lines.push(String(entry.description));
  if (Array.isArray(entry.allowed_subcommands) && entry.allowed_subcommands.length > 0) {
    lines.push(`allowed subcommands: ${entry.allowed_subcommands.join(', ')}`);
  }
  lines.push(`call: baton({command:"cli:${entry.name}", args:{argv:["--json", ...]}})`);
  const help = readCliHelp(entry);
  if (help) lines.push(`help:\n${help.slice(0, 6000)}`);
  return lines.join('\n');
}

function validateArgv(entry, rawArgv) {
  if (!Array.isArray(rawArgv)) {
    throw new Error(`cli:${entry.name}: argv must be an array of strings, e.g. ["--json", "project", "info"].`);
  }
  if (rawArgv.length === 0) {
    throw new Error(`cli:${entry.name}: argv is required (interactive REPL is disabled). Call baton({command:"help", args:{topic:"cli:${entry.name}"}}) for usage.`);
  }
  if (rawArgv.length > 100) {
    throw new Error(`cli:${entry.name}: too many arguments (max 100).`);
  }
  const argv = rawArgv.map((arg) => {
    if (typeof arg !== 'string') throw new Error(`cli:${entry.name}: every argv entry must be a string.`);
    if (arg.length > 4000) throw new Error(`cli:${entry.name}: an argument is longer than 4000 characters.`);
    return arg;
  });
  if (argv.join(' ').length > 16000) {
    throw new Error(`cli:${entry.name}: total argument length is too large.`);
  }
  const allowed = Array.isArray(entry.allowed_subcommands)
    ? entry.allowed_subcommands.map((item) => String(item).toLowerCase()).filter(Boolean)
    : [];
  if (allowed.length > 0) {
    const helpOnly = argv.some((arg) => arg === '--help' || arg === '-h' || arg === '--version');
    const firstSubcommand = argv.find((arg) => !arg.startsWith('-'))?.toLowerCase();
    if (!helpOnly && (!firstSubcommand || !allowed.includes(firstSubcommand))) {
      throw new Error(
        `cli:${entry.name}: subcommand "${firstSubcommand ?? ''}" is not allowed. Allowed: ${allowed.join(', ')}.`,
      );
    }
  }
  return argv;
}

// Runs one owner-registered CLI directly (no shell interpreter) with a timeout, sanitized env and
// capped output. The executable comes from the local manifest; argv comes from the MCP caller.
export async function runRegisteredCli({ name, argv, cwd = '.', timeout_ms }) {
  if (!config.shellEnabled) {
    throw new Error('CLI commands are disabled in this mode (enable shell / standard or unrestricted mode).');
  }
  const entry = getCliEntry(name);
  if (!entry) {
    const installed = listCliEntries().map((item) => item.name);
    throw new Error(
      `Unknown CLI alias "cli:${name}". Installed: ${installed.length ? installed.join(', ') : '(none)'}. ` +
        'The owner can install one locally with: baton cli add <name>',
    );
  }
  const args = validateArgv(entry, argv);
  const workdir = resolveInside(cwd ?? '.');
  const stat = await fsp.stat(workdir).catch(() => null);
  if (!stat?.isDirectory()) throw new Error(`${toRelative(workdir)} is not a folder.`);

  const executable = resolveCliExecutable(entry);
  if (!executable) throw new Error(`cli:${entry.name} has no executable configured.`);
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
    throw new Error(
      `cli:${entry.name} points to ${path.basename(executable)}; Windows .cmd/.bat scripts cannot be spawned directly. ` +
        'Register the real .exe (or node/python with --args-prefix).',
    );
  }
  const argsPrefix = Array.isArray(entry.args_prefix) ? entry.args_prefix.map(String) : [];
  const timeout = Math.min(Number(timeout_ms) || Number(entry.default_timeout_ms) || config.shellTimeoutMs, 300_000);
  const started = Date.now();

  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...argsPrefix, ...args], {
      cwd: workdir,
      env: sanitizedEnv(),
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;

    const collect = (chunk, isErr) => {
      if (isErr) {
        if (stderr.length < MAX_OUTPUT_CHARS) stderr += chunk;
        else truncated = true;
      } else if (stdout.length < MAX_OUTPUT_CHARS) {
        stdout += chunk;
      } else {
        truncated = true;
      }
    };

    child.stdout.on('data', (chunk) => collect(chunk, false));
    child.stderr.on('data', (chunk) => collect(chunk, true));

    const timer = setTimeout(async () => {
      timedOut = true;
      await killTree(child.pid);
    }, timeout);
    timer.unref?.();

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`cli:${entry.name} failed to start: ${error.message}`));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        cli: entry.name,
        exit_code: code,
        ...(timedOut ? { timed_out: true } : {}),
        ...(truncated ? { stdout_truncated: true } : {}),
        duration_ms: Date.now() - started,
        stdout,
        ...(stderr ? { stderr } : {}),
      });
    });
  });
}
