/**
 * 回合动作仲裁（2026-12-08，Phase 1：只读影子版）。
 *
 * 背景：课堂决策权目前分散在 `pedagogy.config`（preferredStrategies）、`lessonPhase`（阶段指令）、
 * `board-intent`（板书设问）与 `teaching-turn.yaml`（散文规则）四处，没有单一仲裁者。真课里
 * 「学生连续说懵、要求先给完整例子」与 `conceptual` 的 `explain/scaffold/diagnose` 打架，
 * 老师只能一直追问（长难句/复购率两场实证 5 连懵、0 次示范）。
 *
 * 本模块现在是**唯一仲裁者**（2026-12-09 收敛）：一次判定同时给出三样东西——
 * 1) `move`：老师这轮该用什么姿态；
 * 2) `hardGates`：三个硬闸，**线上生效**（原先散落在 `teaching-precheck-arbiter` 里）；
 * 3) `primaryDirective`：本轮最多一条主指令，**线上生效**（同上）。
 *
 * `move` 的落点进度：`rescue` / `yield_check` 已接到 `emitCheckpoint`（2026-12-09，与 prompt
 * 「情绪急救轮不推进新知识点」对齐）；`demonstrate` / `yield_pace` 还没有落点——它们要改的是
 * 回复姿态，得先有影子数据支撑阈值。`TEACHING_TURN_MOVE_MODE` 只控制**日志**，不控制这两个
 * 已生效的硬闸（否则「设了 shadow 以为没改行为」会反过来误导）。
 *
 * 也就是说 `teaching-precheck-arbiter` 已退化成纯投影，两处规则不再可能各改一半。
 * 等价性由 `__tests__/arbiter-equivalence.test.ts` 用 18k+ 组合钉住（差异只允许出现在 rescue 回合）。
 *
 * 阈值纪律：`DEMONSTRATE_CONFUSED_STREAK = 2` 与 `RESCUE_FRUSTRATED_STREAK = 2` **不得下调**。
 * 下调到 1 会把「一次没听懂」当成「需要完整示范」，砍掉合意困难（与 productiveFailure 的
 * 逃生舱阈值同口径）。
 */
import { logger } from '../../utils/logger';
import type { TeachingPrecheck } from '../../skills/teaching-turn/types';
import { detectLearnerReclaimRequest } from './lesson-phase';
import type { LoadBand } from '../learning/load-band';

/** 主指令来源（`lessonPhase` 之外都由本模块的仲裁规则产生）。 */
export type TurnDirectiveSource =
  | 'verdict'
  | 'schemaChange'
  | 'emotionalDistress'
  | 'answerSeeking'
  | 'perfunctory'
  | 'lessonPhase';

export interface TurnPrimaryDirective {
  source: TurnDirectiveSource;
  directive: string;
}

/** 硬闸：直接改控制位，不靠写小作文求大模型。 */
export interface TurnPrecheckHardGates {
  emitCheckpoint: boolean;
  materialVisibilityIssue: boolean;
  lockMasteryPromotion: boolean;
}

export const SCHEMA_CHANGE_DIRECTIVE =
  '学生本轮要求改变本课已定的结构（列义/列序/行的先后/步骤先后）：不要把变更说成已经生效。'
  + '板书是基准；先明确一句「这是假设版，板书不动」，再用一句话点出假设版的关键差别，然后回到板上主线，'
  + '不要因为假设推演丢掉本段进度。'
  + '不得用「板子只是底稿/参照」「按对话里那版」把两套口径说成并存。';

export const ACTIVE_HYPOTHETICAL_DIRECTIVE =
  '本课正处于假设推演态：板书仍是基准，调整版只能当作假设讲，不要说成已生效；'
  + '引用顺序时按板上标签走（「板上第1步…」），假设版另用「假设版」措辞。';

/** 本轮老师的回应姿态。`phase_default` = 不覆盖，交还 lessonPhase。 */
export type TurnMove = 'rescue' | 'demonstrate' | 'yield_pace' | 'yield_check' | 'phase_default';

/**
 * 学生本轮的结构化诉求（不从自由文本猜）。
 *
 * **「要一个完整例子」此前没有承载位**：`TeachingPrecheck.studentNeed` 的枚举是
 * explain/quiz/answer/review/continue/visual/off_topic/other——没有 example；而
 * `analysis.studentNeed='example'` 要等本轮模型输出完才产生。所以这里读**上一教师回合**
 * 的 `analysis.studentNeed`（模型每轮必填、`ALLOWED_STUDENT_NEEDS` 里确有 example），
 * 语义是「上一轮他要例子、还没被满足」——跨轮追随而不是同轮预判，也不引入新正则。
 *
 * 注意这不是单值语义：「先别考我」与「先给我个例子」可以同时成立（真课里最常见的一句
 * 「先讲给我听，别急着考我」），所以 `skip_assessment` 单独由 `skipAssessmentRequested`
 * 承载，不参与这里的单值竞争；`LearnerRequest` 只回答「他想要哪一种**动作**」。
 */
export type LearnerRequest =
  | 'worked_example'
  | 'direct_answer'
  | 'pace'
  | 'repeated_help'
  | 'none';

/** 检查点这一轮的处境：代码裁决回填 / 本轮出题 / 有待答 / 无。它与 TurnMove 正交。 */
export type CheckpointState = 'verdict' | 'emit' | 'pending' | 'none';

export interface TurnMoveSignals {
  precheck?: TeachingPrecheck | null;
  /** 上一回合状态机记的连续挫败轮数（`learnerStateContext.frustratedStreak`） */
  frustratedStreak?: number;
  /** 最近连续多少轮教师回合把学生判成 confused（**不含本轮**，本轮分析尚未产出） */
  confusedStreak?: number;
  /** 最近一个教师回合给出的负荷档位（同样不含本轮） */
  previousLoadBand?: LoadBand | null;
  /** 上一回合模型给出的学生诉求（`analysis.studentNeed`，本轮开始时可用） */
  previousStudentNeed?: string | null;
  /** 学生本轮原话（用于「带我理一下/先讲讲」这类确定性话术判定） */
  learnerMessage?: string | null;
  /** 本课第一个教学回合（开场欢迎语不算）——新概念起点 */
  isFirstTeachingTurn?: boolean;
  /**
   * 编排层给的**出题基准**（硬闸在此之上压平：`skipAssessmentRequest` 会把它压成 false）。
   * 注意 move 段与「是否分歧」用的都是压平后的值——与 2026-12-08 影子版口径一致，别改成基准值。
   */
  emitCheckpoint?: boolean;
  /** 本轮手里有任务材料（图文互锁解除的前提） */
  hasTaskMaterial?: boolean;
  /** 编排层已判定的材料可见性问题（与 precheck.visualIssue 取或） */
  baseMaterialVisibilityIssue?: boolean;
  /** lessonPhase 给的阶段指令：只在没有更高优先级姿态时下发 */
  lessonPhaseDirective?: string | null;
  /** 上一回合异步判定命中、且状态仍有效：本课处于假设推演态（板书仍是基准） */
  activeHypothetical?: boolean;
  pendingCheckpoint?: boolean;
  hasCheckpointVerdict?: boolean;
  /** 当前阶段名（仅用于日志对照，不参与判定） */
  lessonPhase?: string | null;
  /** 行为投影器的求助次数（窗口内） */
  helpSeekingCount?: number;
}

export interface TurnMoveDecision {
  move: TurnMove;
  reason: string;
  learnerRequest: LearnerRequest;
  /** 学生本轮明确要求先别考（与 learnerRequest 正交，可同时成立） */
  skipAssessmentRequested: boolean;
  checkpointState: CheckpointState;
  /** 按新口径本轮是否还应出题（rescue / yield_check 一律不出） */
  expectsCheckpoint: boolean;
  /** 编排层给的 emitCheckpoint 与新口径不一致——影子期最该盯的那一类 */
  checkpointDivergence: boolean;
  /**
   * 唯一落点（线上行为）：三个硬闸。
   * 与 `move` 正交——`move` 只用于日志与将来的 on 落点，硬闸才是当前真正改变课堂的字段。
   */
  hardGates: TurnPrecheckHardGates;
  /** 唯一落点（线上行为）：本轮最多下发的一条主指令（`lessonPhase` 也是候选之一）。 */
  primaryDirective: TurnPrimaryDirective | null;
  signals: {
    frustratedStreak: number;
    confusedStreak: number;
    previousLoadBand: LoadBand | null;
    isFirstTeachingTurn: boolean;
    lessonPhase: string | null;
  };
}

/** 连续 confused 两轮才示范（2026-12-08 硬约束：不得下调到 1）。 */
export const DEMONSTRATE_CONFUSED_STREAK = 2;
/** 连续受挫两轮才进急救（与 productiveFailure 逃生舱、`deriveInSessionOverload` 同口径）。 */
export const RESCUE_FRUSTRATED_STREAK = 2;

function nonNegativeInt(value: unknown): number {
  return Math.max(0, Math.floor(Number(value) || 0));
}

/** 学生诉求：确定性字段优先，按「最该被满足」的顺序取一个动作。 */
export function detectLearnerRequest(
  precheck: TeachingPrecheck | null | undefined,
  options: { helpSeekingCount?: number; previousStudentNeed?: string | null; reclaimRequested?: boolean } = {},
): LearnerRequest {
  if (options.previousStudentNeed === 'example') return 'worked_example';
  // 「带我一步步理/从头讲/先别考先讲」——复用阶段机已有的确定性判定
  // （`lesson-phase.detectLearnerReclaimRequest`），不新增第二套正则。
  if (options.reclaimRequested === true) return 'worked_example';
  if (precheck?.answerSeeking === true) return 'direct_answer';
  if (precheck?.paceRequest === true) return 'pace';
  if (nonNegativeInt(options.helpSeekingCount) >= 2) return 'repeated_help';
  return 'none';
}

/**
 * 单个纯函数结论。优先级固定为：
 * `rescue`（先接人）→ `demonstrate`（先讲透）→ `yield_check`（先别考）→ `yield_pace`（先换节奏）→ 交还阶段。
 *
 * 两处顺序是刻意的：
 * - `rescue` 高于 `demonstrate`：情绪崩了先接住，「给个例子」排在安抚之后；
 * - `demonstrate` 高于 `yield_check`：学生说「先别考，先讲给我听」时，要执行的是「讲」，
 *   「不出题」由 `expectsCheckpoint=false` 单独承担——两者不是竞争关系。
 */
export function resolveTurnMove(signals: TurnMoveSignals = {}): TurnMoveDecision {
  const precheck = signals.precheck ?? null;
  const frustratedStreak = nonNegativeInt(signals.frustratedStreak);
  const confusedStreak = nonNegativeInt(signals.confusedStreak);
  const previousLoadBand = signals.previousLoadBand ?? null;
  const isFirstTeachingTurn = signals.isFirstTeachingTurn === true;
  const emitCheckpoint = signals.emitCheckpoint === true;
  const pendingCheckpoint = signals.pendingCheckpoint === true;
  const hasCheckpointVerdict = signals.hasCheckpointVerdict === true;
  const lessonPhase = signals.lessonPhase ?? null;
  const learnerRequest = detectLearnerRequest(precheck, {
    helpSeekingCount: signals.helpSeekingCount,
    previousStudentNeed: signals.previousStudentNeed,
    reclaimRequested: detectLearnerReclaimRequest(String(signals.learnerMessage || '')),
  });
  const skipAssessmentRequested = precheck?.skipAssessmentRequest === true;
  // 硬闸第一层：学生明确要求先别考（2026-12-08 起就生效，语义不变）
  const baseEmitCheckpoint = emitCheckpoint && !skipAssessmentRequested;

  let move: TurnMove = 'phase_default';
  let reason = '无急救/示范/让位信号，交还 lessonPhase';

  if (precheck?.emotionalDistress === true) {
    move = 'rescue';
    reason = 'precheck.emotionalDistress=true';
  } else if (frustratedStreak >= RESCUE_FRUSTRATED_STREAK) {
    move = 'rescue';
    reason = `连续 ${frustratedStreak} 轮挫败`;
  } else if (isFirstTeachingTurn) {
    move = 'demonstrate';
    reason = '本课首个教学回合（新概念起点）';
  } else if (previousLoadBand === 'overload') {
    move = 'demonstrate';
    reason = '上一回合 loadBand=overload';
  } else if (confusedStreak >= DEMONSTRATE_CONFUSED_STREAK) {
    move = 'demonstrate';
    reason = `连续 ${confusedStreak} 轮 confused`;
  } else if (learnerRequest === 'worked_example') {
    move = 'demonstrate';
    reason = '学生要一个完整例子 / 要求带他理一遍';
  } else if (skipAssessmentRequested) {
    move = 'yield_check';
    reason = '学生明确要求先别考';
  } else if (precheck?.paceRequest === true) {
    move = 'yield_pace';
    reason = '学生要求调整节奏（先讲/慢一点/换个讲法）';
  }

  // 「不考」是学习者诉求，不是某个 move 的专属：学生说「先给我个例子，但先别考」时
  // move 走 demonstrate（要执行的是「讲」），检查点仍必须让位（教学节奏请求必须兑现）。
  const expectsCheckpoint = baseEmitCheckpoint
    && move !== 'rescue'
    && move !== 'yield_check';

  // ── 唯一落点：硬闸 ────────────────────────────────────────────────────────
  // 2026-12-09：emitCheckpoint 改由 move 统一裁决。此前只压 skipAssessment，rescue 回合照样出题，
  // 与 prompt「情绪急救轮不推进新知识点」自相矛盾。本次**唯一**的行为变化就是 rescue 回合
  // （emotionalDistress 或连续 ≥2 轮挫败）不再发检查点；其余组合与旧实现逐字节一致——
  // 由 __tests__/arbiter-equivalence.test.ts 逐条断言「差异只出现在 rescue 回合」。
  const hardGates: TurnPrecheckHardGates = {
    emitCheckpoint: expectsCheckpoint,
    materialVisibilityIssue: signals.baseMaterialVisibilityIssue === true
      || (signals.hasTaskMaterial === true && precheck?.visualIssue === true),
    lockMasteryPromotion: precheck?.masteryClaim === true,
  };

  // 检查点处境与 move 正交：裁决回填 > 本轮出题 > 有待答 > 无。
  // 用 expectsCheckpoint（而不是基准值）——它回答的是「本轮**真的**会出题吗」。
  const checkpointState: CheckpointState = hasCheckpointVerdict
    ? 'verdict'
    : expectsCheckpoint
      ? 'emit'
      : pendingCheckpoint
        ? 'pending'
        : 'none';

  // 分歧看的是「编排层的基准 vs 新口径」：拿基准值比，skipAssessment / rescue 这两个
  // 主要的让位来源才看得见（用压平后的值比会把自己抹平，旧实现生产路径就恒 false）。
  const checkpointDivergence = emitCheckpoint !== expectsCheckpoint;

  // ── 唯一落点：主指令（优先级与 move 不同，按「对话姿态」排）──────────────
  // 为什么两套顺序：move 回答「老师该用什么姿态」，本条回答「本轮只能下发哪一句话」。
  // 顺序是线上既定契约（2026-12-09 前由 teaching-precheck-arbiter 承载），改动即行为变更。
  let primaryDirective: TurnPrimaryDirective | null = null;
  if (hasCheckpointVerdict) {
    primaryDirective = {
      source: 'verdict',
      directive: '先按系统代码裁决如实给出本轮作答结论（通过/未通过及缺漏要点），再继续后续引导。',
    };
  } else if (precheck?.schemaChangeRequest === true) {
    // 单点下发（2026-12-04 spike）：只在仲裁器里给这一条，提示词里不再写同义规则。
    primaryDirective = { source: 'schemaChange', directive: SCHEMA_CHANGE_DIRECTIVE };
  } else if (signals.activeHypothetical === true) {
    // 跨轮延续：学员本轮没再提「改」，但上一回合的假设态仍有效。
    primaryDirective = { source: 'schemaChange', directive: ACTIVE_HYPOTHETICAL_DIRECTIVE };
  } else if (precheck?.emotionalDistress === true) {
    primaryDirective = {
      source: 'emotionalDistress',
      directive: '本轮优先情绪急救：先正面回应他具体卡住的那句话（不要泛泛说“这很正常/谁都会这样”），降低当前步长并给一个必能完成的小动作，本轮不推进新知识点。',
    };
  } else if (precheck?.answerSeeking === true) {
    primaryDirective = {
      source: 'answerSeeking',
      directive: '学生本轮直接索要答案：拒给最终答案与答案键，改给一条定位卡点的最小线索或半步支架，把最后一步留给学生完成。',
    };
  } else if (precheck?.perfunctory === true) {
    primaryDirective = {
      source: 'perfunctory',
      directive: '学生本轮为敷衍短答：不要顺着直接推进新内容，先给一句轻承接并抛一个低门槛二选一或微确认动作拉回主动思考。',
    };
  } else if (typeof signals.lessonPhaseDirective === 'string' && signals.lessonPhaseDirective.trim().length > 0) {
    primaryDirective = { source: 'lessonPhase', directive: signals.lessonPhaseDirective.trim() };
  }

  return {
    move,
    reason,
    learnerRequest,
    skipAssessmentRequested,
    checkpointState,
    expectsCheckpoint,
    checkpointDivergence,
    hardGates,
    primaryDirective,
    signals: { frustratedStreak, confusedStreak, previousLoadBand, isFirstTeachingTurn, lessonPhase },
  };
}

/** 开场欢迎语不是教学回合：它带 `analysis.openingMode`，不计入连续读数。 */
function isTeachingTurnMessage(message: { role?: unknown; analysis?: unknown }): boolean {
  if (message?.role !== 'assistant') return false;
  const analysis = message.analysis as { openingMode?: unknown } | undefined;
  return analysis?.openingMode === undefined;
}

function analysisOf(message: { analysis?: unknown }): Record<string, unknown> {
  const analysis = message?.analysis;
  return analysis && typeof analysis === 'object' ? (analysis as Record<string, unknown>) : {};
}

/**
 * 从会话消息里派生仲裁信号（纯函数，不含本轮）。
 *
 * 为什么取「教师回合」而不是「学生回合」：`analysis` 挂在教师回合上，描述的是**该轮学生发言**
 * 暴露出的状态。所以本轮要用的是最近一个教师回合的读数——它对应的正是学生上一句话。
 */
export function deriveTurnMoveSignals(
  messages: ReadonlyArray<{ role?: unknown; analysis?: unknown }>,
): Pick<TurnMoveSignals, 'confusedStreak' | 'previousLoadBand' | 'previousStudentNeed' | 'isFirstTeachingTurn'> {
  const teachingTurns = (messages ?? []).filter(isTeachingTurnMessage);
  let confusedStreak = 0;
  for (let i = teachingTurns.length - 1; i >= 0; i -= 1) {
    if (analysisOf(teachingTurns[i]).emotionalState !== 'confused') break;
    confusedStreak += 1;
  }
  const latest = teachingTurns.length > 0 ? analysisOf(teachingTurns[teachingTurns.length - 1]) : {};
  const band = typeof latest.loadBand === 'string' ? latest.loadBand as LoadBand : null;
  const studentNeed = typeof latest.studentNeed === 'string' ? latest.studentNeed : null;
  return {
    confusedStreak,
    previousLoadBand: band,
    previousStudentNeed: studentNeed,
    isFirstTeachingTurn: teachingTurns.length === 0,
  };
}

/**
 * 影子日志开关（2026-12-08）：
 * - `off`（默认）：不写日志（判定本身仍会跑——`rescue`/`yield_check` 的检查点让位是线上行为，
 *   与这个开关无关）；
 * - `shadow`：判定并记一条结构化日志，不改任何课堂行为；
 * - `on`：目前等价于 shadow（`demonstrate`/`yield_pace` 的落点还没接），显式降级并打一条 warn。
 */
export type TurnMoveMode = 'off' | 'shadow' | 'on';

export function resolveTurnMoveMode(): TurnMoveMode {
  const raw = String(process.env.TEACHING_TURN_MOVE_MODE || '').trim().toLowerCase();
  if (raw === 'shadow') return 'shadow';
  if (raw === 'on') return 'on';
  return 'off';
}

let warnedOnMode = false;

/**
 * 影子日志：一条结构化记录，包含 move / reason / 学生诉求 / 检查点处境 / 是否与编排层分歧。
 * 只在 shadow（以及将来 on）下写入；off 时零开销、零日志。
 */
export function logTurnMoveShadow(
  decision: TurnMoveDecision,
  meta: { sessionId?: string; taskId?: string | null } = {},
): void {
  const mode = resolveTurnMoveMode();
  if (mode === 'off') return;
  if (mode === 'on' && !warnedOnMode) {
    warnedOnMode = true;
    logger.warn('[turn-move] TEACHING_TURN_MOVE_MODE=on 尚无额外落点（demonstrate/yield_pace 仍只判定），按 shadow 记录；rescue/yield_check 的检查点让位与开关无关，已生效');
  }
  logger.info('[turn-move][shadow]', {
    sessionId: meta.sessionId,
    taskId: meta.taskId ?? null,
    move: decision.move,
    reason: decision.reason,
    learnerRequest: decision.learnerRequest,
    skipAssessmentRequested: decision.skipAssessmentRequested,
    checkpointState: decision.checkpointState,
    expectsCheckpoint: decision.expectsCheckpoint,
    checkpointDivergence: decision.checkpointDivergence,
    // 线上真正生效的两个落点：影子期用来核「move 想做的」与「代码实际做的」差多少
    hardGates: decision.hardGates,
    primaryDirectiveSource: decision.primaryDirective?.source ?? null,
    ...decision.signals,
  });
}
