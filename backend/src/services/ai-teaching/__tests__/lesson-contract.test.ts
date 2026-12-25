/**
 * 课堂契约与自由支线（2026-11-19 全面改造）：
 * 契约 = 最低必须完成集；学生自由需求走有预算的支线；支线正确不冒充核心 KC 的独立证据。
 */
import {
  buildBranchDirective,
  buildLessonContract,
  buildLessonReport,
  collectLessonEvidence,
  evaluateLessonContract,
  evaluateLessonContractGate,
  evaluateOverloadRelaxedContract,
  matchKc,
  normalizeBranchState,
  normalizeStudentNeed,
  parseExitTicketSubmission,
  resolveBranchDecision,
  type ExitTicket,
} from '../lesson-contract';
import type { TeachingScenarioContext } from '../teaching-context-types';

const context = (overrides: Record<string, unknown> = {}) => ({
  taskKcs: [
    { kcId: 'kc-1', name: '识别工具返回' },
    { kcId: 'kc-2', name: '解释 ReAct 往返' },
  ],
  taskKnowledgeSeeds: [{ name: '种子概念', status: 'pending', progress: 0 }],
  taskProfile: { coreConcept: '核心概念' },
  ...overrides,
} as unknown as TeachingScenarioContext);

describe('buildLessonContract', () => {
  it('优先用 taskKcs，冻结最低必须集与独立证据门槛', () => {
    const contract = buildLessonContract(context());
    expect(contract.coreKcs.map((kc) => kc.kcId)).toEqual(['kc-1', 'kc-2']);
    // R22 深度放行闸：每个 core KC 都要独立证据（旧口径只要求一半），并启用边界/反例闸。
    expect(contract.minIndependentEvidence).toBe(2);
    expect(contract.requireDepthCheck).toBe(true);
    expect(contract.minTurns).toBe(3);
    expect(contract.timeBudgetMin).toBeNull();
    expect(contract.branchBudgets.deeperTurns).toBe(3);
  });

  it('无 taskKcs 时回退知识种子；再退回 coreConcept；最多 4 个', () => {
    expect(buildLessonContract(context({ taskKcs: [] })).coreKcs[0].name).toBe('种子概念');
    expect(buildLessonContract(context({ taskKcs: [], taskKnowledgeSeeds: [] })).coreKcs[0].name).toBe('核心概念');
    const many = buildLessonContract(context({
      taskKcs: Array.from({ length: 6 }, (_, i) => ({ kcId: `kc-${i}`, name: `概念${i}` })),
    }));
    expect(many.coreKcs).toHaveLength(4);
    expect(many.minIndependentEvidence).toBe(4);
  });
});

describe('studentNeed 与支线预算', () => {
  const contract = buildLessonContract(context());

  it('非法/缺失分型回退 answer', () => {
    expect(normalizeStudentNeed('deepen')).toBe('answer');
    expect(normalizeStudentNeed(undefined)).toBe('answer');
    expect(normalizeStudentNeed('prerequisite_gap')).toBe('prerequisite_gap');
  });

  it('deeper 最多 3 轮，用满后回主线', () => {
    let state = normalizeBranchState(null);
    for (let i = 0; i < 4; i++) {
      const decision = resolveBranchDecision({ need: 'deeper', contract, state, message: '想再深一点' });
      state = decision.state;
      if (i < 3) expect(decision.branch).toBe('deeper');
      else {
        expect(decision.branch).toBe('spine');
        expect(decision.directive).toContain('预算已用尽');
      }
    }
  });

  it('example 每 KC 最多 1 次，超出后要求自己举例', () => {
    let state = normalizeBranchState(null);
    const first = resolveBranchDecision({ need: 'example', contract, state, focusKc: '识别工具返回' });
    state = first.state;
    expect(first.branch).toBe('example');
    const second = resolveBranchDecision({ need: 'example', contract, state, focusKc: '识别工具返回' });
    expect(second.branch).toBe('spine');
    expect(second.directive).toContain('举例额度已用完');
  });

  it('prerequisite_gap 只补 1 次；第二次进停车区', () => {
    let state = normalizeBranchState(null);
    const first = resolveBranchDecision({ need: 'prerequisite_gap', contract, state, message: '我没学过函数' });
    state = first.state;
    expect(first.branch).toBe('patch');
    expect(state.patchesUsed).toBe(1);
    const second = resolveBranchDecision({ need: 'prerequisite_gap', contract, state, message: '我还缺别的' });
    expect(second.branch).toBe('park');
    expect(second.addParkingItem?.topic).toContain('先修');
  });

  it('off_topic 课内最多回应 1 轮并进停车区；重复则直接停车', () => {
    let state = normalizeBranchState(null);
    const first = resolveBranchDecision({ need: 'off_topic', contract, state, message: '顺便问个八卦' });
    state = first.state;
    expect(first.branch).toBe('park');
    expect(state.parkingLot).toHaveLength(1);
    const second = resolveBranchDecision({ need: 'off_topic', contract, state, message: '再问一个' });
    expect(second.branch).toBe('park');
    expect(second.state.parkingLot).toHaveLength(2);
  });

  it('goal_change 升级；test_out 走独立验证', () => {
    const escalated = resolveBranchDecision({ need: 'goal_change', contract, state: normalizeBranchState(null), message: '我想换目标' });
    expect(escalated.branch).toBe('escalate');
    expect(escalated.directive).toContain('重规划');
    const testOut = resolveBranchDecision({ need: 'test_out', contract, state: normalizeBranchState(null), message: '这个我会了' });
    expect(testOut.branch).toBe('test_out');
    expect(testOut.directive).toContain('独立题');
  });

  it('buildBranchDirective 在预算耗尽时同轮生效', () => {
    const state = normalizeBranchState({
      active: 'deeper',
      turnsUsed: 3,
      budget: 3,
    });
    expect(buildBranchDirective(state, contract)).toContain('预算已用尽');
  });
});

describe('证据账本与契约完成', () => {
  const contract = buildLessonContract(context());

  it('独立证据要求首答通过且非 model-reference；rubric 首答可算独立', () => {
    const evidence = collectLessonEvidence({
      contract,
      checkpointHistory: [
        { conceptName: '识别工具返回', passed: true, judgedBy: 'code', attempts: 1 },
        { conceptName: '解释 ReAct 往返', passed: true, judgedBy: 'model-rubric', attempts: 1 },
        { conceptName: '解释 ReAct 往返', passed: true, judgedBy: 'model-reference', attempts: 1 },
        { conceptName: '识别工具返回', passed: true, judgedBy: 'code', attempts: 3 },
      ],
      knowledgeState: [],
      teachingTurns: 4,
    });
    expect(evidence.find((item) => item.kcName === '识别工具返回')?.independent).toBe(true);
    expect(evidence.find((item) => item.kcName === '解释 ReAct 往返')?.independent).toBe(true);
    expect(evidence.filter((item) => item.kcName === '解释 ReAct 往返' && item.independent)).toHaveLength(1);
  });

  it('教师已给过答案的复述成功（answerAlreadyGiven）不计独立证据（2026-11-22 走查）', () => {
    const evidence = collectLessonEvidence({
      contract,
      checkpointHistory: [
        { conceptName: '识别工具返回', passed: true, judgedBy: 'code', attempts: 1, answerAlreadyGiven: true },
        { conceptName: '解释 ReAct 往返', passed: true, judgedBy: 'code', attempts: 1 },
      ],
      knowledgeState: [],
      teachingTurns: 2,
    });
    expect(evidence.find((item) => item.kcName === '识别工具返回')?.independent).toBe(false);
    expect(evidence.find((item) => item.kcName === '解释 ReAct 往返')?.independent).toBe(true);
  });

  it('核心 KC 全有证据且独立数达标才 met', () => {
    const evidence = collectLessonEvidence({
      contract,
      checkpointHistory: [
        { conceptName: '识别工具返回', passed: true, judgedBy: 'code', attempts: 1 },
        { conceptName: '解释 ReAct 往返', passed: true, judgedBy: 'model-rubric', attempts: 1 },
      ],
      teachingTurns: 4,
    });
    const evaluation = evaluateLessonContract({ contract, evidence, teachingTurns: 4 });
    expect(evaluation.met).toBe(true);
    expect(evaluation.independentCount).toBe(2);
  });

  it('缺 KC / 回合不足 / 独立证据不足 → 不 met 且给原因', () => {
    const evidence = collectLessonEvidence({
      contract,
      checkpointHistory: [{ conceptName: '识别工具返回', passed: true, judgedBy: 'code', attempts: 1 }],
      teachingTurns: 2,
    });
    const evaluation = evaluateLessonContract({ contract, evidence, teachingTurns: 2 });
    expect(evaluation.met).toBe(false);
    expect(evaluation.missingKcs).toContain('解释 ReAct 往返');
    expect(evaluation.reasons.join(' ')).toContain('还要完成');
  });

  it('报告带支线用量与停车区，供结课展示', () => {
    const state = normalizeBranchState({ patchesUsed: 1, offTopicTurns: 1, parkingLot: [{ at: 't', topic: '八卦' }] });
    const evidence = collectLessonEvidence({ contract, checkpointHistory: [], teachingTurns: 3 });
    const evaluation = evaluateLessonContract({ contract, evidence, teachingTurns: 3 });
    const report = buildLessonReport({ contract, evaluation, evidence, branchState: state, teachingTurns: 3 });
    expect(report.parkingLot).toHaveLength(1);
    expect(report.branch.patchesUsed).toBe(1);
    expect(report.met).toBe(false);
  });
});

describe('evaluateLessonContractGate（结算入口共用门）', () => {
  const contract = buildLessonContract(context());
  const teachingState = (reportMet: boolean | null, overrides: { independentCount?: number; requiredIndependent?: number; teachingTurns?: number } = {}) => ({
    sessionArtifacts: {
      lessonContract: contract,
      ...(reportMet === null
        ? {}
        : { lessonReport: {
            met: reportMet,
            independentCount: overrides.independentCount ?? (reportMet ? 1 : 0),
            requiredIndependent: overrides.requiredIndependent ?? contract.minIndependentEvidence,
            teachingTurns: overrides.teachingTurns ?? contract.minTurns,
            reasons: reportMet ? [] : ['还要 1 次独立作答（提示和支线不算，当前 1/2）'],
          } }),
    },
  });

  afterEach(() => {
    delete process.env.LESSON_CONTRACT_ENFORCE;
  });

  it('没有持久化契约（旧会话/夹具）→ 不启用硬门', () => {
    expect(evaluateLessonContractGate({ sessionArtifacts: {} })).toEqual({ enforced: false, met: false, reasons: [] });
    expect(evaluateLessonContractGate(null).enforced).toBe(false);
  });

  it('有契约无报告 → 视为未达成（宁可拦在结算前）', () => {
    expect(evaluateLessonContractGate(teachingState(null))).toEqual({ enforced: true, met: false, reasons: [] });
  });

  it('报告 met 与 reasons 原样透出', () => {
    expect(evaluateLessonContractGate(teachingState(true))).toEqual({ enforced: true, met: true, reasons: [] });
    const unmet = evaluateLessonContractGate(teachingState(false));
    expect(unmet.met).toBe(false);
    expect(unmet.reasons[0]).toContain('独立作答');
  });

  it('LESSON_CONTRACT_ENFORCE=0 应急开关关闭硬门', () => {
    process.env.LESSON_CONTRACT_ENFORCE = '0';
    expect(evaluateLessonContractGate(teachingState(false)).enforced).toBe(false);
  });

  it('evidence-v2 的 met=false 只记账：不再启用完成/结算硬门', () => {
    const gate = evaluateLessonContractGate({
      sessionArtifacts: {
        lessonContract: contract,
        lessonReport: {
          met: false,
          independentCount: 0,
          requiredIndependent: contract.minIndependentEvidence,
          teachingTurns: contract.minTurns,
          reasons: ['还要 1 次独立作答（提示和支线不算，当前 0/1）'],
          evidenceMode: 'v2',
        },
      },
    });
    expect(gate).toMatchObject({ enforced: false, met: false });
    expect(gate.reasons[0]).toContain('独立作答');
  });

  it('过载旧报告 fallback：有足够独立证据 + 足够回合 → 放宽 met（兼容修复前落库，保留原始 reasons）', () => {
    const gate = evaluateLessonContractGate({
      ...teachingState(false, { independentCount: 1, requiredIndependent: 2, teachingTurns: 5 }),
      lessonPhase: { phase: 'close', profile: 'compact', overloadDowngraded: true },
    });
    expect(gate).toMatchObject({ enforced: true, met: true });
    // 原始 evidence 事实仍保留（不伪造「已达标」），只是 gate 按放宽门槛放行
    expect(gate.reasons[0]).toContain('独立作答');
    // 无过载标记 / 标记为 false 时原有硬门不放松：1/2 仍不 met
    expect(evaluateLessonContractGate({
      ...teachingState(false, { independentCount: 1, requiredIndependent: 2, teachingTurns: 5 }),
      lessonPhase: { phase: 'close', overloadDowngraded: false },
    }).met).toBe(false);
    expect(evaluateLessonContractGate(teachingState(false)).met).toBe(false);
  });

  it('过载旧报告 fallback 收窄：0 独立证据 / 未达 minTurns 仍不 met（不能无条件放宽）', () => {
    const overloaded = (overrides: { independentCount: number; requiredIndependent: number; teachingTurns: number }) => ({
      ...teachingState(false, overrides),
      lessonPhase: { phase: 'close', profile: 'compact', overloadDowngraded: true },
    });
    // 0/2 证据：即使过载、回合足够 → 不放宽
    expect(evaluateLessonContractGate(overloaded({ independentCount: 0, requiredIndependent: 2, teachingTurns: 8 })).met).toBe(false);
    // 1/2 证据但回合不足 → 不放宽
    expect(evaluateLessonContractGate(overloaded({ independentCount: 1, requiredIndependent: 2, teachingTurns: 2 })).met).toBe(false);
    // 旧报告缺 counts/turns 字段（NaN→0）→ 不放宽
    expect(evaluateLessonContractGate({
      sessionArtifacts: { lessonContract: contract, lessonReport: { met: false, reasons: ['未达成'] } },
      lessonPhase: { overloadDowngraded: true },
    }).met).toBe(false);
    // required=0（契约无硬性独立证据门槛）时，回合达标即可按放宽 met（下限 0）
    expect(evaluateLessonContractGate(overloaded({ independentCount: 0, requiredIndependent: 0, teachingTurns: 8 }))).toMatchObject({ enforced: true, met: true });
  });

  it('过载降级不放宽 enforced 语义：无契约仍不启用硬门，应急开关仍可关闭', () => {
    const overloaded = {
      ...teachingState(false),
      lessonPhase: { phase: 'close', overloadDowngraded: true },
    };
    expect(evaluateLessonContractGate({ lessonPhase: { overloadDowngraded: true } }).enforced).toBe(false);
    process.env.LESSON_CONTRACT_ENFORCE = '0';
    expect(evaluateLessonContractGate(overloaded).enforced).toBe(false);
  });
});

describe('evaluateOverloadRelaxedContract（过载最低门槛，2026-12-16 复核）', () => {
  const contract = { minIndependentEvidence: 2, minTurns: 3 };

  it('effectiveRequiredIndependent = min(requiredIndependent ?? contract.minIndependentEvidence, 1)，下限 0', () => {
    expect(evaluateOverloadRelaxedContract({ contract, evaluation: { independentCount: 1, requiredIndependent: 2 }, teachingTurns: 3 }))
      .toEqual({ met: true, effectiveRequiredIndependent: 1 });
    expect(evaluateOverloadRelaxedContract({ contract, evaluation: { independentCount: 1, requiredIndependent: 3 }, teachingTurns: 3 }).effectiveRequiredIndependent).toBe(1);
    expect(evaluateOverloadRelaxedContract({ contract, evaluation: { independentCount: 1 }, teachingTurns: 3 }).effectiveRequiredIndependent).toBe(1);
    expect(evaluateOverloadRelaxedContract({ contract, evaluation: { independentCount: 0, requiredIndependent: 0 }, teachingTurns: 3 }))
      .toEqual({ met: true, effectiveRequiredIndependent: 0 });
    expect(evaluateOverloadRelaxedContract({ contract, evaluation: { independentCount: 0, requiredIndependent: -2 }, teachingTurns: 3 }).effectiveRequiredIndependent).toBe(0);
  });

  it('1 个独立证据 + 足够回合 → met；0 证据或回合不足 → false', () => {
    expect(evaluateOverloadRelaxedContract({ contract, evaluation: { independentCount: 1, requiredIndependent: 2 }, teachingTurns: 3 }).met).toBe(true);
    expect(evaluateOverloadRelaxedContract({ contract, evaluation: { independentCount: 0, requiredIndependent: 2 }, teachingTurns: 9 }).met).toBe(false);
    expect(evaluateOverloadRelaxedContract({ contract, evaluation: { independentCount: 1, requiredIndependent: 2 }, teachingTurns: 2 }).met).toBe(false);
  });

  it('忽略 missingKcs 与 exit ticket 字段：只认独立证据数 + 回合（课堂过载不要求覆盖所有 KC）', () => {
    const evaluation = {
      independentCount: 1, requiredIndependent: 2, met: false,
      missingKcs: ['识别柠檬酸循环场所'], coveredKcs: ['识别糖酵解场所'],
      exitTicket: { asked: true, passed: false, attempts: 1 },
    };
    expect(evaluateOverloadRelaxedContract({ contract, evaluation, teachingTurns: 6 }).met).toBe(true);
    const noEvidence = { ...evaluation, independentCount: 0 };
    expect(evaluateOverloadRelaxedContract({ contract, evaluation: noEvidence, teachingTurns: 6 }).met).toBe(false);
  });
});

describe('课末独立终检（exit ticket）', () => {
  const contract = buildLessonContract(context());
  const ticket = (overrides: Partial<ExitTicket> = {}): ExitTicket => ({
    id: 'et-1',
    question: '新公司要求入职即起算两年竞业，这条哪里不合规？',
    type: 'single_choice',
    options: [
      { id: 'A', text: '起算点写成入职之日' },
      { id: 'B', text: '两年期限本身超限' },
    ],
    correctOptionIds: ['A'],
    conceptName: '识别工具返回',
    askedAt: '2026-11-19T00:00:00.000Z',
    status: 'passed',
    attempts: 1,
    judgedBy: 'code',
    passed: true,
    answeredAt: '2026-11-19T00:01:00.000Z',
    ...overrides,
  });

  it('通过的终检题计入独立证据（kind=exit-ticket）', () => {
    const evidence = collectLessonEvidence({
      contract,
      checkpointHistory: [],
      exitTickets: [ticket()],
      teachingTurns: 5,
    });
    const row = evidence.find((item) => item.kind === 'exit-ticket');
    expect(row?.kcName).toBe('识别工具返回');
    expect(row?.independent).toBe(true);
    const evaluation = evaluateLessonContract({ contract, evidence, teachingTurns: 5 });
    expect(evaluation.coveredKcs).toContain('识别工具返回');
  });

  it('未通过/待作答的终检题不进证据', () => {
    const evidence = collectLessonEvidence({
      contract,
      exitTickets: [ticket({ status: 'failed', passed: false })],
      teachingTurns: 5,
    });
    expect(evidence.some((item) => item.kind === 'exit-ticket')).toBe(false);
  });

  it('终检一旦发出，未通过/待作答时报告 met=false；通过后才 met=true', () => {
    const evidence = collectLessonEvidence({
      contract,
      checkpointHistory: [
        { conceptName: '识别工具返回', passed: true, judgedBy: 'code', attempts: 1 },
        { conceptName: '解释 ReAct 往返', passed: true, judgedBy: 'code', attempts: 1 },
      ],
      exitTickets: [ticket()],
      teachingTurns: 5,
    });
    const evaluation = evaluateLessonContract({ contract, evidence, teachingTurns: 5 });
    expect(evaluation.met).toBe(true);

    const pending = buildLessonReport({
      contract,
      evaluation,
      evidence,
      branchState: normalizeBranchState(null),
      teachingTurns: 5,
      exitTicket: ticket({ status: 'pending', passed: undefined, judgedBy: undefined }),
    });
    expect(pending.met).toBe(false);
    expect(pending.reasons.join(' ')).toContain('课末终检待作答');
    expect(pending.exitTicket).toMatchObject({ asked: true, passed: false, conceptName: '识别工具返回' });

    const passed = buildLessonReport({
      contract,
      evaluation,
      evidence,
      branchState: normalizeBranchState(null),
      teachingTurns: 5,
      exitTicket: ticket(),
    });
    expect(passed.met).toBe(true);
    expect(passed.exitTicket).toMatchObject({ asked: true, passed: true, judgedBy: 'code' });

    // 失败终检的 detail 可能带答案键，report.reasons 会直接回给客户端 → 不能泄题
    const failed = buildLessonReport({
      contract,
      evaluation,
      evidence,
      branchState: normalizeBranchState(null),
      teachingTurns: 5,
      exitTicket: ticket({ status: 'failed', passed: false, detail: '选项集合不一致（正确 A，作答 空）' }),
    });
    expect(failed.met).toBe(false);
    expect(failed.reasons.join(' ')).toContain('课末终检未通过：识别工具返回');
    expect(failed.reasons.join(' ')).not.toContain('正确 A');
  });

  it('选择题作答解析：选项字母 / 选项原文都认，多选取全部命中', () => {
    expect(parseExitTicketSubmission({ type: 'single_choice', options: ticket().options }, 'B')).toEqual({ selectedOptionIds: ['B'] });
    expect(parseExitTicketSubmission({ type: 'single_choice', options: ticket().options }, '我选起算点写成入职之日')).toEqual({ selectedOptionIds: ['A'] });
    expect(parseExitTicketSubmission({ type: 'short_answer' }, '起算点应从解除或终止劳动合同之日起算')).toEqual({
      answerText: '起算点应从解除或终止劳动合同之日起算',
    });
  });

  /**
   * 2026-12-07 真人测试（校内学业 场景二终检）：学员答「C，第 3 题…写成 y=a(x-1)(x-2)+2
   * 等于假装有两个根」，被解析成 A/C——公式里的变量 `a` 命中了选项 A。正确作答被判答错，
   * 契约 met 卡住，老师还得说「你选的是 C…不是把 C 和 A 一起报」。公式里的字母不是选项。
   */
  it('公式里的变量字母不算选项（y=a(x-1)(x-2)+2 里的 a 不是选 A）', () => {
    const options = [
      { id: 'A', text: '第 1 题' },
      { id: 'B', text: '第 2 题' },
      { id: 'C', text: '第 3 题' },
      { id: 'D', text: '第 4 题' },
    ];
    expect(parseExitTicketSubmission(
      { type: 'single_choice', options },
      'C，第 3 题。(1,2)、(2,3) 都不在 x 轴上，不是根，写成 y=a(x-1)(x-2)+2 等于假装有两个根，这个式子是错的；另外三题用一般式只是绕，不算错。',
    )).toEqual({ selectedOptionIds: ['C'] });
  });

  it('公式紧跟等号/运算符时同样不算选项（=b、+c、a=）', () => {
    const options = [{ id: 'A', text: '甲' }, { id: 'B', text: '乙' }, { id: 'C', text: '丙' }];
    expect(parseExitTicketSubmission(
      { type: 'single_choice', options },
      '选 B。因为 y=ax^2+bx+c 里，a、b、c 都还没定。',
    )).toEqual({ selectedOptionIds: ['B'] });
  });
});

describe('T7-02：kcId 与概念名冲突不串台', () => {
  const contract = buildLessonContract(context());

  it('名字精确命中另一 KC 时以名字为准，不被抄错的 kcId 带走', () => {
    // 模型把 kc-1（识别工具返回）的 kcId 抄到「解释 ReAct 往返」上：证据必须记到名字对应的 kc-2。
    expect(matchKc(contract, '解释 ReAct 往返', 'kc-1')?.name).toBe('解释 ReAct 往返');
  });

  it('名字没有精确命中其他 KC 时仍信任合法 kcId（允许同一 KC 的合理改名/缩写）', () => {
    expect(matchKc(contract, 'ReAct 往返机制解释', 'kc-2')?.name).toBe('解释 ReAct 往返');
  });

  it('伪造 kcId 不命中任何 KC，按名字回退', () => {
    expect(matchKc(contract, '识别工具返回', 'kc-9')?.name).toBe('识别工具返回');
    expect(matchKc(contract, '完全没见过的概念', 'kc-9')).toBeNull();
  });
});

describe('认知对话双轨采证（dialogue-semantic）', () => {
  it('实质性对话建构证据与题卡裁决同等计入独立证据并满足契约，空/过短证据被忽略', () => {
    const contract = buildLessonContract({
      taskKcs: [
        { kcId: 'kc-1', name: '基本归因错误与情境因素' },
        { kcId: 'kc-2', name: '观察与推测分离' },
      ],
    } as unknown as TeachingScenarioContext);
    const evidence = collectLessonEvidence({
      contract,
      teachingTurns: 4,
      dialogueEvidence: [
        {
          kcId: 'kc-1',
          kcName: '基本归因错误与情境因素',
          evidence: '学生举了自己误解同事没回消息的例子，指出自己忽略了对方当天在开会的情境因素',
          turn: 3,
          depthChecked: true,
        },
        {
          kcId: 'kc-2',
          kcName: '观察与推测分离',
          evidence: '学生把“他敷衍我”拆成了“他低头看了三次手机”和“我猜他不在乎”两层',
          turn: 4,
        },
        {
          kcId: 'kc-2',
          kcName: '观察与推测分离',
          evidence: '懂了', // 过短，不应计入
          turn: 2,
        },
      ],
    });
    expect(evidence).toHaveLength(2);
    expect(evidence.every((item) => item.source === 'dialogue-semantic' && item.independent && item.kind === 'dialogue')).toBe(true);
    const evalResult = evaluateLessonContract({ contract, evidence, teachingTurns: 4 });
    expect(evalResult.met).toBe(true);
    expect(evalResult.independentCount).toBe(2);
    expect(evalResult.depthCheckMet).toBe(true);
  });

  it('R22 深度闸：对话课全是正面 pass 但没有边界/反例 evidence → 不 met 并给明确原因', () => {
    const contract = buildLessonContract({
      taskKcs: [
        { kcId: 'kc-1', name: '基本归因错误与情境因素' },
        { kcId: 'kc-2', name: '观察与推测分离' },
      ],
    } as unknown as TeachingScenarioContext);
    const evidence = collectLessonEvidence({
      contract,
      teachingTurns: 4,
      dialogueEvidence: [
        { kcId: 'kc-1', kcName: '基本归因错误与情境因素', evidence: '学生说出了归因要看情境，并举了同事开会的例子', turn: 3 },
        { kcId: 'kc-2', kcName: '观察与推测分离', evidence: '学生把“他敷衍我”拆成观察到的事实和猜测两层', turn: 4 },
      ],
    });
    const evalResult = evaluateLessonContract({ contract, evidence, teachingTurns: 4 });
    expect(evalResult.independentCount).toBe(2);
    expect(evalResult.depthCheckMet).toBe(false);
    expect(evalResult.met).toBe(false);
    expect(evalResult.reasons.join(' ')).toContain('边界/反例辨析');
    // 给任意一条对话证据补上边界辨析（学生自己的回答）即过闸。
    const withBoundary = evidence.map((item, i) => (i === 0 ? { ...item, depthChecked: true } : item));
    const pass = evaluateLessonContract({ contract, evidence: withBoundary, teachingTurns: 4 });
    expect(pass.depthCheckMet).toBe(true);
    expect(pass.met).toBe(true);
  });

  it('2026-12-24：dialogue 证据不再硬编码独立首答——有提示/已给答案/同 KC 多轮均降权（independent:false），attempts 如实回填', () => {
    const contract = buildLessonContract({
      taskKcs: [
        { kcId: 'kc-1', name: '基本归因错误与情境因素' },
        { kcId: 'kc-2', name: '观察与推测分离' },
      ],
    } as unknown as TeachingScenarioContext);
    const evidence = collectLessonEvidence({
      contract,
      teachingTurns: 4,
      dialogueEvidence: [
        { kcId: 'kc-1', kcName: '基本归因错误与情境因素', evidence: '老师给过线索后学生说出要看情境因素', turn: 3, hinted: true },
        { kcId: 'kc-2', kcName: '观察与推测分离', evidence: '老师给出答案后学生复述了观察与推测要分开', turn: 4, answerRevealed: true, attemptsForKc: 2 },
      ],
    });
    expect(evidence).toHaveLength(2);
    expect(evidence[0]).toMatchObject({ independent: false, firstAttempt: true, attempts: 1, hinted: true });
    expect(evidence[1]).toMatchObject({ independent: false, firstAttempt: false, attempts: 2, answerRevealed: true });
    expect(evidence.some((item) => item.firstAttempt && item.independent)).toBe(false);
  });

  it('2026-12-24：无提示且首轮（或旧数据无 independence 字段）按独立首答兼容', () => {
    const contract = buildLessonContract({ taskKcs: [{ kcId: 'kc-1', name: '基本归因错误与情境因素' }] } as unknown as TeachingScenarioContext);
    const evidence = collectLessonEvidence({
      contract,
      teachingTurns: 3,
      dialogueEvidence: [
        { kcId: 'kc-1', kcName: '基本归因错误与情境因素', evidence: '学生自己举例说明归因要看情境因素', turn: 3, depthChecked: true },
      ],
    });
    expect(evidence[0]).toMatchObject({ independent: true, firstAttempt: true, attempts: 1 });
    expect(evidence[0]).not.toHaveProperty('hinted');
    // 多轮重复 pass（同 KC 第二次）不算首答独立证据
    const second = collectLessonEvidence({
      contract,
      teachingTurns: 5,
      dialogueEvidence: [
        { kcId: 'kc-1', kcName: '基本归因错误与情境因素', evidence: '学生自己举例说明归因要看情境因素', turn: 3 },
        { kcId: 'kc-1', kcName: '基本归因错误与情境因素', evidence: '学生再次说明归因要看情境因素', turn: 5, attemptsForKc: 2 },
      ],
    });
    expect(second[1]).toMatchObject({ independent: false, firstAttempt: false, attempts: 2 });
  });
});
