import fs from 'node:fs';
import path from 'node:path';

export const platform = process.platform;
export const isWindows = platform === 'win32';
export const isMac = platform === 'darwin';
export const isLinux = platform === 'linux';

// Find the first executable with one of the given names on PATH (or an absolute path).
// Used for optional Linux tools (browser, screenshot backends) without spawning a shell.
export function findExecutable(names) {
  const list = Array.isArray(names) ? names : [names];
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const extensions = isWindows
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];

  for (const name of list) {
    if (!name) continue;
    if (name.includes('/') || name.includes('\\')) {
      try {
        const stat = fs.statSync(name);
        if (stat.isFile() && (isWindows || (stat.mode & 0o111) !== 0)) return name;
      } catch {
        // not present
      }
      continue;
    }
    for (const dir of dirs) {
      for (const extension of extensions) {
        const filename = isWindows && !path.extname(name) ? `${name}${extension}` : name;
        const candidate = path.join(dir, filename);
        try {
          const stat = fs.statSync(candidate);
          if (stat.isFile() && (isWindows || (stat.mode & 0o111) !== 0)) return candidate;
        } catch {
          // keep looking
        }
      }
    }
  }
  return null;
}
