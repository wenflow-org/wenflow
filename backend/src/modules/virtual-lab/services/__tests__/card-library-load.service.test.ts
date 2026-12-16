/**
 * 内置卡库显式加载（2026-12-04 用户拍板：不再预制，以加载 / 导入为主）。
 *
 * 钉三条：
 * 1. 探测：可用时给出张数；文件缺失 / 解析失败时给出明确原因（空态据此退回「导入卡」）；
 * 2. 加载走 importCards 的同一路径，且 update=false —— 幂等补缺，不覆盖运营改过的卡；
 * 3. 文件缺失不抛错，而是返回 parseError 让路由转成「没有可加载的卡库」这一明确结果。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getBundledCardLibraryInfo, getBundledCardKeys, loadBundledCardLibrary } from '../card-library-load.service';
import { importCards } from '../card-import.service';

jest.mock('../card-import.service', () => ({ importCards: jest.fn() }));

const mockImportCards = importCards as unknown as jest.Mock;

const CARDS = [{ cardKey: 'golden-a', story: { title: 'A' } }, { cardKey: 'frontier-b', story: { title: 'B' } }];

/** 一个确定不存在的路径（跨平台）：tmpdir 下的随机名字，不依赖仓库绝对路径 */
function missingFile(): string {
  return path.join(os.tmpdir(), `wf-missing-cards-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
}

/** 临时目录取系统 tmpdir（跨平台）：写死仓库绝对路径会在 CI 的 Linux runner 上 ENOENT */
function tempFile(content: string): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-tmp-lib-')), 'cards.json');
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
    const info = getBundledCardLibraryInfo(missingFile());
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
    const report = await loadBundledCardLibrary(missingFile());
    expect(mockImportCards).not.toHaveBeenCalled();
    expect(report.parseError).toContain('精简部署');
    expect(report.summary).toBeNull();
  });

  it('显式传 { update: true } 时覆盖同步内置卡库', async () => {
    mockImportCards.mockResolvedValue({ parseError: null, results: [], summary: { total: 2, created: 0, updated: 2, skipped: 0, failed: 0 } });
    const report = await loadBundledCardLibrary(tempFile(JSON.stringify({ cards: CARDS })), { update: true });

    const [, , opts] = mockImportCards.mock.calls[0];
    expect(opts).toEqual({ enrich: false, update: true });
    expect(report.summary?.updated).toBe(2);
  });

  it('getBundledCardKeys 解析内置 cardKey 集合，文件缺失返回空集', () => {
    const keys = getBundledCardKeys(tempFile(JSON.stringify({ cards: CARDS })));
    expect(keys).toEqual(new Set(['golden-a', 'frontier-b']));
    expect(getBundledCardKeys(missingFile()).size).toBe(0);
  });
});
