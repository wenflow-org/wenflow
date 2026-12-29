import { createHash } from 'crypto';
import prisma from '../../config/database';
import { executeSkillWithResult } from '../../skills';
import { adaptiveGuidanceCopyDefinition, type AdaptiveGuidanceCopyOutput } from '../../skills/profile-adaptive-copy';
import { learnerStateSummaryService, type LearnerStateSummaryOutput } from './LearnerStateSummaryService';
import { learningDecisionFeedService, type LearningDecisionCard } from './LearningDecisionFeedService';
import { assembleLearningState } from './assemble-learning-state';
import { learnerProjectionService } from './LearnerProjectionService';
import { learnerStateReviewService, type LearnerStateReviewPayload } from './LearnerStateReviewService';
import { logger } from '../../utils/logger';
import { recordDegradation, degradationCause } from '../../skills/degradation-telemetry';
import { buildNonVirtualUserWhere } from '../../utils/test-account';
import { enqueueDashboardGuidanceRefreshJob, type DashboardGuidanceRefreshJobOptions } from '../jobs/followup-tasks';
import { isJobAbortedOrError, throwIfJobAborted } from '../../core/job-abort';

export type DashboardGuidanceTrigger =
  | 'path-created'
  | 'task-completed'
  | 'lesson-wrapup'
  | 'path-replanned'
  | 'path-deleted'
  | 'manual';

export interface DashboardGuidanceSnapshotPayload {
  schemaVersion: 'dashboard-guidance-v1';
  view: 'dashboard';
  generatedAt: string;
  trigger: DashboardGuidanceTrigger;
  pathId: string | null;
  source: 'model' | 'fallback';
  copy: AdaptiveGuidanceCopyOutput;
  summary: LearnerStateSummaryOutput;
  /** 待处理调控（2026-09-27）：path-adjust 卡带 pathId/标题，dashboard 据此出「去处理」提醒位 */
  decisions?: LearningDecisionCard[];
  /** 状态评审诊断（诊断层闭环）；无则 null */
  review?: LearnerStateReviewPayload | null;
  debug?: {
    skillId: string;
    model: string | null;
    systemPromptVersion: number | null;
    durationMs: number;
    cached: boolean;
    generatedAt: string;
  } | null;
  freshness?: {
    latestGoalConversationAt?: string;
    latestMetricAt?: string;
    latestTeachingSessionAt?: string;
    latestTaskCompletionAt?: string;
    latestPathUpdateAt?: string;
  };
  /**
   * 技能输入指纹（2026-12-13 应用层缓存去重）：用于识别课末 lesson-wrapup + task-completed 等
   * 紧邻触发但状态完全相同的刷新，直接复用已有 model 文案、跳过重复 LLM 调用。
   */
  inputFingerprint?: string;
}

function parseJsonSafe<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

class DashboardGuidanceSnapshotService {
  private refreshQueues = new Map<string, Promise<DashboardGuidanceSnapshotPayload | null>>();

  async get(userId: string): Promise<DashboardGuidanceSnapshotPayload | null> {
    const user = await prisma.users.findUnique({
      where: { id: userId },
      select: { dashboardGuidanceSnapshot: true },
    });
    return parseJsonSafe<DashboardGuidanceSnapshotPayload>(user?.dashboardGuidanceSnapshot);
  }

  async clear(userId: string): Promise<void> {
    await prisma.users.update({
      where: { id: userId },
      data: { dashboardGuidanceSnapshot: null },
    });
  }

  /**
   * 给「还没生成过引导快照的活跃用户」补跑一次刷新（管理端回填任务）。
   *
   * #186：虚拟学习者（VL）此前同样命中本查询 → 对每个 VL 用户跑一次 refresh →
   * executeSkillWithResult 触发真实 LLM 调用（凭空烧钱），且 VL 数据混进真实用户口径。
   * 口径与非虚拟统计同源（utils/test-account.buildNonVirtualUserWhere）：VL 归自己的域。
   */
  async backfillMissingForActiveUsers(limit = 100): Promise<{ total: number; refreshed: number }> {
    const where = await buildNonVirtualUserWhere({
      deletedAt: null,
      dashboardGuidanceSnapshot: null,
      learning_paths: {
        some: { status: 'active' },
      },
    });
    const users = await prisma.users.findMany({
      where,
      select: { id: true },
      take: Math.max(1, Math.min(500, limit)),
      orderBy: { updatedAt: 'desc' },
    });

    let refreshed = 0;
    for (const user of users) {
      const result = await this.refresh(user.id, 'manual');
      if (result) refreshed += 1;
    }

    return {
      total: users.length,
      refreshed,
    };
  }

  async refresh(userId: string, trigger: DashboardGuidanceTrigger): Promise<DashboardGuidanceSnapshotPayload | null> {
    const queued = this.refreshQueues.get(userId) || Promise.resolve(null);
    const next = queued
      .catch(() => null)
      .then(() => this.performRefresh(userId, trigger));

    this.refreshQueues.set(userId, next);

    void next.then(() => {
      if (this.refreshQueues.get(userId) === next) {
        this.refreshQueues.delete(userId);
      }
    }, () => {
      if (this.refreshQueues.get(userId) === next) {
        this.refreshQueues.delete(userId);
      }
    });

    return next;
  }

  refreshInBackground(
    userId: string,
    trigger: DashboardGuidanceTrigger,
    options: DashboardGuidanceRefreshJobOptions = {},
  ): void {
    // 迁移前是进程内 runBackgroundTask：重启即丢。入队失败 fail-open（下个触发点会再刷）。
    void enqueueDashboardGuidanceRefreshJob(userId, trigger, options).catch((error) => {
      logger.warn('[dashboard-guidance] 后台刷新入队失败（fail-open）', {
        userId,
        trigger,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private async performRefresh(
    userId: string,
    trigger: DashboardGuidanceTrigger
  ): Promise<DashboardGuidanceSnapshotPayload | null> {
    try {
      // D4-05：后台任务租约丢失后尽早中止，不再调用 LLM 或写快照。
      throwIfJobAborted();
      // 共享聚合（去冗余）：四表查询/统计/learningState 构造统一走 assembleLearningState
      const assembled = await assembleLearningState(userId, { snapshotScope: 'path' });
      if (!assembled) return null;

      const { primaryPath, paths, sessions, learnerSnapshot, learningState, sessionWrapup, advisory, warnings } = assembled;
      if (!primaryPath) {
        throwIfJobAborted();
        await this.clear(userId);
        return null;
      }

      const summary = learnerStateSummaryService.build({
        learnerSnapshot,
        learningState,
        path: primaryPath,
        warningCount: warnings.length,
      });

      // 待处理调控（2026-09-27）：与 learning-state 同源同消账规则，dashboard 出「去处理」提醒
      const decisions = learningDecisionFeedService.build({
        paths,
        sessions,
        learnerSnapshot,
        summary,
        primaryPathId: primaryPath.id,
      });

      // 呈现层投影：裁剪与文案无关的大字段（path 整行 / knowledgeMemory 明细），避免上下文膨胀
      const guidanceProjection = learnerProjectionService.toGuidanceProjection(learnerSnapshot, primaryPath);
      const projectedWrapup = learnerProjectionService.toGuidanceWrapup(sessionWrapup);
      const skillInput = {
        view: 'dashboard' as const,
        learnerSnapshot: guidanceProjection.learnerSnapshot,
        learningState,
        path: guidanceProjection.path,
        // 收束摘要同样走投影：剔除 runtimeEnvelope 等运行时元数据（实测占 wrapup 的 5.6KB/12.8KB）
        sessionWrapup: projectedWrapup,
        advisory,
      };
      const inputFingerprint = createHash('sha256')
        .update(JSON.stringify(skillInput))
        .digest('hex')
        .slice(0, 24);

      // 2026-12-13 应用层去重缓存：非手动触发（如 lesson-wrapup 与 task-completed 背靠背触发）
      // 且投影后技能输入指纹与现有 model 快照逐字节一致时，直接复用已有文案、跳过重复 LLM 调用。
      const existingSnapshot = trigger !== 'manual' ? await this.get(userId) : null;
      const canReuseCopy = existingSnapshot?.source === 'model'
        && Boolean(existingSnapshot.inputFingerprint)
        && existingSnapshot.inputFingerprint === inputFingerprint
        && Boolean(existingSnapshot.copy);

      const generatedAt = new Date().toISOString();
      let copy: AdaptiveGuidanceCopyOutput;
      let source: 'model' | 'fallback';
      let debug: DashboardGuidanceSnapshotPayload['debug'];

      if (canReuseCopy && existingSnapshot) {
        copy = existingSnapshot.copy;
        source = 'model';
        debug = {
          skillId: existingSnapshot.debug?.skillId || 'profile-adaptive-copy',
          model: existingSnapshot.debug?.model || null,
          systemPromptVersion: existingSnapshot.debug?.systemPromptVersion || null,
          durationMs: 0,
          cached: true,
          generatedAt,
        };
      } else {
        // v4 §5.2：统一经 executeSkillWithResult 入口（遥测/用户级开关/归一化），
        // 需读取 quality/debug/output，故用返回完整结果的版本（executeSkill 会拆包只留 output）。
        throwIfJobAborted();
        const result = await executeSkillWithResult(adaptiveGuidanceCopyDefinition, {
          ...skillInput,
          userId,
        });
        copy = result.output as AdaptiveGuidanceCopyOutput;
        source = result.quality
          ? (result.quality === 'model' || result.quality === 'cache' ? 'model' : 'fallback')
          : result.cached ? 'fallback' : 'model';
        debug = {
          skillId: result.debug?.skillId || 'profile-adaptive-copy',
          model: result.debug?.model || null,
          systemPromptVersion: result.debug?.systemPromptVersion || null,
          durationMs: result.debug?.durationMs || result.duration || 0,
          cached: result.cached === true,
          generatedAt,
        };
      }

      const payload: DashboardGuidanceSnapshotPayload = {
        schemaVersion: 'dashboard-guidance-v1',
        view: 'dashboard',
        generatedAt,
        trigger,
        pathId: primaryPath.id,
        source,
        copy,
        summary,
        decisions,
        debug,
        freshness: learnerSnapshot.freshness?.basedOn,
        inputFingerprint,
      };

      // 诊断层闭环：附带最近一次状态评审（读取失败不影响快照）
      payload.review = await loadLatestReview(userId, primaryPath.id);

      throwIfJobAborted();
      await prisma.users.update({
        where: { id: userId },
        data: {
          dashboardGuidanceSnapshot: JSON.stringify(payload),
        },
      });

      return payload;
    } catch (error) {
      // D4-05：租约丢失/调用方取消不是降级故障，不吞掉，交给 handler/worker 记录中止。
      if (isJobAbortedOrError(error)) throw error;
      // 写快照失败不是「没有引导」：进降级遥测，避免下一次读快照把旧值当成新结论
      recordDegradation({
        source: 'learner/dashboard-guidance-snapshot',
        faultCategory: 'DB_WRITE_FAILED',
        severity: 'P3_NOTICE',
        impactedDimensions: ['dashboard.guidance'],
        mitigationApplied: 'skip-dashboard-guidance-snapshot',
        rootCauseMessage: degradationCause(error),
      });
      logger.warn('[dashboard-guidance-snapshot] refresh failed', {
        userId,
        trigger,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}

async function loadLatestReview(userId: string, pathId: string): Promise<LearnerStateReviewPayload | null> {
  try {
    return await learnerStateReviewService.getLatest(userId, pathId);
  } catch {
    return null;
  }
}

export const dashboardGuidanceSnapshotService = new DashboardGuidanceSnapshotService();
export default dashboardGuidanceSnapshotService;
