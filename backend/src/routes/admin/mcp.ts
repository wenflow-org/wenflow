import { Router, type Request, type Response } from 'express';
import { mcpGateway, type IMcpToolConfig } from '../../core/mcp/McpGateway';
import { validateOAuthTokenUrl, type McpAuthConfig } from '../../core/mcp/McpClient';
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
const ALLOWED_TOOLS_MESSAGE = 'allowedTools 必须是字符串数组';
/** 管理端 config.timeout / config.toolsTtlMs 的校验上限（与用户侧 mcp 工具配置同口径） */
const MAX_MCP_TOOL_TIMEOUT_MS = 300_000;
const MAX_MCP_TOOLS_TTL_MS = 86_400_000;
const MCP_SERVER_ID_COLON_MESSAGE = 'MCP server 的 ID 不能包含冒号（:），否则 <serverId>:<toolName> 引用无法解析';
const MCP_ID_RESERVED_PREFIX_MESSAGE = '工具 ID 不能以 mcp: 开头（保留给 MCP 引用前缀）';

const MCP_WIRE_TRANSPORTS = ['streamable-http', 'sse', 'stdio'] as const;
type McpWireTransport = (typeof MCP_WIRE_TRANSPORTS)[number];
const MCP_AUTH_TYPES = ['bearer', 'header', 'none', 'oauth'] as const;
type McpAuthType = (typeof MCP_AUTH_TYPES)[number];
const MCP_AUTH_HEADER_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
const STDIO_ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_STDIO_COMMAND_LENGTH = 1024;
const MAX_STDIO_CWD_LENGTH = 1024;
const MAX_STDIO_ARGS = 64;
const MAX_STDIO_ARG_LENGTH = 4096;
const MAX_STDIO_ENV_ENTRIES = 64;
const MAX_STDIO_ENV_VALUE_LENGTH = 8192;
const MCP_STDIO_CONFIG_KEYS = ['command', 'args', 'cwd', 'env'] as const;
const MCP_WIRE_TRANSPORT_MESSAGE = 'config.mcpTransport 只能是 streamable-http、sse 或 stdio';

function isMcpWireTransport(value: unknown): value is McpWireTransport {
  return typeof value === 'string' && (MCP_WIRE_TRANSPORTS as readonly string[]).includes(value);
}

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
    .nullish(),
  description: z.unknown().optional().default(''),
  enabled: z.unknown().optional().default(true),
  userAccessible: z.unknown().optional().default(false),
  allowedTools: z.unknown().optional(),
  config: z.unknown().optional(),
  auth: z.unknown().optional(),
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
  allowedTools: z.unknown().optional(),
  config: z.unknown().optional(),
  auth: z.unknown().optional(),
  apiKey: z.unknown().optional(),
}).passthrough().prefault({});

/** 仅回显管理端可配置的运行时项；本机旧白名单等历史 config 不再暴露；env 值不回显（可能含密钥），仅回显键名 */
interface SanitizedRuntimeConfig {
  timeout?: number;
  toolsTtlMs?: number;
  mcpTransport?: McpWireTransport;
  command?: string;
  args?: string[];
  cwd?: string;
  envKeys?: string[];
}

function sanitizeRuntimeConfig(config: IMcpToolConfig['config'] | undefined): SanitizedRuntimeConfig | undefined {
  if (!config) return undefined;
  const out: SanitizedRuntimeConfig = {};
  if (typeof config.timeout === 'number') out.timeout = config.timeout;
  if (typeof config.toolsTtlMs === 'number') out.toolsTtlMs = config.toolsTtlMs;
  if (isMcpWireTransport(config.mcpTransport)) out.mcpTransport = config.mcpTransport;
  if (typeof config.command === 'string' && config.command) out.command = config.command;
  if (Array.isArray(config.args)) out.args = config.args.filter((item): item is string => typeof item === 'string');
  if (typeof config.cwd === 'string' && config.cwd) out.cwd = config.cwd;
  if (config.env && typeof config.env === 'object' && !Array.isArray(config.env)) {
    const keys = Object.keys(config.env as Record<string, unknown>);
    if (keys.length > 0) out.envKeys = keys;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

interface SanitizedAuthConfig {
  type: McpAuthType;
  headerName?: string;
  tokenUrl?: string;
  clientId?: string;
  scope?: string;
  audience?: string;
  refreshSkewSeconds?: number;
  hasClientSecret?: boolean;
  hasRefreshToken?: boolean;
  hasAccessToken?: boolean;
}

/** 响应不回显 OAuth 密钥（clientSecret/refreshToken/accessToken），仅返回是否已配置 */
function sanitizeAuthResponse(auth: McpAuthConfig | undefined): SanitizedAuthConfig | undefined {
  if (!auth || typeof auth !== 'object') return undefined;
  const type = (MCP_AUTH_TYPES as readonly string[]).includes(String(auth.type))
    ? (auth.type as McpAuthType)
    : 'bearer';
  const out: SanitizedAuthConfig = { type };
  if (type === 'header') out.headerName = auth.headerName || 'X-API-Key';
  if (type === 'oauth') {
    if (auth.tokenUrl) out.tokenUrl = auth.tokenUrl;
    if (auth.clientId) out.clientId = auth.clientId;
    if (auth.scope) out.scope = auth.scope;
    if (auth.audience) out.audience = auth.audience;
    if (typeof auth.refreshSkewSeconds === 'number') out.refreshSkewSeconds = auth.refreshSkewSeconds;
    out.hasClientSecret = Boolean(auth.clientSecret);
    out.hasRefreshToken = Boolean(auth.refreshToken);
    out.hasAccessToken = Boolean(auth.accessToken);
  }
  return out;
}

/** 响应不回显 apiKey：仅返回是否已配置 */
function sanitizeToolResponse(tool: IMcpToolConfig) {
  const runtimeConfig = sanitizeRuntimeConfig(tool.config);
  const auth = sanitizeAuthResponse(tool.auth);
  return {
    id: tool.id,
    name: tool.name,
    description: tool.description,
    type: tool.type,
    transport: tool.transport || 'http',
    endpoint: tool.endpoint,
    enabled: tool.enabled,
    userAccessible: !!tool.userAccessible,
    // 工具级白名单（D5-01）：普通用户只能调用列表内的 MCP 工具；空数组 = 未开放任何工具
    allowedTools: Array.isArray(tool.allowedTools) ? tool.allowedTools : [],
    // D5-06：回显可配置的运行时项（timeout/toolsTtlMs）
    ...(runtimeConfig ? { config: runtimeConfig } : {}),
    ...(auth ? { auth } : {}),
    hasApiKey: !!tool.apiKey,
  };
}

const RUNTIME_CONFIG_KEYS = ['timeout', 'toolsTtlMs', 'mcpTransport', 'command', 'args', 'cwd', 'env'] as const;

type RuntimeConfigPatch = {
  timeout?: number | null;
  toolsTtlMs?: number | null;
  mcpTransport?: McpWireTransport | null;
  command?: string | null;
  args?: string[] | null;
  cwd?: string | null;
  env?: Record<string, string> | null;
};

function parseStringListConfig(raw: unknown): string[] | null {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) throw new BadRequestError('config.args 必须是字符串数组');
  if (raw.length > MAX_STDIO_ARGS) throw new BadRequestError(`config.args 最多 ${MAX_STDIO_ARGS} 项`);
  const args: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw new BadRequestError('config.args 必须是字符串数组');
    if (item.includes('\0')) throw new BadRequestError('config.args 不能包含 NUL 字符');
    if (item.length > MAX_STDIO_ARG_LENGTH) {
      throw new BadRequestError(`config.args 单项不能超过 ${MAX_STDIO_ARG_LENGTH} 字符`);
    }
    args.push(item);
  }
  return args;
}

function parseEnvConfig(raw: unknown): Record<string, string> | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestError('config.env 必须是键值均为字符串的对象');
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_STDIO_ENV_ENTRIES) {
    throw new BadRequestError(`config.env 最多 ${MAX_STDIO_ENV_ENTRIES} 项`);
  }
  const env: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!STDIO_ENV_KEY_PATTERN.test(key)) throw new BadRequestError(`config.env 键名无效：${key}`);
    if (typeof value !== 'string') throw new BadRequestError(`config.env.${key} 必须是字符串`);
    if (value.includes('\0')) throw new BadRequestError(`config.env.${key} 不能包含 NUL 字符`);
    if (value.length > MAX_STDIO_ENV_VALUE_LENGTH) {
      throw new BadRequestError(`config.env.${key} 不能超过 ${MAX_STDIO_ENV_VALUE_LENGTH} 字符`);
    }
    env[key] = value;
  }
  return env;
}

/**
 * 解析管理端 config（D5-06 / D5-07 阶段二）：受管键 timeout/toolsTtlMs/mcpTransport/command/args/cwd/env；
 * - undefined：未提供（create 不写；update 保留原值）
 * - null / 键值为 null：显式清空
 * - 非法类型/越界：400
 */
function parseToolRuntimeConfig(raw: unknown): RuntimeConfigPatch | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) {
    return { timeout: null, toolsTtlMs: null, mcpTransport: null, command: null, args: null, cwd: null, env: null };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestError('config 必须是对象');
  }
  const record = raw as Record<string, unknown>;
  const out: RuntimeConfigPatch = {};
  for (const key of ['timeout', 'toolsTtlMs'] as const) {
    if (!(key in record)) continue;
    const value = record[key];
    if (value === null || value === undefined) {
      out[key] = null;
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
      throw new BadRequestError(`${key === 'timeout' ? 'config.timeout' : 'config.toolsTtlMs'} 必须是整数（毫秒）`);
    }
    if (key === 'timeout' && (value < 100 || value > MAX_MCP_TOOL_TIMEOUT_MS)) {
      throw new BadRequestError(`config.timeout 需在 100–${MAX_MCP_TOOL_TIMEOUT_MS} 毫秒之间`);
    }
    if (key === 'toolsTtlMs' && (value < 0 || value > MAX_MCP_TOOLS_TTL_MS)) {
      throw new BadRequestError(`config.toolsTtlMs 需在 0–${MAX_MCP_TOOLS_TTL_MS} 毫秒之间`);
    }
    out[key] = value;
  }
  if ('mcpTransport' in record) {
    const value = record.mcpTransport;
    if (value === null || value === undefined) out.mcpTransport = null;
    else if (!isMcpWireTransport(value)) throw new BadRequestError(MCP_WIRE_TRANSPORT_MESSAGE);
    else out.mcpTransport = value;
  }
  if ('command' in record) {
    const value = record.command;
    if (value === null || value === undefined || value === '') out.command = null;
    else if (typeof value !== 'string') throw new BadRequestError('config.command 必须是字符串');
    else {
      const command = value.trim();
      if (!command) out.command = null;
      else {
        if (command.length > MAX_STDIO_COMMAND_LENGTH) {
          throw new BadRequestError(`config.command 不能超过 ${MAX_STDIO_COMMAND_LENGTH} 字符`);
        }
        if (/[\0\r\n]/.test(command)) throw new BadRequestError('config.command 不能包含换行或 NUL 字符');
        out.command = command;
      }
    }
  }
  if ('args' in record) out.args = parseStringListConfig(record.args);
  if ('cwd' in record) {
    const value = record.cwd;
    if (value === null || value === undefined || value === '') out.cwd = null;
    else if (typeof value !== 'string') throw new BadRequestError('config.cwd 必须是字符串');
    else {
      const cwd = value.trim();
      if (!cwd) out.cwd = null;
      else {
        if (cwd.length > MAX_STDIO_CWD_LENGTH) throw new BadRequestError(`config.cwd 不能超过 ${MAX_STDIO_CWD_LENGTH} 字符`);
        if (cwd.includes('\0')) throw new BadRequestError('config.cwd 不能包含 NUL 字符');
        out.cwd = cwd;
      }
    }
  }
  if ('env' in record) out.env = parseEnvConfig(record.env);
  return out;
}

/** 把受管运行时项合并进既有 config（保留其他历史键；null 删除对应键） */
function applyRuntimeConfig(
  base: Record<string, unknown> | undefined,
  patch: RuntimeConfigPatch
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(base || {}) };
  for (const key of RUNTIME_CONFIG_KEYS) {
    const value = patch[key];
    if (value === null) delete merged[key];
    else if (value !== undefined) merged[key] = value;
  }
  return merged;
}

function readOptionalAuthString(record: Record<string, unknown>, key: string, fallback?: string): string | undefined {
  if (!(key in record)) return fallback;
  const value = record[key];
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') throw new BadRequestError(`auth.${key} 必须是字符串`);
  const trimmed = value.trim();
  return trimmed || undefined;
}

/**
 * 解析鉴权配置（D5-07）：bearer/header/none/oauth。
 * 更新时未提交的 OAuth 密钥返回 undefined（由 Gateway 从磁盘原值保留，避免把 ${ENV} 模板展开后写回）；
 * 显式传空串/null 的密钥返回 '' 作为清除标记。
 */
function parseMcpAuthConfig(
  raw: unknown,
  current: McpAuthConfig | undefined
): McpAuthConfig | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestError('auth 必须是对象');
  const record = raw as Record<string, unknown>;
  const typeRaw = record.type !== undefined && record.type !== null ? record.type : (current?.type ?? 'bearer');
  if (typeof typeRaw !== 'string' || !(MCP_AUTH_TYPES as readonly string[]).includes(typeRaw)) {
    throw new BadRequestError('auth.type 只能是 bearer、header、none 或 oauth');
  }
  const type = typeRaw as McpAuthType;
  if (type === 'header') {
    const headerNameRaw = record.headerName !== undefined ? record.headerName : (current?.headerName ?? 'X-API-Key');
    if (typeof headerNameRaw !== 'string' || !MCP_AUTH_HEADER_PATTERN.test(headerNameRaw.trim())) {
      throw new BadRequestError('auth.headerName 无效（仅允许字母开头的字母/数字/下划线/连字符）');
    }
    return { type: 'header', headerName: headerNameRaw.trim() };
  }
  if (type === 'bearer' || type === 'none') return { type };
  // OAuth
  const tokenUrlRaw = record.tokenUrl !== undefined ? record.tokenUrl : current?.tokenUrl;
  if (typeof tokenUrlRaw !== 'string' || !tokenUrlRaw.trim()) throw new BadRequestError('OAuth 需要 auth.tokenUrl');
  const tokenUrl = tokenUrlRaw.trim();
  const tokenUrlError = validateOAuthTokenUrl(tokenUrl);
  if (tokenUrlError) throw new BadRequestError(tokenUrlError);
  const clientIdRaw = record.clientId !== undefined ? record.clientId : current?.clientId;
  if (typeof clientIdRaw !== 'string' || !clientIdRaw.trim()) throw new BadRequestError('OAuth 需要 auth.clientId');
  const clientId = clientIdRaw.trim();
  if (clientId.length > 256) throw new BadRequestError('auth.clientId 不能超过 256 个字符');
  const readSecret = (key: 'clientSecret' | 'refreshToken' | 'accessToken'): string | undefined => {
    if (!(key in record)) return undefined;
    const value = record[key];
    if (value === null || value === undefined || value === '') return '';
    if (typeof value !== 'string') throw new BadRequestError(`auth.${key} 必须是字符串`);
    if (value.includes('\0')) throw new BadRequestError(`auth.${key} 不能包含 NUL 字符`);
    return value.trim() ? value : '';
  };
  const clientSecret = readSecret('clientSecret');
  const refreshToken = readSecret('refreshToken');
  const accessToken = readSecret('accessToken');
  const hasUsableSecret = (key: 'clientSecret' | 'refreshToken' | 'accessToken', value: string | undefined): boolean => {
    if (key in record) return typeof value === 'string' && value.trim() !== '';
    return Boolean(current?.[key]);
  };
  if (!hasUsableSecret('clientSecret', clientSecret)
    && !hasUsableSecret('refreshToken', refreshToken)
    && !hasUsableSecret('accessToken', accessToken)) {
    throw new BadRequestError('OAuth 需要 auth.clientSecret、auth.refreshToken 或 auth.accessToken 之一');
  }
  const scope = readOptionalAuthString(record, 'scope', current?.scope);
  const audience = readOptionalAuthString(record, 'audience', current?.audience);
  let refreshSkewSeconds = current?.refreshSkewSeconds;
  if ('refreshSkewSeconds' in record) {
    const value = record.refreshSkewSeconds;
    if (value === null || value === undefined) {
      refreshSkewSeconds = undefined;
    } else if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 0 || value > 3600) {
      throw new BadRequestError('auth.refreshSkewSeconds 需在 0–3600 之间的整数');
    } else {
      refreshSkewSeconds = value;
    }
  }
  return {
    type: 'oauth',
    tokenUrl,
    clientId,
    ...(clientSecret !== undefined ? { clientSecret } : {}),
    ...(refreshToken !== undefined ? { refreshToken } : {}),
    ...(accessToken !== undefined ? { accessToken } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(audience !== undefined ? { audience } : {}),
    ...(refreshSkewSeconds !== undefined ? { refreshSkewSeconds } : {}),
  };
}

/**
 * 解析工具级白名单 allowedTools（D5-01）：
 * - undefined：未提供（create 不写该字段；update 保留原值）；
 * - null / []：显式清空；
 * - 字符串数组：去空白、去重后写入；
 * - 其他形态：400，避免把非数组垃圾配置落盘导致运行时判定失真。
 */
function parseAllowedTools(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new BadRequestError(ALLOWED_TOOLS_MESSAGE);
  }
  const names: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new BadRequestError(ALLOWED_TOOLS_MESSAGE);
    }
    const name = item.trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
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

function hasStdioOnlyConfig(config: Record<string, unknown> | undefined): boolean {
  if (!config) return false;
  return MCP_STDIO_CONFIG_KEYS.some((key) => config[key] !== undefined);
}

/**
 * 写入前校验 transport / endpoint / config / auth 的一致性：
 * - transport=mcp + config.mcpTransport=stdio：需要 config.command，endpoint 可空；
 * - transport=mcp + streamable-http/sse：需要合法 endpoint，拒绝 stdio 专属键；
 * - transport=http：不接受 mcpTransport/stdio 专属键/auth；
 * 运行时仍由 McpGateway/McpClient 再次校验（白名单、URL、SSRF 策略不因写入校验而放宽）。
 */
function validateMcpTransportSettings(
  toolTransport: 'http' | 'mcp',
  endpoint: string,
  config: Record<string, unknown> | undefined,
  auth: McpAuthConfig | null | undefined
): string | null {
  if (toolTransport !== 'mcp') {
    if (config?.mcpTransport !== undefined) return 'config.mcpTransport 仅支持 transport=mcp';
    if (hasStdioOnlyConfig(config)) return 'config.command/args/cwd/env 仅支持 transport=mcp 且 config.mcpTransport=stdio';
    if (auth) return 'auth 仅支持 transport=mcp 的 MCP server';
    if (!endpoint) return 'endpoint 必填';
    return validateMcpEndpoint(endpoint);
  }
  const wireRaw = config?.mcpTransport;
  const wire = wireRaw === undefined ? 'streamable-http' : wireRaw;
  if (wire !== 'streamable-http' && wire !== 'sse' && wire !== 'stdio') {
    return MCP_WIRE_TRANSPORT_MESSAGE;
  }
  if (wire === 'stdio') {
    if (typeof config?.command !== 'string' || !config.command.trim()) {
      return 'STDIO 传输需要 config.command（可执行文件路径）';
    }
    if (endpoint.toLowerCase() === 'local') return '本机文件读取已收回系统原生能力，MCP 不再接受 local 端点';
    return null;
  }
  if (hasStdioOnlyConfig(config)) return 'config.command/args/cwd/env 仅支持 config.mcpTransport=stdio';
  if (!endpoint) return 'endpoint 必填';
  return validateMcpEndpoint(endpoint);
}

/** POST /tools — 新增平台 MCP 工具 */
router.post('/tools', validateBody(createMcpToolBodySchema), async (req: Request, res: Response, next) => {
  try {
    const { id, name, type = 'http', transport = 'http', endpoint, description = '', enabled = true, userAccessible = false, allowedTools: rawAllowedTools, config: rawConfig, auth: rawAuth, apiKey } = req.body || {};
    if (!id || !String(id).trim() || !TOOL_ID_PATTERN.test(String(id))) {
      throw new BadRequestError('工具 ID 必填，仅允许字母数字与 . _ : -');
    }
    const idText = String(id).trim();
    if (idText.startsWith('mcp:')) {
      throw new BadRequestError(MCP_ID_RESERVED_PREFIX_MESSAGE);
    }
    if (!name || !String(name).trim()) {
      throw new BadRequestError('名称必填');
    }
    if (transport !== 'http' && transport !== 'mcp') {
      throw new BadRequestError('transport 只能是 http 或 mcp');
    }
    // D5-05：MCP server id 禁用冒号（<serverId>:<toolName> 用首个冒号切分）；普通 HTTP 工具 id 仍允许冒号
    if (transport === 'mcp' && idText.includes(':')) {
      throw new BadRequestError(MCP_SERVER_ID_COLON_MESSAGE);
    }
    const endpointText = endpoint === undefined || endpoint === null ? '' : String(endpoint).trim();
    const allowedTools = parseAllowedTools(rawAllowedTools);
    const runtimeConfig = parseToolRuntimeConfig(rawConfig);
    const createConfig = runtimeConfig ? applyRuntimeConfig(undefined, runtimeConfig) : undefined;
    const parsedAuth = parseMcpAuthConfig(rawAuth, undefined);
    const authForCreate = parsedAuth === null ? undefined : parsedAuth;
    const effectiveTransport: 'http' | 'mcp' = transport === 'mcp' ? 'mcp' : 'http';
    const transportError = validateMcpTransportSettings(effectiveTransport, endpointText, createConfig, authForCreate);
    if (transportError) {
      throw new BadRequestError(transportError);
    }
    const next: IMcpToolConfig = {
      id,
      name: String(name).trim(),
      description: String(description || ''),
      type: String(type),
      transport: effectiveTransport,
      endpoint: endpointText,
      ...(apiKey ? { apiKey: String(apiKey) } : {}),
      ...(authForCreate ? { auth: authForCreate } : {}),
      enabled: enabled !== false,
      ...(userAccessible ? { userAccessible: true } : {}),
      ...(allowedTools && allowedTools.length > 0 ? { allowedTools } : {}),
      ...(createConfig && Object.keys(createConfig).length > 0 ? { config: createConfig } : {}),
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
    const { name, type, transport, endpoint, description, enabled, userAccessible, allowedTools: rawAllowedTools, config: rawConfig, auth: rawAuth, apiKey } = req.body || {};
    if (transport !== undefined && transport !== 'http' && transport !== 'mcp') {
      throw new BadRequestError('transport 只能是 http 或 mcp');
    }
    const curTransport: 'http' | 'mcp' = cur.transport === 'mcp' ? 'mcp' : 'http';
    const nextTransport: 'http' | 'mcp' = transport !== undefined ? (transport === 'mcp' ? 'mcp' : 'http') : curTransport;
    // D5-05：MCP server id 禁用冒号；已是 MCP 的存量含冒号条目需改名（无法寻址）
    if (nextTransport === 'mcp' && String(cur.id).includes(':')) {
      throw new BadRequestError(MCP_SERVER_ID_COLON_MESSAGE);
    }
    const allowedTools = parseAllowedTools(rawAllowedTools);
    const runtimeConfig = parseToolRuntimeConfig(rawConfig);
    const parsedAuth = parseMcpAuthConfig(rawAuth, cur.auth);
    const providedEndpoint = endpoint !== undefined ? (endpoint === null ? '' : String(endpoint).trim()) : undefined;
    const nextEndpoint = providedEndpoint !== undefined ? providedEndpoint : (cur.endpoint || '');
    const endpointChanged = providedEndpoint !== undefined && !endpointsMatch(nextEndpoint, cur.endpoint || '');
    const hasNewApiKey = typeof apiKey === 'string' && apiKey.length > 0;
    const clearApiKey = apiKey === '' || (endpointChanged && !hasNewApiKey);
    let nextConfig: Record<string, unknown> | undefined;
    let preserveExistingConfig = false;
    const preserveExistingConfigKeys: string[] = [];
    if (runtimeConfig !== undefined) {
      const mergedConfig = applyRuntimeConfig(cur.config as Record<string, unknown> | undefined, runtimeConfig);
      // env 可能含密钥/占位模板：本次未提交 env 时保留磁盘原值，不把 loadConfig 展开后的值写回
      if (!('env' in runtimeConfig) && mergedConfig.env !== undefined) {
        delete mergedConfig.env;
        preserveExistingConfigKeys.push('env');
      }
      if (Object.keys(mergedConfig).length > 0) nextConfig = mergedConfig;
      else if (preserveExistingConfigKeys.length > 0) nextConfig = {};
    } else if (cur.config) {
      preserveExistingConfig = true;
    }
    const effectiveAuthForValidation = parsedAuth === undefined
      ? (nextTransport === 'mcp' ? cur.auth : undefined)
      : (parsedAuth ?? undefined);
    const transportError = validateMcpTransportSettings(nextTransport, nextEndpoint, nextConfig, effectiveAuthForValidation);
    if (transportError) {
      throw new BadRequestError(transportError);
    }
    const next: IMcpToolConfig = {
      ...cur,
      ...(name !== undefined ? { name: String(name).trim() } : {}),
      ...(type !== undefined ? { type: String(type) } : {}),
      ...(transport !== undefined ? { transport: nextTransport } : {}),
      ...(providedEndpoint !== undefined ? { endpoint: nextEndpoint } : {}),
      ...(description !== undefined ? { description: String(description) } : {}),
      ...(enabled !== undefined ? { enabled: enabled !== false } : {}),
      ...(userAccessible !== undefined ? { userAccessible: !!userAccessible } : {}),
      ...(hasNewApiKey ? { apiKey: String(apiKey) } : {}),
    };
    if (allowedTools !== undefined) {
      if (allowedTools.length > 0) next.allowedTools = allowedTools;
      else delete next.allowedTools;
    }
    if (nextConfig !== undefined) next.config = nextConfig;
    else delete next.config;
    if (!hasNewApiKey) {
      delete next.apiKey;
    }
    let preserveExistingAuth = false;
    let clearAuth = false;
    let preserveExistingAuthSecrets = false;
    if (nextTransport === 'http') {
      if (cur.auth) {
        delete next.auth;
        clearAuth = true;
      }
    } else if (parsedAuth === null) {
      delete next.auth;
      clearAuth = true;
    } else if (parsedAuth === undefined) {
      // 未提交 auth：不写回 loadConfig 展开后的值，交给 upsertTool 保留磁盘原值（模板/密文）
      delete next.auth;
      preserveExistingAuth = true;
    } else {
      next.auth = parsedAuth;
      preserveExistingAuthSecrets = true;
    }
    const outcome = await mcpGateway.upsertTool(next, {
      expectMode: 'update',
      preserveExistingApiKey: !hasNewApiKey && !clearApiKey,
      clearApiKey,
      preserveExistingAuth,
      clearAuth,
      preserveExistingAuthSecrets,
      preserveExistingConfig,
      preserveExistingConfigKeys,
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
