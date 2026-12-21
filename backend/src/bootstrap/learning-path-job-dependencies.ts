/** bootstrap 组合根：把 learning/learner 的路径生成与状态评审实现注入 jobs 的依赖反转槽。
 * 领域耦合棘轮只统计 services 域间 import；组合根负责接线，业务域（services/jobs）不再直接依赖 learning/learner。
 * 与 followup-job-actions.ts 分开：learning-path.jobs 的测试只需安装这一组依赖，不必拉起课后跟进动作。 */
import { registerJobDependency } from '../core/followup-job-actions';
import { enrichLearningPathWithAnderson } from '../services/learning/generation/stage-enrichment';
import { buildPreviousStageOutcome } from '../services/learning/generation/progressive-design';
import {
  createAndClaimGenerationRun,
  resetGenerationRunFenceForRetry,
  updatePathGenerationStatus,
} from '../services/learning/generation/run-lifecycle';
import { learnerStateReviewService } from '../services/learner/LearnerStateReviewService';

export function installLearningPathJobDependencies(): void {
  registerJobDependency('learningPath.enrich', enrichLearningPathWithAnderson);
  registerJobDependency('learningPath.buildPreviousStageOutcome', buildPreviousStageOutcome);
  registerJobDependency('learningPath.resetGenerationRunFenceForRetry', resetGenerationRunFenceForRetry);
  registerJobDependency('learningPath.createAndClaimGenerationRun', createAndClaimGenerationRun);
  registerJobDependency('learningPath.updatePathGenerationStatus', updatePathGenerationStatus);
  registerJobDependency('learnerStateReview.refreshInBackground', (userId, pathId) => {
    learnerStateReviewService.refreshInBackground(String(userId), pathId == null ? null : String(pathId));
  });
}
