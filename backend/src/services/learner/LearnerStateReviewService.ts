/**
 * LearnerStateReviewService（状态评审诊断层 · Slice 2a）
 *
 * 定位：把「学习者状态」聚合成一份可回写、可复用的**评审产物**（profile-state-review-v1），
 * 供 dashboard / learning-state / 教学侧消费；落 `learner_projections`（scope=review），按需读取。
 *
 * 当前实现（2a）：洞察来自既有**规则**组件（LearnerStateSummary + LearningDecisionFeed），
 *   不新增 LLM 调用；输入侧统一走 `toReviewProjection`（诊断层投影）。
 * 下一阶段（2b）：接入 `profile-state-review` LLM skill，把 `insights` 升级为可证伪诊断，
 *   并把 `source` 从 'rules' 升为 'model'（见 doc/architecture/LEARNER_STATE_AND_EVALUATION.md）。
 */
import { createHash } from 'crypto';
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { resolveEvidenceV2Assignment } from '../../core/evidence-v2';
import { enqueueProfileStateReviewRefreshJob } from '../jobs/followup-tasks';
import { assembleLearningState } from './assemble-learning-state';
import { learnerProjectionService, type ReviewProjection } from './LearnerProjectionService';
import { learnerKnowledgeMemoryService } from './LearnerKnowledgeMemoryService';
import { learnerStateSummaryService, type LearnerStateSummaryOutput } from './LearnerStateSummaryService';
import { learningDecisionFeedService, type LearningDecisionCard } from './LearningDecisionFeedService';
import { executeSkillWithResult, auxSkillDefinitionMap } from '../../skills';
import { conceptBeliefService, resolveBktParamsForDifficulty } from './concept-belief.service';
import {
  applyActiveTransferEvidenceToBeliefs,
  buildTransferEvidenceDigestEntries,
  hasUnavailableTransferEvidenceJobs,
  type TransferEvidenceDigestEntry,
} from './transfer-evidence-bkt';
import { conceptLoadService } from '../memory/concept-load.service';
import { normalizeConceptKey } from '../memory/memory-trace.service';
import { insightCalibrationService, type InsightRecord, type InsightReliability } from './insight-calibration.service';
import {
  adjudicateConceptTruth,
  parseAnchorCodeClaims,
  type ConceptTruthAdjudication,
  type ConceptTruthClaimInput,
} from './concept-truth-fusion';
import { recordDegradation, degradationCause } from '../../skills/degradation-telemetry';
import type { LearnerSnapshot } from '../../agents/profile-learner-model-agent/types';
import { isJobAbortedOrError, throwIfJobAborted } from '../../core/job-abort';

export const REVIEW_PROJECTION_SCOPE = 'review';

/** 读取代码裁决锚题证据的窗口（按 occurredAt 倒序取最近 N 条，控查询规模）。 */
export const CODE_CLAIM_LOOKBACK = 200;

export interface LearnerStateReviewDiagnosisInsight {
  type: string;
  claim: string;
  evidenceRefs: string[];
  confidence: number | null;
  action: string;
}

export interface LearnerStateReviewDiagnosis {
  insights: LearnerStateReviewDiagnosisInsight[];
  conceptAssessments: Array<{
    conceptKey: string;
    observed: 'mastered' | 'not';
    masteryBand: 'low' | 'medium' | 'high';
    rationale: string;
    evidenceRefs: string[];
  }>;
  falsifiableClaims: Array<{ claim: string; checkOn: string; expect: string }>;
  narrative: string;
}

export interface LearnerStateReviewPayload {
  schemaVersion: 'profile-state-review-v1';
  reviewVersion: 1;
  generatedAt: string;
  pathId: string | null;
  /** 'rules' = 规则派生（2a）；'model' = LLM 诊断（2b） */
  source: 'rules' | 'model';
  projection: ReviewProjection;
  summary: LearnerStateSummaryOutput;
  insights: LearningDecisionCard[];
  /** LLM 诊断产物（2b）；失败或未产出时为 null */
  diagnosis: LearnerStateReviewDiagnosis | null;
  /** BKT 概念信念（3a）：conceptKey → pKnowL（0-1）；无观测时为 null */
  beliefs?: Record<string, number> | null;
  /** 诊断可信度（3b）：历史断言命中率；样本 <5 时 hitRate 为 null */
  calibration?: InsightReliability | null;
  /**
   * 可证伪断言命中率（2026-11-21 核销台账）：只统计 diagnosis.falsifiableClaims 的
   * LLM 显式断言（insightType='falsifiable_claim'，按 expect 方向结算），
   * 与 calibration（混合了规则派生卡点的洞察命中率）分开读；样本 <5 时 hitRate 为 null。
   */
  claimCalibration?: InsightReliability | null;
  /**
   * Q7 多源真值裁决留痕：每个诊断概念的来源拆解（谁赢了 / 分歧度 / 元认知校准 / 缺源标注）。
   * 落进本评审投影（`learner_projections` scope=review），可审计、可回溯；无诊断时为 null。
   */
  truthDiscovery?: ConceptTruthAdjudication[] | null;
  /** A/B 标识：v2 试点走 evidence-digest、BKT 不由 review LLM 写入；缺省 legacy。 */
  evidenceMode?: 'v2';
  /**
   * 结构化证据摘要（C4）：只含 status=active 的 transfer:evidence 行（recordClass 若已知则必须为 evidence），
   * 保留 evidenceId/kcId/conceptId/taskId/sessionId/level/independence/correct/wrongConcept/quote/truthCardVersion。
   * 仅落在评审投影里供审计/下游只读；review LLM 的 recentEvidence 仍按既有 {id,signal,concepts,at} 形状。
   */
  evidenceDigest?: TransferEvidenceDigestEntry[];
  /** 是否存在尚未成功取证的 transfer-evidence job（pending/failed）→ 语义层为空（评测未完成），不是「没学会」。 */
  evidenceUnavailable?: boolean;
  /**
   * 技能输入指纹（应用层去重缓存，与 DashboardGuidanceSnapshotService 同口径）：
   * 课末多事件背靠背触发但评审输入未变化时，直接复用已有 model 诊断、跳过重复 LLM 调用。
   */
  inputFingerprint?: string;
}

export function reviewProjectionKey(userId: string, pathId?: string | null): string {
  return `profile-state-review-v1:${userId}:${pathId || 'global'}`;
}

interface CompletedPathSource {
  id: string;
  title?: string | null;
  name?: string | null;
  milestones?: Array<{
    id?: string;
    title?: string | null;
    stageNumber?: number;
    subtasks?: Array<{ id?: string; title?: string | null }>;
  }>;
}

interface CompletedPathLearningState {
  tasks?: { total?: number; completed?: number } | null;
}

/** 完成态 review 的 currentPath 投影：进度取学习态 8/8，位置取最后一个里程碑/任务。 */
function buildCompletedPathContext(primaryPath: CompletedPathSource, learningState: CompletedPathLearningState | null): {
  learningPathId: string;
  pathTitle: string;
  progress: { totalTasks: number; completedTasks: number };
  currentPosition: { milestoneId?: string; stageNumber?: number; milestoneTitle?: string; taskId?: string; taskTitle?: string };
  prerequisiteGaps: [];
} {
  const milestones = primaryPath?.milestones || [];
  const lastMilestone = milestones[milestones.length - 1] || null;
  const tasks = lastMilestone?.subtasks || [];
  const lastTask = tasks[tasks.length - 1] || null;
  return {
    learningPathId: primaryPath.id,
    pathTitle: primaryPath.title ?? primaryPath.name ?? '已完成路径',
    progress: {
      totalTasks: learningState?.tasks?.total ?? 0,
      completedTasks: learningState?.tasks?.completed ?? 0,
    },
    currentPosition: {
      milestoneId: lastMilestone?.id,
      stageNumber: lastMilestone?.stageNumber,
      milestoneTitle: lastMilestone?.title,
      taskId: lastTask?.id,
      taskTitle: lastTask?.title,
    },
    prerequisiteGaps: [],
  };
}

class LearnerStateReviewService {
  private inflight = new Map<string, Promise<LearnerStateReviewPayload | null>>();

  async getLatest(userId: string, pathId?: string | null): Promise<LearnerStateReviewPayload | null> {
    const row = await prisma.learner_projections.findUnique({
      where: { projectionKey: reviewProjectionKey(userId, pathId) },
      select: { payload: true },
    });
    return parseJsonSafe<LearnerStateReviewPayload>(row?.payload);
  }

  /**
   * 教学侧可用的「活跃诊断洞察」（设计 §4：注入 top-N active insights）。
   *
   * 「活跃」的判定用了现有数据，不新增状态位：
   * - 取最近一次状态评审的 LLM 诊断洞察；
   * - **已被证伪的不再回注**（该 claim 在 insight-calibration 里 outcome=miss）——闭环就该这样：
   *   预测被现实打脸的部分不许继续影响教学；
   * - 按 confidence 降序取前 N 条；只出 type/claim/action（剥离 evidenceRefs / confidence 等内部字段，
   *   教学侧不需要也不该看到证据 id）。
   *
   * 永远不抛错、不调 LLM（读投影），失败返回空数组 —— 教学照常进行，不得因洞察缺失改变默认行为。
   */
  async getActiveInsights(
    userId: string,
    pathId?: string | null,
    options: { limit?: number } = {},
  ): Promise<Array<{ type: string; claim: string; action: string }>> {
    const limit = Math.max(0, options.limit ?? 3);
    if (limit === 0) return [];
    try {
      const [payload, records] = await Promise.all([
        this.getLatest(userId, pathId),
        // catch 分支的空数组要带类型：字面量 [] 会推成 never[]，联合之后 filter 的回调参数就成了 never
        insightCalibrationService.getRecords(userId, pathId).catch((): InsightRecord[] => []),
      ]);
      const rawInsights = payload?.diagnosis?.insights ?? [];
      if (rawInsights.length === 0) return [];

      const refuted = new Set(
        records.filter((record) => record.outcome === 'miss').map((record) => String(record.claim || '').trim().toLowerCase()),
      );
      return rawInsights
        .map((insight) => ({
          type: String(insight.type || 'strategy_fit'),
          claim: String(insight.claim || '').trim(),
          action: String(insight.action || '').trim(),
          confidence: typeof insight.confidence === 'number' ? insight.confidence : null,
        }))
        .filter((insight) => insight.claim && !refuted.has(insight.claim.toLowerCase()))
        .sort((a, b) => (b.confidence ?? -1) - (a.confidence ?? -1))
        .slice(0, limit)
        .map(({ type, claim, action }) => ({ type, claim, action }));
    } catch (error) {
      logger.warn('[profile-state-review] 读取活跃洞察失败，教学侧按无洞察处理', {
        userId,
        pathId,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * 刷新某条路径的状态评审。`pathId` = 本次评审**针对**的路径（调用点传刚上完课的那条）。
   *
   * 该路径确属本用户且 active 时，任务进度、快照锚点、最近会话、诊断/信念/校准所用的键、
   * 落库键全部按它；否则维持默认选法（assembleLearningState 的 pickPrimaryPath）。
   * 评审内容与落库键因此永远是同一条路径——教学侧按当前课的 pathId 读
   * （TeachingContextBuilder → getActiveInsights），两边才对得上。
   *
   * 2026-12-06 前两个调用点都不传 pathId，评审一律落在「最近更新且有可做任务的 active 路径」上：
   * 多路径用户在另一条路径上课时，这节课的诊断落到了别的路径的键下，课堂读不到；
   * 代码裁决锚题证据（learner_evidence 按 pathId 存）也读的是别的路径的。
   * 不传 pathId = 只刷新默认主路径的评审（与旧行为一致）。
   */
  async refresh(userId: string, pathId?: string | null): Promise<LearnerStateReviewPayload | null> {
    const key = reviewProjectionKey(userId, pathId);
    const pending = this.inflight.get(key);
    if (pending) return pending;

    const task = this.perform(userId, pathId)
      .catch((error) => {
        // D4-05：租约丢失/调用方取消不是评审失败，不吞成 null。
        if (isJobAbortedOrError(error)) throw error;
        logger.warn('[profile-state-review] refresh failed', { userId, pathId, error: error instanceof Error ? error.message : String(error) });
        return null;
      })
      .finally(() => {
        if (this.inflight.get(key) === task) this.inflight.delete(key);
      });

    this.inflight.set(key, task);
    return task;
  }

  refreshInBackground(userId: string, pathId?: string | null): void {
    // 迁移前是进程内 runBackgroundTask：重启即丢。入队失败 fail-open（下次课堂/任务完成会再刷）。
    void enqueueProfileStateReviewRefreshJob(userId, pathId).catch((error) => {
      logger.warn('[profile-state-review] 后台刷新入队失败（fail-open）', {
        userId,
        pathId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private async perform(userId: string, pathId?: string | null): Promise<LearnerStateReviewPayload | null> {
    // D4-05：后台任务租约丢失后尽早中止，不再调用 LLM 或写评审投影。
    throwIfJobAborted();
    // 不再把 pathId 当「快照锚点」单独传（assembleLearningState 的 #205 语义）：非 active 的 pathId
    // 会把锚点打回 global，而评审其余部分仍按默认主路径——一份评审两套口径。指定主路径后
    // 锚点自然跟随（active 才生效），下方全部读写也就都落在 primaryPath 这一条路径上。
    // 2026-12-18：刚走完的路径在结算后 status='completed'，不再属于 active；不开启 allowCompletedPrimaryPath
    // 时这里会静默退回别的 active 路径（已完成路径的 review 永远停在 7/8，还容易带上别的路径的 carryover）。
    // 只允许明确指定的本用户 completed 路径作 summary/review 口径；快照锚点仍不锚 completed（#205）。
    const assembled = await assembleLearningState(userId, {
      snapshotScope: 'path',
      primaryPathId: pathId ?? null,
      allowCompletedPrimaryPath: true,
    });
    if (!assembled || !assembled.primaryPath) return null;

    const { paths, sessions, primaryPath, learnerSnapshot, learningState, warnings } = assembled;

    // 完成态 review：assemble 允许 completed 路径做 summary 口径，但快照按 #205 不锚 completed，
    // snapshot.currentPath 可能还是别的 active 路径（或空）。这里只在 review 用的快照副本里把
    // currentPath 指向这条刚走完的路径，让 summary.path=100%、LLM 诊断看到的是这节课；
    // 不改快照持久层、不产生 continue-learning（summary 侧已抑制）。
    let snapshotForReview = learnerSnapshot;
    if (primaryPath.status === 'completed') {
      // 用 KnowledgeMemory 按这条 completed 路径重建完整 currentPath（含 recentEvidence、
      // conceptStates），否则只有空 currentPath：review 没有本路径证据，LLM 会拿旧路径去编。
      const completedMemory = await learnerKnowledgeMemoryService
        .build({ userId, learningPathId: primaryPath.id })
        .catch(() => null);
      const completedCurrentPath = completedMemory?.currentPath
        ?? buildCompletedPathContext(primaryPath, learningState);
      snapshotForReview = {
        ...learnerSnapshot,
        knowledgeMemory: {
          ...learnerSnapshot.knowledgeMemory,
          currentPath: completedCurrentPath,
        },
      } as typeof learnerSnapshot;
    }

    const summary = learnerStateSummaryService.build({
      learnerSnapshot: snapshotForReview,
      learningState,
      path: primaryPath,
      warningCount: warnings.length,
    });
    const insights = learningDecisionFeedService.build({ paths, sessions, learnerSnapshot, summary, primaryPathId: primaryPath.id });
    const projection = learnerProjectionService.toReviewProjection(snapshotForReview);

    // A/B 隔离（evidence-v2）：review 只拿 evidence 行 digest，不再用 recentEvidence signal 投票；
    // BKT 也不在这里由 LLM 的 conceptAssessments 推进。
    const evidenceV2 = resolveEvidenceV2Assignment({ userId, pathId: primaryPath.id }).enabled;
    const evidenceV2Data = evidenceV2 ? await buildEvidenceV2Digest(userId, primaryPath.id) : null;
    const reviewRecentEvidence = evidenceV2Data ? evidenceV2Data.recentEvidence : buildRecentEvidence(snapshotForReview);
    // 完成态 review 不注入 priorInsights：旧实现可能给这条路径写过别的路径的评审，继续回注只会把错诊断带下去。
    const priorInsights = primaryPath.status === 'completed'
      ? []
      : await learnerStateReviewService.getActiveInsights(userId, primaryPath.id, { limit: 5 }).catch(() => []);
    const inputFingerprint = createHash('sha256')
      .update(JSON.stringify({
        learnerDigest: projection.learnerDigest,
        knowledgeDigest: projection.knowledgeDigest,
        recentEvidence: reviewRecentEvidence,
        priorInsights,
      }))
      .digest('hex')
      .slice(0, 24);
    const existingReview = await this.getLatest(userId, primaryPath.id).catch(() => null);
    const canReuseDiagnosis = existingReview?.source === 'model'
      && Boolean(existingReview.inputFingerprint)
      && existingReview.inputFingerprint === inputFingerprint
      && Boolean(existingReview.diagnosis);
    throwIfJobAborted();
    const { source, diagnosis } = canReuseDiagnosis && existingReview
      ? { source: 'model' as const, diagnosis: existingReview.diagnosis }
      : await runModelDiagnosis(snapshotForReview, projection, userId, primaryPath.id, reviewRecentEvidence, priorInsights);

    // 3a：用诊断观测做 BKT 时序更新（零训练），并把信念摘要附入评审载荷。
    // Q7 接线：观测不再直接采用 LLM 的 mastered/not，而是把 LLM 推断与**代码裁决锚题**等
    // 多源主张交给 truth-discovery 融合——代码裁决优先，LLM/自评不静默覆盖（来源拆解留痕）。
    let beliefs: Record<string, number> | null = null;
    let truthDiscovery: ConceptTruthAdjudication[] | null = null;
    if (!evidenceV2 && diagnosis?.conceptAssessments?.length) {
      const conceptKeys = diagnosis.conceptAssessments.map((item) => item.conceptKey);
      // 难度档位来自 concept-load 的 LLM 判定（**只读缓存**，不在此处调 LLM）；
      // 缺档位即走 medium，行为与旧版一致。
      const [profiles, codeClaims] = await Promise.all([
        conceptLoadService.resolveCachedProfiles(userId, conceptKeys).catch(() => new Map()),
        loadCodeJudgedConceptClaims(userId, primaryPath.id, conceptKeys),
      ]);
      const adjudications = diagnosis.conceptAssessments.map((item) => adjudicateConceptTruth({
        conceptKey: item.conceptKey,
        llm: [{ value: item.observed === 'mastered' ? 1 : 0 }],
        code: codeClaims.claims.get(normalizeConceptKey(item.conceptKey)) ?? [],
        sourceStatus: codeClaims.readFailed ? { code_judged: 'read_failed' } : undefined,
      }));
      truthDiscovery = adjudications;

      const observations = adjudications
        .map((adjudication, index) => ({ adjudication, item: diagnosis.conceptAssessments[index] }))
        .filter(({ adjudication }) => adjudication.hasEvidence)
        .map(({ adjudication, item }) => {
          const profile = profiles.get(normalizeConceptKey(item.conceptKey));
          const { params, tier } = resolveBktParamsForDifficulty(profile?.difficultyBand ?? null);
          return { conceptKey: item.conceptKey, observed: adjudication.observed, params, tier };
        });
      if (canReuseDiagnosis) {
        // 同输入指纹复用诊断：LLM conceptAssessments 未变，不能再把同一批观测灌进 BKT。
        // 这些旧式观测没有 evidenceId，applyObservations 无法去重 → 每次重试/刷新都会把
        // pKnowL 推向极端。复用诊断时直接读取既有信念展示即可。
        const existingBeliefs = await conceptBeliefService.getBeliefs(userId, primaryPath.id).catch(() => null);
        if (existingBeliefs) {
          const entries = Object.entries(existingBeliefs.beliefs) as Array<[string, { pKnowL: number }]>;
          beliefs = Object.fromEntries(entries.map(([key, value]) => [key, value.pKnowL]));
        }
      } else {
        throwIfJobAborted();
        const updated = await conceptBeliefService.applyObservations(userId, primaryPath.id, observations);
        if (updated) {
          beliefs = Object.fromEntries(Object.entries(updated.beliefs).map(([key, value]) => [key, value.pKnowL]));
        }
      }
    }

    if (evidenceV2) {
      // P2：只有 verified/active/independent/correct/conf≥.70 的 transfer:evidence 才驱动 BKT；
      // 每个 evidenceId 只应用一次（appliedEvidenceIds 账本，重复 review 不追加观测）。
      // 不因 review LLM 的 conceptAssessments 再写观察；reducer 失败 fail-open，不阻断 review。
      try {
        throwIfJobAborted();
        await applyActiveTransferEvidenceToBeliefs(userId, primaryPath.id);
      } catch (error) {
        if (isJobAbortedOrError(error)) throw error;
        logger.warn('[learner-state-review] transfer evidence → BKT reducer failed (fail-open)', {
          userId, pathId: primaryPath.id, error: error instanceof Error ? error.message : String(error),
        });
      }
      // 再读现有信念显示（上一轮 LEGACY 或刚才 reducer 的更新）。
      const existingBeliefs = await conceptBeliefService.getBeliefs(userId, primaryPath.id).catch(() => null);
      if (existingBeliefs) {
        const entries = Object.entries(existingBeliefs.beliefs) as Array<[string, { pKnowL: number }]>;
        beliefs = Object.fromEntries(entries.map(([key, value]) => [key, value.pKnowL]));
      }
    }

    // 证据评测可用性：有 pending/failed 的 transfer-evidence job → evidenceUnavailable（不伪造 0 证据语义）；
    // 读失败 fail-open（保持缺省，不阻断 review）。
    let evidenceUnavailable: boolean | undefined;
    if (evidenceV2) {
      try {
        const jobFindMany = (prisma.learner_projections as { findMany?: unknown }).findMany;
        const jobRows = typeof jobFindMany === 'function'
          ? await prisma.learner_projections.findMany({
            where: { userId, pathId: primaryPath.id, scope: 'transfer-evidence-job' },
            select: { payload: true },
          })
          : [];
        // 单测把 transfer-evidence-bkt 整体 mock 成仅 applyActiveTransferEvidenceToBeliefs 时保持缺省。
        evidenceUnavailable = typeof hasUnavailableTransferEvidenceJobs === 'function'
          ? hasUnavailableTransferEvidenceJobs(jobRows.map((jobRow) => jobRow?.payload))
          : false;
      } catch (error) {
        logger.warn('[learner-state-review] transfer-evidence job availability read failed (fail-open)', {
          userId, pathId: primaryPath.id, error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const generatedAt = new Date().toISOString();

    // 3b：先结算历史待核对断言，再把本次诊断断言入账，最后取可信度
    const recentEvidenceDigest = reviewRecentEvidence;
    const opportunityAt = learnerSnapshot?.freshness?.basedOn?.latestTaskCompletionAt
      || learnerSnapshot?.freshness?.basedOn?.latestTeachingSessionAt
      || null;
    throwIfJobAborted();
    await insightCalibrationService.resolvePending(userId, primaryPath.id, {
      opportunityAt,
      // checkOn 分时（2026-12-07）：next_task 只认任务完成、next_lesson 只认课堂收束；
      // 快照 freshness 是这两个机会点的确定性来源。next_review 仍走通用 opportunityAt
      //（review 专属时钟尚未接入，避免把「下一节课」冒充「下一次复习」）。
      opportunities: {
        task: learnerSnapshot?.freshness?.basedOn?.latestTaskCompletionAt ?? null,
        lesson: learnerSnapshot?.freshness?.basedOn?.latestTeachingSessionAt ?? null,
      },
      struggling: learnerSnapshot?.knowledgeMemory?.globalSignals?.strugglingConcepts ?? [],
      fragile: learnerSnapshot?.knowledgeMemory?.globalSignals?.fragileConcepts ?? [],
    });
    if (diagnosis?.insights?.length) {
      throwIfJobAborted();
      await insightCalibrationService.recordInsights(
        userId,
        primaryPath.id,
        diagnosis.insights.map((item) => ({
          claim: item.claim,
          insightType: item.type,
          conceptKeys: conceptsForEvidenceRefs(item.evidenceRefs, recentEvidenceDigest),
          predictedAt: generatedAt,
        })),
      );
    }
    // 2026-11-21 可证伪断言入账（此前全仓零消费——checkOn/expect 从未被读取）：与洞察同一
    // insight-records 账本，insightType='falsifiable_claim'；结算在下一次评审刷新的
    // resolvePending 里按 expect 方向判定，命中率单独成列（不混进洞察命中率）。
    if (diagnosis?.falsifiableClaims?.length) {
      throwIfJobAborted();
      await insightCalibrationService.recordInsights(
        userId,
        primaryPath.id,
        diagnosis.falsifiableClaims.map((item) => ({
          claim: item.claim,
          insightType: 'falsifiable_claim',
          conceptKeys: conceptsForClaimText(item.claim, learnerSnapshot),
          predictedAt: generatedAt,
          checkOn: item.checkOn,
          expect: item.expect,
        })),
      );
    }
    const calibration = await insightCalibrationService.getReliability(userId, primaryPath.id, {
      // 重排归因与可证伪断言各自单独成列：都不混进状态评审的洞察命中率
      // （falsifiable_claim 此前漏排除，导致「洞察命中率」实际混入了 claims，
      //   与下方 claimCalibration「单独成列」的口径自相矛盾）
      excludeInsightTypes: ['replan_attribution', 'falsifiable_claim'],
    });
    // 可证伪断言的命中率单独成列（2026-11-21 核销台账）：回答「这个画像大脑是在精准预判
    // 还是事后诸葛亮」——洞察命中率混合了规则派生卡点，claims 只统计 LLM 的显式可证伪断言
    const claimCalibration = await insightCalibrationService.getReliability(userId, primaryPath.id, {
      onlyInsightTypes: ['falsifiable_claim'],
    });

    const payload: LearnerStateReviewPayload = {
      schemaVersion: 'profile-state-review-v1',
      reviewVersion: 1,
      generatedAt,
      pathId: primaryPath.id,
      source,
      projection,
      summary,
      insights,
      diagnosis,
      beliefs,
      calibration,
      claimCalibration,
      truthDiscovery,
      ...(evidenceV2 ? { evidenceMode: 'v2' as const } : {}),
      ...(evidenceV2Data ? { evidenceDigest: evidenceV2Data.digest } : {}),
      ...(evidenceUnavailable !== undefined ? { evidenceUnavailable } : {}),
      inputFingerprint,
    };

    throwIfJobAborted();
    await prisma.learner_projections.upsert({
      where: { projectionKey: reviewProjectionKey(userId, primaryPath.id) },
      create: {
        id: `lsr_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        projectionKey: reviewProjectionKey(userId, primaryPath.id),
        userId,
        scope: REVIEW_PROJECTION_SCOPE,
        pathId: primaryPath.id,
        version: 1,
        payload: JSON.stringify(payload),
        generatedAt: new Date(generatedAt),
      },
      update: {
        version: { increment: 1 },
        payload: JSON.stringify(payload),
        generatedAt: new Date(generatedAt),
      },
    });

    return payload;
  }
}

function parseJsonSafe<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** `profile-state-review` skill 归一化后的产出（与 LearnerStateReviewDiagnosis 同形）。 */
type StateReviewModelOutput = Partial<LearnerStateReviewDiagnosis>;

/** 调 LLM 诊断 skill；失败/空产出时回退规则洞察（source='rules'）。 */
async function runModelDiagnosis(
  learnerSnapshot: LearnerSnapshot,
  projection: ReviewProjection,
  userId: string,
  pathId: string,
  recentEvidenceForReview: Array<{ id: string; signal: string; concepts: string[]; at: string }>,
  priorInsights: Array<{ type: string; claim: string; action: string }> = [],
): Promise<{ source: 'rules' | 'model'; diagnosis: LearnerStateReviewDiagnosis | null }> {
  try {
    const result = await executeSkillWithResult(auxSkillDefinitionMap['profile-state-review'], {
      learnerDigest: projection.learnerDigest,
      knowledgeDigest: projection.knowledgeDigest,
      recentEvidence: recentEvidenceForReview,
      // 上一轮评审的洞察回注（此前硬编码 []）：让模型能"接着上次说"，而不是每轮都从零开始（审计 §3.19 P0④）
      priorInsights,
    });
    const output = (result as { output?: StateReviewModelOutput | null } | null)?.output;
    // 2026-11-21 修复：此前只输出 falsifiableClaims（无 insights/assessments/narrative）时整份
    // diagnosis 被丢弃——断言是评审的核心产物之一，不应因其它字段为空而蒸发。
    if (output && (output.insights?.length || output.conceptAssessments?.length || output.narrative || output.falsifiableClaims?.length)) {
      return {
        source: 'model',
        diagnosis: {
          insights: output.insights ?? [],
          conceptAssessments: output.conceptAssessments ?? [],
          falsifiableClaims: output.falsifiableClaims ?? [],
          narrative: output.narrative ?? '',
        },
      };
    }
  } catch (error) {
    if (isJobAbortedOrError(error)) throw error;
    logger.warn('[profile-state-review] LLM 诊断失败，回退规则洞察', {
      userId,
      pathId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return { source: 'rules', diagnosis: null };
}

/**
 * Q7：读取**代码裁决**的概念级锚题证据（`learner_evidence: anchor:result`），按概念归一化分组。
 *
 * - 读取失败不静默：记结构化降级遥测，并把 `code_judged` 标 `read_failed`，融合留痕区分
 *   「读不到」与「无证据」，绝不把读取失败当作"LLM 说了算"。
 * - 与写入侧一致：锚题证据仅在 `judgedBy='code'` 路径写入（见 AITeachingCoordinator），
 *   故此处按 `code_judged` 来源参与融合。
 */
async function loadCodeJudgedConceptClaims(
  userId: string,
  pathId: string,
  conceptKeys: string[],
): Promise<{ claims: Map<string, ConceptTruthClaimInput[]>; readFailed: boolean }> {
  const wanted = new Set(conceptKeys.map((key) => normalizeConceptKey(key)).filter(Boolean));
  if (wanted.size === 0) return { claims: new Map(), readFailed: false };
  try {
    const rows = await prisma.learner_evidence.findMany({
      where: { userId, pathId, evidenceType: 'anchor:result' },
      orderBy: { occurredAt: 'desc' },
      take: CODE_CLAIM_LOOKBACK,
      select: { payload: true, confidence: true },
    });
    const all = parseAnchorCodeClaims(rows, normalizeConceptKey);
    const claims = new Map<string, ConceptTruthClaimInput[]>();
    for (const [key, list] of all) if (wanted.has(key)) claims.set(key, list);
    return { claims, readFailed: false };
  } catch (error) {
    recordDegradation({
      source: 'learner/profile-state-review',
      faultCategory: 'DB_READ_FAILED',
      severity: 'P3_NOTICE',
      impactedDimensions: ['concept.truth.code_judged'],
      mitigationApplied: 'llm-only-fusion',
      rootCauseMessage: degradationCause(error),
    });
    return { claims: new Map(), readFailed: true };
  }
}

/** 从证据引用反查概念（供 3b 校准把断言关联到概念）。 */
function conceptsForEvidenceRefs(
  refs: string[],
  recentEvidence: Array<{ id: string; concepts: string[] }>,
): string[] {
  const byId = new Map(recentEvidence.map((entry) => [entry.id, entry.concepts]));
  const out = new Set<string>();
  for (const ref of refs || []) {
    for (const concept of byId.get(ref) || []) {
      if (concept) out.add(concept);
    }
  }
  return Array.from(out);
}

/**
 * claim 文本 → 概念键（2026-11-21 可证伪断言专用）：断言没有 evidenceRefs，
 * 用「概念标签/键与 claim 文本互相包含」从台账与本路径概念态里认领，取 ≤3 个。
 * 认领不到 → conceptKeys 为空 → 结算时按 unknown 处理（不计入命中率），与洞察口径一致。
 */
function conceptsForClaimText(claim: string, snapshot: LearnerSnapshot): string[] {
  const text = normalizeConceptKey(claim);
  if (!text) return [];
  const knowledgeMemory = snapshot.knowledgeMemory;
  const ledger = Array.isArray(knowledgeMemory?.globalBackground?.conceptLedger)
    ? knowledgeMemory.globalBackground.conceptLedger
    : [];
  const pathStates = Array.isArray(knowledgeMemory?.currentPath?.conceptStates)
    ? knowledgeMemory.currentPath.conceptStates
    : [];
  const candidates = new Set<string>();
  for (const item of [...pathStates, ...ledger]) {
    const identity = (typeof item?.conceptKey === 'string' && item.conceptKey.trim()) || (typeof item?.label === 'string' && item.label.trim()) || '';
    const normIdentity = normalizeConceptKey(identity);
    if (!normIdentity || normIdentity.length < 2) continue;
    if (text.includes(normIdentity) || normIdentity.includes(text)) candidates.add(identity);
  }
  return Array.from(candidates).slice(0, 3);
}

type ReviewEvidenceItem = { id: string; signal: string; concepts: string[]; at: string };

/** v2：review 只读 learner_evidence 的 transfer 行；不再从任务/摘要 signal 生成投票清单。 */
async function buildEvidenceV2Digest(
  userId: string,
  pathId: string,
): Promise<{ recentEvidence: ReviewEvidenceItem[]; digest: TransferEvidenceDigestEntry[] }> {
  const rows = await prisma.learner_evidence.findMany({
    where: { userId, pathId, evidenceType: 'transfer:evidence' },
    orderBy: { occurredAt: 'desc' },
    take: 10,
    select: { id: true, payload: true, occurredAt: true, taskId: true, sessionId: true, recordClass: true },
  });
  const recentEvidence: ReviewEvidenceItem[] = [];
  for (const row of rows) {
    const payload = parseJsonSafe<Record<string, unknown>>(row.payload) || {};
    // P2 transfer:evidence 的 status 是资格门：只有 active 行进入 review digest；
    // needs_review / disputed / superseded 只留审计，不投票（draft truthCard 的 pilot 行也在其中）。
    if (payload.status !== 'active') continue;
    // C4：recordClass 已知时必须为 evidence（旧行/迁移前/单测缺省按兼容口径视为 evidence）。
    const recordClass = (row as { recordClass?: unknown }).recordClass;
    if (typeof recordClass === 'string' && recordClass && recordClass !== 'evidence') continue;
    const name = typeof payload.kcName === 'string' && payload.kcName.trim()
      ? payload.kcName.trim()
      : (typeof payload.kcId === 'string' ? payload.kcId : '');
    const level = typeof payload.level === 'string' ? payload.level : 'unknown';
    const independence = typeof payload.independence === 'string' ? payload.independence : 'unknown';
    const at = row.occurredAt ? new Date(row.occurredAt).toISOString() : '';
    recentEvidence.push({ id: row.id, signal: `${level}/${independence}`, concepts: name ? [name] : [], at });
  }
  // 结构化 digest 由 BKT 模块的纯函数构建（只取 active；recordClass 已知时必须 evidence）；
  // 单测把 transfer-evidence-bkt 整体 mock 成仅 applyActiveTransferEvidenceToBeliefs 时降级为空数组。
  const digest: TransferEvidenceDigestEntry[] = typeof buildTransferEvidenceDigestEntries === 'function'
    ? buildTransferEvidenceDigestEntries(rows)
    : [];
  return { recentEvidence, digest };
}

/** 从快照取最近证据，赋予稳定引用 id（诊断输出的 evidenceRefs 引用它）。 */
function buildRecentEvidence(snapshot: LearnerSnapshot): Array<{ id: string; signal: string; concepts: string[]; at: string }> {
  const currentPath = snapshot.knowledgeMemory?.currentPath;
  const rows = Array.isArray(currentPath?.recentEvidence) ? currentPath.recentEvidence : [];
  return rows.slice(0, 10).map((entry, index: number) => ({
    id: entry?.taskId || (entry?.sessionId ? `${entry.sessionId}#${index}` : `ev_${index}`),
    signal: entry?.signal || 'incomplete',
    concepts: Array.isArray(entry?.conceptKeys) ? entry.conceptKeys : [],
    at: entry?.happenedAt || '',
  }));
}

export const learnerStateReviewService = new LearnerStateReviewService();
export default learnerStateReviewService;
