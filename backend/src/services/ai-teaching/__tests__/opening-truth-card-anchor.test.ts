const mockExecuteSkillWithResult = jest.fn();

jest.mock('../../../skills', () => ({
  executeSkill: jest.fn(),
  executeSkillWithResult: (...args: unknown[]) => mockExecuteSkillWithResult(...args),
  auxSkillDefinitionMap: { 'teaching-opening': { name: 'teaching-opening' } },
}));
jest.mock('../../../skills/degradation-telemetry', () => ({
  recordDegradation: jest.fn(),
}));
jest.mock('../teaching-classroom-flow', () => {
  const actual = jest.requireActual('../teaching-classroom-flow');
  return {
    ...actual,
    deriveTeachingRuntimeSignals: () => ({
      confidenceLevel: 'neutral',
      recentTrend: 'stable',
      recommendedPacing: 'moderate',
    }),
  };
});

import { generateOpening } from '../teaching-turn-preparation';
import type { TeachingScenarioContext } from '../teaching-context-types';

function truthCard(overrides: Record<string, unknown> = {}) {
  return {
    schema: 'truthCard/v1',
    truthCardVersion: 'truthCard/v1@2026-12-17.1',
    conceptId: 'concept-edu',
    kcId: 'kc-1a',
    name: '教育本质的属加种差界定',
    shortLabel: '属加种差',
    claim: '教育是有目的地培养人的社会活动。',
    criteria: [
      { id: 'kc-1a.c1', text: '能在新案例中指出社会活动排除的是动物本能' },
      { id: 'kc-1a.c2', text: '能用属加种差解释为何家庭教育算教育、海豚顶球不算' },
    ],
    mechanism: '先归入社会活动，再以有目的地培养人区分。',
    coreContrasts: ['社会活动 vs 动物本能'],
    boundaryCases: [
      { caseId: 'b1', text: '家长教孩子别玩手机', kind: 'in', why: '目的性+培养人' },
      { caseId: 'b2', text: '用零食教海豚顶球', kind: 'out', why: '动物训练' },
    ],
    commonMisconceptions: [{ label: '社会活动=多人', claim: '家庭教育不算社会活动', correction: '社会活动是相对动物本能而言' }],
    caseBank: [{ caseId: 'c1', text: '爷爷讲家史', role: 'near' }],
    masteryAction: '对未见案例写出算/不算教育并说明依据',
    transferProbeSeeds: ['社区志愿者教老人用手机算不算教育？', '无人讲解的展项算不算？'],
    authorityRefs: [],
    sourceStatus: 'draft',
    reviewedBy: null,
    halfLifeTier: 'core',
    ...overrides,
  };
}

function makeContext(overrides: Partial<TeachingScenarioContext> = {}): TeachingScenarioContext {
  return {
    userId: 'u1',
    taskId: 'task-1',
    learningPathId: 'lp1',
    milestoneId: 'ms1',
    subject: '教育学',
    topic: '教育的本质',
    taskTitle: '判断四个教育边界案例并给错误 AI 讲解挑错',
    taskDescription: '先写初判与理由，再对照原文。',
    taskType: 'practice',
    taskKnowledgeScope: { primaryConcepts: [], prerequisiteConcepts: [], supportingConcepts: [] },
    taskKcs: [{
      kcId: 'kc-1a',
      conceptId: 'concept-edu',
      name: '教育本质的属加种差界定',
      shortLabel: '属加种差',
      claim: '教育是有目的地培养人的社会活动。',
      taxonomy: 'conceptual',
      truthCard: truthCard() as never,
    }],
    pathAnchor: {
      bigQuestion: '教育是什么，怎样判断一个活动是不是教育？',
      skeleton: ['属加种差', '社会活动 vs 动物本能', '有目的地培养人'],
    },
    taskKnowledgeSeeds: [],
    taskProfile: {
      knowledgeType: 'conceptual',
      cognitiveLevel: 'understand',
      displayLabel: null,
      learningObjectives: [],
      coreConcept: '教育本质',
      linkedConceptId: 'concept-edu',
      linkedConceptName: '教育本质',
    },
    currentTaskContext: { description: null, acceptanceCriteria: '旧验收：指出两处不符。' },
    teachingStrategyGuidance: {
      knowledgeType: 'conceptual',
      cognitiveLevel: 'understand',
      objectiveFocus: [],
      coreConcept: '教育本质',
      explanationStyle: 'worked-example',
      interactionPattern: 'guided',
      targetDepth: 'understand',
      preferredStrategies: ['explain'],
      responseConstraints: [],
    },
    cognitiveFrame: {
      currentCoreConcept: { id: 'concept-edu', name: '教育本质', description: null },
      prerequisiteConcepts: [],
      neighboringConcepts: [],
      targetRelation: null,
      milestoneIntent: null,
      transferGoal: null,
    },
    canStartLearning: true,
    learningBlockedReason: null,
    pathProgress: {
      pathTitle: '教育的本质与目的',
      pathSummary: null,
      currentMilestoneTitle: '教育的本质',
      currentStageNumber: 1,
      currentTaskOrder: 1,
      totalTasksInMilestone: 2,
    },
    schoolAnchor: { background: null, baselineEvidence: null },
    learningState: null,
    learnerProjection: {} as never,
    anchorMasteredLastSeenAt: {},
    pathContext: {},
    materials: null,
    temporalGap: null,
    lastLessonRecap: null,
    priorLearningContext: null,
    learningSignal: null,
    ...overrides,
  } as TeachingScenarioContext;
}

interface OpeningSkillInput {
  lessonAnchor: {
    criteria?: string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

function lastOpeningInput(): OpeningSkillInput {
  const calls = mockExecuteSkillWithResult.mock.calls as unknown[][];
  return calls[calls.length - 1][1] as OpeningSkillInput;
}

describe('generateOpening · P1 truthCard / pathAnchor 传递', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockExecuteSkillWithResult.mockResolvedValue({
      success: true,
      output: { message: '先看这个案例：家长在家教孩子别总玩手机。你觉得这算教育吗？', question: '', quickReplies: [], mode: 'example-first' },
    });
  });

  it('把 bigQuestion/skeleton/sourceStatus 放进既有 lessonAnchor，criteria 用 truthCard criteria 文本', async () => {
    await generateOpening(makeContext());
    expect(mockExecuteSkillWithResult).toHaveBeenCalled();
    const input = lastOpeningInput();
    expect(input.lessonAnchor).toMatchObject({
      mainQuestion: '教育是什么，怎样判断一个活动是不是教育？',
      bigQuestion: '教育是什么，怎样判断一个活动是不是教育？',
      skeleton: ['属加种差', '社会活动 vs 动物本能', '有目的地培养人'],
      sourceStatus: 'draft',
    });
    expect(input.lessonAnchor.criteria).toEqual([
      '能在新案例中指出社会活动排除的是动物本能',
      '能用属加种差解释为何家庭教育算教育、海豚顶球不算',
    ]);
  });

  it('旧路径（无 pathAnchor/truthCard）不注入 bigQuestion/skeleton/sourceStatus，保留旧验收判据', async () => {
    const legacy = makeContext({
      pathAnchor: undefined,
      taskKcs: [{ kcId: 'kc-1a', name: '旧概念', taxonomy: 'conceptual' }],
      currentTaskContext: { description: null, acceptanceCriteria: '能指出原文那一句；说清因果。' },
    });
    await generateOpening(legacy);
    const input = lastOpeningInput();
    expect(input.lessonAnchor).not.toHaveProperty('bigQuestion');
    expect(input.lessonAnchor).not.toHaveProperty('skeleton');
    expect(input.lessonAnchor).not.toHaveProperty('sourceStatus');
    expect(input.lessonAnchor.criteria).toEqual(['能指出原文那一句', '说清因果']);
  });

  it('verified truthCard 的 sourceStatus 为 verified；混合状态保守记 draft', async () => {
    const verifiedCard = truthCard({
      sourceStatus: 'verified',
      reviewedBy: '学科编辑',
      authorityRefs: [{
        refId: 'a1', sourceType: 'textbook', citation: '教育学', quote: '教育是有目的地培养人的社会活动。',
        locator: '第一章', verifiedBy: '学科编辑', verifiedAt: '2026-12-17',
      }],
    });
    await generateOpening(makeContext({
      taskKcs: [{
        kcId: 'kc-1a', conceptId: 'concept-edu', name: '教育本质的属加种差界定', taxonomy: 'conceptual',
        truthCard: verifiedCard as never,
      }],
    }));
    expect(lastOpeningInput().lessonAnchor.sourceStatus).toBe('verified');

    await generateOpening(makeContext({
      taskKcs: [
        {
          kcId: 'kc-1a', conceptId: 'concept-edu', name: '教育本质的属加种差界定', taxonomy: 'conceptual',
          truthCard: verifiedCard as never,
        },
        {
          kcId: 'kc-1b', conceptId: 'concept-edu', name: '社会活动≠多人/组织', taxonomy: 'conceptual',
          truthCard: truthCard({ kcId: 'kc-1b', sourceStatus: 'draft' }) as never,
        },
      ],
    }));
    expect(lastOpeningInput().lessonAnchor.sourceStatus).toBe('draft');
  });
});
