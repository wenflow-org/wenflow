/**
 * 课堂阶段协议（2026-11-26 课堂重设计）。
 *
 * 一句话：**课的结构由代码定，阶段内的教学由模型定。**
 *
 * 为什么要有它（课堂实录 + 三路独立外审的共同结论）：
 *  - 此前课堂没有「课」的概念，只有「回合」——每回合模型自己决定讲什么、要不要出题；
 *    而契约又要求独立证据，于是 `forceCheckpoint` 每轮逼它出题：13 条教师回复 13 道题，
 *    46% 的提问答案已经讲过，0 次整合、0 次收束（「小测跑步机」）。
 *  - 图每轮重画、轴一直换，学生无法把它当参照物；老师还会指着不存在的行列讲课。
 *
 * 生命周期（一节任务课）：
 *   orient（点名部件：只命名、不讲机制，让学生先猜）
 *   → build × K（分段建构：一段一图一句，讲完就停；板上每段露一行）
 *   → integrate（整合：学生把各段连起来讲一遍；第 1 道题）
 *   → transfer（迁移：新情境里用刚建的口径判断；第 2 道题）
 *   → audit（审错：给一个错误说法让学生挑错；第 3 道题）
 *   → close（收束：学生 3 句话总结 + 对照验收标准；终检由既有课末终检负责）
 *
 * full/exam 剖面下出题只发生在 integrate / transfer / audit 三个阶段，每阶段至多 1 道（卡上可重答 1 次）；
 * dialogue 剖面（非备考默认态）全程 `emitCheckpoint = false`。
 * 这是「检查替代教学」的结构性修法：不是加一句提示词劝模型少出题，而是让它没有出题的时机。
 *
 * 依据：分段（segmenting d≈0.70）、预训练（pre-training d≈0.46）、预测—揭晓（productive failure
 * 须配 consolidation）、ICAP（填空是 Active，成句解释才是 Constructive）。
 *
 * 本模块全部是纯函数（无 IO、无模型调用），供 engine 每回合调用两次：
 *   `resolveLessonPhaseTurn`（回合开始：算出本轮所处阶段、能否出题、板书露到哪一段、给老师的阶段指令）
 *   `settleLessonPhase`（回合结束：记下本轮结果，持久化进 teachingState.lessonPhase）。
 */
import type { ExitTicket, LessonContract, LessonEvidence } from './lesson-contract';
import { evaluateLessonContract, isKcMentioned, MAX_EXIT_TICKET_ATTEMPTS } from './lesson-contract';
import type { LessonAnchor } from './lesson-anchor';

export type LessonPhase = 'orient' | 'build' | 'integrate' | 'transfer' | 'audit' | 'close';

/** 教学段：板书的一行组（或没有板时的一个核心知识点）。 */
export interface LessonSegment {
  /** 1 基 */
  index: number;
  title: string;
  /** matrix 行下标（0 基） */
  rows?: number[];
  /** state-strip 帧下标（0 基） */
  frames?: number[];
}

/** full = 完整六阶段（备考/强考核）；compact = 单段小课；dialogue = 认知对话课（去考场化默认态） */
export type LessonProfile = 'full' | 'compact' | 'dialogue';

/**
 * 阶段/分段为什么推进（只留痕，不参与推进决策）。
 * 诊断的问题是「这节课是模型自己走下来的，还是被回合上限推走的」：
 *   - segment_cap：分段讲满回合上限被推走——模型没说讲完，是代码推的；
 *   - segment_done：模型声明本段讲完（另在 `dialogue` 剖面 `transfer` 阶段达回合上限时也会记此原因）；
 *   - orient_cap：点名讲满两轮被推进建构；orient_done：点名一轮学生不困惑，自然进入；
 *   - learner_skip：学生明确要求直接练/考；check_passed / check_attempted：检查通过 / 本阶段已出过一道题；
 *   - turn_cap：整课回合上限，强制收束；end_intent：学生要下课；forced_close：外部强制收口。
 */
export type LessonAdvanceReason =
  | 'orient_done'
  | 'orient_cap'
  | 'learner_skip'
  | 'segment_done'
  | 'segment_cap'
  | 'check_passed'
  | 'check_attempted'
  | 'turn_cap'
  | 'end_intent'
  | 'forced_close'
  | 'overload_downgrade'
  | 'evidence_gap_cap'
  | 'scaffold_faded'
  | 'scaffold_reclaimed'
  | 'contract_repair';

const ADVANCE_REASONS: readonly LessonAdvanceReason[] = [
  'orient_done', 'orient_cap', 'learner_skip', 'segment_done', 'segment_cap',
  'check_passed', 'check_attempted', 'turn_cap', 'end_intent', 'forced_close', 'evidence_gap_cap',
  'overload_downgrade', 'scaffold_faded', 'scaffold_reclaimed', 'contract_repair',
];

export interface LessonPhaseAdvance {
  from: LessonPhase;
  fromSegment: number;
  to: LessonPhase;
  toSegment: number;
  reason: LessonAdvanceReason;
  /** 推进发生时本课已过的教师回合数 */
  totalTurns: number;
}

export interface LessonPhaseState {
  version: 1;
  profile: LessonProfile;
  exploratory: boolean;
  phase: LessonPhase;
  /** 当前阶段已过的教师回合数 */
  phaseTurns: number;
  /** 本课已过的教师回合数 */
  totalTurns: number;
  /** build：当前段序号（1 基） */
  segment: number;
  segments: LessonSegment[];
  /** 当前阶段已出的题数 */
  checksInPhase: number;
  /** 当前阶段的检查已通过（含学生质疑成立而作废） */
  phasePassed: boolean;
  /** 上一轮教师声明「本段讲完了」（回合开始时消费） */
  segmentDone: boolean;
  passedPhases: LessonPhase[];
  /** 学生质疑题目并成立（作废）的次数：正向证据，结课报告可见 */
  challengesUpheld: number;
  /** 本课各道检查已经考核过的核心知识点（按考核先后）：新检查优先考还没考过的 */
  targetedKcs: string[];
  /**
   * 最近一回合算出的「尚无独立证据的核心知识点」。派生值，但随阶段状态一起落库：
   * 只放在回合响应里的话，刷新后阶段条能还原、「待验证 N 个」却消失（2026-12-12 走查）。
   */
  gapKcs?: string[];
  /** 连续多少个主教学回合没有新增“独立证据 KC”（2026-12-19，用于证据缺口收束）；新证据到来时清零 */
  evidenceGapTurns?: number;
  /** 本课各原因推进的累计次数 */
  advanceCounts: Partial<Record<LessonAdvanceReason, number>>;
  /** 最近一次推进；没推进过为 null */
  lastAdvance: LessonPhaseAdvance | null;
  /** 本课推进时间线（按发生先后；一节课最多 30 回合，64 条足够不截断真实课堂） */
  advances: LessonPhaseAdvance[];
  /** 课内过载触发的动态降级（full → compact） */
  overloadDowngraded?: boolean;
  /** 高先验/可加速学习者的轻量支架退场（直入 transfer） */
  scaffoldFaded?: boolean;
  /** 退场直测暴露盲区后触发的一次性支架临时回收 */
  scaffoldReclaimed?: boolean;
  /** 原 Issue 409：close 阶段契约未达且终检通道已不可用时的**一次性**补证重开（close→检查阶段） */
  contractRepairUsed?: boolean;
}

const MAX_ADVANCES = 64;

export const LESSON_PHASE_TURN_CAP = 30;
/** 一段最多讲几个教师回合（学生持续追问时不无限停留） */
const BUILD_SEGMENT_TURN_CAP = 3;
/** 收束阶段最多走几轮（机械上限；不再用“总结”语义猜时机，2026-12-17） */
export const CLOSE_TURN_CAP = 3;
/**
 * 2026-12-19 证据缺口收束：dialogue 课堂连续这么多主教学回合没有新增独立证据 KC 时，
 * 下一回合结束前由阶段机转入 close（不伪造 met；进入 close 后最多再走 CLOSE_TURN_CAP 轮）。
 * 只对 dialogue profile 启用——full/compact 有检查点/终检的显式补证通道，不因此提前收束。
 */
export const EVIDENCE_GAP_CLOSE_TURNS = 8;

export type CompletionHoldReason = 'awaiting-learner';

/**
 * 收束卡的结构 hold（2026-12-17 晚）。
 *
 * 这是机械的「老师本轮 control.awaitingLearnerResponse === true（明确还在等回答）」情况：
 * 不在同一轮贴「这一节可以结了」，免得收束卡和未答问题同屏。它**不是**语义判断，
 * 不猜学员懂没懂、是不是总结；也不作为课程合格的依据（2026-12-17 用户口径：代码不做
 * 第二语义法官）。真正的「课有没有学会」要看 criteria 证据 / 独立 judge（P2），见
 * REVERSE-AUDIT-20261217.md。
 * 收束卡点现在是 close 且 phaseTurns>=CLOSE_TURN_CAP；若该轮老师仍 awaiting，再压这一轮
 * （phaseTurns<=CLOSE_TURN_CAP），到 CLOSE_TURN_CAP+1 放行，保留 liveness 兜底。
 * 终检刚通过（exitTicketJustPassed）或学员明确结束（endIntent）不压。
 */
export function completionHoldReason(input: {
  awaitingLearnerResponse?: boolean;
  exitTicketJustPassed?: boolean;
  endIntent?: boolean;
  phase?: string | null;
  phaseTurns?: number;
}): CompletionHoldReason | null {
  if (input.exitTicketJustPassed === true || input.endIntent === true) return null;
  if (input.phase !== 'close') return null;
  if ((Number(input.phaseTurns) || 0) > CLOSE_TURN_CAP) return null;
  if (input.awaitingLearnerResponse === true) return 'awaiting-learner';
  return null;
}

const FULL_SEQUENCE: LessonPhase[] = ['orient', 'build', 'integrate', 'transfer', 'audit', 'close'];
const COMPACT_SEQUENCE: LessonPhase[] = ['orient', 'build', 'transfer', 'close'];
const DIALOGUE_SEQUENCE: LessonPhase[] = ['orient', 'build', 'transfer', 'close'];

export const CHECK_PHASES: readonly LessonPhase[] = ['integrate', 'transfer', 'audit'];

const PHASE_LABEL: Record<LessonPhase, string> = {
  orient: '点名部件',
  build: '分段建构',
  integrate: '整合',
  transfer: '迁移',
  audit: '审错',
  close: '收束',
};

export function isLessonPhase(value: unknown): value is LessonPhase {
  return typeof value === 'string' && (FULL_SEQUENCE as readonly string[]).includes(value);
}

export function lessonPhaseLabel(phase: LessonPhase): string {
  return PHASE_LABEL[phase];
}

function normalizeSegment(raw: unknown, index: number): LessonSegment | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const title = typeof record.title === 'string' ? record.title.trim() : '';
  if (!title) return null;
  const nums = (value: unknown) => (Array.isArray(value)
    ? value.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0)
    : []);
  return {
    index,
    title: title.slice(0, 40),
    ...(Array.isArray(record.rows) ? { rows: nums(record.rows) } : {}),
    ...(Array.isArray(record.frames) ? { frames: nums(record.frames) } : {}),
  };
}

/** 由板书分段（matrix 的 rowSegments / state-strip 的 frameSegments）派生教学段。 */
export function segmentsFromBoard(
  spec: Record<string, unknown> | null | undefined,
  titles?: unknown,
): LessonSegment[] {
  if (!spec) return [];
  const perItem = Array.isArray(spec.rowSegments)
    ? { key: 'rows', values: spec.rowSegments }
    : Array.isArray(spec.frameSegments)
      ? { key: 'frames', values: spec.frameSegments }
      : null;
  if (!perItem) return [];
  const groups = new Map<number, number[]>();
  perItem.values.forEach((segment, itemIndex) => {
    const seg = Number(segment);
    if (!Number.isInteger(seg) || seg < 1) return;
    if (!groups.has(seg)) groups.set(seg, []);
    groups.get(seg)!.push(itemIndex);
  });
  const sorted = [...groups.entries()].sort((a, b) => a[0] - b[0]).slice(0, 4);
  const labels = Array.isArray(spec.rowLabels) ? spec.rowLabels as unknown[]
    : Array.isArray((spec.frames as unknown[] | undefined)) ? (spec.frames as Array<{ label?: unknown }>).map((f) => f?.label) : [];
  const titleList = Array.isArray(titles) ? titles : [];
  return sorted.map(([seg, items], i) => {
    // 一段可能盖多行（板书行数 > 4 段上限时由设计端合并）：标题要把本段的行都点出来。
    // 2026-11-26 B7 实录：段 1 含「泰勒斯」「赫拉克利特」两行，标题只写第一行，
    // 老师以为本段只有一行，讲完泰勒斯就跳到下一段的柏拉图，第二行整段没人讲。
    const segmentLabels = items
      .map((itemIndex) => labels[itemIndex])
      .filter((label): label is string => typeof label === 'string' && label.trim().length > 0)
      .map((label) => label.trim());
    const fallbackTitle = segmentLabels.length > 1
      ? segmentLabels.slice(0, 3).join('、').slice(0, 40)
      : segmentLabels[0] || `第 ${seg} 段`;
    const titled = titleList.find((entry) => entry && typeof entry === 'object' && Number((entry as { index?: unknown }).index) === seg) as { title?: unknown } | undefined;
    return {
      index: i + 1,
      title: typeof titled?.title === 'string' && titled.title.trim() ? titled.title.trim().slice(0, 40) : fallbackTitle,
      [perItem.key]: items,
    };
  });
}

/** 没有板书分段时：每个核心知识点一段；再没有就用任务标题兜一段。 */
export function segmentsFromKcs(kcNames: string[], taskTitle: string): LessonSegment[] {
  const names = kcNames.map((name) => String(name || '').trim()).filter(Boolean);
  if (names.length > 0) return names.slice(0, 4).map((title, index) => ({ index: index + 1, title }));
  return [{ index: 1, title: String(taskTitle || '').trim() || '本课内容' }];
}

export function normalizeLessonPhaseState(raw: unknown): LessonPhaseState | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (!isLessonPhase(record.phase)) return null;
  const segments = Array.isArray(record.segments)
    ? record.segments.map((item, index) => normalizeSegment(item, index + 1)).filter((item): item is LessonSegment => !!item)
    : [];
  if (segments.length === 0) return null;
  const profile: LessonProfile = record.profile === 'dialogue'
    ? 'dialogue'
    // P0-6：显式 full 必须被尊重——close repair 会把 compact 升回 full 重开 integrate（3 个检查槽）；
    // 若这里仍按 segments.length<=1 强行压回 compact，integrate 不在 compact sequence 会被重置为
    // build，单段课的 3 槽修复退化成 1 槽（多缺口仍死锁）。只有缺省/compact 时才用段数兜底。
    : record.profile === 'full'
      ? 'full'
      : (record.profile === 'compact' || segments.length <= 1 ? 'compact' : 'full');
  const sequence = sequenceOf(profile);
  const phase: LessonPhase = sequence.includes(record.phase) ? record.phase : 'build';
  return {
    version: 1,
    profile,
    exploratory: record.exploratory === true,
    phase,
    phaseTurns: Math.max(0, Number(record.phaseTurns) || 0),
    totalTurns: Math.max(0, Number(record.totalTurns) || 0),
    segment: Math.min(segments.length, Math.max(1, Number(record.segment) || 1)),
    segments,
    checksInPhase: Math.max(0, Number(record.checksInPhase) || 0),
    phasePassed: record.phasePassed === true,
    segmentDone: record.segmentDone === true,
    passedPhases: Array.isArray(record.passedPhases)
      ? record.passedPhases.filter(isLessonPhase)
      : [],
    challengesUpheld: Math.max(0, Number(record.challengesUpheld) || 0),
    targetedKcs: Array.isArray(record.targetedKcs)
      ? record.targetedKcs.filter((item): item is string => typeof item === 'string' && !!item.trim())
      : [],
    // 随状态持久化的派生缺口（旧课堂没有该字段：读成空数组，下一回合会重新算出）
    ...(Array.isArray(record.gapKcs)
      ? {
          gapKcs: record.gapKcs
            .filter((item): item is string => typeof item === 'string' && !!item.trim())
            .map((item) => item.trim()),
        }
      : {}),
    // 存量课堂没有这几项：按「没推进过」读回，不因缺字段判整份状态失效
    advanceCounts: normalizeAdvanceCounts(record.advanceCounts),
    lastAdvance: normalizeLastAdvance(record.lastAdvance),
    advances: normalizeAdvances(record.advances),
    evidenceGapTurns: Math.max(0, Number(record.evidenceGapTurns) || 0),
    overloadDowngraded: record.overloadDowngraded === true,
    scaffoldFaded: record.scaffoldFaded === true,
    scaffoldReclaimed: record.scaffoldReclaimed === true,
    contractRepairUsed: record.contractRepairUsed === true,
  };
}

function normalizeAdvances(raw: unknown): LessonPhaseAdvance[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-MAX_ADVANCES).map(normalizeLastAdvance).filter((item): item is LessonPhaseAdvance => item !== null);
}

function normalizeAdvanceCounts(raw: unknown): Partial<Record<LessonAdvanceReason, number>> {
  if (!raw || typeof raw !== 'object') return {};
  const counts: Partial<Record<LessonAdvanceReason, number>> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!(ADVANCE_REASONS as readonly string[]).includes(key)) continue;
    const count = Number(value);
    if (Number.isFinite(count) && count > 0) counts[key as LessonAdvanceReason] = Math.floor(count);
  }
  return counts;
}

function normalizeLastAdvance(raw: unknown): LessonPhaseAdvance | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (!isLessonPhase(record.from) || !isLessonPhase(record.to)) return null;
  if (typeof record.reason !== 'string' || !(ADVANCE_REASONS as readonly string[]).includes(record.reason)) return null;
  return {
    from: record.from,
    fromSegment: Math.max(1, Number(record.fromSegment) || 1),
    to: record.to,
    toSegment: Math.max(1, Number(record.toSegment) || 1),
    reason: record.reason as LessonAdvanceReason,
    totalTurns: Math.max(0, Number(record.totalTurns) || 0),
  };
}

/**
 * 学生对「材料/任务本身」发懵的信号：由决策模型判定（`precheck.contentConfusion`），
 * 本模块不再做词面匹配。只用于点名阶段：那里的「不知道」只可能是听不懂课，不可能是答不出题。
 */
export interface LessonPhaseTurnContext {
  /** 本回合之前已有的教师教学回复数（不含开场欢迎语） */
  teachingTurns: number;
  isResume: boolean;
  /** 本回合是检查点作答（卡片提交） */
  isSubmission: boolean;
  /** 本回合作答的代码裁决；非作答回合为 null */
  verdictPassed: boolean | null;
  /** 本回合之前有待答检查点（且本回合不是在提交它） */
  pendingCheckpoint: boolean;
  endIntent: boolean;
  /** 学生明确要求跳过讲解直接练/考 */
  learnerSkipRequested: boolean;
  studentMessage: string;
  /** 决策模型判定学生对当前讲解/材料本身发懵（precheck.contentConfusion）；没有判定即 false */
  learnerConfused?: boolean;
  contract: LessonContract | null;
  /** 本回合之前的证据（作答回合已并入本次作答） */
  evidence: LessonEvidence[];
  segments: LessonSegment[];
  exploratory: boolean;
  /** 认知对话模式（非 exam 拓扑默认开启）：自然对话建构与迁移，不强制弹 3+1 考核题卡 */
  dialogueMode?: boolean;
  /** 本课已出现的教师可见文本 + 板面文字（点名检查用） */
  taughtText: string;
  /** 任务验收标准（收束时让学生对照） */
  acceptanceCriteria: string | null;
  /** 课堂锚（主问题 + 自然过关判据 + 学习者基线） */
  anchor?: LessonAnchor | null;
  /** 本回合是否已强制收口（契约终检额度用尽等） */
  forcedClose?: boolean;
  /**
   * 本课板书的形态：null = 没有板书；segmentCount = 0 = 不能分段的整块板（开课即全图）；
   * segmentCount > 0 = 可分段的板（点名阶段只露行列名骨架）。
   */
  board?: { segmentCount: number } | null;
  /** 课内明确过载/连续挫败信号（触发 full → compact 硬弹性降级） */
  inSessionOverload?: boolean;
  /** 高先验/可加速且无挣扎信号（开课直入 transfer 轻量退场） */
  scaffoldFaded?: boolean;
  /** 学生在检验阶段显式请求“带我理一下/先讲讲”（触发一次性支架临时回收） */
  learnerReclaimRequested?: boolean;
  /** 当前终检状态与已用次数（供 close 阶段判断终检通道是否还能补证；P0-6c） */
  exitTicketState?: ExitTicket | null;
  exitTicketAttempts?: number;
}

export type LessonCheckKind = 'integrate' | 'transfer' | 'audit';

export interface LessonPhaseTurnView {
  state: LessonPhaseState;
  /** 本轮 controls.emitCheckpoint */
  emitCheckpoint: boolean;
  checkKind: LessonCheckKind | null;
  /** 本轮若出题，题目考核的核心知识点（契约缺口按顺序轮转） */
  targetKc: string | null;
  /** 尚无独立证据的核心知识点 */
  gapKcs: string[];
  /** 本课至今一次都没被提到的核心知识点（讲解时必须带到） */
  untaughtKcs: string[];
  /** 板书露到第几段：0 = 只有骨架；segments.length = 全图 */
  revealLevel: number;
  /**
   * 本轮学生屏幕上的板：none 没有板书 / whole 不能分段的整块板（开课即全图）/
   * skeleton 只有行列名 / partial 露到某一段 / full 全图
   */
  boardReveal: 'none' | 'whole' | 'skeleton' | 'partial' | 'full';
  /** 收束阶段走满 CLOSE_TURN_CAP 轮：本轮进入课末终检 / 完成判定 */
  completionDue: boolean;
  /** 给老师的阶段指令（注入本轮载荷尾部） */
  directive: string;
}

function initialLessonPhaseState(
  segments: LessonSegment[],
  exploratory: boolean,
  scaffoldFaded = false,
  dialogueMode = false,
): LessonPhaseState {
  const shouldFade = scaffoldFaded && !exploratory && !dialogueMode;
  const initialAdvance: LessonPhaseAdvance | null = shouldFade
    ? {
        from: 'orient',
        fromSegment: 1,
        to: 'transfer',
        toSegment: segments.length,
        reason: 'scaffold_faded',
        totalTurns: 0,
      }
    : null;
  const profile: LessonProfile = dialogueMode
    ? 'dialogue'
    : (segments.length <= 1 ? 'compact' : 'full');
  return {
    version: 1,
    profile,
    exploratory,
    phase: shouldFade ? 'transfer' : 'orient',
    phaseTurns: 0,
    totalTurns: 0,
    segment: shouldFade ? segments.length : 1,
    segments,
    checksInPhase: 0,
    phasePassed: false,
    segmentDone: false,
    passedPhases: [],
    challengesUpheld: 0,
    targetedKcs: [],
    advanceCounts: shouldFade ? { scaffold_faded: 1 } : {},
    lastAdvance: initialAdvance,
    advances: initialAdvance ? [initialAdvance] : [],
    evidenceGapTurns: 0,
    overloadDowngraded: false,
    scaffoldFaded: shouldFade,
    scaffoldReclaimed: false,
    contractRepairUsed: false,
  };
}

function sequenceOf(profile: LessonProfile): LessonPhase[] {
  if (profile === 'dialogue') return DIALOGUE_SEQUENCE;
  return profile === 'compact' ? COMPACT_SEQUENCE : FULL_SEQUENCE;
}

function enterPhase(state: LessonPhaseState, phase: LessonPhase, segment: number): LessonPhaseState {
  return {
    ...state,
    phase,
    segment,
    phaseTurns: 0,
    checksInPhase: 0,
    phasePassed: false,
    segmentDone: false,
  };
}

function nextPhaseOf(state: LessonPhaseState, phase: LessonPhase): LessonPhase {
  const sequence = sequenceOf(state.profile);
  const at = sequence.indexOf(phase);
  return sequence[Math.min(sequence.length - 1, at + 1)];
}

// 2026-12-17 晚（逆序调查后）：原 `isSubstantiveSummary` 长度>=12 哨兵已删除。
// 它不判语义，却驱动 transfer→close 与 completionDue；现在两个推进都只看机械的回合上限，
// 不再根据学员一句话的长度猜“总结/想结束”。真正的完成语义由教师 control / 独立 judge（P2）负责。

/**
 * 本轮检查考核哪个核心知识点：契约缺口里**还没考过**的第一个（按契约顺序）。
 * 每道检查换一个知识点，证据才铺得开；上一道没过不会让下一道追打同一个点。
 * 同样没考过的里面，**这节课讲到过的优先**——没讲过的点出题就是考没教过的东西；
 * 缺口全都考过了（都在补测）→ 回到第一个缺口。
 */
/**
 * 缺口 = 契约核心 KC 里没有独立证据的那些。
 * 单列成函数，是因为提交小测的那一回合：阶段视图在看到判分之前算过一次 gapKcs，
 * 落库时若照抄，学生刚答对的点仍会挂在「待自测」上（2026-12-12 实测：最后一题答对，
 * 反馈写「已学会」、阶段条仍写「待自测 1 个」）。落库要用判分后的 contractEvaluation 重算。
 */
export function gapKcsFromEvaluation(
  contract: { coreKcs?: Array<{ name: string }> } | null | undefined,
  evaluation: { independentKcs?: string[] } | null | undefined,
): string[] {
  const independent = new Set((evaluation?.independentKcs ?? []).map((name) => name.trim()));
  return (contract?.coreKcs ?? [])
    .map((kc) => kc.name)
    .filter((name) => !independent.has(name.trim()));
}

function pickTargetKc(gapKcs: string[], targetedKcs: string[], taughtText: string): string | null {
  if (gapKcs.length === 0) return null;
  const fresh = gapKcs.filter((name) => !targetedKcs.includes(name));
  return fresh.find((name) => isKcMentioned(name, taughtText))
    ?? fresh[0]
    ?? gapKcs[0];
}

function segmentTitle(state: LessonPhaseState, index: number): string {
  return state.segments.find((segment) => segment.index === index)?.title ?? '';
}

/** 把本次推进的原因记进状态（只留痕，不改任何推进决策）。阶段与分段都没变就不算推进。 */
function recordAdvance(
  state: LessonPhaseState,
  previous: LessonPhaseState,
  reason: LessonAdvanceReason | null,
): LessonPhaseState {
  if (reason === null || (state.phase === previous.phase && state.segment === previous.segment)) return state;
  const advance: LessonPhaseAdvance = {
    from: previous.phase,
    fromSegment: previous.segment,
    to: state.phase,
    toSegment: state.segment,
    reason,
    totalTurns: state.totalTurns,
  };
  return {
    ...state,
    advanceCounts: { ...previous.advanceCounts, [reason]: (previous.advanceCounts[reason] ?? 0) + 1 },
    lastAdvance: advance,
    advances: [...previous.advances, advance].slice(-MAX_ADVANCES),
  };
}

/**
 * 回合开始：算出本轮所处的阶段与给老师的指令。
 *
 * `previous` 为 null 且本课还没开始（teachingTurns === 0）→ 新建；`previous` 为 null 但课已上过若干轮
 * → 返回 null（存量课堂沿用旧节奏，不半路换课型）。
 */
export function resolveLessonPhaseTurn(
  previous: LessonPhaseState | null,
  ctx: LessonPhaseTurnContext,
): LessonPhaseTurnView | null {
  if (!previous) {
    if (ctx.teachingTurns > 0) return null;
    previous = initialLessonPhaseState(
      ctx.segments,
      ctx.exploratory,
      ctx.scaffoldFaded === true,
      ctx.dialogueMode === true,
    );
  }

  let state: LessonPhaseState = { ...previous };
  const skip = ctx.learnerSkipRequested && !ctx.isResume;
  const forcedClose = ctx.forcedClose === true;
  let advanceReason: LessonAdvanceReason | null = null;

  // 契约评估只读取 contract/evidence/teachingTurns，与阶段推进无关：提前算好，供 close 补证判断复用。
  const evaluation = ctx.contract
    ? evaluateLessonContract({ contract: ctx.contract, evidence: ctx.evidence, teachingTurns: ctx.teachingTurns })
    : null;
  const coreKcs = (ctx.contract?.coreKcs ?? []).map((kc) => kc.name);
  const gapKcs = gapKcsFromEvaluation(ctx.contract, evaluation);
  const untaughtKcs = coreKcs.filter((name) => !isKcMentioned(name, ctx.taughtText));

  const advanceFrom = (phase: LessonPhase): LessonPhaseState => {
    const next = nextPhaseOf(state, phase);
    return enterPhase(state, next, state.segment);
  };

  if (ctx.forcedClose) {
    state = enterPhase(state, 'close', state.segment);
    advanceReason = 'forced_close';
  } else if (!ctx.isResume && ctx.endIntent && state.phase !== 'close') {
    state = enterPhase(state, 'close', state.segment);
    advanceReason = 'end_intent';
  } else if (
    !ctx.isResume
    && state.profile === 'dialogue'
    && state.phase !== 'close'
    && gapKcs.length > 0
    && (Number(state.evidenceGapTurns) || 0) >= EVIDENCE_GAP_CLOSE_TURNS
  ) {
    // 证据缺口专用收束（2026-12-19）：dialogue 用对话独立证据；连续多轮没有新增证据时不无限聊，
    // 转入 close 由老师做“待验证点 + 下节怎么办”的收束。met 仍由合同如实计算，绝不伪造。
    state = enterPhase(state, 'close', state.segment);
    advanceReason = 'evidence_gap_cap';
  } else {
    if (!ctx.isResume && ctx.inSessionOverload === true && state.profile === 'full' && !state.overloadDowngraded) {
      state = { ...state, profile: 'compact', overloadDowngraded: true };
      if (state.phase === 'integrate') {
        state = enterPhase(state, 'transfer', state.segments.length);
        advanceReason = 'overload_downgrade';
      } else if (state.phase === 'audit') {
        state = enterPhase(state, 'close', state.segments.length);
        advanceReason = 'overload_downgrade';
      }
    }
    if (advanceReason !== 'overload_downgrade') {
      // 原 Issue 409：close 阶段契约未达，且终检通道已不能再补证（已通过但仍缺 KC /
      // 失败次数用尽 / 超时一直发不出题）→ 一次性重开补证，避免 close 不可逆锁死。
      // 2026-12-22：dialogue 没有终检槽位，但硬契约门后 close+met=false 会让学员卡在
      // 「老师已收束 / 本节还差练习」——允许同样的一次补证重开（只修一次），
      // 让「继续练习」真的能再开一轮；不会无限循环。
      const exitTicketUnavailable = state.profile === 'dialogue' || (
        ctx.exitTicketState?.status === 'passed'
        || (ctx.exitTicketState?.status === 'failed'
          && (Number(ctx.exitTicketAttempts) || 0) >= MAX_EXIT_TICKET_ATTEMPTS)
        || (ctx.exitTicketState == null && state.phaseTurns >= CLOSE_TURN_CAP + 1)
      );
      const needsContractRepair = state.phase === 'close'
        && state.contractRepairUsed !== true
        // 2026-12-16：过载降级是系统主动放宽课内负荷的合法信号——不能再借 close 补证把
        // 已降为 compact 的课升回 full（会重新加回 integrate/audit 检查槽，抵消负荷保护），
        // 也不再重开 transfer。由 lesson-contract 的过载放宽口径 + finalize 门同源认账。
        && state.overloadDowngraded !== true
        && ctx.contract != null
        && evaluation != null
        && evaluation.met === false
        && ctx.exitTicketState?.status !== 'pending'
        && exitTicketUnavailable
        && !ctx.isResume
        && !ctx.endIntent
        && !ctx.forcedClose
        && state.totalTurns < LESSON_PHASE_TURN_CAP;
      if (needsContractRepair) {
        // 缺口 >1 个 KC（compact 只有 1 个 transfer 检查槽）时升回 full 并重开 integrate：
        // integrate→transfer→audit 共 3 个检查槽；否则只重开 transfer。contractRepairUsed
        // 保证只发生一次（之后必停在 close），不会无限循环。过载降级的课不走本分支（见上）。
        const neededKcs = new Set([...(evaluation!.missingKcs || []), ...gapKcs]);
        const escalateToFull = state.profile === 'compact' && neededKcs.size > 1;
        const repairEntry: LessonPhase = escalateToFull ? 'integrate' : 'transfer';
        state = {
          ...enterPhase(state, repairEntry, state.segments.length),
          ...(escalateToFull ? { profile: 'full' as const } : {}),
          contractRepairUsed: true,
        };
        advanceReason = 'contract_repair';
      } else if (state.phase === 'orient') {
        // 困惑不消耗点名的唯一一轮：学生说「不知道/啥意思」时先在点名里把材料摆出来，
        // 下一轮再进入建构（最多多留一轮，phaseTurns>=2 强制推进，避免卡在点名）。
        if (!ctx.isResume
          && (skip
            || state.phaseTurns >= 2
            || (state.phaseTurns >= 1 && ctx.learnerConfused !== true))) {
          // 原因在改写 state 之前取：enterPhase 会把 phaseTurns 清零
          advanceReason = skip ? 'learner_skip' : (state.phaseTurns >= 2 ? 'orient_cap' : 'orient_done');
          state = skip
            ? enterPhase(state, state.profile === 'compact' || state.profile === 'dialogue' ? 'transfer' : 'integrate', state.segments.length)
            : enterPhase(state, 'build', 1);
        }
      } else if (state.phase === 'build') {
        const holdNoviceCompact = state.profile === 'compact'
          && ctx.anchor?.learnerBaseline === 'novice'
          && state.phaseTurns < 2;
        if (!ctx.isResume && skip) {
          state = enterPhase(state, state.profile === 'compact' || state.profile === 'dialogue' ? 'transfer' : 'integrate', state.segments.length);
          advanceReason = 'learner_skip';
        } else if (!ctx.isResume && !holdNoviceCompact && (state.phaseTurns >= BUILD_SEGMENT_TURN_CAP || state.segmentDone)) {
          // 模型自己说「讲完了」记 segment_done（它的主动收段）；没说讲完却到了回合上限才是被推走
          advanceReason = state.segmentDone ? 'segment_done' : 'segment_cap';
          state = state.segment < state.segments.length
            ? enterPhase(state, 'build', state.segment + 1)
            : advanceFrom('build');
        }
      } else if (state.profile === 'dialogue' && state.phase === 'transfer') {
        // 认知对话模式的迁移阶段：在自然对话里完成 1–2 轮新情境迁移/反例碰撞后自然收束，不走强制题卡
        if (state.totalTurns >= LESSON_PHASE_TURN_CAP) {
          state = enterPhase(state, 'close', state.segments.length);
          advanceReason = 'turn_cap';
        } else if (
          !ctx.isResume
          && (
            state.phaseTurns >= 3
            || (state.phaseTurns >= 2 && evaluation?.depthCheckMet !== false)
          )
        ) {
          // 2026-12-24 R22：迁移阶段满 2 轮但有契约要求边界/反例证据且尚未取得（depthCheckMet:false）时
          // 不滑过 transfer：最多再等 1 轮（phaseTurns>=3 兜底推进，仍受 LESSON_PHASE_TURN_CAP 约束），
          // 防止死循环也不把「没做边界辨析」当过关。
          advanceReason = 'segment_done';
          state = advanceFrom('transfer');
        }
      } else if (CHECK_PHASES.includes(state.phase)) {
        if (state.totalTurns >= LESSON_PHASE_TURN_CAP) {
          state = enterPhase(state, 'close', state.segments.length);
          advanceReason = 'turn_cap';
        } else if (
          !ctx.isResume
          && !ctx.isSubmission
          && !ctx.pendingCheckpoint
          && !state.scaffoldReclaimed
          && (
            (state.phase === 'transfer' && state.scaffoldFaded === true && state.checksInPhase >= 1 && !state.phasePassed)
            || ctx.learnerReclaimRequested === true
          )
        ) {
          state = {
            ...enterPhase(state, 'build', state.segments.length),
            profile: 'compact',
            scaffoldFaded: false,
            scaffoldReclaimed: true,
          };
          advanceReason = 'scaffold_reclaimed';
        } else if (!ctx.isResume && !ctx.isSubmission && !ctx.pendingCheckpoint && (state.phasePassed || state.checksInPhase >= 1)) {
          // 提交轮（反馈轮）仍留在本阶段：通过与否都在反馈之后、下一回合开始时才推进
          advanceReason = state.phasePassed ? 'check_passed' : 'check_attempted';
          state = advanceFrom(state.phase);
        }
      }
    }
  }

  if (!forcedClose && state.phase !== 'close' && state.totalTurns >= LESSON_PHASE_TURN_CAP) {
    state = enterPhase(state, 'close', state.segments.length);
    advanceReason = 'turn_cap';
  }
  state = recordAdvance(state, previous, advanceReason);

  const segmentCount = state.segments.length;
  const inCheck = CHECK_PHASES.includes(state.phase) ? state.phase as LessonCheckKind : null;
  const emitCheckpoint = state.profile !== 'dialogue'
    && inCheck !== null
    && state.checksInPhase === 0
    && !ctx.isSubmission
    && !ctx.isResume
    && !ctx.pendingCheckpoint
    && !ctx.endIntent;
  const targetKc = emitCheckpoint ? pickTargetKc(gapKcs, state.targetedKcs, ctx.taughtText) : null;

  const revealLevel = state.phase === 'orient'
    ? 0
    : state.phase === 'build'
      ? Math.max(1, state.segment)
      : segmentCount;

  const boardReveal: LessonPhaseTurnView['boardReveal'] = !ctx.board
    ? 'none'
    : ctx.board.segmentCount <= 0
      ? 'whole'
      : revealLevel === 0
        ? 'skeleton'
        : revealLevel >= ctx.board.segmentCount
          ? 'full'
          : 'partial';

  // 只有机械的收束轮数上限：close 阶段走满 CLOSE_TURN_CAP 轮才 completionDue。
  // 不再从学员消息长度推导“已经给出总结”。
  const completionDue = state.phase === 'close' && state.phaseTurns >= CLOSE_TURN_CAP;

  const directive = buildDirective(state, {
    inCheck,
    emitCheckpoint,
    targetKc,
    gapKcs,
    untaughtKcs,
    ctx,
    completionDue,
    boardReveal,
    depthCheckMet: evaluation?.depthCheckMet !== false,
  });

  return {
    state,
    emitCheckpoint,
    checkKind: inCheck,
    targetKc,
    gapKcs,
    untaughtKcs,
    revealLevel,
    boardReveal,
    completionDue,
    directive,
  };
}

function buildDirective(
  state: LessonPhaseState,
  params: {
    inCheck: LessonCheckKind | null;
    emitCheckpoint: boolean;
    targetKc: string | null;
    gapKcs: string[];
    untaughtKcs: string[];
    ctx: LessonPhaseTurnContext;
    completionDue: boolean;
    boardReveal: LessonPhaseTurnView['boardReveal'];
    /** 本课契约的 R22 深度闸是否已过（无闸/无契约 = true）；false 时 transfer 指令必须要求一次反例/失效条件追问。 */
    depthCheckMet: boolean;
  },
): string {
  const { inCheck, emitCheckpoint, targetKc, gapKcs, untaughtKcs, ctx, completionDue, boardReveal, depthCheckMet } = params;
  const head = `【课堂阶段】${lessonPhaseLabel(state.phase)}${state.phase === 'build' ? ` · 第 ${state.segment}/${state.segments.length} 段` : ''}`;
  const segmentNames = state.segments.map((segment) => `「${segment.title}」`).join('');
  const segmented = boardReveal === 'skeleton' || boardReveal === 'partial' || (boardReveal === 'full' && (ctx.board?.segmentCount ?? 0) > 0);
  // 指板用语跟着学生屏幕上真实有什么走：没板不许提「板」，整块板不说「这一行刚露出」
  const where = boardReveal === 'none'
    ? '本课没有板书：不要提「板/图/看上面」。'
    : segmented
      ? '板上是按行分段的表：没露出的行在屏幕上是空的，不要指、不要提前讲。'
      : '板上是一整块图（不按段露出）：指板只指本段对应的部位，其它部位不要展开。';

  if (state.phase === 'orient') {
    if (state.profile === 'dialogue') {
      const anchor = ctx.anchor;
      const anchorLine = anchor?.mainQuestion ? `本节核心主题：「${anchor.mainQuestion}」。` : '';
      if (ctx.learnerConfused === true) {
        return [
          head,
          anchorLine,
          '【认知对话·先讲透再聊】学生现在对背景或问题本身没储备、发懵。**本轮严禁再追问、严禁抛选择题或让人盲猜！**',
          '本轮先当一个耐心的真人好老师，用 4–6 句大白话做三件事：',
          '① 先说清**为什么要学这件事**——它在整门学科/现实生活里解决什么真困惑（给足意义感，不要上来就拆零碎例句）；',
          '② 直接把本节最核心的一个道理或概念讲清楚，配 1 个贴近生活的小例子帮他建立画面感；',
          '③ 收尾只留一句**零压力的轻松确认**（如「这层意思听下来顺一些了吗？哪块觉得抽象随时说」），不要立刻出题考他。',
          '本轮对话自足，不要指着左边板书说「看图/看那个圆/看虚线」。',
        ].filter(Boolean).join('\n');
      }
      return [
        head,
        anchorLine,
        '【认知对话·立意引入】不要上来就考学生或甩一堆零碎例句让人盲猜，也不要照念后台知识点短标签。',
        '用 4–6 句自然平实的中文完成三件事：',
        '① **先立意义与全局位置**：用 1–2 句大白话讲清本节在整门学问里回答什么核心问题、搞懂它对看懂现实有什么用；',
        '② **直接给出第一块扎实的讲解与具象例子**：把核心视角先亮出来讲清（零基础学习者需要储备，不要藏着机制逼着猜）；',
        '③ **温和开启对话**：收尾抛一个零压力、好开口的开放式聊点（如「说到这儿，你脑子里有没有浮现一个类似的场景，或者哪一点让你觉得有点意外？」），不要用二选一猜题或审讯式追问。',
        '本轮对话自足，不强制依赖左侧板书，更不得编造板上没有的图形/连线。',
      ].filter(Boolean).join('\n');
    }
    if (ctx.learnerConfused === true) {
      // 困惑回退（2026-11-27 真课）：学生说「我都不知道是什么事情啊」，老师给完背景仍在问
      // 「没有连接词还有没有结论」这种抽象题——他连要拆的句子都没见过。本轮不考预测，
      // 先把材料里第一组逐字摆出来，再用大白话给一个不需要术语的判断动作。
      return [
        head,
        '学生这句话是在说「材料/任务本身没听懂」，不是在答题。本轮不推进到建构，也不考预测。',
        '本轮只做三件事：',
        '① 先把本课材料里要判断的那一组**逐字**摆出来（只摆第一组，后面的组先别倒出来）；确实没有可摆的原文时，才用一句大白话讲清：谁在跟谁争什么。',
        '② 用一句白话把这个任务翻译成本轮动作：一句话里，有的话是**结论**（说这话的人想让你信的那句），有的话是**前提**（拿来撑它的）。不要一上来堆「论证骨架/前提结论」这些术语。',
        '③ 只问一个不需要术语、看得着材料的判断：「这两句里，哪一句是在给另一句撑腰？」或「去掉哪一句，另一句就站不住？」——不要问「没有连接词还有没有结论」这种离开材料的抽象题。',
        '4–6 句；不出小测、不讲机制、不亮答案。',
      ].join('\n');
    }
    const anchor = ctx.anchor;
    const isNovice = anchor?.learnerBaseline === 'novice';
    const anchorLine = anchor
      ? `本节主问题：「${anchor.mainQuestion}」。${isNovice ? `学生未接触过本材料/零基础${anchor.baselineNote ? `（${anchor.baselineNote}）` : ''}：先用 2–3 句大白话交代背景语境（作者在解决什么问题、本节在全篇的起点位置），不要假设他看过原书/学过前序概念。` : ''}`
      : '';
    return [
      head,
      anchorLine,
      '本轮只做三件事（教师主导领读：先立语境与指路，不讲机制）：',
      `① 先用一句话接住学生这句话，不展开讲"为什么"；禁止把后台短标签（如「还原某根据」）当口号念出来，**禁止把后台验收标准当考纲清单逐条念给学生**（如「这节要做的就两件事：一是…二是…至少一个具体依据」）；若本课带材料，明确指明「现在先只看哪一句/哪一小段」，由你带着走，不要让零基础学生对着整段原文自己摸；`,
      boardReveal === 'none' ? '本课没有板书：不要提「板/图/看上面」。' : '',
      boardReveal === 'skeleton'
        ? `② 板上现在只有行列名的空骨架（格子会随讲解一行一行填上）：对着行列名把本课的几个部件点名——${segmentNames}，只说名字和它们在板上的位置，不讲谁产生谁、谁决定谁；`
        : boardReveal === 'none'
          ? `② 把本课的几个部件点名：${segmentNames}——只说名字，不讲谁产生谁、谁决定谁；`
          : `② 板上已是全图：逐个指认本课的几个部件——${segmentNames}——只说名字和位置，不讲它们之间的关系；`,
      boardReveal === 'whole' || boardReveal === 'full'
        ? '③ 抛一个聚焦的开放式思考问题（只问板上读不出来的关系或作者意图，不要问板上已经写明的事实——那是查表，不是思考；不要用「猜错没关系：是A还是B」式送分二选一）。'
        : '③ 抛一个聚焦的开放式思考问题，让学生用自己的话先说第一反应（这是用来打开思路的，不是检测；不要用「猜错没关系：是A还是B」式送分二选一）。',
      '本轮不出小测、不讲机制、不亮结论；4–6 句。',
      '不要把上一句刚讲明的关系，换一个同义问法再问一遍（2026-11-27 真课：「后面那半句是被理由撑着的，还是拿来撑别人的？」——上一行刚说完「后面那半句是他想让你认下的」）。要问就问一个需要新判断的对象：材料里的另一组、换一个说法、或换个条件。',
      state.overloadDowngraded === true
        ? '【负荷保护已生效】学生当前认知负荷偏高：本轮只推极小一步，用最直白的例子托住，不叠加新概念、不连环追问。'
        : '',
    ].filter(Boolean).join('\n');
  }

  if (state.phase === 'build') {
    if (state.profile === 'dialogue') {
      const title = segmentTitle(state, state.segment);
      const anchorCue = ctx.anchor?.mainQuestion ? `本节核心主题：「${ctx.anchor.mainQuestion}」。` : '';
      const dialogueStallGuard = (state.phaseTurns >= 2 || (state.advanceCounts.segment_cap ?? 0) >= 1 || (Number(state.evidenceGapTurns) || 0) >= 3)
        ? '【防原地打转】本段或前段已连续聊了多轮：严禁把之前列过的要点清单再重背一遍，也严禁换壳重复同一句式的追问；如果学习者已经用自己的话抓住了核心机制，当轮直接认可并设 `control.segmentDone=true` 推进到下一段/迁移，或者切入一个真正全新的角度，把节奏往前推。'
        : '';
      return [
        head,
        `本段聚焦：「${title}」`,
        anchorCue,
        ctx.learnerConfused === true
          ? '【学生刚说没明白/不知道】先接住他的困惑，放慢节奏换一个更贴近日常生活的比喻或例子把这一块**彻底讲透**（5–8 句）。**本轮严禁讲完立刻又抛一道新题/新例句考他！** 收尾只需温柔确认「这样顺一点了吗，还是哪一步还有点绕？」，把呼吸感还给学习者。'
          : '① **扎实讲透、每轮有新增量**：用 5–8 句自然流畅的话，把本段的核心道理、为什么会这样、以及它跟现实生活的联系讲明白（零基础时把背景铺足，不要 2 句话草草收尾就甩题）；前面已经列过的框架清单不再整份复述，只抓本轮的新支点；',
        ctx.learnerConfused === true
          ? ''
          : '② **自然对话，不审讯、不做自答填空**：不要把问题变成套模板过堂、伪二选一或先讲完结论再留明显填空；结合生活现象或真实分歧轻轻抛出一个有思考价值的问题，如果本段刚讲完一个大块道理，也可以以一句轻松的确认收尾。',
        dialogueStallGuard,
        '本轮对话自足：不要硬指左侧板书，更严禁提及板上不存在的圆、虚线或格子；不出小测（emitCheckpoint=false）。',
        untaughtKcs.length > 0 && state.segment >= state.segments.length
          ? `这是最后一段探讨，若前面还没自然聊到，请把「${untaughtKcs.join('、')}」融进讲解里带清。`
          : '',
        '学生仍在追问或还没听懂本段时 control.segmentDone 设 false（留在本段讲透再走）；学生已用自己的话抓到核心意思或本段已聊透时，果断设 true 往前推进。',
      ].filter(Boolean).join('\n');
    }
    const title = segmentTitle(state, state.segment);
    const rowsInSegment = state.segments[state.segment - 1]?.rows?.length ?? 0;
    const nextTitle = state.segment < state.segments.length ? segmentTitle(state, state.segment + 1) : '';
    const lastSegment = state.segment >= state.segments.length;
    // 每段收尾的学生动作按段轮转（2026-11-26 真课实录）：原来三段都写「用自己的话复述这一段」，
    // 模型照着连问三次「你用自己的话说一遍：X 这一行在回答什么问题」——同一动作逐行过堂，
    // 学生只是在换台词重复同一件事。预测 → 复述 → 换例判断，三种动作用在不同段上。
    const isNovice = ctx.anchor?.learnerBaseline === 'novice';
    const preferOpenBuild = !isNovice || state.segment > 1 || ctx.studentMessage.trim().length >= 16;
    const askAction = lastSegment
      ? '给一个本课材料里换个对象或条件的小例子，让他判断这一步还成不成立；'
      : state.segment % 3 === 1
        ? `猜下一段「${nextTitle}」会怎样——${preferOpenBuild ? '让他用自己的话先预判关键条件或转折，不要给送分二选一' : '给一个有真实分歧的简短预判或开放小问，让他先说，再讲'}；`
        : state.segment % 3 === 2
          ? '让他用自己的话把这一段压成一句（限一句，不超过 30 字）；'
          : '给一个换了对象或条件的小例子，让他判断这一步还成不成立；';
    const anchorCue = ctx.anchor?.mainQuestion
      ? `本节要帮学生真正搞懂「${ctx.anchor.mainQuestion}」。`
      : '';
    return [
      head,
      `本段：「${title}」${boardReveal === 'partial' ? '——板上这一轮刚露出这一段。' : ''}`,
      anchorCue,
      where,
      `① 讲清本段：每句话只指一个格子或一个元素，指板时用板上写着的行列名原文（不说"第几行/第几列"），${isNovice ? '4–7 句（学生零基础，先把材料原句的来龙去脉和为什么这样讲透，不要两句话敷衍抛题）' : '3–5 句'}；`,
      rowsInSegment > 1
        ? `本段板书上有 ${rowsInSegment} 行（${title}）：按板的行序逐行讲到（每行 2–3 句），这 ${rowsInSegment} 行都讲完再停——不要只讲第一行就跳到下一段，也不要留下某一行没人讲。`
        : '',
      `② 讲完就停，让学生做一个动作：${askAction}`,
      '不要用同义问法重复上一轮已经问过/已经讲明的关系；学生答对后直接推进到下一段或换一个新对象，不要原地换个说法再考一遍。',
      '不讲后面的段、不提前给后面段的答案、不出小测（本轮 emitCheckpoint=false）、不改写板上的行列名。',
      // 2026-11-26 外审（Case B3 第 8/14 回合）：同一行先写成「可感事物为何如此」、正文又说成
      // 「什么才算真正存在」，学生照板书答反而被判错。板上那一格就是本课唯一口径。
      '本段对外的判断口径，必须与你写进板上那一格的文字一致；不得在正文里换第二套说法。',
      // 2026-11-26 学科外审（A 节）：板上的格子是对的（丙酮酸 + H₂O → CO₂ + [H]），但讲解为了
      // 「讲得通俗」自创了「水接住碳和氢」这种材料里没有的机制。讲解的因果只能用板上已露出的
      // 反应物/产物/场所与材料原文衔接，不得自创比喻机制或课本没有的反应。
      '讲机制只用板上这一行写着的反应物、产物、场所和材料原文做衔接；不得为了讲得通俗自创比喻性机制，或增加材料里没有的反应与因果。',
      // 只有最后一段才点「还没讲到的核心点」：第一段就把全部知识点列成「必须讲到」会把整课挤进一段
      untaughtKcs.length > 0 && lastSegment
        ? `这是最后一段。以下核心点整节课还没被提到，本段讲解必须带到：${untaughtKcs.join('、')}。`
        : '',
      '学生岔开提问导致本段没讲完时 control.segmentDone 设 false；本段讲完了设 true。',
      state.overloadDowngraded === true
        ? '【负荷保护已生效】学生当前认知负荷偏高：本轮只推极小一步，用最直白的例子托住，不叠加新概念、不连环追问。'
        : '',
      state.scaffoldReclaimed === true
        ? '【支架临时回收】学生跳过讲解直测时暴露了盲区：本轮只针对刚暴露的卡点做 1 轮精准微补（不从头重讲），补完立刻交回检验。'
        : '',
    ].filter(Boolean).join('\n');
  }

  if (state.profile === 'dialogue' && state.phase === 'transfer') {
    const transferStallGuard = (state.phaseTurns >= 2 || (Number(state.evidenceGapTurns) || 0) >= 3)
      ? '【防循环推进】已经聊了多轮，严禁再复述前面列过的要点清单，也严禁换个外壳重复问同一套模板问题；如果学习者已经用自己的话点出了关键机制或分歧，直接认可并记入掌握证据，不抠字眼。'
      : '';
    return [
      head,
      '【认知对话·迁移碰撞】本轮不弹题卡、不做判卷（emitCheckpoint=false）。',
      '用自然聊天口吻，把刚建立的核心视角带进一个贴近生活/文本的新情境，或者抛出一个常见误解/反例，请学习者用自己的话谈谈他怎么看、依据是什么。',
      depthCheckMet
        ? '若学生已经给出了有理有据的解释或迁移，先正面肯定他看清了哪一层，再顺势回应或轻轻追问一个边界视角；不要把对话变成选择题考试。'
        : '【R22 深度闸未过·本轮硬要求】先看学生本轮原话：如果他已经用自己的大白话讲清了关键对照、失效条件或为何片面说法站不住，当轮直接正面肯定并记 `verdict: pass` + `depthCheck:{passed:true}`（重语义不抠字眼）；若目前只有表层表态或复述、尚未触及边界，本轮只抛出 1 个真正有思考张力的反例或失效条件让其自己判断（不重背旧清单、不做自答填空），禁止在未触及边界时直接宣布收束课堂。不要把对话变成选择题考试。',
      transferStallGuard,
    ].filter(Boolean).join('\n');
  }

  if (inCheck) {
    const target = targetKc ? `conceptName 填「${targetKc}」` : 'conceptName 填本题考核的核心知识点';
    if (ctx.isSubmission) {
      return [
        head,
        ctx.verdictPassed === true
          ? '代码裁决：答对。第一句明确肯定这题答对了，并点出他做对的那一步；不再出新题、不追加追问（下一阶段再继续）。1–3 句。'
          : ctx.verdictPassed === false && ctx.pendingCheckpoint
            ? '代码裁决：没答对（这道题还在卡片上，可以再答一次）。第一句先给裁决，然后只给一条线索——指向板上的具体位置或推理的第一步，不说出答案；请他在卡片上再答一次。不要把同一道题再贴一遍。'
            : '代码裁决：没答对（重答次数已用完）。第一句先给裁决，然后把正确答案和依据讲透——这一轮可以明说哪个对、为什么，不要只点一半让学生再猜；本轮不出新题。',
      ].join('\n');
    }
    if (ctx.pendingCheckpoint) {
      return [
        head,
        '有一道题还在等他答。他若在质疑这道题：先复述他的质疑 → 明确判定是「题出错了 / 表述有歧义 / 他推理有误」→ 说清理由 → 按判定处理：'
        + '题错或有歧义时输出 control.voidCheckpoint=true，承认这题不算，并把他的质疑当作比答对更值钱的表现；他推理有误时指出错在哪一步，请他再答一次。'
        + '不得原题重问，不得只表扬不处理。他只是没答：一句话请他先答这道题，不展开新内容。',
      ].join('\n');
    }
    if (!emitCheckpoint) {
      return `${head}\n本轮不出新题：简短承接学生这句话，然后请他准备好进入下一环节。`;
    }
    // 整合题只问一件事（2026-11-26 真课实录）：原来出的是「把这几段连成一条线，讲给没学过的人听」
    // 这种多问句口述任务，答案键却是逐组关键词匹配——学生只答其中一问（实录：「线粒体内膜」）
    // 被判负，老师还得猜他错在哪，于是凭空纠正了一个他没说过的说法。改成单问句、答案一句话可承载，
    // 关键词只收「一句话正确回答必然会写到的词」，判分口径与题目形态对齐。
    const variants: Record<LessonCheckKind, string> = {
      integrate: state.exploratory
        ? `出 control.checkpoint：type=short_answer，只问一件事——从这几段里挑两段，判断它们是不是在回答同一个问题（点明是哪两段 + 一句判断依据）。题干只留一个问号，不要把几段挨个问一遍。expectedKeywords 给 2–3 组，每组只放这句判断必然会写到的词（同义写法用 | 并列）。本次整合只讲「每条各自在回答什么问题」，不要用「从 A 到 B 一路变/进步」的叙事（除非材料本身就是时间线）——几条并列的说法不要硬排成演变。`
        : `出 control.checkpoint：type=short_answer，只问一件事——挑一条能横跨两段的因果，问「为什么」或「如果缺了这一段，后面哪一步就立不住」，让他一两句话回答（对着板上的全图）。题干只留一个问号，不要「先…再…最后…」式多问。expectedKeywords 给 2–3 组，每组只放一句正确回答必然会写到的词（同义写法用 | 并列）——他这一句话要能全中。`,
      transfer: '出 control.checkpoint：给一个本课没出现过的新情境（换对象/装置/条件，不换知识点），让学生用刚建的口径自己判断并说明依据——选择题或简答均可，简答要成句解释。题干必须自包含（条件写全），答案不能从板上一眼读走。若出选择题：正确选项禁止把刚讲过的原话整句照抄，干扰项必须是常见误解或表面混淆，禁止用一眼就能排除的荒谬/态度评判选项（如「素质低/骂人」）。涉及同位素标记/守恒类的题：写清时间尺度（如「短时间内」），并确认答案不会因为二次参与而翻案（例：¹⁸O 生成的水可再作为反应物进入下一段）。',
      audit: '出 control.checkpoint：给一句本课常见的错误说法（可取自本课出现过的误区），让学生"指出错在哪、依据是什么"——简答，或"下面哪个说法有问题"的选择题。学生挑对要明确肯定：能看出说法哪里不成立，比答对一道题更值钱。',
    };
    return [
      head,
      `本轮出 1 道题，${target}。`,
      // Meno 闸：点名的知识点整节课没讲到就不能直接考——先把判断依据给足
      targetKc && untaughtKcs.includes(targetKc)
        ? `注意：「${targetKc}」这节课还没讲到。出题前先用一两句话把这个点讲清（给出判断依据），再出题；不得考没教过的点。`
        : '',
      variants[inCheck],
      // 2026-11-26 外审（Case B3 第 12 回合）：整合题问「为什么前面的答法答不下去了」，
      // 答案键只有「构成 / 含义」两个名词标签——学生把两个词写出来就被判对，因果论证没发生。
      inCheck === 'integrate'
        ? 'expectedKeywords 里至少有一组必须是关系或因果词（如「答不下去|对不上|不成立」「因此|所以|换成…就」），不能全是名词标签——只报两个名词不算回答了「为什么」。'
        : '',
      // 2026-12-07 真人测试（校内学业 场景二）：题问「哪一步立不住、为什么」，学生把
      // 「交点条件→提供两个根→交点式才成立」这条因果答全了，却因没顺带说「只剩 a」被判
      // 「缺少关键要点」——要点超出了题干所问。要点只能覆盖题干直接要的那一问。
      'expectedKeywords 只覆盖题干直接问的那一件事：问「哪一步立不住/为什么」，就只收「缺这一环 → 该步不成立」的因果要点，不要把「因此还剩几个未知数/哪种设法更省事」这类**延伸结论**也写成要点——学生答全了所问、只是没顺带讲延伸，不该判负。',
      'reply 只写一两句引入（不复述题面、不重复 control.checkpoint.question 里的任何一句、不列选项、不先讲答案）。',
      state.scaffoldFaded === true && (inCheck === 'transfer' || inCheck === 'audit')
        ? '【支架退场模式】学生具备较高先验基础：把主导权交给他自己给出判断或反例，少铺垫、不代答；若暴露盲区再精准微补。'
        : '',
    ].filter(Boolean).join('\n');
  }

  // close
  /* 2026-12-24 真课走查（阶段 3-2）：门禁判「老师已收束，但还差 1 个学习目标」并让学员点「继续练习」；
     同一屏老师却回「这节课到这里收尾，不再另出新题了」——门禁承诺了一个老师被指令禁止提供的动作。
     根因：completionDue 分支无条件写「不要再追加别的问题」，与契约缺口无关。收束指令必须看缺口：
     有缺口时老师要接住「继续练习」并给出针对该点的新题；没有缺口时才允许关门。
     这不是给某个 case 打补丁——判据是阶段状态里的 gapKcs（尚无独立证据的核心点），任何课都同一口径。 */
  const gapPracticeLine = gapKcs.length > 0
    ? `本课还有核心点没拿到独立证据：${gapKcs.join('、')}。系统会把「继续练习」的请求原样转给你：学生要继续练这个点，就必须给一道针对它的问题（换情境、不换知识点），不得回「不再出题 / 课就停在这儿 / 收在这儿」这类关门话；他答到位就当场认下这个点。`
    : '';
  /* 2026-12-24 走查（阶段 2-1）：16 条教师回复里道别 5 次，收束后仍连走 7 轮。收束阶段本来可以跨多个回合等学生收尾，
     但指令没有告诉模型「道别已经说过」。这里按阶段状态（close 已走几轮）给模型一个事实：前面的轮次里已经道别过；
     本轮别再重复道别，只回他这一轮说的内容。不是对输出做关键词拦截（那是无效的），是补上模型缺的那条状态。 */
  // 有缺口时缺口优先：老师要接住「继续练习」出题，不能被「别再追加」压住。
  const closeAlreadySaidLine = state.phaseTurns >= 1 && gapKcs.length === 0
    ? `前面的 ${state.phaseTurns} 轮已经在收束，道别/收尾的话已经说过。本轮不要再换一种说法重复道别（如「课就停在这儿 / 收尾 / 到这儿」）；只回应他刚才这一句，认下说对的一处、纠正偏的一处，说完就停，不追加新任务。`
    : '';
  if (completionDue) {
    return [
      head,
      gapKcs.length > 0
        ? '收束阶段已到但仍有核心学习目标缺独立证据：用 1–2 句回应当前掌握情况，不要宣布任务完成或用「不再出题」关门。'
        : '收束阶段已到：用 1–2 句回应（点出最扎实的一处、最该再练的一处），然后照系统安排进行结课（如附带终检题，不要再追加别的问题）；不要自己宣布任务完成。',
      gapPracticeLine,
      closeAlreadySaidLine,
    ].filter(Boolean).join('\n');
  }
  // 学生要离开（结束意图）：不要再要求总结/作答（2026-11-26 A5 实录：学生说「今天就到这里，谢谢」，
  // 老师给了悬题的答案后仍要求「用三句话把主线说一遍」——对方的请求是下课，不是练一句）。
  if (ctx.endIntent) {
    return [
      head,
      ctx.pendingCheckpoint
        ? '学生要下课了，还有一道题没答：用一两句话直接给出正确答案与依据（不要求他再答、不再贴题面），再把「带走的一句」讲完。'
        : '',
      '不要再要求他做总结、答题或补一句复述；一句话回应本课最扎实的一处，给一句带得走的判据 + 一个具体下一步，干净收束。',
      '不要自己宣布任务完成。',
    ].filter(Boolean).join('\n');
  }
  if (state.profile === 'dialogue') {
    return [
      head,
      '【认知对话·自然收束】邀请学习者用自己的话说说这节课最受启发的一个视角，或者还有哪处想接着追问；不念验收标准清单，不发选择题终检。',
      '老师不代答、不补充长篇讲义；等学习者说完后温和收口。',
      gapPracticeLine,
      closeAlreadySaidLine,
    ].filter(Boolean).join('\n');
  }
  const criteriaLine = ctx.anchor?.criteria?.length
    ? ctx.anchor.criteria.map((c) => c.text).join('；')
    : (ctx.acceptanceCriteria ? ctx.acceptanceCriteria.slice(0, 80) : '');
  return [
    head,
    `让学生自己收：用 3 句话说清本课主线，对照验收标准${criteriaLine ? `（${criteriaLine}）` : ''}说哪条做到了、哪条还没有，再给一个下一步。`,
    '老师不代答、不补充讲解、不发小测（结课另有终检）。',
    // 2026-11-26 外审（Case A3 第 12 回合 / Case B3 末回合）：学生说「今天就到这里」时还有一道题
    // 挂在他那儿没答，老师只留一句「下次接着练从它开始」就收课——那次检测既没发生也没结论，
    // 学生带着一道悬着的题离开。收束是这道题的最后一次处置机会：直接给答案，不再要求学生作答。
    ctx.pendingCheckpoint
      ? '收束前把还挂着的那道题收掉：用一两句话直接给出正确答案与依据（不要求他再答、不要再把题面贴一遍），再把「带走的一句」讲完。'
      : '',
    state.exploratory ? '收束可以换成：说出他自己的 3 个问题 + 想追的下一站。' : '',
    gapKcs.length > 0 ? `注意：以下核心点还没有独立证据：${gapKcs.join('、')}——请学生总结时专门说一说这几处。` : '',
  ].filter(Boolean).join('\n');
}

export interface LessonPhaseTurnOutcome {
  /** 模型声明本段讲完（build） */
  segmentDone: boolean;
  /** 本轮真的落库了一道新题 */
  checkpointEmitted: boolean;
  isSubmission: boolean;
  verdictPassed: boolean | null;
  /** 本轮模型判定题目不成立、系统已作废待答题 */
  checkpointVoided: boolean;
  /** 本轮发出的题考核的核心知识点（阶段机点名） */
  targetKc?: string | null;
}

/**
 * 回合结束：记下本轮结果。引擎把它写进 teachingState.lessonPhase，下一回合开始时再推进阶段。
 */
export function settleLessonPhase(state: LessonPhaseState, outcome: LessonPhaseTurnOutcome): LessonPhaseState {
  let next: LessonPhaseState = {
    ...state,
    phaseTurns: state.phaseTurns + 1,
    totalTurns: state.totalTurns + 1,
    segmentDone: outcome.segmentDone === true,
  };
  if (outcome.checkpointEmitted) {
    next = { ...next, checksInPhase: state.checksInPhase + 1 };
    if (outcome.targetKc && !state.targetedKcs.includes(outcome.targetKc)) {
      next = { ...next, targetedKcs: [...state.targetedKcs, outcome.targetKc] };
    }
  }
  if (outcome.isSubmission && outcome.verdictPassed === true && !next.phasePassed) {
    next = { ...next, phasePassed: true, passedPhases: [...state.passedPhases, state.phase] };
  }
  if (outcome.checkpointVoided && !next.phasePassed) {
    next = {
      ...next,
      phasePassed: true,
      passedPhases: state.passedPhases,
      challengesUpheld: state.challengesUpheld + 1,
    };
  }
  return next;
}

/** 给前端/管理端看的阶段摘要（随回合响应与 detail 下发）。 */
export function lessonPhaseSummary(view: LessonPhaseTurnView | null): Record<string, unknown> | null {
  if (!view) return null;
  return {
    phase: view.state.phase,
    profile: view.state.profile,
    label: lessonPhaseLabel(view.state.phase),
    segment: view.state.segment,
    segmentCount: view.state.segments.length,
    emitCheckpoint: view.emitCheckpoint,
    checkKind: view.checkKind,
    revealLevel: view.revealLevel,
    boardReveal: view.boardReveal,
    passedPhases: view.state.passedPhases,
    challengesUpheld: view.state.challengesUpheld,
    gapKcs: view.gapKcs,
    overloadDowngraded: view.state.overloadDowngraded === true,
    scaffoldFaded: view.state.scaffoldFaded === true,
    scaffoldReclaimed: view.state.scaffoldReclaimed === true,
  };
}
