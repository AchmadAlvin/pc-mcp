#!/usr/bin/env node
// Extract text from a PDF with poppler's pdftotext. Cross-platform (Windows/Linux/macOS).
// Mirrors scripts/pdf-text.ps1 output so instructions and tooling stay consistent.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { findExecutable } from '../src/platform.js';

function fail(message, code) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (!raw.startsWith('-')) continue;
    const key = raw.replace(/^-+/, '').toLowerCase();
    const value = argv[index + 1];
    if (value === undefined) continue;
    options[key] = value;
    index += 1;
  }
  return {
    path: options.path ?? options.p ?? '',
    from: Number(options.from ?? options.f ?? 1),
    to: Number(options.to ?? options.t ?? 0),
    maxChars: Number(options['max-chars'] ?? options.maxChars ?? 20000),
  };
}

function runPdfToText(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    const chunks = [];
    let stderr = '';
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(chunks).toString('utf8'), stderr }));
  });
}

const { path: filePath, from, to, maxChars } = parseArgs(process.argv.slice(2));

if (!filePath) fail('Missing -Path.', 2);
if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) fail(`File not found: ${filePath}`, 2);
if (!Number.isInteger(from) || from < 1) fail('From must be 1 or greater.', 2);
if (!Number.isInteger(to) || (to > 0 && to < from)) {
  fail('To must be 0 (all pages) or greater than or equal to From.', 2);
}
if (!Number.isFinite(maxChars) || maxChars < 100) fail('MaxChars must be at least 100.', 2);

const candidates = [
  'pdftotext',
  'C:\\Program Files\\poppler\\Library\\bin\\pdftotext.exe',
  'C:\\Program Files\\poppler\\bin\\pdftotext.exe',
  'C:\\Program Files\\Git\\mingw64\\bin\\pdftotext.exe',
];
const pdftotext = findExecutable(candidates);
if (!pdftotext) fail('pdftotext not found. Install poppler or add it to PATH.', 3);

const pdfArgs = ['-layout', '-enc', 'UTF-8', '-f', String(from)];
if (to >= from) pdfArgs.push('-l', String(to));
pdfArgs.push(filePath, '-');

let result;
try {
  result = await runPdfToText(pdftotext, pdfArgs);
} catch (error) {
  fail(`pdftotext failed: ${error.message}`, 4);
}
if (result.code !== 0) fail(`pdftotext failed with exit code ${result.code}. ${result.stderr}`, 4);

let pages = result.stdout.split('\f');
while (pages.length > 1 && pages[pages.length - 1].trim().length === 0) {
  pages = pages.slice(0, -1);
}

const requested = to >= from ? `${from}..${to}` : `${from}..end`;
let output = `# pdf: ${filePath}\n# pages returned: ${pages.length} | requested: ${requested}\n`;

if (result.stdout.trim().length < 50) {
  output += '# WARNING: almost no text found. This is probably a scanned PDF.\n';
  output += '# Next step: render pages to images and run scripts/ocr.js (or scripts/ocr.ps1 on Windows) on them.\n';
}

let pageNumber = from;
let remaining = maxChars;
let truncated = false;

for (const page of pages) {
  const header = `--- page ${pageNumber} ---\n`;
  if (header.length >= remaining) {
    truncated = true;
    break;
  }
  if (header.length + page.length > remaining) {
    const sliceLength = Math.max(0, remaining - header.length);
    output += header + page.slice(0, Math.min(sliceLength, page.length));
    truncated = true;
    break;
  }
  output += header + page;
  if (!page.endsWith('\n')) output += '\n';
  remaining -= header.length + page.length;
  pageNumber += 1;
}

if (truncated) output += `[truncated at ${maxChars} characters; use -From/-To for the next range]\n`;

process.stdout.write(output);
