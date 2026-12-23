import { createHash } from 'crypto';
import prisma from '../../config/database';
import { safeJsonParse } from '../../utils/safe-json';
import { sanitizeVisibleImages } from './teacher-visible-content';
import { computeStageCoverage, normalizeObservedStage } from './run-outcome';
import { checkpointFallbackRate } from './blackbox-checkpoint';
import { resolveStorySessionDemand } from './story-demand';
import { learningStateService } from '../../services/learning/learning-state.service';
import { agentConfigService } from '../../services/agents/agent-config.service';
import { getAPIGateway } from '../../gateway/api-gateway';
import type { ResolvedRoute } from '../../gateway/api-gateway';
import type { SkillDefinition } from '../../skills/protocol';
import {
  isExtensionSourceSettled,
  type BlackboxExperimentSummary,
  type BlackboxPublicTraceEntry,
  type BlackboxRefereeTraceEntry,
  type LearnerAction,
  type LearnerObservation,
  type RefereeMetricCompleteness,
  type RefereeStoryMeta,
  type VirtualLearnerActorAuditInput,
  type VirtualLearnerRefereeInput,
} from './contracts';
import type { LearnerPrivateStateTraceEntry, StageResults, VirtualSessionRow } from './vlab-types';
import { BlackboxRunStateError, deepValue, type BlackboxRunnerHost } from './blackbox-runner.errors';

type VisibleMessage = LearnerObservation['visibleMessages'][number];

export function visibleHistory(runner: BlackboxRunnerHost, state: StageResults): VisibleMessage[] {
    return (state.blackbox?.publicTrace || []).flatMap((entry) => entry?.observation?.visibleMessages || [])
  }

  /**
   * 当前这一课的学习者可见历史：从最近一次进入 teaching 的观测开始。
   * publicTrace 是整个实验的累积轨迹（含 Goal/Path/上一课），直接喂给模拟器会让
   * 学习者"记得"前几节课和 Goal 对话原文，且上下文无界增长（独立评审 P1）。
   */
export function visibleLessonHistory(runner: BlackboxRunnerHost, state: StageResults): VisibleMessage[] {
    const trace = state.blackbox?.publicTrace || []
    let startIdx = 0
    for (let i = trace.length - 1; i >= 0; i -= 1) {
      const stage = trace[i]?.observation?.stage
      const prevStage = i > 0 ? trace[i - 1]?.observation?.stage : null
      if (stage === 'teaching' && prevStage !== 'teaching') {
        startIdx = i
        break
      }
    }
    return trace.slice(startIdx).flatMap((entry) => entry?.observation?.visibleMessages || [])
  }

export function latestRefereeReport(runner: BlackboxRunnerHost, state: StageResults) {
    const reports = Array.isArray(state.blackbox?.refereeReports) ? state.blackbox.refereeReports : []
    const latestId = state.blackbox?.latestRefereeReportId
    return reports.find((item) => item.id === latestId) || reports[reports.length - 1] || null
  }

export function latestActorAuditReport(runner: BlackboxRunnerHost, state: StageResults) {
    const reports = Array.isArray(state.blackbox?.actorAuditReports) ? state.blackbox.actorAuditReports : []
    const latestId = state.blackbox?.latestActorAuditReportId
    return reports.find((item) => item.id === latestId) || reports[reports.length - 1] || null
  }

export function teachingSessionIds(runner: BlackboxRunnerHost, state: StageResults): string[] {
    const ids = new Set<string>()
    const trace = Array.isArray(state.blackbox?.publicTrace) ? state.blackbox.publicTrace : []
    for (const entry of trace) {
      const sessionId = entry?.control?.teachingSessionId
      if (typeof sessionId === 'string' && sessionId.trim()) ids.add(sessionId.trim())
    }
    const currentSessionId = state.blackbox?.control?.teachingSessionId
    if (typeof currentSessionId === 'string' && currentSessionId.trim()) ids.add(currentSessionId.trim())
    return [...ids]
  }

export async function assertSyntheticUserBinding(runner: BlackboxRunnerHost, session: VirtualSessionRow) {
    const profile = await prisma.virtual_learner_profiles.findUnique({
      where: { id: session.virtualProfileId },
      select: { userId: true }
    })
    if (!profile) {
      throw new BlackboxRunStateError('虚拟学习者画像不存在', 'BLACKBOX_PROFILE_NOT_FOUND', 404)
    }
    if (profile.userId !== session.userId) {
      throw new BlackboxRunStateError('虚拟会话与合成用户绑定不一致', 'BLACKBOX_SYNTHETIC_USER_MISMATCH')
    }
  }

export function displayPlatformMetrics(runner: BlackboxRunnerHost, metrics: { lss: number; ktl: number; lf: number; lsb: number }) {
    return {
      lss: Number((metrics.lss * 10).toFixed(2)),
      ktl: Number((metrics.ktl * 10).toFixed(2)),
      lf: Number((metrics.lf * 10).toFixed(2)),
      lsb: Number((metrics.lsb * 10).toFixed(2))
    }
  }

export function actorStateTimeline(runner: BlackboxRunnerHost, state: StageResults) {
    const trace = Array.isArray(state.blackbox?.learnerPrivateStateTrace)
      ? state.blackbox.learnerPrivateStateTrace.slice(-120) : []
    return trace.map((entry: LearnerPrivateStateTraceEntry, index: number) => {
      const stage = entry?.stage === 'teaching' ? 'teaching' : 'goal'
      const actorState = (entry?.state && typeof entry.state === 'object' ? entry.state : {}) as Record<string, unknown>
      const feedback = (actorState.learnerFeedback && typeof actorState.learnerFeedback === 'object'
        ? actorState.learnerFeedback : {}) as Record<string, unknown>
      const metricKeys = stage === 'goal'
        ? ['feltUnderstood', 'problemClarity', 'proposalFit', 'taskRelevance', 'executionConcern', 'goalReadiness']
        : ['taskUnderstanding', 'conceptualMastery', 'proceduralMastery', 'misconceptionRisk', 'helpSeekingReadiness', 'cognitiveLoad']
      const feedbackKeys = stage === 'teaching' ? ['satisfaction', 'confidence'] : []
      const metrics = Object.fromEntries([
        ...metricKeys.map((key) => [key, runner.displayActorMetric(actorState[key])]),
        ...feedbackKeys.map((key) => [key, runner.displayActorMetric(feedback[key])])
      ].filter(([, value]) => value !== null))
      const flagKeys = stage === 'goal'
        ? ['willingToTry', 'readyToProceed', 'wantsClarification', 'readyToAdvance']
        : ['wantsHint', 'wantsWorkedExample', 'readyForNextTask']
      const feedbackFlagKeys = stage === 'teaching'
        ? ['selfReportedTaskDone', 'wantsMoreHelp', 'stopAsking'] : []
      const flags = Object.fromEntries([
        ...flagKeys.map((key) => [key, actorState[key]]),
        ...feedbackFlagKeys.map((key) => [key, feedback[key]])
      ].filter(([, value]) => typeof value === 'boolean'))
      const blockers = stage === 'goal'
        ? actorState.remainingUnknowns
        : Array.isArray(feedback.remainingBlockers) && feedback.remainingBlockers.length
          ? feedback.remainingBlockers : actorState.remainingBlockers
      const visibleSignal = runner.timelineText(entry?.visibleSignal || deepValue(actorState, ['debug', 'visibleSignal']), 240)

      return {
        sequence: Number.isInteger(entry?.sequence) ? entry.sequence : index,
        stage,
        taskId: typeof entry?.taskId === 'string' ? entry.taskId : null,
        phaseFocus: runner.timelineText(actorState.phaseFocus, 64),
        emotion: runner.timelineText(entry?.emotion || actorState.emotion, 64),
        degraded: entry?.degraded === true || actorState.degraded === true || visibleSignal === 'fallback',
        transition: runner.timelineText(entry?.transition, 64),
        stateChangeReason: runner.timelineText(entry?.stateChangeReason || deepValue(actorState, ['debug', 'stateChangeReason']), 320),
        visibleSignal,
        metrics,
        flags,
        blockers: Array.isArray(blockers)
          ? blockers.map((item: unknown) => runner.timelineText(item, 240)).filter(Boolean).slice(0, 5) : [],
        generatedAt: runner.timelineText(entry?.generatedAt, 64)
      }
    })
  }

export function displayActorMetric(runner: BlackboxRunnerHost, value: unknown): number | null {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
    const numeric = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(numeric)) return null
    return Number((Math.max(0, Math.min(1, numeric)) * 100).toFixed(2))
  }

export function timelineText(runner: BlackboxRunnerHost, value: unknown, limit: number): string | null {
    if (typeof value !== 'string') return null
    const normalized = value.trim()
    return normalized ? normalized.slice(0, limit) : null
  }

export async function buildRefereeInput(runner: BlackboxRunnerHost, session: VirtualSessionRow, state: StageResults): Promise<VirtualLearnerRefereeInput> {
    const { publicTrace, summary } = runner.buildSharedAuditTrace(session, state)
    const rawReferee = Array.isArray(state.blackbox?.refereeTrace) ? state.blackbox.refereeTrace : []
    const refereeTrace = runner.compactTrace(rawReferee, 120).map((entry: BlackboxRefereeTraceEntry) => ({
      timestamp: String(entry?.timestamp || ''),
      traceId: typeof entry?.traceId === 'string' ? entry.traceId : null,
      diagnostic: runner.sanitizeDiagnostic(entry?.diagnostic)
    })) as BlackboxRefereeTraceEntry[]
    const control = state.blackbox?.control && typeof state.blackbox.control === 'object' ? state.blackbox.control : {}
    summary.refereeTraceCount = rawReferee.length
    summary.inputCoverage.originalRefereeTraceCount = rawReferee.length
    summary.inputCoverage.includedRefereeTraceCount = refereeTrace.length
    summary.inputCoverage.truncated = summary.inputCoverage.truncated || rawReferee.length !== refereeTrace.length
    return {
      publicTrace,
      refereeTrace,
      control,
      experimentSummary: summary,
      storyMeta: await runner.buildRefereeStoryMeta(session, state),
      metricCompleteness: await runner.buildRefereeMetricCompleteness(session, state)
    }
  }

  /** 平行通道：故事元数据 + 当次诉求（不进入 Goal/Path 主链，只给裁判评估「目标理解」） */
export async function buildRefereeStoryMeta(runner: BlackboxRunnerHost, session: VirtualSessionRow, state: StageResults): Promise<RefereeStoryMeta | null> {
    const snapshot = await runner.getExperimentSnapshot(session, state)
    const story = snapshot.story && typeof snapshot.story === 'object' ? snapshot.story : null
    const learner = snapshot.actorProfile && typeof snapshot.actorProfile === 'object' ? snapshot.actorProfile : {}
    const demand = resolveStorySessionDemand({
      story,
      profileLearningGoal: learner?.learningGoal,
    })
    if (!story && !demand.text) return null
    const goalSeed = (story?.goalSeed && typeof story.goalSeed === 'object' ? story.goalSeed : {}) as Record<string, unknown>
    return {
      personaSummary: typeof learner?.profile?.occupation === 'string'
        ? `${learner?.learningGoal || ''}｜${learner.profile.occupation}`
        : learner?.learningGoal || null,
      storyId: demand.storyId,
      storyTitle: runner.timelineText(story?.title, 200),
      surfaceGoal: runner.timelineText(goalSeed.surfaceGoal, 500),
      realProblem: runner.timelineText(goalSeed.realProblem, 500),
      triggerEvent: runner.timelineText(story?.triggerEvent || story?.storyTriggerEvent, 500),
      demandText: demand.text ? demand.text.slice(0, 800) : null,
      demandSource: demand.source === 'none' ? null : demand.source
    }
  }

  /** 数据完整性：平台侧教学指标 / wrapup 产出情况（供裁判 evidenceSufficiency 判断） */
export async function buildRefereeMetricCompleteness(runner: BlackboxRunnerHost, session: VirtualSessionRow, state: StageResults): Promise<RefereeMetricCompleteness> {
    const base = { available: true, teachingSessions: 0, wrapupPresent: 0, metricsPresent: 0, lssPresent: 0, degraded: false, error: null as string | null }
    try {
      const teachingSessionIds = runner.teachingSessionIds(state)
      if (!teachingSessionIds.length) return base
      const timeline = await learningStateService.getSessionStateTimeline(session.userId, teachingSessionIds)
      base.teachingSessions = timeline.length
      for (const entry of timeline) {
        if (entry.summarySource || entry.evaluationSource || entry.source !== 'missing') base.wrapupPresent += 1
        if (entry.metrics) {
          base.metricsPresent += 1
          if (typeof entry.metrics.lss === 'number') base.lssPresent += 1
        }
        if (entry.degraded) base.degraded = true
      }
      return base
    } catch (error) {
      return {
        ...base,
        available: false,
        error: String(error instanceof Error ? error.message : error).slice(0, 300)
      }
    }
  }

export async function buildActorAuditInput(runner: BlackboxRunnerHost, session: VirtualSessionRow, state: StageResults): Promise<VirtualLearnerActorAuditInput> {
    const snapshot = await runner.getExperimentSnapshot(session, state)
    const { publicTrace, summary } = runner.buildSharedAuditTrace(session, state)
    return {
      actorProfile: runner.sanitizeAuditValue(snapshot.actorProfile, 0) as VirtualLearnerActorAuditInput['actorProfile'],
      story: (snapshot.story && typeof snapshot.story === 'object' ? runner.sanitizeAuditValue(snapshot.story, 0) : null) as Record<string, unknown> | null,
      frictionBudget: snapshot.frictionBudget as VirtualLearnerActorAuditInput['frictionBudget'],
      learnerPrivateState: runner.sanitizeAuditValue({
        latest: state.blackbox?.learnerPrivateState || {},
        trace: state.blackbox?.learnerPrivateStateTrace || []
      }, 0) as Record<string, unknown>,
      publicTrace: publicTrace.map(entry => ({ timestamp: entry.timestamp, observation: entry.observation })),
      experimentSummary: summary
    }
  }

export function buildSharedAuditTrace(runner: BlackboxRunnerHost, session: VirtualSessionRow, state: StageResults) {
    // 汇总要读 experiment 段；没有这一段的会话不是黑盒实验，明确报错而不是读 undefined 的属性
    const experiment = state.experiment
    if (!experiment) {
      throw new BlackboxRunStateError('当前会话缺少 experiment 段，无法生成审计汇总', 'BLACKBOX_EXPERIMENT_MISSING')
    }
    const rawPublic = Array.isArray(state.blackbox?.publicTrace) ? state.blackbox.publicTrace : []
    const publicTrace = runner.compactTrace(rawPublic, 120).map((entry: BlackboxPublicTraceEntry) => ({
      timestamp: String(entry?.timestamp || ''),
      observation: runner.sanitizeObservation(entry?.observation),
      control: entry?.control && typeof entry.control === 'object' ? entry.control : {}
    })) as BlackboxPublicTraceEntry[]
    const control = state.blackbox?.control && typeof state.blackbox.control === 'object' ? state.blackbox.control : {}
    const retainedCoverage = computeStageCoverage(rawPublic)
    const observedCounts = state.blackbox?.stageObservationCounts ?? retainedCoverage.observedCounts
    const coverageSource = state.blackbox?.stageObservationSource ?? 'retained-window'
    const stageCoverage = { ...retainedCoverage.stageCoverage }
    for (const stage of Object.keys(stageCoverage) as Array<keyof typeof stageCoverage>) {
      stageCoverage[stage] = observedCounts[stage] > 0
    }
    const originalPublicTraceCount = Math.max(rawPublic.length, runner.currentTraceSequence(state))
    const declaredStageScope = experiment.declaredStageScope
    const startedAt = experiment.createdAt || session.createdAt?.toISOString?.() || null
    const completedAt = session.completedAt?.toISOString?.() || null
    const summary: BlackboxExperimentSummary = {
      experimentId: experiment.experimentId,
      runId: experiment.runId,
      virtualSessionId: session.id,
      mode: 'blackbox-api',
      status: session.status,
      currentStage: session.currentStage,
      terminalReason: control.terminalReason
        || (session.status === 'abandoned' ? 'abandoned'
          : session.status === 'completed' ? 'completed'
            : session.status === 'failed' ? 'failed' : null),
      startedAt,
      completedAt,
      durationMs: startedAt && completedAt ? Math.max(0, new Date(completedAt).getTime() - new Date(startedAt).getTime()) : null,
      goalCompleted: control.goalCompleted === true,
      taskCompleted: control.taskCompleted === true,
      runCompleted: control.runCompleted === true,
      publicTraceCount: originalPublicTraceCount,
      refereeTraceCount: 0,
      stageCoverage,
      stageCoverageSource: coverageSource,
      observedStageCounts: observedCounts,
      ...(Array.isArray(declaredStageScope) ? { declaredStageScope } : {}),
      inputCoverage: {
        originalPublicTraceCount,
        includedPublicTraceCount: publicTrace.length,
        originalRefereeTraceCount: 0,
        includedRefereeTraceCount: 0,
        truncated: originalPublicTraceCount !== publicTrace.length,
        coverageComputedBeforeTruncation: coverageSource === 'full-trace'
      }
    }
    return { rawPublic, publicTrace, control, summary }
  }

  /**
   * 首尾保留压缩：头部保 `head` 条、尾部保 `limit - head` 条。
   * 默认 head = limit/2（保持历史调用方「上下各半」的口径不变）。
   */
export function compactTrace<T>(runner: BlackboxRunnerHost, items: T[], limit: number, head = Math.floor(limit / 2)): T[] {
    if (!Array.isArray(items)) return []
    if (items.length <= limit) return items
    const headCount = Math.max(0, Math.min(head, limit))
    const tailCount = Math.max(0, limit - headCount)
    return [...items.slice(0, headCount), ...items.slice(-tailCount)]
  }

  // 私有状态轨迹（learnerPrivateStateTrace）的展示序列化：去掉 state 内部的大对象重影，
  // 只保留前端"私有状态时间线"需要的索引字段与精简 metrics/flags。
export function compactLearnerPrivateStateTrace(runner: BlackboxRunnerHost, raw: unknown): Array<Record<string, unknown>> {
    const trace = Array.isArray(raw) ? (raw as LearnerPrivateStateTraceEntry[]).slice(-120) : []
    return trace.map((entry: LearnerPrivateStateTraceEntry, index: number) => {
      const stage = entry?.stage === 'teaching' ? 'teaching' : 'goal'
      const actorState = (entry?.state && typeof entry.state === 'object' ? entry.state : {}) as Record<string, unknown>
      const feedback = (actorState.learnerFeedback && typeof actorState.learnerFeedback === 'object'
        ? actorState.learnerFeedback : {}) as Record<string, unknown>
      const metricKeys = stage === 'goal'
        ? ['feltUnderstood', 'problemClarity', 'proposalFit', 'taskRelevance', 'executionConcern', 'goalReadiness']
        : ['taskUnderstanding', 'conceptualMastery', 'proceduralMastery', 'misconceptionRisk', 'helpSeekingReadiness', 'cognitiveLoad']
      const feedbackKeys = stage === 'teaching' ? ['satisfaction', 'confidence'] : []
      const metrics = Object.fromEntries([
        ...metricKeys.map((key) => [key, runner.displayActorMetric(actorState[key])]),
        ...feedbackKeys.map((key) => [key, runner.displayActorMetric(feedback[key])])
      ].filter(([, value]) => value !== null))
      const flagKeys = stage === 'goal'
        ? ['willingToTry', 'readyToProceed', 'wantsClarification', 'readyToAdvance']
        : ['wantsHint', 'wantsWorkedExample', 'readyForNextTask']
      const feedbackFlagKeys = stage === 'teaching' ? ['selfReportedTaskDone', 'wantsMoreHelp', 'stopAsking'] : []
      const flags = Object.fromEntries([
        ...flagKeys.map((key) => [key, actorState[key]]),
        ...feedbackFlagKeys.map((key) => [key, feedback[key]])
      ].filter(([, value]) => typeof value === 'boolean'))
      const blockers = stage === 'goal'
        ? actorState.remainingUnknowns
        : Array.isArray(feedback.remainingBlockers) && feedback.remainingBlockers.length
          ? feedback.remainingBlockers : actorState.remainingBlockers
      return {
        sequence: Number.isInteger(entry?.sequence) ? entry.sequence : index,
        stage,
        taskId: typeof entry?.taskId === 'string' ? entry.taskId : null,
        transition: runner.timelineText(entry?.transition, 64),
        emotion: runner.timelineText(entry?.emotion || actorState.emotion, 64),
        phaseFocus: runner.timelineText(actorState.phaseFocus, 64),
        degraded: entry?.degraded === true || actorState.degraded === true,
        visibleSignal: runner.timelineText(entry?.visibleSignal, 240),
        stateChangeReason: runner.timelineText(entry?.stateChangeReason, 320),
        metrics,
        flags,
        blockers: Array.isArray(blockers) ? blockers.map((item: unknown) => runner.timelineText(item, 240)).filter(Boolean).slice(0, 5) : [],
        generatedAt: runner.timelineText(entry?.generatedAt, 64)
      }
    })
  }

  /**
   * 实际生效的评审身份：ACTIVE prompt 版本/指纹 + 路由模型。
   * 解析失败不阻断报告生成，但会显式把对应字段置 null（指纹仍稳定）。
   */
export async function resolveEvaluatorFingerprintMeta(runner: BlackboxRunnerHost, userId: string,
    agentId: string,
    definition: Pick<SkillDefinition, 'name' | 'version'>,
    fallbackPrompt: string,
    fallbackTemperature: number,
    fallbackMaxTokens: number) {
    const active = await agentConfigService.getActivePrompt(agentId).catch(() => null)
    const route: ResolvedRoute | null = await (async () => {
      try {
        return await getAPIGateway().resolveRoute({ skillId: definition.name }, userId)
      } catch {
        return null
      }
    })()
    const activePrompt = typeof active?.systemPrompt === 'string' && active.systemPrompt.trim()
      ? active.systemPrompt.trim()
      : null
    const activeTemperature = Number(active?.temperature)
    const activeMaxTokens = Number(active?.maxTokens)
    return {
      skillId: definition.name,
      version: definition.version,
      agentId,
      promptVersion: active?.version ?? null,
      promptFingerprint: runner.valueFingerprint(activePrompt || fallbackPrompt),
      temperature: Number.isFinite(activeTemperature) ? activeTemperature : fallbackTemperature,
      maxTokens: activeMaxTokens > 0 ? activeMaxTokens : fallbackMaxTokens,
      model: route?.model ?? null,
      providerId: route?.providerId ?? null,
      providerType: route?.providerType ?? null,
      thinkingMode: route?.thinkingMode ?? null,
      reasoningEffort: route?.reasoningEffort ?? null,
    }
  }

  /** 产生本实验的 Simulator 配置（模型/prompt 版本）；配置变化必须使旧评审指纹失效。 */
export function experimentFingerprintMeta(runner: BlackboxRunnerHost, state: StageResults) {
    const simulators = state.experimentSnapshot?.simulators || null
    const pick = (stage: 'goal' | 'teaching') => {
      const item = simulators?.[stage]
      if (!item) return null
      return {
        version: item.version ?? null,
        promptVersion: item.promptVersion ?? null,
        promptFingerprint: item.promptFingerprint ?? null,
        model: item.route?.model ?? null,
        providerId: item.route?.providerId ?? null,
        temperature: Number.isFinite(item.temperature) ? item.temperature : null,
        maxTokens: Number.isFinite(item.maxTokens) ? item.maxTokens : null,
      }
    }
    return {
      capturedAt: state.experimentSnapshot?.capturedAt ?? null,
      frictionBudget: state.simulationConfig?.frictionBudget ?? null,
      goal: pick('goal'),
      teaching: pick('teaching'),
    }
  }

export function reportFingerprint(runner: BlackboxRunnerHost, input: unknown, evaluator: Record<string, unknown>) {
    return createHash('sha256').update(JSON.stringify({ evidenceContract: 2, evaluator, input })).digest('hex')
  }

export function valueFingerprint(runner: BlackboxRunnerHost, value: unknown) {
    return createHash('sha256').update(JSON.stringify(value) ?? String(value)).digest('hex')
  }

  /**
   * 观测面归一化：既用于读侧展示，也用于**写入侧落库**（#176-1）。
   *
   * 写入侧复用的前提是「不许丢下游要用的字段」——`visibleCheckpoint` 是 autoStep
   * 出题作答动作的唯一来源（buildCheckpointAction），这里必须原样保留（只是裁长度）。
   * 其余字段按上限裁剪，保证单条观测字节有界。
   */
export function sanitizeObservation(runner: BlackboxRunnerHost, value: unknown): LearnerObservation {
    const v = (value ?? {}) as {
      stage?: string
      visibleMessages?: Array<{
        role?: string
        content?: unknown
        images?: Array<{ url?: unknown; caption?: unknown }>
      }>
      visibleChoices?: unknown[]
      visiblePath?: LearnerObservation['visiblePath']
      visibleTask?: LearnerObservation['visibleTask']
      visibleCheckpoint?: LearnerObservation['visibleCheckpoint']
      visibleClosurePanel?: LearnerObservation['visibleClosurePanel']
      availableActions?: string[]
      lastActionResult?: LearnerObservation['lastActionResult']
    }
    const stage = ['goal', 'path', 'teaching', 'completed', 'error'].includes(v?.stage || '') ? v.stage : 'error'
    const path = v?.visiblePath
    const task = v?.visibleTask
    const checkpoint = v?.visibleCheckpoint
    const closurePanel = v?.visibleClosurePanel
    const lastAction = v?.lastActionResult
    return {
      stage: stage as LearnerObservation['stage'],
      visibleMessages: (Array.isArray(v?.visibleMessages) ? v.visibleMessages : []).slice(0, 30).map((item) => {
        // 视觉附件落库有界：只保留 http(s) 且最多 2 张——base64/相对路径既不进公开轨迹
        // 也不进模拟器请求（网关只认 http(s)/data:image），持久化时更会撑爆 stageResults。
        const images = sanitizeVisibleImages(item?.images)
        return {
          role: item?.role === 'learner' ? 'learner' as const : 'platform' as const,
          content: String(item?.content || '').slice(0, 1200),
          ...(images.length ? { images } : {})
        }
      }),
      visibleChoices: Array.isArray(v?.visibleChoices) ? v.visibleChoices.map((item) => String(item).slice(0, 160)).slice(0, 12) : undefined,
      visiblePath: path
        ? {
            id: String(path.id || '').slice(0, 120),
            title: String(path.title || '').slice(0, 200),
            description: path.description == null ? path.description : String(path.description).slice(0, 600),
            status: path.status == null ? path.status : String(path.status).slice(0, 64),
            milestones: (Array.isArray(path.milestones) ? path.milestones : []).slice(0, 20).map((item) => ({
              title: String(item?.title || '').slice(0, 200),
              description: item?.description == null ? item.description : String(item.description).slice(0, 600)
            }))
          }
        : undefined,
      visibleTask: task
        ? {
            id: String(task.id || '').slice(0, 120),
            title: String(task.title || '').slice(0, 200),
            description: task.description == null ? task.description : String(task.description).slice(0, 600),
            linkedConcept: task.linkedConcept == null ? task.linkedConcept : String(task.linkedConcept).slice(0, 200)
          }
        : undefined,
      visibleCheckpoint: checkpoint
        ? {
            id: String(checkpoint.id || '').slice(0, 120),
            type: checkpoint.type,
            question: String(checkpoint.question || '').slice(0, 1200),
            options: Array.isArray(checkpoint.options)
              ? checkpoint.options.slice(0, 12).map((item) => ({
                  id: String(item?.id || '').slice(0, 120),
                  text: String(item?.text || '').slice(0, 300)
                }))
              : undefined,
            allowSkip: checkpoint.allowSkip === true
          }
        : undefined,
      // 收束卡随观察面落库：下一步 autoStep 从 publicTrace 末条读取，清洗时丢了卡
      // 就等于虚拟学习者从没看见过面板，结算又会退回自评旁路。
      visibleClosurePanel: closurePanel
        ? {
            visible: closurePanel.visible === true,
            ...(closurePanel.title ? { title: String(closurePanel.title).slice(0, 200) } : {}),
            ...(Array.isArray(closurePanel.lines)
              ? { lines: closurePanel.lines.map((line) => String(line).slice(0, 300)).slice(0, 6) }
              : {}),
            ...(Number.isFinite(Number(closurePanel.revision))
              ? { revision: Math.max(0, Math.floor(Number(closurePanel.revision))) }
              : {})
          }
        : undefined,
      availableActions: (Array.isArray(v?.availableActions) ? v.availableActions : [])
        .filter((item): item is LearnerAction['type'] => typeof item === 'string')
        .slice(0, 20) as LearnerAction['type'][],
      lastActionResult: lastAction
        ? {
            status: lastAction.status === 'error' ? 'error' : 'success',
            visibleMessage: String(lastAction.visibleMessage || '').slice(0, 1200)
          }
        : undefined
    }
  }

export function sanitizeDiagnostic(runner: BlackboxRunnerHost, value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object') return null
    const allowedKeys = [
      'schemaVersion', 'renderHints', 'generationStatus', 'canStartLearning', 'replan',
      'analysis', 'state', 'strategies', 'completionCandidate', 'endResult', 'completedTask', 'task',
      // 全流程 VL：裁判需要看到「课后回学习台」的页面口径与跨路径切换，才能判断平台流程是否连贯
      'flowHome', 'flowSwitch', 'finalizeGate', 'finalizeGateCount', 'finalizeGateMessage', 'finalization',
      // 路径生成失败恢复：与真人页面同口径（lifecycle/重试类型/重试次数）
      'generation', 'retryAllowed', 'retryType', 'pathRetry'
    ]
    const sanitize = (item: unknown, depth = 0): unknown => {
      if (depth > 3) return '[truncated]'
      if (item === null || typeof item === 'number' || typeof item === 'boolean') return item
      if (typeof item === 'string') return item.slice(0, 1000)
      if (Array.isArray(item)) return item.slice(0, 20).map(child => sanitize(child, depth + 1))
      if (typeof item === 'object') {
        return Object.fromEntries(Object.entries(item).slice(0, 24).map(([key, child]) => [key, sanitize(child, depth + 1)]))
      }
      return String(item)
    }
    const v = (value ?? {}) as Record<string, unknown>
    return Object.fromEntries(allowedKeys.filter(key => key in v).map(key => [key, sanitize(v[key])]))
  }

export function sanitizeAuditValue(runner: BlackboxRunnerHost, value: unknown, depth: number): unknown {
    if (depth > 4) return '[truncated]'
    if (value === null || typeof value === 'number' || typeof value === 'boolean') return value
    if (typeof value === 'string') return value.slice(0, 1200)
    if (Array.isArray(value)) return value.slice(0, 30).map(item => runner.sanitizeAuditValue(item, depth + 1))
    if (typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).slice(0, 40).map(([key, item]) => [key, runner.sanitizeAuditValue(item, depth + 1)]))
    }
    return String(value)
  }

