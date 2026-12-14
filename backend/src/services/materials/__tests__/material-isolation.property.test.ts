/**
 * 资料隔离与选材守恒性质测试（fast-check）
 *
 * 历史事故（2026-12-06 session-cockpit 走查）：
 *  - 控制台原先投影账号资料库全量，导致跨路径无关资料（MZ/T 218、wf-physics8.md）混入当前路径；
 *  - 空 `materialRefs` 与缺失 `materialRefs` 混淆，把「无从判断」当「零资料」或把「明确未引用」退回全量；
 *  - 自动选材漏掉 `reject` 质量门或 `includeWeb=false` 隔离边界，或随输入数组顺序抖动。
 *
 * 这里验证：
 *  - 跨路径隔离：materialSummaries(userId, referenced) 只返回命中 id / url / title 的条目，绝不泄漏未引用资料；
 *  - 空集 vs null 语义：带空 materialRefs 返回空 Set（过滤后为空）；缺快照/坏 JSON/缺 materialRefs 返回 null（退回全量）；
 *  - selectMaterials 守恒与互斥：selected + omitted === total、ID 互斥、selected.length <= limit；
 *  - 质量门与来源门：quality.action === 'reject' 永不入选；includeWeb=false 时 origin==='web' 永不入选；
 *  - 顺序无关性：打乱输入 records 顺序，selected ID 序列完全一致。
 */
import fc from 'fast-check';
import type { MaterialRecord } from '../material-store';

const mockListMaterials = jest.fn<MaterialRecord[], [string]>();

jest.mock('../material-store', () => ({
  __esModule: true,
  listMaterials: (userId: string) => mockListMaterials(userId),
  readMaterial: jest.fn(),
}));

jest.mock('../../../utils/logger', () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import {
  materialSummaries,
  referencedMaterialKeys,
} from '../../../routes/admin/session-console.builders';
import { selectMaterials } from '../material-selection.service';

const materialRecordArb: fc.Arbitrary<MaterialRecord> = fc
  .record({
    idx: fc.integer({ min: 1, max: 9999 }),
    suffix: fc.array(fc.constantFrom('a', 'b', 'c', '1', '2', '3'), { minLength: 3, maxLength: 6 }).map((c) => c.join('')),
    origin: fc.constantFrom<'upload' | 'web'>('upload', 'web'),
    rejected: fc.boolean(),
    charCount: fc.integer({ min: 100, max: 50000 }),
    dayOffset: fc.integer({ min: 0, max: 30 }),
    titleWord: fc.constantFrom('行为经济学', '期望效用', '物理力学', '行政规范', '微积分', '线性代数'),
  })
  .map(({ idx, suffix, origin, rejected, charCount, dayOffset, titleWord }) => {
    const id = `mat-${idx}-${suffix}`;
    const name = `${titleWord}-${idx}.md`;
    const createdAt = new Date(Date.UTC(2026, 9, 1 + dayOffset)).toISOString();
    return {
      id,
      userId: 'user-1',
      name,
      ext: '.md',
      format: 'markdown',
      size: charCount,
      charCount,
      structure: { totalSections: 1, totalChars: charCount, truncated: false },
      anchors: [{ heading: `${titleWord}导论`, preview: `${titleWord}核心概念与案例分析` }],
      warnings: [],
      createdAt,
      origin,
      sourceUrl: origin === 'web' ? `https://example.com/${id}` : `attachment://${name}`,
      quality: rejected
        ? { action: 'reject', score: 0.1, defect: 'dump', reasons: ['low-quality'] }
        : { action: 'accept', score: 0.9, defect: null, reasons: [] },
    } as unknown as MaterialRecord;
  });

const uniqueRecordsArb = fc
  .array(materialRecordArb, { minLength: 0, maxLength: 12 })
  .map((list) => {
    const seen = new Set<string>();
    return list.filter((r) => {
      if (seen.has(r.id)) return false;
      seen.add(r.id);
      return true;
    });
  });

describe('session-console material isolation · 性质', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('referencedMaterialKeys + materialSummaries 严格隔离未引用的跨路径资料', () => {
    fc.assert(
      fc.property(
        uniqueRecordsArb,
        fc.array(fc.boolean()),
        fc.array(fc.constantFrom<'id' | 'url' | 'title'>('id', 'url', 'title')),
        (records, flags, matchModes) => {
          mockListMaterials.mockReturnValue(records);

          const byStage: Record<string, Array<Record<string, unknown>>> = {};
          const byTask: Record<string, Array<Record<string, unknown>>> = {};
          const expectedMatchedIds = new Set<string>();

          records.forEach((rec, i) => {
            if (!flags[i % Math.max(1, flags.length)]) return;
            expectedMatchedIds.add(rec.id);
            const mode = matchModes[i % Math.max(1, matchModes.length)];
            const ref =
              mode === 'id'
                ? { materialId: rec.id }
                : mode === 'url' && rec.sourceUrl
                  ? { sourceUrl: rec.sourceUrl }
                  : { sourceTitle: rec.name };
            if (i % 2 === 0) {
              byStage[`stage-${i}`] = [ref];
            } else {
              byTask[`task-${i}`] = [ref];
            }
          });

          const keys = referencedMaterialKeys({
            aiPromptTemplate: JSON.stringify({ materialRefs: { byStage, byTask } }),
          });
          expect(keys).not.toBeNull();

          const summaries = materialSummaries('user-1', keys);
          for (const item of summaries) {
            const matched =
              keys!.has(`id:${item.id}`)
              || (item.sourceUrl ? keys!.has(`url:${item.sourceUrl}`) : false)
              || keys!.has(`title:${item.name}`);
            expect(matched).toBe(true);
          }

          for (const id of expectedMatchedIds) {
            expect(summaries.some((s) => s.id === id)).toBe(true);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('空 materialRefs 返回空 Set（结果为空）；缺快照/坏 JSON 返回 null（退回全量）', () => {
    const emptyKeys = referencedMaterialKeys({
      aiPromptTemplate: JSON.stringify({ materialRefs: { byStage: {}, byTask: {} } }),
    });
    expect(emptyKeys).toBeInstanceOf(Set);
    expect(emptyKeys?.size).toBe(0);

    fc.assert(
      fc.property(uniqueRecordsArb, (records) => {
        mockListMaterials.mockReturnValue(records);
        expect(materialSummaries('user-1', emptyKeys)).toEqual([]);
        expect(materialSummaries('user-1', null).length).toBe(records.length);
      }),
      { numRuns: 50 },
    );

    expect(referencedMaterialKeys({ aiPromptTemplate: null })).toBeNull();
    expect(referencedMaterialKeys({ aiPromptTemplate: '{broken json' })).toBeNull();
    expect(referencedMaterialKeys({ aiPromptTemplate: JSON.stringify({ other: 1 }) })).toBeNull();
  });
});

describe('selectMaterials · 性质', () => {
  it('守恒、互斥、上限、质量门与来源门在任意资料集下成立', () => {
    fc.assert(
      fc.property(
        uniqueRecordsArb,
        fc.integer({ min: 0, max: 15 }),
        fc.boolean(),
        fc.constantFrom('', '行为经济学', '期望效用', '线性代数'),
        (records, limit, includeWeb, query) => {
          const res = selectMaterials({
            userId: 'user-1',
            records,
            limit,
            includeWeb,
            query,
          });

          expect(res.selected.length + res.omitted.length).toBe(res.total);
          expect(res.selected.length).toBeLessThanOrEqual(limit);

          const selectedIds = new Set(res.selected.map((r) => r.id));
          const omittedIds = new Set(res.omitted.map((r) => r.id));
          expect(selectedIds.size).toBe(res.selected.length);
          for (const id of selectedIds) {
            expect(omittedIds.has(id)).toBe(false);
          }

          for (const item of [...res.selected, ...res.omitted]) {
            expect(item.quality?.action).not.toBe('reject');
            if (!includeWeb) {
              expect(item.origin).not.toBe('web');
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('确定性：打乱输入 records 顺序，selected 的 ID 序列完全不变', () => {
    fc.assert(
      fc.property(
        uniqueRecordsArb,
        fc.integer({ min: 1, max: 10 }),
        fc.boolean(),
        fc.constantFrom('', '行为经济学'),
        (records, limit, includeWeb, query) => {
          const reversed = [...records].reverse();
          const a = selectMaterials({ userId: 'user-1', records, limit, includeWeb, query });
          const b = selectMaterials({ userId: 'user-1', records: reversed, limit, includeWeb, query });
          expect(a.selected.map((r) => r.id)).toEqual(b.selected.map((r) => r.id));
          expect(a.total).toBe(b.total);
          expect(a.strategy).toBe(b.strategy);
        },
      ),
      { numRuns: 150 },
    );
  });
});
