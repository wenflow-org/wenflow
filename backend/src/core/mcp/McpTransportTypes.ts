/**
 * MCP 协议层共享类型 / 错误 / 响应解析（D5-07 阶段二：STDIO、旧版 HTTP+SSE、OAuth）。
 *
 * 单独成文件是为了避免 McpClient 与各传输实现之间的循环依赖：
 * 传输实现只依赖本文件的纯类型与 McpClientError，协议层（McpClient）再组合它们。
 */

export const DEFAULT_MCP_PROTOCOL_VERSION = '2025-06-18';
export const DEFAULT_MCP_TIMEOUT_MS = 60_000;

export class McpClientError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'McpClientError';
    this.code = code;
  }
}

/** 已实现的 MCP 传输类型（D5-07）：Streamable HTTP（默认）、旧版 HTTP+SSE、STDIO。 */
export type McpTransportKind = 'streamable-http' | 'sse' | 'stdio';

export type McpAuthType = 'bearer' | 'header' | 'none' | 'oauth';

export interface McpAuthConfig {
  type?: McpAuthType;
  /** type='header' 时的 header 名（默认 X-API-Key） */
  headerName?: string;
  // ---- OAuth（D5-07 阶段二）----
  /** OAuth token 端点；必填且经 safe-http 校验（防 SSRF） */
  tokenUrl?: string;
  clientId?: string;
  /** 客户端密钥（落盘时由网关加密；不落日志） */
  clientSecret?: string;
  /** 刷新令牌；配置后优先走 refresh_token 授权（支持轮换） */
  refreshToken?: string;
  scope?: string;
  audience?: string;
  /** 可选：预置 access token（常见于测试或离线换取）；401 时仍会用上面的凭证刷新 */
  accessToken?: string;
  /** 提前刷新窗口（秒），默认 60 */
  refreshSkewSeconds?: number;
}

export interface McpTransportRequestOptions {
  sessionId?: string;
  protocolVersion?: string;
  signal?: AbortSignal;
}

export interface McpTransportCloseOptions {
  sessionId?: string;
  protocolVersion?: string;
  signal?: AbortSignal;
}

export type McpNotificationHandler = (method: string, params?: unknown) => void;

/** 传输层收到服务端主动通知（如 notifications/tools/list_changed）时回调。 */
export interface McpAuthHeadersProvider {
  getHeaders(signal?: AbortSignal): Promise<Record<string, string>>;
  /** OAuth：401/403 时丢弃缓存 token 并重试一次；静态鉴权为 false/缺省。 */
  readonly refreshOnUnauthorized?: boolean;
  invalidate?(): void;
}

/** 一条请求的传输结果；body 保持原始文本，由 McpClient 统一解析 JSON/SSE。 */
export interface RawHttpResult {
  status: number;
  headers: Record<string, string>;
  body: string;
  contentType: string;
}

/**
 * MCP 传输抽象（D5-07）：request 发一条 JSON-RPC 消息并取回原始响应，close 做会话收尾。
 * 当前实现：Streamable HTTP（McpClient.ts）、旧版 HTTP+SSE（McpSseTransport.ts）、STDIO（McpStdioTransport.ts）。
 */
export interface McpTransport {
  readonly kind: McpTransportKind;
  request(payload: JsonRpcRequest, options?: McpTransportRequestOptions): Promise<RawHttpResult>;
  close?(options?: McpTransportCloseOptions): Promise<void>;
  /** 传输层收到服务端主动通知时回调；Streamable HTTP 在 POST 响应体内逐条扫描，SSE/STDIO 走长连接推送。 */
  setNotificationHandler?(handler: McpNotificationHandler): void;
}

export interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface McpContentBlock {
  type?: string;
  text?: string;
  [key: string]: unknown;
}

export interface McpToolCallResult {
  isError: boolean;
  content: McpContentBlock[];
  structuredContent?: unknown;
  raw: unknown;
}

export interface McpServerInfo {
  name?: string;
  version?: string;
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: number;
  method: string;
  params?: unknown;
}

export interface JsonRpcErrorPayload {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: JsonRpcErrorPayload;
}

export function readHeader(headers: Record<string, string>, name: string): string {
  const target = name.toLowerCase();
  for (const key of Object.keys(headers || {})) {
    if (key.toLowerCase() === target) return headers[key];
  }
  return '';
}

/** 解析响应体：兼容裸 JSON 与 SSE（text/event-stream）两种形态 */
export function parseMessages(body: string, contentType: string): JsonRpcMessage[] {
  const text = (body || '').trim();
  if (!text) return [];

  const looksLikeSse = /text\/event-stream/i.test(contentType)
    || text.startsWith('event:')
    || text.includes('\ndata:')
    || text.startsWith('data:');

  if (!looksLikeSse) {
    try {
      const parsed = JSON.parse(text);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      return [];
    }
  }

  // SSE：按事件边界（空行）聚合 data 行，逐条 JSON.parse
  const messages: JsonRpcMessage[] = [];
  let dataLines: string[] = [];
  const flush = () => {
    if (!dataLines.length) return;
    const payload = dataLines.join('\n').trim();
    dataLines = [];
    if (!payload) return;
    try {
      const parsed = JSON.parse(payload);
      if (Array.isArray(parsed)) messages.push(...parsed);
      else messages.push(parsed);
    } catch {
      // 忽略非 JSON 事件（如注释/心跳）
    }
  };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''));
    } else if (line.trim() === '') {
      flush();
    }
  }
  flush();
  return messages;
}

export function getErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object' || !('code' in error)) return '';
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : '';
}
