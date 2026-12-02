import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { getAPIGateway } from '../../gateway/api-gateway';
import type { ChatMessage } from '../../gateway/api-gateway';
import type { TeachingSessionRecord } from './TeachingSessionRepository';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import type { AnchorProbePlan } from '../learner/anchor-probe';
import { shouldRunAnchorProbe, partitionDelayedAnchorCandidates, selectAnchorCandidates, evaluateAnchorProbeOutcome } from '../learner/anchor-probe';
import { recordDegradation, degradationCause } from '../../skills/degradation-telemetry';
import {
  ANCHOR_RESULT_LOOKBACK,
  summarizeAnchorEvidence,
  buildAnchorSignalSource,
  buildDelayedAnchorCandidatesFromLearnerSignals,
  resolveDelayedAnchorDays,
  deriveTurnsSinceLastProbe,
  buildAnchorCandidatesFromLearnerSignals,
  buildAnchorResultEvidence,
  anchorResultEvidenceKey,
} from './anchor-probe-emit';
import { simulatedNowOr } from '../../services/virtual-lab/simulation-clock-context';
import { buildEvidenceProvenance } from '../learner/evidence-provenance';
import {
  CHECKPOINT_MAX_ATTEMPTS,
  normalizeForKeywordMatch,
  parseSessionArtifacts,
  resolveUnderstandingReading,
  type CheckpointConceptAttribution,
} from './checkpoint-shared';

/**
 * 教学检查点纯函数域（架构审计 §5 行动 #2：AITeachingCoordinator 按领域拆分）
 *
 * 职责：检查点类型契约（TeachingCheckpoint 及提交载荷/结果）、出题判定（shouldEmitCheckpoint）、
 * 待答读取（getPendingCheckpoint）、历史汇总（summarizeCheckpointHistory）、
 * 客观判分（judgeCheckpointAnswer：选择题 id 集合匹配 + 简答关键词包含）、
 * 结果挂载（checkpointForMessageResult）、状态继承与答案键剥离（服务端答案绝不下发）。
 * 自 AITeachingCoordinator 头部迁出，行为保持不变；AITeachingCoordinator re-export
 * 维持既有 import 路径。
 */
export interface TeachingCheckpoint {
  id: string;
  type: 'single_choice' | 'multi_choice' | 'short_answer';
  title: string;
  question: string;
  options?: Array<{ id: string; text: string }>;
  allowSkip?: boolean;
  contextHint?: string;
  /** 答案键（服务端保存，**不下发给学生**）：选择题的正确选项 id */
  correctOptionIds?: string[];
  /** 答案键：简答题的必备要点（代码按包含判定） */
  expectedKeywords?: string[];
  /**
   * 独立锚题探针标记（Q13/B4）：仅当本轮由 `anchor-probe` 选定目标时才存在。
   * 探针结果只写 `learner_evidence: anchor:result` 作为**待复核信号**，绝不静默改写掌握/难度/BKT。
   * 非锚题检查点不带该字段（保持与历史产出逐字节一致）。
   */
  purpose?: 'anchor';
  /** 锚题目标概念（注入提示词、写入证据行，便于人工复核） */
  anchorConceptKey?: string;
  /** 锚题期望信念：mastered→答错即 false_mastery；struggling→答对即 false_struggle */
  anchorExpectedBelief?: 'mastered' | 'struggling';
  /**
   * 锚题种类（Q8 测量深化）：`independent`（Q13 独立证伪，缺省） / `delayed`（延迟保持率复测）。
   * 随 `inheritTeachingState` 跨回合继承，供结果留痕区分两类探针。
   */
  anchorKind?: 'independent' | 'delayed';
  /** 延迟锚题的自然日间隔（UTC 日界，仅 `anchorKind='delayed'`）；用于"间隔 vs 保持率" */
  anchorIntervalDays?: number;
  /**
   * 概念归属（F1 修复轮 a）：普通检查点带上当前教学点的知识身份——失败证据据此挂到概念，
   * 掌握聚合仲裁（KnowledgeStateService.merge 的 code 负证据阻断）与误解失败路由才有可用键。
   * **锚题探针不带**：其归属由 `anchorConceptKey` 承载，且纪律 2 禁止锚题结果改写掌握，
   * 不得经本通道进入聚合。无归属的存量检查点（历史行）三字段皆缺省。
   */
  conceptName?: string;
  conceptKey?: string;
  conceptSource?: CheckpointConceptAttribution['conceptSource'];
  /**
   * 复述问标记（2026-11-13 修复批 4，ASSESSMENT_REPEAT_RECALL 课堂聚类 5/5）：
   * 发射时代码判定「答案键已在教师已说过的内容里逐字出现」——材料已被教师贴过标签，
   * 该题是对已给口径的复述确认而非迁移检验。只标 `true`（缺省即 false，旧行天然兼容），
   * 随 pending → checkpointHistory 留档，供下一题出题门槛读「上一问是否复述型」。
   * 仅标记布尔、不含答案键，stripCheckpointAnswerKeys 原样保留。
   */
  answerAlreadyGiven?: true;
}

export interface CheckpointSubmitPayload {
  selectedOptionIds?: string[];
  answerText?: string;
  /** 跳过检查点：清除待处理检查点并记录历史，不触发教学回合 */
  skip?: boolean;
}

export interface CheckpointSubmitResult {
  passed: boolean;
  feedback: string;
  hint?: string;
  revision: number;
  /**
   * 答错重答时引擎就地换题面（#50，同 cpId）后的最新待答检查点（答案键已剥离）。
   * 提交响应必须带回它：否则前端收掉旧卡后新题只有正文文本、渲染不出作答卡，
   * 学员要么刷新页面（/detail 恢复路径）要么把答案当普通消息发（绕开代码裁决）。
   * 答对/跳过/到顶强消时为 null（检查点已消费，无卡可挂）。
   */
  checkpoint?: TeachingCheckpoint | null;
  /** 契约四件套随提交回合下发：小测是拿证据的主通道；出站已剥离答案键 */
  lessonContract?: Record<string, any> | null;
  lessonReport?: Record<string, any> | null;
  exitTicket?: Record<string, any> | null;
  branch?: Record<string, any> | null;
  /** 课堂阶段摘要（提交回合下发；缺了前端阶段条会回落到「协议未生效」） */
  lessonPhase?: Record<string, any> | null;
  /** 本回合同步产出的板书/结构图/配图（缺席则白板卡在旧 revision，直到刷新） */
  figures?: any[];
  diagrams?: Array<{ engine: string; code: string; caption?: string | null }>;
  images?: Array<{ url: string; caption?: string | null; prompt?: string; kind?: string | null }>;
  /** 知识点与确认动作组 */
  knowledgePoint?: string | null;
  knowledgePoints?: any[];
  confirmCheck?: { prompt?: string; actions: Array<{ label: string; message: string }> } | null;
  /** 同伴伴学触发与完课信号 */
  peerTriggered?: boolean;
  peerMessage?: string | null;
  peerStrategy?: string | null;
  peerFollowUpQuestions?: string[];
  isCompletion?: boolean;
}

export function shouldEmitCheckpoint(  session: {
    messages: Array<{
      role: string;
      analysis?: any;
      /** 兼容真实 TeachingSessionMessage：字符串标签（不是对象） */
      knowledgePoint?: string | null;
      knowledgePoints?: Array<{ name?: unknown; status?: unknown; progress?: unknown }> | null;
    }>;
  },
  teachingState: Record<string, any> | null | undefined,
): boolean {
  if (getPendingCheckpoint(teachingState)) return false;
  const stage = String(teachingState?.classroomContext?.stage?.current ?? '');
  if (stage === 'wrapup') return false;
  // 首个教学回合不出题（2026-11-08 p-π案例外评实证：学生选了「先讲要点，再拿例子练」，
  // 第一条教师回复就被编排层要求出题，学生什么都没学到先挨两道审讯题）。结构事实：
  // 除开场欢迎语外教师还没有任何一条教学回复时，本节尚无可考的内容——出题节奏顺延。
  const assistantCount = session.messages.filter((message) => message?.role === 'assistant').length;
  if (assistantCount <= 1) return false;
  const lastAnalysis = [...session.messages].reverse().find((message) => message?.analysis)?.analysis;
  // 一条可依据的观测都没有（还没产生过 analysis）→ 不出题（沿用旧行为）。
  if (!lastAnalysis) return false;
  // ── 2026-11-11 第二刀：显性小测降频为「单焦点通关守门员」 ──
  // 旧逻辑「understanding<0.6 → 2 条消息加速出题」已删除：学生懵的时候需要的是支架
  // （scaffold/demonstrate），越懵越弹考题只会把挫败感拉满（CLT 反着用）。
  // 新口径：每个当前焦点最多出 1 道「通关证明」，且只在上一轮已基本走通、准备收口时出；
  // 过程验证交给隐性对话互动（co-create 判对即推进看板，见 teaching-turn 回合意图三分）。
  const understanding = resolveUnderstandingReading(lastAnalysis.understanding);
  const lastAssistant = [...session.messages].reverse().find((message) => message?.role === 'assistant');
  const points = Array.isArray(lastAssistant?.knowledgePoints) ? lastAssistant.knowledgePoints : [];
  const focusPoint = points.length > 0 ? points[points.length - 1] : null;
  const focusName = typeof focusPoint?.name === 'string'
    ? focusPoint.name
    : (typeof lastAssistant?.knowledgePoint === 'string' ? lastAssistant.knowledgePoint : '');
  const focusStatus = typeof focusPoint?.status === 'string' ? focusPoint.status : '';
  const focusProgress = Number(focusPoint?.progress);
  // ① 已收口（mastered）的焦点不再出题：答案已判，补一张卡只会多一次审讯。
  if (focusStatus === 'mastered') return false;
  // ② 单焦点一次：该焦点在本会话已经出过题（checkpointHistory 按概念归属匹配）→ 不再出。
  //    teachingState.lastCheckpointConcept 是发射时的归属兜底：历史行可能因旧数据无归属
  //    （2026-11-11 盘库真机：同一焦点出了 3 道唯一题），只看 history 会漏拦。
  const history = Array.isArray(teachingState?.checkpointHistory) ? teachingState.checkpointHistory : [];
  const focusKey = normalizeForKeywordMatch(focusName);
  if (focusKey && history.some((row: any) => {
    const rowName = String(row?.conceptName ?? row?.conceptKey ?? '');
    return rowName.length > 0 && normalizeForKeywordMatch(rowName) === focusKey;
  })) return false;
  const lastCheckpointFocus = normalizeForKeywordMatch(teachingState?.lastCheckpointConcept);
  if (focusKey && lastCheckpointFocus && lastCheckpointFocus === focusKey) return false;
  // ③ 收口信号（以上一轮输出为准）：理解度 ≥ 0.7，或当前焦点 progress ≥ 60。
  //    读数不可观测（null）时不用低值否决也不加速——无信号即不出题。
  const nearClosure = (typeof understanding === 'number' && understanding >= 0.7)
    || (Number.isFinite(focusProgress) && focusProgress >= 60);
  if (!nearClosure) return false;
  // ④ 待答票已在上方闸掉；「与 isCompletionCandidate 同轮」由引擎侧 `!completionReady`
  //    兜底（teaching-turn-engine 的 checkpointEmissionEligible），此处不重复实现。
  return true;
}

/**
 * 答错后的强制重测冷却（2026-11-24 真跑复盘）。
 *
 * 背景：契约缺证据时引擎会走 `forceCheckpoint` 旁路（teaching-turn-engine），
 * 该旁路不受「单焦点一次 / 临界收口」闸门约束。真跑里学生同一 KC 连续答错 2 次、
 * 已切进 intervention（allowCheckpoint=false），1 分钟后又被强制换题重测同一 KC：
 * 2 道题 / 4 次作答全部落在同一个概念上，体感就是「每两轮挨一道审讯」。
 *
 * 口径：最近一次**代码判错**的检查点之后，至少要有 2 轮辅导（3 条教师回复：判错反馈 +
 * 两轮教学）才允许再次强制出题；把「先辅导、再验证」写进代码，而不是只靠提示词。
 * 正常出题闸门不受影响（understanding<0.7 时本来就不出题）。
 */
export const CHECKPOINT_RETRY_COOLDOWN_ASSISTANT_TURNS = 3;

export function isCheckpointRetryCoolingDown(
  session: { messages: Array<{ role?: string; timestamp?: string | Date | null }> },
  teachingState: Record<string, any> | null | undefined,
  cooldownTurns: number = CHECKPOINT_RETRY_COOLDOWN_ASSISTANT_TURNS,
): boolean {
  const history = Array.isArray(teachingState?.checkpointHistory) ? teachingState.checkpointHistory : [];
  const lastFailed = [...history]
    .reverse()
    .find((row: any) => row && row.passed === false && row.voided !== true);
  if (!lastFailed?.submittedAt) return false;
  const failedAt = new Date(lastFailed.submittedAt).getTime();
  if (!Number.isFinite(failedAt)) return false;
  const assistantTurnsAfter = (session.messages || []).filter((message) => {
    if (message?.role !== 'assistant' || !message.timestamp) return false;
    const at = new Date(message.timestamp).getTime();
    return Number.isFinite(at) && at > failedAt;
  }).length;
  return assistantTurnsAfter < cooldownTurns;
}

/**
 * 契约缺口是否**只剩已判错的 KC**（2026-11-24 真跑复盘）。
 *
 * 真跑样本：本节唯一缺证据的 KC 就是「锁定钟点格读数」，而它已经在本会话被两个 cpId
 * 判错 4 次。forceCheckpoint 每轮仍会为它出题——但学生刚被讲解/纠错后再答，拿到的
 * 是「提示后通过」，本来就不满足「独立证据」；继续重测既补不上契约，也把课堂变成审讯。
 *
 * 口径：把 missingKcs + independentGapKcs 归一后，若每个目标 KC 都已有一次代码判错，
 * 就不再用 forceCheckpoint 去追；本节以 met=false 诚实收口，把独立验证留给下一节。
 * 只要还有一个「从未被判错」的缺口，就仍然允许强制出题（那才是真正缺证据的 KC）。
 */
export function hasOnlyAlreadyFailedGaps(
  targets: unknown[],
  teachingState: Record<string, any> | null | undefined,
): boolean {
  const normalize = (value: unknown) => normalizeForKeywordMatch(String(value ?? ''));
  const normalizedTargets = [...new Set(targets.map(normalize).filter(Boolean))];
  if (normalizedTargets.length === 0) return false;
  const history = Array.isArray(teachingState?.checkpointHistory) ? teachingState.checkpointHistory : [];
  const failed = new Set(
    history
      .filter((row: any) => row && row.passed === false && row.voided !== true)
      .map((row: any) => normalize(row.conceptName ?? row.conceptKey))
      .filter(Boolean),
  );
  return normalizedTargets.every((target) => failed.has(target));
}

/**
 * 检查点形状归一：LLM 偶发把「带选项的单选题」标成 short_answer，同时给出
 * options + correctOptionIds + expectedKeywords。前端按“有选项”渲染成选择题并只提交
 * selectedOptionIds，后端若仍按 short_answer 走关键词判分，就会拿空 answerText 判错并抛
 * “缺少作答内容”，形成只能跳过、无法通过的检查点。
 *
 * 归一规则（只改类型，不丢答案键，方便事后审计）：
 * - short_answer + options → 按答案键数量归一为 single_choice / multi_choice；
 * - 其余形状原样返回。
 */
export function normalizeCheckpointShape<T extends Pick<TeachingCheckpoint, 'type' | 'options' | 'correctOptionIds'>>(
  checkpoint: T,
): T {
  if (checkpoint.type !== 'short_answer') return checkpoint;
  const options = Array.isArray(checkpoint.options) ? checkpoint.options : [];
  if (options.length === 0) return checkpoint;
  const keySize = Array.isArray(checkpoint.correctOptionIds)
    ? checkpoint.correctOptionIds.filter((id) => typeof id === 'string' && id.trim()).length
    : 0;
  return {
    ...checkpoint,
    type: keySize > 1 ? 'multi_choice' : 'single_choice',
  } as T;
}

export function getPendingCheckpoint(teachingState: Record<string, any> | null | undefined): TeachingCheckpoint | null {
  const raw = teachingState?.pendingCheckpoint
    || parseSessionArtifacts(teachingState).pendingCheckpoint
    || null;
  return raw ? normalizeCheckpointShape(raw as TeachingCheckpoint) : null;
}

/** 归一混合形状并记录一次降级事实（供出题入口使用；纯读路径保持静默）。 */
export function normalizeCheckpointWithTelemetry<T extends Pick<TeachingCheckpoint, 'type' | 'options' | 'correctOptionIds'>>(
  checkpoint: T,
  declaredType: string,
): T {
  const normalized = normalizeCheckpointShape(checkpoint);
  if (normalized.type !== declaredType) {
    recordDegradation({
      source: 'ai-teaching/teaching-turn-checkpoint',
      faultCategory: 'SCHEMA_VIOLATION',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['checkpoint.type'],
      mitigationApplied: 'normalize-short-answer-with-options-to-choice',
      rootCauseMessage: `checkpoint declared ${declaredType} but carried ${checkpoint.options?.length ?? 0} options; normalized to ${normalized.type}`,
    });
  }
  return normalized;
}

/**
 * 检查点消费决策（纯函数，供单测）：
 * - 答对 → 消费（清 pendingCheckpoint）。
 * - 答错且同一 cpId 累计作答已达 CHECKPOINT_MAX_ATTEMPTS → 强制消费（exhausted=true），
 *   打破「同一题逐轮原样重发」的循环（2026-10-03 完结课堂裸审计 P1：实测最极端 36 次/节、
 *   50/60 节课中招）。到顶后清 pendingCheckpoint，老师可换表征出新题/推进。
 * - 其余（答错且未到顶）→ 保留 pendingCheckpoint，允许重答。
 */
export function resolveCheckpointConsumption(
  passed: boolean,
  sameCheckpointAttempts: number,
): { consume: boolean; exhausted: boolean } {
  if (passed) return { consume: true, exhausted: false };
  const exhausted = sameCheckpointAttempts >= CHECKPOINT_MAX_ATTEMPTS;
  return { consume: exhausted, exhausted };
}

/**
 * 同题复问检测（TONIGHT-BROAD-2026-10-07 宽域 C 轨缺陷②）：候选题面归一后与本会话
 * `checkpointHistory` 里**已出过**的题面相同 → 命中「同一道题学生已经答过/跳过了，不要再问第二遍」。
 *
 * 为什么需要（纯函数，供单测）：出题闸门（teaching-turn-engine 的检查点产生分支）此前只看
 * 「无 pendingCheckpoint + 距上次出题 ≥4 条消息」，**不看题面文本**——模型两轮生成完全同文的
 * 题面即落两条 checkpoint（id 各自新生成），学生被问两遍。提示词侧的 checkpointHistory 摘要
 * 只是软提醒，不是防护。
 *
 * 口径：归一复用判分同源的 `normalizeForKeywordMatch`（小写、去空白与常见标点）——空格/标点/
 * 大小写异写视为同题；**只拦"完全同文"，不做相似度判断**（换表征的新题不得被误杀）。
 * 历史行优先读 `question`（本修复起写侧落全文题面），缺省回退 `title`（旧行只有 ≤20 字派生题面，
 * 短题仍可拦；长题 title 带省略号，归一后不会与完整题面相等 → 不误判）。
 * 空题面/无题面一律返回 false（不因脏数据误抑制）。
 */
export type CheckpointDedupeCandidate =
  | string
  | { question?: unknown; options?: unknown };

/** 选项集合指纹：只有 ≥2 个选项才参与判等（避免「是/否」二选一这种通用题被误杀） */
function optionFingerprint(options: unknown): string | null {
  if (!Array.isArray(options)) return null;
  const texts = options
    .map((option) => {
      const raw = option && typeof option === 'object'
        ? (option as { text?: unknown; label?: unknown }).text ?? (option as { label?: unknown }).label
        : option;
      return normalizeForKeywordMatch(raw);
    })
    .filter(Boolean)
    .sort();
  return texts.length >= 2 ? texts.join('|') : null;
}

export function isDuplicateCheckpointQuestion(history: unknown, candidate: CheckpointDedupeCandidate): boolean {
  const question = typeof candidate === 'string' ? candidate : candidate?.question;
  const target = normalizeForKeywordMatch(question);
  const targetOptions = typeof candidate === 'string' ? null : optionFingerprint(candidate?.options);
  if (!target && !targetOptions) return false;
  const rows = Array.isArray(history) ? history : [];
  return rows.some((row) => {
    const asked = normalizeForKeywordMatch(row?.question ?? row?.title);
    if (target && asked.length > 0 && asked === target) return true;
    // 换措辞但选项集合完全相同 = 同一道选择题（#50：只拦同文会放过「改个说法再问」）
    if (targetOptions) {
      const askedOptions = optionFingerprint(row?.options);
      if (askedOptions && askedOptions === targetOptions) return true;
    }
    return false;
  });
}

/* ──────────────── 复述问判定（2026-11-13 修复批 4，可复算门槛） ────────────────
 * 课堂评审 ASSESSMENT_REPEAT_RECALL 聚类（重评 5/5 课全中）的病历单口径：教师先给出结论
 * （贴标签），检查点再让学习者确认这个刚给出口径——答对只证明记住了口径，不证明会把口径
 * 用到未被贴标签的新情形（迁移检验缺席）。提示词 rule 243 已把迁移定为出题默认形态，
 * 这里给出它的**代码面可复算**判定，供编排层拦截「连续两问都复述已给答案」。
 *
 * 判定口径（纯函数，不碰 LLM）：检查点的答案键——选择题正确选项的文本、简答题要点词——
 * 归一后在**教师已说过的内容**（此前各轮回复 + 本轮回复）里逐字出现 → 该题问的是已贴标签
 * 材料。要点词/选项文本太短（<8 个归一字符）不参与：单个术语（如「显名否决权」）在教学
 * 中必然出现过，按它判会把一切简答误判成复述；逐字结论（长语句）才是复述确认的可靠指纹。
 * 无答案键（历史题只剩题面、选择题无 correctOptionIds）→ 判不了，返回 false（不误杀）。
 */
export interface CheckpointRecallCandidate {
  options?: Array<{ id?: unknown; text?: unknown }>;
  correctOptionIds?: string[];
  expectedKeywords?: string[];
}

/** 归一后短于此的答案片段不参与复述比对（防「教学必然提过的术语」造成全量误判） */
const RECALL_MIN_ANSWER_CHARS = 8;

export function isCheckpointAnswerAlreadyGiven(
  candidate: CheckpointRecallCandidate,
  priorTeacherContent: string | Array<string | undefined | null>,
): { recall: boolean; matched?: string } {
  const correctIds = new Set(
    (Array.isArray(candidate.correctOptionIds) ? candidate.correctOptionIds : []).map((id) => String(id)),
  );
  const fragments: string[] = [];
  for (const option of Array.isArray(candidate.options) ? candidate.options : []) {
    if (!correctIds.has(String(option?.id))) continue;
    const normalized = normalizeForKeywordMatch(option?.text);
    if (normalized.length >= RECALL_MIN_ANSWER_CHARS) fragments.push(normalized);
  }
  for (const keyword of Array.isArray(candidate.expectedKeywords) ? candidate.expectedKeywords : []) {
    const normalized = normalizeForKeywordMatch(keyword);
    if (normalized.length >= RECALL_MIN_ANSWER_CHARS) fragments.push(normalized);
  }
  if (fragments.length === 0) return { recall: false };
  const scan = normalizeForKeywordMatch(
    Array.isArray(priorTeacherContent) ? priorTeacherContent.filter(Boolean).join('\n') : priorTeacherContent,
  );
  if (!scan) return { recall: false };
  const matched = fragments.find((fragment) => scan.includes(fragment));
  return matched ? { recall: true, matched } : { recall: false };
}

export function summarizeCheckpointHistory(raw: unknown): {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  voided: number;
  recent: Array<{ title: string; passed: boolean; skipped?: boolean; understanding?: number }>;
} | null {
  const rows = Array.isArray(raw) ? raw : [];
  if (rows.length === 0) return null;
  // 作废行（control.voidCheckpoint，2026-11-07）：教师侧撤销的题**既非通过也非失败**。
  // 此前 voided 行无 skipped 标记 → 被算进 failed、并落进 recent 的 passed:false，而本摘要
  // 是**唯一**会把检查点历史变成模型可见文本的出口（teaching-turn-shared.ts:145 注入
  // scenario.checkpointHistory），提示词又要求「对 recent 里 passed=false 的点…改用另一种表征
  // 再确认一次」（teaching-turn.yaml 的 checkpointHistory 条）——于是作废回合的下一轮，模型会把
  // 刚作废的题换个说法再问一遍，正是作废通道要消除的形态。
  // 口径：先按 voided 把行分成互斥两组（作废行只计入 voided，不再参与 passed/skipped/failed），
  // 保证 total = passed + failed + skipped + voided 且 failed 永不为负；作废行也**不进 recent**
  // （不构成“再确认”候选）。同题复问防护仍由 isDuplicateCheckpointQuestion 直读原始
  // checkpointHistory 兜底，不依赖本摘要。skip（学生跳过）语义不变，仍留在 recent 里。
  const voidedRows = rows.filter((row) => row?.voided === true);
  const activeRows = rows.filter((row) => row?.voided !== true);
  const passed = activeRows.filter((row) => row?.passed === true).length;
  const skipped = activeRows.filter((row) => row?.skipped === true).length;
  const voided = voidedRows.length;
  return {
    total: rows.length,
    passed,
    failed: activeRows.length - passed - skipped,
    skipped,
    voided,
    recent: activeRows
      .slice(-5)
      .map((row) => ({
        title: String(row?.title ?? row?.checkpointId ?? ''),
        passed: row?.passed === true,
        ...(row?.skipped === true ? { skipped: true } : {}),
        ...(typeof row?.understanding === 'number' ? { understanding: row.understanding } : {}),
      })),
  };
}

export interface CheckpointCodeJudgement {
  /** code = 代码按答案键裁决（独立传感器）；model-rubric = 简答要点词面未全命中时的模型语义复核（2026-11-08 分级判分）；model-reference = 无答案键，退回模型/完成度派生（同步标记，不冒充独立） */
  judgedBy: 'code' | 'model-rubric' | 'model-reference';
  passed: boolean;
  detail: string;
}

/* ────────────────────────── 掌握聚合仲裁（F1 修复轮 b，2026-10-06） ──────────────────────────
 * R1 finding A2：knowledgeState 只升不降（KnowledgeStateService merge 默认 allowDegrade=false）
 * + 失败证据无概念归属 → 同会话内 code 裁决失败（含 attempts_exhausted）不影响任何掌握聚合，
 * VL-1 两败仍 mastered@100。修复：聚合按**检查点归属概念**消费 code 负证据——
 * 本会话内有 code 失败的概念不得晋升 mastered（阻断晋升；不做普通课降级，复习课通道不动）。
 */

/** code 负证据仲裁的聚合形状（喂给 KnowledgeStateService.merge 的第 4 参） */
export interface CheckpointCodeArbitration {
  /** 本会话内有 code 裁决失败（检查点归属）的概念名——merge 对其阻断 mastered 晋升 */
  codeFailedConceptNames: string[];
  /** 本会话内有 code 裁决记录（无论对错）的概念名——授予处 evidenceSource 标注用 */
  codeJudgedConceptNames: string[];
}

/**
 * 从检查点历史（+ 本回合裁决）聚合 code 负证据（纯函数，供单测）。
 *
 * 口径：
 * - 只认 `judgedBy==='code'`（答案键裁决）与 `judgedBy==='model-rubric'`（2026-11-08 起简答
 *   词面未全命中后的模型语义复核）的行——两者都是独立于教学回合模型自评的裁决；简答升级后
 *   model-rubric 是该通道的**唯一**裁决来源，排除它会让简答负证据整体失明；
 *   model-reference 派生判定与 skip 不构成负证据；
 * - 只认带 `conceptName` 归属的行（F1 修复轮 a 起落档；历史无归属行无法定位概念，不误伤）；
 * - **attempts_exhausted 不需单独通道**：它由同一检查点的失败作答行派生，失败行本身即负证据；
 * - 本回合裁决显式并入：merge 在判分落 checkpointHistory 之前执行（teaching-turn-engine 内
 *   mergedKnowledge 先算、checkpoint 分支后走），当轮失败必须从入参带上。
 */
export function buildCheckpointCodeArbitration(
  history: unknown,
  currentVerdict?: { judgedBy?: string; passed?: boolean } | null,
  currentCheckpoint?: Pick<TeachingCheckpoint, 'conceptName'> | null,
): CheckpointCodeArbitration {
  const failed = new Set<string>();
  const judged = new Set<string>();
  const rows = Array.isArray(history) ? history : [];
  for (const row of rows) {
    if (!row || (row.judgedBy !== 'code' && row.judgedBy !== 'model-rubric')) continue;
    const name = typeof row.conceptName === 'string' ? row.conceptName.trim().toLowerCase() : '';
    if (!name) continue;
    judged.add(name);
    if (row.passed === false) failed.add(name);
  }
  const currentName = typeof currentCheckpoint?.conceptName === 'string'
    ? currentCheckpoint.conceptName.trim().toLowerCase()
    : '';
  if (currentName && currentVerdict
    && (currentVerdict.judgedBy === 'code' || currentVerdict.judgedBy === 'model-rubric')) {
    judged.add(currentName);
    if (currentVerdict.passed === false) failed.add(currentName);
  }
  return {
    codeFailedConceptNames: Array.from(failed),
    codeJudgedConceptNames: Array.from(judged),
  };
}

/** 归一化选项 id 集合（大小写/空白容错） */
function normalizeIdSet(ids: unknown): Set<string> {
  if (!Array.isArray(ids)) return new Set();
  return new Set(ids
    .filter((id): id is string => typeof id === 'string')
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean));
}

// 简答要点包含判定的归一口径收敛到 checkpoint-shared（唯一来源）：
// 泄漏检测（teaching-turn 出口）与本判分必须同口径，漂移即误杀/漏杀。
const normalizeForMatch = normalizeForKeywordMatch;

/**
 * **代码裁决**检查点作答（2026-09-17，审计 §7 P1-1「独立传感器」）。
 *
 * 原理：此前 `passed` 由 `completionReady || 当前点已被判 mastered` 反推——**答案是模型自己的判断**，
 * 于是"检查点通过率"与"模型认为学习者懂不懂"是同一条序列（自证回路，§5.3）。
 * 有了答案键（`control.checkpoint.correctOptionIds` / `expectedKeywords`），对错可以由代码判定，
 * 这才是可用于闭环控制的、独立于 LLM 自评的观测量。
 *
 * 边界（诚实标注，不假装独立）：
 * - 没有答案键 → 返回 `null`，调用方退回旧的模型派生判定，并在证据里标 `judgedBy='model-reference'`；
 * - 简答按"要点是否出现"保守判定：宁可**漏判通过**，不误判通过（避免鼓励背关键词）；
 * - 这仍是**弱独立**：题目与答案键都由 LLM 产出，独立的是"评判学习者"这一步。
 */
export function judgeCheckpointAnswer(
  checkpoint: Pick<TeachingCheckpoint, 'type' | 'options' | 'correctOptionIds' | 'expectedKeywords'>,
  submission: { selectedOptionIds?: string[]; answerText?: string },
): CheckpointCodeJudgement | null {
  // 防御性归一：即使调用方拿到的是未归一的存量/原始对象，也按实际形状判分。
  const normalized = normalizeCheckpointShape(checkpoint);
  if (normalized.type === 'single_choice' || normalized.type === 'multi_choice') {
    const key = normalizeIdSet(normalized.correctOptionIds);
    if (key.size === 0) return null;
    const chosen = normalizeIdSet(submission?.selectedOptionIds);
    const passed = chosen.size === key.size && Array.from(chosen).every((id) => key.has(id));
    // detail 用**原始写法**（便于事后人工复核），比对用归一化集合
    const original = (ids: unknown) => Array.from(new Set((Array.isArray(ids) ? ids : [])
      .filter((id): id is string => typeof id === 'string')
      .map((id) => id.trim())
      .filter(Boolean)));
    const keyText = original(normalized.correctOptionIds).join('/');
    const chosenText = original(submission?.selectedOptionIds).join('/') || '空';
    return {
      judgedBy: 'code',
      passed,
      detail: passed
        ? `选项集合与答案键一致（${keyText}）`
        : `选项集合不一致（正确 ${keyText}，作答 ${chosenText}）`,
    };
  }

  // 简答要点支持**同义组**（全量测试报告 #14）：一个要点写成「甲|乙」= 任一写法出现即算该要点
  // 满足；要点之间仍是「全部满足才通过」。真实复盘：要点 ["重新","再做","手动"] 对 15 次
  // 概念全对的作答 15/15 判负——「手动」直接出现在题干（照抄题干即可命中，无判别力）、
  // 「再做」要求逐字复述（学生说「还得再复制一份/重填一遍」永远对不上）。生成契约已同步要求
  // 同义写法用「|」合并、不得用题干词当要点（见 prompts/core/teaching-turn.yaml）。
  const groups = (normalized.expectedKeywords || [])
    .map((raw) => String(raw ?? '')
      .split(/[|｜]/)
      .map(normalizeForMatch)
      .filter(Boolean))
    .filter((alternatives) => alternatives.length > 0);
  if (groups.length === 0) return null;
  const text = normalizeForMatch(submission?.answerText);
  const missing = groups.filter((alternatives) => !alternatives.some((alt) => text.includes(alt)));
  return {
    judgedBy: 'code',
    passed: missing.length === 0,
    detail: missing.length === 0
      ? '作答包含全部要点'
      : `缺少要点：${missing.map((alternatives) => alternatives.join('/')).join('；')}`,
  };
}

/* ───────────── 简答分级判分（2026-11-08）───────────── */

const SHORT_ANSWER_RUBRIC_JUDGE_SYSTEM_PROMPT = [
  '你是检查点简答的语义判分器。给一道简答题、它的要点评分标准（rubric，每条要点可用「|」分隔同义写法）和学生的作答，判断学生作答是否**在语义上覆盖了全部要点**。',
  '判定口径：',
  '- 逐条要点判断：学生用自己的话、同义改写表达了该要点的意思即算覆盖，不要求逐字出现 rubric 写法；',
  '- 全部要点都覆盖 → passed=true；任一要点没覆盖（答错、跑题、空泛套话、只复述题目）→ passed=false；',
  '- 你只做语义覆盖判定，不评价文笔、不补充知识、不新增要点。',
  '只输出一个 JSON 对象：{"passed": true或false, "reason": "一句话依据（≤60字，点出哪些要点已覆盖/缺失）"}',
].join('\n');

function defaultRubricJudgeCall(messages: ChatMessage[]): Promise<string> {
  // 业务代码直连 APIGateway 的第二个登记点（scripts/check-llm-call-boundary.ts ALLOWED_DIRECT_CALLERS）。
  // userId/traceId/sessionId 由 APIGateway.execute 从 getRequestContext() 继承，不丢追溯。
  return getAPIGateway().execute(
    { messages, temperature: 0, max_tokens: 400 },
    { skillId: 'teaching-turn', agentId: 'skill:teaching-turn' },
    { requestPath: 'ai-teaching/checkpoint-answer-judge' },
  ).then((response) => response?.choices?.[0]?.message?.content || '');
}

/**
 * 简答 rubric 语义复核：要点词面未全命中时的一次模型判定（temperature 0，要点键为出题时
 * 预注册 + filterAnswerLeakingKeywords 过滤后的 rubric——不是判分现场现编，防自判）。
 * 返回 null = 复核缺席（调用失败/输出非法/无作答），调用方保守保留 code 负裁决（现状行为）。
 */
export async function judgeShortAnswerByRubricModel(
  checkpoint: Pick<TeachingCheckpoint, 'question' | 'expectedKeywords'>,
  submission: { answerText?: string },
  codeJudgement: CheckpointCodeJudgement,
  judgeCall: (messages: ChatMessage[]) => Promise<string> = defaultRubricJudgeCall,
): Promise<CheckpointCodeJudgement | null> {
  const answerText = String(submission?.answerText || '').trim();
  if (!answerText) return null;
  const keywords = (checkpoint.expectedKeywords || []).map((raw) => String(raw ?? '')).filter(Boolean);
  if (keywords.length === 0) return null;
  const messages: ChatMessage[] = [
    { role: 'system', content: SHORT_ANSWER_RUBRIC_JUDGE_SYSTEM_PROMPT },
    {
      role: 'user',
      content: JSON.stringify({
        question: String(checkpoint.question ?? ''),
        rubric: keywords,
        studentAnswer: answerText,
        codeKeywordVerdict: { passed: codeJudgement.passed, detail: codeJudgement.detail },
      }),
    },
  ];
  try {
    const raw = await judgeCall(messages);
    const jsonText = String(raw || '').trim()
      .replace(/^```(?:json)?/i, '')
      .replace(/```\s*$/, '')
      .trim();
    const start = jsonText.indexOf('{');
    const end = jsonText.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('RUBRIC_JUDGE_OUTPUT_NOT_JSON');
    const parsed = JSON.parse(jsonText.slice(start, end + 1)) as { passed?: unknown; reason?: unknown };
    if (typeof parsed.passed !== 'boolean') throw new Error('RUBRIC_JUDGE_OUTPUT_INVALID');
    const reason = typeof parsed.reason === 'string' ? parsed.reason.slice(0, 120) : '';
    return {
      judgedBy: 'model-rubric',
      passed: parsed.passed,
      detail: `要点词面未全命中，模型语义复核：${parsed.passed ? '同义改写已覆盖要点' : '要点确有缺失'}${reason ? `（${reason}）` : ''}`,
    };
  } catch (error) {
    recordDegradation({
      source: 'ai-teaching/checkpoint-answer-judge',
      faultCategory: /JSON|INVALID|OUTPUT/i.test(degradationCause(error)) ? 'PARSE_FAILED' : 'UNKNOWN',
      severity: 'P3_NOTICE',
      impactedDimensions: ['checkpoint-judgement'],
      mitigationApplied: 'keep-code-keyword-verdict',
      rootCauseMessage: degradationCause(error),
    });
    return null;
  }
}

/**
 * 分级判分入口（2026-11-08）：
 * - 选择题：correctOption 确定性比对（不变，仍是独立传感器）；
 * - 简答：要点词面**全命中** = 确定性正证据，直接采纳；**未全命中**不再当场判负
 *   （同义改写 15/15 判负的根因），升级一次模型 rubric 语义复核；复核失败保守回退 code 负裁决。
 */
export async function resolveCheckpointJudgement(
  checkpoint: Pick<TeachingCheckpoint, 'type' | 'question' | 'options' | 'correctOptionIds' | 'expectedKeywords'>,
  submission: { selectedOptionIds?: string[]; answerText?: string },
  base: CheckpointCodeJudgement | null,
  judgeCall?: (messages: ChatMessage[]) => Promise<string>,
): Promise<CheckpointCodeJudgement | null> {
  if (!base || base.judgedBy !== 'code' || base.passed !== false) return base;
  if (checkpoint.type !== 'short_answer') return base;
  const modelVerdict = await judgeShortAnswerByRubricModel(checkpoint, submission, base, judgeCall);
  // 复核缺席（失败/输出非法/无作答）→ 保守保留 code 负裁决（与升级前行为一致），不退回 model-reference
  return modelVerdict ?? base;
}

/**
 * 证据 payload 的概念归属字段（F1 修复轮 a）：带归属才展开，无归属缺省（存量形状逐字节不变）。
 * 此前 checkpoint 证据 payload 不带 conceptKey（R1 H2：全库 0/5955）——失败证据无概念可挂，
 * 掌握聚合与跨课归位全部失锚。
 */
function checkpointConceptPayloadFields(checkpoint: TeachingCheckpoint): Record<string, unknown> {
  if (!checkpoint.conceptKey) return {};
  return {
    conceptName: checkpoint.conceptName ?? null,
    conceptKey: checkpoint.conceptKey,
    conceptSource: checkpoint.conceptSource ?? 'derived',
  };
}

/**
 * `checkpoint:result` 证据的幂等键（确定性派生，不含时间戳）。
 *
 * 键空间与同域两条证据互不重叠：`checkpoint:result:<id>`（本键）、
 * `checkpoint-attempt:<id>`、`anchor:<id>`——三者同属 @@unique([eventId, evidenceKey]) 命名空间，
 * 必须逐字母不同，否则一次 upsert 会覆盖另一类证据。
 */
export function checkpointResultEventId(checkpointId: string): string {
  return `checkpoint:${checkpointId}`;
}

/**
 * 检查点结果留痕（`learner_evidence` type=`checkpoint:result`）。
 *
 * 为什么单独留痕：这是**独立于 LLM 自评**的第一手观测（`judgedBy='code'` 时）——
 * 第 3 步的"目标成功率带"（§7 P1-1）与效度检验（§8 E5）都以它为输入。
 * 无答案键时也照记，但标 `judgedBy='model-reference'`，**不得**混进独立信号。
 * 置信度按来源给：code=0.95（可复算）、model-reference=0.6（模型派生，含自证风险）。
 *
 * 幂等（#173-1②）：`(eventId, evidenceKey)` 完全由 checkpointId 派生（**不含时间戳**），
 * 重试/重放走 upsert 只更新同一行。此前 eventId 带 `at.getTime()`：网关超时后同一次提交重试
 * 会新建一行，同一道题在证据表里叠加多条（成功率分母虚高、重放无法识别）。代价是同题的
 * 多次作答收敛为「最新一次结果」这一行（历史逐次样本不再各自成行，见 #173-1 口径）。
 */
export async function recordCheckpointResultEvidence(
  session: TeachingSessionRecord,
  checkpoint: TeachingCheckpoint,
  result: {
    passed: boolean;
    judgedBy: 'code' | 'model-rubric' | 'model-reference';
    detail: string | null;
    submission: { selectedOptionIds?: string[] };
    /**
     * #96 阈值拟合前置：判分**之前**系统对该概念的掌握度预测（0-1）与来源。
     * 无可用预测时 predictedMastery=null（不猜）；旧调用方不传则不落这几个字段，形状与历史行一致。
     */
    prediction?: {
      predictedMastery: number | null;
      source: 'kt-estimate' | 'knowledge-state' | 'none';
      understanding: number | null;
    } | null;
  },
): Promise<void> {
  try {
    // 时间戳只进 `occurredAt`（观测时刻），**不进**幂等键：同 key 的重试必须命中同一行。
    const at = simulatedNowOr();
    const eventId = checkpointResultEventId(checkpoint.id);
    const evidenceKey = `checkpoint:result:${checkpoint.id}`;
    const payload = JSON.stringify({
      checkpointId: checkpoint.id,
      type: checkpoint.type,
      passed: result.passed,
      judgedBy: result.judgedBy,
      detail: result.detail,
      /** 判定通道置信度：code 可复算 0.95；model-rubric 为独立 rubric 复核 0.85（2026-11-08 分级判分）；model-reference 含自证风险 0.6（与行级 confidence 同源） */
      judgeConfidence: result.judgedBy === 'code' ? 0.95 : result.judgedBy === 'model-rubric' ? 0.85 : 0.6,
      // 概念归属（F1 修复轮 a）：失败证据知道自己是哪个概念的
      ...checkpointConceptPayloadFields(checkpoint),
      ...(result.submission.selectedOptionIds?.length
        ? { selectedOptionIds: result.submission.selectedOptionIds }
        : {}),
      // #96：判分前的系统预测（用于校准表/阈值拟合）；source='none' 时 predictedMastery 为 null
      ...(result.prediction
        ? {
            predictedMastery: result.prediction.predictedMastery,
            predictionSource: result.prediction.source,
            understanding: result.prediction.understanding,
          }
        : {}),
    });
    const confidence = result.judgedBy === 'code' ? 0.95 : result.judgedBy === 'model-rubric' ? 0.85 : 0.6;
    const prov = await buildEvidenceProvenance(
      session.userId,
      'checkpoint',
      result.judgedBy === 'code' ? 'code' : result.judgedBy === 'model-rubric' ? 'model-rubric' : 'model-reference',
      'observation',
    );
    await prisma.learner_evidence.upsert({
      where: { eventId_evidenceKey: { eventId, evidenceKey } },
      create: {
        // 行 id 同键派生：重试不再产生第二个 `lev_cp_...` 副本
        id: `lev_cp_${checkpoint.id}`,
        eventId,
        evidenceKey,
        userId: session.userId,
        pathId: session.learningPathId ?? null,
        taskId: session.taskId ?? null,
        sessionId: session.id,
        evidenceType: 'checkpoint:result',
        ...prov,
        payload,
        confidence,
        occurredAt: at,
      },
      // 答错重答 = 同一道题的下一次观测，按最新一次结果覆盖（唯一行，不叠加）
      update: { ...prov, payload, confidence, occurredAt: at },
    });
    logger.info('[AITeaching] 检查点结果留痕', {
      sessionId: session.id,
      checkpointId: checkpoint.id,
      passed: result.passed,
      judgedBy: result.judgedBy,
    });
  } catch (error) {
    logger.warn('[AITeaching] 检查点结果留痕失败（不影响判定与课堂）', {
      sessionId: session.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 检查点尝试留痕（`learner_evidence` type=`checkpoint:attempt`）：失败/跳过终局的分母补齐（H1）。
 *
 * 为什么单独留痕：`checkpoint:result` 只在「有作答」时产生——跳过、重答到顶强消、会话收尾时仍挂起
 * （被聊天绕过/超时，收尾会静默清掉 pending）三种**未作答收场**此前不落任何证据行，使任何以
 * 「留痕作答」为分母的成功率/覆盖率都是上界（LEARNING_SCIENCE_AUDIT §3.9 遗留，2026-10-05 测量工作流 H1）。
 *
 * 纪律：**只留痕、不改写**——不参与掌握/难度/信念判定，也不被现有信号消费（与锚题纪律一致）。
 * 幂等：同一 checkpointId 的终局唯一——(eventId, evidenceKey) 由 checkpointId 派生并命中唯一约束，
 * 收尾重试/重复触发只保留一行。
 *
 * 终局可升级（#173-1③）：此前 `update: {}` 让**第一行**永占——`unresolved`（收尾时仍挂起）
 * 先落，则之后同一道题真答到顶的 `attempts_exhausted` 永远写不进去，「答不上来」被永久记成
 * 「没等到作答」（测量口径失真：分母里这题的终局无法更正）。现在按终局强度单调升级：
 * unresolved（最弱，仅表示没等到作答）< skipped / attempts_exhausted（学员侧终局）。
 * 同级只保留第一行（不覆盖，重复触发仍幂等）。
 */
const ATTEMPT_OUTCOME_RANK: Record<'skipped' | 'attempts_exhausted' | 'unresolved', number> = {
  unresolved: 0,
  skipped: 1,
  attempts_exhausted: 1,
};

/** 读出口径的终局（payload 解析失败/形状异常 → null，按"无既有终局"处理）。 */
export function parseAttemptOutcome(payload: unknown): 'skipped' | 'attempts_exhausted' | 'unresolved' | null {
  if (typeof payload !== 'string' || !payload) return null;
  try {
    const parsed = JSON.parse(payload) as { outcome?: unknown };
    const outcome = parsed?.outcome;
    return outcome === 'skipped' || outcome === 'attempts_exhausted' || outcome === 'unresolved'
      ? outcome
      : null;
  } catch {
    return null;
  }
}

/**
 * 读已有 `checkpoint:attempt` 行的终局（读失败一律视为「无既有终局」）。
 * best-effort 留痕域：读不到不该阻断写入——upsert 本身对同一 (eventId, evidenceKey) 幂等。
 */
async function readPriorAttemptOutcome(eventId: string, evidenceKey: string) {
  try {
    const existing = await prisma.learner_evidence.findUnique({
      where: { eventId_evidenceKey: { eventId, evidenceKey } },
      select: { payload: true },
    });
    return existing ? parseAttemptOutcome(existing.payload) : null;
  } catch {
    return null;
  }
}

export async function recordCheckpointAttemptEvidence(
  session: TeachingSessionRecord,
  checkpoint: TeachingCheckpoint,
  result: {
    /** skipped=学员主动跳过；attempts_exhausted=重答到顶强消；unresolved=会话收尾时仍挂起（被聊天绕过/超时） */
    outcome: 'skipped' | 'attempts_exhausted' | 'unresolved';
    /** 到顶时的累计作答次数（仅 attempts_exhausted 有意义） */
    attempts?: number;
  },
): Promise<void> {
  try {
    const at = simulatedNowOr();
    const eventId = `checkpoint-attempt:${checkpoint.id}`;
    const evidenceKey = `checkpoint:attempt:${checkpoint.id}`;
    const payload = JSON.stringify({
      checkpointId: checkpoint.id,
      type: checkpoint.type,
      title: checkpoint.title,
      outcome: result.outcome,
      // 概念归属（F1 修复轮 a）：attempts_exhausted/skipped/unresolved 终局同样带归属
      ...checkpointConceptPayloadFields(checkpoint),
      ...(typeof result.attempts === 'number' ? { attempts: result.attempts } : {}),
    });
    // 终局强度单调：先看已有行的终局，弱于本次才允许升级（#173-1③）。
    // 同级重复触发直接返回（幂等），更强的一行不被更弱的终局降级。
    const priorOutcome = await readPriorAttemptOutcome(eventId, evidenceKey);
    if (priorOutcome && ATTEMPT_OUTCOME_RANK[priorOutcome] >= ATTEMPT_OUTCOME_RANK[result.outcome]) {
      logger.info('[AITeaching] 检查点尝试留痕已存在且终局不弱于本次，保留原行（幂等）', {
        sessionId: session.id,
        checkpointId: checkpoint.id,
        priorOutcome,
        outcome: result.outcome,
      });
      return;
    }
    const prov = await buildEvidenceProvenance(session.userId, 'checkpoint', 'system', 'process');
    await prisma.learner_evidence.upsert({
      where: { eventId_evidenceKey: { eventId, evidenceKey } },
      create: {
        id: `lev_cpa_${checkpoint.id}_${at.getTime()}`,
        eventId,
        evidenceKey,
        userId: session.userId,
        pathId: session.learningPathId ?? null,
        taskId: session.taskId ?? null,
        sessionId: session.id,
        evidenceType: 'checkpoint:attempt',
        ...prov,
        payload,
        confidence: 1,
        occurredAt: at,
      },
      // 终局可升级（#173-1③）：unresolved → skipped/attempts_exhausted 就地更正同一行。
      update: { ...prov, payload, confidence: 1, occurredAt: at },
    });
    if (priorOutcome) {
      logger.info('[AITeaching] 检查点尝试留痕终局升级', {
        sessionId: session.id,
        checkpointId: checkpoint.id,
        from: priorOutcome,
        to: result.outcome,
      });
    }
    logger.info('[AITeaching] 检查点尝试留痕', {
      sessionId: session.id,
      checkpointId: checkpoint.id,
      outcome: result.outcome,
      ...(typeof result.attempts === 'number' ? { attempts: result.attempts } : {}),
    });
  } catch (error) {
    logger.warn('[AITeaching] 检查点尝试留痕失败（不影响课堂）', {
      sessionId: session.id,
      checkpointId: checkpoint.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 锚题探针 · 回合内目标解析（本接线里唯一的 I/O 点）。
 *
 * 仅在**本轮满足出检查点条件**（`emitCheckpoint=true`，即 `shouldEmitCheckpoint` 为真）时才接线——
 * 探针复用检查点这一个测量槽位（`anchor-probe` 纪律 3：不与检查点抢采样）。随后按优先级解析：
 * 1. **延迟锚题（Q8）**：已掌握/已完成点距上次接触达到 N 个自然日（UTC 日界，env
 *    `TEACHING_DELAYED_ANCHOR_DAYS`，默认 7）→ 做一次保持率复测，产出"间隔 vs 保持率"样本；
 *    以 `lastProbeAt` 做同间隔冷却，避免同一窗口内重复投放。
 * 2. **独立证伪探针（Q13/B4）**：用 `shouldRunAnchorProbe` 过闸（间隔 72h、轮次、退避、无 pending 检查点），
 *    从 `mastered/struggling` 候选 `limit:1` 选一个目标。
 *
 * 任何一步不满足 / 读取失败 → 返回 null，链路**与不接线时逐字节一致**（不注入、不落标记、不写证据）。
 * 数据来源：`learnerProjection.relevantKnowledge.mastered/struggling`（由 memory_traces + 会话看板派生）；
 * `fragile` 被有意排除，`turnsSinceLastProbe` 用 `消息数 − lastCheckpointTurn` 近似，详见 anchor-probe-emit.ts。
 */
export async function resolveAnchorProbeTarget(params: {
  userId: string;
  teachingState: Record<string, any> | null | undefined;
  emitCheckpoint: boolean;
  learnerProjection: TeachingScenarioContext['learnerProjection'] | null | undefined;
  /** 全量已掌握概念 lastSeenAt（不受 recentConceptLedger 12 条截断；见 TeachingContextBuilder） */
  masteredLastSeenAt?: Record<string, string> | null;
  messageCount: number;
  now: Date;
}): Promise<AnchorProbePlan | null> {
  if (!params.emitCheckpoint) return null;
  try {
    const rows = await prisma.learner_evidence.findMany({
      where: { userId: params.userId, evidenceType: 'anchor:result' },
      orderBy: { occurredAt: 'desc' },
      take: ANCHOR_RESULT_LOOKBACK,
      select: { occurredAt: true, payload: true },
    });
    const { lastProbeAt, probesSinceLastFlag } = summarizeAnchorEvidence(rows);
    const signalSource = buildAnchorSignalSource(params.learnerProjection, params.masteredLastSeenAt);

    // 优先：延迟锚题（Q8 测量深化）——已完成点经过 N 个自然日后复测保持率。
    const delayed = partitionDelayedAnchorCandidates(
      buildDelayedAnchorCandidatesFromLearnerSignals(signalSource),
      {
        now: params.now,
        minIntervalDays: resolveDelayedAnchorDays(process.env.TEACHING_DELAYED_ANCHOR_DAYS),
        lastProbeAt,
        limit: 1,
      },
    );
    // 跨时钟域/非法时间戳：显式跳过并留痕（绝不静默钳制）。正常"未到间隔"不在此列，避免噪声。
    const crossDomain = delayed.skipped.filter((item) => item.reason === 'future-timestamp');
    const invalidTime = delayed.skipped.filter((item) => item.reason === 'invalid-time');
    if (crossDomain.length > 0 || invalidTime.length > 0) {
      logger.warn('[anchor-probe] 延迟锚题候选时间戳异常，已跳过并留痕（跨时钟域/非法时间）', {
        userId: params.userId,
        now: params.now.toISOString(),
        crossDomain: crossDomain.map((item) => ({ conceptKey: item.conceptKey, completedAt: item.completedAt })),
        invalidTime: invalidTime.map((item) => ({ conceptKey: item.conceptKey, completedAt: item.completedAt })),
      });
    }
    if (crossDomain.length > 0) {
      recordDegradation({
        source: 'ai-teaching/anchor-probe',
        faultCategory: 'SCHEMA_VIOLATION',
        severity: 'P3_NOTICE',
        impactedDimensions: ['anchorProbe.delayed.completedAt'],
        mitigationApplied: 'skip-cross-domain-candidate',
        rootCauseMessage: `delayed anchor candidate timestamp after now (clock-domain mismatch): ${crossDomain
          .map((item) => item.conceptKey)
          .join(',')
          .slice(0, 200)}`,
      });
    }
    if (delayed.plans[0]) return delayed.plans[0];

    // 其次：独立证伪探针（Q13/B4）
    const decision = shouldRunAnchorProbe({
      now: params.now,
      lastProbeAt,
      hasPendingCheckpoint: getPendingCheckpoint(params.teachingState) !== null,
      turnsSinceLastProbe: deriveTurnsSinceLastProbe(
        params.messageCount,
        params.teachingState?.lastCheckpointTurn,
      ),
      probesSinceLastFlag,
    });
    if (!decision.shouldRun) return null;

    const candidates = buildAnchorCandidatesFromLearnerSignals(signalSource);
    const plans = selectAnchorCandidates(candidates, { limit: 1 });
    return plans[0] ?? null;
  } catch (error) {
    // 允许降级，不允许未打标的降级：读取失败 → 本轮不投放，结构化遥测留痕，链路照常。
    logger.warn('[anchor-probe] 目标解析失败（本轮不投放，链路照常）', {
      userId: params.userId,
      error: error instanceof Error ? error.message : String(error),
    });
    recordDegradation({
      source: 'ai-teaching/anchor-probe',
      faultCategory: 'DB_READ_FAILED',
      severity: 'P3_NOTICE',
      impactedDimensions: ['anchorProbeTarget'],
      mitigationApplied: 'return-null-skip-turn',
      rootCauseMessage: degradationCause(error),
    });
    return null;
  }
}

/**
 * 独立锚题结果留痕（`learner_evidence` type=`anchor:result`）。
 *
 * 触发条件（全部满足）：该检查点带 `purpose='anchor'`、由**代码裁决**（`judgedBy='code'`，纪律 1）、
 * 且 `anchorExpectedBelief` 合法。`evaluateAnchorProbeOutcome` 只产出"证伪/一致"标记，
 * **绝不改写** knowledge/mastery/difficulty/BKT（纪律 2）；证伪时打 `warn` 提示人工复核。
 *
 * 幂等：`(eventId, evidenceKey)` 由 checkpointId 派生并命中唯一约束，同一检查点重复提交只保留一行
 * （答错重答时按最新一次结果 upsert），不会重复计数。
 */
export async function recordAnchorProbeResult(
  session: TeachingSessionRecord,
  checkpoint: TeachingCheckpoint,
  passed: boolean,
): Promise<void> {
  const expected = checkpoint.anchorExpectedBelief;
  if (expected !== 'mastered' && expected !== 'struggling') return;
  try {
    const outcome = evaluateAnchorProbeOutcome({ expected, passed });
    const anchorKind = checkpoint.anchorKind ?? 'independent';
    const row = buildAnchorResultEvidence({
      checkpointId: checkpoint.id,
      conceptKey: checkpoint.anchorConceptKey ?? null,
      expected,
      passed,
      signal: outcome.signal,
      falsified: outcome.falsified,
      anchorKind,
      intervalDays: checkpoint.anchorIntervalDays ?? null,
      userId: session.userId,
      pathId: session.learningPathId ?? null,
      taskId: session.taskId ?? null,
      sessionId: session.id,
      occurredAt: simulatedNowOr(),
    });
    const { eventId, evidenceKey } = anchorResultEvidenceKey(checkpoint.id);
    const prov = await buildEvidenceProvenance(session.userId, 'anchor', 'code', 'observation');
    await prisma.learner_evidence.upsert({
      where: { eventId_evidenceKey: { eventId, evidenceKey } },
      create: { ...row, ...prov },
      update: { ...prov, payload: row.payload, confidence: row.confidence, occurredAt: row.occurredAt },
    });
    if (outcome.falsified) {
      logger.warn('[anchor-probe] 独立锚题证伪既有信念（仅标记待复核，不改写掌握/难度/BKT）', {
        sessionId: session.id,
        checkpointId: checkpoint.id,
        conceptKey: checkpoint.anchorConceptKey ?? null,
        expected,
        anchorKind,
        intervalDays: checkpoint.anchorIntervalDays ?? null,
        passed,
        signal: outcome.signal,
      });
    } else {
      logger.info('[anchor-probe] 独立锚题结果留痕', {
        sessionId: session.id,
        checkpointId: checkpoint.id,
        conceptKey: checkpoint.anchorConceptKey ?? null,
        expected,
        anchorKind,
        intervalDays: checkpoint.anchorIntervalDays ?? null,
        passed,
        signal: outcome.signal,
      });
    }
  } catch (error) {
    logger.warn('[anchor-probe] 探针结果留痕失败（不影响判定与课堂）', {
      sessionId: session.id,
      checkpointId: checkpoint.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 检查点答案键的字段名：只用于服务端代码裁决，**任何客户端投影都不得携带**。
 * 逐键剥离而**不是**按路径白名单下探——`teachingState` 里同一份答案键有多处副本
 * （顶层 `pendingCheckpoint`、`checkpointHistory`、`sessionArtifacts`、
 * `lastRuntimeEnvelope.artifact.control.checkpoint`，消息里还有历史 `promptDebug`），
 * 白名单漏一处就是一次泄漏（240：`/detail` 的 `state.lastRuntimeEnvelope` 漏剥）。
 */
const CHECKPOINT_ANSWER_KEY_NAMES = ['correctOptionIds', 'expectedKeywords'] as const;

/**
 * 递归剥离答案键（结构无关）。返回**新对象**，但只在真的删了键的分支上重建节点，
 * 未命中的子树原样复用——既不修改入参（纯函数），也不为整棵树付出深拷贝代价。
 */
function stripAnswerKeysDeep(value: any): any {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const stripped = stripAnswerKeysDeep(item);
      if (stripped !== item) changed = true;
      return stripped;
    });
    return changed ? next : value;
  }
  let changed = false;
  const next: Record<string, any> = {};
  for (const key of Object.keys(value)) {
    if ((CHECKPOINT_ANSWER_KEY_NAMES as readonly string[]).includes(key)) {
      changed = true;
      continue;
    }
    const item = value[key];
    const stripped = stripAnswerKeysDeep(item);
    if (stripped !== item) changed = true;
    next[key] = stripped;
  }
  return changed ? next : value;
}

/**
 * 消息行 → 客户端投影：剔除已停写的调试信封 + 剥离答案键。
 *
 * 为什么必须剔除而不是只剥键（#240）：存量行的 `promptDebug.rawModelOutput` /
 * `extractedJson` / `attempts[].rawOutput` 是**模型原始输出的字符串**，里面同样嵌着
 * `control.checkpoint.correctOptionIds`——按键名递归删只能删结构里的键，删不掉字符串里的副本。
 * 该信封自 2026-10-08 起停写、前端只有类型声明无任何 UI 读取
 * （见 routes/ai-teaching.routes.ts `promptDebugEnabled` 注释），故学习者侧出口直接不下发。
 *
 * 读侧出口不止一个：`/detail`（teaching-session-ops.getSessionDetail）与
 * `/users/me/sessions`（routes/users.ts）都必须过这里——#240 的教训就是"只补一处"。
 */
export function projectMessagesForClient<T extends Record<string, any>>(messages: T[]): T[] {
  if (!Array.isArray(messages)) return messages;
  const withoutDebug = messages.map((message) => {
    if (!message || typeof message !== 'object') return message;
    const { promptDebug, peerDebug, ...rest } = message as Record<string, any>;
    void promptDebug;
    void peerDebug;
    return rest as T;
  });
  return stripCheckpointAnswerKeys({ messages: withoutDebug }).messages;
}

/**
 * 消息响应里下发的 `checkpoint`：**必须先剥离答案键**。
 *
 * 为什么单独抽出来（18 号报告 N1）：`/messages`（含 SSE final）此前直接下发
 * `getPendingCheckpoint(teachingState)`，而 `pendingCheckpoint` 里带着 `correctOptionIds` /
 * `expectedKeywords`——答案键一旦下发，"代码裁决独立传感器"的反作弊前提就失效了。
 * `/detail` 早已剥离，这里补齐唯一遗漏的出口。
 */
export function checkpointForMessageResult(
  teachingState: Record<string, any> | null | undefined
): TeachingCheckpoint | null {
  const stripped = stripCheckpointAnswerKeys({ pendingCheckpoint: getPendingCheckpoint(teachingState) });
  return stripped.pendingCheckpoint ?? null;
}

/**
 * 组装本回合 `teachingState`：**先继承上一回合顶层状态，再覆盖本回合字段**。
 *
 * 为什么必须继承（18 号报告 N2）：本函数此前用 `{ ...currentState(运行时指标), ... }` 重建，
 * 而运行时指标里**没有** `pendingCheckpoint` / `lastCheckpointTurn` / `checkpointHistory`——
 * 它们只存在于上一回合的顶层。于是每次重建都把它们丢掉：
 * 答错后 `getPendingCheckpoint` 返回 null → `submitCheckpoint` 报"理解检查不存在或已处理"，
 * `checkpointHistory` 永远为空（DB 实测 220 会话仅 2 条）。
 */
export function inheritTeachingState<T extends Record<string, any>>(
  previousTeachingState: Record<string, any> | null | undefined,
  turnState: T
): T & Record<string, any> {
  return { ...(previousTeachingState || {}), ...turnState };
}

/**
 * 剥离检查点答案键（客户端投影前调用）：答案键只用于服务端代码裁决，**绝不下发**。
 *
 * 覆盖面是**结构无关**的：任意深度的 `correctOptionIds` / `expectedKeywords` 都会被删除——
 * `pendingCheckpoint`、`checkpointHistory`、`sessionArtifacts`、
 * `lastRuntimeEnvelope.artifact.control.checkpoint`（写侧保存的模型原始输出）等，白名单漏一处就是泄漏。
 * 只删**结构里的键**：嵌在字符串（如存量 `promptDebug.rawModelOutput`）里的副本删不掉，
 * 那种行必须在消息出口整份剔除调试信封（`projectMessagesForClient`）。
 * 学员自己的作答（`submittedOptionIds` / `selectedOptionIds`）、`passed`、`options` 全部保留
 * ——评估页回放小测要用这些。
 */
export function stripCheckpointAnswerKeys<T extends Record<string, any> | null | undefined>(teachingState: T): T {
  if (!teachingState || typeof teachingState !== 'object') return teachingState;
  return stripAnswerKeysDeep(teachingState) as T;
}

/* ──────────── 出题附料确定性检测（修复批 11-②，交流体验评审 §20.4#2「盲答判对」） ────────────
 * 病历单形态（u19 b211a517 轮 8-10）：教师在正文抛「下面哪个开头算先给落点？」——正文没贴
 * 选项、本轮也没有 control.checkpoint（结构化选项由前端渲染），学员只能盲答，教师还先采认
 * 「方向对」再补材料——盲答被计入正确，评估作废，学员学到「没材料也能答对」。
 * 判定（可复算）：回复含选择题询问形态 + **三个豁免**（本轮有带 options 的 control.checkpoint /
 * 正文有内联选项列表 A.B. 或 ①② / 非询问用法）→ 判「裸选择题」。引擎据此带修复指令重调一次，
 * 复检仍缺→打遥测放行（提示词 rule 97/243 同域软约束兜底，绝不阻塞课堂）。
 */

const CHOICE_ASK_PATTERN
  = /(?:下面|以下|如下|下列)[^。！？?]{0,24}(?:哪个|哪一[个项句条组帧行种])|(?:从中|在其中)?(?:选一[个下]|选出最|选出正确)/;

const INLINE_OPTIONS_PATTERN = /A[.、:：][^?？。]{1,60}B[.、:：]/;
const INLINE_CIRCLED_COUNT_THRESHOLD = 2;

export function findUnfurnishedChoiceQuestion(
  reply: string | null | undefined,
  hasStructuredCheckpointWithOptions: boolean,
): { bare: true; snippet: string } | null {
  const text = String(reply ?? '');
  if (!text || hasStructuredCheckpointWithOptions) return null;
  const ask = text.match(CHOICE_ASK_PATTERN);
  if (!ask) return null;
  if (INLINE_OPTIONS_PATTERN.test(text)) return null;
  const circled = text.match(/[①②③④⑤]/g);
  if (circled && circled.length > INLINE_CIRCLED_COUNT_THRESHOLD) return null;
  // 摘出含询问形态的那句话供修复指令/遥测引用
  const sentence = text.split(/(?<=[。！？?!])/).find((part) => CHOICE_ASK_PATTERN.test(part))
    ?? ask[0];
  return { bare: true, snippet: sentence.trim().slice(0, 120) };
}
