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
});
