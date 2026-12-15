import { logger } from '../utils/logger';
import prisma from '../config/database';
import {
  BackgroundTaskRejectedError,
  backgroundTaskTracker,
  runBackgroundTask
} from '../services/jobs/background-task-tracker.service';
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
} from '../services/agents/agent-config.service';
import type { GoalPathTimeBudgetCadence, GoalPathVisibleSummary } from '../services/learning/goal-path-visible-summary';
import { normalizeSchoolAnchorShape, normalizeSkillNature, normalizePlatformJudgment } from '../services/learning/goal-path-visible-summary';
import { normalizeDeadlineDate } from '../services/learning/deadline-date';
import { isDeadlineExplicitlyUnspecified, deriveRelativeDeadline, parseAbsoluteDeadline } from '../services/learning/deadline-text';
import { resolveCapacity, clampSessionLength } from '../services/learning/capacity-authority';
import type { MaterialNeed, MaterialPackResult } from '../skills/path-material-collect/types';
import type { GeneratePathData } from '../services/learning/learning.types';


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
  userProfile?: GeneratePathData['userProfile'];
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
export interface PrerequisiteCheckResult {
  probeId?: string;
  targetConcept?: string;
  userAnswer?: string;
  isCorrect?: boolean;
}

export interface GoalFinalPayload {
  sourceConversationId?: string;
  existingPathId?: string;
  rawGoal: string;
  visibleSummary?: GoalPathVisibleSummary | null;
  conversationHistory?: Array<{ role: string; content: string }>;
  finalUserVisible?: string | null;
  /** 配置式值流转（P1 试点）：routings 表 goal-agent 交付行抽取的 goal→path 字段 */
  goalHandoffFields?: Record<string, unknown>;
  /** 用户侧补充说明（path 页面"补充说明重新生成"） */
  adjustments?: string | null;
  /** 前置知识探测结果（goal 层 prerequisiteCheckResults 透传，供 prerequisiteTree.knownConcepts 校准） */
  prerequisiteCheckResults?: PrerequisiteCheckResult[] | null;
  /** 澄清契约（2026-11-20 Phase 2）：goal→path 的第一性输入 */
  clarification?: ClarificationContract | null;
}

export interface NormalizedPathInputV1 {
  version: '1.0';
  learnerProfile: {
    surfaceGoal: string | null;
    /** 进入态（2026-11-17）：exploratory=起步路径，下游按起步段设计；缺失/focused=现有行为。 */
    entryState?: 'focused' | 'exploratory' | null;
    /** 内容分型（intent_type）：供下游按考试/兴趣/掌握型分流。 */
    intentType?: string | null;
    /** 疑似前置风险（未验证假设，≤2 条）；只影响例子顺序/首课入口，不得单凭它加站。 */
    suspectedPrerequisites?: string[];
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
  /** 没有任何已确认提案的槽位时为 null（见 path.coordinator.ts 的归一逻辑） */
  confirmedProposal: {
    learningDirection: string | null;
    firstDeliverable: string | null;
    keyStages: string[];
    outOfScope: string[];
    scopeSize: string | null;
  } | null;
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
  /**
   * 开放专题包归属（2026-12-07）：由 path.coordinator.materials 在合入资料后写入。
   * 出现即表示本次路径按专题档位生成（12 份资料 + 边界声明）；缺省=普通路径，行为不变。
   */
  topicPackId?: string;
  /** 专题边界声明快照（形状同 GoalPathRequest.topicScope）：path-planning 按 `exclude` 守硬边界。 */
  topicScope?: GoalPathRequest['topicScope'];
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
  structuredData?: Record<string, unknown> | null;
  /** 前置知识探测结果（goal 层 prerequisiteCheckResults 透传） */
  prerequisiteCheckResults?: PrerequisiteCheckResult[] | null;
  /** goal→path 配置式值流转字段（routings 表 goal-agent 交付行抽取，装配时优先于 visibleSummary） */
  goalHandoffFields?: Record<string, unknown> | null;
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
  /**
   * 开放专题包归属（2026-12-07）：会话从专题入口发起时携带包 id。
   * 出现即表示本次路径按专题档位生成（12 份资料 + 边界声明）；缺省=普通路径，行为不变。
   */
  topicPackId?: string;
  /**
   * 专题边界声明快照：`{ id, slug, title, audience, include[], exclude[] }`。
   * `exclude` 是路径生成的硬底线（不得进入里程碑/任务）；`audience` 供对齐起点。
   */
  topicScope?: {
    id: string;
    slug: string;
    title: string;
    audience: string | null;
    include: string[];
    exclude: string[];
  };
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
  evidence?: Record<string, unknown>;
}

