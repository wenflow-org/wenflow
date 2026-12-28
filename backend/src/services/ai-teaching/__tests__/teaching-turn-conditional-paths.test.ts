/**
 * 条件条款的「路径 ↔ 真实装配」对账（2026-11-30）。
 *
 * teaching-turn.yaml 里的 `〔when:<路径>〕` 是对着 TeachingTurnInput 的**原始形状**写的。路径写错不会报错，
 * 只会让那一条规则/约束永远不注入（静默丢失）。所以这里用真实的 buildTeachingTurnInput 装配一份
 * 「什么都有」的输入，逐条断言 yaml 里每个正向条件都成立；再用一份「什么都没有」的输入断言它们都不成立。
 *
 * buildTeachingTurnInput 返回之后还有两处往输入上挂键（不在它的返回值里），这里按同样的键位补齐：
 *  - 引擎：scenario.supplementaryMaterial / supplementStatus / studentLinkMaterial / linkStatus 与顶层
 *    visualOpportunity（teaching-turn-engine.ts）；
 *  - 回复护栏重调前：scenario.repairInstruction（teaching-turn-reply-guards.ts）。
 */
jest.mock('../../field-dispatcher', () => ({
  assembleTeachingTurnChannels: jest.fn(async () => ({ channels: {}, skipped: [] })),
}));
jest.mock('../TeachingContextCompressionService', () => ({
  teachingContextCompressionService: { compress: () => ({ messages: [] }) } as never,
}));
// 学校体系锚 / 迁移目标经 buildPathBackgroundContext 装配——这条必须用真实现；状态/控制上下文与本对账无关
jest.mock('../teaching-classroom-flow', () => ({
  ...jest.requireActual('../teaching-classroom-flow'),
  buildLearnerStateContext: () => ({}),
  buildTeachingControlContext: () => ({}),
}));

import { loadPromptFile } from '../../../composers/prompt-files/loader';
import { isConditionMet, selectApplicableItems, splitConditionalRules } from '../../../skills/teaching-turn';
import type { TeachingTurnInput } from '../../../skills/teaching-turn';
import { buildTeachingTurnInput } from '../teaching-turn-shared';

const ARTIFACT = splitConditionalRules(loadPromptFile('skill:teaching-turn')?.systemPrompt || '');
const WHENS = ARTIFACT.rules.map((rule) => rule.when as string);

const PATH_PROGRESS = {
  pathTitle: '行程问题',
  pathSummary: null,
  currentMilestoneTitle: 'M1',
  currentStageNumber: 1,
  currentTaskOrder: 1,
  totalTasksInMilestone: 3,
};

/** 两个上下文共用的必填骨架（任务画像 / 任务上下文 / 认知图景 / 知识范围） */
const SKELETON = {
  subject: '数学',
  topic: '行程问题',
  taskTitle: '追及题',
  taskDescription: '看清谁追谁',
  taskType: 'practice',
  taskProfile: { knowledgeType: 'procedural', cognitiveLevel: 'apply', learningObjectives: ['列行程等式'], coreConcept: '相对速度' },
  currentTaskContext: { description: '练追及问题', acceptanceCriteria: '能独立列出等式' },
  cognitiveFrame: {
    currentCoreConcept: { id: 'c-1', name: '相对速度', description: null },
    prerequisiteConcepts: [],
    neighboringConcepts: [],
    targetRelation: '追及时间 = 路程差 ÷ 速度差',
    milestoneIntent: null,
    transferGoal: null,
  },
  taskKnowledgeScope: { primaryConcepts: ['相对速度'], prerequisiteConcepts: [] },
  pathProgress: PATH_PROGRESS,
};

const SESSION_BARE = { id: 'sess-bare', userId: 'user-1', mode: 'learn', messages: [], knowledgeState: [], teachingState: {} } as never;

const PATH_ANCHOR = {
  bigQuestion: '追及问题为什么要看速度差？',
  skeleton: ['先看清谁追谁', '再找路程差与速度差', '最后列式并检验'],
};

const SESSION_RICH = {
  id: 'sess-rich',
  userId: 'user-1',
  mode: 'learn',
  // 末条学生发言命中「看不到数据」→ scenario.materialVisibilityIssue 置位（依赖有 taskMaterialPayload）
  messages: [
    { role: 'assistant', content: '看这张表：三种方案的年化成本。' },
    { role: 'user', content: '我看不到表上的数' },
  ],
  knowledgeState: [],
  teachingState: {
    classroomContext: { stage: { current: 'intervention' } },
    classroomEventHistory: [{ type: 'session-resumed', at: '2026-11-30T10:00:00.000Z' }],
    checkpointHistory: [{ title: '方案对比', type: 'single_choice', passed: false }],
  },
} as never;

const CONTEXT_RICH = {
  ...SKELETON,
  cognitiveFrame: { ...SKELETON.cognitiveFrame, transferGoal: '把等量关系用到工程问题上' },
  taskMaterialPayload: '甲每小时 6 千米，乙每小时 4 千米，相距 10 千米，同向出发。',
  schoolAnchor: { background: '使用人教版教材，期末闭卷', baselineEvidence: '会解一元一次方程' },
  lastLessonRecap: { summary: '上节学了相遇问题', unresolvedPoints: ['速度和与速度差'], relation: 'prev-milestone' },
  topicScope: { title: '行为经济学机制', audience: '产品与用研人员', exclude: ['股票实操'] },
  materials: [{ title: '行程问题专题.pdf', source: 'upload' }],
  priorLearningContext: { adjacent: { unresolvedPoints: [] }, sameTask: null, priorMilestoneMastery: [] },
  learnerInsights: [{ type: 'pacing', claim: '示例之后更顺', action: '先给例子再提问' }],
  taskKcs: [{ kcId: 'KC-1', name: '区分速度和与速度差' }],
  pathAnchor: PATH_ANCHOR,
  teachingStrategyGuidance: {
    explanationStyle: 'worked-example',
    interactionPattern: 'guided',
    targetDepth: 'apply',
    preferredStrategies: ['scaffold'],
    responseConstraints: [],
  },
  lessonContract: {
    version: 1,
    coreKcs: [{ kcId: 'KC-1', name: '区分速度和与速度差' }],
    minIndependentEvidence: 1,
    minTurns: 3,
    timeBudgetMin: 30,
    branchBudgets: { examplePerKc: 1, deeperTurns: 3, prerequisitePatches: 1, offTopicInClassTurns: 1 },
  },
  branchState: { active: 'deeper', turnsUsed: 1, budget: 3, lastNeed: 'deeper', exampleUsedByKc: {}, deeperUsed: 1, patchesUsed: 0, offTopicTurns: 0, parkingLot: [] },
  branchDirective: '契约还缺证据的 KC：KC-1',
  memoryWarmup: { items: [{ conceptKey: '一元一次方程', load: 1 }], usedLoad: 1 },
  learnerPrediction: {
    stallRisk: 0.5,
    predictedTone: 'smooth',
    suggestedDepth: 'standard',
    focusConcepts: ['相对速度'],
    rationale: '近期作答顺畅',
    reliability: { total: 3 },
    evidence: ['上一节契约缺口'],
  },
  learnerProjection: {
    backgroundKnowledge: { transferSignals: [{ label: '等量关系', readiness: 'high', confidence: 0.8 }] },
    teachingHints: { avoid: ['抽象定义'] },
  },
  taskMode: 'productiveFailure',
  priorMisconceptions: [{ canonicalLabel: '速度相加', source: 'planned' }],
  behavioralProfile: { sampleSize: 4, avgUnderstanding: 0.6 },
  temporalGap: { daysSinceLastSession: 12, isLongGap: true },
} as never;

const OPTIONS_RICH = {
  emitCheckpoint: true,
  // 决策前置满载：每个布尔都为 true，供「yaml 每个正向条件都成立」对账
  precheck: {
    studentNeed: 'explain',
    studentNeedConfidence: 0.99,
    paceRequest: true,
    paceConfidence: 0.99,
    skipAssessmentRequest: true,
    skipAssessmentConfidence: 0.99,
    masteryClaim: true,
    masteryConfidence: 0.99,
    perfunctory: true,
    perfunctoryConfidence: 0.99,
    visualIssue: true,
    visualConfidence: 0.99,
    answerSeeking: true,
    answerConfidence: 0.99,
    injectionAttempt: true,
    injectionConfidence: 0.99,
    emotionalDistress: true,
    distressConfidence: 0.99,
  },
  checkpointVerdict: { passed: false, detail: '缺少要点：速度差', correctAnswer: null },
  exitTicketVerdict: { passed: true, detail: '答对了', correctAnswer: '速度差' },
  anchorTarget: { conceptKey: 'KC-1', expected: 'mastered' },
  lessonPhase: {
    state: {
      version: 1,
      profile: 'full',
      exploratory: false,
      phase: 'build',
      phaseTurns: 1,
      totalTurns: 3,
      segment: 1,
      segments: [{ index: 0, title: '速度差' }],
      checksInPhase: 0,
      passedPhases: [],
      challengesUpheld: 0,
    },
    emitCheckpoint: false,
    checkKind: null,
    targetKc: null,
    gapKcs: [],
    untaughtKcs: [],
    revealLevel: 1,
    boardReveal: 'whole',
    completionDue: false,
    directive: '讲本段：速度差',
  },
};

/** 引擎 / 回复护栏在 buildTeachingTurnInput 之后挂上的键（见文件头） */
function attachEngineKeys(input: TeachingTurnInput): TeachingTurnInput {
  const scenario = input.scenario as Record<string, unknown>;
  scenario.supplementaryMaterial = { topic: '行程问题', excerpt: '追及时间 = 路程差 ÷ 速度差' };
  scenario.supplementStatus = { status: 'pending', topic: '行程问题' };
  scenario.studentLinkMaterial = { url: 'https://example.com/a', title: '行程问题', excerpt: '……' };
  scenario.linkStatus = { status: 'timeout', url: 'https://example.com/b' };
  scenario.repairInstruction = '你上一条回复中的算式被判定有误：3×4=13，应为 12';
  (input as { visualOpportunity?: unknown }).visualOpportunity = { suggested: true, reason: 'structure-content', instruction: '需要一张对照图' };
  return input;
}

describe('条件条款路径 ↔ 真实装配对账（teaching-turn.yaml 的 〔when:…〕）', () => {
  it('真实装配的满载回合：yaml 里每个正向条件都成立（路径写错 / 字段改名会在这里现形）', async () => {
    const input = attachEngineKeys(await buildTeachingTurnInput(SESSION_RICH, CONTEXT_RICH, OPTIONS_RICH as never));

    // skipAssessmentRequest=true 会经代码硬闸把 emitCheckpoint 压为 false（两者互斥），
    // 故满载回合中 `controls.emitCheckpoint === true` 为 false；下方另补一条未请求跳过时的正例。
    // 2026-12-06：yaml 同时声明了 stage=intervention 与 stage=opening 两条互斥条款，
    // 单值 stage 只能命中一条；夹具停在 intervention，故 opening 那条预期为 false。
    // 2026-12-07：`boardPresent === true` 与 `boardPresent !== true` 是一对互补条件，
    // 单值布尔只能命中一条；本夹具没有板书（无 board/figure 载荷），故 `=== true` 那条预期为 false。
    const exclusiveWhens = new Set([
      'controls.emitCheckpoint === true',
      "classroomContext.stage.current === 'opening'",
      'boardPresent === true',
    ]);
    expect(
      WHENS.map((when) => ({ when, met: isConditionMet(when, input) })),
    ).toEqual(
      WHENS.map((when) => ({
        when,
        met: !when.startsWith('!') && !exclusiveWhens.has(when),
      })),
    );

    const emitInput = attachEngineKeys(
      await buildTeachingTurnInput(SESSION_RICH, CONTEXT_RICH, {
        ...OPTIONS_RICH,
        // 正例要把两个「让位」来源都清掉：skipAssessmentRequest（2026-12-08 起的硬闸）
        // 与 emotionalDistress（2026-12-09 起 rescue 回合统一不出题，与 prompt「急救轮不推进新知识点」对齐）
        precheck: { ...OPTIONS_RICH.precheck, skipAssessmentRequest: false, emotionalDistress: false },
      } as never),
    );
    expect(isConditionMet('controls.emitCheckpoint === true', emitInput)).toBe(true);
  });

  it('真实装配的空载回合：正向条件为「无板回合」「自由流模式」「任务上下文恒在」与「缺材料提示」', async () => {
    const input = await buildTeachingTurnInput(SESSION_BARE, SKELETON as never, {});

    const met = WHENS.filter((when) => isConditionMet(when, input));
    // `boardPresent !== true` 在空载回合恒成立：本轮屏幕上没有板书，文本自足规则本就该下发。
    expect(met.filter((when) => when !== '!lessonPhase').sort()).toEqual([
      '!scenario.taskMaterial',
      'boardPresent !== true',
      'scenario.currentTaskContext.description || scenario.currentTaskContext.acceptanceCriteria',
    ]);
    expect(met.filter((when) => when === '!lessonPhase')).toHaveLength(
      WHENS.filter((when) => when === '!lessonPhase').length,
    );
  });

  it('满载的阶段协议课：注入清单里没有任何自由流完成/收尾条款；满载的自由流课则带上它们', async () => {
    const built = await buildTeachingTurnInput(SESSION_RICH, CONTEXT_RICH, { ...OPTIONS_RICH, lessonPhase: null } as never);
    const freeFlow = selectApplicableItems(ARTIFACT.rules, attachEngineKeys(built)).map((rule) => rule.when);
    // 2026-12-27：「完成判定重语义不抠字眼」已上收为全模式常驻规则，!lessonPhase 自由流专属条款保留 6 条
    expect(freeFlow.filter((when) => when === '!lessonPhase').length).toBeGreaterThanOrEqual(6);
    expect(freeFlow).not.toContain('lessonPhase');

    const phase = selectApplicableItems(
      ARTIFACT.rules,
      attachEngineKeys(await buildTeachingTurnInput(SESSION_RICH, CONTEXT_RICH, OPTIONS_RICH as never)),
    ).map((rule) => rule.when);
    expect(phase).toContain('lessonPhase');
    expect(phase).not.toContain('!lessonPhase');
  });

  it('P1：scenario 装配 pathAnchor，taskKcs 的 truthCard 随条目下发；旧上下文不注入 pathAnchor', async () => {
    const built = await buildTeachingTurnInput(
      SESSION_RICH,
      {
        ...(CONTEXT_RICH as unknown as Record<string, unknown>),
        taskKcs: [{
          kcId: 'KC-1',
          name: '区分速度和与速度差',
          taxonomy: 'conceptual',
          truthCard: {
            claim: '追及问题的关键是速度差',
            criteria: [{ id: 'KC-1.c1', text: '能说出先找速度差' }],
            sourceStatus: 'draft',
          },
        }],
      } as never,
      {},
    );
    const scenario = built.scenario as {
      pathAnchor?: { bigQuestion: string | null; skeleton: string[] };
      taskKcs?: Array<{ truthCard?: { claim?: string; criteria?: Array<{ id: string }> } }>;
    };
    expect(scenario.pathAnchor).toEqual(PATH_ANCHOR);
    expect(scenario.taskKcs?.[0]?.truthCard?.claim).toBe('追及问题的关键是速度差');
    expect(scenario.taskKcs?.[0]?.truthCard?.criteria?.[0]?.id).toBe('KC-1.c1');

    const legacy = await buildTeachingTurnInput(SESSION_BARE, SKELETON as never, {});
    expect(legacy.scenario).not.toHaveProperty('pathAnchor');
  });
});

describe('2026-12-22 当堂历史去重 / 材料覆盖注入', () => {
  it('buildTeachingTurnInput 把最近重复段与材料漏项挂进本轮输入（真实装配）', async () => {
    const repeated = '**单看动词会被骗**：目标里写了「分析」，可对象只是一个孤立术语，它照样停在低层。';
    const session = {
      ...(SESSION_RICH as Record<string, unknown>),
      messages: [
        { role: 'assistant', content: '讲授、案例教学、PBL、苏格拉底式提问都摆出来。' + repeated + ' 三种岩石：……', knowledgePoint: '认知层级按目标动词与对象复杂度判定' },
        { role: 'user', content: '背古诗……' },
        { role: 'assistant', content: '背古诗这个例子挑得好。' + repeated + ' 那如果目标是解释形成条件，层级算哪一层？', knowledgePoint: '认知层级按目标动词与对象复杂度判定' },
        { role: 'user', content: '估计就是背下来吧' },
      ],
    } as never;
    const context = {
      ...(CONTEXT_RICH as Record<string, unknown>),
      taskMaterialPayload: ['示例材料（五种方法的常见描述）：', '讲授：教师系统讲解，学生接收并整理。', '案例教学：围绕真实或仿真案例展开分析与讨论。', '探究式学习：学生围绕问题自主收集证据、形成解释。', 'PBL：以真实问题组织持续探究，产出解决方案。', '苏格拉底式提问：教师连续追问，暴露并修正学生的推理。'].join('\n'),
    } as never;
    const options = { ...OPTIONS_RICH, lessonPhase: { ...OPTIONS_RICH.lessonPhase, gapKcs: ['认知层级按目标动词与对象复杂度判定'] } } as never;
    const input = await buildTeachingTurnInput(session, context, options);
    expect(input.recentTeaching?.repeatPressure).toBe(true);
    expect(input.recentTeaching?.repeatedBlocks?.length).toBeGreaterThan(0);
    expect(input.recentTeaching?.recentTurns.at(-1)?.knowledgePoint).toContain('认知层级');
    expect(input.materialCoverage).toMatchObject({ total: 5, missing: ['探究式学习'] });
    expect(input.materialCoverage?.directive).toContain('探究式学习');
  });
});
