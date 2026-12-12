jest.mock('../../../services/fetch', () => ({ fetchWeb: jest.fn() }));

import { fetchWeb } from '../../../services/fetch';
import { FetchError } from '../../../services/fetch/types';
import type { FetchResponse } from '../../../services/fetch/types';
import { executeWebFetch, webFetchDefinition } from '../index';

const fetchWebMock = fetchWeb as jest.Mock;

function providerResponse(overrides: Partial<FetchResponse> = {}): FetchResponse {
  return {
    results: [
      {
        url: 'https://example.com',
        title: 'T',
        text: '正文',
        provider: 'tinyfish',
      },
    ],
    errors: [],
    provider: 'tinyfish',
    attempts: ['tinyfish'],
    latencyMs: 42,
    ...overrides,
  };
}

describe('web-fetch skill', () => {
  beforeEach(() => {
    fetchWebMock.mockReset();
  });

  it('定义满足户口簿约定（handler-only / retrieval）', () => {
    expect(webFetchDefinition.name).toBe('web-fetch');
    expect(webFetchDefinition.category).toBe('retrieval');
    expect(webFetchDefinition.status).toBe('working');
    expect(webFetchDefinition.inputSchema.properties.urls.required).toBe(true);
  });

  it('urls 为空时直接失败，不触达 fetchWeb', async () => {
    const result = await executeWebFetch({ urls: ['   '] });

    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('WEB_FETCH_URLS_REQUIRED');
    expect(fetchWebMock).not.toHaveBeenCalled();
  });

  it('全部是内网/本机地址 → 直接拒绝，不把探测请求交给抓取 provider', async () => {
    const result = await executeWebFetch({
      urls: ['http://127.0.0.1:3001/api', 'http://169.254.169.254/latest/meta-data', 'http://[::ffff:127.0.0.1]/admin'],
    });

    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('WEB_FETCH_UNSAFE_URL');
    expect(fetchWebMock).not.toHaveBeenCalled();
  });

  it('公私混排 → 只抓公网地址，内网地址作为逐条错误返回', async () => {
    fetchWebMock.mockResolvedValue(providerResponse());

    const result = await executeWebFetch({
      urls: ['https://example.com/a', 'http://192.168.1.10/admin'],
    });

    expect(result.success).toBe(true);
    expect(fetchWebMock).toHaveBeenCalledWith(
      expect.objectContaining({ urls: ['https://example.com/a'] }),
      expect.anything()
    );
    expect(result.output?.errors).toEqual([
      expect.objectContaining({ url: 'http://192.168.1.10/admin', code: 'unsafe_url' }),
    ]);
  });

  it('成功时透传统一结果结构（含 errors）', async () => {
    fetchWebMock.mockResolvedValue(providerResponse());

    const result = await executeWebFetch({ urls: ['https://example.com'], format: 'markdown' });

    expect(result.success).toBe(true);
    expect(result.output).toMatchObject({
      provider: 'tinyfish',
      attempts: ['tinyfish'],
    });
    expect(result.output?.results).toHaveLength(1);
    expect(result.output?.errors).toEqual([]);
    expect(fetchWebMock).toHaveBeenCalledWith(
      expect.objectContaining({ urls: ['https://example.com'], format: 'markdown' }),
      expect.anything()
    );
  });

  it('把 FetchError 映射为可读的 skill 错误码', async () => {
    fetchWebMock.mockRejectedValue(new FetchError('FETCH_PROVIDER_NOT_CONFIGURED', 'no key'));

    const result = await executeWebFetch({ urls: ['https://a.com'] });

    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('FETCH_PROVIDER_NOT_CONFIGURED');
    expect(result.error?.message).toContain('FETCH_API_KEY');
  });

  it('未知异常回落为 WEB_FETCH_EXECUTION_FAILED', async () => {
    fetchWebMock.mockRejectedValue(new Error('boom'));

    const result = await executeWebFetch({ urls: ['https://a.com'] });

    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('WEB_FETCH_EXECUTION_FAILED');
  });
});
