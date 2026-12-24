// Remote browser bridge checks: pairing, local-only guards, MCP tools and the WebSocket
// protocol against a mock extension. Starts its own server on a test port and never touches
// the running production server.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = path.join(root, 'test-root');
const logs = path.join(root, 'test-logs', `remote-browser-${process.pid}`);
const port = Number(process.env.SMOKE_PORT || 18890);
const token = crypto.randomBytes(32).toString('base64url');
// SMOKE_TOOL_MODE=lite routes every remote_browser_* (and capabilities) through the baton
// command so the same 8-function suite proves parity in the default lite surface.
const TOOL_MODE = process.env.SMOKE_TOOL_MODE === 'lite' ? 'lite' : 'full';
const wsUrl = `ws://127.0.0.1:${port}/extension`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

function startServer() {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      MCP_TOKEN: token,
      MCP_ROOT: sandbox,
      MCP_LOG_DIR: logs,
      MCP_MODE: 'standard',
      MCP_BROWSER_HEADLESS: '1',
      MCP_GRILL_OPEN_LOCAL: '0',
      MCP_LOGIN_OPEN_LOCAL: '0',
      MCP_TOOL_MODE: TOOL_MODE,
      MCP_ENABLE_WRITE: '',
      MCP_ENABLE_SHELL: '',
      MCP_ENABLE_BROWSER: '1',
      MCP_ENABLE_SCREEN: '',
      MCP_ALLOW_OUTSIDE_ROOT: '',
      MCP_ALLOW_SECRETS: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, exited, output: () => output };
}

async function waitHealthy() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (res.ok) return await res.json();
    } catch {
      // not up yet
    }
    await sleep(250);
  }
  return null;
}

function apiClient() {
  let id = 0;
  async function rpc(method, params = {}) {
    id += 1;
    const res = await fetch(`http://127.0.0.1:${port}/t/${token}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const text = await res.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      const line = text.split('\n').find((entry) => entry.startsWith('data:'));
      if (line) body = JSON.parse(line.slice(5));
    }
    return { status: res.status, body };
  }
  async function call(name, args = {}) {
    const params = TOOL_MODE === 'lite' ? { name: 'baton', arguments: { command: name, args } } : { name, arguments: args };
    const { body } = await rpc('tools/call', params);
    const result = body?.result;
    const text = (result?.content ?? []).find((block) => block.type === 'text')?.text ?? body?.error?.message ?? '';
    return { ok: !!result && !result.isError, text, content: result?.content ?? [], raw: body };
  }
  return { rpc, call };
}

function rawRequest(pathname, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: pathname, method: 'GET', headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function upgradeRejected(headers) {
  return new Promise((resolve) => {
    const socket = new WebSocket(wsUrl, { headers });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try {
        socket.terminate();
      } catch {
        // ignore
      }
      resolve(value);
    };
    socket.on('open', () => finish({ rejected: false, status: 101 }));
    socket.on('unexpected-response', (_req, res) => finish({ rejected: true, status: res.statusCode }));
    socket.on('error', (error) => finish({ rejected: true, status: null, error: String(error.message) }));
    setTimeout(() => finish({ rejected: true, status: 'timeout' }), 4000);
  });
}

const mockMessages = [];
function connectMock(options = {}) {
  return new Promise((resolve, reject) => {
    const origin = options.origin ?? `chrome-extension://${'a'.repeat(32)}`;
    const socket = new WebSocket(wsUrl, { origin, headers: options.headers });
    const inbox = [];
    const waiters = [];
    const client = {
      socket,
      inbox,
      messages: mockMessages,
      send: (payload) => socket.send(JSON.stringify(payload)),
      nextMessage: (predicate, timeoutMs = 4000) =>
        new Promise((res, rej) => {
          const found = inbox.findIndex((entry) => predicate(entry));
          if (found >= 0) return res(inbox.splice(found, 1)[0]);
          const waiter = { predicate, resolve: (entry) => { clearTimeout(timer); res(entry); } };
          const timer = setTimeout(() => {
            const index = waiters.indexOf(waiter);
            if (index >= 0) waiters.splice(index, 1);
            rej(new Error('timeout waiting for ws message'));
          }, timeoutMs);
          waiters.push(waiter);
        }),
      close: () => socket.close(),
    };
    socket.on('message', (data) => {
      let message;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      mockMessages.push(message);
      if (message.type === 'call') {
        if (options.onCall && options.onCall(message, client) === true) return;
        const result = mockResult(message);
        if (result === null) return;
        client.send({ type: 'result', id: message.id, ok: true, result });
        return;
      }
      const found = waiters.findIndex((waiter) => waiter.predicate(message));
      if (found >= 0) {
        const [waiter] = waiters.splice(found, 1);
        waiter.resolve(message);
      } else {
        inbox.push(message);
      }
    });
    socket.on('open', () => resolve(client));
    socket.on('error', reject);
  });
}

const mockResult = (message) => {
  const { method, params = {} } = message;
  if (method === 'tabs') {
    if (params.action === 'list') {
      return {
        action: 'list',
        tabs: [
          { tab_id: 11, window_id: 1, title: 'Example', url: 'https://example.com/', active: true, pinned: false, status: 'complete' },
          { tab_id: 12, window_id: 1, title: 'Docs', url: 'https://example.org/', active: false, pinned: false, status: 'complete' },
        ],
      };
    }
    return { action: params.action, tab_id: params.tab_id ?? 21, echo: params };
  }
  if (method === 'navigate') {
    return { tab_id: params.tab_id ?? 11, url: params.url, title: 'Navigated', status: 'loaded' };
  }
  if (method === 'snapshot') {
    return {
      tab_id: params.tab_id ?? 11,
      title: 'Example Domain',
      url: 'https://example.com/',
      total_candidates: 2,
      truncated: false,
      elements: [{ ref: 'e1', tag: 'a', type: null, role: null, name: 'More information', value: null, href: 'https://iana.org/', checked: null, disabled: false }],
      text_preview: 'Example Domain',
    };
  }
  if (method === 'action') {
    return { action: params.action, ok: true, tab_id: params.tab_id ?? 11, url: 'https://example.com/', title: 'Example Domain', ref: params.ref ?? null };
  }
  if (method === 'text') {
    return { tab_id: params.tab_id ?? 11, url: 'https://example.com/', title: 'Example Domain', length: 13, truncated: false, text: 'Example Domain' };
  }
  if (method === 'screenshot') {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
    return { tab_id: params.tab_id ?? 11, mime: 'image/jpeg', data: jpeg.toString('base64'), full_page: Boolean(params.full_page), clipped: false };
  }
  if (method === 'eval') {
    const long = params.script === 'long' ? 'x'.repeat(25000) : JSON.stringify({ title: 'Example Domain' });
    return { tab_id: params.tab_id ?? 11, url: 'https://example.com/', title: 'Example Domain', json: long };
  }
  return { ok: true };
};

const server = startServer();
let mock = null;
let api = null;

try {
  await fs.mkdir(sandbox, { recursive: true });
  await fs.mkdir(logs, { recursive: true });
  const health = await waitHealthy();
  check('test server starts with the browser bridge', Boolean(health), server.output());
  if (!health) throw new Error('server did not start');
  api = apiClient();
  await api.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke-remote-browser', version: '0' } });

  const list = ((await api.rpc('tools/list')).body?.result?.tools ?? []).map((tool) => tool.name);
  const expected = [
    'remote_browser_connect',
    'remote_browser_tabs',
    'remote_browser_navigate',
    'remote_browser_snapshot',
    'remote_browser_action',
    'remote_browser_text',
    'remote_browser_screenshot',
    'remote_browser_script',
  ];
  if (TOOL_MODE === 'lite') {
    check(
      'remote browser tools are exposed as baton commands',
      list.includes('baton') && !list.some((name) => name.startsWith('remote_browser_')),
      list.join(','),
    );
  } else {
    check('remote browser tools are registered', expected.every((name) => list.includes(name)), list.join(','));
  }
  const caps = JSON.parse((await api.call('capabilities')).text);
  const advertised = TOOL_MODE === 'lite' ? caps.commands : caps.tools;
  check('capabilities lists the remote browser tools', expected.every((name) => advertised.includes(name)) && caps.remote_browser?.connected === false);

  console.log('\n[local-only guards]');
  const setupPage = await rawRequest('/extension', { Host: `127.0.0.1:${port}` });
  check('setup page is served on localhost', setupPage.status === 200 && setupPage.text.includes('Baton Browser Bridge') && setupPage.text.includes(path.join(root, 'extension')), `${setupPage.status}`);
  const statusRes = await fetch(`http://127.0.0.1:${port}/extension/status`);
  const statusData = await statusRes.json();
  check('local status endpoint returns JSON', statusRes.status === 200 && statusData.connected === false && statusData.paired === false && statusData.server_url === wsUrl, JSON.stringify(statusData));
  const tunnelHost = await rawRequest('/extension/status', { Host: 'mcp.njb.my.id' });
  check('setup route rejects a public Host header', tunnelHost.status === 404, String(tunnelHost.status));
  const tunnelHeaders = await rawRequest('/extension', { Host: `127.0.0.1:${port}`, 'cf-connecting-ip': '203.0.113.9', 'cf-ray': 'abc' });
  check('setup route rejects requests carrying Cloudflare headers', tunnelHeaders.status === 404, String(tunnelHeaders.status));
  const wsPublicHost = await upgradeRejected({ Host: 'mcp.njb.my.id' });
  check('WebSocket upgrade rejects a public Host header', wsPublicHost.rejected && wsPublicHost.status === 403, JSON.stringify(wsPublicHost));
  const wsTunnelHeader = await upgradeRejected({ Host: `127.0.0.1:${port}`, 'cf-connecting-ip': '203.0.113.9' });
  check('WebSocket upgrade rejects tunnel headers', wsTunnelHeader.rejected && wsTunnelHeader.status === 403, JSON.stringify(wsTunnelHeader));
  const wsEvilOrigin = await upgradeRejected({ Origin: 'http://evil.example', Host: `127.0.0.1:${port}` });
  check('WebSocket upgrade rejects a web page origin', wsEvilOrigin.rejected && wsEvilOrigin.status === 403, JSON.stringify(wsEvilOrigin));
  const wsOtherPath = await new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/not-extension`);
    socket.on('unexpected-response', (_req, res) => resolve(res.statusCode));
    socket.on('error', () => resolve('error'));
    setTimeout(() => resolve('timeout'), 3000);
  });
  check('other WebSocket paths are refused', wsOtherPath === 404, String(wsOtherPath));

  console.log('\n[pairing]');
  const pairResult = await api.call('remote_browser_connect', { action: 'pair' });
  const pairBody = JSON.parse(pairResult.text);
  const pairCode = pairBody.pairing?.code ?? '';
  check('pair returns a one-time code and setup steps', pairResult.ok && /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(pairCode) && pairBody.steps?.length >= 4, pairResult.text);
  check('pair output never contains the MCP owner token', !pairResult.text.includes(token));

  await runBadAuthTest();
  async function runBadAuthTest() {
    const socket = await connectMock({ headers: { Host: `127.0.0.1:${port}` } });
    mock = socket;
    const hello = await socket.nextMessage((message) => message.type === 'hello');
    check('extension receives hello', hello.server === 'Baton' && hello.paired === false);
    socket.send({ type: 'auth', token: 'wrong-token-wrong-token-wrong-token-wrong', info: { browser: 'Mock' } });
    const failedAuth = await socket.nextMessage((message) => message.type === 'error');
    check('unknown extension token is rejected', failedAuth.code === 'auth_failed');
    await sleep(250);
    socket.close();
  }

  const wrongMock = await connectMock();
  const wrongCode = await (async () => {
    wrongMock.send({ type: 'pair', code: 'AAAA-AAAA', info: { browser: 'MockChrome', extension_version: '0.8.0' } });
    return wrongMock.nextMessage((message) => message.type === 'error');
  })();
  check('wrong pairing code is rejected', wrongCode.code === 'pair_failed', JSON.stringify(wrongCode));
  mock = wrongMock;
  mock.send({ type: 'pair', code: pairCode, info: { browser: 'MockChrome', extension_version: '0.8.0', user_agent: 'MockUA' } });
  const paired = await mock.nextMessage((message) => message.type === 'paired');
  const extensionToken = paired.token;
  check('correct pairing code yields an extension token', typeof extensionToken === 'string' && extensionToken.length >= 40 && paired.server === 'Baton');

  const authPath = path.join(logs, 'extension-auth.json');
  const authRaw = await fs.readFile(authPath, 'utf8');
  check('auth file stores only the token hash', !authRaw.includes(extensionToken) && authRaw.includes(crypto.createHash('sha256').update(extensionToken).digest('hex')));

  const reuse = await (async () => {
    const extra = await connectMock();
    extra.send({ type: 'pair', code: pairCode, info: { browser: 'Extra' } });
    const response = await extra.nextMessage((message) => message.type === 'error' || message.type === 'paired');
    extra.close();
    return response;
  })();
  check('pairing code is single use', reuse.type === 'error' && reuse.code === 'pair_failed', JSON.stringify(reuse));

  const statusConnected = JSON.parse((await api.call('remote_browser_connect', { action: 'status' })).text);
  check('status shows the extension connected', statusConnected.connected === true && statusConnected.clients?.length === 1 && statusConnected.clients[0].browser === 'MockChrome', JSON.stringify(statusConnected));
  check('status exposes loopback server URL and extension folder', statusConnected.server_url === wsUrl && statusConnected.extension_path === path.join(root, 'extension'));

  console.log('\n[remote browser tools]');
  const tabsList = await api.call('remote_browser_tabs', { action: 'list' });
  const tabsBody = JSON.parse(tabsList.text);
  check('tabs list returns mock tabs', tabsList.ok && tabsBody.tabs?.length === 2 && tabsBody.tabs[0].tab_id === 11, tabsList.text);
  const activateMissing = await api.call('remote_browser_tabs', { action: 'activate' });
  check('activate requires tab_id', !activateMissing.ok && /tab_id is required/.test(activateMissing.text), activateMissing.text);
  const openMissing = await api.call('remote_browser_tabs', { action: 'open' });
  check('open requires url', !openMissing.ok && /url is required/.test(openMissing.text), openMissing.text);
  const openBadProto = await api.call('remote_browser_tabs', { action: 'open', url: 'chrome://settings' });
  check('open blocks non-http(s) URLs', !openBadProto.ok && /Blocked protocol/.test(openBadProto.text), openBadProto.text);
  const openOk = await api.call('remote_browser_tabs', { action: 'open', url: 'https://example.com/page' });
  check('tabs open passes the validated URL', openOk.ok && JSON.parse(openOk.text).echo?.url === 'https://example.com/page', openOk.text);

  const nav = await api.call('remote_browser_navigate', { url: 'https://example.com/', tab_id: 11 });
  check('navigate reaches the extension', nav.ok && JSON.parse(nav.text).url === 'https://example.com/' && JSON.parse(nav.text).tab_id === 11, nav.text);
  const navFileEscape = await api.call('remote_browser_navigate', { url: 'file:///C:/Windows/win.ini' });
  check('navigate blocks file URLs outside the sandbox', !navFileEscape.ok && /outside|Blocked|not allowed/i.test(navFileEscape.text), navFileEscape.text);

  const snap = await api.call('remote_browser_snapshot', { tab_id: 11 });
  const snapBody = JSON.parse(snap.text);
  check('snapshot returns refs from the extension', snap.ok && snapBody.elements?.[0]?.ref === 'e1' && snapBody.title === 'Example Domain', snap.text);
  const lastSnapshotCall = [...mockMessages].reverse().find((message) => message.type === 'call' && message.method === 'snapshot');
  check('snapshot sends max_elements default 150', lastSnapshotCall?.params?.max_elements === 150, JSON.stringify(lastSnapshotCall));

  const clickMissing = await api.call('remote_browser_action', { action: 'click' });
  check('click requires ref', !clickMissing.ok && /ref is required/.test(clickMissing.text), clickMissing.text);
  const fillMissingText = await api.call('remote_browser_action', { action: 'fill', ref: 'e1' });
  check('fill requires text', !fillMissingText.ok && /text is required/.test(fillMissingText.text), fillMissingText.text);
  const typeTooLong = await api.call('remote_browser_action', { action: 'type', text: 'a'.repeat(4001) });
  check('type rejects overly long text', !typeTooLong.ok && /too long/.test(typeTooLong.text), typeTooLong.text);
  const clickOk = await api.call('remote_browser_action', { action: 'click', ref: 'e1', tab_id: 11 });
  check('click is forwarded to the extension', clickOk.ok && JSON.parse(clickOk.text).action === 'click', clickOk.text);
  const fillOk = await api.call('remote_browser_action', { action: 'fill', ref: 'e2', text: 'hello', tab_id: 11 });
  check('fill is forwarded to the extension', fillOk.ok && JSON.parse(fillOk.text).ok === true, fillOk.text);
  const typeOk = await api.call('remote_browser_action', { action: 'type', ref: 'e2', text: 'abc', tab_id: 11 });
  check('type is forwarded to the extension', typeOk.ok, typeOk.text);
  const pressOk = await api.call('remote_browser_action', { action: 'press', key: 'Enter', tab_id: 11 });
  check('press is forwarded to the extension', pressOk.ok, pressOk.text);
  const selectMissing = await api.call('remote_browser_action', { action: 'select', ref: 'e3' });
  check('select requires value', !selectMissing.ok && /value is required/.test(selectMissing.text), selectMissing.text);
  const scrollOk = await api.call('remote_browser_action', { action: 'scroll', delta_y: 400, tab_id: 11 });
  check('scroll is forwarded to the extension', scrollOk.ok, scrollOk.text);

  const text = await api.call('remote_browser_text', { max_chars: 1000, tab_id: 11 });
  check('text returns visible page text', text.ok && JSON.parse(text.text).text === 'Example Domain', text.text);

  const evalOk = await api.call('remote_browser_script', { script: 'document.title', tab_id: 11 });
  const evalBody = JSON.parse(evalOk.text);
  check('script returns JSON-safe result', evalOk.ok && evalBody.result === '{"title":"Example Domain"}' && evalBody.truncated === false, evalOk.text);
  const evalLong = await api.call('remote_browser_script', { script: 'long', tab_id: 11 });
  const evalLongBody = JSON.parse(evalLong.text);
  check('script result is truncated at 20000 characters', evalLong.ok && evalLongBody.truncated === true && evalLongBody.result.length < 20100, evalLong.text.slice(0, 200));

  const shot = await api.call('remote_browser_screenshot', { tab_id: 11 });
  const shotImage = shot.content.find((block) => block.type === 'image');
  check('screenshot returns an image block', shot.ok && shotImage?.mimeType === 'image/jpeg' && Buffer.from(shotImage.data, 'base64')[0] === 0xff, shot.text);
  const shotFile = path.join(sandbox, 'remote-shot.jpg');
  await fs.rm(shotFile, { force: true });
  const shotSaved = await api.call('remote_browser_screenshot', { path: 'remote-shot.jpg', tab_id: 11 });
  check('screenshot can save a copy into the sandbox', shotSaved.ok && /path/.test(shotSaved.text) && (await fs.stat(shotFile)).size > 0, shotSaved.text);
  const shotAgain = await api.call('remote_browser_screenshot', { path: 'remote-shot.jpg' });
  check('screenshot never overwrites an existing file', !shotAgain.ok && /already exists/.test(shotAgain.text), shotAgain.text);
  const shotBadPath = await api.call('remote_browser_screenshot', { path: 'remote-shot.png' });
  check('screenshot path must be .jpg', !shotBadPath.ok && /\.jpg/.test(shotBadPath.text), shotBadPath.text);
  await fs.rm(shotFile, { force: true });

  console.log('\n[disconnect during a call]');
  const closingMock = mock;
  closingMock.socket.removeAllListeners('message');
  closingMock.socket.on('message', (data) => {
    let message;
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (message.type === 'call') {
      // Drop the connection without replying to test pending rejection.
      closingMock.socket.close();
    }
  });
  const pending = await api.call('remote_browser_snapshot', { tab_id: 11 });
  check('in-flight call rejects when the extension disconnects', !pending.ok && /terputus/.test(pending.text), pending.text);
  await sleep(250);

  console.log('\n[reconnect + multi-client]');
  const tokenMock = await connectMock({ headers: { Host: `127.0.0.1:${port}` } });
  await tokenMock.nextMessage((message) => message.type === 'hello');
  tokenMock.send({ type: 'auth', token: extensionToken, info: { browser: 'MockChrome', extension_version: '0.8.0' } });
  await tokenMock.nextMessage((message) => message.type === 'ready');
  mock = tokenMock;
  const afterReconnect = JSON.parse((await api.call('remote_browser_connect', { action: 'status' })).text);
  check('paired extension reconnects with its stored token', afterReconnect.connected === true && afterReconnect.clients?.length === 1, JSON.stringify(afterReconnect));

  const secondMock = await connectMock();
  await secondMock.nextMessage((message) => message.type === 'hello');
  secondMock.send({ type: 'auth', token: extensionToken, info: { browser: 'SecondBrowser', extension_version: '0.8.0' } });
  await secondMock.nextMessage((message) => message.type === 'ready');
  const twoClients = JSON.parse((await api.call('remote_browser_connect', { action: 'status' })).text);
  check('second paired browser can connect alongside the first', twoClients.clients?.length === 2 && twoClients.active_browser?.browser === 'SecondBrowser', JSON.stringify(twoClients));
  secondMock.close();
  await sleep(250);
  const afterSecondClose = JSON.parse((await api.call('remote_browser_connect', { action: 'status' })).text);
  check('active browser falls back to the remaining client', afterSecondClose.connected === true && afterSecondClose.active_browser?.browser === 'MockChrome', JSON.stringify(afterSecondClose));

  console.log('\n[revoke]');
  const revoked = await api.call('remote_browser_connect', { action: 'revoke' });
  const revokedBody = JSON.parse(revoked.text);
  check('revoke clears auth and reports no clients', revoked.ok && revokedBody.revoked === true && revokedBody.paired === false && revokedBody.connected === false, revoked.text);
  check('revoke removes the auth file', await fs.stat(authPath).then(() => false, () => true));
  await sleep(250);
  const rejectedOld = await (async () => {
    const probe = await connectMock();
    probe.send({ type: 'auth', token: extensionToken, info: { browser: 'Probe' } });
    const response = await probe.nextMessage((message) => message.type === 'error' || message.type === 'ready');
    probe.close();
    return response;
  })();
  check('old extension token no longer authenticates after revoke', rejectedOld.type === 'error' && rejectedOld.code === 'auth_failed', JSON.stringify(rejectedOld));
  const notConnected = await api.call('remote_browser_tabs', { action: 'list' });
  check('tools explain how to connect when no extension is connected', !notConnected.ok && /remote_browser_connect/.test(notConnected.text), notConnected.text);
} catch (error) {
  failed += 1;
  console.log(`  FAIL unexpected error: ${error?.stack || error}`);
} finally {
  try {
    mock?.close();
  } catch {
    // ignore
  }
  server.child.kill();
  await Promise.race([server.exited, sleep(4000)]);
  await fs.rm(logs, { recursive: true, force: true }).catch(() => {});
}

console.log(`\n${failed === 0 ? 'REMOTE BROWSER TESTS PASSED' : 'REMOTE BROWSER TESTS FAILED'} (${pass} passed, ${failed} failed)`);
process.exit(failed === 0 ? 0 : 1);
