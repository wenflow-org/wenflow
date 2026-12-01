import { logger } from '../utils/logger';
import prisma from '../config/database';
import {
  BackgroundTaskRejectedError,
  backgroundTaskTracker,
  runBackgroundTask
} from '../services/background-task-tracker.service';
import learningService from '../services/learning/learning.service';
import { resolvePathTopologyPolicy } from '../services/learning/path-topology-policy';
import { buildFramedNormalizedInput, type LearnerLoadProfile, type TriageHint } from '../services/learning/path-planning-hints';
import {
  buildUploadedMaterialPacks,
  buildUploadedMaterialPacksAsync,
  buildPackFromMaterial,
  buildPackFromMaterialAsync,
  MAX_UPLOAD_MATERIAL_PACKS,
} from '../services/materials/material-pack.builder';
import { listMaterials, readMaterial, readRecord, type MaterialRecord } from '../services/materials/material-store';
import { ensureMaterialQualityVerdicts } from '../services/materials/material-quality-check.service';
import { materialRecordHasPhraseHit, selectMaterialsRanked } from '../services/materials/material-selection.service';
import { applyMaterialRerankGate } from '../services/materials/material-rerank.service';
import { applyMaterialFitGate } from '../services/materials/material-fit.service';
import { partitionMaterialNeeds } from '../services/materials/material-need-origin';
import { findWebRecordByTitle, normalizeTitleForMatch } from '../services/materials/material-web-ingest.service';
import { patchPathsWithAsyncMaterials, type AsyncMaterialPatch } from '../services/materials/material-async-collect.service';
import { collectBriefsWithDeadline } from '../services/materials/path-material-brief.service';
import {
  assertPathGenerationAllowed,
  evaluateGoalTriageEvidence,
  PathGenerationBlockedError,
  type GoalTriageEvidence,
} from '../services/learning/path-generation-gate';
import { resolveGoalTriageEvidenceForPathId } from '../services/learning/goal-triage-evidence';
import { parsePathPromptTemplate } from '../services/learning/learning.helpers';
import type { ResponseTriage } from '../services/learning/response-triage';
import {
  assertClarificationReadyForPath,
  auditMilestoneRationales,
  ClarificationRequiredError,
  isClarificationEnforceEnabled,
  type ClarificationContract,
} from '../services/learning/goal-clarification-contract';
import {
  getPathAgentInputConfig,
  type PathAgentInputConfig
} from '../services/agentConfig.service';
import type { GoalPathTimeBudgetCadence, GoalPathVisibleSummary } from '../services/learning/goal-path-visible-summary';
import { normalizeSchoolAnchorShape, normalizeSkillNature, normalizePlatformJudgment } from '../services/learning/goal-path-visible-summary';
import { normalizeDeadlineDate } from '../services/learning/deadline-date';
import { isDeadlineExplicitlyUnspecified, deriveRelativeDeadline, parseAbsoluteDeadline } from '../services/learning/deadline-text';
import { resolveCapacity, clampSessionLength } from '../services/learning/capacity-authority';
import type { MaterialNeed, MaterialPackResult } from '../skills/path-material-collect/types';

const COORDINATOR_ID = 'path-agent';

/**
 * 上游瞬态失败判定（修复批 11-①，u04 批 J critical 实证）：中转网关（newapi）回 410
 * "openai_error" 是上游渠道池路由抖动——同一分钟内同 skill 其他调用全部成功、数分钟后
 * 同调用也成功。executor 分类已把 410 归瞬态（composer 在 maxAttempts 内重试）；这里是
 * 后台任务层的最后兜底：normalize/generate 在写终态前失败时延迟重试一次，避免路径卡
 * generating 后直接终态 failed、学习者整课缺失。
 */
const PATH_GENERATION_TRANSIENT_ERROR
  = /status (408|410|425|429|5\d\d)|RATE_LIMITED|provider_timeout|PROVIDER_TIMEOUT|network|ECONN|ETIMEDOUT|socket hang up|aborted|content safety screening|PATH_PLANNING_META_ONLY_PATH/i;
const PATH_GENERATION_TRANSIENT_RETRY_DELAY_MS = 4_000;

export function isProviderTransientPathError(error: unknown): boolean {
  if (!error) return false;
  if ((error as { retryable?: unknown }).retryable === true) return true;
  return PATH_GENERATION_TRANSIENT_ERROR.test(String((error as Error)?.message ?? ''));
}

/**
 * Phase 2 MilestoneRationale 审计的取数口径。
 *
 * DB 的 `milestones` 表没有 rationale 列（`persistGeneratedPath` 只写白名单字段），
 * 生成结果里带 rationale 的是 `aiPromptTemplate.suggestedMilestones` —— 它在
 * normalizeMilestonesWithConcepts 之后原样落库，是**生成期真实产物**。
 * 若只读 `result.milestones`，审计会 100% 报「缺少 rationale」，把门禁变成噪音。
 */
export function resolveMilestonesForRationaleAudit(result: unknown): unknown[] {
  const payload = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>;
  const template = parsePathPromptTemplate(
    typeof payload.aiPromptTemplate === 'string' ? payload.aiPromptTemplate : null
  );
  if (Array.isArray(template.suggestedMilestones) && template.suggestedMilestones.length > 0) {
    return template.suggestedMilestones;
  }
  const direct = payload.milestones ?? (payload.path as Record<string, unknown> | undefined)?.milestones;
  return Array.isArray(direct) ? direct : [];
}

/**
 * 资料采集开关：默认开启（goal 声明了 needsMaterial 才触发，缺省零调用）。
 * 复用仓库既有的 `*_DISABLED === '1'` env 模式（同 SKILLS_FILE_DISABLED）；
 * 设 `MATERIAL_COLLECTION_DISABLED=1` 可整体关闭，path 生成行为回到接线前。
 */
function isMaterialCollectionEnabled(): boolean {
  return process.env.MATERIAL_COLLECTION_DISABLED !== '1';
}

/**
 * 资料包口径开关（2026-10-17）。默认走语义化打包（`buildPackFromMaterialAsync`：
 * 跨全文 tldr + 按位置分层的 48 条原文要点）；设 `MATERIAL_PACK_SEMANTIC_DISABLED=1`
 * 回退到旧的头部/锚点口径——既是灰度回滚开关，也是 goal→path A/B 的对照组。
 */
function isSemanticMaterialPackEnabled(): boolean {
  return process.env.MATERIAL_PACK_SEMANTIC_DISABLED !== '1';
}

/**
 * 总超时上限（毫秒）：到点即 fail-open 跳过，避免 path 生成被检索拖死。env 可覆盖，封顶 120s。
 * 默认 90s（2026-09-26 多案例实测对齐 async）：阶段实测 = 搜索 ~4s + 抓取 ~8s（4/5 成功）
 * + 抽取 22-30s/**条候选串行**——60s 只够"第一条抽取一次成功"，第一条 not_found 再试
 * 第二条必爆（五案例 E2E 中 3/5 超时即此因）。90s 容纳"抓取顺利 + 两条候选"；
 * 生产 async 本就走同一预算（后台），不阻塞 path 生成。
 */
function resolveMaterialCollectionTimeoutMs(): number {
  const raw = Number(process.env.MATERIAL_COLLECTION_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw > 0) return Math.min(raw, 180_000);
  // 2026-10-28 R4 外部评审：c20 下 90s 有 34/77 次采集超时；用户已接受路径生成变慢，
  // 同步注入把默认预算提到 150s（仍为 fail-open，超时后路径照常生成）。
  return 150_000;
}

/** 单次生成最多采集几条 need（防批量/恶意大量声明拖慢 path 生成）。 */
const MATERIAL_COLLECTION_MAX_NEEDS = 3;

/** 后台采集预算（活的 path 批次 B）：与同步预算同档，脱离关键路径后仍保留 fail-open。 */
const MATERIAL_COLLECT_ASYNC_BUDGET_MS = 150_000;
/** 占位 marker（与 material-async-collect.service 的 prefix 必须一致；回填按 marker 原位替换）。 */
const ASYNC_COLLECT_MARKER = '__async_collect__';

/** 带超时的 promise：到点 reject（可选触发 onTimeout，如 abort 下游 signal），成功/失败都清定时器。 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, onTimeout?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      try { onTimeout?.(); } catch { /* abort 失败不影响 fail-open */ }
      reject(new Error(`MATERIAL_COLLECTION_TIMEOUT:${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof (timer as any).unref === 'function') (timer as any).unref();
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}


export interface PathGenerationInput {
  source?: 'goal' | 'learn' | 'replan' | 'api';
  mode?: 'generate' | 'expand' | 'compress' | 'replan';
  userId: string;
  description: string;
  subject?: string;
  deadline?: Date;
  deadlineText?: string;
  sourceConversationId?: string;
  existingPathId?: string;
  generationRunId?: string;
  createdPlaceholder?: boolean;
  userProfile?: any;
  systemPromptOverrides?: {
    pathAgent?: string;
  };
  /**
   * goal 层判定凭证（#217）：`generate` 是生成路径的唯一动作入口。新建路径必须带
   * goal 层产物（分诊结论 / understanding / visibleSummary），否则拒绝生成；
   * 既有路径（重建/重试）除此之外还认**路径自身携带**的判定产物（#227，见 `generate`）。
   * `generateFromGoal` → `normalizeGoalRequest` 会自动注入；直生成入口由调用方提供。
   */
  goalTriage?: GoalTriageEvidence | null;
  /**
   * 澄清契约（2026-11-20 Phase 2）：goal 层的「核心问题 / 基线证据 / 停机条件」
   * 直接作为 Path 的第一性输入，替代 entryState/intentType/skillNature 身份标签。
   * 缺失（旧会话/旧调用方）⇒ 不注入，Path 回退既有标签逻辑。
   */
  clarification?: ClarificationContract | null;
}

/** 前置知识探测结果（goal 层 prerequisiteCheckResults 透传，供 path-planning prerequisiteTree.knownConcepts 校准） */
interface PrerequisiteCheckResult {
  probeId?: string;
  targetConcept?: string;
  userAnswer?: string;
  isCorrect?: boolean;
}

interface GoalFinalPayload {
  sourceConversationId?: string;
  existingPathId?: string;
  rawGoal: string;
  visibleSummary?: GoalPathVisibleSummary | null;
  conversationHistory?: Array<{ role: string; content: string }>;
  finalUserVisible?: string | null;
  /** 配置式值流转（P1 试点）：routings 表 goal-agent 交付行抽取的 goal→path 字段 */
  goalHandoffFields?: Record<string, any>;
  /** 用户侧补充说明（path 页面"补充说明重新生成"） */
  adjustments?: string | null;
  /** 前置知识探测结果（goal 层 prerequisiteCheckResults 透传，供 prerequisiteTree.knownConcepts 校准） */
  prerequisiteCheckResults?: PrerequisiteCheckResult[] | null;
  /** 澄清契约（2026-11-20 Phase 2）：goal→path 的第一性输入 */
  clarification?: ClarificationContract | null;
}

interface NormalizedPathInputV1 {
  version: '1.0';
  learnerProfile: {
    surfaceGoal: string | null;
    /** 进入态（2026-11-17）：exploratory=起步路径，下游按起步段设计；缺失/focused=现有行为。 */
    entryState?: 'focused' | 'exploratory' | null;
    /** 内容分型（intent_type）：供下游按考试/兴趣/掌握型分流。 */
    intentType?: string | null;
    currentBaseline: {
      level: string | null;
      evidence: string | null;
    };
    motivation: string | null;
    urgency: string | null;
    backgroundExperience: string | null;
    painPoints: string[];
    learningSignal: string | null;
    goalOrientation: string | null;
    constraintsAndBoundaries: string[];
    /** 目标学科（2026-11-23 槽位拆分）：真正要学的学科/知识体系，下游学科锚与命名以此为准 */
    targetDiscipline?: string | null;
    /** 应用背景：只进例子/任务场景，不替代目标学科 */
    applicationContext?: string | null;
  };
  problemSpace: {
    realProblem: string | null;
    scenario: string | null;
    currentPainPoint: string | null;
  };
  resources: {
    timeBudget: string | null;
    timeBudgetCadence: GoalPathTimeBudgetCadence | null;
    timePerWeek: string | null;
    timePerSession: string | null;
    timeHorizon: string | null;
    deadlineText: string | null;
    /** 绝对日期（P0.1）：goal 模型解析出的外部截止锚（YYYY-MM-DD），可空 */
    deadlineDate: string | null;
    /**
     * 外部资料采集结果（path-material-collect Material Pack）。goal 未声明 needsMaterial
     * 或采集失败/未开启时为缺失/not_found 条目，**不阻塞**路径生成。path-planning 读
     * pack.sections[].id/title 与 keyPoints 设计路径；learn 层按 sourceUrl+cite 引用选段。
     */
    materials?: MaterialPackResult[] | null;
  };
  successCriteria: {
    observableResult: string | null;
    acceptanceCheck: string | null;
  };
  confirmedProposal: {
    learningDirection: string | null;
    firstDeliverable: string | null;
    keyStages: string[];
    outOfScope: string[];
    scopeSize: string | null;
  };
  /** 澄清契约（2026-11-20 Phase 2）：Path 的第一性输入；存在时优先于身份标签 */
  clarification?: ClarificationContract;
  /** 时间模型（R8）：三权威字段 + legacy 诊断字段 */
  timeDimensions?: {
    totalWeeks?: number | null;
    estimatedHours?: number | null;
    sessionsPerWeek?: number | null;
    sessionsLengthMin?: number | null;
    /** 单次时长来源：explicit=用户硬约束；default=平台静默默认；estimated=模糊区间取中值 */
    sessionsLengthSource?: 'explicit' | 'estimated' | 'default' | null;
    /** R8：兼容单数拼写 */
    sessionLengthMin?: number | null;
    totalSessions?: number | null;
    calendarCapacityHours?: number | null;
    /** legacy 内容体量锚（仅兼容/诊断） */
    scopeAnchorHours?: number | null;
    /** R8 权威：客观内容体量小时 */
    objectiveScopeHours?: number | null;
    /** R8 权威：外部截止绝对日期（YYYY-MM-DD；无期限为 null） */
    deadlineDate?: string | null;
    /** R8 形状标记：2=新时间模型 */
    timeModelVersion?: number | null;
  } | null;
  /** 前置知识探测结果（goal 层透传，path-planning 读入 prerequisiteTree.knownConcepts） */
  prerequisiteCheckResults?: PrerequisiteCheckResult[];
  /**
   * 用户侧补充说明（「补充说明重新生成」）。只带 path-planning core 规则明确消费的
   * `understanding.adjustments` 一个键——不把整个 goal understanding 塞进 normalizedInput。
   */
  understanding?: {
    adjustments?: string | null;
  } | null;
  /**
   * 学习者负荷画像（可用时间 / 负荷耐受文本）。仅**虚拟学习者**链路会带（来自
   * `virtual_learner_profiles.profile`）；真实用户缺省 `null` ⇒ 体量推导行为不变。
   * 由 `derivePlanningHints` 消费以收紧紧预算/低耐受者的里程碑数、单任务分钟与周期。
   */
  learnerLoadProfile?: LearnerLoadProfile | null;
  /**
   * 体量分诊（`transferable × recurrence`）：由 Goal 层 understanding 确定性派生。
   * `buildFramedNormalizedInput` 原样透传并交给 `derivePlanningHints` 收紧体量上界。
   */
  triage?: TriageHint | null;
}

export interface GoalPathRequest {
  userId: string;
  sourceConversationId?: string;
  existingPathId?: string;
  generationRunId?: string;
  createdPlaceholder?: boolean;
  source?: 'goal';
  mode?: 'generate';
  rawGoal: string;
  /** 用户侧补充说明（path 页面"补充说明重新生成"）：进 normalizedInput 供 path-agent 重规划时针对性调整 */
  adjustments?: string | null;
  visibleSummary?: GoalFinalPayload['visibleSummary'];
  conversationHistory?: Array<{ role: string; content: string }>;
  finalUserVisible?: string;
  /** goal skill 产出的结构化画像（learner.identity/learning_context 等），供 path-planning scenario 判定 */
  structuredData?: Record<string, any> | null;
  /** 前置知识探测结果（goal 层 prerequisiteCheckResults 透传） */
  prerequisiteCheckResults?: PrerequisiteCheckResult[] | null;
  /** goal→path 配置式值流转字段（routings 表 goal-agent 交付行抽取，装配时优先于 visibleSummary） */
  goalHandoffFields?: Record<string, any> | null;
  /** 学习者负荷画像（虚拟学习者链路注入 `availableTime`/`cognitiveLoadTolerance`；真实用户不传 ⇒ 行为不变） */
  learnerLoadProfile?: LearnerLoadProfile | null;
  /**
   * 响应分诊结论（goal 层透传）。**参与判定**（#217）：`normalizeGoalRequest` 把它连同
   * `visibleSummary` 一起注入 `PathGenerationInput.goalTriage`，由 `generate` 的闸门执行；
   * 硬阻断结论不进入生成/落库，普通 referral 照常生成。
   * 缺失（重建/旧会话）⇒ undefined，由 visibleSummary 兜底；两者都没有则拒绝生成。
   */
  responseTriage?: ResponseTriage | null;
  /**
   * 路径体量分诊（goal 层 understanding → `{ transferable, recurrence }`）：
   * 写进 normalizedInput.triage，由 derivePlanningHints 消费。缺失时不注入、行为不变。
   */
  triageHint?: TriageHint | null;
  /** 澄清契约（2026-11-20 Phase 2）：Goal 的第一性产物，Path 直接读它而不是身份标签 */
  clarification?: ClarificationContract | null;
  /**
   * 显式挂载资料 id 列表（资料跟路径生成走）。数组（含 []）=显式口径：只按这些 id 直取
   * 记录建 pack，跳过资料库排序与 rerank 闸，[] 表示零注入；undefined（存量/VL/直连
   * POST /paths/generate）=沿用资料库自动扫库语义，行为与今天一致。
   */
  materialIds?: string[];
  systemPromptOverrides?: {
    pathAgent?: string;
  };
}

export interface LearnPathRequest {
  userId: string;
  learningPathId?: string;
  milestoneId?: string;
  taskId?: string;
  source: 'learn' | 'replan';
  mode: 'expand' | 'compress' | 'replan';
  evidence?: Record<string, any>;
}

class PathCoordinator {
  readonly id = COORDINATOR_ID;

  private getValueByPath(source: Record<string, any>, path: string): any {
    return path.split('.').reduce((acc: any, key: string) => {
      if (acc && typeof acc === 'object') {
        return acc[key];
      }
      return undefined;
    }, source);
  }

  private pickFirstDefined(source: Record<string, any>, paths: string[]): any {
    for (const path of paths) {
      const value = this.getValueByPath(source, path);
      if (value !== undefined && value !== null && !(typeof value === 'string' && !value.trim())) {
        return value;
      }
    }
    return undefined;
  }

  private normalizeString(value: any): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private normalizeStringArray(value: any): string[] {
    if (!Array.isArray(value)) return [];
    return value
      .map((item) => this.normalizeString(item))
      .filter((item): item is string => !!item);
  }

  private normalizeCadence(value: any): GoalPathTimeBudgetCadence | null {
    return value === 'per_day'
      || value === 'per_week'
      || value === 'per_session'
      || value === 'flexible'
      || value === 'unclear'
      ? value
      : null;
  }

  /**
   * R8：timeDimensions 白名单归一化 + 来源合并。
   * 此前只取 visibleSummary，handoff 的 understanding.time_dimensions 被静默丢弃；
   * R8 的 objectiveScopeHours/deadlineDate 必须从两条来源都能到 path 层。
   */
  private normalizeTimeDimensionsForV1(
    raw: any,
    fallbackDeadlineDate: string | null = null,
  ): NormalizedPathInputV1['timeDimensions'] {
    if (!raw || typeof raw !== 'object') {
      // 即使没有 time_dimensions，也允许 deadline 从 understanding.deadline_date 单向下沉。
      return fallbackDeadlineDate ? { deadlineDate: fallbackDeadlineDate } : null;
    }
    const num = (v: any): number | null =>
      Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null;
    const sessionSource = (v: any): 'explicit' | 'estimated' | 'default' | null =>
      v === 'explicit' || v === 'estimated' || v === 'default' ? v : null;
    const td = {
      totalWeeks: num(raw.totalWeeks),
      estimatedHours: num(raw.estimatedHours),
      sessionsPerWeek: num(raw.sessionsPerWeek),
      sessionsLengthMin: clampSessionLength(num(raw.sessionsLengthMin) ?? num(raw.sessionLengthMin)),
      sessionsLengthSource: sessionSource(raw.sessionsLengthSource ?? raw.sessionLengthSource),
      totalSessions: num(raw.totalSessions),
      calendarCapacityHours: num(raw.calendarCapacityHours),
      scopeAnchorHours: num(raw.scopeAnchorHours),
      objectiveScopeHours: num(raw.objectiveScopeHours),
      deadlineDate: normalizeDeadlineDate(raw.deadlineDate) ?? fallbackDeadlineDate,
      timeModelVersion: num(raw.timeModelVersion),
    };
    return Object.values(td).some((v) => v !== null) ? td : null;
  }

  /**
   * normalizedInputV1 配置式装配（P1/P2 golden 验证后的正式切换）：
   * goal-agent 交付字段（goalHandoffFields，来自 routings 表声明）优先，
   * visibleSummary 确定性投影回退；派生字段（timeBudgetCadence/timePerWeek/
   * currentPainPoint）保持既有派生逻辑。
   */
  private buildNormalizedInputV1(
    handoffFields: Record<string, any> | null,
    visibleSummary: GoalPathVisibleSummary | null | undefined,
    rawGoal: string | null | undefined,
    learnerLoadProfile: LearnerLoadProfile | null = null,
    triageHint: TriageHint | null = null,
    clarification: ClarificationContract | null = null
  ): NormalizedPathInputV1 {
    const pick = (handoffKey: string): any => {
      const value = handoffFields?.[handoffKey];
      return value === undefined || value === null ? undefined : value;
    };
    const str = (handoffKey: string, fallback: any): string | null =>
      this.normalizeString(pick(handoffKey)) ?? this.normalizeString(fallback);
    const arr = (handoffKey: string, fallback: any): string[] =>
      pick(handoffKey) !== undefined
        ? this.normalizeStringArray(pick(handoffKey))
        : this.normalizeStringArray(fallback);

    const timeBudget = str('understanding.available_resources.time_budget', visibleSummary?.resources?.timeBudget)
      ?? str('understanding.available_resources.time_budget', visibleSummary?.resources?.timePerWeek);
    const timePerWeek = str('understanding.available_resources.time_budget', visibleSummary?.resources?.timePerWeek) || timeBudget;
    const painPoints = arr('understanding.pain_points', visibleSummary?.painPoints);

    return {
      version: '1.0',
      // 澄清契约（2026-11-20 Phase 2）：存在时 Path 以它为准，标签字段仅作兼容回退。
      ...(clarification ? { clarification } : {}),
      // 校内锚（2026-09-30 LLM 抽取）：goal-conversation 的 understanding.school_anchor 经
      // visibleSummary 带到此处；非校内学习者整键不出现（下游行为与原先完全一致）。
      ...(normalizeSchoolAnchorForV1(pick('understanding.school_anchor') ?? visibleSummary?.schoolAnchor)
        ? { schoolAnchor: normalizeSchoolAnchorForV1(pick('understanding.school_anchor') ?? visibleSummary?.schoolAnchor)! }
        : {}),
      learnerProfile: {
        surfaceGoal: str('understanding.surface_goal', visibleSummary?.surfaceGoal)
          || this.normalizeString(rawGoal),
        // 进入态/内容分型（2026-11-17）：从 visibleSummary 透传，供 path-planning /
        // path-reviewer / path-task-design 区分「起步路径」与完整路径。
        ...(visibleSummary?.entryState ? { entryState: visibleSummary.entryState } : {}),
        ...(visibleSummary?.intentType ? { intentType: visibleSummary.intentType } : {}),
        // 目标学科 / 应用背景（2026-11-23 槽位拆分）：学科锚与命名认 targetDiscipline，
        // applicationContext 只做例子/场景——不再让应用背景抢学习目标的主语。
        ...(this.normalizeString(visibleSummary?.targetDiscipline)
          ? { targetDiscipline: this.normalizeString(visibleSummary?.targetDiscipline) }
          : {}),
        ...(this.normalizeString(visibleSummary?.applicationContext)
          ? { applicationContext: this.normalizeString(visibleSummary?.applicationContext) }
          : {}),
        // 技能性质（2026-10-26）：决定 AI 能否替学习者代跑核心动作。无值时整键不出现，
        // 下游按通用口径处理（不强制任何一档）。
        ...(normalizeSkillNature(pick('understanding.skill_nature') ?? visibleSummary?.skillNature)
          ? {
              skillNature: normalizeSkillNature(pick('understanding.skill_nature') ?? visibleSummary?.skillNature)!,
            }
          : {}),
        // 平台可判定性（2026-10-26 二拆）：与 skillNature 独立——决定「平台能不能判学习者做对了」。
        // not_judgeable 时 stage 层只能给「训练计划 + 复盘归因」，不得编自查卡假装可判定。
        ...(normalizePlatformJudgment(pick('understanding.platform_judgment') ?? visibleSummary?.platformJudgment)
          ? {
              platformJudgment: normalizePlatformJudgment(
                pick('understanding.platform_judgment') ?? visibleSummary?.platformJudgment,
              )!,
            }
          : {}),
        currentBaseline: {
          level: str('understanding.current_baseline.level', visibleSummary?.currentBaseline?.level),
          evidence: str('understanding.current_baseline.evidence', visibleSummary?.currentBaseline?.evidence),
        },
        motivation: str('understanding.motivation', visibleSummary?.motivation),
        urgency: str('understanding.urgency', visibleSummary?.urgency),
        backgroundExperience: str('understanding.background_experience', visibleSummary?.backgroundExperience),
        painPoints,
        learningSignal: str('understanding.learning_signal', visibleSummary?.learningSignal),
        goalOrientation: str('understanding.goal_orientation', visibleSummary?.goalOrientation),
        constraintsAndBoundaries: arr('understanding.constraints_and_boundaries', visibleSummary?.constraintsAndBoundaries),
      },
      problemSpace: {
        realProblem: str('understanding.real_problem', visibleSummary?.realProblem),
        scenario: str('understanding.scenario', visibleSummary?.scenario),
        currentPainPoint: this.normalizeString(visibleSummary?.currentPainPoint) || painPoints[0] || null,
      },
      resources: {
        timeBudget,
        timeBudgetCadence: this.normalizeCadence(visibleSummary?.resources?.timeBudgetCadence),
        timePerWeek,
        timePerSession: str('understanding.available_resources.time_per_session', visibleSummary?.resources?.timePerSession),
        timeHorizon: str('understanding.available_resources.time_horizon', visibleSummary?.resources?.timeHorizon),
        deadlineText: str('understanding.deadline_text', visibleSummary?.resources?.deadlineText),
        // P0.1 + R8 绝对日期：understanding.deadline_date 优先，其次 visibleSummary，
        // 再次 time_dimensions.deadlineDate（镜像，双保险）。
        deadlineDate: normalizeDeadlineDate(
          pick('understanding.deadline_date')
            ?? visibleSummary?.resources?.deadlineDate
            ?? visibleSummary?.timeDimensions?.deadlineDate,
        ),
      },
      successCriteria: {
        observableResult: str('understanding.success_criteria.observable_result', visibleSummary?.successCriteria?.observableResult),
        acceptanceCheck: str('understanding.success_criteria.acceptance_check', visibleSummary?.successCriteria?.acceptanceCheck),
      },
      confirmedProposal: (pick('confirmedProposal.learning_direction') !== undefined
        || pick('confirmedProposal.first_deliverable') !== undefined
        || visibleSummary?.confirmedProposal) ? {
        learningDirection: str('confirmedProposal.learning_direction', visibleSummary?.confirmedProposal?.learningDirection),
        firstDeliverable: str('confirmedProposal.first_deliverable', visibleSummary?.confirmedProposal?.firstDeliverable),
        keyStages: arr('confirmedProposal.key_stages', visibleSummary?.confirmedProposal?.keyStages),
        outOfScope: arr('confirmedProposal.out_of_scope', visibleSummary?.confirmedProposal?.outOfScope),
        scopeSize: str('confirmedProposal.scope_size', visibleSummary?.confirmedProposal?.scopeSize ?? null),
      } : null,
      timeDimensions: this.normalizeTimeDimensionsForV1(
        (pick('understanding.time_dimensions') && typeof pick('understanding.time_dimensions') === 'object'
          ? pick('understanding.time_dimensions')
          : visibleSummary?.timeDimensions) ?? null,
        normalizeDeadlineDate(
          pick('understanding.deadline_date')
            ?? visibleSummary?.resources?.deadlineDate
            ?? visibleSummary?.timeDimensions?.deadlineDate,
        ),
      ),
      learnerLoadProfile: learnerLoadProfile && (learnerLoadProfile.availableTime || learnerLoadProfile.loadTolerance)
        ? learnerLoadProfile
        : null,
      // 体量分诊：只有真派生出 transferable/recurrence 时才注入；空对象会让下游误判“已声明”。
      triage: triageHint && (triageHint.transferable !== undefined || triageHint.recurrence)
        ? triageHint
        : null,
    };
  }
  /**
   * 附件注入（附件是主线）：读该用户上传的资料 → 资料包。
   * 纯本地读盘（无网络/LLM），同步且**绝不抛错**；一份都没有时返回空数组（零影响）。
   * 开关：`MATERIAL_UPLOAD_INJECTION_DISABLED=1` 关闭。
   */
  private async resolveUploadedMaterialPacks(
    userId: unknown,
    records?: MaterialRecord[]
  ): Promise<MaterialPackResult[]> {
    const id = typeof userId === 'string' ? userId.trim() : '';
    if (!id) return [];
    try {
      const options = records ? { records } : {};
      return isSemanticMaterialPackEnabled()
        ? await buildUploadedMaterialPacksAsync(id, options)
        : buildUploadedMaterialPacks(id, options);
    } catch (error) {
      logger.warn('[path-coordinator] 读取上传附件失败，已跳过（fail-open，不阻塞路径生成）', {
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /** 库中联网资料 → pack（语义化打包；fail-open，任何失败回退同步口径/采集）。 */
  private async buildWebRecordPackQuietly(record: { id: string; userId: string }): Promise<MaterialPackResult | null> {
    try {
      const material = readMaterial(record.userId, record.id);
      if (!material) return null;
      return isSemanticMaterialPackEnabled()
        ? await buildPackFromMaterialAsync(material.record, material.markdown)
        : buildPackFromMaterial(material.record, material.markdown);
    } catch (error) {
      logger.warn('[path-coordinator] 库中联网资料打包失败，回退采集（fail-open）', {
        recordId: record.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * 冷采宽化（2026-11-23 带宽审计）：采集链的 LLM pack 被提示词钳在 ≤5 章节 / ≤6 要点，
   * 而同一份资料入库后走「库优先」是由 buildPackFromMaterial 从 Markdown 标题确定性重建
   * 的 ≤24 / ≤24——同一份资料第一次生成薄、第二次厚。这里在采集返回后立刻用同一套重建
   * 加宽 pack，保留采集链的 status / coverage / notes（缺口诚实不被覆盖），使两条路同口径。
   */
  private async widenCollectedWebPacks(userId: string, results: MaterialPackResult[]): Promise<MaterialPackResult[]> {
    if (!userId || results.length === 0) return results;
    const widened = await Promise.all(results.map((result) => this.widenCollectedWebPack(userId, result)));
    return widened.map((result) => this.admitCollectedWebPack(result));
  }

  /**
   * 采集准入（2026-11-23 契约收紧）：partial 且**缺口多于已覆盖**的联网包按未命中丢弃。
   * 判据只看采集链自己的 coverage 台账（不猜主题、不做词面匹配）：Case 1 实证——2015 单年残卷
   * covered=2 / missing=3，连采集器自己都标了「仅单一年份、部分题型」，却仍被当成主教材撑起
   * 5 节排表课。零星局部的 partial 不进入路径；覆盖较完整的 partial 保留（缺口由 completeness 透传）。
   */
  private admitCollectedWebPack(result: MaterialPackResult): MaterialPackResult {
    if (!result?.pack || result.status !== 'partial') return result;
    const covered = Array.isArray(result.coverage?.covered) ? result.coverage.covered.length : 0;
    const missing = Array.isArray(result.coverage?.missing) ? result.coverage.missing.length : 0;
    if (covered > 0 && missing > covered) {
      return {
        status: 'not_found',
        pack: null,
        provenance: [],
        coverage: result.coverage,
        notes: [
          ...(result.notes || []),
          `采集仅覆盖零星局部（covered=${covered} / missing=${missing}），按未命中丢弃，不进入路径`,
        ],
      };
    }
    return result;
  }

  private async widenCollectedWebPack(userId: string, result: MaterialPackResult): Promise<MaterialPackResult> {
    const materialId = typeof result?.pack?.materialId === 'string' ? result.pack.materialId : '';
    if (!materialId) return result;
    const rebuilt = await this.buildWebRecordPackQuietly({ id: materialId, userId });
    if (!rebuilt?.pack) return result;
    return {
      ...result,
      pack: {
        // 以入库正文重建的宽包为主体（章节/要点都是可逐字核对的原文片段）
        ...rebuilt.pack,
        // 采集链判定过的书目字段优先：搜索结果的书名/来源分级/发布时间比入库记录更完整
        title: result.pack?.title || rebuilt.pack.title,
        publisher: result.pack?.publisher ?? rebuilt.pack.publisher,
        sourceTier: result.pack?.sourceTier ?? rebuilt.pack.sourceTier,
        sourceUrl: result.pack?.sourceUrl || rebuilt.pack.sourceUrl,
        publishedAt: result.pack?.publishedAt ?? rebuilt.pack.publishedAt ?? null,
        license: result.pack?.license ?? rebuilt.pack.license,
        tldr: result.pack?.tldr || rebuilt.pack.tldr,
      },
      // 引文台账跟随宽化后的要点（一一对应，逐字引文）
      provenance: rebuilt.provenance?.length ? rebuilt.provenance : result.provenance,
      // 覆盖缺口以采集链的 coverage.missing 为准（重建包恒为空，不能拿它冒充覆盖完整）
      coverage: result.coverage,
      notes: [
        ...(result.notes || []),
        `资料包已按入库正文重建章节树（sections=${rebuilt.pack.sections.length}，keyPoints=${rebuilt.pack.keyPoints.length}；采集摘要保留为 tldr）`,
      ],
    };
  }

  /**
   * 资料采集（goal→path 接线缝，最小侵入 + fail-open）：
   *   - 开关：`MATERIAL_COLLECTION_DISABLED=1` 关闭；未声明 needsMaterial 时**零调用**（连模块都不 import）；
   *   - 库优先（活的 path 批次 A）：need 对应的联网资料已在用户库（标题归一匹配）→ 直接用库打包，
   *     **跳过本次采集**——path 重建零联网消费；未命中的 need 才走采集；
   *   - 模式（活的 path 批次 B）：sync=等待采集完成（preview 诊断口径）；async=生产链路
   *     **path 不等联网**——立即返回 pending 占位，真实采集进后台（预算放宽 90s），
   *     完成后等活跃 generation run 清空，再按 marker 回填 template（幂等）；
   *   - 依赖：动态 import path-material-collect，避免把 search/fetch/prompt 依赖注入 path.coordinator 的静态图；
   *   - 超时/失败：fail-open，绝不阻塞路径生成。
   */
  private async resolveMaterialPacks(
    userId: unknown,
    needsMaterial: unknown,
    mode: 'sync' | 'async' = 'sync'
  ): Promise<MaterialPackResult[] | null> {
    if (!needsMaterial) return null;
    if (!isMaterialCollectionEnabled()) return null;

    const collectorUserId = typeof userId === 'string' ? userId.trim() : '';

    let collector: typeof import('../skills/path-material-collect');
    try {
      collector = await import('../skills/path-material-collect');
    } catch (error) {
      logger.warn('[path-coordinator] path-material-collect 加载失败，跳过资料采集（fail-open）', {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }

    if (!collector.hasMaterialNeed({ needsMaterial })) return null;

    const needs = (Array.isArray(needsMaterial) ? needsMaterial : [needsMaterial])
      .slice(0, MATERIAL_COLLECTION_MAX_NEEDS) as MaterialNeed[];

    // 来源域分流（2026-10-28 Frontier R1/R2：私有材料 26 次联网 0 成功）：
    // private 不发起检索（公网注定搜不到），由 goal 请用户上传；public 才交给 path-material-collect。
    const { publicNeeds, privateNeeds } = partitionMaterialNeeds(needs);
    if (privateNeeds.length > 0) {
      logger.info('[path-coordinator] 私有资料跳过联网采集（等待用户上传/按手上原文设计）', {
        userId: collectorUserId || null,
        privateTitles: privateNeeds.map((need) => need?.title).filter(Boolean),
        publicCount: publicNeeds.length,
      });
    }
    if (publicNeeds.length === 0) return null;

    // 库优先：已入库的联网资料直接复用（零网络、零 LLM），只对未命中的 need 采集
    const results: MaterialPackResult[] = [];
    const pendingNeeds: MaterialNeed[] = [];
    for (const need of publicNeeds) {
      const libraryRecord = collectorUserId ? findWebRecordByTitle(collectorUserId, String(need?.title || '')) : null;
      if (libraryRecord) {
        const cached = await this.buildWebRecordPackQuietly(libraryRecord);
        if (cached) {
          results.push({
            ...cached,
            notes: [...(cached.notes || []), '复用库中联网资料（按标题匹配），跳过本次采集（path 重建零重采）'],
          });
          continue;
        }
      }
      pendingNeeds.push(need);
    }

    if (pendingNeeds.length === 0) {
      return results.length > 0 ? results : null;
    }

    // 批次 B：生产链路不等联网——占位 + 后台采集回填
    if (mode === 'async') {
      if (!collectorUserId) return null;
      const placeholders: MaterialPackResult[] = pendingNeeds.map((need) => ({
        status: 'pending' as const,
        pack: null,
        provenance: [],
        coverage: { covered: [], missing: [] },
        notes: [
          '联网资料后台采集中，就绪后自动补充到本路径',
          `${ASYNC_COLLECT_MARKER}:${normalizeTitleForMatch(String(need?.title || ''))}`,
        ],
      }));
      this.dispatchAsyncMaterialCollection(collector, collectorUserId, pendingNeeds, placeholders);
      return results.length > 0 ? [...results, ...placeholders] : placeholders;
    }

    const timeoutMs = resolveMaterialCollectionTimeoutMs();
    const controller = new AbortController();
    const startedAt = Date.now();
    try {
      const collectedRaw = await withTimeout(
        collector.collectMaterialForGoal(pendingNeeds, { signal: controller.signal, userId: collectorUserId || undefined }),
        timeoutMs,
        () => controller.abort()
      );
      // 首采与库优复用同口径（见 widenCollectedWebPacks）：否则同一份资料第一次生成只有
      // 5 章节/6 要点，第二次却能看到 24/24——路径质量取决于缓存状态而非资料本身。
      const collected = await this.widenCollectedWebPacks(
        collectorUserId,
        Array.isArray(collectedRaw) ? collectedRaw : []
      );
      const merged = [...results, ...collected];
      return merged.length > 0 ? merged : null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('[path-coordinator] 资料采集失败，已跳过（fail-open，不阻塞路径生成）', {
        needs: pendingNeeds.map((need) => need?.title).filter(Boolean),
        durationMs: Date.now() - startedAt,
        error: message,
      });
      return [
        ...results,
        {
          status: 'not_found' as const,
          pack: null,
          provenance: [],
          coverage: { covered: [], missing: [] },
          notes: [`资料采集失败，已跳过（fail-open）：${message}`],
        },
      ];
    }
  }

  /**
   * 后台采集（批次 B）：预算放宽 90s（脱离 20s 关键路径）；采集（含入库，批次 A）完成后，
   * 等活跃 generation run 清空（不与生成事务竞争 template 写），再按 marker 把近期路径里的
   * pending 占位**原位替换**为真实 pack。重启丢任务=可接受（下次生成库优先命中，资料不丢）。
   */
  private dispatchAsyncMaterialCollection(
    collector: typeof import('../skills/path-material-collect'),
    userId: string,
    needs: MaterialNeed[],
    placeholders: MaterialPackResult[]
  ): void {
    runBackgroundTask('material.web-collect', async () => {
      const startedAt = Date.now();
      let collected: MaterialPackResult[];
      try {
        collected = await withTimeout(
          collector.collectMaterialForGoal(needs, { userId }),
          MATERIAL_COLLECT_ASYNC_BUDGET_MS,
          () => undefined
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn('[path-coordinator] 后台联网采集失败（fail-open，资料下次生成经库优先补齐）', {
          userId,
          needs: needs.map((need) => need?.title).filter(Boolean),
          durationMs: Date.now() - startedAt,
          error: message,
        });
        // 2026-10-28 R4 外部评审：失败也回填 not_found，否则占位永远停在「采集中」
        // （本轮 34 次 90s 超时 → 46 条 pending 长期挂起）。回填后学习者至少能看到
        // 「没采到 + 原因」，下次生成走库优先重试。
        const failedPatches: AsyncMaterialPatch[] = needs
          .map((need) => ({
            needTitle: String(need?.title || '').trim(),
            result: {
              status: 'not_found' as const,
              pack: null,
              provenance: [],
              coverage: { covered: [], missing: [String(need?.title || '').trim()].filter(Boolean) },
              notes: [`后台联网采集失败（fail-open）：${message}`],
            },
          }))
          .filter((patch) => patch.needTitle);
        if (failedPatches.length > 0) {
          await this.patchPathsWithAsyncMaterials(userId, failedPatches);
        }
        return;
      }
      if (!Array.isArray(collected)) return;
      // 后台回填同样宽化（与同步链路同口径）：否则异步路径回填进 template 的仍是 5 章节/6 要点。
      const widened = await this.widenCollectedWebPacks(userId, collected);
      // not_found 也要回填：否则 pending 占位永远停在「资料采集中」，
      // 学习者与后续分析都无法区分「还在采」与「没采到」。
      const patches = widened
        .map((result, index) => ({ needTitle: String(needs[index]?.title || '').trim(), result }))
        .filter((patch) => patch.needTitle);
      if (patches.length === 0) {
        logger.info('[path-coordinator] 后台联网采集无结果可回填（fail-open）', {
          userId,
          durationMs: Date.now() - startedAt,
        });
        return;
      }
      logger.info('[path-coordinator] 后台联网采集完成，回填结果', {
        userId,
        statuses: patches.map((patch) => patch.result?.status),
        durationMs: Date.now() - startedAt,
      });
      await this.patchPathsWithAsyncMaterials(userId, patches);
    });
  }

  /** 回填走 materials 域 service（coordinator 无 DB 直连边界）；失败已在其内部 fail-open。 */
  private async patchPathsWithAsyncMaterials(userId: string, patches: AsyncMaterialPatch[]): Promise<void> {
    try {
      await patchPathsWithAsyncMaterials(userId, patches);
    } catch (error) {
      logger.warn('[path-coordinator] 后台资料回填失败（fail-open）', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async buildNormalizedGoalInput(
    input: GoalPathRequest,
    config: PathAgentInputConfig,
    collectionMode: 'sync' | 'async' = 'sync'
  ): Promise<PathGenerationInput> {
    const goalFinalPayload: GoalFinalPayload = {
      sourceConversationId: input.sourceConversationId,
      existingPathId: input.existingPathId,
      rawGoal: input.rawGoal,
      visibleSummary: input.visibleSummary || null,
      conversationHistory: input.conversationHistory || [],
      finalUserVisible: typeof input.finalUserVisible === 'string' ? input.finalUserVisible : null,
      // 用户侧补充说明（path 页面"补充说明重新生成"）
      adjustments: typeof input.adjustments === 'string' && input.adjustments.trim() ? input.adjustments.trim() : null,
      // 前置知识探测结果（goal 层 prerequisiteCheckResults 透传）
      prerequisiteCheckResults: input.prerequisiteCheckResults || null,
      // 澄清契约（2026-11-20 Phase 2）：goal 的第一性输入，直接进 normalizedInput
      clarification: input.clarification || null,
      // goal→path 配置式值流转（routings 表抽取；装配时优先于 visibleSummary）
      goalHandoffFields: input.goalHandoffFields || undefined,
    };

    const source = {
      rawGoal: goalFinalPayload.rawGoal,
      visibleSummary: goalFinalPayload.visibleSummary || null,
      understanding: {
        real_problem: goalFinalPayload.visibleSummary?.realProblem || null,
        surface_goal: goalFinalPayload.visibleSummary?.surfaceGoal || null,
        motivation: goalFinalPayload.visibleSummary?.motivation || null,
        urgency: goalFinalPayload.visibleSummary?.urgency || null,
        background_experience: goalFinalPayload.visibleSummary?.backgroundExperience || null,
        learning_signal: goalFinalPayload.visibleSummary?.learningSignal || null,
        pain_points: goalFinalPayload.visibleSummary?.painPoints || [],
        constraints_and_boundaries: goalFinalPayload.visibleSummary?.constraintsAndBoundaries || [],
        scenario: goalFinalPayload.visibleSummary?.scenario || null,
        current_pain_point: goalFinalPayload.visibleSummary?.currentPainPoint || null,
        // 用户侧补充说明：重规划时的最高优先级输入（用户明确说"哪里不合适"）
        adjustments: goalFinalPayload.adjustments,
        background: {
          current_level: goalFinalPayload.visibleSummary?.currentBaseline?.level || null,
          available_time: goalFinalPayload.visibleSummary?.resources?.timeBudget || null,
        },
        current_baseline: goalFinalPayload.visibleSummary?.currentBaseline || null,
        available_resources: {
          time_budget: goalFinalPayload.visibleSummary?.resources?.timeBudget || null,
          time_horizon: goalFinalPayload.visibleSummary?.resources?.timeHorizon || null,
          time_per_session: goalFinalPayload.visibleSummary?.resources?.timePerSession || null,
        },
        deadline_text: goalFinalPayload.visibleSummary?.resources?.deadlineText || null,
        success_criteria: {
          observable_result: goalFinalPayload.visibleSummary?.successCriteria?.observableResult || null,
          acceptance_check: goalFinalPayload.visibleSummary?.successCriteria?.acceptanceCheck || null,
        },
      },
      collected: {
        level: goalFinalPayload.visibleSummary?.currentBaseline?.level || null,
        timePerDay: goalFinalPayload.visibleSummary?.resources?.timeBudget || null,
      },
      conversationHistory: goalFinalPayload.conversationHistory || [],
    };

    const visibleSummary = goalFinalPayload.visibleSummary;
    const normalizedInputV1 = this.buildNormalizedInputV1(
      goalFinalPayload.goalHandoffFields || null,
      visibleSummary,
      goalFinalPayload.rawGoal,
      input.learnerLoadProfile ?? null,
      input.triageHint ?? null,
      goalFinalPayload.clarification ?? null
    );
    if (goalFinalPayload.prerequisiteCheckResults?.length) {
      normalizedInputV1.prerequisiteCheckResults = goalFinalPayload.prerequisiteCheckResults;
    }
    // 用户侧补充说明：core 规则要求消费 normalizedInput.understanding.adjustments，
    // 但 buildNormalizedInputV1 不产出 understanding ⇒ 该规则永无输入（审计 P1 §2.2a/§2.2c）。
    // 只补这一个键，不把整个 understanding 塞进 normalizedInput。
    if (goalFinalPayload.adjustments) {
      normalizedInputV1.understanding = {
        ...(normalizedInputV1.understanding || {}),
        adjustments: goalFinalPayload.adjustments,
      };
    }

    // goal→path 资料采集：goal 声明了 needsMaterial 才触发（缺省零调用）；采集失败 fail-open。
    // 来源优先配置式 handoff（若后续登记路由），否则 visibleSummary 白名单透传（understanding.needsMaterial）。
    // 2026-11-23 契约收紧：**path 不再自行从目标文本派生采集需求**。此前
    // deriveMaterialNeedsFromGoalText 会在 goal 明确判定「不需要资料」后，用正则+前 24 字切片
    // 偷偷发起公网搜索（Case 2 实证：一句 learningDirection 被截成「这条路径先聚焦一件事：让模型从学」
    // 当检索词，抓回一篇大模型训练技术文，整条教育心理学路径被绑架）。联网备课的唯一触发权威
    // 是 goal 显式产出的 needsMaterial（或用户显式挂载的资料）；path 侧不再有第二判断。
    const needsMaterial = (goalFinalPayload.goalHandoffFields as any)?.['understanding.needsMaterial']
      ?? (goalFinalPayload.goalHandoffFields as any)?.needsMaterial
      ?? (visibleSummary as any)?.needsMaterial
      ?? null;
    // 附件理解摘要（path-material-brief）惰性就绪：path 是长流程，值得等 brief（有预算上限）——
    // path-planning 拿到 brief 的 naturalDivisions/目录后才知道「这一堆怎么切分学习」。
    // fail-open：生成失败/超时的附件照常以 pack 进路径（brief=null），下次生成再补。
    const uploadUserId = typeof input.userId === 'string' ? input.userId.trim() : '';
    const materialSelectionQuery = [
      (goalFinalPayload as any)?.understanding?.surface_goal,
      (goalFinalPayload as any)?.understanding?.real_problem,
      (visibleSummary as any)?.surfaceGoal,
      (visibleSummary as any)?.realProblem,
      (visibleSummary as any)?.confirmedProposal?.goal,
    ]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .join(' ');
    // 显式挂载分支（资料跟路径生成走）：请求携带 materialIds 数组（含 []）时只按给定 id
    // 直取记录建 pack——顺序保留、所有权随 readRecord 校验、缺失/非上传来源忽略，
    // **不做**资料库排序与 rerank 闸；[] 表示用户显式不挂载，零扫描零注入。
    // undefined（存量会话 / VL / 直连 POST /paths/generate）=沿用资料库自动扫库语义。
    const explicitMaterialIds = Array.isArray(input.materialIds)
      ? input.materialIds.map((id) => String(id || '').trim()).filter(Boolean)
      : null;
    let gatedSelected: MaterialRecord[];
    if (explicitMaterialIds !== null) {
      const picked: MaterialRecord[] = [];
      const missing: string[] = [];
      for (const id of explicitMaterialIds) {
        if (picked.some((record) => record.id === id)) continue;
        const record = uploadUserId ? readRecord(uploadUserId, id) : null;
        if (record && record.origin !== 'web') picked.push(record);
        else missing.push(id);
      }
      gatedSelected = picked;
      if (uploadUserId) {
        logger.info('[path-coordinator] 资料挂载', {
          mode: explicitMaterialIds.length === 0 ? 'explicit-empty' : 'explicit',
          requested: explicitMaterialIds,
          selected: picked.map((record) => record.name),
          missing,
          query: materialSelectionQuery.slice(0, 120),
        });
      }
    } else {
      // 资料库选择：先排序（现有 quality=reject 已在 selectMaterials 里排除），再只给选中的
      // 少数资料补离线质检——上传后的异步判定可能还没落盘；不能对所有库文件并发打模型。
      const uploadRecords = uploadUserId ? listMaterials(uploadUserId) : [];
      const uploadSelection = uploadUserId
        ? await selectMaterialsRanked({
            userId: uploadUserId,
            query: materialSelectionQuery,
            limit: MAX_UPLOAD_MATERIAL_PACKS,
            includeWeb: false,
            records: uploadRecords,
          })
        : {
            selected: [] as MaterialRecord[],
            omitted: [] as MaterialRecord[],
            total: 0,
            strategy: 'recent' as const,
            hasPhraseHit: false,
          };
      if (uploadSelection.selected.length > 0) {
        const checked = await ensureMaterialQualityVerdicts(uploadUserId, uploadSelection.selected);
        const byId = new Map(checked.map((record) => [record.id, record]));
        uploadSelection.selected = uploadSelection.selected
          .map((record) => byId.get(record.id) ?? record)
          .filter((record) => record.quality?.action !== 'reject');
      }
      // 注入 rerank 闸门（2026-10-21 评测：bge-reranker-v2-m3 误杀≤2% 时拦 57.1%；
      // 阈值 MATERIAL_RERANK_GATE_MIN_SCORE 缺省 0.29；未配置/失败 fail-open 全放行）。
      const rerankGate = await applyMaterialRerankGate({
        query: materialSelectionQuery,
        records: uploadSelection.selected,
      });
      // 绝对适配门（2026-12-01）：rerank 只做相对排序、单候选还会直接放行；这里用决策模型
      // 判「这份资料是否真的服务目标」，把「库里只有一份无关资料 → 每条路径都注入」的洞补上。
      // 只作用于自动选材；显式挂载（materialIds）不经过本分支。
      const fitGate = await applyMaterialFitGate({
        query: materialSelectionQuery,
        records: rerankGate.kept,
      });
      gatedSelected = fitGate.kept;
      // 2026-10-21 离线对比裁决（doc/local/RESOURCE-LIBRARY-OPT-2026-10-20/INJECTION-GATE-COMPARISON.md）：
      // 片段闸门拿去过滤注入会误杀"学科相关但措辞无 4 字重叠"的真引用资料（60 条真实路径里 9/15），
      // 故这里只记录不过滤——无片段命中的名单进日志供观测。
      const noPhraseHit = gatedSelected.filter(
        (record) => !materialRecordHasPhraseHit(materialSelectionQuery, record)
      );
      if (uploadUserId && uploadSelection.total > 0) {
        logger.info('[path-coordinator] 资料库选择', {
          total: uploadSelection.total,
          selected: gatedSelected.map((record) => record.name),
          omitted: uploadSelection.omitted.map((record) => record.name),
          gateDropped: rerankGate.dropped.map((record) => record.name),
          gateApplied: rerankGate.applied,
          fitDropped: fitGate.dropped.map((record) => ({
            name: record.name,
            score: Number(fitGate.scores[record.id]?.toFixed(3)),
          })),
          fitApplied: fitGate.applied,
          fitReason: fitGate.reason,
          noPhraseHit: noPhraseHit.map((record) => record.name),
          strategy: uploadSelection.strategy,
          query: materialSelectionQuery.slice(0, 120),
        });
      }
    }

    // 附件 brief 惰性就绪（两条分支同需求）：到点未就绪的照常以 pack 进路径（brief=null）。
    if (gatedSelected.length > 0) {
      try {
        await collectBriefsWithDeadline(gatedSelected, 90_000);
      } catch (error) {
        logger.warn('[path-coordinator] 附件 brief 就绪失败（fail-open）', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // 附件是主线：用户上传的资料优先进入路径（本地读盘，无网络、无 LLM）
    const uploadedPacks = await this.resolveUploadedMaterialPacks(input.userId, gatedSelected);
    const uploadedMaterialIds = new Set(
      uploadedPacks.map((pack) => pack.pack?.materialId).filter((id): id is string => !!id)
    );
    // 联网采集只用于补信息（goal 声明 needsMaterial 才触发）。
    // 显式挂载（materialIds 数组，含 []）时**不触发联网采集**：列表即本次路径的资料全集，
    // 否则用户明确“只学这两章”仍会被外部检索结果顶掉/混入（2026-11-24 真数据回测实证）。
    const collectedPacks = (explicitMaterialIds === null
      ? (await this.resolveMaterialPacks(input.userId, needsMaterial, collectionMode) || [])
      : []).filter(
      (pack) => !(pack.pack?.materialId && uploadedMaterialIds.has(pack.pack.materialId))
    );
    const materialPacks = [...uploadedPacks, ...collectedPacks];

    // 死占位惰性清理（2026-10-26 评审 #8）：回填窗口（15 分钟）外仍带 marker 的 pending
    // 占位永远不会被回填（重启丢后台任务/采集失败后 marker 永挂）——每次走到资料装配
    // 就顺手把该用户的死占位降级，不引入定时器。fire-and-forget，不阻塞生成。
    if (typeof input.userId === 'string' && input.userId.trim()) {
      void import('../services/materials/material-async-collect.service')
        .then(({ deactivateStaleAsyncPlaceholders }) => deactivateStaleAsyncPlaceholders(input.userId as string))
        .catch((error) => {
          logger.warn('[path-coordinator] 死占位惰性清理失败（fail-open）', {
            userId: input.userId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }

    // 单一挂载点：定帧层（buildFramedNormalizedInput）负责归一化与字段透传，
    // materials 由本处统一合入（附件在前、联网在后），下游 path-planning 按序消费。
    const framedNormalizedInput = buildFramedNormalizedInput(normalizedInputV1) || normalizedInputV1;
    if (materialPacks.length > 0 && framedNormalizedInput && typeof framedNormalizedInput === 'object') {
      framedNormalizedInput.resources = { ...(framedNormalizedInput.resources || {}), materials: materialPacks };
    }

    // L2 声明化装配（只读对账）：状态池形状由 sandbox-resolver 的 path provider 声明，
    // 本链只提供确定性定帧结果。缺键打 warn，不阻断。
    void (async () => {
      try {
        const { checkAgentSandboxRefsFromContext } = await import('../services/sandbox-resolver.service');
        await checkAgentSandboxRefsFromContext(
          'path-planning',
          'path',
          { normalizedInputV1 },
          { warnContext: { sourceConversationId: input.sourceConversationId || null } }
        );
      } catch {
        // 对账失败不影响主流程
      }
    })();

    const description = this.pickFirstDefined(source, config.normalizedInput.descriptionSources)
      || normalizedInputV1.problemSpace.realProblem
      || normalizedInputV1.learnerProfile.surfaceGoal
      || goalFinalPayload.rawGoal;
    // 目标学科优先（2026-11-23 槽位拆分）：subject 是路径的学科身份，不能被子目标/应用背景顶替
    const subject = this.normalizeString(visibleSummary?.targetDiscipline)
      || this.pickFirstDefined(source, config.normalizedInput.subjectSources);
    const skillLevel = this.pickFirstDefined(source, config.normalizedInput.skillLevelSources)
      || normalizedInputV1.learnerProfile.currentBaseline.level
      || 'beginner';
    // #106：可用时间统一由 capacity-authority 定权威与兜底（不再由协调器按配置链自行拼接，
    // 也不再出现 1 小时 这类第四处默认值）。优先级顺序（understanding → collected →
    // visibleSummary）也由 resolver 持有，协调器只提供结构化输入。
    const capacity = resolveCapacity({
      timeDimensions: normalizedInputV1.timeDimensions ?? null,
      understanding: {
        available_resources: {
          time_budget: this.getValueByPath(source, 'understanding.available_resources.time_budget'),
          time_per_session: this.getValueByPath(source, 'understanding.available_resources.time_per_session'),
        },
        background: {
          available_time: this.getValueByPath(source, 'understanding.background.available_time'),
        },
      },
      collected: { timePerDay: this.getValueByPath(source, 'collected.timePerDay') },
      visibleSummary: {
        resources: {
          timeBudget: this.getValueByPath(source, 'visibleSummary.resources.timeBudget'),
          timePerWeek: this.getValueByPath(source, 'visibleSummary.resources.timePerWeek'),
          timePerSession: this.getValueByPath(source, 'visibleSummary.resources.timePerSession'),
        },
      },
      // 已归一的扁平值仅作最后兜底（与结构化来源同值时不会改变结果）
      timeBudget: normalizedInputV1.resources.timeBudget || normalizedInputV1.resources.timePerWeek,
      timePerSession: normalizedInputV1.resources.timePerSession,
    });
    const availableTime = capacity.display;
    const deadlineRaw = this.pickFirstDefined(source, config.normalizedInput.deadlineTextSources);

    let deadline: Date | undefined;
    let deadlineText: string | undefined;

    // P0.1 绝对日期（TIME-TRUST-SCHEME-20261001）：goal 对话模型解析出的外部截止锚
    // （understanding.deadline_date，YYYY-MM-DD）是 L1 硬锚，优先采用——「三个月后考试」
    // 由此落成确定日期而不是相对推算。下方 deadlineTextSources + 相对表述正则推算
    // 保留为「无模型日期时的兜底」，行为与原先一致。
    // R8：handoff 的 understanding.deadline_date 优先，其次 visibleSummary，再次 timeDimensions.deadlineDate（镜像）。
    const modelDeadlineDate = normalizeDeadlineDate(
      this.getValueByPath(source, 'understanding.deadline_date')
        ?? visibleSummary?.resources?.deadlineDate
        ?? normalizedInputV1.timeDimensions?.deadlineDate,
    );
    if (modelDeadlineDate) {
      deadline = new Date(`${modelDeadlineDate}T00:00:00`);
    }

    if (deadlineRaw instanceof Date) {
      deadline = deadline ?? deadlineRaw;
    } else if (typeof deadlineRaw === 'string' && deadlineRaw.trim()) {
      // #57：文本自述「未明确」时不得据其中的相对表述（如「未明确，先按 3 个月规划」里的
      // 「3 个月」）推算硬截止日——那会把模型给的默认节奏伪装成学习者的外部锚，
      // 后续 deadline 驱动的重排会拿一个凭空日期判「进度落后」（实测 5 条非空 deadline 里 3 条如此）。
      // 文本仍保留用于展示。解析口径见 services/learning/deadline-text.ts。
      if (!isDeadlineExplicitlyUnspecified(deadlineRaw)) {
        const absolute = parseAbsoluteDeadline(deadlineRaw);
        if (absolute) deadline = deadline ?? absolute;
        else if (!deadline) deadline = deriveRelativeDeadline(deadlineRaw) ?? undefined;
      }
      deadlineText = deadlineRaw;
    }

    return {
      source: input.source || 'goal',
      mode: input.mode || 'generate',
      userId: input.userId,
      sourceConversationId: input.sourceConversationId,
      existingPathId: input.existingPathId,
      generationRunId: input.generationRunId,
      createdPlaceholder: input.createdPlaceholder,
      description,
      subject: typeof subject === 'string' && subject.trim() ? subject.trim() : undefined,
      deadline,
      deadlineText,
      systemPromptOverrides: input.systemPromptOverrides,
      clarification: input.clarification ?? null,
      userProfile: {
        skillLevel,
        currentSkillLevel: skillLevel,
        timePerDay: availableTime,
        // structuredData 的 routings 声明 handoff:[path]（goal-agent 行），
        // 配置式交接取用优先、旧直连字段回退——与同函数内 needsMaterial 同款取用顺序。
        structuredData: (goalFinalPayload.goalHandoffFields as any)?.['structuredData'] ?? input.structuredData ?? null,
        confirmedProposal: config.normalizedInput.includeConfirmedProposal ? input.visibleSummary?.confirmedProposal || null : null,
        conversationHistory: config.normalizedInput.includeConversationHistory ? input.conversationHistory || [] : [],
        normalizedInput: framedNormalizedInput,
        goalFinalPayload: {
          source: 'goal',
          mode: 'generate',
          sourceConversationId: goalFinalPayload.sourceConversationId || null,
          existingPathId: goalFinalPayload.existingPathId || null,
          rawGoal: goalFinalPayload.rawGoal,
          finalUserVisible: goalFinalPayload.finalUserVisible || null,
          visibleSummary: goalFinalPayload.visibleSummary || null,
          conversationHistory: goalFinalPayload.conversationHistory || [],
          prerequisiteCheckResults: goalFinalPayload.prerequisiteCheckResults || null,
          // 澄清契约随 goalFinalPayload 持久化，异步生成/重试仍能读到
          clarification: goalFinalPayload.clarification || null,
          // 持久化 handoff 字段，支持异步生成/重试/重生成时仍走配置式装配
          goalHandoffFields: goalFinalPayload.goalHandoffFields || null,
        },
      }
    };
  }

  async previewNormalizedGoalInput(input: GoalPathRequest): Promise<PathGenerationInput> {
    const config = await getPathAgentInputConfig();
    return this.buildNormalizedGoalInput(input, config);
  }

  private async normalizeGoalRequest(input: GoalPathRequest): Promise<PathGenerationInput> {
    // Phase 3 clarification_required 回路：契约存在时（默认启用），缺第一站/停机条件
    // 直接拒绝生成（422 CLARIFICATION_REQUIRED），把 gaps 带回 Goal；旧会话无契约不受影响。
    if (input.clarification && isClarificationEnforceEnabled()) {
      assertClarificationReadyForPath(input.clarification);
    }
    const config = await getPathAgentInputConfig();
    // 2026-10-28 R4 外部评审：生产链路原先走 async，公开资料永远在路径生成后才回填，
    // path-task-design 拿不到正文（公开路径 materialRefs 恒为 0）。用户已明确接受
    // 路径生成变慢，故默认改 sync：先采后生成，让 pack 真正进入 resources.materials。
    // 需要旧行为时设 MATERIAL_COLLECTION_MODE=async（保留回滚口）。
    const mode: 'sync' | 'async' = process.env.MATERIAL_COLLECTION_MODE === 'async' ? 'async' : 'sync';
    const normalized = await this.buildNormalizedGoalInput(input, config, mode);
    // 澄清契约（Phase 2）：既进 normalizedInput，也作为 PathGenerationInput 顶层字段，
    // 供 learning.service / path-planning 直接消费；缺失时保持 undefined（旧行为）。
    if (input.clarification) {
      normalized.clarification = input.clarification;
    }
    // goal 层判定凭证随归一化结果一起下传，由 generate 统一守卫（#217）。
    // responseTriage 优先；缺失时用 visibleSummary 的可判定性投影兜同一套判定。
    normalized.goalTriage = {
      responseTriage: input.responseTriage ?? null,
      visibleSummary: input.visibleSummary ?? null,
    };
    return normalized;
  }

  async generate(input: PathGenerationInput) {
    // 生成路径动作的唯一闸门（#217/#222/#227）：没有 goal 层判定凭证就拒绝，命中硬阻断也拒绝。
    // 放在最前面，保证任何入口都不会先落库/先起后台生成。
    //
    // 既有路径（重新生成 / 整条重建 / 失败重试）的豁免前提**不是**「存在 existingPathId」，
    // 而是「这条路径自身携带服务端产出的 goal 判定」：`POST /paths` 能用任意用户文本建出
    // status=active、0 里程碑、无任何 goal 产物的空壳路径（#227），它同样是一条已存在的行，
    // 豁免它等于给「建空壳 → regenerate?mode=rebuild-all」两步开后门。
    // 因此既有路径只在两种情况放行：
    //   1. 本次调用已携带判定凭证（goal 链重建自带 visibleSummary）；
    //   2. 该路径自身能解析出判定产物（模板 visibleSummary / 关联目标会话），
    //      或本次调用补了与目标绑定的服务端会话凭证（#222 那套）。
    // 解析不出的旧数据/空壳路径在这里被拦下，不再先落库再失败。
    if (input.existingPathId) {
      const decision = evaluateGoalTriageEvidence(input.goalTriage);
      if (decision.status === 'blocked') {
        throw new PathGenerationBlockedError(decision.triage);
      }
      if (decision.status === 'unverified') {
        const storedEvidence = await resolveGoalTriageEvidenceForPathId({
          pathId: input.existingPathId,
          userId: input.userId,
          sourceConversationId: input.sourceConversationId,
        });
        assertPathGenerationAllowed(storedEvidence);
      }
    } else {
      assertPathGenerationAllowed(input.goalTriage);
    }

    logger.info('[path-coordinator] generate start', {
      agentId: this.id,
      source: input.source || 'api',
      mode: input.mode || 'generate',
      userId: input.userId,
      existingPathId: input.existingPathId,
      subject: input.subject
    });

    const result = await learningService.generateLearningPath(input);

    // Phase 3 MilestoneRationale 审计：契约存在时检查每个 milestone 是否声明服务
    // core/baseline/stopping/constraint，且终点服务 stopping。
    // 主阻断在 persistGeneratedPath 落库前（缺 rationale 直接抛，路径标 failed）；
    // 这里是**回读校验**：正常不会触发，触发即说明持久化边界回归，必须 fail closed，
    // 不能把一条不可追溯的路径以 active 形态交出去。
    if (input.clarification && isClarificationEnforceEnabled()) {
      const milestones = resolveMilestonesForRationaleAudit(result);
      // 拓扑策略：没有单一收口作品的拓扑（教材/多单元）豁免 stopping 硬要求。
      const topology = (() => {
        const raw = (result as { aiPromptTemplate?: unknown })?.aiPromptTemplate;
        if (typeof raw !== 'string') return null;
        try {
          const parsed = JSON.parse(raw) as { pathTopology?: unknown; topology?: unknown };
          const value = parsed.pathTopology ?? parsed.topology;
          return typeof value === 'string' ? value : null;
        } catch {
          return null;
        }
      })();
      const audit = auditMilestoneRationales(milestones, input.clarification, {
        requireStopping: resolvePathTopologyPolicy(topology).requiresStoppingRationale,
      });
      if (!audit.ok) {
        logger.error('[path-coordinator] MilestoneRationale 回读审计未通过，阻断路径', {
          userId: input.userId,
          sourceConversationId: input.sourceConversationId || null,
          reasons: audit.reasons,
          missingRationale: audit.missingRationale,
          invalidServes: audit.invalidServes,
          stoppingCovered: audit.stoppingCovered,
        });
        const pathId = (result as { id?: string })?.id
          ?? (result as { path?: { id?: string } })?.path?.id;
        if (pathId) {
          try {
            await prisma.learning_paths.updateMany({
              where: { id: pathId },
              data: { status: 'failed' },
            });
          } catch (error) {
            logger.error('[path-coordinator] 阻断路径时标记 failed 失败', {
              pathId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        throw new ClarificationRequiredError([{
          field: 'milestone.rationale',
          severity: 'blocking',
          reason: `里程碑 rationale 未通过审计：${audit.reasons.join('；')}`,
        }]);
      }
    }

    logger.info('[path-coordinator] generate complete', {
      agentId: this.id,
      source: input.source || 'api',
      mode: input.mode || 'generate',
      userId: input.userId,
      existingPathId: input.existingPathId,
      pathId: result?.path?.id || result?.id || input.existingPathId
    });

    return result;
  }

  async generateFromGoal(input: GoalPathRequest) {
    return this.generate(await this.normalizeGoalRequest(input));
  }

  /**
   * 整条重建专用：goal 画像回灌版 runGoalAsync。
   * 重建若只带 description，规划器仅看得到污染单行（surfaceGoal=原文拼接），
   * 丢失 goal 会话全部结构化画像（阅读线/预算/提案/出范围）——实测产出纯认知
   * 脚手架、零学科内容（半年英语/社交路径两案）。本方法在 goal 归一化之后
   * 合入 replan 配置（forceReplace 放行 replace-path 已完成任务保护）。
   */
  runRebuildFromGoalAsync(
    input: GoalPathRequest & {
      replan?: PathGenerationInput['userProfile']['replan'];
    },
    hooks?: {
      onSuccess?: () => Promise<void> | void;
      onError?: (error: unknown) => Promise<void> | void;
    }
  ): void {
    if (!backgroundTaskTracker.isAccepting()) {
      const error = new BackgroundTaskRejectedError('learning.path.goal-generation');
      void Promise.resolve(hooks?.onError?.(error)).catch(hookError => {
        logger.error('[path-coordinator] rebuild rejection hook failed', {
          userId: input.userId,
          existingPathId: input.existingPathId,
          error: hookError instanceof Error ? hookError.message : String(hookError)
        });
      });
      return;
    }
    runBackgroundTask('learning.path.goal-generation', async () => {
      try {
        const normalizedInput = await this.normalizeGoalRequest(input);
        if (input.replan) {
          normalizedInput.userProfile.replan = { ...(normalizedInput.userProfile.replan || {}), ...input.replan };
        }
        await this.generate(normalizedInput);
        await hooks?.onSuccess?.();
      } catch (error) {
        logger.error('[path-coordinator] rebuild from goal failed', {
          agentId: this.id,
          userId: input.userId,
          existingPathId: input.existingPathId,
          error: error instanceof Error ? error.message : String(error)
        });
        try {
          await hooks?.onError?.(error);
        } catch (hookError) {
          logger.error('[path-coordinator] rebuild error hook failed', {
            agentId: this.id,
            userId: input.userId,
            existingPathId: input.existingPathId,
            error: hookError instanceof Error ? hookError.message : String(hookError)
          });
        }
        throw error;
      }
    }, { userId: input.userId, existingPathId: input.existingPathId });
  }

  runAsync(
    input: PathGenerationInput,
    hooks?: {
      onSuccess?: () => Promise<void> | void;
      onError?: (error: unknown) => Promise<void> | void;
    }
  ): void {
    if (!backgroundTaskTracker.isAccepting()) {
      const error = new BackgroundTaskRejectedError('learning.path.async-generation');
      void Promise.resolve(hooks?.onError?.(error)).catch(hookError => {
        logger.error('[path-coordinator] async rejection hook failed', {
          userId: input.userId,
          existingPathId: input.existingPathId,
          error: hookError instanceof Error ? hookError.message : String(hookError)
        });
      });
      return;
    }
    runBackgroundTask('learning.path.async-generation', async () => {
      try {
        await this.generate(input);
        logger.info('[path-coordinator] async complete', {
          agentId: this.id,
          userId: input.userId,
          existingPathId: input.existingPathId
        });
        await hooks?.onSuccess?.();
      } catch (error) {
        logger.error('[path-coordinator] async failed', {
          agentId: this.id,
          userId: input.userId,
          existingPathId: input.existingPathId,
          error: error instanceof Error ? error.message : String(error)
        });
        try {
          await hooks?.onError?.(error);
        } catch (hookError) {
          logger.error('[path-coordinator] async error hook failed', {
            agentId: this.id,
            userId: input.userId,
            existingPathId: input.existingPathId,
            error: hookError instanceof Error ? hookError.message : String(hookError)
          });
        }
        throw error;
      }
    }, { userId: input.userId, existingPathId: input.existingPathId });
  }

  /**
   * 瞬态重试的围栏解除（修复批 35-①，u19 reeval29 快败实证）：首次瞬态失败已把
   * path_generation_runs 行写成 failed 终态（errorCode/errorMessage/finishedAt 落库），
   * 直接重跑 attempt() 会在 normalize 的 getActiveGenerationRun 处被自家围栏拦死
   * （GENERATION_RUN_FENCED：要求 status='processing' + learning_paths.activeGenerationRunId
   * 指回本 run）——批 11-① 的延迟重试对该失败族结构性失效（重试从未真正执行过）。
   * 重试前把行复位为 processing（清错误字段、恢复 active 指针）。单飞语义不变：
   * 首次尝试的后台任务已结束，复位者就是唯一在飞的重试。
   */
  private async resetFencedGenerationRun(input: { existingPathId?: string | null; generationRunId?: string | null; userId?: string }): Promise<void> {
    const pathId = input.existingPathId;
    const runId = input.generationRunId;
    if (!pathId || !runId) return;
    try {
      await prisma.$transaction([
        prisma.learning_paths.updateMany({
          where: { id: pathId, activeGenerationRunId: null },
          data: { activeGenerationRunId: runId },
        }),
        prisma.path_generation_runs.updateMany({
          where: { id: runId, learningPathId: pathId, status: { not: 'processing' } },
          data: { status: 'processing', finishedAt: null, errorCode: null, errorMessage: null, heartbeatAt: new Date() },
        }),
      ]);
    } catch (error) {
      logger.warn('[path-coordinator] 围栏复位失败（重试按原链路继续）', {
        userId: input.userId,
        existingPathId: pathId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  runGoalAsync(
    input: GoalPathRequest,
    hooks?: {
      onSuccess?: () => Promise<void> | void;
      onError?: (error: unknown) => Promise<void> | void;
    }
  ): void {
    if (!backgroundTaskTracker.isAccepting()) {
      const error = new BackgroundTaskRejectedError('learning.path.goal-generation');
      void Promise.resolve(hooks?.onError?.(error)).catch(hookError => {
        logger.error('[path-coordinator] goal rejection hook failed', {
          userId: input.userId,
          existingPathId: input.existingPathId,
          error: hookError instanceof Error ? hookError.message : String(hookError)
        });
      });
      return;
    }
    runBackgroundTask('learning.path.goal-generation', async () => {
      const attempt = async (): Promise<void> => {
        const normalizedInput = await this.normalizeGoalRequest(input);
        await this.generate(normalizedInput);
      };
      try {
        try {
          await attempt();
        } catch (firstError) {
          // 瞬态兜底重试（修复批 11-①）：executor 已把 410 归瞬态触发 composer 重试，这里
          // 覆盖 composer 重试耗尽/未生效的情况——失败点在 skill 调用、路径记录仍在
          // generating（未写终态），延迟一次重试是安全的；非瞬态失败不重试直接走原错误链。
          if (!isProviderTransientPathError(firstError)) throw firstError;
          logger.warn('[path-coordinator] 路径生成遇上游瞬态失败，延迟后重试一次', {
            agentId: this.id,
            userId: input.userId,
            existingPathId: input.existingPathId,
            delayMs: PATH_GENERATION_TRANSIENT_RETRY_DELAY_MS,
            firstError: firstError instanceof Error ? firstError.message : String(firstError),
          });
          await new Promise((resolve) => setTimeout(resolve, PATH_GENERATION_TRANSIENT_RETRY_DELAY_MS));
          await this.resetFencedGenerationRun(input);
          await attempt();
        }
        await hooks?.onSuccess?.();
      } catch (error) {
        logger.error('[path-coordinator] normalize goal request failed', {
          agentId: this.id,
          userId: input.userId,
          existingPathId: input.existingPathId,
          error: error instanceof Error ? error.message : String(error)
        });
        try {
          await hooks?.onError?.(error);
        } catch (hookError) {
          logger.error('[path-coordinator] goal error hook failed', {
            agentId: this.id,
            userId: input.userId,
            existingPathId: input.existingPathId,
            error: hookError instanceof Error ? hookError.message : String(hookError)
          });
        }
        throw error;
      }
    }, { userId: input.userId, existingPathId: input.existingPathId });
  }
}

export const pathCoordinator = new PathCoordinator();
export default pathCoordinator;


/** V1 形状的校内锚（与 visibleSummary 同口径，避免重复 import 命名冲突） */
function normalizeSchoolAnchorForV1(raw: any): { textbook: string | null; examScope: string | null; schoolPace: string | null } | null {
  return normalizeSchoolAnchorShape(raw);
}
