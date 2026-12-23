/**
 * 教学上下文 · 时间信号与前序回顾（2026-10-24 架构优化批 1 自 TeachingContextBuilder.ts 迁出，逐字未改）。
 */
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import type { ReviewPlan } from '../memory/review-plan.service';
import { DEFAULT_TEMPORAL_LONG_GAP_DAYS, parseJsonSafe } from './teaching-context-knowledge';
import type { TeachingScenarioContext, TeachingTemporalGap } from './teaching-context-types';

interface TeachingSessionMessageLookupRow {
  sessionId: string;
  payload: string | null;
}

interface TeachingSessionMessageLookupDelegate {
  findMany(args: {
    where: { sessionId: { in: string[] } };
    select: { sessionId: true; payload: true };
  }): Promise<TeachingSessionMessageLookupRow[]>;
}

interface PrismaWithTeachingSessionMessageLookup {
  teaching_session_messages: TeachingSessionMessageLookupDelegate;
}

interface PriorMilestoneProgressItem {
  stageNumber: number;
  masteryState: 'unknown' | 'partial' | 'stable' | 'at-risk';
  completedTasks?: unknown;
  totalTasks?: unknown;
  title?: unknown;
}

type PriorMilestoneMasteryList = NonNullable<
  TeachingScenarioContext['priorLearningContext']
>['priorMilestoneMastery'];

/** 长间隔阈值解析：env `TEACHING_TEMPORAL_LONG_GAP_DAYS` 优先，非法/缺失回退默认值。 */
export function resolveTemporalLongGapThresholdDays(raw?: string | null): number {
  const parsed = Number(String(raw ?? '').trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TEMPORAL_LONG_GAP_DAYS;
}

/**
 * 「学过一次」的最低学生发言轮数（2026-11-26 口径）：0–1 轮的空开/浅试探
 * （含点「重新开始」后留下的会话）不算学过，不进入 attemptCount / sameTaskHistory。
 * 否则连点几次重开就把「第 N 次学」刷脏，开场模型会误以为学生在这节课死磕过。
 */
export const MIN_EFFECTIVE_USER_TURNS = 2;

function countLegacyUserTurns(raw: unknown): number {
  const list: unknown = parseJsonSafe(raw);
  if (!Array.isArray(list)) return 0;
  return (list as unknown[]).filter((m) => {
    if (!m || typeof m !== 'object') return false;
    return (m as { role?: unknown }).role === 'user';
  }).length;
}

/** 批量数每个会话的学生发言轮数（侧表优先；旧会话无侧表行时回退 messages 列）。 */
export async function countUserTurnsBySession(
  sessions: Array<{ id: string; messages?: unknown }>,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  // 旧会话先按 messages 列兜底，侧表有行时再覆盖。
  for (const session of sessions) {
    const legacy = countLegacyUserTurns(session.messages);
    if (legacy > 0) counts.set(session.id, legacy);
  }
  const ids = sessions.map((s) => s.id);
  if (!ids.length) return counts;
  try {
    const db = prisma as unknown as PrismaWithTeachingSessionMessageLookup;
    const rows = await db.teaching_session_messages.findMany({
      where: { sessionId: { in: ids } },
      select: { sessionId: true, payload: true },
    });
    if (!Array.isArray(rows) || rows.length === 0) return counts;
    const side = new Map<string, number>();
    for (const row of rows) {
      const message = parseJsonSafe(row?.payload) as { role?: unknown } | null;
      if (message && message.role === 'user') {
        side.set(row.sessionId, (side.get(row.sessionId) ?? 0) + 1);
      }
    }
    // 侧表是这个会话的权威来源：有行就以它为准，避免把旧列与侧表重复相加。
    for (const id of ids) {
      if (side.has(id)) counts.set(id, side.get(id)!);
    }
  } catch (error) {
    logger.warn('[teaching-recap] 统计学生发言轮数失败，回退 messages 列', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return counts;
}

/**
 * 纯函数：由"上一节相关课程 endTime"计算时间间隔信号。
 * - 无可用 endTime（null/undefined/非法）→ null（调用方省略字段，行为不变）
 * - now 早于 endTime（时钟漂移）→ 归零，不产生负数
 * - isLongGap 判定为 `>= thresholdDays`（默认 {@link DEFAULT_TEMPORAL_LONG_GAP_DAYS}）
 */
export function computeTemporalGap(
  lastSessionEndTime: Date | string | null | undefined,
  now: Date = new Date(),
  thresholdDays: number = DEFAULT_TEMPORAL_LONG_GAP_DAYS,
): TeachingTemporalGap | null {
  if (!lastSessionEndTime) return null;
  const end = lastSessionEndTime instanceof Date ? lastSessionEndTime : new Date(lastSessionEndTime);
  const endMs = end.getTime();
  if (!Number.isFinite(endMs)) return null;
  const threshold = Number.isFinite(thresholdDays) && thresholdDays > 0
    ? thresholdDays
    : DEFAULT_TEMPORAL_LONG_GAP_DAYS;
  const days = Math.max(0, (now.getTime() - endMs) / (24 * 60 * 60 * 1000));
  return {
    daysSinceLastSession: Math.round(days * 10) / 10,
    isLongGap: days >= threshold,
  };
}

/**
 * 取同一用户、同路径上**最近一节已完成课**的 endTime（排除当前进行中的会话）。
 * 供真实侧时间信号主数据源；查询异常静默降级为 null（教学照常）。
 */
export async function fetchLatestPriorSessionEndTime(params: {
  userId: string;
  learningPathId: string;
  excludeSessionId?: string | null;
}): Promise<Date | null> {
  const { userId, learningPathId, excludeSessionId } = params;
  try {
    const row = await prisma.teaching_sessions.findFirst({
      where: {
        userId,
        learningPathId,
        status: 'completed',
        endTime: { not: null },
        ...(excludeSessionId ? { id: { not: excludeSessionId } } : {}),
      },
      orderBy: { endTime: 'desc' },
      select: { endTime: true },
    });
    return row?.endTime ?? null;
  } catch (error) {
    logger.warn('[TeachingContext] 拉取上一节结束时间失败（静默降级）', {
      error: error instanceof Error ? error.message : String(error),
      userId,
      learningPathId,
    });
    return null;
  }
}

/**
 * 复盘要点双形读取（P1-8 修复，2026-10-06 审计）：
 *
 * `teaching-wrapup` 产物把 topicSummary / knowledgeItems / actionPlan 嵌在 `wrapup.summary.*` 下
 * （DB 实测顶层键无这三样：129/129 条 recap 全空），但历史产物/别处写入仍可能走顶层结构。
 * 因此「嵌套优先、顶层兜底」两态都读——与 `teaching-session-lifecycle.ts:243` 的双形读取同款。
 */
export function readWrapupSummaryFields(wrapup: unknown): {
  topicSummary: string | null;
  actionPlan: string[];
  knowledgeItems: unknown[];
  unresolvedPoints: string[];
} {
  const wrapupRecord = wrapup && typeof wrapup === 'object'
    ? wrapup as Record<string, unknown>
    : null;
  const rawSummary = wrapupRecord?.summary;
  const summary = rawSummary && typeof rawSummary === 'object'
    ? rawSummary as Record<string, unknown>
    : null;
  const rawTopicSummary = summary?.topicSummary ?? wrapupRecord?.topicSummary;
  // 模型失败时的 summary-only 兜底会写「本次学习记录生成遇到问题…」——它是故障说明，
  // 不是上一节课的复盘。原样透传会让恢复卡一开屏就报警，也会把它当上下文喂给下一课。
  const isDegradedTopicSummary = typeof rawTopicSummary === 'string'
    && /^本次学习记录生成遇到问题/.test(rawTopicSummary.trim());
  const topicSummary = typeof rawTopicSummary === 'string' && rawTopicSummary.trim() && !isDegradedTopicSummary
    ? rawTopicSummary.trim()
    : null;
  const rawActionPlan = summary?.actionPlan ?? wrapupRecord?.actionPlan;
  const actionPlan = Array.isArray(rawActionPlan)
    ? (rawActionPlan as unknown[]).filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  const rawKnowledgeItems = summary?.knowledgeItems ?? wrapupRecord?.knowledgeItems;
  const knowledgeItems: unknown[] = Array.isArray(rawKnowledgeItems) ? rawKnowledgeItems as unknown[] : [];
  const unresolvedPoints = knowledgeItems
    .filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const record = item as { name?: unknown; status?: unknown };
      return typeof record.name === 'string' && record.name.trim().length > 0 && record.status !== 'mastered';
    })
    .map((item) => String((item as { name?: unknown }).name).trim())
    .slice(0, 3);
  return { topicSummary, actionPlan, knowledgeItems, unresolvedPoints };
}

/**
 * 拉取前序课程摘要（跨节承接数据源），按路径位置选择：
 * 1) 同 milestone 前一任务（同阶段内顺序接续）
 * 2) 上一 milestone 最近完成课（跨阶段接续）
 * 3) 当前任务自己的历史（同任务重学，attemptCount ≥ 2 才有）
 * 4) 回退：同路径最近完成课（原行为，但带 relation='last-any'）
 * 只取轻量字段，任何异常都静默降级为 null，不影响开课主流程。
 */
export async function fetchPriorLearningRecap(params: {  userId: string;
  learningPathId: string;
  currentMilestoneId: string;
  currentTaskId: string;
  currentStageNumber: number;
  milestoneTitle: string;
}): Promise<{
  recap: TeachingScenarioContext['lastLessonRecap'];
  sameTaskSessions: number;
  /** 实际被选为 recap 源的那节课的 endTime（时间信号的兜底源；无 recap 时为 null） */
  lastSourceEndTime: Date | null;
}> {
  const {
    userId,
    learningPathId,
    currentMilestoneId,
    currentTaskId,
    currentStageNumber,
    milestoneTitle,
  } = params;
  const empty = (): { recap: null; sameTaskSessions: 0; lastSourceEndTime: null } =>
    ({ recap: null, sameTaskSessions: 0, lastSourceEndTime: null });

  try {
    // 同路径阶段顺序
    const pathMilestones = await prisma.milestones.findMany({
      where: { learningPathId },
      orderBy: { stageNumber: 'asc' },
      select: { id: true, stageNumber: true, title: true },
    });
    if (!pathMilestones.length) return empty();
    const currentIdx = pathMilestones.findIndex((m) => m.id === currentMilestoneId);
    const prevMilestone = currentIdx > 0 ? pathMilestones[currentIdx - 1] : null;

    // 当前 milestone 内前一任务（不含当前）
    const tasksInMilestone = await prisma.subtasks.findMany({
      where: { milestoneId: currentMilestoneId, userId },
      orderBy: { order: 'asc' },
      select: { id: true, title: true },
    });
    const currentTaskPos = tasksInMilestone.findIndex((t) => t.id === currentTaskId);
    const prevTaskInMilestone = currentTaskPos > 0 ? tasksInMilestone[currentTaskPos - 1] : null;

    // 同任务历史（当前任务自己学过的所有终态会话）
    const sameTaskSessions = await prisma.teaching_sessions.findMany({
      where: {
        userId,
        taskId: currentTaskId,
        status: 'completed',
        wrapup: { not: null },
      },
      orderBy: { endTime: 'desc' },
      select: { topic: true, wrapup: true, endTime: true, status: true },
    });
    const sameTaskLatest = sameTaskSessions[0] || null;
    const sameTaskWrapup = sameTaskLatest ? parseJsonSafe(sameTaskLatest.wrapup) : null;
    const sameTaskFields = sameTaskWrapup ? readWrapupSummaryFields(sameTaskWrapup) : null;
    const sameTaskUnresolved = sameTaskFields?.unresolvedPoints ?? [];
    const sameTaskActionPlan = sameTaskFields ? sameTaskFields.actionPlan.slice(0, 3) : [];

    // 同任务重学计数（2026-11-26 口径）：只数**有效学习**。
    // - completed 且有 wrapup：结算证据齐 → 计次；
    // - paused/timeout：学生至少说过 MIN_EFFECTIVE_USER_TURNS 轮 → 计次；
    // - 0–1 轮的空开 / 浅试探 / 点了「重新开始」留下的会话 → 不计次（reset 本身也是 discarded，
    //   这里再按发言轮数兜一层，防止空会话被 timeout 标成 paused 后混进计数）。
    const sameTaskAttempts = await prisma.teaching_sessions.findMany({
      where: {
        userId,
        taskId: currentTaskId,
        status: { in: ['completed', 'paused', 'timeout', 'discarded'] },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true, endTime: true, createdAt: true, wrapup: true, messages: true },
    });
    const userTurns = await countUserTurnsBySession(sameTaskAttempts);
    const effectiveAttempts = sameTaskAttempts.filter((attempt) => {
      if (attempt.status === 'completed' && attempt.wrapup) return true;
      return (userTurns.get(attempt.id) ?? countLegacyUserTurns(attempt.messages)) >= MIN_EFFECTIVE_USER_TURNS;
    });
    const attemptCount = effectiveAttempts.length;

    // 从教学会话里提取 recap 数据
    const toRecap = (
      session: { topic?: unknown; wrapup?: unknown },
      relation: NonNullable<TeachingScenarioContext['lastLessonRecap']>['relation'],
    ) => {
      const wrapup = session.wrapup ? parseJsonSafe(session.wrapup) : null;
      if (!wrapup) return null;
      const { topicSummary, actionPlan, unresolvedPoints } = readWrapupSummaryFields(wrapup);
      return {
        sourceTopic: typeof session.topic === 'string' && session.topic.trim() ? session.topic.trim() : null,
        topicSummary,
        retrievalCue: actionPlan[0] || null,
        unresolvedPoints,
        relation,
        sameTaskHistory: relation === 'same-task'
          ? {
              attemptCount,
              lastStatus: sameTaskLatest?.status || '',
              lastEndTime: sameTaskLatest?.endTime?.toISOString?.() || null,
              lastSummary: topicSummary,
              lastUnresolvedPoints: unresolvedPoints,
              lastActionPlan: actionPlan.slice(0, 3),
            }
          : undefined,
      };
    };

    // 候选源：同 milestone 前一任务（同路径最近完成课，且属于前一任务）
    // → 上一 milestone 最近完成课 → 同任务历史 → 全路径最近完成课
    const prevTaskSessions = prevTaskInMilestone
      ? await prisma.teaching_sessions.findFirst({
          where: {
            userId,
            learningPathId,
            taskId: prevTaskInMilestone.id,
            status: 'completed',
            wrapup: { not: null },
          },
          orderBy: { endTime: 'desc' },
          select: { topic: true, wrapup: true, endTime: true },
        })
      : null;
    if (prevTaskSessions) {
      const recap = toRecap(prevTaskSessions, 'same-milestone-prev-task');
      if (recap) {
        return {
          recap: {
            ...recap,
            sourceStageNumber: currentStageNumber,
            sourceMilestoneTitle: milestoneTitle,
            sourceTaskTitle: prevTaskInMilestone?.title || null,
          },
          sameTaskSessions: attemptCount,
          lastSourceEndTime: prevTaskSessions.endTime ?? null,
        };
      }
    }

    // 上一 milestone：取该 milestone 下最近完成课
    if (prevMilestone) {
      const prevMsRecentTaskIds = await prisma.subtasks.findMany({
        where: { milestoneId: prevMilestone.id, userId },
        select: { id: true },
      });
      const prevMsSessions = prevMsRecentTaskIds.length
        ? await prisma.teaching_sessions.findFirst({
            where: {
              userId,
              learningPathId,
              taskId: { in: prevMsRecentTaskIds.map((t) => t.id) },
              status: 'completed',
              wrapup: { not: null },
            },
            orderBy: { endTime: 'desc' },
            select: { topic: true, wrapup: true, endTime: true },
          })
        : null;
      if (prevMsSessions) {
        const recap = toRecap(prevMsSessions, 'prev-milestone');
        if (recap) {
          return {
            recap: {
              ...recap,
              sourceStageNumber: prevMilestone.stageNumber,
              sourceMilestoneTitle: prevMilestone.title,
              sourceTaskTitle: null,
            },
            sameTaskSessions: attemptCount,
            lastSourceEndTime: prevMsSessions.endTime ?? null,
          };
        }
      }
    }

    // 同任务历史（第二/多次学同一任务）
    if (sameTaskSessions.length > 0 && sameTaskWrapup) {
      const recap = toRecap(sameTaskLatest, 'same-task');
      if (recap) {
        return {
          recap: {
            ...recap,
            sourceStageNumber: currentStageNumber,
            sourceMilestoneTitle: milestoneTitle,
            sourceTaskTitle: null,
          },
          sameTaskSessions: attemptCount,
          lastSourceEndTime: sameTaskLatest?.endTime ?? null,
        };
      }
    }
    // 上次没走完（paused/timeout/discarded，无 wrapup）：**不**生成 same-task 回顾。
    // 2026-11-27 用户口径：半途点「重新开始」就是要一张白纸，界面与开场都不该提醒
    // 「你之前开过、没走完」；只有真正完整学完（有 wrapup）才在开场半句带过。

    // 回退：同路径最近完成课（限定在当前活跃任务内，排除重排后已废弃的旧任务历史）
    const activePathTasks = await prisma.subtasks.findMany({
      where: {
        milestoneId: { in: pathMilestones.map((m) => m.id) },
        userId,
      },
      select: { id: true },
    });
    const activeOtherTaskIds = activePathTasks
      .map((t: { id: string }) => t.id)
      .filter((id: string) => id !== currentTaskId);
    const lastEnded = activeOtherTaskIds.length > 0
      ? await prisma.teaching_sessions.findFirst({
          where: {
            userId,
            learningPathId,
            taskId: { in: activeOtherTaskIds },
            status: 'completed',
            wrapup: { not: null },
          },
          orderBy: { endTime: 'desc' },
          select: { topic: true, wrapup: true, endTime: true },
        })
      : null;
    if (lastEnded) {
      const recap = toRecap(lastEnded, 'last-any');
      if (recap) {
        return { recap, sameTaskSessions: attemptCount, lastSourceEndTime: lastEnded.endTime ?? null };
      }
    }
    return { recap: null, sameTaskSessions: attemptCount, lastSourceEndTime: null };
  } catch (error) {
    logger.warn('[TeachingContext] 拉取前序课程摘要失败（静默降级）', {
      error: error instanceof Error ? error.message : String(error),
      userId,
      learningPathId,
    });
    return empty();
  }
}

/**
 * 取**上一节课**留下的「连续受挫轮数」（§4.5 情感闭环：受挫 → 降档/减速的信号化）。
 *
 * 数据源：`teachingState.learnerStateContext.frustratedStreak`（回合级计算、随会话状态持久化）。
 * 防御式只读：任何缺失/非法都按 0（= 不降档），避免"读不到"被误当成"受挫"。
 *
 * @internal 导出供单测
 */
export function readRecentFrustrationStreak(previousSession: unknown): number {
  const raw = (previousSession as { teachingState?: unknown } | null | undefined)?.teachingState;
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return 0;
    }
  }
  const streak = (parsed as { learnerStateContext?: { frustratedStreak?: unknown } } | null | undefined)
    ?.learnerStateContext?.frustratedStreak;
  const n = Number(streak);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 汇总前序阶段掌握（供 priorLearningContext.priorMilestoneMastery）。
 *
 * 只保留**确有前序进展**的阶段（completedTasks > 0）：全新学习者的当前路径上
 * 所有阶段都是 `completedTasks: 0 / masteryState: 'unknown'`，若照单全收，
 * `priorLearningContext` 会恒为真值，开场就会凭空声称
 * 「前面关于 X 的基础已经建立好」（走查 P3 实测）。
 *
 * @internal 导出供单测锁定上述口径
 */
export function buildPriorMilestoneMastery(learnerSnapshot: unknown): PriorMilestoneMasteryList {
  const snapshot = learnerSnapshot && typeof learnerSnapshot === 'object'
    ? learnerSnapshot as {
      knowledgeMemory?: {
        currentPath?: {
          milestoneProgress?: unknown;
        } | null;
      } | null;
    }
    : null;
  const progress = snapshot?.knowledgeMemory?.currentPath?.milestoneProgress;
  if (!Array.isArray(progress)) return [];
  return (progress as unknown[])
    .filter((item): item is PriorMilestoneProgressItem => {
      if (!item || typeof item !== 'object') return false;
      const record = item as Record<string, unknown>;
      return typeof record.stageNumber === 'number'
        && typeof record.masteryState === 'string'
        && Number(record.completedTasks) > 0;
    })
    .map((item) => ({
      stageNumber: item.stageNumber,
      title: typeof item.title === 'string' ? item.title : '',
      masteryState: item.masteryState,
      completedTasks: typeof item.completedTasks === 'number' ? item.completedTasks : 0,
      totalTasks: typeof item.totalTasks === 'number' ? item.totalTasks : 0,
    }));
}


/**
 * 上一节课的平台确定式契约事实（lessonReport 投影，代码产出）。
 * 缺上一节 / 无 sessionArtifacts / 产物不是对象 → undefined（预测器按无该证据处理）。
 * missingKcs 截到前 5 条：预测输入不需要全量缺口清单，够定方向即可。
 * 导出：profile golden timelines 回放（profile-golden-timelines.test.ts）用它把夹具
 * 里的上一节 teachingState 折算成预测硬证据，钉住「契约缺口进预测载荷」的接线。
 */
export function readPreviousLessonReport(previousSession?: { teachingState?: Record<string, unknown> | null } | null): {
  met?: boolean;
  missingKcs?: string[];
  exitTicketPassed?: boolean | null;
} | undefined {
  const artifacts = (previousSession?.teachingState as {
    sessionArtifacts?: { lessonReport?: Record<string, unknown> } | null;
  } | null | undefined)?.sessionArtifacts;
  const report = artifacts?.lessonReport;
  if (!report || typeof report !== 'object') return undefined;
  const rawMissingKcs: unknown = report.missingKcs;
  const missingKcs = Array.isArray(rawMissingKcs)
    ? (rawMissingKcs as unknown[]).map((item) => String(item || '').trim()).filter(Boolean).slice(0, 5)
    : undefined;
  const exitTicket = (report as { exitTicket?: { passed?: unknown } }).exitTicket;
  const exitTicketPassed = exitTicket && typeof exitTicket === 'object' && typeof exitTicket.passed === 'boolean'
    ? exitTicket.passed
    : null;
  return {
    met: typeof report.met === 'boolean' ? report.met : undefined,
    ...(missingKcs !== undefined ? { missingKcs } : {}),
    exitTicketPassed,
  };
}
