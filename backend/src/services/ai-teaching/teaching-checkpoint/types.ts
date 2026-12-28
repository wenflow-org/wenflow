import type { CheckpointConceptAttribution } from '../checkpoint-shared';

/** 检查点历史行的松散存储形状（JSON 列，字段按写入时实际可能缺省） */
export type CheckpointHistoryRow = {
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

export function asCheckpointHistory(value: unknown): CheckpointHistoryRow[] {
  return Array.isArray(value) ? (value as CheckpointHistoryRow[]) : [];
}

export function asRecord(value: unknown): Record<string, unknown> | null {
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
  closureProposal?: import('../teaching-closure-proposal').TeachingClosureProposal | null;
}

export type CheckpointDedupeCandidate =
  | string
  | { question?: unknown; options?: unknown };

export interface CheckpointRecallCandidate {
  options?: Array<{ id?: unknown; text?: unknown }>;
  correctOptionIds?: string[];
  expectedKeywords?: string[];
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

/** code 负证据仲裁的聚合形状（喂给 KnowledgeStateService.merge 的第 4 参） */
export interface CheckpointCodeArbitration {
  /** 本会话内有 code 裁决失败（检查点归属）的概念名——merge 对其阻断 mastered 晋升 */
  codeFailedConceptNames: string[];
  /** 本会话内有 code 裁决记录（无论对错）的概念名——授予处 evidenceSource 标注用 */
  codeJudgedConceptNames: string[];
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
