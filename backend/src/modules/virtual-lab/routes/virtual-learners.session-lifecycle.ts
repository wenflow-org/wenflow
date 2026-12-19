/**
 * 学习者与会话生命周期：画像归一 / 卡死与暂停口径 helper + 学习者 CRUD、统计、设置、会话详情与投影 token
 *
 * 由 modules/virtual-lab/routes/virtual-learners.ts 于 2026-10-19（issue #76）按声明簇纯搬移拆出（L113–L137、L149–L186、L1391–L2209）。
 * 契约不变：路由路径、注册顺序、中间件与处理器代码逐字未改；本文件只导出注册函数，
 * 由 virtual-learners.ts 在**同一个** router 实例上按原顺序调用（Express 顺序匹配语义与拆分前一致）。
 * 为保持逐行可 diff，搬移文本未重新缩进：register 函数体内的路由仍沿用原文件缩进（column 0）。
 */

import { type Router, type Request } from 'express';
import { z } from 'zod';
import type { goal_conversations } from '../../../services/db/prisma-client-types';
import { validateBody } from '../../../core/validation';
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
import { AppError, BadRequestError, NotFoundError, isAppError } from '../../../core/app-error';
import {
  parseStoryContext,
  buildSessionConversations,
  buildSessionBindings,
  buildSessionRuntime,
  buildSessionSummary,
} from './virtual-learners.projections';

import {
  normalizeVirtualLearnerProfileShape,
  resolvePersonalityTraitsFromProfile,
  staleThresholdAt,
  isTeachingPausedSession,
  clampBudgetValue,
  registerVirtualLearnerSessionViewRoutes,
} from './virtual-learners.session-views';

/**
 * POST / 创建虚拟学习者：name 必填语义（400 文案）保留在 handler；
 * 自由形态的 profile/概念/标签等字段不在 schema 里收紧类型，避免改变既有落库行为。
 */
const createVirtualLearnerBodySchema = z.object({
  name: z.string().optional(),
  profile: z.unknown().optional(),
  learningGoal: z.unknown().optional(),
  knowledgeLevel: z.unknown().optional(),
  knownConcepts: z.unknown().optional(),
  struggleConcepts: z.unknown().optional(),
  simulationPrompt: z.string().optional(),
  simulationModel: z.string().optional(),
  simulationTemperature: z.coerce.number().optional(),
  personalityTraits: z.unknown().optional(),
  tags: z.unknown().optional(),
  notes: z.string().optional(),
}).passthrough().prefault({});

/** PUT /settings：两个整数校验 400 文案由 handler 保留；其余设置（含 dateSimulation）透传。 */
const virtualLabSettingsBodySchema = z.object({
  virtualLearnerRpmLimit: z.number().int().optional(),
  autopilotConcurrencyLimit: z.number().int().optional(),
  dateSimulation: z.object({
    enabled: z.boolean().optional(),
    timezone: z.string().optional(),
    defaultPaceDaysPerAdvance: z.coerce.number().optional(),
    maxSimulatedDays: z.coerce.number().optional(),
    pauseOnIntervention: z.boolean().optional(),
    autoAdvanceEnabled: z.boolean().optional(),
    courseWeekdays: z.array(z.coerce.number()).optional(),
    lessonsPerDay: z.coerce.number().optional(),
  }).passthrough().optional(),
}).passthrough().prefault({});

/** PUT /:id：所有字段可选，且仅按 handler 既有 typeof 守卫决定是否更新。 */
const updateVirtualLearnerBodySchema = z.object({
  name: z.string().optional(),
  profile: z.unknown().optional(),
  learningGoal: z.unknown().optional(),
  knowledgeLevel: z.unknown().optional(),
  knownConcepts: z.unknown().optional(),
  struggleConcepts: z.unknown().optional(),
  simulationPrompt: z.string().optional(),
  simulationModel: z.string().optional(),
  simulationTemperature: z.coerce.number().optional(),
  personalityTraits: z.unknown().optional(),
  tags: z.unknown().optional(),
  notes: z.unknown().optional(),
  simulationBudget: z.unknown().optional(),
  runtimePrefs: z.unknown().optional(),
}).passthrough().prefault({});

/** POST /:id/start-session：故事选择可选；frictionBudget/autopilot 的 400 文案由 handler 保留。 */
const startSessionBodySchema = z.object({
  storyId: z.string().optional(),
  storyIndex: z.number().optional(),
  frictionBudget: z.string().optional(),
  autopilot: z.unknown().optional(),
  /** 分诊守门哨兵显式放行（仅 golden-eval / 手工评测）：普通开始运行不得传 true。 */
  allowTriageStory: z.boolean().optional(),
}).passthrough().prefault({});

export function registerSessionLifecycleRoutes(router: Router): void {
// ===== 原 virtual-learners.ts L1391–L2209 =====
/**
 * 创建虚拟用户
 * POST /api/admin/virtual-learners
 */
router.post('/', validateBody(createVirtualLearnerBodySchema), async (req: Request, res, next) => {
  try {
    const {
      name,
      profile,
      learningGoal,
      knowledgeLevel,
      knownConcepts,
      struggleConcepts,
      simulationPrompt,
      simulationModel,
      simulationTemperature,
      personalityTraits,
      tags,
      notes
    } = req.body;
    
    if (!name) {
      throw new BadRequestError('名称不能为空');
    }

    const normalizedLearningGoal = typeof learningGoal === 'string' ? learningGoal.trim() : '';
    const normalizedKnowledgeLevel = typeof knowledgeLevel === 'string' && knowledgeLevel.trim()
      ? knowledgeLevel.trim()
      : 'beginner';

    // 负荷画像字段层级归一（2026-09-23，I-13）：下游（simulation.path-phase / 负荷收紧）读 profile **顶层**
    // 的 availableTime / cognitiveLoadTolerance，但调用方常把整套人设塞进 personaSeed（presets.yaml 书写形状）
    // ⇒ 收紧静默失效。此处把 personaSeed 里的这两个字段抬到顶层（顶层已有则不覆盖），
    // 使两种写法都生效，避免"看起来配了低耐受、实际从未收紧"。
    const normalizedProfile = normalizeVirtualLearnerProfileShape(profile);
    const profileId = uuidv4();
    // 自建卡也要带 cardKey：没有 key 的卡会被「导出卡库」静默跳过（见 ensureCardKey 注释）。
    // 先定 id 再算 key，保证 key 与档案同生，且同一学习者恒得同一个 key。
    const profileWithCardKey = ensureCardKey(normalizedProfile, profileId, Array.isArray(tags) ? (tags as string[]) : []);
    // 显式顶层字段优先；否则从 personaSeed / profile 内提取，保证新建学习者不会丢 traits。
    const effectivePersonalityTraits = personalityTraits && typeof personalityTraits === 'object'
      ? personalityTraits as Record<string, unknown>
      : resolvePersonalityTraitsFromProfile(profileWithCardKey);

    const email = `virtual_${uuidv4().substring(0, 8)}@test.local`;
    // 虚拟学习者仅供系统编排使用，不提供可共享的登录凭据。
    const hashedPassword = await bcrypt.hash(randomBytes(32).toString('hex'), 10);
    
    const user = await createVirtualLearnerUser({
      data: {
        id: uuidv4(),
        email,
        name,
        password: hashedPassword,
        role: 'user',
        currentLevel: normalizedKnowledgeLevel || 'beginner',
        isAdmin: false,
        // 合成数据标记：生产统计（overview/stats 等）据此排除虚拟学习者
        isVirtualLearner: true,
        updatedAt: new Date()
      }
    });
    
    // student_baselines 已退役（2026-08 M1 认知负荷改造），虚拟学习者不再初始化 EMA 基线
    
    const virtualProfile = await createVirtualLearnerProfile({
      data: {
        id: profileId,
        userId: user.id,
        profile: JSON.stringify(profileWithCardKey),
        learningGoal: normalizedLearningGoal,
        knowledgeLevel: normalizedKnowledgeLevel,
        knownConcepts: knownConcepts ? JSON.stringify(knownConcepts) : null,
        struggleConcepts: struggleConcepts ? JSON.stringify(struggleConcepts) : null,
        simulationPrompt,
        simulationModel,
        simulationTemperature: simulationTemperature || 0.8,
        personalityTraits: effectivePersonalityTraits ? JSON.stringify(effectivePersonalityTraits) : null,
        tags: tags ? JSON.stringify(tags) : null,
        notes
      }
    });
    
    logger.info('创建虚拟用户成功', {
      userId: user.id,
      email,
      name,
      createdBy: req.user?.userId
    });
    
    res.json({
      success: true,
      data: {
        ...virtualProfile,
        email,
        profile: JSON.parse(virtualProfile.profile),
        knownConcepts: virtualProfile.knownConcepts ? JSON.parse(virtualProfile.knownConcepts) : [],
        struggleConcepts: virtualProfile.struggleConcepts ? JSON.parse(virtualProfile.struggleConcepts) : [],
        personalityTraits: virtualProfile.personalityTraits ? JSON.parse(virtualProfile.personalityTraits) : {},
        tags: virtualProfile.tags ? JSON.parse(virtualProfile.tags) : []
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('创建虚拟用户失败:', error);
    next(new AppError(asErrorLike(error).message || '创建虚拟用户失败', { status: 500, expose: true }));
  }
});

/**
 * 获取虚拟用户列表
 * GET /api/admin/virtual-learners
 */
router.get('/', async (req: Request, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.max(1, Math.min(1000, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;
    
    const [profiles, total] = await Promise.all([
      listProfilesWithSessionSamples(skip, limit),
      countProfiles()
    ]);

    // 全量口径聚合（P1-1/D3）：运行中/失败/卡死分区与状态条不再基于 50 条会话样本
    const profileIds = profiles.map(p => p.id);
    const staleBefore = staleThresholdAt();
    const [statusAgg, perProfileAgg, liveSessions, staleCandidates, pathAgg] = await Promise.all([
      getSessionStatusAggregates(),
      profileIds.length
        ? getPerProfileStatusAggregates(profileIds)
        : Promise.resolve([]),
      // 在跑/暂停/停滞的唯一输入（2026-10-21 口径统一）：非终态会话 + autopilot 状态 + 心跳
      profileIds.length
        ? findLiveSessionsByProfiles(profileIds)
        : Promise.resolve([]),
      findStaleSessionCandidates(staleBefore),
      // 每个画像的路径数（distinct learningPathId）：一个故事可衍生多条路径，同一路径的多次会话不重复计
      groupPathCountsByProfile(profileIds),
    ]);
    const countByStatus = (status: string) => statusAgg.find(s => s.status === status)?._count?._all ?? 0;
    const runningByProfile = new Map<string, number>();
    const failedByProfile = new Map<string, number>();
    // F20 口径对齐 /stats（2026-10-15）：系统失败与人为终止分桶输出（failedCount/abandonedCount），
    // 不再合并——合并口径下「1 次系统失败 + 10 次人为终止」与「11 次系统失败」读数相同，
    // 运营信号（人设被反复手动停）与工程信号（系统在坏）无法区分。
    const abandonedByProfile = new Map<string, number>();
    for (const agg of perProfileAgg) {
      const n = agg._count?._all ?? 0;
      if (agg.status === 'failed') {
        failedByProfile.set(agg.virtualProfileId, n);
      } else if (agg.status === 'abandoned') {
        abandonedByProfile.set(agg.virtualProfileId, n);
      }
    }
    /* 三档计数全部由 autopilot 状态推导（2026-10-21 口径统一）：
       running=有自动驾驶在推且心跳新鲜，paused=自动驾驶/课堂被停，stalled=在推但超阈值无写入。
       不再读 session.status——它只在新会话走完 goal+path 后才变 running，会把正在跑的会话报成已停止。 */
    const pausedByProfile = new Map<string, number>();
    const staleByProfile = new Map<string, number>();
    const phaseBySessionId = new Map<string, ReturnType<typeof classifySessionRunPhase>>();
    const inc = (m: Map<string, number>, key: string | null | undefined) => {
      if (!key) return;
      m.set(key, (m.get(key) ?? 0) + 1);
    };
    const stalledSessionIds = new Set<string>();
    /* 异常列的最后一次自动驾驶错误：取「非终态会话」全集（含 created 会话），
       不能只扫样本里 status='running' 的会话——会话在 goal/path 阶段是 created，
       自动驾驶在那一阶段失败（如渠道 503）时 status 永远不会变成 running，错误就丢了。
       与 findLiveSessionsByProfiles 同源，与逐画像三档分类口径一致。 */
    const liveErrorByProfile = collectAutopilotErrors(liveSessions);
    for (const s of liveSessions) {
      const phase = classifySessionRunPhase(s, staleBefore);
      phaseBySessionId.set(s.id, phase);
      if (phase === 'running') inc(runningByProfile, s.virtualProfileId);
      else if (phase === 'paused') inc(pausedByProfile, s.virtualProfileId);
      else if (phase === 'stalled') {
        inc(staleByProfile, s.virtualProfileId);
        stalledSessionIds.add(s.id);
      }
    }
    // 回收候选仍是全局清理口径（含从没开跑就放旧的 created 会话），与三档状态分开：一个是清理工具，一个是当下状态
    const staleTotal = staleCandidates.filter((s) => !isTeachingPausedSession(s.stageResults)).length;

    /* 路径数 = distinct learningPathId：故事是复杂情景，一次运行生成一条路径，一个故事可衍生多条。
       列表的「故事 / 路径」列和状态条口径都靠它把「多路径学习者」与「单路径」区分开。 */
    const pathCountByProfile = new Map<string, number>();
    for (const row of pathAgg) {
      if (!row.learningPathId) continue;
      pathCountByProfile.set(row.virtualProfileId, (pathCountByProfile.get(row.virtualProfileId) ?? 0) + 1);
    }
    
    /* 「进行中」列按路径归并后要写路径名：一个学习者可能有多条目标/路径，光有 id 读不出差异。
       一次查全页涉及的路径标题（活跃 + 历史都算），避免逐行查询。 */
    const involvedPathIds = new Set<string>();
    for (const p of profiles) {
      for (const s of (Array.isArray(p.sessions) ? p.sessions : []) as Array<{ learningPathId?: string | null }>) {
        if (s.learningPathId) involvedPathIds.add(String(s.learningPathId));
      }
    }
    const pathTitleById = new Map<string, string>(
      (await findLearningPathTitles([...involvedPathIds])).map((r) => [r.id, r.title])
    );

    const formattedProfiles = profiles.map(p => {
      const profileData = JSON.parse(p.profile || '{}');
      const storyPool = Array.isArray(profileData?.storyPool) ? profileData.storyPool : [];
      // 运行中信号：列表一屏回答「谁在跑、跑到哪个阶段」（阶段仍取会话样本，计数已全量聚合）
      const sessionSample = Array.isArray(p.sessions) ? p.sessions : [];
      /* 活跃/暂停样本直接沿用上面逐会话分类（phaseBySessionId，与 runningCount/pausedCount 全量聚合同源）。
         不能再自己按 `autopilot.status==='stopped'` 判：重启对账（VLAB-01）后非终态收敛为 stopped，
         历史数据还有旧对账的 idle + 进程重启…，两者都是「已暂停/可继续」。自判会让 runningSessionIds/
         pausedSessionIds 与计数两套口径（计数 paused=1、样本却即不在 running 也不在 paused）。 */
      const runningSessions = sessionSample.filter((s) => {
        const phase = phaseBySessionId.get(s.id);
        return phase === 'running' || phase === 'stalled';
      });
      const pausedSessions = sessionSample.filter((s) => phaseBySessionId.get(s.id) === 'paused');
      /* 2026-10-31 五轮评审 P8：活跃会话自动驾驶最后一次错误（如僵尸会话自动回收）透传列表，
         「异常」列与座舱日志同源；进程重启导致的「自动驾驶已中断」是预期态不算异常。
         2026-11-09：判据从「样本里的 running 会话」换成「非终态会话全集」——见 liveErrorByProfile。 */
      const activeError = liveErrorByProfile.get(p.id) ?? null;
      // 阶段进度（轴 B）：没有活跃会话时回落到最近一次会话（历史进度，前端标「最近」）。
      const latestSession = runningSessions[0] || pausedSessions[0] || sessionSample[0];
      const stageProgress = latestSession ? deriveRunProgress(latestSession) : null;
      /* 多活跃会话（2026-10-18 用户走查）：一个学习者可同时跑多条路径，列表不再只画第一条。
         运行在前、暂停在后；逐条标记是否无响应。activeRunTotal 用全量聚合数，
         与 activeRuns.length 的差即样本窗口外未展开的条数。 */
      const activeRuns = deriveActiveRuns(sessionSample, stalledSessionIds).map((r) => ({
        ...r,
        pathTitle: r.pathId ? pathTitleById.get(r.pathId) ?? null : null,
      }));
      /* 历史摘要按学习路径归并：没有活跃运行时，前端按「每条路径一行」显示最近一次运行；
         按会话取一条会把多路径学习者画成单线（见 deriveRecentRuns 注释）。 */
      const recent = deriveRecentRuns(sessionSample);
      const recentRuns = recent.runs.map((r) => ({
        ...r,
        pathTitle: r.pathId ? pathTitleById.get(r.pathId) ?? null : null,
      }));
      const activeRunTotal = (runningByProfile.get(p.id) ?? 0) + (pausedByProfile.get(p.id) ?? 0);
      // 日期模拟进度（只读）：优先会话时钟，其次画像级；供列表「模拟进度」列
      let simulation: { enabled: boolean; dayIndex: number; baseDate: string | null; autoAdvance: boolean } | null = null;
      {
        let sr: Record<string, unknown> = {};
        if (latestSession) {
          try { sr = JSON.parse(String(latestSession.stageResults || '{}')); } catch { /* 忽略 */ }
        }
        const clock = sr?.simulationClock || (profileData as Record<string, unknown>)?.simulationClock || null;
        if (clock && typeof clock === 'object') {
          const clockRecord = clock as Record<string, unknown>;
          simulation = {
            enabled: clockRecord.enabled === true,
            dayIndex: Number(clockRecord.dayIndex) || 0,
            baseDate: typeof clockRecord.baseDate === 'string' ? clockRecord.baseDate : null,
            autoAdvance: clockRecord.autoAdvance === true,
          };
        }
      }
      return {
        ...p,
        // 模板卡没有关联账号（users 为空）：按「没有」返回
        email: p.users?.email ?? null,
        userName: p.users?.name ?? null,
        profile: profileData,
        simulation,
        knownConcepts: p.knownConcepts ? JSON.parse(p.knownConcepts) : [],
        struggleConcepts: p.struggleConcepts ? JSON.parse(p.struggleConcepts) : [],
        personalityTraits: p.personalityTraits ? JSON.parse(p.personalityTraits) : {},
        tags: p.tags ? JSON.parse(p.tags) : [],
        /* 会话样本瘦身（2026-10-04 性能批，浏览器实测抓到）：样本的 stageResults 是列表
           响应 ~17.7MB 的主源（688 条样本合计 7.2MB 原文，JSON 转义后基本翻倍）——paused/
           阶段进度/模拟进度等派生字段均已由本路由全量聚合补齐；前端仅在旧缓存缺字段时兜底
           解析它（live.ts pausedFallback）。样本其余字段保留供一屏信号与兼容。 */
        sessions: sessionSample.map((s) => ({
          id: s.id,
          status: s.status,
          currentStage: s.currentStage,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
          completedTasks: s.completedTasks,
          totalTasks: s.totalTasks,
          goalConversationId: s.goalConversationId,
          learningPathId: s.learningPathId,
          currentTaskId: s.currentTaskId,
        })),
        sessionCount: p._count?.sessions ?? sessionSample.length,
        storyCount: storyPool.length,
        /* 首个故事名（2026-12-01）：列表「长期倾向」为空时用它回答「准备学什么」，
           不再显示「未设置目标」这类把倾向与目标混用的占位。 */
        firstStoryTitle: String((storyPool[0] as Record<string, unknown> | undefined)?.title || ''),
        /* 已生成的路径数（distinct learningPathId）：故事是复杂情景、路径是走出来的学习路线，
           一个故事可衍生多条路径，故与故事条数不等是正常状态 */
        pathCount: pathCountByProfile.get(p.id) ?? 0,
        runningCount: runningByProfile.get(p.id) ?? 0,
        // 已暂停自动驾驶的会话数（autopilot=stopped，会话数据保留）
        pausedCount: pausedByProfile.get(p.id) ?? 0,
        failedCount: failedByProfile.get(p.id) ?? 0,
        // F20：与 failedCount 分列的人为终止数（/stats 的 abandoned 同口径）
        abandonedCount: abandonedByProfile.get(p.id) ?? 0,
        stalledCount: staleByProfile.get(p.id) ?? 0,
        activeError,
        currentStage: runningSessions[0]?.currentStage || sessionSample[0]?.currentStage || null,
        runningSessionIds: runningSessions.map((s) => s.id),
        pausedSessionIds: pausedSessions.map((s) => s.id),
        // 阶段进度（轴 B）：Goal/Path/Learn 三态 + 任务进度（无活跃会话时 = 最近一次会话）
        stageProgress,
        /* 逐条活跃会话：前端「进行中」列按行渲染多路径；无活跃行时为空数组 */
        activeRuns,
        activeRunTotal,
        /* 无活跃运行时的历史摘要：按学习路径归并，每条路径只取最近一次运行 */
        recentRuns,
        recentRunTotal: recent.total,
      };
    });

    const sessionStats = {
      created: countByStatus('created'),
      running: countByStatus('running'),
      failed: countByStatus('failed'),
      abandoned: countByStatus('abandoned'),
      completed: countByStatus('completed'),
      total: statusAgg.reduce((a, s) => a + (s._count?._all ?? 0), 0)
    };
    // 自动驾驶全局并发（配额条数据：used=内存运行中会话数，limit=env 可配上限）
    const autopilotConcurrency = autopilotService.getConcurrencyStats();

    res.json({
      success: true,
      data: {
        profiles: formattedProfiles,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        },
        sessionStats,
        autopilotConcurrency,
        staleCount: staleTotal,
        reclaimThresholdMs: virtualSessionReclaimService.getThresholdMs()
      }
    });
  } catch (error) {
    logger.error('获取虚拟用户列表失败:', error);
    next(new AppError(asErrorLike(error).message || '获取虚拟用户列表失败', { status: 500, expose: true }));
  }
});

/**
 * 虚拟实验运行统计（A5）：总会话/完成/failed/卡死/平均时长/完成率/失败率
 * GET /api/admin/virtual-learners/stats
 * 全量聚合口径（非列表 50 条样本）；卡死阈值与 reclaim 服务同源（VLAB_STALE_SESSION_HOURS）。
 * 注意：必须注册在 GET /:id 之前（Express 顺序匹配，避免 'stats' 被当作 profile id）。
 */
router.get('/stats', async (req: Request, res, next) => {
  try {
    const staleBefore = staleThresholdAt();
    const [statusAgg, profileCount, staleSessions, terminalSessions, todayVirtualCalls, liveAll] = await Promise.all([
      getSessionStatusAggregates(),
      countProfiles(),
      findStaleSessionsForStats(staleThresholdAt()),
      findTerminalSessions(),
      // 今日虚拟/测试账号调用数（agent_call_logs）；仿真看板核心指标，与总览页真实口径互斥
      countTodayVirtualAgentCalls(),
      // 2026-10-21 口径统一：running/paused 由 autopilot 状态推导，与列表逐画像同一分类器
      findLiveSessionsAll()
    ]);

    const countByStatus = (status: string) => statusAgg.find(s => s.status === status)?._count?._all ?? 0;
    const total = statusAgg.reduce((a, s) => a + (s._count?._all ?? 0), 0);
    const completed = countByStatus('completed');
    const failed = countByStatus('failed');
    const abandoned = countByStatus('abandoned');
    const created = countByStatus('created');
    // 与列表同式：running / paused 都由 autopilot 状态判定（不再用 status='running' 的条数）
    let running = 0;
    let paused = 0;
    for (const s of liveAll) {
      const phase = classifySessionRunPhase(s, staleBefore);
      if (phase === 'running') running++;
      else if (phase === 'paused') paused++;
    }

    // 卡死口径与 reclaim 服务同源：管理员暂停的会话无写入是预期行为，不算卡死
    const staleCandidates = staleSessions.filter((s) => !isTeachingPausedSession(s.stageResults));
    const staleCount = staleCandidates.length;
    const maxStaleMins = staleCandidates.length
      ? Math.max(0, Math.round(Math.max(...staleCandidates.map(s => Date.now() - new Date(s.updatedAt).getTime())) / 60000))
      : 0;

    let avgDurationMs = 0;
    if (terminalSessions.length) {
      const totalMs = terminalSessions.reduce((sum, s) => {
        const end = new Date(s.updatedAt).getTime();
        const start = new Date(s.createdAt).getTime();
        return Number.isFinite(end) && Number.isFinite(start) && end >= start ? sum + (end - start) : sum;
      }, 0);
      avgDurationMs = Math.round(totalMs / terminalSessions.length);
    }

    res.json({
      success: true,
      data: {
        profileCount,
        totalSessions: total,
        created,
        running,
        // 已暂停（autopilot=stopped）的会话数：running 已不含它们，单独给出便于对账
        paused,
        failed,
        abandoned,
        completed,
        completionRate: total > 0 ? Math.round((completed / total) * 100) : 0,
        // 拍板 2026-08-21：失败口径拆分——failed 只承载系统/上游失败，
        // abandoned 承载人为终止（管理员止停/批量终止/僵尸回收/学习者放弃）
        systemFailureRate: total > 0 ? Math.round((failed / total) * 100) : 0,
        humanTerminatedRate: total > 0 ? Math.round((abandoned / total) * 100) : 0,
        failureRate: total > 0 ? Math.round(((failed + abandoned) / total) * 100) : 0,
        staleCount,
        maxStaleMins,
        avgDurationMs,
        reclaimThresholdMs: virtualSessionReclaimService.getThresholdMs(),
        // 今日虚拟/测试账号调用数（仿真看板；总览页真实口径之外的"另一半"）
        todayCalls: todayVirtualCalls
      }
    });
  } catch (error) {
    logger.error('获取虚拟实验运行统计失败:', error);
    next(new AppError(asErrorLike(error).message || '获取虚拟实验运行统计失败', { status: 500, expose: true }));
  }
});

/**
 * 获取虚拟用户详情
 * GET /api/admin/virtual-learners/:id
 */
/**
 * 虚拟学习者专属运行设置（RPM 等）。必须定义在 `/:id` 之前，否则会被当作画像 id。
 * GET 返回设置 + 当前限流器运行态；PUT 更新并即时生效；与「平台全局 RPM」相互独立。
 */
router.get('/settings', async (_req: Request, res, next) => {
  try {
    const settings = await getVirtualLabSettings();
    const stats = getRpmLimitStats();
    res.json({ success: true, data: { settings, rpm: stats.virtualLearner } });
  } catch (error) {
    logger.error('读取虚拟学习者设置失败:', error);
    next(new AppError(asErrorLike(error).message || '读取虚拟学习者设置失败', { status: 500, expose: true }));
  }
});

router.put('/settings', validateBody(virtualLabSettingsBodySchema), async (req: Request, res, next) => {
  try {
    const body = req.body || {};
    if (body.virtualLearnerRpmLimit !== undefined && !Number.isInteger(body.virtualLearnerRpmLimit)) {
      throw new BadRequestError('virtualLearnerRpmLimit 必须是整数');
    }
    if (body.autopilotConcurrencyLimit !== undefined && !Number.isInteger(body.autopilotConcurrencyLimit)) {
      throw new BadRequestError('autopilotConcurrencyLimit 必须是整数');
    }
    const settings = await updateVirtualLabSettings(body);
    await applyRpmLimitsFromSettings().catch(() => undefined);
    // 并发上限立即回填自动驾驶闸门（免等 30s 设置缓存，运营改完即时生效）
    autopilotService.setConcurrencyLimit(settings.autopilotConcurrencyLimit);
    const stats = getRpmLimitStats();
    res.json({ success: true, data: { settings, rpm: stats.virtualLearner } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('更新虚拟学习者设置失败:', error);
    next(new AppError(asErrorLike(error).message || '更新虚拟学习者设置失败', { status: 500, expose: true }));
  }
});

router.get('/:id', async (req: Request, res, next) => {
  try {
    const { id } = req.params;
    
    const profile = await findProfileDetail(id);
    
    if (!profile) {
      throw new NotFoundError('虚拟用户不存在');
    }

    const { profileData } = await ensureProfileStoryPool(profile);

    // 日志子表水合（列表摘要 roundCount/会话数依赖 logs 字段）
    await Promise.all(
      (Array.isArray(profile.sessions) ? (profile.sessions as VirtualSessionRow[]) : []).map(
        (session) => hydrateVirtualSessionLogsField(session)
      )
    );

    res.json({
      success: true,
      data: {
        ...profile,
        // 模板卡没有关联账号（users 为空）：按「没有」返回
        email: profile.users?.email ?? null,
        userName: profile.users?.name ?? null,
        profile: profileData,
        knownConcepts: profile.knownConcepts ? JSON.parse(profile.knownConcepts) : [],
        struggleConcepts: profile.struggleConcepts ? JSON.parse(profile.struggleConcepts) : [],
        personalityTraits: profile.personalityTraits ? JSON.parse(profile.personalityTraits) : {},
        tags: profile.tags ? JSON.parse(profile.tags) : [],
        sessions: Array.isArray(profile.sessions) ? profile.sessions.map((session: VirtualSessionRow) => buildSessionSummary(session)) : []
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('获取虚拟用户详情失败:', error);
    next(new AppError(asErrorLike(error).message || '获取虚拟用户详情失败', { status: 500, expose: true }));
  }
});

/**
 * 更新虚拟用户画像
 * PUT /api/admin/virtual-learners/:id
 */
router.put('/:id', validateBody(updateVirtualLearnerBodySchema), async (req: Request, res, next) => {
  try {
    const { id } = req.params;
    
    const profile = await findProfileById(id);
    
    if (!profile) {
      throw new NotFoundError('虚拟用户不存在');
    }
    
    // 改的是关联账号的用户名；模板卡没有关联账号（userId 为空），明确拒绝而不是拿 null 去查。
    // 必须在进锁之前判定：锁回调的返回值是更新后的档案，不能在里面 return 响应。
    const wantsRename = typeof req.body.name === 'string' && req.body.name.trim().length > 0;
    if (wantsRename && !profile.userId) {
      throw new BadRequestError('该档案没有关联账号（模板卡），无法修改用户名');
    }
    const renameTo = wantsRename ? profile.userId : null;

    // #170：画像 profile 是整包 JSON 读改写，且与课后记忆回写共用同一行（后者的临界区是
    // `vlab-profile:<userId>`）。锁外读旧包再整包写回会静默回滚同期写入的
    // knownConcepts / recentCompleted / selfAssessmentAccuracy，故把「读→合并→写」整体
    // 放进同一把锁，并在锁内重新读取画像作为合并 base。
    const updated = await withKeyedLock(`vlab-profile:${profile.userId}`, async () => {
      const current = (await findProfileById(id)) || profile;
      const updateData: Record<string, unknown> = {};
    
    if (req.body.profile) {
      const existingProfile = parseJson<Record<string, unknown>>(current.profile, {});
      updateData.profile = JSON.stringify({ ...existingProfile, ...req.body.profile });
      // A1：profile 里带了 traits（personaSeed 形状或顶层）就同步到列，避免只改 JSON 列永远为空。
      if (!req.body.personalityTraits) {
        const traitsFromIncoming = resolvePersonalityTraitsFromProfile(req.body.profile);
        if (traitsFromIncoming) updateData.personalityTraits = JSON.stringify(traitsFromIncoming);
      }
    }
    if (renameTo) {
      await updateUserName(renameTo, req.body.name.trim());
    }
      // learningGoal 的产品语义已降为可选长期倾向；请求显式携带空串时也要允许清空。
      if (typeof req.body.learningGoal === 'string') updateData.learningGoal = req.body.learningGoal.trim();
      if (req.body.knowledgeLevel) updateData.knowledgeLevel = req.body.knowledgeLevel;
      if (req.body.knownConcepts) updateData.knownConcepts = JSON.stringify(req.body.knownConcepts);
      if (req.body.struggleConcepts) updateData.struggleConcepts = JSON.stringify(req.body.struggleConcepts);
      if (req.body.simulationPrompt) updateData.simulationPrompt = req.body.simulationPrompt;
      if (req.body.simulationModel) updateData.simulationModel = req.body.simulationModel;
      if (req.body.simulationTemperature) updateData.simulationTemperature = req.body.simulationTemperature;
      if (req.body.personalityTraits) updateData.personalityTraits = JSON.stringify(req.body.personalityTraits);
      if (req.body.tags) updateData.tags = JSON.stringify(req.body.tags);
      if (req.body.notes) updateData.notes = req.body.notes;
      // simulationBudget 写入 profile JSON（以虚拟学习者为单位的 LLM 重试预算）
      // 注意：与 runtimePrefs 共用同一 profile JSON，必须从同一 base 叠加，避免相互覆盖
      let nextProfileJson = current.profile;
      if (req.body.simulationBudget) {
        const base = parseJson<Record<string, unknown>>(nextProfileJson, {});
        const existingBudget = (base.simulationBudget || {}) as Record<string, unknown>;
        const newBudget = { ...existingBudget, ...req.body.simulationBudget };
        // 钳制数值范围（与前端输入框 min/max 一致），防止手误写入超大值导致近无限重试
        newBudget.maxRetriesPerStep = clampBudgetValue(newBudget.maxRetriesPerStep, 8, 1, 20);
        newBudget.maxRetriesTotal = clampBudgetValue(newBudget.maxRetriesTotal, 600, 1, 1000);
        // 保留已消耗的 consumedRetries（不能被前端覆盖）
        newBudget.consumedRetries = existingBudget.consumedRetries || 0;
        nextProfileJson = JSON.stringify({ ...base, simulationBudget: newBudget });
      }
      // runtimePrefs 写入 profile JSON（虚拟人运行偏好：每课回合上限 / 默认难度；
      // 新会话创建时作为 simulationConfig 初始值，三级驾驶舱可临时覆盖）
      if (req.body.runtimePrefs && typeof req.body.runtimePrefs === 'object') {
        const base = parseJson<Record<string, unknown>>(nextProfileJson, {});
        const existingPrefs = (base.runtimePrefs || {}) as Record<string, unknown>;
        const newPrefs: Record<string, unknown> = { ...existingPrefs, ...req.body.runtimePrefs };
        if (Number.isFinite(Number(newPrefs.turnCapPerLesson))) {
          newPrefs.turnCapPerLesson = Math.min(100, Math.max(1, Math.round(Number(newPrefs.turnCapPerLesson))));
        }
        if (newPrefs.frictionBudget !== undefined) {
          const friction = String(newPrefs.frictionBudget);
          newPrefs.frictionBudget = (SIMULATION_FRICTION_BUDGETS as readonly string[]).includes(friction) ? friction : 'normal';
        }
        nextProfileJson = JSON.stringify({ ...base, runtimePrefs: newPrefs });
      }
      if (nextProfileJson !== current.profile) updateData.profile = nextProfileJson;
    
      return updateProfileFields(id, updateData);
    });
    
    res.json({
      success: true,
      data: {
        ...updated,
        profile: JSON.parse(updated.profile || '{}'),
        knownConcepts: updated.knownConcepts ? JSON.parse(updated.knownConcepts) : [],
        struggleConcepts: updated.struggleConcepts ? JSON.parse(updated.struggleConcepts) : [],
        personalityTraits: updated.personalityTraits ? JSON.parse(updated.personalityTraits) : {},
        tags: updated.tags ? JSON.parse(updated.tags) : []
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('更新虚拟用户画像失败:', error);
    next(new AppError(asErrorLike(error).message || '更新虚拟用户画像失败', { status: 500, expose: true }));
  }
});

/**
 * 删除虚拟用户（R3 级联：会话/教学记录/路径/evidence/projections/日志一并清理 + 审计）
 * DELETE /api/admin/virtual-learners/:id
 * 保护：仅 isVirtualLearner 用户可删（真实用户 409）；级联清单写 admin_audit_logs。
 */
router.delete('/:id', async (req: Request, res, next) => {
  try {
    const { id } = req.params;
    /* 删除前先叫停该学习者的活跃运行（撤租约 + 停自动驾驶）——见 stopLiveRunsForProfile：
       级联删除不给内存里的循环任何通知，删完它还会占并发额度、继续调模型。 */
    const stoppedRuns = await stopLiveRunsForProfile(id).catch((error) => {
      logger.warn('[virtual-learners] 删除前叫停活跃运行失败（不阻断删除）', {
        profileId: id,
        error: error instanceof Error ? error.message : String(error)
      });
      return 0;
    });
    const manifest = await virtualCleanupService.cascadeDeleteProfile(id, {
      adminId: req.user?.userId ?? null,
      adminName: req.user?.email ?? null
    });

    logger.info('删除虚拟用户成功', {
      profileId: id,
      userId: manifest.userId,
      deletedSessions: manifest.virtualSessions.length,
      deletedTeachingSessions: manifest.teachingSessions,
      stoppedRuns,
      deletedBy: req.user?.userId
    });

    res.json({
      success: true,
      message: '虚拟用户已删除',
      data: { cleanup: manifest }
    });
  } catch (error) {
    const err = asErrorLike(error);
    if (err.code === 'VIRTUAL_PROFILE_REAL_USER_PROTECTED') {
      logger.warn('拒绝删除非虚拟学习者', {
        profileId: req.params.id,
        operatorId: req.user?.userId ?? null
      });
      return next(new AppError(err.message || '删除虚拟用户失败', {
        status: 409,
        code: 'VIRTUAL_PROFILE_REAL_USER_PROTECTED'
      }));
    }
    if (err.code === 'VIRTUAL_PROFILE_NOT_FOUND') {
      return next(new NotFoundError(err.message));
    }
    logger.error('删除虚拟用户失败:', error);
    next(new AppError(err.message || '删除虚拟用户失败', { status: 500, expose: true }));
  }
});

/**
 * 启动模拟会话
 * POST /api/admin/virtual-learners/:id/start-session
 */
router.post('/:id/start-session', validateBody(startSessionBodySchema), async (req: Request, res, next) => {
  try {
    const { id } = req.params;
    const { storyId, storyIndex, frictionBudget, autopilot: autopilotOption, allowTriageStory } = req.body || {};
    if (frictionBudget && !SIMULATION_FRICTION_BUDGETS.includes(frictionBudget)) {
      throw new BadRequestError('frictionBudget 不合法');
    }
    const autopilotChoice = parseSessionAutopilotOption(autopilotOption);
    if (autopilotChoice.error) {
      throw new BadRequestError(autopilotChoice.error);
    }
    const session = await createSessionForProfile(id, {
      storyId,
      storyIndex,
      frictionBudget,
      ...(allowTriageStory === true ? { allowTriageStory: true } : {}),
    });
    if (!session) {
      throw new NotFoundError('虚拟用户不存在');
    }
    /* 2026-10-21 口径统一：「运行」= 建会话 + 立刻开自动驾驶。
       此前只建会话（status=created）就返回，前端再跳画像页——列表里这一行仍是「已停止」，
       点完像什么都没发生。现在建完就开跑（并发满会进排队，不算失败）。
       2026-10-26：autopilot='off' 时只建会话（驾驶舱可随时手动启动）。 */
    const autopilot = await startSessionAutopilot(session.id, autopilotChoice.skip);
    res.json({ success: true, data: { ...session, autopilot } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    const err = asErrorLike(error);
    const status = Number(err.status) || 500;
    if (status >= 500) logger.error('启动模拟会话失败:', error);
    next(new AppError(err.message || '启动模拟会话失败', {
      status,
      ...(err.code ? { code: String(err.code) } : {}),
      expose: true,
    }));
  }
});

registerVirtualLearnerSessionViewRoutes(router);
}
