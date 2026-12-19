import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { config, realRoot } from './config.js';

export const requestContext = new AsyncLocalStorage();

const SECRET_PATTERNS = [
  /^\.git$/i,
  /^\.ssh$/i,
  /^\.aws$/i,
  /^\.azure$/i,
  /^\.kube$/i,
  /^\.gnupg$/i,
  /^\.git-credentials$/i,
  /^\.npmrc$/i,
  /^\.netrc$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|pfx|p12|kdbx)$/i,
  /^credentials(\.json)?$/i,
  /^wallet\.dat$/i,
  /^Cookies$/i,
  /^Login Data$/i,
  /^Local State$/i,
  /^NTUSER\.DAT$/i,
  /^\.env(\..*)?$/i,
];

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.cache',
  'dist',
  'build',
  'coverage',
  'logs',
  '$RECYCLE.BIN',
  'System Volume Information',
]);

export class SecurityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SecurityError';
  }
}

function assertInside(relative) {
  if (relative === '') return;
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
    throw new SecurityError('Path is outside the sandbox root.');
  }
}

function firstExistingAncestor(target) {
  let current = target;
  for (;;) {
    try {
      fs.lstatSync(current);
      return current;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
}

function realpathLoose(target) {
  try {
    return fs.realpathSync.native(target);
  } catch {
    const existing = firstExistingAncestor(target);
    const real = fs.realpathSync.native(existing);
    const rest = path.relative(existing, target);
    return rest ? path.join(real, rest) : real;
  }
}

export function isIgnoredName(name) {
  return IGNORED_DIRS.has(name);
}

// Windows ignores trailing dots and spaces when resolving a path component,
// so ".env " or "id_rsa." can open the real ".env" / "id_rsa". Normalize before matching.
function normalizeSegment(segment) {
  return segment.replace(/[ .]+$/g, '');
}

export function isSecretPath(target) {
  if (config.allowSecrets) return false;
  const relative = path.relative(realRoot, target);
  const segments = relative.split(path.sep).filter(Boolean);
  return segments.some((segment) => {
    const normalized = normalizeSegment(segment);
    if (!normalized) return false;
    return SECRET_PATTERNS.some((pattern) => pattern.test(normalized));
  });
}

export function resolveInside(input) {
  const raw = String(input ?? '.').trim() || '.';
  const allowOutside = config.allowOutsideRoot;

  // UNC/network shares are always blocked; this mode opens local filesystem access.
  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    throw new SecurityError('UNC paths are not allowed.');
  }

  const target = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(realRoot, raw);

  // Reject NTFS alternate data streams (C:\folder\file.txt:hidden). Colons are legal in
  // POSIX filenames, so only Windows needs this check.
  if (process.platform === 'win32') {
    const withoutDrive = target.slice(2);
    if (withoutDrive.includes(':')) {
      throw new SecurityError('Alternate data streams are not allowed.');
    }
  }

  const real = realpathLoose(target);

  if (!allowOutside) {
    assertInside(path.relative(realRoot, target));
    assertInside(path.relative(realRoot, real));
  }

  if (isSecretPath(real)) {
    throw new SecurityError('Access blocked by the secret-file policy.');
  }

  return real;
}

export function toRelative(target) {
  return path.relative(realRoot, target).split(path.sep).join('/') || '.';
}

export async function audit(entry) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n';
  await fsp.mkdir(config.logDir, { recursive: true });
  await fsp.appendFile(path.join(config.logDir, 'audit.jsonl'), line, 'utf8');
}

export function auditSafe(entry) {
  audit(entry).catch(() => {});
}

const SECRET_KEY_PATTERN = /^(token|.*_token|api[_-]?key|secret|.*_secret|password|passwd|authorization|cookie|client_secret|private_key)$/i;

function redactArgs(value, depth = 0) {
  if (depth > 6) return '[depth-limit]';
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactArgs(item, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    output[key] = SECRET_KEY_PATTERN.test(key) ? '[redacted]' : redactArgs(item, depth + 1);
  }
  return output;
}

export function summarizeArgs(args) {
  try {
    const text = JSON.stringify(redactArgs(args ?? {}));
    return text.length > 400 ? `${text.slice(0, 400)}…` : text;
  } catch {
    return '[unserializable]';
  }
}

const buckets = new Map();

export function rateLimit(ip, limit = config.rateLimitPerMinute) {
  const key = ip || 'unknown';
  const now = Date.now();
  let bucket = buckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + 60_000 };
    buckets.set(key, bucket);
  }

  bucket.count += 1;

  if (buckets.size > 5000) {
    for (const [candidate, value] of buckets) {
      if (value.resetAt <= now) buckets.delete(candidate);
    }
  }

  return bucket.count <= limit;
}
