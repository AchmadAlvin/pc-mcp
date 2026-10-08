import crypto from 'node:crypto';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { config, mode } from './config.js';
import { createMcpServer } from './mcp.js';

const tokenHash = crypto.createHash('sha256').update(config.token).digest();
const startedAt = Date.now();

function tokenMatches(candidate) {
  if (typeof candidate !== 'string' || candidate.length === 0) return false;
  const candidateHash = crypto.createHash('sha256').update(candidate).digest();
  return crypto.timingSafeEqual(candidateHash, tokenHash);
}

function isAuthorized(req) {
  const fromPath = req.params?.token;
  const fromBearer = (req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const fromHeader = (req.get('x-mcp-token') || '').trim();
  const fromQuery = typeof req.query.key === 'string' ? req.query.key : '';
  return tokenMatches(fromPath) || tokenMatches(fromBearer) || tokenMatches(fromHeader) || tokenMatches(fromQuery);
}

function clientIp(req) {
  return (req.get('cf-connecting-ip') || req.ip || req.socket.remoteAddress || 'unknown').trim();
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

app.use(express.json({ limit: '1mb', type: ['application/json', 'application/*+json'] }));

app.get('/healthz', (req, res) => {
  res.json({ ok: true, service: 'pc-mcp', mode, uptimeSeconds: Math.round((Date.now() - startedAt) / 1000) });
});

app.options(['/mcp', '/t/:token/mcp'], (req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(204).end();
});

async function handleMcp(req, res) {
  const ip = clientIp(req);
  if (!isAuthorized(req)) {
    return res.status(404).type('text/plain').send('Not Found');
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
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error('[pc-mcp] request error:', error?.message ?? String(error));
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error.' }, id: null });
    } else {
      res.end();
    }
  }
}

app.post(['/mcp', '/t/:token/mcp'], handleMcp);

app.get(['/mcp', '/t/:token/mcp'], (req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. Use POST.' }, id: null });
});

app.use((req, res) => {
  res.status(404).type('text/plain').send('Not Found');
});

const httpServer = app.listen(config.port, config.host, () => {
  const base = `http://${config.host}:${config.port}`;
  console.log('[pc-mcp] listening on', base);
  console.log('[pc-mcp] sandbox root:', config.root);
  console.log('[pc-mcp] mode:', mode);
});

process.on('SIGINT', () => {
  httpServer.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  httpServer.close(() => process.exit(0));
});
