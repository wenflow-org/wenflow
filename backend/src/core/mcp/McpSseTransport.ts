/**
 * 旧版 HTTP+SSE 传输（D5-07 阶段二，MCP 2024-11-05 双通道协议）：
 *   GET  <endpoint>  → text/event-stream；服务端先发 `event: endpoint`（消息 POST 地址），
 *                      之后 JSON-RPC 响应/通知都从该 SSE 流返回；
 *   POST <messageEndpoint> → 发送 JSON-RPC 消息（202 Accepted，无响应体）。
 *
 * 安全约束：
 * - 建链与消息 POST 都走 safe-http（SSRF 白名单、DNS pinning、超时、字节上限、禁止跨源重定向）；
 * - 消息端点必须与配置端点同源，避免服务端把携带鉴权 header 的 POST 引到其它主机；
 * - SSE 解析有缓冲上限；连接断开/超时会让 pending 请求失败并允许下次调用重连。
 */

import { StringDecoder } from 'string_decoder';
import {
  safeHttpRequest,
  safeHttpStreamRequest,
  UnsafeUrlError,
  type SafeHttpResponse,
} from '../../utils/safe-http';
import {
  McpClientError,
  parseMessages,
  readHeader,
  type JsonRpcMessage,
  type JsonRpcRequest,
  type McpAuthHeadersProvider,
  type McpNotificationHandler,
  type McpTransport,
  type McpTransportCloseOptions,
  type McpTransportKind,
  type McpTransportRequestOptions,
  type RawHttpResult,
} from './McpTransportTypes';

const MAX_SSE_BUFFER_CHARS = 4 * 1024 * 1024;
const MAX_SSE_STREAM_BYTES = 8 * 1024 * 1024;
const SSE_IDLE_TIMEOUT_FLOOR_MS = 120_000;

export interface SseTransportOptions {
  endpoint: string;
  timeoutMs: number;
  privateNetworkPolicy: 'runtime' | 'public-only';
  authHeaders?: Record<string, string>;
  authProvider?: McpAuthHeadersProvider;
  /** 测试注入：默认使用 safeHttpStreamRequest / safeHttpRequest */
  streamRequestImpl?: typeof safeHttpStreamRequest;
  postImpl?: typeof safeHttpRequest;
}

interface SsePendingEntry {
  resolve: (result: RawHttpResult) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

interface SseEndpointWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

export class SseTransport implements McpTransport {
  readonly kind: McpTransportKind = 'sse';
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly privateNetworkPolicy: 'runtime' | 'public-only';
  private readonly authHeaders: Record<string, string>;
  private readonly authProvider?: McpAuthHeadersProvider;
  private readonly streamRequestImpl: typeof safeHttpStreamRequest;
  private readonly postImpl: typeof safeHttpRequest;
  private decoder = new StringDecoder('utf8');
  private sseBuffer = '';
  private sseEventName = '';
  private sseDataLines: string[] = [];
  private closed = false;
  private streamStarted = false;
  private streamAbort?: AbortController;
  private streamTask?: Promise<void>;
  private messageEndpoint?: string;
  private lastStreamError?: McpClientError;
  private pending = new Map<string, SsePendingEntry>();
  private endpointWaiters: SseEndpointWaiter[] = [];
  private notificationHandler?: McpNotificationHandler;

  constructor(options: SseTransportOptions) {
    this.endpoint = options.endpoint;
    this.timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 60_000;
    this.privateNetworkPolicy = options.privateNetworkPolicy;
    this.authHeaders = options.authHeaders || {};
    this.authProvider = options.authProvider;
    this.streamRequestImpl = options.streamRequestImpl || safeHttpStreamRequest;
    this.postImpl = options.postImpl || safeHttpRequest;
  }

  setNotificationHandler(handler: McpNotificationHandler): void {
    this.notificationHandler = handler;
  }

  async request(payload: JsonRpcRequest, options: McpTransportRequestOptions = {}): Promise<RawHttpResult> {
    const signal = options.signal;
    if (signal?.aborted) throw new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 请求已取消');
    const endpoint = await this.ensureMessageEndpoint(signal);
    if (payload.id === undefined) {
      return this.postMessage(endpoint, payload, signal);
    }
    const key = String(payload.id);
    const pending = this.registerPending(key, signal);
    let postResult: RawHttpResult;
    try {
      postResult = await this.postMessage(endpoint, payload, signal);
    } catch (error) {
      pending.cancel(error instanceof Error ? error : new Error(String(error)));
      void pending.promise.catch(() => undefined);
      throw error;
    }
    if (postResult.status < 200 || postResult.status >= 300) {
      pending.cancel(new McpClientError('MCP_TRANSPORT_ERROR', `MCP SSE 消息发送失败（HTTP ${postResult.status}）`));
      void pending.promise.catch(() => undefined);
      return postResult;
    }
    const direct = this.resolveDirectResponse(key, postResult);
    if (direct) {
      pending.cancel(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 已从 POST 响应取得结果'));
      void pending.promise.catch(() => undefined);
      return direct;
    }
    return pending.promise;
  }

  async close(_options: McpTransportCloseOptions = {}): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const error = new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 会话已关闭');
    const task = this.streamTask;
    this.resetStreamState();
    this.rejectEndpointWaiters(error);
    this.rejectAllPending(error);
    await task?.catch(() => undefined);
  }

  private async getAuthHeaders(signal?: AbortSignal): Promise<Record<string, string>> {
    if (this.authProvider) return this.authProvider.getHeaders(signal);
    return { ...this.authHeaders };
  }

  private async ensureMessageEndpoint(signal?: AbortSignal): Promise<string> {
    if (this.closed) throw new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 会话已关闭');
    if (this.messageEndpoint) return this.messageEndpoint;
    if (!this.streamStarted) {
      this.streamStarted = true;
      this.lastStreamError = undefined;
      const controller = new AbortController();
      this.streamAbort = controller;
      this.resetSseParser();
      this.streamTask = this.openStream(controller);
    }
    if (this.lastStreamError) throw this.lastStreamError;
    await this.waitForEndpoint(signal);
    if (!this.messageEndpoint) throw new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 未返回消息端点');
    return this.messageEndpoint;
  }

  private async openStream(controller: AbortController): Promise<void> {
    try {
      const authHeaders = await this.getAuthHeaders();
      await this.streamRequestImpl(this.endpoint, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
          ...authHeaders,
        },
        timeoutMs: this.timeoutMs,
        idleTimeoutMs: Math.max(this.timeoutMs, SSE_IDLE_TIMEOUT_FLOOR_MS),
        maxResponseBytes: MAX_SSE_STREAM_BYTES,
        privateNetworkPolicy: this.privateNetworkPolicy,
        signal: controller.signal,
        onHeaders: (status: number) => {
          if (status >= 200 && status < 300) return;
          const error = status === 401 || status === 403
            ? new McpClientError('MCP_UNAUTHORIZED', `MCP SSE 鉴权失败（HTTP ${status}）`)
            : new McpClientError('MCP_UPSTREAM_HTTP_ERROR', `MCP SSE 建链失败（HTTP ${status}）`);
          this.failStream(error, controller);
        },
        onChunk: (chunk: Buffer) => {
          if (this.streamAbort === controller) this.handleChunk(chunk);
        },
      });
      if (this.streamAbort === controller && !this.closed) {
        this.failStream(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 连接已关闭'), controller);
      }
    } catch (error) {
      if (this.closed || this.streamAbort !== controller) return;
      this.failStream(this.mapStreamError(error), controller);
    }
  }

  private mapStreamError(error: unknown): McpClientError {
    if (error instanceof McpClientError) return error;
    const name = error && typeof error === 'object' ? (error as { name?: string }).name || '' : '';
    const message = error instanceof Error ? error.message : String(error);
    if (name === 'UnsafeUrlError' || error instanceof UnsafeUrlError) {
      return new McpClientError('MCP_ENDPOINT_FORBIDDEN', `MCP 地址不允许访问：${message}`);
    }
    if (name === 'SafeHttpTimeoutError') {
      return new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 建链超时');
    }
    return new McpClientError('MCP_TRANSPORT_ERROR', `MCP SSE 传输失败：${message}`);
  }

  private failStream(error: McpClientError, controller?: AbortController): void {
    if (controller && this.streamAbort !== controller) return;
    this.lastStreamError = error;
    this.resetStreamState();
    this.rejectEndpointWaiters(error);
    this.rejectAllPending(error);
  }

  private resetStreamState(): void {
    const abort = this.streamAbort;
    this.streamAbort = undefined;
    this.streamStarted = false;
    this.messageEndpoint = undefined;
    this.streamTask = undefined;
    this.resetSseParser();
    abort?.abort();
  }

  private resetSseParser(): void {
    this.decoder = new StringDecoder('utf8');
    this.sseBuffer = '';
    this.sseEventName = '';
    this.sseDataLines = [];
  }

  private handleChunk(chunk: Buffer): void {
    this.sseBuffer += this.decoder.write(chunk);
    if (this.sseBuffer.length > MAX_SSE_BUFFER_CHARS) {
      this.failStream(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 响应超过大小上限'), this.streamAbort);
      return;
    }
    let newlineIndex = this.sseBuffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const line = this.sseBuffer.slice(0, newlineIndex).replace(/\r$/, '');
      this.sseBuffer = this.sseBuffer.slice(newlineIndex + 1);
      this.handleSseLine(line);
      newlineIndex = this.sseBuffer.indexOf('\n');
    }
  }

  private handleSseLine(line: string): void {
    if (line === '') {
      this.flushSseEvent();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon >= 0 ? line.slice(0, colon) : line;
    let value = colon >= 0 ? line.slice(colon + 1) : '';
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.sseEventName = value;
    else if (field === 'data') this.sseDataLines.push(value);
  }

  private flushSseEvent(): void {
    const event = this.sseEventName || 'message';
    const data = this.sseDataLines.join('\n');
    this.sseEventName = '';
    this.sseDataLines = [];
    if (!data) return;
    if (event === 'endpoint') {
      this.handleEndpointEvent(data);
      return;
    }
    this.handleMessageData(data);
  }

  private handleEndpointEvent(raw: string): void {
    try {
      const base = new URL(this.endpoint);
      const resolved = new URL(raw.trim(), base);
      if (resolved.origin !== base.origin) throw new Error('cross-origin');
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') throw new Error('protocol');
      this.messageEndpoint = resolved.toString();
      this.lastStreamError = undefined;
      const waiters = this.endpointWaiters;
      this.endpointWaiters = [];
      for (const waiter of waiters) {
        waiter.cleanup();
        waiter.resolve();
      }
    } catch {
      this.failStream(
        new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 返回的消息端点不合法（必须与配置端点同源）'),
        this.streamAbort,
      );
    }
  }

  private handleMessageData(data: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of messages) {
      if (!item || typeof item !== 'object') continue;
      const message = item as JsonRpcMessage;
      if (typeof message.method === 'string' && (message.id === undefined || message.id === null)) {
        this.notificationHandler?.(message.method, message.params);
        continue;
      }
      if (message.id === undefined || message.id === null) continue;
      const key = String(message.id);
      const entry = this.pending.get(key);
      if (!entry) continue;
      this.pending.delete(key);
      entry.resolve({
        status: 200,
        headers: {},
        body: JSON.stringify(message),
        contentType: 'application/json',
      });
    }
  }

  private waitForEndpoint(signal?: AbortSignal): Promise<void> {
    if (this.messageEndpoint) return Promise.resolve();
    if (this.lastStreamError) return Promise.reject(this.lastStreamError);
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const current: SseEndpointWaiter = {
        cleanup: () => {
          clearTimeout(timer);
          if (signal) signal.removeEventListener('abort', onAbort);
          const index = this.endpointWaiters.indexOf(current);
          if (index >= 0) this.endpointWaiters.splice(index, 1);
        },
        resolve: () => settle(() => resolve()),
        reject: (error) => settle(() => reject(error)),
      };
      const settle = (action: () => void) => {
        if (settled) return;
        settled = true;
        current.cleanup();
        action();
      };
      const onAbort = () => settle(() => reject(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 等待消息端点已取消')));
      this.endpointWaiters.push(current);
      const timer = setTimeout(() => settle(() => reject(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 等待消息端点超时'))), this.timeoutMs);
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  private registerPending(
    key: string,
    signal?: AbortSignal,
  ): { promise: Promise<RawHttpResult>; cancel: (error: Error) => void } {
    let entry: SsePendingEntry | undefined;
    const promise = new Promise<RawHttpResult>((resolve, reject) => {
      let settled = false;
      const current: SsePendingEntry = {
        cleanup: () => {
          clearTimeout(timer);
          if (signal) signal.removeEventListener('abort', onAbort);
        },
        resolve: (result) => settle(() => resolve(result)),
        reject: (error) => settle(() => reject(error)),
      };
      const settle = (action: () => void) => {
        if (settled) return;
        settled = true;
        current.cleanup();
        action();
      };
      const onAbort = () => {
        if (entry && this.pending.get(key) === entry) this.pending.delete(key);
        settle(() => reject(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 请求已取消')));
      };
      entry = current;
      this.pending.set(key, current);
      const timer = setTimeout(() => {
        if (this.pending.get(key) === current) this.pending.delete(key);
        settle(() => reject(new McpClientError('MCP_TRANSPORT_ERROR', 'MCP SSE 请求超时')));
      }, this.timeoutMs);
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    return {
      promise,
      cancel: (error: Error) => {
        if (entry && this.pending.get(key) === entry) {
          this.pending.delete(key);
          entry.reject(error);
        }
      },
    };
  }

  private resolveDirectResponse(key: string, postResult: RawHttpResult): RawHttpResult | null {
    const messages = parseMessages(postResult.body, postResult.contentType);
    const match = messages.find((message) => message
      && (message.result !== undefined || message.error !== undefined)
      && String(message.id) === key);
    if (!match) return null;
    return {
      status: postResult.status,
      headers: postResult.headers,
      body: JSON.stringify(match),
      contentType: 'application/json',
    };
  }

  private async postMessage(url: string, payload: JsonRpcRequest, signal?: AbortSignal): Promise<RawHttpResult> {
    const authHeaders = await this.getAuthHeaders(signal);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...authHeaders,
    };
    let response: SafeHttpResponse<unknown>;
    try {
      response = await this.postImpl<unknown>(url, {
        method: 'POST',
        headers,
        body: payload,
        responseType: 'text',
        timeoutMs: this.timeoutMs,
        privateNetworkPolicy: this.privateNetworkPolicy,
        signal,
      });
    } catch (error) {
      if (error instanceof McpClientError) throw error;
      if (error instanceof UnsafeUrlError) {
        throw new McpClientError('MCP_ENDPOINT_FORBIDDEN', `MCP 地址不允许访问：${error.message}`);
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new McpClientError('MCP_TRANSPORT_ERROR', `MCP SSE 消息发送失败：${message}`);
    }
    const raw = response.data;
    return {
      status: response.status,
      headers: response.headers || {},
      body: typeof raw === 'string' ? raw : JSON.stringify(raw ?? ''),
      contentType: readHeader(response.headers || {}, 'content-type'),
    };
  }

  private rejectEndpointWaiters(error: Error): void {
    const waiters = this.endpointWaiters;
    this.endpointWaiters = [];
    for (const waiter of waiters) {
      waiter.cleanup();
      waiter.reject(error);
    }
  }

  private rejectAllPending(error: Error): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) entry.reject(error);
  }
}
