import { spawn, execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import { z } from 'zod';
import { config } from '../config.js';
import { isWindows, findExecutable } from '../platform.js';
import { resolveInside, toRelative, SecurityError } from '../safety.js';
import { json, tool } from '../result.js';

const MAX_OUTPUT_CHARS = 512 * 1024;

// Make PowerShell write UTF-8 (the default is an OEM code page that garbles non-ASCII text).
const UTF8_PRELUDE = '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$OutputEncoding=[Console]::OutputEncoding;';

const SHELL_LABEL = isWindows ? 'PowerShell' : 'bash';

// Guardrail, not a sandbox. These patterns block the most catastrophic commands.
// The real boundary is MCP_MODE: do not hand a restricted job to an AI in unrestricted mode.
const DENY_PATTERNS = [
  // Windows
  /\bformat(\.com)?\s+[a-z]:/i,
  /\bdiskpart\b/i,
  /\bbcdedit\b/i,
  /\bvssadmin\s+delete\b/i,
  /\bcipher\s+\/w\b/i,
  /\breg\s+delete\s+.*hklm/i,
  /\bnet\s+user\s+.*\/delete/i,
  /\b(del|erase)\s+\/[fsq].*[a-z]:\\?\s*$/i,
  /\brmdir\s+\/s\s+\/q\s+[a-z]:\\?\s*$/i,
  /\bremove-item\b.*(-recurse|\/r\b).*\b[a-z]:[\\/]\s*$/i,
  /\btakeown\b.*\/r\b/i,
  /\bicacls\b.*[a-z]:\\\s+\/reset\b/i,
  // Cross-platform / POSIX
  /\b(shutdown|restart-computer|stop-computer)\b/i,
  /\breboot\b|\bpoweroff\b|\bhalt\b|\binit\s+[06]\b/i,
  /\brm\s+(?:-[a-z]*r[a-z]*|--recursive)\b[^|;&\n]*\s\/(?:\*|\s|$)/i,
  /\bmkfs(\.\w+)?\b/i,
  /\bwipefs\b/i,
  /\bdd\b[^|;&\n]*\bof=\/dev\/(?:sd|nvme|hd|vd|mmcblk|disk)/i,
  />\s*\/dev\/(?:sd|nvme|hd|vd|mmcblk)\w*/i,
  /\bchmod\s+(?:-R\s+)?0?777\s+\/(?:\s|$)/i,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;?\s*:/,
];

function checkCommand(command) {
  if (command.length > 8000) throw new SecurityError('Command is longer than 8000 characters.');
  for (const pattern of DENY_PATTERNS) {
    if (pattern.test(command)) {
      throw new SecurityError(`Command blocked by the safety policy (matched ${pattern}).`);
    }
  }
}

function sanitizedEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/TOKEN|SECRET|PASSWORD|API_KEY|CREDENTIAL/i.test(key)) continue;
    env[key] = value;
  }
  return env;
}

function shellInvocation(command) {
  if (isWindows) {
    return {
      file: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', UTF8_PRELUDE + command],
    };
  }
  const bash = findExecutable(['bash']);
  if (bash) return { file: bash, args: ['-c', command] };
  return { file: findExecutable(['sh']) || '/bin/sh', args: ['-c', command] };
}

function killTree(pid) {
  if (!isWindows) {
    // The child is spawned detached, so -pid addresses its whole process group.
    const signalGroup = (signal) => {
      try {
        process.kill(-pid, signal);
      } catch {
        try {
          process.kill(pid, signal);
        } catch {
          // already gone
        }
      }
    };
    signalGroup('SIGTERM');
    const force = setTimeout(() => signalGroup('SIGKILL'), 1500);
    force.unref?.();
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
  });
}

export function registerShellTools(server) {
  server.registerTool(
    'shell_run',
    {
      title: 'Run shell command',
      description: isWindows
        ? 'Run a PowerShell command on the Windows PC. Working directory defaults to the sandbox root. Runs with the same user privileges as the server, so it is NOT limited to the sandbox. Returns exit_code, stdout, stderr (UTF-8). Default timeout 60s (max 300s). Catastrophic commands (format, diskpart, bcdedit, shutdown, registry mass-delete) are blocked.'
        : 'Run a bash command on this PC. Working directory defaults to the sandbox root. Runs with the same user privileges as the server, so it is NOT limited to the sandbox. Returns exit_code, stdout, stderr (UTF-8). Default timeout 60s (max 300s). Catastrophic commands (rm -rf /, mkfs, dd to a disk device, shutdown/reboot) are blocked.',
      inputSchema: {
        command: z.string().min(1).describe(`${SHELL_LABEL} command to execute.`),
        cwd: z.string().default('.').describe('Working folder relative to the sandbox root.'),
        timeout_ms: z.number().int().min(1000).max(300_000).optional().describe('Timeout in milliseconds.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    tool('shell_run', async ({ command, cwd, timeout_ms }) => {
      checkCommand(command);

      const workdir = resolveInside(cwd);
      const stat = await fsp.stat(workdir).catch(() => null);
      if (!stat?.isDirectory()) throw new Error(`${toRelative(workdir)} is not a folder.`);

      const timeout = Math.min(timeout_ms ?? config.shellTimeoutMs, 300_000);
      const started = Date.now();

      return new Promise((resolve, reject) => {
        const invocation = shellInvocation(command);
        const child = spawn(invocation.file, invocation.args, {
          cwd: workdir,
          env: sanitizedEnv(),
          windowsHide: true,
          detached: !isWindows,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        // setEncoding keeps multi-byte characters intact when they straddle two chunks.
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');

        let stdout = '';
        let stderr = '';
        let truncated = false;
        let timedOut = false;

        const collect = (text, isErr) => {
          if (isErr) {
            if (stderr.length < MAX_OUTPUT_CHARS) stderr += text;
            else truncated = true;
          } else if (stdout.length < MAX_OUTPUT_CHARS) stdout += text;
          else truncated = true;
        };

        child.stdout.on('data', (chunk) => collect(chunk, false));
        child.stderr.on('data', (chunk) => collect(chunk, true));

        const timer = setTimeout(async () => {
          timedOut = true;
          await killTree(child.pid);
        }, timeout);

        child.on('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });

        child.on('close', (code) => {
          clearTimeout(timer);
          // The caller already knows its command and cwd, so they are not echoed back.
          resolve(
            json({
              exit_code: code,
              ...(timedOut ? { timed_out: true } : {}),
              ...(truncated ? { stdout_truncated: true } : {}),
              duration_ms: Date.now() - started,
              stdout,
              ...(stderr ? { stderr } : {}),
            }),
          );
        });
      });
    }),
  );
}
