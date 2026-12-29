/**
 * MCP 鉴权（D5-07）：静态 Bearer / 自定义 header / OAuth 动态取 token 与刷新。
 *
 * OAuth 安全约定：
 * - token 端点经 safeHttpRequest 访问（SSRF 白名单、超时、响应体上限、跨源重定向保护）；
 * - 只接受 access_token/expires_in/token_type/refresh_token，错误消息只带 HTTP 状态，不携带 token 或响应体；
 * - token 只保存在进程内存，不写日志、不落盘；落盘的 clientSecret/refreshToken 由 McpGateway 加密。
 */

import { safeHttpRequest, UnsafeUrlError, type SafeHttpResponse } from '../../utils/safe-http';
import {
  McpClientError,
  type McpAuthConfig,
  type McpAuthHeadersProvider,
  type McpAuthType,
} from './McpTransportTypes';

const OAUTH_TOKEN_TIMEOUT_MS = 30_000;
const DEFAULT_OAUTH_REFRESH_SKEW_SECONDS = 60;
const MAX_OAUTH_REFRESH_SKEW_SECONDS = 3600;
const AUTH_HEADER_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;

export interface McpAuthContext {
  timeoutMs: number;
  privateNetworkPolicy: 'runtime' | 'public-only';
  signal?: AbortSignal;
}

/** 校验 OAuth token 端点 URL（管理端写入与运行时构造共用同一口径）。返回错误文案或 null。 */
export function validateOAuthTokenUrl(raw: string): string | null {
  const text = String(raw || '').trim();
  if (!text) return 'OAuth 需要 auth.tokenUrl';
  try {
    const url = new URL(text);
    const isProduction = process.env.NODE_ENV === 'production';
    const allowedProtocols = isProduction ? ['https:'] : ['http:', 'https:'];
    if (!allowedProtocols.includes(url.protocol)) {
      return isProduction ? 'auth.tokenUrl 必须是 HTTPS URL（生产环境）' : 'auth.tokenUrl 必须是 http(s) URL';
    }
    if (url.username || url.password) return 'auth.tokenUrl 不允许包含用户名或密码';
    return null;
  } catch {
    return 'auth.tokenUrl 必须是合法的 http(s) URL';
  }
}

export interface NormalizedOAuthConfig {
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  refreshToken?: string;
  scope?: string;
  audience?: string;
  accessToken?: string;
  refreshSkewSeconds: number;
}

function normalizeOAuthConfig(auth: McpAuthConfig): NormalizedOAuthConfig {
  const tokenUrl = typeof auth.tokenUrl === 'string' ? auth.tokenUrl.trim() : '';
  const tokenUrlError = validateOAuthTokenUrl(tokenUrl);
  if (tokenUrlError) throw new McpClientError('MCP_TOOL_CONFIG_INVALID', tokenUrlError);
  const clientId = typeof auth.clientId === 'string' ? auth.clientId.trim() : '';
  if (!clientId) throw new McpClientError('MCP_TOOL_CONFIG_INVALID', 'MCP OAuth 需要 auth.clientId');
  const clientSecret = typeof auth.clientSecret === 'string' && auth.clientSecret ? auth.clientSecret : undefined;
  const refreshToken = typeof auth.refreshToken === 'string' && auth.refreshToken ? auth.refreshToken : undefined;
  const accessToken = typeof auth.accessToken === 'string' && auth.accessToken ? auth.accessToken : undefined;
  if (!clientSecret && !refreshToken && !accessToken) {
    throw new McpClientError('MCP_TOOL_CONFIG_INVALID', 'MCP OAuth 需要 auth.clientSecret、auth.refreshToken 或 auth.accessToken 之一');
  }
  const scope = typeof auth.scope === 'string' && auth.scope.trim() ? auth.scope.trim() : undefined;
  const audience = typeof auth.audience === 'string' && auth.audience.trim() ? auth.audience.trim() : undefined;
  let refreshSkewSeconds = DEFAULT_OAUTH_REFRESH_SKEW_SECONDS;
  if (auth.refreshSkewSeconds !== undefined) {
    const skew = Number(auth.refreshSkewSeconds);
    if (!Number.isFinite(skew) || skew < 0 || skew > MAX_OAUTH_REFRESH_SKEW_SECONDS) {
      throw new McpClientError('MCP_TOOL_CONFIG_INVALID', `auth.refreshSkewSeconds 需在 0–${MAX_OAUTH_REFRESH_SKEW_SECONDS} 之间`);
    }
    refreshSkewSeconds = Math.floor(skew);
  }
  return { tokenUrl, clientId, clientSecret, refreshToken, scope, audience, accessToken, refreshSkewSeconds };
}

interface OAuthAccessToken {
  accessToken: string;
  tokenType: string;
  expiresAt: number;
}

export class OAuthTokenProvider implements McpAuthHeadersProvider {
  private token?: OAuthAccessToken;
  private refreshToken?: string;
  private inflight?: Promise<OAuthAccessToken>;
  private readonly config: NormalizedOAuthConfig;
  private readonly context: McpAuthContext;
  private readonly skewMs: number;

  constructor(config: NormalizedOAuthConfig, context: McpAuthContext) {
    this.config = config;
    this.context = context;
    this.refreshToken = config.refreshToken;
    this.skewMs = config.refreshSkewSeconds * 1000;
    if (config.accessToken) {
      // 预置 token 无过期信息：先用到 401，再由刷新凭证换取新 token
      this.token = { accessToken: config.accessToken, tokenType: 'Bearer', expiresAt: Number.POSITIVE_INFINITY };
    }
  }

  get refreshOnUnauthorized(): boolean {
    return Boolean(this.config.clientSecret || this.refreshToken);
  }

  invalidate(): void {
    if (!this.refreshOnUnauthorized) return;
    this.token = undefined;
  }

  async getHeaders(signal?: AbortSignal): Promise<Record<string, string>> {
    const token = await this.getToken(signal);
    return { Authorization: `${token.tokenType} ${token.accessToken}` };
  }

  private async getToken(signal?: AbortSignal): Promise<OAuthAccessToken> {
    if (this.token && Date.now() < this.token.expiresAt - this.skewMs) return this.token;
    if (!this.inflight) {
      const task = this.fetchToken(signal);
      this.inflight = task;
      void task.then(
        () => { if (this.inflight === task) this.inflight = undefined; },
        () => { if (this.inflight === task) this.inflight = undefined; },
      );
    }
    const pending = this.inflight;
    if (!pending) throw new McpClientError('MCP_UNAUTHORIZED', 'MCP OAuth 取 token 失败');
    return pending;
  }

  private async fetchToken(signal?: AbortSignal): Promise<OAuthAccessToken> {
    const refreshToken = this.refreshToken;
    if (!refreshToken && !this.config.clientSecret) {
      throw new McpClientError('MCP_UNAUTHORIZED', 'MCP OAuth 缺少可用的刷新凭证');
    }
    const params = new URLSearchParams();
    params.set('grant_type', refreshToken ? 'refresh_token' : 'client_credentials');
    params.set('client_id', this.config.clientId);
    if (this.config.clientSecret) params.set('client_secret', this.config.clientSecret);
    if (refreshToken) params.set('refresh_token', refreshToken);
    if (this.config.scope) params.set('scope', this.config.scope);
    if (this.config.audience) params.set('audience', this.config.audience);

    let response: SafeHttpResponse<string>;
    try {
      response = await safeHttpRequest<string>(this.config.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: params.toString(),
        responseType: 'text',
        timeoutMs: Math.min(this.context.timeoutMs, OAUTH_TOKEN_TIMEOUT_MS),
        privateNetworkPolicy: this.context.privateNetworkPolicy,
        signal: signal ?? this.context.signal,
      });
    } catch (error) {
      if (error instanceof UnsafeUrlError) {
        throw new McpClientError('MCP_ENDPOINT_FORBIDDEN', 'MCP OAuth token 地址不允许访问');
      }
      if (error instanceof McpClientError) throw error;
      throw new McpClientError('MCP_UNAUTHORIZED', 'MCP OAuth 取 token 失败：网络错误');
    }
    if (response.status === 401 || response.status === 403) {
      throw new McpClientError('MCP_UNAUTHORIZED', `MCP OAuth token 端点鉴权失败（HTTP ${response.status}）`);
    }
    if (response.status < 200 || response.status >= 300) {
      throw new McpClientError('MCP_UNAUTHORIZED', `MCP OAuth 取 token 失败（HTTP ${response.status}）`);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(String(response.data ?? ''));
    } catch {
      throw new McpClientError('MCP_UNAUTHORIZED', 'MCP OAuth token 响应无效');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new McpClientError('MCP_UNAUTHORIZED', 'MCP OAuth token 响应无效');
    }
    const record = payload as Record<string, unknown>;
    const accessToken = typeof record.access_token === 'string' ? record.access_token.trim() : '';
    if (!accessToken) throw new McpClientError('MCP_UNAUTHORIZED', 'MCP OAuth token 响应缺少 access_token');
    const tokenTypeRaw = typeof record.token_type === 'string' ? record.token_type.trim() : '';
    const tokenType = /^[A-Za-z]+$/.test(tokenTypeRaw) ? tokenTypeRaw : 'Bearer';
    const expiresInRaw = Number(record.expires_in);
    const expiresIn = Number.isFinite(expiresInRaw) && expiresInRaw > 0 ? expiresInRaw : 3600;
    if (typeof record.refresh_token === 'string' && record.refresh_token.trim()) {
      this.refreshToken = record.refresh_token.trim();
    }
    const token: OAuthAccessToken = { accessToken, tokenType, expiresAt: Date.now() + expiresIn * 1000 };
    this.token = token;
    return token;
  }
}

class StaticAuthHeadersProvider implements McpAuthHeadersProvider {
  private readonly headers: Record<string, string>;

  constructor(headers: Record<string, string>) {
    this.headers = headers;
  }

  async getHeaders(): Promise<Record<string, string>> {
    return { ...this.headers };
  }
}

export function resolveAuthHeaderName(headerName?: string): string {
  const resolved = (headerName || 'X-API-Key').trim();
  if (!AUTH_HEADER_NAME_PATTERN.test(resolved)) {
    throw new McpClientError('MCP_AUTH_HEADER_INVALID', `MCP 自定义鉴权 header 名无效：${resolved}`);
  }
  return resolved;
}

export function createAuthProvider(
  auth: McpAuthConfig | undefined,
  apiKey: string | undefined,
  context: McpAuthContext,
): McpAuthHeadersProvider {
  const type: McpAuthType = auth?.type || 'bearer';
  if (type === 'none') return new StaticAuthHeadersProvider({});
  if (type === 'bearer') {
    return new StaticAuthHeadersProvider(apiKey ? { Authorization: `Bearer ${apiKey}` } : {});
  }
  if (type === 'header') {
    const headerName = resolveAuthHeaderName(auth?.headerName);
    return new StaticAuthHeadersProvider(apiKey ? { [headerName]: apiKey } : {});
  }
  if (type === 'oauth') {
    if (!auth) throw new McpClientError('MCP_TOOL_CONFIG_INVALID', 'MCP OAuth 配置缺失');
    return new OAuthTokenProvider(normalizeOAuthConfig(auth), context);
  }
  throw new McpClientError('MCP_TOOL_CONFIG_INVALID', `不支持的 MCP 鉴权类型：${String(type)}`);
}
