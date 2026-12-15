/**
 * 自动驾驶运行面 · 教学驱动与生命周期控制（2026-10-24 架构优化批 1：assisted-runtime.ts
 * 再拆分迁出，处理器逐字未改）。由 assisted-runtime.ts 按原顺序调用注册。
 */
import type { Router, Request } from 'express';
import { z } from 'zod';
import { logger } from '../../../utils/logger';
import { validateBody } from '../../../core/validation';
import simulationCoordinator from '../coordinators/simulation.coordinator';
import { findSessionById } from '../../../services/virtual-lab/virtual-session.repo';
import { sendVirtualSessionError } from '../../../routes/admin/virtual-session-http';
import {
  assistedCommandBodySchema,
  clearSessionStageResultsKey,
  getAssistedCommandId,
  mergeSessionStageResults,
  mergeSessionTeachingFlags,
  parseSimulationLimit,
  runAssistedIdempotentMutation,
  runAssistedSessionMutationWithSimClock,
} from './virtual-learners.assisted-shared';

/** POST /sessions/:sessionId/start-learning 请求体：taskId 可选，mode=tutor|review（既有 400 文案校验）。 */
const startLearningBodySchema = z.object({
  taskId: z.string().optional(),
  mode: z.string().optional(),
}).passthrough().default({});

/** POST /sessions/:sessionId/teaching-step 请求体：仅幂等键 commandId。 */
const teachingStepBodySchema = assistedCommandBodySchema.default({});

/** POST /sessions/:sessionId/auto-learning 请求体：maxMilestones=10 / maxTurns=40 缺省，范围由 handler 校验。 */
const autoLearningBodySchema = assistedCommandBodySchema.extend({
  maxMilestones: z.coerce.number().default(10),
  maxTurns: z.coerce.number().default(40),
}).default({});

/** POST /sessions/:sessionId/run-full 请求体：回合/里程碑默认值与三个流程开关，均可缺省。 */
const runFullBodySchema = z.object({
  maxRounds: z.coerce.number().default(20),
  maxMilestones: z.coerce.number().default(10),
  continueOnTaskComplete: z.boolean().default(true),
  autoAdvanceToPath: z.boolean().default(true),
  autoAdvanceToLearning: z.boolean().default(true),
}).passthrough().default({});

/** POST /sessions/:sessionId/restart-learning 请求体：taskId 可选。 */
const restartLearningBodySchema = z.object({
  taskId: z.string().optional(),
}).passthrough().default({});

/** POST /sessions/:sessionId/hold 请求体：reason 截断 200 字、until 非法时间静默忽略均由 handler 处理。 */
const holdBodySchema = z.object({
  reason: z.string().optional(),
  until: z.string().optional(),
}).passthrough().default({});

export function registerAssistedTeachingRoutes(router: Router): void {
/**
 * 开始 Learning 阶段
 * POST /api/admin/virtual-sessions/:sessionId/start-learning
 * body: { taskId?: string, mode?: 'tutor' | 'review' }
 * mode=review：开复习课（到期复习点注入），用于 #104 校准取样；收束走 complete_review 且不结算任务。
 */
router.post('/sessions/:sessionId/start-learning', validateBody(startLearningBodySchema), async (req: Request, res) => {
  try {
    const { sessionId } = req.params;
    const { taskId, mode } = req.body || {};
    if (mode !== undefined && mode !== null && !['tutor', 'review'].includes(String(mode))) {
      return res.status(400).json({ success: false, error: 'mode 只能是 tutor/review' });
    }
    const result = await runAssistedSessionMutationWithSimClock(sessionId, () =>
      simulationCoordinator.startLearningPhase(sessionId, {
        taskId,
        ...(mode === 'review' ? { mode: 'review' as const } : {}),
      })
    );

    res.json({
      success: result.success,
      data: result,
      error: result.error
    });
  } catch (error) {
    logger.error('开始学习阶段失败:', error);
    sendVirtualSessionError(res, error, '开始学习阶段失败');
  }
});

/**
 * 执行单步学习
 * POST /api/admin/virtual-sessions/:sessionId/teaching-step
 */
router.post('/sessions/:sessionId/teaching-step', validateBody(teachingStepBodySchema), async (req: Request, res) => {
  try {
    const { sessionId } = req.params;
    const idempotencyKey = getAssistedCommandId(req);
    // #173-3（方案 B）：teaching-step 是最贵入口之一——网关超时重试会真多推一个回合。
    // 在会话租约锁内按 (sessionId, key) 记账，命中回放上次结果（不重跑模型/不重推回合）。
    const outcome = await runAssistedSessionMutationWithSimClock(sessionId, () =>
      runAssistedIdempotentMutation(
        sessionId,
        idempotencyKey,
        'teaching-step',
        req.body,
        () => simulationCoordinator.executeLearningStep(sessionId),
      )
    );
    const { result, reused } = outcome;
    res.json({
      success: result.success,
      data: result,
      error: result.error,
      ...(idempotencyKey ? { reused } : {}),
    });
  } catch (error) {
    logger.error('执行学习步骤失败:', error);
    sendVirtualSessionError(res, error, '执行学习步骤失败');
  }
});

/**
 * 自动学习（完成整个路径或指定里程碑数）
 * POST /api/admin/virtual-sessions/:sessionId/auto-learning
 */
router.post('/sessions/:sessionId/auto-learning', validateBody(autoLearningBodySchema), async (req: Request, res) => {
  try {
    const { sessionId } = req.params;
    const maxMilestones = parseSimulationLimit(req.body?.maxMilestones, 10, 20, 'maxMilestones');
    // 回合上限前端可配（默认 LEARN_AUTO_TURN_CAP=40）：不同课的收束节奏差异很大
    const maxTurns = parseSimulationLimit(req.body?.maxTurns, 40, 100, 'maxTurns');
    const idempotencyKey = getAssistedCommandId(req);
    // #173-3（方案 B）：auto-learning 是长事务、最贵入口——网关超时重试会整段重跑。
    // 在锁内按 (sessionId, key) 记账并回放；注：auto-learning 内部的多回合循环（跨租约/可续跑）
    // 本身不在本轮幂等覆盖范围内（注释见虚拟-learners.assisted-shared 的账本说明）。
    const outcome = await runAssistedSessionMutationWithSimClock(sessionId, () =>
      runAssistedIdempotentMutation(
        sessionId,
        idempotencyKey,
        'auto-learning',
        { maxMilestones, maxTurns },
        () => simulationCoordinator.executeAutoLearning(sessionId, { maxMilestones, maxTurns }),
      )
    );
    const { result, reused } = outcome;
    res.json({
      success: result.success,
      data: result,
      error: result.error,
      ...(idempotencyKey ? { reused } : {}),
    });
  } catch (error) {
    logger.error('自动学习失败:', error);
    sendVirtualSessionError(res, error, '自动学习失败');
  }
});

/**
 * 一键全自动: Goal -> Path -> Learn 全流程
 * POST /api/admin/virtual-sessions/:sessionId/run-full
 * body: { maxRounds?, maxMilestones?, continueOnTaskComplete?, autoAdvanceToPath?, autoAdvanceToLearning? }
 */
// 一键全自动（run-full）：本轮**不覆盖**幂等——它是 goal→path→learn 整条长链路，跨多个内部租约/
// 多阶段，单把 (sessionId, key) 回放无法还原其内部进度（详见虚拟-learners.assisted-shared 账本注释）。
// #173-3 方案 B 仅覆盖 step / teaching-step / auto-learning 三个最贵入口。
router.post('/sessions/:sessionId/run-full', validateBody(runFullBodySchema), async (req: Request, res) => {
  try {
    const { sessionId } = req.params;
    const {
      maxRounds: requestedMaxRounds,
      maxMilestones: requestedMaxMilestones,
      continueOnTaskComplete = true,
      autoAdvanceToPath = true,
      autoAdvanceToLearning = true
    } = req.body || {};
    const maxRounds = parseSimulationLimit(requestedMaxRounds, 20, 50, 'maxRounds');
    const maxMilestones = parseSimulationLimit(requestedMaxMilestones, 10, 20, 'maxMilestones');

    const result = await runAssistedSessionMutationWithSimClock(sessionId, () =>
      simulationCoordinator.executeFullSession(sessionId, {
        maxRounds,
        maxMilestones,
        continueOnTaskComplete,
        autoAdvanceToPath,
        autoAdvanceToLearning
      })
    );

    res.json({
      success: result.success,
      data: result,
      error: result.error
    });
  } catch (error) {
    logger.error('一键全流程失败:', error);
    sendVirtualSessionError(res, error, '一键全流程失败');
  }
});

/**
 * 手动触发 wrapup 学习总结
 * POST /api/admin/virtual-sessions/:sessionId/wrapup
 */
router.post('/sessions/:sessionId/wrapup', async (req: Request, res) => {
  try {
    const { sessionId } = req.params;
    const result = await runAssistedSessionMutationWithSimClock(sessionId, () =>
      simulationCoordinator.generateWrapupForSession(sessionId)
    );

    res.json({
      success: result.success,
      data: result,
      error: result.error
    });
  } catch (error) {
    logger.error('生成 wrapup 失败:', error);
    sendVirtualSessionError(res, error, '生成 wrapup 失败');
  }
});

router.post('/sessions/:sessionId/restart-path', async (req: Request, res) => {
  try {
    const { sessionId } = req.params;
    const result = await runAssistedSessionMutationWithSimClock(sessionId, () =>
      simulationCoordinator.restartPathPhase(sessionId)
    );

    res.json({
      success: result.success,
      data: result,
      error: result.error
    });
  } catch (error) {
    logger.error('重新开始路径失败:', error);
    sendVirtualSessionError(res, error, '重新开始路径失败');
  }
});

router.post('/sessions/:sessionId/restart-learning', validateBody(restartLearningBodySchema), async (req: Request, res) => {
  try {
    const { sessionId } = req.params;
    const { taskId } = req.body || {};
    const result = await runAssistedSessionMutationWithSimClock(sessionId, () =>
      simulationCoordinator.restartLearningPhase(sessionId, { taskId })
    );

    res.json({
      success: result.success,
      data: result,
      error: result.error
    });
  } catch (error) {
    logger.error('重新开始学习失败:', error);
    sendVirtualSessionError(res, error, '重新开始学习失败');
  }
});

router.post('/sessions/:sessionId/stop-learning', async (req: Request, res) => {
  try {
    const { sessionId } = req.params;
    // 旁路停止：不经租约队列——auto-learning 整循环持一次租约，排队会让「紧急」停止
    // 挂起到循环自然结束。requestStopLearning 先落 manualStop 标志让循环自行退出，
    // 仅在无活跃循环时才就地终态化。
    const result = await simulationCoordinator.requestStopLearning(sessionId, 'admin-emergency-stop');

    res.json({
      success: result.success,
      data: result,
      error: result.error
    });
  } catch (error) {
    logger.error('紧急停止学习失败:', error);
    sendVirtualSessionError(res, error, '紧急停止学习失败');
  }
});

/**
 * 暂停会话（温和暂停，非紧急停止）
 * 设 paused: true，自动循环检测到后停止；可 resume 恢复
 * POST /api/admin/virtual-learners/sessions/:sessionId/pause
 */
router.post('/sessions/:sessionId/pause', async (req: Request, res) => {
  try {
    const { sessionId } = req.params;
    const session = await findSessionById(sessionId);
    if (!session) {
      return res.status(404).json({ success: false, error: { message: '会话不存在' } });
    }
    if (session.status !== 'running') {
      return res.status(409).json({ success: false, error: { message: `会话状态为 ${session.status}，仅运行中可暂停` } });
    }
    // paused 标志只有 learn 自动循环会检查；goal/path 阶段写入是静默 no-op，
    // 且后续 startLearningPhase 会整体覆写 teaching 键把标志抹掉——明确拒绝而非假装成功
    if (session.currentStage !== 'teaching') {
      return res.status(409).json({ success: false, error: { message: `当前阶段为 ${session.currentStage}，仅教学（teaching）阶段支持暂停` } });
    }
    // 只合并 paused 标志本身：整列回写会用旧快照覆盖正在进行的教学回合写入。
    await mergeSessionTeachingFlags(sessionId, { paused: true });

    logger.info('[admin] 会话已暂停', { sessionId });
    res.json({ success: true, data: { sessionId, status: 'running', paused: true } });
  } catch (error) {
    logger.error('暂停会话失败:', error);
    sendVirtualSessionError(res, error, '暂停会话失败');
  }
});

/**
 * 恢复暂停的会话
 * 清 paused 标志，可继续从当前任务执行
 * POST /api/admin/virtual-learners/sessions/:sessionId/resume
 */
router.post('/sessions/:sessionId/resume', async (req: Request, res) => {
  try {
    const { sessionId } = req.params;
    const session = await findSessionById(sessionId);
    if (!session) {
      return res.status(404).json({ success: false, error: { message: '会话不存在' } });
    }
    if (session.status !== 'running') {
      return res.status(409).json({ success: false, error: { message: `会话状态为 ${session.status}，仅运行中可恢复` } });
    }

    // 清 paused 标志（原子合并，不覆盖并发的教学回合写入）
    await mergeSessionTeachingFlags(sessionId, { paused: false });

    logger.info('[admin] 会话已恢复', { sessionId });
    res.json({ success: true, data: { sessionId, status: 'running', paused: false } });
  } catch (error) {
    logger.error('恢复会话失败:', error);
    sendVirtualSessionError(res, error, '恢复会话失败');
  }
});

/**
 * 声明 hold（外部驱动/运维的「故意停留」申报）
 * 与 pause 的区别：pause 是 teaching 阶段的教学暂停（自动循环识别）；
 * hold 是阶段无关的回收豁免申报——僵尸回收器跳过带 hold 的会话，防「故意停留」被误判真死。
 * body: { reason?: string, until?: string（ISO 时间，缺省=无限期） }
 * POST /api/admin/virtual-learners/sessions/:sessionId/hold
 */
router.post('/sessions/:sessionId/hold', validateBody(holdBodySchema), async (req: Request, res) => {
  try {
    const { sessionId } = req.params;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 200) : 'external-driver-hold';
    const until = typeof req.body?.until === 'string' && !Number.isNaN(new Date(req.body.until).getTime())
      ? new Date(req.body.until).toISOString()
      : undefined;
    const session = await findSessionById(sessionId);
    if (!session) {
      return res.status(404).json({ success: false, error: { message: '会话不存在' } });
    }
    if (session.status !== 'running' && session.status !== 'created') {
      return res.status(409).json({ success: false, error: { message: `会话状态为 ${session.status}，仅运行中/创建中可 hold` } });
    }
    const hold = { by: 'admin', reason, ...(until ? { until } : {}), at: new Date().toISOString() };
    // 原子合并顶层键：hold 也允许在运行中声明，不能回滚并发的教学写入。
    await mergeSessionStageResults(sessionId, { hold });

    logger.info('[admin] 会话已声明 hold', { sessionId, reason, until: until || null });
    res.json({ success: true, data: { sessionId, status: session.status, hold } });
  } catch (error) {
    logger.error('声明 hold 失败:', error);
    sendVirtualSessionError(res, error, '声明 hold 失败');
  }
});

/**
 * 解除 hold
 * POST /api/admin/virtual-learners/sessions/:sessionId/unhold
 */
router.post('/sessions/:sessionId/unhold', async (req: Request, res) => {
  try {
    const { sessionId } = req.params;
    const session = await findSessionById(sessionId);
    if (!session) {
      return res.status(404).json({ success: false, error: { message: '会话不存在' } });
    }
    await clearSessionStageResultsKey(sessionId, 'hold');

    logger.info('[admin] 会话已解除 hold', { sessionId });
    res.json({ success: true, data: { sessionId, hold: null } });
  } catch (error) {
    logger.error('解除 hold 失败:', error);
    sendVirtualSessionError(res, error, '解除 hold 失败');
  }
});
}
