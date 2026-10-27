import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { resolveInside, toRelative, isIgnoredName, isSecretPath } from '../safety.js';
import { json, tool } from '../result.js';

const execFileAsync = promisify(execFile);

const RG_EXCLUDES = [
  '!**/node_modules/**',
  '!**/.git/**',
  '!**/dist/**',
  '!**/build/**',
  '!**/coverage/**',
  '!**/logs/**',
  '!**/__pycache__/**',
];

async function readLines(file) {
  const buffer = await fsp.readFile(file);
  if (buffer.includes(0)) return null;
  return buffer.toString('utf8').split(/\r?\n/);
}

function buildContext(lines, lineNumber, contextLines) {
  if (!lines || contextLines <= 0) return null;
  const start = Math.max(0, lineNumber - 1 - contextLines);
  const end = Math.min(lines.length, lineNumber + contextLines);
  return lines.slice(start, end).map((text, index) => ({
    line: start + index + 1,
    text: text.slice(0, 500),
  }));
}

async function searchWithRipgrep({ target, cwd, searchPath, query, glob, max_results, case_sensitive, fixed_strings }) {
  const args = [
    '--json',
    '--color',
    'never',
    '--max-filesize',
    '2M',
    '--max-columns',
    '500',
    '--max-columns-preview',
  ];
  for (const pattern of RG_EXCLUDES) args.push('--glob', pattern);
  if (glob) args.push('--glob', glob);
  if (!case_sensitive) args.push('--ignore-case');
  if (fixed_strings) args.push('--fixed-strings');
  args.push('--', query, searchPath);

  let stdout = '';
  let noMatches = false;

  try {
    const result = await execFileAsync(process.env.RG_PATH || 'rg', args, {
      cwd,
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    stdout = result.stdout;
  } catch (error) {
    if (error.code === 1) {
      noMatches = true;
    } else if (error.code === 'ENOENT') {
      throw Object.assign(new Error('ripgrep not found'), { fallback: true });
    } else if (error.killed || error.signal) {
      throw new Error('ripgrep timed out after 30s. Search a narrower folder.');
    } else {
      throw new Error(`ripgrep error: ${(error.stderr || error.message || '').toString().trim().slice(0, 2000)}`);
    }
  }

  const matches = [];
  let truncated = false;

  for (const line of stdout.split(/\r?\n/)) {
    if (!line) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type !== 'match') continue;

    const absolute = path.resolve(cwd, event.data.path.text);
    if (isSecretPath(absolute)) continue;

    const file = toRelative(absolute);
    const lineNumber = event.data.line_number;
    const text = event.data.lines.text.replace(/\r?\n$/, '').slice(0, 500);

    matches.push({
      file,
      line: lineNumber,
      column: (event.data.submatches?.[0]?.start ?? 0) + 1,
      text,
    });

    if (matches.length >= max_results) {
      truncated = true;
      break;
    }
  }

  return { matches, truncated, noMatches };
}

async function walk(dir, state, visit) {
  if (state.stop) return;

  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (state.stop) return;
    if (entry.name.startsWith('.') || isIgnoredName(entry.name)) continue;

    const full = path.join(dir, entry.name);
    if (isSecretPath(full)) continue;

    if (entry.isDirectory()) {
      await walk(full, state, visit);
      continue;
    }
    if (!entry.isFile()) continue;

    state.visited += 1;
    if (state.visited > 5000) {
      state.stop = true;
      return;
    }

    const stat = await fsp.stat(full).catch(() => null);
    if (!stat || stat.size > 2 * 1024 * 1024) continue;

    await visit(full);
    if (state.found >= state.maxResults) {
      state.stop = true;
      return;
    }
  }
}

async function searchWithNode({ target, query, glob, max_results, case_sensitive, fixed_strings, context_lines }) {
  const regex = fixed_strings ? null : new RegExp(query, case_sensitive ? '' : 'i');
  const needle = case_sensitive ? query : query.toLowerCase();
  const globRegex = glob ? new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i') : null;

  const matches = [];
  const state = { visited: 0, found: 0, stop: false, maxResults: max_results };

  const visit = async (file) => {
    if (globRegex && !globRegex.test(path.basename(file))) return;

    const buffer = await fsp.readFile(file).catch(() => null);
    if (!buffer || buffer.includes(0)) return;

    const lines = buffer.toString('utf8').split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const hit = regex ? regex.test(line) : (case_sensitive ? line : line.toLowerCase()).includes(needle);
      if (!hit) continue;

      matches.push({
        file: toRelative(file),
        line: index + 1,
        column: regex ? Math.max(1, line.search(regex) + 1) : Math.max(1, (case_sensitive ? line : line.toLowerCase()).indexOf(needle) + 1),
        text: line.slice(0, 500),
      });
      state.found += 1;

      if (matches.length >= max_results) {
        state.stop = true;
        return;
      }
    }
  };

  const stat = await fsp.stat(target);
  if (stat.isFile()) {
    await visit(target);
  } else {
    await walk(target, state, visit);
  }

  return { matches, truncated: state.stop, noMatches: matches.length === 0 };
}

export function registerSearchTools(server) {
  server.registerTool(
    'code_search',
    {
      title: 'Search code across files',
      description:
        'Search file contents with ripgrep (regex or literal), optionally limited by a glob. Returns file, line, column and matching text. Skips node_modules, .git, dist, build, logs and secret files (.env, keys, .ssh). Read-only.',
      inputSchema: {
        query: z.string().min(1).describe('Regex or literal text to search for.'),
        path: z.string().default('.').describe('Folder or file to search, relative to the sandbox root.'),
        glob: z.string().optional().describe('Optional file filter, for example "*.ts" or "**/*.js".'),
        max_results: z.number().int().min(1).max(200).default(50).describe('Maximum matches to return.'),
        context_lines: z.number().int().min(0).max(5).default(0).describe('Lines of context around each match.'),
        case_sensitive: z.boolean().default(false).describe('Match case exactly.'),
        fixed_strings: z.boolean().default(false).describe('Treat query as literal text instead of a regex.'),
      },
      annotations: { readOnlyHint: true },
    },
    tool('code_search', async ({ query, path: inputPath, glob, max_results, context_lines, case_sensitive, fixed_strings }) => {
      const target = resolveInside(inputPath);
      const stat = await fsp.stat(target);
      const isFile = stat.isFile();
      const cwd = isFile ? path.dirname(target) : target;
      const searchPath = isFile ? path.basename(target) : '.';

      let result;
      let engine = 'ripgrep';
      try {
        result = await searchWithRipgrep({
          target,
          cwd,
          searchPath,
          query,
          glob,
          max_results,
          case_sensitive,
          fixed_strings,
        });
      } catch (error) {
        if (!error.fallback) throw error;
        engine = 'node-fallback';
        result = await searchWithNode({
          target,
          query,
          glob,
          max_results,
          case_sensitive,
          fixed_strings,
          context_lines,
        });
      }

      const lineCache = new Map();
      const matches = [];
      for (const match of result.matches) {
        const absolute = resolveInside(match.file);
        let lines = lineCache.get(match.file);
        if (lines === undefined) {
          lines = await readLines(absolute).catch(() => null);
          lineCache.set(match.file, lines);
        }
        matches.push({
          ...match,
          context: buildContext(lines, match.line, context_lines),
        });
      }

      return json({
        query,
        path: toRelative(target),
        count: matches.length,
        truncated: Boolean(result.truncated),
        no_matches: matches.length === 0,
        engine,
        matches,
      });
    }),
  );
}
