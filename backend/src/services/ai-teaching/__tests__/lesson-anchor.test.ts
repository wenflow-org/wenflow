import { buildLessonAnchor, segmentsFromAnchor } from '../lesson-anchor';
import type { TeachingScenarioContext } from '../teaching-context-types';

function makeContext(overrides: Partial<TeachingScenarioContext> = {}): TeachingScenarioContext {
  return {
    userId: 'u1',
    taskId: 't1',
    learningPathId: 'lp1',
    milestoneId: 'ms1',
    subject: '中国乡土社会结构（费孝通《乡土中国》）',
    topic: '「土气」在《乡土本色》开篇里到底指什么',
    taskTitle: '「土气」在《乡土本色》开篇里到底指什么',
    taskDescription: '读《乡土本色》开篇节选，找出费孝通给「土」下界定的那一句。',
    taskType: 'acquire',
    taskKnowledgeScope: { primaryConcepts: [], prerequisiteConcepts: [], supportingConcepts: [] },
    taskKcs: [{ kcId: 'kc-1a', name: '还原土气的谋生根据', taxonomy: 'understand' }],
    taskKnowledgeSeeds: [{ name: '还原土气的谋生根据', status: 'learning', progress: 0 }],
    taskProfile: {
      knowledgeType: 'conceptual',
      cognitiveLevel: 'understand',
      displayLabel: '理解核心原理',
      learningObjectives: [],
      coreConcept: '乡土本色·面对面如何决定信息传法',
      linkedConceptId: 'c1',
      linkedConceptName: '乡土本色·面对面如何决定信息传法',
    },
    currentTaskContext: {
      description: null,
      acceptanceCriteria: '能指出原文中给「土」下界定的那一句，并说清它和「不流动」之间的因果；解释中不出现「素质」「文化水平」这类说法。',
    },
    cognitiveFrame: {
      currentCoreConcept: { id: null, name: null, description: null },
      prerequisiteConcepts: [],
      neighboringConcepts: [],
      targetRelation: null,
      milestoneIntent: null,
      transferGoal: null,
    },
    teachingStrategyGuidance: {
      knowledgeType: 'conceptual',
      cognitiveLevel: 'understand',
      objectiveFocus: [],
      coreConcept: null,
      explanationStyle: '',
      interactionPattern: '',
      targetDepth: '',
      preferredStrategies: [],
      responseConstraints: [],
    },
    canStartLearning: true,
    learningBlockedReason: null,
    pathProgress: {
      pathTitle: '乡土社会结构',
      pathSummary: null,
      currentMilestoneTitle: '第一阶段',
      currentStageNumber: 1,
      currentTaskOrder: 0,
      totalTasksInMilestone: 4,
    },
    schoolAnchor: {
      background: '没有读过《乡土中国》，也未接触过社会学类读物',
      baselineEvidence: '「我没看过」',
    },
    learningState: null,
    learnerProjection: {} as TeachingScenarioContext['learnerProjection'],
    anchorMasteredLastSeenAt: {},
    pathContext: {},
    ...overrides,
  } as TeachingScenarioContext;
}

describe('lesson-anchor：课堂锚构建与自然分段', () => {
  it('《乡土本色》零基础案例：拆出两条正向判据、附挂否定约束，并识别 novice 基线', () => {
    const anchor = buildLessonAnchor(makeContext());
    expect(anchor.mainQuestion).toBe('「土气」在《乡土本色》开篇里到底指什么');
    expect(anchor.learnerBaseline).toBe('novice');
    expect(anchor.baselineNote).toContain('没有读过《乡土中国》');
    expect(anchor.criteria.length).toBe(2);
    expect(anchor.criteria[0].text).toContain('给「土」下界定的那一句');
    expect(anchor.criteria[1].text).toContain('和「不流动」之间的因果');
    expect(anchor.criteria[1].text).toContain('解释中不出现');
    expect(anchor.softConcepts).toEqual(['还原土气的谋生根据']);

    const segments = segmentsFromAnchor(anchor, anchor.mainQuestion);
    expect(segments.length).toBe(2);
    expect(segments[0].title).not.toContain('解释中不出现');
  });

  it('多条分号验收标准（理科/社科通用）各成一段，上限 3 条', () => {
    const anchor = buildLessonAnchor(makeContext({
      taskTitle: '有氧呼吸三阶段如何接力供能',
      schoolAnchor: { background: '学过高中生物必修一，对进阶内容有基础', baselineEvidence: null },
      currentTaskContext: {
        description: null,
        acceptanceCriteria: '说清糖酵解在细胞质基质发生；说明丙酮酸进入线粒体后如何产生 CO₂；对比第三阶段大量 ATP 的来源；只背方程式不算过关。',
      },
    }));
    expect(anchor.learnerBaseline).toBe('familiar');
    expect(anchor.criteria.length).toBe(3);
    expect(anchor.criteria[2].text).toContain('只背方程式不算过关');
    expect(segmentsFromAnchor(anchor, anchor.mainQuestion).length).toBe(3);
  });

  it('无验收标准且无学习目标时，用任务描述兜底为 1 条判据，不硬拆多段', () => {
    const anchor = buildLessonAnchor(makeContext({
      currentTaskContext: { description: null, acceptanceCriteria: null },
      taskProfile: {
        knowledgeType: null,
        cognitiveLevel: null,
        displayLabel: null,
        learningObjectives: [],
        coreConcept: null,
        linkedConceptId: null,
        linkedConceptName: null,
      },
      schoolAnchor: { background: null, baselineEvidence: null },
      learnerPersona: null,
    }));
    expect(anchor.learnerBaseline).toBe('unknown');
    expect(anchor.criteria.length).toBe(1);
    expect(segmentsFromAnchor(anchor, anchor.mainQuestion)).toEqual([]);
  });

  it('P1：有 pathAnchor.bigQuestion 时主问题优先用它，旧路径无 bigQuestion 时回退 taskTitle', () => {
    const withBigQuestion = buildLessonAnchor(makeContext({
      pathAnchor: { bigQuestion: '教育是什么，怎样判断一个活动是不是教育？', skeleton: ['属加种差', '社会活动 vs 动物本能'] },
    }));
    expect(withBigQuestion.mainQuestion).toBe('教育是什么，怎样判断一个活动是不是教育？');

    const withBlankBigQuestion = buildLessonAnchor(makeContext({
      pathAnchor: { bigQuestion: '   ', skeleton: [] },
    }));
    expect(withBlankBigQuestion.mainQuestion).toBe('「土气」在《乡土本色》开篇里到底指什么');
  });

  it('P1：taskKcs 带 truthCard.criteria 时直接采用其判据并保留 id（不再拆 acceptanceCriteria）', () => {
    const anchor = buildLessonAnchor(makeContext({
      taskKcs: [{
        kcId: 'kc-1a',
        name: '教育本质的属加种差界定',
        taxonomy: 'conceptual',
        truthCard: {
          criteria: [
            { id: 'kc-1a.c1', text: '能在新案例中指出「社会活动」排除的是动物本能，而非个人/少数人' },
            { id: 'kc-1a.c2', text: '能用属+种差解释为何家庭教育算教育、海豚顶球不算' },
          ],
        },
      }] as never,
      currentTaskContext: {
        description: null,
        acceptanceCriteria: '旧验收：找出两处不符；说清目的性；只背定义不算过关。',
      },
    }));
    expect(anchor.criteria).toEqual([
      { id: 'kc-1a.c1', text: '能在新案例中指出「社会活动」排除的是动物本能，而非个人/少数人' },
      { id: 'kc-1a.c2', text: '能用属+种差解释为何家庭教育算教育、海豚顶球不算' },
    ]);
    // 不会混入旧 acceptanceCriteria 的拆分条款
    expect(anchor.criteria.some((criterion) => criterion.text.includes('旧验收'))).toBe(false);
  });

  it('P1：多条 truthCard.criteria 按 taskKcs 顺序合并，保留 id 且最多 4 条', () => {
    const anchor = buildLessonAnchor(makeContext({
      taskKcs: [
        {
          kcId: 'kc-1a', name: 'KC A', taxonomy: 'conceptual',
          truthCard: { criteria: [
            { id: 'kc-1a.c1', text: 'A 判据 1' },
            { id: 'kc-1a.c2', text: 'A 判据 2' },
            { id: 'kc-1a.c3', text: 'A 判据 3' },
          ] },
        },
        {
          kcId: 'kc-1b', name: 'KC B', taxonomy: 'conceptual',
          truthCard: { criteria: [
            { id: 'kc-1b.c1', text: 'B 判据 1' },
            { id: 'kc-1b.c2', text: 'B 判据 2' },
          ] },
        },
      ] as never,
    }));
    expect(anchor.criteria.map((criterion) => criterion.id)).toEqual(['kc-1a.c1', 'kc-1a.c2', 'kc-1a.c3', 'kc-1b.c1']);
    expect(anchor.criteria).toHaveLength(4);
  });

  it('P1：truthCard 只有 1 条 criteria 时保留 1 条，不从验收标准或学习目标补拆', () => {
    const anchor = buildLessonAnchor(makeContext({
      taskKcs: [{
        kcId: 'kc-1a', name: 'KC A', taxonomy: 'conceptual',
        truthCard: { criteria: [{ id: 'kc-1a.c1', text: '唯一判据' }] },
      }] as never,
      taskProfile: {
        ...makeContext().taskProfile,
        learningObjectives: ['学习目标一', '学习目标二'],
      },
      currentTaskContext: { description: null, acceptanceCriteria: '验收一；验收二；验收三。' },
    }));
    expect(anchor.criteria).toEqual([{ id: 'kc-1a.c1', text: '唯一判据' }]);
  });

  it('P1 旧路径回归：无 truthCard/无 bigQuestion 时保持原 acceptanceCriteria 拆分与 anc id 不变', () => {
    const anchor = buildLessonAnchor(makeContext({
      pathAnchor: { bigQuestion: null, skeleton: [] },
      taskKcs: [{ kcId: 'kc-1a', name: '还原土气的谋生根据', taxonomy: 'understand' }],
    }));
    expect(anchor.mainQuestion).toBe('「土气」在《乡土本色》开篇里到底指什么');
    expect(anchor.criteria.map((criterion) => criterion.id)).toEqual(['anc-1', 'anc-2']);
    expect(anchor.criteria[0].text).toContain('给「土」下界定的那一句');
    expect(anchor.softConcepts).toEqual(['还原土气的谋生根据']);
  });
});
