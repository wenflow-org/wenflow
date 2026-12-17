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
import { getBundledCardLibraryInfo, getBundledCardKeys, loadBundledCardLibrary, isTriageCard, filterRunnableBundledCards } from '../card-library-load.service';
import { importCards } from '../card-import.service';

jest.mock('../card-import.service', () => ({ importCards: jest.fn() }));

const mockImportCards = importCards as unknown as jest.Mock;

const CARDS = [{ cardKey: 'golden-a', story: { title: 'A' } }, { cardKey: 'frontier-b', story: { title: 'B' } }];

/** 分诊守门哨兵（2026-12-17）：E10/F97/F99/F100 同款 —— eval.expect=triage + story.goalSeed.expectPlan=false */
const TRIAGE_BY_EVAL = {
  cardKey: 'frontier-triage-eval',
  eval: { expect: 'triage' },
  story: { title: '分诊哨兵（eval）', goalSeed: { expectPlan: false } },
};
const TRIAGE_BY_EXPECT_PLAN = {
  cardKey: 'frontier-triage-plan',
  story: { title: '分诊哨兵（expectPlan）', goalSeed: { expectPlan: false } },
};
const MIXED_CARDS = [...CARDS, TRIAGE_BY_EVAL, TRIAGE_BY_EXPECT_PLAN];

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

  /* 2026-12-17：源 JSON 保持 60 张（含 4 张 triage 哨兵），但「可加载卡数」只算非 triage 的 56 张 */
  it('只统计非 triage 卡：eval.expect=triage 与 goalSeed.expectPlan=false 都不计入 total', () => {
    expect(getBundledCardLibraryInfo(tempFile(JSON.stringify({ cards: MIXED_CARDS })))).toEqual({ available: true, total: 2 });
    expect(getBundledCardLibraryInfo(tempFile(JSON.stringify(MIXED_CARDS))).total).toBe(2);
  });

  it('isTriageCard / filterRunnableBundledCards 纯函数：两种哨兵判据与普通卡都认', () => {
    expect(isTriageCard(TRIAGE_BY_EVAL)).toBe(true);
    expect(isTriageCard(TRIAGE_BY_EXPECT_PLAN)).toBe(true);
    expect(isTriageCard(CARDS[0])).toBe(false);
    expect(isTriageCard(null)).toBe(false);
    // 多故事卡任一条 expectPlan=false 即视为哨兵
    expect(isTriageCard({ cardKey: 'multi', stories: [{ goalSeed: { expectPlan: true } }, { goalSeed: { expectPlan: false } }] })).toBe(true);
    expect(isTriageCard({ cardKey: 'multi-ok', stories: [{ goalSeed: { expectPlan: true } }, { goalSeed: {} }] })).toBe(false);
    expect(filterRunnableBundledCards(MIXED_CARDS).map((c) => c.cardKey)).toEqual(['golden-a', 'frontier-b']);
    // 纯函数：不改原数组
    expect(MIXED_CARDS).toHaveLength(4);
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

  it('加载只把非 triage 卡交给 importCards；源文件 triage 哨兵不导入', async () => {
    mockImportCards.mockResolvedValue({ parseError: null, results: [], summary: { total: 2, created: 2, updated: 0, skipped: 0, failed: 0 } });
    await loadBundledCardLibrary(tempFile(JSON.stringify({ version: 1, cards: MIXED_CARDS })));

    expect(mockImportCards).toHaveBeenCalledTimes(1);
    const [content, format, opts] = mockImportCards.mock.calls[0];
    const doc = JSON.parse(content);
    expect(doc.version).toBe(1);
    expect(doc.cards.map((c: { cardKey: string }) => c.cardKey)).toEqual(['golden-a', 'frontier-b']);
    expect(JSON.stringify(doc)).not.toContain('triage');
    expect(format).toBe('json');
    expect(opts).toEqual({ enrich: false, update: false });
  });

  it('顶层数组文档加载时同样剥离 triage 卡', async () => {
    mockImportCards.mockResolvedValue({ parseError: null, results: [], summary: { total: 2, created: 2, updated: 0, skipped: 0, failed: 0 } });
    await loadBundledCardLibrary(tempFile(JSON.stringify(MIXED_CARDS)));

    const [content] = mockImportCards.mock.calls[0];
    expect(JSON.parse(content).map((c: { cardKey: string }) => c.cardKey)).toEqual(['golden-a', 'frontier-b']);
  });

  /* stale_bundled 语义：getBundledCardKeys 仍返回全量（含 triage），否则手工导入的哨兵卡会被当退场旧卡清掉 */
  it('getBundledCardKeys 仍返回全量 key（含 triage 哨兵）', () => {
    const keys = getBundledCardKeys(tempFile(JSON.stringify({ cards: MIXED_CARDS })));
    expect(keys).toEqual(new Set(['golden-a', 'frontier-b', 'frontier-triage-eval', 'frontier-triage-plan']));
  });

  /* 真实内置卡库：源 JSON 60 张（4 张 triage 哨兵保留），可加载 56 张；key 全量 60 个 */
  it('真实 virtual-learners-200.json：可加载 56 张，全量 key 60 个', () => {
    expect(getBundledCardLibraryInfo()).toEqual({ available: true, total: 56 });
    expect(getBundledCardKeys().size).toBe(60);
  });
});
