// 用户路由
import express from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import {
  findCurrentUserProfile,
  findActivePathIdByUpdatedAt,
  updateUser,
  findUserForDeactivation,
  listUserAchievements,
  listUserTeachingSessions,
  listUserTeachingSessionsCalendar,
  findTeachingSessionLegacyEstimates,
  countUserTeachingSessions,
  findSubtasksByIds,
  listUserAgentLogsForGrouping,
  listUserAgentLogsForExport,
  listAgentLogModelRowsByTraceIds,
  listAgentLogModelRowsByPathIds,
  findUserAgentLogById,
  markOnboardingCompleted,
} from '../services/users/user.repo';
import type { AgentLogCollapsedRow, AgentLogGroupRow } from '../services/users/agent-log-grouping';
import type { TeachingSessionMessage } from '../services/ai-teaching/TeachingSessionRepository';
import {
  parseAgentLogGroupId,
  collapseAgentLogGroups,
  collectAgentLogTraceIds,
  collectAgentLogPathIds,
  buildAgentLogModelIndex,
  buildAgentLogModelIndexByPath,
  resolveAgentLogModel,
  agentLogGroupKeyOf,
} from '../services/users/agent-log-grouping';
import { rejectProjectionAccess } from '../middleware/projection-access.middleware';
import { learnerSnapshotRefreshService } from '../services/learner/LearnerSnapshotRefreshService';
import { getLevelFromXp } from '../services/learner/level.util';
import { normalizeSessionDurationMinutes } from '../services/learning/learning.helpers';
import { listUserListedAgentIds } from '../services/agents/agent-manifest.service';
import {
  buildCapabilityAgentMap,
  parseCapabilityTypeQuery,
} from '../services/users/capability-groups';
import { buildAgentLogCsv } from '../services/users/agent-log-csv';
import { normalizeTimeZone, parseDayKeyRange } from '../services/time/day-boundary';
import { loadTeachingMessagesForIds } from '../services/ai-teaching/teaching-session-message-store';
import { projectMessagesForClient, stripCheckpointAnswerKeys } from '../services/ai-teaching/teaching-checkpoint';
import { requireUser } from '../middleware/require-user';
import { validateBody } from '../core/validation';
import { AppError, BadRequestError, NotFoundError, UnauthorizedError } from '../core/app-error';

// 与 auth.service 等价的假哈希：密码比对失败时保持恒定时间，防时序探测
const INVALID_LOGIN_PASSWORD_HASH = '$2b$10$OAioDMuBkv4OiDj1OPaJse/r3xbZoGaxLWtBNBD6VSlBa5T4nwkdG';

const router = express.Router();

/**
 * PUT /me：name 可缺省（不传=不改），非空 / ≤64 / 字符集白名单与 handler 的 G8 校验同语义同文案。
 * 请求体本身可缺省，用 default({}) 保持空体可继续（不做任何更新）。
 */
const userProfileBodySchema = z.object({
  name: z.string({ error: 'name 必须为字符串' })
    .trim()
    .min(1, 'name 不能为空')
    .max(64, 'name 不能超过 64 字符')
    .regex(/^[\p{L}\p{N}_-]+$/u, '用户名仅支持字母、数字、下划线和连字符')
    .optional()
}).passthrough().prefault({});

/** POST /me/deactivate：password 必须是字符串；为空与密码比对仍由 handler 判定。 */
const userDeactivateBodySchema = z.object({
  password: z.string({
    error: (iss) => (iss.input === undefined ? '请输入密码以确认注销' : '请输入密码以确认注销')
  })
}).passthrough();

// capabilityType 的校验、合法键与「能力 → agent id 集合」的派生统一在
// services/users/capability-groups：能力筛选 = manifest 监控组全量成员（#218：与默认
// userListed 白名单解耦，否则 Profile 组无 userListed 成员时筛选恒空）。

function createAgentLogValidationError(message: string): AppError {
  return new AppError(message, { status: 400, code: 'VALIDATION_ERROR' });
}

/**
 * @param capabilityType 已经过 parseCapabilityTypeQuery 校验归一化的值（undefined = 不按能力筛）。
 *   不在这里再解析原始 query：分支只认合法键，未知值在路由层已被 400 拒绝。
 */
interface AgentLogRouteWhere {
  userId: string;
  agentId?: string | { in: string[] };
  success?: boolean;
  calledAt?: { gte?: Date; lte?: Date };
}

function buildAgentLogWhere(userId: string, query: express.Request['query'], capabilityType?: string): AgentLogRouteWhere {
  const agentId = query.agentId as string;
  const success = query.success as string;
  const includeSystem = query.includeSystem as string;
  const startDate = query.startDate as string;
  const endDate = query.endDate as string;
  const where: AgentLogRouteWhere = { userId };

  const capabilityAgents = buildCapabilityAgentMap();

  if (agentId && capabilityType) {
    // #247：两者同时下发时取交集。此前是 if / else-if，agentId 真值直接短路，
    // capabilityType 连读都不读（合法能力键被静默吞掉，既不交集也不 400），结果集
    // 退化成「只用 agentId」——前端两个下拉同时下发时，用户选的能力筛选完全不生效。
    // 交集为空即明确返回空集（Prisma `in: []`），而不是让 agentId 单独放行。
    const capabilitySet = capabilityAgents[capabilityType] || [];
    where.agentId = { in: capabilitySet.includes(agentId) ? [agentId] : [] };
  } else if (agentId) {
    where.agentId = agentId;
  } else if (capabilityType) {
    // #218：合法键必在 map 里，集合 = 该能力监控组的 manifest 全量成员（见
    // services/users/capability-groups——不再与 userListed 求交，否则 Profile 组
    // 无 userListed 成员时该筛选恒空，而库里确有 skill:profile-learning-predict 等日志）。
    where.agentId = { in: capabilityAgents[capabilityType] };
  } else if (includeSystem !== 'true') {
    // 默认「AI 任务记录」口径：只放行真实写日志的业务动作（manifest userListed）。
    // 不能用 userVisible：它表示「是否顶层编排器」——goal-agent/teaching-agent 被放行却全表
    // 0 行（真实调用记在 skill:goal-conversation / skill:teaching-turn 名下），默认视图结构性
    // 只剩 path-agent。也不能用「排除内部 skill」的黑名单：清单外的网关/历史 id 会漏进来，
    // 才需要 executionLayer 补丁。此处白名单同时天然排除 api-gateway / system-call / unknown。
    // #229：这条 else 分支是「不筛 agentId」的唯一出口前提——走到这里必然带白名单或能力集合，
    // 只有 includeSystem=true 才允许 where 不带 agentId（显式请求底层日志）。
    where.agentId = { in: listUserListedAgentIds() };
  }

  if (success !== undefined) {
    where.success = success === 'true';
  }

  if (startDate || endDate) {
    // 日期键按应用时区本地日解析（P0-3：此前 startDate 走 UTC 零点、endDate 走机器本地 23:59:59，
    // 起止口径不对称，UTC+8 用户 00:00–08:00 的记录会被整段漏掉）
    const range = parseDayKeyRange(startDate, endDate);
    where.calledAt = {};
    if (range.from) {
      where.calledAt.gte = range.from;
    }
    if (range.to) {
      where.calledAt.lte = range.to;
    }
  }

  return where;
}

const directUserSessionOnly = rejectProjectionAccess('投影视角不允许修改账户信息');

// 获取当前用户信息
router.get('/me', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;

    const user = await findCurrentUserProfile(userId);

    if (user?.deletedAt) {
      throw new UnauthorizedError('账号已被删除');
    }

    if (!user) {
      throw new NotFoundError('用户不存在');
    }

    // 计算用户等级（基于XP，单点公式 level.util）
    const calculatedLevel = getLevelFromXp(user.xp);

    const { deletedAt: _deletedAt, ...userPayload } = user;

    res.json({
      success: true,
      data: {
        ...userPayload,
        level: calculatedLevel,
        xpToNextLevel: (calculatedLevel * calculatedLevel * 100) - user.xp
      }
    });
  } catch (error) {
    next(error);
  }
});

router.get('/me/learner-center', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const requestedPathId = typeof req.query.pathId === 'string' ? req.query.pathId : undefined;
    let scope: 'global' | 'path' | 'teaching' =
      req.query.scope === 'path' || req.query.scope === 'teaching' ? req.query.scope : 'global';

    let pathId = requestedPathId;

    // 用户侧全局快照默认补一条活跃路径，避免账户页等入口误判为“暂无进行中路径”。
    if (!pathId && scope === 'global') {
      const activePath = await findActivePathIdByUpdatedAt(userId);

      pathId = activePath?.id;
      // #176-2：补了 active 路径就必须按 path 口径落键（与 listForAdmin 同口径：
      // `scope: anchored?.id ? 'path' : 'global'`），否则 buildKey 会写成 `global:<pathId>`
      // 的悬空行——列表读 `global:global` / `path:<pathId>`，这条行永远没人读。
      if (pathId) scope = 'path';
    }

    const snapshot = await learnerSnapshotRefreshService.refresh({
      userId,
      pathId,
      scope,
    });

    res.json({
      success: true,
      data: snapshot,
    });
  } catch (error) {
    next(error);
  }
});

// 更新用户信息
router.put('/me', directUserSessionOnly, validateBody(userProfileBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { name } = req.body;

    // G8：name 校验——非空、长度 ≤64、字符集白名单（与注册一致）；users.name 非唯一（仅 email 唯一），按设计不做重名校验
    const USERNAME_PATTERN = /^[\p{L}\p{N}_-]+$/u;
    let normalizedName: string | undefined;
    if (name !== undefined) {
      if (typeof name !== 'string') {
        throw new BadRequestError('name 必须为字符串');
      }
      const trimmed = name.trim();
      if (!trimmed) {
        throw new BadRequestError('name 不能为空');
      }
      if (trimmed.length > 64) {
        throw new BadRequestError('name 不能超过 64 字符');
      }
      if (!USERNAME_PATTERN.test(trimmed)) {
        throw new BadRequestError('用户名仅支持字母、数字、下划线和连字符');
      }
      normalizedName = trimmed;
    }

    const user = await updateUser({
      where: { id: userId },
      data: {
        ...(normalizedName ? { name: normalizedName } : {})
      },
      select: {
        id: true,
        email: true,
        name: true,
        xp: true,
        role: true,
        currentLevel: true,
        updatedAt: true
      }
    });

    res.json({
      success: true,
      data: user
    });
  } catch (error) {
    next(error);
  }
});

// 用户自助注销：密码确认后软删除本人账号（deletedBy 记本人），并吊销全部旧 JWT
router.post('/me/deactivate', validateBody(userDeactivateBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!password) {
      throw new BadRequestError('请输入密码以确认注销');
    }

    const user = await findUserForDeactivation(userId);
    if (!user || user.deletedAt) {
      throw new NotFoundError('账号不存在');
    }

    const isValid = await bcrypt.compare(password, user.password || INVALID_LOGIN_PASSWORD_HASH);
    if (!isValid) {
      throw new BadRequestError('密码不正确');
    }

    await updateUser({
      where: { id: userId },
      data: {
        deletedAt: new Date(),
        deletedBy: userId,
        // 递增 tokenVersion：注销后旧 JWT 立即失效（middleware 也会因 deletedAt 拒绝）
        tokenVersion: { increment: 1 }
      }
    });

    // 清除 HttpOnly Cookie
    res.clearCookie('wenflow_token', { httpOnly: true, sameSite: 'strict', path: '/' });

    res.json({
      success: true,
      data: { message: '账号已注销，感谢使用' }
    });
  } catch (error) {
    next(error);
  }
});
router.get('/me/achievements', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;

    const achievements = await listUserAchievements(userId);

    res.json({
      success: true,
      data: achievements,
      total: achievements.length
    });
  } catch (error) {
    next(error);
  }
});

// 获取用户学习会话历史
router.get('/me/sessions', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    // limit 钳制（1-500），防止无上限分页拉全表；上限对齐调用方——学习台 / 学习状态 /
    // 个人中心统一按「最近 500 条」拉取（不再给学习台单独加 90 天日期窗）。
    // 旧 100 上限与学习台 90 天窗会静默截断重度用户 / 超过 90 天的连续记录（2026-12-01 P2 收口）
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 100, 1), 500);
    const startDate = req.query.startDate as string;
    const endDate = req.query.endDate as string;
    // 可选 tz：调用方（学习历史月历）用浏览器本地日界取月，与列表/连续天数的客户端本地日归组同源；
    // 缺省/非法时退回应用时区（Asia/Shanghai）。
    const tz = normalizeTimeZone(req.query.tz) || undefined;
    // 排除 superseded（stale/failed 行被回收重开：无真实进展，openKey 被新会话接管），
    // 但保留 discarded —— 它是用户点「重新开始」后的旧会话，duration 是真实有效时长，属于学习记录。
    // 需要原始全量（含 superseded）时传 includeInternal=1。
    const includeInternal = req.query.includeInternal === '1' || req.query.includeInternal === 'true';

    // 构建查询条件
    const where: {
      userId: string;
      status?: { notIn: string[] };
      startTime?: { gte?: Date; lte?: Date };
    } = { userId };
    if (!includeInternal) {
      where.status = { notIn: ['superseded'] };
    }
    
    // 日期范围过滤：日期键按应用时区本地日解析（2026-10-31 走查 P0-3——
    // 此前 startDate 解析成 UTC 零点（本地 08:00）、endDate 用机器本地 23:59:59，
    // 导致「今天 54 分钟」与「本月 0 分钟」同页并存、月历一格不上色）。带 tz 时按调用方本地日。
    if (startDate || endDate) {
      const range = parseDayKeyRange(startDate, endDate, tz);
      where.startTime = {};
      if (range.from) {
        where.startTime.gte = range.from;
      }
      if (range.to) {
        where.startTime.lte = range.to;
      }
    }

    const skip = (Math.max(parseInt(req.query.page as string) || 1, 1) - 1) * limit;

    /* fields=calendar：学习台/学习状态/个人中心只按「日期 × durationMinutes × 次数」聚合。
       此前它们也拿整行：messages + teachingState + parsedState 让 500 条会话膨胀到 1.86MB，
       且每行都要 JSON.parse 一遍答案投影。这里读侧只取聚合列，响应不再下发课堂正文；
       只有「没有 duration 列」的少量会话才补水合消息/旧列，分钟口径与完整列表一致。 */
    if (req.query.fields === 'calendar') {
      const [sessions, total] = await Promise.all([
        listUserTeachingSessionsCalendar(where, skip, limit),
        countUserTeachingSessions(where)
      ]);
      const needIds = sessions
        .filter((session) => !(Number(session.duration) > 0))
        .map((session) => session.id);
      const [messagesById, legacyRows]: [
        Map<string, TeachingSessionMessage[] | null>,
        Array<{ id: string; messages: string | null; teachingState: string | null }>
      ] = needIds.length
        ? await Promise.all([
            loadTeachingMessagesForIds(needIds),
            findTeachingSessionLegacyEstimates(needIds)
          ])
        : [new Map<string, TeachingSessionMessage[] | null>(), []];
      const legacyById = new Map(legacyRows.map((row) => [row.id, row]));
      const calendarSessions = sessions.map((session) => {
        const legacy = legacyById.get(session.id);
        const hydratedMessages = messagesById.get(session.id) ?? legacy?.messages ?? null;
        const hydrated = {
          ...session,
          messages: hydratedMessages,
          teachingState: legacy?.teachingState ?? null
        };
        // 2026-12-02：无 duration 列、且没有任何消息的会话 = 空会话（开了就关/超时收束），
        // durationMinutes 记 0，不再让 startTime/endTime 的兜底把它算成 1 分钟并计入
        // 当日学习时长与连续学习天数。有 duration 列（>0）的历史行保持原口径。
        const hasMessageData = hydratedMessages !== null
          && hydratedMessages !== undefined
          && !(Array.isArray(hydratedMessages) && hydratedMessages.length === 0);
        const durationKnown = Number(session.duration) > 0;
        return {
          id: session.id,
          taskId: session.taskId,
          startTime: session.startTime,
          endTime: session.endTime,
          duration: session.duration,
          status: session.status,
          durationMinutes: !durationKnown && !hasMessageData
            ? 0
            : normalizeSessionDurationMinutes(hydrated)
        };
      });
      return res.json({ success: true, data: calendarSessions, total });
    }

    const sessions = await listUserTeachingSessions(where, skip, limit);

    // 全量总数（含日期过滤，与列表同 where）：供前端统计卡使用，避免分页后统计失真
    const total = await countUserTeachingSessions(where);

    const taskIds = Array.from(new Set(sessions.map((session) => session.taskId).filter(Boolean))) as string[];
    const tasks = taskIds.length > 0
      ? await findSubtasksByIds(taskIds)
      : [];

    const taskMap = new Map(tasks.map((task) => [task.id, task]));

    /* 时长同源（2026-10-31 复验）：无 duration 的会话（暂停/中止）此前在列表侧算 0 分钟，
       而 /learning/stats 侧会先水合旁表消息再估出真实分钟——同一节课两处不同
       （页头「累计 63 分钟」/ 本月卡「54 分钟」/ 列表那条显示「—」）。列表侧补同一份水合。 */
    const needMessages = sessions
      .filter((session) => !(Number(session.duration) > 0) && !session.messages)
      .map((session) => session.id);
    const messagesById = needMessages.length ? await loadTeachingMessagesForIds(needMessages) : null;
    const durationSessions = messagesById
      ? sessions.map((session) => (messagesById.has(session.id) ? { ...session, messages: messagesById.get(session.id) ?? session.messages } : session))
      : sessions;

    const enrichedSessions = durationSessions.map((session) => {
      const task = session.taskId ? taskMap.get(session.taskId) : null;
      let parsedState: unknown = null;

      if (session.teachingState) {
        try {
          parsedState = JSON.parse(session.teachingState);
        } catch {
          parsedState = null;
        }
      }

      // 检查点答案键绝不下发（#240）：本端点此前把整行 `...session` 原样下发，
      // `teachingState` 列（含 lastRuntimeEnvelope 里的模型原始输出）与 `messages` 列
      // （存量行 promptDebug 里的模型原始输出）都会把当下这道待答题的答案带给学习者。
      // `/detail` 修好后这里成了唯一剩下的 learner 明文出口（实测 19/39 会话命中）。
      // 注意 `...session` 会把原始字符串列一起带出去，因此必须在返回值里显式覆盖这两个字段。
      const safeState = parsedState ? stripCheckpointAnswerKeys(parsedState as Record<string, unknown> | null) : null;
      const safeMessages = (() => {
        const raw = session.messages;
        if (!raw) return raw;
        // 旁表水合后是数组，旧行是 JSON 字符串：两种形态都要过同一份投影
        const parsedMessages = Array.isArray(raw) ? raw : (() => {
          try {
            const value = JSON.parse(raw);
            return Array.isArray(value) ? value : null;
          } catch {
            return null;
          }
        })();
        if (!parsedMessages) return null;
        return JSON.stringify(projectMessagesForClient(parsedMessages));
      })();

      // 时长统一口径（与 /learning/stats、学习状态聚合同源）：优先 duration 列（已扣暂停/idle），
      // 无值才用 endTime−startTime 兜底并封顶 30 分钟。此前这里裸算 endTime−startTime 且不封顶，
      // 导致跨天未收束的会话把日历单日算成几千甚至两万分钟（如 25729 分钟）。
      const durationMinutes = normalizeSessionDurationMinutes(session);

      return {
        ...session,
        durationMinutes,
        taskTitle: task?.title || null,
        taskStatus: task?.status || null,
        estimatedMinutes: task?.estimatedMinutes || null,
        // 覆盖 `...session` 带出的原始字符串列（见上方答案键剥离注释）
        teachingState: safeState ? JSON.stringify(safeState) : null,
        messages: safeMessages,
        parsedState: safeState
      };
    });

    res.json({
      success: true,
      data: enrichedSessions,
      total
    });
  } catch (error) {
    next(error);
  }
});

/* 调用日志「会话折叠」视图（#214/#225）：列表 GET /me/agent-logs、导出 /me/agent-logs/export
   与详情 GET /me/agent-logs/:logId（组键分支）共用本函数；详情的真实主键分支不整批折叠，
   但复用同一条模型补全（collectAgentLogTraceIds + listAgentLogModelRowsByTraceIds +
   buildAgentLogModelIndex/resolveAgentLogModel，见 #245）。折叠的**单一事实源**是
   services/users/agent-log-grouping 的 collapseAgentLogGroups——去重 → 会话分组 → 组代表 →
   模型补全 → 排序全部由它完成，因此同一组键在三处的 groupCount/groupItems/model 逐字段一致。

   本函数只补一件事：服务把折叠组的 id 覆盖成合成组键（path:/goal:<convId>）后，组代表的真实
   主键不再可见，而前端「详情」用 `log.repLogId || log.id` 拉单条调用；故按代表行保留下来的
   身份字段（traceId/agentId/metadata）在同一批原始行里回查其主键。回查不到时留空，前端退回
   组键——组键详情由 #220 支持，功能不受影响。这里不做任何去重/分组/排序，不构成第二份折叠实现。

   #230：「可见集过滤」与「元数据补全」分开。rows 仍按白名单取（业务动作才该出现在默认列表），
   但模型名只写在 api-gateway 行的 metadata 上，而网关行不在白名单里、不在 rows 内。故按 rows
   已选中的 traceId 集合另发一次补数查询取网关行（listAgentLogModelRowsByTraceIds，不受白名单
   约束），只喂给折叠函数建模型索引——不进入展示/分组。
   #248：path: 组的代表行是无 traceId 的 path-agent 阶段流水，traceId 键在这批行上不存在；
   再按 rows 的 metadata.pathId 集合补一次网关行（listAgentLogModelRowsByPathIds），同一批
   补数行喂给 traceId 与 pathId 两条索引。 */
async function buildAgentLogView(userId: string, rows: AgentLogGroupRow[]): Promise<AgentLogCollapsedRow[]> {
  const [modelRows, pathModelRows] = await Promise.all([
    listAgentLogModelRowsByTraceIds(userId, collectAgentLogTraceIds(rows)),
    listAgentLogModelRowsByPathIds(userId, collectAgentLogPathIds(rows)),
  ]);
  const rowsById = new Map<string, AgentLogGroupRow>();
  for (const row of rows) {
    rowsById.set(String(row.id), row);
  }
  return collapseAgentLogGroups(rows, [...modelRows, ...pathModelRows]).map((group) => {
    const items = Array.isArray(group.groupItems) ? group.groupItems : [];
    // 单行/未归组的行：id 本身就是真实主键（服务只在折叠组上覆盖 id），无需补代表 id
    if (items.length === 0) return group;
    const rep = items
      .map((item) => rowsById.get(String(item.id)))
      .find((row) => row
        && String(row.traceId ?? '') === String(group.traceId ?? '')
        && String(row.agentId ?? '') === String(group.agentId ?? '')
        && String(row.metadata ?? '') === String(group.metadata ?? ''));
    return rep ? { ...group, repLogId: String(rep.id) } : group;
  });
}

// 获取用户 Agent 调用日志
router.get('/me/agent-logs', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    // limit 钳制（1-100），防止无上限分页拉全表
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 20, 1), 100);
    // #229：capabilityType 先校验（未知值 400 + 列出允许值），再进 where 构造；
    // 绝不把未识别的筛选键当「无筛选」放过去（那会退化成 includeSystem 级别的全量日志）。
    const capability = parseCapabilityTypeQuery(req.query.capabilityType);
    if (capability.error) return next(createAgentLogValidationError(capability.error));
    const where = buildAgentLogWhere(userId, req.query, capability.capabilityType);

    // #214 分页/总数须与「dedupe→会话折叠」后的组同口径：原始行数≠折叠组数。
    // 因此先取该用户全量（有上限）原始行，折叠成组后再对组做 slice/total。
    const logs = await listUserAgentLogsForGrouping(where);

    // #225：折叠管线单一事实源在 agent-log-grouping；列表/导出/详情共用同一个 buildAgentLogView，
    // 用同一条 buildAgentLogWhere 取数，两处 groupCount/groupItems/model 由构造保证一致。
    const sortedGroups = await buildAgentLogView(userId, logs);

    // total 与 logs 同口径：total = 折叠后的组数，分页切片也落在组上
    const total = sortedGroups.length;
    const pageLogs = sortedGroups.slice((page - 1) * limit, (page - 1) * limit + limit);

    res.json({
      success: true,
      data: {
        logs: pageLogs,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        }
      }
    });
  } catch (error) {
    next(error);
  }
});

// 导出日志
router.get('/me/agent-logs/export', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const format = (req.query.format as string) || 'json';
    // #229：导出口径与列表一致，同样拒绝未知 capabilityType（否则导出会绕过校验漏出全量日志）。
    const capability = parseCapabilityTypeQuery(req.query.capabilityType);
    if (capability.error) return next(createAgentLogValidationError(capability.error));
    const where = buildAgentLogWhere(userId, req.query, capability.capabilityType);

    // 2026-11-04：与列表同一折叠视图导出，避免页面记录数与导出记录数两套口径（12 vs 24）
    const logs = await buildAgentLogView(userId, await listUserAgentLogsForExport(where));

    if (format === 'csv') {
      // #251②：列与列表口径同源（含模型 / 折叠条数），时间统一 ISO 8601。
      // 此前是 7 列 + 原始 Date（toString 的本地化长串），与页面两套口径。
      const csv = buildAgentLogCsv(logs);

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename=agent-logs-${userId}.csv`);
      res.send(csv);
    } else {
      res.json({
        success: true,
        data: logs
      });
    }
  } catch (error) {
    next(error);
  }
});

// 获取单条日志详情。参数路由必须放在 /export 之后，避免把 export 当作 logId。
router.get('/me/agent-logs/:logId', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { logId } = req.params;

    // #220：列表把同一会话折叠成一条，`id` 是合成组键（`path:`/`goal:<conversationId>`），
    // 不是 agent_call_logs 主键，直接 findFirst 必然 404。这里用与列表**完全相同**的
    // 取数口径与折叠管线（同一个 buildAgentLogWhere + 同一个 buildAgentLogView，
    // 其折叠实现即 collapseAgentLogGroups），再从结果里取该组键，让列表返回的 id 稳定可详查。
    // #225：只共享 where 不够——列表的去重是跨会话的（key 不含会话），且模型名要从
    // 不带会话 id 的网关行补。任何一处单独实现都会让同一条折叠行的 groupCount /
    // groupItems / model 在列表与详情之间漂移，因此折叠只保留一份实现。
    // #229：详情（组键与真实主键两条分支）都带同一组筛选（前端 buildFilterParams 复用），
    // 未知 capabilityType 一律拒绝，否则 where 会退化成 { userId } 的全量取数。
    const capability = parseCapabilityTypeQuery(req.query.capabilityType);
    if (capability.error) return next(createAgentLogValidationError(capability.error));
    const scopeWhere = buildAgentLogWhere(userId, req.query, capability.capabilityType);

    const groupId = parseAgentLogGroupId(logId);
    if (groupId) {
      const logs = await listUserAgentLogsForGrouping(scopeWhere);
      const group = (await buildAgentLogView(userId, logs)).find((entry) => entry.id === logId);
      if (!group) {
        throw new NotFoundError('日志不存在');
      }
      return res.json({
        success: true,
        data: group
      });
    }

    const log = await findUserAgentLogById(logId, userId, scopeWhere);

    if (!log) {
      throw new NotFoundError('日志不存在');
    }

    // #225：详情解析的是**代表行的真实主键**，而同一行在列表里是折叠组（带 groupCount/
    // groupItems）。若该行参与会话折叠，回到与列表完全相同的取数 + 折叠管线按组键取回，
    // 否则用户展开折叠行会看到「列表 7 条、详情 1 条」——两处数字不同源的经典不信任来源。
    // 组键取不到（单行组会被折叠管线按原始行输出）时退回主键详情，语义不变。
    const groupKey = agentLogGroupKeyOf(log);
    if (groupKey) {
      const groupLogs = await listUserAgentLogsForGrouping(scopeWhere);
      const group = (await buildAgentLogView(userId, groupLogs)).find((entry) => entry.id === groupKey);
      if (group) {
        // id 回显请求的那个主键（前端以为自己在看这一行），组数字与列表同源
        return res.json({
          success: true,
          data: { ...group, id: log.id }
        });
      }
    }

    // #245：真实主键行（acl_*）的详情是 UI 的主路径——前端用 `log.repLogId || log.id` 拉详情，
    // 折叠组都带 repLogId，所以连组行也走这里。业务行的 model 列在写侧恒为空，模型名只写在
    // 同 trace 的 api-gateway 行 metadata 上，而网关行不在默认白名单内。此前本分支直接
    // res.json(findFirst 原始行)，整条模型补数被跳过，同一个 id 在列表/导出有模型名、详情为 null。
    // 这里复用折叠管线的同一套索引与解析（buildAgentLogModelIndex / resolveAgentLogModel），
    // 让三处的 model 由构造一致，而不是各写一遍。
    const logRows = [log];
    // #248：path-agent 阶段流水无 traceId，也要按 metadata.pathId 补同路径的网关行，
    // 否则 path 组的代表行详情（repLogId 走本分支）模型列仍为 null，与列表不一致。
    const [modelRows, pathModelRows] = await Promise.all([
      listAgentLogModelRowsByTraceIds(userId, collectAgentLogTraceIds(logRows)),
      listAgentLogModelRowsByPathIds(userId, collectAgentLogPathIds(logRows)),
    ]);
    const modelSources = [...logRows, ...modelRows, ...pathModelRows];
    const model = resolveAgentLogModel(
      log,
      buildAgentLogModelIndex(modelSources),
      buildAgentLogModelIndexByPath(modelSources)
    );

    res.json({
      success: true,
      data: { ...log, model }
    });
  } catch (error) {
    next(error);
  }
});

// 标记引导完成
router.post('/me/onboarding', async (req, res, next) => {
  try {
    await markOnboardingCompleted(requireUser(req).userId);
    res.json({ success: true });
  } catch (error) {
    next(new AppError('标记引导完成失败', { status: 500, expose: true }));
  }
});

export default router;
