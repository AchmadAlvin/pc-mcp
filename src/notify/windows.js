import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { windowsToastContent } from './format.js';
import { runCommand } from './run.js';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function defaultPowerShellPath() {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR;
  return systemRoot
    ? path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
}

export function createWindowsNotifier({
  root = DEFAULT_ROOT,
  spawnFn = spawn,
  timeoutMs = 5000,
  powershellPath = defaultPowerShellPath(),
} = {}) {
  const scriptPath = path.join(root, 'scripts', 'notify-windows.ps1');

  return {
    async send(model, { iconPath = null } = {}) {
      const content = windowsToastContent(model);
      const payload = JSON.stringify({
        title: content.title,
        lines: content.lines,
        duration: content.duration,
        iconPath: iconPath || '',
      });
      const result = await runCommand(
        spawnFn,
        powershellPath,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { input: payload, timeoutMs, windowsHide: true },
      );
      if (result.ok) return { delivered: true, channel: 'windows-toast' };
      return {
        delivered: false,
        channel: 'windows-toast',
        reason: result.error === 'timeout' ? 'timeout' : 'toast_failed',
        detail: result.error === 'timeout' ? 'PowerShell toast helper timed out.' : result.stderr || result.error,
      };
    },
  };
}
