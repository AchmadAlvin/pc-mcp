import { spawn } from 'node:child_process';
import { findExecutable } from '../platform.js';
import { linuxNotificationContent } from './format.js';
import { runCommand } from './run.js';

const NOTIFY_TIMEOUT_MS = 10_000;

function installHints(findExecutableFn, env = process.env) {
  if (env.WSL_DISTRO_NAME) {
    return ['WSL: pastikan DBus session tersedia (WSLg) atau jalankan di desktop Linux native.'];
  }
  if (findExecutableFn('pacman')) return ['Arch: sudo pacman -S --needed libnotify'];
  if (findExecutableFn('apt-get')) return ['Debian/Ubuntu: sudo apt install libnotify-bin'];
  if (findExecutableFn('dnf')) return ['Fedora: sudo dnf install libnotify'];
  if (findExecutableFn('zypper')) return ['openSUSE: sudo zypper install libnotify-tools'];
  if (findExecutableFn('apk')) return ['Alpine: sudo apk add libnotify'];
  return ['Install libnotify (notify-send) atau glib2 (gdbus) lewat package manager kamu.'];
}

function notifySendArgs(content, icon) {
  const args = ['-a', 'Baton'];
  if (icon) args.push('-i', icon);
  args.push('-u', content.urgency, '-t', String(NOTIFY_TIMEOUT_MS), '--', content.summary, content.body);
  return args;
}

function gdbusArgs(content, icon) {
  return [
    'call',
    '--session',
    '--dest',
    'org.freedesktop.Notifications',
    '--object-path',
    '/org/freedesktop/Notifications',
    '--method',
    'org.freedesktop.Notifications.Notify',
    'Baton',
    '0',
    icon || '',
    content.summary,
    content.body,
    '[]',
    '{}',
    String(NOTIFY_TIMEOUT_MS),
  ];
}

export function createLinuxNotifier({
  findExecutableFn = findExecutable,
  spawnFn = spawn,
  timeoutMs = 5000,
  env = process.env,
} = {}) {
  return {
    async send(model, { iconPath = null } = {}) {
      const content = linuxNotificationContent(model);
      const icon = iconPath || '';
      const helpers = [
        { name: 'notify-send', args: () => notifySendArgs(content, icon) },
        { name: 'dunstify', args: () => notifySendArgs(content, icon) },
        { name: 'gdbus', args: () => gdbusArgs(content, icon) },
      ];

      let tried = 0;
      let lastError = '';
      for (const helper of helpers) {
        const executable = findExecutableFn(helper.name);
        if (!executable) continue;
        tried += 1;
        const result = await runCommand(spawnFn, executable, helper.args(), { timeoutMs });
        if (result.ok) return { delivered: true, channel: helper.name };
        lastError = result.error === 'timeout' ? 'timeout' : result.stderr || result.error;
      }

      const hints = installHints(findExecutableFn, env);
      if (tried === 0) {
        return { delivered: false, reason: 'no_helper', hints };
      }
      return { delivered: false, reason: 'helper_failed', detail: lastError, hints };
    },
  };
}
