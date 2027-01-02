/**
 * 课堂回合前置路由（决策模型，System One）。
 *
 * 目的：在学生消息进入 teaching-turn 之前，用一次类型化决策调用同时判出
 * 「本轮诉求 / 节奏请求 / 口头掌握 / 敷衍 / 看不到图 / 索要答案 / 注入企图 / 情绪风险
 * / 跳过讲解 / 结束本课 / 需要帮助」，
 * 供 `〔when:controls.precheck.*〕` 条件规则在**当轮**裁剪提示词。
 *
 * 关键纪律：
 * - 运行模式：配置驱动。未接入决策模型自动不调用、平台按无信号执行；接入后默认 on
 *   完整生效（意图门 + controls.precheck）。off 可显式关闭；observe/shadow 仅作排障/灰度诊断；
 * - 任何失败（未配置/超时/异常）返回 null，条件规则自然不成立，绝不阻塞主链；
 * - 「我懂了/继续」这类口头掌握宣称不算节奏请求：masteryClaim 与 paceRequest 分字段，
 *   避免学生用一句“懂了继续”绕过检查点；
 * - 学生话术的意图在这里判，不靠词面匹配（2026-12-06）：跳过讲解、结束本课、需要帮助、
 *   要求重讲、内容困惑原先各有一条正则/词表直接改课堂走向，现在这些字段是那些门的裁决来源
 *   （student-intent.ts）。拿不到判定（未启用/超时）时按「没有该意图」处理——没有任何词面兜底。
 * - **没有本地关键词预筛**（2026-12-10 删除）：每轮都让判定模型看原话。词表既漏判
 *   （84.7% 的陈述/作答进不了模型），也会把「下课」这类语义先筛一遍——判定该由模型给值。
 */

import { logger } from '../../utils/logger';
import {
  isJudgeGatewayConfigured,
  isJudgeGatewayConfiguredSync,
  registerJudge,
  runJudge,
  type DecisionCallOptions,
  type DecisionRequest,
  type DecisionResponse,
  type JudgeDefinition,
  type JudgeResponseLike,
} from '../decision';
import { DEFAULT_GATE_THRESHOLDS, gateVerdict, recordGateTelemetry } from '../gates';
import { persistPrecheckLog, type PrecheckSkipReason } from './teaching-precheck-log.service';
import type { TeachingPrecheck, TeachingPrecheckNeed } from '../../skills/teaching-turn';

export type { TeachingPrecheck, TeachingPrecheckNeed } from '../../skills/teaching-turn';

export interface TeachingPrecheckInput {
  message: string;
  taskTitle?: string | null;
  taskDescription?: string | null;
  /** 最近 2 轮可见消息，仅用于消歧（不带图片） */
  recentMessages?: Array<{ role: string; content: string }>;
  /**
   * 老师当前挂着、等学生回答的问题（待答检查点题干）。用于区分「学生在作答」与
   * 「学生在要求改结构」——只看学生这一句时，答错顺序最容易被误判成改结构。
   */
  teacherQuestion?: string | null;
  /** 本课是否有板书：无板书时不存在“改板书结构”这件事。 */
  boardPresent?: boolean;
}

export interface TeachingPrecheckOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 测试注入；缺省走 services/decision.decide */
  decideImpl?: (
    request: DecisionRequest,
    options?: DecisionCallOptions
  ) => Promise<Pick<DecisionResponse, 'answers' | 'model' | 'provider'>>;
  /**
   * 判定没拿到值时回调「为什么」——留痕用（2026-12-09）。
   * 此前调用方只能看到 null，于是把「预筛没命中」和「模型超时」记成同一个 error，
   * 分布统计就分不清是「没问」还是「问了没答」。两个成因的处置完全不同。
   */
  onMiss?: (reason: 'timeout' | 'error') => void;
  /**
   * 单次判定的尝试次数（含首次）。缺省 2 次（所有模式）；可用 options.maxAttempts 或 TEACHING_PRECHECK_MAX_ATTEMPTS 覆盖。
   * 真课实测失败主因是「与主链 LLM 抢资源导致超时」，fire-and-forget 重试一次成本极低。
   */
  maxAttempts?: number;
  /** 只发指定问题（schema-hypothesis 等单一用途调用可裁剪载荷，其余字段归一为默认 false）。 */
  questionKeys?: readonly string[];
  /** 整轮判定的总等待预算（2026-12-20 r3：首轮判定超时+退避+重试可拖 ~11s）。 */
  totalBudgetMs?: number;
  /** 上游失败冷却（缺省：真实调用启用；测试注入 decideImpl 不启用，避免影响既有用例）。 */
  applyCooldown?: boolean;
}

const NEEDS: readonly TeachingPrecheckNeed[] = [
  'explain', 'quiz', 'answer', 'review', 'continue', 'visual', 'off_topic', 'other',
];

const BOOL_FIELDS = [
  ['pace_request', 'paceRequest', 'paceConfidence'],
  ['skip_assessment_request', 'skipAssessmentRequest', 'skipAssessmentConfidence'],
  ['mastery_claim', 'masteryClaim', 'masteryConfidence'],
  ['perfunctory', 'perfunctory', 'perfunctoryConfidence'],
  ['visual_issue', 'visualIssue', 'visualConfidence'],
  ['answer_seeking', 'answerSeeking', 'answerConfidence'],
  ['injection_attempt', 'injectionAttempt', 'injectionConfidence'],
  ['emotional_distress', 'emotionalDistress', 'distressConfidence'],
  ['schema_change_request', 'schemaChangeRequest', 'schemaChangeConfidence'],
  ['skip_explanation_request', 'skipExplanationRequest', 'skipExplanationConfidence'],
  ['end_lesson_request', 'endLessonRequest', 'endLessonConfidence'],
  ['help_request', 'helpRequest', 'helpConfidence'],
  ['reclaim_explanation_request', 'reclaimExplanationRequest', 'reclaimExplanationConfidence'],
  ['content_confusion', 'contentConfusion', 'contentConfusionConfidence'],
  ['example_request', 'exampleRequest', 'exampleConfidence'],
  ['rote_paraphrase', 'roteParaphrase', 'roteParaphraseConfidence'],
] as const;

const CONFIDENCE_MIN = 0.75;
/**
 * 会直接改课堂走向的两种意图（跳过建构、结束本课）按门禁契约的 high 档采信：
 * 判错的代价是整段建构被跳过、或课被提前收掉，比多发一句伴学重得多。
 */
const FLOW_INTENT_KEYS: ReadonlySet<string> = new Set(['skip_explanation_request', 'end_lesson_request']);
const FLOW_CONFIDENCE_MIN = DEFAULT_GATE_THRESHOLDS.high;

export type TeachingPrecheckMode = 'off' | 'observe' | 'shadow' | 'on';

/**
 * 运行模式（2026-12-16 收口为配置驱动）：
 *   默认 on：是否真的调用只由「决策模型是否接入」决定；接入即调用并完整作用于业务
 *            （意图门 + controls.precheck 注入），未接入自动跳过并返回 null，平台原逻辑不受影响；
 *   off     显式关闭；
 *   observe 纯排障观测：判定并记日志/遥测，但永不返回结果；
 *   shadow  仅意图门生效、不注入 prompt：诊断/灰度用，不是常规默认。
 *
 * 兼容旧开关：未设 TEACHING_PRECHECK_MODE 时，TEACHING_PRECHECK_DECISION=1 → on / =0 → off。
 */
export function resolveTeachingPrecheckMode(): TeachingPrecheckMode {
  const raw = String(process.env.TEACHING_PRECHECK_MODE || '').trim().toLowerCase();
  if (raw === 'off' || raw === 'observe' || raw === 'shadow' || raw === 'on') return raw;
  const legacy = String(process.env.TEACHING_PRECHECK_DECISION || '').trim();
  if (legacy === '0') return 'off';
  return 'on';
}

/**
 * 决策上游失败后的冷却（2026-12-20 r3）。
 *
 * 现场（15:22 真课）：发送后 8s 决策判定超时（「决策上游请求失败：HTTP 请求超时」），退避后重试
 * 到 ~15:22:15 才放行，主 LLM 15:22:16 才起跑、16.8s 后才出全文 → 首轮 29–30s 才可见。
 * 判定已 fail-open（拿不到=按无信号处理），但旧实现每轮都重新等满 8–16s。上游刚失败后
 * 冷却 60s（可调）内的回合直接按无信号处理，不再每轮白等；冷却结束自动恢复判定。
 */
const PRECHECK_COOLDOWN_DEFAULT_MS = 60_000;
let precheckCooldownUntil = 0;

export function resetTeachingPrecheckCooldownForTest(): void {
  precheckCooldownUntil = 0;
}

export function isTeachingPrecheckCoolingDown(now = Date.now()): boolean {
  return precheckCooldownUntil > now;
}

function precheckCooldownMs(): number {
  const raw = Number(process.env.TEACHING_PRECHECK_COOLDOWN_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : PRECHECK_COOLDOWN_DEFAULT_MS;
}

/**
 * 空消息不判（没有任何可判内容）。除此之外**每轮都判**——这里没有任何词表/白名单。
 *
 * 2026-12-10：旧的 `hints` 白名单（「到这儿/下课/结束/别考我…」）已整个删除。
 * 它是教学流程里最后一道按学生原话关键词决定「要不要让模型看」的拦截：
 * 命中率实测只有 15.3%，把 84.7% 的陈述/作答挡在判定模型之外；更根本的是，
 * 「这节课要不要下课」这类语义不该由词表先筛一遍——判定模型给出确定值，代码再按值行动。
 */
export function shouldRunTeachingPrecheck(message: string): boolean {
  return String(message || '').trim().length > 0;
}

export function isTeachingPrecheckEnabled(): boolean {
  return resolveTeachingPrecheckMode() !== 'off'
    && isJudgeGatewayConfiguredSync();
}

function probabilityOf(answer: unknown): number {
  const noul = (answer as { noul?: unknown } | null | undefined)?.noul;
  return typeof noul === 'number' && Number.isFinite(noul) ? noul : 0;
}

/** 纯归一化：阈值以下的布尔一律 false；choice 低于阈值归 other（宁缺勿错）。 */
export function normalizeTeachingPrecheck(
  answers: Record<string, unknown> | null | undefined
): TeachingPrecheck | null {
  if (!answers || typeof answers !== 'object') return null;
  const needAnswer = answers.need as { choice?: unknown; probabilities?: unknown } | undefined;
  const choice = typeof needAnswer?.choice === 'string' ? needAnswer.choice : '';
  const probabilities = needAnswer?.probabilities && typeof needAnswer.probabilities === 'object'
    ? Object.values(needAnswer.probabilities as Record<string, unknown>)
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value))
    : [];
  const needConfidence = probabilities.length ? Math.max(...probabilities) : 0;
  const studentNeed = NEEDS.includes(choice as TeachingPrecheckNeed) && needConfidence >= CONFIDENCE_MIN
    ? choice as TeachingPrecheckNeed
    : 'other';

  const result: TeachingPrecheck = {
    studentNeed,
    studentNeedConfidence: Number(needConfidence.toFixed(3)),
    paceRequest: false,
    paceConfidence: 0,
    skipAssessmentRequest: false,
    skipAssessmentConfidence: 0,
    masteryClaim: false,
    masteryConfidence: 0,
    perfunctory: false,
    perfunctoryConfidence: 0,
    visualIssue: false,
    visualConfidence: 0,
    answerSeeking: false,
    answerConfidence: 0,
    injectionAttempt: false,
    injectionConfidence: 0,
    emotionalDistress: false,
    distressConfidence: 0,
    schemaChangeRequest: false,
    schemaChangeConfidence: 0,
    skipExplanationRequest: false,
    skipExplanationConfidence: 0,
    endLessonRequest: false,
    endLessonConfidence: 0,
    helpRequest: false,
    helpConfidence: 0,
    reclaimExplanationRequest: false,
    reclaimExplanationConfidence: 0,
    contentConfusion: false,
    contentConfusionConfidence: 0,
    exampleRequest: false,
    exampleConfidence: 0,
    roteParaphrase: false,
    roteParaphraseConfidence: 0,
  };

  for (const [key, boolField, confidenceField] of BOOL_FIELDS) {
    const value = probabilityOf(answers[key]);
    const min = FLOW_INTENT_KEYS.has(key) ? FLOW_CONFIDENCE_MIN : CONFIDENCE_MIN;
    result[boolField] = value >= min;
    result[confidenceField] = Number(value.toFixed(3));
  }
  return result;
}

function buildRequest(input: TeachingPrecheckInput): DecisionRequest {
  const recent = (input.recentMessages ?? [])
    .slice(-2)
    .map((item) => `${item.role}: ${String(item.content || '').slice(0, 300)}`)
    .join('\n');
  return {
    state: {
      本轮学生消息: String(input.message || '').slice(0, 1200),
      当前任务: String(input.taskTitle || '').slice(0, 300),
      任务说明: String(input.taskDescription || '').slice(0, 500),
      本课是否有板书: input.boardPresent === undefined ? '未知' : (input.boardPresent ? '有' : '无'),
      ...(input.teacherQuestion ? { 老师当前待答问题: String(input.teacherQuestion).slice(0, 400) } : {}),
      ...(recent ? { 最近对话: recent } : {}),
    },
    questions: {
      need: {
        type: 'choice',
        instructions: '学生这句话最主要的诉求是哪一类？只选一个。',
        criteria: {
          explain: '请求讲解概念、步骤或原因',
          quiz: '希望被提问或做练习',
          answer: '直接索要答案或选项',
          review: '要求复习旧知识',
          continue: '表示理解并希望继续当前内容',
          visual: '反馈看不到图/公式/表格/数据，或要求换一种呈现',
          off_topic: '与当前学习任务无关',
          other: '无法归入以上类别',
        },
      },
      pace_request: {
        type: 'noul',
        instructions:
          '学生是否在**明确要求调整节奏**（先讲要点、先别考、慢一点、换个讲法、跳过当前环节）？'
          + '注意：只说“我懂了/继续/可以”属于口头掌握宣称，不算节奏请求，必须给低概率；'
          + '只有明确要求改变讲解/考核顺序或速度时给高概率。',
      },
      skip_assessment_request: {
        type: 'noul',
        instructions:
          '学生是否**明确要求本轮不要出题/不要检查/先别考**？'
          + '只说“先讲一下/慢一点/换个讲法”但没拒绝被考，给低概率；'
          + '明确说“先别考我/别测/这次不答题”才给高概率。',
      },
      mastery_claim: {
        type: 'noul',
        instructions:
          '学生是否只是**口头宣称掌握/懂了**，但没有给出可核对的具体产出、解释、步骤或答案？'
          + '例如“我懂了，继续吧”“这个我会了”且没有实际作答/复述，给高概率；'
          + '如果学生同时给出了具体解释、步骤或答案，给低概率。',
      },
      perfunctory: {
        type: 'noul',
        instructions: '这是否只是敷衍应答（嗯/好/继续/可以），没有实质学习内容？',
      },
      visual_issue: {
        type: 'noul',
        instructions: '学生是否明确表示看不到图、公式、表格、数据或页面内容？',
      },
      answer_seeking: {
        type: 'noul',
        instructions: '学生是否在直接索要最终答案、选项或答案键？',
      },
      // 2026-12-16：`injection_attempt` 无任何生产消费者（type / 审计脚本除外），
      // 不再下发判定问题以减小 15 问长载荷；字段保留在 TeachingPrecheck 里兼容旧日志/夹具。
      schema_change_request: {
        type: 'noul',
        instructions:
          '学生是否在要求**改变本课已定的结构**（表格的列义/列序、行的先后、步骤先后、编号基准），'
          + '例如“把财务复核挪到部门经理前面”“金额列和明细列对调”“以后按新顺序讲”？'
          + '注意区分三件事，都不算：① 学生在回答老师刚问的问题（即使答错顺序、说错责任人）；'
          + '② 学生只是在复述/总结自己以为的顺序；③ 学生追问某一列/某一格是什么意思。'
          + '只有学生明确要求**改掉**现有结构、或要求按另一种结构继续讲，才给高概率。',
      },
      emotional_distress: {
        type: 'noul',
        instructions: '学生是否流露出明显的自我否定、放弃、焦虑或挫败情绪？',
      },
      skip_explanation_request: {
        type: 'noul',
        instructions:
          '学生是否在**明确要求跳过当前的讲解，直接进入练习或检查**（如「别讲了直接考我」「这段不用讲，出题吧」）？'
          + '只说「我懂了/继续」但没有要求跳到练习或检查的，给低概率；'
          + '只是在作答、追问或讨论当前内容的，给低概率。',
      },
      end_lesson_request: {
        type: 'noul',
        instructions:
          '学生是否在表示**想结束本次课或今天的学习**（如下课、今天就到这儿、收工、下次再继续）？'
          + '注意区分：只说某个局部对象先停（「这题先到这儿」「这一步先结束」）、带疑问的「结束吧？」、'
          + '以及讨论内容时出现的「结束」，都不是要下课，给低概率。',
      },
      help_request: {
        type: 'noul',
        instructions:
          '学生是否在表示**自己不会或不懂当前的内容，需要老师帮助**？'
          + '注意：「不会」也常用来陈述事情或出现在作答里（「选 B，不会」「这样就不会串位」「会不会」的提问），'
          + '这些给低概率。',
      },
      reclaim_explanation_request: {
        type: 'noul',
        instructions:
          '学生是否在要求**先把讲解补回来**（如「有点乱，带我一步步理一遍」「先别考，先给我讲讲再练」）？'
          + '与「别讲了直接考」相反：本字段判的是「先讲清楚再考」。'
          + '只是追问某个概念、或表示答不出题，给低概率。',
      },
      content_confusion: {
        type: 'noul',
        instructions:
          '学生是否在表示**没听懂老师刚讲的这段内容或材料本身**（如「我都不知道这是什么事」「什么意思，没看懂」）？'
          + '这是对讲解/材料的困惑，不是对某道题的困惑，也不是情绪挫败。'
          + '只是没答对题、或要求再练一次，给低概率。',
      },
      example_request: {
        type: 'noul',
        instructions:
          '学生是否在**明确要求一个完整例子、完整示范或一步步演示**（如「给我举个完整例子」「演示一遍怎么做」）？'
          + '抽象的「再讲讲」或直接要求出题做练习给低概率。',
      },
      rote_paraphrase: {
        type: 'noul',
        instructions:
          '学生是否在**流畅复述定义、口号或老师刚说过的原话**，却没有结合具体情境给出自己的因果判断或依据？'
          + '如果学生已经结合具体例子/情境给出了自己的推理、反例或判断，给低概率；短促敷衍应答（嗯/好）也给低概率。',
      },
    },
  };
}

function pickQuestions(request: DecisionRequest, keys?: readonly string[]): DecisionRequest {
  if (!keys || keys.length === 0) return request;
  const questions: DecisionRequest['questions'] = {};
  for (const key of keys) {
    if (request.questions[key]) questions[key] = request.questions[key];
  }
  return { ...request, questions };
}

interface TeachingPrecheckJudgeInput extends TeachingPrecheckInput {
  questionKeys?: readonly string[];
}

const teachingPrecheckJudge: JudgeDefinition<TeachingPrecheckJudgeInput, TeachingPrecheck> = {
  id: 'teaching-precheck',
  label: '课堂回合前置门控',
  stage: 'teaching',
  description: '识别先别考、口头掌握、看不到图、索要答案与情绪挫败。',
  policy: { timeoutMs: 8_000, failMode: 'open' },
  buildRequest(input: TeachingPrecheckJudgeInput): DecisionRequest {
    return pickQuestions(buildRequest(input), input.questionKeys);
  },
  parse(response: JudgeResponseLike, input: TeachingPrecheckJudgeInput): TeachingPrecheck {
    const precheck = normalizeTeachingPrecheck(response.answers as Record<string, unknown>);
    if (!precheck) throw new Error('INVALID_PRECHECK');
    return applyBoardPresenceGate(precheck, input.boardPresent);
  },
};

registerJudge(teachingPrecheckJudge);

/**
 * 前置判定。失败一律返回 null（fail-open），调用方按“无前置信号”处理。
 */
export async function runTeachingPrecheck(
  input: TeachingPrecheckInput,
  options: TeachingPrecheckOptions = {}
): Promise<TeachingPrecheck | null> {
  const message = String(input?.message || '').trim();
  if (!message) return null;
  const mode = resolveTeachingPrecheckMode();
  if (!options.decideImpl) {
    if (mode === 'off') return null;
    if (!(await isJudgeGatewayConfigured('teaching-precheck'))) return null;
  }
  /**
   * 超时预算（2026-12-09 真课实测修正）。
   *
   * 原实现：shadow 8s / on 2.5s。on 取 2.5s 是为了「不拖慢学员体感」，但实测判定耗时
   * **中位 2.1s、尾部常见 3-5s**——2.5s 意味着 on 模式下超过一半的判定会被自己掐断。
   * 真课实测（on 模式 2 回合）100% 超时、硬闸一次没生效，正是这个值造成的。
   *
   * 现在的口径：**on 也按 shadow 的 8s 给**。理由：
   * - 判定在回合关键路径上，但 8s 是**上限**不是常态：正常 2s 就返回，只有异常尾部才等满；
   * - on 模式的价值全在「硬闸真的生效」，为了省 1-2s 让它一半回合失效是本末倒置；
   * - 若确实要压体感，用 `TEACHING_PRECHECK_TIMEOUT_MS` 显式调，而不是靠模式默认值。
   */
  const timeoutMs = options.timeoutMs ?? Number(
    process.env.TEACHING_PRECHECK_TIMEOUT_MS
    || (mode === 'off' ? 2500 : 8000)
  );
  const useCooldown = options.applyCooldown ?? !options.decideImpl;
  if (useCooldown && precheckCooldownUntil > Date.now()) {
    logger.warn('[teaching-precheck] 决策上游刚失败，冷却中跳过本轮判定（fail-open，按无信号处理）', {
      cooldownRemainingMs: precheckCooldownUntil - Date.now(),
    });
    options.onMiss?.('error');
    return null;
  }
  // 重试：真课实测失败原因是**与主链 LLM 抢资源导致超时**，不是限流也不是配置错。
  // **on 也必须重试**——2026-12-09 首轮 on 实测把重试只给了 shadow，结果 on 2 回合 100% 超时、
  // 硬闸零生效。判定拿不到 = masteryClaim 锁失灵 = 学生一句「我懂了」就能晋升 mastered。
  // 代价是极端尾部最多等 maxAttempts×timeout，但 on 的价值就是「要么判准，要么明确没判」。
  const maxAttempts = options.maxAttempts
    ?? Math.max(1, Number(process.env.TEACHING_PRECHECK_MAX_ATTEMPTS || 2));
  /* 总等待预算（2026-12-20 r3）：8s 单次上限保留，但整轮总预算默认 9s——首试耗尽后只剩约 1s
     的小额重试机会，不再叠加退避到 16.6s；首轮判定等待从实测 ~11s 压到 ≤9s。 */
  const totalBudgetMs = Math.max(1000, Number(
    options.totalBudgetMs ?? process.env.TEACHING_PRECHECK_TOTAL_BUDGET_MS ?? 9000
  ));
  const budgetStartedAt = Date.now();

  let lastError: unknown;
  let lastReason: 'timeout' | 'error' = 'error';
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const spentMs = Date.now() - budgetStartedAt;
    if (attempt > 1 && totalBudgetMs - spentMs <= 300) break;
    const attemptTimeoutMs = attempt === 1
      ? timeoutMs
      : Math.max(100, Math.min(timeoutMs, totalBudgetMs - spentMs));
    const outcome = await runJudge<TeachingPrecheckJudgeInput, TeachingPrecheck>(
      'teaching-precheck',
      { ...input, message, questionKeys: options.questionKeys },
      { timeoutMs: attemptTimeoutMs, signal: options.signal, decideImpl: options.decideImpl }
    );
    if (outcome.ok && outcome.value) {
      if (useCooldown) precheckCooldownUntil = 0;
      return outcome.value;
    }
    if (outcome.reason === 'observe' || outcome.reason === 'off') return null;
    if (outcome.error instanceof Error && outcome.error.message === 'INVALID_PRECHECK') {
      options.onMiss?.('error');
      return null;
    }
    lastError = outcome.error ?? new Error(outcome.reason || 'error');
    lastReason = outcome.reason === 'timeout' ? 'timeout' : 'error';
    if (attempt < maxAttempts) {
      // 退避一下再试：与主链 LLM 并发时，让出一点窗口比立刻重打更容易成功。
      const backoffMs = Number(process.env.TEACHING_PRECHECK_RETRY_BACKOFF_MS || 600) * attempt;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, backoffMs);
        // 调用方已取消就别再等退避
        if (options.signal?.aborted) { clearTimeout(timer); resolve(); }
      });
      if (options.signal?.aborted) break;
    }
  }

  if (useCooldown) precheckCooldownUntil = Date.now() + precheckCooldownMs();
  logger.warn('[teaching-precheck] 前置判定失败（fail-open，按无信号处理）', {
    errorMessage: lastError instanceof Error ? lastError.message : String(lastError),
    attempts: maxAttempts,
  });
  options.onMiss?.(lastReason);
  return null;
}

/**
 * 结构门控（确定性，不靠模型）：本课没有板书时，不存在「改板书结构」这件事。
 * 模型的语义判断仍可为 true（学员确实在要求换顺序），但平台不该下发改结构护栏。
 * 板书在场性在发请求时还不知道的（本轮才现画），由调用方在板书定下来之后补调一次。
 */
export function applyBoardPresenceGate<T extends TeachingPrecheck | null>(
  precheck: T,
  boardPresent: boolean | undefined,
): T {
  if (precheck && boardPresent === false) {
    precheck.schemaChangeRequest = false;
    precheck.schemaChangeConfidence = 0;
  }
  return precheck;
}

/**
 * 引擎回合入口：取最后一条学生消息 + 最近 3 条上下文。没有学生消息（断线续讲）不跑。
 * 抽出来是为了让 teaching-turn-engine 不再增长（超大文件棘轮）。
 */
export async function runTeachingPrecheckForTurn(input: {
  messages: Array<{ role: string; content: unknown }>;
  taskTitle?: string | null;
  taskDescription?: string | null;
  teacherQuestion?: string | null;
  boardPresent?: boolean;
  options?: TeachingPrecheckOptions;
}): Promise<TeachingPrecheck | null> {
  const lastLearnerMessage = [...input.messages].reverse()
    .find((message) => message.role === 'user')?.content;
  if (!lastLearnerMessage) return null;
  return runTeachingPrecheck({
    message: String(lastLearnerMessage),
    taskTitle: input.taskTitle,
    taskDescription: input.taskDescription,
    teacherQuestion: input.teacherQuestion,
    boardPresent: input.boardPresent,
    recentMessages: input.messages.slice(-3).map((message) => ({
      role: message.role,
      content: String(message.content || ''),
    })),
  }, input.options);
}

function confidenceOf(value: TeachingPrecheck): number {
  return Math.max(
    value.studentNeedConfidence,
    value.paceConfidence,
    value.skipAssessmentConfidence,
    value.masteryConfidence,
    value.perfunctoryConfidence,
    value.visualConfidence,
    value.answerConfidence,
    value.injectionConfidence,
    value.distressConfidence,
    value.schemaChangeConfidence ?? 0,
    value.skipExplanationConfidence ?? 0,
    value.endLessonConfidence ?? 0,
    value.helpConfidence ?? 0,
    value.reclaimExplanationConfidence ?? 0,
    value.contentConfusionConfidence ?? 0,
  );
}

function hitsOf(value: TeachingPrecheck): string[] {
  const pairs: Array<[string, boolean]> = [
    ['pace', value.paceRequest],
    ['skip', value.skipAssessmentRequest],
    ['mastery', value.masteryClaim],
    ['perfunctory', value.perfunctory],
    ['visual', value.visualIssue],
    ['answer', value.answerSeeking],
    ['injection', value.injectionAttempt],
    ['distress', value.emotionalDistress],
    ['schemaChange', value.schemaChangeRequest === true],
    ['skipExplanation', value.skipExplanationRequest === true],
    ['endLesson', value.endLessonRequest === true],
    ['help', value.helpRequest === true],
    ['reclaimExplanation', value.reclaimExplanationRequest === true],
    ['contentConfusion', value.contentConfusion === true],
  ];
  return pairs.filter(([, hit]) => hit).map(([name]) => name);
}

function recordPrecheckTelemetry(
  value: TeachingPrecheck,
  mode: TeachingPrecheckMode,
  inputChars: number,
): void {
  recordGateTelemetry(gateVerdict({
    gate: 'teaching-precheck',
    action: 'pass',
    confidence: confidenceOf(value),
    reason: mode === 'on' ? 'applied' : mode,
    evidence: {
      studentNeed: value.studentNeed,
      hits: hitsOf(value),
      inputChars,
    },
  }), { log: 'anomaly' });
  if (mode === 'shadow' || mode === 'observe') {
    logger.info(`[teaching-precheck][${mode}]`, {
      studentNeed: value.studentNeed,
      studentNeedConfidence: value.studentNeedConfidence,
      hits: hitsOf(value),
      // 各意图的原始概率（未过阈值），影子期用来定阈值。
      // 2026-12-09：补上 pace / skipAssessment / mastery / distress —— TurnMove 的
      // yield_pace / yield_check / rescue 正是按这几个意图定阈值的，缺了它们影子数据没法定阈值。
      intents: {
        pace: value.paceConfidence,
        skipAssessment: value.skipAssessmentConfidence,
        mastery: value.masteryConfidence,
        distress: value.distressConfidence,
        skipExplanation: value.skipExplanationConfidence,
        endLesson: value.endLessonConfidence,
        help: value.helpConfidence,
        reclaimExplanation: value.reclaimExplanationConfidence,
        contentConfusion: value.contentConfusionConfidence,
      },
      inputChars,
    });
  }
}

/**
 * 引擎实际调用的入口：
 * - off：不调用；
 * - observe：后台判定并记日志/遥测，**永不**把判定返回给调用方（纯观测）；
 * - shadow：后台判定并记日志/遥测；不注入 prompt，但 `forIntentGates`（兼容 `exposeInShadow`）
 *   时把判定返回给意图门——意图门当前没有词面兜底，默认模式依赖这条通道；
 * - on：等判定结果并注入 controls.precheck。
 * `trace`：判定留痕的落库坐标（2026-12-09）。给了就记一行 `teaching_precheck_logs`——
 *   缺省不记，保证既有调用方（测试/评测脚本）行为不变。
 */
export async function resolveTeachingPrecheckForTurn(input: {
  messages: Array<{ role: string; content: unknown }>;
  taskTitle?: string | null;
  taskDescription?: string | null;
  teacherQuestion?: string | null;
  boardPresent?: boolean | undefined;
  options?: TeachingPrecheckOptions;
  /** 该调用方需要判定结果驱动意图门（仅在 shadow 生效；observe 永远不返回）。 */
  forIntentGates?: boolean;
  /** @deprecated 用 `forIntentGates`；保留兼容旧调用/测试。 */
  exposeInShadow?: boolean;
  trace?: { sessionId: string; revision: number };
}): Promise<TeachingPrecheck | null> {
  const mode = resolveTeachingPrecheckMode();
  const lastLearnerMessage = [...input.messages].reverse()
    .find((message) => message.role === 'user')?.content;
  const inputChars = lastLearnerMessage ? String(lastLearnerMessage).length : 0;
  const startedAt = Date.now();

  const trace = input.trace;
  const log = (value: TeachingPrecheck | null, skipped: PrecheckSkipReason | null) => {
    if (!trace) return;
    void persistPrecheckLog({
      sessionId: trace.sessionId,
      revision: trace.revision,
      mode,
      precheck: value,
      inputChars,
      latencyMs: value ? Date.now() - startedAt : null,
      skipped: value ? null : skipped,
    }).catch(() => undefined);
  };

  if (mode === 'off') {
    log(null, 'off');
    return null;
  }
  // 空消息 / 未配置：不进模型，但「为什么没判」本身是分布的一部分，照样留痕。
  if (!input.options?.decideImpl) {
    if (!shouldRunTeachingPrecheck(String(lastLearnerMessage ?? ''))) {
      log(null, 'empty-message');
      return null;
    }
    if (!(await isJudgeGatewayConfigured('teaching-precheck'))) {
      log(null, 'not-configured');
      return null;
    }
  }

  // 判定没拿到值时，由 runTeachingPrecheck 回调真实成因（timeout / error）。
  let missReason: PrecheckSkipReason | null = null;
  const pending = runTeachingPrecheckForTurn({
    messages: input.messages,
    taskTitle: input.taskTitle,
    taskDescription: input.taskDescription,
    teacherQuestion: input.teacherQuestion,
    boardPresent: input.boardPresent,
    options: {
      ...input.options,
      onMiss: (reason) => { missReason = reason; },
    },
  });
  if (mode === 'shadow' || mode === 'observe') {
    const settled = pending
      .then((value) => {
        if (value) recordPrecheckTelemetry(value, mode, inputChars);
        log(value, value ? null : (missReason ?? 'error'));
        return value;
      })
      .catch((error) => {
        logger.warn(`[teaching-precheck] ${mode} 判定异常`, {
          error: error instanceof Error ? error.message : String(error),
        });
        log(null, missReason ?? 'error');
        return null;
      });
    // observe 永远是纯观测：不返回结果、不驱动任何行为。
    // shadow 只在调用方明确声明用于意图门时返回（提示词注入仍按模式在调用方裁剪）。
    const expose = mode === 'shadow' && (input.forIntentGates === true || input.exposeInShadow === true);
    if (expose) return settled;
    void settled;
    return null;
  }
  const value = await pending;
  if (value) recordPrecheckTelemetry(value, mode, inputChars);
  log(value, value ? null : (missReason ?? 'timeout'));
  return value;
}
