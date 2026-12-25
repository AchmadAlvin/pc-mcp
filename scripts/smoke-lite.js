// Lite surface checks: 2 visible tools (baton + grill_ask), help command, baton dispatcher,
// remote browser and grill through lite, CLI bridge manifest, image passthrough, rasah-takon
// live flip, restricted gating and full fallback.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = path.join(root, 'test-root');
const logs = path.join(root, 'test-logs', `lite-${process.pid}`);
const cliRegistry = path.join(logs, 'cli-registry.json');
const cliEnvs = path.join(logs, 'cli-envs');
const marker = path.join(root, '.baton-rasah-takon');
const BASE_PORT = 18910;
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

const hadMarker = fs.existsSync(marker);
const savedMarker = hadMarker ? fs.readFileSync(marker, 'utf8') : null;

const servers = [];
function startServer(port, token, env = {}) {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      MCP_TOKEN: token,
      MCP_ROOT: sandbox,
      MCP_LOG_DIR: logs,
      MCP_TOOL_MODE: '',
      MCP_BROWSER_HEADLESS: '1',
      MCP_ENABLE_WRITE: '',
      MCP_ENABLE_SHELL: '',
      MCP_ENABLE_BROWSER: '',
      MCP_ENABLE_SCREEN: '',
      MCP_ALLOW_OUTSIDE_ROOT: '',
      MCP_ALLOW_SECRETS: '',
      MCP_GRILL_OPEN_LOCAL: '0',
      MCP_NOTIFY: '0',
      MCP_CLI_REGISTRY: cliRegistry,
      MCP_CLI_ENVS_DIR: cliEnvs,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  const entry = { child, exited, output: () => output, port, token };
  servers.push(entry);
  return entry;
}

async function waitHealthy(port) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (res.ok) return await res.json();
    } catch {
      // booting
    }
    await sleep(250);
  }
  return null;
}

function makeClient(port, token) {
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
  async function initialize(clientName = 'smoke-lite') {
    const { body } = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: clientName, version: '0' },
    });
    return body?.result?.instructions ?? '';
  }
  async function call(name, args = {}) {
    const { body } = await rpc('tools/call', { name, arguments: args });
    const result = body?.result;
    const text = (result?.content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n')
      || body?.error?.message
      || '';
    return { ok: !!result && !result.isError, text, result, content: result?.content ?? [] };
  }
  async function listTools() {
    const { body } = await rpc('tools/list');
    return body?.result?.tools ?? [];
  }
  return { rpc, initialize, call, listTools };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function killServer(entry) {
  if (!entry) return;
  entry.child.kill();
  await Promise.race([entry.exited, sleep(3000)]);
}

async function main() {
  fs.mkdirSync(sandbox, { recursive: true });
  fs.mkdirSync(logs, { recursive: true });
  fs.rmSync(marker, { force: true });

  fs.writeFileSync(
    cliRegistry,
    JSON.stringify({
      clis: {
        echo: {
          name: 'echo',
          title: 'Echo test CLI',
          description: 'Echoes argv as JSON.',
          executable: process.execPath,
          args_prefix: ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))'],
          allowed_subcommands: ['safe'],
          default_timeout_ms: 5000,
          help_text: 'echo safe <args...>',
        },
      },
    }, null, 2),
  );

  // ---------------- lite standard ----------------
  console.log('\n[lite standard: tools, help, dispatcher, browser, grill, cli, takon]');
  const token1 = crypto.randomBytes(32).toString('base64url');
  const mainServer = startServer(BASE_PORT, token1, { MCP_MODE: 'standard' });
  const health = await waitHealthy(BASE_PORT);
  check('lite server starts', !!health, mainServer.output());
  if (!health) return;
  const api = makeClient(BASE_PORT, token1);
  let instructions = await api.initialize();
  check('instructions mention lite mode and the help command', /tool mode: lite/i.test(instructions) && instructions.includes('baton({command:"help"})'), instructions);
  check('instructions tell the AI to call notify_done before finishing', instructions.includes('baton({command:"notify_done"'), instructions);
  check('instructions use takon when marker is absent', instructions.includes('Owner preference "baton takon" (ask first)'), instructions);

  const tools = await api.listTools();
  const names = tools.map((tool) => tool.name).sort();
  check(
    'tools/list exposes exactly baton + grill_ask',
    JSON.stringify(names) === JSON.stringify(['baton', 'grill_ask']),
    names.join(','),
  );
  check(
    'heavy tools and helpers are hidden from tools/list',
    !names.some(
      (name) =>
        name.startsWith('remote_browser_') ||
        name.startsWith('browser_') ||
        name.startsWith('fs_') ||
        ['shell_run', 'grill_result', 'grill_submit', 'baton_help', 'capabilities', 'ping', 'notify_done'].includes(name),
    ),
    names.join(','),
  );
  const toolDefsChars = JSON.stringify(tools).length;
  const instructionsChars = instructions.length;
  const totalChars = toolDefsChars + instructionsChars;
  console.log(`  info tools/list defs=${toolDefsChars} chars, instructions=${instructionsChars} chars, total=${totalChars} chars (~${Math.ceil(totalChars / 4)} tokens at chars/4)`);
  check('lite upfront overhead stays under the Lite+ budget (< 3200 chars)', totalChars < 3200, `total=${totalChars}`);
  const grillAskTool = tools.find((tool) => tool.name === 'grill_ask');
  check('grill_ask keeps a short description', (grillAskTool?.description ?? '').length < 400, `len=${(grillAskTool?.description ?? '').length}`);
  const resources = await api.rpc('resources/list', {});
  const resourceUris = (resources.body?.result?.resources ?? []).map((item) => item.uri);
  check('grill inline MCP Apps resource is still registered', resourceUris.includes('ui://baton/grill-form'), JSON.stringify(resourceUris));
  const resourceRead = await api.rpc('resources/read', { uri: 'ui://baton/grill-form' });
  const uiHtml = resourceRead.body?.result?.contents?.[0]?.text ?? '';
  check(
    'inline grill form submits through baton command in lite mode',
    uiHtml.includes("callTool('baton'") && uiHtml.includes('grill_submit') && uiHtml.includes('baton({command:\\"grill_result\\"'),
    uiHtml.slice(-1200),
  );

  // Help (through the baton command; baton_help alias also works)
  const help = (topic) => api.call('baton', { command: 'help', args: topic ? { topic } : {} });
  const catalog = await help();
  check('baton help returns a compact catalog', catalog.ok && catalog.text.includes('remote_browser') && catalog.text.includes('fs_read') && catalog.text.includes('grill_ask') && catalog.text.includes('notify_done') && catalog.text.includes('help'), catalog.text.slice(0, 400));
  check('catalog stays small (< 3000 chars)', catalog.text.length < 3000, `len=${catalog.text.length}`);
  const aliasHelp = await api.call('baton', { command: 'baton_help', args: { topic: 'git' } });
  check('baton_help alias still works as a command', aliasHelp.ok && aliasHelp.text.includes('git_commit'), aliasHelp.text.slice(0, 300));
  const notifyHelp = await help('notify_done');
  check('help("notify_done") exposes its args schema', notifyHelp.ok && notifyHelp.text.includes('Command: notify_done') && notifyHelp.text.includes('conversation') && notifyHelp.text.includes('status') && notifyHelp.text.includes('summary'), notifyHelp.text.slice(0, 500));
  const rbHelp = await help('remote_browser');
  check('help("remote_browser") carries pairing + untrusted guidance', rbHelp.ok && rbHelp.text.includes('remote_browser_connect') && rbHelp.text.includes('pair') && /untrusted/i.test(rbHelp.text) && rbHelp.text.includes('snapshot'), rbHelp.text.slice(0, 500));
  const snapHelp = await help('remote_browser_snapshot');
  check('help(command) returns exact args schema', snapHelp.ok && snapHelp.text.includes('max_elements') && snapHelp.text.includes('tab_id') && snapHelp.text.includes('baton({command:"remote_browser_snapshot"'), snapHelp.text.slice(0, 500));
  const grillHelp = await help('grill');
  check('help("grill") explains hosts and baton grill_submit/grill_result', grillHelp.ok && grillHelp.text.includes('ask_user_input_v0') && grillHelp.text.includes('baton({command:"grill_submit"') && grillHelp.text.includes('baton({command:"grill_result"'), grillHelp.text.slice(0, 500));
  const cliHelp = await help('cli:echo');
  check('help("cli:echo") shows the registered CLI help', cliHelp.ok && cliHelp.text.includes('echo safe') && cliHelp.text.includes('cli:echo'), cliHelp.text);
  const unknownTopic = await help('nope_topic');
  check('unknown help topic points back to the catalog', unknownTopic.ok && unknownTopic.text.includes('baton({command:"help"})'), unknownTopic.text);

  // Dispatcher + capabilities
  const caps = parseJson((await api.call('baton', { command: 'capabilities', args: {} })).text);
  check('capabilities via baton reports lite mode', caps?.tool_mode === 'lite' && caps?.mode === 'standard', JSON.stringify(caps && { mode: caps.mode, tool_mode: caps.tool_mode }));
  check('capabilities.tools equals visible tools/list', JSON.stringify(caps?.tools) === JSON.stringify(names), JSON.stringify(caps?.tools));
  check('capabilities.commands lists hidden commands', Array.isArray(caps?.commands) && caps.commands.includes('remote_browser_snapshot') && caps.commands.includes('grill_result') && caps.commands.includes('grill_submit') && caps.commands.includes('notify_done') && caps.commands.includes('help') && caps.commands.includes('shell_run') && caps.commands.includes('fs_read'), JSON.stringify(caps?.commands?.slice(0, 10)));
  check('capabilities ask_before_use=true in takon mode', caps?.ask_before_use === true && caps?.launcher_preference === 'takon', JSON.stringify(caps && { ask: caps.ask_before_use, pref: caps.launcher_preference }));
  const notifyOff = parseJson((await api.call('baton', { command: 'notify_done', args: { ai: 'gemini', conversation: 'Tes Lite', status: 'done', summary: 'ok' } })).text);
  check('notify_done reports disabled when MCP_NOTIFY=0', notifyOff?.delivered === false && notifyOff?.reason === 'disabled', JSON.stringify(notifyOff));
  const notifyBad = await api.call('baton', { command: 'notify_done', args: { ai: 'gemini' } });
  check('notify_done validates conversation via the lite dispatcher', !notifyBad.ok && notifyBad.text.includes('Invalid args for notify_done'), notifyBad.text);

  const status = await api.call('baton', { command: 'remote_browser_connect', args: { action: 'status' } });
  const statusJson = parseJson(status.text);
  check('remote_browser_connect works through baton', status.ok && statusJson?.action === 'status' && statusJson?.connected === false, status.text.slice(0, 300));
  const listed = await api.call('baton', { command: 'fs_list', args: { path: '.' } });
  check('fs_list works through baton', listed.ok && listed.text.includes('test-root') || listed.ok, listed.text.slice(0, 300));
  const demoFile = path.join(sandbox, 'lite-demo.txt');
  const wrote = await api.call('baton', { command: 'fs_write', args: { path: 'lite-demo.txt', content: 'hello lite\n' } });
  const read = await api.call('baton', { command: 'fs_read', args: { path: 'lite-demo.txt' } });
  check('fs_write + fs_read work through baton', wrote.ok && read.ok && read.text.includes('hello lite'), `${wrote.text.slice(0, 150)} | ${read.text.slice(0, 150)}`);
  check('sandbox file was actually created', fs.existsSync(demoFile));
  const shellCmd = process.platform === 'win32' ? 'Write-Output baton-lite' : 'echo baton-lite';
  const shell = await api.call('baton', { command: 'shell_run', args: { command: shellCmd } });
  check('shell_run works through baton', shell.ok && shell.text.includes('baton-lite'), shell.text.slice(0, 250));

  const htmlPath = path.join(sandbox, 'lite-image.html');
  fs.rmSync(path.join(sandbox, 'lite-shot.jpg'), { force: true });
  fs.writeFileSync(htmlPath, '<!doctype html><title>Lite image</title><body style="background:#123456"><h1>hi</h1></body>');
  const opened = await api.call('baton', { command: 'browser_open', args: { url: pathToFileURL(htmlPath).href } });
  check('browser_open works through baton', opened.ok, opened.text.slice(0, 250));
  const shot = await api.call('baton', { command: 'browser_screenshot', args: { path: 'lite-shot.jpg' } });
  const imageBlock = (shot.content ?? []).find((block) => block.type === 'image');
  check(
    'image results pass through baton as a real MCP image block',
    shot.ok && imageBlock?.mimeType === 'image/jpeg' && (imageBlock?.data?.length ?? 0) > 1000,
    `ok=${shot.ok} block=${imageBlock ? `${imageBlock.type}/${imageBlock.mimeType}/${imageBlock.data?.length}` : 'none'} text=${shot.text.slice(0, 300)}`,
  );
  await api.call('baton', { command: 'browser_close', args: {} });
  fs.rmSync(path.join(sandbox, 'lite-shot.jpg'), { force: true });
  fs.rmSync(htmlPath, { force: true });

  const badCommand = await api.call('baton', { command: 'does_not_exist', args: {} });
  check('unknown command is an error that points to the help command', !badCommand.ok && badCommand.text.includes('baton({command:"help"})'), badCommand.text);
  const badArgs = await api.call('baton', { command: 'fs_read', args: {} });
  check('invalid args point to help for the command schema', !badArgs.ok && badArgs.text.includes('Invalid args for fs_read') && badArgs.text.includes('baton({command:"help", args:{topic:"fs_read"}})'), badArgs.text);
  const noHelp = await api.call('baton', { command: 'fs_read' });
  check('missing args are caught by validation', !noHelp.ok && noHelp.text.includes('baton({command:"help", args:{topic:"fs_read"}})'), noHelp.text);

  // CLI bridge
  const cliCatalog = await help('cli');
  check('help("cli") lists installed aliases', cliCatalog.ok && cliCatalog.text.includes('echo'), cliCatalog.text);
  const cliRun = await api.call('baton', { command: 'cli:echo', args: { argv: ['safe', '; echo pwn'] } });
  const cliRunJson = parseJson(cliRun.text);
  check('cli:echo runs registered CLI directly (argv, no shell)', cliRun.ok && cliRunJson?.exit_code === 0 && cliRunJson?.stdout.includes('["safe","; echo pwn"]'), cliRun.text.slice(0, 400));
  const cliDenied = await api.call('baton', { command: 'cli:echo', args: { argv: ['other'] } });
  check('allowlist rejects disallowed subcommands', !cliDenied.ok && cliDenied.text.includes('not allowed'), cliDenied.text);
  const cliEmpty = await api.call('baton', { command: 'cli:echo', args: { argv: [] } });
  check('empty argv is rejected (no REPL hang)', !cliEmpty.ok && cliEmpty.text.includes('argv is required'), cliEmpty.text);
  const cliCwd = await api.call('baton', { command: 'cli:echo', args: { argv: ['safe'], cwd: '../' } });
  check('cli cwd cannot escape the sandbox', !cliCwd.ok && /outside the sandbox/i.test(cliCwd.text), cliCwd.text);
  const missingCli = await api.call('baton', { command: 'cli:missing', args: { argv: ['x'] } });
  check('unknown CLI alias explains how the owner installs one', !missingCli.ok && missingCli.text.includes('baton cli add'), missingCli.text);

  // Grill in lite
  const grillAsk = await api.call('grill_ask', {
    title: 'Lite grill',
    questions: [{ id: 'color', prompt: 'Pick a color', type: 'choice', options: ['red', 'blue'] }],
    surface: 'inline',
    wait_seconds: 0,
  });
  const grillPayload = parseJson(grillAsk.text);
  check('grill_ask still works as a visible tool', grillAsk.ok && grillPayload?.status === 'pending' && grillPayload?.session_id, grillAsk.text.slice(0, 400));
  check('grill lite instructions point to baton command grill_result', String(grillPayload?.instruction ?? '').includes('baton({command:"grill_result"'), String(grillPayload?.instruction ?? ''));
  const submitted = await api.call('baton', { command: 'grill_submit', args: { session_id: grillPayload.session_id, answers: { color: 'blue' } } });
  check('grill_submit works through baton and stores answers', submitted.ok && submitted.text.includes('"status":"answered"'), submitted.text);
  const fetched = await api.call('baton', { command: 'grill_result', args: { session_id: grillPayload.session_id, wait_seconds: 0 } });
  const fetchedJson = parseJson(fetched.text);
  check('grill_result works through baton and returns the answer', fetched.ok && fetchedJson?.status === 'answered' && JSON.stringify(fetchedJson.answers).includes('blue'), fetched.text.slice(0, 400));
  const instructionText = JSON.stringify(grillPayload ?? {});
  check(
    'grill lite payload never points to hidden grill_submit/grill_result MCP tools',
    !/grill_submit\(/.test(instructionText) && !/grill_result\(/.test(instructionText) && !/grill_result (with|without)/.test(instructionText),
    instructionText.slice(0, 1000),
  );

  // rasah takon live flip without restart
  console.log('\n[rasah takon live flip in lite]');
  fs.writeFileSync(marker, `${new Date().toISOString()}\n`, 'ascii');
  instructions = await api.initialize('smoke-lite-after-rasah');
  check('new initialize sees rasah takon without restart', instructions.includes('Owner preference "baton rasah takon" (do not ask)') && !instructions.includes('Owner preference "baton takon"'), instructions);
  const capsNoAsk = parseJson((await api.call('baton', { command: 'capabilities', args: {} })).text);
  check('capabilities via baton reports ask_before_use=false', capsNoAsk?.ask_before_use === false && capsNoAsk?.launcher_preference === 'rasah-takon', JSON.stringify(capsNoAsk && { ask: capsNoAsk.ask_before_use, pref: capsNoAsk.launcher_preference }));
  const toolsAfterFlip = await api.listTools();
  check('tools/list unchanged after takon flip without reconnect', toolsAfterFlip.length === 2, toolsAfterFlip.map((tool) => tool.name).join(','));
  fs.rmSync(marker, { force: true });
  instructions = await api.initialize('smoke-lite-restore');
  check('removing marker restores takon on next initialize', instructions.includes('Owner preference "baton takon" (ask first)'), instructions);
  await killServer(mainServer);

  // ---------------- lite restricted ----------------
  console.log('\n[lite restricted]');
  const token2 = crypto.randomBytes(32).toString('base64url');
  const restricted = startServer(BASE_PORT + 1, token2, { MCP_MODE: 'restricted' });
  const health2 = await waitHealthy(BASE_PORT + 1);
  check('restricted lite server starts', !!health2, restricted.output());
  if (health2) {
    const api2 = makeClient(BASE_PORT + 1, token2);
    await api2.initialize('smoke-lite-restricted');
    const list2 = (await api2.listTools()).map((tool) => tool.name).sort();
    check('restricted lite exposes only baton', JSON.stringify(list2) === JSON.stringify(['baton']), list2.join(','));
    const caps2 = parseJson((await api2.call('baton', { command: 'capabilities', args: {} })).text);
    check('restricted commands exclude write/shell/browser/grill', Array.isArray(caps2?.commands) && caps2.commands.includes('fs_read') && !caps2.commands.includes('fs_write') && !caps2.commands.includes('shell_run') && !caps2.commands.includes('remote_browser_connect') && !caps2.commands.includes('grill_ask'), JSON.stringify(caps2?.commands));
    const blocked = await api2.call('baton', { command: 'fs_write', args: { path: 'x.txt', content: 'x' } });
    check('restricted hides write commands from baton too', !blocked.ok && blocked.text.includes('Unknown or disabled command'), blocked.text);
    const hello = await api2.call('baton', { command: 'fs_read', args: { path: 'lite-demo.txt' } });
    check('restricted still reads through baton', hello.ok && hello.text.includes('hello lite'), hello.text.slice(0, 200));
  }
  await killServer(restricted);

  // ---------------- full fallback ----------------
  console.log('\n[full fallback]');
  const token3 = crypto.randomBytes(32).toString('base64url');
  const full = startServer(BASE_PORT + 2, token3, { MCP_MODE: 'restricted', MCP_TOOL_MODE: 'full' });
  const health3 = await waitHealthy(BASE_PORT + 2);
  check('full fallback server starts', !!health3, full.output());
  if (health3) {
    const api3 = makeClient(BASE_PORT + 2, token3);
    await api3.initialize('smoke-lite-full');
    const list3 = (await api3.listTools()).map((tool) => tool.name);
    check('full fallback exposes legacy tools, not baton', list3.includes('capabilities') && list3.includes('ping') && list3.includes('fs_read') && !list3.includes('baton') && !list3.includes('baton_help'), list3.join(','));
    const capsFull = parseJson((await api3.call('capabilities', {})).text);
    check('full capabilities reports tool_mode=full', capsFull?.tool_mode === 'full' && !('commands' in (capsFull ?? {})), JSON.stringify(capsFull?.tool_mode));
  }
  await killServer(full);
}

try {
  await main();
} catch (error) {
  failed += 1;
  console.log(`  FAIL unexpected: ${error?.stack || error}`);
} finally {
  for (const server of servers) {
    if (server.child.exitCode === null) {
      server.child.kill();
      await Promise.race([server.exited, sleep(1500)]);
    }
  }
  if (hadMarker) fs.writeFileSync(marker, savedMarker, 'utf8');
  else fs.rmSync(marker, { force: true });
  fs.rmSync(logs, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
