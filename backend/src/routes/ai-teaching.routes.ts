/**
 * AI Teaching Routes - AI 原生授课 API（HTTP 壳）
 *
 * 提供：
 * - 授课会话管理
 * - 消息处理（含认知分析和干预）
 * - 学习状态查询
 *
 * 2026-12-16 P2 #8 路由减薄：handler 实现迁至同目录模块，本文件只保留路由注册与中间件挂载：
 * - ai-teaching.routes.schemas.ts           请求体 Zod schema
 * - ai-teaching.routes.session.handlers.ts  会话生命周期（开课/暂停/恢复/建议处置/重置/结束/结算）
 * - ai-teaching.routes.turn.handlers.ts     消息/续讲/理解检查提交（含流式）
 * - ai-teaching.routes.helpers.ts           既有共享助手与流式出口
 * - ai-teaching.secondary.routes.ts         复习/查询/伴学子路由（本文件前后分两次挂载）
 */

import { Router } from 'express';
import { validateBody } from '../core/validation';
import { authMiddleware } from '../middleware/auth.middleware';
import { setRequestContext } from '../gateway/api-gateway/context';
import {
  startTeachingSessionBodySchema,
  pauseTeachingSessionBodySchema,
  resumeTeachingSessionBodySchema,
  advisoryResponseBodySchema,
  resetTeachingSessionBodySchema,
  teachingMessageBodySchema,
  continueTeachingSessionBodySchema,
  checkpointSubmitBodySchema,
  checkpointSubmitStreamBodySchema,
  endTeachingSessionBodySchema,
  finalizeTeachingSessionBodySchema,
} from './ai-teaching.routes.schemas';
import {
  startTeachingSession,
  pauseTeachingSession,
  resumeTeachingSession,
  recordAdvisoryResponse,
  resetTeachingSession,
  endTeachingSession,
  finalizeTeachingSession,
  getFinalizationStatus,
} from './ai-teaching.routes.session.handlers';
import {
  processTeachingMessage,
  continueTeachingSession,
  submitTeachingCheckpoint,
  streamTeachingCheckpointSubmission,
} from './ai-teaching.routes.turn.handlers';
export type { LearnerTurnImage } from './ai-teaching.routes.helpers';
import { registerAiTeachingReviewRoutes, registerAiTeachingQueryRoutes } from './ai-teaching.secondary.routes';

const router = Router();

/**
 * 会话级归因单点：所有带 :sessionId 的路由在进入处理前把会话 id 注入请求上下文，
 * 使 prompt_call_logs / llm_execution_attempts / session_events 能按会话直接查询。
 * 此前只有流式分支手工注入，非流式回合的遥测行 sessionId 为空。
 */
router.param('sessionId', (_req, _res, next, sessionId: string) => {
  if (sessionId) setRequestContext({ sessionId });
  next();
});

registerAiTeachingReviewRoutes(router);
router.use(authMiddleware);

/**
 * 开始授课会话
 * POST /api/ai-teaching/tasks/:taskId/session
 */
router.post('/tasks/:taskId/session', validateBody(startTeachingSessionBodySchema), startTeachingSession);

/**
 * 暂停授课会话
 * POST /api/ai-teaching/sessions/:sessionId/pause
 */
router.post('/sessions/:sessionId/pause', validateBody(pauseTeachingSessionBodySchema), pauseTeachingSession);

/**
 * 恢复暂停的授课会话（页面切回可见时调用）
 * POST /api/ai-teaching/sessions/:sessionId/resume
 */
router.post('/sessions/:sessionId/resume', validateBody(resumeTeachingSessionBodySchema), resumeTeachingSession);

/**
 * 调整建议处置埋点（保留 / 稍后再看 / 预览 / 确认调整…）
 * POST /api/ai-teaching/sessions/:sessionId/advisory-response
 */
router.post('/sessions/:sessionId/advisory-response', validateBody(advisoryResponseBodySchema), recordAdvisoryResponse);

/**
 * 重置授课会话
 * POST /api/ai-teaching/sessions/:sessionId/reset
 */
router.post('/sessions/:sessionId/reset', validateBody(resetTeachingSessionBodySchema), resetTeachingSession);

/**
 * 处理学生消息（核心 API）
 * POST /api/ai-teaching/sessions/:sessionId/messages
 */
router.post('/sessions/:sessionId/messages', validateBody(teachingMessageBodySchema), processTeachingMessage);

/**
 * 恢复续讲（resume-continue）：断线恢复后由前端「继续上课」触发，
 * 无学生新输入，后端直接跑一个纯续讲回合并返回 AI 接续开场白（SSE 流式）。
 * POST /api/ai-teaching/sessions/:sessionId/continue  body: { revision }
 */
router.post('/sessions/:sessionId/continue', validateBody(continueTeachingSessionBodySchema), continueTeachingSession);

/**
 * 提交理解检查
 * POST /api/ai-teaching/sessions/:sessionId/checkpoints/:checkpointId/submit
 */
router.post(
  '/sessions/:sessionId/checkpoints/:checkpointId/submit',
  validateBody(checkpointSubmitBodySchema),
  submitTeachingCheckpoint,
);

/**
 * 流式提交理解检查（走查 B-1）
 * POST /api/ai-teaching/sessions/:sessionId/checkpoints/:checkpointId/submit/stream
 */
router.post(
  '/sessions/:sessionId/checkpoints/:checkpointId/submit/stream',
  validateBody(checkpointSubmitStreamBodySchema),
  streamTeachingCheckpointSubmission,
);

/**
 * 结束授课会话
 * POST /api/ai-teaching/sessions/:sessionId/end
 */
router.post('/sessions/:sessionId/end', validateBody(endTeachingSessionBodySchema), endTeachingSession);

/**
 * 可靠课堂结束与任务完成
 * POST /api/ai-teaching/sessions/:sessionId/finalize
 */
router.post('/sessions/:sessionId/finalize', validateBody(finalizeTeachingSessionBodySchema), finalizeTeachingSession);

/**
 * 查询当前 Finalization 状态
 * GET /api/ai-teaching/sessions/:sessionId/finalization
 */
router.get('/sessions/:sessionId/finalization', getFinalizationStatus);

/**
 * 降级 wrapup 手动重生成（学习者侧，2026-10-12）：总结页对降级产物（summary-only/fallback/
 * evaluation unavailable）开放「重新生成总结」。守卫与管理端口同源（仅完结+已退化+2 分钟冷却），
 * 重活后台执行立即应答（重生成硬帽 480s+240s，不能挂 HTTP），前端轮询 detail 收结果。
 * POST /api/ai-teaching/sessions/:sessionId/wrapup/regenerate
 */
registerAiTeachingQueryRoutes(router);
export default router;
