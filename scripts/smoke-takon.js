// Launcher preference: `baton rasah takon` (AI never asks) and `baton takon` (ask first).
// Starts its own server and checks that the MCP instructions flip on a new initialize
// without restarting the server, then exercises the launcher scripts.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const marker = path.join(root, '.baton-rasah-takon');
const sandbox = path.join(root, 'test-root');
const PORT = 18895;
const TOKEN = crypto.randomBytes(32).toString('base64url');

let pass = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${detail ? `\n       ${String(detail).slice(0, 500)}` : ''}`);
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lower = (value) => String(value ?? '').toLowerCase();

const hadMarker = fs.existsSync(marker);
const savedMarker = hadMarker ? fs.readFileSync(marker, 'utf8') : null;

function runPowershell(script, args = []) {
  return spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', script), ...args],
    { cwd: root, encoding: 'utf8', timeout: 60000 },
  );
}

function runCmdFile(file, args = '') {
  const command = `"${file}" ${args}`;
  return spawnSync(command, {
    shell: true,
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
  });
}

async function main() {
  fs.rmSync(marker, { force: true });

  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      MCP_TOKEN: TOKEN,
      MCP_ROOT: sandbox,
      MCP_LOG_DIR: path.join(root, 'test-logs'),
      MCP_BROWSER_HEADLESS: '1',
      MCP_ENABLE_WRITE: '',
      MCP_ENABLE_SHELL: '',
      MCP_ENABLE_BROWSER: '',
      MCP_ENABLE_SCREEN: '',
      MCP_ALLOW_OUTSIDE_ROOT: '',
      MCP_ALLOW_SECRETS: '',
      MCP_GRILL_OPEN_LOCAL: '0',
      MCP_TOOL_MODE: 'full',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let childOutput = '';
  child.stdout.on('data', (chunk) => (childOutput += chunk));
  child.stderr.on('data', (chunk) => (childOutput += chunk));

  try {
    let healthy = false;
    for (let i = 0; i < 80; i += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/healthz`);
        if (res.ok) {
          healthy = true;
          break;
        }
      } catch {
        // still booting
      }
      await sleep(250);
    }
    check('server starts', healthy, childOutput);
    if (!healthy) return;

    async function rpc(method, params = {}) {
      const res = await fetch(`http://127.0.0.1:${PORT}/t/${TOKEN}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const text = await res.text();
      try {
        return JSON.parse(text);
      } catch {
        const line = text.split('\n').find((entry) => entry.startsWith('data:'));
        return line ? JSON.parse(line.slice(5)) : null;
      }
    }

    async function initialize() {
      const body = await rpc('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'smoke-takon', version: '0' },
      });
      return body?.result?.instructions ?? '';
    }

    async function capabilities() {
      const res = await fetch(`http://127.0.0.1:${PORT}/t/${TOKEN}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'capabilities', arguments: {} },
        }),
      });
      const text = await res.text();
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        const line = text.split('\n').find((entry) => entry.startsWith('data:'));
        body = line ? JSON.parse(line.slice(5)) : null;
      }
      const raw = (body?.result?.content ?? []).find((block) => block.type === 'text')?.text ?? '{}';
      try {
        return JSON.parse(raw);
      } catch {
        return {};
      }
    }

    // 1) Default: ask first (`baton takon`).
    console.log('\n[default: takon]');
    let instructions = await initialize();
    check(
      'default instructions use ask mode',
      instructions.includes('Owner preference "baton takon" (ask first)'),
      instructions,
    );
    check('default instructions allow one short question', lower(instructions).includes('ask the owner once'));
    check('default instructions do not claim no-ask', !instructions.includes('do not ask): never ask'));
    let caps = await capabilities();
    check(
      'capabilities reports ask_before_use=true and takon',
      caps.ask_before_use === true && caps.launcher_preference === 'takon',
      JSON.stringify({ ask_before_use: caps.ask_before_use, launcher_preference: caps.launcher_preference }),
    );

    // 2) `baton rasah takon`: marker written while the server keeps running.
    console.log('\n[no-ask: rasah takon]');
    fs.writeFileSync(marker, `${new Date().toISOString()}\n`, 'ascii');
    instructions = await initialize();
    check(
      'new initialize sees no-ask instructions without restart',
      instructions.includes('Owner preference "baton rasah takon" (do not ask)'),
      instructions,
    );
    check(
      'no-ask instructions forbid asking about use/start',
      instructions.includes('never ask whether to use Baton, whether it is running, or how to start it'),
    );
    check('no-ask instructions still confirm destructive actions', lower(instructions).includes('destructive or irreversible'));
    check('no-ask instructions do not use ask-first wording', !instructions.includes('Owner preference "baton takon"'));
    caps = await capabilities();
    check(
      'capabilities reports ask_before_use=false and rasah-takon',
      caps.ask_before_use === false && caps.launcher_preference === 'rasah-takon',
      JSON.stringify({ ask_before_use: caps.ask_before_use, launcher_preference: caps.launcher_preference }),
    );

    // 3) Removing the marker restores the default on the next initialize.
    console.log('\n[restore default]');
    fs.rmSync(marker, { force: true });
    instructions = await initialize();
    check(
      'removing the marker restores ask mode',
      instructions.includes('Owner preference "baton takon" (ask first)') && !instructions.includes('baton rasah takon'),
    );

    // 4) PowerShell script direct.
    console.log('\n[script baton-takon.ps1]');
    let run = runPowershell('baton-takon.ps1', ['-NoAsk']);
    check('baton-takon.ps1 -NoAsk exits 0', run.status === 0, run.stderr);
    check('baton-takon.ps1 -NoAsk writes the marker', fs.existsSync(marker));
    check(
      'baton-takon.ps1 -NoAsk reports rasah takon',
      lower(run.stdout).includes('rasah takon') && lower(run.stdout).includes('tidak bertanya lagi'),
      run.stdout,
    );

    run = runPowershell('baton-takon.ps1', ['-Ask']);
    check('baton-takon.ps1 -Ask exits 0', run.status === 0, run.stderr);
    check('baton-takon.ps1 -Ask removes the marker', !fs.existsSync(marker));
    check('baton-takon.ps1 -Ask reports takon', lower(run.stdout).includes('takon (ai bertanya dulu'), run.stdout);

    run = runPowershell('baton-takon.ps1');
    check('baton-takon.ps1 with no flag exits 0', run.status === 0, run.stderr);
    check(
      'baton-takon.ps1 with no flag shows current state and both commands',
      run.stdout.includes('baton rasah takon') && run.stdout.includes('baton takon') && lower(run.stdout).includes('sekarang'),
      run.stdout,
    );

    run = runPowershell('baton-takon.ps1', ['-Ask', '-NoAsk']);
    check('baton-takon.ps1 rejects conflicting flags', run.status === 1, `status=${run.status}`);

    // 5) Launcher routing: `baton rasah takon` and `baton takon`.
    console.log('\n[launcher baton.cmd]');
    const batonCmd = path.join(root, 'terminal', 'baton.cmd');
    run = runCmdFile(batonCmd, 'rasah takon');
    check('baton rasah takon exits 0', run.status === 0, run.stderr);
    check('baton rasah takon writes the marker', fs.existsSync(marker));
    check('baton rasah takon reports no-ask mode', lower(run.stdout).includes('rasah takon'), run.stdout);
    instructions = await initialize();
    check(
      'server instructions flipped via launcher without restart',
      instructions.includes('Owner preference "baton rasah takon" (do not ask)'),
    );

    run = runCmdFile(batonCmd, 'takon');
    check('baton takon exits 0', run.status === 0, run.stderr);
    check('baton takon removes the marker', !fs.existsSync(marker));
    check('baton takon reports ask mode', lower(run.stdout).includes('takon (ai bertanya dulu'), run.stdout);
    instructions = await initialize();
    check(
      'server instructions restored via launcher without restart',
      instructions.includes('Owner preference "baton takon" (ask first)'),
    );

    run = runCmdFile(batonCmd, 'rasah');
    check('baton rasah without takon fails', run.status === 1, `status=${run.status}`);
    check(
      'baton rasah without takon explains the right syntax',
      lower(run.stdout).includes('gunakan: baton rasah takon'),
      run.stdout,
    );

    // 6) Long-form wrappers.
    console.log('\n[wrappers baton_rasah_takon / baton_takon]');
    run = runCmdFile(path.join(root, 'terminal', 'baton_rasah_takon.cmd'));
    check('baton_rasah_takon sets the marker', run.status === 0 && fs.existsSync(marker), run.stdout + run.stderr);
    run = runCmdFile(path.join(root, 'terminal', 'baton_takon.cmd'));
    check('baton_takon clears the marker', run.status === 0 && !fs.existsSync(marker), run.stdout + run.stderr);
  } finally {
    child.kill();
    await sleep(400);
    if (hadMarker) {
      fs.writeFileSync(marker, savedMarker, 'ascii');
    } else {
      fs.rmSync(marker, { force: true });
    }
  }
}

try {
  await main();
} catch (error) {
  failed += 1;
  console.log(`  FAIL unexpected error: ${error?.stack || error}`);
}

console.log(`\n${pass} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
