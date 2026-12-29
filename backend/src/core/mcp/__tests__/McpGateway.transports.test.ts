import http from 'http';
import type { AddressInfo } from 'net';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { McpGateway, type IMcpToolConfig } from '../McpGateway';

const STDIO_FIXTURE = join(__dirname, 'fixtures', 'mcp-stdio-server.js');

interface ToolContentResult {
  content: Array<{ text?: string }>;
}

function firstText(result: unknown): string {
  const content = (result as ToolContentResult).content;
  return content && content[0] ? content[0].text || '' : '';
}

async function createGateway(tools: IMcpToolConfig[]): Promise<{ gateway: McpGateway; workspace: string }> {
  const workspace = await mkdtemp(join(tmpdir(), 'wenflow-mcp-transport-'));
  const configPath = join(workspace, 'mcp.json');
  await writeFile(configPath, JSON.stringify({
    version: '1',
    description: 'mcp transport test',
    providers: [],
    tools,
    routing: { strategy: 'priority', fallback: false, healthCheck: { enabled: false, interval: 30_000 } },
  }));
  return { gateway: new McpGateway(configPath), workspace };
}

interface RecordedRequest {
  method: string;
  url: string;
  auth?: string;
  body?: string;
}

interface LegacySseServerOptions {
  authorize?: (auth: string | undefined) => boolean;
  messageEndpoint?: string;
}

interface LegacySseServer {
  base: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}

interface InboundRpc {
  id?: number;
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
}

/** 测试用旧版 MCP HTTP+SSE 服务端：GET /sse 发 endpoint 事件，POST /messages 收发 JSON-RPC。 */
async function startLegacySseServer(options: LegacySseServerOptions = {}): Promise<LegacySseServer> {
  const requests: RecordedRequest[] = [];
  const sseClients = new Set<http.ServerResponse>();
  const pushMessage = (payload: unknown) => {
    const frame = `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) client.write(frame);
  };
  const server = http.createServer((req, res) => {
    const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/sse') {
      requests.push({ method: 'GET', url: url.pathname, auth });
      if (options.authorize && !options.authorize(auth)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      sseClients.add(res);
      res.write(`event: endpoint\ndata: ${options.messageEndpoint || '/messages?sessionId=s1'}\n\n`);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/messages') {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
      req.on('end', () => {
        requests.push({ method: 'POST', url: `${url.pathname}${url.search}`, auth, body });
        if (options.authorize && !options.authorize(auth)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        let message: InboundRpc = {};
        try { message = JSON.parse(body) as InboundRpc; } catch { /* ignore */ }
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end();
        if (message.id === undefined) return;
        const reply = (result: unknown) => pushMessage({ jsonrpc: '2.0', id: message.id, result });
        if (message.method === 'initialize') {
          reply({ protocolVersion: '2025-06-18', serverInfo: { name: 'sse-fixture', version: '1.0.0' } });
          return;
        }
        if (message.method === 'tools/list') {
          reply({ tools: [{ name: 'echo', description: 'echo' }, { name: 'notify' }] });
          return;
        }
        if (message.method === 'tools/call') {
          if (message.params?.name === 'notify') {
            pushMessage({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
            reply({ content: [{ type: 'text', text: 'notified' }] });
            return;
          }
          reply({ content: [{ type: 'text', text: String(message.params?.arguments?.text ?? '') }] });
          return;
        }
        reply({});
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${address.port}`,
    requests,
    close: async () => {
      for (const client of sseClients) client.destroy();
      sseClients.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

interface TokenServerResult {
  status: number;
  body: unknown;
}

interface TokenServer {
  url: string;
  requests: URLSearchParams[];
  close: () => Promise<void>;
}

async function startTokenServer(
  handle: (params: URLSearchParams, index: number) => TokenServerResult,
): Promise<TokenServer> {
  const requests: URLSearchParams[] = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/token') {
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
      req.on('end', () => {
        const params = new URLSearchParams(body);
        requests.push(params);
        const result = handle(params, requests.length - 1);
        res.writeHead(result.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result.body));
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/token`,
    requests,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

describe('D5-07 STDIO 传输', () => {
  const originalAllowed = process.env.MCP_STDIO_ALLOWED_COMMANDS;
  let gateway: McpGateway | null = null;
  let workspace: string | null = null;

  beforeEach(() => {
    process.env.MCP_STDIO_ALLOWED_COMMANDS = process.execPath;
  });

  afterEach(async () => {
    gateway?.destroy();
    gateway = null;
    if (workspace) {
      await rm(workspace, { recursive: true, force: true });
      workspace = null;
    }
    if (originalAllowed === undefined) delete process.env.MCP_STDIO_ALLOWED_COMMANDS;
    else process.env.MCP_STDIO_ALLOWED_COMMANDS = originalAllowed;
    delete process.env.WENFLOW_TEST_PARENT_SECRET;
  });

  function stdioTool(overrides: Partial<NonNullable<IMcpToolConfig['config']>> = {}): IMcpToolConfig {
    return {
      id: 'stdio-srv',
      name: 'Stdio MCP',
      description: '',
      type: 'mcp',
      transport: 'mcp',
      endpoint: '',
      enabled: true,
      config: {
        mcpTransport: 'stdio',
        command: process.execPath,
        args: [STDIO_FIXTURE],
        env: { STDIO_TEST_FLAG: 'yes' },
        ...overrides,
      },
    };
  }

  it('发现工具、调用工具并复用同一子进程会话', async () => {
    const created = await createGateway([stdioTool()]);
    gateway = created.gateway;
    workspace = created.workspace;

    const tools = await gateway.listMcpServerTools('stdio-srv');
    expect(tools.map((t) => t.name)).toEqual(['echo', 'pid', 'getenv', 'notify']);

    const echoed = await gateway.callTool('stdio-srv:echo', { text: 'hello-stdio' });
    expect(firstText(echoed)).toBe('hello-stdio');

    const pid1 = firstText(await gateway.callTool('stdio-srv:pid', {}));
    const pid2 = firstText(await gateway.callTool('stdio-srv:pid', {}));
    expect(pid1).toMatch(/^\d+$/);
    expect(pid2).toBe(pid1);
  });

  it('子进程只继承最小环境变量 + config.env，不泄漏父进程密钥', async () => {
    process.env.WENFLOW_TEST_PARENT_SECRET = 'parent-only-secret';
    const created = await createGateway([stdioTool()]);
    gateway = created.gateway;
    workspace = created.workspace;

    const parentValue = firstText(await gateway.callTool('stdio-srv:getenv', { name: 'WENFLOW_TEST_PARENT_SECRET' }));
    expect(parentValue).toBe('');
    const flag = firstText(await gateway.callTool('stdio-srv:getenv', { name: 'STDIO_TEST_FLAG' }));
    expect(flag).toBe('yes');
  });

  it('STDIO 推送 tools/list_changed 后缓存失效并重新发现', async () => {
    const created = await createGateway([stdioTool()]);
    gateway = created.gateway;
    workspace = created.workspace;

    await gateway.listMcpServerTools('stdio-srv');
    expect(gateway.getCachedMcpServerTools('stdio-srv')).toHaveLength(4);

    const result = await gateway.callTool('stdio-srv:notify', {});
    expect(firstText(result)).toBe('notified');
    expect(gateway.getCachedMcpServerTools('stdio-srv')).toEqual([]);

    await gateway.listMcpServerTools('stdio-srv');
    expect(gateway.getCachedMcpServerTools('stdio-srv')).toHaveLength(4);
  });

  it('命令不在白名单时 fail-closed，不执行子进程', async () => {
    process.env.MCP_STDIO_ALLOWED_COMMANDS = join(tmpdir(), 'not-the-node-binary');
    const created = await createGateway([stdioTool()]);
    gateway = created.gateway;
    workspace = created.workspace;

    await expect(gateway.listMcpServerTools('stdio-srv')).rejects.toMatchObject({
      code: 'MCP_TOOL_CONFIG_INVALID',
      message: expect.stringContaining('白名单'),
    });
  });

  it('未配置 MCP_STDIO_ALLOWED_COMMANDS 时 fail-closed', async () => {
    delete process.env.MCP_STDIO_ALLOWED_COMMANDS;
    const created = await createGateway([stdioTool()]);
    gateway = created.gateway;
    workspace = created.workspace;

    await expect(gateway.listMcpServerTools('stdio-srv')).rejects.toMatchObject({
      code: 'MCP_TOOL_CONFIG_INVALID',
      message: expect.stringContaining('MCP_STDIO_ALLOWED_COMMANDS'),
    });
  });
});

describe('D5-07 旧版 HTTP+SSE 双通道', () => {
  let server: LegacySseServer | null = null;
  let gateway: McpGateway | null = null;
  let workspace: string | null = null;

  afterEach(async () => {
    gateway?.destroy();
    gateway = null;
    if (workspace) {
      await rm(workspace, { recursive: true, force: true });
      workspace = null;
    }
    if (server) {
      await server.close();
      server = null;
    }
  });

  function sseTool(base: string): IMcpToolConfig {
    return {
      id: 'sse-srv',
      name: 'SSE MCP',
      description: '',
      type: 'mcp',
      transport: 'mcp',
      endpoint: `${base}/sse`,
      apiKey: 'sse-secret',
      enabled: true,
      config: { mcpTransport: 'sse' },
    };
  }

  it('建链、发现、调用并复用 SSE 会话', async () => {
    server = await startLegacySseServer();
    const created = await createGateway([sseTool(server.base)]);
    gateway = created.gateway;
    workspace = created.workspace;

    const tools = await gateway.listMcpServerTools('sse-srv');
    expect(tools.map((t) => t.name)).toEqual(['echo', 'notify']);

    const echoed = await gateway.callTool('sse-srv:echo', { text: 'hello-sse' });
    expect(firstText(echoed)).toBe('hello-sse');
    await gateway.callTool('sse-srv:echo', { text: 'second' });

    // 会话复用：只建一条 SSE 流、只 initialize 一次
    expect(server.requests.filter((r) => r.method === 'GET')).toHaveLength(1);
    const initPosts = server.requests.filter((r) => r.method === 'POST' && r.body?.includes('"initialize"'));
    expect(initPosts).toHaveLength(1);
    expect(server.requests.every((r) => r.auth === 'Bearer sse-secret')).toBe(true);
  });

  it('SSE 推送 tools/list_changed 后缓存失效并重新发现', async () => {
    server = await startLegacySseServer();
    const created = await createGateway([sseTool(server.base)]);
    gateway = created.gateway;
    workspace = created.workspace;

    await gateway.listMcpServerTools('sse-srv');
    expect(gateway.getCachedMcpServerTools('sse-srv')).toHaveLength(2);

    const result = await gateway.callTool('sse-srv:notify', {});
    expect(firstText(result)).toBe('notified');
    expect(gateway.getCachedMcpServerTools('sse-srv')).toEqual([]);

    const listBefore = server.requests.filter((r) => r.method === 'POST' && r.body?.includes('"tools/list"')).length;
    await gateway.listMcpServerTools('sse-srv');
    const listAfter = server.requests.filter((r) => r.method === 'POST' && r.body?.includes('"tools/list"')).length;
    expect(listAfter).toBe(listBefore + 1);
  });

  it('SSE 消息端点跨源时拒绝，且不会向其它源 POST 鉴权 header', async () => {
    server = await startLegacySseServer({ messageEndpoint: 'http://evil.example/messages' });
    const created = await createGateway([sseTool(server.base)]);
    gateway = created.gateway;
    workspace = created.workspace;

    await expect(gateway.listMcpServerTools('sse-srv')).rejects.toMatchObject({
      code: 'MCP_TRANSPORT_ERROR',
      message: expect.stringContaining('同源'),
    });
    expect(server.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  });
});

describe('D5-07 OAuth 动态取 token / 刷新', () => {
  let tokenServer: TokenServer | null = null;
  let mcpServer: LegacySseServer | null = null;
  let gateway: McpGateway | null = null;
  let workspace: string | null = null;

  afterEach(async () => {
    gateway?.destroy();
    gateway = null;
    if (workspace) {
      await rm(workspace, { recursive: true, force: true });
      workspace = null;
    }
    if (mcpServer) {
      await mcpServer.close();
      mcpServer = null;
    }
    if (tokenServer) {
      await tokenServer.close();
      tokenServer = null;
    }
  });

  function oauthTool(
    base: string,
    tokenUrl: string,
    auth: NonNullable<IMcpToolConfig['auth']>,
  ): IMcpToolConfig {
    return {
      id: 'oauth-srv',
      name: 'OAuth SSE MCP',
      description: '',
      type: 'mcp',
      transport: 'mcp',
      endpoint: `${base}/sse`,
      enabled: true,
      auth: { ...auth, tokenUrl },
      config: { mcpTransport: 'sse' },
    };
  }

  it('client_credentials 取 token 并缓存复用，请求携带 Bearer token', async () => {
    tokenServer = await startTokenServer(() => ({
      status: 200,
      body: { access_token: 'tok-1', token_type: 'Bearer', expires_in: 3600 },
    }));
    mcpServer = await startLegacySseServer({ authorize: (auth) => auth === 'Bearer tok-1' });
    const created = await createGateway([
      oauthTool(mcpServer.base, tokenServer.url, {
        type: 'oauth',
        clientId: 'client-1',
        clientSecret: 'super-secret-client',
        scope: 'mcp:tools',
      }),
    ]);
    gateway = created.gateway;
    workspace = created.workspace;

    const tools = await gateway.listMcpServerTools('oauth-srv');
    expect(tools.map((t) => t.name)).toEqual(['echo', 'notify']);
    const echoed = await gateway.callTool('oauth-srv:echo', { text: 'oauth-ok' });
    expect(firstText(echoed)).toBe('oauth-ok');
    await gateway.callTool('oauth-srv:echo', { text: 'again' });

    // token 缓存复用：多次请求只向 token 端点换取一次
    expect(tokenServer.requests).toHaveLength(1);
    const tokenParams = tokenServer.requests[0];
    expect(tokenParams.get('grant_type')).toBe('client_credentials');
    expect(tokenParams.get('client_id')).toBe('client-1');
    expect(tokenParams.get('client_secret')).toBe('super-secret-client');
    expect(tokenParams.get('scope')).toBe('mcp:tools');
    expect(mcpServer.requests.every((r) => r.auth === 'Bearer tok-1')).toBe(true);
    expect(mcpServer.requests.filter((r) => r.method === 'GET')).toHaveLength(1);
  });

  it('refresh_token 轮换 + 401 时刷新 token 并重试一次', async () => {
    tokenServer = await startTokenServer((_params, index) => {
      if (index === 0) {
        return { status: 200, body: { access_token: 'tok-old', refresh_token: 'r1', expires_in: 3600 } };
      }
      return { status: 200, body: { access_token: 'tok-new', refresh_token: 'r2', expires_in: 3600 } };
    });
    mcpServer = await startLegacySseServer({ authorize: (auth) => auth === 'Bearer tok-new' });
    const created = await createGateway([
      oauthTool(mcpServer.base, tokenServer.url, {
        type: 'oauth',
        clientId: 'client-1',
        refreshToken: 'r0',
      }),
    ]);
    gateway = created.gateway;
    workspace = created.workspace;

    const tools = await gateway.listMcpServerTools('oauth-srv');
    expect(tools.map((t) => t.name)).toEqual(['echo', 'notify']);

    expect(tokenServer.requests).toHaveLength(2);
    expect(tokenServer.requests[0].get('grant_type')).toBe('refresh_token');
    expect(tokenServer.requests[0].get('refresh_token')).toBe('r0');
    expect(tokenServer.requests[1].get('refresh_token')).toBe('r1');
    const getRequests = mcpServer.requests.filter((r) => r.method === 'GET');
    expect(getRequests.map((r) => r.auth)).toEqual(['Bearer tok-old', 'Bearer tok-new']);
    expect(mcpServer.requests.filter((r) => r.method === 'POST').every((r) => r.auth === 'Bearer tok-new')).toBe(true);
  });

  it('token 端点失败时抛 MCP_UNAUTHORIZED，错误信息不泄露密钥或 token', async () => {
    tokenServer = await startTokenServer(() => ({
      status: 401,
      body: { error: 'invalid_client', access_token: 'leaked-token' },
    }));
    mcpServer = await startLegacySseServer({ authorize: () => true });
    const created = await createGateway([
      oauthTool(mcpServer.base, tokenServer.url, {
        type: 'oauth',
        clientId: 'client-1',
        clientSecret: 'top-secret-value',
      }),
    ]);
    gateway = created.gateway;
    workspace = created.workspace;

    let caught: unknown;
    try {
      await gateway.listMcpServerTools('oauth-srv');
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'MCP_UNAUTHORIZED' });
    const message = caught instanceof Error ? caught.message : String(caught);
    expect(message).not.toContain('top-secret-value');
    expect(message).not.toContain('leaked-token');
    // 未拿到 token 就不应建立 MCP 连接
    expect(mcpServer.requests).toHaveLength(0);
  });
});
