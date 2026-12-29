/**
 * McpClient —— MCP 协议客户端（JSON-RPC 2.0 + initialize/tools/list/tools/call）。
 *
 * 传输（D5-07）：
 * - streamable-http（默认）：POST 一条 JSON-RPC 消息，响应体兼容 application/json 与 text/event-stream；
 * - sse：旧版 HTTP+SSE 双通道（GET 事件流 + POST 消息端点），见 McpSseTransport.ts；
 * - stdio：换行分隔 JSON-RPC 子进程，见 McpStdioTransport.ts；
 * - 自定义传输可通过 transportImpl 注入。
 *
 * 鉴权（D5-07）：bearer（默认）/ header / none / oauth（动态取 token、过期前刷新、401 时刷新重试一次）。
 *
 * 服务端通知：SSE/STDIO 长连接收到 notifications/* 立即回调 onNotification；Streamable HTTP 会扫描
 * POST 响应体（含 SSE 多事件）内的通知。Streamable HTTP 规范允许另开 GET SSE 流接收带外通知，
 * 本实现不建立该长连接（仅在请求/响应内处理通知），因此带外 tools/list_changed 需等下次请求或 TTL 过期。
 *
 * 依赖：safeHttpRequest / safeHttpStreamRequest（SSRF 白名单、超时、字节上限、可信域跳过）。
 */

import { safeHttpRequest, UnsafeUrlError } from '../../utils/safe-http';
import { createAuthProvider } from './McpAuth';
import { SseTransport } from './McpSseTransport';
import { StdioTransport } from './McpStdioTransport';
import {
  DEFAULT_MCP_PROTOCOL_VERSION,
  DEFAULT_MCP_TIMEOUT_MS,
  McpClientError,
  getErrorCode,
  parseMessages,
  readHeader,
  type JsonRpcMessage,
  type JsonRpcRequest,
  type McpAuthConfig,
  type McpAuthHeadersProvider,
  type McpNotificationHandler,
  type McpServerInfo,
  type McpToolCallResult,
  type McpToolDescriptor,
  type McpTransport,
  type McpTransportCloseOptions,
  type McpTransportKind,
  type McpTransportRequestOptions,
  type RawHttpResult,
} from './McpTransportTypes';

export {
  DEFAULT_MCP_PROTOCOL_VERSION,
  DEFAULT_MCP_TIMEOUT_MS,
  McpClientError,
  type JsonRpcRequest,
  type McpAuthConfig,
  type McpAuthHeadersProvider,
  type McpAuthType,
  type McpContentBlock,
  type McpNotificationHandler,
  type McpServerInfo,
  type McpToolCallResult,
  type McpToolDescriptor,
  type McpTransport,
  type McpTransportCloseOptions,
  type McpTransportKind,
  type McpTransportRequestOptions,
  type RawHttpResult,
} from './McpTransportTypes';
export { SseTransport, type SseTransportOptions } from './McpSseTransport';
export { StdioTransport, parseStdioAllowedCommands, MCP_STDIO_ALLOWED_COMMANDS_ENV, type StdioTransportOptions } from './McpStdioTransport';
export { validateOAuthTokenUrl, resolveAuthHeaderName } from './McpAuth';

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function toServerInfo(value: unknown): McpServerInfo | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  return { name: asOptionalString(record.name), version: asOptionalString(record.version) };
}

export interface McpClientOptions {
  /** MCP server 端点（streamable-http / sse）；stdio 传输不使用 endpoint，可省略 */
  endpoint?: string;
  /** Bearer 令牌 / 自定义 header 值 / 静态凭证来源 */
  apiKey?: string;
  /** 鉴权方式（D5-07）：bearer（默认）/ header / none / oauth */
  auth?: McpAuthConfig;
  /** 传输类型（D5-07）：默认 streamable-http */
  transport?: McpTransportKind;
  /** 测试/扩展注入：覆盖默认的传输实现 */
  transportImpl?: McpTransport;
  /** STDIO：可执行文件路径（必须在 MCP_STDIO_ALLOWED_COMMANDS 白名单内） */
  command?: string;
  /** STDIO：参数数组（shell:false 原样传递，不经过 shell） */
  args?: string[];
  /** STDIO：工作目录 */
  cwd?: string;
  /** STDIO：追加给子进程的环境变量（不继承平台其余 env） */
  env?: Record<string, string>;
  clientName?: string;
  clientVersion?: string;
  protocolVersion?: string;
  timeoutMs?: number;
  privateNetworkPolicy?: 'runtime' | 'public-only';
  signal?: AbortSignal;
  /** 服务端主动通知（如 notifications/tools/list_changed）回调 */
  onNotification?: McpNotificationHandler;
}

export interface StreamableHttpTransportOptions {
  endpoint: string;
  timeoutMs: number;
  privateNetworkPolicy: 'runtime' | 'public-only';
  authHeaders?: Record<string, string>;
  authProvider?: McpAuthHeadersProvider;
}

/**
 * Streamable HTTP 传输（D5-07 抽出的第一个 McpTransport 实现）：
 * POST 一条 JSON-RPC 消息，响应体兼容 application/json 与 text/event-stream；
 * close 发 DELETE 收尾（best-effort，由 McpClient.close 吞掉异常）。
 */
export class StreamableHttpTransport implements McpTransport {
  readonly kind: McpTransportKind = 'streamable-http';
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly privateNetworkPolicy: 'runtime' | 'public-only';
  private readonly authHeaders: Record<string, string>;
  private readonly authProvider?: McpAuthHeadersProvider;

  constructor(options: StreamableHttpTransportOptions) {
    this.endpoint = options.endpoint;
    this.timeoutMs = options.timeoutMs;
    this.privateNetworkPolicy = options.privateNetworkPolicy;
    this.authHeaders = options.authHeaders || {};
    this.authProvider = options.authProvider;
  }

  private async getAuthHeaders(signal?: AbortSignal): Promise<Record<string, string>> {
    if (this.authProvider) return this.authProvider.getHeaders(signal);
    return { ...this.authHeaders };
  }

  async request(payload: JsonRpcRequest, options: McpTransportRequestOptions = {}): Promise<RawHttpResult> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': options.protocolVersion || DEFAULT_MCP_PROTOCOL_VERSION,
      ...(await this.getAuthHeaders(options.signal)),
    };
    if (options.sessionId) headers['mcp-session-id'] = options.sessionId;

    const response = await safeHttpRequest<unknown>(this.endpoint, {
      method: 'POST',
      headers,
      body: payload,
      responseType: 'text',
      timeoutMs: this.timeoutMs,
      privateNetworkPolicy: this.privateNetworkPolicy,
      signal: options.signal,
    });

    const raw = response.data;
    return {
      status: response.status,
      headers: response.headers || {},
      body: typeof raw === 'string' ? raw : JSON.stringify(raw ?? ''),
      contentType: readHeader(response.headers || {}, 'content-type'),
    };
  }

  async close(options: McpTransportCloseOptions = {}): Promise<void> {
    if (!options.sessionId) return;
    const headers: Record<string, string> = {
      'MCP-Protocol-Version': options.protocolVersion || DEFAULT_MCP_PROTOCOL_VERSION,
      'mcp-session-id': options.sessionId,
      ...(await this.getAuthHeaders(options.signal)),
    };
    await safeHttpRequest<unknown>(this.endpoint, {
      method: 'DELETE',
      headers,
      responseType: 'text',
      timeoutMs: Math.min(this.timeoutMs, 10_000),
      privateNetworkPolicy: this.privateNetworkPolicy,
      signal: options.signal,
    });
  }
}

export class McpClient {
  private readonly transportKind: McpTransportKind;
  private readonly transport: McpTransport;
  private readonly authProvider: McpAuthHeadersProvider;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly protocolVersion: string;
  private readonly signal?: AbortSignal;
  private readonly onNotification?: McpNotificationHandler;

  private sessionId?: string;
  private nextId = 1;
  private serverInfo?: McpServerInfo;
  private negotiatedProtocolVersion?: string;
  private toolsListChangedCount = 0;

  constructor(options: McpClientOptions) {
    if (!options || typeof options !== 'object') {
      throw new McpClientError('MCP_TOOL_CONFIG_INVALID', 'MCP client 配置不能为空');
    }
    const transportKind = options.transport || 'streamable-http';
    if (transportKind !== 'streamable-http' && transportKind !== 'sse' && transportKind !== 'stdio' && !options.transportImpl) {
      throw new McpClientError(
        'MCP_TRANSPORT_UNSUPPORTED',
        `MCP 传输类型 ${String(transportKind)} 不受支持（支持 streamable-http、sse、stdio）`,
      );
    }
    const endpoint = typeof options.endpoint === 'string' ? options.endpoint.trim() : '';
    if (transportKind !== 'stdio' && !options.transportImpl && !endpoint) {
      throw new McpClientError('MCP_ENDPOINT_REQUIRED', 'MCP endpoint 不能为空');
    }
    const apiKey = options.apiKey?.trim() || undefined;
    this.clientName = options.clientName || 'wenflow';
    this.clientVersion = options.clientVersion || '1.0.0';
    this.protocolVersion = options.protocolVersion || DEFAULT_MCP_PROTOCOL_VERSION;
    const timeoutMs = options.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
    const privateNetworkPolicy = options.privateNetworkPolicy || 'runtime';
    this.signal = options.signal;
    this.onNotification = options.onNotification;
    this.authProvider = createAuthProvider(
      transportKind === 'stdio' ? { type: 'none' } : options.auth,
      apiKey,
      { timeoutMs, privateNetworkPolicy, signal: options.signal },
    );
    if (options.transportImpl) {
      this.transport = options.transportImpl;
    } else if (transportKind === 'sse') {
      this.transport = new SseTransport({
        endpoint,
        timeoutMs,
        privateNetworkPolicy,
        authProvider: this.authProvider,
      });
    } else if (transportKind === 'stdio') {
      this.transport = new StdioTransport({
        command: options.command || '',
        args: options.args,
        cwd: options.cwd,
        env: options.env,
        timeoutMs,
      });
    } else {
      this.transport = new StreamableHttpTransport({
        endpoint,
        timeoutMs,
        privateNetworkPolicy,
        authProvider: this.authProvider,
      });
    }
    this.transportKind = transportKind;
    this.transport.setNotificationHandler?.((method, params) => this.emitNotification(method, params));
  }

  get transportType(): McpTransportKind {
    return this.transportKind;
  }

  get session(): string | undefined {
    return this.sessionId;
  }

  get server(): McpServerInfo | undefined {
    return this.serverInfo;
  }

  get protocol(): string | undefined {
    return this.negotiatedProtocolVersion;
  }

  /** 服务端通知 notifications/tools/list_changed 的累计次数（供网关判断列表缓存是否失效） */
  get toolsListChangedVersion(): number {
    return this.toolsListChangedCount;
  }

  /** initialize 握手 + 发送 initialized 通知。之后才可 listTools / callTool。 */
  async initialize(options: { signal?: AbortSignal } = {}): Promise<{ protocolVersion?: string; serverInfo?: McpServerInfo }> {
    const response = await this.post({
      jsonrpc: '2.0',
      id: this.nextId++,
      method: 'initialize',
      params: {
        protocolVersion: this.protocolVersion,
        capabilities: {},
        clientInfo: { name: this.clientName, version: this.clientVersion },
      },
    }, options.signal);
    const result = this.expectResult(response);
    const session = readHeader(response.headers, 'mcp-session-id');
    if (session) this.sessionId = session;
    this.negotiatedProtocolVersion = asOptionalString(result.protocolVersion) || this.protocolVersion;
    this.serverInfo = toServerInfo(result.serverInfo);

    // 握手完成后必须发 initialized 通知（无 id、无响应）
    await this.notify('notifications/initialized', undefined, options.signal);
    return { protocolVersion: this.negotiatedProtocolVersion, serverInfo: this.serverInfo };
  }

  async listTools(options: { signal?: AbortSignal } = {}): Promise<McpToolDescriptor[]> {
    const tools: McpToolDescriptor[] = [];
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    const MAX_PAGES = 20;

    for (let page = 0; page < MAX_PAGES; page++) {
      const response = await this.post({
        jsonrpc: '2.0',
        id: this.nextId++,
        method: 'tools/list',
        params: cursor ? { cursor } : {},
      }, options.signal);
      const result = this.expectResult(response);
      if (Array.isArray(result.tools)) {
        tools.push(...(result.tools as McpToolDescriptor[]));
      }
      const nextCursor = asOptionalString(result.nextCursor);
      if (!nextCursor || seenCursors.has(nextCursor)) break;
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
    return tools;
  }

  /** Best-effort session teardown（HTTP DELETE / 关闭 SSE 流 / 结束 STDIO 子进程）。 */
  async close(): Promise<void> {
    const session = this.sessionId;
    this.sessionId = undefined;
    if (!this.transport.close) return;
    try {
      await this.transport.close({
        sessionId: session,
        protocolVersion: this.negotiatedProtocolVersion || this.protocolVersion,
        signal: this.signal,
      });
    } catch {
      // Many stateless/SSE MCP servers return 405 or close early; teardown is best-effort.
    }
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
    options: { signal?: AbortSignal } = {}
  ): Promise<McpToolCallResult> {
    if (!name || !name.trim()) {
      throw new McpClientError('MCP_TOOL_NAME_REQUIRED', 'MCP 工具名不能为空');
    }
    const response = await this.post({
      jsonrpc: '2.0',
      id: this.nextId++,
      method: 'tools/call',
      params: { name, arguments: args },
    }, options.signal);
    const result = this.expectResult(response);
    const content = result.content;
    return {
      isError: result.isError === true,
      content: Array.isArray(content) ? (content as McpToolCallResult['content']) : [],
      structuredContent: result.structuredContent,
      raw: result,
    };
  }

  private async notify(method: string, params?: unknown, signal?: AbortSignal): Promise<void> {
    try {
      await this.post({ jsonrpc: '2.0', method, params }, signal);
    } catch (error) {
      // 通知失败不阻断后续调用（部分 server 对通知返回空体/不同状态码）；但传输/鉴权失败必须上报
      const code = getErrorCode(error);
      if (code === 'MCP_TRANSPORT_ERROR' || code === 'MCP_UNAUTHORIZED' || code === 'MCP_ENDPOINT_FORBIDDEN') throw error;
    }
  }

  private async post(payload: JsonRpcRequest, signal?: AbortSignal): Promise<RawHttpResult> {
    const effectiveSignal = signal ?? this.signal;
    let attempt = 0;
    for (;;) {
      try {
        const response = await this.transport.request(payload, {
          sessionId: this.sessionId,
          protocolVersion: this.negotiatedProtocolVersion || this.protocolVersion,
          signal: effectiveSignal,
        });
        if ((response.status === 401 || response.status === 403)
          && attempt === 0
          && this.authProvider.refreshOnUnauthorized) {
          this.authProvider.invalidate?.();
          attempt += 1;
          continue;
        }
        return response;
      } catch (error) {
        if (attempt === 0 && this.authProvider.refreshOnUnauthorized && getErrorCode(error) === 'MCP_UNAUTHORIZED') {
          this.authProvider.invalidate?.();
          attempt += 1;
          continue;
        }
        if (error instanceof McpClientError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        const name = (error as { name?: string })?.name || '';
        if (name === 'UnsafeUrlError' || error instanceof UnsafeUrlError) {
          throw new McpClientError('MCP_ENDPOINT_FORBIDDEN', `MCP 地址不允许访问：${message}`);
        }
        throw new McpClientError('MCP_TRANSPORT_ERROR', `MCP 传输失败：${message}`);
      }
    }
  }

  private expectResult(response: RawHttpResult): Record<string, unknown> {
    if (response.status === 401 || response.status === 403) {
      throw new McpClientError('MCP_UNAUTHORIZED', `MCP 鉴权失败（HTTP ${response.status}）`);
    }
    if (response.status < 200 || response.status >= 300) {
      throw new McpClientError('MCP_UPSTREAM_HTTP_ERROR', `MCP 上游返回 HTTP ${response.status}`);
    }

    const messages = parseMessages(response.body, response.contentType);
    if (!messages.length) {
      throw new McpClientError('MCP_EMPTY_RESPONSE', 'MCP 服务端返回空响应或无法解析');
    }
    // 服务端可能在响应体（尤其 SSE 多事件）中夹带 notifications/tools/list_changed 等通知
    this.handleMessages(messages);
    // 取带 result/error 的响应（通知无 id，可能夹杂）
    const message = messages.find((m) => m && (m.result !== undefined || m.error !== undefined)) || messages[messages.length - 1];
    if (message?.error) {
      throw new McpClientError(
        'MCP_JSONRPC_ERROR',
        `MCP 错误 ${message.error.code}: ${message.error.message}`
      );
    }
    const result = message?.result;
    return result && typeof result === 'object' && !Array.isArray(result)
      ? (result as Record<string, unknown>)
      : {};
  }

  private handleMessages(messages: JsonRpcMessage[]): void {
    for (const message of messages) {
      if (!message || typeof message.method !== 'string') continue;
      if (message.id !== undefined && message.id !== null) continue;
      this.emitNotification(message.method, message.params);
    }
  }

  private emitNotification(method: string, params?: unknown): void {
    if (method === 'notifications/tools/list_changed') {
      this.toolsListChangedCount += 1;
    }
    try {
      this.onNotification?.(method, params);
    } catch {
      // 通知回调失败不应影响主流程
    }
  }
}
