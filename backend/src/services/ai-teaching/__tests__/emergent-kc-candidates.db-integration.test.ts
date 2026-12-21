/**
 * A4 / A8 / A12 真实 DB（jest-isolate-db 进程专用隔离 SQLite，已迁移空库）集成测试。
 *
 * 覆盖：
 * - accepted → 重跑 label 漂移 supersede（旧候选真被删、新候选真写入）；
 * - 显式 empty 清旧集且不影响其它 session；
 * - all_dropped / unavailable 保留旧集（fail-open），run 账本逐次落库（empty/all_dropped/unavailable/accepted + dropReasons）；
 * - all_dropped → 重试成功替换旧集；同 label 重跑幂等（eventId/candidateId 复用，不产生重复行）；
 * - A8 端到端：capture → shadow gate run 真落库 → graph 读投影用 gate anchorNodeId，候选原文不被改写；on 命中缓存应用 keep；
 * - A12 detached-capture 竞态指标：真实 teaching_sessions + learner_evidence 计算 pending/stale。
 * 只读写本文件自建 userId/sessionId 的数据，beforeEach/afterAll 清理。
 */
import prisma from '../../../config/database';
import {
  buildEmergentCandidateFeed,
  captureEmergentKcCandidatesForSession,
  selectEmergentCandidatesForFeedFromRows,
  EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
  EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY,
  type ExtractEmergentCandidatesArgs,
} from '../emergent-kc-candidates';
import { listEmergentCandidateGraph } from '../../learner/emergent-candidate-graph.service';
import {
  applyEmergentFeedGate,
  resetEmergentFeedGateRuntimeForTests,
  EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY,
  observeEmergentCaptureRaceMetric,
} from '../../../utils/emergent-kc-feed-gate-feed';

const USERS = ['u_db_emergent_a', 'u_db_emergent_b', 'u_db_emergent_c'] as const;
const [USER_A, USER_B, USER_C] = USERS;

async function cleanupAll(): Promise<void> {
  await prisma.learner_evidence.deleteMany({ where: { userId: { in: [...USERS] } } });
  await prisma.teaching_sessions.deleteMany({ where: { userId: { in: [...USERS] } } });
  await prisma.users.deleteMany({ where: { id: { in: [...USERS] } } });
}

function sessionArgs(
  sessionId: string,
  userId: string,
  pathId: string,
  over: Partial<ExtractEmergentCandidatesArgs> = {},
): ExtractEmergentCandidatesArgs {
  return {
    session: { id: sessionId, userId, learningPathId: pathId, taskId: `${pathId}-task`, mode: 'tutor' },
    lessonContract: { coreKcs: [{ kcId: 'kc-1', name: '原计划KC' }] },
    context: { taskKcs: [{ kcId: 'kc-1', name: '原计划KC' }] },
    knowledgeState: [],
    wrapup: { summary: { knowledgeItems: [] } },
    parkingLot: [],
    messages: [{ id: 501, role: 'user', content: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现。' }],
    occurredAt: new Date('2026-12-20T08:00:00.000Z'),
    ...over,
  };
}

function semanticCandidate(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label: '迎角改变流场的因果顺序',
    claim: '先有迎角改变流场，速度差和压强差才跟着出现',
    kind: 'new_knowledge_point',
    source: 'learner_summary',
    actor: 'learner',
    evidenceMessageId: 501,
    quote: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现',
    quoteSource: 'learner_message',
    relation: 'new_claim',
    novelty: 'novel',
    relevance: 'next_stage',
    anchorKc: '原计划KC',
    confidence: 0.86,
    rationale: '与仍在学的升力因果顺序说法不同',
    ...over,
  };
}

function extractorReturning(candidates: Record<string, unknown>[], over: Record<string, unknown> = {}) {
  return jest.fn().mockResolvedValue({
    ok: true, model: 'deepseek-test-model', candidates,
    rawCandidateCount: candidates.length, droppedCandidateCount: 0, dropReasons: {},
    ...over,
  });
}

function extractorThrowing(message: string) {
  return jest.fn().mockRejectedValue(new Error(message));
}

async function candidateRows(sessionId: string) {
  return prisma.learner_evidence.findMany({
    where: { sessionId, evidenceType: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY },
    orderBy: { occurredAt: 'desc' },
  });
}

async function runRows(sessionId: string) {
  return prisma.learner_evidence.findMany({
    where: { sessionId, evidenceType: EMERGENT_KC_CANDIDATE_RUN_EVIDENCE_KEY },
    orderBy: { occurredAt: 'desc' },
  });
}

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 20, 8, minute, 0, 0));

beforeEach(async () => {
  resetEmergentFeedGateRuntimeForTests();
  await cleanupAll();
});

afterAll(async () => {
  await cleanupAll();
  await prisma.$disconnect();
});

describe('A4 真实 DB：accepted / empty / all_dropped / unavailable / 重试 与 run 判决账本', () => {
  it('accepted → label 漂移重跑：真实 DB 用最新成功集替换旧候选；run 账本逐次落库；graph 读到最新候选', async () => {
    const args = sessionArgs('sess-db-a1', USER_A, 'path-db-a1');
    const oldRun = await captureEmergentKcCandidatesForSession(args, {
      semanticExtractor: extractorReturning([semanticCandidate({ label: '旧说法一' }), semanticCandidate({ label: '旧说法二' })]),
      extractionRunId: 'run-db-old',
    });
    expect(oldRun.extractionStatus).toBe('accepted');
    expect((await candidateRows('sess-db-a1')).map((row) => JSON.parse(row.payload).label).sort())
      .toEqual(['旧说法一', '旧说法二'].sort());

    const newRun = await captureEmergentKcCandidatesForSession(
      { ...args, occurredAt: at(1) },
      { semanticExtractor: extractorReturning([semanticCandidate({ label: '新说法' })]), extractionRunId: 'run-db-new' },
    );
    expect(newRun.extractionStatus).toBe('accepted');
    const after = await candidateRows('sess-db-a1');
    expect(after).toHaveLength(1);
    expect(JSON.parse(after[0].payload)).toMatchObject({ label: '新说法', extractionRunId: 'run-db-new' });

    const runs = await runRows('sess-db-a1');
    expect(runs).toHaveLength(2);
    expect(JSON.parse(runs[0].payload)).toMatchObject({ runId: 'run-db-new', extractionStatus: 'accepted', acceptedCandidateCount: 1, model: 'deepseek-test-model' });
    expect(JSON.parse(runs[1].payload)).toMatchObject({ runId: 'run-db-old', extractionStatus: 'accepted', acceptedCandidateCount: 2 });

    // graph overlay 读真实候选：旧集不再出现，anchorKc 精确映射仍生效；无 gate 决策 → 旧 20 字段形状
    const overlay = await listEmergentCandidateGraph(USER_A, {
      pathId: 'path-db-a1',
      anchorNodes: [{ id: 'cpt_plan', label: '原计划KC' }],
    });
    expect(overlay.map((item) => item.label)).toEqual(['新说法']);
    expect(overlay[0]).toMatchObject({ anchorNodeId: 'cpt_plan', anchorNodeLabel: '原计划KC' });
    expect(overlay[0]).not.toHaveProperty('anchorSource');
    expect(overlay[0]).not.toHaveProperty('gate');
  });

  it('显式 empty：真实 DB 清掉本 session 旧候选、保留其它 session；run 账本记 empty；被清空的课在 graph 不再出现', async () => {
    const a = sessionArgs('sess-db-a2', USER_A, 'path-db-a2');
    const b = sessionArgs('sess-db-b2', USER_A, 'path-db-a2');
    await captureEmergentKcCandidatesForSession(a, { semanticExtractor: extractorReturning([semanticCandidate({ label: 'A2候选' })]), extractionRunId: 'run-a2-seed' });
    await captureEmergentKcCandidatesForSession(b, { semanticExtractor: extractorReturning([semanticCandidate({ label: 'B2候选' })]), extractionRunId: 'run-b2-seed' });
    expect(await candidateRows('sess-db-b2')).toHaveLength(1);

    const empty = await captureEmergentKcCandidatesForSession(
      { ...a, occurredAt: at(5) },
      { semanticExtractor: extractorReturning([]), extractionRunId: 'run-a2-empty' },
    );
    expect(empty.extractionStatus).toBe('empty');
    expect(await candidateRows('sess-db-a2')).toHaveLength(0);
    expect(await candidateRows('sess-db-b2')).toHaveLength(1); // 其它 session 不受影响
    const runs = await runRows('sess-db-a2');
    expect(runs).toHaveLength(2);
    expect(JSON.parse(runs[0].payload)).toMatchObject({
      runId: 'run-a2-empty', extractionStatus: 'empty', rawCandidateCount: 0, acceptedCandidateCount: 0, droppedCandidateCount: 0,
    });
    const overlay = await listEmergentCandidateGraph(USER_A, {
      pathId: 'path-db-a2', anchorNodes: [{ id: 'cpt_plan', label: '原计划KC' }],
    });
    expect(overlay.map((item) => item.label)).toEqual(['B2候选']);
  });

  it('all_dropped：真实 DB 保留旧候选（不被坏输出清空），run 账本记 all_dropped + dropReasons；首次 all_dropped 不产生候选', async () => {
    const args = sessionArgs('sess-db-a3', USER_A, 'path-db-a3');
    await captureEmergentKcCandidatesForSession(args, {
      semanticExtractor: extractorReturning([semanticCandidate({ label: '旧候选保留' })]), extractionRunId: 'run-db-a3-keep',
    });
    const dropped = await captureEmergentKcCandidatesForSession(
      { ...args, occurredAt: at(3) },
      {
        semanticExtractor: jest.fn().mockResolvedValue({
          ok: true, model: 'm', candidates: [], rawCandidateCount: 2, droppedCandidateCount: 2,
          dropReasons: { invalid_enum: 1, quote_not_found: 1 },
        }),
        extractionRunId: 'run-db-a3-drop',
      },
    );
    expect(dropped.extractionStatus).toBe('all_dropped');
    expect(dropped.dropReasons).toEqual({ invalid_enum: 1, quote_not_found: 1 });
    const kept = await candidateRows('sess-db-a3');
    expect(kept).toHaveLength(1);
    expect(JSON.parse(kept[0].payload)).toMatchObject({ label: '旧候选保留', extractionRunId: 'run-db-a3-keep' });
    const runs = await runRows('sess-db-a3');
    expect(runs).toHaveLength(2);
    expect(JSON.parse(runs[0].payload)).toMatchObject({
      runId: 'run-db-a3-drop', extractionStatus: 'all_dropped', rawCandidateCount: 2, acceptedCandidateCount: 0,
      droppedCandidateCount: 2, dropReasons: { invalid_enum: 1, quote_not_found: 1 },
    });

    // 首次 all_dropped（无旧集）：不写候选、run 仍有一行
    const fresh = sessionArgs('sess-db-a3-first', USER_A, 'path-db-a3');
    const firstDrop = await captureEmergentKcCandidatesForSession(fresh, {
      semanticExtractor: jest.fn().mockResolvedValue({ ok: true, model: 'm', candidates: [], rawCandidateCount: 1, droppedCandidateCount: 1, dropReasons: { missing_quote: 1 } }),
      extractionRunId: 'run-db-a3-first-drop',
    });
    expect(firstDrop.extractionStatus).toBe('all_dropped');
    expect(await candidateRows('sess-db-a3-first')).toHaveLength(0);
    expect(JSON.parse((await runRows('sess-db-a3-first'))[0].payload)).toMatchObject({ extractionStatus: 'all_dropped', rawCandidateCount: 1, dropReasons: { missing_quote: 1 } });
  });

  it('unavailable：真实 DB 失败保留旧集并写 unavailable run；随后重试成功替换旧集；首次 unavailable 0 候选 + run 行', async () => {
    const args = sessionArgs('sess-db-a4', USER_A, 'path-db-a4');
    await captureEmergentKcCandidatesForSession(args, {
      semanticExtractor: extractorReturning([semanticCandidate({ label: '旧集候选' })]), extractionRunId: 'run-db-a4-seed',
    });
    const failed = await captureEmergentKcCandidatesForSession(
      { ...args, occurredAt: at(4) },
      { semanticExtractor: extractorThrowing('gateway down'), extractionRunId: 'run-db-a4-unavail' },
    );
    expect(failed.extractionStatus).toBe('unavailable');
    expect(failed.extractionMethod).toBe('unavailable');
    const kept = await candidateRows('sess-db-a4');
    expect(kept).toHaveLength(1);
    expect(JSON.parse(kept[0].payload).extractionRunId).toBe('run-db-a4-seed');
    const runs = await runRows('sess-db-a4');
    expect(runs).toHaveLength(2);
    expect(JSON.parse(runs[0].payload)).toMatchObject({
      runId: 'run-db-a4-unavail', extractionStatus: 'unavailable', extractionMethod: 'unavailable',
      model: null, rawCandidateCount: 0, acceptedCandidateCount: 0,
    });

    // 重试成功（模拟 all_dropped/unavailable 后的下一次尝试）→ 替换旧集
    const retried = await captureEmergentKcCandidatesForSession(
      { ...args, occurredAt: at(5) },
      { semanticExtractor: extractorReturning([semanticCandidate({ label: '重试成功新候选' })]), extractionRunId: 'run-db-a4-retry' },
    );
    expect(retried.extractionStatus).toBe('accepted');
    const after = await candidateRows('sess-db-a4');
    expect(after).toHaveLength(1);
    expect(JSON.parse(after[0].payload)).toMatchObject({ label: '重试成功新候选', extractionRunId: 'run-db-a4-retry' });
    expect(await runRows('sess-db-a4')).toHaveLength(3);

    const fresh = sessionArgs('sess-db-a4-first', USER_A, 'path-db-a4');
    const firstFail = await captureEmergentKcCandidatesForSession(fresh, {
      semanticExtractor: extractorThrowing('timeout'), extractionRunId: 'run-db-a4-first-fail',
    });
    expect(firstFail.extractionStatus).toBe('unavailable');
    expect(await candidateRows('sess-db-a4-first')).toHaveLength(0);
    expect(JSON.parse((await runRows('sess-db-a4-first'))[0].payload)).toMatchObject({ extractionStatus: 'unavailable', extractionMethod: 'unavailable' });
  });

  it('同 label 重跑：eventId/candidateId 幂等复用，真实 DB 不产生重复候选行；run 账本每次一行且 payload 取最新', async () => {
    const args = sessionArgs('sess-db-a5', USER_A, 'path-db-a5');
    const first = await captureEmergentKcCandidatesForSession(args, {
      semanticExtractor: extractorReturning([semanticCandidate({ label: '幂等候选' })]), extractionRunId: 'run-db-a5-1',
    });
    const second = await captureEmergentKcCandidatesForSession(
      { ...args, occurredAt: at(6) },
      { semanticExtractor: extractorReturning([semanticCandidate({ label: '幂等候选', claim: '更新后的断言' })]), extractionRunId: 'run-db-a5-2' },
    );
    expect(second.candidateIds).toEqual(first.candidateIds);
    const rows = await candidateRows('sess-db-a5');
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].payload)).toMatchObject({
      candidateId: first.candidateIds[0], claim: '更新后的断言', extractionRunId: 'run-db-a5-2',
    });
    expect(await runRows('sess-db-a5')).toHaveLength(2);
  });
});

describe('A8 真实 DB 端到端：gate run 落账 → graph 读投影用 gate anchorNodeId（候选原文不改写）', () => {
  it('capture → shadow gate run 落库 → graph anchorSource=gate；候选 payload 无 gate 字段；on 命中缓存按 keep 应用', async () => {
    const captured = await captureEmergentKcCandidatesForSession(sessionArgs('sess-db-gate', USER_B, 'path-db-gate'), {
      semanticExtractor: extractorReturning([
        semanticCandidate({ label: '候选一', claim: '候选一断言', anchorKc: null }),
        semanticCandidate({ label: '候选二', claim: '候选二断言', anchorKc: null }),
      ]),
      extractionRunId: 'run-db-gate',
    });
    expect(captured.candidates).toBe(2);
    const [id1, id2] = captured.candidateIds;
    const rawCandidateRows = await candidateRows('sess-db-gate');
    const rowsForFeed = rawCandidateRows.map((row) => ({ payload: row.payload, taskId: row.taskId }));
    const pool = buildEmergentCandidateFeed(rowsForFeed, 100);
    expect(pool.map((item) => item.candidateId).sort()).toEqual([id1, id2].sort());
    const fieldFeed = selectEmergentCandidatesForFeedFromRows(rowsForFeed, { allowedRelevance: ['next_stage'], limit: 5 }).candidates;
    expect(fieldFeed).toHaveLength(2);

    const anchorNodes = [{ id: 'cpt_other', label: '另一个概念' }, { id: 'cpt_plan', label: '原计划KC' }];
    const evaluator = jest.fn().mockResolvedValue({
      success: true, error: null,
      output: { decisions: [
        { candidateId: id1, keep: true, relevance: 'next_stage', novelty: 'novel', duplicateOf: null, anchorNodeId: 'cpt_other', rationale: 'gate 判定保留并挂接', confidence: 0.9 },
        { candidateId: id2, keep: false, relevance: 'next_lesson', novelty: 'partial', duplicateOf: id1, anchorNodeId: null, rationale: '与候选一重复', confidence: 0.7 },
      ] },
      debug: { model: 'gate-test-model', promptCallId: 'pcl_db_gate' },
    });
    const target = { kind: 'stage' as const, pathId: 'path-db-gate', stageNumber: 2, title: '下一阶段设计', stillLearning: [] };
    const shadow = await applyEmergentFeedGate({ target, fieldFeed, pool, maxKeep: 2, anchorNodes, userId: USER_B, mode: 'shadow', evaluator });
    expect(shadow.applied).toBe(false);
    expect(shadow.candidates).toBe(fieldFeed);
    expect(shadow.run).toMatchObject({ ok: true, applied: false, anchorNodeCount: 2, timedOut: false, cacheHit: false, error: null });

    // gate run 账本真实落库（含 A2 字段），shadow 不改 feed
    const gateRows = await prisma.learner_evidence.findMany({
      where: { userId: USER_B, evidenceType: EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY }, orderBy: { occurredAt: 'desc' },
    });
    expect(gateRows).toHaveLength(1);
    const runPayload = JSON.parse(gateRows[0].payload);
    expect(runPayload).toMatchObject({
      schema: 'kc:emergent-feed-gate-run/v1', mode: 'shadow', ok: true, applied: false, anchorNodeCount: 2,
      gateKeptCandidateIds: [id1], cacheHit: false, timedOut: false, deadlineMs: 25_000, error: null,
    });
    expect(runPayload.decisions).toHaveLength(2);

    // graph 消费 gate 读投影：候选一原本 anchorKc=null（无 gate 无法锚定），现用 gate anchorNodeId（按 id 映射图 label）
    const overlay = await listEmergentCandidateGraph(USER_B, { pathId: 'path-db-gate', anchorNodes });
    expect(overlay).toHaveLength(2); // keep=false/duplicateOf 不在 graph 过滤候选
    const o1 = overlay.find((item) => item.candidateId === id1)!;
    expect(o1).toMatchObject({ anchorNodeId: 'cpt_other', anchorNodeLabel: '另一个概念', anchorSource: 'gate', anchorKc: null, label: '候选一', claim: '候选一断言' });
    expect(o1.gate).toMatchObject({
      gateRunId: shadow.run!.gateRunId, mode: 'shadow', applied: false, keep: true, duplicateOf: null,
      anchorNodeId: 'cpt_other', relevance: 'next_stage', novelty: 'novel',
    });
    const o2 = overlay.find((item) => item.candidateId === id2)!;
    expect(o2.anchorNodeId).toBeNull();
    expect(o2.anchorSource).toBeNull();
    expect(o2.gate).toMatchObject({ keep: false, duplicateOf: id1, anchorNodeId: null });

    // 候选 payload 未被 gate 改写：无 gate/duplicateOf 字段；label/claim/quote 保持原文
    const afterCandidateRows = await candidateRows('sess-db-gate');
    expect(afterCandidateRows).toHaveLength(2);
    for (const row of afterCandidateRows) {
      const payload = JSON.parse(row.payload);
      expect(payload.gate).toBeUndefined();
      expect(payload.duplicateOf).toBeUndefined();
      expect(payload.label).toMatch(/^候选[一二]$/);
      expect(payload.claim).toMatch(/^候选[一二]断言$/);
      expect(payload.provenance.quote).toContain('先有迎角改变流场');
    }

    // on 模式同一 evaluator/同一 key → 命中缓存（不再调模型），按 keep 应用（仅候选一）；再写一条 run（cacheHit=true, applied=true）
    const on = await applyEmergentFeedGate({ target, fieldFeed, pool, maxKeep: 2, anchorNodes, userId: USER_B, mode: 'on', evaluator });
    expect(evaluator).toHaveBeenCalledTimes(1);
    expect(on.applied).toBe(true);
    expect(on.candidates.map((item) => item.candidateId)).toEqual([id1]);
    expect(on.run).toMatchObject({ ok: true, applied: true, cacheHit: true, cacheSourceGateRunId: shadow.run!.gateRunId, appliedCandidateIds: [id1] });
    const gateRowsAfter = await prisma.learner_evidence.findMany({ where: { userId: USER_B, evidenceType: EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY } });
    expect(gateRowsAfter).toHaveLength(2);
  });
});

describe('A12 真实 DB：detached-capture 竞态指标（session 已结束 → 候选/判决是否落地）', () => {
  it('有候选 / 有 run 判决 / 无任何落地（pending，超过 grace 记 stale）按真实表计算；path 过滤生效', async () => {
    const now = new Date('2026-12-21T00:00:00.000Z');
    await prisma.users.upsert({
      where: { id: USER_C },
      create: { id: USER_C, email: 'gate-runtime-race@wenflow.test', name: 'Gate Race Test', password: 'x', updatedAt: now },
      update: {},
    });
    const mkSession = (id: string, endedMinutesAgo: number) => prisma.teaching_sessions.create({ data: {
      id, userId: USER_C, taskId: 'task-db-race', learningPathId: 'path-db-race',
      subject: '物理', topic: '量化测试', status: 'completed', mode: 'tutor',
      endTime: new Date(now.getTime() - endedMinutesAgo * 60_000),
    } });
    await mkSession('sess-db-race-1', 30); // 有候选
    await mkSession('sess-db-race-2', 20); // 有 run 判决（empty）
    await mkSession('sess-db-race-3', 1);  // pending 未超 grace
    await mkSession('sess-db-race-4', 40); // pending 超 grace → stale

    const raceArgs = (sessionId: string, minute: number) => ({
      ...sessionArgs(sessionId, USER_C, 'path-db-race', { occurredAt: at(minute) }),
      session: { id: sessionId, userId: USER_C, learningPathId: 'path-db-race', taskId: 'task-db-race', mode: 'tutor' },
    });
    await captureEmergentKcCandidatesForSession(raceArgs('sess-db-race-1', 10), {
      semanticExtractor: extractorReturning([semanticCandidate({ label: '竞态已落地候选' })]), extractionRunId: 'run-db-race-1',
    });
    await captureEmergentKcCandidatesForSession(raceArgs('sess-db-race-2', 11), {
      semanticExtractor: extractorReturning([]), extractionRunId: 'run-db-race-2',
    });

    const metric = await observeEmergentCaptureRaceMetric({ userId: USER_C, pathId: 'path-db-race', now, pendingAfterMs: 5 * 60_000 });
    expect(metric).toMatchObject({
      schema: 'kc:emergent-capture-race/v1', userId: USER_C, pathId: 'path-db-race',
      // sess-1 accepted 同时写了候选行 + run 行；sess-2 empty 只有 run 行 → withRunVerdict=2
      endedTutorSessions: 4, withCandidates: 1, withRunVerdict: 2,
      pendingCapture: 2, stalePendingCapture: 1,
      pendingSessionIds: ['sess-db-race-3', 'sess-db-race-4'],
      stalePendingSessionIds: ['sess-db-race-4'],
    });
    // path 隔离：其它路径没有已结束课 → 全 0
    const otherPath = await observeEmergentCaptureRaceMetric({ userId: USER_C, pathId: 'path-db-race-other', now });
    expect(otherPath).toMatchObject({ endedTutorSessions: 0, pendingCapture: 0, stalePendingCapture: 0 });
  });
});
