/**
 * ProfileAggregator 回归用例。
 *
 * 覆盖 2026-10-14 修的两处：
 *  1. 画像叙述（背景与现状/目标与动机/时间与自述）取自**最近一次已完成目标对话**，
 *     不做跨目标并集——同一学习者不同目标的背景互不相干（实测同账号并存
 *     「幼师考指南」「AI 教育平台」「和猫沟通」）。局限由 narrativeSource 透明化。
 *  2. 互动历史的 totalMessages 原先硬写 0、三个数组恒空（前端有渲染位却永不显示），
 *     现接真实数据源。
 */
import { ProfileAggregator } from '../profile-aggregator';

const mockEvidenceFindFirst = jest.fn();
const mockGoalFindFirst = jest.fn();
const mockSessionsFindMany = jest.fn();
const mockSessionsCount = jest.fn();
const mockMessageGroupBy = jest.fn();
const mockMisconceptionFindMany = jest.fn();
const mockMemoryFindMany = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    learner_evidence: { findFirst: (...a: unknown[]) => mockEvidenceFindFirst(...a) },
    goal_conversations: { findFirst: (...a: unknown[]) => mockGoalFindFirst(...a) },
    teaching_sessions: {
      findMany: (...a: unknown[]) => mockSessionsFindMany(...a),
      count: (...a: unknown[]) => mockSessionsCount(...a),
    },
    teaching_session_messages: { groupBy: (...a: unknown[]) => mockMessageGroupBy(...a) },
    misconception_ledger: { findMany: (...a: unknown[]) => mockMisconceptionFindMany(...a) },
    memory_traces: { findMany: (...a: unknown[]) => mockMemoryFindMany(...a) },
  },
}));

jest.mock('../../../services/learning/learning-state.service', () => ({
  __esModule: true,
  default: {
    getAggregatedState: jest.fn(async () => null),
    getTrends: jest.fn(async () => []),
  },
}));

jest.mock('../../../services/learner/calibration.service', () => ({
  computeCalibrationBias: jest.fn(async () => 'accurate'),
}));

jest.mock('../../../utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const conv = (
  understanding: Record<string, unknown>,
  meta: { description?: string; completedAt?: Date | null; extra?: Record<string, unknown> } = {}
) => ({
  id: 'gc_1',
  description: meta.description ?? '',
  completedAt: meta.completedAt === undefined ? new Date('2026-10-14T02:14:32.000Z') : meta.completedAt,
  collectedData: JSON.stringify({ understanding, ...(meta.extra || {}) }),
});

beforeEach(() => {
  jest.clearAllMocks();
  mockEvidenceFindFirst.mockResolvedValue(null);
  mockGoalFindFirst.mockResolvedValue(null);
  mockSessionsFindMany.mockResolvedValue([]);
  mockSessionsCount.mockResolvedValue(0);
  mockMessageGroupBy.mockResolvedValue([]);
  mockMisconceptionFindMany.mockResolvedValue([]);
  mockMemoryFindMany.mockResolvedValue([]);
});

describe('画像叙述：单对话观测 + 出处', () => {
  it('背景与现状取自最近一次已完成对话；不跨目标并集', async () => {
    mockGoalFindFirst.mockResolvedValue(
      conv(
        {
          background_experience: '幼儿园在职人员（参加园内考试）',
          pain_points: ['之前完全没接触过这份指南', '时间很紧'],
          current_baseline: { level: 'beginner' },
        },
        { description: '我想学3-6岁儿童发展指南，最近要考试了' }
      )
    );

    const { profile } = await new ProfileAggregator().aggregateProfile('u1');

    expect(profile.narrativeInsights.backgroundContextNote).toContain('幼儿园在职人员');
    // 2026-11-09 走查修：level 枚举不再原样透出，按全站等级词汇出中文
    expect(profile.narrativeInsights.backgroundContextNote).toContain('当前自述水平：入门');
    expect(profile.narrativeInsights.backgroundContextNote).not.toContain('beginner');
    expect(profile.narrativeInsights.backgroundContextNote).toContain('时间很紧');
    // 段间拼接不再出现「。；」这种句读连排（各段自带句末「。」）
    expect(profile.narrativeInsights.backgroundContextNote).not.toMatch(/[。；]\s*；/);
    expect(profile.narratives?.painPoints).toEqual(['之前完全没接触过这份指南', '时间很紧']);
    // 只查一条（findFirst），不拉全量做并集
    expect(mockGoalFindFirst).toHaveBeenCalledTimes(1);
  });

  it('narrativeSource 带上出处：目标描述与完成时间（归一为 ISO）', async () => {
    mockGoalFindFirst.mockResolvedValue(
      conv({ real_problem: '想通过园内考试' }, { description: '我想学3-6岁儿童发展指南，最近要考试了' })
    );

    const { profile } = await new ProfileAggregator().aggregateProfile('u1');

    expect(profile.narrativeSource).toEqual({
      conversationId: 'gc_1',
      goalTitle: '我想学3-6岁儿童发展指南，最近要考试了',
      completedAt: '2026-10-14T02:14:32.000Z',
      // 2026-11-11：出处补上所属路径（存量对话没有绑定路径时为 null）
      learningPathId: null,
    });
  });

  it('对话没有描述时给出占位标题（不渲染空标签）', async () => {
    mockGoalFindFirst.mockResolvedValue(conv({}, { description: '   ' }));
    const { profile } = await new ProfileAggregator().aggregateProfile('u1');
    expect(profile.narrativeSource?.goalTitle).toBe('（该次目标对话未填写描述）');
  });

  it('buildPathNarrative：按路径取目标对话，来源带上 learningPathId（多路径不串台）', async () => {
    mockGoalFindFirst.mockResolvedValue({
      ...conv(
        { real_problem: '心理学目标：看懂主要流派' },
        { description: '想系统了解心理学流派' },
      ),
      learningPathId: 'lp_psych',
    });
    const base = {
      cognitive: {}, preferences: {}, emotional: {}, learning: {}, history: {},
    } as unknown as Parameters<ProfileAggregator['buildPathNarrative']>[2];
    const out = await new ProfileAggregator().buildPathNarrative('u1', 'lp_psych', base);

    expect(mockGoalFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'u1', status: 'completed', learningPathId: 'lp_psych' }),
      }),
    );
    expect(out?.narrativeInsights.goalNarrative).toBe('心理学目标：看懂主要流派');
    expect(out?.narrativeSource).toEqual(expect.objectContaining({
      goalTitle: '想系统了解心理学流派',
      learningPathId: 'lp_psych',
    }));
  });

  it('目标理解证据优先于 collectedData（保持既有语义）', async () => {
    mockEvidenceFindFirst.mockResolvedValue({
      payload: JSON.stringify({ understanding: { real_problem: '来自证据的真实问题' } }),
    });
    mockGoalFindFirst.mockResolvedValue(conv({ real_problem: '来自对话的问题' }));

    const { profile } = await new ProfileAggregator().aggregateProfile('u1');

    expect(profile.narrativeInsights.goalNarrative).toBe('来自证据的真实问题');
  });

  // issue #196：knowledge-background 合并分支随其唯一写入方（learner.coordinator）退役而删除；
  // dataType 已收窄为 applyUpdate 实际落地的三种（types.ts），本用例以存量非法字面量验证
  // 运行期防御分支仍显式判失败（不再静默写回）。
  it('applyUpdate 对未支持的 dataType 返回失败（不再静默写回）', async () => {
    mockGoalFindFirst.mockResolvedValue(conv({}));

    const result = await new ProfileAggregator().applyUpdate('u1', {
      agentId: 'test',
      timestamp: new Date().toISOString(),
      dataType: 'behavioral' as unknown as Parameters<ProfileAggregator['applyUpdate']>[1]['dataType'],
      data: {},
      confidence: 0.5,
    });

    expect(result).toEqual({ success: false, changes: [] });
  });

  it('无证据也无已完成对话：叙述洞察不输出任何无条件断言（2026-11-09 真值核查）', async () => {
    // 旧行为：这里返回罐头句「背景信息还不充分，后续需要结合学习表现继续补齐。」，
    // 同时 motivationNarrative / contentReceptionPattern / frictionPatternNote 等会无条件断言
    // 学习者特质（「当前更多依赖兴趣或外部目标驱动」「当前没有特别突出的认知摩擦模式」），
    // 并在后台当作洞察展示、经 TeachingContextBuilder 注入教学人设。没有输入就不该有断言。
    const { profile } = await new ProfileAggregator().aggregateProfile('u1');
    expect(profile.narrativeInsights.backgroundContextNote).toBe('');
    expect(profile.narrativeInsights.goalNarrative).toBe('');
    expect(profile.narrativeInsights.motivationNarrative).toBe('');
    expect(profile.narrativeInsights.contentReceptionPattern).toBe('');
    expect(profile.narrativeInsights.frictionPatternNote).toBe('');
    expect(profile.narrativeSource).toBeNull();
    expect(profile.history.totalSessions).toBe(0);
  });
});

describe('互动历史真实计数', () => {
  it('总消息数=侧表计数+旧列回退；主题/概念来自真实数据源', async () => {
    mockSessionsFindMany.mockImplementation((args: { select?: Record<string, unknown> }) =>
      Promise.resolve(
        args?.select && 'messages' in args.select
          ? [{ messages: JSON.stringify([{ role: 'user' }, { role: 'assistant' }]) }] // s3 无侧表行 → 旧列
          : [
              { id: 's1', duration: 10, topic: '分层推题' },
              { id: 's2', duration: 0, topic: '分层推题' },
              { id: 's3', duration: 6, topic: '观测与推断' },
            ]
      )
    );
    mockSessionsCount.mockResolvedValue(3);
    mockMessageGroupBy.mockResolvedValue([
      { sessionId: 's1', _count: { _all: 5 } },
      { sessionId: 's2', _count: { _all: 3 } },
    ]);
    mockMisconceptionFindMany.mockResolvedValue([
      { canonicalLabel: '混淆时间线与适用范围' },
      { canonicalLabel: '事实推断混写' },
    ]);
    mockMemoryFindMany.mockResolvedValue([{ label: '标注时间估算依据' }, { label: '建立限时练习记录' }]);

    const { profile } = await new ProfileAggregator().aggregateProfile('u1');

    expect(profile.history.totalMessages).toBe(10); // 5 + 3 + 旧列 2
    expect(profile.history.totalSessions).toBe(3);
    expect(profile.history.avgSessionDuration).toBeCloseTo(16 / 3, 5);
    expect(profile.history.topicsExplored).toEqual(['分层推题', '观测与推断']); // 去重且保序
    expect(profile.history.conceptsStruggled).toEqual(['混淆时间线与适用范围', '事实推断混写']);
    expect(profile.history.conceptsMastered).toEqual(['标注时间估算依据', '建立限时练习记录']);
  });

  it('无会话时互动历史回落默认值（不查消息/概念）', async () => {
    const { profile } = await new ProfileAggregator().aggregateProfile('u1');
    expect(profile.history.totalMessages).toBe(0);
    expect(mockMessageGroupBy).not.toHaveBeenCalled();
    expect(mockMisconceptionFindMany).not.toHaveBeenCalled();
  });

  /* 2026-12-08（外部走查 V-4）：置信度原算法只数总课次，刚上完课的学习者仍被标「证据不足」。
     已结算课程是「课真的跑完了」的唯一证据，必须进置信度；timeout/abandoned 不算。 */
  it('置信度把「已结算课程」当证据：2 节课跑完，置信度不再只剩 0.2', async () => {
    mockSessionsFindMany.mockResolvedValue([{ id: 's1', duration: 10, topic: '分层推题' }]);
    mockMessageGroupBy.mockResolvedValue([]);
    mockSessionsCount.mockImplementation(async (args: { where?: Record<string, unknown> }) => {
      // 两次 count：总课次 / 已结算（where 带 status:'completed'）
      return args?.where?.status === 'completed' ? 2 : 2;
    });
    mockMemoryFindMany.mockResolvedValue([]);

    const { profile, confidence } = await new ProfileAggregator().aggregateProfile('u1');
    expect(profile.history.settledSessions).toBe(2);
    // 两项都和「有证据」有关：总课次 2/10=0.2、已结算 2/5=0.4 → 均值 0.3
    expect(confidence).toBeCloseTo(0.3, 5);
  });

  it('已结算课程只用 completed + endTime 非空统计，不把 timeout/abandoned 当证据', async () => {
    mockSessionsFindMany.mockResolvedValue([{ id: 's1', duration: 10, topic: 'x' }]);
    mockMessageGroupBy.mockResolvedValue([]);
    mockSessionsCount.mockResolvedValue(1);

    await new ProfileAggregator().aggregateProfile('u1');
    const countCalls = mockSessionsCount.mock.calls.map((c) => c[0] as { where?: Record<string, unknown> });
    const settledCall = countCalls.find((c) => c?.where?.status === 'completed');
    expect(settledCall?.where).toMatchObject({ userId: 'u1', status: 'completed', endTime: { not: null } });
  });
});

describe('P1-2 画像已掌握概念不得吃 KT 幽灵痕', () => {
  it('查询条件带 extractionCount>0，只把真正提取过的痕迹当掌握证据', async () => {
    mockMemoryFindMany.mockResolvedValue([{ label: '真实提取过的概念' }]);

    const aggregator = new ProfileAggregator() as unknown as {
      fetchMasteredConcepts(userId: string): Promise<string[]>;
    };
    const labels = await aggregator.fetchMasteredConcepts('u1');
    const query = mockMemoryFindMany.mock.calls.at(-1)![0] as { where: Record<string, unknown> };

    expect(labels).toEqual(['真实提取过的概念']);
    expect(query.where).toMatchObject({
      userId: 'u1',
      masteryScore: { gte: 0.8 },
      extractionCount: { gt: 0 },
    });
  });
});

/* 2026-11-02 P1-8：画像页要逐格区分「实测」与「初始默认值」，只靠「证据为空」一个全局条件
   会把同卡里两种来源一起标错（有目标对话但没上过课时，认知/偏好来自对话、行为基线仍是默认）。 */
describe('行为基线：无观测时为 null（2026-11-09 真值核查）', () => {
  it('零证据账号 behavioral 为 null，不再回落默认常量对象', async () => {
    const { profile } = await new ProfileAggregator().aggregateProfile('u1');
    // 旧行为：恒回落 {10,50,5,0.5,0.5}，所有学员同一组数字且永远不变
    expect(profile.behavioral).toBeNull();
  });

  it('下游规则在 behavioral 为 null 时不崩、不参与判断', async () => {
    const { profile } = await new ProfileAggregator().aggregateProfile('u1');
    const { personalizationEngine } = require('../personalization');
    expect(() => personalizationEngine.generateConfig(profile)).not.toThrow();
    // 学习速度/推荐难度等派生读数仍应产出（它们不依赖 behavioral）
    expect(profile.derivedInsights.recommendedDifficulty).toBeTruthy();
  });
});

describe('画像字段来源 profileSources', () => {
  it('无任何数据：各段来源为空（界面逐格标默认值）', async () => {
    const { sources } = await new ProfileAggregator().aggregateProfile('u1');
    expect(sources).toEqual({
      cognitive: [],
      behavioral: [],
      learning: [],
      preferences: [],
      emotional: [],
      history: [],
      curriculumControls: [],
      derivedInsights: [],
    });
  });

  it('有真实聚合指标时：streak / masteryByTopic 不得被标成实测（它们没有数据源）', async () => {
    // 2026-11-09 运营字段真值核查：fetchMetricsData 曾写死 masteryByTopic:{} / streak:0，
    // observedFieldKeys 用 `!== ''` 判空 → 0 与 {} 都通过，界面据此把它们当实测而非默认值。
    // 修法是不再返回这两个字段（由 DEFAULT_LEARNING_STATE 补齐），来源表因此不含它们。
    const learningState = require('../../../services/learning/learning-state.service').default as {
      getAggregatedState: jest.Mock;
      getTrends: jest.Mock;
    };
    learningState.getAggregatedState.mockResolvedValueOnce({
      perPath: [],
      dayLoad: { ktl: 0, lf: 0, lss: 0 },
      metrics: { ktl: 3.2, lf: 1.4, lss: 2.1, lsb: 1.8 },
    });
    learningState.getTrends.mockResolvedValueOnce([]);

    const { sources, profile } = await new ProfileAggregator().aggregateProfile('u1');
    expect(sources.learning).toContain('ktl');
    expect(sources.learning).toContain('lf');
    expect(sources.learning).not.toContain('streak');
    expect(sources.learning).not.toContain('masteryByTopic');
    // 字段本身仍由默认值补齐，类型不变
    expect(profile.learning.streak).toBe(0);
    expect(profile.learning.masteryByTopic).toEqual({});
  });

  it('只有目标对话：认知/偏好/情绪按对话字段记来源；行为基线与其派生读数仍算默认', async () => {
    mockGoalFindFirst.mockResolvedValue(
      conv({
        cognitive_profile: { metacognition_level: 'high' },
        learning_style: { theory_vs_practice: 'practice-first' },
        emotional_profile: { confidence_level: 'anxious' },
      })
    );

    const { sources } = await new ProfileAggregator().aggregateProfile('u1');

    expect(sources.cognitive).toContain('metacognitionLevel');
    expect(sources.cognitive).not.toContain('confusionPattern');
    // 对话里没给时间预算时 sessionLength 是 inferSessionLength 的兜底值，不算实测
    expect(sources.preferences).toEqual(['theoryVsPractice']);
    expect(sources.emotional).toEqual(['confidenceLevel']);
    expect(sources.behavioral).toEqual([]);
    expect(sources.learning).toEqual([]);
    expect(sources.history).toEqual([]);
    expect(sources.derivedInsights).not.toContain('learningVelocity');
    expect(sources.derivedInsights).not.toContain('optimalSessionLength');
    expect(sources.derivedInsights).toContain('recommendedDifficulty');
    /* 2026-11-09 口径修正：suggestedApproach 是规则拼装的文本，不是测量值——
       按契约不列入 sources（同 strengths / riskFactors），界面用「规则推导」徽标表达。 */
    expect(sources.derivedInsights).not.toContain('suggestedApproach');
  });
});

describe('默认值合并：目标对话缺子字段时不得变成 undefined（2026-11-09 口径修正）', () => {
  it('learning_style / emotional_profile 整体缺失 → 保留 DEFAULT_*，不是 undefined', async () => {
    // 只有 real_problem：没有任何偏好/情绪子字段（fetchGoalConversationData 会显式返回 undefined 键）
    mockEvidenceFindFirst.mockResolvedValue({
      payload: JSON.stringify({ understanding: { real_problem: '想把课上得更清楚' } }),
      occurredAt: new Date('2026-11-01T00:00:00.000Z'),
    });

    const { profile } = await new ProfileAggregator().aggregateProfile('u1');

    // 旧实现用 spread 合并：undefined 会覆盖默认值，类型承诺非空的字段实际变成 undefined
    expect(profile.preferences.theoryVsPractice).toBe('balanced');
    expect(profile.preferences.sessionLength).toBe('medium');
    expect(profile.emotional.motivationTrigger).toBe('interest');
    expect(profile.emotional.urgencyLevel).toBe('medium');
    expect(profile.emotional.confidenceLevel).toBe('moderate');
    // 未被对话覆盖的默认常量仍在
    expect(profile.emotional.frustrationTolerance).toBe(0.5);
    expect(profile.emotional.rewardSensitivity).toBe('medium');
  });

  it('对话给出部分子字段 → 只覆盖给了值的键，其余保留默认', async () => {
    mockEvidenceFindFirst.mockResolvedValue({
      payload: JSON.stringify({
        understanding: {
          learning_style: { theory_vs_practice: 'practice-first' }, // 只给理论实践偏好，其余缺失
          emotional_profile: { confidence_level: 'anxious' }, // 只给自信水平
        },
      }),
      occurredAt: new Date('2026-11-01T00:00:00.000Z'),
    });

    const { profile } = await new ProfileAggregator().aggregateProfile('u1');

    expect(profile.preferences.theoryVsPractice).toBe('practice-first');
    expect(profile.preferences.sessionLength).toBe('medium');
    expect(profile.emotional.confidenceLevel).toBe('anxious');
    expect(profile.emotional.motivationTrigger).toBe('interest');
  });
});

describe('inferSessionLength 单位解析（A1-P2-15）', () => {
  const infer = (value?: string) =>
    (new ProfileAggregator() as unknown as { inferSessionLength(v?: string): string }).inferSessionLength(value);

  it('"1小时" → 60 分钟 → long（此前误当 1 分钟 → short）', () => {
    expect(infer('1小时')).toBe('long');
    expect(infer('每天 1.5 小时')).toBe('long');
    expect(infer('1小时30分钟')).toBe('long');
  });

  it('分钟与无单位回落', () => {
    expect(infer('每天 15 分钟')).toBe('short');
    expect(infer('每天 30 分钟')).toBe('medium');
    expect(infer('30')).toBe('medium');
    expect(infer('没写时长')).toBe('medium');
  });
});
