const mockGateway = {
  getConfig: jest.fn(),
  getStatus: jest.fn(),
  getTool: jest.fn(),
  updateConfig: jest.fn(),
  upsertTool: jest.fn(),
  deleteTool: jest.fn(),
  callTool: jest.fn(),
};

jest.mock('../../../core/mcp/McpGateway', () => ({
  __esModule: true,
  mcpGateway: mockGateway,
}));
jest.mock('../../../utils/logger', () => ({ logger: { error: jest.fn() } }));

import router from '../mcp';
import { toErrorPayload } from '../../../core/app-error';

interface RouterLayer {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
    stack?: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
}

interface ToolView {
  id: string;
  name?: string;
  type?: string;
  endpoint?: string;
  enabled?: boolean;
  apiKey?: unknown;
  hasApiKey?: boolean;
  config?: unknown;
  [key: string]: unknown;
}

interface MockResponse {
  status: jest.Mock;
  json: jest.Mock;
  next: (err?: unknown) => void;
}

function getRouteHandler(path: string, method: 'get' | 'post' | 'put' | 'delete') {
  const stack = (router as unknown as { stack: RouterLayer[] }).stack;
  const layer = stack.find((item) => item.route?.path === path && item.route?.methods?.[method]);
  if (!layer?.route?.stack) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function createResponse(): MockResponse {
  const res: MockResponse = { status: jest.fn(), json: jest.fn(), next: () => {} };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  res.next = (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false);
      res.status(payload.status).json(payload.body);
    }
  };
  return res;
}

describe('admin MCP routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGateway.getConfig.mockReturnValue({
      tools: [
        { id: 'local-bus', name: '本地总线', type: 'local', endpoint: '', description: '', enabled: true, userAccessible: true },
        { id: 'remote-http', name: '远端服务', type: 'http', endpoint: 'https://example.com/mcp', description: '', enabled: true, apiKey: 'secret-key-123' },
      ],
    });
    mockGateway.getStatus.mockReturnValue({ servers: [], tools: {} });
    mockGateway.upsertTool.mockImplementation(async (tool: ToolView, opts?: { expectMode?: string; preserveExistingApiKey?: boolean; clearApiKey?: boolean }) => {
      const currentTools = (mockGateway.getConfig()?.tools || []) as ToolView[];
      const existing = currentTools.find((t) => t.id === tool.id) || null;
      if (opts?.expectMode === 'create' && existing) {
        throw Object.assign(new Error(`工具 ${tool.id} 已存在`), { code: 'MCP_TOOL_EXISTS' });
      }
      if (opts?.expectMode === 'update' && !existing) {
        throw Object.assign(new Error('工具不存在'), { code: 'MCP_TOOL_NOT_FOUND' });
      }
      const after = { ...tool };
      if (opts?.clearApiKey) delete after.apiKey;
      else if (opts?.preserveExistingApiKey && existing?.apiKey !== undefined) after.apiKey = existing.apiKey;
      return { before: existing, after };
    });
    mockGateway.deleteTool.mockImplementation(async (id: string) => {
      const currentTools = (mockGateway.getConfig()?.tools || []) as ToolView[];
      const existing = currentTools.find((t) => t.id === id);
      if (!existing) {
        throw Object.assign(new Error('工具不存在'), { code: 'MCP_TOOL_NOT_FOUND' });
      }
      return existing;
    });
  });

  it('GET / 列表脱敏：不返回 apiKey 明文，仅 hasApiKey', async () => {
    const handler = getRouteHandler('/', 'get');
    const res = createResponse();
    await handler({}, res, res.next);

    const tools = res.json.mock.calls[0][0].data.tools as ToolView[];
    expect(tools).toHaveLength(2);
    const remote = tools.find((t) => t.id === 'remote-http');
    expect(remote.hasApiKey).toBe(true);
    expect(remote.apiKey).toBeUndefined();
    const local = tools.find((t) => t.id === 'local-bus');
    expect(local.hasApiKey).toBe(false);
    expect(JSON.stringify(tools)).not.toContain('secret-key-123');
  });

  it('POST /tools 校验 ID 格式与必填字段', async () => {
    const handler = getRouteHandler('/tools', 'post');
    let res = createResponse();
    await handler({ body: { id: 'bad id!', name: 'x', endpoint: 'http://x' } }, res, res.next);
    expect(res.status).toHaveBeenCalledWith(400);

    res = createResponse();
    await handler({ body: { id: 'ok-id', name: '', endpoint: 'http://x' } }, res, res.next);
    expect(res.status).toHaveBeenCalledWith(400);

    res = createResponse();
    await handler({ body: { id: 'ok-id', name: 'x', endpoint: '' } }, res, res.next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockGateway.upsertTool).not.toHaveBeenCalled();
  });

  it('POST /tools 拒绝重复 ID', async () => {
    const handler = getRouteHandler('/tools', 'post');
    const res = createResponse();
    await handler({ body: { id: 'remote-http', name: '重复', endpoint: 'http://x' } }, res, res.next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ message: expect.stringContaining('已存在') }),
    }));
  });

  it('POST /tools 新增成功后原子写配置', async () => {
    const handler = getRouteHandler('/tools', 'post');
    const res = createResponse();
    await handler({
      body: { id: 'new-tool', name: '新工具', type: 'http', endpoint: 'https://mcp.example.com', apiKey: 'k', userAccessible: true },
    }, res, res.next);

    expect(mockGateway.upsertTool).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'new-tool', endpoint: 'https://mcp.example.com' }),
      expect.objectContaining({ expectMode: 'create' })
    );
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it('POST /tools 写入 allowedTools（去空白/去重）并回显', async () => {
    const handler = getRouteHandler('/tools', 'post');
    const res = createResponse();
    await handler({
      body: {
        id: 'mcp-search', name: '检索', transport: 'mcp', endpoint: 'https://mcp.example.com',
        allowedTools: [' search ', 'fetch', 'search'],
      },
    }, res, res.next);

    const [created] = mockGateway.upsertTool.mock.calls[0] as [ToolView];
    expect(created.allowedTools).toEqual(['search', 'fetch']);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      data: expect.objectContaining({ allowedTools: ['search', 'fetch'] }),
    }));
  });

  it('POST /tools 拒绝非法 allowedTools', async () => {
    const handler = getRouteHandler('/tools', 'post');
    for (const bad of ['search', [1], [null]]) {
      const res = createResponse();
      await handler({
        body: { id: 'mcp-x', name: 'x', transport: 'mcp', endpoint: 'https://mcp.example.com', allowedTools: bad },
      }, res, res.next);
      expect(res.status).toHaveBeenCalledWith(400);
    }
    expect(mockGateway.upsertTool).not.toHaveBeenCalled();
  });

  it('PUT /tools/:id 更新与清空 apiKey', async () => {
    const handler = getRouteHandler('/tools/:id', 'put');
    const res = createResponse();
    await handler({ params: { id: 'remote-http' }, body: { name: '改名', apiKey: '' } }, res, res.next);

    const [updated, opts] = mockGateway.upsertTool.mock.calls[0] as [ToolView, { clearApiKey?: boolean }];
    expect(updated.name).toBe('改名');
    expect(opts.clearApiKey).toBe(true);
    expect(updated.apiKey).toBeUndefined();
  });

  it('PUT /tools/:id 更新与清空 allowedTools', async () => {
    mockGateway.getConfig.mockReturnValue({
      tools: [{
        id: 'mcp-search', name: '检索', type: 'mcp', transport: 'mcp', endpoint: 'https://mcp.example.com',
        description: '', enabled: true, userAccessible: true, allowedTools: ['search'],
      }],
    });
    const handler = getRouteHandler('/tools/:id', 'put');

    let res = createResponse();
    await handler({ params: { id: 'mcp-search' }, body: { allowedTools: ['search', 'fetch'] } }, res, res.next);
    let [updated] = mockGateway.upsertTool.mock.calls[0] as [ToolView];
    expect(updated.allowedTools).toEqual(['search', 'fetch']);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ allowedTools: ['search', 'fetch'] }),
    }));

    mockGateway.upsertTool.mockClear();
    res = createResponse();
    await handler({ params: { id: 'mcp-search' }, body: { allowedTools: [] } }, res, res.next);
    [updated] = mockGateway.upsertTool.mock.calls[0] as [ToolView];
    expect(updated.allowedTools).toBeUndefined();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ allowedTools: [] }),
    }));
  });

  it('GET / 回显 allowedTools（未配置为空数组）', async () => {
    mockGateway.getConfig.mockReturnValue({
      tools: [
        {
          id: 'mcp-search', name: '检索', type: 'mcp', transport: 'mcp', endpoint: 'https://mcp.example.com',
          description: '', enabled: true, userAccessible: true, allowedTools: ['search'],
        },
        { id: 'remote-http', name: '远端', type: 'http', endpoint: 'https://example.com', description: '', enabled: true },
      ],
    });
    const handler = getRouteHandler('/', 'get');
    const res = createResponse();
    await handler({}, res, res.next);
    const tools = res.json.mock.calls[0][0].data.tools as ToolView[];
    expect(tools.find((t) => t.id === 'mcp-search')?.allowedTools).toEqual(['search']);
    expect(tools.find((t) => t.id === 'remote-http')?.allowedTools).toEqual([]);
  });

  it('本机进程条目仍可回读，但不再回显文件白名单配置（通道已下线）', async () => {
    mockGateway.getConfig.mockReturnValue({
      tools: [{
        id: 'file-reader', name: '文件读取', type: 'filesystem', endpoint: 'local',
        description: '', enabled: true,
        config: { allowedPaths: ['./uploads', './data'], maxFileSize: 10485760 },
      }],
    });
    const handler = getRouteHandler('/', 'get');
    const res = createResponse();
    await handler({}, res, res.next);
    const tool = res.json.mock.calls[0][0].data.tools[0];
    // 2026-12-06：文件读取收回系统原生能力，管理端不再暴露白名单/上限这套配置
    expect(tool.config).toBeUndefined();
    expect(tool.endpoint).toBe('local');
  });

  it('拒绝把 endpoint=local 的新工具写回 MCP（本机文件读取通道已下线）', async () => {
    const handler = getRouteHandler('/tools', 'post');
    const res = createResponse();
    await handler({
      body: { id: 'file-x', name: '文件', type: 'filesystem', endpoint: 'local', enabled: true },
    }, res, res.next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({
        message: expect.stringContaining('本机文件读取已收回系统原生能力'),
      }),
    }));
    expect(mockGateway.upsertTool).not.toHaveBeenCalled();
  });

  it('PUT 也不能把已有工具改成 local', async () => {
    const handler = getRouteHandler('/tools/:id', 'put');
    const res = createResponse();
    await handler({
      params: { id: 'remote-http' },
      body: { endpoint: 'local' },
    }, res, res.next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockGateway.upsertTool).not.toHaveBeenCalled();
  });

  it('PUT /tools/:id 不存在返回 404', async () => {
    const handler = getRouteHandler('/tools/:id', 'put');
    const res = createResponse();
    await handler({ params: { id: 'missing' }, body: { name: 'x' } }, res, res.next);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(mockGateway.upsertTool).not.toHaveBeenCalled();
  });

  it('DELETE /tools/:id 删除并落盘', async () => {
    const handler = getRouteHandler('/tools/:id', 'delete');
    const res = createResponse();
    await handler({ params: { id: 'local-bus' } }, res, res.next);
    expect(mockGateway.deleteTool).toHaveBeenCalledWith('local-bus');
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });

  it('DELETE /tools/:id 不存在返回 404', async () => {
    const handler = getRouteHandler('/tools/:id', 'delete');
    const res = createResponse();
    await handler({ params: { id: 'missing' } }, res, res.next);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('POST /tools/:id/test 探测成功返回延迟与预览', async () => {
    mockGateway.getTool.mockReturnValue({ id: 'local-bus', type: 'local' });
    mockGateway.callTool.mockResolvedValue('probe ok');
    const handler = getRouteHandler('/tools/:id/test', 'post');
    const res = createResponse();
    await handler({ params: { id: 'local-bus' } }, res, res.next);

    expect(mockGateway.callTool).toHaveBeenCalledWith('local-bus', { probe: true });
    const data = res.json.mock.calls[0][0].data;
    expect(data.ok).toBe(true);
    expect(typeof data.latencyMs).toBe('number');
    expect(data.preview).toBe('probe ok');
  });

  it('POST /tools/:id/test 调用失败返回 ok:false 与错误信息', async () => {
    mockGateway.getTool.mockReturnValue({ id: 'remote-http', type: 'http' });
    mockGateway.callTool.mockRejectedValue(new Error('connection refused'));
    const handler = getRouteHandler('/tools/:id/test', 'post');
    const res = createResponse();
    await handler({ params: { id: 'remote-http' } }, res, res.next);

    const body = res.json.mock.calls[0][0];
    expect(body.success).toBe(false);
    expect(body.data.ok).toBe(false);
    expect(body.data.error).toContain('connection refused');
  });

  it('POST /tools/:id/test 工具不存在返回 404', async () => {
    mockGateway.getTool.mockReturnValue(null);
    const handler = getRouteHandler('/tools/:id/test', 'post');
    const res = createResponse();
    await handler({ params: { id: 'missing' } }, res, res.next);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('D5-05：MCP server id 禁用冒号；普通 HTTP 工具 id 仍允许冒号', async () => {
    const handler = getRouteHandler('/tools', 'post');
    let res = createResponse();
    await handler({
      body: { id: 'team:kb', name: 'KB', transport: 'mcp', endpoint: 'https://mcp.example.com' },
    }, res, res.next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ message: expect.stringContaining('冒号') }),
    }));
    expect(mockGateway.upsertTool).not.toHaveBeenCalled();

    res = createResponse();
    await handler({
      body: { id: 'team:kb', name: 'KB', transport: 'http', endpoint: 'https://http.example.com' },
    }, res, res.next);
    expect(mockGateway.upsertTool).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'team:kb', transport: 'http' }),
      expect.objectContaining({ expectMode: 'create' })
    );
  });

  it('D5-05：工具 ID 不能以 mcp: 开头（保留给 MCP 引用前缀）', async () => {
    const handler = getRouteHandler('/tools', 'post');
    const res = createResponse();
    await handler({
      body: { id: 'mcp:foo', name: 'x', endpoint: 'https://mcp.example.com' },
    }, res, res.next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ message: expect.stringContaining('mcp:') }),
    }));
    expect(mockGateway.upsertTool).not.toHaveBeenCalled();
  });

  it('D5-05：把含冒号 id 的存量工具改成 MCP server 被拒', async () => {
    mockGateway.getConfig.mockReturnValue({
      tools: [{ id: 'team:kb', name: 'KB', type: 'http', endpoint: 'https://x.example.com', description: '', enabled: true }],
    });
    const handler = getRouteHandler('/tools/:id', 'put');
    const res = createResponse();
    await handler({ params: { id: 'team:kb' }, body: { transport: 'mcp' } }, res, res.next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockGateway.upsertTool).not.toHaveBeenCalled();
  });

  it('D5-06：POST /tools 写入 config.timeout/toolsTtlMs 并回显', async () => {
    const handler = getRouteHandler('/tools', 'post');
    const res = createResponse();
    await handler({
      body: {
        id: 'slow-mcp', name: '慢工具', transport: 'mcp', endpoint: 'https://mcp.example.com',
        config: { timeout: 90000, toolsTtlMs: 60000 },
      },
    }, res, res.next);
    const [created] = mockGateway.upsertTool.mock.calls[0] as [ToolView];
    expect(created.config).toEqual({ timeout: 90000, toolsTtlMs: 60000 });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ config: { timeout: 90000, toolsTtlMs: 60000 } }),
    }));
  });

  it('D5-06：拒绝非法 config（类型/越界）', async () => {
    const handler = getRouteHandler('/tools', 'post');
    for (const bad of ['x', [], { timeout: 10 }, { timeout: 300001 }, { toolsTtlMs: -1 }, { toolsTtlMs: 86400001 }, { timeout: 1000.5 }]) {
      const res = createResponse();
      await handler({
        body: { id: 'cfg-x', name: 'x', endpoint: 'https://mcp.example.com', config: bad },
      }, res, res.next);
      expect(res.status).toHaveBeenCalledWith(400);
    }
    expect(mockGateway.upsertTool).not.toHaveBeenCalled();
  });

  it('D5-06：PUT 合并/清空 config，保留其他历史键；回显仅含受管运行时项', async () => {
    mockGateway.getConfig.mockReturnValue({
      tools: [{
        id: 'slow-mcp', name: '慢工具', type: 'mcp', transport: 'mcp', endpoint: 'https://mcp.example.com',
        description: '', enabled: true, config: { timeout: 90000, allowedPaths: ['./x'] },
      }],
    });
    const handler = getRouteHandler('/tools/:id', 'put');

    let res = createResponse();
    await handler({ params: { id: 'slow-mcp' }, body: { config: { toolsTtlMs: 30000 } } }, res, res.next);
    let [updated] = mockGateway.upsertTool.mock.calls[0] as [ToolView];
    expect(updated.config).toEqual({ timeout: 90000, allowedPaths: ['./x'], toolsTtlMs: 30000 });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ config: { timeout: 90000, toolsTtlMs: 30000 } }),
    }));

    mockGateway.upsertTool.mockClear();
    res = createResponse();
    await handler({ params: { id: 'slow-mcp' }, body: { config: { timeout: null } } }, res, res.next);
    [updated] = mockGateway.upsertTool.mock.calls[0] as [ToolView];
    expect(updated.config).toEqual({ allowedPaths: ['./x'] });

    mockGateway.upsertTool.mockClear();
    res = createResponse();
    await handler({ params: { id: 'slow-mcp' }, body: { config: null } }, res, res.next);
    [updated] = mockGateway.upsertTool.mock.calls[0] as [ToolView];
    expect(updated.config).toEqual({ allowedPaths: ['./x'] });
  });

  it('D5-06：GET / 回显 config.timeout/toolsTtlMs；未配置不回显', async () => {
    mockGateway.getConfig.mockReturnValue({
      tools: [
        {
          id: 'slow-mcp', name: '慢', type: 'mcp', transport: 'mcp', endpoint: 'https://mcp.example.com',
          description: '', enabled: true, config: { timeout: 90000, toolsTtlMs: 60000, allowedPaths: ['./x'] },
        },
        { id: 'plain', name: '普通', type: 'http', endpoint: 'https://x.example.com', description: '', enabled: true },
      ],
    });
    const handler = getRouteHandler('/', 'get');
    const res = createResponse();
    await handler({}, res, res.next);
    const tools = res.json.mock.calls[0][0].data.tools as ToolView[];
    expect(tools.find((t) => t.id === 'slow-mcp')?.config).toEqual({ timeout: 90000, toolsTtlMs: 60000 });
    expect(tools.find((t) => t.id === 'plain')?.config).toBeUndefined();
  });

  it('D5-07：POST /tools 支持 STDIO 配置（endpoint 可空、env 值不回显）', async () => {
    const handler = getRouteHandler('/tools', 'post');
    const res = createResponse();
    await handler({
      body: {
        id: 'stdio-1', name: 'Stdio MCP', transport: 'mcp',
        config: {
          mcpTransport: 'stdio',
          command: '/usr/bin/node',
          args: ['server.js', '--flag'],
          env: { STDIO_TOKEN: 'secret-env-value' },
        },
      },
    }, res, res.next);

    const [created] = mockGateway.upsertTool.mock.calls[0] as [ToolView];
    expect(created.endpoint).toBe('');
    expect(created.config).toEqual({
      mcpTransport: 'stdio',
      command: '/usr/bin/node',
      args: ['server.js', '--flag'],
      env: { STDIO_TOKEN: 'secret-env-value' },
    });
    const responseBody = res.json.mock.calls[0][0];
    expect(responseBody.success).toBe(true);
    expect(responseBody.data.config).toEqual({
      mcpTransport: 'stdio',
      command: '/usr/bin/node',
      args: ['server.js', '--flag'],
      envKeys: ['STDIO_TOKEN'],
    });
    expect(JSON.stringify(responseBody)).not.toContain('secret-env-value');
  });

  it('D5-07：STDIO 缺少 command 或 mcpTransport 与 transport 不一致时返回 400', async () => {
    const handler = getRouteHandler('/tools', 'post');
    for (const body of [
      { id: 'stdio-x', name: 'x', transport: 'mcp', config: { mcpTransport: 'stdio' } },
      { id: 'stdio-y', name: 'y', transport: 'http', endpoint: 'https://x.example.com', config: { mcpTransport: 'stdio', command: '/usr/bin/node' } },
      { id: 'stdio-z', name: 'z', transport: 'mcp', endpoint: 'https://x.example.com', config: { mcpTransport: 'grpc' } },
      { id: 'stdio-w', name: 'w', transport: 'mcp', endpoint: 'https://x.example.com', config: { command: '/usr/bin/node' } },
    ]) {
      const res = createResponse();
      await handler({ body }, res, res.next);
      expect(res.status).toHaveBeenCalledWith(400);
    }
    expect(mockGateway.upsertTool).not.toHaveBeenCalled();
  });

  it('D5-07：POST /tools 写入 OAuth auth 且响应不回显密钥', async () => {
    const handler = getRouteHandler('/tools', 'post');
    const res = createResponse();
    await handler({
      body: {
        id: 'oauth-1', name: 'OAuth MCP', transport: 'mcp', endpoint: 'https://mcp.example.com',
        auth: {
          type: 'oauth',
          tokenUrl: 'https://auth.example.com/token',
          clientId: 'client-1',
          clientSecret: 'client-secret-value',
          refreshToken: 'refresh-token-value',
          scope: 'mcp:tools',
        },
      },
    }, res, res.next);

    const [created] = mockGateway.upsertTool.mock.calls[0] as [ToolView];
    expect(created.auth).toEqual({
      type: 'oauth',
      tokenUrl: 'https://auth.example.com/token',
      clientId: 'client-1',
      clientSecret: 'client-secret-value',
      refreshToken: 'refresh-token-value',
      scope: 'mcp:tools',
    });
    const responseBody = res.json.mock.calls[0][0];
    expect(responseBody.data.auth).toEqual({
      type: 'oauth',
      tokenUrl: 'https://auth.example.com/token',
      clientId: 'client-1',
      scope: 'mcp:tools',
      hasClientSecret: true,
      hasRefreshToken: true,
      hasAccessToken: false,
    });
    expect(JSON.stringify(responseBody)).not.toContain('client-secret-value');
    expect(JSON.stringify(responseBody)).not.toContain('refresh-token-value');
  });

  it('D5-07：OAuth 缺少 tokenUrl/clientId/凭证或非法 refreshSkewSeconds 时返回 400', async () => {
    const handler = getRouteHandler('/tools', 'post');
    for (const auth of [
      { type: 'oauth', clientId: 'c', clientSecret: 's' },
      { type: 'oauth', tokenUrl: 'https://auth.example.com/token', clientSecret: 's' },
      { type: 'oauth', tokenUrl: 'https://auth.example.com/token', clientId: 'c' },
      { type: 'oauth', tokenUrl: 'https://auth.example.com/token', clientId: 'c', clientSecret: 's', refreshSkewSeconds: -1 },
      { type: 'oauth', tokenUrl: 'https://auth.example.com/token', clientId: 'c', clientSecret: 's', refreshSkewSeconds: 3601 },
      { type: 'header', headerName: 'bad header' },
    ]) {
      const res = createResponse();
      await handler({
        body: { id: 'oauth-bad', name: 'x', transport: 'mcp', endpoint: 'https://mcp.example.com', auth },
      }, res, res.next);
      expect(res.status).toHaveBeenCalledWith(400);
    }
    expect(mockGateway.upsertTool).not.toHaveBeenCalled();
  });

  it('D5-07：PUT auth 未提交的密钥交给 Gateway 保留；auth:null 清除；未提交 auth 保留原值', async () => {
    mockGateway.getConfig.mockReturnValue({
      tools: [{
        id: 'oauth-1', name: 'OAuth', type: 'mcp', transport: 'mcp', endpoint: 'https://mcp.example.com',
        description: '', enabled: true,
        auth: { type: 'oauth', tokenUrl: 'https://auth.example.com/token', clientId: 'client-1', clientSecret: 'stored-secret', refreshToken: 'stored-refresh' },
      }],
    });
    const handler = getRouteHandler('/tools/:id', 'put');

    // 仅改 clientId：不把密钥写回 next.auth，由 upsertTool 从磁盘原值保留
    let res = createResponse();
    await handler({ params: { id: 'oauth-1' }, body: { auth: { type: 'oauth', clientId: 'client-2' } } }, res, res.next);
    let [updated, opts] = mockGateway.upsertTool.mock.calls[0] as [ToolView, Record<string, unknown>];
    expect(updated.auth).toEqual({ type: 'oauth', tokenUrl: 'https://auth.example.com/token', clientId: 'client-2' });
    expect(opts.preserveExistingAuthSecrets).toBe(true);

    // 显式 auth:null 清除
    mockGateway.upsertTool.mockClear();
    res = createResponse();
    await handler({ params: { id: 'oauth-1' }, body: { auth: null } }, res, res.next);
    [updated, opts] = mockGateway.upsertTool.mock.calls[0] as [ToolView, Record<string, unknown>];
    expect(updated.auth).toBeUndefined();
    expect(opts.clearAuth).toBe(true);

    // 未提交 auth：next.auth 不携带（避免把 loadConfig 展开后的值写回），交给 Gateway 保留磁盘原值
    mockGateway.upsertTool.mockClear();
    res = createResponse();
    await handler({ params: { id: 'oauth-1' }, body: { name: '改名' } }, res, res.next);
    [updated, opts] = mockGateway.upsertTool.mock.calls[0] as [ToolView, Record<string, unknown>];
    expect(updated.auth).toBeUndefined();
    expect(opts.preserveExistingAuth).toBe(true);
  });

  it('D5-07：GET / 只回显 auth 类型与密钥是否已配置，不泄露密钥值', async () => {
    mockGateway.getConfig.mockReturnValue({
      tools: [{
        id: 'oauth-1', name: 'OAuth', type: 'mcp', transport: 'mcp', endpoint: 'https://mcp.example.com',
        description: '', enabled: true,
        auth: { type: 'oauth', tokenUrl: 'https://auth.example.com/token', clientId: 'client-1', clientSecret: 'stored-secret', refreshToken: 'stored-refresh' },
      }],
    });
    const handler = getRouteHandler('/', 'get');
    const res = createResponse();
    await handler({}, res, res.next);
    const body = res.json.mock.calls[0][0];
    expect(body.data.tools[0].auth).toEqual({
      type: 'oauth',
      tokenUrl: 'https://auth.example.com/token',
      clientId: 'client-1',
      hasClientSecret: true,
      hasRefreshToken: true,
      hasAccessToken: false,
    });
    expect(JSON.stringify(body)).not.toContain('stored-secret');
    expect(JSON.stringify(body)).not.toContain('stored-refresh');
  });

  it('D5-07：PUT 将 MCP server 切到 http 时自动清除遗留 auth', async () => {
    mockGateway.getConfig.mockReturnValue({
      tools: [{
        id: 'oauth-1', name: 'OAuth', type: 'mcp', transport: 'mcp', endpoint: 'https://mcp.example.com',
        description: '', enabled: true,
        auth: { type: 'oauth', tokenUrl: 'https://auth.example.com/token', clientId: 'client-1', clientSecret: 'stored-secret' },
      }],
    });
    const handler = getRouteHandler('/tools/:id', 'put');
    const res = createResponse();
    await handler({ params: { id: 'oauth-1' }, body: { transport: 'http', endpoint: 'https://http.example.com/api' } }, res, res.next);
    const [updated, opts] = mockGateway.upsertTool.mock.calls[0] as [ToolView, Record<string, unknown>];
    expect(updated.transport).toBe('http');
    expect(updated.auth).toBeUndefined();
    expect(opts.clearAuth).toBe(true);
  });
});
