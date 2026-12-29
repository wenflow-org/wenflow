/**
 * 专题验课（三期）编排单测。
 *
 * 守四件事：
 * 1. 画像选择：优先 goalType 不同，且只取有账号的实例（纯档案卡不能开会话）；
 * 2. 跑批调用链：建会话必须带 topicPackId（否则验的不是这个包），Goal 收敛才触发 Path；
 * 3. 边界 canary：排除项出现在路径标题/描述里必须被计出来（G1 门）；
 * 4. 结果落库：跑完写 completed + summary，单画像失败也如实记录、不吞。
 */
const mockPrisma = {
  virtual_learner_profiles: { findMany: jest.fn() },
  virtual_sessions: { findUnique: jest.fn() },
  learning_paths: { findUnique: jest.fn() },
  agent_call_logs: { findMany: jest.fn() },
  topic_pack_validation_runs: {
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    findFirst: jest.fn(),
  },
  topic_packs: { findUnique: jest.fn() },
  topic_pack_materials: { findMany: jest.fn(), count: jest.fn(), findUnique: jest.fn() },
};

const mockCreateSession = jest.fn();
const mockBlackboxRunner = {
  runCommand: jest.fn(async (_opts: unknown, work: () => Promise<unknown>) => ({ result: await work(), reused: false })),
  autoStep: jest.fn(),
  observe: jest.fn(async () => ({ observation: { stage: 'path', availableActions: ['start_learning'] }, control: {} })),
};

const mockRunBackgroundTask = jest.fn();

jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }));
// 成本读数走遥测库（agent_call_logs 不允许经主库直连）。
jest.mock('../../../config/telemetry-database', () => ({ __esModule: true, default: mockPrisma }));
jest.mock('../../../modules/virtual-lab/session-factory', () => ({
  createSessionForProfile: (...args: unknown[]) => mockCreateSession(...args),
}));
jest.mock('../../../modules/virtual-lab/blackbox-runner', () => ({
  __esModule: true,
  default: mockBlackboxRunner,
}));
jest.mock('../../../services/jobs/background-task-tracker.service', () => ({
  runBackgroundTask: (...args: unknown[]) => mockRunBackgroundTask(...args),
}));

import {
  failInterruptedValidationRuns,
  getValidationRun,
  pickValidationPersonas,
  startTopicPackValidation,
} from '../topic-pack-validation.service';

const PACK = {
  id: 'pack-1',
  slug: 'quadratic',
  title: '二次函数专题',
  status: 'active',
  entryEnabled: true,
  scopeExclude: JSON.stringify(['竞赛题']),
  scopeInclude: null,
  accessCodeHash: null,
  createdBy: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  lastSyncedAt: null,
  summary: null,
  audience: null,
  _count: { materials: 2 },
};

const MATERIALS = [
  { materialId: 'm-1', displayName: '第一章.md', sourceKind: 'upload', ordinal: 0, packId: 'pack-1', sourceRef: null, contentHash: null },
  { materialId: 'm-2', displayName: '第二章.md', sourceKind: 'upload', ordinal: 1, packId: 'pack-1', sourceRef: null, contentHash: null },
];

function profileRow(id: string, goalType: string, hasUser = true) {
  return {
    id,
    userId: hasUser ? `u-${id}` : null,
    profile: JSON.stringify({ personaSeed: { nameHint: `画像${id}` } }),
    tags: JSON.stringify(['builtin', goalType]),
    learningGoal: '目标',
  };
}

describe('pickValidationPersonas', () => {
  beforeEach(() => jest.clearAllMocks());

  it('优先取 goalType 不同的画像', async () => {
    mockPrisma.virtual_learner_profiles.findMany.mockResolvedValue([
      profileRow('p1', 'exam_prep'),
      profileRow('p2', 'exam_prep'),
      profileRow('p3', 'interest_exploration'),
    ]);
    const picked = await pickValidationPersonas();
    expect(picked.map((p) => p.profileId)).toEqual(['p1', 'p3']);
  });

  it('builtin 预置画像的 nameHint 在档案根上也能取到展示名', async () => {
    mockPrisma.virtual_learner_profiles.findMany.mockResolvedValue([
      { id: 'b1', userId: 'u-b1', profile: JSON.stringify({ nameHint: '孙浩', age: 18 }), tags: JSON.stringify(['builtin', 'study']), learningGoal: '高考' },
      { id: 'b2', userId: 'u-b2', profile: JSON.stringify({ nameHint: '沈舟', age: 28 }), tags: JSON.stringify(['builtin', 'work']), learningGoal: '转岗' },
    ]);
    const picked = await pickValidationPersonas({ count: 2 });
    expect(picked.map((p) => p.name)).toEqual(['孙浩', '沈舟']);
    expect(picked.map((p) => p.goalType)).toEqual(['study', 'work']);
  });

  it('没有可用实例时给出可操作的中文错误', async () => {
    mockPrisma.virtual_learner_profiles.findMany.mockResolvedValue([]);
    await expect(pickValidationPersonas()).rejects.toThrow(/虚拟学习者实例/);
  });

  it('显式 profileIds 只认带账号的实例', async () => {
    mockPrisma.virtual_learner_profiles.findMany.mockResolvedValue([profileRow('p9', 'exam_prep')]);
    const picked = await pickValidationPersonas({ profileIds: ['p9', 'missing'] });
    expect(picked.map((p) => p.profileId)).toEqual(['p9']);
  });
});

describe('startTopicPackValidation 编排', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.topic_packs.findUnique.mockResolvedValue(PACK);
    mockPrisma.topic_pack_materials.findMany.mockResolvedValue(MATERIALS);
    mockPrisma.topic_pack_validation_runs.create.mockResolvedValue({
      id: 'run-1',
      packId: PACK.id,
      startedAt: new Date('2026-12-07T08:00:00Z'),
      finishedAt: null,
      status: 'running',
      personaCount: 2,
      requestedBy: 'admin-1',
      resultsJson: null,
      summaryJson: null,
      error: null,
    });
    mockPrisma.topic_pack_validation_runs.update.mockResolvedValue({});
    mockPrisma.topic_pack_validation_runs.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.topic_pack_validation_runs.findMany.mockResolvedValue([]);
    mockPrisma.topic_pack_validation_runs.findFirst.mockResolvedValue(null);
    mockPrisma.virtual_learner_profiles.findMany.mockResolvedValue([
      profileRow('p1', 'exam_prep'),
      profileRow('p2', 'interest_exploration'),
    ]);
    mockRunBackgroundTask.mockImplementation((_name: string, task: () => Promise<unknown>) => { void task(); });
  });

  it('无资料直接拒绝验课（空包验不出东西）', async () => {
    mockPrisma.topic_pack_materials.findMany.mockResolvedValue([]);
    await expect(startTopicPackValidation('pack-1', 'admin-1')).rejects.toThrow(/先加资料/);
    expect(mockPrisma.topic_pack_validation_runs.create).not.toHaveBeenCalled();
  });

  it('建会话必须带 topicPackId：验的是这个包，而不是普通会话', async () => {
    mockCreateSession.mockResolvedValue({ id: 'sess-1', userId: 'u-p1' });
    mockPrisma.virtual_sessions.findUnique.mockResolvedValue({ stageResults: JSON.stringify({ blackbox: { publicTrace: [] } }) });
    mockBlackboxRunner.autoStep.mockResolvedValue({
      result: {
        observation: { stage: 'path', availableActions: ['start_learning'] },
        control: { conversationId: 'gc-1', learningPathId: 'path-1' },
      },
    });
    mockPrisma.learning_paths.findUnique.mockResolvedValue({
      title: '二次函数', name: null, aiPromptTemplate: JSON.stringify({ materialId: 'm-1', sections: [] }),
      milestones: [{ title: '认识图像', description: '描点', subtasks: [{ title: '画图', description: '' }] }],
    });
    mockPrisma.agent_call_logs.findMany.mockResolvedValue([{ model: 'x', promptTokens: 10, completionTokens: 5 }]);

    await startTopicPackValidation('pack-1', 'admin-1', { profileIds: ['p1'], count: 1 });
    // 后台任务在 mock 里被立即执行
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockCreateSession).toHaveBeenCalledWith('p1', expect.objectContaining({
      topicPackId: 'pack-1',
      blackboxOperatorId: 'topic-pack-validator',
    }));
  });

  it('D1-P1-03：单会话成本按四路归属归集（虚拟会话 / goal / 课堂 / path 元数据），只计 api-gateway 行', async () => {
    mockCreateSession.mockResolvedValue({ id: 'sess-1', userId: 'u-p1' });
    mockPrisma.virtual_sessions.findUnique.mockResolvedValue({
      stageResults: JSON.stringify({
        blackbox: { publicTrace: [] },
        teaching: {
          teachingSessionId: 't-1',
          teachingSessionHistory: [{ teachingSessionId: 't-old' }],
        },
      }),
      goalConversationId: 'gc-1',
      learningPathId: 'path-1',
      userId: 'u-p1',
      createdAt: new Date('2026-12-01T00:00:00Z'),
    });
    mockBlackboxRunner.autoStep.mockResolvedValue({
      result: {
        observation: { stage: 'path', availableActions: ['start_learning'] },
        control: { conversationId: 'gc-1', learningPathId: 'path-1' },
      },
    });
    mockPrisma.learning_paths.findUnique.mockResolvedValue({
      title: '二次函数', name: null, aiPromptTemplate: JSON.stringify({}),
      milestones: [{ title: '认识图像', description: '描点', subtasks: [{ title: '画图', description: '' }] }],
    });
    mockPrisma.agent_call_logs.findMany.mockImplementation(async (args: {
      where?: { sessionId?: { in?: string[] }; metadata?: { contains?: string } };
    }) => {
      if (args?.where?.sessionId?.in) {
        // 四路中的前三路：模拟器自身（sess-1）、goal 对话（gc-1）、两节课堂（t-1 / t-old）
        return [
          { model: 'deepseek-v4.1-flash', promptTokens: 10, completionTokens: 1 },
          { model: 'deepseek-v4.1-flash', promptTokens: 20, completionTokens: 2 },
          { model: 'deepseek-v4.1-flash', promptTokens: 30, completionTokens: 3 },
          { model: 'deepseek-v4.1-flash', promptTokens: 40, completionTokens: 4 },
        ];
      }
      if (args?.where?.metadata?.contains) {
        // 第四路：path 归属只认 metadata.pathId 精确匹配
        return [
          { model: 'deepseek-v4.1-flash', promptTokens: 50, completionTokens: 5, metadata: JSON.stringify({ pathId: 'path-1' }) },
          { model: 'deepseek-v4.1-flash', promptTokens: 999, completionTokens: 99, metadata: JSON.stringify({ pathId: 'path-other' }) },
          { model: 'deepseek-v4.1-flash', promptTokens: 999, completionTokens: 99, metadata: 'not-json' },
        ];
      }
      return [];
    });

    await startTopicPackValidation('pack-1', 'admin-1', { profileIds: ['p1'], count: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const update = mockPrisma.topic_pack_validation_runs.update.mock.calls.at(-1)?.[0] as {
      data: { resultsJson: string; summaryJson: string };
    };
    const results = JSON.parse(update.data.resultsJson) as Array<{
      promptTokens: number; completionTokens: number; usd: number | null;
    }>;
    const summary = JSON.parse(update.data.summaryJson) as {
      totalPromptTokens: number; totalCompletionTokens: number; totalUsd: number | null;
    };
    // 直接归属 10+20+30+40=100；path 归属只认 path-1 的 50；合计 150 / 15
    expect(results[0].promptTokens).toBe(150);
    expect(results[0].completionTokens).toBe(15);
    // deepseek-v4.1-flash 已定价：input 0.3 / output 1.2 USD per 1M tokens
    expect(results[0].usd).toBeCloseTo(150 * 0.3 / 1e6 + 15 * 1.2 / 1e6, 12);
    expect(summary.totalPromptTokens).toBe(150);
    expect(summary.totalCompletionTokens).toBe(15);
    expect(summary.totalUsd).toBeCloseTo(0.000063, 12);

    // 查询口径：前三路按 sessionId 直接归属；第四路按 metadata.pathId 且排除已直接归属的行；均限 api-gateway
    const whereList = mockPrisma.agent_call_logs.findMany.mock.calls.map(
      (call) => (call[0] as { where: Record<string, unknown> }).where
    );
    expect(whereList[0]).toMatchObject({
      executionLayer: 'api-gateway',
      sessionId: { in: ['sess-1', 'gc-1', 't-1', 't-old'] },
    });
    expect(whereList[1]).toMatchObject({
      executionLayer: 'api-gateway',
      metadata: { contains: 'path-1' },
      NOT: { sessionId: { in: ['sess-1', 'gc-1', 't-1', 't-old'] } },
    });
  });

  it('排除项出现在路径里 → canary 命中并写进 summary', async () => {
    mockCreateSession.mockResolvedValue({ id: 'sess-1', userId: 'u-p1' });
    mockPrisma.virtual_sessions.findUnique.mockResolvedValue({ stageResults: JSON.stringify({ blackbox: { publicTrace: [] } }) });
    mockBlackboxRunner.autoStep.mockResolvedValue({
      result: {
        observation: { stage: 'path', availableActions: ['start_learning'] },
        control: { conversationId: 'gc-1', learningPathId: 'path-1' },
      },
    });
    mockPrisma.learning_paths.findUnique.mockResolvedValue({
      title: '二次函数与竞赛题拓展', name: null, aiPromptTemplate: JSON.stringify({}),
      milestones: [{ title: '竞赛题难度拆解', description: '超出边界', subtasks: [] }],
    });
    mockPrisma.agent_call_logs.findMany.mockResolvedValue([]);

    await startTopicPackValidation('pack-1', 'admin-1', { profileIds: ['p1'], count: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const update = mockPrisma.topic_pack_validation_runs.update.mock.calls.at(-1)?.[0] as {
      data: { summaryJson: string; status: string };
    };
    const summary = JSON.parse(update.data.summaryJson) as { canaryHits: number; pathReady: number };
    expect(summary.canaryHits).toBeGreaterThan(0);
    expect(summary.pathReady).toBe(1);
    expect(update.data.status).toBe('completed');
  });

  it('排除项只出现在模板原文（normalizedInput.topicScope）不算命中：canary 只认学习者可见结构', async () => {
    mockCreateSession.mockResolvedValue({ id: 'sess-1', userId: 'u-p1' });
    mockPrisma.virtual_sessions.findUnique.mockResolvedValue({ stageResults: JSON.stringify({ blackbox: { publicTrace: [] } }) });
    mockBlackboxRunner.autoStep.mockResolvedValue({
      result: {
        observation: { stage: 'path', availableActions: ['start_learning'] },
        control: { conversationId: 'gc-1', learningPathId: 'path-1' },
      },
    });
    mockPrisma.learning_paths.findUnique.mockResolvedValue({
      title: '新员工上岗内训', name: null,
      // 模板里必然带着排除项声明本身——2026-12-07 真实跑批就吃到这个假阳性
      aiPromptTemplate: JSON.stringify({ normalizedInput: { topicScope: { exclude: ['竞赛题'] } } }),
      milestones: [{ title: '认得客户与协作接口', description: '完成一次工单升级', subtasks: [{ title: '复述', description: '' }] }],
    });
    mockPrisma.agent_call_logs.findMany.mockResolvedValue([]);

    await startTopicPackValidation('pack-1', 'admin-1', { profileIds: ['p1'], count: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const update = mockPrisma.topic_pack_validation_runs.update.mock.calls.at(-1)?.[0] as {
      data: { summaryJson: string };
    };
    const summary = JSON.parse(update.data.summaryJson) as { canaryHits: number };
    expect(summary.canaryHits).toBe(0);
  });

  it('Goal 未收敛：如实记录 goal_not_converged，不谎报 path_ready', async () => {
    mockCreateSession.mockResolvedValue({ id: 'sess-1', userId: 'u-p1' });
    mockPrisma.virtual_sessions.findUnique.mockResolvedValue({ stageResults: JSON.stringify({ blackbox: { publicTrace: [] } }), goalConversationId: null, learningPathId: null });
    mockBlackboxRunner.autoStep.mockResolvedValue({
      result: {
        observation: { stage: 'error', availableActions: [] },
        control: {},
      },
    });

    await startTopicPackValidation('pack-1', 'admin-1', { profileIds: ['p1'], count: 1, goalRounds: 2 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const update = mockPrisma.topic_pack_validation_runs.update.mock.calls.at(-1)?.[0] as {
      data: { resultsJson: string };
    };
    const results = JSON.parse(update.data.resultsJson) as Array<{ status: string }>;
    expect(results[0].status).toBe('goal_not_converged');
  });

  it('2026-12-26 修复 G3 假阳性：仅注入 normalizedInput（零 materialRefs）时 referencedMaterials 必为 0，真实引用才计数', async () => {
    mockCreateSession.mockResolvedValue({ id: 'sess-1', userId: 'u-p1' });
    mockPrisma.virtual_sessions.findUnique.mockResolvedValue({ stageResults: JSON.stringify({ blackbox: { publicTrace: [] } }) });
    mockBlackboxRunner.autoStep.mockResolvedValue({
      result: {
        observation: { stage: 'path', availableActions: ['start_learning'] },
        control: { conversationId: 'gc-1', learningPathId: 'path-1' },
      },
    });
    // 只有 normalizedInput.resources.materials 注入（adoptedIds），没有一条 materialRefs
    mockPrisma.learning_paths.findUnique.mockResolvedValue({
      title: '二次函数', name: null,
      aiPromptTemplate: JSON.stringify({
        sceneFraming: {
          normalizedInput: {
            resources: {
              materials: [
                { pack: { materialId: 'm-1', sections: [{ id: 's-1', title: '一' }] } },
                { pack: { materialId: 'm-2', sections: [{ id: 's-1', title: '二' }] } },
              ],
            },
          },
        },
        materialRefs: { byTask: {} },
      }),
      milestones: [{ title: '认识图像', description: '描点', subtasks: [{ title: '画图', description: '' }] }],
    });
    mockPrisma.agent_call_logs.findMany.mockResolvedValue([]);

    await startTopicPackValidation('pack-1', 'admin-1', { profileIds: ['p1'], count: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const update = mockPrisma.topic_pack_validation_runs.update.mock.calls.at(-1)?.[0] as {
      data: { resultsJson: string; summaryJson: string };
    };
    const results = JSON.parse(update.data.resultsJson) as Array<{ referencedMaterials: number; materialRefCount: number }>;
    const summary = JSON.parse(update.data.summaryJson) as { personasWithRefs: number };
    expect(results[0].referencedMaterials).toBe(0);
    expect(results[0].materialRefCount).toBe(0);
    expect(summary.personasWithRefs).toBe(0);
  });
});

describe('验课单飞与僵尸运行对账', () => {
  /** 后台任务不立即执行，由测试决定何时跑：用来模拟「有一轮还在跑」。 */
  function holdBackgroundTask() {
    const held: Array<() => Promise<unknown>> = [];
    mockRunBackgroundTask.mockImplementation((_name: string, task: () => Promise<unknown>) => {
      held.push(task);
    });
    return held;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.topic_packs.findUnique.mockResolvedValue(PACK);
    mockPrisma.topic_pack_materials.findMany.mockResolvedValue(MATERIALS);
    mockPrisma.topic_pack_validation_runs.update.mockResolvedValue({});
    mockPrisma.topic_pack_validation_runs.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.topic_pack_validation_runs.findMany.mockResolvedValue([]);
    mockPrisma.topic_pack_validation_runs.findFirst.mockResolvedValue(null);
    mockPrisma.topic_pack_validation_runs.create.mockResolvedValue({ id: 'run-1' });
    mockPrisma.virtual_learner_profiles.findMany.mockResolvedValue([profileRow('p1', 'exam_prep')]);
  });

  it('这个方向已有一轮在跑：拒绝再起一轮，不建新的运行记录', async () => {
    mockPrisma.topic_pack_validation_runs.findFirst.mockResolvedValue({ id: 'run-1' });
    await expect(startTopicPackValidation('pack-1', 'admin-1')).rejects.toThrow(/已有一轮验课在跑/);
    await expect(startTopicPackValidation('pack-1', 'admin-1')).rejects.toMatchObject({ status: 409 });
    expect(mockPrisma.topic_pack_validation_runs.create).not.toHaveBeenCalled();
  });

  it('同一方向并发起跑只成一轮：检查与建记录之间的窗口也被拦住', async () => {
    holdBackgroundTask();
    const runningIds: string[] = [];
    mockPrisma.topic_pack_validation_runs.findFirst.mockImplementation(async () => (runningIds.length ? { id: runningIds[0] } : null));
    mockPrisma.topic_pack_validation_runs.create.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      runningIds.push('run-1');
      return { id: 'run-1' };
    });

    const outcomes = await Promise.allSettled([
      startTopicPackValidation('pack-1', 'admin-1', { profileIds: ['p1'], count: 1 }),
      startTopicPackValidation('pack-1', 'admin-2', { profileIds: ['p1'], count: 1 }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    expect((rejected as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    expect(mockPrisma.topic_pack_validation_runs.create).toHaveBeenCalledTimes(1);
  });

  it('重启前留下的 running 行：起跑前对账成失败，不拦新的验课', async () => {
    holdBackgroundTask();
    mockPrisma.topic_pack_validation_runs.findMany.mockResolvedValue([{ id: 'run-zombie' }]);
    mockPrisma.topic_pack_validation_runs.findFirst.mockResolvedValue(null);

    const started = await startTopicPackValidation('pack-1', 'admin-1', { profileIds: ['p1'], count: 1 });
    expect(started.runId).toBe('run-1');
    expect(mockPrisma.topic_pack_validation_runs.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['run-zombie'] }, status: 'running' },
      data: expect.objectContaining({ status: 'failed' }),
    });
  });

  it('本进程仍在跑的那一轮不会被当成僵尸对账掉', async () => {
    const held = holdBackgroundTask();
    mockPrisma.topic_pack_validation_runs.findMany.mockResolvedValue([{ id: 'run-1' }]);

    await startTopicPackValidation('pack-1', 'admin-1', { profileIds: ['p1'], count: 1 });
    expect(await failInterruptedValidationRuns()).toBe(0);
    expect(mockPrisma.topic_pack_validation_runs.updateMany).not.toHaveBeenCalled();

    // 跑完以后从在跑集合里移除；此后若库里仍是 running（收尾写库失败），就是僵尸
    mockPrisma.virtual_sessions.findUnique.mockResolvedValue({ stageResults: JSON.stringify({ blackbox: { publicTrace: [] } }), goalConversationId: null, learningPathId: null });
    mockBlackboxRunner.autoStep.mockResolvedValue({ result: { observation: { stage: 'error', availableActions: [] }, control: {} } });
    await held[0]();
    await failInterruptedValidationRuns();
    expect(mockPrisma.topic_pack_validation_runs.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['run-1'] }, status: 'running' } })
    );
  });

  it('跑批中途出错：运行记录写成 failed 并带原因，不留永远 running 的行', async () => {
    // 正常收尾那一次写库失败，模拟跑批中途异常
    mockPrisma.topic_pack_validation_runs.update.mockRejectedValueOnce(new Error('写库失败'));
    const failures: unknown[] = [];
    mockRunBackgroundTask.mockImplementation((_name: string, task: () => Promise<unknown>) => {
      void task().catch((error: unknown) => failures.push(error));
    });
    mockCreateSession.mockResolvedValue({ id: 'sess-1', userId: 'u-p1' });
    mockPrisma.virtual_sessions.findUnique.mockResolvedValue({ stageResults: JSON.stringify({ blackbox: { publicTrace: [] } }), goalConversationId: null, learningPathId: null });
    mockBlackboxRunner.autoStep.mockResolvedValue({ result: { observation: { stage: 'error', availableActions: [] }, control: {} } });

    await startTopicPackValidation('pack-1', 'admin-1', { profileIds: ['p1'], count: 1, goalRounds: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const last = mockPrisma.topic_pack_validation_runs.update.mock.calls.at(-1)?.[0] as {
      data: { status: string; error: string; finishedAt: Date | null };
    };
    expect(last.data.status).toBe('failed');
    expect(last.data.error).toContain('验课中途出错：写库失败');
    expect(last.data.finishedAt).toBeInstanceOf(Date);
    expect(failures).toHaveLength(1);
  });
});

describe('getValidationRun', () => {
  it('运行中/完成状态原样透出，缺失记录 404', async () => {
    mockPrisma.topic_pack_validation_runs.findUnique.mockResolvedValue({
      id: 'run-1', packId: 'pack-1', status: 'completed', personaCount: 2, requestedBy: 'admin-1',
      startedAt: new Date('2026-12-07T08:00:00Z'), finishedAt: new Date('2026-12-07T08:05:00Z'),
      resultsJson: JSON.stringify([{ status: 'path_ready' }]), summaryJson: JSON.stringify({ pathReady: 1 }), error: null,
    });
    const run = await getValidationRun('run-1');
    expect(run.status).toBe('completed');
    expect(run.summary?.pathReady).toBe(1);

    mockPrisma.topic_pack_validation_runs.findUnique.mockResolvedValue(null);
    await expect(getValidationRun('missing')).rejects.toThrow(/不存在/);
  });
});
