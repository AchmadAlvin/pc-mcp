import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve('.env') });
const url = `http://127.0.0.1:${process.env.PORT}/t/${process.env.MCP_TOKEN}/mcp`;

async function rpc(body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (text.startsWith('event:')) {
    const line = text.split('\n').find((l) => l.startsWith('data:'));
    return JSON.parse(line.slice(5));
  }
  return JSON.parse(text);
}

await rpc({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'inspect', version: '0' },
  },
});

const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
for (const tool of list.result.tools) {
  console.log(`\n=== ${tool.name} ===`);
  console.log(JSON.stringify(tool.inputSchema, null, 2));
}
