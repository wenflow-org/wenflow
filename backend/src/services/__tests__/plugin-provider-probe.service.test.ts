export {};

/**
 * 外部接入 provider 单点探测（2026-11-07 用户「每个 provider 给一个测试」）。
 *
 * 守卫三件事：
 * 1. 联网探一家 = 搜索与抓取各探一次（同一家服务的两种能力，只报搜索通过会漏掉抓取地址配错）；
 * 2. 失败不抛出、不降级：ok=false + 上游原文（弹窗直接展示，网关/额度/鉴权三类错误长得很不一样）；
 * 3. 目录里没有的 provider 一律拒绝（2026-12-06 生图下线后只剩联网）。
 */

const searchMock = jest.fn();
const searchConfigured = jest.fn();
const fetchMock = jest.fn();
const fetchConfigured = jest.fn();

jest.mock('../search/providers', () => ({
  createSearchProviders: () => ({
    tinyfish: { id: 'tinyfish', isConfigured: searchConfigured, search: searchMock },
  }),
}));
jest.mock('../fetch/providers', () => ({
  createFetchProviders: () => ({
    tinyfish: { id: 'tinyfish', isConfigured: fetchConfigured, fetch: fetchMock },
  }),
}));

import { probePluginProvider } from '../plugins/plugin-provider-probe.service';

beforeEach(() => {
  for (const fn of [searchMock, fetchMock]) fn.mockReset();
  for (const fn of [searchConfigured, fetchConfigured]) fn.mockReset();
});

describe('probePluginProvider', () => {
  it('联网：搜索与抓取都探一次，两条读数合成一句', async () => {
    searchMock.mockResolvedValue({ results: [{ url: 'https://a' }], page: 1 });
    fetchMock.mockResolvedValue({ results: [{ url: 'https://example.com' }], errors: [] });

    const res = await probePluginProvider('web', 'tinyfish');

    expect(res.ok).toBe(true);
    expect(res.detail).toContain('搜索可达，返回 1 条');
    expect(res.detail).toContain('抓取可达，返回 1 页');
    // 探测用的是最小请求：搜索只要 1 条，抓取只取 example.com 一页
    expect(searchMock.mock.calls[0][0]).toMatchObject({ maxResults: 1 });
    expect(fetchMock.mock.calls[0][0]).toMatchObject({ urls: ['https://example.com'] });
  });

  it('联网：抓取返回 0 页时整体判失败（别只看搜索通了就当这家可用）', async () => {
    searchMock.mockResolvedValue({ results: [{ url: 'https://a' }], page: 1 });
    fetchMock.mockResolvedValue({ results: [], errors: [{ url: 'https://example.com', code: 'FETCH_UPSTREAM_HTTP_ERROR', message: '403 Forbidden' }] });

    const res = await probePluginProvider('web', 'tinyfish');

    expect(res.ok).toBe(false);
    expect(res.detail).toBe('403 Forbidden');
  });

  it('失败不抛：返回 ok=false 与上游原文，调用方直接展示', async () => {
    searchMock.mockRejectedValue(new Error('401 Unauthorized'));

    const res = await probePluginProvider('web', 'tinyfish');

    expect(res.ok).toBe(false);
    expect(res.detail).toBe('401 Unauthorized');
  });

  it('目录里没有的 provider 直接拒绝（不能拿目录外的 id 探任意上游）', async () => {
    await expect(probePluginProvider('web', 'nope')).rejects.toThrow(/未知 provider/);
    // 生图已从目录下线：id 本身不再被接受，连「未知 provider」都到不了
    await expect(probePluginProvider('image' as never, 'agnes')).rejects.toThrow(/未知插件/);
  });
});
