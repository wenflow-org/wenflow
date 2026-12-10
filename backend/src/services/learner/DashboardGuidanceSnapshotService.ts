import prisma from '../../config/database';
import { executeSkillWithResult } from '../../skills';
import { adaptiveGuidanceCopyDefinition, type AdaptiveGuidanceCopyOutput } from '../../skills/profile-adaptive-copy';
import { learnerSnapshotRefreshService } from './LearnerSnapshotRefreshService';
import { learnerStateSummaryService, type LearnerStateSummaryOutput } from './LearnerStateSummaryService';
import { learningDecisionFeedService, type LearningDecisionCard } from './LearningDecisionFeedService';
import { assembleLearningState } from './assemble-learning-state';
import { learnerProjectionService } from './LearnerProjectionService';
import { learnerStateReviewService, type LearnerStateReviewPayload } from './LearnerStateReviewService';
import stateTrackingService from '../learning/learning-state.service';
import { logger } from '../../utils/logger';
import { recordDegradation, degradationCause } from '../../skills/degradation-telemetry';
import { buildNonVirtualUserWhere } from '../../utils/test-account';
import { runBackgroundTask } from '../background-task-tracker.service';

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

  refreshInBackground(userId: string, trigger: DashboardGuidanceTrigger): void {
    runBackgroundTask(
      'dashboard-guidance.refresh',
      () => this.refresh(userId, trigger),
      { userId, trigger }
    );
  }

  private async performRefresh(
    userId: string,
    trigger: DashboardGuidanceTrigger
  ): Promise<DashboardGuidanceSnapshotPayload | null> {
    try {
      // 共享聚合（去冗余）：四表查询/统计/learningState 构造统一走 assembleLearningState
      const assembled = await assembleLearningState(userId, { snapshotScope: 'path' });
      if (!assembled) return null;

      const { primaryPath, paths, sessions, learnerSnapshot, learningState, sessionWrapup, advisory, warnings } = assembled;
      if (!primaryPath) {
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
      });

      // 呈现层投影：裁剪与文案无关的大字段（path 整行 / knowledgeMemory 明细），避免上下文膨胀
      const guidanceProjection = learnerProjectionService.toGuidanceProjection(learnerSnapshot, primaryPath);

      // v4 §5.2：统一经 executeSkillWithResult 入口（遥测/用户级开关/归一化），
      // 需读取 quality/debug/output，故用返回完整结果的版本（executeSkill 会拆包只留 output）。
      const result = await executeSkillWithResult(adaptiveGuidanceCopyDefinition, {
        view: 'dashboard',
        learnerSnapshot: guidanceProjection.learnerSnapshot,
        learningState,
        path: guidanceProjection.path,
        // 收束摘要同样走投影：剔除 runtimeEnvelope 等运行时元数据（实测占 wrapup 的 5.6KB/12.8KB）
        sessionWrapup: learnerProjectionService.toGuidanceWrapup(sessionWrapup),
        advisory,
        userId,
      });

      const generatedAt = new Date().toISOString();
      const payload: DashboardGuidanceSnapshotPayload = {
        schemaVersion: 'dashboard-guidance-v1',
        view: 'dashboard',
        generatedAt,
        trigger,
        pathId: primaryPath.id,
        source: result.quality
          ? (result.quality === 'model' || result.quality === 'cache' ? 'model' : 'fallback')
          : result.cached ? 'fallback' : 'model',
        copy: result.output,
        summary,
        decisions,
        debug: {
          skillId: result.debug?.skillId || 'profile-adaptive-copy',
          model: result.debug?.model || null,
          systemPromptVersion: result.debug?.systemPromptVersion || null,
          durationMs: result.debug?.durationMs || result.duration || 0,
          cached: result.cached === true,
          generatedAt,
        },
        freshness: learnerSnapshot.freshness?.basedOn,
      };

      // 诊断层闭环：附带最近一次状态评审（读取失败不影响快照）
      payload.review = await loadLatestReview(userId, primaryPath.id);

      await prisma.users.update({
        where: { id: userId },
        data: {
          dashboardGuidanceSnapshot: JSON.stringify(payload),
        },
      });

      return payload;
    } catch (error: any) {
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
        error: error?.message || String(error),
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
