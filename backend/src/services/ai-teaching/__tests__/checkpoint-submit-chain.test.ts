/**
 * 检查点提交链路集成（全量测试报告 #15/#16）：
 *  - #16「turn-engine 计数→强制消费」：同一 cpId 累计作答（含本轮）达到 CHECKPOINT_MAX_ATTEMPTS(=2)
 *    且仍答错 → 强制清 pendingCheckpoint（打破同一题逐轮重发）；未到顶 → 保留 pendingCheckpoint 允许重答；
 *    答对 → 消费。
 *  - #15 简答判分样本在真实引擎链上贯通：代码裁决（含同义组「甲|乙」）→ checkpointHistory 留痕
 *    （passed/judgedBy=code）→ 提交回执 passed 与裁决一致。
 *  - 同题复问抑制（TONIGHT-BROAD-2026-10-07 宽域 C 轨缺陷②）：候选题面与本会话已出过的题面
 *    归一后同文 → 本回合不出题 + 遥测；异题/空历史照常出题。判据与归一逻辑走真实实现。
 *
 * 只 mock 外部协作者（LLM/上下文/观测），检查点判定与消费决策走真实实现。
 */

// 该 suite 走真实 processStudentMessage 多回合链路；默认 10s 上限在整套并跑时会误报超时。
jest.setTimeout(30000);
const mockClaimOperation = jest.fn()
const mockCommitTurnState = jest.fn()
const mockReleaseOperation = jest.fn()
const mockTurnSkill = jest.fn()
const mockRecordCheckpointEvidence = jest.fn(async () => undefined)
const mockRecordCheckpointAttemptEvidence = jest.fn(async () => undefined)
const mockRecordAnchorProbeResult = jest.fn(async () => undefined)
const mockResolveAnchorTarget = jest.fn(async () => null)
const mockRecordDegradation = jest.fn()

import { stripAffirmationsOnFailedVerdict } from '../checkpoint-feedback-guard'

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { teacher_observations: {}, misconceptions: {}, learner_evidence: {} },
}))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))
jest.mock('../../../skills', () => ({
  executeSkill: (...args: unknown[]) => mockTurnSkill(...args),
  executeSkillWithResult: jest.fn(),
  auxSkillDefinitionMap: {},
  peerAgentDefinition: {},
}))
jest.mock('../../../skills/teaching-turn', () => {
  const actual = jest.requireActual('../../../skills/teaching-turn')
  return {
    ...actual,
    teachingTurnAgentDefinition: {},
  }
})
// 降级遥测：同题复问抑制必须打遥测（source='ai-teaching/teaching-turn-checkpoint'），此处只断言调用
jest.mock('../../../skills/degradation-telemetry', () => ({
  recordDegradation: (...args: unknown[]) => mockRecordDegradation(...args),
  degradationCause: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))
jest.mock('../TeachingContextBuilder', () => ({
  buildTeachingScenarioContext: jest.fn(async () => ({
    subject: '护理', topic: '数值与动作配对',
    taskTitle: '圈出数值旁边的护理动作词', taskDescription: '按课文圈词并配对', taskType: 'practice',
    taskProfile: { knowledgeType: 'procedural', cognitiveLevel: 'apply' },
    currentTaskContext: { description: '圈词配对', acceptanceCriteria: '能说出动作词与数值的对应' },
    cognitiveFrame: { targetRelation: '把数值与动作词配对成可回查的记录', transferGoal: null, cognitiveLevel: 'apply' }, learnerProjection: null,
    pathProgress: { pathTitle: '护考两科过线', pathSummary: null, currentMilestoneTitle: '数值与动作', currentStageNumber: 1, currentTaskOrder: 1, totalTasksInMilestone: 3 },
    taskKnowledgeSeeds: [], anchorMasteredLastSeenAt: null, learningState: null,
  })),
}))
jest.mock('../../field-dispatcher', () => ({
  assembleTeachingTurnChannels: jest.fn(async () => ({ channels: {}, skipped: [] })),
}))
jest.mock('../teaching-classroom-flow', () => {
  const actual = jest.requireActual('../teaching-classroom-flow')
  return {
    ...actual,
    buildLearnerStateContext: () => ({}),
    buildTeachingControlContext: () => ({}),
    buildPathBackgroundContext: () => null,
  }
})
jest.mock('../TeachingContextCompressionService', () => ({
  teachingContextCompressionService: { compress: () => ({ messages: [] }) },
}))
// KnowledgeStateService 真实实现（纯函数，无 IO），无需 mock
jest.mock('../PeerTriggerService', () => ({
  peerTriggerService: { shouldTrigger: () => false },
}))
jest.mock('../teaching-visual.service', () => ({
  generateTeachingVisual: jest.fn(async () => null),
  buildVisualOpportunity: jest.fn(() => null),
  detectExerciseLeakInReply: jest.fn(() => false),
  hasDanglingFigureReference: jest.fn(() => false),
  stripDanglingFigureReferences: jest.fn((text: string) => text),
}))
jest.mock('../../../services/learning/learning-state.service', () => ({
  learningStateService: {
    coerceMetrics: (value: unknown) => value || { lss: 0, ktl: 0, lf: 0, lsb: 0 },
    calculateRuntimeState: () => ({ lss: 0.5, ktl: 0.5, lf: 0.5, lsb: 0.5 }),
  },
}))
jest.mock('../../memory/memory-trace.service', () => ({
  memoryTraceService: { applyKtEstimate: jest.fn(async () => undefined) },
}))
jest.mock('../../learner/misconception-ledger.service', () => ({
  recordMisconceptions: jest.fn(async () => undefined),
}))
jest.mock('../../jobs/background-task-tracker.service', () => ({
  runBackgroundTask: jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
}))
jest.mock('../TeachingOperationLeaseGuard', () => ({
  TeachingOperationLeaseGuard: class {
    start() {}
    stop() {}
  },
}))
jest.mock('../TeachingSessionRepository', () => {
  const actual = jest.requireActual('../TeachingSessionRepository')
  return {
    ...actual,
    teachingSessionRepository: {
      claimOperation: (...args: unknown[]) => mockClaimOperation(...args),
      commitTurnState: (...args: unknown[]) => mockCommitTurnState(...args),
      releaseOperation: (...args: unknown[]) => mockReleaseOperation(...args),
    },
  }
})
jest.mock('../teaching-checkpoint', () => {
  const actual = jest.requireActual('../teaching-checkpoint')
  return {
    ...actual,
    recordCheckpointResultEvidence: (...args: unknown[]) => mockRecordCheckpointEvidence(...(args as [])),
    recordCheckpointAttemptEvidence: (...args: unknown[]) => mockRecordCheckpointAttemptEvidence(...(args as [])),
    recordAnchorProbeResult: (...args: unknown[]) => mockRecordAnchorProbeResult(...(args as [])),
    resolveAnchorProbeTarget: (...args: unknown[]) => mockResolveAnchorTarget(...(args as [])),
  }
})

import { processStudentMessage } from '../teaching-turn-engine'
import { isDuplicateCheckpointQuestion, judgeCheckpointAnswer } from '../teaching-checkpoint'

const CHECKPOINT = {
  id: 'cp-1',
  title: '理解检查',
  type: 'short_answer' as const,
  question: '下个月产量汇总这个动作，改用手动复制粘贴会带来什么额外工作？',
  expectedKeywords: ['重新|重填', '再做'],
  allowSkip: true,
};

/** 同题复问抑制用例的候选题面（与 CHECKPOINT.question 同文） */
const CANDIDATE_QUESTION = '下个月产量汇总这个动作，改用手动复制粘贴会带来什么额外工作？';

interface CheckpointHistoryRow {
  checkpointId?: string;
  question?: unknown;
  voided?: boolean;
  passed?: boolean;
  [key: string]: unknown;
}

interface CommittedTeachingState {
  pendingCheckpoint?: { id?: string; [key: string]: unknown };
  checkpointHistory: CheckpointHistoryRow[];
  sessionArtifacts?: { pendingCheckpoint?: unknown; [key: string]: unknown };
  lastCheckpointTurn?: number;
  [key: string]: unknown;
}

interface CommitArg {
  teachingState: CommittedTeachingState;
  messages: Array<{ role?: string; content?: unknown; [key: string]: unknown }>;
  [key: string]: unknown;
}

interface SkillInput {
  controls: { emitCheckpoint?: boolean; [key: string]: unknown };
  [key: string]: unknown;
}

function committedAt(index: number): CommitArg {
  return mockCommitTurnState.mock.calls[index][2] as CommitArg;
}

function sessionRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sess-1',
    userId: 'user-1',
    taskId: 'task-1',
    status: 'active',
    mode: 'tutor',
    messages: [
      { role: 'assistant', content: '我们开始吧', timestamp: new Date().toISOString() },
    ],
    knowledgeState: [],
    teachingState: {
      pendingCheckpoint: CHECKPOINT,
      checkpointHistory: [],
      classroomContext: { stage: { current: 'teaching' } },
      sessionArtifacts: {},
    },
    revision: 5,
    startTime: new Date(),
    ...overrides,
  };
}

function claim(session: { messages: unknown[] }) {
  return { operationId: 'op-1', session, messagesBaseCount: session.messages.length };
}

/**
 * 生产不变式：任一**真实出题**回合之前，课堂上至少已有一条带 analysis 的导师消息——
 * `shouldEmitCheckpoint` 要求 lastAnalysis 存在，否则编排层不会把 emitCheckpoint 置真
 * （出题闸以 controls.emitCheckpoint 为权威，见 teaching-turn-engine 的检查点产生分支）。
 * 旧 fixture 缺这条消息，等于在「编排层没批准」的状态下断言出题，测的是生产上不存在的路径。
 */
const MESSAGES_WITH_ANALYSIS = [
  // 两条教师消息：shouldEmitCheckpoint 的「首个教学回合不出题」结构闸（2026-11-08 p-π外评修复）
  // 要求除开场外已有教学回复；这些单测考察同题抑制/判分链路，不是首回合节奏。
  { role: 'assistant', content: '我们开始吧', timestamp: new Date().toISOString(), analysis: { understanding: 0.8, engagement: 0.7 } },
  { role: 'assistant', content: '先把汇总的动作拆成两步讲清楚。', timestamp: new Date().toISOString(), analysis: { understanding: 0.75, engagement: 0.7 } },
];

function turnSkillResult(reply = '我们再对照一遍：这道题的关键动作是重填。', control: Record<string, unknown> = {}) {
  return {
    success: true,
    internal: {
      ext: {
        teachingTurnOutcome: {
          artifact: {
            reply,
            analysis: { understanding: 0.8, engagement: 0.7, confusionPoints: [] },
            knowledge: { currentPoint: '汇总动作', points: [] },
            control,
            pedagogy: { strategies: ['feedback'] },
          },
        },
      },
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCommitTurnState.mockResolvedValue(undefined);
  mockTurnSkill.mockResolvedValue(turnSkillResult());
})

describe('检查点提交链路集成（报告 #15/#16）', () => {
  it('选择题提交：历史行留档选项、答案键与学员选择（课后报告可还原 A/B/C/D）', async () => {
    const choice = {
      ...CHECKPOINT,
      id: 'cp-choice',
      type: 'single_choice' as const,
      question: '报价单压到一页宽后仍叠，说明什么？',
      expectedKeywords: undefined,
      options: [
        { id: 'A', text: '一页宽会自动重排列宽' },
        { id: 'B', text: '一页宽只是等比压窄，列宽比例没变' },
      ],
      correctOptionIds: ['B'],
    };
    const session = sessionRecord({
      teachingState: {
        pendingCheckpoint: choice,
        checkpointHistory: [],
        classroomContext: { stage: { current: 'teaching' } },
        sessionArtifacts: {},
      },
    });
    mockClaimOperation.mockResolvedValue(claim(session));
    const judgement = judgeCheckpointAnswer(choice, { selectedOptionIds: ['A'] });

    const result = await processStudentMessage('sess-1', '我的答案：A. 一页宽会自动重排列宽', {
      operationClaim: claim(session) as never,
      checkpointId: 'cp-choice',
      checkpointJudgement: judgement,
      checkpointSubmission: { selectedOptionIds: ['A'] },
    });

    expect(result.checkpointResolution?.passed).toBe(false);
    const committedState = committedAt(0).teachingState;
    expect(committedState.checkpointHistory[0]).toMatchObject({
      checkpointId: 'cp-choice',
      question: '报价单压到一页宽后仍叠，说明什么？',
      options: choice.options,
      correctOptionIds: ['B'],
      selectedOptionIds: ['A'],
      passed: false,
      judgedBy: 'code',
    });
  });

  it('答错未到顶（历史 0 次）→ 保留 pendingCheckpoint，可重答', async () => {
    const session = sessionRecord();
    mockClaimOperation.mockResolvedValue(claim(session));
    // 2026-12-07：简答已停用字面要点匹配，裁决来自语义复核（model-rubric）。
    // 本用例只测**提交链路的消费/留痕语义**，故直接构造一条明确的负裁决，不依赖判分器实现。
    const judgement = {
      judgedBy: 'model-rubric' as const,
      passed: false,
      detail: '未回答题干所问',
    };

    const result = await processStudentMessage('sess-1', '理解检查：…我的答案：我把表复制一份再填一遍。', {
      operationClaim: claim(session) as never,
      checkpointId: 'cp-1',
      checkpointJudgement: judgement,
      checkpointSubmission: {},
    });

    expect(result.checkpointResolution).toMatchObject({ passed: false, judgedBy: 'model-rubric' });
    const committedState = committedAt(0).teachingState;
    expect(committedState.pendingCheckpoint).toBeTruthy();
    const history = committedState.checkpointHistory;
    expect(history).toHaveLength(1);
    // attempts 随行落库：收束门禁（evaluateSessionClosable）据此判断「最后一道题还有没有重答机会」
    expect(history[0]).toEqual(expect.objectContaining({ checkpointId: 'cp-1', passed: false, attempts: 1 }));
    // 同题复问抑制的写侧：完整题面随作答落进历史（读侧 isDuplicateCheckpointQuestion 据此比对）
    expect(history[0].question).toBe(CHECKPOINT.question);
    // 独立传感器留痕：真实裁决对象原样交给证据层
    expect(mockRecordCheckpointEvidence).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'cp-1' }),
      expect.objectContaining({ passed: false, detail: expect.stringContaining('未回答题干所问') }),
    );
    // H1 负对照：未到顶的普通答错不写终局留痕（只有真正的终局才落 checkpoint:attempt）
    expect(mockRecordCheckpointAttemptEvidence).not.toHaveBeenCalled();
  })

  it('语义复核判过 → 消费 pendingCheckpoint', async () => {
    const session = sessionRecord();
    mockClaimOperation.mockResolvedValue(claim(session));
    // 同上：判分口径已从「字面命中」改为「语义复核」，本用例只测消费语义。
    const judgement = {
      judgedBy: 'model-rubric' as const,
      passed: true,
      detail: '覆盖题干所问',
    };

    const result = await processStudentMessage('sess-1', '理解检查：…我的答案：表复制一份，数字重填一遍，还得再做一次核对。', {
      operationClaim: claim(session) as never,
      checkpointId: 'cp-1',
      checkpointJudgement: judgement,
      checkpointSubmission: {},
    });

    expect(result.checkpointResolution?.passed).toBe(true);
    const committedState = committedAt(0).teachingState;
    expect(committedState.pendingCheckpoint).toBeUndefined();
    expect(committedState.sessionArtifacts?.pendingCheckpoint).toBeUndefined();
  })

  it('同一 cpId 累计答错到顶（历史 1 次 + 本轮 = 2）→ 强制消费，打破逐轮重发', async () => {
    const session = sessionRecord({
      teachingState: {
        pendingCheckpoint: CHECKPOINT,
        checkpointHistory: [
          { checkpointId: 'cp-1', title: '理解检查', type: 'short_answer', passed: false, judgedBy: 'code', submittedAt: new Date(Date.now() - 120_000).toISOString() },
        ],
        classroomContext: { stage: { current: 'teaching' } },
        sessionArtifacts: {},
      },
    });
    mockClaimOperation.mockResolvedValue(claim(session));
    const judgement = { passed: false, understanding: 0.8, judgedBy: 'model-rubric' as const, detail: '未回答题干所问' };

    const result = await processStudentMessage('sess-1', '理解检查：…我的答案：我先按常规观察记录处理。', {
      operationClaim: claim(session) as never,
      checkpointId: 'cp-1',
      checkpointJudgement: judgement,
      checkpointSubmission: {},
    });

    expect(result.checkpointResolution?.passed).toBe(false);
    const committedState = committedAt(0).teachingState;
    // 到顶强制消费：不再挂同一题（否则课堂在同一确认点空转）
    expect(committedState.pendingCheckpoint).toBeUndefined();
    expect(committedState.sessionArtifacts?.pendingCheckpoint).toBeUndefined();
    expect(committedState.checkpointHistory).toHaveLength(2);
    expect(committedState.checkpointHistory.every((row) => row.checkpointId === 'cp-1')).toBe(true);
    // H1 失败留痕：到顶强消的终局也要落 checkpoint:attempt（此前只写日志、测量层不可见）
    expect(mockRecordCheckpointAttemptEvidence).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'cp-1' }),
      expect.objectContaining({ outcome: 'attempts_exhausted', attempts: 2 }),
    );
  })
})

describe('检查点作废通道（2026-11-07 入户实证：正文宣布跳过但旧题卡住新题）', () => {
  const STUCK_ID = 'cp-1';
  const NEW_QUESTION = '如果先按日期分组再汇总，哪一步能少返工？';

  /**
   * 真实链路取件：本文件顶层把 `../../../skills/teaching-turn` mock 成空壳，正常拿不到真 normalizer；
   * 用 requireActual 取回真实 `normalizeOutput`，让 mock 的 executeSkill 返回**经真实出口白名单**的
   * artifact（终审复核要求：不要再绕过 normalizer 直接喂手搓 artifact）。
   */
  const { normalizeOutput: realNormalizeOutput } = jest.requireActual('../../../skills/teaching-turn') as {
    normalizeOutput: (parsed: Record<string, unknown>, input: unknown) => unknown;
  };

  /** 让 mock 的 executeSkill 用真实 normalizeOutput 产出 artifact；input 由真实链路的 buildTeachingTurnInput 提供 */
  function turnSkillThroughRealNormalizer(parsedControl: Record<string, unknown>, reply = '这道不算，我们接着往下。') {
    mockTurnSkill.mockImplementation(async (_def: unknown, input: unknown) => ({
      success: true,
      internal: {
        ext: {
          teachingTurnOutcome: {
            artifact: realNormalizeOutput({
              reply,
              analysis: { understanding: 0.8, engagement: 0.7, confusionPoints: [] },
              knowledge: { currentPoint: '汇总动作', points: [] },
              pedagogy: { strategies: ['feedback'] },
              control: parsedControl,
            }, input),
          },
        },
      },
    }));
  }

  /** 旧题同时挂在顶层 pendingCheckpoint 与 sessionArtifacts.pendingCheckpoint（双槽清理口径）。
   *  lastCheckpointTurn 一并给出：真实不变式里只要有 pending 就必定写过 lastCheckpointTurn（出题时写），
   *  缺了它节奏闸会因 `=== undefined` 直接放行，测不到作废回合的真实出题闸行为。 */
  function sessionWithStuckPending() {
    return sessionRecord({
      teachingState: {
        pendingCheckpoint: CHECKPOINT,
        sessionArtifacts: { pendingCheckpoint: CHECKPOINT },
        checkpointHistory: [],
        lastCheckpointTurn: 1,
        classroomContext: { stage: { current: 'teaching' } },
      },
    });
  }

  it('作废回合：编排层 emitCheckpoint=false → 即便模型给了新题也不落库；pending 清掉、留 voided 痕', async () => {
    const session = sessionWithStuckPending();
    mockClaimOperation.mockResolvedValue(claim(session));
    // 模型病态地既作废又同轮塞一道新题（提示词本就不允许，这里验证引擎也不越权）
    turnSkillThroughRealNormalizer({
      voidCheckpoint: true,
      checkpoint: { type: 'short_answer', question: NEW_QUESTION, expectedKeywords: ['先分组'] },
    });

    // 普通聊天回合（没有 checkpointId）：真实轨迹里教师在这一轮宣布弃题并把话题推进到别的教学点
    const result = await processStudentMessage('sess-1', '我明白了，换个点讲吧', {
      operationClaim: claim(session) as never,
    });

    // 权威一：真实链路的 buildTeachingTurnInput 注入的 emitCheckpoint（待答检查点还在 → false）
    const skillInput = mockTurnSkill.mock.calls[0][1] as SkillInput;
    expect(skillInput.controls.emitCheckpoint).toBe(false);
    // 权威二：出题闸没有被作废绕过——本轮没有任何新检查点落库，也没有旧题借尸还魂
    expect(result.checkpoint).toBeNull();
    const committed = committedAt(0).teachingState;
    expect(committed.pendingCheckpoint).toBeUndefined();
    expect(committed.sessionArtifacts?.pendingCheckpoint).toBeUndefined();
    expect(committed.lastCheckpointTurn).toBe(1); // 节奏时钟如实记录“上一道题”的落点，作废不改写它
    // 旧题留痕：形状与 skip 记录一致，用 voided:true 标出教师侧作废
    expect(committed.checkpointHistory).toEqual(expect.arrayContaining([
      expect.objectContaining({
        checkpointId: STUCK_ID, title: CHECKPOINT.title, type: CHECKPOINT.type,
        question: CHECKPOINT.question, passed: false, voided: true,
      }),
    ]));
    expect(mockRecordDegradation).not.toHaveBeenCalled();
  });

  it('护栏（防回归）：真实作答回合答错 → 同题仍保留可重答，作废信号不得打断', async () => {
    const session = sessionWithStuckPending();
    mockClaimOperation.mockResolvedValue(claim(session));
    // 模型即便误报作废，也不能在判分块之前清掉 pending
    mockTurnSkill.mockResolvedValue(turnSkillResult('这道没答对。', { voidCheckpoint: true }));

    const result = await processStudentMessage('sess-1', '理解检查：…我的答案：我按常规观察记录处理。', {
      operationClaim: claim(session) as never,
      checkpointId: STUCK_ID,
      checkpointJudgement: { passed: false, judgedBy: 'model-rubric' as const, detail: '未回答题干所问' },
      checkpointSubmission: {},
    });

    expect(result.checkpointResolution?.passed).toBe(false);
    // 服务端仍把同一道题（同 cpId）回给前端，学生可再次作答
    expect(result.checkpoint?.id).toBe(STUCK_ID);
    const committed = committedAt(0).teachingState;
    expect(committed.pendingCheckpoint?.id).toBe(STUCK_ID);
    expect(committed.checkpointHistory.some((row) => row.voided === true)).toBe(false);
  });

  it('单一权威（防回归）：编排层 emitCheckpoint=false 且无待答题 → 模型给的 checkpoint 不落库', async () => {
    // 无 analysis ⇒ shouldEmitCheckpoint=false（编排层未批准出题）。此前引擎会在这条旁路上落库，
    // 等于在编排层没批准的时刻多探测一次；本用例锁死「为 false 时任何 checkpoint 都不落库」。
    const session = sessionRecord({
      teachingState: { checkpointHistory: [], classroomContext: { stage: { current: 'teaching' } }, sessionArtifacts: {} },
    });
    mockClaimOperation.mockResolvedValue(claim(session));
    turnSkillThroughRealNormalizer({ checkpoint: { type: 'short_answer', question: NEW_QUESTION, expectedKeywords: ['先分组'] } });

    const result = await processStudentMessage('sess-1', '我明白了', { operationClaim: claim(session) as never });

    const skillInput = mockTurnSkill.mock.calls[0][1] as SkillInput;
    expect(skillInput.controls.emitCheckpoint).toBe(false);
    expect(result.checkpoint).toBeNull();
    const committed = committedAt(0).teachingState;
    expect(committed.pendingCheckpoint).toBeUndefined();
  });

  it('没有待答检查点时 voidCheckpoint 是空操作：不乱写历史、不误伤正常流程', async () => {
    const session = sessionRecord({
      teachingState: {
        checkpointHistory: [], classroomContext: { stage: { current: 'teaching' } }, sessionArtifacts: {},
      },
    });
    mockClaimOperation.mockResolvedValue(claim(session));
    mockTurnSkill.mockResolvedValue(turnSkillResult('我们继续。', { voidCheckpoint: true }));

    await processStudentMessage('sess-1', '继续', { operationClaim: claim(session) as never });

    const committed = committedAt(0).teachingState;
    expect(committed.checkpointHistory).toHaveLength(0);
    expect(committed.pendingCheckpoint).toBeUndefined();
  });
});

describe('检查点同题复问抑制（TONIGHT-BROAD-2026-10-07 宽域 C 轨缺陷②）', () => {
  const ANSWER_TEXT = '表复制一份，数字重填一遍，还得再做一次核对。';
  const OTHER_QUESTION = '如果把汇总动作拆成两个步骤，先做哪一步能少返工？';

  /** 造一个"已出过某题"的上一回合状态（历史行形如落库形状） */
  function stateWithHistory(history: unknown) {
    return {
      checkpointHistory: history,
      classroomContext: { stage: { current: 'teaching' } },
      sessionArtifacts: {},
    };
  }

  /** 一轮真实提交：学生答对 cp-1 → 历史留痕（含完整题面），返回本回合落库的 teachingState */
  async function answerAndConsumeCheckpoint() {
    const session = sessionRecord();
    mockClaimOperation.mockResolvedValue(claim(session));
    await processStudentMessage('sess-1', `理解检查：…我的答案：${ANSWER_TEXT}`, {
      operationClaim: claim(session) as never,
      checkpointId: 'cp-1',
      // 简答已停用字面匹配（2026-12-07）：本 helper 只要求「答对并消费」，直接给通过裁决。
      checkpointJudgement: {
        judgedBy: 'model-rubric' as const,
        passed: true,
        detail: '答到了题干所问',
      },
      checkpointSubmission: {},
    });
    return committedAt(0).teachingState;
  }

  /** 下一轮：模型又输出一道检查点候选（control.checkpoint），返回落库状态与回合结果 */
  async function emitCandidate(teachingState: Record<string, unknown>, candidate: Record<string, unknown>) {
    const session = sessionRecord({ teachingState, messages: MESSAGES_WITH_ANALYSIS });
    mockClaimOperation.mockResolvedValue(claim(session));
    mockTurnSkill.mockResolvedValue(turnSkillResult('我们再确认一下别的做法。', { checkpoint: candidate }));
    const result = await processStudentMessage('sess-1', '我明白了', {
      operationClaim: claim(session) as never,
    });
    const committed = committedAt(mockCommitTurnState.mock.calls.length - 1).teachingState;
    return { committed, result };
  }

  it('已答题面落历史（写侧）→ 下一轮同文候选被抑制 + 打遥测，课堂照常继续', async () => {
    // 第 1 轮：真实答题链路落历史（题面全文入档，供后续比对）
    const afterAnswer = await answerAndConsumeCheckpoint();
    expect(afterAnswer.checkpointHistory[0]).toEqual(expect.objectContaining({
      checkpointId: 'cp-1',
      question: CHECKPOINT.question,
    }));
    expect(afterAnswer.pendingCheckpoint).toBeUndefined();

    // 第 2 轮：模型再输出完全同文的题面 → 不再问第二遍
    const { committed, result } = await emitCandidate(afterAnswer, {
      type: 'short_answer',
      question: CHECKPOINT.question,
      expectedKeywords: ['重新|重填'],
    });

    expect(committed.pendingCheckpoint).toBeUndefined();
    expect(committed.lastCheckpointTurn).toBeUndefined();
    expect(result.checkpoint).toBeNull();
    // 课堂未被阻塞：回合正常产出回复与知识看板
    expect(result.aiResponse).toContain('别的做法');
    expect(mockRecordDegradation).toHaveBeenCalledWith(expect.objectContaining({
      source: 'ai-teaching/teaching-turn-checkpoint',
      severity: 'P2_DEGRADED',
      mitigationApplied: 'suppress-duplicate-checkpoint',
    }));
  })

  it('归一异写（大小写/空白/全半角标点）也命中同一题 → 抑制', async () => {
    const { committed, result } = await emitCandidate(
      stateWithHistory([{
        checkpointId: 'cp-old',
        title: '旧题',
        type: 'short_answer',
        passed: true,
        question: '  Water Cycle 里 Evaporation 与 Condensation  的区别是什么？',
      }]),
      { type: 'short_answer', question: 'water cycle里evaporation与condensation的区别是什么?' },
    );

    expect(committed.pendingCheckpoint).toBeUndefined();
    expect(result.checkpoint).toBeNull();
    expect(mockRecordDegradation).toHaveBeenCalledTimes(1);
  })

  it('异题（归一后不同）→ 正常出题，不打遥测', async () => {
    const { committed, result } = await emitCandidate(
      stateWithHistory([{
        checkpointId: 'cp-old',
        title: '旧题',
        type: 'short_answer',
        passed: true,
        question: CHECKPOINT.question,
      }]),
      { type: 'short_answer', question: OTHER_QUESTION, expectedKeywords: ['先分类'] },
    );

    expect(committed.pendingCheckpoint).toEqual(expect.objectContaining({
      question: OTHER_QUESTION,
      type: 'short_answer',
      allowSkip: true,
    }));
    expect(committed.lastCheckpointTurn).toBe(3);
    expect(result.checkpoint?.question).toBe(OTHER_QUESTION);
    expect(mockRecordDegradation).not.toHaveBeenCalled();
  })

  it('空/缺失历史 → 不受影响，照常出题', async () => {
    const { committed, result } = await emitCandidate(
      { classroomContext: { stage: { current: 'teaching' } }, sessionArtifacts: {} },
      // 简答题必须带答案键（2026-11-26 硬契约）：缺键的题会在引擎里被拦下重调，与本用例无关
      { type: 'short_answer', question: CANDIDATE_QUESTION, expectedKeywords: ['返工|重做'] },
    );

    expect(committed.pendingCheckpoint).toEqual(expect.objectContaining({ question: CANDIDATE_QUESTION }));
    expect(result.checkpoint?.question).toBe(CANDIDATE_QUESTION);
    expect(mockRecordDegradation).not.toHaveBeenCalled();
  })
})

describe('检查点概念归属兜底（EPOCH2 发现 #2 收尾）', () => {
  /** currentPoint 缺失、看板首点有名字 → 用首点兜底归属（此前直接 null=证据无键） */
  async function emitWithKnowledge(knowledge: Record<string, unknown>) {
    const session = sessionRecord({
      messages: MESSAGES_WITH_ANALYSIS,
      teachingState: { checkpointHistory: [], classroomContext: { stage: { current: 'teaching' } }, sessionArtifacts: {} },
    });
    mockClaimOperation.mockResolvedValue(claim(session));
    mockTurnSkill.mockResolvedValue({
      success: true,
      internal: { ext: { teachingTurnOutcome: { artifact: {
        reply: '我们把这个要点核对一遍。',
        analysis: { understanding: 0.8, engagement: 0.7, confusionPoints: [] },
        knowledge,
        control: { checkpoint: { type: 'single_choice', question: CANDIDATE_QUESTION, options: [{ id: 'A', content: '复制一份' }, { id: 'B', content: '删掉' }], correctOptionIds: ['A'] } },
        pedagogy: { strategies: ['feedback'] },
      } } } } });
    return processStudentMessage('sess-1', '这道题我想一下再答。', { operationClaim: claim(session) as never });
  }

  it('currentPoint 缺失 → 看板首点兜底归属', async () => {
    const result = await emitWithKnowledge({
      currentPoint: null,
      points: [{ name: '和弦标记与歌词对齐', status: 'learning', progress: 40 }],
    });
    expect(result.checkpoint?.conceptKey).toBeTruthy();
    expect(result.checkpoint?.conceptName).toBe('和弦标记与歌词对齐');
    expect(result.checkpoint?.conceptSource).toBe('derived');
  })

  it('双缺（无 currentPoint 且看板空）→ 无归属（宁缺勿挂占位键）', async () => {
    const result = await emitWithKnowledge({ currentPoint: null, points: [] });
    expect(result.checkpoint?.conceptKey).toBeUndefined();
  })
})

describe('isDuplicateCheckpointQuestion：同题判据（归一与边界）', () => {
  const question = 'Water Cycle 里 evaporation 与 condensation 的区别是什么？';

  it('完全同文 → 命中', () => {
    expect(isDuplicateCheckpointQuestion([{ checkpointId: 'cp-1', question }], question)).toBe(true);
  })

  it('异题不命中（只拦完全同文，换表征的新题不得被误杀）', () => {
    expect(isDuplicateCheckpointQuestion([{ question: `${question}请举例说明。` }], question)).toBe(false);
    expect(isDuplicateCheckpointQuestion([{ question: '另一个问题？' }], question)).toBe(false);
  })

  it('空历史 / 脏行 / 空题面 → 不命中（不因脏数据误抑制）', () => {
    expect(isDuplicateCheckpointQuestion(undefined, question)).toBe(false);
    expect(isDuplicateCheckpointQuestion([], question)).toBe(false);
    expect(isDuplicateCheckpointQuestion([{ checkpointId: 'cp-1' }], question)).toBe(false);
    expect(isDuplicateCheckpointQuestion([{ question: '   ' }], question)).toBe(false);
    expect(isDuplicateCheckpointQuestion([{ question }], '   ')).toBe(false);
  })

  it('旧行只有 title：短题仍可拦；长题 title 带省略号不与完整题面相等', () => {
    expect(isDuplicateCheckpointQuestion([{ title: '水分如何运输？' }], '水分如何运输？')).toBe(true);
    expect(isDuplicateCheckpointQuestion([{ title: `${question.slice(0, 20)}…` }], question)).toBe(false);
  })
})

describe('isDuplicateCheckpointQuestion：选项集合判等（#50 换措辞复问）', () => {
  const options = [
    { id: 'a', text: '先乘后加' },
    { id: 'b', text: '先加后乘' },
    { id: 'c', text: '都可以' },
  ];

  it('题面换措辞但选项集合相同 → 命中', () => {
    expect(isDuplicateCheckpointQuestion(
      [{ question: '计算 2+3×4 时先算什么？', options }],
      { question: '下面哪个运算顺序是对的？', options: [...options].reverse() },
    )).toBe(true);
  });

  it('选项集合不同 → 不命中（新题不被误杀）', () => {
    expect(isDuplicateCheckpointQuestion(
      [{ question: '计算 2+3×4 时先算什么？', options }],
      { question: '2×3×4 等于多少？', options: [{ text: '24' }, { text: '18' }] },
    )).toBe(false);
  });

  it('只有一个选项时不按集合判等（避免通用二选一误杀）', () => {
    expect(isDuplicateCheckpointQuestion(
      [{ options: [{ text: '对' }] }],
      { options: [{ text: '对' }] },
    )).toBe(false);
  });
})

describe('stripAffirmationsOnFailedVerdict：肯定语句子级剥离（拍板 #5 切口1 纯函数）', () => {
  const strip = (reply: string) => stripAffirmationsOnFailedVerdict(reply);

  it('命中句剥离、纠正句保留', () => {
    const result = strip('答对了！你的回答完全正确。我们再对照一遍：这道题的关键动作是重填。');
    expect(result.applied).toBe(true);
    expect(result.reply).toBe('我们再对照一遍：这道题的关键动作是重填。');
    expect(result.stripped).toHaveLength(2);
  })

  it('否定/疑问/接近语不误杀（「不错」是肯定语、「错」是否定语的正则边界钉死）', () => {
    // 整句全是否定/接近语 → 零命中
    expect(strip('差一点就答对了，再想想。').applied).toBe(false);
    expect(strip('答对了吗？我们看看每个要点。').applied).toBe(false);
    expect(strip('答案不对哦，正确方向是重填一遍。').applied).toBe(false);
    // 「做得不错」必须命中（(?<!不)错 负向断言不许吞掉它）
    expect(strip('做得不错。不过流程上还缺一步核对。').applied).toBe(true);
  })

  it('肯定语开头的短句也算盖章（很好，我们继续）', () => {
    const result = strip('很好，我们继续下一个要点。这里的关键动作是重填。');
    expect(result.applied).toBe(true);
    expect(result.reply).not.toContain('很好');
  })

  it('整句全中/剥后过短 → flagged-only 放行原文', () => {
    const allHit = strip('答对了！');
    expect(allHit.applied).toBe(false);
    expect(allHit.reply).toBe('答对了！');
    expect(allHit.stripped).toEqual(['答对了！']);
    const shortRemain = strip('答对了！重填。');
    expect(shortRemain.applied).toBe(false);
    expect(shortRemain.stripped).toHaveLength(1);
  })

  it('无命中 / 非字符串 → 原样返回零命中', () => {
    expect(strip('我们再对照一遍：这道题的关键动作是重填。')).toEqual({ reply: '我们再对照一遍：这道题的关键动作是重填。', stripped: [], applied: false });
    expect(stripAffirmationsOnFailedVerdict(null)).toEqual({ reply: '', stripped: [], applied: false });
  })
})

describe('反馈硬门接线（拍板 #5 切口1+2）：code 判错回合的回复剥离 + 遥测', () => {
  function failingJudgement() {
    // 这里测的是 code 裁决回合的反馈硬门；简答生产链路已改 model-rubric，但选择题仍会走 code。
    return { passed: false, understanding: 0.8, judgedBy: 'code' as const, detail: '缺少要点：重填' };
  }

  it('判错 + 回复含肯定语 → 落库与 aiResponse 均已剥离 + MODEL_AFFIRMATION_MISMATCH 遥测', async () => {
    const session = sessionRecord();
    mockClaimOperation.mockResolvedValue(claim(session));
    mockTurnSkill.mockResolvedValue(turnSkillResult('答对了！你的回答完全正确。我们再对照一遍：这道题的关键动作是重填。'));

    const result = await processStudentMessage('sess-1', '理解检查：…我的答案：我把表复制一份再填一遍。', {
      operationClaim: claim(session) as never,
      checkpointId: 'cp-1',
      checkpointJudgement: failingJudgement(),
      checkpointSubmission: {},
    });

    expect(result.checkpointResolution).toEqual({ passed: false, understanding: 0.8, judgedBy: 'code' });
    expect(result.aiResponse).not.toContain('答对了');
    expect(result.aiResponse).not.toContain('完全正确');
    expect(result.aiResponse).toContain('再对照一遍');
    // 落库消息与返回口径一致（同一份筛查后的文本）
    const committed = committedAt(0);
    expect(committed.messages[committed.messages.length - 1].content).toBe(result.aiResponse);
    expect(mockRecordDegradation).toHaveBeenCalledWith(expect.objectContaining({
      source: 'ai-teaching/teaching-turn-engine',
      faultCategory: 'MODEL_AFFIRMATION_MISMATCH',
      severity: 'P2_DEGRADED',
      mitigationApplied: 'strip-affirmation-sentences',
    }));
  })

  it('判错 + 回复无肯定语 → 原样放行，零遥测', async () => {
    const session = sessionRecord();
    mockClaimOperation.mockResolvedValue(claim(session));
    mockTurnSkill.mockResolvedValue(turnSkillResult('这题还没对。我们再对照一遍：这道题的关键动作是重填。'));

    const result = await processStudentMessage('sess-1', '理解检查：…我的答案：我把表复制一份再填一遍。', {
      operationClaim: claim(session) as never,
      checkpointId: 'cp-1',
      checkpointJudgement: failingJudgement(),
      checkpointSubmission: {},
    });

    expect(result.aiResponse).toBe('这题还没对。我们再对照一遍：这道题的关键动作是重填。');
    expect(mockRecordDegradation).not.toHaveBeenCalled();
  })

  it('判错 + 回复无肯定语但首句没给裁决 → 补一句确定性裁决句，按裁决句兜底单列遥测（不算肯定语违规）', async () => {
    const session = sessionRecord();
    mockClaimOperation.mockResolvedValue(claim(session));

    const result = await processStudentMessage('sess-1', '理解检查：…我的答案：我把表复制一份再填一遍。', {
      operationClaim: claim(session) as never,
      checkpointId: 'cp-1',
      checkpointJudgement: failingJudgement(),
      checkpointSubmission: {},
    });

    expect(result.aiResponse).toBe('这题还没对。我们再对照一遍：这道题的关键动作是重填。');
    expect(mockRecordDegradation).not.toHaveBeenCalledWith(expect.objectContaining({
      faultCategory: 'MODEL_AFFIRMATION_MISMATCH',
    }));
    expect(mockRecordDegradation).toHaveBeenCalledWith(expect.objectContaining({
      mitigationApplied: 'prepend-deterministic-verdict-opening',
    }));
  })

  it('判对 → 硬门不触发（肯定语原样保留）', async () => {
    const session = sessionRecord();
    mockClaimOperation.mockResolvedValue(claim(session));
    // 判对由语义复核给出（简答已停用字面匹配，2026-12-07）。
    const judgement = {
      judgedBy: 'model-rubric' as const,
      passed: true,
      detail: '答到了题干所问',
    };
    mockTurnSkill.mockResolvedValue(turnSkillResult('答对了！我们继续下一个要点。'));

    const result = await processStudentMessage('sess-1', '理解检查：…我的答案：表复制一份，数字重填一遍，还得再做一次核对。', {
      operationClaim: claim(session) as never,
      checkpointId: 'cp-1',
      checkpointJudgement: judgement,
      checkpointSubmission: {},
    });

    expect(result.aiResponse).toContain('答对了');
    expect(mockRecordDegradation).not.toHaveBeenCalled();
  })
})

describe('受理入口护栏（issue #210）：纯空白 message 不当真实教学回合', () => {
  it.each(['', '   ', '\n\n', '\t', ' \n\t '])(
    '空白 message %p → 抛「缺少消息内容」，不落库、不跑模型',
    async (blank) => {
      const session = sessionRecord();
      await expect(
        processStudentMessage('sess-1', blank, { operationClaim: claim(session) as never })
      ).rejects.toThrow('缺少消息内容');
      expect(mockTurnSkill).not.toHaveBeenCalled();
      expect(mockCommitTurnState).not.toHaveBeenCalled();
    }
  )

  it('非字符串 message → 同样拒绝（不向下游 .trim 抛 TypeError）', async () => {
    const session = sessionRecord();
    await expect(
      processStudentMessage('sess-1', 123 as never, { operationClaim: claim(session) as never })
    ).rejects.toThrow('缺少消息内容');
    expect(mockTurnSkill).not.toHaveBeenCalled();
    expect(mockCommitTurnState).not.toHaveBeenCalled();
  })

  it('resume-continue 空 message 豁免（断线续讲无学生新输入，保住既有行为）', async () => {
    const session = sessionRecord();
    mockClaimOperation.mockResolvedValue(claim(session));
    const result = await processStudentMessage('sess-1', '', {
      operationClaim: claim(session) as never,
      kind: 'resume-continue',
    });
    expect(result).toBeDefined();
    // 续讲不落库伪 user 消息
    const committed = committedAt(0);
    expect(committed.messages.some((m) => m.role === 'user' && m.content === '')).toBe(false);
  })
})
