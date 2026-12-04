/**
 * 内置卡库显式加载（2026-12-04 用户拍板：不再预制，以加载 / 导入为主）。
 *
 * 钉三条：
 * 1. 探测：可用时给出张数；文件缺失 / 解析失败时给出明确原因（空态据此退回「导入卡」）；
 * 2. 加载走 importCards 的同一路径，且 update=false —— 幂等补缺，不覆盖运营改过的卡；
 * 3. 文件缺失不抛错，而是返回 parseError 让路由转成「没有可加载的卡库」这一明确结果。
 */
import fs from 'node:fs';
import { getBundledCardLibraryInfo, loadBundledCardLibrary } from '../card-library-load.service';
import { importCards } from '../card-import.service';

jest.mock('../card-import.service', () => ({ importCards: jest.fn() }));

const mockImportCards = importCards as unknown as jest.Mock;

const CARDS = [{ cardKey: 'golden-a', story: { title: 'A' } }, { cardKey: 'frontier-b', story: { title: 'B' } }];

function tempFile(content: string): string {
  const file = `${fs.mkdtempSync('D:/test/wenflow/.tmp-lib-')}/cards.json`;
  fs.writeFileSync(file, content);
  return file;
}

describe('getBundledCardLibraryInfo', () => {
  it('读到 {cards:[…]} 文档时返回可用与张数', () => {
    const info = getBundledCardLibraryInfo(tempFile(JSON.stringify({ cards: CARDS })));
    expect(info).toEqual({ available: true, total: 2 });
  });

  it('顶层数组文档同样计数', () => {
    const info = getBundledCardLibraryInfo(tempFile(JSON.stringify(CARDS)));
    expect(info.total).toBe(2);
  });

  it('文件缺失 → 不可用 + 说明精简部署属预期', () => {
    const info = getBundledCardLibraryInfo('D:/test/wenflow/.tmp-nonexistent-cards.json');
    expect(info.available).toBe(false);
    expect(info.total).toBe(0);
    expect(info.reason).toContain('精简部署');
  });

  it('JSON 损坏 → 不可用 + 解析失败原因', () => {
    const info = getBundledCardLibraryInfo(tempFile('not-json'));
    expect(info.available).toBe(false);
    expect(info.reason).toContain('解析失败');
  });
});

describe('loadBundledCardLibrary', () => {
  beforeEach(() => mockImportCards.mockReset());

  it('走 importCards 且 update=false（幂等补缺，不覆盖运营改过的卡）', async () => {
    mockImportCards.mockResolvedValue({ parseError: null, results: [], summary: { total: 2, created: 2, updated: 0, skipped: 0, failed: 0 } });
    const report = await loadBundledCardLibrary(tempFile(JSON.stringify({ cards: CARDS })));

    expect(mockImportCards).toHaveBeenCalledTimes(1);
    const [content, format, opts] = mockImportCards.mock.calls[0];
    expect(JSON.parse(content).cards).toHaveLength(2);
    expect(format).toBe('json');
    expect(opts).toEqual({ enrich: false, update: false });
    expect(report.summary?.created).toBe(2);
  });

  it('文件缺失 → 返回 parseError、不调 importCards（不抛错）', async () => {
    const report = await loadBundledCardLibrary('D:/test/wenflow/.tmp-nonexistent-cards.json');
    expect(mockImportCards).not.toHaveBeenCalled();
    expect(report.parseError).toContain('精简部署');
    expect(report.summary).toBeNull();
  });
});
