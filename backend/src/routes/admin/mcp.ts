import { Router, type Request, type Response } from 'express';
import { mcpGateway, type IMcpToolConfig } from '../../core/mcp/McpGateway';
import { logger } from '../../utils/logger';
import { setAuditAction, setAuditAfter, setAuditBefore } from '../../middleware/audit-context';
import { endpointsMatch } from '../../utils/endpoint-identity';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, NotFoundError, isAppError } from '../../core/app-error';

const router = Router();

const TOOL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

const TOOL_ID_MESSAGE = '工具 ID 必填，仅允许字母数字与 . _ : -';
const TRANSPORT_MESSAGE = 'transport 只能是 http 或 mcp';

function readErrorField(error: unknown, key: string): unknown {
  if (error === null || error === undefined) return undefined;
  if (typeof error !== 'object' && typeof error !== 'function') return undefined;
  return (error as Record<string, unknown>)[key];
}

/** 新增工具：id/name/endpoint 必填，transport 枚举；其余字段沿用旧默认与宽松解析。 */
const createMcpToolBodySchema = z.object({
  id: z.string({ error: (iss) => (iss.input === undefined ? TOOL_ID_MESSAGE : TOOL_ID_MESSAGE) })
    .min(1, TOOL_ID_MESSAGE)
    .regex(TOOL_ID_PATTERN, TOOL_ID_MESSAGE),
  name: z.string({ error: (iss) => (iss.input === undefined ? '名称必填' : '名称必填') })
    .trim()
    .min(1, '名称必填'),
  type: z.unknown().optional().default('http'),
  transport: z.enum(['http', 'mcp'], { error: TRANSPORT_MESSAGE })
    .optional()
    .default('http'),
  endpoint: z.string({ error: (iss) => (iss.input === undefined ? 'endpoint 必填' : 'endpoint 必填') })
    .trim()
    .min(1, 'endpoint 必填'),
  description: z.unknown().optional().default(''),
  enabled: z.unknown().optional().default(true),
  userAccessible: z.unknown().optional().default(false),
  apiKey: z.unknown().optional(),
}).passthrough();

/** 更新工具：全部字段可选；transport 只在出现时校验枚举（同旧 handler）。 */
const updateMcpToolBodySchema = z.object({
  name: z.string().nullish(),
  type: z.unknown().optional(),
  transport: z.enum(['http', 'mcp'], { error: TRANSPORT_MESSAGE }).optional(),
  endpoint: z.string().nullish(),
  description: z.unknown().optional(),
  enabled: z.unknown().optional(),
  userAccessible: z.unknown().optional(),
  apiKey: z.unknown().optional(),
}).passthrough().prefault({});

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
  };
}

/** GET / — 平台 MCP 工具与服务；apiKey 等敏感字段脱敏 */
router.get('/', async (_req: Request, res: Response, next) => {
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
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-mcp] list failed:', error);
    next(new AppError('读取 MCP 配置失败', { status: 500, expose: true }));
  }
});

/**
 * endpoint 写入校验（安全审计批次3）：必须为合法 http(s) URL，生产强制 HTTPS。
 * 运行时调用仍会经 safe-http 逐请求复核（私网/元数据地址由调用侧策略拦截），
 * 这里挡掉明显非法的写入，避免垃圾配置进入 mcp-config。
 */
function validateMcpEndpoint(raw: unknown): string | null {
  const text = String(raw).trim();
  /* 本机进程通道 2026-12-06 下线：endpoint='local' 不再接受写入（存量条目调用时显式报错），
     防止运营继续把文件读取挂回 MCP。 */
  if (text === 'local') return '本机文件读取已收回系统原生能力，MCP 不再接受 local 端点';
  try {
    const url = new URL(text);
    const isProduction = process.env.NODE_ENV === 'production';
    const allowedProtocols = isProduction ? ['https:'] : ['http:', 'https:'];
    if (!allowedProtocols.includes(url.protocol)) {
      return isProduction ? 'endpoint 必须是 HTTPS URL（生产环境）' : 'endpoint 必须是 http(s) URL';
    }
    return null;
  } catch {
    return 'endpoint 必须是合法的 http(s) URL';
  }
}

/** POST /tools — 新增平台 MCP 工具 */
router.post('/tools', validateBody(createMcpToolBodySchema), async (req: Request, res: Response, next) => {
  try {
    const { id, name, type = 'http', transport = 'http', endpoint, description = '', enabled = true, userAccessible = false, apiKey } = req.body || {};
    if (!id || !String(id).trim() || !TOOL_ID_PATTERN.test(String(id))) {
      throw new BadRequestError('工具 ID 必填，仅允许字母数字与 . _ : -');
    }
    if (!name || !String(name).trim()) {
      throw new BadRequestError('名称必填');
    }
    if (!endpoint || !String(endpoint).trim()) {
      throw new BadRequestError('endpoint 必填');
    }
    const endpointError = validateMcpEndpoint(endpoint);
    if (endpointError) {
      throw new BadRequestError(endpointError);
    }
    if (transport !== 'http' && transport !== 'mcp') {
      throw new BadRequestError('transport 只能是 http 或 mcp');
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
    };
    let saved: IMcpToolConfig;
    try {
      const outcome = await mcpGateway.upsertTool(next, { expectMode: 'create' });
      saved = outcome.after;
    } catch (err) {
      if (readErrorField(err, 'code') === 'MCP_TOOL_EXISTS') {
        throw new BadRequestError(`工具 ${id} 已存在`);
      }
      throw err;
    }
    // 操作审计：新建快照新工具（apiKey 等敏感字段由审计中间件统一脱敏）
    setAuditAction(res, 'mcp-tool-create', { targetType: 'mcp-tool', targetId: id });
    setAuditAfter(res, saved);
    res.json({ success: true, data: sanitizeToolResponse(saved) });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-mcp] create tool failed:', error);
    next(new AppError('新增 MCP 工具失败', { status: 500, expose: true }));
  }
});

/** PUT /tools/:id — 更新平台 MCP 工具 */
router.put('/tools/:id', validateBody(updateMcpToolBodySchema), async (req: Request, res: Response, next) => {
  try {
    const cfg = mcpGateway.getConfig();
    const idx = cfg.tools.findIndex((t) => t.id === req.params.id);
    if (idx < 0) {
      throw new NotFoundError('工具不存在');
    }
    const cur = cfg.tools[idx];
    const { name, type, transport, endpoint, description, enabled, userAccessible, apiKey } = req.body || {};
    if (transport !== undefined && transport !== 'http' && transport !== 'mcp') {
      throw new BadRequestError('transport 只能是 http 或 mcp');
    }
    if (endpoint !== undefined) {
      const endpointError = validateMcpEndpoint(endpoint);
      if (endpointError) {
        throw new BadRequestError(endpointError);
      }
    }
    const nextEndpoint = endpoint !== undefined ? String(endpoint).trim() : cur.endpoint;
    const endpointChanged = endpoint !== undefined && !endpointsMatch(nextEndpoint, cur.endpoint);
    const hasNewApiKey = typeof apiKey === 'string' && apiKey.length > 0;
    const clearApiKey = apiKey === '' || (endpointChanged && !hasNewApiKey);
    const next: IMcpToolConfig = {
      ...cur,
      ...(name !== undefined ? { name: String(name).trim() } : {}),
      ...(type !== undefined ? { type: String(type) } : {}),
      ...(transport !== undefined ? { transport: transport === 'mcp' ? 'mcp' : 'http' } : {}),
      ...(endpoint !== undefined ? { endpoint: nextEndpoint } : {}),
      ...(description !== undefined ? { description: String(description) } : {}),
      ...(enabled !== undefined ? { enabled: enabled !== false } : {}),
      ...(userAccessible !== undefined ? { userAccessible: !!userAccessible } : {}),
      ...(hasNewApiKey ? { apiKey: String(apiKey) } : {}),
    };
    if (!hasNewApiKey) {
      delete next.apiKey;
    }
    const outcome = await mcpGateway.upsertTool(next, {
      expectMode: 'update',
      preserveExistingApiKey: !hasNewApiKey && !clearApiKey,
      clearApiKey,
    });
    // 操作审计：更新前快照旧工具、更新后快照新工具
    setAuditAction(res, 'mcp-tool-update', { targetType: 'mcp-tool', targetId: req.params.id });
    setAuditBefore(res, outcome.before ?? cur);
    setAuditAfter(res, outcome.after);
    res.json({ success: true, data: sanitizeToolResponse(outcome.after) });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-mcp] update tool failed:', error);
    next(new AppError('更新 MCP 工具失败', { status: 500, expose: true }));
  }
});

/** DELETE /tools/:id — 删除平台 MCP 工具 */
router.delete('/tools/:id', async (req: Request, res: Response, next) => {
  try {
    let removed: IMcpToolConfig;
    try {
      removed = await mcpGateway.deleteTool(req.params.id);
    } catch (err) {
      if (readErrorField(err, 'code') === 'MCP_TOOL_NOT_FOUND') {
        throw new NotFoundError('工具不存在');
      }
      throw err;
    }
    // 操作审计：删除前快照被删工具（apiKey 等敏感字段由审计中间件统一脱敏）
    setAuditAction(res, 'mcp-tool-delete', { targetType: 'mcp-tool', targetId: req.params.id });
    setAuditBefore(res, removed);
    res.json({ success: true });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-mcp] delete tool failed:', error);
    next(new AppError('删除 MCP 工具失败', { status: 500, expose: true }));
  }
});

/** GET /tools/:id/mcp-tools — 列出真 MCP server 发现的工具（?refresh=1 强制重取） */
router.get('/tools/:id/mcp-tools', async (req: Request, res: Response, next) => {
  try {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const tools = await mcpGateway.listMcpServerTools(req.params.id, { refresh });
    res.json({ success: true, data: { tools } });
  } catch (error) {
    const rawCode = readErrorField(error, 'code');
    const code = typeof rawCode === 'string' ? rawCode : '';
    if (code === 'MCP_SERVER_NOT_FOUND') {
      next(new NotFoundError('MCP server 不存在'));
      return;
    }
    if (code === 'MCP_SERVER_TRANSPORT_MISMATCH') {
      next(new BadRequestError('该工具不是 MCP server（transport != mcp）'));
      return;
    }
    logger.error('[admin-mcp] list mcp tools failed:', error);
    next(new AppError(String(readErrorField(error, 'message') || 'MCP 工具发现失败').slice(0, 200), { status: 502, expose: true }));
  }
});

/** POST /tools/:id/test — 连通性测试（MCP server 走握手 + tools/list；其余按 endpoint 直连） */
router.post('/tools/:id/test', async (req: Request, res: Response, next) => {
  try {
    const tool = mcpGateway.getTool(req.params.id);
    if (!tool) {
      throw new NotFoundError('工具不存在');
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
      } catch (discoverError) {
        return res.json({
          success: false,
          data: {
            ok: false,
            latencyMs: Date.now() - started,
            error: String(readErrorField(discoverError, 'message') || discoverError || 'MCP 握手/发现失败').slice(0, 200),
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
    } catch (callError) {
      res.json({
        success: false,
        data: {
          ok: false,
          latencyMs: Date.now() - started,
          error: String(readErrorField(callError, 'message') || callError || '调用失败').slice(0, 200),
        },
      });
    }
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-mcp] test tool failed:', error);
    next(new AppError('测试 MCP 工具失败', { status: 500, expose: true }));
  }
});

export default router;
