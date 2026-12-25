import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { findExecutable } from '../platform.js';
import { normalizeNotification } from './format.js';
import { createWindowsNotifier } from './windows.js';
import { createLinuxNotifier } from './linux.js';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIN_INTERVAL_MS = 2000;
const DEDUPE_WINDOW_MS = 15_000;
const MAX_PER_MINUTE = 12;

function unsupportedNotifier() {
  return {
    async send() {
      return {
        delivered: false,
        reason: 'unsupported_platform',
        hints: ['Notifikasi desktop didukung di Windows dan Linux.'],
      };
    },
  };
}

export function createNotifier({
  platform = process.platform,
  enabled = true,
  spawnFn = spawn,
  findExecutableFn = findExecutable,
  root = DEFAULT_ROOT,
  now = () => Date.now(),
  minIntervalMs = MIN_INTERVAL_MS,
  dedupeWindowMs = DEDUPE_WINDOW_MS,
  maxPerMinute = MAX_PER_MINUTE,
} = {}) {
  const adapter =
    platform === 'win32'
      ? createWindowsNotifier({ root, spawnFn })
      : platform === 'linux'
        ? createLinuxNotifier({ findExecutableFn, spawnFn })
        : unsupportedNotifier();
  const recent = new Map();
  let lastAttemptAt = 0;
  let minuteStart = 0;
  let minuteCount = 0;

  async function send(input) {
    if (!enabled) return { delivered: false, reason: 'disabled' };

    let model;
    try {
      model = normalizeNotification(input);
    } catch (error) {
      return { delivered: false, reason: 'invalid_payload', detail: error?.message ?? String(error) };
    }

    const timestamp = now();
    for (const [key, at] of recent) {
      if (timestamp - at >= dedupeWindowMs) recent.delete(key);
    }
    const key = [model.ai, model.conversation, model.status, model.summary].join('\u0000');
    if (recent.has(key)) return { delivered: false, reason: 'duplicate' };
    if (lastAttemptAt && timestamp - lastAttemptAt < minIntervalMs) {
      return { delivered: false, reason: 'rate_limited' };
    }
    if (timestamp - minuteStart >= 60_000) {
      minuteStart = timestamp;
      minuteCount = 0;
    }
    if (minuteCount >= maxPerMinute) {
      return { delivered: false, reason: 'rate_limited' };
    }

    lastAttemptAt = timestamp;
    minuteCount += 1;
    recent.set(key, timestamp);

    const iconPath = path.join(root, 'assets', 'notify', model.iconFile);
    const exists = fs.existsSync(iconPath);
    let result;
    try {
      result = await adapter.send(model, { iconPath: exists ? iconPath : null });
    } catch (error) {
      result = { delivered: false, reason: 'adapter_error', detail: error?.message ?? String(error) };
    }
    return { ...result, ai: model.ai, status: model.status };
  }

  return { send };
}
