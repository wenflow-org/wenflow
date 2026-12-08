/**
 * lesson-phase 的结构化视图（2026-12-08 重构）。
 *
 * 原文件逐字断言 `directive` 里的中文提示词原句（板书话术、收尾动作、提问风格…），
 * 提示词稍作润色单测就飘红。这里只保留状态机可观测的事实：
 * 板书露出层级、未讲到的核心点、出题目标 KC、多行分段的行归属。
 * 给模型看的措辞由提示词与离线评测负责，单测不再锁死。
 */
import {
  resolveLessonPhaseTurn,
  segmentsFromBoard,
  type LessonPhaseState,
  type LessonPhaseTurnContext,
} from '../lesson-phase';

const SEGMENTS = [
  { index: 1, title: '第一阶段 糖酵解', rows: [0] },
  { index: 2, title: '第二阶段 柠檬酸循环', rows: [1] },
  { index: 3, title: '第三阶段 氧化磷酸化', rows: [2] },
];

const CONTRACT = {
  coreKcs: [
    { kcId: 'kc-1', name: '糖酵解的场所' },
    { kcId: 'kc-2', name: '二氧化碳的生成阶段' },
    { kcId: 'kc-3', name: '氧气的消耗阶段' },
  ],
  acceptanceCriteria: [],
  evidence: [],
} as unknown as LessonPhaseTurnContext['contract'];

const baseCtx = (overrides: Partial<LessonPhaseTurnContext> = {}): LessonPhaseTurnContext => ({
  teachingTurns: 0,
  isResume: false,
  isSubmission: false,
  verdictPassed: null,
  pendingCheckpoint: false,
  endIntent: false,
  learnerSkipRequested: false,
  studentMessage: '开始吧',
  contract: CONTRACT,
  evidence: [],
  segments: SEGMENTS,
  exploratory: false,
  taughtText: '',
  acceptanceCriteria: null,
  board: { segmentCount: 3 },
  ...overrides,
});

/** 走到某一阶段的持久化状态（跳过真实推进，直接给出阶段机认得的形态） */
const stateIn = (phase: LessonPhaseState['phase'], patch: Partial<LessonPhaseState> = {}): LessonPhaseState => ({
  version: 1,
  profile: 'full',
  exploratory: false,
  phase,
  phaseTurns: 0,
  totalTurns: 5,
  segment: 1,
  segments: SEGMENTS,
  checksInPhase: 0,
  phasePassed: false,
  segmentDone: false,
  passedPhases: [],
  challengesUpheld: 0,
  targetedKcs: [],
  advanceCounts: {},
  lastAdvance: null,
  advances: [],
  ...patch,
});

describe('lesson-phase 板书露出层级', () => {
  it('可分段的板：点名阶段只露骨架', () => {
    expect(resolveLessonPhaseTurn(null, baseCtx({ board: { segmentCount: 3 } }))!.boardReveal).toBe('skeleton');
  });

  it('整块板：开课即全图', () => {
    expect(resolveLessonPhaseTurn(null, baseCtx({ board: { segmentCount: 0 } }))!.boardReveal).toBe('whole');
  });

  it('没有板书：none', () => {
    expect(resolveLessonPhaseTurn(null, baseCtx({ board: null }))!.boardReveal).toBe('none');
    expect(resolveLessonPhaseTurn(stateIn('build'), baseCtx({ board: null }))!.boardReveal).toBe('none');
  });

  it('建构阶段：按段露出 partial，最后一段 full；板段数更少时提前 full', () => {
    expect(resolveLessonPhaseTurn(stateIn('build', { segment: 1 }), baseCtx())!.boardReveal).toBe('partial');
    expect(resolveLessonPhaseTurn(stateIn('build', { segment: 2 }), baseCtx())!.boardReveal).toBe('partial');
    expect(resolveLessonPhaseTurn(stateIn('build', { segment: 3 }), baseCtx())!.boardReveal).toBe('full');
    expect(resolveLessonPhaseTurn(stateIn('build', { segment: 2 }), baseCtx({ board: { segmentCount: 2 } }))!.boardReveal).toBe('full');
  });
});

describe('lesson-phase 核心点跟踪与出题目标', () => {
  it('未讲到的核心点按契约顺序保留', () => {
    const view = resolveLessonPhaseTurn(stateIn('build', { segment: 3 }), baseCtx({
      taughtText: '糖酵解在细胞质基质；二氧化碳在第二阶段生成。',
    }))!;
    expect(view.untaughtKcs).toEqual(['氧气的消耗阶段']);
  });

  it('同样没考过的缺口里，讲到过的优先', () => {
    const view = resolveLessonPhaseTurn(stateIn('integrate'), baseCtx({
      taughtText: '二氧化碳在第二阶段生成；氧气在第三阶段被消耗。',
    }))!;
    expect(view.emitCheckpoint).toBe(true);
    expect(view.targetKc).toBe('二氧化碳的生成阶段');
  });

  it('只剩没讲过的缺口时，出题目标仍是该缺口', () => {
    const view = resolveLessonPhaseTurn(
      stateIn('audit', { segment: 3, targetedKcs: ['二氧化碳的生成阶段', '氧气的消耗阶段'] }),
      baseCtx({ taughtText: '二氧化碳在第二阶段生成；氧气在第三阶段被消耗。' }),
    )!;
    expect(view.checkKind).toBe('audit');
    expect(view.targetKc).toBe('糖酵解的场所');
  });
});

describe('lesson-phase 多行分段', () => {
  it('段标题与行归属覆盖本段全部行（不只第一行）', () => {
    const segments = segmentsFromBoard({
      rowLabels: ['① 泰勒斯', '② 赫拉克利特', '③ 柏拉图'],
      rowSegments: [1, 1, 2],
    });
    expect(segments.map((segment) => segment.title)).toEqual(['① 泰勒斯、② 赫拉克利特', '③ 柏拉图']);
    expect(segments.map((segment) => segment.rows)).toEqual([[0, 1], [2]]);
  });
});