/**
 * 收口闭合门禁（2026-10-04，H3 回测立项）
 *
 * 病灶形态（endTime 口径 26.5% 完结课残留，pre-S1/S1/S2 三窗稳定 22.8%→26.5%）：
 * 完成信号与「本回合新抛的问题 / 未答的检查点」同回合出现——学员永远轮不到作答，
 * 课已 completed；末问还被改写进 wrapup 的 actionPlan。提示词（evig1「未答不收口」）
 * 与检查点强制消费都不触及这条路径，属收口判决链缺口（computeClosureDecision 与
 * teaching-turn-engine 三条完成路径均不核对问答闭合）。
 *
 * 修法：延迟一轮收束——本回合照常输出教学内容，完成信号压住；学员先答这道题，
 * 下一回合再走收口。不做的事：
 * - 不拦 learner 主动求收课（endIntent 路径不动）；
 * - 不因「末次检核答错」拦收课——重答上限（CHECKPOINT_MAX_ATTEMPTS）到顶后
 *   「记复习清单→收课」是合法收束形态，拦它会把循环病灶请回来。
 *
 * 活力兜底：同会话最多延迟 COMPLETION_DEFERRAL_CAP 次，超过即放行，
 * 防止「老师每回合都带问号」把课拖到永不收敛。
 */

/** 同一会话内完成信号最多被延迟的次数；到顶后放行（liveness backstop）。 */
export const COMPLETION_DEFERRAL_CAP = 2;

/**
 * 把回复切成句子（只做标点切分，不看内容）。
 * 用途仅限「延迟题面去重键」与「审计留痕取末句原文」——**不参与任何行为判定**。
 */
function splitSentences(reply: string): string[] {
  return String(reply || '')
    .split(/(?<=[。！？!?\n])/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function tailSentences(reply: string, count = 2): string[] {
  return splitSentences(reply).slice(-count);
}

/** 依存前句才能成立的续问开头（「或者还有哪块想接着问？」）；不是独立题面。 */
const TRAILING_FRAGMENT_OPENER = /^(?:或者|还是|还有|另外|以及|然后|同时|顺便|对了|除此之外|再说|此外)/;
/**
 * 末尾作答要求开头（2026-12-22 R19）：「说说你的依据。」「你先说这一句就行。」这类
 * 不带问号、但依赖前句题面/情境的短追问。旧实现只认续问词开头，把这类句子当成完整题面
 * 写进「待验证：…」，再被反馈页当作「下一步建议」。
 */
const FOLLOW_UP_REQUEST_OPENER = /^(?:你)?(?:先|再|也|试着)?(?:说|讲|谈|解释|说明|举例|写|列|判断|分析|想|回答|补|核对|确认)/;
const QUESTION_ENDING = /[？?]\s*$/;

function isQuestionSentence(sentence: string): boolean {
  return QUESTION_ENDING.test(String(sentence || '').trim());
}

/** 末尾是否在向学员索要回答/产出（非问号结尾的作答要求；用于补回前句语境与识别残句）。 */
function isAnswerRequestSentence(sentence: string): boolean {
  const raw = String(sentence || '').trim();
  if (!raw || QUESTION_ENDING.test(raw)) return false;
  const compact = raw.replace(/[\s，,。.!！?？…、；;：:]+/g, '');
  if (!compact) return false;
  if (/(?:请|麻烦)/.test(compact)) return true;
  return compact.length <= 32 && FOLLOW_UP_REQUEST_OPENER.test(compact);
}

/** 文本是否仍像一道可留痕的待验证问题/作答要求（供读侧修旧数据时判断残句/陈述句）。 */
export function isQuestionOrRequestText(text: string): boolean {
  const raw = String(text ?? '').trim();
  if (!raw) return false;
  if (/[?？]/.test(raw)) return true;
  return isAnswerRequestSentence(raw);
}

/**
 * 是否为「缺上下文就语义残缺」的续问碎句（LLM-CLASS-03）。
 * 判定保守：只有以续问词开头且去标点后 ≤24 字的短句才算；完整长问句 / 独立题面不动。
 * 2026-12-22 R19：补「说说你的依据。」这类无问号短追问——同样依赖前句题面，不是独立建议。
 */
export function isDanglingQuestionFragment(text: string): boolean {
  const raw = String(text ?? '').trim();
  const compact = raw.replace(/[\s，,。.!！?？…、；;：:]+/g, '');
  if (!compact) return true;
  if (TRAILING_FRAGMENT_OPENER.test(compact)) return compact.length <= 24;
  if (!QUESTION_ENDING.test(raw) && compact.length <= 24 && FOLLOW_UP_REQUEST_OPENER.test(compact)) return true;
  return false;
}

export interface ClosureGateInput {
  /** 本回合老师的回复文本（只用于延迟题面去重键，不参与判定） */
  reply?: string;
  /** 上一回合遗留、尚未作答的检查点（previousTeachingState.pendingCheckpoint） */
  pendingCheckpoint: unknown;
  /** 本回合模型是否又输出了新检查题（control.checkpoint） */
  checkpointEmittedThisTurn: boolean;
  /**
   * 模型本轮声明的 `control.awaitingLearnerResponse`（2026-12-10）：
   * 「reply 是否以提问/请学员产出收尾、本轮确实在等作答」的权威信号。
   * 收口门禁不再扫正文问号或祈使句——那是关键词拦截，反问与寒暄都会误触。
   */
  awaitingLearnerResponse: boolean;
  /** 本回合新检查题题面（用于识别"是不是同一道题"） */
  emittedCheckpointQuestion?: string | null;
  /** 此前已被延迟过几次（teachingState.completionDeferrals，全会话累计） */
  priorDeferrals: number;
  /** 上一次被延迟时压住的题面（teachingState.completionDeferralQuestion） */
  previousDeferredQuestion?: string | null;
  /** 同一题面此前已被延迟过几次（teachingState.completionDeferralQuestionCount） */
  priorDeferralsForSameQuestion?: number;
  /** 绝对上限用掉后，是否为「最后一问」再放行一轮（teachingState.completionCapGraceUsed） */
  capGraceUsed?: boolean;
}

/** 引擎侧「为什么放行完成」的释放理由——收束入口 evaluateSessionClosable 必须同源认账（P0-6）。 */
export type CompletionGateRelease = 'same-question-cap' | 'absolute-cap' | 'forced-loop-break';

/** teachingState 上持久化的释放标记键（commit-state 写、evaluateSessionClosable 读）。 */
export const COMPLETION_GATE_RELEASE_KEY = 'completionGateRelease';

export interface ClosureGateDecision {
  /** true = 本回合压住完成信号，延迟一轮 */
  defer: boolean;
  /** 压住原因（日志/观测用），defer=false 时为 null */
  reason: 'pending-checkpoint-unanswered' | 'checkpoint-emitted-this-turn' | 'awaiting-learner-response' | null;
  /** 本回合被压住的题面归一化键（用于同一题识别；无题面时为 null） */
  questionKey: string | null;
  /** true = 这是绝对上限后的最后一次宽限延迟（只发生一次） */
  capGrace?: boolean;
  /** 非 defer 时：放行依据（同题延迟到顶 / 全会话延迟到顶）；正常放行为 null/缺省 */
  release?: Exclude<CompletionGateRelease, 'forced-loop-break'> | null;
}

/** 全会话延迟总上限：防止「老师每回合都换一道新题」把课拖到永不收敛 */
export const COMPLETION_DEFERRAL_ABSOLUTE_CAP = 6;

function normalizeQuestionKey(text: string): string {
  return String(text || '').toLowerCase().replace(/\s+/g, '').trim();
}

function resolveClosureQuestionKey(reply: string | undefined, pendingCheckpoint: unknown, emittedQuestion?: string | null): string | null {
  if (emittedQuestion && String(emittedQuestion).trim()) {
    return normalizeQuestionKey(String(emittedQuestion));
  }
  if (pendingCheckpoint && typeof pendingCheckpoint === 'object') {
    const question = (pendingCheckpoint as { question?: unknown }).question;
    if (typeof question === 'string' && question.trim()) return normalizeQuestionKey(question);
  }
  const lastSentence = tailSentences(reply || '', 1).join('');
  return lastSentence ? normalizeQuestionKey(lastSentence) : null;
}

/**
 * @deprecated 2026-12-17 第一性原理修正：生产路径不再调用。模型完成信号已变为
 * 「这一节可以结了」的收束卡提议，由真人确认；不再用同题/绝对上限/宽限计数去压完成。
 * 该纯函数与相关预算状态只留给历史单测；evaluateSessionClosable 仍保留给真人主动完成结算。
 */
export function shouldDeferCompletionForClosure(input: ClosureGateInput): ClosureGateDecision {
  const priorDeferrals = Number(input.priorDeferrals) || 0;
  const questionKey = resolveClosureQuestionKey(input.reply, input.pendingCheckpoint, input.emittedCheckpointQuestion);
  // #164：判据与收束入口（evaluateSessionClosable）同源——两处都在问同一个问题
  // 「老师的末句是否还在等学员交付」。2026-12-10 起只认结构化信号：
  // 待答检查点 / 本轮新出题 / 模型声明 control.awaitingLearnerResponse。
  // 不再扫正文问号或「请提交/发给我」类祈使句——那是关键词拦截，反问与寒暄都会误触。
  const gateReason: ClosureGateDecision['reason'] = input.pendingCheckpoint
    ? 'pending-checkpoint-unanswered'
    : input.checkpointEmittedThisTurn
      ? 'checkpoint-emitted-this-turn'
      : input.awaitingLearnerResponse
        ? 'awaiting-learner-response'
        : null;
  // 活力兜底：全会话延迟总上限到顶即放行（旧实现按"全会话累计 2 次"封顶，
  // 前两轮的旧题把预算耗尽后，后面新抛出的、从未作答的末问也会被直接收掉——
  // 实测 22 分钟课在老师刚问完最后一道时结束，学员永远没机会答。外部审计 P0-2。）
  if (priorDeferrals >= COMPLETION_DEFERRAL_ABSOLUTE_CAP) {
    // 到顶后若老师刚好又抛了新问题：先给一次"最后一问"宽限，让学员至少答一次；
    // 宽限只发生一次，下一回合无论是否还有问句都放行（防永不收敛）。
    if (gateReason && !input.capGraceUsed) {
      return { defer: true, reason: gateReason, questionKey, capGrace: true };
    }
    return { defer: false, reason: null, questionKey, release: 'absolute-cap' };
  }
  // 同一道题被延迟到上限后放行；换了一道新题则重新获得延迟额度
  const sameQuestion = !!questionKey && questionKey === normalizeQuestionKey(String(input.previousDeferredQuestion || ''));
  const sameQuestionDeferrals = sameQuestion ? Number(input.priorDeferralsForSameQuestion) || 0 : 0;
  if (sameQuestionDeferrals >= COMPLETION_DEFERRAL_CAP) {
    return { defer: false, reason: null, questionKey, release: 'same-question-cap' };
  }
  if (gateReason) {
    return { defer: true, reason: gateReason, questionKey };
  }
  return { defer: false, reason: null, questionKey };
}


/**
 * 机械收束门禁（#51 P-25）：endSession 此前只看「谁来结束」，不核对课内问答是否闭合，
 * 于是「老师刚抛了问题 / 检查点还没判对」也能直接结算，末问被写进 wrapup 的 actionPlan。
 *
 * 与回合内的延迟收束（shouldDeferCompletionForClosure）分工不同：
 * - 回合内：压住「模型想收」的信号，最多 2 次，避免拖死；
 * - 收束入口：学员/系统主动结束时，若仍有未闭合问答则 409，让前端先作答（或走放弃路径）。
 * 放弃/异常终态一律放行——那不是「没答完」，是「不学了」。
 *
 * #164：两个门禁的**末问判据必须同源**，否则会出现「引擎说已完成、complete_task 却 409」的僵局。
 * 2026-12-07：收束入口（409）只认结构化状态——`pendingCheckpoint` 未结清，或模型本轮显式声明
 * `control.awaitingLearnerResponse === true`。不再扫正文问号/祈使句：反问与寒暄会误触 409，
 * 而「请把结果发给我」这类真请求由模型声明字段承担。引擎侧延迟预算耗尽后的放行同样认账。
 */
export type SessionClosableCode =
  | 'FINALIZATION_PENDING_CHECKPOINT'
  | 'FINALIZATION_OPEN_QUESTION'
  | 'FINALIZATION_LAST_CHECKPOINT_FAILED';

export interface SessionClosableDecision {
  closable: boolean;
  code?: SessionClosableCode;
  message?: string;
}

const ABNORMAL_END_REASONS = new Set([
  'learner-abandoned',
  'abandoned',
  'timeout',
  'error',
  'failed',
  'system',
]);

/** 检查点最多作答次数（与 CHECKPOINT_MAX_ATTEMPTS 同口径；到顶后允许带错收束） */
const CLOSURE_CHECKPOINT_MAX_ATTEMPTS = 2;

export function evaluateSessionClosable(input: {
  messages: Array<{ role?: string; content?: string }> | null | undefined;
  teachingState: Record<string, unknown> | null | undefined;
  endReason?: string | null;
  /**
   * 允许「教师刚提问、学生还没答」时收束。用于两类非结算场景：
   * - 复习课（complete_review）：有界课，回合上限到点就收，教师的下一问本来就是被截断的那一问；
   *   待答检查点同理（未答点按「本次无观测」跳过，由 collectReviewOutcomes 只收集已判定点）。
   * - 主动退出（end_only「结束学习，不计入完成」）：退出通道不该被「先答题」挡住，
   *   否则真人只能关页走 abandoned 豁免。
   * 结算（complete_task）不放行——那正是本门禁要守的假完成。
   */
  allowOpenQuestion?: boolean;
  /**
   * 学员**明确确认**后放行「末问未答」（2026-11-03 真人走查补的活力兜底）。
   *
   * 与 `allowOpenQuestion` 的区别：后者是整条通道豁免（复习课有界收束 / 主动退出），
   * 三类判据一起放行；本参数**只豁免末问这一条启发式判据**，客观待答（小测未答 /
   * 末次检查题还有重答机会）仍然硬拦——那些是学员自己就能确定性地解决的状态，
   * 不会把人卡死在循环里，没有放行的理由。
   *
   * 为什么要有它：本模块自己的注释就写了「活力兜底……防止**老师每回合都带问号**把课拖到
   * 永不收敛」，但那个上限只加在**模型侧**的收束判决上；学员主动点「完成并结算」这条路
   * 没有任何兜底。真人走查实测：这门课的老师每轮都以提问收尾，学员连答 4 轮才等到一次
   * 不问的回应，期间点结算一直被拒——即「末问未答」在**这种授课形态下不可被学员的动作满足**。
   * 所以补的是活力兜底，不是放宽标准：把「我确实要收课」这个决定交回学员，
   * 而未答的那一问**一定会留痕**（见下方 buildClosureAudit / appendClosureFollowUp：
   * 审计与门禁同源、故意不看本参数，收口时把「待验证：<末问>」确定性写进总结的 actionPlan）。
   */
  waiveOpenQuestion?: boolean;
  /**
   * 会话**已经关闭**（status='completed'，此前走过 end_only / 自动关课）时置 true。
   *
   * 2026-12-07 真人测试 P0：学员先「结束学习」关掉课堂，课后反馈页再点「完成任务」，
   * 这道门仍按 teachingState 里的 pendingCheckpoint / 末次答错行拦 409——但课堂已关，
   * 那道题**在平台里再也答不了**（重进 /learn/:taskId 是新建一节课，不是恢复），
   * 于是变成「必须答题才能完成 → 题已不可答」的死路。
   *
   * 语义：这些判据守的是「别把没上完的课当完成」，一旦课堂已闭合，它们既无法被满足、
   * 也不再能证明什么；契约门（LESSON_CONTRACT_NOT_MET）在调用方另行把守，不受本参数影响。
   */
  sessionAlreadyClosed?: boolean;
}): SessionClosableDecision {
  if (input.endReason && ABNORMAL_END_REASONS.has(input.endReason)) return { closable: true };
  const state = input.teachingState || {};
  // 已闭合的课：待答/末答判据全部失效（题已不可答），由契约门兜底。
  if (input.sessionAlreadyClosed) return { closable: true };
  // P0-6 同源：引擎本回合若按「同题到顶2次 / 全会话到顶6次 / 收尾循环打断」释放了完成信号，
  // 收束入口必须按同一释放理由认账，不能引擎刚放行、用户一点结算就 409。
  const persistedRelease = (state as Record<string, unknown>)[COMPLETION_GATE_RELEASE_KEY];
  // 三种 release 都要认（含 forced-loop-break，与 CompletionGateRelease 类型同源）；旧键
  // closureLoopBreakReleased 继续兼容——历史会话/旧写侧只有它。
  const engineReleased = persistedRelease === 'same-question-cap'
    || persistedRelease === 'absolute-cap'
    || persistedRelease === 'forced-loop-break'
    || state.closureLoopBreakReleased === true;
  if (state.pendingCheckpoint && !input.allowOpenQuestion && !engineReleased) {
    return {
      closable: false,
      code: 'FINALIZATION_PENDING_CHECKPOINT',
      message: '还有一道题没有作答，先完成这道题再结束课堂',
    };
  }

  const messages = Array.isArray(input.messages) ? input.messages : [];
  /**
   * #164：引擎侧延迟预算耗尽后的放行必须被收束入口认账。
   *
   * `shouldDeferCompletionForClosure` 在 `completionDeferrals >= COMPLETION_DEFERRAL_ABSOLUTE_CAP`
   * 且宽限已用掉后**一定**放行完成信号（liveness backstop，防「老师每回合都带问号」拖死）。
   * 如果这里仍按末句文本拦一道 409，引擎放行的那一轮用户点「完成任务」必然被拒，
   * 而产品内没有第二个出口——同一条判据在两侧给出相反结论。两个门禁同源后，
   * 引擎已经放行的课，收束入口照此放行；留痕由 buildClosureAudit / appendClosureFollowUp
   * 负责（它们故意不看放行参数，未答末问照样写进总结的 actionPlan）。
   */
  // 收尾循环打断（2026-11-13 u07 实证）与延迟预算放行同源认账：引擎强制放行完成信号时
  // 会落 closureLoopBreakReleased，这里不再按末句问号拦 409（未答末问由
  // buildClosureAudit / appendClosureFollowUp 写进总结 actionPlan，与 backstop 同约定）。
  const closureBackstopReleased = engineReleased
    || (Number(state.completionDeferrals) >= COMPLETION_DEFERRAL_ABSOLUTE_CAP
      && state.completionCapGraceUsed === true);
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role === 'user') break;
    if (message?.role === 'assistant' && !input.allowOpenQuestion && !input.waiveOpenQuestion
      && !closureBackstopReleased
      && state.awaitingLearnerResponse === true) {
      return {
        closable: false,
        code: 'FINALIZATION_OPEN_QUESTION',
        message: '老师刚提了一个问题或请学员提交结果，先完成再结束课堂',
      };
    }
  }

  const history = Array.isArray(state.checkpointHistory) ? state.checkpointHistory : [];
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i] as {
      passed?: unknown;
      skipped?: unknown;
      attempts?: unknown;
      judgedBy?: unknown;
    };
    if (entry?.skipped === true) break;
    if (entry?.passed === false) {
      // 无答案键的简答题（judgedBy='model-reference'）判分只是模型自评掌握度，不是客观对错：
      // 答对却因知识点未晋升而落 false 是常态（2026-12-07 真人测试 PBL 死路）。它不该拦住收束。
      if (entry.judgedBy === 'model-reference') break;
      const attempts = Number(entry.attempts);
      // 只有「还能再答」时才拦；到顶（或旧数据没有次数）按既有设计放行，
      // 避免把「记复习清单 → 收课」这条合法收束路径重新焊死。
      // allowOpenQuestion（复习课有界收束 / end_only 主动退出）同样放行：
      // 退出通道不该被「先答题」挡住，否则真人只能关页走 abandoned 豁免。
      // 2026-12-16 P0-6 同源收尾：引擎已按同题到顶 / 全会话到顶 / 循环打断释放完成信号
      // （engineReleased）时，末次检查尚有重答机会也不能再拦——否则引擎刚放行、用户点结算
      // 又 409 FINALIZATION_LAST_CHECKPOINT_FAILED。与上方 pendingCheckpoint 门同一释放口径；
      // 注意 waiveOpenQuestion 只豁免末问，不单独豁免客观答错，只有 engineReleased 才放行。
      if (!input.allowOpenQuestion
        && !engineReleased
        && Number.isFinite(attempts) && attempts < CLOSURE_CHECKPOINT_MAX_ATTEMPTS) {
        return {
          closable: false,
          code: 'FINALIZATION_LAST_CHECKPOINT_FAILED',
          message: '最后一道检查题还没答对，先再试一次或跳过它',
        };
      }
    }
    break;
  }

  return { closable: true };
}

/**
 * 收口审计（2026-10-24，离线评审基线：85% 课堂未答收口）：
 * end_only/复习课允许带着未答问题收束，但**必须留下可读的「待验证」事实**，
 * 不能把「会话结束」写成「任务完成/学员已掌握」。审计随 wrapup 落库，
 * 供前端、后续课堂与离线评审消费；不改任何收束判定。
 */
export interface ClosureAudit {
  openQuestion: boolean;
  code: SessionClosableCode | null;
  question: string | null;
  /** 回合内收口被延迟过几次（到顶后放行是 liveness 兜底） */
  deferredTimes: number;
}

/**
 * 末条教师消息的收尾句（只做标点切分，**不判是否提问**）。
 * 用途仅限收口审计的「待验证」留痕文案；是否还有未闭合问答由结构化状态决定。
 *
 * LLM-CLASS-03（2026-12-19）：老师常以**连续多个问句**收尾（「最让你觉得…的是哪一处？或者还有哪块
 * 想接着问？」）。旧实现只取最后一句，把依存前句的续问拍成「待验证：或者还有哪块想接着问？」——语义残缺、
 * 还被摆成「下一步建议」。这里确定性取「结尾连续问句组」：从末句起把紧邻的问句一并纳入；若组首仍是
 * 续问碎句，再把前一句（非问句也收）作为上下文并入。仍无法脱离上下文时返回 null（由 appendClosureFollowUp
 * 落通用说明，绝不把碎句当建议）。
 */
export function lastTeacherUtterance(messages: Array<{ role?: string; content?: string }> | null | undefined): string | null {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const message = list[i];
    if (message?.role === 'user') break;
    if (message?.role !== 'assistant') continue;
    const text = String(message.content || '').trim();
    if (!text) continue;
    const sentences = splitSentences(text).map((sentence) => sentence.trim()).filter(Boolean);
    if (sentences.length === 0) return null;
    const lastIndex = sentences.length - 1;
    const last = sentences[lastIndex];
    let start: number | null = null;
    if (isQuestionSentence(last)) {
      // 结尾连续问句组：同一段收尾里一口气抛出的几个问句视为同一道「末问」
      start = lastIndex;
      while (start > 0 && isQuestionSentence(sentences[start - 1])) start -= 1;
      // 组首仍是缺上下文的续问（依赖前一句），把前一句并回来补全题面
      if (start > 0 && isDanglingQuestionFragment(sentences[start])) start -= 1;
    } else if (isAnswerRequestSentence(last)) {
      // 2026-12-22 R19：无问号的作答要求。若前一句就是问句（「你会怎么回他？说说你的依据。」），
      // 必须把它并回来——否则「说说你的依据。」被单独当成完整建议；没有前句题面时返回 null。
      if (lastIndex > 0 && isQuestionSentence(sentences[lastIndex - 1])) {
        start = lastIndex - 1;
        while (start > 0 && isQuestionSentence(sentences[start - 1])) start -= 1;
        if (start > 0 && isDanglingQuestionFragment(sentences[start])) start -= 1;
      } else if (isDanglingQuestionFragment(last)) {
        start = null;
      } else {
        start = lastIndex;
      }
    } else {
      // 末句是纯陈述（如「你刚才自己写出了系数，说明…」）：不把陈述句冒充「待验证问题」；
      // 回看同一段里是否还有结尾问句组可留痕。
      for (let q = lastIndex; q >= 0; q -= 1) {
        if (!isQuestionSentence(sentences[q])) continue;
        start = q;
        while (start > 0 && isQuestionSentence(sentences[start - 1])) start -= 1;
        if (start > 0 && isDanglingQuestionFragment(sentences[start])) start -= 1;
        break;
      }
    }
    if (start === null) return null;
    const question = sentences.slice(start).join('').replace(/\s+/g, ' ').trim();
    if (!question || isDanglingQuestionFragment(question)) return null;
    return question.length > 240 ? question.slice(0, 240) + '…' : question;
  }
  return null;
}

/**
 * 生成收口审计。**只认结构化状态**（2026-12-10）：待答检查点未结清，或模型声明
 * `awaitingLearnerResponse === true`，才记 openQuestion；不再扫正文问号/祈使句猜。
 * 异常终态（放弃/超时）不算缺陷。
 */
export function buildClosureAudit(input: {
  messages: Array<{ role?: string; content?: string }> | null | undefined;
  teachingState: Record<string, unknown> | null | undefined;
  endReason?: string | null;
}): ClosureAudit {
  const deferredTimes = Number((input.teachingState as { completionDeferrals?: unknown } | null)?.completionDeferrals) || 0;
  if (input.endReason && ABNORMAL_END_REASONS.has(input.endReason)) {
    return { openQuestion: false, code: null, question: null, deferredTimes };
  }
  const state = input.teachingState || {};
  const pending = state.pendingCheckpoint as { question?: unknown } | null | undefined;
  const hasPendingCheckpoint = !!pending;
  const declaredAwaiting = state.awaitingLearnerResponse === true;
  if (!hasPendingCheckpoint && !declaredAwaiting) {
    return { openQuestion: false, code: null, question: null, deferredTimes };
  }
  const question = (hasPendingCheckpoint && typeof pending?.question === 'string' && pending.question.trim())
    ? pending.question.trim()
    : lastTeacherUtterance(input.messages);
  return {
    openQuestion: true,
    code: hasPendingCheckpoint ? 'FINALIZATION_PENDING_CHECKPOINT' : 'FINALIZATION_OPEN_QUESTION',
    question,
    deferredTimes,
  };
}

/**
 * 把未答末问留痕进总结（2026-12-23 改口径）。
 *
 * 旧实现把「待验证：<末问>」置顶写进 actionPlan，前端只剥掉前缀——于是
 * 「还有哪处想接着追问？」这类收尾寒暄被当成「课后行动 #1」摆在最前面（真课实测）。
 * 现在写进独立字段 openQuestion，actionPlan 只保留真正可执行的下一步；
 * 「不依赖模型是否诚实也必须留痕」这条约束不变：openQuestion 同样由代码确定性写入，
 * 只是不再冒充行动项。读侧仍兼容旧数据里的「待验证：」条目（见 CompletionCard）。
 */
export function appendClosureFollowUp<T extends Record<string, unknown> | null | undefined>(
  summary: T,
  audit: ClosureAudit,
): T {
  if (!audit.openQuestion) return summary;
  const source = (summary || {}) as Record<string, unknown>;
  // LLM-CLASS-03：绝不把缺上下文的续问碎句当末问（旧调用方传进来的 audit 也再兜一道）
  const rawQuestion = String(audit.question || '').trim();
  const question = rawQuestion && !isDanglingQuestionFragment(rawQuestion) ? rawQuestion : '';
  const note = question || '最后提出的问题尚未得到学员回答';
  const plan = Array.isArray(source.actionPlan)
    ? source.actionPlan.filter((item) => !String(item || '').startsWith('待验证'))
    : [];
  return { ...source, openQuestion: note, actionPlan: plan } as unknown as T;
}
