/**
 * 资料绝对适配门单测（不触网，decide 注入）。
 *
 * 锁定 P0 缺口：单候选也不能无条件放行；目标/学科任一低就淘汰。
 */
import type { MaterialRecord } from '../material-store';
import {
  applyMaterialFitGate,
  __clearMaterialFitCacheForTests,
  type MaterialFitDecideFn,
} from '../material-fit.service';

function makeRecord(input: { id: string; name: string; charCount?: number; contentHash?: string; origin?: 'upload' | 'web' }): MaterialRecord {
  return {
    id: input.id,
    userId: 'user-1',
    name: input.name,
    ext: '.md',
    format: 'md',
    size: 100,
    charCount: input.charCount ?? 100,
    structure: {
      pageCount: null,
      slideCount: 0,
      sheetCount: 0,
      headingCount: 0,
      tableCount: 0,
      listCount: 0,
      paragraphCount: 1,
      chunkCount: 1,
    },
    anchors: [],
    warnings: [],
    createdAt: '2026-10-01T00:00:00.000Z',
    origin: input.origin ?? 'upload',
    contentHash: input.contentHash,
  };
}

const QUERY = '学会 Python 基础循环（for/while、range）';

function decideWith(goalFit: number, subjectMatch: number | null = 0.9): jest.Mock {
  return jest.fn(async () => ({
    model: 'test-model',
    answers: {
      goal_fit: { type: 'noul', noul: goalFit },
      ...(subjectMatch === null ? {} : { subject_match: { type: 'noul', noul: subjectMatch } }),
    },
  }));
}

describe('applyMaterialFitGate', () => {
  beforeEach(() => __clearMaterialFitCacheForTests());
  afterEach(() => {
    delete process.env.MATERIAL_FIT_GATE_DISABLED;
    delete process.env.MATERIAL_FIT_GATE_FAIL_OPEN;
    __clearMaterialFitCacheForTests();
  });

  it('单候选低适配 → 淘汰（不再因为只有一份就放行）', async () => {
    const health = makeRecord({ id: 'health', name: '健康饮食指南.md' });
    const result = await applyMaterialFitGate({
      query: QUERY,
      records: [health],
      decideImpl: decideWith(0.12, 0.1),
    });
    expect(result.applied).toBe(true);
    expect(result.kept).toEqual([]);
    expect(result.dropped.map((record) => record.id)).toEqual(['health']);
  });

  it('单候选高适配 → 保留', async () => {
    const python = makeRecord({ id: 'python', name: 'Python 循环入门.md' });
    const result = await applyMaterialFitGate({
      query: QUERY,
      records: [python],
      decideImpl: decideWith(0.91, 0.88),
    });
    expect(result.kept.map((record) => record.id)).toEqual(['python']);
  });

  it('目标相关但学科不一致 → 取短板淘汰', async () => {
    const pedagogy = makeRecord({ id: 'pedagogy', name: '新旧教材对比论文.md' });
    const result = await applyMaterialFitGate({
      query: QUERY,
      records: [pedagogy],
      decideImpl: decideWith(0.9, 0.2),
    });
    expect(result.kept).toEqual([]);
    expect(result.scores.pedagogy).toBeCloseTo(0.2);
  });

  it('同一目标+内容命中缓存，二次调用不重复打模型', async () => {
    const python = makeRecord({ id: 'python', name: 'Python 循环入门.md', contentHash: 'hash-1' });
    const decideImpl = decideWith(0.9);
    await applyMaterialFitGate({ query: QUERY, records: [python], decideImpl });
    await applyMaterialFitGate({ query: QUERY, records: [python], decideImpl });
    expect(decideImpl).toHaveBeenCalledTimes(1);
  });

  it('禁用 → 放行；查询为空 → 放行', async () => {
    process.env.MATERIAL_FIT_GATE_DISABLED = '1';
    const decideImpl = jest.fn();
    const record = makeRecord({ id: 'a', name: 'a.md' });
    const disabled = await applyMaterialFitGate({ query: QUERY, records: [record], decideImpl } as never);
    expect(disabled.kept).toEqual([record]);
    expect(decideImpl).not.toHaveBeenCalled();

    delete process.env.MATERIAL_FIT_GATE_DISABLED;
    const emptyQuery = await applyMaterialFitGate({ query: ' ', records: [record], decideImpl } as never);
    expect(emptyQuery.reason).toBe('empty-query');
    expect(emptyQuery.kept).toEqual([record]);
  });

  it('已配置但全部失败 → 默认 fail-closed；显式 FAIL_OPEN 才放行', async () => {
    const record = makeRecord({ id: 'a', name: 'a.md' });
    const failing = (async () => { throw new Error('timeout'); }) as unknown as MaterialFitDecideFn;

    const closed = await applyMaterialFitGate({ query: QUERY, records: [record], decideImpl: failing });
    expect(closed.reason).toBe('error');
    expect(closed.kept).toEqual([]);

    process.env.MATERIAL_FIT_GATE_FAIL_OPEN = '1';
    const open = await applyMaterialFitGate({ query: QUERY, records: [record], decideImpl: failing });
    expect(open.reason).toBe('error');
    expect(open.kept).toEqual([record]);
  });
});
