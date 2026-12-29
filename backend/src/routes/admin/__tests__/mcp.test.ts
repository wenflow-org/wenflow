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

  it('PUT /tools/:id 更新与清空 apiKey', async () => {
    const handler = getRouteHandler('/tools/:id', 'put');
    const res = createResponse();
    await handler({ params: { id: 'remote-http' }, body: { name: '改名', apiKey: '' } }, res, res.next);

    const [updated, opts] = mockGateway.upsertTool.mock.calls[0] as [ToolView, { clearApiKey?: boolean }];
    expect(updated.name).toBe('改名');
    expect(opts.clearApiKey).toBe(true);
    expect(updated.apiKey).toBeUndefined();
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
});
