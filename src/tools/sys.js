import os from 'node:os';
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config, mode } from '../config.js';
import { json, ok, tool, formatBytes } from '../result.js';

const execFileAsync = promisify(execFile);

async function statfs(target) {
  const stats = await fsp.statfs(target);
  const total = stats.blocks * stats.bsize;
  const free = stats.bavail * stats.bsize;
  return {
    totalBytes: total,
    freeBytes: free,
    usedBytes: total - free,
    total: formatBytes(total),
    free: formatBytes(free),
  };
}

export function registerSysTools(server) {
  server.registerTool(
    'sys_info',
    {
      title: 'System information',
      description:
        'Read basic information about the Windows PC: OS version, hostname, current user, CPU, RAM, uptime, and free space on drive C:. Read-only.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    tool('sys_info', async () => {
      const cpus = os.cpus();
      let disk = null;
      try {
        disk = { drive: 'C:', ...(await statfs('C:\\')) };
      } catch (error) {
        disk = { drive: 'C:', error: error.message };
      }

      return json({
        hostname: os.hostname(),
        platform: `${os.type()} ${os.release()}`,
        arch: os.arch(),
        user: os.userInfo().username,
        uptimeHours: Number((os.uptime() / 3600).toFixed(1)),
        cpu: cpus[0]?.model?.trim() ?? 'unknown',
        cpuCores: cpus.length,
        memory: {
          total: formatBytes(os.totalmem()),
          free: formatBytes(os.freemem()),
        },
        disk,
        node: process.version,
        sandbox: config.root,
        mode,
      });
    }),
  );

  server.registerTool(
    'disk_usage',
    {
      title: 'Disk usage',
      description: 'List fixed drives with total and free space. Read-only.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    tool('disk_usage', async () => {
      const script =
        "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,VolumeName,Size,FreeSpace | ConvertTo-Json -Compress";
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout: 15_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      );

      const raw = stdout.trim();
      if (!raw) return ok('No fixed drives reported.');

      const parsed = JSON.parse(raw);
      const drives = (Array.isArray(parsed) ? parsed : [parsed]).map((drive) => ({
        drive: drive.DeviceID,
        label: drive.VolumeName || null,
        total: formatBytes(Number(drive.Size)),
        free: formatBytes(Number(drive.FreeSpace)),
        usedPercent:
          Number(drive.Size) > 0
            ? Number((((Number(drive.Size) - Number(drive.FreeSpace)) / Number(drive.Size)) * 100).toFixed(1))
            : null,
      }));

      return json({ drives });
    }),
  );
}
