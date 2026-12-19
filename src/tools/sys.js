import os from 'node:os';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { z } from 'zod';
import { promisify } from 'node:util';
import { config, mode } from '../config.js';
import { isWindows, findExecutable } from '../platform.js';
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

function parseDf(stdout) {
  const lines = String(stdout).trim().split(/\r?\n/);
  const pseudoFs = /^(tmpfs|devtmpfs|udev|squashfs|proc|sysfs|cgroup2?|devpts|securityfs|debugfs|tracefs|pstore|bpf|autofs|mqueue|hugetlbfs|fusectl|configfs|ramfs|rpc_pipefs|nsfs|binfmt_misc|efivarfs)$/;
  const drives = [];

  for (const line of lines.slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 6) continue;
    const [filesystem, blocks, used, available, capacity, ...mountParts] = parts;
    const mount = mountParts.join(' ');
    if (mount !== '/' && (pseudoFs.test(path.basename(filesystem)) || /^\/(run|sys|dev|proc|snap)(\/|$)/.test(mount))) {
      continue;
    }
    const total = Number(blocks) * 1024;
    const free = Number(available) * 1024;
    if (!Number.isFinite(total) || total <= 0) continue;
    const usedPercent =
      capacity.endsWith('%') && Number.isFinite(Number(capacity.slice(0, -1)))
        ? Number(capacity.slice(0, -1))
        : Number((used / Math.max(1, Number(blocks))) * 100).toFixed(1);
    drives.push({
      drive: mount,
      device: filesystem,
      label: null,
      total: formatBytes(total),
      free: formatBytes(free),
      usedPercent,
    });
  }
  return drives;
}

function pngDimensions(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(signature)) return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function captureBackends() {
  const wayland = Boolean(process.env.WAYLAND_DISPLAY);
  const x11 = Boolean(process.env.DISPLAY);
  const anyDisplay = wayland || x11;
  const backends = [];

  const grim = findExecutable('grim');
  if (grim && wayland) backends.push({ name: 'grim', bin: grim, region: true });
  const scrot = findExecutable('scrot');
  if (scrot && x11) backends.push({ name: 'scrot', bin: scrot, region: true });
  const importBin = findExecutable('import');
  if (importBin && x11) backends.push({ name: 'import', bin: importBin, region: false });
  const gnome = findExecutable('gnome-screenshot');
  if (gnome && anyDisplay) backends.push({ name: 'gnome-screenshot', bin: gnome, region: false });
  const spectacle = findExecutable('spectacle');
  if (spectacle && anyDisplay) backends.push({ name: 'spectacle', bin: spectacle, region: false });

  return backends;
}

async function captureWithBackend(backend, tmp, region) {
  const args = [];
  if (backend.name === 'grim') {
    if (region) args.push('-g', `${region.x},${region.y} ${region.width}x${region.height}`);
    args.push(tmp);
  } else if (backend.name === 'scrot') {
    args.push('-o');
    if (region) args.push('-a', `${region.x},${region.y},${region.width},${region.height}`);
    args.push(tmp);
  } else if (backend.name === 'import') {
    args.push('-window', 'root', tmp);
  } else if (backend.name === 'gnome-screenshot') {
    args.push('-f', tmp);
  } else if (backend.name === 'spectacle') {
    args.push('-b', '-n', '-o', tmp);
  }

  await fsp.rm(tmp, { force: true });
  await execFileAsync(backend.bin, args, { timeout: 15_000, maxBuffer: 1024 * 1024 });
}

async function convertToJpeg(source, { crop, maxWidth }) {
  const magick = findExecutable(['magick']);
  const imageMagick = magick || findExecutable(['convert']);
  if (imageMagick) {
    const args = [source];
    if (crop) args.push('-crop', `${crop.width}x${crop.height}+${crop.x}+${crop.y}`, '+repage');
    args.push('-resize', `${maxWidth}x>`, '-quality', String(config.imageQuality), 'jpg:-');
    const { stdout } = await execFileAsync(imageMagick, args, {
      encoding: 'buffer',
      maxBuffer: 20 * 1024 * 1024,
      timeout: 20_000,
    });
    return stdout;
  }

  const ffmpeg = findExecutable(['ffmpeg']);
  if (ffmpeg) {
    const filters = [];
    if (crop) filters.push(`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`);
    filters.push(`scale='min(${maxWidth},iw)':-2`);
    const quality = Math.max(2, Math.min(31, Math.round(31 - (config.imageQuality / 100) * 29)));
    const args = [
      '-v',
      'error',
      '-i',
      source,
      '-vf',
      filters.join(','),
      '-frames:v',
      '1',
      '-q:v',
      String(quality),
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      'pipe:1',
    ];
    const { stdout } = await execFileAsync(ffmpeg, args, {
      encoding: 'buffer',
      maxBuffer: 20 * 1024 * 1024,
      timeout: 20_000,
    });
    return stdout;
  }

  throw new Error('No JPEG converter found. Install ImageMagick (magick/convert) or ffmpeg for screen capture.');
}

async function capturePosixScreen({ region, maxWidth }) {
  const backends = captureBackends();
  if (!backends.length) {
    throw new Error(
      'Screen capture is not available: no display session or supported capture tool (install grim on Wayland, or scrot/ImageMagick on X11).',
    );
  }

  const tmp = path.join(
    os.tmpdir(),
    `baton-screen-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.png`,
  );
  const errors = [];

  try {
    for (const backend of backends) {
      try {
        await captureWithBackend(backend, tmp, region);
        const png = await fsp.readFile(tmp);
        const dims = pngDimensions(png);
        if (!dims) throw new Error(`${backend.name} did not produce a PNG image`);
        const crop = region && !backend.region ? region : null;
        const buffer = await convertToJpeg(tmp, { crop, maxWidth });
        let srcW = dims.width;
        let srcH = dims.height;
        if (crop) {
          srcW = Math.min(crop.width, dims.width);
          srcH = Math.min(crop.height, dims.height);
        }
        const outW = Math.min(srcW, maxWidth);
        const outH = outW === srcW ? srcH : Math.max(1, Math.round((srcH * outW) / srcW));
        return { buffer, info: `${outW}x${outH} from ${srcW}x${srcH}` };
      } catch (error) {
        const reason = error?.stderr?.toString().trim() || error?.message || String(error);
        errors.push(`${backend.name}: ${reason}`);
      }
    }
  } finally {
    await fsp.rm(tmp, { force: true });
  }

  throw new Error(`Screen capture failed (${errors.join('; ').slice(0, 500)})`);
}

async function captureWindowsScreen({ region, maxWidth }) {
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
    return { buffer, info: stdout.trim() };
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}

export function registerSysTools(server) {
  server.registerTool(
    'sys_info',
    {
      title: 'System information',
      description:
        'Read basic information about this PC: OS version, hostname, current user, CPU, RAM, uptime, and free space on the system drive. Read-only.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    tool('sys_info', async () => {
      const cpus = os.cpus();
      let disk = null;
      try {
        const drive = isWindows ? 'C:\\' : '/';
        disk = { drive: isWindows ? 'C:' : '/', ...(await statfs(drive)) };
      } catch (error) {
        disk = { drive: isWindows ? 'C:' : '/', error: error.message };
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
      description: 'List filesystems/mounts with total, used percent and free space. Read-only.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    tool('disk_usage', async () => {
      if (!isWindows) {
        const { stdout } = await execFileAsync('df', ['-kP'], {
          timeout: 15_000,
          windowsHide: true,
          maxBuffer: 1024 * 1024,
        });
        const drives = parseDf(stdout);
        if (!drives.length) return ok('No local filesystems reported.');
        return json({ drives });
      }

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
      description: `Capture the primary screen and return it as a real JPEG image (downscaled to ${config.imageMaxWidth}px wide by default). Pass region to zoom into a part of the screen. Nothing is written to disk unless save_path is given. This only looks at the screen; it cannot click the desktop.`,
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
      const { buffer, info } = isWindows
        ? await captureWindowsScreen({ region, maxWidth })
        : await capturePosixScreen({ region, maxWidth });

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
      return imageResult(buffer, 'image/jpeg', `screen ${info} jpeg ${formatBytes(buffer.length)}${saved}`);
    }),
  );
}
