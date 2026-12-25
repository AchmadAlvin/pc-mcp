// Notification service checks: payload formatting, Windows/Linux adapter commands, fallbacks,
// rate limiting/dedupe and bundled icon assets. No real desktop notifications are sent.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeNotification,
  normalizeText,
  linuxNotificationContent,
  windowsToastContent,
} from '../src/notify/format.js';
import { createWindowsNotifier } from '../src/notify/windows.js';
import { createLinuxNotifier } from '../src/notify/linux.js';
import { createNotifier } from '../src/notify/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const iconDir = path.join(root, 'assets', 'notify');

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

function fakeSpawn(handler) {
  const calls = [];
  const spawnFn = (command, args, options) => {
    const child = new EventEmitter();
    const call = { command, args, options, input: null, encoding: null, killed: false };
    calls.push(call);
    child.stderr = new EventEmitter();
    child.stdin = {
      on() {},
      end(input, encoding) {
        call.input = input;
        call.encoding = encoding;
      },
    };
    child.kill = () => {
      call.killed = true;
    };
    setImmediate(() => handler(call, child));
    return child;
  };
  return { spawnFn, calls };
}

const model = normalizeNotification({
  ai: 'claude',
  conversation: 'Perbaikan login',
  status: 'needs_input',
  summary: 'Menunggu pilihan database',
});

async function testFormat() {
  console.log('\n[format]');
  const normalized = normalizeNotification({
    ai: ' Gemini ',
    conversation: '  Judul\u0007\n percakapan  ',
    status: 'FAILED',
    summary: '  hasil\n baik  ',
  });
  check('provider/status are normalized', normalized.ai === 'gemini' && normalized.status === 'failed', JSON.stringify(normalized));
  check('control characters and extra whitespace are removed', normalized.conversation === 'Judul percakapan' && normalized.summary === 'hasil baik', JSON.stringify(normalized));
  check('failed status maps to critical urgency', normalized.statusLabel === 'Gagal' && normalized.urgency === 'critical', JSON.stringify(normalized));

  const fallback = normalizeNotification({ ai: 'unknown', conversation: 'Judul', status: 'weird' });
  check('unknown provider/status fall back safely', fallback.ai === 'other' && fallback.aiLabel === 'AI' && fallback.status === 'done', JSON.stringify(fallback));

  const long = normalizeNotification({ conversation: 'x'.repeat(200), summary: 'y'.repeat(300) });
  check('conversation and summary are truncated', long.conversation.length === 120 && long.conversation.endsWith('…') && long.summary.length === 200 && long.summary.endsWith('…'), `${long.conversation.length}/${long.summary.length}`);

  let threw = false;
  try {
    normalizeNotification({ conversation: '   ' });
  } catch {
    threw = true;
  }
  check('empty conversation is rejected', threw);
  check('normalizeText handles null safely', normalizeText(null, 10) === '');

  const win = windowsToastContent(model);
  check('Windows toast uses conversation as title and AI/status as first line', win.title === 'Perbaikan login' && win.lines[0] === 'Claude · Butuh jawaban' && win.lines[1] === 'Menunggu pilihan database', JSON.stringify(win));
  const winFailed = windowsToastContent(normalized);
  check('Windows failed toast uses long duration', winFailed.duration === 'long', JSON.stringify(winFailed));

  const linux = linuxNotificationContent(model);
  check('Linux summary combines AI and conversation', linux.summary === 'Claude · Perbaikan login', JSON.stringify(linux));
  check('Linux body contains status and summary', linux.body === 'Butuh jawaban\nMenunggu pilihan database' && linux.urgency === 'normal', JSON.stringify(linux));
  const linuxNoSummary = linuxNotificationContent({ ...model, summary: '' });
  check('Linux body omits empty summary line', linuxNoSummary.body === 'Butuh jawaban', JSON.stringify(linuxNoSummary));
}

async function testAssets() {
  console.log('\n[assets]');
  for (const file of ['gemini.png', 'claude.png', 'chatgpt.png', 'generic.png']) {
    const full = path.join(iconDir, file);
    const ok = fs.existsSync(full);
    const buf = ok ? fs.readFileSync(full) : Buffer.alloc(0);
    const isPng = buf.length > 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const width = isPng ? buf.readUInt32BE(16) : 0;
    const height = isPng ? buf.readUInt32BE(20) : 0;
    check(`${file} is a 128x128 PNG`, ok && isPng && width === 128 && height === 128, `exists=${ok} ${width}x${height}`);
  }
  const script = fs.readFileSync(path.join(root, 'scripts', 'notify-windows.ps1'));
  check('notify-windows.ps1 stays ASCII-only', script.every((byte) => byte < 128));
}

async function testWindowsAdapter() {
  console.log('\n[windows adapter]');
  const okSpawn = fakeSpawn((call, child) => setImmediate(() => child.emit('close', 0)));
  const notifier = createWindowsNotifier({
    root,
    spawnFn: okSpawn.spawnFn,
    powershellPath: 'powershell.exe',
  });
  const result = await notifier.send(model, { iconPath: path.join(iconDir, 'claude.png') });
  const call = okSpawn.calls[0];
  check('successful toast reports windows-toast channel', result.delivered === true && result.channel === 'windows-toast', JSON.stringify(result));
  check('spawns PowerShell with hidden non-interactive file invocation', call?.command === 'powershell.exe' && call.args.includes('-NoProfile') && call.args.includes('-NonInteractive') && call.args.includes('-File') && call.args.at(-1) === path.join(root, 'scripts', 'notify-windows.ps1') && call.options.windowsHide === true, JSON.stringify(call?.args));
  const payload = JSON.parse(call?.input ?? '{}');
  check('sends toast payload as UTF-8 JSON on stdin', call?.encoding === 'utf8' && payload.title === 'Perbaikan login' && payload.lines[0] === 'Claude · Butuh jawaban' && payload.iconPath.endsWith('claude.png'), JSON.stringify(payload));

  const failSpawn = fakeSpawn((call, child) => {
    child.stderr.emit('data', 'toast denied');
    setImmediate(() => child.emit('close', 1));
  });
  const failNotifier = createWindowsNotifier({ root, spawnFn: failSpawn.spawnFn, powershellPath: 'powershell.exe' });
  const failed = await failNotifier.send(model, { iconPath: null });
  check('PowerShell failure is returned as structured result', failed.delivered === false && failed.reason === 'toast_failed' && failed.detail.includes('toast denied'), JSON.stringify(failed));

  const timeoutSpawn = fakeSpawn(() => {});
  const timeoutNotifier = createWindowsNotifier({ root, spawnFn: timeoutSpawn.spawnFn, powershellPath: 'powershell.exe', timeoutMs: 20 });
  const timedOut = await timeoutNotifier.send(model, { iconPath: null });
  check('hung toast helper is killed and reported as timeout', timedOut.delivered === false && timedOut.reason === 'timeout' && timeoutSpawn.calls[0]?.killed === true, JSON.stringify(timedOut));
}

async function testLinuxAdapter() {
  console.log('\n[linux adapter]');
  const successSpawn = fakeSpawn((call, child) => setImmediate(() => child.emit('close', 0)));
  const findNotify = (name) => (name === 'notify-send' ? '/usr/bin/notify-send' : null);
  const notifier = createLinuxNotifier({ findExecutableFn: findNotify, spawnFn: successSpawn.spawnFn, env: {} });
  const result = await notifier.send(model, { iconPath: '/tmp/claude.png' });
  const call = successSpawn.calls[0];
  check('notify-send success reports channel', result.delivered === true && result.channel === 'notify-send', JSON.stringify(result));
  check('notify-send receives app, icon, urgency, timeout and text', call?.command === '/usr/bin/notify-send' && call.args.join('|') === ['-a', 'Baton', '-i', '/tmp/claude.png', '-u', 'normal', '-t', '10000', '--', 'Claude · Perbaikan login', 'Butuh jawaban\nMenunggu pilihan database'].join('|'), JSON.stringify(call?.args));

  const fallbackSpawn = fakeSpawn((call, child) => setImmediate(() => child.emit('close', call.command.endsWith('notify-send') ? 1 : 0)));
  const findWl = (name) => ({ 'notify-send': '/usr/bin/notify-send', dunstify: '/usr/bin/dunstify' })[name] || null;
  const fallbackNotifier = createLinuxNotifier({ findExecutableFn: findWl, spawnFn: fallbackSpawn.spawnFn, env: {} });
  const fallback = await fallbackNotifier.send(model, { iconPath: '/tmp/claude.png' });
  check('failing notify-send falls back to dunstify', fallback.delivered === true && fallback.channel === 'dunstify' && fallbackSpawn.calls.length === 2, JSON.stringify({ fallback, calls: fallbackSpawn.calls.map((item) => item.command) }));

  const gdbusSpawn = fakeSpawn((call, child) => setImmediate(() => child.emit('close', 0)));
  const gdbusNotifier = createLinuxNotifier({ findExecutableFn: (name) => (name === 'gdbus' ? '/usr/bin/gdbus' : null), spawnFn: gdbusSpawn.spawnFn, env: {} });
  const gdbus = await gdbusNotifier.send(model, { iconPath: '/tmp/claude.png' });
  const gdbusArgs = gdbusSpawn.calls[0]?.args ?? [];
  check('gdbus fallback calls org.freedesktop.Notifications.Notify', gdbus.delivered === true && gdbus.channel === 'gdbus' && gdbusArgs.includes('org.freedesktop.Notifications.Notify') && gdbusArgs.includes('/tmp/claude.png') && gdbusArgs.includes('10000'), JSON.stringify(gdbusArgs));

  const noIconSpawn = fakeSpawn((call, child) => setImmediate(() => child.emit('close', 0)));
  const noIconNotifier = createLinuxNotifier({ findExecutableFn: findNotify, spawnFn: noIconSpawn.spawnFn, env: {} });
  await noIconNotifier.send({ ...model, summary: '' }, { iconPath: null });
  const noIconArgs = noIconSpawn.calls[0]?.args ?? [];
  check('missing icon is omitted from notify-send args', !noIconArgs.includes('-i') && noIconArgs.includes('Butuh jawaban'), JSON.stringify(noIconArgs));

  const noSpawn = fakeSpawn(() => {});
  const archHints = (name) => (name === 'pacman' ? '/usr/bin/pacman' : null);
  const noHelper = createLinuxNotifier({ findExecutableFn: archHints, spawnFn: noSpawn.spawnFn, env: {} });
  const missing = await noHelper.send(model, { iconPath: null });
  check('missing helper returns no_helper without spawning', missing.delivered === false && missing.reason === 'no_helper' && noSpawn.calls.length === 0, JSON.stringify(missing));
  check('Arch hint names libnotify', missing.hints?.some((line) => line.includes('pacman -S --needed libnotify')), JSON.stringify(missing.hints));

  const failSpawn = fakeSpawn((call, child) => {
    child.stderr.emit('data', 'Cannot autolaunch D-Bus');
    setImmediate(() => child.emit('close', 2));
  });
  const failNotifier = createLinuxNotifier({ findExecutableFn: findNotify, spawnFn: failSpawn.spawnFn, env: {} });
  const failed = await failNotifier.send(model, { iconPath: null });
  check('failed Linux helper is returned with detail', failed.delivered === false && failed.reason === 'helper_failed' && failed.detail.includes('Cannot autolaunch'), JSON.stringify(failed));
}

async function testNotifierService() {
  console.log('\n[notifier service]');
  const disabledSpawn = fakeSpawn((call, child) => setImmediate(() => child.emit('close', 0)));
  const disabled = createNotifier({ enabled: false, platform: 'linux', spawnFn: disabledSpawn.spawnFn, findExecutableFn: () => '/usr/bin/notify-send', root });
  const off = await disabled.send(model);
  check('MCP_NOTIFY=0 disables delivery', off.delivered === false && off.reason === 'disabled' && disabledSpawn.calls.length === 0, JSON.stringify(off));

  const successSpawn = fakeSpawn((call, child) => setImmediate(() => child.emit('close', 0)));
  let current = 1_000_000;
  const notifier = createNotifier({
    enabled: true,
    platform: 'linux',
    spawnFn: successSpawn.spawnFn,
    findExecutableFn: (name) => (name === 'notify-send' ? '/usr/bin/notify-send' : null),
    root,
    now: () => current,
    minIntervalMs: 1000,
    dedupeWindowMs: 10_000,
    maxPerMinute: 2,
  });
  const first = await notifier.send({ ai: 'gemini', conversation: 'Satu', status: 'done', summary: 'ok' });
  check('first notification is delivered with ai/status echoed', first.delivered === true && first.ai === 'gemini' && first.status === 'done', JSON.stringify(first));
  check('bundled icon path is passed to helper', successSpawn.calls[0]?.args.includes(path.join(iconDir, 'gemini.png')), JSON.stringify(successSpawn.calls[0]?.args));
  const duplicate = await notifier.send({ ai: 'gemini', conversation: 'Satu', status: 'done', summary: 'ok' });
  check('identical notification is deduplicated', duplicate.delivered === false && duplicate.reason === 'duplicate', JSON.stringify(duplicate));
  const tooFast = await notifier.send({ ai: 'gemini', conversation: 'Dua', status: 'done', summary: 'ok' });
  check('different notification within min interval is rate limited', tooFast.delivered === false && tooFast.reason === 'rate_limited', JSON.stringify(tooFast));
  current += 1500;
  const second = await notifier.send({ ai: 'gemini', conversation: 'Dua', status: 'done', summary: 'ok' });
  check('delivery resumes after min interval', second.delivered === true, JSON.stringify(second));
  current += 1500;
  const third = await notifier.send({ ai: 'gemini', conversation: 'Tiga', status: 'done', summary: 'ok' });
  check('per-minute cap is enforced', third.delivered === false && third.reason === 'rate_limited', JSON.stringify(third));
  current += 61_000;
  const afterWindow = await notifier.send({ ai: 'gemini', conversation: 'Tiga', status: 'done', summary: 'ok' });
  check('per-minute window resets', afterWindow.delivered === true, JSON.stringify(afterWindow));

  const unsupported = createNotifier({ enabled: true, platform: 'darwin', root });
  const unsupportedResult = await unsupported.send({ conversation: 'Mac' });
  check('unsupported platform returns structured result', unsupportedResult.delivered === false && unsupportedResult.reason === 'unsupported_platform', JSON.stringify(unsupportedResult));
}

async function main() {
  await testFormat();
  await testAssets();
  await testWindowsAdapter();
  await testLinuxAdapter();
  await testNotifierService();
  console.log(`\n${pass} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
