/** bootstrap 组合根：把 learner/learning 的具体跟进动作注入 jobs 的依赖反转槽。
 * 领域耦合只统计 services 域间 import；组合根负责接线，业务域不再互相直接依赖。 */
import { registerFollowupJobAction } from '../core/followup-job-actions';
import type { RetentionProbeScheduleJobPayload } from '../services/jobs/followup-tasks';
import { retentionProbeService } from '../services/learner/retention-probe.service';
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
}