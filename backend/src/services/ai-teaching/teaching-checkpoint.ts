import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { getAPIGateway } from '../../gateway/api-gateway';
import type { ChatMessage } from '../../gateway/api-gateway';
import type { TeachingSessionRecord } from './TeachingSessionRepository';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import type { AnchorProbePlan } from '../learner/anchor-probe';
import { shouldRunAnchorProbe, partitionDelayedAnchorCandidates, selectAnchorCandidates, evaluateAnchorProbeOutcome } from '../learner/anchor-probe';
import { recordDegradation, degradationCause } from '../../skills/degradation-telemetry';
import { gateVerdict, recordGateTelemetry } from '../gates';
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
import { buildEvidenceProvenance } from '../learner/evidence-provenance';
import { decide } from '../decision';
import type { DecisionCallOptions, DecisionRequest, DecisionResponse } from '../decision/types';
import {
  CHECKPOINT_MAX_ATTEMPTS,
  normalizeForKeywordMatch,
  parseSessionArtifacts,
  resolveCheckpointStemGap,
  resolveUnderstandingReading,
  type CheckpointConceptAttribution,
} from './checkpoint-shared';
// 判分上下文的板面描述复用老师看到的那一份（describeBoardForTeacher），避免两套说法。
// board-state 不 import 本模块，无循环依赖。
import { describeBoardForTeacher, markSupersededBoardFigures } from './board-state';
import { countTeachingAssistantTurns, isMainTeachingAssistantMessage, lastMainAssistantMessage } from './teaching-main-transcript';
import { sanitizeLearnerWordingDeep } from './learner-wording';
import { refreshKnowledgeCanvasSpecHtml } from '../../core/knowledge-canvas';

/** 检查点历史行的松散存储形状（JSON 列，字段按写入时实际可能缺省） */
type CheckpointHistoryRow = {
  checkpointId?: unknown;
  conceptName?: unknown;
  conceptKey?: unknown;
  passed?: unknown;
  voided?: unknown;
  skipped?: unknown;
  judgedBy?: unknown;
  attempts?: unknown;
  submittedAt?: unknown;
  title?: unknown;
  question?: unknown;
  options?: unknown;
  understanding?: unknown;
};

function asCheckpointHistory(value: unknown): CheckpointHistoryRow[] {
  return Array.isArray(value) ? (value as CheckpointHistoryRow[]) : [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : null;
}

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
  lessonContract?: Record<string, unknown> | null;
  lessonReport?: Record<string, unknown> | null;
  exitTicket?: Record<string, unknown> | null;
  branch?: Record<string, unknown> | null;
  /** 课堂阶段摘要（提交回合下发；缺了前端阶段条会回落到「协议未生效」） */
  lessonPhase?: Record<string, unknown> | null;
  /** 本回合同步产出的板书/结构图/配图（缺席则白板卡在旧 revision，直到刷新） */
  figures?: unknown[];
  diagrams?: Array<{ engine: string; code: string; caption?: string | null }>;
  images?: Array<{ url: string; caption?: string | null; prompt?: string; kind?: string | null }>;
  /** 知识点与确认动作组 */
  knowledgePoint?: string | null;
  knowledgePoints?: unknown[];
  confirmCheck?: { prompt?: string; actions: Array<{ label: string; message: string }> } | null;
  /** 同伴伴学触发与完课信号 */
  peerTriggered?: boolean;
  peerMessage?: string | null;
  peerStrategy?: string | null;
  peerFollowUpQuestions?: string[];
  isCompletion?: boolean;
  /** 结构化收束卡（2026-12-10）：完课回合下发，前端渲染确认面板而不是自动结算 */
  closureProposal?: import('./teaching-closure-proposal').TeachingClosureProposal | null;
}

export function shouldEmitCheckpoint(  session: {
    messages: Array<{
      role: string;
      analysis?: unknown;
      /** 兼容真实 TeachingSessionMessage：字符串标签（不是对象） */
      knowledgePoint?: string | null;
      knowledgePoints?: Array<{ name?: unknown; status?: unknown; progress?: unknown }> | null;
    }>;
  },
  teachingState: Record<string, unknown> | null | undefined,
): boolean {
  if (getPendingCheckpoint(teachingState)) return false;
  const classroomContext = asRecord(teachingState?.classroomContext);
  const stageInfo = asRecord(classroomContext?.stage);
  const stage = String(stageInfo?.current ?? '');
  if (stage === 'wrapup') return false;
  // 首个教学回合不出题（2026-11-08 p-π案例外评实证：学生选了「先讲要点，再拿例子练」，
  // 第一条教师回复就被编排层要求出题，学生什么都没学到先挨两道审讯题）。结构事实：
  // 除开场欢迎语外教师还没有任何一条教学回复时，本节尚无可考的内容——出题节奏顺延。
  const assistantCount = countTeachingAssistantTurns(session.messages);
  if (assistantCount <= 1) return false;
  const lastAnalysis = [...session.messages].reverse()
    .find((message) => isMainTeachingAssistantMessage(message) && message.analysis)?.analysis;
  // 一条可依据的观测都没有（还没产生过 analysis）→ 不出题（沿用旧行为）。
  if (!lastAnalysis) return false;
  // ── 2026-11-11 第二刀：显性小测降频为「单焦点通关守门员」 ──
  // 旧逻辑「understanding<0.6 → 2 条消息加速出题」已删除：学生懵的时候需要的是支架
  // （scaffold/demonstrate），越懵越弹考题只会把挫败感拉满（CLT 反着用）。
  // 新口径：每个当前焦点最多出 1 道「通关证明」，且只在上一轮已基本走通、准备收口时出；
  // 过程验证交给隐性对话互动（co-create 判对即推进看板，见 teaching-turn 回合意图三分）。
  const understanding = resolveUnderstandingReading(asRecord(lastAnalysis)?.understanding);
  const lastAssistant = lastMainAssistantMessage(session.messages);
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
  const history = asCheckpointHistory(teachingState?.checkpointHistory);
  const focusKey = normalizeForKeywordMatch(focusName);
  if (focusKey && history.some((row) => {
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
  teachingState: Record<string, unknown> | null | undefined,
  cooldownTurns: number = CHECKPOINT_RETRY_COOLDOWN_ASSISTANT_TURNS,
): boolean {
  const history = asCheckpointHistory(teachingState?.checkpointHistory);
  const lastFailed = [...history]
    .reverse()
    .find((row) => row && row.passed === false && row.voided !== true);
  if (!lastFailed?.submittedAt) return false;
  const failedAt = new Date(lastFailed.submittedAt as string | number | Date).getTime();
  if (!Number.isFinite(failedAt)) return false;
  const assistantTurnsAfter = (session.messages || []).filter((message) => {
    if (message?.role !== 'assistant' || !message.timestamp) return false;
    const at = new Date(message.timestamp).getTime();
    return Number.isFinite(at) && at > failedAt;
  }).length;
  return assistantTurnsAfter < cooldownTurns;
}

/**
 * 契约缺口是否**只剩已经追过的 KC**（2026-11-24 真跑复盘；2026-12-04 修订）。
 *
 * 真跑样本：本节唯一缺证据的 KC 就是「锁定钟点格读数」，而它已经在本会话被两个 cpId
 * 判错 4 次。forceCheckpoint 每轮仍会为它出题——但学生刚被讲解/纠错后再答，拿到的
 * 是「提示后通过」，本来就不满足「独立证据」；继续重测既补不上契约，也把课堂变成审讯。
 *
 * 口径：把 missingKcs + independentGapKcs 归一后，若每个目标 KC 都已经**换过 ≥2 道题**
 * 仍判错（或同一题重答次数到顶），就不再用 forceCheckpoint 去追；本节以 met=false 诚实收口，
 * 把独立验证留给下一节。只要还有一个「只判错过一次、还没换题重试」的缺口，就仍然允许强制出题。
 *
 * 2026-12-04 修订原因（外部深测 P0-3）：旧口径「判错过一次就永不再追」让**一次误判**
 * 直接等于契约永锁——学员之后连续答对多条相关口径也拿不到独立证据，课无法完成结算。
 * 判分器不是全知的：至少给它一次换题复核的机会，再判定「这个 KC 本节补不上」。
 * 另外，最近一次裁决已是答对的概念不算缺口（buildCheckpointCodeArbitration 同口径）。
 */
export function hasOnlyAlreadyFailedGaps(
  targets: unknown[],
  teachingState: Record<string, unknown> | null | undefined,
): boolean {
  const normalize = (value: unknown) => normalizeForKeywordMatch(String(value ?? ''));
  const normalizedTargets = [...new Set(targets.map(normalize).filter(Boolean))];
  if (normalizedTargets.length === 0) return false;
  const history = asCheckpointHistory(teachingState?.checkpointHistory)
    .filter((row) => row && row.voided !== true && row.skipped !== true);

  const verdictOf = (row: CheckpointHistoryRow) => (row?.passed === true ? 'pass' : 'fail');
  return normalizedTargets.every((target) => {
    const rows = history.filter((row) => {
      const name = normalize(row.conceptName ?? row.conceptKey);
      return name.length > 0 && name === target && (row.judgedBy === 'code' || row.judgedBy === 'model-rubric' || row.judgedBy == null);
    });
    if (rows.length === 0) return false;
    // 只统计「最近一次答对之后」的失败（答对即翻案，与掌握聚合同一口径）
    const lastPassIndex = rows.map(verdictOf).lastIndexOf('pass');
    const failuresAfterPass = rows.slice(lastPassIndex + 1).filter((row) => verdictOf(row) === 'fail');
    if (failuresAfterPass.length === 0) return false;
    // 同一道题重答到顶（attempts >= CHECKPOINT_MAX_ATTEMPTS）也算追过；
    // 否则以「换过几道不同的题」计：≥2 道仍错 = 本节不再追。
    const exhaustedSameCheckpoint = failuresAfterPass.some((row) => {
      const attempts = Number(row?.attempts);
      return Number.isFinite(attempts) && attempts >= CHECKPOINT_MAX_ATTEMPTS;
    });
    const distinctFailedCheckpoints = new Set(
      failuresAfterPass.map((row) => String(row?.checkpointId ?? '').trim()).filter(Boolean),
    ).size;
    return exhaustedSameCheckpoint || distinctFailedCheckpoints >= CHECKPOINT_MAX_ATTEMPTS;
  });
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

export function getPendingCheckpoint(teachingState: Record<string, unknown> | null | undefined): TeachingCheckpoint | null {
  const artifacts = parseSessionArtifacts(teachingState) as Record<string, unknown> | null | undefined;
  const raw = teachingState?.pendingCheckpoint
    || artifacts?.pendingCheckpoint
    || null;
  if (!raw) return null;
  // 存量脏题兜底（2026-12-04 深测 P0-2）：题面问「下面哪句」却没有选项/材料的历史卡，
  // 读侧直接视为不存在——刷新后卡消失，而不是把一张无法作答的卡永远挂在课堂上。
  // 出题出口已由 screenCheckpointOutput 拦截（含「声明选择题却无选项」）；读侧只拦
  // 「题面明确引用了材料却什么都没给」这一类，避免把测试夹具/存量畸形形状一并判死。
  const rawFields = raw as { question?: unknown; options?: unknown; type?: unknown };
  const stemGap = resolveCheckpointStemGap({
    question: rawFields.question,
    options: rawFields.options,
    declaredType: rawFields.type,
  });
  if (stemGap?.kind === 'missing-material') return null;
  return normalizeCheckpointShape(raw as TeachingCheckpoint);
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
      faultCategory: 'CHECKPOINT_SUPPRESSED',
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
  const rows = asCheckpointHistory(history);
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
  const rows = asCheckpointHistory(raw);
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
  /**
   * 简答的 code 裁决是否经过模型语义复核（2026-12-06）。缺省 = 无需标注（选择题的选项集合比对是精确的，
   * 或简答已由复核确认）；`false` = 复核缺席（上游超时/输出非法），裁决只剩「要点词面是否出现」。
   * 词面未命中既可能是真漏要点，也可能只是学生换了个说法，代码分不出来——下游据此决定要不要
   * 信这条裁决去改写老师回复（见 isCheckpointVerdictTrustedForReplyGate），裁决本身照常生效。
   */
  reviewedByModel?: boolean;
  /**
   * 简答已停用字面要点匹配（2026-12-07）：本裁决的 passed 不代表判定结果，只是「交给模型复核」
   * 的结构占位。`resolveCheckpointJudgement` 见到它就不再把 code 裁决当基线，直接采用 rubric 结论；
   * 复核缺席时按「未判定」处理，绝不把占位的 passed=false 当成答错。
   */
  keywordMatchDisabled?: boolean;
}

/**
 * 回复改写硬门（剥肯定语 / 补裁决句 / 换确定性确认 / 剥答案指认）只认「可信裁决」。
 *
 * 2026-12-06 实录：阶段协议后 6 次简答复核缺席（上游重试额度耗尽 ×4、输出非 JSON ×2），词面负裁决
 * 被原样保留；其中一轮学生第二次作答已经把「同一把尺子、概率拉满的特例」说清，老师给的是
 * 「这块还差半步——『同一个问题』这半你说对了」，代码在前面硬加了一句「这题还没对。」。
 * 另两轮是反方向：关键词全命中的简答被判对，老师写出了具体错因，整段被换成「对，这道答对了。」。
 * 选择题的选项集合比对没有这个问题；简答的关键词裁决只有经模型复核确认后才拿来改写老师的口吻。
 */
export function isCheckpointVerdictTrustedForReplyGate(
  checkpoint: Pick<TeachingCheckpoint, 'type'> | null | undefined,
  judgement: Pick<CheckpointCodeJudgement, 'judgedBy' | 'reviewedByModel'> | null | undefined,
): boolean {
  if (!checkpoint || !judgement || judgement.judgedBy !== 'code') return false;
  if (checkpoint.type !== 'short_answer') return true;
  return judgement.reviewedByModel !== false;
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
 *
 * 2026-12-04（外部深测 P0-3）：**按概念取最新一次裁决，而不是「会话内出现过失败就永久失败」**。
 * 旧口径下一次误判会把概念永久钉在 codeFailed，后续答对也无法晋升（掌握度单向锁死 + 契约
 * 永远缺证据 → 课无法完成）。判分器的可信度不能高于「最近一次作答」这条证据本身。
 */
export function buildCheckpointCodeArbitration(
  history: unknown,
  currentVerdict?: { judgedBy?: string; passed?: boolean } | null,
  currentCheckpoint?: Pick<TeachingCheckpoint, 'conceptName'> | null,
): CheckpointCodeArbitration {
  const failed = new Set<string>();
  const judged = new Set<string>();
  const rows = asCheckpointHistory(history);
  /** 概念 → 最新一次 code 裁决（checkpointHistory 按追加顺序落库，数组顺序即时间顺序） */
  const latest = new Map<string, { passed: boolean }>();
  for (const row of rows) {
    if (!row || (row.judgedBy !== 'code' && row.judgedBy !== 'model-rubric')) continue;
    const name = typeof row.conceptName === 'string' ? row.conceptName.trim().toLowerCase() : '';
    if (!name) continue;
    judged.add(name);
    latest.set(name, { passed: row.passed === true });
  }
  // 本回合裁决是最新证据：它覆盖历史（答对即翻案，答错即负证据）
  const currentName = typeof currentCheckpoint?.conceptName === 'string'
    ? currentCheckpoint.conceptName.trim().toLowerCase()
    : '';
  if (currentName && currentVerdict
    && (currentVerdict.judgedBy === 'code' || currentVerdict.judgedBy === 'model-rubric')) {
    judged.add(currentName);
    latest.set(currentName, { passed: currentVerdict.passed === true });
  }
  for (const [name, verdict] of latest) {
    if (verdict.passed === false) failed.add(name);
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

  // 2026-12-07：简答**不再做字面要点匹配**——`expectedKeywords` 收窄为「考察焦点」提示，
  // 只喂给主模型 rubric 复核，不做「组内任一写法出现即通过」的包含判定。
  //
  // 为什么退掉字面匹配（真人测试两轮复盘的共同病根）：
  // ① 要点全泄漏（老师讲的答案就在 reply 里）时，照抄即可命中，判分等于白送；此前只能把题作废；
  // ② 要点覆盖了题干没问的延伸结论时，答全了所问也要判负（「缺少要点：只剩 a」）；
  // ③ 学生换了个说法（同义改写）时字面不命中，必须靠 model-rubric 才捞得回来——那不如直接让它裁。
  // 保留本函数作为**结构入口**：返回一条「未经词面判定」的占位裁决，让调用方照常进入
  // resolveCheckpointJudgement 的模型复核，而不是落成 null（null 会退化成 model-reference
  // 弱证据，不计独立证据，契约永远 met 不了）。
  return {
    judgedBy: 'code',
    passed: false,
    detail: '简答按语义复核判定（已停用字面要点匹配）',
    keywordMatchDisabled: true,
  };
}

/* ───────────── 简答分级判分（2026-11-08）───────────── */

const SHORT_ANSWER_RUBRIC_JUDGE_SYSTEM_PROMPT = [
  '你是检查点简答的语义与事实判分器。给一道简答题、本课口径（lessonContext，可能为空：本课材料/板书/已确认的判断焦点）、它的考察焦点（focus，可能为空）和学生的作答，判断学生作答是否**同时满足**：',
  '1. 准确回答了题干直接问的那个问题（不是只堆砌相关名词，也不跑题）；',
  '2. 没有明显事实错误、因果倒置、条件反转或核心机制否定。',
  '判定口径：',
  '- **本课口径优先**：lessonContext 给出时，先按本课教材/板书里已经教定并确认过的判断来判；即使它与通用教科书的常见表述不同，也以本课口径为准（学生学的就是这一套）。lessonContext 为空时，按题干与学科常识判。',
  '- lessonContext.acceptanceCriteria 是本课的验收判据清单：作**判分参照**用，用来确认学生是否答到本课要求的那一层，不要要求学生逐字复述判据里的措辞。',
  '- focus 只是提示「这道题在考什么」，**不是必须逐字命中的词表**：学生用自己的话、换种说法表达了同一个判断即算答对；',
  '- focus 为空或与题干含糊时，以题干本身问的那一件事为准；',
  '- 事实与反证一票否决：即使学生作答字面上提到了关键概念，只要给出了相反结论或错误前提（例如「边界条件写反也没有影响」「不需要终止条件」「因果颠倒」），必须判 passed=false，并在 reason 中点明错误结论；',
  '- 答全所问且无明显事实/逻辑错误 → passed=true；答错、跑题、空泛套话或只复述题目 → passed=false；',
  '- 判的是「题干直接问的那一件事」：学生把所问的因果/机制讲全了，只是没顺带说出延伸结论（还剩几个未知数、哪种设法更省事之类），按已覆盖处理，不因没讲延伸判负；',
  '- 你只做语义与事实判定，不评价文笔、不补充额外要求。',
  '只输出一个 JSON 对象：{"passed": true或false, "reason": "一句话依据（≤60字，点出覆盖/缺失或错误结论）"}',
].join('\n');

/**
 * 判分器的输出预算（2026-12-09 实测校准，别再按「一句话 JSON 用不了多少」估）。
 *
 * 判分要的正文确实只有几十字，但**思考预算和正文共用一个 max_tokens**：
 * - 换到 muse-ember-1.1 后实测：mt=400 时 completion_tokens 打满 400、其中 reasoning 398，
 *   正文为空（finish_reason=length）→ 网关判 TRUNCATED_EMPTY_OUTPUT，四次重试全空，
 *   该回合判分缺席、退化成 model-reference 弱证据；
 * - 同一请求 mt=800 时 reasoning 609 + 正文 79，判分正常。
 *
 * 这与 `tools/experiments/eval-field-direction.ts` 里「300 token 被 reasoning 吃光」是同一个坑，
 * 那边也是把预算抬到 1200。这里对齐。预算是上限不是开销：不思考的模型仍只花几十 token。
 */
const RUBRIC_JUDGE_MAX_TOKENS = 1200;

function defaultRubricJudgeCall(messages: ChatMessage[]): Promise<string> {
  // 业务代码直连 APIGateway 的第二个登记点（scripts/check-llm-call-boundary.ts ALLOWED_DIRECT_CALLERS）。
  // userId/traceId/sessionId 由 APIGateway.execute 从 getRequestContext() 继承，不丢追溯。
  return getAPIGateway().execute(
    { messages, temperature: 0, max_tokens: RUBRIC_JUDGE_MAX_TOKENS },
    { skillId: 'teaching-turn', agentId: 'skill:teaching-turn' },
    { requestPath: 'ai-teaching/checkpoint-answer-judge' },
  ).then((response) => response?.choices?.[0]?.message?.content || '');
}

/**
 * 判分时的课堂上下文（2026-12-08）：题干 + 学生作答之外，把**本课材料/板书口径**一并喂给裁判，
 * 避免它「盲判」。此前的裁判只看题干和一句焦点提示，遇到依赖本课既定口径的简答（「按我们刚锁的
 * 那套判断」「对着板上两栏说」）只能靠常识猜——同一道题，老师带着上下文认为对，裁判却按通用
 * 教材口径判错，反馈与判分就此打架。
 *
 * 只放**学员本来就看得见**的内容：材料、板书、课堂上已确认过的口径（由调用方裁剪好传入），
 * 不放系统内部指标、答案键或其它学员数据。
 */
export interface JudgeContext {
  /** 本课材料（taskMaterial 原文，逐字） */
  material?: string | null;
  /** 本课板书口径（describeBoardForTeacher 的产物） */
  board?: string | null;
  /** 本课已确认的判断口径/知识点（可选，短句） */
  lessonFocus?: string | null;
  /**
   * 本课验收判据（2026-12-23）：truthCard.criteria，只到裁判，不到学员。
   * 这些句子本身就是答案，所以从路径页的「学完本节」里拿掉后，判分仍然拿得到。
   */
  criteria?: string[] | null;
}

/**
 * 简答 rubric 语义复核（temperature 0）。
 *
 * 2026-12-07 起这是简答的**唯一裁决通道**（字面匹配已停用，见 judgeCheckpointAnswer 的说明）：
 * `expectedKeywords` 的语义收窄为「考察焦点」，只作为提示喂给裁判，不再做逐字命中判定。
 * 因此 **没有要点也要判**——此前 `keywords.length === 0 → return null` 会让无键简答退回
 * model-reference 弱证据，契约永远 met 不了。
 * 返回 null 仅表示复核缺席（调用失败/输出非法/无作答）。
 */
export async function judgeShortAnswerByRubricModel(
  checkpoint: Pick<TeachingCheckpoint, 'question' | 'expectedKeywords'>,
  submission: { answerText?: string },
  codeJudgement: CheckpointCodeJudgement,
  judgeCall: (messages: ChatMessage[]) => Promise<string> = defaultRubricJudgeCall,
  context?: JudgeContext | null,
): Promise<CheckpointCodeJudgement | null> {
  const answerText = String(submission?.answerText || '').trim();
  if (!answerText) return null;
  // 焦点可为空：题干本身就是判据。只有「既没焦点也没题干」才无从判起。
  const focus = (checkpoint.expectedKeywords || []).map((raw) => String(raw ?? '')).filter(Boolean);
  const question = String(checkpoint.question ?? '').trim();
  if (focus.length === 0 && !question) return null;
  const material = String(context?.material ?? '').trim();
  const board = String(context?.board ?? '').trim();
  const lessonFocus = String(context?.lessonFocus ?? '').trim();
  const criteria = (Array.isArray(context?.criteria) ? context!.criteria : [])
    .map((item) => String(item ?? '').trim())
    .filter(Boolean)
    .slice(0, 8);
  const messages: ChatMessage[] = [
    { role: 'system', content: SHORT_ANSWER_RUBRIC_JUDGE_SYSTEM_PROMPT },
    {
      role: 'user',
      content: JSON.stringify({
        // 判定顺序：题干所问 → 本课口径（材料/板书）→ 学生作答。
        // 本课口径优先于通用常识：课堂上已经教定的判断，即使与教科书表述不同，也按本课口径判。
        lessonContext: (material || board || lessonFocus || criteria.length)
          ? {
              ...(lessonFocus ? { confirmedFocus: lessonFocus } : {}),
              ...(material ? { taskMaterial: material } : {}),
              ...(board ? { board: board } : {}),
              ...(criteria.length ? { acceptanceCriteria: criteria } : {}),
            }
          : null,
        question,
        focus,
        studentAnswer: answerText,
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
    // 2026-12-08：detail 只放裁判自己写的那句缺口诊断，不再包「语义与事实复核未通过（…）」前缀。
    // 为什么：detail 会被原样塞进 controls.checkpointVerdict 给老师看（teaching-turn 的输入），
    // 老师读到系统腔前缀后有两种坏结局——① 把「要点词面未全命中」这类系统语汇复读进正文；
    // ② 把它当成给学生看的文案整句转述。裁判要说的只有一件事：学生差在哪半步。
    // 判定结果由 passed 承载，不必在 detail 里再声明一遍「通过/未通过」。
    const detail = reason || (parsed.passed ? '答到了题干所问' : '没答到题干所问');
    // 2026-12-09：补遥测（门控目录登记了 checkpoint-short-answer-decision，此前 0 个发射点，
    // 健康面永远 idle）。这条是简答的**唯一裁决通道**，它的失败率/延迟是最该被看见的一组数。
    recordGateTelemetry(gateVerdict({
      gate: 'checkpoint-short-answer-decision',
      action: parsed.passed ? 'pass' : 'drop',
      confidence: 1,
      reason: parsed.passed ? 'rubric-pass' : 'rubric-drop',
    }), { log: 'anomaly' });
    return {
      judgedBy: 'model-rubric',
      passed: parsed.passed,
      detail,
    };
  } catch (error) {
    recordDegradation({
      source: 'ai-teaching/checkpoint-answer-judge',
      faultCategory: /JSON|INVALID|OUTPUT/i.test(degradationCause(error)) ? 'PARSE_FAILED' : 'UNKNOWN',
      severity: 'P3_NOTICE',
      impactedDimensions: ['checkpoint-judgement'],
      mitigationApplied: 'no-verdict-this-turn',
      rootCauseMessage: degradationCause(error),
    });
    return null;
  }
}

/**
 * 决策模型简答复核（异构裁判）：使用 SystemOne 决策模型同时判断语义覆盖与事实反证。
 * 返回 null = 决策模型未启用/未配置/调用异常，由调用方自动回退到聊天模型 rubric 复核。
 */
export async function judgeShortAnswerByDecisionModel(
  checkpoint: Pick<TeachingCheckpoint, 'question' | 'expectedKeywords'>,
  submission: { answerText?: string },
  codeJudgement: CheckpointCodeJudgement,
  decideImpl: (
    request: DecisionRequest,
    options?: DecisionCallOptions,
  ) => Promise<Pick<DecisionResponse, 'answers' | 'model' | 'provider'>> = decide,
): Promise<CheckpointCodeJudgement | null> {
  const answerText = String(submission?.answerText || '').trim();
  if (!answerText) return null;
  const keywords = (checkpoint.expectedKeywords || []).map((raw) => String(raw ?? '')).filter(Boolean);
  if (keywords.length === 0) return null;
  try {
    const res = await decideImpl({
      state: {
        题目: String(checkpoint.question ?? ''),
        评分要点: keywords,
        学生作答: answerText,
      },
      questions: {
        verdict: {
          type: 'choice',
          question: '综合语义覆盖与事实正确性，这道简答题的学生作答应该如何判定？',
          instructions: '只有当学生作答在语义上覆盖题干所问的全部评分要点且不存在明显事实错误、因果倒置或否定必要条件时，才选 pass；若包含错误前提或相反结论（即使提到了关键词），选 factual_error；若只是遗漏题干所问的必要要点，选 missing_points。学生答全了所问、只是没顺带说出延伸结论（还剩几个未知数、哪种设法更省事之类），按 pass 处理。',
          criteria: {
            pass: '语义覆盖题干所问的要点，且无明显事实错误或因果倒置',
            factual_error: '包含明显事实错误、因果颠倒、条件反转或否定核心机制（即使命中关键词）',
            missing_points: '没有明显事实错误，但缺少题干所问的必要评分要点，或过于空泛',
          },
        },
      },
    });
    const ans = res?.answers?.verdict;
    const choice = ans?.choice;
    if (choice !== 'pass' && choice !== 'factual_error' && choice !== 'missing_points') {
      throw new Error(`DECISION_JUDGE_INVALID_CHOICE:${String(choice ?? '')}`);
    }
    const prob = ans?.probabilities?.[choice];
    const pct = typeof prob === 'number' && Number.isFinite(prob) ? `（p=${(prob * 100).toFixed(1)}%）` : '';
    const modelTag = res.model || res.provider || 'decision';
    if (choice === 'pass') {
      return {
        judgedBy: 'model-rubric',
        passed: true,
        detail: `决策模型（${modelTag}）语义与事实复核通过${pct}`,
      };
    }
    if (choice === 'factual_error') {
      return {
        judgedBy: 'model-rubric',
        passed: false,
        detail: codeJudgement.passed
          ? `要点词面虽命中，但决策模型（${modelTag}）事实复核未通过：存在事实错误或结论反转${pct}`
          : `决策模型（${modelTag}）复核未通过：存在事实错误或结论反转${pct}`,
      };
    }
    return {
      judgedBy: 'model-rubric',
      passed: false,
      detail: `决策模型（${modelTag}）语义复核未通过：缺少关键要点${pct}`,
    };
  } catch (error) {
    recordDegradation({
      source: 'ai-teaching/checkpoint-decision-judge',
      faultCategory: 'UNKNOWN',
      severity: 'P3_NOTICE',
      impactedDimensions: ['checkpoint-judgement'],
      mitigationApplied: 'fallback-to-rubric-model',
      rootCauseMessage: degradationCause(error),
    });
    return null;
  }
}

/**
 * 分级判分入口（2026-11-08；2026-12-03 补齐简答事实反证复核；2026-12-07 撤出决策模型）：
 * - 选择题：correctOption 确定性比对（不变，仍是独立传感器）；
 * - 简答：统一走**主对话模型单任务调用**（`judgeShortAnswerByRubricModel`，temperature 0，
 *   喂「本课材料/板书 + 题干 + 考察焦点 + 学生作答」，没有 teaching-turn 的多任务注意力稀释）：
 *   - 词面全命中时，复核判负一票否决，复核通过或异常回退时保留 code 正裁决；
 *   - 词面未全命中时，同义改写不再误杀；复核失败保守回退 code 负裁决。
 *
 * 2026-12-07 撤出决策模型的原因（真人测试定案）：27B 级决策模型适合轻量路由/分档/意图分流，
 * 不适合扛学科事实与逻辑推理的终局判分。实测它把「答全了因果、只是没顺带说延伸结论」判成
 * missing_points（p=68.6%），与老师当场给的肯定直接打架；而且它本来是可选的基建（未配置时
 * 自动回退），把它放在核心判分链上会让判分口径随环境漂移。撤出后判分链不再依赖 DECISION_* 配置。
 *
 * 需要异构事实复核时仍保留 `judgeShortAnswerByDecisionModel` 导出（评测脚本/实验可直接调），
 * 只是不再作为生产判分入口。
 */
export async function resolveCheckpointJudgement(
  checkpoint: Pick<TeachingCheckpoint, 'type' | 'question' | 'options' | 'correctOptionIds' | 'expectedKeywords'>,
  submission: { selectedOptionIds?: string[]; answerText?: string },
  base: CheckpointCodeJudgement | null,
  judgeCall?: (messages: ChatMessage[]) => Promise<string>,
  /** 本课材料/板书口径（可选）：让裁判带着课堂上下文判，不盲判 */
  judgeContext?: JudgeContext | null,
): Promise<CheckpointCodeJudgement | null> {
  if (!base || base.judgedBy !== 'code') return base;
  if (checkpoint.type !== 'short_answer') return base;
  const modelVerdict = await judgeShortAnswerByRubricModel(checkpoint, submission, base, judgeCall, judgeContext);
  // 字面匹配已停用（2026-12-07）：base 只是结构占位，passed 不代表判定。裁决权完全交给模型复核。
  if (base.keywordMatchDisabled === true) {
    if (modelVerdict) return modelVerdict;
    // 复核缺席（超时/输出非法/无作答）时不能拿占位的 passed=false 当答错——那会让一条
    // 从未被判定过的作答变成负证据。标成 model-reference（弱证据、不计独立证据、不拦收束），
    // 与「无答案键」同一条退化路径，诚实反映「这次没判成」。
    return {
      judgedBy: 'model-reference',
      passed: false,
      detail: '语义复核缺席，本次作答未判定',
      reviewedByModel: false,
    };
  }
  if (base.passed === true) {
    if (modelVerdict && modelVerdict.passed === false) return modelVerdict;
    // 复核通过 → 原裁决经模型确认；复核缺席 → 词面全命中的正裁决同样未经语义复核（反证、因果倒置
    // 靠复核兜），如实标注，交给回复硬门决定要不要信（isCheckpointVerdictTrustedForReplyGate）。
    return modelVerdict ? base : { ...base, reviewedByModel: false };
  }
  // 复核缺席（失败/输出非法/无作答）→ 保守保留 code 负裁决（与升级前行为一致），不退回 model-reference；
  // 但标注「未经语义复核」——词面未命中也可能是学生换了个说法，老师回复不该被它改写。
  return modelVerdict ?? { ...base, reviewedByModel: false };
}

/**
 * 从会话状态取出判分用的课堂上下文（2026-12-08）。
 *
 * 为什么要有：裁判只拿题干+作答等于**盲判**。简答题常以本课既定口径为前提（「按刚锁的那套判断」
 * 「对着板上两栏说」），盲判只能退回通用教材口径，于是同一道题老师认为对、裁判判错。
 *
 * 取的都是**学员本来就看得见**的三类内容，且都做了长度上限：
 * - `board`：describeBoardForTeacher 的产物（板面口径逐字），复用老师看到的同一份描述，避免两套说法；
 * - `material`：本课材料（taskMaterial，来自 pathBackgroundContext / 会话上下文）；
 * - `lessonFocus`：契约里的核心 KC 名（本课到底在教哪几点）。
 * 不取系统指标、答案键、其它学员数据。
 */
export function buildJudgeContext(teachingState: Record<string, unknown> | null | undefined): JudgeContext | null {
  if (!teachingState || typeof teachingState !== 'object') return null;
  const artifacts = parseSessionArtifacts(teachingState) as Record<string, unknown>;
  const ctx: JudgeContext = {};
  try {
    // 延迟 import 避免模块循环（board-state 依赖 teaching-checkpoint 的同层工具）
    const board = artifacts.board as Parameters<typeof describeBoardForTeacher>[0] | undefined;
    if (board?.figure) {
      const described = describeBoardForTeacher(board);
      // 「暂无板书」那句是给老师的指令，不是口径，别喂给裁判
      if (described && !described.includes('本任务暂无板书')) ctx.board = described;
    }
  } catch {
    // 板面描述失败不影响判分：少一份上下文也比整轮判不了强
  }
  const background = artifacts.pathBackgroundContext as Record<string, unknown> | undefined;
  // 材料来源按优先级：会话级 taskMaterial > 任务描述/验收标准 > 教学指引。
  // 2026-12-08 实测：pathBackgroundContext 里没有 taskMaterial 字段，真正的材料在
  // taskIntent.taskDescription / acceptanceCriteria 里；只认 taskMaterial 会永远取到空。
  // 2026-12-23：验收判据（truthCard.criteria）已从学员可见的 acceptanceCriteria 移出，
  // 改由 taskIntent.kcCriteria 下发；它只到裁判，不到学员。
  const intent = background?.taskIntent as {
    taskMaterial?: unknown;
    taskDescription?: unknown;
    acceptanceCriteria?: unknown;
    kcCriteria?: unknown;
  } | undefined;
  const teachingGuidance = background?.teachingGuidance as { taskMaterial?: unknown } | undefined;
  const materialParts = [
    teachingState.taskMaterial,
    intent?.taskMaterial,
    intent?.taskDescription,
    intent?.acceptanceCriteria,
    teachingGuidance?.taskMaterial,
  ]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean);
  if (materialParts.length > 0) {
    ctx.material = materialParts.join('\n').slice(0, 4000);
  }
  const rawCriteria = Array.isArray(intent?.kcCriteria) ? intent!.kcCriteria : [];
  const criteria = rawCriteria
    .map((item) => {
      const record = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return String(record.text ?? item ?? '').trim();
    })
    .filter(Boolean)
    .slice(0, 8);
  if (criteria.length > 0) ctx.criteria = criteria;
  const contract = artifacts.lessonContract as { coreKcs?: Array<{ name?: string }> } | undefined;
  const coreNames = (Array.isArray(contract?.coreKcs) ? contract!.coreKcs : [])
    .map((kc) => String(kc?.name ?? '').trim())
    .filter(Boolean);
  if (coreNames.length > 0) ctx.lessonFocus = coreNames.slice(0, 4).join('、').slice(0, 400);
  return ctx.board || ctx.material || ctx.lessonFocus || ctx.criteria ? ctx : null;
}

/**
 * 证据 payload 的概念归属字段（F1 修复轮 a）：带归属才展开，无归属缺省（存量形状逐字节不变）。
 * 此前 checkpoint 证据 payload 不带 conceptKey（R1 H2：全库 0/5955）——失败证据无概念可挂，
 * 掌握聚合与跨课归位全部失锚。
 */

export * from './teaching-checkpoint.evidence';

const CHECKPOINT_ANSWER_KEY_NAMES = ['correctOptionIds', 'expectedKeywords'] as const;

/**
 * 递归剥离答案键（结构无关）。返回**新对象**，但只在真的删了键的分支上重建节点，
 * 未命中的子树原样复用——既不修改入参（纯函数），也不为整棵树付出深拷贝代价。
 */
function stripAnswerKeysDeep(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let changed = false;
    const items = value as unknown[];
    const next = items.map((item) => {
      const stripped = stripAnswerKeysDeep(item);
      if (stripped !== item) changed = true;
      return stripped;
    });
    return changed ? next : value;
  }
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if ((CHECKPOINT_ANSWER_KEY_NAMES as readonly string[]).includes(key)) {
      changed = true;
      continue;
    }
    const item = (value as Record<string, unknown>)[key];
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
export function projectMessagesForClient<T extends object>(messages: T[]): T[] {
  if (!Array.isArray(messages)) return messages;
  const withoutDebug = messages.map((message) => {
    if (!message || typeof message !== 'object') return message;
    const { promptDebug, peerDebug, ...rest } = message as unknown as Record<string, unknown>;
    void promptDebug;
    void peerDebug;
    // 2026-12-22 R19：学员出口去掉模型复述的内部审校用语（「待审校的试教材料」「示例材料」
    // 「truthCard」…）；存量会话也生效。只改展示文案，不改原消息/证据/评分。
    const cleaned = sanitizeLearnerWordingDeep(rest) as unknown as Record<string, unknown>;
    // 2026-12-24：消息里的 typed 知识画布快照按当前确定性渲染器重算 html（存量板书也不再露内部标识；不改库）。
    const figures = cleaned.figures;
    if (Array.isArray(figures) && figures.length > 0) {
      let changed = false;
      const nextFigures = figures.map((figure) => {
        if (!figure || typeof figure !== 'object') return figure;
        const fig = figure as Record<string, unknown>;
        const spec = fig.spec;
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return figure;
        const refreshed = refreshKnowledgeCanvasSpecHtml(spec as Record<string, unknown>);
        if (refreshed === spec) return figure;
        changed = true;
        return { ...fig, spec: refreshed };
      });
      if (changed) return { ...cleaned, figures: nextFigures } as unknown as T;
    }
    return cleaned as unknown as T;
  });
  // 旧板版本只加 supersededBy 标记，不删 spec：前端据此折叠，离线审计仍拿到当时的真实快照。
  const marked = markSupersededBoardFigures(
    withoutDebug as unknown as Array<{ figures?: Array<Record<string, unknown>> }>,
  ) as unknown as T[];
  return stripCheckpointAnswerKeys({ messages: marked }).messages;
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
  teachingState: Record<string, unknown> | null | undefined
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
export function inheritTeachingState<T extends object>(
  previousTeachingState: Record<string, unknown> | null | undefined,
  turnState: T
): T & Record<string, unknown> {
  return { ...(previousTeachingState || {}), ...turnState } as T & Record<string, unknown>;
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
export function stripCheckpointAnswerKeys<T extends object | null | undefined>(teachingState: T): T {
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
 *
 * 2026-12-06 收窄（留存语料回放，10-09～12-05，27,357 条教学回合产出）：旧实现 147 次命中，只有 1 次
 * 是真盲答（「下面哪一项是必须问清的？」后文没有选项）。其余要么「选一个」承接的是上一句已给的选项
 * （「是 A 还是 B？选一个」）或根本不是出题（「只能选一个」「看【日期/时间栏】选一个」），要么「下面」
 * 是方位/指代用法（「最下面一行」「拿下面这道题的题干」「表下面加一行注明」）。每次误报都白花一轮重调。
 * 现在只认「下面/以下/下列/如下 + 哪个/哪一项」紧邻这一种问法，「选一个」不再触发；豁免条件不变。
 */

const CHOICE_ASK_PATTERN = /(?:下面|以下|下列|如下)(?:哪个|哪一[个项句条组帧行种])/;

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
