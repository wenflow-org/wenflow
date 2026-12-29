/**
 * ai-teaching 课后跟进 enqueue 端口（依赖反转槽）。
 *
 * 背景：teaching-session-end 收束成功后需要入队三类课后跟进任务（保持探针排期 / n+1 备课 /
 * 故事续章）。此前它直接静态 import services/jobs/followup-tasks，形成 ai-teaching -> jobs 的
 * 额外耦合边。现由组合根（bootstrap/schedulers.ts 的 startMaintenanceSchedulers）在启动时注入
 * jobs 的实现；教学域只依赖本端口，不再 import jobs。
 *
 * 未安装时（单测/脚本绕过 bootstrap 直接调用 endSession）由调用方安全跳过并 warn，不阻断收束；
 * 生产启动路径必须安装。
 */
import type { LessonReport } from '../services/ai-teaching/lesson-contract';

/** 保持探针排期入队入参（与 jobs/followup-tasks.enqueueRetentionProbeScheduleJob 对齐）。 */
export interface TeachingFollowupRetentionProbeEnqueueInput {
  userId: string;
  sessionId: string;
  pathId?: string | null;
  taskId?: string | null;
  subject?: string;
  topic?: string;
  taskTitle?: string;
  lessonReport?: LessonReport | null;
  knowledgeState?: Array<{ name?: unknown; status?: unknown; progress?: unknown }> | null;
  lessonAt: Date;
}

/** n+1 备课资料腿入队入参（与 enqueueLessonPrepNextLessonJob 对齐）。 */
export interface TeachingFollowupLessonPrepEnqueueInput {
  userId: string;
  pathId?: string;
  completedTaskId?: string;
  sessionId?: string;
}

/** 多故事续章入队入参（与 enqueueStoryChapterJob 对齐）。 */
export interface TeachingFollowupStoryChapterEnqueueInput {
  userId: string;
  learningPathId: string | null;
  wrapupReliable: boolean;
  sessionId: string;
}

export interface TeachingFollowupEnqueuePort {
  enqueueRetentionProbeScheduleJob(input: TeachingFollowupRetentionProbeEnqueueInput): Promise<unknown>;
  enqueueLessonPrepNextLessonJob(input: TeachingFollowupLessonPrepEnqueueInput): Promise<unknown>;
  enqueueStoryChapterJob(input: TeachingFollowupStoryChapterEnqueueInput): Promise<unknown>;
}

let installedPort: TeachingFollowupEnqueuePort | null = null;

/** 由 bootstrap 组合根在启动时安装；重复安装以最后一次为准。 */
export function installTeachingFollowupEnqueue(port: TeachingFollowupEnqueuePort): void {
  installedPort = port;
}

/** 取已安装端口；未安装返回 null，调用方须安全跳过（不能崩收束）。 */
export function getTeachingFollowupEnqueue(): TeachingFollowupEnqueuePort | null {
  return installedPort;
}

/** 仅测试用：清空注入，防止跨用例残留。 */
export function resetTeachingFollowupEnqueue(): void {
  installedPort = null;
}
