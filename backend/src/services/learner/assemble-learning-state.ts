/**
 * 共享学习状态聚合（去冗余：DashboardGuidanceSnapshotService 与 LearningStateGuidanceService
 * 的 user/paths/subtasks/sessions 查询、任务统计、时间聚合、learningState 构造与 summary 构建
 * 此前逐段重复，统一收敛到本 helper；两服务仅保留差异化尾部（executeSkill 视图/缓存策略/落库）。
 */
import prisma from '../../config/database';
import type { LearnerSnapshot } from '../../agents/profile-learner-model-agent/types';
import { learnerSnapshotRefreshService } from './LearnerSnapshotRefreshService';
import { learnerStateSummaryService } from './LearnerStateSummaryService';
import { notifyDeadlineBehindOnce } from './deadline-notify.service';
import stateTrackingService from '../learning/learning-state.service';
import type {
  LearningStateDisplayMetrics,
  LearningStateWarning,
} from '../learning/learning-state.service';
import type { LearningStateDisplaySuggestion } from '../learning/learning-state-suggestion';
import { normalizeSessionDurationMinutes } from '../learning/learning.helpers';
import { loadTeachingMessagesForIds } from '../ai-teaching/teaching-session-message-store';
import { getLevelFromXp } from './level.util';
import { dayKeyOf } from '../time/day-boundary';

type AssembledMilestoneSubtask = {
  id: string;
  title: string;
  status: string;
  estimatedMinutes: number | null;
  completedAt: Date | null;
};

type AssembledPathMilestone = {
  id: string;
  stageNumber: number;
  title: string;
  subtasks: AssembledMilestoneSubtask[];
};

export type AssembledPath = {
  [key: string]: unknown;
  id: string;
  userId: string;
  title: string | null;
  name: string | null;
  description: string | null;
  subject: string | null;
  status: string;
  deadline: Date | null;
  updatedAt: Date;
  replanReason: string | null;
  replanTriggerSource: string | null;
  replanMode: string | null;
  milestones: AssembledPathMilestone[];
};

type AssembledSubtaskProgress = {
  status: string;
  estimatedMinutes: number | null;
  completedAt: Date | null;
};

type AssembledSession = {
  id: string;
  learningPathId: string | null;
  duration: number | null;
  startTime: Date;
  endTime: Date | null;
  updatedAt: Date;
  wrapup: string | null;
  advisory: string | null;
  status: string;
};

export interface AssembledLearningState {
  user: { id: string; name: string | null; xp: number } | null;
  paths: AssembledPath[];
  subtasks: AssembledSubtaskProgress[];
  sessions: AssembledSession[];
  primaryPath: AssembledPath | null;
  learnerSnapshot: LearnerSnapshot;
  warnings: LearningStateWarning[];
  currentState: LearningStateDisplayMetrics | null;
  suggestion: LearningStateDisplaySuggestion | null;
  learningState: {
    user: { id: string; name: string | null; xp: number; level: number };
    tasks: {
      /**
       * 计数口径（#188）：**主路径**——与页面进度条（路径 percent）和 summary.path.progressPercent
       * 同源。此前这里数的是该用户**全部路径**的 subtasks，而进度条按主路径算，
       * 多路径用户在同一载荷里读到两套百分比（进度条 N% / 文案 M%），提示词也被绑到语义不同的源。
       * 需要跨路径总量时显式另立字段，不要混进 tasks。
       */
      scope: 'primary-path';
      total: number;
      completed: number;
      inProgress: number;
      started: number;
      todo: number;
      completionRate: number;
    };
    paths: { total: number };
    time: {
      totalMinutes: number;
      totalEstimated: number;
      totalCompleted: number;
      activeLearningDays: number;
      avgDailyMinutes: number;
      progress: number;
      completionRate: string;
      /** 时长/天数按**全部路径**的会话累计（与 tasks 的主路径口径不同，标签须区分） */
      sessionScope: 'all-paths';
    };
    state: LearningStateDisplayMetrics | null;
    suggestion: LearningStateDisplaySuggestion | null;
  };
  sessionWrapup: Record<string, unknown> | null;
  advisory: Record<string, unknown> | null;
}

export interface AssembleLearningStateOptions {
  /** learnerSnapshot 刷新范围：dashboard 用 path、learning-state 用 global */
  snapshotScope?: 'global' | 'path' | 'teaching';
  pathId?: string | null;
  /** learning_paths 查询条数（learning-state 用 3，dashboard 全量） */
  pathsTake?: number;
  /**
   * 指定本次聚合的**主路径**（2026-12-06）：仅当它确属本用户且 status='active' 才生效，
   * 否则维持默认选法（pickPrimaryPath）。与 `pathId` 的区别：`pathId` 只改快照锚点，
   * 任务进度、最近会话仍是默认主路径；这里全部改按指定路径。
   * 给「针对某一条路径出结论」的调用方用——课末状态评审按刚上完课的那条路径出结论并落库，
   * 教学侧才会按同一条路径读到它（见 LearnerStateReviewService.refresh）。
   */
  primaryPathId?: string | null;
  /**
   * 仅用于「给已完成路径补一份完成态 review」：允许 primaryPathId 指向本用户的 completed 路径。
   * 默认 false（active-only）；completed 路径不进入快照锚点（#205），只用作 summary/review 的路径口径。
   */
  allowCompletedPrimaryPath?: boolean;
}

export async function assembleLearningState(
  userId: string,
  options: AssembleLearningStateOptions = {}
): Promise<AssembledLearningState | null> {
  const { snapshotScope = 'global', pathId = null, pathsTake, primaryPathId = null, allowCompletedPrimaryPath = false } = options;

  const [user, fetchedPaths, subtasks, sessions, timeSessions] = await Promise.all([
    prisma.users.findUnique({
      where: { id: userId },
      select: { id: true, name: true, xp: true },
    }),
    prisma.learning_paths.findMany({
      where: { userId, status: 'active' },
      include: {
        milestones: {
          orderBy: { stageNumber: 'asc' },
          include: {
            subtasks: {
              orderBy: { order: 'asc' },
              select: {
                id: true,
                title: true,
                status: true,
                estimatedMinutes: true,
                completedAt: true,
              },
            },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
      ...(pathsTake ? { take: pathsTake } : {}),
    }),
    prisma.subtasks.findMany({
      where: { userId },
      select: {
        status: true,
        estimatedMinutes: true,
        completedAt: true,
      },
    }),
    prisma.teaching_sessions.findMany({
      where: { userId, status: { notIn: ['superseded'] } },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        learningPathId: true,
        duration: true,
        startTime: true,
        endTime: true,
        updatedAt: true,
        wrapup: true,
        advisory: true,
        status: true,
      },
      take: 10,
    }),
    // 时长/学习天数按全量口径（此前从 take:10 的样本里算，累计时长/天数会明显偏小）；
    // 与 /learning/stats、/users/me/sessions 同口径：只排除被回收重开的 superseded。
    prisma.teaching_sessions.findMany({
      where: { userId, status: { notIn: ['superseded'] } },
      select: {
        id: true,
        duration: true,
        startTime: true,
        endTime: true,
        // 未结束会话（active/paused）的时长需按活跃时长估算，
        // 见 normalizeSessionDurationMinutes（走查 P9）；
        // messages 大列已侧表化：下方经 store 批量水合（直读热表大列实测拖慢全表扫描）
        status: true,
        // messages 保留作回退源（侧表无行的老会话）；2026-10-01 侧表化清理后仅侧表有行的会话已置 NULL
        messages: true,
        teachingState: true,
        updatedAt: true,
      },
    }),
  ]);

  if (!user) return null;
  const paths: AssembledPath[] = fetchedPaths;

  // messages 大列侧表化：store 批量权威读水合（无侧表行 → []，与「无消息=0」口径一致）。
  // 消息的消费者是 timeSessions（normalizeSessionDurationMinutes 的活跃时长估算分支）。
  const messagesById = await loadTeachingMessagesForIds(timeSessions.map((s) => s.id));
  const timeSessionsHydrated = timeSessions.map((s) => ({ ...s, messages: messagesById.get(s.id) ?? s.messages ?? [] }));

  const activePrimaryPath: AssembledPath | null = pickPrimaryPath(paths, sessions) || paths[0] || null;
  let primaryPath: AssembledPath | null = activePrimaryPath;
  let primaryIsActive = Boolean(activePrimaryPath);
  // 指定的主路径只在本次查到的 active 路径里认（paths 已按 userId + status:'active' 过滤，
  // 所以别人的路径、已归档/已完成的路径都匹配不上；pathsTake 截断后不在结果里的同样不认）。
  // 例外：review 为「刚走完的路径」补完成态评审时显式开启 allowCompletedPrimaryPath，
  // 只按 userId + id + status='completed' 精确取这一条；快照锚点仍不锚到 completed（#205）。
  if (primaryPathId) {
    const activeHit = paths.find((path) => path.id === primaryPathId);
    if (activeHit) {
      primaryPath = activeHit;
      primaryIsActive = true;
    } else if (allowCompletedPrimaryPath) {
      const completedHit = await prisma.learning_paths.findFirst({
        where: { id: primaryPathId, userId, status: 'completed' },
        include: {
          milestones: {
            orderBy: { stageNumber: 'asc' },
            include: {
              subtasks: {
                orderBy: { order: 'asc' },
                select: { id: true, title: true, status: true, estimatedMinutes: true, completedAt: true },
              },
            },
          },
        },
      });
      if (completedHit) {
        primaryPath = completedHit;
        primaryIsActive = false;
        paths.push(completedHit);
      }
    }
  }
  // paths 查询已带 status:'active'；completedHit 只服务 review，不算「有 active 路径」。
  const hasActivePath = Boolean(activePrimaryPath);
  if (!primaryPath) {
    // #155：无 active 路径（路径已完成/归档）时，用户级画像不再整体清零。这里回退到该用户最近的
    // 非 abandoned 路径，让 dashboard / learning-state-guidance 仍有路径可展示、结构口径自洽
    // （globalSignals/globalBackground 按 userId 聚合、不依赖具体路径）；但**不**把它当作画像锚点
    // （见下方 refresh 的 #205 处理）。有 active 路径的用户不走这条回退，paths 口径不变。
    primaryPath = await prisma.learning_paths.findFirst({
      where: { userId, status: { not: 'abandoned' } },
      orderBy: { updatedAt: 'desc' },
      include: {
        milestones: {
          orderBy: { stageNumber: 'asc' },
          include: {
            subtasks: {
              orderBy: { order: 'asc' },
              select: { id: true, title: true, status: true, estimatedMinutes: true, completedAt: true },
            },
          },
        },
      },
    });
    if (primaryPath) paths.push(primaryPath);
  }

  if (!primaryPath) {
    return {
      user: { id: user.id, name: user.name, xp: user.xp },
      paths,
      subtasks,
      sessions,
      primaryPath: null,
      learnerSnapshot: null as unknown as LearnerSnapshot,
      warnings: [],
      currentState: null,
      suggestion: null,
      learningState: null as unknown as AssembledLearningState['learningState'],
      sessionWrapup: null,
      advisory: null,
    };
  }

  // #205：快照锚点（currentPath）只对「用户当前的 active 路径」有意义。默认用 active 主路径；
  // 调用方显式传 pathId 时，仅当该路径确属本用户且 status='active' 才锚定——否则 archived/completed
  // 路径会被伪造成 currentPath，summary 据此给出指向「已下线不可继续学习」路径的 open-path /
  // continue-learning（复核第二轮点名：显式 pathId 逃生口仍能重现 #205）。非 active 一律走 global
  // 口径：globalSignals / globalBackground 仍非空（LearnerKnowledgeMemoryService #155 按 userId 聚合），
  // currentPath 留空、不伪造。
  let anchorPathId: string | undefined = hasActivePath && primaryIsActive ? primaryPath.id : undefined;
  if (pathId) {
    const requestedActive = await prisma.learning_paths.findFirst({
      where: { id: pathId, userId, status: 'active' },
      select: { id: true },
    });
    anchorPathId = requestedActive?.id ?? undefined;
  }
  const learnerSnapshot = await learnerSnapshotRefreshService.refresh({
    userId,
    pathId: anchorPathId,
    scope: anchorPathId ? snapshotScope : 'global',
  });

  // P1.6 落后触发器（TIME-TRUST-SCHEME-20261001）通知侧：快照带 deadline_pace_behind
  // 且主路径有外部截止时，发一条站内提醒（同 path 同类型只发一次，内部查重）。
  // fire-and-forget + fail-open：不 await、不阻断状态聚合；调用点自带缓存（15min），频率可控。
  void notifyDeadlineBehindOnce({
    userId,
    pathId: primaryPath.id,
    pathTitle: primaryPath.title ?? primaryPath.name ?? null,
    deadline: primaryPath.deadline ?? null,
    replanSignal: learnerSnapshot?.replanSignal ?? null,
  }).catch(() => undefined);

  // 只取主路径自己的最近会话。旧实现在主路径无会话时回退 `sessions[0]`（用户最近一条，可能属于
  // 另一条路径），于是新路径的 dashboard 问候会把别的路径的课后总结当成本路径「上节」：
  // 「上节刚把有氧呼吸…今天拆 SQL」——一条不存在的连续性（2026-11-29 生命周期走查）。
  // 单路径/老会话（learningPathId 为空）仍可回退，避免丢失既有总结；只要存在其他路径的会话就不跨。
  const ownPathSession = sessions.find((session) => session.learningPathId === primaryPath.id) || null;
  const latestPathSession = ownPathSession
    || (sessions.every((session) => !session.learningPathId || session.learningPathId === primaryPath.id)
      ? sessions[0] || null
      : null);
  const sessionWrapup = latestPathSession?.wrapup
    ? parseJsonSafe<Record<string, unknown>>(latestPathSession.wrapup)
    : null;
  const advisory = latestPathSession?.advisory
    ? parseJsonSafe<Record<string, unknown>>(latestPathSession.advisory)
    : null;
  const warnings: LearningStateWarning[] = await stateTrackingService.checkWarnings(userId).catch(() => []);
  const currentState: LearningStateDisplayMetrics | null = await stateTrackingService
    .getCurrentStateDisplay(userId)
    .catch(() => null);
  const suggestion: LearningStateDisplaySuggestion | null = currentState
    ? stateTrackingService.generateDisplaySuggestion(currentState)
    : null;

  // #188：任务进度统一到**主路径**口径——页面进度条与 summary.path.progressPercent 都是主路径，
  // 此处不能再数全部路径（否则同一载荷两套百分比）。`subtasks` 全量仍随载荷返回，供跨路径用途。
  const primarySubtasks: AssembledMilestoneSubtask[] = (primaryPath.milestones || [])
    .flatMap((milestone) => milestone?.subtasks || []);
  const primaryCompleted = primarySubtasks.filter((task) => task.status === 'completed');
  const primaryInProgress = primarySubtasks.filter((task) => task.status === 'in_progress');
  const primaryTodo = primarySubtasks.filter((task) => task.status === 'todo');
  const primaryTotal = primarySubtasks.length;
  const primaryCompletionRate = primaryTotal > 0
    ? Number((primaryCompleted.length / primaryTotal * 100).toFixed(1))
    : 0;
  const totalEstimatedMinutes = primarySubtasks.reduce(
    (sum: number, task) => sum + (task.estimatedMinutes || 0),
    0
  );
  const sessionMinutes = timeSessionsHydrated.map((session) => normalizeSessionDurationMinutes(session));
  const totalMinutes = sessionMinutes.reduce((sum: number, minutes: number) => sum + minutes, 0);
  // 学习日只算真正有时长的会话：空会话（无学生回合）不再凭 startTime 占一天（2026-12-02）
  const activeLearningDays = new Set(
    timeSessionsHydrated
      .filter((_session, index: number) => sessionMinutes[index] > 0)
      .map((session) => dayKeyOf(session.startTime))
  ).size;
  const avgDailyMinutes = activeLearningDays > 0 ? Number((totalMinutes / activeLearningDays).toFixed(1)) : 0;

  const learningState = {
    user: {
      id: user.id,
      name: user.name,
      xp: user.xp,
      level: getLevelFromXp(user.xp),
    },
    tasks: {
      scope: 'primary-path' as const,
      total: primaryTotal,
      completed: primaryCompleted.length,
      inProgress: primaryInProgress.length,
      // 已启动 = 已完成 + 进行中：给文案层一个**可直接引用**的口径，
      // 避免把 completed/total 说成「已启动 X/总」（走查 P10）
      started: primaryCompleted.length + primaryInProgress.length,
      todo: primaryTodo.length,
      completionRate: primaryCompletionRate,
    },
    paths: {
      total: paths.length,
    },
    time: {
      totalMinutes,
      totalEstimated: totalEstimatedMinutes,
      totalCompleted: totalMinutes,
      activeLearningDays,
      avgDailyMinutes,
      // 进度与 tasks 同源同口径（#188）：同一载荷里只允许一套完成任务百分比
      progress: primaryCompletionRate,
      completionRate: primaryTotal > 0 ? (primaryCompleted.length / primaryTotal * 100).toFixed(1) : '0',
      sessionScope: 'all-paths' as const,
    },
    state: currentState,
    suggestion,
  };

  return {
    user: { id: user.id, name: user.name, xp: user.xp },
    paths,
    subtasks,
    sessions,
    primaryPath,
    learnerSnapshot,
    warnings,
    currentState,
    suggestion,
    learningState,
    sessionWrapup,
    advisory,
  };
}

/**
 * 选主路径：有可做任务（非 completed 的 subtask）的 active 路径优先；多条时选**最近上过课**的那条。
 * 2026-12-18：仅按 updatedAt 会被「另一条路径刚被 replan/改任务」抢走——刚学完的路径 updatedAt
 * 只到结算，而别的 active 路径改一下更新就更晚。以该路径最近一节课的 endTime/updatedAt 为准，
 * 让「当前学习路径」跟学习行为走；都没上过课时保持原顺序（updatedAt 倒序）。
 */
export function pickPrimaryPath(
  paths: AssembledPath[],
  sessions: Array<{ learningPathId?: string | null; status?: string | null; endTime?: Date | string | null; updatedAt?: Date | string | null }> = []
): AssembledPath | null {
  const activePaths = paths.filter((path) => path.status === 'active');
  const withAction = activePaths.filter((path) => Boolean(getPrimaryActionTask(path)));
  const candidates = withAction.length ? withAction : activePaths;
  if (candidates.length <= 1 || sessions.length === 0) return candidates[0] || null;
  const latestByPath = new Map<string, number>();
  for (const session of sessions) {
    const pathId = session.learningPathId;
    if (!pathId) continue;
    const at = session.endTime
      ? new Date(session.endTime).getTime()
      : session.status === 'completed' && session.updatedAt
        ? new Date(session.updatedAt).getTime()
        : 0;
    if (Number.isFinite(at) && at > (latestByPath.get(pathId) || 0)) latestByPath.set(pathId, at);
  }
  let best = candidates[0];
  let bestAt = latestByPath.get(best.id) || 0;
  for (const candidate of candidates.slice(1)) {
    const at = latestByPath.get(candidate.id) || 0;
    if (at > bestAt) {
      best = candidate;
      bestAt = at;
    }
  }
  return best;
}

function getPrimaryActionTask(path: AssembledPath): AssembledMilestoneSubtask | null {
  for (const milestone of path.milestones || []) {
    const task = (milestone.subtasks || []).find((sub) => sub.status !== 'completed');
    if (task) return task;
  }
  return null;
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T | null = null): T | null {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
