import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { mcpGateway, type IMcpToolConfig } from '../../core/mcp/McpGateway';
import { logger } from '../../utils/logger';
import { setAuditAction, setAuditAfter, setAuditBefore } from '../../middleware/audit-context';

const router = Router();

const TOOL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/** 响应不回显 apiKey：仅返回是否已配置 */
function sanitizeToolResponse(tool: IMcpToolConfig) {
  return {
    id: tool.id,
    name: tool.name,
    description: tool.description,
    type: tool.type,
    transport: tool.transport || 'http',
    endpoint: tool.endpoint,
    enabled: tool.enabled,
    userAccessible: !!tool.userAccessible,
    hasApiKey: !!tool.apiKey,
    // 本机文件工具的运行时约束必须可回显（2026-12-01）：此前表单看不到实际白名单，
    // 运营无法判断「能读哪些目录 / 单文件多大」，也无法修。
    ...(tool.endpoint === 'local' || tool.type === 'filesystem'
      ? { config: readLocalToolConfig(tool.config) }
      : {}),
  };
}

const MAX_ALLOWED_PATHS = 32;

function extractRawAllowedPaths(config: unknown): string[] {
  const record = config && typeof config === 'object' && !Array.isArray(config)
    ? config as Record<string, unknown>
    : {};
  return Array.isArray(record.allowedPaths)
    ? record.allowedPaths.map((item) => String(item || '').trim()).filter(Boolean)
    : [];
}

function isUnsafeAllowedPath(raw: string): boolean {
  if (!raw || raw.includes('\0')) return true;
  if (/^(\\\\|\/\/)/.test(raw)) return true; // UNC / network root
  if (/^[a-zA-Z]:[\\/]*$/.test(raw)) return true; // Windows drive root (C:, C:\, C:/)
  if (/^\/+$/.test(raw)) return true; // Unix root
  const segments = raw.split(/[\\/]+/).filter(Boolean);
  if (segments.length === 0) return true;
  if (segments.some((seg) => seg === '..')) return true;
  const nonDotSegments = segments.filter((seg) => seg !== '.');
  if (nonDotSegments.length === 0) return true;
  const baseDir = path.resolve(process.cwd());
  const resolved = path.resolve(baseDir, raw);
  if (resolved === baseDir) return true;
  if (path.parse(resolved).root === resolved) return true;
  return false;
}

function readLocalToolConfig(config: unknown): { allowedPaths: string[]; maxFileSize: number | null } {
  const record = config && typeof config === 'object' && !Array.isArray(config)
    ? config as Record<string, unknown>
    : {};
  const allowedPaths = extractRawAllowedPaths(config).slice(0, MAX_ALLOWED_PATHS);
  const maxFileSize = Number(record.maxFileSize);
  return {
    allowedPaths,
    maxFileSize: Number.isFinite(maxFileSize) && maxFileSize > 0 ? Math.floor(maxFileSize) : null,
  };
}

/**
 * 本机文件工具的安全底线（2026-12-01）：没有白名单就不允许启用。
 * 运行时还有一层白名单校验，但配置入口必须先把明显危险的组合挡掉，且全量校验后落盘。
 */
function validateAndSanitizeLocalToolConfig(input: {
  type?: string;
  endpoint?: string;
  enabled?: boolean;
  config?: unknown;
}): { error: string | null; sanitizedConfig?: Record<string, unknown> } {
  const isLocal = input.endpoint === 'local';
  if (!isLocal) {
    return {
      error: null,
      ...(input.config && typeof input.config === 'object' && !Array.isArray(input.config)
        ? { sanitizedConfig: input.config as Record<string, unknown> }
        : {}),
    };
  }
  const rawPaths = extractRawAllowedPaths(input.config);
  if (rawPaths.length > MAX_ALLOWED_PATHS) {
    return { error: `allowedPaths 最多配置 ${MAX_ALLOWED_PATHS} 条路径` };
  }
  if (rawPaths.some((p) => isUnsafeAllowedPath(p))) {
    return { error: 'allowedPaths 不允许根目录、当前目录、UNC 路径或包含 .. 的路径' };
  }
  const { allowedPaths, maxFileSize } = readLocalToolConfig(input.config);
  if (input.enabled !== false && allowedPaths.length === 0) {
    return { error: '本机文件工具必须配置 allowedPaths 白名单后才能启用' };
  }
  if (maxFileSize !== null && (maxFileSize < 1 || maxFileSize > 1024 * 1024 * 1024)) {
    return { error: 'maxFileSize 需在 1 字节到 1GB 之间' };
  }
  const rawObj = input.config && typeof input.config === 'object' && !Array.isArray(input.config)
    ? (input.config as Record<string, unknown>)
    : {};
  return {
    error: null,
    sanitizedConfig: {
      ...rawObj,
      allowedPaths,
      ...(maxFileSize !== null ? { maxFileSize } : {}),
    },
  };
}

/** GET / — 平台 MCP 工具与服务（外挂能力页 ② MCP 服务区）；apiKey 等敏感字段脱敏 */
router.get('/', async (_req: Request, res: Response) => {
  try {
    const cfg = mcpGateway.getConfig();
    const status = mcpGateway.getStatus();
    res.json({
      success: true,
      data: {
        tools: cfg.tools.map((t) => sanitizeToolResponse(t)),
        // 外挂服务/供应商连接（展示 + 健康检查；不参与运行时模型路由）
        providers: status.providers,
        toolStatus: status.tools,
      },
    });
  } catch (error: any) {
    logger.error('[admin-mcp] list failed:', error);
    res.status(500).json({ success: false, error: '读取 MCP 配置失败' });
  }
});

/**
 * endpoint 写入校验（安全审计批次3）：必须为合法 http(s) URL，生产强制 HTTPS。
 * 运行时调用仍会经 safe-http 逐请求复核（私网/元数据地址由调用侧策略拦截），
 * 这里挡掉明显非法的写入，避免垃圾配置进入 mcp-config。
 */
function validateMcpEndpoint(raw: unknown): string | null {
  const text = String(raw).trim();
  /* 2026-11-11（管理台困惑测试 #92）：endpoint='local' 是「本机进程」的约定值——
     运行时按它走 executeLocalTool（McpGateway），种子 config/mcp.json 的 file-reader 就是
     这种形态。此前编辑弹层原样保存会被这条校验判成非法 URL（400），本机进程工具只能看不能改。 */
  if (text === 'local') return null;
  try {
    const url = new URL(text);
    const isProduction = process.env.NODE_ENV === 'production';
    const allowedProtocols = isProduction ? ['https:'] : ['http:', 'https:'];
    if (!allowedProtocols.includes(url.protocol)) {
      return isProduction ? 'endpoint 必须是 HTTPS URL（生产环境）' : 'endpoint 必须是 http(s) URL';
    }
    return null;
  } catch {
    return 'endpoint 必须是合法的 http(s) URL 或 local（平台进程内执行）';
  }
}

/** POST /tools — 新增平台 MCP 工具 */
router.post('/tools', async (req: Request, res: Response) => {
  try {
    const { id, name, type = 'http', transport = 'http', endpoint, description = '', enabled = true, userAccessible = false, apiKey, config } = req.body || {};
    if (!id || !String(id).trim() || !TOOL_ID_PATTERN.test(String(id))) {
      return res.status(400).json({ success: false, error: '工具 ID 必填，仅允许字母数字与 . _ : -' });
    }
    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, error: '名称必填' });
    }
    if (!endpoint || !String(endpoint).trim()) {
      return res.status(400).json({ success: false, error: 'endpoint 必填' });
    }
    const endpointError = validateMcpEndpoint(endpoint);
    if (endpointError) {
      return res.status(400).json({ success: false, error: endpointError });
    }
    const { error: localConfigError, sanitizedConfig } = validateAndSanitizeLocalToolConfig({
      type: String(type),
      endpoint: String(endpoint),
      enabled: enabled !== false,
      config,
    });
    if (localConfigError) {
      return res.status(400).json({ success: false, error: localConfigError });
    }
    const cfg = mcpGateway.getConfig();
    if (cfg.tools.some((t) => t.id === id)) {
      return res.status(400).json({ success: false, error: `工具 ${id} 已存在` });
    }
    if (transport !== 'http' && transport !== 'mcp') {
      return res.status(400).json({ success: false, error: 'transport 只能是 http 或 mcp' });
    }
    const next: IMcpToolConfig = {
      id,
      name: String(name).trim(),
      description: String(description || ''),
      type: String(type),
      transport: transport === 'mcp' ? 'mcp' : 'http',
      endpoint: String(endpoint).trim(),
      ...(apiKey ? { apiKey: String(apiKey) } : {}),
      enabled: enabled !== false,
      ...(userAccessible ? { userAccessible: true } : {}),
      ...(sanitizedConfig ? { config: sanitizedConfig } : {}),
    };
    await mcpGateway.updateConfig({ tools: [...cfg.tools, next] });
    // 操作审计：新建快照新工具（apiKey 等敏感字段由审计中间件统一脱敏）
    setAuditAction(res, 'mcp-tool-create', { targetType: 'mcp-tool', targetId: id });
    setAuditAfter(res, next);
    res.json({ success: true, data: sanitizeToolResponse(next) });
  } catch (error: any) {
    logger.error('[admin-mcp] create tool failed:', error);
    res.status(500).json({ success: false, error: '新增 MCP 工具失败' });
  }
});

/** PUT /tools/:id — 更新平台 MCP 工具 */
router.put('/tools/:id', async (req: Request, res: Response) => {
  try {
    const cfg = mcpGateway.getConfig();
    const idx = cfg.tools.findIndex((t) => t.id === req.params.id);
    if (idx < 0) {
      return res.status(404).json({ success: false, error: '工具不存在' });
    }
    const cur = cfg.tools[idx];
    const { name, type, transport, endpoint, description, enabled, userAccessible, apiKey, config } = req.body || {};
    if (transport !== undefined && transport !== 'http' && transport !== 'mcp') {
      return res.status(400).json({ success: false, error: 'transport 只能是 http 或 mcp' });
    }
    if (endpoint !== undefined) {
      const endpointError = validateMcpEndpoint(endpoint);
      if (endpointError) {
        return res.status(400).json({ success: false, error: endpointError });
      }
    }
    const { error: localConfigError, sanitizedConfig } = validateAndSanitizeLocalToolConfig({
      type: type !== undefined ? String(type) : cur.type,
      endpoint: endpoint !== undefined ? String(endpoint) : cur.endpoint,
      enabled: enabled !== undefined ? enabled !== false : cur.enabled,
      config: config !== undefined ? config : cur.config,
    });
    if (localConfigError) {
      return res.status(400).json({ success: false, error: localConfigError });
    }
    const next: IMcpToolConfig = {
      ...cur,
      ...(name !== undefined ? { name: String(name).trim() } : {}),
      ...(type !== undefined ? { type: String(type) } : {}),
      ...(transport !== undefined ? { transport: transport === 'mcp' ? 'mcp' : 'http' } : {}),
      ...(endpoint !== undefined ? { endpoint: String(endpoint).trim() } : {}),
      ...(description !== undefined ? { description: String(description) } : {}),
      ...(enabled !== undefined ? { enabled: enabled !== false } : {}),
      ...(userAccessible !== undefined ? { userAccessible: !!userAccessible } : {}),
      ...(apiKey ? { apiKey: String(apiKey) } : apiKey === '' ? { apiKey: undefined as unknown as string } : {}),
      ...(config === null
        ? { config: undefined as unknown as Record<string, unknown> }
        : sanitizedConfig
          ? { config: sanitizedConfig }
          : {}),
    };
    const tools = [...cfg.tools];
    tools[idx] = next;
    await mcpGateway.updateConfig({ tools });
    // 操作审计：更新前快照旧工具、更新后快照新工具
    setAuditAction(res, 'mcp-tool-update', { targetType: 'mcp-tool', targetId: req.params.id });
    setAuditBefore(res, cur);
    setAuditAfter(res, next);
    res.json({ success: true, data: sanitizeToolResponse(next) });
  } catch (error: any) {
    logger.error('[admin-mcp] update tool failed:', error);
    res.status(500).json({ success: false, error: '更新 MCP 工具失败' });
  }
});

/** DELETE /tools/:id — 删除平台 MCP 工具 */
router.delete('/tools/:id', async (req: Request, res: Response) => {
  try {
    const cfg = mcpGateway.getConfig();
    const removed = cfg.tools.find((t) => t.id === req.params.id);
    if (!removed) {
      return res.status(404).json({ success: false, error: '工具不存在' });
    }
    const tools = cfg.tools.filter((t) => t.id !== req.params.id);
    await mcpGateway.updateConfig({ tools });
    // 操作审计：删除前快照被删工具（apiKey 等敏感字段由审计中间件统一脱敏）
    setAuditAction(res, 'mcp-tool-delete', { targetType: 'mcp-tool', targetId: req.params.id });
    setAuditBefore(res, removed);
    res.json({ success: true });
  } catch (error: any) {
    logger.error('[admin-mcp] delete tool failed:', error);
    res.status(500).json({ success: false, error: '删除 MCP 工具失败' });
  }
});

/** GET /tools/:id/mcp-tools — 列出真 MCP server 发现的工具（?refresh=1 强制重取） */
router.get('/tools/:id/mcp-tools', async (req: Request, res: Response) => {
  try {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const tools = await mcpGateway.listMcpServerTools(req.params.id, { refresh });
    res.json({ success: true, data: { tools } });
  } catch (error: any) {
    const code = typeof error?.code === 'string' ? error.code : '';
    if (code === 'MCP_SERVER_NOT_FOUND') {
      return res.status(404).json({ success: false, error: 'MCP server 不存在' });
    }
    if (code === 'MCP_SERVER_TRANSPORT_MISMATCH') {
      return res.status(400).json({ success: false, error: '该工具不是 MCP server（transport != mcp）' });
    }
    logger.error('[admin-mcp] list mcp tools failed:', error);
    res.status(502).json({ success: false, error: String(error?.message || 'MCP 工具发现失败').slice(0, 200) });
  }
});

/** POST /tools/:id/test — 连通性测试（MCP server 走握手 + tools/list；其余按 endpoint 直连） */
router.post('/tools/:id/test', async (req: Request, res: Response) => {
  try {
    const tool = mcpGateway.getTool(req.params.id);
    if (!tool) {
      return res.status(404).json({ success: false, error: '工具不存在' });
    }
    const started = Date.now();

    if ((tool.transport || 'http') === 'mcp') {
      try {
        const tools = await mcpGateway.listMcpServerTools(tool.id, { refresh: true });
        return res.json({
          success: true,
          data: {
            ok: true,
            latencyMs: Date.now() - started,
            preview: `发现 ${tools.length} 个工具：${tools.map((t) => t.name).join(', ')}`.slice(0, 200),
          },
        });
      } catch (discoverError: any) {
        return res.json({
          success: false,
          data: {
            ok: false,
            latencyMs: Date.now() - started,
            error: String(discoverError?.message || discoverError || 'MCP 握手/发现失败').slice(0, 200),
          },
        });
      }
    }

    try {
      const result = await mcpGateway.callTool(tool.id, { probe: true });
      res.json({
        success: true,
        data: {
          ok: true,
          latencyMs: Date.now() - started,
          preview: typeof result === 'string' ? result.slice(0, 120) : JSON.stringify(result).slice(0, 120),
        },
      });
    } catch (callError: any) {
      res.json({
        success: false,
        data: {
          ok: false,
          latencyMs: Date.now() - started,
          error: String(callError?.message || callError || '调用失败').slice(0, 200),
        },
      });
    }
  } catch (error: any) {
    logger.error('[admin-mcp] test tool failed:', error);
    res.status(500).json({ success: false, error: '测试 MCP 工具失败' });
  }
});

export default router;
