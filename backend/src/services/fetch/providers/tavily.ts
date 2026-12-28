/**
 * Tavily Extract adapter。
 *
 * POST https://api.tavily.com/extract，认证 Authorization: Bearer <TAVILY_API_KEY>。
 * 也可指向 Tavily 兼容代理：抓取端点由 `TAVILY_EXTRACT_URL` 覆盖、搜索端点由 `TAVILY_API_URL` 覆盖（平台配置优先，环境变量回落）。
 * 文档：https://docs.tavily.com/documentation/api-reference/endpoint/extract
 *
 * 能力差异（相对统一 FetchRequest）：
 * - 仅支持 markdown 输出（无 html / json）→ format 为 html/json 时抛 FETCH_PROVIDER_UNSUPPORTED，service 降级。
 * - 无 CSS 选择器、无缓存 ttl、无条件请求、无单URL超时预算 → 对应参数一律抛 FETCH_PROVIDER_UNSUPPORTED，
 *   避免"传了但没生效"的静默偏差。
 * - links（页面外链抽取）无对应能力，且属附加信息不影响正文，静默忽略。
 * - imageLinks 映射为 include_images。
 * - 按 URL 失败出现在 failed_results[]，与成功项同批返回（与统一模型的部分成功语义一致）。
 */

import { safeHttpRequest } from '../../../utils/safe-http';
import { readPluginProviderField, readPluginProviderSecret } from '../../../core/plugin-provider-runtime';
import { FetchError } from '../types';
import type {
  FetchCallOptions,
  FetchContentItem,
  FetchItemError,
  FetchProvider,
  FetchProviderResult,
  FetchRequest,
} from '../types';
import { asString, isSuspiciousContent, toUpstreamError, unsupported } from './shared';

const DEFAULT_ENDPOINT = 'https://api.tavily.com/extract';
const DEFAULT_TIMEOUT_MS = 60_000;
/** 网页正文可能很大，放宽到 8MB */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const PROVIDER_LABEL = 'Tavily';

export interface TavilyFetchConfig {
  endpoint: string;
  apiKey: string;
  timeoutMs: number;
}

export function readTavilyFetchConfig(): TavilyFetchConfig {
  const timeout = Number(process.env.FETCH_TIMEOUT_MS || process.env.SEARCH_TIMEOUT_MS);
  return {
    endpoint: readPluginProviderField('web', 'tavily', 'fetchEndpoint') || DEFAULT_ENDPOINT,
    apiKey: readPluginProviderSecret('web', 'tavily'),
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? Math.floor(timeout) : DEFAULT_TIMEOUT_MS,
  };
}

/** 该 adapter 无法表达的能力，在发请求前就失败（service 会降级到下一个 provider） */
export function assertTavilyFetchSupported(request: FetchRequest): void {
  if (request.format && request.format !== 'markdown') {
    throw unsupported(PROVIDER_LABEL, `format=${request.format}（仅支持 markdown）`);
  }
  if (request.includeSelectors?.length || request.excludeSelectors?.length) {
    throw unsupported(PROVIDER_LABEL, 'CSS 选择器（includeSelectors / excludeSelectors）');
  }
  if (request.ttl !== undefined) {
    throw unsupported(PROVIDER_LABEL, '缓存 ttl');
  }
  if (request.perUrlTimeoutMs !== undefined) {
    throw unsupported(PROVIDER_LABEL, 'perUrlTimeoutMs');
  }
  if (request.ifNoneMatch || request.ifModifiedSince || request.includeValidators) {
    throw unsupported(PROVIDER_LABEL, '条件请求（ifNoneMatch / ifModifiedSince / includeValidators）');
  }
}

export function buildTavilyFetchBody(request: FetchRequest): Record<string, unknown> {
  assertTavilyFetchSupported(request);

  const body: Record<string, unknown> = {
    urls: request.urls,
    // advanced：更高成功率、返回更多内容（含表格/嵌入内容）——资料采集这类"要正文"的场景默认用它
    extract_depth: request.extractDepth ?? 'basic',
  };
  // 查询定向片段：Tavily 仅在给出 query 时才支持 chunks_per_source（1~5）
  if (request.query) {
    body.query = request.query;
    if (typeof request.chunksPerSource === 'number' && Number.isFinite(request.chunksPerSource)) {
      body.chunks_per_source = Math.min(5, Math.max(1, Math.round(request.chunksPerSource)));
    }
  }
  if (request.imageLinks) body.include_images = true;

  return body;
}

interface TavilyRawResult {
  url?: unknown;
  title?: unknown;
  raw_content?: unknown;
  images?: unknown;
}

interface TavilyRawFailed {
  url?: unknown;
  error?: unknown;
}

interface TavilyRawResponse {
  results?: unknown;
  failed_results?: unknown;
}

export function normalizeTavilyFetchResults(raw: TavilyRawResponse): FetchProviderResult {
  const list = Array.isArray(raw?.results) ? (raw.results as TavilyRawResult[]) : [];
  const results: FetchContentItem[] = [];

  for (const item of list) {
    const url = asString(item?.url);
    if (!url) continue;
    const text = asString(item?.raw_content);
    const images = Array.isArray(item?.images)
      ? item.images.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      : [];

    results.push({
      url,
      title: asString(item?.title),
      text,
      format: 'markdown',
      suspicious: isSuspiciousContent(text) || undefined,
      imageLinks: images.length > 0 ? images : undefined,
      provider: 'tavily',
    });
  }

  const failed = Array.isArray(raw?.failed_results) ? (raw.failed_results as TavilyRawFailed[]) : [];
  const errors: FetchItemError[] = [];
  for (const item of failed) {
    const url = asString(item?.url) || '';
    const code = asString(item?.error) || 'failed';
    errors.push({ url, code, message: code });
  }

  return { results, errors };
}

export class TavilyFetchProvider implements FetchProvider {
  readonly id = 'tavily' as const;
  private readonly config: TavilyFetchConfig;

  constructor(config: TavilyFetchConfig = readTavilyFetchConfig()) {
    this.config = config;
  }

  isConfigured(): boolean {
    return Boolean(this.config.apiKey);
  }

  async fetch(request: FetchRequest, options: FetchCallOptions = {}): Promise<FetchProviderResult> {
    if (!this.isConfigured()) {
      throw new FetchError('FETCH_PROVIDER_NOT_CONFIGURED', 'Tavily 抓取未配置 TAVILY_API_KEY');
    }

    const body = buildTavilyFetchBody(request);

    let response;
    try {
      response = await safeHttpRequest<TavilyRawResponse>(this.config.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body,
        timeoutMs: options.timeoutMs ?? this.config.timeoutMs,
        maxResponseBytes: MAX_RESPONSE_BYTES,
        privateNetworkPolicy: 'public-only',
        signal: options.signal,
      });
    } catch (error) {
      throw toUpstreamError(error, PROVIDER_LABEL);
    }

    if (response.status < 200 || response.status >= 300) {
      throw new FetchError(
        'FETCH_UPSTREAM_HTTP_ERROR',
        `Tavily 抓取返回 HTTP ${response.status}`,
        response.status
      );
    }

    return normalizeTavilyFetchResults(response.data);
  }
}
