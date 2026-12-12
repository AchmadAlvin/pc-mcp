import os from 'node:os';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { z } from 'zod';
import { promisify } from 'node:util';
import { config, mode } from '../config.js';
import { imageResult, json, ok, tool, formatBytes } from '../result.js';
import { resolveInside, toRelative } from '../safety.js';

const execFileAsync = promisify(execFile);

const MAX_IMAGE_BYTES = 2.5 * 1024 * 1024;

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

function powershell(script, timeout) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    timeout,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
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
      const { stdout } = await powershell(script, 15_000);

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

  // Screen capture exposes everything visible on the desktop (notifications, password managers, chats),
  // so it only exists when the mode allows it (unrestricted, or MCP_ENABLE_SCREEN=1).
  if (!config.screenEnabled) return;

  server.registerTool(
    'screen_capture',
    {
      title: 'Screenshot of your screen (returned as image)',
      description: `Capture the primary Windows screen and return it as a real JPEG image (downscaled to ${config.imageMaxWidth}px wide by default). Pass region to zoom into a part of the screen. Nothing is written to disk unless save_path is given. This only looks at the screen; it cannot click the desktop.`,
      inputSchema: {
        region: z
          .object({
            x: z.number().int(),
            y: z.number().int(),
            width: z.number().int().min(16).max(16000),
            height: z.number().int().min(16).max(16000),
          })
          .optional()
          .describe('Screen region in pixels. Omit for the whole primary screen.'),
        max_width: z.number().int().min(320).max(3840).optional().describe('Downscale to this width in pixels.'),
        save_path: z
          .string()
          .optional()
          .describe('Optional .jpg path to also save a copy. Never overwrites an existing file.'),
      },
      annotations: { readOnlyHint: true },
    },
    tool('screen_capture', async ({ region, max_width, save_path }) => {
      let saveTarget = null;
      if (save_path) {
        if (!/\.jpe?g$/i.test(save_path)) throw new Error('save_path must end with .jpg or .jpeg.');
        saveTarget = resolveInside(save_path);
        if (await fsp.stat(saveTarget).catch(() => null)) {
          throw new Error(`${toRelative(saveTarget)} already exists; refusing to overwrite.`);
        }
      }

      const maxWidth = max_width ?? config.imageMaxWidth;
      const tmp = path.join(os.tmpdir(), `pc-mcp-screen-${process.pid}-${Date.now()}.jpg`);
      const area = region
        ? `$x=${region.x}; $y=${region.y}; $w=${region.width}; $h=${region.height}`
        : '$x=$b.Left; $y=$b.Top; $w=$b.Width; $h=$b.Height';
      const script = [
        'Add-Type -AssemblyName System.Drawing,System.Windows.Forms',
        "Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class PcMcpDpi { [DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware(); }'",
        '[void][PcMcpDpi]::SetProcessDPIAware()',
        '$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds',
        area,
        '$bmp = New-Object System.Drawing.Bitmap $w, $h',
        '$g = [System.Drawing.Graphics]::FromImage($bmp)',
        '$g.CopyFromScreen($x, $y, 0, 0, $bmp.Size)',
        '$g.Dispose()',
        `$maxW = ${maxWidth}`,
        '$srcW = $w; $srcH = $h',
        'if ($w -gt $maxW) {',
        '  $nh = [int][Math]::Round($h * $maxW / $w)',
        '  $out = New-Object System.Drawing.Bitmap $maxW, $nh',
        '  $g2 = [System.Drawing.Graphics]::FromImage($out)',
        '  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
        '  $g2.DrawImage($bmp, 0, 0, $maxW, $nh)',
        '  $g2.Dispose(); $bmp.Dispose(); $bmp = $out',
        '}',
        "$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1",
        '$ep = New-Object System.Drawing.Imaging.EncoderParameters 1',
        `$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]${config.imageQuality})`,
        `$bmp.Save('${tmp.replace(/'/g, "''")}', $codec, $ep)`,
        'Write-Output ("{0}x{1} from {2}x{3}" -f $bmp.Width, $bmp.Height, $srcW, $srcH)',
        '$bmp.Dispose()',
      ].join('\n');

      try {
        const { stdout } = await powershell(script, 25_000);
        const buffer = await fsp.readFile(tmp);
        if (buffer.length > MAX_IMAGE_BYTES) {
          throw new Error(
            `Screenshot is ${formatBytes(buffer.length)}, too large to send. Retry with a smaller max_width or a region.`,
          );
        }
        if (saveTarget) {
          await fsp.mkdir(path.dirname(saveTarget), { recursive: true });
          await fsp.writeFile(saveTarget, buffer, { flag: 'wx' });
        }
        const saved = saveTarget ? ` saved=${toRelative(saveTarget)}` : '';
        return imageResult(buffer, 'image/jpeg', `screen ${stdout.trim()} jpeg ${formatBytes(buffer.length)}${saved}`);
      } finally {
        await fsp.rm(tmp, { force: true });
      }
    }),
  );
}
