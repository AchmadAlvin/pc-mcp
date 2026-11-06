import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { config, realRoot } from '../config.js';
import {
  isIgnoredName,
  isSecretPath,
  resolveInside,
  toRelative,
  SecurityError,
} from '../safety.js';
import { json, ok, tool, formatBytes } from '../result.js';

const execFileAsync = promisify(execFile);

const HIDDEN_PREFIX = '.';

function isHidden(name) {
  return name.startsWith(HIDDEN_PREFIX);
}

function sortEntries(entries) {
  return entries.sort((a, b) => {
    if (a.type !== b.type) {
      if (a.type === 'directory') return -1;
      if (b.type === 'directory') return 1;
    }
    return a.path.localeCompare(b.path);
  });
}

async function listDir(dir, depth, state, includeHidden, out) {
  if (state.truncated) return;

  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (error) {
    out.push({ path: toRelative(dir), type: 'error', error: error.code || error.message });
    return;
  }

  entries = entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  for (const entry of entries) {
    if (out.length >= state.maxEntries) {
      state.truncated = true;
      return;
    }
    if (!includeHidden && isHidden(entry.name)) continue;
    if (isIgnoredName(entry.name)) continue;

    const full = path.join(dir, entry.name);
    if (isSecretPath(full)) continue;

    const rel = toRelative(full);

    if (entry.isSymbolicLink()) {
      out.push({ path: rel, type: 'symlink', note: 'not followed' });
      continue;
    }

    if (entry.isDirectory()) {
      out.push({ path: rel, type: 'directory' });
      if (depth > 1) {
        await listDir(full, depth - 1, state, includeHidden, out);
        if (state.truncated) return;
      }
      continue;
    }

    let stat = null;
    try {
      stat = await fsp.lstat(full);
    } catch {
      // File disappeared between readdir and lstat.
    }

    out.push({
      path: rel,
      type: entry.isFile() ? 'file' : 'other',
      size: stat?.size ?? null,
      sizeHuman: stat ? formatBytes(stat.size) : null,
      modified: stat ? stat.mtime.toISOString() : null,
    });
  }
}

export function registerFsTools(server) {
  server.registerTool(
    'fs_list',
    {
      title: 'List folder',
      description:
        'List files and folders inside the sandbox. Paths are relative to the sandbox root (use "." for the root). Hidden files, node_modules, .git, dist and build folders are skipped unless include_hidden is true. Depth 1 lists only immediate children.',
      inputSchema: {
        path: z.string().default('.').describe('Folder path relative to the sandbox root, or "." for the root.'),
        depth: z.number().int().min(1).max(3).default(1).describe('How many folder levels to list (1-3).'),
        include_hidden: z.boolean().default(false).describe('Include dotfiles and dotfolders.'),
        max_entries: z.number().int().min(1).max(500).default(200).describe('Maximum entries to return.'),
      },
      annotations: { readOnlyHint: true },
    },
    tool('fs_list', async ({ path: inputPath, depth, include_hidden, max_entries }) => {
      const dir = resolveInside(inputPath);
      const stat = await fsp.stat(dir);
      if (!stat.isDirectory()) throw new Error(`${toRelative(dir)} is a file, not a folder.`);

      const state = { maxEntries: Math.min(max_entries, config.maxListEntries), truncated: false };
      const entries = [];
      await listDir(dir, depth, state, include_hidden, entries);
      sortEntries(entries);

      return json({
        path: toRelative(dir),
        depth,
        count: entries.length,
        truncated: state.truncated,
        entries,
      });
    }),
  );

  server.registerTool(
    'fs_stat',
    {
      title: 'File or folder info',
      description:
        'Get type, size, and timestamps for one path inside the sandbox. Set hash=true to also return the SHA-256 of a file (up to 8 MB) as proof of its current content. Read-only.',
      inputSchema: {
        path: z.string().min(1).describe('Path relative to the sandbox root.'),
        hash: z.boolean().default(false).describe('Also return the SHA-256 hash for files up to 8 MB.'),
      },
      annotations: { readOnlyHint: true },
    },
    tool('fs_stat', async ({ path: inputPath, hash }) => {
      const target = resolveInside(inputPath);
      const stat = await fsp.lstat(target);
      const isFile = stat.isFile();

      let sha256 = null;
      if (hash && isFile && stat.size <= 8 * 1024 * 1024) {
        sha256 = crypto.createHash('sha256').update(await fsp.readFile(target)).digest('hex');
      }

      return json({
        path: toRelative(target),
        type: stat.isDirectory() ? 'directory' : isFile ? 'file' : stat.isSymbolicLink() ? 'symlink' : 'other',
        size: stat.size,
        sizeHuman: formatBytes(stat.size),
        modified: stat.mtime.toISOString(),
        created: stat.birthtime.toISOString(),
        readonly: (stat.mode & 0o200) === 0,
        sha256,
      });
    }),
  );

  server.registerTool(
    'fs_read',
    {
      title: 'Read text file',
      description:
        'Read a UTF-8 or UTF-16 text file inside the sandbox. Returns numbered line ranges. Use offset and limit to page through large files. Binary files and files over 2 MB are rejected. Read-only.',
      inputSchema: {
        path: z.string().min(1).describe('File path relative to the sandbox root.'),
        offset: z.number().int().min(0).default(0).describe('Zero-based line to start from.'),
        limit: z.number().int().min(1).max(2000).default(400).describe('Maximum number of lines to return.'),
      },
      annotations: { readOnlyHint: true },
    },
    tool('fs_read', async ({ path: inputPath, offset, limit }) => {
      const target = resolveInside(inputPath);
      const stat = await fsp.stat(target);

      if (!stat.isFile()) throw new Error(`${toRelative(target)} is not a file.`);
      if (stat.size > config.maxReadBytes) {
        throw new Error(
          `File is ${formatBytes(stat.size)}, larger than the ${formatBytes(config.maxReadBytes)} read limit.`,
        );
      }

      const buffer = await fsp.readFile(target);
      let text;

      if (buffer[0] === 0xff && buffer[1] === 0xfe) {
        text = buffer.subarray(2).toString('utf16le');
      } else if (buffer[0] === 0xfe && buffer[1] === 0xff) {
        const swapped = Buffer.from(buffer.subarray(2));
        swapped.swap16();
        text = swapped.toString('utf16le');
      } else if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
        text = buffer.subarray(3).toString('utf8');
      } else {
        const probe = buffer.subarray(0, 8192);
        if (probe.includes(0)) {
          throw new Error('Binary file detected; only text files can be read.');
        }
        text = buffer.toString('utf8');
      }

      const lines = text.split(/\r?\n/);
      const start = Math.min(offset, lines.length);
      const slice = lines.slice(start, start + limit);
      const numbered = slice.map((line, index) => `${start + index + 1}\t${line}`).join('\n');
      const last = start + slice.length;

      return ok(
        `# ${toRelative(target)} | lines ${start + 1}-${last} of ${lines.length} | ${formatBytes(stat.size)}\n` +
          `# modified ${stat.mtime.toISOString()}\n\n${numbered}`,
      );
    }),
  );

  server.registerTool(
    'fs_search',
    {
      title: 'Search file contents',
      description:
        'Search text inside files in the sandbox using ripgrep. Returns file, line number, and matching line. Skips node_modules, .git, dist, and build by default. Read-only.',
      inputSchema: {
        pattern: z.string().min(1).describe('Regular expression to search for (or literal text when literal=true).'),
        path: z.string().default('.').describe('Folder or file to search, relative to the sandbox root.'),
        literal: z.boolean().default(false).describe('Treat the pattern as literal text instead of a regex.'),
        max_results: z.number().int().min(1).max(200).default(50).describe('Maximum matches to return.'),
      },
      annotations: { readOnlyHint: true },
    },
    tool('fs_search', async ({ pattern, path: inputPath, literal, max_results }) => {
      const target = resolveInside(inputPath);
      const stat = await fsp.stat(target);
      const isFile = stat.isFile();
      const cwd = isFile ? path.dirname(target) : target;
      const searchPath = isFile ? path.basename(target) : '.';

      const args = [
        '--json',
        '--color',
        'never',
        '--max-filesize',
        '2M',
        '--max-columns',
        '500',
        '--glob',
        '!**/node_modules/**',
        '--glob',
        '!**/.git/**',
        '--glob',
        '!**/dist/**',
        '--glob',
        '!**/build/**',
      ];
      if (literal) args.push('--fixed-strings');
      args.push('--', pattern, searchPath);

      let stdout = '';
      let exitCode = 0;

      try {
        const result = await execFileAsync(process.env.RG_PATH || 'rg', args, {
          cwd,
          timeout: 30_000,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024,
        });
        stdout = result.stdout;
      } catch (error) {
        if (error.code === 1) {
          exitCode = 1; // no matches
        } else if (error.killed || error.signal) {
          throw new Error('ripgrep timed out after 30s. Search a narrower folder.');
        } else {
          throw new Error(
            `ripgrep failed: ${(error.stderr || error.message || '').toString().trim().slice(0, 2000)}`,
          );
        }
      }

      const matches = [];
      for (const line of stdout.split(/\r?\n/)) {
        if (!line) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.type !== 'match') continue;

        const file = path.resolve(cwd, event.data.path.text);
        matches.push({
          file: toRelative(file),
          line: event.data.line_number,
          text: event.data.lines.text.replace(/\r?\n$/, ''),
        });
        if (matches.length >= max_results) break;
      }

      return json({
        pattern,
        path: toRelative(target),
        count: matches.length,
        truncated: matches.length >= max_results,
        no_matches: exitCode === 1,
        matches,
      });
    }),
  );

  server.registerTool(
    'fs_recent',
    {
      title: 'Recently modified files',
      description:
        'List files inside the sandbox modified within the last N days, newest first. Skips node_modules, .git, dist, and build. Read-only.',
      inputSchema: {
        path: z.string().default('.').describe('Folder to scan, relative to the sandbox root.'),
        days: z.number().int().min(1).max(365).default(7).describe('How many days back to look.'),
        max_results: z.number().int().min(1).max(200).default(50).describe('Maximum files to return.'),
      },
      annotations: { readOnlyHint: true },
    },
    tool('fs_recent', async ({ path: inputPath, days, max_results }) => {
      const startDir = resolveInside(inputPath);
      const stat = await fsp.stat(startDir);
      if (!stat.isDirectory()) throw new Error('fs_recent needs a folder path.');

      const cutoff = Date.now() - days * 86_400_000;
      const state = { visited: 0, truncated: false };
      const found = [];

      async function walk(dir, depth) {
        if (state.visited > 4000 || depth > 6) {
          state.truncated = true;
          return;
        }

        let entries;
        try {
          entries = await fsp.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }

        for (const entry of entries) {
          state.visited += 1;
          if (state.visited > 4000) {
            state.truncated = true;
            return;
          }
          if (entry.name.startsWith('.') || isIgnoredName(entry.name)) continue;

          const full = path.join(dir, entry.name);
          if (isSecretPath(full)) continue;

          if (entry.isDirectory()) {
            await walk(full, depth + 1);
            continue;
          }
          if (!entry.isFile()) continue;

          let fileStat;
          try {
            fileStat = await fsp.stat(full);
          } catch {
            continue;
          }
          if (fileStat.mtimeMs >= cutoff) {
            found.push({
              path: toRelative(full),
              size: fileStat.size,
              sizeHuman: formatBytes(fileStat.size),
              modified: fileStat.mtime.toISOString(),
            });
          }
        }
      }

      await walk(startDir, 1);
      found.sort((a, b) => b.modified.localeCompare(a.modified));

      return json({
        path: toRelative(startDir),
        days,
        count: Math.min(found.length, max_results),
        truncated: state.truncated || found.length > max_results,
        files: found.slice(0, max_results),
      });
    }),
  );
}
