import fs from 'node:fs';
import path from 'node:path';
import { config, realRoot } from './config.js';


const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.cache',
  'dist',
  'build',
  'coverage',
  'logs',
  '$RECYCLE.BIN',
  'System Volume Information',
]);

export class SecurityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SecurityError';
  }
}

function assertInside(relative) {
  if (relative === '') return;
  if (path.isAbsolute(relative) || relative.startsWith('..')) {
    throw new SecurityError('Path is outside the sandbox root.');
  }
}



export function isIgnoredName(name) {
  return IGNORED_DIRS.has(name);
}


export function resolveInside(input) {
  const raw = String(input ?? '.').trim() || '.';

  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    throw new SecurityError('UNC paths are not allowed.');
  }

  const target = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(realRoot, raw);

  // Reject NTFS alternate data streams (C:\folder\file.txt:hidden).
  const withoutDrive = target.slice(2);
  if (withoutDrive.includes(':')) {
    throw new SecurityError('Alternate data streams are not allowed.');
  }

  assertInside(path.relative(realRoot, target));

  const real = fs.realpathSync.native(target);
  assertInside(path.relative(realRoot, real));


  return real;
}

export function toRelative(target) {
  return path.relative(realRoot, target).split(path.sep).join('/') || '.';
}



