// dashboard-mcp.js - a tiny MCP server (stdio) for the Northstar Dashboard assistant. Claude Code
// starts it for one run (dashboard-agent.js); it lists the assistant's tools and forwards
// each call to the Northstar app over a local, one-run HTTP bridge (127.0.0.1, random port and key).
// No other access: everything a tool does happens in the app. stdout is the MCP channel.
// Run with ELECTRON_RUN_AS_NODE=1 (Electron's own Node), env NORTHSTAR_BRIDGE_URL and NORTHSTAR_BRIDGE_KEY.
const http = require('http');

const BASE = process.env.NORTHSTAR_BRIDGE_URL || '';
const KEY = process.env.NORTHSTAR_BRIDGE_KEY || '';

function bridge(method, pathName, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathName, BASE);
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(url, { method, headers: { 'x-northstar-key': KEY, 'content-type': 'application/json', ...(data ? { 'content-length': data.length } : {}) }, timeout: 170000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (err) { reject(err); } });
    });
    req.on('timeout', () => req.destroy(new Error('The Northstar app took too long to answer.')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (line) handle(line).catch((err) => process.stderr.write(`dashboard-mcp: ${err.message}\n`));
  }
});

async function handle(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return;                                     // a notification
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { protocolVersion: (params && params.protocolVersion) || '2024-11-05',
      capabilities: { tools: {} }, serverInfo: { name: 'northstar', version: '1.0' } } });
  } else if (method === 'tools/list') {
    try {
      const res = await bridge('GET', '/tools');
      send({ jsonrpc: '2.0', id, result: { tools: res.tools || [] } });
    } catch (err) { send({ jsonrpc: '2.0', id, error: { code: -32000, message: err.message } }); }
  } else if (method === 'tools/call') {
    try {
      const res = await bridge('POST', '/call', { name: params && params.name, args: (params && params.arguments) || {} });
      const content = [{ type: 'text', text: String(res.text || '') }];
      if (res.image && res.image.data) content.push({ type: 'image', data: String(res.image.data), mimeType: String(res.image.mimeType || 'image/jpeg') });   // screen_read
      send({ jsonrpc: '2.0', id, result: { content, isError: !!res.error } });
    } catch (err) {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `The tool failed: ${err.message}` }], isError: true } });
    }
  } else if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
  } else {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}` } });
  }
}
