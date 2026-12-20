import {
  applyEmergentFeedGate,
  resolveEmergentFeedGateMode,
  EMERGENT_KC_FEED_GATE_RUN_SCHEMA,
  type EmergentFeedGateRunRecord,
} from '../emergent-kc-feed-gate-feed';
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
