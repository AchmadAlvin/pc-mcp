// Spawn a helper without a shell, optionally write stdin, and always settle within a timeout.

const MAX_STDERR_CHARS = 2000;

export function runCommand(
  spawnFn,
  command,
  args,
  { input = null, timeoutMs = 5000, windowsHide = true } = {},
) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnFn(command, args, {
        stdio: [input == null ? 'ignore' : 'pipe', 'ignore', 'pipe'],
        windowsHide,
      });
    } catch (error) {
      resolve({ ok: false, code: null, error: error?.message ?? String(error), stderr: '' });
      return;
    }

    let settled = false;
    let stderr = '';
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // child already exited
      }
      finish({ ok: false, code: null, error: 'timeout', stderr });
    }, timeoutMs);

    child.stderr?.on?.('data', (chunk) => {
      if (stderr.length < MAX_STDERR_CHARS) stderr += String(chunk);
    });
    child.on?.('error', (error) => {
      finish({ ok: false, code: null, error: error?.message ?? String(error), stderr });
    });
    child.on?.('close', (code) => {
      const ok = code === 0;
      finish({
        ok,
        code,
        error: ok ? '' : `exit_code_${code ?? 'unknown'}`,
        stderr: stderr.trim().slice(0, MAX_STDERR_CHARS),
      });
    });

    if (input != null && child.stdin) {
      child.stdin.on?.('error', () => {});
      try {
        child.stdin.end(input, 'utf8');
      } catch (error) {
        finish({ ok: false, code: null, error: error?.message ?? String(error), stderr });
      }
    }
  });
}
