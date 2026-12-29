import { randomUUID } from 'crypto'
import { getSimulatedAsOf, now as clockNow } from '../../core/clock'
import type {
  LearnerAction,
  LearnerObservation,
  PlatformInteractionResult,
} from './contracts'
import {
  buildClassroomArtifactsText,
  buildLearnerVisibleTurnContent,
  sanitizeVisibleImages,
  type ClassroomArtifactsSource,
  type TeacherWhiteboardSource,
} from './teacher-visible-content'

import {
  type PlatformUserCredential,
  type PlatformHttpTransport,
  type PathGenerationStatus,
  type FlowTaskRef,
  type FlowPathRef,
  type FlowHomeSnapshot,
  FINALIZATION_GATE_CODES,
  PlatformAdapterError,
  createAxiosTransport,
  traceIdFrom,
  unwrap,
  requireTeachingRevision,
} from './platform-user-adapter.helpers';
export * from './platform-user-adapter.helpers';

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined
}

interface TeachingSessionDetailPayload {
  revision?: unknown
}

interface GoalConversationCore {
  conversationId?: string
  stage?: string
  isCompleted?: boolean
  hardBlocked?: boolean
  terminalKind?: string
  learningPath?: { id?: string } | null
  learningPathId?: string
  confirmedProposal?: unknown
}

interface GoalConversationEnvelope {
  userVisible?: string
  schemaVersion?: unknown
  control?: GoalConversationCore | null
  internal?: {
    core?: GoalConversationCore | null
    ext?: {
      goalConversation?: {
        confirmedProposal?: unknown
      } | null
    } | null
  } | null
  renderHints?: {
    quickReplies?: unknown
  } | null
}

interface PathTaskPayload {
  id: string
  title: string
  description?: string | null
  status?: string
  subtasks?: PathTaskPayload[] | null
}

interface PathMilestonePayload {
  title: string
  description?: string | null
  status?: string
  subtasks?: PathTaskPayload[] | null
}

interface LearningPathPayload {
  id?: string
  title?: string
  name?: string
  description?: string | null
  summary?: string | null
  status?: string
  canStartLearning?: boolean
  learningBlockedReason?: string
  generationStatus?: unknown
  milestones?: PathMilestonePayload[] | null
}

interface PathGenerationStatusPayload {
  lifecycle?: unknown
  phase?: unknown
  status?: unknown
  canStartLearning?: unknown
  retryAllowed?: unknown
  retryType?: unknown
}

interface RetryPathPayload {
  message?: unknown
}

interface ClosureProposalPayload {
  title?: string
  lines?: string[]
  revision?: number
}

interface TeachingResponsePayload extends TeacherWhiteboardSource, ClassroomArtifactsSource {
  welcomeMessage?: string
  topic?: string
  subject?: string
  sessionId?: string
  revision?: number
  aiResponse?: string
  shouldConfirmEnd?: boolean
  autoEnded?: boolean
  isCompletion?: boolean
  analysis?: unknown
  state?: unknown
  strategies?: unknown[]
  checkpoint?: unknown
  closureProposal?: ClosureProposalPayload | null
  feedback?: string
  hint?: string
  passed?: boolean
}

interface FinalizePayload {
  status?: string
  revision?: number
  pollAfterMs?: number
  finalization?: {
    sessionClosure?: unknown
    taskCompletion?: unknown
    lastErrorCode?: string
    lastError?: string
  } | null
  taskCompletion?: { status?: string } | null
  wrapup?: unknown
  lessonReport?: unknown
}

interface FlowStatsPayload {
  time?: { totalMinutes?: unknown; activeLearningDays?: unknown } | null
  tasks?: { completed?: unknown; total?: unknown; inProgress?: unknown } | null
}

interface FlowStatePayload {
  lss?: unknown
  ktl?: unknown
  lf?: unknown
  lsb?: unknown
  verdict?: unknown
}

interface FlowReviewPayload {
  items?: unknown
  backlogCount?: unknown
}

interface FlowAchievementPayload {
  unlocked?: unknown
}

interface FlowGuidancePayload {
  summary?: {
    path?: { pathId?: unknown; taskTitle?: unknown } | null
    global?: { primaryAction?: unknown } | null
  } | null
}

export class PlatformUserAdapter {
  private readonly transport: PlatformHttpTransport

  constructor(private readonly options: {
    credentialProvider: () => Promise<PlatformUserCredential>
    baseURL?: string
    timeoutMs?: number
    transport?: PlatformHttpTransport
  }) {
    const baseURL = options.baseURL || process.env.PLATFORM_API_BASE_URL || `http://127.0.0.1:${process.env.PORT || 3001}/api`
    // 批 39（2026-11-17）：gpt-6-luna 授课 A/B——luna teaching-turn 单次 20-34s（ds 5-13s，约 3 倍），
    // 300s 预算下 5 案中 2 案步进超时死亡（u04 首回合即死、u01 中途死）。默认放宽到 600s，
    // 保留 VIRTUAL_LAB_STEP_TIMEOUT_MS 覆盖口（超时只是悬挂上限，正常调用不受影响）。
    const stepTimeoutMs = Number(process.env.VIRTUAL_LAB_STEP_TIMEOUT_MS || '') || 600000
    this.transport = options.transport || createAxiosTransport(baseURL, options.timeoutMs || stepTimeoutMs)
  }

  private async headers() {
    const credential = await this.options.credentialProvider()
    const simAsOf = getSimulatedAsOf()
    return {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Source-Entry': 'simulation',
      'X-Caller-Agent': 'virtual-learner-lab',
      ...(simAsOf ? { 'X-Simulation-Clock-AsOf': simAsOf.toISOString() } : {}),
      ...(credential.kind === 'projection'
        ? { 'X-Projection-Token': credential.token }
        : { Authorization: `Bearer ${credential.token}` })
    }
  }

  private async resolveTeachingRevision(sessionId: string, revision?: number | null): Promise<number> {
    if (Number.isInteger(revision) && Number(revision) >= 0) return Number(revision)
    const response = await this.transport.request<unknown>({
      method: 'GET',
      url: `/ai-teaching/sessions/${encodeURIComponent(sessionId)}/detail`,
      headers: await this.headers()
    })
    const detail = unwrap<TeachingSessionDetailPayload | null | undefined>(response)
    const revisionValue = detail?.revision
    if (!Number.isInteger(revisionValue) || Number(revisionValue) < 0) {
      throw new PlatformAdapterError('平台未返回有效的课堂 revision')
    }
    return Number(revisionValue)
  }

  async startGoal(text: string, options?: { topicPackId?: string }): Promise<PlatformInteractionResult> {
    const topicPackId = typeof options?.topicPackId === 'string' && options.topicPackId.trim()
      ? options.topicPackId.trim()
      : undefined
    const response = await this.transport.request<unknown>({
      method: 'POST',
      url: '/goal-conversation/start',
      data: {
        input: { text },
        contextMode: 'recent',
        ...(topicPackId ? { topicPackId } : {}),
      },
      headers: await this.headers()
    })
    return this.goalResult(unwrap<GoalConversationEnvelope | null | undefined>(response), text, traceIdFrom(response.headers))
  }

  async replyGoal(conversationId: string, action: Extract<LearnerAction, { type: 'chat' | 'confirm_proposal' }>): Promise<PlatformInteractionResult> {
    const response = await this.transport.request<unknown>({
      method: 'POST',
      url: `/goal-conversation/${encodeURIComponent(conversationId)}/reply`,
      data: {
        input: { text: action.text },
        contextMode: 'recent',
        confirmProposal: action.type === 'confirm_proposal',
      },
      headers: await this.headers()
    })
    return this.goalResult(unwrap<GoalConversationEnvelope | null | undefined>(response), action.text, traceIdFrom(response.headers))
  }

  private goalResult(envelope: GoalConversationEnvelope | null | undefined, learnerText: string, traceId?: string): PlatformInteractionResult {
    const core: GoalConversationCore = envelope?.control || envelope?.internal?.core || {}
    const platformText = String(envelope?.userVisible || '')
    const rawQuickReplies: unknown = envelope?.renderHints?.quickReplies
    const visibleChoices: string[] = Array.isArray(rawQuickReplies)
      ? rawQuickReplies
          .map((item: unknown) => typeof item === 'string' ? item : recordOf(item)?.text)
          .filter((item: unknown): item is string => typeof item === 'string' && item.trim().length > 0)
      : []
    const proposal = envelope?.internal?.ext?.goalConversation?.confirmedProposal
      || envelope?.control?.confirmedProposal
      || null
    /**
     * 确认入口的判据（2026-11-30 实测修正）：真人页面的「查看并确认」由**提案卡**出现
     * （stage=proposing）驱动，quickReplies 只是建议提问、通常为空；合成用户信封又只公开
     * control/renderHints（不公开 internal 里的 confirmedProposal），所以必须把 stage 也算作
     * 确认入口。旧实现只看 quickReplies 文案，导致 VL 永远拿不到 confirm_proposal：
     * 平台明明在等用户点确认，VL 只能继续聊天，最后被模拟器判成离场、整场实验作废。
     */
    const canConfirm = !!proposal
      || core?.stage === 'proposing'
      || visibleChoices.some((item: string) => /确认|生成路径|可以|开始/.test(item))
    const learningPathId = core.learningPath?.id || core.learningPathId || undefined
    const noPath = !learningPathId && (!!core.isCompleted || core.hardBlocked === true
      || (typeof core.terminalKind === 'string' && ['answer_only', 'no_path', 'hard_blocked'].includes(core.terminalKind)))
    const terminalKind: 'path_bound' | 'no_path' | 'hard_blocked' | 'answer_only' | undefined = learningPathId ? 'path_bound' : noPath
      ? (core.hardBlocked === true || core.terminalKind === 'hard_blocked' ? 'hard_blocked'
        : core.terminalKind === 'answer_only' ? 'answer_only' : 'no_path')
      : undefined
    const stage: 'path' | 'goal' = learningPathId ? 'path' : 'goal'
    return {
      observation: {
        stage,
        visibleMessages: [
          { role: 'learner', content: learnerText },
          ...(platformText ? [{ role: 'platform' as const, content: platformText }] : [])
        ],
        visibleChoices,
        availableActions: terminalKind ? ['abandon'] : canConfirm ? ['chat', 'confirm_proposal', 'abandon'] : ['chat', 'abandon'],
        lastActionResult: { status: 'success', visibleMessage: platformText }
      },
      control: {
        conversationId: core.conversationId || undefined,
        learningPathId,
        platformStage: stage,
        goalCompleted: terminalKind !== undefined,
        ...(terminalKind ? { goalTerminalKind: terminalKind } : {}),
        ...(terminalKind === 'hard_blocked' ? { hardBlocked: true } : {}),
        ...(noPath ? { runCompleted: true, terminalReason: 'completed', terminalCode: 'GOAL_ENDED_WITHOUT_PATH' } : {}),
        rawTraceId: traceId
      },
      diagnostic: {
        schemaVersion: envelope?.schemaVersion,
        renderHints: envelope?.renderHints || null
      }
    }
  }

  async getPath(pathId: string): Promise<PlatformInteractionResult> {
    const response = await this.transport.request<unknown>({
      method: 'GET',
      url: `/learning/paths/${encodeURIComponent(pathId)}`,
      headers: await this.headers()
    })
    const path = unwrap<LearningPathPayload | null | undefined>(response)
    const milestones = Array.isArray(path?.milestones) ? path.milestones : []
    const tasks = milestones.flatMap((item) => item.subtasks || [])
    const activeTasks = milestones.find((item) => item.status === 'active')?.subtasks || tasks
    const firstTask = activeTasks.find((item) => item.status === 'todo')
      || activeTasks.find((item) => item.status === 'in_progress')
      || tasks.find((item) => item.status !== 'completed')
    const runCompleted = tasks.length > 0 && tasks.every((item) => item.status === 'completed')
    const completedTasks = tasks.filter((item) => item.status === 'completed').length
    const pathReady = path?.canStartLearning === true
    /**
     * 生成失败判定与真人页面同口径（2026-11-30）：
     * `learning_paths.status` 只有 core 失败会写 failed，stage_design 失败常常还是 active；
     * 权威信号是 generation-status 的 lifecycle/status。失败但平台给「重试」时，
     * 真实用户看到的是可操作的错误页而不是终局——VL 也不该把整场实验判死。
     */
    const generation = pathReady || runCompleted ? null : await this.getPathGenerationStatus(pathId)
    const generationKnown = !!generation?.status
    const ready = (generationKnown ? generation!.canStartLearning : pathReady) && !!firstTask
    const failed = generationKnown
      ? generation!.canStartLearning !== true && (generation!.status === 'failed' || generation!.status === 'stale')
      : path?.status === 'failed'
    const retryAllowed = failed && generation?.retryAllowed === true
    const observation: LearnerObservation = {
      stage: runCompleted ? 'completed' : failed && !retryAllowed ? 'error' : 'path',
      visibleMessages: [],
      visiblePath: {
        id: pathId,
        title: path?.title || path?.name || '学习路径',
        description: path?.description || path?.summary || null,
        status: path?.status || null,
        milestones: milestones.map((item) => ({ title: item.title, description: item.description || null }))
      },
      visibleTask: firstTask ? { id: firstTask.id, title: firstTask.title, description: firstTask.description || null } : undefined,
      availableActions: runCompleted
        ? []
        : ready
        ? ['start_learning', 'abandon']
        : failed && !retryAllowed ? [] : ['abandon'],
      lastActionResult: {
        status: failed ? 'error' : 'success',
        visibleMessage: runCompleted
          ? '学习路径中的任务已全部完成'
          : failed
            ? path?.learningBlockedReason || (retryAllowed ? '学习路径生成失败，可重试' : '学习路径生成失败')
          : path?.learningBlockedReason || (ready ? '学习路径已就绪' : '学习路径正在生成')
      }
    }
    return {
      observation,
      control: {
        learningPathId: pathId,
        taskId: firstTask?.id || null,
        teachingSessionId: null,
        // 同理：path.status 的 active/generating 不是阶段名；统一用 path/error/completed。
        platformStage: observation.stage === 'completed' ? 'completed' : observation.stage === 'error' ? 'error' : 'path',
        runCompleted,
        completedTasks,
        totalTasks: tasks.length,
        terminalReason: runCompleted ? 'completed' : undefined,
        rawTraceId: traceIdFrom(response.headers)
      },
      diagnostic: {
        generationStatus: path?.generationStatus || null,
        canStartLearning: path?.canStartLearning === true,
        generation: generation || null,
        retryAllowed,
        retryType: generation?.retryType || null
      }
    }
  }

  /**
   * 路径生成状态（真实页面轮询的同一接口）。
   * 只读失败不阻断路径观察：拿不到时退回 `path.status` 判定，与旧行为一致。
   */
  async getPathGenerationStatus(pathId: string): Promise<PathGenerationStatus | null> {
    try {
      const response = await this.transport.request<unknown>({
        method: 'GET',
        url: `/learning/paths/${encodeURIComponent(pathId)}/generation-status`,
        headers: await this.headers()
      })
      const data: PathGenerationStatusPayload = unwrap<PathGenerationStatusPayload | null | undefined>(response) || {}
      return {
        lifecycle: typeof data.lifecycle === 'string' ? data.lifecycle : null,
        phase: typeof data.phase === 'string' ? data.phase : null,
        status: typeof data.status === 'string' ? data.status : null,
        canStartLearning: data.canStartLearning === true,
        retryAllowed: data.retryAllowed === true,
        retryType: typeof data.retryType === 'string' ? data.retryType : null
      }
    } catch {
      return null
    }
  }

  /**
   * 重新提交路径生成（用户页面「重试」按钮的同一动作）。
   * retryType=stage_design 走阶段设计补跑，其余走 core 生成重试。
   */
  async retryPath(pathId: string, retryType?: string | null): Promise<{ message: string }> {
    const stageDesign = retryType === 'stage_design'
    const response = await this.transport.request<unknown>({
      method: stageDesign ? 'POST' : 'PATCH',
      url: `/learning/paths/${encodeURIComponent(pathId)}/${stageDesign ? 'retry-stage-design' : 'retry'}`,
      headers: {
        ...(await this.headers()),
        'Idempotency-Key': `vl-path-retry-${pathId}-${randomUUID()}`
      }
    })
    const data = unwrap<RetryPathPayload | null | undefined>(response)
    return { message: typeof data?.message === 'string' ? data.message : '已提交重新生成' }
  }

  async startTeaching(taskId: string): Promise<PlatformInteractionResult> {
    const response = await this.transport.request<unknown>({
      method: 'POST',
      url: `/ai-teaching/tasks/${encodeURIComponent(taskId)}/session`,
      headers: await this.headers()
    })
    const result = unwrap<TeachingResponsePayload | null | undefined>(response)
    // 开课页同样有知识看板（学生屏幕左侧），把看板内容一起给学习者
    const boardText = buildClassroomArtifactsText({ knowledgePoints: result?.knowledgePoints })
    const visibleText = `${result?.welcomeMessage || ''}${boardText}`
    return {
      observation: {
        stage: 'teaching',
        visibleMessages: visibleText ? [{ role: 'platform', content: visibleText }] : [],
        visibleTask: { id: taskId, title: result?.topic || result?.subject || '当前任务' },
        availableActions: ['chat', 'request_hint', 'request_example', 'submit_answer', 'submit_code', 'abandon'],
        lastActionResult: { status: 'success', visibleMessage: result?.welcomeMessage || '' }
      },
      control: {
        teachingSessionId: result?.sessionId,
        teachingRevision: result?.revision,
        taskId,
        platformStage: 'teaching',
        rawTraceId: traceIdFrom(response.headers)
      }
    }
  }

  /**
   * 延伸课（#124）：基于**已完成**的本课再开一节课堂（不结算任务，finalize 仅 end_only）。
   * 与 startTeaching 的差别只在端点与语义；观察面同构，便于模拟器继续按人设陪学。
   */
  async startExtensionSession(taskId: string): Promise<PlatformInteractionResult> {
    const response = await this.transport.request<unknown>({
      method: 'POST',
      url: `/ai-teaching/tasks/${encodeURIComponent(taskId)}/extension-session`,
      headers: await this.headers()
    })
    const result = unwrap<TeachingResponsePayload | null | undefined>(response)
    const visibleText = result?.welcomeMessage || ''
    return {
      observation: {
        stage: 'teaching',
        visibleMessages: visibleText ? [{ role: 'platform', content: visibleText }] : [],
        visibleTask: { id: taskId, title: result?.topic || result?.subject || '当前任务' },
        // 延伸课不再对外提供 confirm_complete / request_extension：它是收束后的陪学段，
        // 只能由 runner 在轮次上限或学习者收束信号出现时 end_only。
        availableActions: ['chat', 'request_hint', 'request_example', 'submit_answer', 'submit_code', 'abandon'],
        lastActionResult: { status: 'success', visibleMessage: visibleText }
      },
      control: {
        teachingSessionId: result?.sessionId,
        teachingRevision: result?.revision,
        taskId,
        platformStage: 'teaching',
        rawTraceId: traceIdFrom(response.headers)
      }
    }
  }

  async sendTeachingMessage(sessionId: string, revision: number | null | undefined, action: LearnerAction): Promise<PlatformInteractionResult> {
    const message = action.type === 'submit_code' ? action.code
      : action.type === 'submit_answer' ? action.answer
      : 'text' in action ? action.text
      : 'reason' in action ? action.reason
      : action.type
    const expectedRevision = await this.resolveTeachingRevision(sessionId, revision)
    const response = await this.transport.request<unknown>({
      method: 'POST',
      url: `/ai-teaching/sessions/${encodeURIComponent(sessionId)}/messages`,
      data: { message, revision: expectedRevision },
      headers: { ...(await this.headers()), 'Idempotency-Key': `vl-msg-${randomUUID()}` }
    })
    const result = unwrap<TeachingResponsePayload | null | undefined>(response)
    const platformText = result?.aiResponse || ''
    const shouldConfirmEnd = result?.shouldConfirmEnd === true
    const nextRevision = requireTeachingRevision(result?.revision, 'Teaching 消息')
    const visibleCheckpoint = this.checkpointFromPlatform(result?.checkpoint)
    /**
     * 真人看到的不止老师正文：白板/结构图/配图、知识看板、课堂契约/进度、课末终检、
     * 同伴发言、补充材料都在屏幕上。这些信息必须随本轮可见内容进入学习者的上下文，
     * 否则黑盒 VL 会「看不见图 / 不知道这节还要覆盖什么 / 遇到小测也当没看见」。
     */
    const visibleTurnText = buildLearnerVisibleTurnContent(platformText, result || {})
    const visualImages = this.visionImagesFromPlatform(result)
    return {
      observation: {
        stage: result?.autoEnded ? 'completed' : 'teaching',
        visibleMessages: [
          { role: 'learner', content: message },
          ...(visibleTurnText
            ? [{
                role: 'platform' as const,
                content: visibleTurnText,
                ...(visualImages.length ? { images: visualImages } : {})
              }]
            : []),
        ],
        // 有题意在必答的检查点：暴露题目（不含答案键），供虚拟学习者作答
        ...(visibleCheckpoint ? { visibleCheckpoint } : {}),
        // 收束确认面板（2026-12-10）：和真人屏幕上的卡同形；有卡时结算只认 acceptClosure
        ...(result?.closureProposal
          ? {
              visibleClosurePanel: {
                visible: true,
                title: result.closureProposal.title,
                lines: result.closureProposal.lines,
                revision: result.closureProposal.revision
              }
            }
          : {}),
        availableActions: result?.autoEnded
          ? []
          : [
              'chat',
              'request_hint',
              'request_example',
              'submit_answer',
              'submit_code',
              // 达标后可表达延伸意愿（#124）：不结算任务、继续陪学；次数上限由 autoStep 控制
              ...(shouldConfirmEnd ? ['confirm_complete' as const, 'request_extension' as const] : []),
              'abandon'
            ],
        lastActionResult: { status: 'success', visibleMessage: platformText }
      },
      control: {
        teachingSessionId: sessionId,
        teachingRevision: nextRevision,
        platformStage: result?.autoEnded ? 'completed' : 'teaching',
        rawTraceId: traceIdFrom(response.headers)
      },
      diagnostic: {
        // 旁路裁判可读取，绝不传入下一轮虚拟学习者 Observation。
        analysis: result?.analysis || null,
        state: result?.state || null,
        strategies: result?.strategies || [],
        completionCandidate: result?.isCompletion === true
      }
    }
  }

  /**
   * 平台本轮下发的课堂配图 → 视觉附件（http(s)，最多最近 2 张）。
   *
   * 不在这里判断模型能力——未声明 vision 的模拟器模型由 prompt-composer 摘图退回纯文本，
   * 声明了的模型才会真的收到 `image_url` 内容块，与真人学生看到的配图一致。
   */
  private visionImagesFromPlatform(result: unknown): Array<{ url: string; caption: string | null }> {
    if (!result || typeof result !== 'object') return []
    return sanitizeVisibleImages((result as Record<string, unknown>).images)
  }

  /**
   * 平台下发的检查点 → 观察面（**只取可下发字段**；答案键从不在此出现）。
   */
  private checkpointFromPlatform(checkpoint: unknown): LearnerObservation['visibleCheckpoint'] | undefined {
    if (!checkpoint || typeof checkpoint !== 'object') return undefined
    const record = checkpoint as Record<string, unknown>
    if (typeof record.id !== 'string' || !record.id) return undefined
    const type = record.type === 'single_choice' || record.type === 'multi_choice' || record.type === 'short_answer'
      ? record.type
      : 'short_answer'
    const options = Array.isArray(record.options)
      ? record.options
          .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
          .filter((item) => typeof item.id === 'string')
          .map((item) => ({ id: item.id as string, text: typeof item.text === 'string' ? item.text : '' }))
      : []
    return {
      id: record.id,
      type,
      question: typeof record.question === 'string' ? record.question : '',
      ...(options.length ? { options } : {}),
      ...(record.allowSkip === true ? { allowSkip: true } : {}),
    }
  }

  /**
   * 提交理解检查点：走**检查点提交接口**（而非普通聊天接口）。
   *
   * 18 号复核报告 P1-3 的修复点之一：此前 `submit_answer` 被映射成一条聊天消息发往
   * `/messages`，平台既不会判定对错、也不会再出新题 → 黑盒链路遇到检查点即卡死。
   */
  async submitTeachingCheckpoint(
    sessionId: string,
    revision: number | null | undefined,
    action: Extract<LearnerAction, { type: 'submit_answer' }>
  ): Promise<PlatformInteractionResult> {
    if (!action.checkpointId) {
      throw new PlatformAdapterError('提交检查点缺少 checkpointId', 400)
    }
    const expectedRevision = await this.resolveTeachingRevision(sessionId, revision)
    const payload = action.skip === true
      ? { skip: true, revision: expectedRevision }
      : {
          ...(action.selectedOptionIds?.length
            ? { selectedOptionIds: action.selectedOptionIds }
            : { answerText: action.answer }),
          revision: expectedRevision,
        }
    const response = await this.transport.request<unknown>({
      method: 'POST',
      url: `/ai-teaching/sessions/${encodeURIComponent(sessionId)}/checkpoints/${encodeURIComponent(action.checkpointId)}/submit`,
      data: payload,
      headers: { ...(await this.headers()), 'Idempotency-Key': `vl-cp-${action.checkpointId}-${randomUUID()}` }
    })
    const result = unwrap<TeachingResponsePayload | null | undefined>(response)
    const feedback = typeof result?.feedback === 'string' ? result.feedback : ''
    const nextRevision = requireTeachingRevision(result?.revision, '检查点提交')
    // 小测提交同样是「一整个回合」：可能换题、更新看板/契约/终检，也会带白板/配图/同伴。
    const visibleTurnText = buildLearnerVisibleTurnContent(
      [feedback, typeof result?.hint === 'string' ? `提示：${result.hint}` : ''].filter(Boolean).join('\n'),
      result || {}
    )
    const visibleCheckpoint = this.checkpointFromPlatform(result?.checkpoint)
    const canConfirm = result?.isCompletion === true
    const visualImages = this.visionImagesFromPlatform(result)
    return {
      observation: {
        stage: 'teaching',
        visibleMessages: [
          { role: 'learner', content: action.skip === true ? '（跳过这个检查点）' : action.answer },
          ...(visibleTurnText
            ? [{
                role: 'platform' as const,
                content: visibleTurnText,
                ...(visualImages.length ? { images: visualImages } : {})
              }]
            : [])
        ],
        ...(visibleCheckpoint ? { visibleCheckpoint } : {}),
        // 检查点提交回合也可能带出收束面板（答对最后一题时），同口径暴露
        ...(result?.closureProposal
          ? {
              visibleClosurePanel: {
                visible: true,
                title: result.closureProposal.title,
                lines: result.closureProposal.lines,
                revision: result.closureProposal.revision
              }
            }
          : {}),
        availableActions: [
          'chat',
          'request_hint',
          'request_example',
          'submit_answer',
          'submit_code',
          ...(canConfirm ? ['confirm_complete' as const] : []),
          'abandon'
        ],
        lastActionResult: { status: 'success', visibleMessage: feedback }
      },
      control: {
        teachingSessionId: sessionId,
        teachingRevision: nextRevision,
        platformStage: 'teaching',
        rawTraceId: traceIdFrom(response.headers)
      },
      diagnostic: {
        // 旁路裁判可读，绝不传入下一轮虚拟学习者 Observation。
        checkpoint: { passed: result?.passed === true }
      }
    }
  }

  async endTeaching(
    sessionId: string,
    revision: number | null | undefined,
    terminalReason: 'completed' | 'abandoned' = 'completed',
    learnerReason?: string
  ): Promise<PlatformInteractionResult> {
    const expectedRevision = await this.resolveTeachingRevision(sessionId, revision)
    const response = await this.transport.request<unknown>({
      method: 'POST',
      url: `/ai-teaching/sessions/${encodeURIComponent(sessionId)}/finalize`,
      data: {
        action: 'end_only',
        reason: terminalReason === 'abandoned' ? 'learner-abandoned' : 'task-completed',
        revision: expectedRevision
      },
      headers: {
        ...await this.headers(),
        'Idempotency-Key': `simulation-finalize-${randomUUID()}`
      }
    })
    let result = unwrap<FinalizePayload | null | undefined>(response)
    if (result?.status === 'processing') {
      const statusResponse = await this.transport.request<unknown>({
        method: 'GET',
        url: `/ai-teaching/sessions/${encodeURIComponent(sessionId)}/finalization`,
        headers: await this.headers()
      })
      result = unwrap<FinalizePayload | null | undefined>(statusResponse)
    }
    if (result?.status !== 'completed') {
      throw new PlatformAdapterError('平台 Teaching 结束仍在处理或已失败')
    }
    const nextRevision = requireTeachingRevision(result?.revision, 'Teaching 结束')
    return {
      observation: {
        stage: 'completed',
        visibleMessages: learnerReason ? [{ role: 'learner', content: learnerReason }] : [],
        availableActions: [],
        lastActionResult: {
          status: 'success',
          visibleMessage: terminalReason === 'abandoned' ? '学习者已结束本次学习' : '本次学习已结束'
        }
      },
      control: {
        teachingSessionId: sessionId,
        teachingRevision: nextRevision,
        platformStage: 'completed',
        terminalReason,
        rawTraceId: traceIdFrom(response.headers)
      },
      diagnostic: { endResult: result }
    }
  }

  abandonExperiment(stage: LearnerObservation['stage'], learnerReason: string): PlatformInteractionResult {
    return {
      observation: {
        stage: 'completed',
        visibleMessages: [{ role: 'learner', content: learnerReason }],
        availableActions: [],
        lastActionResult: { status: 'success', visibleMessage: '学习者已结束本次实验' }
      },
      control: { platformStage: stage, terminalReason: 'abandoned' },
      diagnostic: { abandonedAtStage: stage }
    }
  }

  async completeTask(
    taskId: string,
    teachingSessionId?: string | null,
    teachingRevision?: number | null
  ): Promise<PlatformInteractionResult> {
    const response = await this.transport.request<unknown>({
      method: 'POST',
      url: `/learning/tasks/${encodeURIComponent(taskId)}/complete`,
      data: teachingSessionId
        ? {
            teachingSessionId,
            ...(Number.isInteger(teachingRevision) ? { teachingRevision } : {}),
          }
        : {},
      headers: await this.headers()
    })
    return {
      observation: { stage: 'path', visibleMessages: [], availableActions: [], lastActionResult: { status: 'success', visibleMessage: '当前任务已完成' } },
      control: { taskId, platformStage: 'task-completed', taskCompleted: true, rawTraceId: traceIdFrom(response.headers) },
      diagnostic: { task: unwrap<unknown>(response) }
    }
  }

  /**
   * 完课结算：直接走前端同一条 `finalize(complete_task)`。
   *
   * 旧黑盒链路是 `finalize(end_only)` + `POST /learning/tasks/:id/complete` 两步拼接，
   * 绕过了真实用户的原子结算链（自动关课 → wrapup → 任务结算 → 投影刷新），
   * 也测不到课堂契约/检查点门禁这些新流程。这里改为一次 complete_task：
   * - 成功：返回任务已完成观察，teachingRevision 同步到 returned revision；
   * - 被门禁 409 拒绝：返回 teaching 观察（带服务端原文），让学习者继续回应，
   *   不把「课还没到能结的状态」误判成实验失败。
   */
  async finalizeTask(
    sessionId: string,
    revision: number | null | undefined,
    reason: 'manual-end' | 'task-completed' = 'manual-end'
  ): Promise<PlatformInteractionResult> {
    const expectedRevision = await this.resolveTeachingRevision(sessionId, revision)
    let result: FinalizePayload | null | undefined
    try {
      const response = await this.transport.request<unknown>({
        method: 'POST',
        url: `/ai-teaching/sessions/${encodeURIComponent(sessionId)}/finalize`,
        data: { action: 'complete_task', reason, revision: expectedRevision },
        headers: {
          ...(await this.headers()),
          // 同 revision 的重试复用同一键；revision 推进后换新键（与前端同口径）
          'Idempotency-Key': `vl-finalize-${sessionId}-${expectedRevision}`
        }
      })
      result = unwrap<FinalizePayload | null | undefined>(response)
    } catch (error) {
      const payload = (error as PlatformAdapterError)?.payload as
        | { error?: { code?: string; message?: string } } | undefined
      const code = typeof payload?.error?.code === 'string' ? payload.error.code : ''
      if ((error as PlatformAdapterError)?.status === 409 && FINALIZATION_GATE_CODES.has(code)) {
        const detail = await this.getTeachingSessionDetail(sessionId).catch(() => null)
        const currentRevision = Number.isInteger(detail?.revision)
          ? Number(detail?.revision)
          : expectedRevision
        const message = payload?.error?.message
          || (error instanceof Error ? error.message : '课堂还没到能结算的状态')
        return {
          observation: {
            stage: 'teaching',
            visibleMessages: [{ role: 'platform', content: message }],
            availableActions: ['chat', 'request_hint', 'request_example', 'abandon'],
            lastActionResult: { status: 'error', visibleMessage: message }
          },
          control: {
            teachingSessionId: sessionId,
            teachingRevision: currentRevision,
            platformStage: 'teaching',
            taskCompleted: false,
            taskCompletionCheckpoint: null
          },
          diagnostic: { finalizeGate: code, finalizeGateMessage: message }
        }
      }
      throw error
    }

    // 与前端 finalizeSessionReliably 同口径：服务端 processing 时轮询到
    // taskCompletion 完成（wrapup LLM 实测可达数分钟）。
    const configuredTimeout = Number(process.env.VIRTUAL_LAB_FINALIZE_TIMEOUT_MS || '')
    const finalizeBudgetMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? configuredTimeout
      : 660_000
    const deadline = Date.now() + finalizeBudgetMs
    while (result?.status === 'processing' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, Number(result?.pollAfterMs) || 1500))
      const statusResponse = await this.transport.request<unknown>({
        method: 'GET',
        url: `/ai-teaching/sessions/${encodeURIComponent(sessionId)}/finalization`,
        headers: await this.headers()
      })
      result = unwrap<FinalizePayload | null | undefined>(statusResponse)
    }

    const taskCompleted = result?.finalization?.taskCompletion === 'completed'
      || result?.taskCompletion?.status === 'completed'
    if (!taskCompleted) {
      throw new PlatformAdapterError(
        result?.finalization?.lastErrorCode
          || result?.finalization?.lastError
          || '课堂结束处理尚未完成',
        409,
        { error: { code: result?.finalization?.lastErrorCode || 'FINALIZATION_NOT_COMPLETED' } }
      )
    }
    const resultRevision = result?.revision
    const nextRevision = Number.isInteger(resultRevision)
      ? Number(resultRevision)
      : expectedRevision
    return {
      observation: {
        stage: 'path',
        visibleMessages: [],
        availableActions: [],
        lastActionResult: { status: 'success', visibleMessage: '本节课已结算，学习记录已更新' }
      },
      control: {
        teachingSessionId: sessionId,
        teachingRevision: nextRevision,
        platformStage: 'task-completed',
        taskCompleted: true
      },
      diagnostic: {
        finalization: {
          status: result?.status ?? null,
          sessionClosure: result?.finalization?.sessionClosure ?? null,
          taskCompletion: result?.finalization?.taskCompletion ?? null,
          wrapupPresent: !!result?.wrapup,
          lessonReportPresent: !!result?.lessonReport,
        }
      }
    }
  }

  /** 课后评价页（真实学生结算后会进入；VL 用它确认评价数据真的可读） */
  async getLatestTaskEvaluation(taskId: string): Promise<Record<string, unknown> | null> {
    const response = await this.transport.request<unknown>({
      method: 'GET',
      url: `/ai-teaching/tasks/${encodeURIComponent(taskId)}/evaluation/latest`,
      headers: await this.headers()
    })
    return unwrap<Record<string, unknown> | null>(response)
  }

  /** 课堂当前详情（门禁恢复 / revision 对齐用；不进入学习者可见上下文） */
  async getTeachingSessionDetail(sessionId: string): Promise<Record<string, unknown> | null> {
    const response = await this.transport.request<unknown>({
      method: 'GET',
      url: `/ai-teaching/sessions/${encodeURIComponent(sessionId)}/detail`,
      headers: await this.headers()
    })
    return unwrap<Record<string, unknown> | null>(response)
  }

  /**
   * 「回学习台」：一次拉齐真实学习台首屏会读的接口。
   *
   * 任一接口失败不阻断整个实验（记录到 errors）；过期/未到期复习为空是正常态。
   * 快照只保留决策所需摘要，避免把整页载荷写进 stageResults。
   */
  async getFlowHome(): Promise<FlowHomeSnapshot> {
    const headers = await this.headers()
    const read = async <T>(endpoint: string): Promise<{ value: T | null; error: string | null }> => {
      try {
        const response = await this.transport.request<unknown>({ method: 'GET', url: endpoint, headers })
        return { value: (unwrap<T>(response) ?? null), error: null }
      } catch (error) {
        return {
          value: null,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
    const [stats, paths, sessions, state, reviewPlan, reviewDue, retentionDue, achievements, guidance] = await Promise.all([
      read<FlowStatsPayload>('/learning/stats'),
      read<Array<Record<string, unknown>>>('/learning/paths'),
      read<Array<Record<string, unknown>>>('/users/me/sessions?limit=20'),
      read<FlowStatePayload>('/state/current'),
      read<FlowReviewPayload>('/ai-teaching/review/plan'),
      read<FlowReviewPayload>('/ai-teaching/review/due'),
      read<FlowReviewPayload>('/ai-teaching/retention/probes/due'),
      read<Array<FlowAchievementPayload>>('/achievements/all'),
      read<FlowGuidancePayload>('/adaptive-guidance/copy'),
    ])
    const errors = [
      ['/learning/stats', stats.error],
      ['/learning/paths', paths.error],
      ['/users/me/sessions', sessions.error],
      ['/state/current', state.error],
      ['/ai-teaching/review/plan', reviewPlan.error],
      ['/ai-teaching/review/due', reviewDue.error],
      ['/ai-teaching/retention/probes/due', retentionDue.error],
      ['/achievements/all', achievements.error],
      ['/adaptive-guidance/copy', guidance.error],
    ]
      .filter((item): item is [string, string] => typeof item[1] === 'string' && item[1].length > 0)
      .map(([endpoint, message]) => ({ endpoint, message }))

    const pathRefs = this.normalizeFlowPaths(paths.value)
    const primaryPathId = this.stringOrNull(guidance.value?.summary?.path?.pathId)
    const nextTask = this.selectFlowNextTask(pathRefs, primaryPathId)
    const statsValue = stats.value || null
    const stateValue = state.value || null
    const planValue = reviewPlan.value || null
    const dueValue = reviewDue.value || null
    const retentionValue = retentionDue.value || null
    return {
      capturedAt: clockNow().toISOString(),
      primaryPathId,
      nextTask,
      stats: statsValue ? {
        totalMinutes: this.numberOrNull(statsValue.time?.totalMinutes),
        activeLearningDays: this.numberOrNull(statsValue.time?.activeLearningDays),
        completedTasks: this.numberOrNull(statsValue.tasks?.completed),
        totalTasks: this.numberOrNull(statsValue.tasks?.total),
        completedPaths: pathRefs.filter((item) => item.completed).length,
        inProgressTasks: this.numberOrNull(statsValue.tasks?.inProgress),
      } : null,
      paths: pathRefs,
      recentSessions: Array.isArray(sessions.value)
        ? sessions.value.slice(0, 10).map((item) => ({
            id: String(item?.id || ''),
            taskId: this.stringOrNull(item?.taskId),
            taskTitle: this.stringOrNull(item?.taskTitle),
            status: String(item?.status || ''),
            durationMinutes: this.numberOrNull(item?.durationMinutes ?? item?.duration),
            startTime: this.stringOrNull(item?.startTime),
          }))
        : [],
      learningState: stateValue ? {
        lss: this.numberOrNull(stateValue.lss),
        ktl: this.numberOrNull(stateValue.ktl),
        lf: this.numberOrNull(stateValue.lf),
        lsb: this.numberOrNull(stateValue.lsb),
        verdict: this.stringOrNull(stateValue.verdict),
      } : null,
      review: {
        plannedItems: Array.isArray(planValue?.items) ? planValue.items.length : 0,
        backlogCount: this.numberOrNull(planValue?.backlogCount),
        dueCount: Array.isArray(dueValue?.items) ? dueValue.items.length : null,
        retentionDueCount: Array.isArray(retentionValue?.items) ? retentionValue.items.length : null,
      },
      achievements: Array.isArray(achievements.value)
        ? {
            total: achievements.value.length,
            unlocked: achievements.value.filter((item) => item?.unlocked === true).length,
          }
        : null,
      guidance: guidance.value ? {
        pathId: primaryPathId,
        primaryAction: this.stringOrNull(guidance.value?.summary?.global?.primaryAction),
        taskTitle: this.stringOrNull(guidance.value?.summary?.path?.taskTitle),
      } : null,
      errors,
    }
  }

  private normalizeFlowPaths(raw: Array<Record<string, unknown>> | null): FlowPathRef[] {
    if (!Array.isArray(raw)) return []
    return raw.map((path) => {
      const lifecycle = recordOf(path?.generationLifecycle) || {}
      const rawMilestones: unknown[] = Array.isArray(path?.milestones)
        ? path.milestones
        : Array.isArray(path?.weeks) ? path.weeks : []
      const tasks: FlowTaskRef[] = rawMilestones.flatMap((milestoneValue) => {
        const milestone = recordOf(milestoneValue) || {}
        const rawRows: unknown[] = Array.isArray(milestone?.subtasks)
          ? milestone.subtasks
          : Array.isArray(milestone?.tasks) ? milestone.tasks : []
        return rawRows
          .map((taskValue) => recordOf(taskValue) || {})
          .filter((task) => typeof task?.id === 'string' && task.id)
          .map((task) => ({
            id: String(task.id),
            title: String(task.title || task.displayLabel || ''),
            status: String(task.status || 'todo'),
            pathId: String(path?.id || ''),
            pathTitle: String(path?.title || path?.name || '学习路径'),
            milestoneTitle: typeof milestone?.title === 'string' ? milestone.title : null,
            ...(Number.isFinite(Number(task?.estimatedMinutes))
              ? { estimatedMinutes: Number(task.estimatedMinutes) }
              : {}),
          }))
      })
      const completedTasks = tasks.filter((task) => task.status === 'completed').length
      const completed = path?.status === 'completed' || (tasks.length > 0 && completedTasks === tasks.length)
      const failed = path?.status === 'failed' || lifecycle.status === 'failed'
      const canStartLearning = path?.canStartLearning === true
        || lifecycle.canStartLearning === true
        || lifecycle.phase === 'ready'
      return {
        id: String(path?.id || ''),
        title: String(path?.title || path?.name || '学习路径'),
        status: String(path?.status || ''),
        phase: typeof lifecycle.phase === 'string' ? lifecycle.phase : null,
        canStartLearning,
        completed,
        failed,
        generating: !completed && !failed && !canStartLearning,
        totalTasks: tasks.length,
        completedTasks,
        tasks,
      }
    }).filter((path) => !!path.id)
  }

  /**
   * 学习台选下一节：与看板同一算法（全局第一个 in_progress，否则第一个 todo），
   * 但只在**一条路径**内选，并且跳过已完成/失败/生成中的路径。
   * 优先 guidance 指定的主路径（看板页头/今日行动同源），没有就取第一条可学路径。
   */
  private selectFlowNextTask(paths: FlowPathRef[], primaryPathId: string | null): FlowTaskRef | null {
    const usable = paths.filter((path) => !path.completed && !path.failed && !path.generating && path.tasks.length > 0)
    if (!usable.length) return null
    const primary = usable.find((path) => path.id === primaryPathId)
    const target = primary || usable.find((path) => path.canStartLearning) || usable[0]
    const tasks = target.tasks
    return tasks.find((task) => task.status === 'in_progress')
      || tasks.find((task) => task.status === 'todo' || !task.status)
      || null
  }

  private stringOrNull(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value : null
  }

  private numberOrNull(value: unknown): number | null {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
}
