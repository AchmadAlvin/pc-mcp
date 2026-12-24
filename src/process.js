import { execFile } from 'node:child_process';

export const isWindows = process.platform === 'win32';

// Child processes inherit the server environment minus anything that looks like a secret.
export function sanitizedEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/TOKEN|SECRET|PASSWORD|API_KEY|CREDENTIAL/i.test(key)) continue;
    env[key] = value;
  }
  return env;
}

export function killTree(pid) {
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
