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
import type { PathGenerationInput, PrerequisiteCheckResult, GoalFinalPayload, NormalizedPathInputV1, GoalPathRequest, LearnPathRequest } from './path.coordinator.types';
export * from './path.coordinator.types';
import {
  isMaterialCollectionEnabled,
  isSemanticMaterialPackEnabled,
  resolveMaterialCollectionTimeoutMs,
  MATERIAL_COLLECTION_MAX_NEEDS,
  MATERIAL_COLLECT_ASYNC_BUDGET_MS,
  ASYNC_COLLECT_MARKER,
  withTimeout,
  admitCollectedWebPackImpl,
  widenCollectedWebPackImpl,
  resolveMaterialPacksImpl,
  dispatchAsyncMaterialCollectionImpl,
  patchPathsWithAsyncMaterialsImpl,
  buildNormalizedGoalInputImpl,
} from './path.coordinator.materials';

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
        suspectedPrerequisites: arr('understanding.suspected_prerequisites', visibleSummary?.suspectedPrerequisites),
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
    records?: MaterialRecord[],
    limit?: number
  ): Promise<MaterialPackResult[]> {
    const id = typeof userId === 'string' ? userId.trim() : '';
    if (!id && (!records || records.length === 0)) return [];
    try {
      // 专题包资料记录挂在 `topic-<packId>` 归属目录：按记录自身 userId 读正文，
      // 学习者自己的记录仍是本人 userId，行为不变。
      const options = {
        ...(records ? { records } : {}),
        ...(typeof limit === 'number' && limit > 0 ? { limit } : {}),
        ownerKeyOf: (record: MaterialRecord) => record.userId,
      };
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
  private admitCollectedWebPack(result: MaterialPackResult): MaterialPackResult { return admitCollectedWebPackImpl.call(this, result); }
  private async widenCollectedWebPack(userId: string, result: MaterialPackResult): Promise<MaterialPackResult> { return widenCollectedWebPackImpl.call(this, userId, result); }
  private async resolveMaterialPacks(userId: unknown, needsMaterial: unknown, mode: 'sync' | 'async' = 'sync'): Promise<MaterialPackResult[] | null> { return resolveMaterialPacksImpl.call(this, userId, needsMaterial, mode); }
  private dispatchAsyncMaterialCollection(params: any) { return dispatchAsyncMaterialCollectionImpl.call(this, params); }
  private async patchPathsWithAsyncMaterials(userId: string, patches: AsyncMaterialPatch[]): Promise<void> { return patchPathsWithAsyncMaterialsImpl.call(this, userId, patches); }
  private async buildNormalizedGoalInput(input: GoalPathRequest, config: PathAgentInputConfig, collectionMode: 'sync' | 'async' = 'sync'): Promise<PathGenerationInput> { return buildNormalizedGoalInputImpl.call(this, input, config, collectionMode); }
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

