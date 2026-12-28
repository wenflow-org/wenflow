/**
 * 课堂阶段协议（2026-11-26）：课的结构由代码定。
 *
 * 要钉住的行为（每条都对应实录里的一个失败形态）：
 *  1) 出题只发生在整合 / 迁移 / 审错三个阶段，每阶段至多 1 道——建构阶段无论学生答得多好都不出题；
 *  2) 分段建构：一段至少等学生回一次；教师声明「本段讲完」或讲满 3 轮才推进；
 *  3) 检查阶段：通过 → 下一阶段；没过且不能再答 → 不无限追打，进入下一阶段；
 *  4) 学生质疑题目成立（作废）→ 记为正向证据并推进，不算失败；
 *  5) 收束：学生给出总结后才允许进入课末终检；课有回合上限，不会永远收不了尾；
 *  6) 存量课堂（协议上线前已上过若干轮）不半路换课型。
 */
import {
  completionHoldReason,
  gapKcsFromEvaluation,
  isLessonPhase,
  lessonPhaseSummary,
  normalizeLessonPhaseState,
  resolveLessonPhaseTurn,
  segmentsFromBoard,
  segmentsFromKcs,
  settleLessonPhase,
  type LessonPhaseState,
  type LessonPhaseTurnContext,
} from '../lesson-phase';
import { buildLessonContract, isKcMentioned, kcMentionTokens, type LessonEvidence } from '../lesson-contract';
import type { TeachingScenarioContext } from '../TeachingContextBuilder';

const SEGMENTS = [
  { index: 1, title: '糖酵解（第一阶段）', rows: [0] },
  { index: 2, title: '柠檬酸循环（第二阶段）', rows: [1] },
  { index: 3, title: '氧化磷酸化（第三阶段）', rows: [2] },
];

function baseContext(overrides: Partial<LessonPhaseTurnContext> = {}): LessonPhaseTurnContext {
  return {
    teachingTurns: 0,
    isResume: false,
    isSubmission: false,
    verdictPassed: null,
    pendingCheckpoint: false,
    endIntent: false,
    learnerSkipRequested: false,
    studentMessage: 'CO₂ 我记得是第三阶段产生的？',
    contract: null,
    evidence: [],
    segments: SEGMENTS,
    exploratory: false,
    taughtText: '',
    acceptanceCriteria: '能把 CO₂、水、[H] 各自说清由哪个场所产生',
    ...overrides,
  };
}

/** 走完一个教师回合的记账（下一回合开始时由 resolveLessonPhaseTurn 推进阶段） */
function settle(view: { state: LessonPhaseState }, outcome: Partial<Parameters<typeof settleLessonPhase>[1]> = {}) {
  return settleLessonPhase(view.state, {
    segmentDone: false,
    checkpointEmitted: false,
    isSubmission: false,
    verdictPassed: null,
    checkpointVoided: false,
    ...outcome,
  });
}

describe('lesson-phase：全课生命周期（full 六阶段）', () => {
  it('点名 → 分段建构 → 整合 → 迁移 → 审错 → 收束，出题只落在三个检查阶段', () => {
    const seen: string[] = [];
    let state: LessonPhaseState | null = null;
    // 第 1 轮：点名部件（不出题，板书只有骨架）
    let view = resolveLessonPhaseTurn(state, baseContext())!;
    expect(view.state.phase).toBe('orient');
    expect(view.emitCheckpoint).toBe(false);
    expect(view.revealLevel).toBe(0);
    seen.push(view.state.phase);
    state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });

    // 建构 3 段：每段教师声明讲完才推进，露出 1 → 2 → 3
    for (let segment = 1; segment <= 3; segment += 1) {
      view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
      expect(view.state.phase).toBe('build');
      expect(view.state.segment).toBe(segment);
      expect(view.emitCheckpoint).toBe(false);
      expect(view.revealLevel).toBe(segment);
      seen.push(`build${segment}`);
      state = settleLessonPhase(view.state, { segmentDone: true, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    }

    // 三个检查阶段：各出 1 道；学生答对后推进
    for (const phase of ['integrate', 'transfer', 'audit'] as const) {
      view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
      expect(view.state.phase).toBe(phase);
      expect(view.emitCheckpoint).toBe(true);
      expect(view.checkKind).toBe(phase);
      expect(view.revealLevel).toBe(3);
      seen.push(phase);
      state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: true, isSubmission: false, verdictPassed: null, checkpointVoided: false });
      // 学生提交：裁决答对 → 反馈轮不出题 → 下一轮推进
      view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns, isSubmission: true, verdictPassed: true }))!;
      expect(view.state.phase).toBe(phase);
      expect(view.emitCheckpoint).toBe(false);
      state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: false, isSubmission: true, verdictPassed: true, checkpointVoided: false });
    }

    // 收束：不再按消息长度猜总结；走满 CLOSE_TURN_CAP=3 个 close 回合才 completionDue
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('close');
    seen.push('close');
    expect(view.emitCheckpoint).toBe(false);
    expect(view.completionDue).toBe(false);
    state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    view = resolveLessonPhaseTurn(state, baseContext({
      teachingTurns: state.totalTurns,
      studentMessage: '这节课的主线是：三个阶段各有场所，CO₂ 在第二阶段产生，[H] 前两阶段产生第三阶段消耗。',
    }))!;
    expect(view.completionDue).toBe(false); // 长度不是总结信号：第一轮 close 不完成
    state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns, studentMessage: '我再想一下。' }))!;
    expect(view.completionDue).toBe(false); // 第二轮 close 仍不完成
    state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns, studentMessage: '嗯。' }))!;
    expect(view.completionDue).toBe(true); // 第三轮 close：机械上限到
    expect(seen.join('>')).toBe('orient>build1>build2>build3>integrate>transfer>audit>close');
  });

  it('建构阶段学生持续追问：本段最多讲 3 轮就推进，不会卡死', () => {
    let state: LessonPhaseState | null = null;
    let view = resolveLessonPhaseTurn(state, baseContext())!;
    state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    for (let turn = 1; turn <= 3; turn += 1) {
      view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
      expect(view.state.phase).toBe('build');
      expect(view.state.segment).toBe(1);
      state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    }
    // 第 4 个回合起进入第 2 段
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('build');
    expect(view.state.segment).toBe(2);
  });

  it('提交轮（反馈轮）仍留在本阶段：通过与否都先反馈、下一回合再推进', () => {
    let state: LessonPhaseState | null = null;
    let view = resolveLessonPhaseTurn(null, baseContext())!;
    state = settle(view, { segmentDone: true });
    for (let segment = 0; segment < 3; segment += 1) {
      view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
      state = settle(view, { segmentDone: true });
    }
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('integrate');
    state = settle(view, { checkpointEmitted: true, targetKc: view.targetKc });
    // 学生提交：这一轮是反馈轮，阶段不变
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns, isSubmission: true, verdictPassed: true }))!;
    expect(view.state.phase).toBe('integrate');
    state = settle(view, { isSubmission: true, verdictPassed: true });
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('transfer');
  });

  it('建构指令点名本段、要求讲完就停；还没讲到的核心知识点只在最后一段点名', () => {
    const contract = buildLessonContract({
      taskKcs: [{ kcId: 'kc-1', name: '识别柠檬酸循环场所' }, { kcId: 'kc-2', name: '由产物反推场所' }],
    } as unknown as TeachingScenarioContext);
    const started = settleLessonPhase(
      resolveLessonPhaseTurn(null, baseContext({ contract }))!.state,
      { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false },
    );
    const view = resolveLessonPhaseTurn(started, baseContext({
      contract,
      teachingTurns: 1,
      taughtText: '这三个阶段分别叫糖酵解、柠檬酸循环、氧化磷酸化。',
    }))!;
    expect(view.state.phase).toBe('build');
    expect(view.state.segment).toBe(1);
    expect(view.emitCheckpoint).toBe(false);
    // 「柠檬酸循环」已提到；「产物」还没提到
    expect(view.untaughtKcs).toEqual(['由产物反推场所']);
    // 第一段不点名：把全部知识点列成「本段必须带到」会把整课挤进一段
    expect(view.directive).not.toContain('由产物反推场所');

    const lastSegment = resolveLessonPhaseTurn(
      { ...view.state, segment: view.state.segments.length },
      baseContext({
        contract,
        teachingTurns: 1,
        taughtText: '这三个阶段分别叫糖酵解、柠檬酸循环、氧化磷酸化。',
      }),
    )!;
    // 最后一段的状态：段号到末尾，剩余未讲 KC 仍被跟踪（讲稿措辞不锁）
    expect(lastSegment.state.segment).toBe(lastSegment.state.segments.length);
    expect(lastSegment.untaughtKcs).toEqual(['由产物反推场所']);
    expect(lastSegment.emitCheckpoint).toBe(false);
  });

  it('检查阶段的题目考点 = 尚无独立证据的核心知识点，三个阶段轮转', () => {
    const contract = buildLessonContract({
      taskKcs: [
        { kcId: 'a', name: '识别糖酵解场所' },
        { kcId: 'b', name: '识别柠檬酸循环场所' },
        { kcId: 'c', name: '由产物反推场所' },
      ],
    } as unknown as TeachingScenarioContext);
    const segments = segmentsFromKcs(contract.coreKcs.map((kc) => kc.name), '细胞呼吸');
    let state: LessonPhaseState | null = null;
    const targets: Array<string | null> = [];
    const evidence: LessonEvidence[] = [];
    for (let turn = 0; turn < 40 && targets.length < 3; turn += 1) {
      const view = resolveLessonPhaseTurn(state, baseContext({ contract, segments, evidence, teachingTurns: state?.totalTurns ?? 0 }))!;
      const passing = view.state.phase === 'close' ? { segmentDone: false } : { segmentDone: true };
      state = settleLessonPhase(view.state, {
        ...passing,
        checkpointEmitted: view.emitCheckpoint,
        targetKc: view.targetKc,
        isSubmission: false,
        verdictPassed: null,
        checkpointVoided: false,
      });
      if (view.emitCheckpoint) {
        targets.push(view.targetKc);
        // 学生答对：这条证据落账，下一道检查换一个知识点
        const kc = contract.coreKcs.find((item) => item.name === view.targetKc)!;
        evidence.push({ evidenceId: `e:${kc.kcId}`, kcId: kc.kcId, kcName: kc.name, kind: 'checkpoint', source: 'code', firstAttempt: true, attempts: 1, independent: true, correct: true, at: '', turn: 1 });
        const passedView = resolveLessonPhaseTurn(state, baseContext({
          contract, segments, evidence, teachingTurns: state.totalTurns, isSubmission: true, verdictPassed: true,
        }))!;
        state = settleLessonPhase(passedView.state, { segmentDone: false, checkpointEmitted: false, isSubmission: true, verdictPassed: true, checkpointVoided: false });
      }
    }
    expect(targets).toEqual(['识别糖酵解场所', '识别柠檬酸循环场所', '由产物反推场所']);
  });

  it('上一道没过：下一道换一个知识点考，不追打同一个点；都考过了才回到第一个缺口', () => {
    const contract = buildLessonContract({
      taskKcs: [{ kcId: 'a', name: '识别糖酵解场所' }, { kcId: 'b', name: '识别柠檬酸循环场所' }],
    } as unknown as TeachingScenarioContext);
    const segments = segmentsFromKcs(contract.coreKcs.map((kc) => kc.name), '细胞呼吸');
    const started = normalizeLessonPhaseState({
      version: 1, phase: 'integrate', phaseTurns: 1, totalTurns: 5, segment: 2, segments,
      checksInPhase: 1, segmentDone: false, targetedKcs: ['识别糖酵解场所'],
    })!;
    const transferView = resolveLessonPhaseTurn(started, baseContext({ contract, segments, teachingTurns: 5 }))!;
    expect(transferView.state.phase).toBe('transfer');
    expect(transferView.targetKc).toBe('识别柠檬酸循环场所');
    const bothTried = normalizeLessonPhaseState({ ...started, phase: 'audit', checksInPhase: 0, phaseTurns: 0, targetedKcs: ['识别糖酵解场所', '识别柠檬酸循环场所'] })!;
    expect(resolveLessonPhaseTurn(bothTried, baseContext({ contract, segments, teachingTurns: 6 }))!.targetKc).toBe('识别糖酵解场所');
  });

  it('检查没通过且不能再答：讲透正确答案，下一轮进入下一阶段（不无限追打）', () => {
    let state: LessonPhaseState | null = null;
    // 快进到整合出题轮
    let view = resolveLessonPhaseTurn(state, baseContext())!;
    state = settleLessonPhase(view.state, { segmentDone: true, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    for (let segment = 0; segment < 3; segment += 1) {
      view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
      state = settleLessonPhase(view.state, { segmentDone: true, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    }
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.emitCheckpoint).toBe(true);
    state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: true, isSubmission: false, verdictPassed: null, checkpointVoided: false });

    // 第二次作答仍错（次数用完，卡片收走）
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns, isSubmission: true, verdictPassed: false, pendingCheckpoint: false }))!;
    expect(view.state.phase).toBe('integrate');
    expect(view.emitCheckpoint).toBe(false);
    state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: false, isSubmission: true, verdictPassed: false, checkpointVoided: false });

    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('transfer');
    expect(view.emitCheckpoint).toBe(true);
  });

  it('第一次答错、题还在卡片上：反馈轮不再出新题，停在原检查阶段', () => {
    let state: LessonPhaseState | null = null;
    let view = resolveLessonPhaseTurn(state, baseContext())!;
    state = settleLessonPhase(view.state, { segmentDone: true, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    for (let segment = 0; segment < 3; segment += 1) {
      view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
      state = settleLessonPhase(view.state, { segmentDone: true, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    }
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: true, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns, isSubmission: true, verdictPassed: false, pendingCheckpoint: true }))!;
    expect(view.state.phase).toBe('integrate');
    expect(view.state.phasePassed).toBe(false);
    expect(view.state.checksInPhase).toBe(1);
    expect(view.emitCheckpoint).toBe(false);
  });

  it('学生质疑题目成立（系统作废）：记为正向证据并推进，不算失败', () => {
    let state: LessonPhaseState | null = null;
    let view = resolveLessonPhaseTurn(state, baseContext())!;
    state = settleLessonPhase(view.state, { segmentDone: true, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    for (let segment = 0; segment < 3; segment += 1) {
      view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
      state = settleLessonPhase(view.state, { segmentDone: true, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    }
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: true, isSubmission: false, verdictPassed: null, checkpointVoided: false });

    // 学生说「这题不成立」：有待答题 → 指令要求走五步；模型判定作废
    view = resolveLessonPhaseTurn(state, baseContext({
      teachingTurns: state.totalTurns,
      pendingCheckpoint: true,
      studentMessage: '这题不成立吧？有 CO₂ 就说明第二阶段发生了，第二阶段必产 [H]。',
    }))!;
    expect(view.emitCheckpoint).toBe(false);
    state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: true });
    expect(state.challengesUpheld).toBe(1);
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('transfer');
  });

  it('学生明确要求「直接考」：尊重节奏请求，跳到检查阶段', () => {
    const started = settleLessonPhase(
      resolveLessonPhaseTurn(null, baseContext())!.state,
      { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false },
    );
    const view = resolveLessonPhaseTurn(started, baseContext({ teachingTurns: 1, learnerSkipRequested: true }))!;
    expect(view.state.phase).toBe('integrate');
    expect(view.emitCheckpoint).toBe(true);
    expect(view.revealLevel).toBe(3);
  });

  it('回合上限：上到 30 轮还没走完也强制收束，课不会永远收不了尾', () => {
    const state = normalizeLessonPhaseState({
      version: 1, phase: 'build', phaseTurns: 0, totalTurns: 30, segment: 1, segments: SEGMENTS, checksInPhase: 0, segmentDone: false,
    });
    const view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: 30 }))!;
    expect(view.state.phase).toBe('close');
  });

  it('学生说「今天就到这」：进入收束', () => {
    const started = settleLessonPhase(
      resolveLessonPhaseTurn(null, baseContext())!.state,
      { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false },
    );
    const view = resolveLessonPhaseTurn(started, baseContext({ teachingTurns: 1, endIntent: true }))!;
    expect(view.state.phase).toBe('close');
  });

  it('收束阶段学生一直只回短句：等 3 轮后照常进入终检', () => {
    const state = normalizeLessonPhaseState({
      version: 1, phase: 'close', phaseTurns: 3, totalTurns: 12, segment: 3, segments: SEGMENTS, checksInPhase: 0, segmentDone: false,
    });
    const view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: 12, studentMessage: '嗯' }))!;
    expect(view.completionDue).toBe(true);
  });

});

describe('lesson-phase：单段小课（compact）与存量课堂', () => {
  it('只有一个核心知识点：点名 → 建构 → 迁移 → 收束（跳过整合与审错）', () => {
    const segments = [{ index: 1, title: '识别糖酵解场所' }];
    let view = resolveLessonPhaseTurn(null, baseContext({ segments }))!;
    expect(view.state.profile).toBe('compact');
    let state = settleLessonPhase(view.state, { segmentDone: true, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    view = resolveLessonPhaseTurn(state, baseContext({ segments, teachingTurns: 1 }))!;
    expect(view.state.phase).toBe('build');
    state = settleLessonPhase(view.state, { segmentDone: true, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    view = resolveLessonPhaseTurn(state, baseContext({ segments, teachingTurns: 2 }))!;
    expect(view.state.phase).toBe('transfer');
    expect(view.emitCheckpoint).toBe(true);
    state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: true, isSubmission: false, verdictPassed: null, checkpointVoided: false });
    view = resolveLessonPhaseTurn(state, baseContext({ segments, teachingTurns: 3, isSubmission: true, verdictPassed: true }))!;
    state = settleLessonPhase(view.state, { segmentDone: false, checkpointEmitted: false, isSubmission: true, verdictPassed: true, checkpointVoided: false });
    view = resolveLessonPhaseTurn(state, baseContext({ segments, teachingTurns: 4 }))!;
    expect(view.state.phase).toBe('close');
  });

  it('存量课堂（协议上线前已上过若干轮、没有阶段状态）：返回 null，沿用旧节奏', () => {
    expect(resolveLessonPhaseTurn(null, baseContext({ teachingTurns: 5 }))).toBeNull();
  });

  it('断线续讲（无学生新输入）不推进阶段、不出题', () => {
    const started = settleLessonPhase(
      resolveLessonPhaseTurn(null, baseContext())!.state,
      { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false },
    );
    const view = resolveLessonPhaseTurn(started, baseContext({ teachingTurns: 1, isResume: true }))!;
    expect(view.state.phase).toBe('orient');
    expect(view.emitCheckpoint).toBe(false);
  });
});

describe('lesson-phase：教学段派生与状态归一', () => {
  it('板书带 rowSegments：按段分组，段名点出本段的所有行', () => {
    const segments = segmentsFromBoard({
      rowLabels: ['第一阶段 糖酵解', '第二阶段 柠檬酸循环', '第三阶段 氧化磷酸化', '总反应', '能量账'],
      rowSegments: [1, 2, 3, 3, 3],
    });
    expect(segments).toEqual([
      { index: 1, title: '第一阶段 糖酵解', rows: [0] },
      { index: 2, title: '第二阶段 柠檬酸循环', rows: [1] },
      { index: 3, title: '第三阶段 氧化磷酸化、总反应、能量账', rows: [2, 3, 4] },
    ]);
    expect(segmentsFromBoard({ rowLabels: ['a', 'b'] })).toEqual([]);
  });

  it('板书没有分段：按核心知识点一段一个；再没有就一段任务标题', () => {
    expect(segmentsFromKcs(['区分三种问法', '把引文归到问题上'], 'x')).toEqual([
      { index: 1, title: '区分三种问法' },
      { index: 2, title: '把引文归到问题上' },
    ]);
    expect(segmentsFromKcs([], '西方哲学史入门')).toEqual([{ index: 1, title: '西方哲学史入门' }]);
  });

  it('normalizeLessonPhaseState：非法/缺段的载荷返回 null；合法载荷可往返', () => {
    expect(normalizeLessonPhaseState(null)).toBeNull();
    expect(normalizeLessonPhaseState({ phase: 'nope' })).toBeNull();
    expect(normalizeLessonPhaseState({ phase: 'build' })).toBeNull();
    expect(isLessonPhase('build')).toBe(true);
    expect(isLessonPhase('teaching')).toBe(false);
    const state = normalizeLessonPhaseState({
      version: 1, phase: 'integrate', phaseTurns: 0, totalTurns: 5, segment: 3, segments: SEGMENTS,
      checksInPhase: 0, segmentDone: false, challengesUpheld: 2,
    })!;
    expect(state.phase).toBe('integrate');
    expect(state.challengesUpheld).toBe(2);
    expect(state.targetedKcs).toEqual([]);
    // 派生缺口随状态往返：刷新后「待验证 N 个」靠它还原，空白项要清掉
    const withGaps = normalizeLessonPhaseState({
      version: 1, phase: 'integrate', phaseTurns: 0, totalTurns: 5, segment: 3, segments: SEGMENTS,
      checksInPhase: 0, segmentDone: false, challengesUpheld: 0,
      gapKcs: [' 甲 ', '', '乙'],
    })!;
    expect(withGaps.gapKcs).toEqual(['甲', '乙']);
    const summary = lessonPhaseSummary(resolveLessonPhaseTurn(state, baseContext({ teachingTurns: 5 })))!;
    expect(summary!.phase).toBe('integrate');
    expect(summary!.emitCheckpoint).toBe(true);
  });
});

describe('缺口重算：判分后的证据决定「待自测」', () => {
  const contract = { coreKcs: [{ name: '甲' }, { name: '乙' }, { name: '丙' }] };

  it('判分前 3 个缺口；判分后答对的点立刻移出，不再挂着', () => {
    expect(gapKcsFromEvaluation(contract, null)).toEqual(['甲', '乙', '丙']);
    expect(gapKcsFromEvaluation(contract, { independentKcs: ['甲', ' 乙 '] })).toEqual(['丙']);
  });

  it('没有契约时不臆造缺口', () => {
    expect(gapKcsFromEvaluation(null, { independentKcs: ['甲'] })).toEqual([]);
    expect(gapKcsFromEvaluation(undefined, null)).toEqual([]);
  });
});

describe('lesson-phase 推进原因留痕（只记录，不改推进决策）', () => {
  const plain = { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false };

  it('点名一轮进入建构记 orient_done；模型自己说讲完记 segment_done；没说讲完却讲满 3 轮记 segment_cap', () => {
    let state: LessonPhaseState | null = null;
    let view = resolveLessonPhaseTurn(state, baseContext())!;
    expect(view.state.lastAdvance).toBeNull();
    state = settleLessonPhase(view.state, plain);

    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.state.lastAdvance).toMatchObject({ from: 'orient', to: 'build', reason: 'orient_done' });
    // 第 1 段：模型声明讲完 → 第 2 段
    state = settleLessonPhase(view.state, { ...plain, segmentDone: true });
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.state).toMatchObject({ phase: 'build', segment: 2 });
    expect(view.state.lastAdvance).toMatchObject({ from: 'build', fromSegment: 1, to: 'build', toSegment: 2, reason: 'segment_done' });

    // 第 2 段：学生持续追问、模型一直没说讲完 → 讲满 3 轮被推到第 3 段
    for (let turn = 0; turn < 3; turn += 1) {
      state = settleLessonPhase(view.state, plain);
      view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    }
    expect(view.state).toMatchObject({ phase: 'build', segment: 3 });
    expect(view.state.lastAdvance).toMatchObject({ from: 'build', fromSegment: 2, to: 'build', toSegment: 3, reason: 'segment_cap' });
    expect(view.state.advanceCounts).toEqual({ orient_done: 1, segment_done: 1, segment_cap: 1 });
    // 时间线：第几回合、从哪推到哪、因为什么——复盘一整节课看这个
    expect(view.state.advances.map((item) => `${item.from}${item.fromSegment}>${item.to}${item.toSegment}:${item.reason}@${item.totalTurns}`))
      .toEqual(['orient1>build1:orient_done@1', 'build1>build2:segment_done@2', 'build2>build3:segment_cap@5']);
  });

  it('学生要求直接练/考 → learner_skip；学生要下课 → end_intent；外部强制收口 → forced_close', () => {
    const inBuild = normalizeLessonPhaseState({
      version: 1, phase: 'build', phaseTurns: 0, totalTurns: 4, segment: 1, segments: SEGMENTS,
    })!;
    const skipped = resolveLessonPhaseTurn(inBuild, baseContext({ teachingTurns: 4, learnerSkipRequested: true, studentMessage: '别讲了直接考我' }))!;
    expect(skipped.state.lastAdvance).toMatchObject({ to: 'integrate', reason: 'learner_skip' });

    const ending = resolveLessonPhaseTurn(inBuild, baseContext({ teachingTurns: 4, endIntent: true }))!;
    expect(ending.state.lastAdvance).toMatchObject({ from: 'build', to: 'close', reason: 'end_intent' });

    const forced = resolveLessonPhaseTurn(inBuild, baseContext({ teachingTurns: 4, forcedClose: true }))!;
    expect(forced.state.lastAdvance).toMatchObject({ from: 'build', to: 'close', reason: 'forced_close' });
  });

  it('检查通过记 check_passed；整课讲满 30 轮强制收束记 turn_cap', () => {
    const inIntegrate = normalizeLessonPhaseState({
      version: 1, phase: 'integrate', phaseTurns: 1, totalTurns: 8, segment: 3, segments: SEGMENTS, phasePassed: true,
    })!;
    const passed = resolveLessonPhaseTurn(inIntegrate, baseContext({ teachingTurns: 8 }))!;
    expect(passed.state.lastAdvance).toMatchObject({ from: 'integrate', to: 'transfer', reason: 'check_passed' });

    const exhausted = normalizeLessonPhaseState({
      version: 1, phase: 'build', phaseTurns: 0, totalTurns: 30, segment: 2, segments: SEGMENTS,
    })!;
    const capped = resolveLessonPhaseTurn(exhausted, baseContext({ teachingTurns: 30 }))!;
    expect(capped.state.phase).toBe('close');
    expect(capped.state.lastAdvance).toMatchObject({ from: 'build', to: 'close', reason: 'turn_cap', totalTurns: 30 });
  });

  it('没有推进就不记：续讲轮、同一阶段同一分段的回合都不产生原因', () => {
    const inBuild = normalizeLessonPhaseState({
      version: 1, phase: 'build', phaseTurns: 0, totalTurns: 4, segment: 1, segments: SEGMENTS,
    })!;
    const view = resolveLessonPhaseTurn(inBuild, baseContext({ teachingTurns: 4 }))!;
    expect(view.state.phase).toBe('build');
    expect(view.state.lastAdvance).toBeNull();
    expect(view.state.advanceCounts).toEqual({});
    expect(view.state.advances).toEqual([]);
    // 续讲轮即便状态里已记「本段讲完」，也不推进（segmentDone 属于状态，不是回合上下文）
    const segmentDoneState = normalizeLessonPhaseState({
      version: 1, phase: 'build', phaseTurns: 0, totalTurns: 4, segment: 1, segments: SEGMENTS, segmentDone: true,
    })!;
    const resumed = resolveLessonPhaseTurn(segmentDoneState, baseContext({ teachingTurns: 4, isResume: true }))!;
    expect(resumed.state).toMatchObject({ phase: 'build', segment: 1 });
    expect(resumed.state.lastAdvance).toBeNull();
  });

  it('存量状态缺这两项按「没推进过」读回；合法的留痕可往返，脏值丢弃', () => {
    const legacy = normalizeLessonPhaseState({ phase: 'build', segments: SEGMENTS })!;
    expect(legacy.advanceCounts).toEqual({});
    expect(legacy.lastAdvance).toBeNull();
    expect(legacy.advances).toEqual([]);

    const advance = { from: 'build', fromSegment: 1, to: 'build', toSegment: 2, reason: 'segment_cap', totalTurns: 7 } as const;
    const round = normalizeLessonPhaseState({
      phase: 'build', segments: SEGMENTS,
      advanceCounts: { segment_cap: 2, orient_done: 1, not_a_reason: 5, segment_done: 0 },
      lastAdvance: advance,
      advances: [advance, { from: 'build', to: 'nope', reason: 'segment_cap' }, null],
    })!;
    expect(round.advanceCounts).toEqual({ segment_cap: 2, orient_done: 1 });
    expect(round.lastAdvance).toEqual(advance);
    expect(round.advances).toEqual([advance]);

    const dirty = normalizeLessonPhaseState({
      phase: 'build', segments: SEGMENTS,
      lastAdvance: { from: 'build', to: 'nope', reason: 'segment_cap' },
    })!;
    expect(dirty.lastAdvance).toBeNull();
  });
});

describe('知识点点名检查（知识看板证据的点名门）', () => {
  it('从 KC 名里抽出实义片段', () => {
    expect(kcMentionTokens('识别柠檬酸循环场所')).toContain('柠檬酸循环');
    expect(kcMentionTokens('由产物反推场所')).toEqual(['产物']);
    expect(kcMentionTokens('掌握')).toEqual([]);
  });

  it('实录 caseA：两个从未出现的 KC 不算提到；化学式下标归一后可比对', () => {
    const taught = '三个阶段的场所分别是细胞质基质、线粒体基质、线粒体内膜。[H] 和 O₂ 在第三阶段结合生成水。';
    expect(isKcMentioned('识别柠檬酸循环场所', taught)).toBe(false);
    expect(isKcMentioned('识别氧化磷酸化场所', taught)).toBe(false);
    expect(isKcMentioned('追踪[H]与O₂去向', taught)).toBe(true);
    expect(isKcMentioned('识别糖酵解场所', '糖酵解发生在细胞质基质。')).toBe(true);
    // 判不出实义片段时不拦
    expect(isKcMentioned('掌握', '')).toBe(true);
  });
});

describe('lesson-phase 课内硬弹性（full → compact 过载降级）与轻量支架退场（scaffoldFaded）', () => {
  const plain = { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false };

  it('建构阶段触发过载：profile 压缩为 compact、保留在当前建构段并附负荷保护指令，最后一段后直奔 transfer 跳过 integrate', () => {
    let view = resolveLessonPhaseTurn(null, baseContext())!;
    let state = settleLessonPhase(view.state, plain);
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('build');
    expect(view.state.profile).toBe('full');

    // 第 1 段触发过载
    state = settleLessonPhase(view.state, { ...plain, segmentDone: true });
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns, inSessionOverload: true }))!;
    expect(view.state.phase).toBe('build');
    expect(view.state.segment).toBe(2);
    expect(view.state.profile).toBe('compact');
    expect(view.state.overloadDowngraded).toBe(true);

    // 走完第 2、3 段后直接进入 transfer（跳过 integrate）
    state = settleLessonPhase(view.state, { ...plain, segmentDone: true });
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.state).toMatchObject({ phase: 'build', segment: 3 });

    state = settleLessonPhase(view.state, { ...plain, segmentDone: true });
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('transfer');
    expect(lessonPhaseSummary(view)).toMatchObject({
      phase: 'transfer',
      profile: 'compact',
      overloadDowngraded: true,
      scaffoldFaded: false,
    });
  });

  it('integrate / audit 阶段触发过载：立即切到 transfer / close 并记录 overload_downgrade 推进原因', () => {
    const inIntegrate = normalizeLessonPhaseState({
      version: 1, profile: 'full', phase: 'integrate', phaseTurns: 0, totalTurns: 5, segment: 3, segments: SEGMENTS,
    })!;
    const afterIntegrate = resolveLessonPhaseTurn(inIntegrate, baseContext({ teachingTurns: 5, inSessionOverload: true }))!;
    expect(afterIntegrate.state.phase).toBe('transfer');
    expect(afterIntegrate.state.profile).toBe('compact');
    expect(afterIntegrate.state.overloadDowngraded).toBe(true);
    expect(afterIntegrate.state.lastAdvance).toMatchObject({
      from: 'integrate',
      to: 'transfer',
      reason: 'overload_downgrade',
    });

    const inAudit = normalizeLessonPhaseState({
      version: 1, profile: 'full', phase: 'audit', phaseTurns: 0, totalTurns: 8, segment: 3, segments: SEGMENTS,
    })!;
    const afterAudit = resolveLessonPhaseTurn(inAudit, baseContext({ teachingTurns: 8, inSessionOverload: true }))!;
    expect(afterAudit.state.phase).toBe('close');
    expect(afterAudit.state.profile).toBe('compact');
    expect(afterAudit.state.overloadDowngraded).toBe(true);
    expect(afterAudit.state.lastAdvance).toMatchObject({
      from: 'audit',
      to: 'close',
      reason: 'overload_downgrade',
    });
  });

  it('isResume / endIntent / 已是 compact 时不重复触发过载降级', () => {
    const inIntegrate = normalizeLessonPhaseState({
      version: 1, profile: 'full', phase: 'integrate', phaseTurns: 0, totalTurns: 5, segment: 3, segments: SEGMENTS,
    })!;
    const resumed = resolveLessonPhaseTurn(inIntegrate, baseContext({ teachingTurns: 5, isResume: true, inSessionOverload: true }))!;
    expect(resumed.state.phase).toBe('integrate');
    expect(resumed.state.overloadDowngraded).toBe(false);

    const ended = resolveLessonPhaseTurn(inIntegrate, baseContext({ teachingTurns: 5, endIntent: true, inSessionOverload: true }))!;
    expect(ended.state.phase).toBe('close');
    expect(ended.state.overloadDowngraded).toBe(false);
    expect(ended.state.lastAdvance?.reason).toBe('end_intent');

    const alreadyCompact = normalizeLessonPhaseState({
      version: 1, profile: 'compact', phase: 'build', phaseTurns: 0, totalTurns: 2, segment: 1, segments: SEGMENTS,
    })!;
    const compactTurn = resolveLessonPhaseTurn(alreadyCompact, baseContext({ teachingTurns: 2, inSessionOverload: true }))!;
    expect(compactTurn.state.overloadDowngraded).toBe(false);
  });

  it('scaffoldFaded=true 开课直入 transfer 跳过 orient/build；exploratory=true 时不退场；summary 透出 gapKcs 与标记', () => {
    const contract = buildLessonContract({
      taskKcs: [{ kcId: 'kc-1', name: '糖酵解场所' }, { kcId: 'kc-2', name: '柠檬酸循环场所' }],
    } as unknown as TeachingScenarioContext);
    const faded = resolveLessonPhaseTurn(null, baseContext({
      teachingTurns: 0,
      scaffoldFaded: true,
      contract,
    }))!;
    expect(faded.state.phase).toBe('transfer');
    expect(faded.state.scaffoldFaded).toBe(true);
    expect(faded.state.lastAdvance).toMatchObject({
      from: 'orient',
      to: 'transfer',
      reason: 'scaffold_faded',
      totalTurns: 0,
    });
    expect(faded.emitCheckpoint).toBe(true);
    expect(lessonPhaseSummary(faded)).toMatchObject({
      phase: 'transfer',
      scaffoldFaded: true,
      overloadDowngraded: false,
      gapKcs: ['糖酵解场所', '柠檬酸循环场所'],
    });

    const exploratoryView = resolveLessonPhaseTurn(null, baseContext({
      teachingTurns: 0,
      scaffoldFaded: true,
      exploratory: true,
    }))!;
    expect(exploratoryView.state.phase).toBe('orient');
    expect(exploratoryView.state.scaffoldFaded).toBe(false);
  });

  it('scaffoldFaded 直测通过时正常进入 audit；答错时一次性回收支架进 build 微补，补完回 transfer 不死循环', () => {
    // 1) 通过 transfer → 正常进入 audit
    let view = resolveLessonPhaseTurn(null, baseContext({ teachingTurns: 0, scaffoldFaded: true }))!;
    expect(view.state.phase).toBe('transfer');
    let state = settleLessonPhase(view.state, { ...plain, checkpointEmitted: true });
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns, isSubmission: true, verdictPassed: true }))!;
    state = settleLessonPhase(view.state, { ...plain, isSubmission: true, verdictPassed: true });
    view = resolveLessonPhaseTurn(state, baseContext({ teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('audit');
    expect(view.state.profile).toBe('full');
    expect(view.state.scaffoldReclaimed).toBe(false);

    // 2) 未通过 transfer → 触发一次性 scaffold_reclaimed 回到 build 末段（compact），补完回 transfer，再错则直接 close
    let failView = resolveLessonPhaseTurn(null, baseContext({ teachingTurns: 0, scaffoldFaded: true }))!;
    let failState = settleLessonPhase(failView.state, { ...plain, checkpointEmitted: true });
    failView = resolveLessonPhaseTurn(failState, baseContext({ teachingTurns: failState.totalTurns, isSubmission: true, verdictPassed: false }))!;
    failState = settleLessonPhase(failView.state, { ...plain, isSubmission: true, verdictPassed: false });
    failView = resolveLessonPhaseTurn(failState, baseContext({ teachingTurns: failState.totalTurns }))!;
    expect(failView.state.phase).toBe('build');
    expect(failView.state.segment).toBe(SEGMENTS.length);
    expect(failView.state.profile).toBe('compact');
    expect(failView.state.scaffoldFaded).toBe(false);
    expect(failView.state.scaffoldReclaimed).toBe(true);
    expect(failView.state.lastAdvance).toMatchObject({
      from: 'transfer',
      to: 'build',
      reason: 'scaffold_reclaimed',
    });
    expect(lessonPhaseSummary(failView)).toMatchObject({
      phase: 'build',
      scaffoldFaded: false,
      scaffoldReclaimed: true,
    });

    // 补完回到 transfer
    failState = settleLessonPhase(failView.state, { ...plain, segmentDone: true });
    failView = resolveLessonPhaseTurn(failState, baseContext({ teachingTurns: failState.totalTurns }))!;
    expect(failView.state.phase).toBe('transfer');
    expect(failView.emitCheckpoint).toBe(true);

    // 若再次答错：不再二次回收，直接进入 close
    failState = settleLessonPhase(failView.state, { ...plain, checkpointEmitted: true });
    failView = resolveLessonPhaseTurn(failState, baseContext({ teachingTurns: failState.totalTurns, isSubmission: true, verdictPassed: false }))!;
    failState = settleLessonPhase(failView.state, { ...plain, isSubmission: true, verdictPassed: false });
    failView = resolveLessonPhaseTurn(failState, baseContext({ teachingTurns: failState.totalTurns }))!;
    expect(failView.state.phase).toBe('close');
  });

  it('检验阶段模型判定 reclaimExplanationRequest → 一次性支架临时回收', () => {
    const inAudit = normalizeLessonPhaseState({
      version: 1, profile: 'full', phase: 'audit', phaseTurns: 0, totalTurns: 6, segment: 3, segments: SEGMENTS,
    })!;
    const reclaimed = resolveLessonPhaseTurn(inAudit, baseContext({
      teachingTurns: 6,
      learnerReclaimRequested: true,
    }))!;
    expect(reclaimed.state.phase).toBe('build');
    expect(reclaimed.state.segment).toBe(SEGMENTS.length);
    expect(reclaimed.state.profile).toBe('compact');
    expect(reclaimed.state.scaffoldReclaimed).toBe(true);
    expect(reclaimed.state.lastAdvance).toMatchObject({
      from: 'audit',
      to: 'build',
      reason: 'scaffold_reclaimed',
    });

    // isSubmission 或 pendingCheckpoint 或已回收过时不再触发
    const blockedBySubmission = resolveLessonPhaseTurn(inAudit, baseContext({
      teachingTurns: 6,
      isSubmission: true,
      learnerReclaimRequested: true,
    }))!;
    expect(blockedBySubmission.state.phase).toBe('audit');

    const alreadyReclaimed = normalizeLessonPhaseState({
      version: 1, profile: 'compact', phase: 'transfer', phaseTurns: 0, totalTurns: 8, segment: 3, segments: SEGMENTS, scaffoldReclaimed: true,
    })!;
    const secondReclaim = resolveLessonPhaseTurn(alreadyReclaimed, baseContext({
      teachingTurns: 8,
      learnerReclaimRequested: true,
    }))!;
    expect(secondReclaim.state.phase).toBe('transfer');
  });
});

describe('lesson-phase 认知对话模式（dialogue profile）', () => {
  const plain = { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false };

  it('非 exam 课启用 dialogueMode：orient → build → transfer（不出题卡）→ close，且状态可往返归一', () => {
    let view = resolveLessonPhaseTurn(null, baseContext({ dialogueMode: true }))!;
    expect(view.state.profile).toBe('dialogue');
    expect(view.state.phase).toBe('orient');
    expect(view.emitCheckpoint).toBe(false);

    let state = settleLessonPhase(view.state, plain);
    // 走完 3 段 build
    for (let seg = 1; seg <= 3; seg += 1) {
      view = resolveLessonPhaseTurn(state, baseContext({ dialogueMode: true, teachingTurns: state.totalTurns }))!;
      expect(view.state).toMatchObject({ profile: 'dialogue', phase: 'build', segment: seg });
      expect(view.emitCheckpoint).toBe(false);
      state = settleLessonPhase(view.state, { ...plain, segmentDone: true });
    }

    // 进入 transfer：认知对话迁移，不强制弹题卡
    view = resolveLessonPhaseTurn(state, baseContext({ dialogueMode: true, teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('transfer');
    expect(view.emitCheckpoint).toBe(false);
    expect(view.directive).toContain('认知对话·迁移碰撞');

    // 归一化往返保持 dialogue profile
    const normalized = normalizeLessonPhaseState(view.state)!;
    expect(normalized.profile).toBe('dialogue');
    expect(normalized.phase).toBe('transfer');

    // 不再按“长短/像总结”在 transfer 第一轮就收：transfer 需要 phaseTurns>=2
    state = settleLessonPhase(view.state, plain);
    view = resolveLessonPhaseTurn(state, baseContext({
      dialogueMode: true,
      teachingTurns: state.totalTurns,
      studentMessage: '如果换到职场协作场景，我也容易先假设对方态度不好，其实先看事实再问原因会更稳妥。',
    }))!;
    expect(view.state.phase).toBe('transfer');
    state = settleLessonPhase(view.state, plain);
    view = resolveLessonPhaseTurn(state, baseContext({ dialogueMode: true, teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('close');
    expect(view.emitCheckpoint).toBe(false);
    expect(view.directive).toContain('认知对话·自然收束');
  });
});


describe('lesson-phase 三课型矩阵（full / compact / dialogue）：阶段、出题与收束一致覆盖', () => {
  const plain = { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false };
  type Profile = 'full' | 'compact' | 'dialogue';

  function contextFor(profile: Profile, teachingTurns: number, overrides: Partial<LessonPhaseTurnContext> = {}): LessonPhaseTurnContext {
    const segments = profile === 'compact' ? [SEGMENTS[0]] : SEGMENTS;
    return baseContext({ segments, dialogueMode: profile === 'dialogue', teachingTurns, ...overrides });
  }

  function runProfile(profile: Profile) {
    const seen: string[] = [];
    const checkpointPhases: string[] = [];

    // 点名：所有课型一轮后进入建构，不给检查点
    let view = resolveLessonPhaseTurn(null, contextFor(profile, 0))!;
    expect(view.state.profile).toBe(profile);
    expect(view.state.phase).toBe('orient');
    expect(view.emitCheckpoint).toBe(false);
    seen.push('orient');
    let state = settle(view, plain);

    // 建构：每个 segment 讲完一轮后推进；所有课型在 build 都不出题
    const segmentCount = state.segments.length;
    for (let seg = 1; seg <= segmentCount; seg += 1) {
      view = resolveLessonPhaseTurn(state, contextFor(profile, state.totalTurns))!;
      expect(view.state).toMatchObject({ profile, phase: 'build', segment: seg });
      expect(view.emitCheckpoint).toBe(false);
      seen.push(`build${seg}`);
      state = settle(view, { ...plain, segmentDone: true });
    }

    // 检查阶段：full 三个检查槽，compact 只有 transfer 一槽，dialogue 没有检查槽
    const checkPhases: string[] = profile === 'full' ? ['integrate', 'transfer', 'audit'] : profile === 'compact' ? ['transfer'] : [];
    for (const phase of checkPhases) {
      view = resolveLessonPhaseTurn(state, contextFor(profile, state.totalTurns))!;
      expect(view.state.phase).toBe(phase);
      expect(view.emitCheckpoint).toBe(true);
      checkpointPhases.push(phase);
      seen.push(phase);
      state = settle(view, { ...plain, checkpointEmitted: true });
      // 反馈轮：仍留在本阶段、不出题；学生答对后的下一轮才推进
      view = resolveLessonPhaseTurn(state, contextFor(profile, state.totalTurns, { isSubmission: true, verdictPassed: true }))!;
      expect(view.state.phase).toBe(phase);
      expect(view.emitCheckpoint).toBe(false);
      state = settle(view, { ...plain, isSubmission: true, verdictPassed: true });
    }

    if (profile === 'dialogue') {
      // dialogue 的 transfer 不弹题卡、不判卷；至少走两轮才进 close
      for (let turn = 1; turn <= 2; turn += 1) {
        view = resolveLessonPhaseTurn(state, contextFor(profile, state.totalTurns))!;
        expect(view.state.phase).toBe('transfer');
        expect(view.emitCheckpoint).toBe(false);
        if (turn === 1) seen.push('transfer');
        state = settle(view, plain);
      }
    }

    // 收束：三种课型都必须走满 CLOSE_TURN_CAP=3 个 close 回合；长消息不能提前收束
    view = resolveLessonPhaseTurn(state, contextFor(profile, state.totalTurns, { studentMessage: '这节课的主线是：三个阶段各有场所，CO₂ 在第二阶段产生，[H] 前两阶段产生第三阶段消耗；我的收获是把这些连起来。' }))!;
    expect(view.state.phase).toBe('close');
    expect(view.emitCheckpoint).toBe(false);
    expect(view.completionDue).toBe(false);
    seen.push('close');
    state = settle(view, plain);

    view = resolveLessonPhaseTurn(state, contextFor(profile, state.totalTurns, { studentMessage: '我再想一下。' }))!;
    expect(view.state.phase).toBe('close');
    expect(view.completionDue).toBe(false);
    state = settle(view, plain);

    view = resolveLessonPhaseTurn(state, contextFor(profile, state.totalTurns, { studentMessage: '嗯。' }))!;
    expect(view.state.phase).toBe('close');
    expect(view.completionDue).toBe(false);
    state = settle(view, plain);

    view = resolveLessonPhaseTurn(state, contextFor(profile, state.totalTurns, { studentMessage: '嗯。' }))!;
    expect(view.state.phase).toBe('close');
    expect(view.completionDue).toBe(true);
    expect(view.emitCheckpoint).toBe(false);

    return { seen, checkpointPhases };
  }

  it('full：六阶段、三个检查槽都出题，close 三轮后才 completionDue', () => {
    const result = runProfile('full');
    expect(result.seen).toEqual(['orient', 'build1', 'build2', 'build3', 'integrate', 'transfer', 'audit', 'close']);
    expect(result.checkpointPhases).toEqual(['integrate', 'transfer', 'audit']);
  });

  it('compact：四阶段、只有 transfer 一个检查槽，close 三轮后才 completionDue', () => {
    const result = runProfile('compact');
    expect(result.seen).toEqual(['orient', 'build1', 'transfer', 'close']);
    expect(result.checkpointPhases).toEqual(['transfer']);
  });

  it('dialogue：四阶段、零检查槽，transfer 两轮后 close，仍需 close 三轮才 completionDue', () => {
    const result = runProfile('dialogue');
    expect(result.seen).toEqual(['orient', 'build1', 'build2', 'build3', 'transfer', 'close']);
    expect(result.checkpointPhases).toEqual([]);
  });

  it('2026-12-24 R22：dialogue transfer 满 2 轮但 depthCheckMet:false 仍停留并指令必须追问反例/失效条件；第 3 轮兜底进 close；已过闸则 2 轮正常推进', () => {
    const contract = buildLessonContract({ taskKcs: [{ kcId: 'kc-1', name: '识别柠檬酸循环场所' }] } as unknown as TeachingScenarioContext);
    const plain = { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false };
    const passEvidence: LessonEvidence[] = [{
      evidenceId: 'dialogue:kc-1:1:0', kcId: 'kc-1', kcName: '识别柠檬酸循环场所', kind: 'dialogue', source: 'dialogue-semantic',
      firstAttempt: true, attempts: 1, independent: true, correct: true, at: '2026-12-24T00:00:00.000Z', turn: 1,
    }];
    const start = (evidence: LessonEvidence[]) => {
      let v = resolveLessonPhaseTurn(null, baseContext({ dialogueMode: true, contract, evidence }))!;
      let s = settle(v, plain);
      for (let seg = 1; seg <= 3; seg += 1) {
        v = resolveLessonPhaseTurn(s, baseContext({ dialogueMode: true, contract, evidence, teachingTurns: s.totalTurns }))!;
        s = settle(v, { ...plain, segmentDone: true });
      }
      return resolveLessonPhaseTurn(s, baseContext({ dialogueMode: true, contract, evidence, teachingTurns: s.totalTurns }))!;
    };
    // 未过深度闸：第 1 个已答回合后（phaseTurns=1）仍 in transfer；满 2 轮也仍停留，且指令强制边界/反例追问
    let view = start(passEvidence);
    expect(view.state).toMatchObject({ profile: 'dialogue', phase: 'transfer' });
    let state = settle(view, plain);
    view = resolveLessonPhaseTurn(state, baseContext({ dialogueMode: true, contract, evidence: passEvidence, teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('transfer');
    expect(view.state.phaseTurns).toBe(1);
    state = settle(view, plain);
    view = resolveLessonPhaseTurn(state, baseContext({ dialogueMode: true, contract, evidence: passEvidence, teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('transfer'); // 旧逻辑这里就滑过 transfer
    expect(view.state.phaseTurns).toBe(2);
    expect(view.directive).toContain('R22 深度闸未过');
    expect(view.directive).toContain('反例');
    expect(view.directive).toContain('禁止');
    // 第 3 轮兜底：不再无限停留（死循环上限），进入 close
    state = settle(view, plain);
    view = resolveLessonPhaseTurn(state, baseContext({ dialogueMode: true, contract, evidence: passEvidence, teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('close');
    // 同 KC 已取得 depthChecked:true → 满 2 轮即按原节奏推进
    const withDepth = passEvidence.map((item) => ({ ...item, depthChecked: true }));
    view = start(withDepth);
    state = settle(view, plain);
    view = resolveLessonPhaseTurn(state, baseContext({ dialogueMode: true, contract, evidence: withDepth, teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('transfer');
    state = settle(view, plain);
    view = resolveLessonPhaseTurn(state, baseContext({ dialogueMode: true, contract, evidence: withDepth, teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('close');
  });

  it('三种课型共用同一个 awaiting hold：close 满 3 轮仍 awaiting 压一轮，cap+1 放行', () => {
    for (let i = 0; i < 3; i += 1) {
      expect(completionHoldReason({ phase: 'close', phaseTurns: 3, awaitingLearnerResponse: true })).toBe('awaiting-learner');
      expect(completionHoldReason({ phase: 'close', phaseTurns: 4, awaitingLearnerResponse: true })).toBeNull();
      expect(completionHoldReason({ phase: 'close', phaseTurns: 3, awaitingLearnerResponse: false })).toBeNull();
    }
  });

  it('dialogue 模式连续多轮停在同一段或触发过 segment_cap / 证据缺口累积时，指令显式注入防原地打转提醒', () => {
    const plain = { segmentDone: false, checkpointEmitted: false, isSubmission: false, verdictPassed: null, checkpointVoided: false };
    let view = resolveLessonPhaseTurn(null, baseContext({ dialogueMode: true }))!;
    let state = settle(view, plain);
    // build 第 1 轮：无防打转提醒
    view = resolveLessonPhaseTurn(state, baseContext({ dialogueMode: true, teachingTurns: state.totalTurns }))!;
    expect(view.state.phase).toBe('build');
    expect(view.directive).not.toContain('防原地打转');
    // build 第 2 轮（phaseTurns=1）：仍无
    state = settle(view, plain);
    view = resolveLessonPhaseTurn(state, baseContext({ dialogueMode: true, teachingTurns: state.totalTurns }))!;
    expect(view.directive).not.toContain('防原地打转');
    // build 第 3 轮（phaseTurns=2）：触发防原地打转提醒
    state = settle(view, plain);
    view = resolveLessonPhaseTurn(state, baseContext({ dialogueMode: true, teachingTurns: state.totalTurns }))!;
    expect(view.directive).toContain('防原地打转');
    // segment_cap 推进到第 2 段：即使第 2 段首轮，因前段已被 cap 推走，仍带防打转提醒
    state = settle(view, plain);
    view = resolveLessonPhaseTurn(state, baseContext({ dialogueMode: true, teachingTurns: state.totalTurns }))!;
    expect(view.state.segment).toBe(2);
    expect(view.directive).toContain('防原地打转');
  });

  it('课型由入口决定：非 exam 是 dialogue；exam 按 KC 段数分 compact / full', () => {
    expect(resolveLessonPhaseTurn(null, baseContext({ dialogueMode: true }))!.state.profile).toBe('dialogue');
    expect(resolveLessonPhaseTurn(null, baseContext({ segments: [SEGMENTS[0]] }))!.state.profile).toBe('compact');
    expect(resolveLessonPhaseTurn(null, baseContext({ segments: SEGMENTS }))!.state.profile).toBe('full');
  });
});
