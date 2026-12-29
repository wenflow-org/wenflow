import fs from 'fs';
import os from 'os';
import path from 'path';

const mockSafeHttpRequest = jest.fn();

jest.mock('../../../utils/safe-http', () => ({
  safeHttpRequest: (...args: unknown[]) => mockSafeHttpRequest(...args),
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

import { McpGateway, type IMcpToolConfig } from '../McpGateway';
import { McpClient } from '../McpClient';

describe('McpGateway & McpClient architecture fixes', () => {
  let tmpDir: string;
  let configPath: string;

  beforeEach(() => {
    jest.clearAllMocks();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wenflow-mcp-fixes-'));
    configPath = path.join(tmpDir, 'mcp.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify(
        {
          version: '1.0',
          description: 'test',
          providers: [{ id: 'legacy', name: 'Legacy', endpoint: 'https://legacy.example.com', apiKey: '${LEGACY_API_KEY}', enabled: false }],
          tools: [],
          routing: { strategy: 'priority', fallback: false },
        },
        null,
        2
      ),
      'utf-8'
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('upsertTool and deleteTool preserve ${ENV_VAR} templates on disk', async () => {
    process.env.LEGACY_API_KEY = 'expanded-secret-value';
    try {
      const gw = new McpGateway(configPath);
      await gw.upsertTool(
        {
          id: 'docs-mcp',
          name: 'Docs MCP',
          description: 'desc',
          type: 'http',
          transport: 'mcp',
          endpoint: 'https://mcp.example.com',
          enabled: true,
        },
        { expectMode: 'create' }
      );
      const afterCreate = fs.readFileSync(configPath, 'utf-8');
      expect(afterCreate).toContain('${LEGACY_API_KEY}');
      expect(afterCreate).not.toContain('expanded-secret-value');

      await gw.deleteTool('docs-mcp');
      const afterDelete = fs.readFileSync(configPath, 'utf-8');
      expect(afterDelete).toContain('${LEGACY_API_KEY}');
      expect(afterDelete).not.toContain('expanded-secret-value');
    } finally {
      delete process.env.LEGACY_API_KEY;
    }
  });

  it('callConfiguredTool executes a user-supplied transport=mcp server without platform lookup', async () => {
    mockSafeHttpRequest
      .mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' },
        data: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'u' } } }),
      })
      .mockResolvedValueOnce({
        status: 202,
        headers: {},
        data: '',
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'application/json' },
        data: JSON.stringify({ jsonrpc: '2.0', id: 2, result: { isError: false, content: [{ type: 'text', text: 'sunny' }] } }),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: {},
        data: '',
      });

    const gw = new McpGateway(configPath);
    const userServer: IMcpToolConfig = {
      id: 'user-only-mcp',
      name: 'User MCP',
      description: '',
      type: 'http',
      transport: 'mcp',
      endpoint: 'https://user-mcp.example.com',
      enabled: true,
    };
    const res = await gw.callConfiguredTool(userServer, { city: 'SH' }, {
      privateNetworkPolicy: 'public-only',
      mcpToolName: 'getWeather',
      // D5-07：默认复用会话；此处显式 opt-out 验证「一次性调用」仍会 close 会话（DELETE）
      reuseSession: false,
    });

    expect(res).toMatchObject({ content: [{ type: 'text', text: 'sunny' }] });
    // Verify case-sensitive toolName was sent intact
    const callPayload = mockSafeHttpRequest.mock.calls[2][1].body as { params: { name: string } };
    expect(callPayload.params.name).toBe('getWeather');
    // Verify session DELETE teardown was sent
    expect(mockSafeHttpRequest.mock.calls[3][1].method).toBe('DELETE');
    expect(mockSafeHttpRequest.mock.calls[3][1].headers['mcp-session-id']).toBe('sess-1');
  });

  it('McpClient.listTools follows nextCursor pagination and stops when cursor clears', async () => {
    mockSafeHttpRequest
      .mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'application/json' },
        data: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 't1' }], nextCursor: 'c2' } }),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'application/json' },
        data: JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 't2' }] } }),
      });

    const client = new McpClient({ endpoint: 'https://mcp.example.com' });
    const tools = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['t1', 't2']);
    expect(mockSafeHttpRequest).toHaveBeenCalledTimes(2);
    expect(mockSafeHttpRequest.mock.calls[1][1].body.params).toEqual({ cursor: 'c2' });
  });

  it('D5-07：upsertTool 保留 auth 密钥 / config.env 的 ${ENV} 模板，未提交时不写回展开值', async () => {
    process.env.AUTH_CLIENT_SECRET = 'expanded-client-secret';
    try {
      const gw = new McpGateway(configPath);
      await gw.upsertTool({
        id: 'oauth-srv', name: 'OAuth', description: '', type: 'mcp', transport: 'mcp',
        endpoint: 'https://mcp.example.com', enabled: true,
        auth: {
          type: 'oauth',
          tokenUrl: 'https://auth.example.com/token',
          clientId: 'c1',
          clientSecret: '${AUTH_CLIENT_SECRET}',
          refreshToken: '${AUTH_REFRESH_TOKEN}',
        },
        config: { mcpTransport: 'sse', env: { CHILD_TOKEN: '${CHILD_TOKEN}' } },
      }, { expectMode: 'create' });
      const afterCreate = fs.readFileSync(configPath, 'utf-8');
      expect(afterCreate).toContain('${AUTH_CLIENT_SECRET}');
      expect(afterCreate).not.toContain('expanded-client-secret');
      expect(afterCreate).toContain('${CHILD_TOKEN}');

      // 仅改 clientId：未提交的密钥从磁盘原值保留（模板不展开）
      await gw.upsertTool({
        id: 'oauth-srv', name: 'OAuth', description: '', type: 'mcp', transport: 'mcp',
        endpoint: 'https://mcp.example.com', enabled: true,
        auth: { type: 'oauth', tokenUrl: 'https://auth.example.com/token', clientId: 'c2' },
      }, { expectMode: 'update', preserveExistingAuthSecrets: true, preserveExistingConfig: true });
      const afterUpdate = fs.readFileSync(configPath, 'utf-8');
      expect(afterUpdate).toContain('${AUTH_CLIENT_SECRET}');
      expect(afterUpdate).toContain('${AUTH_REFRESH_TOKEN}');
      expect(afterUpdate).toContain('"clientId": "c2"');
      expect(afterUpdate).toContain('${CHILD_TOKEN}');
      expect(afterUpdate).not.toContain('expanded-client-secret');

      // 未提交 auth/config：整体保留磁盘原值
      await gw.upsertTool({
        id: 'oauth-srv', name: 'OAuth2', description: '', type: 'mcp', transport: 'mcp',
        endpoint: 'https://mcp.example.com', enabled: true,
      }, { expectMode: 'update', preserveExistingAuth: true, preserveExistingConfig: true });
      const afterKeep = fs.readFileSync(configPath, 'utf-8');
      expect(afterKeep).toContain('${AUTH_CLIENT_SECRET}');
      expect(afterKeep).toContain('${CHILD_TOKEN}');
      expect(afterKeep).toContain('"name": "OAuth2"');

      // 只更新 config.timeout 时按 key 保留磁盘上的 env 原值
      await gw.upsertTool({
        id: 'oauth-srv', name: 'OAuth2', description: '', type: 'mcp', transport: 'mcp',
        endpoint: 'https://mcp.example.com', enabled: true,
        config: { timeout: 5000 },
      }, { expectMode: 'update', preserveExistingAuth: true, preserveExistingConfigKeys: ['env'] });
      const afterTimeout = fs.readFileSync(configPath, 'utf-8');
      expect(afterTimeout).toContain('"timeout": 5000');
      expect(afterTimeout).toContain('${CHILD_TOKEN}');
      expect(afterTimeout).toContain('${AUTH_CLIENT_SECRET}');

      // 显式空串清除密钥
      await gw.upsertTool({
        id: 'oauth-srv', name: 'OAuth2', description: '', type: 'mcp', transport: 'mcp',
        endpoint: 'https://mcp.example.com', enabled: true,
        auth: { type: 'oauth', tokenUrl: 'https://auth.example.com/token', clientId: 'c2', clientSecret: '', refreshToken: '' },
      }, { expectMode: 'update', preserveExistingAuthSecrets: true, preserveExistingConfig: true });
      const afterClear = fs.readFileSync(configPath, 'utf-8');
      expect(afterClear).not.toContain('${AUTH_CLIENT_SECRET}');
      expect(afterClear).not.toContain('${AUTH_REFRESH_TOKEN}');
    } finally {
      delete process.env.AUTH_CLIENT_SECRET;
      delete process.env.AUTH_REFRESH_TOKEN;
      delete process.env.CHILD_TOKEN;
    }
  });

  it('D5-07：配置密钥环后 OAuth clientSecret 落盘为密文，不写明文', async () => {
    const previousKeys = process.env.SECRET_ENCRYPTION_KEYS;
    const previousCurrent = process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID;
    process.env.SECRET_ENCRYPTION_KEYS = `v1:${Buffer.alloc(32, 7).toString('base64')}`;
    process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = 'v1';
    try {
      const gw = new McpGateway(configPath);
      await gw.upsertTool({
        id: 'oauth-srv', name: 'OAuth', description: '', type: 'mcp', transport: 'mcp',
        endpoint: 'https://mcp.example.com', enabled: true,
        auth: {
          type: 'oauth',
          tokenUrl: 'https://auth.example.com/token',
          clientId: 'c1',
          clientSecret: 'plaintext-client-secret',
          refreshToken: 'plaintext-refresh-token',
        },
      }, { expectMode: 'create' });
      const onDisk = fs.readFileSync(configPath, 'utf-8');
      expect(onDisk).not.toContain('plaintext-client-secret');
      expect(onDisk).not.toContain('plaintext-refresh-token');
      expect(onDisk).toContain('wfsec:v1:');
    } finally {
      if (previousKeys === undefined) delete process.env.SECRET_ENCRYPTION_KEYS;
      else process.env.SECRET_ENCRYPTION_KEYS = previousKeys;
      if (previousCurrent === undefined) delete process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID;
      else process.env.SECRET_ENCRYPTION_CURRENT_KEY_ID = previousCurrent;
    }
  });
});
