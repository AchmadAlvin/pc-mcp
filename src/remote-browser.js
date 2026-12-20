// Baton Browser Bridge: a local-only WebSocket bridge between the MCP server and the
// "Baton Browser Bridge" Chrome/Edge extension. The extension connects to ws://127.0.0.1:<port>/extension
// (never through the public tunnel) and executes CDP commands in the user's real browser tabs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { config, projectRoot, version } from './config.js';
import { auditSafe } from './safety.js';

const PAIR_TTL_MS = 10 * 60_000;
// Short, human-typed pairing codes. 32 symbols, 8 characters -> 40 bits of entropy,
// single use, 10 minute lifetime and only accepted over a loopback connection.
const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_AUTH_TOKENS = 5;
const MAX_FAILED_PAIR_ATTEMPTS = 8;
const PAIR_ATTEMPT_WINDOW_MS = 60_000;
const MAX_WS_PAYLOAD = 24 * 1024 * 1024;
const HEARTBEAT_MS = 20_000;
const DEFAULT_CALL_TIMEOUT_MS = 30_000;

const clients = new Map();
const pending = new Map();
const failedPairAttempts = [];
let nextClientId = 1;
let nextMessageId = 1;
let wss = null;
let heartbeatTimer = null;
let attached = false;
let pairState = null;

function authFile() {
  return path.join(config.logDir, 'extension-auth.json');
}

function isLoopbackAddress(address) {
  const value = String(address ?? '').trim();
  return value === '127.0.0.1' || value === '::1' || value === '::ffff:127.0.0.1';
}

function isLocalHostHeader(raw) {
  const host = String(raw ?? '').trim().toLowerCase();
  if (!host) return false;
  let hostname = host;
  if (hostname.startsWith('[')) {
    const end = hostname.indexOf(']');
    if (end < 0) return false;
    hostname = hostname.slice(1, end);
  } else {
    hostname = hostname.replace(/:\d+$/, '');
  }
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
}

// True only for a direct request from this machine. Cloudflare adds forwarding headers even
// though cloudflared itself connects over loopback, and requiring a loopback Host header
// blocks DNS rebinding. Anything that came through the tunnel (or a proxy) is rejected.
export function isDirectLocalRequest(req) {
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return false;
  const headers = req.headers ?? {};
  for (const name of [
    'cf-connecting-ip',
    'cf-ray',
    'cf-visitor',
    'cf-ipcountry',
    'true-client-ip',
    'x-forwarded-for',
    'x-forwarded-proto',
    'x-forwarded-host',
    'x-real-ip',
    'forwarded',
  ]) {
    if (headers[name]) return false;
  }
  return isLocalHostHeader(headers.host);
}

function readAuthTokens() {
  try {
    const raw = JSON.parse(fs.readFileSync(authFile(), 'utf8'));
    const list = Array.isArray(raw?.tokens) ? raw.tokens : [];
    return list
      .filter((entry) => typeof entry?.hash === 'string' && /^[0-9a-f]{64}$/.test(entry.hash))
      .map((entry) => ({
        hash: entry.hash,
        paired_at: typeof entry.paired_at === 'string' ? entry.paired_at : null,
      }));
  } catch {
    return [];
  }
}

function writeAuthTokens(tokens) {
  const file = authFile();
  fs.mkdirSync(config.logDir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify({ tokens }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function tokenIsKnown(token) {
  if (typeof token !== 'string' || token.length < 20) return false;
  const candidate = Buffer.from(hashToken(token), 'hex');
  let matched = false;
  for (const entry of readAuthTokens()) {
    const stored = Buffer.from(entry.hash, 'hex');
    if (stored.length === candidate.length && crypto.timingSafeEqual(stored, candidate)) matched = true;
  }
  return matched;
}

function generateToken() {
  const token = crypto.randomBytes(32).toString('base64url');
  const hash = hashToken(token);
  const tokens = readAuthTokens();
  tokens.push({ hash, paired_at: new Date().toISOString() });
  while (tokens.length > MAX_AUTH_TOKENS) tokens.shift();
  writeAuthTokens(tokens);
  return token;
}

function generatePairCode() {
  let code = '';
  for (let i = 0; i < 8; i += 1) code += PAIR_ALPHABET[crypto.randomInt(0, PAIR_ALPHABET.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function normalizePairCode(value) {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function pairCodeMatches(code) {
  if (!pairState) return false;
  if (Date.now() > pairState.expiresAt) {
    pairState = null;
    return false;
  }
  const given = Buffer.from(hashToken(normalizePairCode(code)), 'hex');
  const expected = Buffer.from(pairState.hash, 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

function recentFailedPairs() {
  const cutoff = Date.now() - PAIR_ATTEMPT_WINDOW_MS;
  while (failedPairAttempts.length && failedPairAttempts[0] < cutoff) failedPairAttempts.shift();
  return failedPairAttempts.length;
}

function publicHost() {
  const host = String(config.host || '127.0.0.1');
  return host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
}

export function remoteBrowserEndpoint() {
  const host = publicHost();
  const formatted = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `ws://${formatted}:${config.port}/extension`;
}

function setupPageUrl() {
  const host = publicHost();
  const formatted = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `http://${formatted}:${config.port}/extension`;
}

function activeClient() {
  let best = null;
  for (const client of clients.values()) {
    if (!client.authenticated || client.ws.readyState !== WebSocket.OPEN) continue;
    if (!best || client.lastSeenAt > best.lastSeenAt) best = client;
  }
  return best;
}

function clientSummary(client) {
  return {
    browser: client.info?.browser ?? 'Chromium',
    extension_version: client.info?.extension_version ?? null,
    connected_at: new Date(client.connectedAt).toISOString(),
  };
}

export function getRemoteBrowserStatus() {
  const tokens = readAuthTokens();
  const connected = [...clients.values()].filter((client) => client.authenticated);
  const active = activeClient();
  return {
    paired: tokens.length > 0,
    paired_clients: tokens.length,
    connected: Boolean(active),
    server_url: remoteBrowserEndpoint(),
    extension_path: path.join(projectRoot, 'extension'),
    setup_page: setupPageUrl(),
    clients: connected.map(clientSummary),
    pairing_active: Boolean(pairState && Date.now() < pairState.expiresAt),
    active_browser: active ? clientSummary(active) : null,
  };
}

export function createPairingCode() {
  const code = generatePairCode();
  const expiresAt = Date.now() + PAIR_TTL_MS;
  pairState = { hash: hashToken(normalizePairCode(code)), expiresAt };
  failedPairAttempts.length = 0;
  auditSafe({ event: 'extension_pairing_created' });
  return {
    code,
    expiresAt: new Date(expiresAt).toISOString(),
    expiresInSeconds: Math.round(PAIR_TTL_MS / 1000),
  };
}

export function revokeExtensionPairing() {
  try {
    fs.rmSync(authFile(), { force: true });
  } catch {
    // ignore
  }
  pairState = null;
  let disconnected = 0;
  for (const client of [...clients.values()]) {
    try {
      client.ws.close(4004, 'revoked');
    } catch {
      // ignore
    }
    disconnected += 1;
  }
  auditSafe({ event: 'extension_revoked', disconnected });
  return { revoked: true, disconnected };
}

function sendJson(client, payload) {
  if (client.ws.readyState !== WebSocket.OPEN) return false;
  try {
    client.ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function rejectPendingForClient(clientId, reason) {
  for (const [id, entry] of [...pending.entries()]) {
    if (entry.clientId !== clientId) continue;
    clearTimeout(entry.timer);
    pending.delete(id);
    entry.reject(new Error(reason));
  }
}

function dropClient(client, reason) {
  if (!clients.has(client.id)) return;
  clients.delete(client.id);
  rejectPendingForClient(client.id, 'Baton Browser Bridge terputus saat perintah berjalan. Coba lagi.');
  if (client.authenticated) {
    auditSafe({ event: 'extension_disconnected', client_id: client.id, reason });
  }
}

function cleanInfo(raw) {
  const info = raw && typeof raw === 'object' ? raw : {};
  const clip = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : null);
  return {
    browser: clip(info.browser, 60) || 'Chromium',
    extension_version: clip(info.extension_version, 30),
    user_agent: clip(info.user_agent, 240),
    platform: clip(info.platform, 60),
  };
}

function handleAuth(client, message) {
  if (!tokenIsKnown(message.token)) {
    auditSafe({ event: 'extension_auth_failed', client_id: client.id });
    sendJson(client, {
      type: 'error',
      code: 'auth_failed',
      message: 'Token ekstensi tidak valid atau sudah dicabut. Pair ulang lewat remote_browser_connect.',
    });
    setTimeout(() => {
      try {
        client.ws.close(4003, 'auth_failed');
      } catch {
        // ignore
      }
    }, 100).unref?.();
    return;
  }
  client.authenticated = true;
  client.info = cleanInfo(message.info);
  client.lastSeenAt = Date.now();
  sendJson(client, { type: 'ready', server: config.name, version });
  auditSafe({
    event: 'extension_connected',
    client_id: client.id,
    browser: client.info.browser,
    extension_version: client.info.extension_version,
  });
}

function handlePair(client, message) {
  if (recentFailedPairs() >= MAX_FAILED_PAIR_ATTEMPTS) {
    sendJson(client, {
      type: 'error',
      code: 'pair_rate_limited',
      message: 'Terlalu banyak percobaan kode pairing. Tunggu 1 menit atau buat kode baru.',
    });
    return;
  }
  if (!pairCodeMatches(message.code)) {
    failedPairAttempts.push(Date.now());
    auditSafe({ event: 'extension_pair_failed', client_id: client.id });
    sendJson(client, {
      type: 'error',
      code: 'pair_failed',
      message: 'Kode pairing salah atau sudah kedaluwarsa. Buat kode baru dengan remote_browser_connect(action="pair").',
    });
    return;
  }
  pairState = null;
  failedPairAttempts.length = 0;
  const token = generateToken();
  client.authenticated = true;
  client.info = cleanInfo(message.info);
  client.lastSeenAt = Date.now();
  sendJson(client, { type: 'paired', token, server: config.name, version });
  auditSafe({
    event: 'extension_paired',
    client_id: client.id,
    browser: client.info.browser,
    extension_version: client.info.extension_version,
  });
}

function handleMessage(client, data, isBinary) {
  client.alive = true;
  if (isBinary) return;
  let message;
  try {
    message = JSON.parse(data.toString('utf8'));
  } catch {
    return;
  }
  if (!message || typeof message !== 'object') return;
  // Heartbeat pongs keep the socket alive but must not reorder which paired browser is
  // considered the newest, otherwise two connected browsers would flap every heartbeat.
  if (message.type === 'pong') return;
  client.lastSeenAt = Date.now();

  if (message.type === 'auth') return handleAuth(client, message);
  if (message.type === 'pair') return handlePair(client, message);
  if (message.type === 'result') {
    const entry = pending.get(message.id);
    if (!entry || entry.clientId !== client.id) return;
    clearTimeout(entry.timer);
    pending.delete(message.id);
    if (message.ok) {
      entry.resolve(message.result);
    } else {
      const detail =
        typeof message.error === 'string'
          ? message.error
          : message.error?.message ?? 'Perintah gagal di ekstensi.';
      entry.reject(new Error(String(detail).slice(0, 1800)));
    }
    return;
  }
  if (message.type === 'log') return;
  // Unauthenticated sockets may only pair; ignore everything else.
}

export function callExtension(method, params = {}, options = {}) {
  const client = activeClient();
  if (!client) {
    throw new Error(
      'Baton Browser Bridge belum terhubung. Jalankan remote_browser_connect(action="status"). Jika belum terpasang, minta pengguna memasang ekstensi dari folder yang dikembalikan remote_browser_connect(action="pair") lalu memasukkan kode pairing di popup ekstensi.',
    );
  }
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || DEFAULT_CALL_TIMEOUT_MS);
  const id = `c${nextMessageId++}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(
        new Error(
          `Ekstensi tidak menjawab dalam ${Math.round(timeoutMs / 1000)} detik untuk perintah ${method}. Coba lagi atau cek tab tujuan.`,
        ),
      );
    }, timeoutMs);
    timer.unref?.();
    pending.set(id, { resolve, reject, timer, clientId: client.id, method });
    if (!sendJson(client, { type: 'call', id, method, params })) {
      clearTimeout(timer);
      pending.delete(id);
      reject(new Error('Gagal mengirim perintah ke Baton Browser Bridge (koneksi sedang menutup). Coba lagi.'));
    }
  });
}

function heartbeat() {
  for (const client of [...clients.values()]) {
    if (!client.alive) {
      dropClient(client, 'heartbeat_timeout');
      try {
        client.ws.terminate();
      } catch {
        // ignore
      }
      continue;
    }
    client.alive = false;
    try {
      client.ws.ping();
    } catch {
      // ignore
    }
    if (client.authenticated) sendJson(client, { type: 'ping', t: Date.now() });
  }
}

function rejectUpgrade(socket, status, text) {
  try {
    socket.write(
      `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${text.length}\r\n\r\n${text}`,
    );
  } catch {
    // ignore
  }
  socket.destroy();
}

export function attachRemoteBrowser(httpServer) {
  if (attached) return;
  attached = true;
  wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD,
    perMessageDeflate: false,
  });

  httpServer.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      pathname = '';
    }
    if (pathname !== '/extension') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }
    if (!isDirectLocalRequest(req)) {
      auditSafe({ event: 'extension_ws_rejected', reason: 'not_local' });
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    // Browser pages send an Origin header. Only the extension may connect over a browser;
    // non-browser local clients (tests, CLI) send no Origin.
    const origin = String(req.headers.origin ?? '');
    if (origin && !/^chrome-extension:\/\/[a-p]{32}$/i.test(origin)) {
      auditSafe({ event: 'extension_ws_rejected', reason: 'bad_origin' });
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws, req) => {
    const client = {
      id: nextClientId++,
      ws,
      connectedAt: Date.now(),
      lastSeenAt: Date.now(),
      authenticated: false,
      info: null,
      alive: true,
    };
    clients.set(client.id, client);
    ws.on('message', (data, isBinary) => handleMessage(client, data, isBinary));
    ws.on('pong', () => {
      client.alive = true;
    });
    ws.on('close', () => dropClient(client, 'closed'));
    ws.on('error', () => dropClient(client, 'error'));
    sendJson(client, {
      type: 'hello',
      server: config.name,
      version,
      auth_required: true,
      paired: readAuthTokens().length > 0,
      origin: req.headers.origin ?? null,
    });
  });

  heartbeatTimer = setInterval(heartbeat, HEARTBEAT_MS);
  heartbeatTimer.unref?.();
}

export function closeRemoteBrowser() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  for (const [id, entry] of [...pending.entries()]) {
    clearTimeout(entry.timer);
    pending.delete(id);
    entry.reject(new Error('Server Baton berhenti.'));
  }
  for (const client of [...clients.values()]) {
    sendJson(client, { type: 'detach' });
    try {
      client.ws.close(1001, 'server shutting down');
    } catch {
      // ignore
    }
  }
  clients.clear();
  if (wss) {
    try {
      wss.close();
    } catch {
      // ignore
    }
    wss = null;
  }
  attached = false;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderExtensionSetupPage() {
  const status = getRemoteBrowserStatus();
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Baton Browser Bridge</title>
<style>
  :root { color-scheme: light dark; font-family: Segoe UI, system-ui, sans-serif; }
  body { max-width: 720px; margin: 40px auto; padding: 0 20px; line-height: 1.55; }
  code, pre { background: rgba(127,127,127,.18); border-radius: 6px; padding: 2px 6px; }
  pre { padding: 10px 12px; overflow: auto; }
  .pill { display: inline-block; padding: 2px 10px; border-radius: 999px; font-weight: 600; font-size: 13px; }
  .on { background: #1f7a3d; color: #fff; }
  .off { background: #8a2f2f; color: #fff; }
  ol { padding-left: 22px; }
  small { opacity: .75; }
</style>
</head>
<body>
<h1>Baton Browser Bridge</h1>
<p>Status: <span id="status" class="pill off">memeriksa...</span></p>
<p>Halaman ini hanya bisa dibuka dari komputer ini (loopback). Ekstensi menghubungkan browser Chrome/Edge/Brave milikmu ke server Baton lokal lewat CDP, sehingga agent bisa membuka tab, mengklik, mengetik, dan membaca halaman di browser aslimu.</p>
<h2>Langkah pemasangan</h2>
<ol>
  <li>Buka <code>chrome://extensions</code> (atau <code>edge://extensions</code> / <code>brave://extensions</code>).</li>
  <li>Aktifkan <b>Developer mode</b>, klik <b>Load unpacked</b>, lalu pilih folder:<pre>${escapeHtml(status.extension_path)}</pre></li>
  <li>Di chat, minta agent menjalankan <code>remote_browser_connect(action="pair")</code> untuk mendapatkan kode pairing.</li>
  <li>Klik ikon ekstensi <b>Baton Browser Bridge</b>, pastikan URL server <code>${escapeHtml(status.server_url)}</code>, masukkan kode pairing, lalu klik <b>Hubungkan</b>.</li>
</ol>
<p><small>Kode pairing sekali pakai dan berlaku 10 menit. Token ekstensi disimpan sebagai hash di <code>logs/extension-auth.json</code>. Cabut akses kapan saja dengan <code>remote_browser_connect(action="revoke")</code>.</small></p>
<h2>Info</h2>
<ul>
  <li>URL server: <code>${escapeHtml(status.server_url)}</code></li>
  <li>Sudah dipasangkan: <span id="paired">${status.paired ? 'ya' : 'belum'}</span></li>
  <li>Server: Baton v${escapeHtml(version)}</li>
</ul>
<script>
(async function () {
  const pill = document.getElementById('status');
  const paired = document.getElementById('paired');
  async function refresh() {
    try {
      const res = await fetch('/extension/status', { cache: 'no-store' });
      const data = await res.json();
      paired.textContent = data.paired ? 'ya' : 'belum';
      if (data.connected) {
        const active = data.active_browser || (data.clients && data.clients[0]) || {};
        pill.textContent = 'Terhubung ke ' + (active.browser || 'browser');
        pill.className = 'pill on';
      } else {
        pill.textContent = data.paired ? 'Belum terhubung (buka browser / ekstensi)' : 'Belum dipasangkan';
        pill.className = 'pill off';
      }
    } catch (error) {
      pill.textContent = 'Server tidak menjawab';
      pill.className = 'pill off';
    }
  }
  refresh();
  setInterval(refresh, 2000);
})();
</script>
</body>
</html>`;
}
