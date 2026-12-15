/**
 * 真实会话控制台同构端点测试（遗留项 1：SessionCockpit 适配真实教学会话）
 * - 未知 sessionId → 404
 * - teaching_sessions → 同构载荷（goal/path/teaching/runtime/stageResults/evidence/timeline）
 * - goal_conversations → 同构载荷（无 path / 无 teaching 的降级空态）
 * - buildTimeline 时间升序 + 类型齐全
 */

const mockPrisma = {
  teaching_sessions: { findUnique: jest.fn(), findMany: jest.fn() },
  virtual_sessions: { findUnique: jest.fn().mockResolvedValue(null) },
  // 消息子表（水合）：侧表无行 → 旧会话回退读列，测试用列数据不受影响
  teaching_session_messages: { findMany: jest.fn().mockResolvedValue([]) },
  goal_conversations: { findUnique: jest.fn(), findFirst: jest.fn() },
  learning_paths: { findUnique: jest.fn() },
  milestones: { findMany: jest.fn() },
  subtasks: { findUnique: jest.fn() },
  learner_evidence: { findMany: jest.fn() },
  // 本节课负荷聚合（session_load 行）；默认无行 → teaching.sessionLoad = null
  learning_metrics: { findUnique: jest.fn().mockResolvedValue(null) },
};

jest.mock('../../config/database', () => ({ __esModule: true, default: mockPrisma }));
jest.mock('../../config/system-database', () => ({
  __esModule: true,
  default: { $executeRawUnsafe: jest.fn().mockResolvedValue([]), $disconnect: jest.fn() },
}));

// 资料仓库落盘在 data/uploads/materials/<userId>/（fs），测试按空仓对待，需要时逐例注入
const mockListMaterials = jest.fn().mockReturnValue([]);
const mockReadMaterial = jest.fn().mockReturnValue(null);
jest.mock('../../services/materials/material-store', () => ({
  __esModule: true,
  listMaterials: (...args: unknown[]) => mockListMaterials(...args),
  readMaterial: (...args: unknown[]) => mockReadMaterial(...args),
}));

import router, { buildTimeline, teachingSessionHistoryOf } from '../admin/session-console';
import { toErrorPayload } from '../../core/app-error';

interface RouterLayer {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
    stack?: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
}

interface MockResponse {
  status: jest.Mock;
  json: jest.Mock;
}

interface TimelineEntry {
  kind: string;
  time: string;
  title?: string;
  detail?: string;
  [key: string]: unknown;
}

interface MaterialView {
  id?: string;
  name?: string;
}

function getRouteHandler(path: string, method: 'get' | 'post') {
  const stack = (router as unknown as { stack: RouterLayer[] }).stack;
  const layer = stack.find((item) => item.route?.path === path && item.route?.methods?.[method]);
  const routeStack = layer?.route?.stack;
  if (!routeStack) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`);
  const handle = routeStack[routeStack.length - 1].handle;
  return (req: unknown, res: MockResponse, next?: (err?: unknown) => void) =>
    handle(req, res, next ?? createNext(res));
}

function createResponse(): MockResponse {
  const res: MockResponse = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

function createNext(res: MockResponse) {
  return (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false);
      res.status(payload.status).json(payload.body);
    }
  };
}

function teachingSessionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ts_real_1',
    userId: 'user_1',
    taskId: 'task_1',
    learningPathId: 'lp_1',
    milestoneId: 'ms_1',
    subject: 'Python 入门',
    topic: '函数练习 2/5：参数与返回值',
    taskType: 'practice',
    mode: 'tutor',
    status: 'completed',
    messages: JSON.stringify([
      { role: 'user', content: '我不理解作用域', timestamp: '2026-08-12T14:00:00.000Z' },
      { role: 'assistant', content: '作用域是变量可见的范围…', timestamp: '2026-08-12T14:00:05.000Z' },
    ]),
    knowledgeState: JSON.stringify([
      { name: '作用域', status: 'learning', progress: 0.6 },
      { name: '默认参数', status: 'mastered', progress: 1 },
    ]),
    teachingState: JSON.stringify({
      extensionRuntime: { active: true, turns: 2, maxTurns: 5 },
    }),
    wrapup: JSON.stringify({
      status: 'complete',
      summary: {
        topicSummary: '围绕函数作用域展开…',
        knowledgeSummary: '掌握默认参数…',
        practiceAdvice: '完成 3 道纯函数改写练习。',
        learningEvaluation: '通过但用时偏长。',
      },
      sources: { summary: 'model' },
      generatedAt: '2026-08-12T15:00:00.000Z',
      /* 2026-11-24 运营可见性：评估/落库/控制态/影子此前被 wrapupView 裁掉，这里钉住透出形状 */
      evaluation: {
        sessionLss: 6.2,
        sessionKtl: 7.1,
        sessionLf: 4.3,
        confidence: 0.78,
        evaluationSource: 'model',
        metricTiers: { sessionLss: 'mid', sessionKtl: 'high', sessionLf: 'low' },
        reasoning: '多数回合能独立完成，末段略有疲劳。',
      },
      stateUpdate: { lss: 6.0, ktl: 6.5, lf: 4.4, lsb: -0.2, timestamp: '2026-08-12T15:00:00.000Z' },
      controlStateSnapshot: {
        paceMode: 'recover',
        challengeLevelCap: 'low',
        conceptLoad: 'low',
        reviewPriority: 'high',
        checkpointNeed: 'low',
        shouldAvoidNewConcepts: true,
        shouldPreferConsolidation: true,
        controlFlags: { distressRecover: true, distressRecoverAt: '2026-08-11T09:00:00.000Z' },
      },
      shadowDeterministic: {
        formulaVersion: 'session-eval-det-v2',
        recordedAt: '2026-08-12T15:00:01.000Z',
        deterministic: {
          lss: 6.1, ktl: 6.8, lf: 4.2, confidence: 0.72, basis: 'per-turn-observations',
          turnCount: 6,
          hardSignals: { checkpointSamples: 4, independentPasses: 3, firstAttemptPasses: 2, attempts: 5 },
        },
        llm: { lss: 6.2, ktl: 7.1, lf: 4.3, confidence: 0.78, tiers: { sessionLss: 'mid', sessionKtl: 'high', sessionLf: 'low' } },
        delta: { lss: -0.1, ktl: -0.3, lf: -0.1 },
      },
      extensionObservability: {
        kind: 'extension', phase: 'observation', turnCount: 3, sessionLss: 6, sessionLf: 2.5, learnedConcepts: ['作用域'],
      },
    }),
    advisory: JSON.stringify({ shouldSuggest: true, priority: 'medium', rationale: '建议复习', ui: { title: '复习', body: '建议下课前插入图例复盘。' } }),
    startTime: new Date('2026-08-12T14:00:00.000Z'),
    endTime: new Date('2026-08-12T14:20:00.000Z'),
    duration: 1200,
    revision: 1,
    openKey: null,
    operationId: null,
    operationKind: null,
    operationLeaseExpiresAt: null,
    createdAt: new Date('2026-08-12T14:00:00.000Z'),
    updatedAt: new Date('2026-08-12T14:20:00.000Z'),
    users: { id: 'user_1', name: '陈晓', email: 'chenxiao@example.com' },
    ...overrides,
  };
}

function goalConversationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'gc_1',
    userId: 'user_1',
    status: 'completed',
    stage: 'completed',
    description: '学会用 Python 处理 Excel 报表',
    messages: JSON.stringify([
      { role: 'user', content: '我想学 Python 处理表格', time: '2026-08-11T10:00:00.000Z' },
      { role: 'ai', content: '好的，我们先明确你的真实问题…', time: '2026-08-11T10:00:10.000Z' },
    ]),
    collectedData: JSON.stringify({
      messages: [
        { role: 'user', content: '我想学 Python 处理表格', time: '2026-08-11T10:00:00.000Z' },
        { role: 'ai', content: '好的，我们先明确你的真实问题…', time: '2026-08-11T10:00:10.000Z' },
      ],
      confidence: 0.85,
      stage: 'completed',
      understanding: { real_problem: '手动汇总周报耗时' },
    }),
    learningPathId: 'lp_1',
    completedAt: new Date('2026-08-11T10:30:00.000Z'),
    createdAt: new Date('2026-08-11T10:00:00.000Z'),
    updatedAt: new Date('2026-08-11T10:30:00.000Z'),
    users: { id: 'user_1', name: '陈晓', email: 'chenxiao@example.com' },
    ...overrides,
  };
}

function milestoneRows() {
  return [
    {
      id: 'ms_1',
      learningPathId: 'lp_1',
      stageNumber: 1,
      title: '函数基础',
      description: '参数与返回值',
      estimatedHours: 4,
      status: 'completed',
      startedAt: new Date('2026-08-11T11:00:00.000Z'),
      completedAt: new Date('2026-08-12T13:00:00.000Z'),
      subtasks: [
        { id: 'task_0', title: '函数定义', status: 'completed', order: 1, completedAt: new Date('2026-08-11T12:00:00.000Z') },
        { id: 'task_1', title: '参数与返回值', status: 'completed', order: 2, completedAt: new Date('2026-08-12T13:00:00.000Z') },
      ],
    },
    {
      id: 'ms_2',
      learningPathId: 'lp_1',
      stageNumber: 2,
      title: '作用域',
      description: '局部与全局',
      estimatedHours: 3,
      status: 'active',
      startedAt: new Date('2026-08-12T14:00:00.000Z'),
      completedAt: null,
      subtasks: [
        { id: 'task_2', title: '作用域练习', status: 'in_progress', order: 1, completedAt: null },
      ],
    },
  ];
}

describe('GET /api/admin/session-console/:sessionId', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.teaching_sessions.findUnique.mockResolvedValue(null);
    mockPrisma.goal_conversations.findUnique.mockResolvedValue(null);
  });

  it('未知 sessionId → 404（非教学会话/目标对话）', async () => {
    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'nope' } }, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json.mock.calls[0][0].success).toBe(false);
  });

  it('teaching_sessions：完整载荷映射（goal 经 path 反查 / path 里程碑 / teaching 当前任务 / evidence 摘要 / timeline）', async () => {
    const session = teachingSessionRow();
    const conversation = goalConversationRow();
    mockPrisma.teaching_sessions.findUnique.mockResolvedValue(session);
    mockPrisma.goal_conversations.findFirst.mockResolvedValue(conversation);
    mockPrisma.learning_paths.findUnique.mockResolvedValue({
      id: 'lp_1',
      title: 'Python 入门学习路径',
      name: 'Python 入门学习路径',
      description: '从基础到自动化',
      difficulty: 'beginner',
      estimatedHours: 40,
      status: 'active',
      totalMilestones: 2,
      completedMilestones: 1,
      createdAt: new Date('2026-08-11T11:00:00.000Z'),
    });
    mockPrisma.milestones.findMany.mockResolvedValue(milestoneRows());
    mockPrisma.subtasks.findUnique.mockResolvedValue({ id: 'task_1', title: '参数与返回值' });
    mockPrisma.learner_evidence.findMany.mockResolvedValue([
      { id: 'lev_1', evidenceType: 'lesson:completed', confidence: 0.9, occurredAt: new Date('2026-08-12T14:20:00.000Z'), payload: '{"performance":"ok"}' },
      { id: 'lev_2', evidenceType: 'lesson:completed', confidence: 0.8, occurredAt: new Date('2026-08-12T14:25:00.000Z'), payload: '{}' },
      { id: 'lev_3', evidenceType: 'learner:confusion:detected', confidence: 0.7, occurredAt: new Date('2026-08-12T14:10:00.000Z'), payload: '{}' },
    ]);

    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'ts_real_1' } }, res);

    expect(res.status).not.toHaveBeenCalled();
    const data = res.json.mock.calls[0][0].data;
    expect(data.kind).toBe('teaching');
    expect(data.sessionId).toBe('ts_real_1');
    // 学习者身份（2026-10-18）：页头据此显示「这是谁的会话」并给出去学习者详情的入口
    expect(data.learner).toEqual({ id: 'user_1', name: '陈晓', email: 'chenxiao@example.com' });

    // goal 经 learningPathId 反查
    expect(data.goal.conversationId).toBe('gc_1');
    expect(data.goal.ready).toBe(true);
    expect(data.goal.confidence).toBe(0.85);

    // path：里程碑 + 子任务 + 进度
    expect(data.path.id).toBe('lp_1');
    expect(data.path.totalMilestones).toBe(2);
    expect(data.path.milestones).toHaveLength(2);
    expect(data.path.milestones[0].tasks).toHaveLength(2);
    expect(data.path.milestones[0].tasks[1].completed).toBe(true);
    expect(data.runtime.stageStatus.path.generated).toBe(true);
    expect(data.runtime.bindings.learningPathId).toBe('lp_1');

    // teaching：当前任务/阶段/进度（teaching 阶段由 teaching_sessions.status + taskId/milestone 推导）
    expect(data.teaching.teachingSessionId).toBe('ts_real_1');
    expect(data.teaching.taskTitle).toBe('参数与返回值');
    expect(data.teaching.messageCount).toBe(1);
    expect(data.teaching.wrapup.summary.learningEvaluation).toContain('通过');
    // 延伸课观测必须透出：视图裁剪曾把它砍掉，座舱「延伸学观测」条对真实会话不可达
    expect(data.teaching.wrapup.extensionObservability).toMatchObject({ turnCount: 3, sessionLss: 6, sessionLf: 2.5 });
    // 评估与控制态（2026-11-24）：LLM 档位/落库状态/收束控制态/影子对比都要对运营可见
    expect(data.teaching.wrapup.evaluation).toMatchObject({
      sessionLss: 6.2, sessionKtl: 7.1, sessionLf: 4.3, confidence: 0.78,
    });
    expect(data.teaching.wrapup.evaluation.tiers).toEqual({ sessionLss: 'mid', sessionKtl: 'high', sessionLf: 'low' });
    expect(data.teaching.wrapup.stateUpdate).toMatchObject({ lss: 6, ktl: 6.5, lf: 4.4, lsb: -0.2 });
    expect(data.teaching.wrapup.controlState).toMatchObject({
      paceMode: 'recover', challengeLevelCap: 'low', conceptLoad: 'low', checkpointNeed: 'low',
      controlFlags: { distressRecover: true, distressRecoverAt: '2026-08-11T09:00:00.000Z' },
    });
    expect(data.teaching.wrapup.shadowDeterministic.deterministic.hardSignals).toMatchObject({
      checkpointSamples: 4, independentPasses: 3,
    });
    expect(data.teaching.wrapup.shadowDeterministic.delta).toEqual({ lss: -0.1, ktl: -0.3, lf: -0.1 });
    // 延伸进行中：实时回合进度从 teachingState 透出（真人延伸课座舱「延伸中」条）
    expect(data.stageResults.teaching.extensionRuntime).toEqual({ active: true, turns: 2, maxTurns: 5 });
    expect(data.teaching.extensionRuntime).toEqual({ active: true, turns: 2, maxTurns: 5 });
    expect(data.runtime.currentStage).toBe('wrapup');
    expect(data.runtime.bindings.currentTaskId).toBe('task_1');
    expect(data.runtime.stageStatus.learning.wrapup).toBeTruthy();

    // stageResults 契约对齐：blackbox=null（真实会话无黑盒数据）
    expect(data.stageResults.blackbox).toBeNull();
    expect(data.stageResults.goal.conversationId).toBe('gc_1');
    expect(data.stageResults.teaching.wrapup).toBeTruthy();

    // learner_evidence 摘要
    expect(data.evaluation.total).toBe(3);
    expect(data.evaluation.types).toHaveLength(2);
    expect(data.evaluation.avgConfidence).toBeCloseTo(0.8, 1);

    // 时间线：goal 消息 / path 里程碑 / teaching 消息 / evidence / wrapup 齐全且升序
    const timeline = data.timeline as TimelineEntry[];
    expect(timeline.length).toBeGreaterThanOrEqual(5);
    const kinds = new Set(timeline.map((t) => t.kind));
    expect(kinds.has('goal')).toBe(true);
    expect(kinds.has('path')).toBe(true);
    expect(kinds.has('teaching')).toBe(true);
    expect(kinds.has('evidence')).toBe(true);
    const times = timeline.map((t) => t.time);
    expect([...times].sort()).toEqual(times);
  });

  it('teaching_sessions：无 goal/path 关联 → goal/path 空态降级（null），不为虚拟 API 报错', async () => {
    const session = teachingSessionRow({ learningPathId: null, milestoneId: null, taskId: 'task_orphan' });
    mockPrisma.teaching_sessions.findUnique.mockResolvedValue(session);
    mockPrisma.goal_conversations.findFirst.mockResolvedValue(null);
    mockPrisma.learning_paths.findUnique.mockResolvedValue(null);
    mockPrisma.milestones.findMany.mockResolvedValue([]);
    mockPrisma.subtasks.findUnique.mockResolvedValue(null);
    mockPrisma.learner_evidence.findMany.mockResolvedValue([]);

    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'ts_real_1' } }, res);

    const data = res.json.mock.calls[0][0].data;
    expect(data.goal).toBeNull();
    expect(data.path).toBeNull();
    expect(data.evaluation).toBeNull();
    expect(data.runtime.currentStage).toBe('wrapup');
    expect(data.runtime.stageStatus.goal).toBeNull();
    expect(data.conversations.goal.messages).toEqual([]);
    expect(data.timeline.length).toBeGreaterThanOrEqual(1);
  });

  it('goal_conversations：path 已生成 + teaching 历史 → currentStage=teaching；无 path → goal', async () => {
    const conversation = goalConversationRow();
    mockPrisma.goal_conversations.findUnique.mockResolvedValue(conversation);
    mockPrisma.learning_paths.findUnique.mockResolvedValue({
      id: 'lp_1',
      title: 'Python 入门学习路径',
      status: 'active',
      totalMilestones: 2,
      completedMilestones: 0,
      createdAt: new Date('2026-08-11T11:00:00.000Z'),
    });
    mockPrisma.milestones.findMany.mockResolvedValue(milestoneRows());
    mockPrisma.teaching_sessions.findMany.mockResolvedValue([
      teachingSessionRow({ status: 'active', wrapup: null }),
    ]);
    mockPrisma.learner_evidence.findMany.mockResolvedValue([]);

    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'gc_1' } }, res);

    const data = res.json.mock.calls[0][0].data;
    expect(data.kind).toBe('goal');
    expect(data.learner).toEqual({ id: 'user_1', name: '陈晓', email: 'chenxiao@example.com' });
    expect(data.goal.conversationId).toBe('gc_1');
    expect(data.goal.ready).toBe(true);
    expect(data.runtime.currentStage).toBe('teaching');
    expect(data.runtime.bindings.teachingSessionId).toBe('ts_real_1');
    expect(data.conversations.goal.messages).toHaveLength(2);
    // role 'ai' 归一为 assistant
    expect(data.conversations.goal.messages[1].role).toBe('assistant');

    // 无 path 的 goal（降级）
    mockPrisma.learning_paths.findUnique.mockResolvedValue(null);
    mockPrisma.milestones.findMany.mockResolvedValue([]);
    mockPrisma.teaching_sessions.findMany.mockResolvedValue([]);
    const res2 = createResponse();
    const conv2 = goalConversationRow({ learningPathId: null, status: 'active', stage: 'proposing' });
    mockPrisma.goal_conversations.findUnique.mockResolvedValue(conv2);
    await handler({ params: { sessionId: 'gc_1' } }, res2);
    const data2 = res2.json.mock.calls[0][0].data;
    expect(data2.path).toBeNull();
    expect(data2.teaching).toBeNull();
    expect(data2.runtime.currentStage).toBe('goal');
    expect(data2.runtime.stageStatus.goal.ready).toBe(false);
  });

  /* 2026-12-06 数据复查（用户「学习者资料里混着跨路径的 MZ/T 218 与 wf-physics8.md」）：
     控制台原先把账号资料库整体投影出来。现在按本路径生成快照里的 materialRefs 收窄：
     引用过的才列；快照没记引用（旧数据）才退回全量，避免把「无从判断」当成「一份都没用」。 */
  it('学习者资料按本路径引用收窄：只列 materialRefs 引用过的，旧快照退回全量', async () => {
    const material = (id: string, name: string) => ({
      id,
      name,
      ext: 'md',
      format: 'markdown',
      size: 1024,
      charCount: 2048,
      structure: { headingCount: 3 },
      anchors: [],
      warnings: [],
      createdAt: '2026-08-01T10:00:00.000Z',
      origin: 'upload' as const,
      brief: null,
    });
    mockListMaterials.mockReturnValue([
      material('mat_a', '《乡土中国》复习提纲.md'),
      material('mat_b', 'MZ/T 218 适老化文档.md'),
      material('mat_c', 'wf-physics8.md'),
    ]);
    mockPrisma.goal_conversations.findUnique.mockResolvedValue(goalConversationRow());
    mockPrisma.milestones.findMany.mockResolvedValue([]);
    mockPrisma.teaching_sessions.findMany.mockResolvedValue([]);
    mockPrisma.learner_evidence.findMany.mockResolvedValue([]);

    // 快照里有引用：只引用 mat_a
    mockPrisma.learning_paths.findUnique.mockResolvedValue({
      id: 'lp_1',
      status: 'active',
      createdAt: new Date('2026-08-11T11:00:00.000Z'),
      aiPromptTemplate: JSON.stringify({
        materialRefs: { byStage: { '1': [{ materialId: 'mat_a', sectionTitle: '差序格局' }] }, byTask: {} },
      }),
    });
    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'gc_1' } }, res);
    let materials = res.json.mock.calls[0][0].data.materials as MaterialView[];
    expect(materials.map((m) => m.id)).toEqual(['mat_a']);
    expect(materials.map((m) => m.name)).not.toContain('MZ/T 218 适老化文档.md');

    // 旧快照（无 materialRefs）：无从判断 → 退回全量
    mockPrisma.learning_paths.findUnique.mockResolvedValue({
      id: 'lp_1',
      status: 'active',
      createdAt: new Date('2026-08-11T11:00:00.000Z'),
      aiPromptTemplate: JSON.stringify({ sceneFraming: { normalizedInput: {} } }),
    });
    const res2 = createResponse();
    await handler({ params: { sessionId: 'gc_1' } }, res2);
    materials = res2.json.mock.calls[0][0].data.materials as MaterialView[];
    expect(materials).toHaveLength(3);
    // 夹具回位：后面的用例按空仓断言
    mockListMaterials.mockReturnValue([]);
  });


  // 2026-12-05 目标页右栏同步：后台不再读 understanding 手拼字段，而是直接透出
  // C 端 collectedData.confirmedProposal + lastConfirmation，前端复用同一确认面板。
  it('goal.proposal：透出 confirmedProposal 与 lastConfirmation；无提案 → null', async () => {
    const confirmedProposal = {
      real_problem: '周报取数全靠手动复制',
      first_deliverable: '独立写出周报取数查询',
      plannedMilestones: 3,
      previewStages: ['取数基础', '聚合与分组', '周报实战'],
    };
    mockPrisma.goal_conversations.findUnique.mockResolvedValue(goalConversationRow({
      learningPathId: null,
      collectedData: JSON.stringify({
        messages: [{ role: 'user', content: '我想学 SQL 取数', time: '2026-08-11T10:00:00.000Z' }],
        confidence: 0.9,
        confirmedProposal,
        lastConfirmation: { channel: 'chat', at: '2026-08-11T10:05:00.000Z', replyPreview: '就按这个方案' },
        understanding: { real_problem: '手动汇总周报耗时' },
      }),
    }));
    mockPrisma.learning_paths.findUnique.mockResolvedValue(null);
    mockPrisma.milestones.findMany.mockResolvedValue([]);
    mockPrisma.teaching_sessions.findMany.mockResolvedValue([]);
    mockPrisma.learner_evidence.findMany.mockResolvedValue([]);

    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'gc_1' } }, res);
    const data = res.json.mock.calls[0][0].data;
    expect(data.goal.proposal).toEqual({
      proposal: confirmedProposal,
      confirmation: { channel: 'chat', at: '2026-08-11T10:05:00.000Z', replyPreview: '就按这个方案' },
    });

    // 旧会话没有 confirmedProposal → null，前端回落到「尚未生成目标确认方案」
    mockPrisma.goal_conversations.findUnique.mockResolvedValue(goalConversationRow({ learningPathId: null }));
    const res2 = createResponse();
    await handler({ params: { sessionId: 'gc_1' } }, res2);
    expect(res2.json.mock.calls[0][0].data.goal.proposal).toBeNull();
  });

  // 2026-10-28 数据审计回归：R8 时间模型 / R5 材料需求 / 成功标准与约束此前只在
  // 「查看原始数据」的整包 JSON 里；goal.understanding 视图必须把它们带出，
  // 且无可映射字段时裁成 null（前端不渲染占位）。路径截止日同批带出（库里 17 条有值）。
  it('goal.understanding / path.deadline：R8 时间模型与 R5 材料需求带出；全空返回 null', async () => {
    const understanding = {
      time_dimensions: { timeModelVersion: 2, objectiveScopeHours: 20, sessionsLengthMin: 60, deadlineDate: '2026-12-31', scopeAnchor: '按 4 个阶段估' },
      needsMaterial: { kind: '官方考试信息', title: '健康管理师报考要求', why: '地区差异大', queries: ['济南 健康管理师'], origin: 'public' },
      success_criteria: { observable_result: '能讲清流派与实验', acceptance_check: '不看资料连成一条线' },
      constraints_and_boundaries: ['非应试', '不排固定日程'],
      available_resources: { time_budget: '每周 5 小时', time_horizon: '3 个月' },
    };
    mockPrisma.goal_conversations.findUnique.mockResolvedValue(
      goalConversationRow({ collectedData: JSON.stringify({ messages: [], confidence: 0.8, understanding }) })
    );
    mockPrisma.learning_paths.findUnique.mockResolvedValue({
      id: 'lp_1',
      title: '婚礼弹唱准备',
      status: 'active',
      totalMilestones: 1,
      completedMilestones: 0,
      deadline: new Date('2027-01-10T00:00:00.000Z'),
      deadlineText: '距明年 1 月 10 号婚礼约三个月',
      createdAt: new Date('2026-08-11T11:00:00.000Z'),
    });
    mockPrisma.milestones.findMany.mockResolvedValue([]);
    mockPrisma.teaching_sessions.findMany.mockResolvedValue([]);
    mockPrisma.learner_evidence.findMany.mockResolvedValue([]);

    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'gc_1' } }, res);
    const data = res.json.mock.calls[0][0].data;
    expect(data.goal.understanding).toMatchObject({
      timeDimensions: { timeModelVersion: 2, objectiveScopeHours: 20, sessionsLengthMin: 60, deadlineDate: '2026-12-31', scopeAnchor: '按 4 个阶段估' },
      needsMaterial: { kind: '官方考试信息', title: '健康管理师报考要求', queries: ['济南 健康管理师'], origin: 'public' },
      successCriteria: { observableResult: '能讲清流派与实验', acceptanceCheck: '不看资料连成一条线' },
      constraints: ['非应试', '不排固定日程'],
      availableResources: { timeBudget: '每周 5 小时', timeHorizon: '3 个月' },
    });
    expect(data.path.deadlineText).toBe('距明年 1 月 10 号婚礼约三个月');
    // 测试桩的 res.json 不做 JSON 序列化（Date 原样透出）；生产路径 res.json 会转 ISO 字符串
    expect(new Date(data.path.deadline as string).toISOString()).toContain('2027-01-10');

    // 旧格式（understanding 只有未映射字段）→ null，前端不渲染
    mockPrisma.goal_conversations.findUnique.mockResolvedValue(goalConversationRow());
    const res2 = createResponse();
    await handler({ params: { sessionId: 'gc_1' } }, res2);
    expect(res2.json.mock.calls[0][0].data.goal.understanding).toBeNull();
  });

  // 2026-10-11 走查回归：侧表权威的会话（全库 827/827 都有侧表行）课堂消息一度恒为 0 条
  // —— 水合把 messages 列覆写成数组后，teachingMessages 仍按 JSON 字符串解析，parse 抛错被兜底吞成 []。
  it('侧表有行（messages 列已置 null）→ 水合后的数组仍被读成课堂消息', async () => {
    mockPrisma.teaching_sessions.findUnique.mockResolvedValue(teachingSessionRow({ messages: null, status: 'discarded' }));
    mockPrisma.goal_conversations.findFirst.mockResolvedValue(goalConversationRow());
    mockPrisma.learning_paths.findUnique.mockResolvedValue(null);
    mockPrisma.milestones.findMany.mockResolvedValue([]);
    mockPrisma.subtasks.findUnique.mockResolvedValue(null);
    mockPrisma.learner_evidence.findMany.mockResolvedValue([]);
    mockPrisma.teaching_session_messages.findMany.mockResolvedValue([
      { id: 1, payload: JSON.stringify({ role: 'user', content: '产业园选址题怎么从材料里找点？', timestamp: '2026-08-12T14:00:00.000Z' }) },
      { id: 2, payload: JSON.stringify({ role: 'assistant', content: '先逐段圈依据，再按设问归类。', timestamp: '2026-08-12T14:00:05.000Z' }) },
      { id: 3, payload: JSON.stringify({ role: 'user', content: '图表里的信息也算依据吗？', timestamp: '2026-08-12T14:01:00.000Z' }) },
    ]);

    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'ts_real_1' } }, res);
    const data = res.json.mock.calls[0][0].data;

    expect(data.conversations.learning.messages).toHaveLength(3);
    expect(data.teaching.messageCount).toBe(2); // 侧表内 user 角色条数
    expect(data.teaching.messages[0].content).toContain('产业园选址');
    // 时间线：课堂消息按 teaching 源进入（修复前这一源断供）；末尾那条是 wrapup 的「会话总结已生成」
    const teachingEntries = (data.timeline as TimelineEntry[]).filter((t) => t.kind === 'teaching');
    expect(teachingEntries).toHaveLength(4);
    expect(teachingEntries[0].detail).toContain('产业园选址');
    expect(teachingEntries[2].title).toBe('学习者消息');
  });

  it('侧表消息带 figures/diagrams → 控制台原样透传，座舱能回放老师当时摆的板', async () => {
    mockPrisma.teaching_sessions.findUnique.mockResolvedValue(teachingSessionRow({ messages: null, status: 'discarded' }));
    mockPrisma.goal_conversations.findFirst.mockResolvedValue(goalConversationRow());
    mockPrisma.learning_paths.findUnique.mockResolvedValue(null);
    mockPrisma.milestones.findMany.mockResolvedValue([]);
    mockPrisma.subtasks.findUnique.mockResolvedValue(null);
    mockPrisma.learner_evidence.findMany.mockResolvedValue([]);
    const figure = { engine: 'svg', kind: 'matrix', spec: { rowLabels: ['06-16'], colLabels: ['15:00'], cells: [] } };
    const diagram = { engine: 'mermaid', code: 'graph TD; A-->B' };
    mockPrisma.teaching_session_messages.findMany.mockResolvedValue([
      { id: 1, payload: JSON.stringify({ role: 'assistant', content: '片段在板上。', timestamp: '2026-08-12T14:00:05.000Z', figures: [figure], diagrams: [diagram] }) },
    ]);

    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'ts_real_1' } }, res);
    const data = res.json.mock.calls[0][0].data;

    expect(data.teaching.messages[0].figures).toEqual([figure]);
    expect(data.teaching.messages[0].diagrams).toEqual([diagram]);
    expect(data.conversations.learning.messages[0].figures).toEqual([figure]);
  });

  // 2026-10-17：session_load 此前是「写了没人看」的死仓（全库 118 行、零运行时读取方）。
  // 控制台总结页成为它的第一个消费者；本用例钉住 API 侧的映射口径（无行 → null，不造 0）。
  it('本节课负荷聚合：有 session_load 行 → teaching.sessionLoad 带均值/峰值/依据分布/轮数', async () => {
    mockPrisma.teaching_sessions.findUnique.mockResolvedValue(teachingSessionRow({ status: 'completed' }));
    mockPrisma.goal_conversations.findFirst.mockResolvedValue(null);
    mockPrisma.learning_paths.findUnique.mockResolvedValue(null);
    mockPrisma.milestones.findMany.mockResolvedValue([]);
    mockPrisma.subtasks.findUnique.mockResolvedValue(null);
    mockPrisma.learner_evidence.findMany.mockResolvedValue([]);
    mockPrisma.learning_metrics.findUnique.mockResolvedValue({
      value: 0.264,
      metadata: JSON.stringify({ max: 0.4, basisDist: { semantic: 7 }, bandDist: { flow: 5, hint: 1, unknown: 1 }, perTurnCount: 7, scale: '0-1' }),
    });

    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'ts_real_1' } }, res);
    const data = res.json.mock.calls[0][0].data;

    expect(mockPrisma.learning_metrics.findUnique).toHaveBeenCalledWith({
      where: { sourceKey: 'session-load:ts_real_1' },
      select: { value: true, metadata: true },
    });
    expect(data.teaching.sessionLoad).toEqual({
      mean: 0.264,
      max: 0.4,
      basisDist: { semantic: 7 },
      bandDist: { flow: 5, hint: 1, unknown: 1 },
      perTurnCount: 7,
    });
  });

  it('本节课无负荷证据（旧会话 / 弃跑课）→ teaching.sessionLoad = null，不是 0', async () => {
    mockPrisma.teaching_sessions.findUnique.mockResolvedValue(teachingSessionRow({ status: 'completed' }));
    mockPrisma.goal_conversations.findFirst.mockResolvedValue(null);
    mockPrisma.learning_paths.findUnique.mockResolvedValue(null);
    mockPrisma.milestones.findMany.mockResolvedValue([]);
    mockPrisma.subtasks.findUnique.mockResolvedValue(null);
    mockPrisma.learner_evidence.findMany.mockResolvedValue([]);
    mockPrisma.learning_metrics.findUnique.mockResolvedValue(null);

    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'ts_real_1' } }, res);
    expect(res.json.mock.calls[0][0].data.teaching.sessionLoad).toBeNull();
  });

  // 2026-10-11 走查：goal 阶段会把学习者携带的资料与系统联网采集的资料纳入上下文，结果要在监控页可见
  it('目标对话控制台：学习者资料投影（上传 / 联网两类 + brief 理解摘要，正文不进载荷）', async () => {
    const conversation = goalConversationRow({ learningPathId: null });
    mockPrisma.goal_conversations.findUnique.mockResolvedValue(conversation);
    mockListMaterials.mockReturnValue([
      {
        id: 'mat_1',
        userId: 'user_1',
        name: '指南-抽取.txt',
        charCount: 22284,
        structure: { headingCount: 3 },
        anchors: [{ heading: '健康', location: '1', preview: 'x' }],
        warnings: ['占位告警'],
        createdAt: '2026-09-22T14:44:00.648Z',
        origin: 'upload',
        brief: { docType: '指南', subject: '学习与发展指南', audience: '教师', overview: '本文件为指导纲要…', coreConcepts: ['五大领域'], naturalDivisions: ['按五大领域'], toc: [{ title: 'A', gist: 'a' }] },
      },
      {
        id: 'mat_2',
        userId: 'user_1',
        name: '如何阅读一本书',
        charCount: 100035,
        structure: { headingCount: 0 },
        anchors: [],
        warnings: [],
        createdAt: '2026-09-26T00:06:24.026Z',
        fetchedAt: '2026-09-26T00:06:24.026Z',
        origin: 'web',
        sourceUrl: 'https://example.org/books/how-to-read.pdf',
        brief: null,
      },
    ]);

    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'gc_1' } }, res);
    const data = res.json.mock.calls[0][0].data;

    expect(mockListMaterials).toHaveBeenCalledWith('user_1');
    expect(data.kind).toBe('goal');
    expect(data.materials).toHaveLength(2);
    expect(data.materials[0]).toMatchObject({
      name: '指南-抽取.txt',
      origin: 'upload',
      charCount: 22284,
      headingCount: 3,
      anchorCount: 1,
      warningCount: 1,
      sourceUrl: null,
      brief: { docType: '指南', subject: '学习与发展指南', tocCount: 1 },
    });
    expect(data.materials[1]).toMatchObject({ origin: 'web', sourceUrl: 'https://example.org/books/how-to-read.pdf', brief: null });
    // 正文/大字段不进载荷（单份正文可达 100k 字符）
    expect(JSON.stringify(data.materials)).not.toContain('markdown');
  });

  it('资料读取失败不阻断控制台（fail-open 空列表）', async () => {
    mockPrisma.goal_conversations.findUnique.mockResolvedValue(goalConversationRow({ learningPathId: null }));
    mockListMaterials.mockImplementation(() => { throw new Error('disk down'); });

    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'gc_1' } }, res);

    expect(res.status).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0].data.materials).toEqual([]);
  });

  it('检查点带选项与学员选择（复核能看到 A/B/C/D），答案键不下发', async () => {
    const session = teachingSessionRow({
      teachingState: JSON.stringify({
        checkpointHistory: [
          {
            checkpointId: 'cp_choice_1',
            title: '左边那一派判断「心理问题从哪来」时依赖的共同前提',
            type: 'single_choice',
            question: '左边那一派（说法①②）判断「心理问题从哪来」时，依赖的共同前提是哪一个？',
            options: [
              { id: 'A', text: '原因在身体上，要能查得到、看得见才算数' },
              { id: 'B', text: '原因在意识之外，只能从症状和梦反推' },
            ],
            correctOptionIds: ['A'],
            expectedKeywords: ['查得到'],
            selectedOptionIds: ['A'],
            passed: true,
            judgedBy: 'code',
            understanding: 0.6,
          },
        ],
      }),
    });
    mockPrisma.teaching_sessions.findUnique.mockResolvedValue(session);

    const handler = getRouteHandler('/:sessionId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'ts_real_1' } }, res);

    expect(res.status).not.toHaveBeenCalled();
    const checkpoint = res.json.mock.calls[0][0].data.teaching.checkpoints[0];
    expect(checkpoint.options).toEqual([
      { id: 'A', text: '原因在身体上，要能查得到、看得见才算数' },
      { id: 'B', text: '原因在意识之外，只能从症状和梦反推' },
    ]);
    expect(checkpoint.selectedOptionIds).toEqual(['A']);
    // 答案键仍属服务端数据：整个载荷不得出现
    const raw = JSON.stringify(res.json.mock.calls[0][0]);
    expect(raw).not.toContain('correctOptionIds');
    expect(raw).not.toContain('expectedKeywords');
  });
});

describe('GET /api/admin/session-console/material/:sessionId/:materialId（资料全文，点开才取）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.teaching_sessions.findUnique.mockResolvedValue(null);
    mockPrisma.goal_conversations.findUnique.mockResolvedValue(null);
    mockReadMaterial.mockReturnValue(null);
  });

  it('未知会话 → 404；资料读权限收在会话边界（不接 userId 入参）', async () => {
    const handler = getRouteHandler('/material/:sessionId/:materialId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'nope', materialId: 'mat_1' } }, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(mockReadMaterial).not.toHaveBeenCalled();
  });

  it('goal 会话 → 按会话反查归属用户读盘返回全文；非该学习者资料 → 404', async () => {
    mockPrisma.goal_conversations.findUnique.mockResolvedValue(goalConversationRow());
    const handler = getRouteHandler('/material/:sessionId/:materialId', 'get');

    mockReadMaterial.mockReturnValue({
      record: { id: 'mat_1', userId: 'user_1', name: '指南-抽取.txt', origin: 'upload', charCount: 6, structure: {}, anchors: [], warnings: [], createdAt: '2026-09-22T14:44:00.648Z' },
      markdown: '正文全文内容',
    });
    const res = createResponse();
    await handler({ params: { sessionId: 'gc_1', materialId: 'mat_1' } }, res);

    expect(mockReadMaterial).toHaveBeenCalledWith('user_1', 'mat_1');
    const data = res.json.mock.calls[0][0].data;
    expect(data.name).toBe('指南-抽取.txt');
    expect(data.markdown).toBe('正文全文内容');
    expect(data.truncated).toBe(false);

    mockReadMaterial.mockReturnValue(null);
    const res2 = createResponse();
    await handler({ params: { sessionId: 'gc_1', materialId: 'mat_other' } }, res2);
    expect(res2.status).toHaveBeenCalledWith(404);
  });

  it('teaching 会话同样可取；超长正文截断并标记（20 万字封顶）', async () => {
    mockPrisma.teaching_sessions.findUnique.mockResolvedValue(teachingSessionRow());
    const long = 'x'.repeat(200_001);
    mockReadMaterial.mockReturnValue({
      record: { id: 'mat_big', userId: 'user_1', name: '大书.md', origin: 'web', charCount: 200_001, structure: {}, anchors: [], warnings: [], createdAt: '2026-09-26T00:06:24.026Z' },
      markdown: long,
    });
    const handler = getRouteHandler('/material/:sessionId/:materialId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'ts_real_1', materialId: 'mat_big' } }, res);

    const data = res.json.mock.calls[0][0].data;
    expect(data.truncated).toBe(true);
    expect(data.markdown).toHaveLength(200_000);
  });

  it('virtual_sessions 同样可按会话归属读取资料', async () => {
    mockPrisma.virtual_sessions.findUnique.mockResolvedValue({ userId: 'vl_user_1' });
    mockReadMaterial.mockReturnValue({
      record: { id: 'mat_vl', userId: 'vl_user_1', name: '虚拟资料.md', origin: 'upload', charCount: 4, structure: {}, anchors: [], warnings: [], createdAt: '2026-10-01T00:00:00.000Z' },
      markdown: '虚拟正文',
    });
    const handler = getRouteHandler('/material/:sessionId/:materialId', 'get');
    const res = createResponse();
    await handler({ params: { sessionId: 'vls_1', materialId: 'mat_vl' } }, res);

    expect(mockReadMaterial).toHaveBeenCalledWith('vl_user_1', 'mat_vl');
    expect(res.json.mock.calls[0][0].data.markdown).toBe('虚拟正文');
  });
});

describe('buildTimeline（时间线合成）', () => {
  it('按时间升序，goal/path/teaching/evidence 各源合并', () => {
    const timeline = buildTimeline({
      goalConversation: {
        messages: JSON.stringify([{ role: 'user', content: '目标', time: '2026-08-11T10:00:00.000Z' }]),
        collectedData: '{}',
      },
      pathView: {
        id: 'lp_1',
        title: '路径',
        createdAt: '2026-08-11T11:00:00.000Z',
        milestones: [
          { stageNumber: 1, title: 'M1', startedAt: '2026-08-11T11:05:00.000Z', completedAt: '2026-08-12T13:00:00.000Z', tasks: [{ title: '任务A', completedAt: '2026-08-12T12:00:00.000Z' }] },
        ],
      },
      teachingMessages: [
        { role: 'user', content: '我不懂', time: '2026-08-12T14:00:00.000Z' },
        { role: 'assistant', content: '解释', time: '2026-08-12T14:00:05.000Z' },
      ],
      evidence: [
        { occurredAt: new Date('2026-08-12T14:20:00.000Z'), evidenceType: 'lesson:completed', payload: '{}' },
      ],
      wrapup: { generatedAt: '2026-08-12T15:00:00.000Z' },
    });

    expect(timeline).toHaveLength(9);
    const times = timeline.map((t) => t.time);
    expect([...times].sort()).toEqual(times);
    expect(timeline[0].kind).toBe('goal');
    expect(timeline[timeline.length - 1].title).toBe('会话总结已生成');
  });

  it('证据条目给人读 detail（不再把 payload JSON 前缀摆到主视觉位），整包仍留在 raw', () => {
    const timeline = buildTimeline({
      evidence: [
        {
          occurredAt: new Date('2026-10-01T14:12:26.000Z'),
          evidenceType: 'path:created',
          payload: JSON.stringify({ pathId: 'lp_1', title: 'Python 服务容器化部署到 K8s', subject: 'Python' }),
        },
        {
          occurredAt: new Date('2026-10-01T14:24:38.000Z'),
          evidenceType: 'path:generated',
          payload: JSON.stringify({ pathId: 'lp_1', taskCount: 33, milestoneCount: 3, sourceConversationId: 'gc_1' }),
        },
        {
          occurredAt: new Date('2026-10-01T14:30:00.000Z'),
          evidenceType: 'lesson:completed',
          payload: '{}',
        },
      ],
    });

    const [created, generated, lesson] = timeline;

    expect(created.title).toBe('path:created'); // 原枚举保留（前端过中文词表）
    expect(created.detail).toBe('路径「Python 服务容器化部署到 K8s」');
    expect(created.raw).toContain('"pathId":"lp_1"');
    expect(generated.detail).toBe('已生成 33 个任务 / 3 个里程碑');
    // 空 payload 不再产生「 · {}」这种噪音
    expect(lesson.detail).toBe('');
    // 主视觉位不出现 JSON 花括号
    for (const t of timeline) expect(t.detail).not.toContain('{');
  });

  it('path:generated 证据主行读当前路径规模，不再与路径卡片打架', () => {
    const timeline = buildTimeline({
      pathView: {
        id: 'lp_1',
        title: 'SQL 取数',
        totalMilestones: 3,
        milestones: [
          { stageNumber: 1, tasks: [{ id: 't1' }, { id: 't2' }, { id: 't3' }] },
          { stageNumber: 2, tasks: [] },
          { stageNumber: 3, tasks: [] },
        ],
      },
      evidence: [{
        occurredAt: new Date('2026-10-01T14:24:38.000Z'),
        evidenceType: 'path:generated',
        // 渐进式生成的首批规模：当时只有 1 个里程碑，随后补齐到 3 个
        payload: JSON.stringify({ pathId: 'lp_1', taskCount: 3, milestoneCount: 1 }),
      }],
    });
    const generated = timeline.find((t) => t.title === 'path:generated')!;
    expect(generated.detail).toBe('当前 3 个任务 / 3 个里程碑');
    // 原文仍保留事件当时的 payload，可追溯首批规模
    expect(generated.raw).toContain('"milestoneCount":1');
  });

  it('其余生产事件类型也给读数（学习结果 / 检查点作答 / 难度调整 / 提炼与抽取）', () => {
    const timeline = buildTimeline({
      evidence: [
        { occurredAt: new Date('2026-10-02T08:49:57.000Z'), evidenceType: 'session:outcome', payload: JSON.stringify({ conceptKey: '区分已留痕与未留痕账目', status: 'mastered', progress: 95 }) },
        { occurredAt: new Date('2026-10-02T09:08:18.000Z'), evidenceType: 'checkpoint:attempt', payload: JSON.stringify({ checkpointId: 'cp_1', type: 'single_choice', title: '你刚把一行字敲进终端，下一步该看什么' }) },
        { occurredAt: new Date('2026-10-02T08:55:33.000Z'), evidenceType: 'task:difficulty:adjustment', payload: JSON.stringify({ baseline: 5, adjusted: 4, direction: 'decrease' }) },
        { occurredAt: new Date('2026-10-02T08:50:18.000Z'), evidenceType: 'session-knowledge-distilled', payload: JSON.stringify({ conceptLedger: [{ conceptKey: 'a' }, { conceptKey: 'b' }] }) },
        { occurredAt: new Date('2026-10-02T08:50:19.000Z'), evidenceType: 'dialogue-concepts-extracted', payload: JSON.stringify({ recurringConfusions: [{ x: 1 }], transferSignals: [{ y: 2 }, { z: 3 }] }) },
      ],
    });
    const details = timeline.map((t) => t.detail);
    expect(details).toContain('概念「区分已留痕与未留痕账目」· 已掌握');
    expect(details).toContain('题目：你刚把一行字敲进终端，下一步该看什么');
    expect(details).toContain('难度 5 → 4');
    expect(details).toContain('2 个概念入账');
    expect(details).toContain('困惑 1 · 迁移信号 2');
    for (const d of details) expect(d).not.toContain('{');
  });

  it('prisma Date 对象（路径 createdAt）归一为 ISO 后参与字典序，不破坏时间升序', () => {
    const timeline = buildTimeline({
      goalConversation: {
        messages: JSON.stringify([{ role: 'user', content: '目标', time: '2026-08-05T14:47:19.671Z' }]),
        collectedData: '{}',
      },
      pathView: {
        id: 'lp_1',
        title: '路径',
        // 真实 prisma 返回 Date 对象而非字符串
        createdAt: new Date('2026-08-05T14:47:19.629Z'),
        milestones: [
          { stageNumber: 1, title: 'M1', startedAt: new Date('2026-08-05T14:50:00.000Z'), completedAt: null, tasks: [] },
        ],
      },
      teachingMessages: [{ role: 'assistant', content: '解释', time: '2026-08-05T14:50:15.370Z' }],
      evidence: [{ occurredAt: new Date('2026-08-05T14:50:15.370Z'), evidenceType: 'lesson:completed', payload: '{}' }],
      wrapup: null,
    });

    const times = timeline.map((t) => t.time);
    expect([...times].sort()).toEqual(times);
    // 路径创建（Date 对象）应排在 teaching/evidence 之前，而不是被 String() 本地化文本甩到末尾
    expect(times[times.length - 1]).toBe('2026-08-05T14:50:15.370Z');
  });

  it('无时间字段条目被过滤，空输入 → []', () => {
    const timeline = buildTimeline({
      teachingMessages: [{ role: 'user', content: 'x', time: null }],
      pathView: null,
      goalConversation: null,
      evidence: [],
      wrapup: null,
    });
    expect(timeline).toEqual([]);
  });
});

/**
 * 2026-12-12 总结页走查：`status === completed` 不等于有总结。
 * 真实数据里同一节课留下多条 completed 会话，重开又立即收尾的那条 0 消息、wrapup 为空，
 * 前端按终态推断把它当成「有总结的那条」——步点写「总结 1 篇」，正文却空白。
 * 清单必须下发库里的真实事实：hasWrapup + startTime（总结出处）。
 */
describe('teachingSessionHistoryOf：总结以库里的 wrapup 为准', () => {
  it('逐节下发 hasWrapup（compat JSON 字符串判空对象）与 startTime', () => {
    const rows = teachingSessionHistoryOf([
      { id: 'ts_1', taskId: 'task_1', status: 'completed', startTime: '2026-12-12T08:52:11.242Z', wrapup: null },
      { id: 'ts_2', taskId: 'task_1', status: 'completed', startTime: '2026-12-12T08:15:33.409Z', wrapup: '{"status":"summary-only"}' },
      { id: 'ts_3', taskId: 'task_1', status: 'completed', startTime: '2026-12-12T08:10:00.000Z', wrapup: '{}' },
    ]);
    expect(rows.map((r) => [r.teachingSessionId, r.hasWrapup])).toEqual([
      ['ts_1', false],
      ['ts_2', true],
      ['ts_3', false],
    ]);
    expect(rows[1].startTime).toBe('2026-12-12T08:15:33.409Z');
    expect(rows[0].status).toBe('completed');
  });
});
