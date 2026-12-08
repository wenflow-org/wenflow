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
 * 末问检测：回复文本里是否新抛了等学员作答的问题。
 * 口径与 H3 回测的机械判据一致（含任意问号即计，不要求句尾）——
 * 「三国之后紧接着的是哪一段？A.晋 B.南北朝 C.秦汉」问号在句中。
 * 代码课堂里的 `obj?.method` 会误计一回合，由延迟上限兜住，可接受。
 */
export function detectTrailingQuestion(reply: string): boolean {
  return /[？?]/.test(String(reply || ''));
}

/**
 * 「请提交/请回答」类未闭合请求：没有问号，但老师在等学员交付。
 * 离线评审实测的漏网形态：「请更新后的 8 行标签发给我做最后确认。」
 * 「现在请回答下面的快速题，确认……」——旧判据只认问号，收口审计判成已闭合。
 *
 * 只扫末两句，并排除课后建议/下一节预告，避免把「课后建议：整理成记录」
 * 这类正常收尾误判为未闭合。
 */
const OPEN_REQUEST_PATTERNS: RegExp[] = [
  /(发给我|发我|告诉我|回复我|回答我|提交给我|贴给我|念给我|说给我)/,
  /(把|将)[^。！？!?\n]{0,60}(写出来|写下来|列出来|算出来|填好|更新|发给我|发我|告诉我|提交)/,
  /(请|现在|接下来|然后)[^。！？!?\n]{0,30}(回答|复述|写出|写下|列出|说出|算出|填好|更新|修改|重做|完成)[^。！？!?\n]{0,40}(发|告诉|给我看|确认|检查|核对)/,
];
const CLOSING_ADVICE_PATTERN = /(课后建议|课后作业|课后可以|下课后|下一节|下次课|下次遇到|有余力|建议你课后)/;

function tailSentences(reply: string, count = 2): string[] {
  return String(reply || '')
    .split(/(?<=[。！？!?\n])/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-count);
}

/**
 * 「有问题随时问我」这类**条件式客套**：老师在告知「接下来遇到困难可以找我」，
 * 不是在等学员本轮交付东西。它落在 OPEN_REQUEST_PATTERNS 的「告诉我」上，
 * 却与「把你改好的句子告诉我」是两回事——前者不构成未闭合请求。
 *
 * 判别靠条件前缀（有问题/不懂/不清楚/不明白/遇到问题/卡住），而不是「随时」，
 * 这样「随时告诉我你的答案」这类真请求不会被误豁免。
 *
 * #164：这一条同时是两个门禁的公共判据——回合门禁（shouldDeferCompletionForClosure）
 * 与收束入口门禁（evaluateSessionClosable）共用 detectOpenRequest，不再各写一套。
 */
const COURTESY_OFFER_PATTERN = /(?:有问题|有不懂|有不清楚|有疑问|不明白|遇到问题|遇到卡点|卡住了?)[^。！？!?\n]{0,12}(?:问我|告诉(?:一声)?我|找我|喊我|发给我|来问)/;

/** 该句是否属于「课后建议 / 条件式客套」——不参与未闭合请求判定 */
function isNonRequestSentence(sentence: string): boolean {
  return CLOSING_ADVICE_PATTERN.test(sentence) || COURTESY_OFFER_PATTERN.test(sentence);
}

export function detectOpenRequest(reply: string): boolean {
  // 逐句判定：一句「课后建议/客套」不能把同段里真正的请求一起豁免
  //（旧实现把末两句拼起来整体匹配 CLOSING_ADVICE，一句话就吞掉整段）。
  const tail = tailSentences(reply);
  if (!tail.length) return false;
  return tail.some((sentence) => !isNonRequestSentence(sentence)
    && OPEN_REQUEST_PATTERNS.some((pattern) => pattern.test(sentence)));
}

function lastOpenRequestSentence(reply: string): string | null {
  const sentences = String(reply || '')
    .split(/(?<=[。！？!?\n])/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = sentences.length - 1; i >= 0; i -= 1) {
    const sentence = sentences[i];
    if (CLOSING_ADVICE_PATTERN.test(sentence)) return null;
    if (COURTESY_OFFER_PATTERN.test(sentence)) continue;
    if (OPEN_REQUEST_PATTERNS.some((pattern) => pattern.test(sentence))) return sentence;
  }
  return null;
}

export interface ClosureGateInput {
  /** 本回合老师的回复文本（teachingOutput.reply） */
  reply: string;
  /** 上一回合遗留、尚未作答的检查点（previousTeachingState.pendingCheckpoint） */
  pendingCheckpoint: unknown;
  /** 本回合模型是否又输出了新检查题（control.checkpoint） */
  checkpointEmittedThisTurn: boolean;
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

export interface ClosureGateDecision {
  /** true = 本回合压住完成信号，延迟一轮 */
  defer: boolean;
  /** 压住原因（日志/观测用），defer=false 时为 null */
  reason: 'pending-checkpoint-unanswered' | 'checkpoint-emitted-this-turn' | 'trailing-question' | 'open-request' | null;
  /** 本回合被压住的题面归一化键（用于同一题识别；无题面时为 null） */
  questionKey: string | null;
  /** true = 这是绝对上限后的最后一次宽限延迟（只发生一次） */
  capGrace?: boolean;
}

/** 全会话延迟总上限：防止「老师每回合都换一道新题」把课拖到永不收敛 */
export const COMPLETION_DEFERRAL_ABSOLUTE_CAP = 6;

function normalizeQuestionKey(text: string): string {
  return String(text || '').toLowerCase().replace(/\s+/g, '').trim();
}

function resolveClosureQuestionKey(reply: string, pendingCheckpoint: unknown, emittedQuestion?: string | null): string | null {
  if (emittedQuestion && String(emittedQuestion).trim()) {
    return normalizeQuestionKey(String(emittedQuestion));
  }
  if (pendingCheckpoint && typeof pendingCheckpoint === 'object') {
    const question = (pendingCheckpoint as { question?: unknown }).question;
    if (typeof question === 'string' && question.trim()) return normalizeQuestionKey(question);
  }
  const lastSentence = tailSentences(reply, 1).join('');
  return lastSentence ? normalizeQuestionKey(lastSentence) : null;
}

export function shouldDeferCompletionForClosure(input: ClosureGateInput): ClosureGateDecision {
  const priorDeferrals = Number(input.priorDeferrals) || 0;
  const questionKey = resolveClosureQuestionKey(input.reply, input.pendingCheckpoint, input.emittedCheckpointQuestion);
  // #164：判据与收束入口（evaluateSessionClosable）同源——两处都在问同一个问题
  // 「老师的末句是否还在等学员交付」。旧实现这里只认问号，收束入口还认「请提交/发给我」类祈使句，
  // 于是「今天就到这里，有问题随时告诉我」会被引擎判完成、前端展示完成入口，用户点下去却在
  // complete_task 收 409（FINALIZATION_OPEN_QUESTION）——产品内没有出口。
  const gateReason: ClosureGateDecision['reason'] = input.pendingCheckpoint
    ? 'pending-checkpoint-unanswered'
    : input.checkpointEmittedThisTurn
      ? 'checkpoint-emitted-this-turn'
      : detectTrailingQuestion(input.reply)
        ? 'trailing-question'
        : detectOpenRequest(input.reply)
          ? 'open-request'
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
    return { defer: false, reason: null, questionKey };
  }
  // 同一道题被延迟到上限后放行；换了一道新题则重新获得延迟额度
  const sameQuestion = !!questionKey && questionKey === normalizeQuestionKey(String(input.previousDeferredQuestion || ''));
  const sameQuestionDeferrals = sameQuestion ? Number(input.priorDeferralsForSameQuestion) || 0 : 0;
  if (sameQuestionDeferrals >= COMPLETION_DEFERRAL_CAP) {
    return { defer: false, reason: null, questionKey };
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

/**
 * 解析「本轮是否仍在等学员作答」并落进状态（2026-12-08）。
 *
 * 病根：模型会「嘴上采纳、状态却仍说在等」——检查点已被代码/复核判过、正文也写了
 * 「对，这道答对了」，`control.awaitingLearnerResponse` 却仍为 true。收束入口据此 409
 * （FINALIZATION_OPEN_QUESTION），而此刻**没有任何题可答**（pendingCheckpoint 已消费），
 * 学员点「完成任务」只能吃拒绝，且产品内没有第二个出口。
 *
 * 判据取两件客观事实的合取，二者同时成立才清掉等待态：
 * ① 本轮确实采纳了作答（提交的检查点判过）；② 回复里没有新的开放请求。
 * 用 detectOpenRequest（收束门禁同源判据，#164）而不是另写一套正文正则——
 * 老师答对后接着问新问题时②不成立，等待态照常保留，不会把正常追问一起抹掉。
 *
 * 纯函数（不读环境、不写状态），调用方与单测共用同一份判据。
 */
export function resolveAwaitingLearnerResponse(input: {
  /** 模型本轮声明的 control.awaitingLearnerResponse === true */
  declaredAwaiting: boolean;
  /** 本轮提交的检查点是否被判过（= 采纳了作答） */
  acceptedAnswerThisTurn: boolean;
  /** 老师本轮回复正文（用于判断是否还在向学员要东西） */
  reply: string;
}): boolean {
  if (!input.declaredAwaiting) return false;
  const reply = String(input.reply || '');
  // 「还在要东西」有两种形态，必须都算：① 末句抛了问句；② 没问号但要求交付（「把结论发给我」）。
  // 两个判据都偏向**保留**等待态：多判只是退回旧行为，不会制造新的死锁。
  // 问号只看末两句：整段落里引用题目原文（「这句里的 which 指什么？」）不算老师在本轮提问。
  const tailHasQuestion = /[？?]/.test(tailSentences(reply).join(''));
  const replyStillAsks = tailHasQuestion || detectOpenRequest(reply);
  if (input.acceptedAnswerThisTurn && !replyStillAsks) return false;
  return true;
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
  if (state.pendingCheckpoint && !input.allowOpenQuestion) {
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
  const closureBackstopReleased = (Number(state.completionDeferrals) >= COMPLETION_DEFERRAL_ABSOLUTE_CAP
    && state.completionCapGraceUsed === true)
    || state.closureLoopBreakReleased === true;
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
      if (!input.allowOpenQuestion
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

/** 最后一条教师问题/提交请求：从末尾向前找 assistant 消息；遇到 user 消息即停。 */
export function lastTeacherQuestion(messages: Array<{ role?: string; content?: string }> | null | undefined): string | null {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const message = list[i];
    if (message?.role === 'user') break;
    if (message?.role !== 'assistant') continue;
    const text = String(message.content || '').trim();
    if (!detectTrailingQuestion(text) && !detectOpenRequest(text)) continue;
    const sentences = text.split(/(?<=[。！？!?])/).map((s) => s.trim()).filter(Boolean);
    const hit = detectTrailingQuestion(text)
      ? [...sentences].reverse().find((sentence) => detectTrailingQuestion(sentence))
      : lastOpenRequestSentence(text);
    const question = (hit || text).replace(/\s+/g, ' ').trim();
    return question.length > 240 ? question.slice(0, 240) + '…' : question;
  }
  return null;
}

/**
 * 生成收口审计。判定口径与结算门禁**同源**（allowOpenQuestion=false）：
 * 若门禁认为尚有未闭合问答，则记录 openQuestion；异常终态（放弃/超时）不算缺陷。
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
  // 审计与 409 门禁**故意不同源**：门禁只认结构化状态（避免误触死锁），审计必须诚实留痕——
  // 即使模型漏声明 awaitingLearnerResponse，只要末条 assistant 还在提问/要交付，也写进「待验证」。
  const state = input.teachingState || {};
  const hasPendingCheckpoint = !!state.pendingCheckpoint;
  const declaredAwaiting = state.awaitingLearnerResponse === true;
  const question = lastTeacherQuestion(input.messages);
  if (!hasPendingCheckpoint && !declaredAwaiting && !question) {
    return { openQuestion: false, code: null, question: null, deferredTimes };
  }
  return {
    openQuestion: true,
    code: hasPendingCheckpoint ? 'FINALIZATION_PENDING_CHECKPOINT' : 'FINALIZATION_OPEN_QUESTION',
    question,
    deferredTimes,
  };
}

/**
 * 把「待验证」确定性写进总结的 actionPlan（去重、置顶）。
 * 不依赖模型是否诚实：即使 LLM 总结漏掉未答问题，这里也一定留痕。
 */
export function appendClosureFollowUp<T extends Record<string, unknown> | null | undefined>(
  summary: T,
  audit: ClosureAudit,
): T {
  if (!audit.openQuestion) return summary;
  const source = (summary || {}) as Record<string, unknown>;
  const note = `待验证：${audit.question || '最后提出的问题尚未得到学员回答'}`;
  const plan = Array.isArray(source.actionPlan)
    ? source.actionPlan.filter((item) => !String(item || '').startsWith('待验证'))
    : [];
  return { ...source, actionPlan: [note, ...plan] } as unknown as T;
}
