/**
 * 幽灵课 / 弃跑状态泄漏拦截 + F2 入队侧收紧（2026-10-06 修复轮）。
 *
 * A. 非正常终态（`endReason==='learner-abandoned'` 等）的会话**仍然收束**（状态机照常闭合到 completed，
 *    wrapup 按设计留 NULL——调用方只能按 status 判定闭合、不得依赖 wrapup，见 #239），
 *    但**不写正式轨**：learner_evidence（lesson:completed 事件不带 userId）、
 *    learning_metrics（teaching-wrapup / session_load）、记忆回写（FSRS trace）、误解台账、休眠信号、
 *    检查点留痕、aux 课后刷新链一律跳过，只落一条审计日志。
 * B. `review:completed` 只在 endSession **真正成功**（completed + wrapup，且非弃跑）后入队；
 *    抛错 / processing 时入队为 0。
 *
 * 对照口径：正常收束（manual-end / task-completed）逐项行为**逐字不变**——本文件用同一 fixture
 * 同时跑正常与弃跑两条路径，逐项断言"正常仍写、弃跑不写"。
 */
const mockClaimFinalization = jest.fn();
const mockCompleteWithEvent = jest.fn();
const mockRenewFinalizationLease = jest.fn();
const mockFailFinalization = jest.fn();
const mockAssertOwnership = jest.fn();

const mockExecuteSkill = jest.fn();
const mockPrepareSessionScoreCommit = jest.fn();
const mockCommitSessionLoadMetric = jest.fn();
const mockRecordDegradation = jest.fn();

const mockRefreshDashboardGuidance = jest.fn();
const mockRefreshLearnerStateReview = jest.fn();
const mockRefreshConceptConsolidator = jest.fn();
const mockWarmConceptLoad = jest.fn();
const mockPrepareNextLesson = jest.fn();
const mockEnqueueLessonPrep = jest.fn((_input?: unknown) => Promise.resolve({}));
const mockEnqueueRetentionProbe = jest.fn(async (_input?: unknown) => ({}));
const mockEnqueueStoryChapter = jest.fn(async (_input?: unknown) => ({}));
const mockRecordSessionOutcome = jest.fn();
const mockMarkMisconceptionsAddressed = jest.fn();
const mockRecordChurnRiskAtFinalize = jest.fn();
const mockRecordCheckpointAttemptEvidence = jest.fn();
const mockRecordDistressAbandonEvidence = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { memory_traces: { findMany: jest.fn().mockResolvedValue([]) }, teaching_sessions: {} },
}));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../skills', () => ({
  executeSkill: mockExecuteSkill,
  sessionWrapupAgentDefinition: {},
}));
jest.mock('../../../skills/degradation-telemetry', () => ({
  recordDegradation: (...args: unknown[]) => mockRecordDegradation(...args),
  degradationCause: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));
jest.mock('../TeachingSessionRepository', () => {
  const actual = jest.requireActual('../TeachingSessionRepository');
  return {
    ...actual,
    teachingSessionRepository: {
      claimFinalization: mockClaimFinalization,
      completeWithEvent: mockCompleteWithEvent,
      renewFinalizationLease: mockRenewFinalizationLease,
      failFinalization: mockFailFinalization,
      assertOwnership: mockAssertOwnership,
    },
  };
});
jest.mock('../teaching-session-views', () => {
  const actual = jest.requireActual('../teaching-session-views');
  return { ...actual, commitSessionLoadMetric: mockCommitSessionLoadMetric };
});
jest.mock('../../learning/learning-state.service', () => ({
  learningStateService: { prepareSessionScoreCommit: mockPrepareSessionScoreCommit },
}));
const mockBuildTeachingScenarioContext = jest.fn().mockResolvedValue({
  taskTitle: 't',
  taskDescription: 'd',
  pathContext: { pathTitle: null, pathSummary: null },
  learningState: null,
  cognitiveFrame: { transferGoal: null },
});
jest.mock('../TeachingContextBuilder', () => ({
  buildTeachingScenarioContext: mockBuildTeachingScenarioContext,
}));
jest.mock('../ReplanAdvisoryService', () => ({
  replanAdvisoryService: {
    build: jest.fn().mockReturnValue({ shouldSuggest: false, recommendation: 'keep', ui: { options: [] } }),
    applyAttribution: jest.fn(),
  },
  // 与真实实现同口径：extension/review 不产建议，其余照常；review 分支走 NO_ADVISORY
  NO_ADVISORY: { shouldSuggest: false, recommendation: 'keep', ui: { options: [] } },
  toAttributionRecall: jest.fn(),
  shouldBuildReplanAdvisory: (mode: string | null | undefined) => mode !== 'extension' && mode !== 'review',
}));
jest.mock('../ReplanAttributionService', () => ({
  replanAttributionService: { attribute: jest.fn() },
  isCalibratableDirection: jest.fn().mockReturnValue(false),
}));
jest.mock('../../learner/distress-signal', () => ({
  recordDistressAbandonEvidence: (...args: unknown[]) => mockRecordDistressAbandonEvidence(...args),
}));
jest.mock('../../learner/LearnerSnapshotService', () => ({
  learnerSnapshotService: {
    previewSnapshotFromMetrics: jest.fn().mockResolvedValue(snapshot()),
    getSnapshot: jest.fn().mockResolvedValue(snapshot()),
  },
}));
jest.mock('../../learner/LearnerProjectionService', () => ({
  learnerProjectionService: {
    toReplanProjection: jest.fn().mockReturnValue({
      mastery: { stableConcepts: ['稳定概念'], fragileConcepts: [], strugglingConcepts: [] },
    }),
  },
}));
jest.mock('../../learner/insight-calibration.service', () => ({
  insightCalibrationService: { recordInsights: jest.fn() },
}));
jest.mock('../../learner/DashboardGuidanceSnapshotService', () => ({
  dashboardGuidanceSnapshotService: { refreshInBackground: mockRefreshDashboardGuidance },
}));
jest.mock('../../learner/LearnerStateReviewService', () => ({
  learnerStateReviewService: { refreshInBackground: mockRefreshLearnerStateReview },
}));
jest.mock('../../learner/ConceptConsolidatorService', () => ({
  conceptConsolidatorService: { refreshInBackground: mockRefreshConceptConsolidator },
}));
jest.mock('../../memory/concept-load.service', () => ({
  conceptLoadService: { warmInBackground: mockWarmConceptLoad },
}));
jest.mock('../lesson-prep.service', () => ({
  lessonPrepService: { prepareNextLesson: mockPrepareNextLesson },
}));
jest.mock('../../memory/memory-trace.service', () => ({
  memoryTraceService: { recordSessionOutcome: mockRecordSessionOutcome },
}));
jest.mock('../../learner/misconception-ledger.service', () => ({
  markMisconceptionsAddressed: mockMarkMisconceptionsAddressed,
}));
jest.mock('../../learner/churn-evidence.service', () => ({
  recordChurnRiskAtFinalize: mockRecordChurnRiskAtFinalize,
}));
jest.mock('../teaching-checkpoint', () => {
  const actual = jest.requireActual('../teaching-checkpoint');
  return {
    ...actual,
    // 故意保留真实 getPendingCheckpoint（判别性要求：H1 留痕断言必须在"确有挂起检查点"时才有意义）
    recordCheckpointAttemptEvidence: mockRecordCheckpointAttemptEvidence,
  };
});

import { endSession, isAbnormalSessionClosure } from '../teaching-session-lifecycle';
import { getPendingCheckpoint } from '../teaching-checkpoint';
import {
  installTeachingFollowupEnqueue,
  resetTeachingFollowupEnqueue,
} from '../../../core/teaching-followup-enqueue';
import { logger } from '../../../utils/logger';

function snapshot() {
  return {
    dynamicState: { recentTrend: null, fatigueRisk: null, recommendedPacing: null },
    knowledgeMemory: { currentPath: null },
    profile: null,
  };
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sess-abandon-1',
    userId: 'user-1',
    taskId: 'task-1',
    learningPathId: 'path-1',
    milestoneId: 'ms-1',
    subject: '生物',
    topic: '光合作用',
    taskType: 'concept',
    mode: 'tutor',
    status: 'active',
    messages: [
      { role: 'user', content: '开始吧', timestamp: '2026-10-06T10:00:00.000Z' },
      { role: 'assistant', content: '好', timestamp: '2026-10-06T10:00:30.000Z' },
      { role: 'user', content: '我懂了', timestamp: '2026-10-06T10:01:00.000Z' },
    ],
    knowledgeState: [{ name: '叶绿体', status: 'learning', progress: 40 }],
    // 挂起检查点：收尾时仍未作答 → 正常路径必须落一条 checkpoint:attempt(unresolved)；
    // 弃跑路径不得落（该断言依赖这里的非空 fixture，否则不具判别力）
    teachingState: {
      pendingCheckpoint: { id: 'cp-1', type: 'short_answer', question: '根细胞里有没有叶绿体？' },
      sessionArtifacts: { initialKnowledgeState: [] },
    },
    wrapup: null,
    advisory: null,
    startTime: new Date('2026-10-06T09:50:00.000Z'),
    endTime: null,
    duration: null,
    revision: 7,
    openKey: 'open-1',
    operationId: null,
    operationKind: null,
    operationLeaseExpiresAt: null,
    createdAt: new Date('2026-10-06T09:50:00.000Z'),
    updatedAt: new Date('2026-10-06T10:01:00.000Z'),
    ...overrides,
  };
}

/** 让 LLM 收尾产出可用评估 → scoreInput 非空（正常路径必然走 prepareSessionScoreCommit） */
function primeWrapupLlm() {
  mockExecuteSkill.mockResolvedValue({
    internal: {
      ext: {
        sessionWrapup: {
          result: {
            evaluation: { sessionLss: 7, sessionKtl: 6, sessionLf: 5, confidence: 0.8 },
            evaluationSource: 'model',
            summarySource: 'model',
          },
          artifact: { summary: { topicSummary: '本节讲了光合作用' } },
        },
      },
    },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  // teaching-session-end 不再直接 import jobs：课后跟进入队经 core 端口注入，测试在此安装替身。
  installTeachingFollowupEnqueue({
    enqueueRetentionProbeScheduleJob: (input) => mockEnqueueRetentionProbe(input),
    enqueueLessonPrepNextLessonJob: (input) => mockEnqueueLessonPrep(input),
    enqueueStoryChapterJob: (input) => mockEnqueueStoryChapter(input),
  });
  primeWrapupLlm();
  mockClaimFinalization.mockResolvedValue({
    status: 'claimed',
    operationId: 'end-op-1',
    leaseOwner: 'lease-1',
    session: session({ status: 'finalizing' }),
  });
  mockCompleteWithEvent.mockResolvedValue(undefined);
  mockRenewFinalizationLease.mockResolvedValue(new Date(Date.now() + 60_000));
  mockPrepareSessionScoreCommit.mockResolvedValue({
    userId: 'user-1',
    expectedRevision: 3,
    sourceKey: 'teaching-wrapup:sess-abandon-1',
    data: { sourceKey: 'teaching-wrapup:sess-abandon-1' },
    metrics: { lss: 6.1, ktl: 5.2, lf: 4.3, lsb: -1.2, timestamp: new Date().toISOString() },
  });
  mockCommitSessionLoadMetric.mockResolvedValue(undefined);
  mockRecordSessionOutcome.mockReturnValue(Promise.resolve());
  mockMarkMisconceptionsAddressed.mockResolvedValue(undefined);
  mockRecordChurnRiskAtFinalize.mockResolvedValue(undefined);
  mockRecordCheckpointAttemptEvidence.mockResolvedValue(undefined);
  mockRecordDistressAbandonEvidence.mockResolvedValue(undefined);
});

describe('isAbnormalSessionClosure 判定口径', () => {
  it('learner-abandoned 命中（当前唯一可达的异常信号）', () => {
    expect(isAbnormalSessionClosure({ endReason: 'learner-abandoned', status: 'finalizing' })).toBe(true);
  });

  it('正常收束理由不命中（manual-end / task-completed / review-completed / 未传）', () => {
    expect(isAbnormalSessionClosure({ endReason: 'manual-end', status: 'finalizing' })).toBe(false);
    expect(isAbnormalSessionClosure({ endReason: 'task-completed', status: 'finalizing' })).toBe(false);
    expect(isAbnormalSessionClosure({ endReason: 'review-completed', status: 'finalizing' })).toBe(false);
    expect(isAbnormalSessionClosure({ status: 'finalizing' })).toBe(false);
  });

  it('timeout 刻意**不**算异常（可恢复态：超时后回来继续学、正常收束必须逐字不变）', () => {
    expect(isAbnormalSessionClosure({ endReason: 'manual-end', status: 'timeout' })).toBe(false);
    expect(isAbnormalSessionClosure({ endReason: 'learner-abandoned', status: 'timeout' })).toBe(true);
  });

  it('防御性覆盖：discarded / superseded / failed 命中', () => {
    for (const status of ['discarded', 'superseded', 'failed']) {
      expect(isAbnormalSessionClosure({ endReason: 'manual-end', status })).toBe(true);
    }
    expect(isAbnormalSessionClosure({ status: 'active' })).toBe(false);
    expect(isAbnormalSessionClosure({ status: 'completed' })).toBe(false);
  });
});

describe('#69 幽灵课判定口径（正常收束理由 + 结构信号）', () => {
  it('27 秒 / 1 个学生回合（实测样本）命中', () => {
    expect(isAbnormalSessionClosure({
      endReason: 'task-completed', status: 'finalizing', userTurnCount: 1, durationSeconds: 27.3,
    })).toBe(true);
  });

  it('18 秒 / 0 个学生回合命中', () => {
    expect(isAbnormalSessionClosure({
      endReason: 'manual-end', status: 'finalizing', userTurnCount: 0, durationSeconds: 18,
    })).toBe(true);
  });

  it('短但有两次真实往返（30 秒 / 2 回合）不命中', () => {
    expect(isAbnormalSessionClosure({
      endReason: 'manual-end', status: 'finalizing', userTurnCount: 2, durationSeconds: 30,
    })).toBe(false);
  });

  it('只有一次发言但学了 5 分钟不命中（安静不等于空课）', () => {
    expect(isAbnormalSessionClosure({
      endReason: 'manual-end', status: 'finalizing', userTurnCount: 1, durationSeconds: 300,
    })).toBe(false);
  });

  it('不传结构信号时保持旧口径（既有调用点不会被隐式改语义）', () => {
    expect(isAbnormalSessionClosure({ endReason: 'manual-end', status: 'finalizing' })).toBe(false);
  });
});

describe('弃跑/非正常终态收束：只闭合状态机，不写正式轨', () => {
  it('fixture 前置：会话确实带挂起检查点（无此条则 H1 留痕断言不具判别力）', () => {
    expect(getPendingCheckpoint(session().teachingState)).toEqual(
      expect.objectContaining({ id: 'cp-1' })
    );
  });

  it('learner-abandoned：状态机照常闭合，正式轨七项写入全部跳过', async () => {
    const result = await endSession('sess-abandon-1', 'learner-abandoned', 7, 'end-op-1');

    // ① 收束本身照常完成（调用方轮询/清场逻辑不变）
    expect(result.status).toBe('completed');
    expect(result.wrapup).toBeUndefined();
    expect(mockCompleteWithEvent).toHaveBeenCalledTimes(1);

    // ② lesson:completed 事件不带 userId → 证据投影/知识增强/画像刷新全链早退（零 learner_evidence）
    // completeWithEvent(sessionId, operationId, leaseOwner, payload, event, metricCommit)
    const event = mockCompleteWithEvent.mock.calls[0][4];
    expect(event.type).toBe('lesson:completed');
    expect(event.userId).toBeNull();

    // ③ learning_metrics：teaching-wrapup 的 metricCommit 为 null（第 6 参），session_load 不写
    expect(mockPrepareSessionScoreCommit).not.toHaveBeenCalled();
    expect(mockCompleteWithEvent.mock.calls[0][5]).toBeNull();
    expect(mockCommitSessionLoadMetric).not.toHaveBeenCalled();
    // 不落正式 wrapup（保持 NULL）→ streak/下节 recap/path-mutation 三个 completed+wrapup 消费者读不到
    expect(mockCompleteWithEvent.mock.calls[0][3].wrapup).toBeNull();

    // ④ 记忆回写 / 误解台账 / 休眠信号 / 检查点留痕：全不写
    // （fixture 含挂起检查点，故此条在 HEAD 上会失败——具判别力）
    expect(mockRecordSessionOutcome).not.toHaveBeenCalled();
    expect(mockMarkMisconceptionsAddressed).not.toHaveBeenCalled();
    expect(mockRecordChurnRiskAtFinalize).not.toHaveBeenCalled();
    expect(mockRecordCheckpointAttemptEvidence).not.toHaveBeenCalled();

    // ④b 控制面安全阀（P0-2）：只落一条弃课控制事件，不写学习指标/分数
    expect(mockRecordDistressAbandonEvidence).toHaveBeenCalledTimes(1);
    expect(mockRecordDistressAbandonEvidence.mock.calls[0][0]).toMatchObject({
      userId: 'user-1',
      sessionId: 'sess-abandon-1',
      endReason: 'learner-abandoned',
    });

    // ⑤ aux 课后刷新链（快照/状态评审/概念归并/概念负担/备课）不触发
    expect(mockRefreshDashboardGuidance).not.toHaveBeenCalled();
    expect(mockRefreshLearnerStateReview).not.toHaveBeenCalled();
    expect(mockRefreshConceptConsolidator).not.toHaveBeenCalled();
    expect(mockWarmConceptLoad).not.toHaveBeenCalled();
    expect(mockEnqueueLessonPrep).not.toHaveBeenCalled();
  });

  it('路径调整的一键清场（operationId=abandon:）不落弃课控制信号', async () => {
    mockClaimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'abandon:sess-abandon-1',
      leaseOwner: 'lease-1',
      session: session({ status: 'finalizing' }),
    });
    await endSession('sess-abandon-1', 'learner-abandoned', 7, 'abandon:sess-abandon-1');
    expect(mockRecordDistressAbandonEvidence).not.toHaveBeenCalled();
  });

  it('正常收束（manual-end）：同一 fixture 下正式轨逐项仍然写（对照，防误伤）', async () => {
    const result = await endSession('sess-abandon-1', 'manual-end', 7, 'end-op-1');

    expect(result.status).toBe('completed');
    expect(result.wrapup).toBeTruthy();
    const event = mockCompleteWithEvent.mock.calls[0][4];
    expect(event.userId).toBe('user-1');
    expect(mockPrepareSessionScoreCommit).toHaveBeenCalledTimes(1);
    expect(mockCompleteWithEvent.mock.calls[0][5]).not.toBeNull();
    expect(mockCommitSessionLoadMetric).toHaveBeenCalledTimes(1);
    // P2：正式轨 session_load 必须在收束事务成功之后写，失败事务不得留下指标。
    expect(mockCompleteWithEvent.mock.invocationCallOrder[0])
      .toBeLessThan(mockCommitSessionLoadMetric.mock.invocationCallOrder[0]);
    const wrapup = mockCompleteWithEvent.mock.calls[0][3].wrapup;
    expect(wrapup.stateUpdate).toEqual(expect.objectContaining({ lss: 6.1 }));
    expect(mockRecordSessionOutcome).toHaveBeenCalledTimes(1);
    expect(mockMarkMisconceptionsAddressed).toHaveBeenCalledTimes(1);
    expect(mockRecordChurnRiskAtFinalize).toHaveBeenCalledTimes(1);
    // 挂起检查点未作答 → 正常路径必须留痕（判别性对照：弃跑路径为 0）
    expect(mockRecordCheckpointAttemptEvidence).toHaveBeenCalledTimes(1);
    // #52 ①：终评必须用收束时刻重算的快照（不能复用判完成时的缓存）
    expect(mockBuildTeachingScenarioContext).toHaveBeenCalledWith(
      'user-1',
      'task-1',
      expect.anything(),
      null,
      { forceLearnerSnapshotRefresh: true }
    );
    expect(mockRefreshDashboardGuidance).toHaveBeenCalledTimes(1);
    // 评审带上课的路径：评审落在这条路径的键下，下节课才读得到这节课的诊断洞察
    expect(mockRefreshLearnerStateReview).toHaveBeenCalledTimes(1);
    expect(mockRefreshLearnerStateReview).toHaveBeenCalledWith('user-1', 'path-1');
    expect(mockEnqueueLessonPrep).toHaveBeenCalledTimes(1);
    // 三类课后跟进均经 core 端口入队（正常收束）：保持探针只对正课排期。
    expect(mockEnqueueRetentionProbe).toHaveBeenCalledTimes(1);
  });

  it('status=discarded 的防御分支同样不写正式轨', async () => {
    mockClaimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'end-op-2',
      leaseOwner: 'lease-2',
      session: session({ status: 'discarded' }),
    });

    const result = await endSession('sess-abandon-1', 'manual-end', 7, 'end-op-2');

    expect(result.status).toBe('completed');
    expect(mockCompleteWithEvent.mock.calls[0][4].userId).toBeNull();
    expect(mockCompleteWithEvent.mock.calls[0][3].wrapup).toBeNull();
    expect(mockPrepareSessionScoreCommit).not.toHaveBeenCalled();
    expect(mockCommitSessionLoadMetric).not.toHaveBeenCalled();
    expect(mockRecordSessionOutcome).not.toHaveBeenCalled();
    expect(mockRecordCheckpointAttemptEvidence).not.toHaveBeenCalled();
  });

  // #69 回放：2026-10-17 实测幽灵课（27.3s / 3 条消息 / 1 个学生回合 / 评估失败 fallback），
  // 当时以 manual-end 正常收束，写进了 learner_evidence + session_load。现在必须按异常收束处理。
  it('幽灵课（27 秒 / 1 个学生回合，正常收束理由）不写正式轨', async () => {
    mockClaimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'end-op-ghost',
      leaseOwner: 'lease-ghost',
      session: session({
        status: 'finalizing',
        startTime: new Date(Date.now() - 27_300),
        messages: [
          { role: 'assistant', content: '开场', timestamp: new Date(Date.now() - 27_000).toISOString() },
          { role: 'user', content: '这段我没跟上', timestamp: new Date(Date.now() - 20_000).toISOString() },
          { role: 'assistant', content: '我们换个说法', timestamp: new Date(Date.now() - 10_000).toISOString() },
        ],
      }),
    });

    const result = await endSession('sess-abandon-1', 'manual-end', 7, 'end-op-ghost');

    expect(result.status).toBe('completed');
    expect(mockCompleteWithEvent.mock.calls[0][4].userId).toBeNull();
    expect(mockCompleteWithEvent.mock.calls[0][3].wrapup).toBeNull();
    expect(mockPrepareSessionScoreCommit).not.toHaveBeenCalled();
    expect(mockCommitSessionLoadMetric).not.toHaveBeenCalled();
    expect(mockRecordSessionOutcome).not.toHaveBeenCalled();
    expect(mockRefreshDashboardGuidance).not.toHaveBeenCalled();
  });

  it('wrapup 产出缺失 → summary-only 兜底必须记降级遥测（P1-8）', async () => {
    mockExecuteSkill.mockResolvedValue({ internal: { ext: {} } });

    const result = await endSession('sess-abandon-1', 'manual-end', 7, 'end-op-degraded');

    expect(result.status).toBe('completed');
    expect(mockRecordDegradation).toHaveBeenCalledWith(expect.objectContaining({
      source: 'ai-teaching/teaching-session-lifecycle',
      faultCategory: 'UPSTREAM_EMPTY',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['wrapup.summary', 'wrapup.evaluation'],
      mitigationApplied: 'summary-only-fallback',
    }));
  });

  it('端口未安装（单测/脚本直调 endSession）：安全跳过三类入队并 warn，收束仍 completed', async () => {
    resetTeachingFollowupEnqueue();

    const result = await endSession('sess-abandon-1', 'manual-end', 7, 'end-op-no-port');

    expect(result.status).toBe('completed');
    expect(mockEnqueueRetentionProbe).not.toHaveBeenCalled();
    expect(mockEnqueueLessonPrep).not.toHaveBeenCalled();
    expect(mockEnqueueStoryChapter).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      '[AITeaching] 课后跟进入队端口未安装，跳过三类课后跟进入队（fail-open）',
      expect.objectContaining({ sessionId: 'sess-abandon-1', userId: 'user-1' })
    );
  });
});
/**
 * #200：`lesson:completed` 事件载荷里的可见对话切片只带 role/content。
 *
 * 下游唯一消费者是 profile-lesson-enrich，其输入类型
 * （skills/profile-lesson-enrich/index.ts:66）只有 `{ role, content }`；
 * 曾经额外带 `analysis`（每回合的判读块），抽取后无人读取，只是把重复内容塞进持久化载荷。
 * 这里直接读领域事件的 data，故能抓住"又有人把 analysis 加回去"。
 */
describe('#200 lesson:completed 载荷：可见对话切片只带 role/content', () => {
  it('消息自带 analysis 判读块时不进入事件载荷', async () => {
    mockClaimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'end-op-1',
      leaseOwner: 'lease-1',
      session: session({
        status: 'finalizing',
        messages: [
          { role: 'user', content: '开始吧', analysis: { understanding: '浅层' } },
          { role: 'assistant', content: '好', analysis: { loadIndex: 3 } },
        ],
      }),
    });

    await endSession('sess-abandon-1', 'manual-end', 7, 'end-op-dialogue');

    // completeWithEvent(sessionId, operationId, leaseOwner, payload, event, metricCommit)
    const event = mockCompleteWithEvent.mock.calls[0][4];
    expect(event.type).toBe('lesson:completed');
    const dialogue = event.data.visibleDialogueContext;
    expect(dialogue).toHaveLength(2);
    for (const item of dialogue) {
      expect(Object.keys(item).sort()).toEqual(['content', 'role']);
    }
    expect(dialogue[0]).toEqual({ role: 'user', content: '开始吧' });
  });
});
/**
 * D3-03（P0）：mode=review 结课时，看板点的 FSRS 排程由 review:completed 消费者单一写入。
 * endSession 调 recordSessionOutcome 必须带 skipFsrs=true（只更新掌握度、不 +extractionCount），
 * 否则同一批点被 recordSessionOutcome 与 review:completed 各推进一次（双写）。
 * tutor 模式行为不变：仍带 skipFsrs=false，照常由 endSession 推进 FSRS。
 */
describe('D3-03：review 模式结课不再二次推进 FSRS', () => {
  it('review 会话：recordSessionOutcome 收到 skipFsrs=true', async () => {
    mockClaimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'end-op-review',
      leaseOwner: 'lease-review',
      session: session({ mode: 'review', status: 'finalizing' }),
    });

    const result = await endSession('sess-review-1', 'manual-end', 7, 'end-op-review');

    expect(result.status).toBe('completed');
    expect(mockRecordSessionOutcome).toHaveBeenCalledTimes(1);
    // recordSessionOutcome(userId, knowledgeState, source, calibrationBias, pathId, sessionId, options)
    expect(mockRecordSessionOutcome.mock.calls[0][6]).toEqual({ skipFsrs: true, skipEvidence: true });
  });

  it('tutor 会话：recordSessionOutcome 收到 skipFsrs=false（原 FSRS 回写不变）', async () => {
    const result = await endSession('sess-abandon-1', 'manual-end', 7, 'end-op-tutor');

    expect(result.status).toBe('completed');
    expect(mockRecordSessionOutcome).toHaveBeenCalledTimes(1);
    expect(mockRecordSessionOutcome.mock.calls[0][6]).toEqual({ skipFsrs: false, skipEvidence: false });
  });
});
