/**
 * 管理端结算失败恢复（审计 B-08）。
 *
 * 背景：finalization_failed 的 end_only 失败有自动有界自愈（AITeachingCoordinator.retryFailedFinalizations，
 * 上限 3 次、且 retryable=false 直接放弃）；但：
 * - 自动预算耗尽 / 非可重试失败（如 FINALIZATION_PERSISTENCE_FAILED）后没有人工出口；
 * - complete_task 失败时会话已是 completed（auto-end 成功），不会被 finalization_failed 巡检选中，
 *   学员离开页面后任务结算永久卡住。此前 SessionCockpit 只读，运营无任何办法重驱结算。
 *
 * 这里只补一个最小恢复动作：按失败步骤重驱同一 finalize（复用业务自己的幂等/租约/CAS），
 * 不改状态机、不绕过契约门（complete_task 仍会被 LESSON_CONTRACT_NOT_MET 等 409 拦回，原样透出）。
 *
 * POST /api/admin/session-recovery/:sessionId/retry-finalization
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { findTeachingSessionWithUser } from '../../services/admin/session-console.repo';
import { sessionFinalizationService } from '../../services/ai-teaching/SessionFinalizationService';
import { getSessionFinalizationState, type FinalizeAction } from '../../services/ai-teaching/SessionFinalizationPolicy';
import { parseSessionArtifacts } from '../../services/ai-teaching/checkpoint-shared';
import { AppError, ConflictError, NotFoundError, isAppError } from '../../core/app-error';

const router = Router();

type FinalizeEndReason = 'manual-end' | 'learner-abandoned' | 'task-completed';

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value) return null;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }
  return typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** 从持久化的结算状态判定该重驱哪一步；没有失败步骤 → null（429/409 拒绝，不空跑）。 */
export function resolveFailedFinalizeAction(
  sessionStatus: unknown,
  teachingState: Record<string, unknown> | null
): FinalizeAction | null {
  const state = getSessionFinalizationState(teachingState);
  if (sessionStatus === 'finalization_failed') return 'end_only';
  if (state?.sessionClosure === 'failed') return 'end_only';
  if (state?.taskCompletion === 'failed') return 'complete_task';
  if (state?.reviewCompletion === 'failed') return 'complete_review';
  return null;
}

router.post('/:sessionId/retry-finalization', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId) throw new NotFoundError('会话不存在');
    const session = await findTeachingSessionWithUser(sessionId);
    // 只恢复 teaching_sessions（goal_conversations 不走 finalize）
    if (!session || !('userId' in session) || !session.userId) throw new NotFoundError('课堂会话不存在');

    const teachingState = asRecord(session.teachingState);
    const action = resolveFailedFinalizeAction(session.status, teachingState);
    if (!action) {
      throw new ConflictError('当前会话没有可恢复的结算失败（仅支持 sessionClosure / taskCompletion / reviewCompletion 为 failed 的会话）');
    }

    // 异常闭课（learner-abandoned）的语义必须保留：沿用持久化的 endReason，不能把弃课重驱成正常收束。
    let endReason: FinalizeEndReason = action === 'complete_task' ? 'task-completed' : 'manual-end';
    if (action !== 'complete_task') {
      const artifacts = parseSessionArtifacts(teachingState) as { endReason?: unknown };
      if (artifacts.endReason === 'learner-abandoned') endReason = 'learner-abandoned';
    }

    const revision = Number.isInteger(session.revision) ? Number(session.revision) : 0;
    // 同一 revision + 同一 action 用稳定 key：双击/并发重驱只受理一次（幂等重放）；
    // 失败后 failFinalization 会 +1 revision，下一次人工重试自然换新 key。
    const operationId = `admin-finalize-retry:${session.id}:${revision}:${action}`;
    const result = await sessionFinalizationService.finalize({
      sessionId: session.id,
      userId: session.userId,
      action,
      operationId,
      revision,
      endReason,
    });
    const status = (result as { status?: string } | null)?.status === 'processing' ? 202 : 200;
    return res.status(status).json({ success: true, data: { action, endReason, operationId, result } });
  } catch (error) {
    if (isAppError(error)) return next(error);
    const err = (error ?? {}) as { status?: unknown; code?: unknown; message?: unknown };
    const message = typeof err.message === 'string' && err.message ? err.message : '重试结算失败';
    const code = typeof err.code === 'string' && err.code ? err.code : 'FINALIZATION_RETRY_FAILED';
    const httpStatus = typeof err.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (httpStatus < 500) {
      // 业务门禁/校验类拒绝（409 契约门、404 等）：原文与 code 透出给运营。
      return next(new AppError(message, { status: httpStatus, code, expose: true }));
    }
    // 5xx：保留错误码便于排障，消息不暴露内部底层异常（写日志由全局错误处理器负责）。
    return next(new AppError(`重试结算失败（${code}）`, { status: 500, code, expose: true }));
  }
});

export default router;
