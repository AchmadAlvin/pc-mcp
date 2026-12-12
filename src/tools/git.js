import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { config } from '../config.js';
import { resolveInside, toRelative } from '../safety.js';
import { json, ok, tool } from '../result.js';

const execFileAsync = promisify(execFile);

async function ensureRepo(target) {
  const stat = await fsp.stat(target).catch(() => null);
  if (!stat || !stat.isDirectory()) throw new Error('Path must be an existing folder inside the sandbox.');

  const gitDir = path.join(target, '.git');
  const hasGit = await fsp.stat(gitDir).then(() => true).catch(() => false);
  if (!hasGit) throw new Error(`${toRelative(target)} is not a git repository.`);
}

async function runGit(args, cwd) {
  try {
    const { stdout, stderr } = await execFileAsync('git', ['-C', cwd, ...args], {
      timeout: 20_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { stdout, stderr, ok: true };
  } catch (error) {
    throw new Error((error.stderr || error.message || 'git failed').toString().trim().slice(0, 2000));
  }
}

async function runGitResult(args, cwd) {
  try {
    const { stdout, stderr } = await execFileAsync('git', ['-C', cwd, ...args], {
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return {
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? error.message ?? '',
    };
  }
}

export function registerGitTools(server) {
  server.registerTool(
    'git_status',
    {
      title: 'Git status',
      description: 'Show branch and changed files for a git repository inside the sandbox. Read-only.',
      inputSchema: {
        repo: z.string().min(1).describe('Repository folder relative to the sandbox root.'),
      },
      annotations: { readOnlyHint: true },
    },
    tool('git_status', async ({ repo }) => {
      const target = resolveInside(repo);
      await ensureRepo(target);
      const { stdout } = await runGit(['status', '--porcelain=v1', '--branch', '--untracked-files=normal'], target);

      return ok(
        `# git status: ${toRelative(target)}\n\n${stdout.trim() || '(working tree clean)'}`,
      );
    }),
  );

  server.registerTool(
    'git_diff',
    {
      title: 'Git diff',
      description:
        'Show the current diff of a git repository inside the sandbox. Use stat=true for a compact summary. Read-only.',
      inputSchema: {
        repo: z.string().min(1).describe('Repository folder relative to the sandbox root.'),
        staged: z.boolean().default(false).describe('Show staged changes instead of unstaged.'),
        stat: z.boolean().default(false).describe('Show diffstat instead of the full patch.'),
        path: z.string().optional().describe('Optional file or folder inside the repo to limit the diff.'),
      },
      annotations: { readOnlyHint: true },
    },
    tool('git_diff', async ({ repo, staged, stat, path: limitPath }) => {
      const target = resolveInside(repo);
      await ensureRepo(target);

      const args = ['diff', '--no-color'];
      if (staged) args.push('--cached');
      if (stat) args.push('--stat');
      if (limitPath) args.push('--', String(limitPath));

      const { stdout } = await runGit(args, target);
      return ok(`# git diff: ${toRelative(target)}\n\n${stdout.trim() || '(no changes)'}`);
    }),
  );

  server.registerTool(
    'git_log',
    {
      title: 'Git commit history',
      description: 'List recent commits for a git repository inside the sandbox. Read-only.',
      inputSchema: {
        repo: z.string().min(1).describe('Repository folder relative to the sandbox root.'),
        limit: z.number().int().min(1).max(100).default(20).describe('How many commits to return.'),
        path: z.string().optional().describe('Optional file or folder inside the repo to limit history.'),
        oneline: z.boolean().default(false).describe('Return only hash and subject.'),
      },
      annotations: { readOnlyHint: true },
    },
    tool('git_log', async ({ repo, limit, path: limitPath, oneline }) => {
      const target = resolveInside(repo);
      await ensureRepo(target);

      const args = ['log', '-n', String(limit), '--date=iso-strict', '--pretty=format:%h%x1f%an%x1f%ad%x1f%s'];
      if (limitPath) args.push('--', String(limitPath));

      const result = await runGitResult(args, target);
      if (result.code !== 0) {
        const message = result.stderr.trim();
        if (/does not have any commits|bad default revision|unknown revision|ambiguous argument/i.test(message)) {
          return json({ repo: toRelative(target), count: 0, commits: [], note: 'Repository has no commits yet.' });
        }
        throw new Error(message.slice(0, 2000) || 'git log failed.');
      }

      const commits = result.stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [hash, author, date, subject] = line.split('\x1f');
          return oneline ? { hash, subject } : { hash, author, date, subject };
        });

      return json({ repo: toRelative(target), count: commits.length, commits });
    }),
  );

  if (config.writeEnabled) {
    server.registerTool(
      'git_commit',
      {
        title: 'Stage and commit',
        description:
          'Stage changes and create a commit in a repository inside the sandbox. With no paths it stages everything (git add -A). Fails when there is nothing staged. Does not push. Returns the short hash and changed files as proof.',
        inputSchema: {
          repo: z.string().min(1).describe('Repository folder relative to the sandbox root.'),
          message: z.string().min(3).max(2000).describe('Commit message.'),
          paths: z.array(z.string().min(1)).max(50).default([]).describe('Optional paths to stage; empty stages everything.'),
        },
        annotations: { readOnlyHint: false, destructiveHint: true },
      },
      tool('git_commit', async ({ repo, message, paths }) => {
        const target = resolveInside(repo);
        await ensureRepo(target);
        const repoRel = toRelative(target);

        if (config.swarmEnabled && paths.length === 0) {
          throw new Error('Swarm mode requires explicit paths for git_commit; git add -A is disabled.');
        }

        const stagePaths = [];
        for (const entry of paths) {
          const combined = path.isAbsolute(entry) ? entry : path.join(repoRel, entry);
          const absolute = resolveInside(combined);
          const relative = path.relative(target, absolute);
          if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
            throw new Error(`${entry} is outside ${repoRel}.`);
          }
          stagePaths.push(relative);
        }

        const addArgs = stagePaths.length > 0 ? ['add', '--', ...stagePaths] : ['add', '-A'];
        const addResult = await runGitResult(addArgs, target);
        if (addResult.code !== 0) {
          throw new Error(`git add failed: ${(addResult.stderr || addResult.stdout).trim().slice(0, 2000)}`);
        }

        const check = await runGitResult(['diff', '--cached', '--quiet'], target);
        if (check.code === 0) throw new Error('No staged changes; nothing to commit.');
        if (check.code !== 1) {
          throw new Error(`git diff --cached failed: ${(check.stderr || check.stdout).trim().slice(0, 2000)}`);
        }

        const commit = await runGitResult(['commit', '-m', message], target);
        if (commit.code !== 0) {
          throw new Error(`git commit failed: ${(commit.stderr || commit.stdout).trim().slice(0, 2000)}`);
        }

        const hash = await runGitResult(['rev-parse', '--short', 'HEAD'], target);
        const changed = await runGitResult(['show', '--name-only', '--format=', 'HEAD'], target);
        const files = changed.stdout.split(/\r?\n/).filter(Boolean);

        return json({
          repo: repoRel,
          commit: hash.stdout.trim(),
          message,
          files_changed: files.length,
          files: files.slice(0, 50),
          files_truncated: files.length > 50,
        });
      }),
    );
  }
}
