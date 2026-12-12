import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { config, realRoot } from '../config.js';
import { resolveInside, toRelative, SecurityError } from '../safety.js';
import { json, tool, formatBytes } from '../result.js';

function assertNotRoot(target) {
  const resolved = path.resolve(target);
  if (resolved === path.resolve(realRoot)) {
    throw new SecurityError('Refusing to modify the sandbox root itself.');
  }
  const { root } = path.parse(resolved);
  if (root && resolved.toLowerCase() === path.resolve(root).toLowerCase()) {
    throw new SecurityError('Refusing to modify a drive root.');
  }
}

function checkSize(content) {
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > config.maxWriteBytes) {
    throw new Error(
      `Content is ${formatBytes(bytes)}, larger than the ${formatBytes(config.maxWriteBytes)} write limit.`,
    );
  }
  return bytes;
}

async function ensureParent(target, createDirs) {
  const parent = path.dirname(target);
  if (createDirs) {
    await fsp.mkdir(parent, { recursive: true });
    return;
  }
  const stat = await fsp.stat(parent).catch(() => null);
  if (!stat?.isDirectory()) throw new Error(`Parent folder ${toRelative(parent)} does not exist.`);
}

async function exists(target) {
  return fsp.lstat(target).then(() => true, () => false);
}

const BACKUP_ROOT = path.join(config.logDir, 'backups');

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function countOccurrences(haystack, needle) {
  let count = 0;
  let index = 0;
  for (;;) {
    const at = haystack.indexOf(needle, index);
    if (at === -1) return count;
    count += 1;
    index = at + needle.length;
  }
}

function occurrenceLines(text, needle, max = 5) {
  const lines = [];
  let index = 0;
  while (lines.length < max) {
    const at = text.indexOf(needle, index);
    if (at === -1) break;
    lines.push(text.slice(0, at).split('\n').length);
    index = at + needle.length;
  }
  return lines;
}

function miniDiff(before, after, context = 3) {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;

  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }

  const from = Math.max(0, start - context);
  const toA = Math.min(a.length, endA + 1 + context);
  const toB = Math.min(b.length, endB + 1 + context);

  const out = [`@@ lines ${from + 1}-${toA} -> ${from + 1}-${toB} @@`];
  for (let i = from; i < start; i += 1) out.push(`  ${a[i]}`);
  for (let i = start; i <= endA; i += 1) out.push(`- ${a[i]}`);
  for (let i = start; i <= endB; i += 1) out.push(`+ ${b[i]}`);
  for (let i = endA + 1; i < toA; i += 1) out.push(`  ${a[i]}`);

  if (out.length > 60) return `${out.slice(0, 60).join('\n')}\n[ diff truncated ]`;
  return out.join('\n');
}

async function backupFile(target, buffer) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const id = `${stamp}-${crypto.randomBytes(4).toString('hex')}`;
  const dir = path.join(BACKUP_ROOT, id);
  await fsp.mkdir(dir, { recursive: true });

  const meta = {
    id,
    path: toRelative(target),
    created: new Date().toISOString(),
    bytes: buffer.length,
    sha256: sha256(buffer),
  };

  await fsp.writeFile(path.join(dir, 'content.bin'), buffer);
  await fsp.writeFile(path.join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  await pruneBackups();
  return id;
}

// Keep logs/backups bounded: at most MCP_BACKUP_KEEP backups per file (the newest ones that
// fs_restore can still find) and a hard cap on the whole folder.
async function pruneBackups() {
  const entries = await fsp.readdir(BACKUP_ROOT, { withFileTypes: true }).catch(() => []);
  const metas = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const meta = JSON.parse(
        await fsp.readFile(path.join(BACKUP_ROOT, entry.name, 'meta.json'), 'utf8'),
      );
      metas.push({ name: entry.name, path: String(meta.path ?? ''), created: String(meta.created ?? '') });
    } catch {
      // Ignore incomplete or foreign folders in the backup directory.
    }
  }

  const byPath = new Map();
  for (const meta of metas) {
    if (!byPath.has(meta.path)) byPath.set(meta.path, []);
    byPath.get(meta.path).push(meta);
  }

  const remove = new Set();
  for (const list of byPath.values()) {
    list.sort((left, right) => right.created.localeCompare(left.created));
    for (const extra of list.slice(config.backupKeep)) remove.add(extra.name);
  }

  // Independent of per-file retention, never let the folder grow without limit.
  const cap = config.backupKeep * 30;
  const remaining = metas
    .filter((meta) => !remove.has(meta.name))
    .sort((left, right) => right.created.localeCompare(left.created));
  for (const extra of remaining.slice(cap)) remove.add(extra.name);

  for (const name of remove) {
    await fsp.rm(path.join(BACKUP_ROOT, name), { recursive: true, force: true }).catch(() => {});
  }
}

async function readBackup(backupId) {
  const dir = path.join(BACKUP_ROOT, String(backupId));
  const meta = JSON.parse(await fsp.readFile(path.join(dir, 'meta.json'), 'utf8'));
  const content = await fsp.readFile(path.join(dir, 'content.bin'));
  return { meta, content };
}

async function latestBackupFor(relativePath) {
  const entries = await fsp.readdir(BACKUP_ROOT, { withFileTypes: true }).catch(() => []);
  const metas = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const meta = JSON.parse(
        await fsp.readFile(path.join(BACKUP_ROOT, entry.name, 'meta.json'), 'utf8'),
      );
      if (meta.path === relativePath) metas.push(meta);
    } catch {
      // Ignore incomplete or foreign folders in the backup directory.
    }
  }

  metas.sort((left, right) => String(right.created).localeCompare(String(left.created)));
  return metas[0] ?? null;
}

export function registerWriteTools(server) {
  server.registerTool(
    'fs_write',
    {
      title: 'Write text file',
      description:
        'Create or overwrite a UTF-8 text file inside the sandbox. Creates parent folders by default. Use overwrite=false to avoid clobbering an existing file. Limited to 1.5 MB per write.',
      inputSchema: {
        path: z.string().min(1).describe('File path relative to the sandbox root.'),
        content: z.string().describe('Full UTF-8 text content to write.'),
        create_dirs: z.boolean().default(true).describe('Create missing parent folders.'),
        overwrite: z.boolean().default(true).describe('Allow replacing an existing file.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    tool('fs_write', async ({ path: inputPath, content, create_dirs, overwrite }) => {
      const bytes = checkSize(content);
      const target = resolveInside(inputPath);
      assertNotRoot(target);

      const already = await exists(target);
      if (already) {
        const stat = await fsp.lstat(target);
        if (stat.isDirectory()) throw new Error(`${toRelative(target)} is a folder, not a file.`);
        if (!overwrite) throw new Error(`${toRelative(target)} already exists; pass overwrite=true to replace it.`);
      }

      await ensureParent(target, create_dirs);
      await fsp.writeFile(target, content, 'utf8');

      const written = await fsp.readFile(target);

      return json({
        path: toRelative(target),
        bytes,
        sizeHuman: formatBytes(bytes),
        action: already ? 'overwritten' : 'created',
        verified: written.equals(Buffer.from(content, 'utf8')),
        sha256: sha256(written),
      });
    }),
  );

  server.registerTool(
    'fs_append',
    {
      title: 'Append to text file',
      description: 'Append UTF-8 text to a file inside the sandbox, creating the file and parent folders if needed.',
      inputSchema: {
        path: z.string().min(1).describe('File path relative to the sandbox root.'),
        content: z.string().describe('UTF-8 text to append.'),
        create_dirs: z.boolean().default(true).describe('Create missing parent folders.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    tool('fs_append', async ({ path: inputPath, content, create_dirs }) => {
      const bytes = checkSize(content);
      const target = resolveInside(inputPath);
      assertNotRoot(target);

      const stat = await fsp.lstat(target).catch(() => null);
      if (stat?.isDirectory()) throw new Error(`${toRelative(target)} is a folder, not a file.`);

      await ensureParent(target, create_dirs);
      await fsp.appendFile(target, content, 'utf8');

      const statAfter = await fsp.stat(target);

      return json({
        path: toRelative(target),
        appended_bytes: bytes,
        appendedHuman: formatBytes(bytes),
        size_after: statAfter.size,
        sizeAfterHuman: formatBytes(statAfter.size),
      });
    }),
  );

  server.registerTool(
    'fs_mkdir',
    {
      title: 'Create folder',
      description: 'Create a folder inside the sandbox, including missing parents. Succeeds if it already exists.',
      inputSchema: {
        path: z.string().min(1).describe('Folder path relative to the sandbox root.'),
        recursive: z.boolean().default(true).describe('Create missing parent folders.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    tool('fs_mkdir', async ({ path: inputPath, recursive }) => {
      const target = resolveInside(inputPath);
      await fsp.mkdir(target, { recursive });

      return json({ path: toRelative(target), created: true });
    }),
  );

  server.registerTool(
    'fs_move',
    {
      title: 'Move or rename',
      description:
        'Move or rename a file or folder inside the sandbox. Both paths must stay inside the sandbox. Set overwrite=true to replace an existing destination.',
      inputSchema: {
        from: z.string().min(1).describe('Existing path relative to the sandbox root.'),
        to: z.string().min(1).describe('Destination path relative to the sandbox root.'),
        overwrite: z.boolean().default(false).describe('Replace the destination if it exists.'),
        create_dirs: z.boolean().default(true).describe('Create missing destination parent folders.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    tool('fs_move', async ({ from, to, overwrite, create_dirs }) => {
      const source = resolveInside(from);
      const target = resolveInside(to);
      assertNotRoot(source);
      assertNotRoot(target);

      const srcStat = await fsp.lstat(source).catch(() => null);
      if (!srcStat) throw new Error(`${toRelative(source)} does not exist.`);

      await ensureParent(target, create_dirs);
      if (await exists(target)) {
        if (!overwrite) throw new Error(`${toRelative(target)} already exists; pass overwrite=true to replace it.`);
        await fsp.rm(target, { recursive: true, force: true });
      }

      try {
        await fsp.rename(source, target);
      } catch (error) {
        if (error.code !== 'EXDEV') throw error;
        await fsp.cp(source, target, { recursive: srcStat.isDirectory(), force: true });
        await fsp.rm(source, { recursive: true, force: true });
      }

      return json({ from: toRelative(source), to: toRelative(target), moved: true });
    }),
  );

  server.registerTool(
    'fs_copy',
    {
      title: 'Copy file or folder',
      description: 'Copy a file or folder inside the sandbox. Set overwrite=true to replace an existing destination.',
      inputSchema: {
        from: z.string().min(1).describe('Existing path relative to the sandbox root.'),
        to: z.string().min(1).describe('Destination path relative to the sandbox root.'),
        overwrite: z.boolean().default(false).describe('Replace the destination if it exists.'),
        create_dirs: z.boolean().default(true).describe('Create missing destination parent folders.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    tool('fs_copy', async ({ from, to, overwrite, create_dirs }) => {
      const source = resolveInside(from);
      const target = resolveInside(to);

      const srcStat = await fsp.lstat(source).catch(() => null);
      if (!srcStat) throw new Error(`${toRelative(source)} does not exist.`);

      await ensureParent(target, create_dirs);
      if (await exists(target)) {
        if (!overwrite) throw new Error(`${toRelative(target)} already exists; pass overwrite=true to replace it.`);
        await fsp.rm(target, { recursive: true, force: true });
      }

      if (srcStat.isDirectory()) {
        await fsp.cp(source, target, { recursive: true, force: true });
      } else {
        await fsp.copyFile(source, target);
      }

      return json({ from: toRelative(source), to: toRelative(target), copied: true });
    }),
  );

  server.registerTool(
    'fs_delete',
    {
      title: 'Delete file or folder',
      description:
        'Permanently delete a file or folder inside the sandbox. Requires confirm=true and cannot delete the sandbox root. Folders need recursive=true.',
      inputSchema: {
        path: z.string().min(1).describe('Path relative to the sandbox root.'),
        recursive: z.boolean().default(false).describe('Required to delete a non-empty folder.'),
        confirm: z.literal(true).describe('Must be true; confirms this is intentional.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    tool('fs_delete', async ({ path: inputPath, recursive }) => {
      const target = resolveInside(inputPath);
      assertNotRoot(target);

      const stat = await fsp.lstat(target).catch(() => null);
      if (!stat) throw new Error(`${toRelative(target)} does not exist.`);
      if (stat.isDirectory() && !recursive) {
        const entries = await fsp.readdir(target);
        if (entries.length > 0) throw new Error('Folder is not empty; pass recursive=true to delete it.');
      }

      await fsp.rm(target, { recursive, force: false });

      return json({ path: toRelative(target), deleted: true, type: stat.isDirectory() ? 'directory' : 'file' });
    }),
  );

  server.registerTool(
    'fs_edit',
    {
      title: 'Edit text file precisely',
      description:
        'Replace an exact string inside a UTF-8 text file. old_string must match exactly once unless replace_all=true; otherwise the call fails and reports the matching line numbers instead of guessing. Creates a backup first and verifies the written result. Use dry_run=true to preview the diff without writing.',
      inputSchema: {
        path: z.string().min(1).describe('File path relative to the sandbox root.'),
        old_string: z.string().min(1).describe('Exact text to replace. Include surrounding lines to make it unique.'),
        new_string: z.string().describe('Replacement text.'),
        replace_all: z.boolean().default(false).describe('Replace every occurrence instead of requiring a unique match.'),
        dry_run: z.boolean().default(false).describe('Return the diff without writing or creating a backup.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    tool('fs_edit', async ({ path: inputPath, old_string, new_string, replace_all, dry_run }) => {
      const target = resolveInside(inputPath);
      assertNotRoot(target);

      const stat = await fsp.stat(target).catch(() => null);
      if (!stat) throw new Error(`${toRelative(target)} does not exist. Read it with fs_read first.`);
      if (!stat.isFile()) throw new Error(`${toRelative(target)} is not a file.`);
      if (stat.size > config.maxWriteBytes) {
        throw new Error(
          `File is ${formatBytes(stat.size)}, larger than the ${formatBytes(config.maxWriteBytes)} edit limit.`,
        );
      }

      const buffer = await fsp.readFile(target);
      if (buffer.includes(0)) throw new Error('Binary file detected; fs_edit only works on UTF-8 text.');
      const before = buffer.toString('utf8');

      if (old_string === new_string) throw new Error('old_string and new_string are identical.');

      // Accept both LF and CRLF input: the model usually sees LF from fs_read.
      let effectiveOld = old_string;
      let effectiveNew = new_string;
      let count = countOccurrences(before, effectiveOld);

      if (count === 0 && before.includes('\r\n') && !old_string.includes('\r\n')) {
        const crlfOld = old_string.replace(/\r?\n/g, '\r\n');
        const crlfCount = countOccurrences(before, crlfOld);
        if (crlfCount > 0) {
          effectiveOld = crlfOld;
          effectiveNew = new_string.replace(/\r?\n/g, '\r\n');
          count = crlfCount;
        }
      } else if (count === 0 && !before.includes('\r\n') && old_string.includes('\r\n')) {
        const lfOld = old_string.replace(/\r\n/g, '\n');
        const lfCount = countOccurrences(before, lfOld);
        if (lfCount > 0) {
          effectiveOld = lfOld;
          effectiveNew = new_string.replace(/\r\n/g, '\n');
          count = lfCount;
        }
      }

      if (count === 0) {
        throw new Error(
          `old_string was not found in ${toRelative(target)}. Read the file again with fs_read and copy the exact text; do not guess.`,
        );
      }

      if (!replace_all && count > 1) {
        const lines = occurrenceLines(before, effectiveOld);
        throw new Error(
          `old_string matches ${count} times (lines ${lines.join(', ')}). Add more surrounding context or set replace_all=true.`,
        );
      }

      const after = replace_all
        ? before.split(effectiveOld).join(effectiveNew)
        : before.replace(effectiveOld, effectiveNew);

      checkSize(after);
      const diff = miniDiff(before, after);

      if (dry_run) {
        return json({
          path: toRelative(target),
          dry_run: true,
          applied: false,
          replacements: replace_all ? count : 1,
          bytes_before: buffer.length,
          bytes_after: Buffer.byteLength(after, 'utf8'),
          diff,
        });
      }

      const backup_id = await backupFile(target, buffer);
      await fsp.writeFile(target, after, 'utf8');

      const writtenBuffer = await fsp.readFile(target);
      const writtenText = writtenBuffer.toString('utf8');

      return json({
        path: toRelative(target),
        dry_run: false,
        applied: true,
        replacements: replace_all ? count : 1,
        verified: writtenText === after,
        bytes_before: buffer.length,
        bytes_after: writtenBuffer.length,
        sha256_before: sha256(buffer),
        sha256_after: sha256(writtenBuffer),
        backup_id,
        diff,
      });
    }),
  );

  server.registerTool(
    'fs_restore',
    {
      title: 'Restore file from backup',
      description:
        'Restore a file from a backup created by fs_edit. Pass backup_id from the edit result, or omit it to use the most recent backup for that path. Verifies the restored content.',
      inputSchema: {
        path: z.string().min(1).describe('File path relative to the sandbox root.'),
        backup_id: z.string().min(1).optional().describe('Backup id returned by fs_edit. Omit for the latest backup.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    tool('fs_restore', async ({ path: inputPath, backup_id }) => {
      const target = resolveInside(inputPath);
      const relative = toRelative(target);
      assertNotRoot(target);

      let meta;
      let content;

      if (backup_id) {
        const found = await readBackup(backup_id);
        meta = found.meta;
        content = found.content;
        if (meta.path !== relative) {
          throw new Error(`Backup ${backup_id} belongs to ${meta.path}, not ${relative}.`);
        }
      } else {
        const latest = await latestBackupFor(relative);
        if (!latest) throw new Error(`No backup found for ${relative}.`);
        const found = await readBackup(latest.id);
        meta = found.meta;
        content = found.content;
      }

      const existing = await fsp.readFile(target).catch(() => null);
      await ensureParent(target, true);
      await fsp.writeFile(target, content);

      const written = await fsp.readFile(target);

      return json({
        path: relative,
        restored_from: meta.id,
        backup_created: meta.created,
        bytes_before: existing?.length ?? null,
        bytes_after: written.length,
        sha256_before: existing ? sha256(existing) : null,
        sha256_after: sha256(written),
        verified: written.equals(content),
      });
    }),
  );
}
