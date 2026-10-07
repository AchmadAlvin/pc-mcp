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
}
