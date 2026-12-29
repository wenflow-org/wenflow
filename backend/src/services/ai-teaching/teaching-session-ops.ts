/**
 * 教学会话操作域（架构审计 §5 行动 #2：AITeachingCoordinator 按领域拆分）
 *
 * 职责：会话查询（history/detail）、检查点提交与代码裁决（submitCheckpoint /
 * judgeCheckpointSubmission）、暂停/恢复/重置（pause/resume/reset）、虚拟会话超时同步、
 * 最新任务评估读取、超时收尾兜底（applyTimeoutWrapupFallback）与同伴消息处理
 * （processPeerMessage）。自 AITeachingCoordinator 迁出，行为不变；facade 保留委托。
 */
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { executeSkill, peerAgentDefinition } from '../../skills';
import { now } from '../../core/clock';
import { teachingSessionRepository, TeachingSessionConflictError, type TeachingFigure, type TeachingKnowledgePointState, type TeachingSessionMessage } from './TeachingSessionRepository';
import { applyWarmupExtractionForSession } from './warmup-writeback';
import { parseSessionArtifacts } from './checkpoint-shared';
import { recordSessionEvent } from './session-events.service';
import {
  TeachingCheckpoint,
  CheckpointSubmitPayload,
  CheckpointSubmitResult,
  buildJudgeContext,
  getPendingCheckpoint,
  judgeCheckpointAnswer,
  resolveCheckpointJudgement,
  normalizeCheckpointShape,
  projectMessagesForClient,
  recordCheckpointAttemptEvidence,
  stripCheckpointAnswerKeys,
} from './teaching-checkpoint';
import { buildTeachingStateWithArtifacts } from './teaching-classroom-flow';
import { cloneKnowledgePoints, type KnowledgePointStatus } from './teaching-knowledge-state';
import { lastMainAssistantMessage } from './teaching-main-transcript';
import type { ExitTicket, LessonContract, LessonReport } from './lesson-contract';
import { computeEffectiveDurationMinutes, hasLearnerTurn, pickPeerStrategy, projectWrapupForStudent } from './teaching-session-views';
import { reconcileWrapupForRead } from './wrapup-read-reconcile';
import { requireTeachingRevision } from './teaching-turn-shared';
import { processStudentMessage } from './teaching-turn-engine';
import learningStateService from '../learning/learning-state.service';
import { classifyLoad } from '../learning/learning-load-verdict';
import type { ReplanAdvisory } from './ReplanAdvisoryService';

/**
 * 检查点提交的对外结果（提交路由与幂等重放共用）：
 * 回合载荷 → `{passed, feedback, hint?, revision, checkpoint?, lessonContract?, lessonReport?, exitTicket?, branch?, lessonPhase?, figures?, diagrams?, images?, knowledgePoint?, knowledgePoints?, confirmCheck?, peerTriggered?, peerMessage?, peerStrategy?, peerFollowUpQuestions?, isCompletion?}`。
 */
interface CheckpointSubmitBranch {
  kind: string;
  need: string;
  active: string | null;
  remaining: number;
  parkingLot: Array<{ at: string; topic: string }>;
}

export function buildCheckpointSubmitResult(turn: {
  aiResponse: string;
  revision: number;
  analysis?: { confusionPoints?: string[] } | null;
  checkpointResolution?: { passed: boolean } | null;
  /** 引擎已按 checkpointForMessageResult 剥答案键；答错换题面重答时非空（2026-11-22 走查实锤） */
  checkpoint?: TeachingCheckpoint | null;
  /** 契约四件套随提交回合下发：小测是拿证据的主通道，漏了它契约卡只能等下一条普通消息才刷新 */
  lessonContract?: LessonContract | null;
  lessonReport?: LessonReport | null;
  exitTicket?: ExitTicket | null;
  branch?: CheckpointSubmitBranch | null;
  /**
   * 课堂阶段摘要：提交回合也必须下发。实测（2026-11-26）作答后的响应缺这个键，
   * 前端阶段条直接从「整合/迁移」跳回「协议未生效」——阶段机在跑，读数却断了。
   */
  lessonPhase?: Record<string, unknown> | null;
  figures?: TeachingFigure[];
  diagrams?: Array<{ engine: string; code: string; caption?: string | null }>;
  images?: Array<{ url: string; caption?: string | null; prompt?: string; kind?: string | null }>;
  knowledgePoint?: string | null;
  knowledgePoints?: KnowledgePointStatus[];
  confirmCheck?: { prompt?: string; actions: Array<{ label: string; message: string }> } | null;
  peerTriggered?: boolean;
  peerMessage?: string | null;
  peerStrategy?: string | null;
  peerFollowUpQuestions?: string[];
  isCompletion?: boolean;
  closureProposal?: import('./teaching-closure-proposal').TeachingClosureProposal | null;
}): CheckpointSubmitResult {
  const passed = turn.checkpointResolution?.passed === true;
  const hint = !passed && turn.analysis?.confusionPoints?.length
    ? `建议先回顾：${turn.analysis.confusionPoints.join('、')}`
    : undefined;
  return {
    passed,
    feedback: turn.aiResponse,
    ...(hint ? { hint } : {}),
    revision: turn.revision,
    // 答错就地换题面（#50）后：把最新待答检查点带回给前端挂新卡（已剥答案键）。
    // 答对/跳过/到顶强消时引擎给 null，键缺席——前端保持收卡不动。
    ...(turn.checkpoint ? { checkpoint: turn.checkpoint } : {}),
    // 契约卡实时读数（2026-11-22 链路#1 走查实锤：首答即对后页面仍显 0/1，
    // 库里报告已 1/1——契约四件套只随 /messages 下发，提交响应把它丢了）。
    // 出站与 /detail、/messages 同一把深剥离，裁决键绝不随行。
    ...(turn.lessonContract ? { lessonContract: stripCheckpointAnswerKeys(turn.lessonContract as unknown as Record<string, unknown>) } : {}),
    ...(turn.lessonReport ? { lessonReport: stripCheckpointAnswerKeys(turn.lessonReport as unknown as Record<string, unknown>) } : {}),
    ...(turn.exitTicket ? { exitTicket: stripCheckpointAnswerKeys(turn.exitTicket as unknown as Record<string, unknown>) } : {}),
    ...(turn.branch ? { branch: stripCheckpointAnswerKeys(turn.branch as unknown as Record<string, unknown>) } : {}),
    // 阶段摘要只含阶段名/段号/露出程度，无答案信息，不参与深剥离（同一把剥离也无副作用，但没必要）
    ...(turn.lessonPhase ? { lessonPhase: turn.lessonPhase } : {}),
    // 板书/结构图/配图、知识点进度、伴学触发与完课信号同步随提交响应下发，
    // 避免服务端落库新版 boardRevision 后前端白板永久卡在旧版本（需手动刷新才见新版）。
    ...(Array.isArray(turn.images) && turn.images.length ? { images: turn.images } : {}),
    ...(Array.isArray(turn.diagrams) && turn.diagrams.length ? { diagrams: turn.diagrams } : {}),
    ...(Array.isArray(turn.figures) && turn.figures.length ? { figures: turn.figures } : {}),
    ...(turn.knowledgePoint ? { knowledgePoint: turn.knowledgePoint } : {}),
    ...(Array.isArray(turn.knowledgePoints) && turn.knowledgePoints.length ? { knowledgePoints: turn.knowledgePoints } : {}),
    ...(turn.confirmCheck ? { confirmCheck: turn.confirmCheck } : {}),
    ...(turn.peerTriggered ? {
      peerTriggered: true,
      ...(turn.peerMessage ? { peerMessage: turn.peerMessage } : {}),
      ...(turn.peerStrategy ? { peerStrategy: turn.peerStrategy } : {}),
      ...(Array.isArray(turn.peerFollowUpQuestions) && turn.peerFollowUpQuestions.length
        ? { peerFollowUpQuestions: turn.peerFollowUpQuestions }
        : {}),
    } : {}),
    ...(turn.isCompletion === true ? { isCompletion: true } : {}),
    ...(turn.closureProposal ? { closureProposal: turn.closureProposal } : {}),
  };
}

/**
 * 检查点提交 → 落库学生消息文本。
 *
 * 形状先归一再分派：LLM 可能把带 options 的题标成 short_answer，前端按选项渲染并只提交
 * selectedOptionIds；若死守 type='short_answer' 要求 answerText，就会抛“缺少作答内容”。
 * 归一后 short_answer+options 按选择题处理，单/多选由答案键数量决定。
 */
export function resolveCheckpointAnswer(
  checkpoint: TeachingCheckpoint,
  payload: Pick<CheckpointSubmitPayload, 'selectedOptionIds' | 'answerText'>,
): string {
  const normalized = normalizeCheckpointShape(checkpoint);
  if (normalized.type === 'short_answer') {
    const answer = payload.answerText?.trim() || '';
    if (!answer) throw new Error('缺少作答内容');
    return answer;
  }

  const selectedOptionIds = Array.from(new Set(payload.selectedOptionIds || []));
  const options = Array.isArray(normalized.options) ? normalized.options : [];
  const selectedOptions = selectedOptionIds.map((optionId) => options.find((option) => option.id === optionId));
  if (selectedOptions.length === 0 || selectedOptions.some((option) => !option)) {
    throw new Error('提交的选项无效');
  }
  if (normalized.type === 'single_choice' && selectedOptions.length !== 1) {
    throw new Error('单选题只能提交一个选项');
  }
  return selectedOptions.map((option) => `${option!.id}. ${option!.text}`).join('；');
}

export async function getSessionHistory(userId: string, statuses?: string[]): Promise<Array<{
  id: string;
  subject: string;
  topic: string;
  taskId: string | null;
  startTime: Date;
  endTime: Date | null;
  duration: number | null;
  status: string;
  messageCount: number;
  /** 最近一条消息的时间（无消息回退到 startTime）：通知面板据此区分「进行中 / 空闲中」 */
  lastActiveAt: Date;
}>> {
  const sessions = await teachingSessionRepository.listByUser(userId, 50, statuses);
  return sessions.map((session) => ({
    id: session.id,
    subject: session.subject,
    topic: session.topic,
    taskId: session.taskId,
    startTime: session.startTime,
    endTime: session.endTime,
    duration: session.duration,
    status: session.status,
    messageCount: session.messages.length,
    lastActiveAt: lastMessageAt(session.messages) ?? session.startTime,
  }));
}

/**
 * 会话的最近活跃时刻 = 消息里最大的 timestamp；一条消息都没有（刚开课还没说话）时返回 null，
 * 由调用方回退到 startTime。坏时间戳一律跳过（不让一条脏数据把整条读数拖成 null）。
 */
function lastMessageAt(messages: TeachingSessionMessage[]): Date | null {
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const m of messages) {
    const ms = m?.timestamp ? Date.parse(String(m.timestamp)) : NaN;
    if (Number.isFinite(ms) && ms > latestMs) latestMs = ms;
  }
  return Number.isFinite(latestMs) ? new Date(latestMs) : null;
}

/**
 * 长期学习状态统一读 PMC 权威口径（与 /state/current、/state/trends 同源）。
 *
 * `wrapup.stateUpdate` 是结课时写入侧冻结的旧「按课 EWMA」快照：PMC 改造后它会与
 * 学习状态页并排矛盾（2026-10-23 走查实测：反馈页 KTL 8.6 / LSB 6.2 vs
 * 状态页 KTL 1.2 / LSB -6）。评估页走 `/sessions/:id/detail`、任务评估走
 * `/tasks/:taskId/evaluation/latest`，两条返回路径都必须经过这里。
 * wrapup 其余字段（总结/知识点/建议）保持冻结不变。
 */
async function withPmcLongTermState(
  wrapup: Record<string, unknown> | null | undefined,
  userId: string,
  asOf: Date | null,
): Promise<Record<string, unknown> | null | undefined> {
  if (!wrapup || !asOf) return wrapup;
  const pmcState = await learningStateService.getCurrentState(userId, { asOf });
  if (!pmcState) return wrapup;
  const stateUpdate = (wrapup.stateUpdate ?? {}) as Record<string, unknown>;
  return {
    ...wrapup,
    stateUpdate: {
      ...stateUpdate,
      lss: pmcState.lss,
      ktl: pmcState.ktl,
      lf: pmcState.lf,
      lsb: pmcState.lsb,
      mature: classifyLoad({ ktl: pmcState.ktl, lf: pmcState.lf }).mature,
      timestamp: pmcState.timestamp,
    },
  };
}

export async function getSessionDetail(sessionId: string, userId: string): Promise<{
  id: string;
  subject: string;
  topic: string;
  taskId: string | null;
  startTime: Date;
  endTime: Date | null;
  duration: number | null;
  status: string;
  messages: TeachingSessionMessage[];
  state: Record<string, unknown>;
  knowledgePoints?: TeachingKnowledgePointState[];
  wrapup?: Record<string, unknown> | null;
  advisory?: ReplanAdvisory | null;
  pendingCheckpoint?: TeachingCheckpoint | null;
  revision: number;
} | null> {
  const session = await teachingSessionRepository.getById(sessionId);
  if (!session || session.userId !== userId) {
    return null;
  }

  return {
    id: session.id,
    subject: session.subject,
    topic: session.topic,
    taskId: session.taskId,
    startTime: session.startTime,
    endTime: session.endTime,
    duration: session.duration,
    status: session.status,
    // 消息出口：剔除停写的调试信封并剥离答案键（#240，与 /users/me/sessions 共用同一投影）
    messages: projectMessagesForClient(session.messages),
    state: stripCheckpointAnswerKeys(session.teachingState || {}),
    knowledgePoints: session.knowledgeState,
    wrapup: projectWrapupForStudent(reconcileWrapupForRead(
      await withPmcLongTermState(session.wrapup, userId, session.endTime),
      { knowledgePoints: session.knowledgeState, messages: session.messages },
    )),
    advisory: (session.advisory as unknown as ReplanAdvisory | null) || null,
    // 答案键剔除后再给客户端：它只用于服务端代码裁决（审计 §7 P1-1）
    pendingCheckpoint: stripCheckpointAnswerKeys({ pendingCheckpoint: getPendingCheckpoint(session.teachingState) }).pendingCheckpoint ?? null,
    revision: session.revision,
  };
}

export async function submitCheckpoint(
  sessionId: string,
  checkpointId: string,
  payload: CheckpointSubmitPayload,
  expectedRevision?: number,
  /** 路由幂等键：传入后检查点结果与回合提交同事务落账本（崩溃后可重放） */
  idempotencyKey?: string,
  /** reserve/takeover 返回的 fencing token：旧 attempt 的迟到结算不得覆盖新尝试 */
  idempotencyAttemptToken?: string,
): Promise<CheckpointSubmitResult> {
  const operationClaim = await teachingSessionRepository.claimOperation(
    sessionId,
    `checkpoint:${checkpointId}`,
    ['active', 'timeout'],
    requireTeachingRevision(expectedRevision)
  );
  const session = operationClaim.session;

  const checkpoint = getPendingCheckpoint(session.teachingState);
  if (!checkpoint || checkpoint.id !== checkpointId) {
    await teachingSessionRepository.releaseOperation(sessionId, operationClaim.operationId);
    throw new Error('理解检查不存在或已处理');
  }

  try {
    // 跳过检查点：清除待处理检查点（记录历史，允许后续生成新检查点），不触发教学回合
    if (payload?.skip === true) {
      // 只有出题时声明了 allowSkip 才允许跳过（声明与行为一致；此前 allowSkip 只是下发给客户端的装饰）
      if (checkpoint.allowSkip !== true) {
        throw new Error('该检查点不允许跳过');
      }
      const teachingState: Record<string, unknown> = { ...(session.teachingState || {}) };
      delete teachingState.pendingCheckpoint;
      const nextArtifacts = { ...parseSessionArtifacts(teachingState) };
      delete nextArtifacts.pendingCheckpoint;
      teachingState.sessionArtifacts = nextArtifacts;
      const history = Array.isArray(teachingState.checkpointHistory)
        ? [...teachingState.checkpointHistory]
        : [];
      history.push({
        checkpointId,
        title: checkpoint.title,
        type: checkpoint.type,
        // 完整题面留档（TONIGHT-BROAD-2026-10-07 同题复问抑制）：跳过也算"已出过这道题"，
        // 后续候选同文时被 teaching-turn-engine 的 isDuplicateCheckpointQuestion 抑制。
        question: checkpoint.question,
        // 跳过的题也要能还原选项与答案键（答案键读侧统一剥离，不下发客户端）
        ...(checkpoint.options?.length
          ? { options: checkpoint.options.map((option) => ({ id: option.id, text: option.text })) }
          : {}),
        ...(checkpoint.correctOptionIds?.length
          ? { correctOptionIds: checkpoint.correctOptionIds.map(String) }
          : {}),
        submittedAt: new Date().toISOString(),
        passed: false,
        skipped: true,
        // 复述问标记随行（2026-11-13 修复批 4）：跳过也发生过「复述确认」这件事，
        // 标记不随行会让下一题的连击门槛漏读「上一问是否复述型」。
        ...(checkpoint.answerAlreadyGiven === true ? { answerAlreadyGiven: true as const } : {}),
      });
      teachingState.checkpointHistory = history.slice(-20);
      const skippedResult: CheckpointSubmitResult = {
        passed: false,
        feedback: '已跳过这个检查点，我们继续。',
        revision: (operationClaim.session.revision ?? 0) + 1,
      };
      await teachingSessionRepository.commitTurnState(sessionId, operationClaim.operationId, {
        messages: session.messages,
        messagesBaseCount: operationClaim.messagesBaseCount,
        knowledgeState: session.knowledgeState,
        teachingState,
        taskId: session.taskId,
        userId: session.userId,
        ...(idempotencyKey
          ? { settlement: { idempotencyKey, attemptToken: idempotencyAttemptToken, result: skippedResult as unknown as Record<string, unknown>, revision: skippedResult.revision } }
          : {}),
      });

      // H1 失败留痕（LEARNING_SCIENCE_AUDIT §3.9 遗留）：跳过是「未作答」收场，此前只留
      // checkpointHistory、不落证据行（分母缺位）。只留痕、不改写；幂等键防重复计数。
      await recordCheckpointAttemptEvidence(session, checkpoint, { outcome: 'skipped' });

      await recordSessionEvent({
        sessionId,
        kind: 'checkpoint.submitted',
        actor: 'user',
        status: 'info',
        revision: (operationClaim.session.revision ?? 0) + 1,
        payload: { checkpointId, type: checkpoint.type, skipped: true },
      });

      return skippedResult;
    }

    const answer = resolveCheckpointAnswer(checkpoint, payload);

    const turn = await processStudentMessage(
      sessionId,
      // 不回显「理解检查：」模板前缀（2026-10-10 真课审计：24 条学生消息带此 harness 工件）。
      // 题干已随 pendingCheckpoint 进入本回合模型输入，落库学生消息只保留作答本身。
      `我的答案：${answer}`,
      {
        operationClaim,
        checkpointId,
        // 代码裁决（答案键存在时）：把"对错"从模型自评里剥离出来（审计 §7 P1-1）
        // 2026-12-08：简答复核带上本课材料/板书口径——裁判只看题干等于盲判，
        // 课堂上已教定的判断会被通用教材口径误杀。
        checkpointJudgement: await resolveCheckpointJudgement(
          checkpoint,
          payload,
          judgeCheckpointAnswer(checkpoint, payload),
          undefined,
          buildJudgeContext(session.teachingState),
        ),
        checkpointSubmission: {
          selectedOptionIds: payload.selectedOptionIds,
          // 简答不落原文（可能含学生隐私细节），只留长度特征
          ...(payload.answerText ? { answerText: undefined } : {}),
        },
        idempotencyKey,
        idempotencyAttemptToken,
        // 账本存的是检查点对外结果而非回合原始载荷：重放时直接返回同一形状
        ...(idempotencyKey ? { settlementResult: (base: Record<string, unknown>) => buildCheckpointSubmitResult(base as unknown as Parameters<typeof buildCheckpointSubmitResult>[0]) } : {}),
      }
    );
    const passed = turn.checkpointResolution?.passed === true;
    const result = buildCheckpointSubmitResult(turn);
    await recordSessionEvent({
      sessionId,
      kind: 'checkpoint.submitted',
      actor: 'user',
      status: passed ? 'ok' : 'info',
      revision: turn.revision,
      payload: { checkpointId, type: checkpoint.type, passed, skipped: false },
    });
    return result;
  } catch (error) {
    await teachingSessionRepository.releaseOperation(sessionId, operationClaim.operationId);
    throw error;
  }
}

/**
 * 只做**代码裁决**（不跑教学回合）：供流式提交先把"对错"回给用户。
 *
 * 走查 B-1：检查点的对错由答案键算出（`judgedBy='code'`），本可立即告知，
 * 但此前要等一整个教学回合（实测 60–80s 的「判定中…」）才知道结果。
 * 返回 null 表示不可提前裁决（无待处理检查点 / 无答案键）⇒ 客户端照旧等 final。
 */
export async function judgeCheckpointSubmission(
  sessionId: string,
  checkpointId: string,
  payload: { selectedOptionIds?: string[]; answerText?: string }
): Promise<{ passed: boolean; judgedBy: string; detail: string | null } | null> {
  const session = await teachingSessionRepository.getById(sessionId);
  if (!session) return null;
  const checkpoint = getPendingCheckpoint(session.teachingState);
  if (!checkpoint || checkpoint.id !== checkpointId) return null;
  const judgement = judgeCheckpointAnswer(checkpoint, payload);
  if (!judgement) return null;
  // 简答需经语义与事实复核（未全命中防误杀、全命中防反证误判），这里返回 null ⇒ 客户端照旧等 final，避免提前广播错判。
  if (checkpoint.type === 'short_answer') return null;
  return {
    passed: judgement.passed === true,
    judgedBy: judgement.judgedBy,
    detail: judgement.detail ?? null,
  };
}

export async function pauseSession(
  sessionId: string,
  userId: string,
  reason: 'manual' | 'pagehide' | 'hidden' = 'manual',
  expectedRevision?: number
): Promise<number> {
  requireTeachingRevision(expectedRevision);
  const session = await teachingSessionRepository.getById(sessionId);
  if (!session || session.userId !== userId) {
    throw new Error('会话不存在');
  }
  if (['completed', 'discarded', 'superseded'].includes(session.status)) {
    throw new Error('已结束的会话无法暂停');
  }

  const sessionArtifacts = parseSessionArtifacts(session.teachingState);
  if (session.status === 'paused' && sessionArtifacts.pausedAt) {
    return session.revision;
  }

  const operationClaim = await teachingSessionRepository.claimOperation(
    sessionId,
    `pause:${reason}`,
    ['active', 'timeout'],
    expectedRevision
  );
  let committed = false;
  try {
    const currentArtifacts = parseSessionArtifacts(operationClaim.session.teachingState);
    await teachingSessionRepository.commitLifecycleState(sessionId, operationClaim.operationId, {
      status: 'paused',
      endTime: null,
      duration: null,
      teachingState: buildTeachingStateWithArtifacts(operationClaim.session.teachingState, {
        ...currentArtifacts,
        pausedAt: new Date().toISOString(),
        pauseReason: reason,
      }),
    });
    committed = true;
    return operationClaim.session.revision + 1;
  } finally {
    if (!committed) {
      await teachingSessionRepository.releaseOperation(sessionId, operationClaim.operationId);
    }
  }
}

/**
 * 恢复暂停的授课会话：把暂停时长累加进 pausedDurationMs，状态回到 active。
 * 用于页面切回标签页/窗口恢复可见时，避免把切走的时间计入学习时长。
 */
export async function resumeSession(
  sessionId: string,
  userId: string,
  expectedRevision?: number
): Promise<number> {
  requireTeachingRevision(expectedRevision);
  const session = await teachingSessionRepository.getById(sessionId);
  if (!session || session.userId !== userId) {
    throw new Error('会话不存在');
  }
  if (session.status !== 'paused') {
    return session.revision;
  }

  const sessionArtifacts = parseSessionArtifacts(session.teachingState);
  const wasPausedAt = typeof sessionArtifacts.pausedAt === 'string'
    ? new Date(sessionArtifacts.pausedAt).getTime()
    : null;
  if (!wasPausedAt || Number.isNaN(wasPausedAt)) {
    return session.revision;
  }
  const pausedDurationMs = Math.max(0, Date.now() - wasPausedAt)
    + Math.max(0, Number(sessionArtifacts.pausedDurationMs || 0));

  const operationClaim = await teachingSessionRepository.claimOperation(
    sessionId,
    'resume',
    ['paused'],
    expectedRevision
  );
  let committed = false;
  try {
    await teachingSessionRepository.commitLifecycleState(sessionId, operationClaim.operationId, {
      status: 'active',
      endTime: null,
      duration: null,
      teachingState: buildTeachingStateWithArtifacts(operationClaim.session.teachingState, {
        ...sessionArtifacts,
        pausedAt: null,
        pauseReason: null,
        pausedDurationMs,
        resumedAt: new Date().toISOString(),
      }),
    });
    committed = true;
    return operationClaim.session.revision + 1;
  } finally {
    if (!committed) {
      await teachingSessionRepository.releaseOperation(sessionId, operationClaim.operationId);
    }
  }
}

export async function resetSession(sessionId: string, userId: string, expectedRevision?: number): Promise<number> {
  requireTeachingRevision(expectedRevision);
  const session = await teachingSessionRepository.getById(sessionId);
  if (!session || session.userId !== userId) {
    throw new Error('会话不存在');
  }
  if (session.status === 'discarded') {
    return session.revision;
  }
  if (['completed', 'superseded'].includes(session.status)) {
    throw new Error('已结束的会话无法重置');
  }

  const operationClaim = await teachingSessionRepository.claimOperation(
    sessionId,
    'reset',
    ['active', 'paused', 'timeout'],
    expectedRevision
  );
  let committed = false;
  try {
    await teachingSessionRepository.commitLifecycleState(sessionId, operationClaim.operationId, {
      status: 'discarded',
      endTime: now(),
      duration: computeEffectiveDurationMinutes(operationClaim.session),
      clearOpenKey: true,
      teachingState: buildTeachingStateWithArtifacts(operationClaim.session.teachingState, {
        ...parseSessionArtifacts(operationClaim.session.teachingState),
        resetAt: new Date().toISOString(),
      }),
    });
    committed = true;
    return operationClaim.session.revision + 1;
  } finally {
    if (!committed) {
      await teachingSessionRepository.releaseOperation(sessionId, operationClaim.operationId);
    }
  }
}

/**
 * 记忆保持率提示（retrievability 学生端可视化）：查该用户低保持率的记忆点，注入 wrapup 供叙事引用。
 * 数值由 FSRS 公式确定性计算（零 LLM），wrapup 只做自然语言引用，禁止编造。
 */
export async function syncVirtualSessionTimeout(sessionId: string): Promise<void> {
  const sessions = await prisma.virtual_sessions.findMany({
    where: { currentStage: 'teaching' },
    select: {
      id: true,
      status: true,
      stageResults: true,
      logs: true,
    }
  });

  for (const session of sessions) {
    let stageResults: Record<string, unknown> = {};
    try {
      stageResults = JSON.parse(session.stageResults || '{}') || {};
    } catch {
      stageResults = {};
    }

    const learningState = (stageResults.teaching || {}) as Record<string, unknown>;
    if (learningState?.teachingSessionId !== sessionId) continue;

    const taskRuntime = (learningState.taskRuntime || {}) as Record<string, unknown>;
    const nextLearningState = {
      ...learningState,
      // 注意：不写 manualStop —— 这是系统自动超时而非人工停止，
      // 写 manualStop 会让前端显示「已手动停止」并污染停止口径（数据取证证实
      // failed 会话中大量 manualStop=true 实为超时连锁）。原因由 stoppedReason 表达。
      stoppedAt: new Date().toISOString(),
      stoppedReason: 'teaching-session-timeout',
      taskRuntime: {
        ...taskRuntime,
        status: 'timeout',
        error: '授课会话已超时，请重新开始 Learn',
        updatedAt: new Date().toISOString()
      }
    };

    let logs: unknown[] = [];
    try {
      logs = JSON.parse(session.logs || '[]');
    } catch {
      logs = [];
    }

    const hasTimeoutLog = logs.some((entry) => {
      const log = entry as { phase?: unknown; details?: { error?: unknown } | null } | null | undefined;
      return log?.phase === 'error' && log?.details?.error === 'TEACHING_SESSION_TIMEOUT';
    });
    const nextLogs = hasTimeoutLog
      ? logs
      : [
          ...logs,
          {
            timestamp: new Date().toISOString(),
            phase: 'error',
            details: {
              error: 'TEACHING_SESSION_TIMEOUT',
              output: {
                action: 'teaching-step-stopped',
                teachingSessionId: sessionId
              }
            }
          }
        ];

    await prisma.virtual_sessions.update({
      where: { id: session.id },
      data: {
        status: 'failed',
        stageResults: JSON.stringify({
          ...stageResults,
          learning: nextLearningState
        }),
        logs: JSON.stringify(nextLogs),
        updatedAt: new Date()
      }
    });
  }
}

export async function getLatestTaskEvaluation(taskId: string, userId: string): Promise<{
  sessionId: string;
  subject: string;
  topic: string;
  startTime: Date;
  endTime: Date | null;
  duration: number;
  messageCount: number;
  knowledgePoints: TeachingKnowledgePointState[];
  wrapup: Record<string, unknown> | null;
  advisory?: ReplanAdvisory | null;
} | null> {
  const target = await teachingSessionRepository.findLatestCompletedWithWrapup(userId, taskId);
  if (!target || !target.wrapup) {
    return null;
  }

  // 长期学习状态必须读 PMC 权威口径（与 /state/current、/state/trends 同源）。
  // wrapup.stateUpdate 是结课时写入侧冻结的旧「按课 EWMA」快照：PMC 改造后它会与
  // 学习状态页并排矛盾（实测反馈页 KTL 8.6 / LSB 6.2 vs 状态页 KTL 1.2 / LSB -6）。
  const wrapup: Record<string, unknown> | null = projectWrapupForStudent(reconcileWrapupForRead(
    await withPmcLongTermState(target.wrapup, userId, target.endTime),
    { knowledgePoints: target.knowledgeState, messages: target.messages },
  ));

  return {
    sessionId: target.id,
    subject: target.subject,
    topic: target.topic,
    startTime: target.startTime,
    endTime: target.endTime,
    // 反馈页/任务评估的有效时长：优先读收束写入的 duration 列；历史会话缺列时用同一
    // 纯函数按 endTime 补算（computeEffectiveDurationMinutes 已对已收束会话封口，
    // 不会因阅读时间变晚而膨胀）。这样报告、课后概要、结算台账是同一个数。
    duration: target.duration || (hasLearnerTurn(target) ? computeEffectiveDurationMinutes(target) : 0),
    messageCount: target.messages.filter((message) => message.role === 'user').length,
    knowledgePoints: target.knowledgeState,
    wrapup,
    advisory: (target.advisory as unknown as ReplanAdvisory | null) || null,
  };
}
/**
 * 超时会话兜底：写入轻量学习记录（不调 LLM），避免评估页出现
 * 「总结全空 + 用时 0 分钟」；用户之后恢复继续学习并正常结束时会被正式 wrapup 覆盖。
 */
export async function applyTimeoutWrapupFallback(sessionId: string): Promise<void> {
  try {
    const session = await teachingSessionRepository.getById(sessionId);
    if (!session || session.status !== 'timeout' || session.wrapup) return;

    // H1 失败留痕：超时收尾时仍挂起的检查点＝未作答收场（下方终态清理会静默清掉 pending）。
    // 在读态先捕获，清理成功后再写证据。
    const pendingCheckpointAtTimeout = getPendingCheckpoint(session.teachingState);

    // 活跃时长：按消息时间戳估算（间隔 > 20 分钟视为暂停），避免把 idle 时间算入
    const messages = Array.isArray(session.messages) ? session.messages : [];
    const times = messages
      .map((m) => (m.timestamp ? new Date(m.timestamp).getTime() : NaN))
      .filter((t) => Number.isFinite(t))
      .sort((a, b) => a - b);
    let activeMinutes = 0;
    for (let i = 1; i < times.length; i++) {
      activeMinutes += Math.min((times[i] - times[i - 1]) / 60000, 20);
    }
    const durationMinutes = Math.max(1, Math.round(activeMinutes));

    const knowledgePoints = cloneKnowledgePoints(session.knowledgeState);
    const mastered = knowledgePoints.filter((p) => p.status === 'mastered').map((p) => p.name);
    const learning = knowledgePoints.filter((p) => p.status === 'learning').map((p) => p.name);

    const wrapup = {
      status: 'summary-only' as const,
      sources: { summary: 'timeout-fallback' as const, evaluation: 'failed' as const },
      duration: durationMinutes,
      summary: {
        topicSummary: '本次会话未正常结束，为你保留了基础学习记录。',
        knowledgeSummary: mastered.length > 0 ? `已掌握：${mastered.join('、')}。` : '暂未确认掌握的知识点。',
        practiceAdvice: '重新开始本节，完成一次完整的学习后这里会给出完整建议。',
        learningEvaluation: '未生成学习评价。',
        knowledgeItems: knowledgePoints.map((p) => {
          // D9（A/B 报告 2026-10-13）：超时兜底同样没有课堂证据，不得把看板 mastered
          // 原样搬出来宣称"会话中确认掌握"——降级为待复习，evidence 如实点明是看板快照。
          const claimMastered = p.status === 'mastered';
          return {
            name: p.name,
            status: claimMastered ? 'review' : p.status,
            progress: claimMastered ? Math.min(p.progress ?? 0, 90) : (p.progress ?? 0),
            evidence: claimMastered
              ? '这条先按知识看板上的进度保留；建议课后自测确认是否真的掌握。'
              : '这条暂时还没在课堂上确认；建议用一道小题再确认。',
          };
        }),
        keyTakeaways: [] as string[],
        actionPlan: [] as string[],
        evaluationHighlights: null,
        metricInterpretation: {
          session: '未生成本节课堂表现。',
          longTerm: '未生成长期状态评估。',
        },
        summaryVersion: 'v2',
      },
      evaluation: null,
      progress: {
        newlyMastered: mastered,
        movedToReview: [] as string[],
        stillLearning: learning,
        unchangedMastered: [] as string[],
      },
      evidence: {
        turnCount: messages.length,
        avgUnderstanding: null,
        avgEngagement: null,
        dominantCognitiveLevel: null,
        lastCognitiveLevel: null,
        topConfusionPoints: [] as string[],
        emotionalSignals: { positive: 0, neutral: 0, frustrated: 0, confused: 0 },
        completionCandidateSeen: false,
      },
    };

    const hasLearnerEvidence = messages.some((m) => m.role === 'user');
    const guarded = await prisma.teaching_sessions.updateMany({
      where: { id: sessionId, status: 'timeout', wrapup: null },
      data: {
        // 零证据抑制（全量测试报告 #6）：0 条学员消息的会话（实测 T4/T5 msgs=1/users=0）不写
        // 「学习记录」——这类记录纯占学员评估页展示位、无任何学习证据；终态清理照常做，
        // 状态机行为（timeout + 清 pending 检查点）不变。
        // 时长与 wrapup 同批落列：超时路径从不写 duration 列（timeoutIfIdle/timeoutIfPaused 只改
        // status/endTime），列表页读列就会在「停在 x/y」旁边显示「—」——有学员证据时把按消息
        // 时间戳算出的活跃时长一并写列，别只留在 wrapup.duration 里。
        ...(hasLearnerEvidence ? { wrapup: JSON.stringify(wrapup), duration: durationMinutes } : {}),
        ...(() => {
          // 终态清理：移除待处理检查点，避免详情接口残留
          const state = session.teachingState && typeof session.teachingState === 'object'
            ? { ...session.teachingState }
            : {};
          delete (state as Record<string, unknown>).pendingCheckpoint;
          const artifacts = state.sessionArtifacts && typeof state.sessionArtifacts === 'object'
            ? { ...state.sessionArtifacts }
            : {};
          delete (artifacts as Record<string, unknown>).pendingCheckpoint;
          state.sessionArtifacts = artifacts;
          return { teachingState: JSON.stringify(state) };
        })()
      }
    });
    if (guarded.count !== 1) {
      logger.info('[AITeaching] 兜底 wrapup 被跳过（会话已离开 timeout 或已有正式总结）', { sessionId });
      return;
    }

    // H1 失败留痕：终态清理已生效——若此前有挂起检查点，补一条 checkpoint:attempt（unresolved）。
    if (pendingCheckpointAtTimeout) {
      await recordCheckpointAttemptEvidence(session, pendingCheckpointAtTimeout, { outcome: 'unresolved' });
    }
    if (!hasLearnerEvidence) {
      logger.info('[AITeaching] 零证据超时会话跳过兜底学习记录（仅终态清理）', { sessionId });
      return;
    }
    logger.info('[AITeaching] 超时会话已写入兜底学习记录', { sessionId, durationMinutes });
    // 兜底收尾也要回写课内温故（18 号报告 N10）：课上作答后直接超时/放弃，
    // 温故结果此前永不落地（正常 end_only / complete_task 路径早已回写）。失败不影响兜底。
    // D3-06（2026-12-29）：兜底只回写已有明确 outcome 的温故点；askedAt 无 outcome 的
    // not-recalled 推断留给后续正式收束，避免超时旧评分占住 (sessionId, evidenceKey)
    // 去重键、恢复后真正答出的新结果被消费端跳过。
    await applyWarmupExtractionForSession(session, { includeInferredNotRecalled: false });
  } catch (error) {
    logger.warn('[AITeaching] 超时会话兜底记录写入失败', {
      sessionId,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

interface PeerSkillOutput {
  internal?: {
    ext?: {
      peer?: {
        message?: string;
        strategy?: string;
        followUpQuestions?: unknown;
      };
    };
  };
  userVisible?: string;
}

export async function processPeerMessage(
  sessionId: string,
  message: string
): Promise<{
  peerResponse: string;
  strategy: string | null;
  followUpQuestions: string[];
}> {
  const session = await teachingSessionRepository.getById(sessionId);
  if (!session) {
    throw new Error('会话不存在或已结束');
  }
  if (session.status !== 'active' && session.status !== 'timeout') {
    throw new TeachingSessionConflictError('课堂已结束，无法继续伴学对话', 'TEACHING_SESSION_STATE_CHANGED');
  }

  // 伴学历史从已落库消息中恢复（peer 标记），不再依赖进程内 Map
  const peerHistory = session.messages
    .filter((item) => item.peer === true)
    .map((item) => ({ role: item.role, content: item.content }));

  const peerState = ((session.teachingState as Record<string, unknown> | null)?.analysis ?? {}) as {
    cognitiveLevel?: unknown;
    understanding?: unknown;
    loadIndex?: unknown;
    emotionalState?: unknown;
  };
  // 老师最近一句：跳过伴学的 assistant（peer:true），否则下一轮伴学会把上一句伴学当老师口径。
  const lastAssistantReply = lastMainAssistantMessage(session.messages)?.content || '';
  const peerResult = (await executeSkill(peerAgentDefinition, {
    input: {
      topic: session.topic,
      strategy: pickPeerStrategy(peerState.cognitiveLevel),
      studentMessage: message,
      // 老师最近一条回复原文（2026-09-25 对齐调整，与 engine 主动触发路径一致）：
      // 老师刚提问等学生答 → 不代答；老师搁置某话题 → 不再追
      tutorLatestReply: lastAssistantReply,
      tutorContext: session.messages.slice(-6).map((item) => ({
        role: item.role,
        content: item.content,
      })),
      cognitiveLevel: peerState.cognitiveLevel,
      understanding: peerState.understanding,
      loadIndex: peerState.loadIndex ?? null,
      emotionalState: peerState.emotionalState ?? null,
      peerHistory,
    },
    context: {
      userId: session.userId,
      sessionId: session.id,
    },
  }, {
    contextEnvelope: {
      schemaVersion: 'context-envelope/v1',
      principal: { userId: session.userId },
      session: { sessionId: session.id, taskId: session.taskId },
    },
  })) as PeerSkillOutput;

  const peerResponse = peerResult.internal?.ext?.peer?.message || peerResult.userVisible || '';
  const peerExt = peerResult.internal?.ext?.peer || null;
  const strategy = peerExt?.strategy || null;
  const followUpQuestions = Array.isArray(peerExt?.followUpQuestions)
    ? peerExt.followUpQuestions.filter((q: unknown) => typeof q === 'string' && q.trim())
    : [];
  // 伴学对话落库（带 peer 标记），页面刷新后不丢失
  const now = new Date().toISOString();
  await teachingSessionRepository.appendPeerMessages(sessionId, [
    { role: 'user', content: message, timestamp: now, peer: true },
    { role: 'assistant', content: peerResponse, timestamp: now, peer: true },
  ]);
  return { peerResponse, strategy, followUpQuestions };
}
