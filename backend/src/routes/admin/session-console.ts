// 真实会话控制台同构映射端点（遗留项 1：SessionCockpit 适配真实教学会话）
// GET /api/admin/session-console/:sessionId
// - 只读；按真实 sessionId 解析 teaching_sessions 或 goal_conversations
// - 响应对齐虚拟会话 stageResults/runtime/stageStatus/bindings 契约，前端双模式共用渲染
// - 无 stageResults 字段（blackbox/simulationConfig/评审）给 null → 前端优雅降级隐藏
import { Router, type Request } from 'express';
import {
  findLearningPathById,
  findMilestonesByPathId,
  findLatestGoalConversationByPathId,
  findSessionEvidence,
  findSessionLoadMetric,
  findSubtaskById,
  findTeachingSessionsByPathId,
  findPathEvidence,
  findTeachingSessionWithUser,
  findGoalConversationWithUser,
  findVirtualSessionOwner,
} from '../../services/admin/session-console.repo';
import { logger } from '../../utils/logger';
import { AppError, NotFoundError, isAppError } from '../../core/app-error';
import { hydrateTeachingSessionMessages } from '../../services/ai-teaching/teaching-session-message-store';
import { listMaterials, readMaterial } from '../../services/materials/material-store';

const router = Router();

type TeachingSessionWithUser = NonNullable<Awaited<ReturnType<typeof findTeachingSessionWithUser>>>;
type GoalConversationWithUser = NonNullable<Awaited<ReturnType<typeof findGoalConversationWithUser>>>;

export interface TeachingSessionHistoryRow {
  id: string;
  taskId?: string | null;
  status?: string | null;
  startTime?: Date | string | null;
  endTime?: Date | string | null;
  updatedAt?: Date | string | null;
  createdAt?: Date | string | null;
  wrapup?: string | null;
  advisory?: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function errorMessageOf(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return fallback;
}

import {
  TERMINAL_TEACHING_STATUSES,
  parseJsonSafe,
  ConsoleMessage,
  normalizeRole,
  teachingMessages,
  goalMessages,
  goalStageReady,
  goalConfidence,
  goalUnderstandingView,
  goalProposalView,
  knowledgePointStates,
  evaluationView,
  controlStateView,
  shadowEvaluationView,
  wrapupView,
  checkpointHistoryView,
  extensionRuntimeView,
  lessonPhaseView,
  buildMilestonesView,
  resolvePathView,
  buildEvaluationSummary,
  TimelineEntry,
  buildTimeline,
  materialSummaries,
  referencedMaterialKeys,
  learnerBlock,
} from './session-console.builders';

/** teaching_sessions → 控制台同构载荷 */
async function buildTeachingConsole(session: TeachingSessionWithUser) {
  // 消息子表水合：侧表权威的会话覆写内存 messages 字段（旧会话原样读列）
  await hydrateTeachingSessionMessages(session);
  const [goalConversation, path, evidence, task, sessionLoadMetric] = await Promise.all([
    session.learningPathId
      ? findLatestGoalConversationByPathId(session.learningPathId)
      : Promise.resolve(null),
    session.learningPathId
      ? findLearningPathById(session.learningPathId)
      : Promise.resolve(null),
    findSessionEvidence(session.id, session.taskId),
    session.taskId
      ? findSubtaskById(session.taskId)
      : Promise.resolve(null),
    findSessionLoadMetric(session.id),
  ]);

  const pathView = path ? await resolvePathView(path) : null;
  const messages = teachingMessages(session.messages);
  const wrapup = wrapupView(session.wrapup);
  const knowledgeState = knowledgePointStates(session.knowledgeState);
  const currentTaskTitle = task?.title || null;
  const currentMilestoneTitle = pathView?.milestones.find(
    (m) => m.stageNumber === session.milestoneId
  )?.title
    || null;
  const totalMilestones = pathView?.totalMilestones ?? null;

  // 本节课负荷聚合（analysis.loadIndex 聚合）。null = 本节无负荷证据（旧会话 / 弃跑课不写）。
  const sessionLoadMeta = parseJsonSafe<Record<string, unknown>>(sessionLoadMetric?.metadata, {});
  const sessionLoad = sessionLoadMetric
    ? {
        mean: sessionLoadMetric.value,
        max: typeof sessionLoadMeta.max === 'number' ? sessionLoadMeta.max : null,
        basisDist: (sessionLoadMeta.basisDist && typeof sessionLoadMeta.basisDist === 'object')
          ? sessionLoadMeta.basisDist as Record<string, number>
          : {},
        bandDist: (sessionLoadMeta.bandDist && typeof sessionLoadMeta.bandDist === 'object')
          ? sessionLoadMeta.bandDist as Record<string, number>
          : {},
        perTurnCount: typeof sessionLoadMeta.perTurnCount === 'number' ? sessionLoadMeta.perTurnCount : null,
      }
    : null;

  const stage = goalConversation?.stage || null;
  const ready = goalStageReady(stage, goalConversation?.status);
  const terminal = TERMINAL_TEACHING_STATUSES.has(String(session.status || ''));
  const currentStage = terminal && wrapup ? 'wrapup' : 'teaching';

  const evaluation = buildEvaluationSummary(evidence);
  const timeline = buildTimeline({ goalConversation, pathView, teachingMessages: messages, evidence, wrapup });

  const goalBlock = goalConversation
    ? {
        conversationId: goalConversation.id,
        stage,
        status: goalConversation.status,
        ready,
        confidence: goalConfidence(goalConversation),
        understanding: goalUnderstandingView(goalConversation),
        proposal: goalProposalView(goalConversation),
        messageCount: goalMessages(goalConversation).length,
      }
    : null;

  return {
    kind: 'teaching' as const,
    sessionId: session.id,
    learner: learnerBlock(session),
    goal: goalBlock,
    path: pathView,
    teaching: {
      teachingSessionId: session.id,
      taskId: session.taskId,
      taskTitle: currentTaskTitle,
      milestoneId: session.milestoneId,
      milestoneTitle: currentMilestoneTitle,
      subject: session.subject,
      topic: session.topic,
      taskType: session.taskType,
      mode: session.mode,
      status: session.status,
      startTime: session.startTime,
      endTime: session.endTime,
      duration: session.duration,
      messageCount: messages.filter((m) => m.role === 'user').length,
      knowledgeState,
      checkpoints: checkpointHistoryView(session.teachingState),
      sessionLoad,
      extensionRuntime: extensionRuntimeView(session.teachingState),
      lessonPhase: lessonPhaseView(session.teachingState),
      wrapup,
      advisory: parseJsonSafe<unknown>(session.advisory, null),
      messages,
    },
    evaluation,
    timeline,
    runtime: {
      status: session.status,
      currentStage,
      stageStatus: {
        goal: goalBlock,
        path: pathView
          ? {
              learningPathId: pathView.id,
              generated: true,
              totalMilestones: pathView.totalMilestones,
              completedMilestones: pathView.completedMilestones,
            }
          : { learningPathId: null, generated: false, totalMilestones: null, completedMilestones: null },
        learning: {
          teachingSessionId: session.id,
          currentTaskId: session.taskId,
          currentTaskTitle,
          currentMilestone: session.milestoneId,
          currentMilestoneTitle,
          totalMilestones,
          wrapup,
          status: session.status,
          manualStop: false,
        },
      },
      bindings: {
        goalConversationId: goalConversation?.id || null,
        learningPathId: pathView?.id || null,
        teachingSessionId: session.id,
        currentTaskId: session.taskId,
      },
    },
    conversations: {
      goal: { messages: goalConversation ? goalMessages(goalConversation) : [] },
      learning: { messages },
    },
    stageResults: {
      goal: goalBlock,
      path: pathView,
      teaching: {
        teachingSessionId: session.id,
        currentTaskId: session.taskId,
        wrapup,
        extensionRuntime: extensionRuntimeView(session.teachingState),
        taskRuntime: { status: session.status },
        /* 同路径课堂清单（2026-10-12 走查：Learn 页签要能就地切换课堂看）：
           前端课程树凭它把每节课映射到课堂会话 id（teachingSessionHistory 契约，
           与虚拟会话 stageResults.teaching 同形）。
           2026-12-05：advisoryStatus 需要知道「路径是否真的重排过」，见 advisoryStatusOf。 */
        teachingSessionHistory: teachingSessionHistoryOf(
          session.learningPathId ? await findTeachingSessionsByPathId(session.learningPathId) : [],
          !!pathView?.replanReason,
        ),
      },
      blackbox: null,
    },
  };
}

/** goal_conversations → 控制台同构载荷 */

/** 同路径课堂清单 → 前端 teachingSessionHistory 契约（课程树把每节课映射到课堂会话 id）。
 *  只取定位所需字段：单课正文不进清单（点开时由 /:sessionId 按需取）。
 *  导出给虚拟会话详情复用（virtual-learners.ts）：两个控制台必须下发同一形状，否则
 *  「真实会话点得开已上完的课、虚拟会话点不开」又是一处两套说法。
 *
 *  2026-12-05（教学建议归位）：补 advisory 摘要。此前只给 id/taskId/status，前端课表树
 *  无从判断「哪一节课后产出过路径调整建议」——外壳「教学会话」列表的 `有建议` 列看得见，
 *  点进详情页左侧 01~07 却没有任何标记。建议本体按课次存在 teaching_sessions.advisory
 *  （每节一条，实测同路径可有多条，从不覆盖），这里只投影**判定所需的极小摘要**：
 *  - hasAdvisory：是否存在且 shouldSuggest 为真（无建议的行不占载荷）
 *  - advisoryAt：触发时刻（取 endTime 优先，其次 updatedAt），供「第 X 课后 · 时间」出处行
 *  - advisoryStatus：处理状态，由 learnerResponse.action 与路径 replanReason 联合推导
 *  正文（ui.title / ui.body）不在清单里下发——它只属于触发它的那节课，点开该课再取。
 *
 *  2026-12-12 走查（总结页「1 篇」却空白）：补 hasWrapup / startTime。`status === completed`
 *  不等于有总结——真实数据里同课可以有多条 completed 会话，其中一条 0 消息、wrapup 为空
 *  （重开又立即收尾），前端按终态推断会把空会话当成「有总结的那条」。是否真有总结只有
 *  库里的 wrapup 列说得准，这里直接投影布尔值；startTime 供总结正文标注出处课堂。
 */
export function teachingSessionHistoryOf(sessions: TeachingSessionHistoryRow[], pathHasReplan = false) {
  return (sessions || []).map((s) => {
    const advisory = asRecord(parseJsonSafe<unknown>(s.advisory, null))
    const hasAdvisory = !!(advisory && advisory.shouldSuggest === true)
    const wrapup = asRecord(parseJsonSafe<unknown>(s.wrapup, null))
    return {
      teachingSessionId: s.id,
      taskId: s.taskId,
      taskTitle: null,
      status: s.status,
      hasWrapup: !!wrapup && Object.keys(wrapup).length > 0,
      startTime: s.startTime || null,
      hasAdvisory,
      ...(hasAdvisory
        ? {
            advisoryAt: s.endTime || s.updatedAt || s.createdAt || null,
            advisoryStatus: advisoryStatusOf(advisory, pathHasReplan),
          }
        : {}),
    }
  });
}

/**
 * 建议处理状态（2026-12-05）。
 *
 * 数据现状：`teaching_sessions.advisory.learnerResponse.action` 是学习者侧处置
 * （keep / later / preview / adopt，2026-10-21 起留痕）；路径真正重排会在
 * `learning_paths.replanReason` 留痕。B 端要回答的是「这条建议后来怎么了」，所以两处合看：
 *  - adopt 且路径确有 replanReason → `adopted`（已采纳并调整了路径）
 *  - adopt 但路径无 replanReason   → `adopt_pending`（学习者确认了，重排尚未发生）
 *  - keep                          → `dismissed`（学习者选择保持原计划）
 *  - later / preview               → `pending`（尚未定论）
 *  - 无 learnerResponse            → `pending`（存量 15 条全部是这一档）
 * 绝不把「无记录」推断成「已忽略」——那是把沉默当否决。
 */
export function advisoryStatusOf(
  advisory: Record<string, unknown> | null | undefined,
  pathHasReplan: boolean,
): 'pending' | 'adopted' | 'adopt_pending' | 'dismissed' {
  const action = String(asRecord(advisory?.learnerResponse)?.action || '')
  if (action === 'adopt') return pathHasReplan ? 'adopted' : 'adopt_pending'
  if (action === 'keep') return 'dismissed'
  return 'pending'
}

async function buildGoalConsole(conversation: GoalConversationWithUser) {
  const [path, teachingSessions, evidence] = await Promise.all([
    conversation.learningPathId
      ? findLearningPathById(conversation.learningPathId)
      : Promise.resolve(null),
    conversation.learningPathId
      ? findTeachingSessionsByPathId(conversation.learningPathId)
      : Promise.resolve([]),
    findPathEvidence(conversation.learningPathId),
  ]);

  const pathView = path ? await resolvePathView(path) : null;
  const latestTeaching = teachingSessions[0] || null;
  if (latestTeaching) await hydrateTeachingSessionMessages(latestTeaching);
  const messages = latestTeaching ? teachingMessages(latestTeaching.messages) : [];
  const wrapup = latestTeaching ? wrapupView(latestTeaching.wrapup) : null;
  const stage = conversation.stage || null;
  const ready = goalStageReady(stage, conversation.status);
  const hasTeaching = teachingSessions.length > 0;
  const currentStage = !pathView
    ? 'goal'
    : !hasTeaching
      ? 'path'
      : latestTeaching && TERMINAL_TEACHING_STATUSES.has(String(latestTeaching.status || '')) && wrapup
        ? 'wrapup'
        : 'teaching';

  const evaluation = buildEvaluationSummary(evidence);
  const timeline = buildTimeline({
    goalConversation: conversation,
    pathView,
    teachingMessages: messages,
    evidence,
    wrapup,
  });

  const goalBlock = {
    conversationId: conversation.id,
    description: conversation.description || null,
    stage,
    status: conversation.status,
    ready,
    confidence: goalConfidence(conversation),
    understanding: goalUnderstandingView(conversation),
    proposal: goalProposalView(conversation),
    messageCount: goalMessages(conversation).length,
  };

  return {
    kind: 'goal' as const,
    sessionId: conversation.id,
    learner: learnerBlock(conversation),
    goal: goalBlock,
    path: pathView,
    /* 学习者资料（2026-10-11 走查）：goal 阶段会把学习者**携带的资料**（上传附件）与**系统联网采集**
       的资料一起纳入上下文，path 生成也复用它们。这些结果此前在任何管理页都看不到 —— 落盘在
       data/uploads/materials/<userId>/，只在管线内部被读。此处按用户投影一份列表级摘要（不含正文：
       单份正文可达 100k 字符）。取数失败不阻断控制台（fail-open 空列表）。
       2026-12-06：按本路径真正引用过的资料收窄（referencedMaterialKeys）——账号资料库里
       属于其它路径的文档不再出现在这条会话里。 */
    materials: materialSummaries(conversation.userId, referencedMaterialKeys(path)),
    teaching: latestTeaching
      ? {
          teachingSessionId: latestTeaching.id,
          taskId: latestTeaching.taskId,
          taskTitle: null,
          milestoneId: latestTeaching.milestoneId,
          milestoneTitle: null,
          subject: latestTeaching.subject,
          topic: latestTeaching.topic,
          taskType: latestTeaching.taskType,
          mode: latestTeaching.mode,
          status: latestTeaching.status,
          startTime: latestTeaching.startTime,
          endTime: latestTeaching.endTime,
          duration: latestTeaching.duration,
          messageCount: messages.filter((m) => m.role === 'user').length,
          knowledgeState: knowledgePointStates(latestTeaching.knowledgeState),
          extensionRuntime: extensionRuntimeView(latestTeaching.teachingState),
          lessonPhase: lessonPhaseView(latestTeaching.teachingState),
          wrapup,
          advisory: parseJsonSafe<unknown>(latestTeaching.advisory, null),
          messages,
          sessionCount: teachingSessions.length,
        }
      : null,
    evaluation,
    timeline,
    runtime: {
      status: conversation.status,
      currentStage,
      stageStatus: {
        goal: goalBlock,
        path: pathView
          ? {
              learningPathId: pathView.id,
              generated: true,
              totalMilestones: pathView.totalMilestones,
              completedMilestones: pathView.completedMilestones,
            }
          : { learningPathId: null, generated: false, totalMilestones: null, completedMilestones: null },
        learning: latestTeaching
          ? {
              teachingSessionId: latestTeaching.id,
              currentTaskId: latestTeaching.taskId,
              currentTaskTitle: null,
              currentMilestone: latestTeaching.milestoneId,
              currentMilestoneTitle: null,
              totalMilestones: pathView?.totalMilestones ?? null,
              wrapup,
              status: latestTeaching.status,
              manualStop: false,
            }
          : { teachingSessionId: null, currentTaskId: null, wrapup: null, status: null, manualStop: false },
      },
      bindings: {
        goalConversationId: conversation.id,
        learningPathId: pathView?.id || null,
        teachingSessionId: latestTeaching?.id || null,
        currentTaskId: latestTeaching?.taskId || null,
      },
    },
    conversations: {
      goal: { messages: goalMessages(conversation) },
      learning: { messages },
    },
    stageResults: {
      goal: goalBlock,
      path: pathView,
      teaching: latestTeaching
        ? {
            teachingSessionId: latestTeaching.id,
            currentTaskId: latestTeaching.taskId,
            wrapup,
            extensionRuntime: extensionRuntimeView(latestTeaching.teachingState),
            taskRuntime: { status: latestTeaching.status },
            /* 同路径课堂清单：前端课程树据此映射每节课的课堂会话 id（Learn 就地切换 / 单课总结） */
            teachingSessionHistory: teachingSessionHistoryOf(teachingSessions, !!pathView?.replanReason),
          }
        : { teachingSessionId: null, currentTaskId: null, wrapup: null },
      blackbox: null,
    },
  };
}

// GET /api/admin/session-console/material/:sessionId/:materialId —— 单份学习者资料全文。
// 列表载荷刻意不含正文（单份可达 10 万字），全文点开才读：按会话反查归属用户后再读盘，
// 不接受任意 userId 入参（资料读权限收在会话边界内）；store 内已有 userId 清洗与资料 id
// UUID 校验（防目录穿越）。超长截断并标记，前端提示。
router.get('/material/:sessionId/:materialId', async (req: Request, res, next) => {
  try {
    const { sessionId, materialId } = req.params;
    const [teachingSession, goalConversation, virtualSession] = await Promise.all([
      findTeachingSessionWithUser(sessionId),
      findGoalConversationWithUser(sessionId),
      findVirtualSessionOwner(sessionId),
    ]);
    const owner = teachingSession || goalConversation || virtualSession;
    if (!owner) {
      throw new NotFoundError('会话不存在（非教学会话、目标对话或虚拟会话）');
    }
    const found = readMaterial(String(owner.userId || ''), String(materialId || ''));
    if (!found) {
      throw new NotFoundError('资料不存在或不属于该会话的学习者');
    }
    const MAX_MATERIAL_CHARS = 200_000;
    const full = found.markdown;
    const truncated = full.length > MAX_MATERIAL_CHARS;
    return res.json({
      success: true,
      data: {
        id: found.record.id,
        name: found.record.name,
        origin: found.record.origin === 'web' ? 'web' : 'upload',
        charCount: found.record.charCount || full.length,
        markdown: truncated ? full.slice(0, MAX_MATERIAL_CHARS) : full,
        truncated,
      },
    });
  } catch (error) {
    if (isAppError(error)) return next(error);
    logger.error('[admin-session-console] 读取学习者资料全文失败', { error });
    return next(new AppError(errorMessageOf(error, '读取学习者资料全文失败'), { status: 500, expose: true }));
  }
});

router.get('/:sessionId', async (req: Request, res, next) => {
  try {
    const { sessionId } = req.params;

    const [teachingSession, goalConversation] = await Promise.all([
      findTeachingSessionWithUser(sessionId),
      findGoalConversationWithUser(sessionId),
    ]);

    let data: unknown;
    if (teachingSession) {
      data = await buildTeachingConsole(teachingSession);
    } else if (goalConversation) {
      data = await buildGoalConsole(goalConversation);
    } else {
      throw new NotFoundError('会话不存在（非教学会话或目标对话）');
    }

    res.json({ success: true, data });
  } catch (error) {
    if (isAppError(error)) return next(error);
    logger.error('[admin-session-console] 获取真实会话控制台数据失败', { error });
    return next(new AppError(errorMessageOf(error, '获取真实会话控制台数据失败'), { status: 500, expose: true }));
  }
});

export { buildTeachingConsole, buildGoalConsole, buildTimeline };
export default router;

