import { logger } from '../../../utils/logger';
import { enqueueBackgroundJob } from '../background-job.service';
import {
  captureBackgroundJobContext,
  runWithBackgroundJobContext,
  type BackgroundJobTraceContext,
} from '../background-job.context';
import {
  registerBackgroundJobHandler,
  type BackgroundJobHandler,
} from '../background-job.worker';
import { fetchSupplementMaterial } from '../../ai-teaching/teaching-supplement.service';
import { teachingSessionRepository } from '../../ai-teaching/TeachingSessionRepository';
import {
  attachJobAbortSignal,
  isJobAbortError,
  isJobSignalAborted,
  throwIfJobSignalAborted,
} from '../../../core/job-abort';

/**
 * 教师补充槽的后台采集任务（Phase 2.4）。
 *
 * 迁移前是 `runBackgroundTask('teaching.material-supplement', ...)`：fire-and-forget，
 * 采集失败只告警，槽位靠轮次超时过期、晋升靠标题匹配兜底。迁入 durable 队列后保持同一语义：
 * - `maxAttempts=1`：采集/回写失败不做队列重试，避免污染 failed 告警；
 * - handler 内自行吞掉采集与回写异常并记 warn，正常返回 → 任务落 completed；
 * - 只有 payload 解析等副作用之前的问题才可能让 worker 记一次失败（maxAttempts=1 不重试）。
 */

export const TEACHING_MATERIAL_SUPPLEMENT_JOB_TYPE = 'teaching.material-supplement';

/** 入队载荷：只放可序列化字段；`context` 为入队时刻捕获的追踪标量。 */
export interface TeachingMaterialSupplementJobPayload {
  sessionId: string;
  userId: string;
  topic: string;
  query: string;
  requestedAt: string;
  context?: BackgroundJobTraceContext;
}

export interface EnqueueTeachingMaterialSupplementInput {
  sessionId: string;
  userId: string;
  topic: string;
  query: string;
  requestedAt: string;
}

/**
 * 入队教师补充采集任务。`dedupeKey = sessionId + requestedAt`：同一回合的同一请求只采集一次。
 * 返回 Promise 供调用方 fail-open（`void ...catch(...)`），不阻塞回合提交。
 */
export function enqueueTeachingMaterialSupplementJob(input: EnqueueTeachingMaterialSupplementInput) {
  return enqueueBackgroundJob({
    jobType: TEACHING_MATERIAL_SUPPLEMENT_JOB_TYPE,
    payload: {
      ...input,
      context: captureBackgroundJobContext(),
    } as TeachingMaterialSupplementJobPayload,
    dedupeKey: `${input.sessionId}:${input.requestedAt}`,
    maxAttempts: 1,
  });
}

export const handleTeachingMaterialSupplement: BackgroundJobHandler<
  TeachingMaterialSupplementJobPayload
> = async (payload, job) => {
  const { sessionId, userId, topic, query, requestedAt } = payload;
  throwIfJobSignalAborted(job.signal);
  await runWithBackgroundJobContext(payload.context, async () => {
    attachJobAbortSignal(job.signal);
    throwIfJobSignalAborted(job.signal);
    try {
      const outcome = await fetchSupplementMaterial(userId, topic, query);
      // 采集（含外部检索/LLM）返回后、写槽位前再确认租约仍有效：租约已丢则不再回写。
      throwIfJobSignalAborted(job.signal);
      if (outcome.ok && outcome.materialId) {
        // 槽位回写（全量测试报告 #28）：晋升按采集链自己选中的 id 直取，不再依赖
        // 「查询词 × 网页标题」模糊匹配（实测两例全败：CPA 分值查询 →《22年CPA的调分规则来了》）。
        const written = await teachingSessionRepository
          .patchSessionSupplementMaterial(
            sessionId,
            { requestedAt },
            { materialId: outcome.materialId, sourceUrl: outcome.sourceUrl ?? null }
          )
          .catch((error) => {
            logger.warn('[AITeaching] 补充材料槽位回写失败（fail-open，晋升退回标题匹配）', {
              sessionId,
              jobId: job.jobId,
              error: error instanceof Error ? error.message : String(error),
            });
            return false;
          });
        logger.info('[AITeaching] 补充材料已入库并回写槽位', {
          sessionId,
          materialId: outcome.materialId,
          written,
          jobId: job.jobId,
        });
        return;
      }
      logger.warn('[AITeaching] 教师补充资料采集失败（fail-open，槽位靠轮次超时过期）', {
        sessionId,
        topic,
        error: outcome.error,
        jobId: job.jobId,
      });
    } catch (error) {
      // D4-05：租约丢失/调用方取消不是业务失败，不按 fail-open 吞掉，交给 worker 记录中止。
      if (isJobSignalAborted(job.signal) || isJobAbortError(error)) throw error;
      // 采集链设计上永不抛错；这里兜底任何意外，保持 fire-and-forget 的 fail-open 语义。
      logger.warn('[AITeaching] 补充材料后台任务异常（fail-open，不重试）', {
        sessionId,
        topic,
        jobId: job.jobId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
};

/** 由 bootstrap 调用；未注册时 worker 对对应 jobType 直接落 failed（宁可显式失败）。 */
export function registerTeachingMaterialBackgroundJobHandlers(): void {
  registerBackgroundJobHandler(
    TEACHING_MATERIAL_SUPPLEMENT_JOB_TYPE,
    handleTeachingMaterialSupplement
  );
}
