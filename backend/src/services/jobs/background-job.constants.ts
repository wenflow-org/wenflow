/**
 * 后台队列 jobType 常量与泳道划分（Phase 2.4 收尾）。
 *
 * 主泳道跑「短、确定、可串行」的任务（路径阶段设计 / 材料采集 / 教学补充），
 * 这些任务直接决定用户可见的进度；课后跟进（LLM 级、10–60s）放在独立泳道，
 * 避免一次课后诊断把路径生成任务队头阻塞几十秒。
 *
 * 常量独立成文件是为了让 worker（泳道装配）与 handlers 共享 jobType 而不产生循环依赖。
 */

/** 课后跟进泳道：LLM/重投影类，允许长耗时，单列一个 worker 串行消费。 */
export const BACKGROUND_JOB_FOLLOWUP_TYPES = [
  'retention-probe.schedule',
  'virtual-lab.story-chapter',
  'learner-snapshot.task-completed',
  'dashboard-guidance.refresh',
  'profile-state-review.refresh',
  'profile-concept-consolidate.observe',
  'lesson-prep.next-lesson',
  'virtual-lab.admin-generate-story',
  'path.final-alignment-review',
  'teaching.transfer-evidence-retry',
] as const;

export type BackgroundJobFollowupType = (typeof BACKGROUND_JOB_FOLLOWUP_TYPES)[number];

export const RETENTION_PROBE_SCHEDULE_JOB_TYPE: BackgroundJobFollowupType = 'retention-probe.schedule';
export const STORY_CHAPTER_JOB_TYPE: BackgroundJobFollowupType = 'virtual-lab.story-chapter';
export const LEARNER_SNAPSHOT_TASK_COMPLETED_JOB_TYPE: BackgroundJobFollowupType =
  'learner-snapshot.task-completed';
export const DASHBOARD_GUIDANCE_REFRESH_JOB_TYPE: BackgroundJobFollowupType = 'dashboard-guidance.refresh';
export const PROFILE_STATE_REVIEW_REFRESH_JOB_TYPE: BackgroundJobFollowupType =
  'profile-state-review.refresh';
export const PROFILE_CONCEPT_CONSOLIDATE_JOB_TYPE: BackgroundJobFollowupType =
  'profile-concept-consolidate.observe';
export const LESSON_PREP_NEXT_LESSON_JOB_TYPE: BackgroundJobFollowupType = 'lesson-prep.next-lesson';
export const ADMIN_GENERATE_STORY_JOB_TYPE: BackgroundJobFollowupType =
  'virtual-lab.admin-generate-story';
export const PATH_FINAL_ALIGNMENT_REVIEW_JOB_TYPE: BackgroundJobFollowupType =
  'path.final-alignment-review';
export const TRANSFER_EVIDENCE_RETRY_JOB_TYPE: BackgroundJobFollowupType =
  'teaching.transfer-evidence-retry';

/** 学习路径主泳道（路径生成/恢复/重排）：与阶段设计同一条串行链。 */
export const LEARNING_PATH_CORE_RECOVERY_JOB_TYPE = 'learning.path.core-recovery';
export const LEARNING_PATH_DOWNSTREAM_REPLAN_JOB_TYPE = 'learning.path.downstream-replan';