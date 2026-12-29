/**
 * 自动驾驶运行面 · 黑盒实验 / 全自动（autopilot）/ 僵尸回收 / 批量终止
 * （2026-10-24 架构优化批 1：assisted-runtime.ts 再拆分迁出，处理器逐字未改）。
 * 由 assisted-runtime.ts 在同一个 router 实例上按原顺序调用注册。
 */
import type { Router, Request } from 'express';
import { z } from 'zod';
import { logger } from '../../../utils/logger';
import blackboxVirtualLearnerRunner from '../../../modules/virtual-lab/blackbox-runner';
import { autopilotService, AutopilotService } from '../../../modules/virtual-lab/autopilot.service';
import { parseSessionAutopilotOption, startSessionAutopilot } from '../../../modules/virtual-lab/session-autopilot';
import { virtualSessionReclaimService } from '../../../modules/virtual-lab/session-reclaim.service';
import { findSessionById, findSessionsForTerminate } from '../services/virtual-session.repo';
import { createSessionForProfile, SIMULATION_FRICTION_BUDGETS, parseJson } from '../../../modules/virtual-lab/session-factory';
import type { StageResults } from '../../../modules/virtual-lab/vlab-types';
import { asErrorLike } from '../../../modules/virtual-lab/vlab-types';
import { sendVirtualSessionError } from '../../../core/virtual-session-http';
import { validateBody } from '../../../core/validation';
import { AppError, BadRequestError, ConflictError, NotFoundError } from '../../../core/app-error';
import {
  blackboxActionBodySchema,
  blackboxCommandBodySchema,
  clearSessionStageResultsKey,
  getBlackboxCommandId,
  getExpectedBlackboxTraceCount,
  mergeSessionStageResults,
  parseBlackboxAction,
  terminateSession,
} from './virtual-learners.assisted-shared';
import { requireUser } from '../../../middleware/require-user';

/** POST /:id/start-blackbox-session 请求体：均可选；frictionBudget/autopilot 由既有校验给出 400 文案。 */
const startBlackboxSessionBodySchema = z.object({
  storyId: z.string().optional(),
  storyIndex: z.number().optional(),
  frictionBudget: z.string().optional(),
  autopilot: z.unknown().optional(),
  /** 分诊守门哨兵显式放行（仅 golden-eval / 手工评测）：普通黑盒启动不得传 true。 */
  allowTriageStory: z.boolean().optional(),
}).passthrough().prefault({});

/** POST /sessions/:sessionId/blackbox-action：动作字段 + 幂等键/期望轨迹数。 */
const blackboxActionRequestBodySchema = blackboxActionBodySchema.extend({
  commandId: z.string().optional(),
  expectedTraceCount: z.coerce.number().optional(),
}).prefault({});

/** POST /sessions/:sessionId/blackbox-step|observe：只读幂等键与期望轨迹数。 */
const blackboxCommandRequestBodySchema = blackboxCommandBodySchema.prefault({});

/** POST /sessions/:sessionId/blackbox-rerun 请求体：只有显式 allowTriageStory 才放行分诊哨兵，其余原样透传。 */
const blackboxRerunBodySchema = z.object({
  allowTriageStory: z.boolean().optional(),
}).passthrough().prefault({});

/** POST /sessions/:sessionId/autopilot/start：target 缺省 final，maxTurns 由 handler 钳制。 */
const autopilotStartBodySchema = z.object({
  target: z.string().optional(),
  maxTurns: z.coerce.number().optional(),
}).passthrough().prefault({});

/** POST /sessions/reclaim-stale：dryRun 缺省 true，profileIds 可选。 */
const reclaimStaleBodySchema = z.object({
  dryRun: z.boolean().optional(),
  profileIds: z.array(z.unknown()).optional(),
}).passthrough().prefault({});

/** POST /sessions/:sessionId/hold 请求体：reason 截断 200 字、until 非法时间静默忽略均由 handler 处理。 */
const holdBodySchema = z.object({
  reason: z.string().optional(),
  until: z.string().optional(),
}).passthrough().prefault({});

/** POST /sessions/terminate：sessionIds/profileIds 至少一个由 handler 校验，dryRun 缺省 true。 */
const terminateSessionsBodySchema = z.object({
  sessionIds: z.array(z.unknown()).optional(),
  profileIds: z.array(z.unknown()).optional(),
  dryRun: z.boolean().optional(),
}).passthrough().prefault({});

export function registerAssistedBlackboxRoutes(router: Router): void {
router.post('/:id/start-blackbox-session', validateBody(startBlackboxSessionBodySchema), async (req: Request, res, next) => {
  try {
    const { storyId, storyIndex, frictionBudget, autopilot: autopilotOption, allowTriageStory } = req.body || {};
    if (frictionBudget && !SIMULATION_FRICTION_BUDGETS.includes(frictionBudget)) {
      return next(new BadRequestError('frictionBudget 不合法'));
    }
    // 旧脚本创建后会手动 step 或单独启动 stage/final；缺省仍只创建，后台显式传 final。
    const autopilotChoice = parseSessionAutopilotOption(autopilotOption === undefined ? 'off' : autopilotOption);
    if (autopilotChoice.error) {
      return next(new BadRequestError(autopilotChoice.error));
    }
    const session = await createSessionForProfile(req.params.id, {
      storyId,
      storyIndex,
      frictionBudget,
      blackboxOperatorId: requireUser(req).userId,
      ...(allowTriageStory === true ? { allowTriageStory: true } : {}),
    });
    if (!session) return next(new NotFoundError('虚拟用户不存在'));
    const autopilot = await startSessionAutopilot(session.id, autopilotChoice.skip);
    res.json({ success: true, data: { ...session, autopilot } });
  } catch (error) {
    const err = asErrorLike(error);
    const status = Number(err.status) || 500;
    if (status >= 500) logger.error('启动黑盒模拟会话失败:', error);
    next(new AppError(err.message || '启动黑盒模拟会话失败', {
      status,
      ...(err.code ? { code: String(err.code) } : {}),
      expose: true,
    }));
  }
});

router.post('/sessions/:sessionId/blackbox-rerun', validateBody(blackboxRerunBodySchema), async (req: Request, res, next) => {
  try {
    const source = await findSessionById(req.params.sessionId);
    if (!source) return next(new NotFoundError('模拟会话不存在'));
    if (!['completed', 'failed', 'abandoned'].includes(source.status)) {
      return next(new ConflictError('只有终态黑盒实验可以按原输入重跑'));
    }
    const sourceState = parseJson<StageResults>(source.stageResults, {});
    if (sourceState.experiment?.mode !== 'blackbox-api') {
      return next(new ConflictError('当前会话不是 blackbox-api 实验'));
    }
    const snapshot = sourceState.experimentSnapshot;
    const simulatorSnapshots = [snapshot?.simulators?.goal, snapshot?.simulators?.teaching];
    const hasCompleteRuntimeSnapshot = snapshot?.actorProfile
      && snapshot?.frictionBudget
      && typeof snapshot?.simulatorPrompts?.goal === 'string'
      && typeof snapshot?.simulatorPrompts?.teaching === 'string'
      && simulatorSnapshots.every((item) => item?.route?.providerId
        && item?.route?.credentialFingerprint
        && item?.route?.endpoint
        && item?.route?.model
        && Number.isFinite(item?.temperature)
        && Number.isFinite(item?.maxTokens));
    if (!hasCompleteRuntimeSnapshot) {
      return next(new ConflictError('旧实验缺少完整运行时快照，不能保证同配置重跑'));
    }
    if (!sourceState.experiment?.experimentId || !sourceState.experiment?.runId) {
      return next(new ConflictError('旧实验缺少 lineage 标识，不能保证同实验重跑'));
    }
    const frictionBudget = (snapshot.frictionBudget || 'normal') as (typeof SIMULATION_FRICTION_BUDGETS)[number];
    if (!SIMULATION_FRICTION_BUDGETS.includes(frictionBudget)) {
      return next(new BadRequestError('frictionBudget 不合法'));
    }
    // 重跑沿用源快照 story（可能含分诊哨兵 goalSeed.expectPlan=false）：显式 allowTriageStory 才放行
    const allowTriageStory = req.body?.allowTriageStory === true;
    const rerun = await createSessionForProfile(source.virtualProfileId, {
      frictionBudget,
      blackboxOperatorId: requireUser(req).userId,
      experimentId: sourceState.experiment.experimentId,
      parentRunId: sourceState.experiment.runId,
      actorProfileOverride: snapshot.actorProfile,
      storyContextOverride: snapshot.story ?? null,
      hasStoryContextOverride: true,
      experimentSnapshotOverride: snapshot,
      ...(allowTriageStory ? { allowTriageStory: true } : {}),
    });
    if (!rerun) return next(new NotFoundError('虚拟用户不存在'));
    res.json({ success: true, data: rerun });
  } catch (error) {
    logger.error('按原输入重跑黑盒实验失败:', error);
    sendVirtualSessionError(res, error, '按原输入重跑黑盒实验失败');
  }
});

// ===== 原 virtual-learners.ts L2476–L2641 =====
router.post('/sessions/:sessionId/blackbox-action', validateBody(blackboxActionRequestBodySchema), async (req: Request, res) => {
  try {
    const action = parseBlackboxAction(req.body);
    const command = await blackboxVirtualLearnerRunner.runCommand({
      sessionId: req.params.sessionId,
      operatorId: requireUser(req).userId,
      commandId: getBlackboxCommandId(req),
      kind: 'action',
      request: action,
      expectedTraceCount: getExpectedBlackboxTraceCount(req),
      // 运营终止实验不依赖客户端见过的轨迹；自动驾驶推进中轨迹必然前移，不能因此拒掉终止
      ...(action.type === 'abandon' ? { allowTraceDrift: true } : {})
    }, () => blackboxVirtualLearnerRunner.act(req.params.sessionId, requireUser(req).userId, action));
    res.json({ success: true, data: command.result, reused: command.reused });
  } catch (error) {
    logger.error('执行黑盒学习者动作失败:', error);
    sendVirtualSessionError(res, error, '执行黑盒学习者动作失败');
  }
});

router.post('/sessions/:sessionId/blackbox-step', validateBody(blackboxCommandRequestBodySchema), async (req: Request, res) => {
  try {
    const command = await blackboxVirtualLearnerRunner.runCommand({
      sessionId: req.params.sessionId,
      operatorId: requireUser(req).userId,
      commandId: getBlackboxCommandId(req),
      kind: 'step',
      request: {},
      expectedTraceCount: getExpectedBlackboxTraceCount(req)
    }, () => blackboxVirtualLearnerRunner.autoStep(req.params.sessionId, requireUser(req).userId));
    res.json({ success: true, data: command.result, reused: command.reused });
  } catch (error) {
    logger.error('执行黑盒自动步骤失败:', error);
    sendVirtualSessionError(res, error, '执行黑盒自动步骤失败');
  }
});

router.post('/sessions/:sessionId/blackbox-observe', validateBody(blackboxCommandRequestBodySchema), async (req: Request, res) => {
  try {
    const command = await blackboxVirtualLearnerRunner.runCommand({
      sessionId: req.params.sessionId,
      operatorId: requireUser(req).userId,
      commandId: getBlackboxCommandId(req),
      kind: 'observe',
      request: {},
      expectedTraceCount: getExpectedBlackboxTraceCount(req)
    }, () => blackboxVirtualLearnerRunner.observe(req.params.sessionId, requireUser(req).userId));
    res.json({ success: true, data: command.result, reused: command.reused });
  } catch (error) {
    logger.error('刷新黑盒平台观察失败:', error);
    sendVirtualSessionError(res, error, '刷新黑盒平台观察失败');
  }
});

// 裁判/审计评估端点已迁出：POST /api/admin/session-audits/sessions/:id/evaluations
// （2026-09-27 拍板裁判独立面，见 routes/admin/session-audits.ts；VL 路由不再暴露评审入口）

/**
 * 全自动模式：默认以「最终目标（Path 全部任务完成）」为终点（target=final）；可传 target=stage 只推进当前阶段。
 * 后台异步执行（脱离 HTTP 连接），可随时 stop。
 * POST /api/admin/virtual-learners/sessions/:sessionId/autopilot/start
 * POST /api/admin/virtual-learners/sessions/:sessionId/autopilot/stop
 * GET  /api/admin/virtual-learners/sessions/:sessionId/autopilot
 */
router.post('/sessions/:sessionId/autopilot/start', validateBody(autopilotStartBodySchema), async (req: Request, res, next) => {
  try {
    const { sessionId } = req.params;
    const session = await findSessionById(sessionId);
    if (!session) return next(new NotFoundError('模拟会话不存在'));
    const target = String(req.body?.target || 'final') === 'stage' ? 'stage' : 'final';
    // 每课回合上限透传（驾驶舱「回合上限」），未传则沿用状态内上次值/默认 50
    const rawTurns = Number(req.body?.maxTurns);
    const maxTurns = Number.isInteger(rawTurns) ? Math.min(100, Math.max(1, rawTurns)) : undefined;
    const result = await autopilotService.start(sessionId, { target, ...(maxTurns !== undefined ? { maxTurns } : {}) });
    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('启动全自动模式失败:', error);
    sendVirtualSessionError(res, error, '启动全自动模式失败');
  }
});

router.post('/sessions/:sessionId/autopilot/stop', async (req: Request, res) => {
  try {
    const result = await autopilotService.stop(req.params.sessionId);
    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('停止全自动模式失败:', error);
    sendVirtualSessionError(res, error, '停止全自动模式失败');
  }
});

router.get('/sessions/:sessionId/autopilot', async (req: Request, res, next) => {
  try {
    const session = await findSessionById(req.params.sessionId);
    if (!session) return next(new NotFoundError('模拟会话不存在'));
    res.json({ success: true, data: AutopilotService.readState(session) });
  } catch (error) {
    logger.error('读取全自动状态失败:', error);
    next(new AppError(asErrorLike(error).message || '读取全自动状态失败', { status: 500, expose: true }));
  }
});

/**
 * 僵尸虚拟会话回收（P0-2/R4）：running/created 超阈值（默认 24h）无写入且无活跃租约
 * 的会话标记 failed 并写审计记录。只标记状态、不删除任何数据。
 * dryRun 默认 true：只报告符合回收条件的会话（干跑确认清单），dryRun=false 才落地标记。
 * POST /api/admin/virtual-learners/sessions/reclaim-stale  body: { dryRun?: boolean }
 */
router.post('/sessions/reclaim-stale', validateBody(reclaimStaleBodySchema), async (req: Request, res, next) => {
  try {
    const dryRun = req.body?.dryRun !== false;
    const profileIds = Array.isArray(req.body?.profileIds) ? req.body.profileIds.map(String).filter(Boolean) : undefined;
    const result = await virtualSessionReclaimService.runReclaimOnce({ dryRun, ...(profileIds?.length ? { profileIds } : {}) });
    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('僵尸虚拟会话回收失败:', error);
    next(new AppError(asErrorLike(error).message || '僵尸虚拟会话回收失败', { status: 500, expose: true }));
  }
});

/**
 * 批量终止虚拟会话（A1）：非终态会话（running/created/learning 等）统一标记 abandoned，
 * 与 reclaim 同源做法：只改状态 + 追加 stageResults/logs + 写审计，不删除任何数据。
 * 支持按 sessionIds 或按 profileIds（后者 = 该虚拟人全部非终态会话）。
 * dryRun 默认 true：只报告将终止的会话，dryRun=false 才落地标记。
 * POST /api/admin/virtual-learners/sessions/terminate  body: { sessionIds?, profileIds?, dryRun? }
 */
router.post('/sessions/terminate', validateBody(terminateSessionsBodySchema), async (req: Request, res, next) => {
  try {
    const body = req.body ?? {};
    const dryRun = body.dryRun !== false;
    const sessionIds: string[] = Array.isArray(body.sessionIds) ? (body.sessionIds as unknown[]).map(String).filter(Boolean) : [];
    const profileIds: string[] = Array.isArray(body.profileIds) ? (body.profileIds as unknown[]).map(String).filter(Boolean) : [];
    if (!sessionIds.length && !profileIds.length) {
      return next(new BadRequestError('sessionIds 与 profileIds 至少提供一个'));
    }
    const ids: string[] = [...new Set(sessionIds)];
    const sessions = await findSessionsForTerminate(ids, profileIds);

    const result = {
      dryRun,
      requested: sessions.length,
      skippedTerminal: 0,
      terminated: 0,
      sessions: [] as Array<{ id: string; virtualProfileId: string; status: string; currentStage: string }>
    };
    for (const session of sessions) {
      if (['completed', 'failed', 'abandoned'].includes(session.status)) {
        result.skippedTerminal += 1;
        continue;
      }
      result.sessions.push({
        id: session.id,
        virtualProfileId: session.virtualProfileId,
        status: session.status,
        currentStage: session.currentStage
      });
      if (!dryRun) {
        await terminateSession(session, requireUser(req));
      }
      result.terminated += 1;
    }
    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('批量终止虚拟会话失败:', error);
    next(new AppError(asErrorLike(error).message || '批量终止虚拟会话失败', { status: 500, expose: true }));
  }
});

/**
 * 声明 hold（外部驱动/运维的「故意停留」申报）
 * 阶段无关的回收豁免申报——僵尸回收器跳过带 hold 的会话，防「故意停留」被误判真死。
 * POST /api/admin/virtual-learners/sessions/:sessionId/hold
 */
router.post('/sessions/:sessionId/hold', validateBody(holdBodySchema), async (req: Request, res, next) => {
  try {
    const { sessionId } = req.params;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 200) : 'external-driver-hold';
    const until = typeof req.body?.until === 'string' && !Number.isNaN(new Date(req.body.until).getTime())
      ? new Date(req.body.until).toISOString()
      : undefined;
    const session = await findSessionById(sessionId);
    if (!session) {
      return next(new NotFoundError('会话不存在'));
    }
    if (session.status !== 'running' && session.status !== 'created') {
      return next(new ConflictError(`会话状态为 ${session.status}，仅运行中/创建中可 hold`));
    }
    const hold = { by: 'admin', reason, ...(until ? { until } : {}), at: new Date().toISOString() };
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
router.post('/sessions/:sessionId/unhold', async (req: Request, res, next) => {
  try {
    const { sessionId } = req.params;
    const session = await findSessionById(sessionId);
    if (!session) {
      return next(new NotFoundError('会话不存在'));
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
