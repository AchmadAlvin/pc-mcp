import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { config, mode, projectRoot } from './config.js';
import { createMcpServer, version } from './mcp.js';
import { closeBrowser } from './tools/browser.js';
import {
  attachRemoteBrowser,
  closeRemoteBrowser,
  getRemoteBrowserStatus,
  isDirectLocalRequest,
  renderExtensionSetupPage,
} from './remote-browser.js';
import {
  getGrillSessionByToken,
  isGrillExpired,
  renderGrillDonePage,
  renderGrillExpiredPage,
  renderGrillFormPage,
  renderGrillLaunchPage,
  submitGrillAnswers,
} from './tools/grill.js';
import { rateLimit, requestContext, auditSafe } from './safety.js';

const tokenHash = crypto.createHash('sha256').update(config.token).digest();
const startedAt = Date.now();
const pauseFile = path.join(projectRoot, 'PAUSE');
const httpLogPath = path.join(config.logDir, 'http.log');

function isPaused() {
  return fs.existsSync(pauseFile);
}

function rotateLogs() {
  const maxBytes = 5 * 1024 * 1024;
  for (const file of ['audit.jsonl', 'http.log']) {
    const full = path.join(config.logDir, file);
    try {
      if (fs.statSync(full).size <= maxBytes) continue;
      // Include the time: two rotations on the same day must not collide, or the second
      // rename fails and the log keeps growing past the cap.
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      const suffix = full.endsWith('.jsonl') ? '.jsonl' : '.log';
      const base = full.slice(0, -suffix.length);
      let target = `${base}-${stamp}${suffix}`;
      for (let attempt = 2; fs.existsSync(target); attempt += 1) {
        target = `${base}-${stamp}-${attempt}${suffix}`;
      }
      fs.renameSync(full, target);
    } catch (error) {
      auditSafe({ event: 'log_rotate_failed', file, error: error?.message ?? String(error) });
    }
  }
}

function logHttp(req, res, startedAtMs) {
  const safePath = req.path
    .replace(/\/t\/[^/]+/, '/t/:token')
    .replace(/\/grill\/[^/]+/, '/grill/:token');
  const line =
    JSON.stringify({
      ts: new Date().toISOString(),
      ip: clientIp(req),
      method: req.method,
      path: safePath,
      rpc: req.body?.method ?? null,
      status: res.statusCode,
      ms: Date.now() - startedAtMs,
      ua: req.get('user-agent') ?? null,
      cfRay: req.get('cf-ray') ?? null,
    }) + '\n';

  fs.mkdir(config.logDir, { recursive: true }, () => {
    fs.appendFile(httpLogPath, line, () => {});
  });
}

rotateLogs();

function tokenMatches(candidate) {
  if (typeof candidate !== 'string' || candidate.length === 0) return false;
  const candidateHash = crypto.createHash('sha256').update(candidate).digest();
  return crypto.timingSafeEqual(candidateHash, tokenHash);
}

function requestTokens(req) {
  return [
    req.params?.token,
    (req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim(),
    (req.get('x-mcp-token') || '').trim(),
    typeof req.query.key === 'string' ? req.query.key : '',
  ].filter((token) => typeof token === 'string' && token.length > 0);
}

// One URL, one token. Whoever holds it gets the capabilities of the configured MCP_MODE.
function isAuthorized(req) {
  return requestTokens(req).some(tokenMatches);
}

function isLoopbackAddress(address) {
  const value = String(address ?? '').trim();
  return value === '127.0.0.1' || value === '::1' || value === '::ffff:127.0.0.1';
}

function cleanIp(value) {
  const candidate = String(value ?? '').trim();
  // IP literal only: reject arbitrary header values that would pollute rate-limit buckets.
  if (candidate.length > 64) return '';
  if (!/^[0-9a-fA-F:.]+$/.test(candidate)) return '';
  return candidate;
}

function clientIp(req) {
  const remote = req.socket?.remoteAddress ?? '';
  // cloudflared connects to the local server over loopback and Cloudflare sets
  // cf-connecting-ip. Only trust that header on loopback connections so a direct or
  // LAN client cannot spoof its IP to bypass rate limits or forge audit entries.
  if (isLoopbackAddress(remote)) {
    const cf = cleanIp(req.get('cf-connecting-ip'));
    if (cf) return cf;
  }
  return cleanIp(req.ip) || cleanIp(remote) || 'unknown';
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

app.use((req, res, next) => {
  const requestStartedAt = Date.now();
  res.on('finish', () => logHttp(req, res, requestStartedAt));
  next();
});

app.use(express.json({ limit: '1mb', type: ['application/json', 'application/*+json'] }));
app.use(express.urlencoded({ extended: false, limit: '256kb' }));

app.use((error, req, res, next) => {
  if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large') {
    return res.status(400).json({
      jsonrpc: '2.0',
      error: { code: -32700, message: 'Invalid or oversized JSON body.' },
      id: null,
    });
  }
  return next(error);
});

app.get('/healthz', (req, res) => {
  const paused = isPaused();
  res.status(paused ? 503 : 200).json({
    ok: !paused,
    service: config.name,
    version,
    mode,
    paused,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
  });
});

app.options(['/mcp', '/t/:token/mcp'], (req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(204).end();
});

async function handleMcp(req, res) {
  const ip = clientIp(req);

  if (!isAuthorized(req)) {
    // Unknown token: rate-limit harder and answer like a missing route.
    if (!rateLimit(`denied:${ip}`, 30)) {
      return res.status(429).type('text/plain').send('Too Many Requests');
    }
    auditSafe({ event: 'auth_failed', ip, ua: req.get('user-agent') ?? null });
    return res.status(404).type('text/plain').send('Not Found');
  }

  if (!rateLimit('owner') || !rateLimit(ip)) {
    auditSafe({ event: 'rate_limited', ip });
    return res.status(429).type('text/plain').send('Too Many Requests');
  }

  if (isPaused()) {
    auditSafe({ event: 'paused_rejected', ip });
    return res.status(503).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Server is paused by the owner.' },
      id: null,
    });
  }

  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: config.jsonResponse,
  });

  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  try {
    await server.connect(transport);
    await requestContext.run(
      {
        ip,
        agentId: 'owner',
        role: 'owner',
        host: req.get('host') ?? null,
        userAgent: req.get('user-agent') ?? null,
        protocol: (req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim(),
      },
      () => transport.handleRequest(req, res, req.body),
    );
  } catch (error) {
    auditSafe({ event: 'request_error', ip, error: error?.message ?? String(error) });
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error.' },
        id: null,
      });
    } else {
      res.end();
    }
  }
}

app.post(['/mcp', '/t/:token/mcp'], handleMcp);

app.get(['/mcp', '/t/:token/mcp'], (req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed. This server is stateless; use POST.' },
    id: null,
  });
});

app.delete(['/mcp', '/t/:token/mcp'], (req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed. This server is stateless.' },
    id: null,
  });
});

// Grill form pages. The URL carries a per-session token (not the owner MCP token); an unknown
// token gets the same plain 404 as a wrong connector token. Sessions are created by grill_ask.
function grillRateLimited(req, bucket) {
  return !rateLimit(`${bucket}:${clientIp(req)}`, 30);
}

app.get('/grill-launch/:token', async (req, res) => {
  const ip = clientIp(req);
  if (isPaused()) return res.status(503).type('text/plain').send('Server is paused.');
  if (grillRateLimited(req, 'grill-view')) return res.status(429).type('text/plain').send('Too Many Requests');
  try {
    const session = await getGrillSessionByToken(req.params.token);
    if (!session) {
      auditSafe({ event: 'grill_not_found', ip });
      return res.status(404).type('text/plain').send('Not Found');
    }
    if (session.status === 'answered') return res.type('html').send(renderGrillDonePage(session));
    if (isGrillExpired(session)) return res.status(410).type('html').send(renderGrillExpiredPage());
    return res.type('html').send(renderGrillLaunchPage(session, req.params.token));
  } catch (error) {
    auditSafe({ event: 'grill_page_error', ip, error: error?.message ?? String(error) });
    return res.status(500).type('text/plain').send('Internal Server Error');
  }
});

app.get('/grill/:token', async (req, res) => {
  const ip = clientIp(req);
  if (isPaused()) return res.status(503).type('text/plain').send('Server is paused.');
  if (grillRateLimited(req, 'grill-view')) return res.status(429).type('text/plain').send('Too Many Requests');
  try {
    const session = await getGrillSessionByToken(req.params.token);
    if (!session) {
      auditSafe({ event: 'grill_not_found', ip });
      return res.status(404).type('text/plain').send('Not Found');
    }
    if (session.status === 'answered') return res.type('html').send(renderGrillDonePage(session));
    if (isGrillExpired(session)) return res.status(410).type('html').send(renderGrillExpiredPage());
    return res.type('html').send(renderGrillFormPage(session, req.params.token));
  } catch (error) {
    auditSafe({ event: 'grill_page_error', ip, error: error?.message ?? String(error) });
    return res.status(500).type('text/plain').send('Internal Server Error');
  }
});

app.post('/grill/:token/submit', async (req, res) => {
  const ip = clientIp(req);
  const token = req.params.token;
  if (isPaused()) return res.status(503).type('text/plain').send('Server is paused.');
  if (grillRateLimited(req, 'grill-submit')) return res.status(429).type('text/plain').send('Too Many Requests');
  try {
    const result = await submitGrillAnswers(token, req.body ?? {});
    // The form page posts in the background (x-grill-ajax) so its tab keeps one history
    // entry and can close itself after submitting, returning the user to the chat tab.
    if (req.get('x-grill-ajax') === '1') {
      if (result.code === 404) {
        auditSafe({ event: 'grill_not_found', ip });
        return res.status(404).json({ ok: false, errors: ['Sesi grill tidak ditemukan.'] });
      }
      if (result.code === 410) return res.status(410).json({ ok: false, errors: ['Form ini sudah berakhir.'] });
      if (result.code === 400) return res.status(400).json({ ok: false, errors: result.errors });
      if (!result.alreadyAnswered) auditSafe({ event: 'grill_answered', session_id: result.session.id, ip });
      return res.json({ ok: true, status: 'answered', redirect: `/grill/${token}` });
    }
    if (result.code === 404) {
      auditSafe({ event: 'grill_not_found', ip });
      return res.status(404).type('text/plain').send('Not Found');
    }
    if (result.code === 410) return res.status(410).type('html').send(renderGrillExpiredPage());
    if (result.code === 400) {
      return res
        .status(400)
        .type('html')
        .send(
          renderGrillFormPage(result.session, token, {
            error: result.errors.join(' '),
            values: result.values,
          }),
        );
    }
    if (!result.alreadyAnswered) auditSafe({ event: 'grill_answered', session_id: result.session.id, ip });
    return res.redirect(303, `/grill/${token}`);
  } catch (error) {
    auditSafe({ event: 'grill_submit_error', ip, error: error?.message ?? String(error) });
    return res.status(500).type('text/plain').send('Internal Server Error');
  }
});

// Baton Browser Bridge (real-browser extension). Local direct requests only: the tunnel
// always carries Cloudflare forwarding headers and a public Host header, so remote callers
// cannot reach the pairing/setup routes or the extension WebSocket.
if (config.browserEnabled) {
  app.get('/extension', (req, res) => {
    if (!isDirectLocalRequest(req)) return res.status(404).type('text/plain').send('Not Found');
    return res.type('html').send(renderExtensionSetupPage());
  });
  app.get('/extension/status', (req, res) => {
    if (!isDirectLocalRequest(req)) return res.status(404).type('text/plain').send('Not Found');
    return res.json(getRemoteBrowserStatus());
  });
}

app.use((req, res) => {
  res.status(404).type('text/plain').send('Not Found');
});

const httpServer = app.listen(config.port, config.host, () => {
  const base = `http://${config.host}:${config.port}`;
  console.log('[pc-mcp] listening on', base);
  console.log('[pc-mcp] sandbox root:', config.root);
  console.log('[pc-mcp] version:', version, '| mode:', mode);
  const endpointHint = process.platform === 'win32' ? 'scripts/show-endpoints.ps1' : 'scripts/show-endpoints.sh';
  console.log(`[pc-mcp] local MCP URL: <redacted> (run ${endpointHint} to print it)`);
  console.log('[pc-mcp] health:', `${base}/healthz`);
});

if (config.browserEnabled) attachRemoteBrowser(httpServer);

httpServer.requestTimeout = 120_000;
httpServer.headersTimeout = 60_000;
httpServer.keepAliveTimeout = 65_000;

process.on('uncaughtException', (error) => {
  console.error('[pc-mcp] uncaught exception:', error);
  auditSafe({ event: 'uncaught_exception', error: error?.message ?? String(error) });
});

process.on('unhandledRejection', (reason) => {
  console.error('[pc-mcp] unhandled rejection:', reason);
  auditSafe({ event: 'unhandled_rejection', error: String(reason) });
});

function shutdown(signal) {
  console.log(`[pc-mcp] ${signal} received, shutting down`);
  setTimeout(() => process.exit(0), 5000).unref();
  closeRemoteBrowser();
  closeBrowser().finally(() => {
    httpServer.close(() => process.exit(0));
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
