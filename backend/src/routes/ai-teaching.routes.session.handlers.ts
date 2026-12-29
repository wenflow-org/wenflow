/**
 * AI Teaching 会话生命周期类 handler（P2 #8 路由减薄：从 ai-teaching.routes.ts 拆出）。
 * 覆盖：开课 / 暂停 / 恢复 / 建议处置 / 重置 / 结束 / 结算 / 结算状态查询。
 * 本模块只承载 handler 实现；路由注册与 validateBody 挂载仍在 ai-teaching.routes.ts。
 */
import type { NextFunction, Request, Response } from 'express';
import aiTeachingCoordinator from '../services/ai-teaching/AITeachingCoordinator';
import { logger } from '../utils/logger';
import learningService from '../services/learning/learning.service';
import { teachingSessionRepository } from '../services/ai-teaching/TeachingSessionRepository';
import { sessionFinalizationService } from '../services/ai-teaching/SessionFinalizationService';
import { setRequestContext, getRequestContext } from '../gateway/api-gateway/context';
import { dashboardGuidanceSnapshotService } from '../services/learner/DashboardGuidanceSnapshotService';
import {
  ADVISORY_RESPONSE_ACTIONS,
  type AdvisoryResponseAction,
} from '../services/ai-teaching/ReplanAdvisoryService';
import { AppError, ValidationError, isAppError } from '../core/app-error';
import {
  requireExpectedRevision,
  requireIdempotencyKey,
  sendTeachingError,
  sendUnauthorized,
  handleStreamingSession,
} from './ai-teaching.routes.helpers';

/**
 * 开始授课会话
 * POST /api/ai-teaching/tasks/:taskId/session
 */
export async function startTeachingSession(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      sendUnauthorized(res);
      return;
    }

    const { taskId } = req.params;

    try {
      await learningService.assertTaskReadyForLearning(taskId, userId, { requireTaskIncomplete: true });
    } catch (error) {
      // P3 补强：已完成任务直接拒绝开新课；返回 mode=completed + 最近一次已完成会话，
      // 前端 boot() 会跳转学习反馈页，避免「直接访问 /learn/<taskId>」又新建一节课。
      if ((error as { code?: string })?.code === 'TASK_ALREADY_COMPLETED') {
        const last = await teachingSessionRepository.findLatestCompletedLessonSession(userId, taskId);
        if (last) {
          res.json({
            success: true,
            data: {
              sessionId: last.id,
              subject: last.subject,
              topic: last.topic,
              startTime: last.startTime,
              welcomeMessage: last.messages?.[0]?.content || '',
              mode: 'completed',
              revision: last.revision,
              knowledgePoints: [],
              scene: null,
              ...(req.user?.projection?.grantSource === 'synthetic' ? { schemaVersion: 'synthetic-user-v1' } : {}),
            },
          });
          return;
        }
      }
      throw error;
    }

    async function tryHealExistingSession(): Promise<Record<string, unknown> | null> {
      // 完课死锁自愈（2026-10-02）：会话卡在 finalizing 且 finalization op 租约已过期
      // （收尾链侧技能挂起/调用方断开导致回写永不落地，用户重进课堂原本永久卡「正在准备」）。
      // 此处重驱结算：claimFinalization 对过期租约放行 supersede，wrapup 与任务完成由此落地。
      const stuckFinalizing = await teachingSessionRepository.findStuckFinalizingSession(userId, taskId);
      if (stuckFinalizing) {
        try {
          const healed = await sessionFinalizationService.finalize({
            sessionId: stuckFinalizing.id,
            userId,
            action: 'complete_task',
            revision: stuckFinalizing.revision,
            endReason: 'task-completed'
          });
          return {
            sessionId: stuckFinalizing.id,
            subject: stuckFinalizing.subject,
            topic: stuckFinalizing.topic,
            startTime: stuckFinalizing.startTime,
            welcomeMessage: stuckFinalizing.messages?.[0]?.content || '',
            mode: 'completed',
            revision: healed.revision ?? stuckFinalizing.revision,
            knowledgePoints: [],
            scene: null,
            ...(req.user?.projection?.grantSource === 'synthetic' ? { schemaVersion: 'synthetic-user-v1' } : {}),
          };
        } catch (error) {
          logger.warn('卡死 finalizing 补结算未完成，回退为正常开课', {
            sessionId: stuckFinalizing.id,
            taskId,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }

      // P3：该任务上次是「完成结算」自动关课、但 complete_task 没落地（endReason=task-completed
      // 且 taskCompletion≠completed）时，先补结算，避免重进又新建一节课、任务永远卡在 in_progress。
      // 仅对明确标记生效，用户主动「结束学习（不计入完成）」不受影响。
      const completionPending = await teachingSessionRepository.findCompletionPendingSession(userId, taskId);
      if (completionPending) {
        try {
          const healed = await sessionFinalizationService.finalize({
            sessionId: completionPending.id,
            userId,
            action: 'complete_task',
            revision: completionPending.revision,
            endReason: 'task-completed'
          });
          return {
            sessionId: completionPending.id,
            subject: completionPending.subject,
            topic: completionPending.topic,
            startTime: completionPending.startTime,
            welcomeMessage: completionPending.messages?.[0]?.content || '',
            mode: 'completed',
            revision: healed.revision ?? completionPending.revision,
            knowledgePoints: [],
            scene: null,
            ...(req.user?.projection?.grantSource === 'synthetic' ? { schemaVersion: 'synthetic-user-v1' } : {}),
          };
        } catch (error) {
          logger.warn('重进补结算未完成，回退为正常开课', {
            sessionId: completionPending.id,
            taskId,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }
      return null;
    }

    const startOptions = {
      userId,
      taskId,
      // 闭卷模式开关（2026-11-23）：仅显式 false 时生效（缺省允许联网补充）
      ...(req.body?.allowWebSupplement === false ? { allowWebSupplement: false as const } : {}),
    };

    if (String(req.headers?.accept || '').includes('text/event-stream')) {
      return handleStreamingSession(req, res, async () => {
        const healedPayload = await tryHealExistingSession();
        if (healedPayload) return healedPayload;
        const session = await aiTeachingCoordinator.startSession(startOptions);
        // 会话创建后补注入：本次请求后续的 LLM 调用都带上 sessionId，链路可追溯
        setRequestContext({ ...getRequestContext(), sessionId: session.sessionId });
        return {
          sessionId: session.sessionId,
          subject: session.subject,
          topic: session.topic,
          startTime: session.startTime,
          welcomeMessage: session.welcomeMessage,
          opening: req.user?.projection?.grantSource === 'synthetic' ? undefined : session.opening,
          mode: session.mode,
          revision: session.revision,
          knowledgePoints: session.knowledgePoints,
          scene: session.scene,
          ...(req.user?.projection?.grantSource === 'synthetic' ? { schemaVersion: 'synthetic-user-v1' } : {}),
        };
      });
    }

    const healedPayload = await tryHealExistingSession();
    if (healedPayload) {
      res.json({ success: true, data: healedPayload });
      return;
    }

    const session = await aiTeachingCoordinator.startSession(startOptions);

    res.json({
      success: true,
      data: {
        sessionId: session.sessionId,
        subject: session.subject,
        topic: session.topic,
        startTime: session.startTime,
        welcomeMessage: session.welcomeMessage,
        opening: req.user?.projection?.grantSource === 'synthetic' ? undefined : session.opening,
        mode: session.mode,
        revision: session.revision,
        knowledgePoints: session.knowledgePoints,
        scene: session.scene,
        ...(req.user?.projection?.grantSource === 'synthetic' ? { schemaVersion: 'synthetic-user-v1' } : {}),
      },
    });
  } catch (error) {
    logger.error('开始授课会话失败:', error);
    sendTeachingError(res, error, '开始会话失败');
  }
}

/**
 * 暂停授课会话
 * POST /api/ai-teaching/sessions/:sessionId/pause
 */
export async function pauseTeachingSession(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      sendUnauthorized(res);
      return;
    }

    const { sessionId } = req.params;
    // 'hidden'（标签页隐藏）与 'manual' 分开记录，保留前端可见性归因
    const reason = req.body?.reason === 'pagehide' || req.body?.reason === 'hidden' ? req.body.reason : 'manual';

    await teachingSessionRepository.assertOwnership(sessionId, userId);
    const revision = await aiTeachingCoordinator.pauseSession(
      sessionId,
      userId,
      reason,
      requireExpectedRevision(req.body?.revision)
    );

    res.json({ success: true, data: { sessionId, status: 'paused', revision } });
  } catch (error) {
    logger.error('暂停授课会话失败:', error);
    sendTeachingError(res, error, '暂停会话失败');
  }
}

/**
 * 恢复暂停的授课会话（页面切回可见时调用）
 * POST /api/ai-teaching/sessions/:sessionId/resume
 */
export async function resumeTeachingSession(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      sendUnauthorized(res);
      return;
    }

    const { sessionId } = req.params;

    await teachingSessionRepository.assertOwnership(sessionId, userId);
    const revision = await aiTeachingCoordinator.resumeSession(
      sessionId,
      userId,
      requireExpectedRevision(req.body?.revision)
    );

    res.json({ success: true, data: { sessionId, status: 'active', revision } });
  } catch (error) {
    logger.error('恢复授课会话失败:', error);
    sendTeachingError(res, error, '恢复会话失败');
  }
}

/**
 * 调整建议处置埋点（保留 / 稍后再看 / 预览 / 确认调整…）
 * POST /api/ai-teaching/sessions/:sessionId/advisory-response
 * 轻量记账：只写 advisory.learnerResponse{action,at}，不触发任何调整执行（真动作走 replan 链）。
 */
export async function recordAdvisoryResponse(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      sendUnauthorized(res);
      return;
    }

    const { sessionId } = req.params;
    const action = String(req.body?.action || '');
    // #251：可接受动作由建议服务下发的选项键派生（ADVISORY_RESPONSE_ACTIONS）——
    // 此前是另一张手写白名单 ['keep','later','preview','adopt']，漏掉 confirm/accelerate/
    // reinforce/resequence，于是界面自己渲染的按钮点下去恒 400「无效的建议处置动作」。
    if (!(ADVISORY_RESPONSE_ACTIONS as readonly string[]).includes(action)) {
      return next(new AppError('无效的建议处置动作', { status: 400, code: 'INVALID_ADVISORY_ACTION' }));
    }

    const result = await teachingSessionRepository.recordAdvisoryResponse(sessionId, userId, action as AdvisoryResponseAction);
    if (result.status === 'not_found') {
      return next(new AppError('会话不存在', { status: 404, code: 'SESSION_NOT_FOUND' }));
    }
    if (result.status === 'no_advisory') {
      return next(new AppError('当前会话没有待处置的调整建议', { status: 409, code: 'ADVISORY_NOT_FOUND' }));
    }

    // 处置即刷新仪表盘快照：决策流按 learnerResponse 消账（快照无 TTL，不触发则旧卡挂到下一个无关事件）
    dashboardGuidanceSnapshotService.refreshInBackground(userId, 'manual');

    res.json({ success: true, data: { sessionId, action, advisory: result.advisory } });
  } catch (error) {
    logger.error('记录调整建议处置失败:', error);
    sendTeachingError(res, error, '记录调整建议处置失败');
  }
}

/**
 * 重置授课会话
 * POST /api/ai-teaching/sessions/:sessionId/reset
 */
export async function resetTeachingSession(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      sendUnauthorized(res);
      return;
    }

    const { sessionId } = req.params;

    await teachingSessionRepository.assertOwnership(sessionId, userId);
    const revision = await aiTeachingCoordinator.resetSession(
      sessionId,
      userId,
      requireExpectedRevision(req.body?.revision)
    );

    res.json({ success: true, data: { sessionId, status: 'discarded', revision } });
  } catch (error) {
    logger.error('重置授课会话失败:', error);
    sendTeachingError(res, error, '重置会话失败');
  }
}

/**
 * 结束授课会话
 * POST /api/ai-teaching/sessions/:sessionId/end
 * 收敛为 /finalize(end_only) 的薄封装：稳定幂等 key + 统一 202 轮询契约
 */
export async function endTeachingSession(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      sendUnauthorized(res);
      return;
    }

    const { sessionId } = req.params;

    await teachingSessionRepository.assertOwnership(sessionId, userId);

    // D3-04（API 信任边界）：'task-completed' 是「为完成结算而自动关课」的内部标记，客户端不得伪造
    // （否则后台 retryPendingTaskCompletions 会自动补跑 complete_task，绕过待答检查点/末问硬门）。
    // /end 只接受显式放弃 learner-abandoned，其余一律归 manual-end。
    const endReason = req.body?.reason === 'learner-abandoned'
      ? 'learner-abandoned'
      : 'manual-end';
    const revision = requireExpectedRevision(req.body?.revision);
    const result = await sessionFinalizationService.finalize({
      sessionId,
      userId,
      action: 'end_only',
      // 稳定幂等 key（而非每次随机 UUID）：重复调用复用同一次最终化，避免孤儿操作行
      operationId: `end:${sessionId}:${revision}`,
      revision,
      endReason,
    });

    res.status(result.status === 'processing' ? 202 : 200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    logger.error('结束会话失败:', error);
    sendTeachingError(res, error, '结束会话失败');
  }
}

/**
 * 可靠课堂结束与任务完成
 * POST /api/ai-teaching/sessions/:sessionId/finalize
 */
export async function finalizeTeachingSession(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      sendUnauthorized(res);
      return;
    }

    const action = req.body?.action;
    if (!['end_only', 'complete_task', 'complete_review'].includes(action)) {
      throw new AppError('缺少有效的 Finalization action', {
        status: 400,
        code: 'FINALIZATION_ACTION_INVALID',
      });
    }
    const actualMinutes = req.body?.actualMinutes;
    const subjectiveDifficulty = req.body?.subjectiveDifficulty;
    if (actualMinutes !== undefined && (!Number.isFinite(actualMinutes) || actualMinutes < 0)) {
      throw new ValidationError('actualMinutes 无效');
    }
    if (
      subjectiveDifficulty !== undefined
      && (!Number.isFinite(subjectiveDifficulty) || subjectiveDifficulty < 1 || subjectiveDifficulty > 10)
    ) {
      throw new ValidationError('subjectiveDifficulty 无效');
    }

    const result = await sessionFinalizationService.finalize({
      sessionId: req.params.sessionId,
      userId,
      action,
      operationId: requireIdempotencyKey(req.headers['idempotency-key']),
      revision: requireExpectedRevision(req.body?.revision),
      actualMinutes,
      subjectiveDifficulty,
      // D3-04（API 信任边界）：
      // - complete_task：忽略客户端 reason，固定用服务端语义值 task-completed（结算走完整收束门 + 契约门，
      //   其自动关课本就固定写 task-completed）；
      // - end_only / complete_review：不得由客户端伪造 task-completed（否则后台会自动补跑 complete_task，
      //   绕过待答检查点/末问硬门）；只保留 learner-abandoned，其余归 manual-end。
      endReason: action === 'complete_task'
        ? 'task-completed'
        : req.body?.reason === 'learner-abandoned'
          ? 'learner-abandoned'
          : 'manual-end',
      // 学员在门禁提示后明确确认「末问没答也结算」（2026-11-03）：只放行末问，未答小测仍拦。
      // 只在确认时带该字段——常规结算的入参形状保持不变（既有契约与测试不受影响）。
      ...(req.body?.confirmOpenQuestion === true ? { confirmOpenQuestion: true } : {})
    });
    res.status(result.status === 'processing' ? 202 : 200).json({ success: true, data: result });
  } catch (error) {
    logger.error('Finalization 失败:', error);
    if (isAppError(error)) {
      next(error);
      return;
    }
    sendTeachingError(res, error, '课堂结束处理失败');
  }
}

/**
 * 查询当前 Finalization 状态
 * GET /api/ai-teaching/sessions/:sessionId/finalization
 */
export async function getFinalizationStatus(req: Request, res: Response): Promise<void> {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      sendUnauthorized(res);
      return;
    }
    // 结算状态是实时读数：禁止浏览器/代理缓存旧 processing 快照（前端另带 cache-bust 参数）
    res.setHeader('Cache-Control', 'no-store');
    const result = await sessionFinalizationService.getStatus(req.params.sessionId, userId);
    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('查询 Finalization 状态失败:', error);
    sendTeachingError(res, error, '查询课堂结束状态失败');
  }
}
