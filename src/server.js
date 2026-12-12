import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { config, mode, projectRoot } from './config.js';
import { createMcpServer } from './mcp.js';
import { closeBrowser } from './tools/browser.js';
import { rateLimit, requestContext, auditSafe } from './safety.js';
import { initSwarm, resolveAgentByToken, swarmInfo } from './swarm/service.js';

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
      if (fs.statSync(full).size > maxBytes) {
        const stamp = new Date().toISOString().slice(0, 10);
        fs.renameSync(full, full.replace(/(\.jsonl|\.log)$/, `-${stamp}$1`));
      }
    } catch {
      // File does not exist yet or is locked; nothing to do.
    }
  }
}

function logHttp(req, res, startedAtMs) {
  const safePath = req.path.replace(/\/t\/[^/]+/, '/t/:token');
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

async function authorize(req) {
  const tokens = requestTokens(req);
  for (const token of tokens) {
    if (tokenMatches(token)) {
      return {
        agent_id: 'owner',
        name: 'owner',
        role: 'owner',
        roles: ['owner', 'coordinator', 'architect'],
        allowed_tools: ['*'],
        source: 'owner-token',
      };
    }
  }

  if (!config.swarmEnabled) return null;
  for (const token of tokens) {
    const agent = await resolveAgentByToken(token);
    if (agent) return agent;
  }
  return null;
}

function clientIp(req) {
  return (req.get('cf-connecting-ip') || req.ip || req.socket.remoteAddress || 'unknown').trim();
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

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
    service: 'pc-mcp',
    mode,
    paused,
    swarm: config.swarmEnabled,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
  });
});

app.options(['/mcp', '/t/:token/mcp'], (req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(204).end();
});

async function handleMcp(req, res) {
  const ip = clientIp(req);
  const actor = await authorize(req);
  if (actor) actor.ip = ip;

  if (!actor) {
    // Unknown token: rate-limit harder and answer like a missing route.
    if (!rateLimit(`denied:${ip}`, 30)) {
      return res.status(429).type('text/plain').send('Too Many Requests');
    }
    auditSafe({ event: 'auth_failed', ip, ua: req.get('user-agent') ?? null });
    return res.status(404).type('text/plain').send('Not Found');
  }

  if (!rateLimit(`agent:${actor.agent_id}`) || !rateLimit(ip)) {
    auditSafe({ event: 'rate_limited', ip, agent_id: actor.agent_id });
    return res.status(429).type('text/plain').send('Too Many Requests');
  }

  if (isPaused()) {
    auditSafe({ event: 'paused_rejected', ip, agent_id: actor.agent_id });
    return res.status(503).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Server is paused by the owner.' },
      id: null,
    });
  }

  const server = createMcpServer(actor);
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
      { ip, agentId: actor.agent_id, role: actor.role, scopes: actor.allowed_tools },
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

app.use((req, res) => {
  res.status(404).type('text/plain').send('Not Found');
});

if (config.swarmEnabled) {
  try {
    await initSwarm();
    const info = await swarmInfo();
    console.log('[pc-mcp] swarm mode enabled:', info.state_path);
    console.log('[pc-mcp] swarm agents:', info.counts.agents, 'paused:', info.paused);
  } catch (error) {
    console.error('[pc-mcp] swarm init failed:', error?.message ?? String(error));
  }
}

const httpServer = app.listen(config.port, config.host, () => {
  const base = `http://${config.host}:${config.port}`;
  console.log('[pc-mcp] listening on', base);
  console.log('[pc-mcp] sandbox root:', config.root);
  console.log('[pc-mcp] mode:', mode);
  console.log('[pc-mcp] swarm:', config.swarmEnabled ? 'enabled' : 'disabled');
  console.log('[pc-mcp] local MCP URL: <redacted> (run scripts/show-endpoints.ps1 to print it)');
  console.log('[pc-mcp] health:', `${base}/healthz`);
});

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
  closeBrowser().finally(() => {
    httpServer.close(() => process.exit(0));
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
