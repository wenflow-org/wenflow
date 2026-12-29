'use strict';
// 测试用 MCP STDIO 服务器：换行分隔 JSON-RPC，覆盖 initialize/tools/list/tools/call/通知。
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}
const tools = [
  { name: 'echo', description: 'echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
  { name: 'pid', description: 'return process pid' },
  { name: 'getenv', description: 'read child env', inputSchema: { type: 'object', properties: { name: { type: 'string' } } } },
  { name: 'notify', description: 'emit tools/list_changed before response' },
];
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'stdio-fixture', version: '1.0.0' },
        capabilities: { tools: { listChanged: true } },
      },
    });
    return;
  }
  if (msg.method === 'notifications/initialized') return;
  if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools } });
    return;
  }
  if (msg.method === 'tools/call') {
    const name = msg.params && msg.params.name;
    const args = (msg.params && msg.params.arguments) || {};
    if (name === 'echo') {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(args.text === undefined ? '' : args.text) }] } });
      return;
    }
    if (name === 'pid') {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(process.pid) }] } });
      return;
    }
    if (name === 'getenv') {
      const key = String(args.name === undefined ? '' : args.name);
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(process.env[key] === undefined ? '' : process.env[key]) }] } });
      return;
    }
    if (name === 'notify') {
      send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'notified' }] } });
      return;
    }
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unknown tool' } });
    return;
  }
  if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unknown method' } });
  }
});
