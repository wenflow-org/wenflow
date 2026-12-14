import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { safeJsonParse } from '../../utils/safe-json';
import { recordDegradation } from '../../skills/degradation-telemetry';
import { executeSkill, virtualLearnerMemoryCuratorDefinition } from '../../skills';
import { learningStateService } from '../../services/learning/learning-state.service';
import { buildLearnerMemorySnapshot, deriveCuratedSelfState, extractSelfStateFromTrace, recordCompletedArtifact, writeProfileConceptsAfterLesson, type LessonKnowledgePoint, type SelfReportedLearnerState } from './learner-memory';
import { buildMemoryRecallHints, type MemoryRecallHint } from './memory-recall';
import { buildCheckpointAction } from './blackbox-checkpoint';
import { isExtensionSourceSettled, type LearnerAction, type LearnerObservation, type PlatformControlReceipt, type PlatformInteractionResult, type TaskCompletionCheckpoint } from './contracts';
import { PlatformUserAdapter, type FlowHomeSnapshot } from './platform-user-adapter';
import { assertBlackboxSessionMode, VirtualSessionModeError } from './session-mode';
import { asErrorLike, type StageResults, type VirtualSessionRow } from './vlab-types';
import {
  BlackboxDatabaseBusyError,
  BlackboxLeaseLostError,
  BlackboxReconciliationPendingError,
  BlackboxRunStateError,
  BlackboxSessionBusyError,
  TERMINAL_SESSION_STATUSES,
  parseStageResults,
  type BlackboxRunnerHost,
} from './blackbox-runner.errors';

export function degradedFlowHome(runner: BlackboxRunnerHost, message: string): FlowHomeSnapshot {
    return {
      capturedAt: new Date().toISOString(),
      primaryPathId: null,
      nextTask: null,
      stats: null,
      paths: [],
      recentSessions: [],
      learningState: null,
      review: null,
      achievements: null,
      guidance: null,
      errors: [{ endpoint: 'flow-home', message }]
    }
  }

  /** 课后评价页摘要（只留反馈正文与关键读数，不落整页原始载荷） */
export function compactTaskEvaluation(runner: BlackboxRunnerHost, evaluation: Record<string, unknown> | null): Record<string, unknown> | null {
    if (!evaluation) return null
    const wrapup = (evaluation.wrapup || {}) as Record<string, unknown>
    const summary = (wrapup.summary || {}) as Record<string, unknown>
    const points = Array.isArray(evaluation.knowledgePoints) ? evaluation.knowledgePoints : []
    return {
      available: true,
      sessionId: evaluation.sessionId ?? null,
      duration: runner.numberOrNull(evaluation.duration),
      messageCount: runner.numberOrNull(evaluation.messageCount),
      knowledgePoints: points.slice(0, 10).map((item: Record<string, unknown>) => ({
        name: typeof item?.name === 'string' ? item.name : null,
        status: typeof item?.status === 'string' ? item.status : null,
        progress: runner.numberOrNull(item?.progress),
      })),
      feedback: {
        topicSummary: runner.timelineText(summary.topicSummary, 400),
        learningEvaluation: runner.timelineText(summary.learningEvaluation, 400),
        practiceAdvice: runner.timelineText(summary.practiceAdvice, 400),
        knowledgeSummary: runner.timelineText(summary.knowledgeSummary, 400),
      },
      advisoryPresent: !!evaluation.advisory,
    }
  }

export function numberOrNull(runner: BlackboxRunnerHost, value: unknown): number | null {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }

  /** 落库/裁判用的学习台快照（去掉逐任务明细，只留选课所需摘要） */
export function compactFlowHome(runner: BlackboxRunnerHost, home: FlowHomeSnapshot): Record<string, unknown> & {
    errors: Array<{ endpoint: string; message: string }>
  } {

    return {
      capturedAt: home.capturedAt,
      primaryPathId: home.primaryPathId,
      nextTask: home.nextTask,
      stats: home.stats,
      paths: home.paths.map(({ tasks, ...rest }) => ({ ...rest, taskCount: tasks.length })),
      recentSessions: home.recentSessions.slice(0, 3),
      learningState: home.learningState,
      review: home.review,
      achievements: home.achievements,
      guidance: home.guidance,
      errors: home.errors,
    }
  }

export function currentTaskCompletionCheckpoint(runner: BlackboxRunnerHost, control: PlatformControlReceipt): TaskCompletionCheckpoint | null {
    const checkpoint = control.taskCompletionCheckpoint
    if (!checkpoint || typeof checkpoint !== 'object') return null
    if (checkpoint.taskId !== control.taskId || checkpoint.teachingSessionId !== control.teachingSessionId) return null
    if (!['teaching_finalized', 'task_completed'].includes(checkpoint.status)) return null
    return checkpoint
  }

export function checkpointTeachingRevision(runner: BlackboxRunnerHost, primary: unknown, fallback: unknown): number | null {
    if (Number.isInteger(primary) && Number(primary) >= 0) return Number(primary)
    if (Number.isInteger(fallback) && Number(fallback) >= 0) return Number(fallback)
    return null
  }

  /**
   * 黑盒任务结算后的记忆回写：
   * - 从 teaching session 的 knowledgeState（课堂知识看板）回写画像概念
   * - 登记「做完的事」（成果物，含验收标准 / 课堂掌握概念）
   * best-effort：失败不阻断任务完成主流程。
   */
export async function persistLearnerMemoryAfterTask(runner: BlackboxRunnerHost, session: VirtualSessionRow,
    taskId: string,
    teachingSessionId: string,
    state: StageResults): Promise<void> {
    try {
      const [teaching, task] = await Promise.all([
        prisma.teaching_sessions.findUnique({ where: { id: teachingSessionId } }).catch(() => null),
        prisma.subtasks.findUnique({ where: { id: taskId } }).catch(() => null),
      ]);
      const knowledgePoints: LessonKnowledgePoint[] = Array.isArray(teaching?.knowledgeState)
        ? (teaching.knowledgeState as LessonKnowledgePoint[]).filter(
            (kp) => kp && typeof kp.name === 'string' && kp.name.trim()
          )
        : [];
      // 内部提炼：从私有状态轨迹（模拟器自己的收束轮自述）提取，而非抄老师侧看板
      const trace = Array.isArray(state.blackbox?.learnerPrivateStateTrace)
        ? state.blackbox.learnerPrivateStateTrace
        : null;
      const selfState = extractSelfStateFromTrace(trace, taskId);
      // 记忆提炼 skill（LLM 主路径，失败走确定性 fallback）
      const curated = await runner.runMemoryCurator(session, state, teachingSessionId, task, trace);
      // P1-2：mastery 取 curator confidence（不再写死 0.85）；taskDone 尊重学习者原话
      const effectiveSelfState: SelfReportedLearnerState | null = curated
        ? deriveCuratedSelfState(selfState, {
            mastered: curated.masteredConcepts,
            struggle: curated.struggleConcepts,
            // 任务行上没有 linkedConcept 这一列：全仓读任务概念的惯例是 linkedConceptName || coreConcept
            // （见 teaching-context-knowledge.ts、path-concept-names.ts）。此前写成 task?.linkedConcept，
            // 该键恒为 undefined，兜底概念因此从来没生效过。
            fallbackConcept: task?.linkedConceptName || task?.coreConcept || null,
          })
        : selfState;
      await writeProfileConceptsAfterLesson(session.userId, knowledgePoints, {
        source: 'blackbox',
        selfState: effectiveSelfState,
        curatedConcepts: curated
          ? { mastered: curated.masteredConcepts, struggling: curated.struggleConcepts.map((s) => s.name), transferEvidence: curated.transferEvidence }
          : null,
      });
      await recordCompletedArtifact({
        userId: session.userId,
        taskId,
        taskTitle: task?.title || '当前任务',
        artifactType: task?.taskType || null,
        deliverable: task?.acceptanceCriteria || null,
        knowledgePoints,
        selfState: effectiveSelfState,
        milestoneTitle: (task as { milestones?: { title?: string | null } } | null)?.milestones?.title || null,
        memoryDelta: curated?.memoryDelta || null,
        memoryCurated: curated ? {
          // P2-32：evidence/confidence/severity 随名单落库（不再只留 name）
          mastered: curated.masteredConcepts,
          struggling: curated.struggleConcepts,
          selfCalibration: curated.selfCalibration,
          selfCalibrationBias: curated.selfCalibrationBias,
        } : undefined,
      });
    } catch (error) {
      logger.warn('[Blackbox] 虚拟学习者记忆回写失败（不影响任务完成）', {
        sessionId: session.id,
        taskId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * 调用记忆提炼 skill（LLM 主路径；失败返回 null，由确定性 fallback 兜底）。
   * 输入：画像 + 本课回合压缩序列 + 当前任务 + 旧记忆。
   */
export async function runMemoryCurator(runner: BlackboxRunnerHost, session: VirtualSessionRow,
    state: StageResults,
    teachingSessionId: string,
    task: { title: string; linkedConcept?: string | null; acceptanceCriteria?: string | null } | null,
    trace: Array<Record<string, unknown>> | null): Promise<{
    masteredConcepts: Array<{ name: string; evidence: string; confidence: number }>;
    struggleConcepts: Array<{ name: string; blocker: string; severity: string }>;
    selfCalibration: string;
    selfCalibrationBias: 'accurate' | 'overestimate' | 'underestimate' | 'unknown';
    memoryDelta: string;
    transferEvidence: import('../../skills/simulation-memory-curate').TransferEvidence[];
  } | null> {

    try {
      const profile = await prisma.virtual_learner_profiles.findUnique({ where: { id: session.virtualProfileId } });
      if (!profile) return null;
      const persona = {
        ...safeJsonParse<Record<string, unknown>>(profile.profile, {}),
        learningGoal: profile.learningGoal,
      };
      // 从私有轨迹构建回合压缩序列（只取 teaching 阶段）
      const teachingEntries = (trace || []).filter((entry) => entry?.stage === 'teaching');
      // P2-32：turn 用轨迹里的**绝对序号**（sequence），slice 窗口内序号落库会误导回溯
      const absoluteStart = Math.max(0, teachingEntries.length - 24);
      const turnSequence = teachingEntries
        .slice(-24)
        .map((entry, index) => {
          const s = (entry?.state && typeof entry.state === 'object' ? entry.state : {}) as Record<string, unknown>;
          const f = (s.learnerFeedback && typeof s.learnerFeedback === 'object' ? s.learnerFeedback : {}) as Record<string, unknown>;
          const absoluteTurn = Number.isFinite(Number(entry?.sequence))
            ? Number(entry.sequence)
            : absoluteStart + index + 1;
          return {
            turn: absoluteTurn,
            reply: typeof s.reply === 'string' ? s.reply : '',
            emotion: typeof s.emotion === 'string' ? s.emotion : null,
            learnerState: {
              phaseFocus: typeof s.phaseFocus === 'string' ? s.phaseFocus : undefined,
              conceptualMastery: typeof s.conceptualMastery === 'number' ? s.conceptualMastery : undefined,
              taskUnderstanding: typeof s.taskUnderstanding === 'number' ? s.taskUnderstanding : undefined,
              wantsHint: typeof s.wantsHint === 'boolean' ? s.wantsHint : undefined,
            },
            learnerFeedback: {
              selfReportedTaskDone: typeof f.selfReportedTaskDone === 'boolean' ? f.selfReportedTaskDone : undefined,
              confidence: typeof f.confidence === 'number' ? f.confidence : undefined,
              wantsMoreHelp: typeof f.wantsMoreHelp === 'boolean' ? f.wantsMoreHelp : undefined,
              remainingBlockers: Array.isArray(f.remainingBlockers) ? f.remainingBlockers : undefined,
            },
          };
        });
      // 若轨迹无 teaching 回合（异常），回退 teaching session 消息
      // （buildFallbackTurnSequence 是 async——必须 await，否则传下去的是 Promise 而非数组，
      //  projectSimulatorPayload 的 Array.isArray 守卫会把它当空序列，回退路径静默失效）
      const effectiveTurns = turnSequence.length > 0
        ? turnSequence
        : await runner.buildFallbackTurnSequence(teachingSessionId);
      const existing = await buildLearnerMemorySnapshot(session.userId, { limit: 30 }).catch(() => null);
      const result = await executeSkill(virtualLearnerMemoryCuratorDefinition, {
        persona,
        turnSequence: effectiveTurns,
        currentTask: {
          title: task?.title || null,
          linkedConcept: task?.linkedConcept || null,
          acceptanceCriteria: task?.acceptanceCriteria || null,
        },
        existingKnown: existing?.mastered.map((m) => m.name) || [],
        existingStruggle: existing?.struggling.map((m) => m.name) || [],
      });
      // P1-1：executeSkill 已解包（skills/index.ts:296-301 return result.output），
      // 返回值就是 output 本身——不能再检查 result.success（恒 undefined → 恒 return null）。
      const output = result as Record<string, unknown> | null;
      if (!output || typeof output !== 'object') return null;
      return {
        masteredConcepts: Array.isArray(output.masteredConcepts) ? output.masteredConcepts : [],
        struggleConcepts: Array.isArray(output.struggleConcepts) ? output.struggleConcepts : [],
        transferEvidence: Array.isArray(output.transferEvidence) ? output.transferEvidence : [],
        selfCalibration: typeof output.selfCalibration === 'string' ? output.selfCalibration : '',
        selfCalibrationBias: output.selfCalibrationBias === 'accurate'
          || output.selfCalibrationBias === 'overestimate'
          || output.selfCalibrationBias === 'underestimate'
          || output.selfCalibrationBias === 'unknown'
          ? output.selfCalibrationBias
          : 'unknown',
        memoryDelta: typeof output.memoryDelta === 'string' ? output.memoryDelta : '',
      };
    } catch (error) {
      logger.warn('[Blackbox] 记忆提炼 skill 调用失败，走确定性 fallback', {
        sessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** 回退：从 teaching session 消息构建回合序列（轨迹缺失时） */
export async function buildFallbackTurnSequence(runner: BlackboxRunnerHost, teachingSessionId: string): Promise<Array<Record<string, unknown>>> {
    try {
      const teaching = await prisma.teaching_sessions.findUnique({ where: { id: teachingSessionId } });
      const raw = teaching?.messages ?? null;
      const messages = typeof raw === 'string'
        ? safeJsonParse<Array<Record<string, unknown>>>(raw, [])
        : Array.isArray(raw)
          ? raw
          : [];
      // P2-32：与主路径同口径，turn 用 messages 里的绝对序号（不是 slice 窗口内序号）。
      // 只取学习者自己的发言：把 assistant/teacher 消息当 reply 送进提炼器，等于用老师的嘴
      // 给学习者做自评，curator 会从教师讲解里"提炼"出虚假掌握证据（独立评审 P2）。
      const learnerMessages = messages.filter((m: Record<string, unknown>) => m?.role === 'user' || m?.role === 'learner');
      const fallbackWindow = learnerMessages.slice(-24);
      const fallbackOffset = Math.max(0, learnerMessages.length - fallbackWindow.length);
      return fallbackWindow.map((m: Record<string, unknown>, index: number) => ({
        turn: fallbackOffset + index + 1,
        reply: typeof m.content === 'string' ? m.content : '',
        emotion: null,
        learnerState: undefined,
        learnerFeedback: undefined,
        role: 'learner',
      }));
    } catch {
      return [];
    }
  }

  /**
   * 组装学习者记忆快照（knowledgeSnapshot 用）：
   * - 画像 knownConcepts（历次课后沉淀的已掌握概念）
   * - memory_traces 到期复习点（旧知唤醒：记得学过、但快忘了）
   * - 画像 struggleConcepts（仍在学/易混淆）
   * - 最近完成事项（成果物标题）
   * 当前任务概念固定附加在首位（保持「当前在看什么」）。
   */
  /**
   * 学习者页面可见的本节知识看板：只放当前任务锚点。
   * 画像长期记忆（mastered/dueReview/struggling）走 learnerMemory；混进看板会让
   * 模拟器自评过度贴合教师后台判定（2026-11-21 黑盒边界审计）。
   */
export function buildLearnerKnowledgeSnapshot(runner: BlackboxRunnerHost, visibleTask: LearnerObservation['visibleTask'] | undefined): Array<{ name: string; status: string; progress: number }> {
    const currentName = visibleTask?.linkedConcept || visibleTask?.title || null;
    return currentName ? [{ name: String(currentName), status: 'learning', progress: 40 }] : [];
  }

  /**
   * 组装学习者记忆（learnerMemory 用，供模拟器自然引用）：
   * 已掌握 / 到期复习 / 易混淆 + 最近完成事项（成果物标题）。
   */
export async function buildLearnerMemoryForSimulator(runner: BlackboxRunnerHost, userId: string): Promise<{
    mastered: string[];
    dueReview: string[];
    struggling: string[];
    recentCompleted: string[];
  } | null> {

    const memory = await buildLearnerMemorySnapshot(userId, { limit: 8 }).catch(() => null);
    if (!memory) return null;
    return {
      mastered: memory.mastered.map((item) => item.name),
      dueReview: memory.dueReview.map((item) => item.name),
      struggling: memory.struggling.map((item) => item.name),
      recentCompleted: memory.recentTaskTitles,
    };
  }

  /**
   * Q4：组装 learnerMemory + 到期旧知的概率化提取提示（确定性，可回放）。
   * 只读、不改状态；按 (会话, stepIndex, 概念) 派生随机流。
   */
export async function buildLearnerMemoryContextForSimulator(runner: BlackboxRunnerHost, userId: string,
    sessionId: string,
    stepIndex: number): Promise<{ learnerMemory: { mastered: string[]; dueReview: string[]; struggling: string[]; recentCompleted: string[] } | null; memoryRecall: MemoryRecallHint[] }> {
    const memory = await buildLearnerMemorySnapshot(userId, { limit: 8 }).catch(() => null);
    if (!memory) return { learnerMemory: null, memoryRecall: [] };
    return {
      learnerMemory: {
        mastered: memory.mastered.map((item) => item.name),
        dueReview: memory.dueReview.map((item) => item.name),
        struggling: memory.struggling.map((item) => item.name),
        recentCompleted: memory.recentTaskTitles,
      },
      memoryRecall: buildMemoryRecallHints({
        memory,
        experimentRunSeed: sessionId,
        virtualLearnerId: userId,
        sessionId,
        stepIndex: Number.isFinite(stepIndex) ? stepIndex : 0,
      }),
    };
  }

export async function persistTaskCompletionCheckpoint(runner: BlackboxRunnerHost, sessionId: string,
    state: StageResults,
    checkpoint: TaskCompletionCheckpoint,
    projectionKey?: string
  ) {
    const fresh = await runner.getSession(sessionId)
    runner.assertMutableSession(fresh)
    const latestState = parseStageResults(fresh.stageResults, state)
    const projectedCommandIds = Array.isArray(latestState.blackbox?.projectedCommandIds)
      ? latestState.blackbox.projectedCommandIds : []
    if (projectionKey && projectedCommandIds.includes(projectionKey)) return
    const control = {
      ...(latestState.blackbox?.control || {}),
      taskCompletionCheckpoint: checkpoint
    }
    if (control.terminalReason === 'completed' && control.runCompleted !== true) delete control.terminalReason
    const nextState = {
      ...latestState,
      blackbox: {
        ...(latestState.blackbox || {}),
        control,
        ...(projectionKey
          ? { projectedCommandIds: [...projectedCommandIds, projectionKey].slice(-200) }
          : {})
      }
    }
    await runner.assertCurrentLease(sessionId)
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: { stageResults: JSON.stringify(nextState), updatedAt: new Date() }
    })
  }

export async function persistTaskCompletionCheckpointAfterExternal(runner: BlackboxRunnerHost, sessionId: string,
    state: StageResults,
    checkpoint: TaskCompletionCheckpoint) {
    try {
      const receipt = await runner.journalCheckpointReceipt(sessionId, checkpoint)
      await runner.persistTaskCompletionCheckpoint(sessionId, state, checkpoint, receipt?.projectionKey)
    } catch (error: unknown) {
      if (error instanceof BlackboxReconciliationPendingError) throw error
      if (error instanceof BlackboxLeaseLostError || error instanceof BlackboxDatabaseBusyError) throw error
      throw runner.reconciliationPendingError(error)
    }
  }

export function taskCompletionRetryResult(runner: BlackboxRunnerHost, control: PlatformControlReceipt,
    checkpoint: TaskCompletionCheckpoint,
    latestObservation: LearnerObservation | undefined,
    teachingEndResult: PlatformInteractionResult | null,
    error: unknown,
    taskCompleted = false): PlatformInteractionResult {
    const errorMessage = String(asErrorLike(error).message || '任务完成同步失败').slice(0, 300)
    const visibleMessage = taskCompleted
      ? `任务已完成，但学习路径刷新失败：${errorMessage}。请重试刷新学习路径。`
      : `课堂已结束，但任务完成同步失败：${errorMessage}。请重试完成任务。`
    return {
      observation: {
        stage: 'teaching',
        visibleMessages: [
          ...(teachingEndResult?.observation?.visibleMessages || []),
          { role: 'platform', content: visibleMessage }
        ],
        visibleTask: latestObservation?.visibleTask,
        availableActions: ['confirm_complete', 'abandon'],
        lastActionResult: { status: 'error', visibleMessage }
      },
      control: {
        learningPathId: control.learningPathId,
        teachingSessionId: checkpoint.teachingSessionId,
        teachingRevision: checkpoint.teachingRevision,
        taskId: checkpoint.taskId,
        taskCompleted,
        platformStage: taskCompleted ? 'path-refresh-pending' : 'task-completion-pending',
        taskCompletionCheckpoint: checkpoint
      },
      diagnostic: {
        teachingEnd: teachingEndResult?.diagnostic || null,
        completedTask: {
          status: taskCompleted ? 'completed_path_refresh_pending' : 'pending_retry',
          error: {
            name: String(asErrorLike(error).name || 'Error'),
            message: errorMessage,
            status: typeof asErrorLike(error).status === 'number' ? asErrorLike(error).status : null
          }
        }
      }
    }
  }

  /**
   * 路径生成失败后的自动重试（与真人「重试 / 补跑阶段设计」按钮同端点）。
   * 返回一条**非错误**的路径观察：会话保持 running，下一轮 autoStep 继续轮询生成状态。
   */
export async function retryPathGeneration(runner: BlackboxRunnerHost, session: VirtualSessionRow,
    state: StageResults,
    adapter: PlatformUserAdapter,
    observed: PlatformInteractionResult,
    attempt: number,
    retryType: string | null): Promise<PlatformInteractionResult> {
    const pathId = observed.control.learningPathId || observed.observation.visiblePath?.id
    if (!pathId) {
      throw new BlackboxRunStateError('缺少学习路径，无法重试生成', 'BLACKBOX_PATH_NOT_AVAILABLE')
    }
    const { message } = await adapter.retryPath(pathId, retryType)
    logger.info('[Blackbox] 路径生成失败，自动重试（与真人页面同端点）', {
      sessionId: session.id,
      pathId,
      retryType,
      attempt
    })
    return runner.projectPlatformResult(session, state, {
      observation: {
        ...observed.observation,
        lastActionResult: { status: 'success', visibleMessage: message || '已提交重新生成' }
      },
      control: {
        ...observed.control,
        platformStage: 'path',
        runCompleted: false,
        terminalReason: undefined,
        pathRetryCount: attempt,
        pathRetryType: retryType
      },
      diagnostic: {
        ...(observed.diagnostic || {}),
        pathRetry: { attempt, retryType, message }
      }
    })
  }

export function completedTaskPathResult(runner: BlackboxRunnerHost, pathResult: PlatformInteractionResult,
    taskResult: PlatformInteractionResult | null,
    teachingEndResult: PlatformInteractionResult | null,
    checkpoint: TaskCompletionCheckpoint,
    flowHome?: Record<string, unknown>): PlatformInteractionResult {
    return {
      ...pathResult,
      control: { ...pathResult.control, taskCompleted: true, taskCompletionCheckpoint: checkpoint },
      diagnostic: {
        ...(pathResult.diagnostic || {}),
        completedTask: taskResult?.diagnostic || null,
        teachingEnd: teachingEndResult?.diagnostic || null,
        ...(flowHome ? { flowHome } : {}),
        resetLearningPrivateState: pathResult.control.runCompleted !== true
      }
    }
  }

export async function executeWithFailurePersistence<T>(runner: BlackboxRunnerHost, sessionId: string, code: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error: unknown) {
      if (!(error instanceof BlackboxRunStateError)
        && !(error instanceof VirtualSessionModeError)
        && !(error instanceof BlackboxReconciliationPendingError)
        && !(error instanceof BlackboxLeaseLostError)
        && !(error instanceof BlackboxDatabaseBusyError)
        && !(error instanceof BlackboxSessionBusyError)) {
        if (runner.isRecoverableExecutionFailure(error)) {
          // 可恢复瞬时失败（LLM 超时/上游 5xx/结构非法等）：不终局化整场实验，
          // 命令已由 runCommand 标记 failed + retryable，前端可用相同 Idempotency-Key 续跑。
          // 平台副作用未发生（这类错误发生在平台调用或模拟器生成阶段），重放是安全的。
          logger.warn('[Blackbox] 可恢复瞬时失败，实验保持 running，可用相同 Idempotency-Key 重试', {
            sessionId,
            code,
            error: error instanceof Error ? error.message : String(error)
          })
        } else {
          await runner.persistUnexpectedFailure(sessionId, code, error)
        }
      }
      throw error
    }
  }

export async function persistUnexpectedFailure(runner: BlackboxRunnerHost, sessionId: string, code: string, error: unknown) {
    try {
      const session = await runner.getSession(sessionId)
      if (TERMINAL_SESSION_STATUSES.has(session.status)) return
      const state = parseStageResults(session.stageResults)
      assertBlackboxSessionMode(state)
      const message = String(asErrorLike(error).message || '黑盒实验执行失败').slice(0, 1000)
      await runner.persist(session, state, {
        observation: {
          stage: 'error',
          visibleMessages: [],
          availableActions: [],
          lastActionResult: { status: 'error', visibleMessage: message }
        },
        control: {
          platformStage: state.blackbox?.control?.platformStage || session.currentStage,
          terminalReason: 'failed',
          terminalCode: code,
          terminalDetail: message
        },
        diagnostic: {
          error: {
            name: String(asErrorLike(error).name || 'Error'),
            message,
            status: typeof asErrorLike(error).status === 'number' ? asErrorLike(error).status : null
          }
        }
      })
    } catch {
      // 保留原始异常，失败记录不能掩盖调用方真正收到的错误。
    }
  }

