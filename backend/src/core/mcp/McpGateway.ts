/**
 * McpGateway - MCP (Model Context Protocol) 网关
 * 统一管理 AI 服务连接和工具调用
 */

import * as fs from 'fs';
import * as path from 'path';
import { decryptSecret, encryptSecret } from '../../utils/secret-crypto';
import { safeHttpRequest, UnsafeUrlError } from '../../utils/safe-http';
import { McpClient, type McpAuthConfig, type McpToolDescriptor, type McpTransportKind } from './McpClient';
import { isMcpToolAllowed } from './mcp-tool-allowlist';
import { parseMcpToolRef, isPrefixedMcpToolRef } from './mcp-tool-ref';

export { parseMcpToolRef, isPrefixedMcpToolRef, MCP_TOOL_REF_PREFIX } from './mcp-tool-ref';

const MCP_SECRET_CONTEXT = 'system.mcp_config.apiKey';
const ENV_TEMPLATE_PATTERN = /^\$\{[\s\S]*\}$/;
/** 真 MCP server 工具列表的缓存 TTL（可用 tool.config.toolsTtlMs 覆盖） */
const DEFAULT_MCP_TOOLS_TTL_MS = 5 * 60_000;
/** 真 MCP server 会话复用 TTL（可用 tool.config.sessionTtlMs 覆盖） */
const DEFAULT_MCP_SESSION_TTL_MS = 5 * 60_000;
/** 会话缓存条目上限（防长期运行无限增长；超限按最久未用淘汰） */
const MCP_SESSION_MAX_ENTRIES = 32;

function encryptStoredApiKey(value: string | undefined): string | undefined {
  if (!value) return value;
  // 环境变量模板（${VAR}）保持原样，仅对真实明文密钥加密
  if (ENV_TEMPLATE_PATTERN.test(value)) return value;
  return encryptSecret(value, MCP_SECRET_CONTEXT) ?? value;
}

function decryptStoredApiKey(value: string | undefined): string | undefined {
  // decryptSecret 对明文幂等（非 wfsec: 前缀原样返回）
  return value ? (decryptSecret(value, MCP_SECRET_CONTEXT) ?? value) : value;
}

function getErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object' || !('code' in error)) return '';
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : '';
}

/**
 * 外挂服务/供应商连接（LLM provider）。
 *
 * 注意：这里只是「连接与状态」的登记，**仅供管理端展示与健康检查，不参与运行时模型路由**——
 * 运行时模型路由的真实来源是 system 库 platform_api_configs。
 * 历史上该字段名为 servers（与 MCP server 混淆），已更名为 providers。
 */
export interface IMcpProviderConfig {
  id: string;
  name: string;
  type: 'openai' | 'anthropic' | 'openai-compatible';
  endpoint: string;
  /** 落盘的 mcp.json 里可以没有 apiKey（密钥另行保管）；调用方按「缺省」处理，不要当作必有值 */
  apiKey?: string;
  models: string[];
  defaultModel: string;
  priority: number;
  enabled: boolean;
  config: {
    temperature?: number;
    maxTokens?: number;
    timeout?: number;
  };
}

/** 旧字段名：历史配置用 `servers` 表示「外挂服务/供应商」，加载时迁移为 providers */
const LEGACY_PROVIDERS_KEY = 'servers';

export interface IMcpToolConfig {
  id: string;
  name: string;
  description: string;
  type: string;
  /**
   * 连接方式：
   * - 'http'（默认，缺省即此值）：通用 HTTP 端点，调用时把 params 原样 POST 过去；
   * - 'mcp'：该条目代表「一个真 MCP server」，endpoint 是 server 地址，
   *        其工具在运行时经 tools/list 发现并按 `<id>:<toolName>` 寻址调用。
   *        线上传输由 config.mcpTransport 选择：streamable-http（默认）/ sse（旧版 HTTP+SSE）/ stdio。
   */
  transport?: 'http' | 'mcp';
  endpoint: string;
  apiKey?: string;
  config?: {
    timeout?: number;
    toolsTtlMs?: number;
    /** 会话复用 TTL（毫秒）；缺省 5 分钟 */
    sessionTtlMs?: number;
    /** 自定义鉴权 header 名（D5-07，等价于 auth.type='header'）；缺省 Bearer */
    authHeader?: string;
    /** MCP 线上传输（D5-07）：streamable-http（默认）/ sse（旧版 HTTP+SSE 双通道）/ stdio */
    mcpTransport?: 'streamable-http' | 'sse' | 'stdio';
    /** STDIO：可执行文件路径（必须在 MCP_STDIO_ALLOWED_COMMANDS 白名单内） */
    command?: string;
    /** STDIO：参数数组（shell:false 原样传递） */
    args?: string[];
    /** STDIO：工作目录 */
    cwd?: string;
    /** STDIO：追加环境变量（不继承平台其余 env） */
    env?: Record<string, string>;
    [key: string]: unknown;
  };
  enabled: boolean;
  userAccessible?: boolean;
  /**
   * 鉴权方式（D5-07）：缺省 bearer（Authorization: Bearer <apiKey>）；
   * type='header' 时使用 headerName（默认 X-API-Key）；
   * type='oauth' 时按 tokenUrl/clientId/clientSecret/refreshToken 动态取 token 与刷新。
   */
  auth?: McpAuthConfig;
  /**
   * 工具级白名单（仅 transport='mcp' 有意义）：普通用户经 `<id>:<toolName>` 调用时，
   * 只有在此列表内的工具名才放行；未配置/空数组 = 不放行任何工具（fail-closed）。
   * 管理员等特权调用方不受此限制。
   */
  allowedTools?: string[];
}

function isMcpTransport(tool: IMcpToolConfig | undefined): boolean {
  return tool?.transport === 'mcp';
}

const MCP_AUTH_SECRET_FIELDS = ['clientSecret', 'refreshToken', 'accessToken'] as const;

/** 落盘前加密 auth 内的 OAuth 密钥（${VAR} 模板保持原样；密文幂等） */
function encryptStoredAuth(auth: McpAuthConfig | undefined): McpAuthConfig | undefined {
  if (!auth || typeof auth !== 'object') return auth;
  const next: McpAuthConfig = { ...auth };
  for (const field of MCP_AUTH_SECRET_FIELDS) {
    const value = next[field];
    if (typeof value === 'string' && value) next[field] = encryptStoredApiKey(value);
  }
  return next;
}

function decryptStoredAuth(auth: McpAuthConfig | undefined): McpAuthConfig | undefined {
  if (!auth || typeof auth !== 'object') return undefined;
  const next: McpAuthConfig = { ...auth };
  for (const field of MCP_AUTH_SECRET_FIELDS) {
    const value = next[field];
    if (typeof value === 'string' && value) next[field] = decryptStoredApiKey(value);
  }
  return next;
}

export interface IMcpConfig {
  version: string;
  description: string;
  /** 外挂服务/供应商连接（展示 + 健康检查；不参与运行时模型路由） */
  providers: IMcpProviderConfig[];
  tools: IMcpToolConfig[];
  routing: {
    strategy: string;
    fallback: boolean;
    healthCheck?: {
      enabled: boolean;
      interval: number;
    };
  };
}

interface IMcpToolsCacheEntry {
  tools: McpToolDescriptor[];
  fetchedAt: number;
}

interface IMcpSessionEntry {
  client: McpClient;
  /** 会话指纹（endpoint/凭据/鉴权/超时）；不一致时丢弃重建，避免用户侧与平台侧同 id 串用 */
  fingerprint: string;
  createdAt: number;
  lastUsedAt: number;
}

export class McpGateway {
  private config: IMcpConfig;
  private providerStatus: Map<string, boolean> = new Map();
  private healthCheckTimer?: NodeJS.Timeout;
  private configPath: string;
  /** 真 MCP server 的 tools/list 结果缓存（key = serverId） */
  private mcpToolsCache: Map<string, IMcpToolsCacheEntry> = new Map();
  /** 真 MCP server 的会话复用缓存（key = serverId；D5-07） */
  private mcpSessions: Map<string, IMcpSessionEntry> = new Map();
  private writeChain: Promise<void> = Promise.resolve();

  constructor(configPath?: string) {
    this.configPath = configPath || path.join(__dirname, '../../../config/mcp.json');
    this.config = this.loadConfig(this.configPath);
    this.initHealthCheck();
  }

  /** 当前配置（管理台只读展示/编辑用） */
  getConfig(): IMcpConfig {
    return this.config;
  }

  /**
   * 更新配置并原子写回 mcp.json（保留 $schema/routing 等字段，只替换 providers/tools；
   * apiKey 落盘前加密，环境变量模板 ${VAR} 保持原样）
   */
  async updateConfig(next: Partial<Pick<IMcpConfig, 'providers' | 'tools'>>): Promise<void> {
    const raw = fs.readFileSync(this.configPath, 'utf-8').replace(/^\uFEFF/, '');
    // 读原始 JSON（不能用 loadConfig：它会做环境变量替换，写回会把 ${VAR} 模板固化为实际值）
    const onDisk = JSON.parse(raw) as IMcpConfig & Record<string, unknown>;
    // 旧字段名归一到 providers，并清除旧键（避免写回后两者同存）
    if (onDisk.providers === undefined && Array.isArray(onDisk[LEGACY_PROVIDERS_KEY])) {
      onDisk.providers = onDisk[LEGACY_PROVIDERS_KEY] as IMcpProviderConfig[];
    }
    delete onDisk[LEGACY_PROVIDERS_KEY];
    if (!Array.isArray(onDisk.providers)) {
      onDisk.providers = [];
    }

    if (next.providers !== undefined && !Array.isArray(next.providers)) {
      throw new Error('providers 必须是数组');
    }
    if (next.tools !== undefined && !Array.isArray(next.tools)) {
      throw new Error('tools 必须是数组');
    }
    const merged: IMcpConfig = {
      ...onDisk,
      ...(next.providers !== undefined
        ? { providers: next.providers.map(provider => ({ ...provider, apiKey: encryptStoredApiKey(provider.apiKey) })) }
        : {}),
      ...(next.tools !== undefined
        ? { tools: next.tools.map(tool => (
            {
              ...tool,
              ...(tool.apiKey !== undefined ? { apiKey: encryptStoredApiKey(tool.apiKey) } : {}),
              ...(tool.auth !== undefined ? { auth: encryptStoredAuth(tool.auth) } : {}),
            }
          )) }
        : {}),
    };
    const tmpPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.configPath);
    this.config = this.loadConfig(this.configPath);
    this.providerStatus.clear();
    this.mcpToolsCache.clear();
    this.closeAllMcpSessions();
  }

  private runSerializedWrite<T>(fn: () => Promise<T> | T): Promise<T> {
    const task = this.writeChain.then(() => fn(), () => fn());
    this.writeChain = task.then(() => undefined, () => undefined);
    return task;
  }

  private readRawOnDisk(): IMcpConfig & Record<string, unknown> {
    const raw = fs.readFileSync(this.configPath, 'utf-8').replace(/^\uFEFF/, '');
    const onDisk = JSON.parse(raw) as IMcpConfig & Record<string, unknown>;
    if (onDisk.providers === undefined && Array.isArray(onDisk[LEGACY_PROVIDERS_KEY])) {
      onDisk.providers = onDisk[LEGACY_PROVIDERS_KEY] as IMcpProviderConfig[];
    }
    delete onDisk[LEGACY_PROVIDERS_KEY];
    if (!Array.isArray(onDisk.providers)) onDisk.providers = [];
    if (!Array.isArray(onDisk.tools)) onDisk.tools = [];
    return onDisk;
  }

  private writeRawOnDisk(onDisk: IMcpConfig & Record<string, unknown>): void {
    const tmpPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(onDisk, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.configPath);
    this.config = this.loadConfig(this.configPath);
    this.providerStatus.clear();
    this.mcpToolsCache.clear();
    this.closeAllMcpSessions();
  }

  /**
   * 新增或更新单个工具（读原始文件，保留其他条目与 providers[] 上的 ${ENV_VAR} 模板）。
   * 序列化写入，避免并发编辑覆盖 .tmp 或丢失更新。
   */
  async upsertTool(
    tool: IMcpToolConfig,
    opts: {
      preserveExistingApiKey?: boolean;
      clearApiKey?: boolean;
      /** 更新时未提交 auth：保留磁盘原值（含 ${ENV} 模板/密文） */
      preserveExistingAuth?: boolean;
      /** 显式清除 auth */
      clearAuth?: boolean;
      /** 更新时 auth 内未提交的 OAuth 密钥：从磁盘原值保留（含 ${ENV} 模板/密文） */
      preserveExistingAuthSecrets?: boolean;
      /** 更新时未提交 config：保留磁盘原值（避免把 loadConfig 展开后的 ${ENV} 值写回） */
      preserveExistingConfig?: boolean;
      /** 更新时未提交的 config 子键：从磁盘原值保留（如 env） */
      preserveExistingConfigKeys?: string[];
      expectMode?: 'create' | 'update';
    } = {}
  ): Promise<{ before: IMcpToolConfig | null; after: IMcpToolConfig }> {
    return this.runSerializedWrite(() => {
      const onDisk = this.readRawOnDisk();
      const idx = onDisk.tools.findIndex((t) => t.id === tool.id);
      if (opts.expectMode === 'create' && idx >= 0) {
        throw Object.assign(new Error(`工具 ${tool.id} 已存在`), { code: 'MCP_TOOL_EXISTS' });
      }
      if (opts.expectMode === 'update' && idx < 0) {
        throw Object.assign(new Error('工具不存在'), { code: 'MCP_TOOL_NOT_FOUND' });
      }
      const before = idx >= 0 ? { ...onDisk.tools[idx] } : null;
      const next: IMcpToolConfig = { ...tool };
      if (opts.clearApiKey) {
        delete next.apiKey;
      } else if (opts.preserveExistingApiKey && before?.apiKey !== undefined) {
        next.apiKey = before.apiKey;
      } else if (next.apiKey !== undefined) {
        next.apiKey = encryptStoredApiKey(next.apiKey);
      } else {
        delete next.apiKey;
      }
      if (opts.clearAuth) {
        delete next.auth;
      } else if (next.auth && typeof next.auth === 'object') {
        const mergedAuth: McpAuthConfig = { ...next.auth };
        if (opts.preserveExistingAuthSecrets
          && before?.auth && typeof before.auth === 'object'
          && before.auth.type === 'oauth' && mergedAuth.type === 'oauth') {
          for (const field of MCP_AUTH_SECRET_FIELDS) {
            const incoming = mergedAuth[field];
            if (incoming === '') {
              delete mergedAuth[field];
            } else if (incoming === undefined && typeof before.auth[field] === 'string' && before.auth[field]) {
              mergedAuth[field] = before.auth[field];
            }
          }
        }
        for (const field of MCP_AUTH_SECRET_FIELDS) {
          if (mergedAuth[field] === '') delete mergedAuth[field];
        }
        next.auth = encryptStoredAuth(mergedAuth);
      } else if (opts.preserveExistingAuth && before?.auth) {
        next.auth = encryptStoredAuth(before.auth);
      }
      if (next.config === undefined && opts.preserveExistingConfig && before?.config) {
        next.config = { ...before.config };
      } else if (next.config && before?.config && opts.preserveExistingConfigKeys?.length) {
        const mergedConfig: Record<string, unknown> = { ...(next.config as Record<string, unknown>) };
        const beforeConfig = before.config as Record<string, unknown>;
        for (const key of opts.preserveExistingConfigKeys) {
          if (mergedConfig[key] === undefined && beforeConfig[key] !== undefined) {
            mergedConfig[key] = beforeConfig[key];
          }
        }
        if (Object.keys(mergedConfig).length > 0) {
          next.config = mergedConfig as IMcpToolConfig['config'];
        } else {
          delete next.config;
        }
      }
      if (idx >= 0) {
        onDisk.tools[idx] = next;
      } else {
        onDisk.tools.push(next);
      }
      this.writeRawOnDisk(onDisk);
      return { before, after: next };
    });
  }

  /** 删除单个工具（读原始文件，保留其余条目与 providers[] 的 ${ENV_VAR} 模板）。 */
  async deleteTool(id: string): Promise<IMcpToolConfig> {
    return this.runSerializedWrite(() => {
      const onDisk = this.readRawOnDisk();
      const idx = onDisk.tools.findIndex((t) => t.id === id);
      if (idx < 0) {
        throw Object.assign(new Error('工具不存在'), { code: 'MCP_TOOL_NOT_FOUND' });
      }
      const [removed] = onDisk.tools.splice(idx, 1);
      this.writeRawOnDisk(onDisk);
      return removed;
    });
  }

  /**
   * 加载 MCP 配置
   */
  private loadConfig(configPath?: string): IMcpConfig {
    const defaultPath = path.join(__dirname, '../../../config/mcp.json');
    const filePath = configPath || defaultPath;

    if (!fs.existsSync(filePath)) {
      throw new Error(`MCP 配置文件不存在: ${filePath}`);
    }

    const content = fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
    const config = JSON.parse(content) as IMcpConfig & Record<string, unknown>;

    // 旧字段名迁移：历史配置用 servers 表示「外挂服务/供应商」，加载时归一到 providers
    const legacyProviders = config[LEGACY_PROVIDERS_KEY];
    if (config.providers === undefined && Array.isArray(legacyProviders)) {
      config.providers = legacyProviders as IMcpProviderConfig[];
    }
    delete config[LEGACY_PROVIDERS_KEY];
    if (!Array.isArray(config.providers)) {
      config.providers = [];
    }

    // 环境变量替换
    this.replaceEnvVars(config);

    return config;
  }

  /**
   * 替换环境变量
   */
  private replaceEnvVars(obj: Record<string, unknown>): void {
    for (const key in obj) {
      const value = obj[key];
      if (typeof value === 'string') {
        obj[key] = value.replace(/\$\{([^}]+)\}/g, (match, varName) => {
          const [name, defaultValue] = varName.split(':-');
          return process.env[name] || defaultValue || match;
        });
      } else if (typeof value === 'object' && value !== null) {
        this.replaceEnvVars(value as Record<string, unknown>);
      }
    }
  }

  /**
   * 获取指定 ID 的启用工具
   */
  getTool(toolId: string): IMcpToolConfig | undefined {
    const normalizedId = toolId.trim().toLowerCase();
    return this.config.tools.find(tool => tool.id.trim().toLowerCase() === normalizedId && tool.enabled);
  }

  /**
   * 调用工具。
   *
   * 寻址优先级：
   * 1. `tools[]` 中 id 精确匹配（含已下线的本机进程条目——调用会显式报错）；
   * 2. `<serverId>:<toolName>`，且 serverId 命中一个 transport='mcp' 的条目时，走真 MCP 调用。
   */
  async callTool(toolId: string, params: unknown, options: { signal?: AbortSignal } = {}): Promise<unknown> {
    const rawId = String(toolId ?? '').trim();
    // 显式 `mcp:` 前缀：始终按 MCP 引用解析，即使存在同名扁平工具 id 也不会被遮蔽（D5-05）
    if (isPrefixedMcpToolRef(rawId)) {
      const prefixedRef = this.resolveMcpToolRef(rawId);
      if (prefixedRef) {
        return this.callConfiguredTool(prefixedRef.server, params, {
          mcpToolName: prefixedRef.toolName,
          signal: options.signal,
        });
      }
      // 前缀存在但不是合法 MCP 引用（如历史扁平 id 恰以 mcp: 开头）→ 回退精确 id 匹配
    }

    const tool = this.getTool(rawId);
    if (tool) {
      return this.callConfiguredTool(tool, params, { signal: options.signal });
    }

    const ref = this.resolveMcpToolRef(rawId);
    if (ref) {
      return this.callConfiguredTool(ref.server, params, {
        mcpToolName: ref.toolName,
        signal: options.signal,
      });
    }

    throw new Error(`工具 ${toolId} 不存在或未启用`);
  }

  /**
   * 解析 `<serverId>:<toolName>`（含 `mcp:` 前缀写法）：仅当 serverId 命中一个启用的
   * transport='mcp' 条目时才成立，因此不会误伤 id 中恰好含 ":" 的普通 HTTP 工具（精确匹配分支）。
   */
  private resolveMcpToolRef(toolId: string): { server: IMcpToolConfig; toolName: string } | null {
    const parsed = parseMcpToolRef(toolId.trim());
    if (!parsed) return null;
    const server = this.getTool(parsed.serverId);
    if (!server || !isMcpTransport(server)) return null;
    return { server, toolName: parsed.toolName };
  }

  async callConfiguredTool(
    tool: IMcpToolConfig,
    params: unknown,
    options: {
      privateNetworkPolicy?: 'runtime' | 'public-only';
      signal?: AbortSignal;
      /** transport='mcp' 时必填：服务端工具名 */
      mcpToolName?: string;
      /** 非特权调用方：要求 toolName 命中 server.allowedTools（未配置则 fail-closed） */
      enforceToolAllowlist?: boolean;
      /** 是否复用 MCP 会话（D5-07）；默认 true，false 时每次新建并在调用后 close */
      reuseSession?: boolean;
    } = {}
  ): Promise<unknown> {
    if (!tool.enabled) {
      throw Object.assign(new Error(`工具 ${tool.id} 不存在或未启用`), {
        code: 'MCP_TOOL_DISABLED'
      });
    }

    if (isMcpTransport(tool)) {
      return this.callMcpServerTool(tool, options.mcpToolName, params, options);
    }

    if (typeof tool.endpoint === 'string' && tool.endpoint.trim().toLowerCase() === 'local') {
      this.rejectLocalTool(tool);
    }

    if (!tool.endpoint) {
      throw Object.assign(new Error(`工具 ${tool.id} 未配置 endpoint`), {
        code: 'MCP_TOOL_CONFIG_INVALID'
      });
    }

    try {
      // 远程工具调用（apiKey 落盘为密文，调用时解密；明文/用户级已解密值幂等直通）
      const response = await safeHttpRequest<unknown>(tool.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(tool.apiKey && { 'Authorization': `Bearer ${decryptStoredApiKey(tool.apiKey)}` }),
        },
        body: params,
        timeoutMs: tool.config?.timeout,
        privateNetworkPolicy: options.privateNetworkPolicy ?? 'runtime',
        signal: options.signal,
      });

      if (response.status < 200 || response.status >= 300) {
        const timeout = response.status === 408 || response.status === 504;
        throw Object.assign(new Error(timeout ? 'MCP 上游工具响应超时' : 'MCP 上游工具返回错误'), {
          code: timeout ? 'MCP_UPSTREAM_TIMEOUT' : 'MCP_UPSTREAM_HTTP_ERROR'
        });
      }

      return response.data;
    } catch (error: unknown) {
      const code = getErrorCode(error);
      if (code.startsWith('MCP_')) throw error;
      if (error instanceof UnsafeUrlError) {
        throw Object.assign(new Error('MCP 工具地址不允许访问'), {
          code: 'MCP_TOOL_ENDPOINT_FORBIDDEN'
        });
      }
      if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') {
        throw Object.assign(new Error('MCP 上游工具响应超时'), {
          code: 'MCP_UPSTREAM_TIMEOUT'
        });
      }
      throw Object.assign(new Error('MCP 上游工具暂时不可用'), {
        code: 'MCP_UPSTREAM_UNAVAILABLE'
      });
    }
  }

  /* ================= 真 MCP server（transport='mcp'） ================= */

  /** 解析 MCP server 的线上传输（D5-07）：config.mcpTransport 缺省 streamable-http */
  private resolveMcpTransportKind(server: IMcpToolConfig): McpTransportKind {
    const raw: unknown = server.config?.mcpTransport;
    if (raw === undefined || raw === null || raw === '') return 'streamable-http';
    if (raw === 'streamable-http' || raw === 'sse' || raw === 'stdio') return raw;
    throw Object.assign(new Error(`MCP server ${server.id} 的 config.mcpTransport 无效：${String(raw)}`), {
      code: 'MCP_TOOL_CONFIG_INVALID'
    });
  }

  /** getStatus 等只读展示用：配置非法时不抛错 */
  private safeResolveMcpTransportKind(server: IMcpToolConfig): McpTransportKind | undefined {
    try {
      return this.resolveMcpTransportKind(server);
    } catch {
      return undefined;
    }
  }

  /** 取一个启用的 MCP server 条目；非 MCP/不存在/未启用都抛带 code 的错误 */
  private requireMcpServer(serverId: string): IMcpToolConfig {
    const server = this.getTool(serverId);
    if (!server) {
      throw Object.assign(new Error(`MCP server ${serverId} 不存在或未启用`), {
        code: 'MCP_SERVER_NOT_FOUND'
      });
    }
    if (!isMcpTransport(server)) {
      throw Object.assign(new Error(`${serverId} 不是 MCP server（transport != 'mcp'）`), {
        code: 'MCP_SERVER_TRANSPORT_MISMATCH'
      });
    }
    const wireTransport = this.resolveMcpTransportKind(server);
    if (wireTransport === 'stdio') {
      if (typeof server.config?.command !== 'string' || !server.config.command.trim()) {
        throw Object.assign(new Error(`MCP server ${serverId} 未配置 STDIO 命令（config.command）`), {
          code: 'MCP_TOOL_CONFIG_INVALID'
        });
      }
    } else if (!server.endpoint || !server.endpoint.trim()) {
      throw Object.assign(new Error(`MCP server ${serverId} 未配置 endpoint`), {
        code: 'MCP_TOOL_CONFIG_INVALID'
      });
    }
    return server;
  }

  private createMcpClient(
    server: IMcpToolConfig,
    options: { privateNetworkPolicy?: 'runtime' | 'public-only'; signal?: AbortSignal } = {}
  ): McpClient {
    const wireTransport = this.resolveMcpTransportKind(server);
    const config = server.config || {};
    return new McpClient({
      endpoint: server.endpoint || '',
      apiKey: decryptStoredApiKey(server.apiKey),
      auth: this.resolveMcpAuth(server),
      transport: wireTransport,
      command: config.command,
      args: config.args,
      cwd: config.cwd,
      env: config.env,
      clientName: 'wenflow',
      clientVersion: '1.0.0',
      timeoutMs: config.timeout,
      privateNetworkPolicy: options.privateNetworkPolicy,
      signal: options.signal,
      // D5-07：服务端通知 tools/list_changed 时立即失效工具缓存（下次发现/调用重新拉取）
      onNotification: (method) => {
        if (method === 'notifications/tools/list_changed') {
          this.mcpToolsCache.delete(server.id);
        }
      },
    });
  }

  /** 解析 server 鉴权配置（D5-07）：auth 字段优先；其次 config.authHeader；缺省 Bearer */
  private resolveMcpAuth(server: IMcpToolConfig): McpAuthConfig | undefined {
    const auth = server.auth;
    if (auth && typeof auth === 'object' && typeof auth.type === 'string') {
      return decryptStoredAuth(auth);
    }
    const authHeader = typeof server.config?.authHeader === 'string' ? server.config.authHeader.trim() : '';
    if (authHeader) return { type: 'header', headerName: authHeader };
    return undefined;
  }

  private mcpSessionFingerprint(server: IMcpToolConfig): string {
    return JSON.stringify({
      endpoint: server.endpoint || '',
      transport: this.resolveMcpTransportKind(server),
      apiKey: decryptStoredApiKey(server.apiKey) || '',
      timeout: Number(server.config?.timeout) || 0,
      auth: this.resolveMcpAuth(server) || null,
      authHeader: typeof server.config?.authHeader === 'string' ? server.config.authHeader : '',
      command: server.config?.command || '',
      args: server.config?.args || [],
      cwd: server.config?.cwd || '',
      env: server.config?.env || null,
    });
  }

  private mcpSessionTtlMs(server: IMcpToolConfig): number {
    const configured = Number(server.config?.sessionTtlMs);
    return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_MCP_SESSION_TTL_MS;
  }

  /**
   * 取（必要时新建并 initialize）某 server 的会话（D5-07）：
   * 命中未过期且指纹一致的缓存 → 复用；否则关闭旧会话并重建。
   * 调用失败时由调用方 dropMcpSession，下次调用自动重建。
   */
  private async acquireMcpSession(
    server: IMcpToolConfig,
    options: { privateNetworkPolicy?: 'runtime' | 'public-only'; signal?: AbortSignal } = {}
  ): Promise<{ client: McpClient; reused: boolean }> {
    const key = server.id;
    const fingerprint = this.mcpSessionFingerprint(server);
    const now = Date.now();
    const existing = this.mcpSessions.get(key);
    if (existing) {
      if (existing.fingerprint === fingerprint && now - existing.lastUsedAt < this.mcpSessionTtlMs(server)) {
        existing.lastUsedAt = now;
        return { client: existing.client, reused: true };
      }
      this.dropMcpSession(key, existing.client);
    }

    const client = this.createMcpClient(server, { privateNetworkPolicy: options.privateNetworkPolicy });
    try {
      await client.initialize({ signal: options.signal });
    } catch (error) {
      await client.close();
      throw error;
    }
    if (this.mcpSessions.size >= MCP_SESSION_MAX_ENTRIES) {
      let oldestKey: string | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [sessionKey, entry] of this.mcpSessions) {
        if (entry.lastUsedAt < oldestAt) {
          oldestAt = entry.lastUsedAt;
          oldestKey = sessionKey;
        }
      }
      if (oldestKey) this.dropMcpSession(oldestKey);
    }
    this.mcpSessions.set(key, { client, fingerprint, createdAt: now, lastUsedAt: now });
    return { client, reused: false };
  }

  /** 丢弃并 best-effort 关闭某会话（失败重建 / TTL 过期 / 配置变更） */
  private dropMcpSession(serverId: string, client?: McpClient): void {
    const entry = this.mcpSessions.get(serverId);
    if (entry && (!client || entry.client === client)) {
      this.mcpSessions.delete(serverId);
      void entry.client.close().catch(() => undefined);
      return;
    }
    if (client) {
      void client.close().catch(() => undefined);
    }
  }

  private closeAllMcpSessions(): void {
    const entries = [...this.mcpSessions.values()];
    this.mcpSessions.clear();
    for (const entry of entries) {
      void entry.client.close().catch(() => undefined);
    }
  }

  /** 只读：取某 MCP server 已缓存的 tools/list 结果（不触发网络发现；D5-08 可用工具清单投影） */
  getCachedMcpServerTools(serverId: string): McpToolDescriptor[] {
    return this.mcpToolsCache.get(serverId)?.tools || [];
  }

  /** 列出某个 MCP server 的工具（带 TTL 缓存；refresh=true 强制重取） */
  async listMcpServerTools(
    serverId: string,
    options: { refresh?: boolean; privateNetworkPolicy?: 'runtime' | 'public-only'; signal?: AbortSignal } = {}
  ): Promise<McpToolDescriptor[]> {
    const server = this.requireMcpServer(serverId);
    const ttl = Number(server.config?.toolsTtlMs) > 0
      ? Number(server.config?.toolsTtlMs)
      : DEFAULT_MCP_TOOLS_TTL_MS;
    const cached = this.mcpToolsCache.get(server.id);
    if (!options.refresh && cached && Date.now() - cached.fetchedAt < ttl) {
      return cached.tools;
    }

    let client: McpClient | null = null;
    try {
      const session = await this.acquireMcpSession(server, options);
      client = session.client;
      // D5-07：若 tools/list 期间收到 notifications/tools/list_changed，最多重取一次，
      // 避免把已过期的工具清单写回缓存；仍持续变化时本次不写缓存（下次调用再发现）。
      let tools: McpToolDescriptor[] = [];
      let cacheable = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        const versionBefore = client.toolsListChangedVersion;
        tools = await client.listTools({ signal: options.signal });
        if (client.toolsListChangedVersion === versionBefore) {
          cacheable = true;
          break;
        }
      }
      if (cacheable) {
        this.mcpToolsCache.set(server.id, { tools, fetchedAt: Date.now() });
      } else {
        this.mcpToolsCache.delete(server.id);
      }
      return tools;
    } catch (error: unknown) {
      if (client) this.dropMcpSession(server.id, client);
      if (getErrorCode(error).startsWith('MCP_')) throw error;
      throw Object.assign(new Error(`MCP server ${serverId} 工具发现失败`), {
        code: 'MCP_UPSTREAM_UNAVAILABLE'
      });
    }
  }

  /** MCP 调用错误映射（D5-04：MCP_UNAUTHORIZED 原样透传，保留 502 鉴权失败语义） */
  private mapMcpCallError(error: unknown): unknown {
    const code = getErrorCode(error);
    if (code === 'MCP_ENDPOINT_FORBIDDEN') {
      return Object.assign(new Error('MCP 工具地址不允许访问'), {
        code: 'MCP_TOOL_ENDPOINT_FORBIDDEN'
      });
    }
    if (code.startsWith('MCP_')) return error;
    return Object.assign(new Error('MCP 上游工具暂时不可用'), {
      code: 'MCP_UPSTREAM_UNAVAILABLE'
    });
  }

  /** 调用 MCP server 上的某个工具 */
  private async callMcpServerTool(
    server: IMcpToolConfig,
    toolName: string | undefined,
    params: unknown,
    options: {
      privateNetworkPolicy?: 'runtime' | 'public-only';
      signal?: AbortSignal;
      enforceToolAllowlist?: boolean;
      /** 是否复用会话（D5-07）；默认 true */
      reuseSession?: boolean;
    } = {}
  ): Promise<unknown> {
    if (!toolName || !toolName.trim()) {
      throw Object.assign(
        new Error(`调用 MCP server ${server.id} 需指定工具名，形如 ${server.id}:<toolName>`),
        { code: 'MCP_TOOL_NAME_REQUIRED' }
      );
    }
    if (!server.enabled) {
      throw Object.assign(new Error(`MCP server ${server.id} 未启用`), {
        code: 'MCP_TOOL_DISABLED'
      });
    }
    if (!isMcpTransport(server)) {
      throw Object.assign(new Error(`${server.id} 不是 MCP server（transport != 'mcp'）`), {
        code: 'MCP_SERVER_TRANSPORT_MISMATCH'
      });
    }
    const wireTransport = this.resolveMcpTransportKind(server);
    if (wireTransport !== 'stdio') {
      if (typeof server.endpoint === 'string' && server.endpoint.trim().toLowerCase() === 'local') {
        this.rejectLocalTool(server);
      }
      if (!server.endpoint || !server.endpoint.trim()) {
        throw Object.assign(new Error(`MCP server ${server.id} 未配置 endpoint`), {
          code: 'MCP_TOOL_CONFIG_INVALID'
        });
      }
    }
    // 工具级授权（D5-01）：非特权调用方只能调用 allowedTools 中显式列出的工具；
    // 未配置白名单时 fail-closed，绝不把整个 server 的工具集暴露给学习者。
    if (options.enforceToolAllowlist && !isMcpToolAllowed(server, toolName)) {
      throw Object.assign(
        new Error(`MCP server ${server.id} 未向普通调用方开放工具 ${toolName}`),
        { code: 'MCP_TOOL_NOT_FOUND' }
      );
    }

    const args = params && typeof params === 'object' && !Array.isArray(params)
      ? (params as Record<string, unknown>)
      : {};

    const reuseSession = options.reuseSession !== false;
    const invoke = (client: McpClient) => client.callTool(toolName.trim(), args, { signal: options.signal });
    let result;
    if (reuseSession) {
      let client: McpClient | null = null;
      try {
        const session = await this.acquireMcpSession(server, options);
        client = session.client;
        result = await invoke(client);
      } catch (error: unknown) {
        if (client) this.dropMcpSession(server.id, client);
        throw this.mapMcpCallError(error);
      }
    } else {
      // 一次性调用（测试/显式 opt-out）：每次新建 client、initialize、调用后 close
      let client: McpClient | null = null;
      try {
        client = this.createMcpClient(server, options);
        await client.initialize({ signal: options.signal });
        result = await invoke(client);
      } catch (error: unknown) {
        throw this.mapMcpCallError(error);
      } finally {
        await client?.close();
      }
    }

    if (result.isError) {
      throw Object.assign(new Error(`MCP 工具 ${toolName} 返回错误`), {
        code: 'MCP_UPSTREAM_TOOL_ERROR'
      });
    }

    // 忠实返回 MCP 结果：content[]（可能含 text JSON）+ 可选 structuredContent
    return {
      content: result.content,
      ...(result.structuredContent !== undefined
        ? { structuredContent: result.structuredContent }
        : {}),
    };
  }

  /**
   * 本机进程工具通道已于 2026-12-06 关闭：文件解析是系统原生能力
   * （services/materials/document-parser 走资料上传链路），不再经 MCP 伪装成本机工具。
   * 存量配置留在 mcp.json 时不执行，显式报错让调用方按各自失败策略继续。
   */
  private rejectLocalTool(tool: IMcpToolConfig): never {
    throw Object.assign(
      new Error(`MCP 工具 ${tool.id} 为本机进程工具：该通道已下线，文件解析请走系统资料上传`),
      { code: 'MCP_LOCAL_TOOL_RETIRED' },
    );
  }

  /**
   * 健康检查：低频轮询 + 失败退避；策略拒绝（https-only / 私网策略）不误伤服务器状态
   */
  private healthCheckBackoffUntil: Map<string, number> = new Map();

  private healthCheckBackoffMs(interval: number): number {
    return Math.max(interval, 60_000) * 3;
  }

  private async runHealthCheck(provider: IMcpProviderConfig, interval: number): Promise<void> {
    const backoffUntil = this.healthCheckBackoffUntil.get(provider.id) || 0;
    if (Date.now() < backoffUntil) return;

    try {
      const response = await safeHttpRequest(`${provider.endpoint}/models`, {
        headers: { 'Authorization': `Bearer ${decryptStoredApiKey(provider.apiKey)}` },
        timeoutMs: provider.config.timeout,
      });
      const healthy = response.status >= 200 && response.status < 300;
      this.providerStatus.set(provider.id, healthy);
      if (healthy) {
        this.healthCheckBackoffUntil.delete(provider.id);
      } else {
        this.healthCheckBackoffUntil.set(provider.id, Date.now() + this.healthCheckBackoffMs(interval));
      }
    } catch (error) {
      const backoffUntil = Date.now() + this.healthCheckBackoffMs(interval);
      if (error instanceof UnsafeUrlError) {
        // 策略拒绝（如生产环境 https-only 拦截 http 端点）非真实故障：保留原状态，仅退避，避免误伤
        this.healthCheckBackoffUntil.set(provider.id, backoffUntil);
        return;
      }
      this.providerStatus.set(provider.id, false);
      this.healthCheckBackoffUntil.set(provider.id, backoffUntil);
    }
  }

  private initHealthCheck(): void {
    if (!this.config.routing.healthCheck?.enabled) return;

    const interval = this.config.routing.healthCheck.interval;

    this.healthCheckTimer = setInterval(() => {
      for (const provider of this.config.providers) {
        if (!provider.enabled) continue;
        void this.runHealthCheck(provider, interval);
      }
    }, interval);
    this.healthCheckTimer.unref?.();
  }

  /**
   * 获取网关状态
   */
  getStatus() {
    return {
      providers: this.config.providers.map(p => ({
        id: p.id,
        name: p.name,
        enabled: p.enabled,
        healthy: this.providerStatus.get(p.id) ?? true,
      })),
      tools: this.config.tools.map(t => ({
        id: t.id,
        name: t.name,
        transport: t.transport || 'http',
        enabled: t.enabled,
        // 真 MCP server：已发现并缓存的工具名（未发现时为空数组）
        ...(isMcpTransport(t)
          ? {
              discoveredTools: (this.mcpToolsCache.get(t.id)?.tools || []).map(tool => tool.name),
              ...(this.safeResolveMcpTransportKind(t)
                ? { mcpTransport: this.safeResolveMcpTransportKind(t) }
                : {}),
            }
          : {}),
      })),
    };
  }

  /**
   * 销毁网关
   */
  destroy(): void {
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
    }
    this.healthCheckTimer = undefined;
    this.closeAllMcpSessions();
  }
}

// 导出单例
export const mcpGateway = new McpGateway();
