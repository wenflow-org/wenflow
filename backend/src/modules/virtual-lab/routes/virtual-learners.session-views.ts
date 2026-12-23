import { type Router, type Request } from 'express';
import { z } from 'zod';
import type { goal_conversations } from '../../../services/db/prisma-client-types';
import { validateBody } from '../../../core/validation';
import { AppError, BadRequestError, NotFoundError } from '../../../core/app-error';
import { randomUUID as uuidv4 } from 'crypto';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { findProfileById, findProfileDetail, findProfileForProjectionToken, updateProfileFields, updateUserName, createVirtualLearnerUser, createVirtualLearnerProfile, listProfilesWithSessionSamples, countProfiles, groupPathCountsByProfile, findLearningPathTitles } from '../services/virtual-learner-profile.repo';
import { deriveActiveRuns, deriveRecentRuns, deriveRunProgress } from '../services/virtual-run-progress';
import { findSessionWithProfileAndUser, findGoalConversationById, getSessionStatusAggregates, getPerProfileStatusAggregates, findStaleSessionsByProfiles, findStaleSessionCandidates, findStaleSessionsForStats, findLiveSessionsByProfiles, findLiveSessionsAll, findTerminalSessions, countTodayVirtualAgentCalls } from '../services/virtual-session.repo';
import { hydrateSessionLogsField as hydrateVirtualSessionLogsField } from '../../../services/platform/virtual-session-log-store';
import { logger } from '../../../utils/logger';
import { withKeyedLock } from '../../../utils/keyed-lock';
import { teachingSessionRepository } from '../../../services/ai-teaching/TeachingSessionRepository';
import { findTeachingSessionsByPathId } from '../../../services/admin/session-console.repo';
import { teachingSessionHistoryOf } from '../../../services/admin/session-console.history';
import { signProjectionToken } from '../../../utils/projection-token';
import { autopilotService } from '../../../modules/virtual-lab/autopilot.service';
import { parseSessionAutopilotOption, startSessionAutopilot } from '../../../modules/virtual-lab/session-autopilot';
import { classifySessionRunPhase, collectAutopilotErrors } from '../services/session-run-phase';
import { countSessionAiCalls, mergeSessionAiCalls, teachingSessionIdsFromStageResults } from '../services/session-ai-calls';
import { virtualSessionReclaimService } from '../../../modules/virtual-lab/session-reclaim.service';
import { simulatedDayService } from '../services/simulated-day.service';
import { resolveSessionBudget } from '../../../modules/virtual-lab/session-budget';
import { getVirtualLabSettings, updateVirtualLabSettings } from '../services/virtual-lab-settings.service';
import { applyRpmLimitsFromSettings, getRpmLimitStats } from '../../../services/agents/rpm-limit-config.service';
import { virtualCleanupService } from '../services/virtual-cleanup.service';
import { stopLiveRunsForProfile } from './virtual-learners.assisted-shared';
import { ensureCardKey } from '../services/card-import.service';
import { safeJsonParse } from '../../../utils/safe-json';
import type { SimulationLogEntry } from '../coordinators/simulation.types';
import type { StageResults, VirtualSessionRow } from '../../../modules/virtual-lab/vlab-types';
import { asErrorLike } from '../../../modules/virtual-lab/vlab-types';
import { parseJson, ensureProfileStoryPool, createSessionForProfile, SIMULATION_FRICTION_BUDGETS } from '../../../modules/virtual-lab/session-factory';
import {
  parseStoryContext,
  buildSessionConversations,
  buildSessionBindings,
  buildSessionRuntime,
  buildSessionSummary,
} from './virtual-learners.projections';
import { requireUser } from '../../../middleware/require-user';

/**
 * POST /:id/projection-token 请求体：可选绑定故事/会话；scope 仅 'full' 生效，其余回落 dashboard
 * （与既有三元表达式一致，不在此收紧）。
 */
const projectionTokenBodySchema = z.object({
  storyId: z.string().optional(),
  virtualSessionId: z.string().optional(),
  scope: z.string().optional(),
}).passthrough().prefault({});

// ===== 原 virtual-learners.ts L113–L137 =====
/**
 * 负荷画像字段层级归一（I-13，2026-09-23）：
 * 下游（simulation.path-phase / 负荷收紧）只读 profile **顶层**的 availableTime / cognitiveLoadTolerance。
 * 创建 VL 时人设常塞进 personaSeed（presets.yaml 书写形状） ⇒ 后者静默失效。
 * 本函数：两处都查，顶层优先；顶层缺失时从 personaSeed 提升，避免"配了低耐受但从未收紧"。
 * 调用方对 `POST /` 创建时的 profile 调用即可，不影响已存储的数据（读侧见 resolveLearnerLoadProfile）。
 */
export function normalizeVirtualLearnerProfileShape(profile: unknown): Record<string, unknown> {
  const data = profile && typeof profile === 'object' ? { ...(profile as Record<string, unknown>) } : {};
  const nested = (data.personaSeed && typeof data.personaSeed === 'object'
    ? data.personaSeed
    : {}) as Record<string, unknown>;

  const TOLERANCE_KEYS = ['availableTime', 'cognitiveLoadTolerance'] as const;
  for (const key of TOLERANCE_KEYS) {
    if (typeof data[key] !== 'string' || !data[key]) {
      const fallback = typeof nested[key] === 'string' ? nested[key] : null;
      if (fallback) {
        data[key] = fallback;
        logger.info('[vl-create] I-13 归一：将 personaSeed 中的负荷字段提升到 profile 顶层', { field: key });
      }
    }
  }
  return data;
}

/**
 * A1（2026-11-21）：personalityTraits 是独立列，模拟器只读列。
 * 创建/更新请求常把整套人设放在 `personaSeed` 里，或直接放在 `profile.personalityTraits`；
 * 这里把两种形状都收出来，供调用方写列。列本身仍是权威源（读侧 parseProfileData 再兜底）。
 */
export function resolvePersonalityTraitsFromProfile(profile: unknown): Record<string, unknown> | null {
  if (!profile || typeof profile !== 'object') return null;
  const data = profile as Record<string, unknown>;
  const direct = data.personalityTraits;
  const nested = data.personaSeed && typeof data.personaSeed === 'object'
    ? (data.personaSeed as Record<string, unknown>).personalityTraits
    : null;
  const candidate = direct && typeof direct === 'object' ? direct : nested;
  return candidate && typeof candidate === 'object' && Object.keys(candidate as object).length
    ? (candidate as Record<string, unknown>)
    : null;
}

// ===== 原 virtual-learners.ts L149–L186 =====
/** 卡死判定阈值（与 reclaim 服务同源：VLAB_STALE_SESSION_HOURS，默认 24h），保证「状态条卡死数 = 可回收清单数」 */
export function staleThresholdAt(): Date {
  return new Date(Date.now() - virtualSessionReclaimService.getThresholdMs());
}

/**
 * 管理员暂停的会话（teaching.paused=true）无写入是预期行为：
 * reclaim 服务会跳过（skippedPaused），此处统计口径同源排除，
 * 避免「卡死 N」徽章与回收 dryRun 清单不一致、暂停会话被误标卡死。
 */
export function isTeachingPausedSession(stageResults: string | null | undefined): boolean {
  try {
    const parsed = safeJsonParse<{ teaching?: { paused?: boolean } }>(String(stageResults || ''), {});
    return parsed?.teaching?.paused === true;
  } catch {
    return false;
  }
}

/**
 * 自动驾驶已停止（用户暂停）的会话。运行中口径的分界：这类会话不再算「进行中」、
 * 归入「已暂停」——列表逐画像与 /stats 全局必须同口径（F20 第二处，否则同名 running 两处不同值）。
 */
export function isAutopilotStoppedSession(stageResults: string | null | undefined): boolean {
  try {
    const parsed = safeJsonParse<{ autopilot?: { status?: string } }>(String(stageResults || ''), {});
    return parsed?.autopilot?.status === 'stopped';
  } catch {
    return false;
  }
}

/** 重试预算数值钳制：非法输入回退默认值，整数化并限制在 [min, max]（与前端输入框 min/max 一致） */
export function clampBudgetValue(value: unknown, fallback: number, min: number, max: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.round(numeric)));
}


export function registerVirtualLearnerSessionViewRoutes(router: Router): void {
/**
 * 获取模拟会话详情
 * GET /api/admin/virtual-sessions/:sessionId
 */
router.get('/sessions/:sessionId', async (req: Request, res, next) => {
  try {
    const { sessionId } = req.params;
    
    const session = await findSessionWithProfileAndUser(sessionId);

    if (!session) {
      return next(new NotFoundError('模拟会话不存在'));
    }

    // 日志子表水合：侧表权威的会话把 logs 字段覆写为侧表内容（旧会话原样读列）
    await hydrateVirtualSessionLogsField(session);

    let logs: SimulationLogEntry[] = [];
    try {
      logs = JSON.parse(session.logs || '[]');
    } catch {
      // ignore malformed logs payload
    }
    
    let stageResults: StageResults = {};
    try {
      stageResults = JSON.parse(session.stageResults || '{}');
    } catch {
      // ignore malformed stageResults payload
    }

    /* VLAB-03：黑盒自动运行不经 consumeAiCall 记账，runtimeStats.aiCalls 恒为 0，
       顶栏「AI 调用 0/不限」与真实 agent_call_logs 严重不符。详情响应按真实遥测
       （api-gateway 汇总行，按 sessionId / goalConversationId / 课堂 id / metadata.pathId 归属）
       投影出累计调用数；只读派生，不回写 stageResults，失败则保留原值不阻断详情。 */
    try {
      const aiCalls = await countSessionAiCalls({
        id: session.id,
        userId: session.userId,
        goalConversationId: session.goalConversationId,
        learningPathId: session.learningPathId,
        teachingSessionIds: teachingSessionIdsFromStageResults(stageResults),
        since: session.createdAt,
      });
      const runtimeStats = (stageResults.runtimeStats || {}) as Record<string, unknown>;
      const merged = mergeSessionAiCalls(runtimeStats.aiCalls, aiCalls);
      if (merged !== (Number(runtimeStats.aiCalls) || 0)) {
        stageResults.runtimeStats = { ...runtimeStats, aiCalls: merged };
      }
    } catch (error) {
      logger.warn('[virtual-learners] 会话 AI 调用次数对账失败（回退 stageResults 原值）', {
        sessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    let goalConversation: goal_conversations | null = null;
    if (session.goalConversationId) {
      goalConversation = await findGoalConversationById(session.goalConversationId);
    }

    /* 同路径课堂清单：控制台课程树凭 teachingSessionHistory 把每节课映射到课堂会话 id（点开已上完的课）。
       真实会话由 session-console 现算，虚拟会话此前只读 stageResults.teaching 里的这个字段——
       而逐课推进（start-learning 每课一调）会 removeStageResults:['teaching'] 重置该阶段，
       只会把重置前读到的旧值写回，于是列表恒空：已上完的课没有课堂 id，点它只会落到
       「从该课开始学习」。这里与真实会话同源补算（同一 mapper，形状不分叉）。 */
    if (session.learningPathId) {
      const teaching = (stageResults.teaching = stageResults.teaching || {});
      const pathHistory = teachingSessionHistoryOf(
        await findTeachingSessionsByPathId(session.learningPathId)
      );
      /* 路径清单按 startTime 取最近 20 条；延伸课的业务时间落在模拟日，可能被挤出。
         把 stageResults 里已登记的课堂（延伸课开课时写入）并回来，按 id 去重。 */
      const persistedHistory = Array.isArray(teaching.teachingSessionHistory)
        ? teaching.teachingSessionHistory
        : [];
      const seen = new Set(pathHistory.map((entry) => entry.teachingSessionId));
      teaching.teachingSessionHistory = [
        ...pathHistory,
        ...persistedHistory.filter((entry) => {
          const id = typeof entry?.teachingSessionId === 'string' ? entry.teachingSessionId : '';
          return id && !seen.has(id);
        }),
      ];
    }

    let teachingSession: Awaited<ReturnType<typeof teachingSessionRepository.getRuntimeSummaryById>> | null = null;
    const teachingSessionId = stageResults?.teaching?.teachingSessionId;
    if (typeof teachingSessionId === 'string' && teachingSessionId.trim()) {
      teachingSession = await teachingSessionRepository.getRuntimeSummaryById(teachingSessionId.trim());
    }

    const conversations = buildSessionConversations(session, logs, goalConversation);
    const runtime = buildSessionRuntime(session, teachingSession ?? undefined);
    const resolvedBudget = resolveSessionBudget({
      stageResults,
      profileData: JSON.parse(session.virtual_learner_profiles.profile || '{}')
    });
    
    res.json({
      success: true,
      data: {
        ...session,
        logs,
        stageResults,
        conversations,
        runtime,
        budget: resolvedBudget,
        bindings: buildSessionBindings(session),
        storyContext: parseStoryContext(session),
        profile: {
          ...session.virtual_learner_profiles,
          profile: JSON.parse(session.virtual_learner_profiles.profile || '{}'),
          // 模板卡没有关联账号（users 为空）：按「没有」返回
          email: session.virtual_learner_profiles.users?.email ?? null,
          userName: session.virtual_learner_profiles.users?.name ?? null
        }
      }
    });
  } catch (error) {
    logger.error('获取模拟会话详情失败:', error);
    next(new AppError(asErrorLike(error).message || '获取模拟会话详情失败', { status: 500, expose: true }));
  }
});

/**
 * GET /api/admin/virtual-learners/sessions/:sessionId/simulation-clock
 * 会话的模拟时钟（只读）：默认关（enabled=false，status='disabled'）。
 * 契约：doc/virtual-lab/VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md §三 ①。
 */
router.get('/sessions/:sessionId/simulation-clock', async (req: Request, res, next) => {
  try {
    const clock = await simulatedDayService.getSimulationClock(req.params.sessionId);
    if (!clock) {
      return next(new NotFoundError('会话不存在'));
    }
    res.json({ success: true, data: clock });
  } catch (error) {
    logger.error('读取模拟时钟失败:', error);
    next(new AppError(asErrorLike(error).message || '读取模拟时钟失败', { status: 500, expose: true }));
  }
});

/**
 * GET /api/admin/virtual-learners/sessions/:sessionId/day-timeline?from=&to=&baseDate=
 * 会话按天时间线（只读聚合）：负担/状态/干预/难度调整/温故额度/记忆，全部按 asOf 读回。
 * 数据源均为已落地读写缝（getAggregatedState / ReviewQuotaService / learner_evidence ...），不新增实体。
 */
router.get('/sessions/:sessionId/day-timeline', async (req: Request, res, next) => {
  try {
    const fromDay = req.query.from !== undefined ? Number(req.query.from) : undefined;
    const toDay = req.query.to !== undefined ? Number(req.query.to) : undefined;
    const baseDate = typeof req.query.baseDate === 'string' ? req.query.baseDate : undefined;
    if (fromDay !== undefined && !Number.isFinite(fromDay)) {
      return next(new BadRequestError('from 必须是数字'));
    }
    if (toDay !== undefined && !Number.isFinite(toDay)) {
      return next(new BadRequestError('to 必须是数字'));
    }
    const timeline = await simulatedDayService.getDayTimeline({
      sessionId: req.params.sessionId,
      baseDate,
      fromDay,
      toDay,
    });
    if (!timeline) {
      return next(new NotFoundError('会话不存在'));
    }
    res.json({ success: true, data: timeline });
  } catch (error) {
    logger.error('读取按天时间线失败:', error);
    next(new AppError(asErrorLike(error).message || '读取按天时间线失败', { status: 500, expose: true }));
  }
});

router.post('/:id/projection-token', validateBody(projectionTokenBodySchema), async (req: Request, res, next) => {
  try {
    const { id } = req.params;
    const operatorId = requireUser(req).userId;

    const profile = await findProfileForProjectionToken(id);

    if (!profile) {
      return next(new NotFoundError('虚拟用户不存在'));
    }
    // 投影令牌指向的是关联账号；模板卡没有关联账号（userId 为空），签不出有效的令牌
    if (!profile.userId) {
      return next(new BadRequestError('该档案没有关联账号（模板卡），无法创建前台投影 token'));
    }

    const token = signProjectionToken({
      targetUserId: profile.userId,
      sourceProfileId: profile.id,
      issuedByAdminId: operatorId,
      grantSource: 'virtual-learner',
      grantId: null,
      storyId: typeof req.body?.storyId === 'string' && req.body.storyId.trim() ? req.body.storyId.trim() : null,
      virtualSessionId: typeof req.body?.virtualSessionId === 'string' && req.body.virtualSessionId.trim() ? req.body.virtualSessionId.trim() : null,
      scope: req.body?.scope === 'full' ? 'full' : 'dashboard',
      type: 'projection'
    });

    res.json({
      success: true,
      data: {
        token,
        grantSource: 'virtual-learner',
        grantId: null,
        targetUserId: profile.userId,
        profileId: profile.id,
        // 关联账号行缺失时按「没有」返回
        userName: profile.users?.name ?? null,
        email: profile.users?.email ?? null,
        expiresIn: '30m'
      }
    });
  } catch (error) {
    logger.error('创建前台投影 token 失败:', error)
    next(new AppError(asErrorLike(error).message || '创建前台投影 token 失败', { status: 500, expose: true }))
  }
})
}
