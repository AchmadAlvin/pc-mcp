#!/usr/bin/env node
// OCR an image with Tesseract. Linux/macOS counterpart of scripts/ocr.ps1.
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
    language: options.language ?? options.lang ?? options.l ?? '',
  };
}

function runTesseract(bin, args) {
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

const { path: filePath, language } = parseArgs(process.argv.slice(2));

if (!filePath) fail('Missing -Path.', 2);
if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) fail(`File not found: ${filePath}`, 2);

const tesseract = findExecutable(['tesseract']);
if (!tesseract) fail('tesseract not found. Install tesseract-ocr and add it to PATH.', 3);

const args = [filePath, 'stdout'];
if (language) args.push('-l', language);

let result;
try {
  result = await runTesseract(tesseract, args);
} catch (error) {
  fail(`OCR failed: ${error.message}`, 4);
}
if (result.code !== 0) {
  const detail = result.stderr.trim() || `tesseract exited with ${result.code}`;
  const hint = /tessdata|Failed loading language/i.test(detail)
    ? '\nHint: install Tesseract language data (Arch: tesseract-data-eng, Debian/Ubuntu: tesseract-ocr-eng).'
    : '';
  fail(`OCR failed: ${detail}${hint}`, 4);
}

const lines = result.stdout
  .replace(/\r/g, '')
  .replace(/\f+$/g, '')
  .split('\n')
  .filter((line, index, all) => line.length > 0 || index < all.length - 1);

let output = `# ocr: ${filePath}\n# engine: tesseract | language: ${language || 'default'}\n# lines: ${lines.length}\n\n`;
if (lines.length === 0 || result.stdout.trim().length === 0) {
  output += '# WARNING: no text detected. The image may be blank, too small, or not text.\n';
} else {
  output += `${lines.join('\n')}\n`;
}
process.stdout.write(output);
