const mockConceptsFindMany = jest.fn();
const mockEdgesFindMany = jest.fn();
const mockMilestonesFindMany = jest.fn();
const mockSubtasksFindMany = jest.fn();
const mockEvidenceCreate = jest.fn();
const mockEvidenceFindMany = jest.fn();
const mockTeachingSessionsFindMany = jest.fn();

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    concepts: { findMany: mockConceptsFindMany },
    concept_edges: { findMany: mockEdgesFindMany },
    milestones: { findMany: mockMilestonesFindMany },
    subtasks: { findMany: mockSubtasksFindMany },
    learner_evidence: { create: mockEvidenceCreate, findMany: mockEvidenceFindMany },
    teaching_sessions: { findMany: mockTeachingSessionsFindMany },
  },
}));

import {
  applyEmergentFeedGate,
  resolveEmergentFeedGateMode,
  resolveEmergentFeedGateCacheTtlMs,
  resolveEmergentFeedGateCacheMaxEntries,
  buildEmergentFeedGateCacheKey,
  getEmergentFeedGateMetrics,
  resetEmergentFeedGateRuntimeForTests,
  loadEmergentFeedGateAnchorNodes,
  loadLatestEmergentFeedGateDecisions,
  observeEmergentCaptureRaceMetric,
  logEmergentCaptureRaceMetric,
  EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY,
  EMERGENT_KC_FEED_GATE_RUN_SCHEMA,
  EMERGENT_FEED_GATE_ANCHOR_NODE_LIMIT,
  EMERGENT_FEED_GATE_PROJECTION_SCHEMA,
  EMERGENT_CAPTURE_RACE_SCHEMA,
  type ApplyEmergentFeedGateOptions,
  type EmergentFeedGateRunRecord,
} from '../emergent-kc-feed-gate-feed';
import { EMERGENT_FEED_GATE_TIMEOUT_ERROR, type EmergentFeedGateEvaluator } from '../emergent-kc-feed-gate';
import { EMERGENT_KC_CANDIDATE_EVIDENCE_KEY, EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY } from '../emergent-kc-candidate-feed';
import type { EmergentKcCandidateFeedItem } from '../emergent-kc-candidate-feed';

const item = (id: string): EmergentKcCandidateFeedItem => ({
  candidateId: id, label: '候选' + id, claim: '原始断言' + id, kind: 'new_knowledge_point', source: 'learner_summary',
  quote: '一句足够长的 learner 原话引用 ' + id, messageId: 1, sessionId: 'sess-1', taskId: 'task-1',
  relation: 'boundary', novelty: 'partial', relevance: 'next_stage', anchorKc: null, confidence: 0.7, rationale: 'r',
});

const target = { kind: 'stage' as const, pathId: 'path-1', stageNumber: 2, title: '阶段2', goal: '目标', stillLearning: ['薄弱点'], taskId: 'task-1' };
const decision = (candidateId: string, keep: boolean, extra: Record<string, unknown> = {}) => ({
  candidateId, keep, relevance: 'next_stage', novelty: 'novel', duplicateOf: null, anchorNodeId: null, rationale: '理由', confidence: 0.8, ...extra,
});

const ORIGINAL_CACHE_TTL_ENV = process.env.KC_EMERGENT_FEED_GATE_CACHE_TTL_MS;
const ORIGINAL_CACHE_MAX_ENV = process.env.KC_EMERGENT_FEED_GATE_CACHE_MAX_ENTRIES;
const ORIGINAL_RACE_LOOKBACK_ENV = process.env.KC_EMERGENT_CAPTURE_RACE_LOOKBACK_MS;
const ORIGINAL_RACE_PENDING_AFTER_ENV = process.env.KC_EMERGENT_CAPTURE_RACE_PENDING_AFTER_MS;

beforeEach(() => {
  resetEmergentFeedGateRuntimeForTests();
  mockConceptsFindMany.mockReset().mockResolvedValue([]);
  mockEdgesFindMany.mockReset().mockResolvedValue([]);
  mockMilestonesFindMany.mockReset().mockResolvedValue([]);
  mockSubtasksFindMany.mockReset().mockResolvedValue([]);
  mockEvidenceCreate.mockReset().mockResolvedValue({});
  mockEvidenceFindMany.mockReset().mockResolvedValue([]);
  mockTeachingSessionsFindMany.mockReset().mockResolvedValue([]);
});

afterEach(() => {
  if (ORIGINAL_CACHE_TTL_ENV === undefined) delete process.env.KC_EMERGENT_FEED_GATE_CACHE_TTL_MS;
  else process.env.KC_EMERGENT_FEED_GATE_CACHE_TTL_MS = ORIGINAL_CACHE_TTL_ENV;
  if (ORIGINAL_CACHE_MAX_ENV === undefined) delete process.env.KC_EMERGENT_FEED_GATE_CACHE_MAX_ENTRIES;
  else process.env.KC_EMERGENT_FEED_GATE_CACHE_MAX_ENTRIES = ORIGINAL_CACHE_MAX_ENV;
  if (ORIGINAL_RACE_LOOKBACK_ENV === undefined) delete process.env.KC_EMERGENT_CAPTURE_RACE_LOOKBACK_MS;
  else process.env.KC_EMERGENT_CAPTURE_RACE_LOOKBACK_MS = ORIGINAL_RACE_LOOKBACK_ENV;
  if (ORIGINAL_RACE_PENDING_AFTER_ENV === undefined) delete process.env.KC_EMERGENT_CAPTURE_RACE_PENDING_AFTER_MS;
  else process.env.KC_EMERGENT_CAPTURE_RACE_PENDING_AFTER_MS = ORIGINAL_RACE_PENDING_AFTER_ENV;
  jest.useRealTimers();
});

describe('applyEmergentFeedGate — LLM gate 运输/shadow（2026-12-20 调研 P0-3）', () => {
  it('resolve mode: 默认 shadow；on/off 显式', () => {
    expect(resolveEmergentFeedGateMode(undefined)).toBe('shadow');
    expect(resolveEmergentFeedGateMode('on')).toBe('on');
    expect(resolveEmergentFeedGateMode('off')).toBe('off');
    expect(resolveEmergentFeedGateMode('shadow')).toBe('shadow');
  });

  it('shadow：调用 LLM gate 并落 run，但主 feed 原样使用字段运输结果', async () => {
    const pool = [item('a'), item('b'), item('c')];
    const fieldFeed = [pool[0]];
    const evaluator = jest.fn().mockResolvedValue({ success: true, output: { decisions: [decision('b', true), decision('c', false), decision('a', true, { duplicateOf: 'b' })] }, debug: { model: 'gate-model', promptCallId: 'pcl_gate' }, error: null });
    const recordRun = jest.fn();
    const result = await applyEmergentFeedGate({ target, fieldFeed, pool, maxKeep: 5, evaluator, recordRun, mode: 'shadow', userId: 'user-1' });
    expect(result.candidates).toBe(fieldFeed);
    expect(result.applied).toBe(false);
    expect(result.mode).toBe('shadow');
    expect(evaluator).toHaveBeenCalledTimes(1);
    expect(evaluator.mock.calls[0][0].candidates.map((c: { candidateId: string }) => c.candidateId)).toEqual(['a', 'b', 'c']);
    expect(evaluator.mock.calls[0][0].target.stillLearning).toEqual(['薄弱点']);
    // push 到 prompt_call_logs 的归因：gate 无 session，但 userId/pathId 必须走顶层 context。
    expect(evaluator.mock.calls[0][0]).toMatchObject({ userId: 'user-1', pathId: 'path-1' });
    expect(result.run).toMatchObject({ schema: EMERGENT_KC_FEED_GATE_RUN_SCHEMA, mode: 'shadow', ok: true, applied: false, model: 'gate-model', promptCallId: 'pcl_gate', candidatePoolCount: 3, anchorNodeCount: 0, gateKeptCandidateIds: ['b'], fieldFeedCandidateIds: ['a'], appliedCandidateIds: [] });
    expect(recordRun).toHaveBeenCalledTimes(1);
    expect((recordRun.mock.calls[0][0] as { run: EmergentFeedGateRunRecord }).run.gateRunId).toBeTruthy();
  });

  it('on：严格按 candidateId 取原候选（不改 label/quote），duplicateOf/keep=false 不进 feed，按决策顺序保留', async () => {
    const pool = [item('a'), item('b'), item('c')];
    const fieldFeed = [pool[0], pool[1], pool[2]];
    const evaluator = jest.fn().mockResolvedValue({ success: true, output: { decisions: [decision('b', true), decision('c', true, { duplicateOf: 'b' }), decision('a', true)] }, debug: {}, error: null });
    const result = await applyEmergentFeedGate({ target, fieldFeed, pool, maxKeep: 5, evaluator, recordRun: jest.fn(), mode: 'on' });
    expect(result.applied).toBe(true);
    expect(result.candidates.map((c) => c.candidateId)).toEqual(['b', 'a']);
    expect(result.candidates[0].label).toBe('候选b');
    expect(result.candidates[0].quote).toContain('原话引用 b');
    expect(result.run?.appliedCandidateIds).toEqual(['b', 'a']);
  });

  it('on：keep 数不超过 maxKeep；LLM 输出 keep=true 超额时按决策顺序截断', async () => {
    const pool = [item('a'), item('b'), item('c')];
    const evaluator = jest.fn().mockResolvedValue({ success: true, output: { decisions: [decision('c', true), decision('a', true), decision('b', true)] }, error: null });
    const result = await applyEmergentFeedGate({ target, fieldFeed: [], pool, maxKeep: 2, evaluator, recordRun: jest.fn(), mode: 'on' });
    expect(result.candidates.map((c) => c.candidateId)).toEqual(['c', 'a']);
  });

  it('on：gate 失败/抛错 → 回退 fieldFeed（仍然只是模型字段运输，不用规则语义）', async () => {
    const pool = [item('a'), item('b')];
    const fieldFeed = [pool[0]];
    const failed = jest.fn().mockResolvedValue({ success: false, error: { message: 'gate down' }, debug: {} });
    const r1 = await applyEmergentFeedGate({ target, fieldFeed, pool, maxKeep: 5, evaluator: failed, recordRun: jest.fn(), mode: 'on' });
    expect(r1.candidates).toBe(fieldFeed);
    expect(r1.applied).toBe(false);
    expect(r1.run).toMatchObject({ ok: false, error: 'gate down' });
    const thrown = jest.fn().mockRejectedValue(new Error('boom'));
    const r2 = await applyEmergentFeedGate({ target, fieldFeed, pool, maxKeep: 5, evaluator: thrown, recordRun: jest.fn(), mode: 'on' });
    expect(r2.candidates).toBe(fieldFeed);
    expect(r2.run?.error).toBe('boom');
  });

  it('off：不调 evaluator；pool<2 也不调（省 tokens，单候选无取舍语义）', async () => {
    const pool = [item('a'), item('b')];
    const evaluator = jest.fn();
    const off = await applyEmergentFeedGate({ target, fieldFeed: pool, pool, maxKeep: 5, evaluator, mode: 'off' });
    expect(off.applied).toBe(false);
    expect(off.run).toBeNull();
    expect(evaluator).not.toHaveBeenCalled();
    const one = await applyEmergentFeedGate({ target, fieldFeed: [pool[0]], pool: [pool[0]], maxKeep: 5, evaluator, mode: 'on' });
    expect(one.candidates.map((c) => c.candidateId)).toEqual(['a']);
    expect(evaluator).not.toHaveBeenCalled();
  });

  it('on + gate 合法空决策 = 模型明确不保留 → feed 为空（不是回退）', async () => {
    const pool = [item('a'), item('b')];
    const evaluator = jest.fn().mockResolvedValue({ success: true, output: { decisions: [decision('a', false), decision('b', false)] }, error: null });
    const result = await applyEmergentFeedGate({ target, fieldFeed: pool, pool, maxKeep: 5, evaluator, recordRun: jest.fn(), mode: 'on' });
    expect(result.applied).toBe(true);
    expect(result.candidates).toEqual([]);
    expect(result.run?.gateKeptCandidateIds).toEqual([]);
  });

  it('记录 run 失败不影响返回的 feed', async () => {
    const pool = [item('a'), item('b')];
    const evaluator = jest.fn().mockResolvedValue({ success: true, output: { decisions: [decision('a', true)] }, error: null });
    const recordRun = jest.fn().mockRejectedValue(new Error('db down'));
    const result = await applyEmergentFeedGate({ target, fieldFeed: [], pool, maxKeep: 5, evaluator, recordRun, mode: 'on' });
    expect(result.candidates.map((c) => c.candidateId)).toEqual(['a']);
  });
});
describe('A2 cache：同一 (path,target,candidateId-set) 复用 gate 决策；TTL/容量 env 可配', () => {
  it('相同入参第二次命中缓存：不调 evaluator；run.cacheHit/cacheAgeMs/cacheSourceGateRunId；on 可复用 shadow 的缓存决策', async () => {
    const pool = [item('a'), item('b'), item('c')];
    const evaluator = jest.fn().mockResolvedValue({
      success: true, error: null,
      output: { decisions: [decision('b', true), decision('a', false), decision('c', false, { relevance: 'low', novelty: 'already_covered' })] },
      debug: { model: 'gate-model', promptCallId: 'pcl_1' },
    });
    const recordRun = jest.fn();
    let clock = 1_000;
    const first = await applyEmergentFeedGate({ target, fieldFeed: [pool[0]], pool, maxKeep: 5, evaluator, recordRun, mode: 'shadow', now: () => clock, cacheTtlMs: 60_000 });
    expect(first.run).toMatchObject({ cacheHit: false, cacheAgeMs: null, cacheSourceGateRunId: null, ok: true, applied: false, deadlineMs: 25_000, timedOut: false });
    expect(typeof first.run?.cacheKey).toBe('string');
    expect(first.run?.durationMs).toBe(0);
    clock += 12_000;
    const second = await applyEmergentFeedGate({ target, fieldFeed: [], pool, maxKeep: 5, evaluator, recordRun, mode: 'on', now: () => clock, cacheTtlMs: 60_000 });
    expect(evaluator).toHaveBeenCalledTimes(1);
    expect(second.applied).toBe(true);
    expect(second.candidates.map((c) => c.candidateId)).toEqual(['b']);
    expect(second.run).toMatchObject({
      ok: true, applied: true, cacheHit: true, cacheAgeMs: 12_000, cacheSourceGateRunId: first.run?.gateRunId,
      model: 'gate-model', promptCallId: 'pcl_1', deadlineMs: 25_000, timedOut: false,
    });
    expect(second.run?.decisions.map((d) => d.candidateId)).toEqual(['b', 'a', 'c']);
    expect(second.run?.gateKeptCandidateIds).toEqual(['b']);
    expect(second.run?.cacheKey).toBe(first.run?.cacheKey);
    expect(recordRun).toHaveBeenCalledTimes(2);
    expect(getEmergentFeedGateMetrics()).toMatchObject({ evaluations: 1, cacheHits: 1, cacheMisses: 1, successes: 1, failures: 0, cacheEntries: 1 });
  });

  it('cache key：candidateId 集合/顺序无关（集合+内容哈希）；内容/stage/anchorNodes/maxKeep 变化则 miss', async () => {
    const pool = [item('a'), item('b')];
    const evaluator = jest.fn().mockResolvedValue({ success: true, output: { decisions: [decision('a', true), decision('b', false)] }, error: null });
    const run = (over: Partial<ApplyEmergentFeedGateOptions> = {}) => applyEmergentFeedGate({ target, fieldFeed: [], pool, maxKeep: 5, evaluator, recordRun: jest.fn(), mode: 'on', ...over });
    await run();
    expect(evaluator).toHaveBeenCalledTimes(1);
    await run({ pool: [pool[1], pool[0]] }); // 池顺序变化 → 同一集合 → 命中
    expect(evaluator).toHaveBeenCalledTimes(1);
    await run({ pool: [pool[0], { ...pool[1], claim: '内容变了' }] }); // 同 candidateId 内容变化 → miss
    expect(evaluator).toHaveBeenCalledTimes(2);
    await run({ target: { ...target, stageNumber: 3 } });
    expect(evaluator).toHaveBeenCalledTimes(3);
    await run({ anchorNodes: [{ id: 'node-x', label: 'X' }] });
    expect(evaluator).toHaveBeenCalledTimes(4);
    await run({ maxKeep: 2 });
    expect(evaluator).toHaveBeenCalledTimes(5);
    const c1 = [{ candidateId: 'a', label: 'A' }, { candidateId: 'b', label: 'B' }];
    const c2 = [{ candidateId: 'b', label: 'B' }, { candidateId: 'a', label: 'A' }];
    const keyOf = (candidates: typeof c1, over: Record<string, unknown> = {}) => buildEmergentFeedGateCacheKey({ target, candidates, anchorNodes: [], maxKeep: 5, ...over });
    expect(keyOf(c1)).toBe(keyOf(c2));
    expect(keyOf(c1)).not.toBe(keyOf(c1, { target: { ...target, stageNumber: 9 } }));
    expect(keyOf(c1)).not.toBe(keyOf(c1, { anchorNodes: [{ id: 'node-x', label: 'X' }] }));
    expect(getEmergentFeedGateMetrics()).toMatchObject({ evaluations: 5, cacheHits: 1, cacheMisses: 5 });
  });

  it('TTL 过期后重新调用模型；TTL=0 关闭缓存；env TTL/容量解析', async () => {
    const pool = [item('a'), item('b')];
    const evaluator = jest.fn().mockResolvedValue({ success: true, output: { decisions: [decision('a', true)] }, error: null });
    let clock = 5_000;
    const call = (extra: Partial<ApplyEmergentFeedGateOptions> = {}) => applyEmergentFeedGate({ target, fieldFeed: [], pool, maxKeep: 5, evaluator, recordRun: jest.fn(), mode: 'on', now: () => clock, cacheTtlMs: 1_000, ...extra });
    await call();
    clock += 999;
    const hit = await call();
    expect(hit.run?.cacheHit).toBe(true);
    expect(evaluator).toHaveBeenCalledTimes(1);
    clock += 2;
    const expired = await call();
    expect(evaluator).toHaveBeenCalledTimes(2);
    expect(expired.run?.cacheHit).toBe(false);
    clock = 9_000;
    await call({ cacheTtlMs: 0 });
    await call({ cacheTtlMs: 0 });
    expect(evaluator).toHaveBeenCalledTimes(4);
    // env 驱动：TTL=0 → 关闭缓存（相同入参重复调模型）
    process.env.KC_EMERGENT_FEED_GATE_CACHE_TTL_MS = '0';
    const envOff = (over: Partial<ApplyEmergentFeedGateOptions> = {}) => applyEmergentFeedGate({ target, fieldFeed: [], pool, maxKeep: 5, evaluator, recordRun: jest.fn(), mode: 'on', ...over });
    await envOff();
    await envOff();
    expect(evaluator).toHaveBeenCalledTimes(6);
    delete process.env.KC_EMERGENT_FEED_GATE_CACHE_TTL_MS;
    expect(resolveEmergentFeedGateCacheTtlMs(undefined)).toBe(600_000);
    expect(resolveEmergentFeedGateCacheTtlMs('60000')).toBe(60_000);
    expect(resolveEmergentFeedGateCacheTtlMs('0')).toBe(0);
    expect(resolveEmergentFeedGateCacheTtlMs('oops')).toBe(600_000);
    expect(resolveEmergentFeedGateCacheMaxEntries(undefined)).toBe(50);
    expect(resolveEmergentFeedGateCacheMaxEntries('2')).toBe(2);
    expect(resolveEmergentFeedGateCacheMaxEntries('0')).toBe(0);
    expect(resolveEmergentFeedGateCacheMaxEntries('-1')).toBe(0);
  });

  it('容量上限：超过 cacheMaxEntries 淘汰最久未使用条目（LRU）', async () => {
    const evaluator = jest.fn().mockResolvedValue({ success: true, output: { decisions: [decision('a', true)] }, error: null });
    let clock = 1_000;
    const mk = (stage: number) => applyEmergentFeedGate({
      target: { ...target, stageNumber: stage }, fieldFeed: [], pool: [item('a'), item('b')], maxKeep: 5, evaluator,
      recordRun: jest.fn(), mode: 'on', now: () => clock, cacheTtlMs: 60_000, cacheMaxEntries: 2,
    });
    await mk(1); clock += 10;
    await mk(2); clock += 10;
    await mk(3);
    expect(evaluator).toHaveBeenCalledTimes(3);
    expect(getEmergentFeedGateMetrics().cacheEntries).toBe(2);
    clock += 10;
    await mk(1); // stage 1 已被淘汰 → miss
    expect(evaluator).toHaveBeenCalledTimes(4);
    clock += 10;
    await mk(3); // stage 3 仍在 → hit
    expect(evaluator).toHaveBeenCalledTimes(4);
  });

  it('超时不写缓存（下次重新调用）；超时回退 fieldFeed、run.timedOut/error、计 metrics；shadow/on 都不改 feed', async () => {
    jest.useFakeTimers();
    const pool = [item('a'), item('b')];
    const fieldFeed = [pool[0]];
    const evaluator = jest.fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce({ success: true, output: { decisions: [decision('a', true), decision('b', false)] }, error: null });
    const recordRun = jest.fn();
    const pending = applyEmergentFeedGate({ target, fieldFeed, pool, maxKeep: 5, evaluator, recordRun, mode: 'on', deadlineMs: 20, cacheTtlMs: 60_000 });
    await jest.advanceTimersByTimeAsync(20);
    const timedOut = await pending;
    expect(timedOut.candidates).toBe(fieldFeed);
    expect(timedOut.applied).toBe(false);
    expect(timedOut.run).toMatchObject({
      ok: false, timedOut: true, error: EMERGENT_FEED_GATE_TIMEOUT_ERROR, deadlineMs: 20,
      cacheHit: false, applied: false, appliedCandidateIds: [], anchorNodeCount: 0,
    });
    expect(timedOut.run?.durationMs).toBeGreaterThanOrEqual(20);
    expect(timedOut.run?.cacheKey).toBeTruthy();
    expect(recordRun).toHaveBeenCalledTimes(1);
    // 同入参重试：超时未缓存 → 重新调用 evaluator；这次成功且写缓存
    const retried = await applyEmergentFeedGate({ target, fieldFeed, pool, maxKeep: 5, evaluator, recordRun, mode: 'on', deadlineMs: 20, cacheTtlMs: 60_000 });
    expect(evaluator).toHaveBeenCalledTimes(2);
    expect(retried.applied).toBe(true);
    expect(retried.candidates.map((c) => c.candidateId)).toEqual(['a']);
    expect(retried.run).toMatchObject({ ok: true, timedOut: false, cacheHit: false, deadlineMs: 20 });
    expect(getEmergentFeedGateMetrics()).toMatchObject({
      evaluations: 2, successes: 1, failures: 1, timeouts: 1, cacheHits: 0, cacheMisses: 2, cacheEntries: 1,
    });
    expect(getEmergentFeedGateMetrics().p50DurationMs).not.toBeNull();
    expect(getEmergentFeedGateMetrics().p95DurationMs).not.toBeNull();
  });

  it('shadow 超时同样回退 fieldFeed 并记 run.timedOut；失败（success:false）不写缓存', async () => {
    jest.useFakeTimers();
    const pool = [item('a'), item('b')];
    const fieldFeed = [pool[1]];
    const never: EmergentFeedGateEvaluator = jest.fn(() => new Promise(() => {}));
    const pending = applyEmergentFeedGate({ target, fieldFeed, pool, maxKeep: 5, evaluator: never, recordRun: jest.fn(), mode: 'shadow', deadlineMs: 15, cacheTtlMs: 60_000 });
    await jest.advanceTimersByTimeAsync(15);
    const timedOut = await pending;
    expect(timedOut.candidates).toBe(fieldFeed);
    expect(timedOut.applied).toBe(false);
    expect(timedOut.run).toMatchObject({ ok: false, timedOut: true, error: EMERGENT_FEED_GATE_TIMEOUT_ERROR, mode: 'shadow' });
    expect(getEmergentFeedGateMetrics()).toMatchObject({ evaluations: 1, cacheHits: 0, successes: 0, failures: 1, timeouts: 1, cacheEntries: 0 });
    jest.useRealTimers();
    // 失败不缓存：第一次 success:false，第二次成功 → evaluator 被调 2 次
    resetEmergentFeedGateRuntimeForTests();
    const flaky = jest.fn()
      .mockResolvedValueOnce({ success: false, error: { message: 'gate down' }, debug: {} })
      .mockResolvedValueOnce({ success: true, output: { decisions: [decision('a', true)] }, error: null });
    const r1 = await applyEmergentFeedGate({ target, fieldFeed, pool, maxKeep: 5, evaluator: flaky, recordRun: jest.fn(), mode: 'on', cacheTtlMs: 60_000 });
    expect(r1.run).toMatchObject({ ok: false, error: 'gate down', cacheHit: false });
    const r2 = await applyEmergentFeedGate({ target, fieldFeed, pool, maxKeep: 5, evaluator: flaky, recordRun: jest.fn(), mode: 'on', cacheTtlMs: 60_000 });
    expect(flaky).toHaveBeenCalledTimes(2);
    expect(r2.run).toMatchObject({ ok: true, cacheHit: false });
    expect(getEmergentFeedGateMetrics()).toMatchObject({ evaluations: 2, successes: 1, failures: 1, timeouts: 0, cacheEntries: 1 });
  });

  it('耗时指标 p50/p95/max 按非缓存模型调用样本统计（nearest-rank）', async () => {
    let clock = 0;
    const durations = [40, 80, 20];
    let idx = 0;
    const evaluator = jest.fn(async () => {
      clock += durations[idx];
      idx += 1;
      return { success: true, output: { decisions: [decision('a', true)] }, error: null };
    });
    for (const stage of [1, 2, 3]) {
      await applyEmergentFeedGate({ target: { ...target, stageNumber: stage }, fieldFeed: [], pool: [item('a'), item('b')], maxKeep: 5, evaluator, recordRun: jest.fn(), mode: 'on', now: () => clock });
    }
    const m = getEmergentFeedGateMetrics();
    expect(m).toMatchObject({ evaluations: 3, successes: 3, failures: 0, timeouts: 0, durationSampleCount: 3, maxDurationMs: 80 });
    expect(m.p50DurationMs).toBe(40);
    expect(m.p95DurationMs).toBe(80);
  });

  it('默认 persist：learner_evidence gate-run 行 payload 含 A2 字段（deadlineMs/durationMs/timedOut/cacheHit/cacheKey）', async () => {
    const pool = [item('a'), item('b')];
    const evaluator = jest.fn().mockResolvedValue({ success: true, output: { decisions: [decision('a', true), decision('b', false)] }, debug: { model: 'gm', promptCallId: 'pcl_p' }, error: null });
    const result = await applyEmergentFeedGate({ target, fieldFeed: [pool[0]], pool, maxKeep: 5, evaluator, mode: 'shadow', userId: 'user-1' });
    expect(result.run?.ok).toBe(true);
    expect(mockEvidenceCreate).toHaveBeenCalledTimes(1);
    const data = mockEvidenceCreate.mock.calls[0][0].data as { payload: string; evidenceType: string; userId: string };
    expect(data.evidenceType).toBe(EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY);
    const payload = JSON.parse(data.payload) as Record<string, unknown>;
    expect(payload).toMatchObject({
      schema: EMERGENT_KC_FEED_GATE_RUN_SCHEMA, ok: true, mode: 'shadow', deadlineMs: 25_000, timedOut: false,
      cacheHit: false, cacheSourceGateRunId: null, cacheKey: expect.any(String), anchorNodeCount: 0,
    });
    expect(typeof payload.durationMs).toBe('number');
  });
});

describe('A7 loadEmergentFeedGateAnchorNodes：path/stage 收窄（≤30，身份/图拓扑，不做 label 匹配）', () => {
  const mockConceptRows = () => {
    mockConceptsFindMany.mockImplementation(async (args: { where?: { originPathId?: string; id?: { in?: string[] } } }) => {
      if (args.where?.originPathId) return [{ id: 'cpt_origin' }];
      return (args.where?.id?.in ?? []).map((id) => ({ id, canonicalLabel: 'L:' + id }));
    });
  };

  it('检索顺序：stage 核心 KC（milestone+子任务）→ stage 邻接边 → 其它路径边 → 其它 stage → 本路径概念；查询全部带身份条件', async () => {
    mockMilestonesFindMany.mockResolvedValue([
      { id: 'ms-1', stageNumber: 1, conceptId: 'cpt_core1' },
      { id: 'ms-2', stageNumber: 2, conceptId: 'cpt_core2' },
      { id: 'ms-3', stageNumber: 3, conceptId: 'cpt_core3' },
    ]);
    mockSubtasksFindMany.mockResolvedValue([{ conceptId: 'cpt_sub2' }, { conceptId: 'cpt_sub2' }, { conceptId: null }]);
    mockEdgesFindMany.mockResolvedValue([
      { fromConceptId: 'cpt_core2', toConceptId: 'cpt_near' },
      { fromConceptId: 'cpt_farA', toConceptId: 'cpt_farB' },
      { fromConceptId: 'cpt_near', toConceptId: 'cpt_farC' },
    ]);
    mockConceptRows();
    const nodes = await loadEmergentFeedGateAnchorNodes('u1', { pathId: ' path-1 ', stageNumber: 2 });
    expect(nodes.map((n) => n.id)).toEqual([
      'cpt_core2', 'cpt_sub2', 'cpt_near', 'cpt_farA', 'cpt_farB', 'cpt_farC', 'cpt_core1', 'cpt_core3', 'cpt_origin',
    ]);
    expect(nodes.every((n) => n.label === 'L:' + n.id)).toBe(true);
    const milestoneArgs = mockMilestonesFindMany.mock.calls[0][0] as { where: Record<string, unknown>; orderBy: unknown; take: number };
    expect(milestoneArgs.where).toEqual({ learningPathId: 'path-1' });
    expect(milestoneArgs.orderBy).toEqual({ stageNumber: 'asc' });
    expect(mockSubtasksFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { milestoneId: { in: ['ms-2'] } } }));
    expect((mockEdgesFindMany.mock.calls[0][0] as { where: Record<string, unknown> }).where).toEqual({
      userId: 'u1', pathId: 'path-1', relation: { in: ['prerequisite', 'part_of'] },
    });
    expect((mockConceptsFindMany.mock.calls[0][0] as { where: Record<string, unknown> }).where).toEqual({ userId: 'u1', originPathId: 'path-1' });
    const resolveArgs = mockConceptsFindMany.mock.calls[1][0] as { where: { userId: string; id: { in: string[] } }; select: Record<string, unknown> };
    expect(resolveArgs.where.userId).toBe('u1');
    expect(resolveArgs.where.id.in).toEqual([
      'cpt_core2', 'cpt_sub2', 'cpt_near', 'cpt_farA', 'cpt_farB', 'cpt_farC', 'cpt_core1', 'cpt_core3', 'cpt_origin',
    ]);
    // 解析最终节点只按 id 查（不是全用户 concepts take 120）
    expect(resolveArgs.select).toEqual({ id: true, canonicalLabel: true });
  });

  it('硬上限 30；maxNodes 只能下调不能上调；stage 核心 KC 排最前', async () => {
    mockMilestonesFindMany.mockResolvedValue([{ id: 'ms-1', stageNumber: 1, conceptId: 'cpt_core' }]);
    mockSubtasksFindMany.mockResolvedValue([]);
    mockEdgesFindMany.mockResolvedValue(Array.from({ length: 60 }, (_, i) => ({ fromConceptId: `cpt_e${i}`, toConceptId: `cpt_f${i}` })));
    mockConceptRows();
    const nodes = await loadEmergentFeedGateAnchorNodes('u1', { pathId: 'p', stageNumber: 1 });
    expect(nodes).toHaveLength(EMERGENT_FEED_GATE_ANCHOR_NODE_LIMIT);
    expect(nodes).toHaveLength(30);
    expect(nodes[0].id).toBe('cpt_core');
    const resolveCall = mockConceptsFindMany.mock.calls.find((call) => {
      const where = (call[0] as { where?: { id?: { in?: unknown } } }).where;
      return Array.isArray(where?.id?.in);
    });
    expect(resolveCall).toBeTruthy();
    const resolveArgs = resolveCall?.[0] as { where: { id: { in: string[] } } };
    expect(resolveArgs.where.id.in).toHaveLength(30);
    mockConceptsFindMany.mockClear();
    const few = await loadEmergentFeedGateAnchorNodes('u1', { pathId: 'p', stageNumber: 1, maxNodes: 5 });
    expect(few).toHaveLength(5);
    const fewCall = mockConceptsFindMany.mock.calls.find((call) => {
      const where = (call[0] as { where?: { id?: { in?: unknown } } }).where;
      return Array.isArray(where?.id?.in);
    });
    const fewArgs = fewCall?.[0] as { where: { id: { in: string[] } } };
    expect(fewArgs.where.id.in).toHaveLength(5);
    mockConceptsFindMany.mockClear();
    const clamped = await loadEmergentFeedGateAnchorNodes('u1', { pathId: 'p', stageNumber: 1, maxNodes: 999 });
    expect(clamped).toHaveLength(30);
  });

  it('无 pathId：不退化成全用户 concepts，只读 user 级图边端点（≤30）', async () => {
    mockEdgesFindMany.mockResolvedValue([{ fromConceptId: 'cpt_x', toConceptId: 'cpt_y' }]);
    mockConceptRows();
    const nodes = await loadEmergentFeedGateAnchorNodes('u1');
    expect(nodes.map((n) => n.id)).toEqual(['cpt_x', 'cpt_y']);
    expect((mockEdgesFindMany.mock.calls[0][0] as { where: Record<string, unknown> }).where).toEqual({
      userId: 'u1', scope: 'user', relation: { in: ['prerequisite', 'part_of'] },
    });
    expect(mockMilestonesFindMany).not.toHaveBeenCalled();
    expect((mockConceptsFindMany.mock.calls[0][0] as { where: Record<string, unknown> }).where).toEqual({ userId: 'u1', id: { in: ['cpt_x', 'cpt_y'] } });
  });

  it('path 尚无 milestone/边/origin 节点 → 回退用户级图边（仍 ≤30，不是全量 concepts）', async () => {
    mockEdgesFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ fromConceptId: 'cpt_x', toConceptId: 'cpt_y' }]);
    mockConceptsFindMany.mockImplementation(async (args: { where?: { originPathId?: string; id?: { in?: string[] } } }) => {
      if (args.where?.originPathId) return [];
      return (args.where?.id?.in ?? []).map((id) => ({ id, canonicalLabel: 'L:' + id }));
    });
    const nodes = await loadEmergentFeedGateAnchorNodes('u1', { pathId: 'p-empty', stageNumber: 2 });
    expect(mockEdgesFindMany).toHaveBeenCalledTimes(2);
    expect((mockEdgesFindMany.mock.calls[1][0] as { where: Record<string, unknown> }).where.scope).toBe('user');
    expect(nodes.map((n) => n.id)).toEqual(['cpt_x', 'cpt_y']);
  });

  it('缺 concept 行/空 label 的 id 跳过（不猜 label、不按 label 匹配），保留其余顺序', async () => {
    mockMilestonesFindMany.mockResolvedValue([{ id: 'ms-1', stageNumber: 1, conceptId: 'cpt_core' }]);
    mockSubtasksFindMany.mockResolvedValue([]);
    mockEdgesFindMany.mockResolvedValue([{ fromConceptId: 'cpt_core', toConceptId: 'cpt_missing' }]);
    mockConceptsFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'cpt_core', canonicalLabel: '  核心名  ' },
        { id: 'cpt_missing', canonicalLabel: '   ' },
        { id: 'cpt_other_same_label', canonicalLabel: '核心名' },
      ]);
    const nodes = await loadEmergentFeedGateAnchorNodes('u1', { pathId: 'p', stageNumber: 1 });
    expect(nodes).toEqual([{ id: 'cpt_core', label: '核心名' }]);
    const resolveArgs = mockConceptsFindMany.mock.calls[1][0] as { where: { id: { in: string[] } } };
    expect(resolveArgs.where.id.in).toEqual(['cpt_core', 'cpt_missing']);
    expect(resolveArgs.where.id.in).not.toContain('cpt_other_same_label');
  });

  it('DB 读取失败 best-effort 返回 []（不抛，gate 仍可判 keep/duplicate）', async () => {
    mockMilestonesFindMany.mockRejectedValue(new Error('db down'));
    await expect(loadEmergentFeedGateAnchorNodes('u1', { pathId: 'p' })).resolves.toEqual([]);
    await expect(loadEmergentFeedGateAnchorNodes('   ')).resolves.toEqual([]);
  });
});

describe('A8 loadLatestEmergentFeedGateDecisions：从 gate-run 账本读投影（keep/duplicateOf/anchorNodeId）', () => {
  const runRecord = (over: Record<string, unknown> = {}) => ({
    schema: EMERGENT_KC_FEED_GATE_RUN_SCHEMA,
    gateRunId: 'run-1', mode: 'shadow', targetKind: 'stage', pathId: 'path-1', stageNumber: 2,
    ok: true, applied: false, error: null, model: 'gm', promptCallId: 'pcl', candidatePoolCount: 2, anchorNodeCount: 3,
    fieldFeedCandidateIds: [], gateKeptCandidateIds: ['a'], appliedCandidateIds: [], droppedDecisionCount: 0,
    decisions: [
      decision('a', true, { anchorNodeId: 'node-1', duplicateOf: null }),
      decision('b', false, { duplicateOf: 'a', anchorNodeId: null }),
    ],
    occurredAt: '2026-12-20T20:00:00.000Z',
    ...over,
  });

  it('按 candidateId 投影最新成功 run 的 keep/duplicateOf/anchorNodeId（含 gateRunId/mode/applied/decidedAt 审计字段）', async () => {
    mockEvidenceFindMany.mockResolvedValue([
      {
        payload: JSON.stringify(runRecord({
          gateRunId: 'run-2', mode: 'on', applied: true, occurredAt: '2026-12-20T20:05:00.000Z',
          decisions: [decision('a', false, { anchorNodeId: 'node-2', duplicateOf: 'b' })],
        })),
        occurredAt: new Date('2026-12-20T20:05:00.000Z'), pathId: 'path-1',
      },
      { payload: JSON.stringify(runRecord()), occurredAt: new Date('2026-12-20T20:00:00.000Z'), pathId: 'path-1' },
    ]);
    const projections = await loadLatestEmergentFeedGateDecisions('u1', { pathId: 'path-1' });
    expect(projections.get('a')).toMatchObject({
      schema: EMERGENT_FEED_GATE_PROJECTION_SCHEMA, gateRunId: 'run-2', mode: 'on', applied: true,
      targetKind: 'stage', stageNumber: 2, pathId: 'path-1', keep: false, duplicateOf: 'b', anchorNodeId: 'node-2',
      decidedAt: '2026-12-20T20:05:00.000Z',
    });
    // 新 run 未再决策的 candidate 沿用其最近一次决策（b）
    expect(projections.get('b')).toMatchObject({ gateRunId: 'run-1', mode: 'shadow', applied: false, keep: false, duplicateOf: 'a', anchorNodeId: null });
    const args = mockEvidenceFindMany.mock.calls[0][0] as { where: Record<string, unknown>; orderBy: unknown; take: number };
    expect(args.where).toEqual({ userId: 'u1', evidenceType: EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY, pathId: 'path-1' });
    expect(args.orderBy).toEqual({ occurredAt: 'desc' });
    expect(args.take).toBe(20);
  });

  it('跳过坏 JSON/ok=false/非本 schema/非法枚举/非对象项；不抛错', async () => {
    mockEvidenceFindMany.mockResolvedValue([
      { payload: 'not-json', occurredAt: new Date(), pathId: 'path-1' },
      { payload: JSON.stringify({ ...runRecord(), gateRunId: 'bad-ok', ok: false }), occurredAt: new Date(), pathId: 'path-1' },
      { payload: JSON.stringify({ ...runRecord(), gateRunId: 'bad-schema', schema: 'other/v1' }), occurredAt: new Date(), pathId: 'path-1' },
      {
        payload: JSON.stringify(runRecord({
          gateRunId: 'run-3', targetKind: 'lesson', stageNumber: null,
          decisions: [
            decision('a', true, { relevance: 'urgent' }),
            null, 'oops',
            decision('c', true, { relevance: 'next_lesson', novelty: 'partial', anchorNodeId: 'node-9' }),
          ],
        })),
        occurredAt: new Date('2026-12-20T20:10:00.000Z'), pathId: 'path-1',
      },
    ]);
    const projections = await loadLatestEmergentFeedGateDecisions('u1', { pathId: 'path-1', limit: 5 });
    expect([...projections.keys()]).toEqual(['c']);
    expect(projections.get('c')).toMatchObject({
      gateRunId: 'run-3', targetKind: 'lesson', stageNumber: null, keep: true, relevance: 'next_lesson', novelty: 'partial', anchorNodeId: 'node-9',
    });
    expect(mockEvidenceFindMany.mock.calls[0][0].take).toBe(5);
  });

  it('无 pathId 时不加 pathId where；空 userId 不查库返回空 map', async () => {
    mockEvidenceFindMany.mockResolvedValue([]);
    await loadLatestEmergentFeedGateDecisions('u1');
    expect((mockEvidenceFindMany.mock.calls[0][0] as { where: Record<string, unknown> }).where).toEqual({
      userId: 'u1', evidenceType: EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY,
    });
    mockEvidenceFindMany.mockClear();
    expect((await loadLatestEmergentFeedGateDecisions('   ')).size).toBe(0);
    expect(mockEvidenceFindMany).not.toHaveBeenCalled();
  });
});
describe('A12 observeEmergentCaptureRaceMetric：session 已结束但候选/判决尚未落地的竞态观察（只读）', () => {
  const NOW = new Date('2026-12-21T00:00:00.000Z');
  const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60 * 1000);
  const sessionRow = (id: string, minutes: number) => ({ id, endTime: minutesAgo(minutes) });

  it('按 sessionId 身份集合区分：有候选 / 有 run 判决（含 empty/unavailable）/ 既无候选又无判决（pending），超 grace 记 stale', async () => {
    mockTeachingSessionsFindMany.mockResolvedValue([
      sessionRow('s1', 10), sessionRow('s2', 1), sessionRow('s3', 20), sessionRow('s4', 30),
    ]);
    mockEvidenceFindMany.mockResolvedValue([
      { sessionId: 's1', evidenceType: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY },
      { sessionId: 's4', evidenceType: EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY },
    ]);
    const metric = await observeEmergentCaptureRaceMetric({ userId: 'u1', pathId: ' path-1 ', now: NOW });
    expect(metric).toMatchObject({
      schema: EMERGENT_CAPTURE_RACE_SCHEMA, userId: 'u1', pathId: 'path-1',
      measuredAt: '2026-12-21T00:00:00.000Z', lookbackMs: 6 * 60 * 60 * 1000, pendingAfterMs: 5 * 60 * 1000,
      endedTutorSessions: 4, withCandidates: 1, withRunVerdict: 1,
      pendingCapture: 2, stalePendingCapture: 1,
      pendingSessionIds: ['s2', 's3'], stalePendingSessionIds: ['s3'],
    });
    const sessionArgs = mockTeachingSessionsFindMany.mock.calls[0][0] as { where: Record<string, unknown>; select: unknown; orderBy: unknown; take: number };
    expect(sessionArgs.where).toEqual({
      userId: 'u1', learningPathId: 'path-1', status: 'completed', mode: 'tutor',
      endTime: { gte: new Date(NOW.getTime() - 6 * 60 * 60 * 1000), lte: NOW },
    });
    expect(sessionArgs.select).toEqual({ id: true, endTime: true });
    expect(sessionArgs.orderBy).toEqual({ endTime: 'desc' });
    expect(sessionArgs.take).toBe(200);
    const evidenceArgs = mockEvidenceFindMany.mock.calls[0][0] as { where: Record<string, unknown>; take: number };
    expect(evidenceArgs.where).toEqual({
      userId: 'u1', sessionId: { in: ['s1', 's2', 's3', 's4'] },
      evidenceType: { in: [EMERGENT_KC_CANDIDATE_EVIDENCE_KEY, EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY] },
    });
    expect(evidenceArgs.take).toBe(2000);
  });

  it('没有已结束课时返回全 0 且不再查 evidence；不传 pathId 时 where 无 learningPathId', async () => {
    mockTeachingSessionsFindMany.mockResolvedValue([]);
    const metric = await observeEmergentCaptureRaceMetric({ userId: 'u1', now: NOW });
    expect(metric).toMatchObject({ endedTutorSessions: 0, withCandidates: 0, withRunVerdict: 0, pendingCapture: 0, stalePendingCapture: 0, pendingSessionIds: [] });
    expect(mockEvidenceFindMany).not.toHaveBeenCalled();
    expect((mockTeachingSessionsFindMany.mock.calls[0][0] as { where: Record<string, unknown> }).where).not.toHaveProperty('learningPathId');
  });

  it('env 可配回看窗口/grace；空 userId 不查库返回空指标', async () => {
    mockTeachingSessionsFindMany.mockResolvedValue([sessionRow('s_old', 20), sessionRow('s_new', 0.5)]);
    mockEvidenceFindMany.mockResolvedValue([]);
    process.env.KC_EMERGENT_CAPTURE_RACE_LOOKBACK_MS = '3600000';
    process.env.KC_EMERGENT_CAPTURE_RACE_PENDING_AFTER_MS = '60000';
    const metric = await observeEmergentCaptureRaceMetric({ userId: 'u1', now: NOW });
    expect(metric.lookbackMs).toBe(3_600_000);
    expect(metric.pendingAfterMs).toBe(60_000);
    expect(metric.pendingCapture).toBe(2);
    expect(metric.stalePendingCapture).toBe(1);
    expect(metric.stalePendingSessionIds).toEqual(['s_old']);
    const where = (mockTeachingSessionsFindMany.mock.calls[0][0] as { where: { endTime: { gte: Date } } }).where;
    expect(where.endTime.gte).toEqual(new Date(NOW.getTime() - 3_600_000));
    mockTeachingSessionsFindMany.mockClear();
    mockEvidenceFindMany.mockClear();
    const empty = await observeEmergentCaptureRaceMetric({ userId: '   ', now: NOW });
    expect(empty.endedTutorSessions).toBe(0);
    expect(mockTeachingSessionsFindMany).not.toHaveBeenCalled();
    expect(mockEvidenceFindMany).not.toHaveBeenCalled();
  });

  it('logEmergentCaptureRaceMetric best-effort：DB 失败返回 null 不抛（不影响 stage 设计/开课）', async () => {
    mockTeachingSessionsFindMany.mockRejectedValue(new Error('sessions db down'));
    await expect(logEmergentCaptureRaceMetric({ userId: 'u1' })).resolves.toBeNull();
  });

  it('logEmergentCaptureRaceMetric 正常返回指标（含只读观察出的 pending）', async () => {
    mockTeachingSessionsFindMany.mockResolvedValue([sessionRow('s1', 1)]);
    mockEvidenceFindMany.mockResolvedValue([]);
    const metric = await logEmergentCaptureRaceMetric({ userId: 'u1', pathId: 'path-1', now: NOW });
    expect(metric).toMatchObject({ endedTutorSessions: 1, pendingCapture: 1, stalePendingCapture: 0 });
  });
});
