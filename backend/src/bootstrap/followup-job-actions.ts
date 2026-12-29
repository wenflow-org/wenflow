/** bootstrap 组合根：把 learner/learning 的具体跟进动作注入 jobs 的依赖反转槽。
 * 领域耦合只统计 services 域间 import；组合根负责接线，业务域不再互相直接依赖。 */
import { registerFollowupJobAction } from '../core/followup-job-actions';
import type {
  DashboardGuidanceRefreshJobPayload,
  LearnerSnapshotTaskCompletedJobPayload,
  ProfileConceptConsolidateJobPayload,
  ProfileStateReviewRefreshJobPayload,
  RetentionProbeScheduleJobPayload,
  StoryChapterJobPayload,
} from '../services/jobs/followup-tasks';
import { retentionProbeService } from '../services/learner/retention-probe.service';
import { learnerSnapshotRefreshService } from '../services/learner/LearnerSnapshotRefreshService';
import { dashboardGuidanceSnapshotService } from '../services/learner/DashboardGuidanceSnapshotService';
import { learnerStateReviewService } from '../services/learner/LearnerStateReviewService';
import { conceptConsolidatorService } from '../services/learner/ConceptConsolidatorService';
import { runFinalAlignmentReviewForPath } from '../services/learning/generation/final-alignment-review';
import { logger } from '../utils/logger';

export function installFollowupJobActions(): void {
  registerFollowupJobAction('retentionProbeSchedule', async (payload) => {
    const p = payload as RetentionProbeScheduleJobPayload;
    try {
      await retentionProbeService.scheduleForSession({ ...p, lessonAt: new Date(p.lessonAt) });
    } catch (error) {
      logger.warn('[background-jobs] 保持探针排期失败（fail-open）', {
        sessionId: p.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
  registerFollowupJobAction('pathFinalAlignmentReview', async (payload) => {
    const p = payload as { pathId: string };
    await runFinalAlignmentReviewForPath(p.pathId);
  });
  // 2026-12-21：课后跟进其余 4 个 learner 动作也走依赖反转（jobs -> learner 5 → 0）。
  // fail-open 的 try/catch + warn 仍在 learner-followup.jobs 的 handler 里，这里只做调用转发。
  registerFollowupJobAction('learnerSnapshotRefresh', async (payload) => {
    const p = payload as LearnerSnapshotTaskCompletedJobPayload;
    await learnerSnapshotRefreshService.refresh({
      userId: p.userId,
      pathId: p.pathId,
      taskId: p.taskId,
      milestoneId: p.milestoneId,
      scope: p.scope,
    });
  });
  registerFollowupJobAction('dashboardGuidanceRefresh', async (payload) => {
    const p = payload as DashboardGuidanceRefreshJobPayload;
    await dashboardGuidanceSnapshotService.refresh(p.userId, p.trigger);
  });
  registerFollowupJobAction('profileStateReviewRefresh', async (payload) => {
    const p = payload as ProfileStateReviewRefreshJobPayload;
    await learnerStateReviewService.refresh(p.userId, p.pathId ?? null);
  });
  registerFollowupJobAction('profileConceptConsolidate', async (payload) => {
    const p = payload as ProfileConceptConsolidateJobPayload;
    await conceptConsolidatorService.consolidate(p.userId, { mode: 'observe' });
  });
  // 多故事续章：实现仍属 virtual-lab 域，用动态 import 保持 ENABLE_VIRTUAL_LAB=false 时
  // 启动阶段不提前加载 VL 服务（handler 端已有开关检查，这里只做动作转发）。
  registerFollowupJobAction('storyChapter', async (payload) => {
    const p = payload as StoryChapterJobPayload;
    const { onTeachingSessionCompleted } = await import(
      '../modules/virtual-lab/services/story-chapter.service'
    );
    await onTeachingSessionCompleted({
      userId: p.userId,
      learningPathId: p.learningPathId,
      wrapupReliable: p.wrapupReliable,
    });
  });
}
