/**
 * 资料绝对适配门单测（不触网，decide 注入）。
 *
 * 锁定 P0 缺口：单候选也不能无条件放行；目标/学科任一低就淘汰。
 */
import type { MaterialFitScoreEntry, MaterialRecord } from '../material-store';
import {
  applyMaterialFitGate,
  __clearMaterialFitCacheForTests,
  type MaterialFitDecideFn,
  type MaterialFitScorePersister,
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

  it('判决写回资料记录；进程内缓存冷了之后，带 fitScores 的记录直接复用、不打模型', async () => {
    const python = makeRecord({ id: 'python', name: 'Python 循环入门.md', contentHash: 'hash-1' });
    const decideImpl = decideWith(0.9);
    const persistScoreImpl: MaterialFitScorePersister & jest.Mock = jest.fn();
    await applyMaterialFitGate({ query: QUERY, records: [python], decideImpl, persistScoreImpl });

    expect(persistScoreImpl).toHaveBeenCalledTimes(1);
    const [persistedRecord, persistedScores] = persistScoreImpl.mock.calls[0] as [MaterialRecord, Record<string, MaterialFitScoreEntry>];
    expect(persistedRecord.id).toBe('python');
    expect(Object.values(persistedScores)).toEqual([expect.objectContaining({ goalFit: 0.9, subjectMatch: 0.9 })]);

    // 下一次生成 / 重启后：盘上读回的记录带着判决，进程内缓存是冷的
    __clearMaterialFitCacheForTests();
    const reloaded: MaterialRecord = { ...python, fitScores: persistedScores };
    const again = await applyMaterialFitGate({ query: QUERY, records: [reloaded], decideImpl, persistScoreImpl });
    expect(decideImpl).toHaveBeenCalledTimes(1);
    expect(again.scores.python).toBeCloseTo(0.9);
    expect(again.kept.map((record) => record.id)).toEqual(['python']);
    expect(persistScoreImpl).toHaveBeenCalledTimes(1);
  });

  it('持久化的判决换了目标或已过期 → 不复用，重新判', async () => {
    const decideImpl = decideWith(0.9);
    const stale: MaterialRecord = {
      ...makeRecord({ id: 'python', name: 'Python 循环入门.md' }),
      fitScores: { whatever: { goalFit: 0.9, subjectMatch: 0.9, scoredAt: '2020-01-01T00:00:00.000Z' } },
    };
    // 键对不上当前目标（whatever 不是目标文本的哈希）→ 视为没判过
    await applyMaterialFitGate({ query: QUERY, records: [stale], decideImpl, persistScoreImpl: jest.fn() });
    expect(decideImpl).toHaveBeenCalledTimes(1);

    const crypto = await import('crypto');
    const currentKey = crypto.createHash('sha1').update(QUERY).digest('hex');
    const expired: MaterialRecord = {
      ...stale,
      fitScores: { [currentKey]: { goalFit: 0.9, subjectMatch: 0.9, scoredAt: '2020-01-01T00:00:00.000Z' } },
    };
    __clearMaterialFitCacheForTests();
    await applyMaterialFitGate({ query: QUERY, records: [expired], decideImpl, persistScoreImpl: jest.fn() });
    expect(decideImpl).toHaveBeenCalledTimes(2);
  });

  it('每份资料只留最近 16 个目标的判决；写回失败不影响本次选材', async () => {
    const python = makeRecord({ id: 'python', name: 'Python 循环入门.md', contentHash: 'hash-1' });
    const oldScores: Record<string, MaterialFitScoreEntry> = {};
    for (let index = 1; index <= 20; index += 1) {
      oldScores[`old-${index}`] = { goalFit: 0.5, subjectMatch: 0.5, scoredAt: new Date(Date.UTC(2026, 0, index)).toISOString() };
    }
    const decideImpl = decideWith(0.9);
    const persistScoreImpl: MaterialFitScorePersister & jest.Mock = jest.fn();
    await applyMaterialFitGate({
      query: QUERY,
      records: [{ ...python, fitScores: oldScores }],
      decideImpl,
      persistScoreImpl,
    });
    const [, persistedScores] = persistScoreImpl.mock.calls[0] as [MaterialRecord, Record<string, MaterialFitScoreEntry>];
    expect(Object.keys(persistedScores)).toHaveLength(16);
    expect(persistedScores['old-1']).toBeUndefined();
    expect(persistedScores['old-20']).toBeDefined();

    const failingPersister: MaterialFitScorePersister = () => { throw new Error('disk full'); };
    const result = await applyMaterialFitGate({
      query: '学会 Java 面向对象',
      records: [python],
      decideImpl,
      persistScoreImpl: failingPersister,
    });
    expect(result.applied).toBe(true);
    expect(result.kept.map((record) => record.id)).toEqual(['python']);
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

  it('多份未缓存资料合并为一次批量判定（不再逐份调用）', async () => {
    const a = makeRecord({ id: 'a', name: 'A 资料.md', contentHash: 'hash-a' });
    const b = makeRecord({ id: 'b', name: 'B 资料.md', contentHash: 'hash-b' });
    const decideImpl = jest.fn(async (request: { state: string; questions: Record<string, unknown> }) => {
      expect(Object.keys(request.questions)).toEqual(expect.arrayContaining([
        'goal_fit_0', 'subject_match_0', 'goal_fit_1', 'subject_match_1',
      ]));
      expect(request.state).toContain('A 资料');
      expect(request.state).toContain('B 资料');
      return {
        model: 'test-model',
        answers: {
          goal_fit_0: { type: 'noul', noul: 0.9 },
          subject_match_0: { type: 'noul', noul: 0.9 },
          goal_fit_1: { type: 'noul', noul: 0.1 },
          subject_match_1: { type: 'noul', noul: 0.1 },
        },
      };
    });
    const result = await applyMaterialFitGate({
      query: QUERY,
      records: [a, b],
      decideImpl: decideImpl as unknown as MaterialFitDecideFn,
    });
    expect(decideImpl).toHaveBeenCalledTimes(1);
    expect(result.kept.map((record) => record.id)).toEqual(['a']);
    expect(result.dropped.map((record) => record.id)).toEqual(['b']);
  });

  it('批量只返回部分答案 → 缺分的资料逐份补判', async () => {
    const a = makeRecord({ id: 'a', name: 'A 资料.md', contentHash: 'hash-a' });
    const b = makeRecord({ id: 'b', name: 'B 资料.md', contentHash: 'hash-b' });
    const decideImpl = jest.fn(async (request: { questions: Record<string, unknown> }) => {
      if (request.questions.goal_fit_1) {
        return {
          model: 'test-model',
          answers: { goal_fit_0: { type: 'noul', noul: 0.9 }, subject_match_0: { type: 'noul', noul: 0.9 } },
        };
      }
      return {
        model: 'test-model',
        answers: { goal_fit: { type: 'noul', noul: 0.2 }, subject_match: { type: 'noul', noul: 0.2 } },
      };
    });
    const result = await applyMaterialFitGate({
      query: QUERY,
      records: [a, b],
      decideImpl: decideImpl as unknown as MaterialFitDecideFn,
    });
    expect(decideImpl).toHaveBeenCalledTimes(2);
    expect(result.kept.map((record) => record.id)).toEqual(['a']);
    expect(result.dropped.map((record) => record.id)).toEqual(['b']);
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
