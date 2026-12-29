import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { safeJsonParse } from '../../utils/safe-json';
import { getAPIGateway } from '../../gateway/api-gateway';
import { getRequestContext, runWithContext } from '../../gateway/api-gateway/context';
import type { ResolvedRoute } from '../../gateway/api-gateway';
import { agentConfigService } from '../../services/agents/agent-config.service';
import { executeSkill, VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_MAX_TOKENS, VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_TEMPERATURE, VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_MAX_TOKENS, VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_TEMPERATURE, virtualLearnerGoalDialogueSimulatorDefinition, virtualLearnerLearnTurnSimulatorDefinition } from '../../skills';
import type { SkillDefinition } from '../../skills/protocol';
import { shouldFreezeSimulatorRoute } from './simulator-route-policy';
import { asErrorLike, type ActorProfileSnapshot, type ExperimentSnapshot, type SimulatorConfig, type SimulatorSkillOutput, type StageResults, type VirtualSessionRow } from './vlab-types';
import { BLACKBOX_SIMULATOR_RETRY_ATTEMPTS, BLACKBOX_SIMULATOR_RETRY_DELAY_MS, BlackboxRunStateError, TERMINAL_SESSION_STATUSES, isTransientLlMFailure, parseStageResults, type BlackboxRunnerHost } from './blackbox-runner.errors';
// D1-P2-02：实验快照/降级标记是业务可见时间（进指纹、座舱、审计），走模拟时钟；
// 租约/命令行时间（blackbox-runner.commands.ts）仍用真墙钟，不在此列。
import { now as clockNow } from '../../core/clock';

export async function getExperimentSnapshot(runner: BlackboxRunnerHost, session: VirtualSessionRow, state: StageResults): Promise<ExperimentSnapshot> {
    const snapshot = state.experimentSnapshot
    if (snapshot?.actorProfile && snapshot?.frictionBudget) {
      return {
        actorProfile: snapshot.actorProfile,
        story: snapshot.story || null,
        frictionBudget: snapshot.frictionBudget,
        simulatorPrompts: snapshot.simulatorPrompts || null,
        simulators: snapshot.simulators || null,
        routingUserId: snapshot.routingUserId || null
      }
    }

    const current = await runner.captureCurrentExperimentSnapshot(session, state)
    return {
      actorProfile: current.actorProfile,
      story: current.story,
      frictionBudget: current.frictionBudget,
      simulatorPrompts: current.simulatorPrompts,
      simulators: current.simulators,
      routingUserId: current.routingUserId
    }
  }

export async function captureCurrentExperimentSnapshot(runner: BlackboxRunnerHost, session: VirtualSessionRow, state: StageResults): Promise<ExperimentSnapshot> {
    const profileRecord = await prisma.virtual_learner_profiles.findUnique({ where: { id: session.virtualProfileId } })
    if (!profileRecord) throw new Error('虚拟学习者画像不存在')
    const capturedAt = clockNow().toISOString()
    const actorProfile: ActorProfileSnapshot = {
      profile: safeJsonParse<Record<string, unknown>>(profileRecord.profile, {}),
      learningGoal: profileRecord.learningGoal,
      knownConcepts: safeJsonParse<unknown[]>(profileRecord.knownConcepts, []),
      struggleConcepts: safeJsonParse<unknown[]>(profileRecord.struggleConcepts, []),
      personalityTraits: safeJsonParse<Record<string, unknown>>(profileRecord.personalityTraits, {})
    }
    return runner.captureSimulatorExperimentSnapshot(
      state.experiment?.operatorId || getRequestContext().userId,
      capturedAt,
      {
        actorProfile,
        story: state.story || null,
        frictionBudget: (() => {
          // includes() 不收窄类型：先取到局部变量，命中白名单后再返回它（取不到一律回落 normal）
          const budget = state.simulationConfig?.frictionBudget ?? ''
          return ['none', 'low', 'normal', 'high', 'stress_test'].includes(budget) ? budget : 'normal'
        })(),
        modelOverride: typeof state.simulationConfig?.model === 'string' && state.simulationConfig.model.trim()
          ? state.simulationConfig.model.trim() : null
      }
    )
  }

export async function captureSimulatorExperimentSnapshot(runner: BlackboxRunnerHost, routingUserId: string | undefined,
    capturedAt: string,
    input: { actorProfile: Record<string, unknown>; story: Record<string, unknown> | null; frictionBudget: string; modelOverride?: string | null }): Promise<ExperimentSnapshot> {
    const prompts = await runner.resolveSimulatorPrompts()
    const gateway = getAPIGateway()
    const [goalRoute, teachingRoute] = await Promise.all([
      gateway.resolveRoute({ skillId: virtualLearnerGoalDialogueSimulatorDefinition.name }, routingUserId),
      gateway.resolveRoute({ skillId: virtualLearnerLearnTurnSimulatorDefinition.name }, routingUserId)
    ])
    return {
      capturedAt,
      routingUserId: routingUserId || null,
      actorProfile: {
        ...input.actorProfile
      },
      story: input.story,
      frictionBudget: input.frictionBudget,
      simulatorPrompts: prompts.values,
      simulators: {
        goal: {
          skillId: virtualLearnerGoalDialogueSimulatorDefinition.name,
          version: virtualLearnerGoalDialogueSimulatorDefinition.version,
          promptVersion: prompts.goal.version,
          promptFingerprint: runner.valueFingerprint(prompts.values.goal),
          temperature: prompts.goal.temperature,
          maxTokens: prompts.goal.maxTokens,
          route: runner.sanitizeSimulatorRoute(goalRoute, input.modelOverride)
        },
        teaching: {
          skillId: virtualLearnerLearnTurnSimulatorDefinition.name,
          version: virtualLearnerLearnTurnSimulatorDefinition.version,
          promptVersion: prompts.teaching.version,
          promptFingerprint: runner.valueFingerprint(prompts.values.teaching),
          temperature: prompts.teaching.temperature,
          maxTokens: prompts.teaching.maxTokens,
          route: runner.sanitizeSimulatorRoute(teachingRoute, input.modelOverride)
        }
      }
    }
  }

export async function resolveSimulatorPrompts(runner: BlackboxRunnerHost) {
    const [goal, teaching] = await Promise.all([
      agentConfigService.getActivePrompt('skill:simulation-goal-dialogue'),
      agentConfigService.getActivePrompt('skill:simulation-learn-turn')
    ])
    const goalPrompt = goal?.systemPrompt?.trim()
    const teachingPrompt = teaching?.systemPrompt?.trim()
    if (!goalPrompt || !teachingPrompt) {
      throw new BlackboxRunStateError('虚拟学习者 Simulator 缺少 ACTIVE Prompt，不能创建可复现实验', 'BLACKBOX_SIMULATOR_PROMPT_MISSING', 503)
    }
    return {
      goal: {
        version: goal?.version || null,
        temperature: goal?.temperature ?? VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_TEMPERATURE,
        maxTokens: Number(goal?.maxTokens) > 0
          ? Number(goal.maxTokens) : VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_MAX_TOKENS
      },
      teaching: {
        version: teaching?.version || null,
        temperature: teaching?.temperature ?? VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_TEMPERATURE,
        maxTokens: Math.max(
          Number(teaching?.maxTokens) > 0 ? Number(teaching.maxTokens) : VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_MAX_TOKENS,
          VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_MAX_TOKENS
        )
      },
      values: { goal: goalPrompt, teaching: teachingPrompt }
    }
  }

export function sanitizeSimulatorRoute(runner: BlackboxRunnerHost, route: ResolvedRoute, modelOverride?: string | null) {
    return {
      providerType: route.providerType,
      providerId: route.providerId,
      source: route.source,
      endpoint: runner.replaySafeEndpoint(route.endpoint),
      model: typeof modelOverride === 'string' && modelOverride.trim() ? modelOverride.trim() : route.model,
      privateNetworkPolicy: route.privateNetworkPolicy || 'runtime',
      thinkingMode: route.thinkingMode || 'default',
      reasoningEffort: route.reasoningEffort || 'default',
      timeoutMs: route.timeoutMs ?? null,
      credentialFingerprint: runner.valueFingerprint(route.apiKey || '')
    }
  }

export function replaySafeEndpoint(runner: BlackboxRunnerHost, rawEndpoint: string) {
    const endpoint = new URL(rawEndpoint)
    const sensitiveQuery = [...endpoint.searchParams.keys()].find(key => /key|token|secret|signature|credential|password|auth/i.test(key))
    if (endpoint.username || endpoint.password || sensitiveQuery) {
      throw new BlackboxRunStateError('模型 Endpoint 包含不能写入实验快照的凭据', 'BLACKBOX_RUNTIME_ENDPOINT_UNSAFE', 500)
    }
    endpoint.hash = ''
    return endpoint.toString()
  }

export function cloneExperimentSnapshot(runner: BlackboxRunnerHost, snapshot: ExperimentSnapshot, capturedAt: string, input: {
    actorProfile: Record<string, unknown>
    story: Record<string, unknown> | null
    frictionBudget: string
  }) {

    runner.assertReplayableExperimentSnapshot(snapshot)
    return JSON.parse(JSON.stringify({
      ...snapshot,
      capturedAt,
      actorProfile: input.actorProfile,
      story: input.story,
      frictionBudget: input.frictionBudget
    }))
  }

export function assertReplayableExperimentSnapshot(runner: BlackboxRunnerHost, snapshot: ExperimentSnapshot) {
    const simulators = [snapshot?.simulators?.goal, snapshot?.simulators?.teaching]
    const complete = snapshot?.actorProfile
      && snapshot?.frictionBudget
      && typeof snapshot?.simulatorPrompts?.goal === 'string'
      && typeof snapshot?.simulatorPrompts?.teaching === 'string'
      && simulators.every((item: SimulatorConfig | undefined) => item?.route?.providerId
        && item?.route?.credentialFingerprint
        && item?.route?.endpoint
        && item?.route?.model
        && Number.isFinite(item?.temperature)
        && Number.isFinite(item?.maxTokens))
    if (!complete) {
      throw new BlackboxRunStateError('实验缺少完整运行时快照，不能按同配置创建新 Run', 'BLACKBOX_RERUN_SNAPSHOT_INCOMPLETE')
    }
  }

export function simulatorRuntime(runner: BlackboxRunnerHost, snapshot: ExperimentSnapshot, stage: 'goal' | 'teaching') {
    const simulator = snapshot.simulators?.[stage] || null
    const route = simulator?.route || null
    return {
      systemPromptOverride: snapshot.simulatorPrompts?.[stage] || undefined,
      routingUserIdOverride: snapshot.routingUserId || undefined,
      modelOverride: route?.model || undefined,
      // Number.isFinite 对非数字恒为 false，所以先判 typeof 与原判断等价，同时能把 simulator 收窄成非空
      temperatureOverride: typeof simulator?.temperature === 'number' && Number.isFinite(simulator.temperature) ? simulator.temperature : undefined,
      maxTokensOverride: typeof simulator?.maxTokens === 'number' && Number.isFinite(simulator.maxTokens) ? simulator.maxTokens : undefined,
      routeOverride: route ? {
        expectedProviderId: route.providerId || undefined,
        expectedCredentialFingerprint: route.credentialFingerprint || undefined,
        endpoint: route.endpoint || undefined,
        model: route.model || undefined,
        thinkingMode: route.thinkingMode || undefined,
        reasoningEffort: route.reasoningEffort || undefined,
        timeoutMs: Number.isFinite(route.timeoutMs) ? route.timeoutMs : undefined,
        ...(route.privateNetworkPolicy ? { privateNetworkPolicy: route.privateNetworkPolicy } : {})
      } : undefined
    }
  }

export async function executeSimulatorSkill(runner: BlackboxRunnerHost, definition: SkillDefinition, input: Record<string, unknown>, snapshot: ExperimentSnapshot, stage: 'goal' | 'teaching'): Promise<SimulatorSkillOutput> {
    const parentContext = getRequestContext()
    // L2 声明化装配（只读对账）：仿真 skill 的输入字段即 simulation 状态池，
    // 校验对应 core yaml 声明的 sandbox refs（实验链，仅运行时可见性，不阻断）
    void (async () => {
      try {
        const { checkAgentSandboxRefsFromContext } = await import('../../services/security/sandbox-resolver.service');
        const skillId = String(definition?.id || '').replace(/^skill:/, '');
        if (!skillId) return;
        await checkAgentSandboxRefsFromContext(skillId, 'simulation', { input });
      } catch {
        // 对账失败不影响主流程
      }
    })();
    // 只给本阶段的主模拟器套冻结路由；epistemic-grounding 等旁路 skill 走平台正常路由。
    // 全部套用会让认知判决每次都被 provider 校验打回并静默降级（2026-11-13 7/7 实证）。
    const promptRuntimeOverride = shouldFreezeSimulatorRoute(definition.name, stage)
      ? runner.simulatorRuntime(snapshot, stage)
      : undefined
    const affinityId = (snapshot as { sessionId?: string } | null | undefined)?.sessionId || parentContext?.sessionId;
    return (await runWithContext({
      ...parentContext,
      promptRuntimeOverride
    }, () => (
      affinityId
        ? executeSkill(definition, input, {
            contextEnvelope: {
              schemaVersion: 'context-envelope/v1',
              session: { sessionId: affinityId, conversationId: affinityId },
            },
          })
        : executeSkill(definition, input)
    ))) as SimulatorSkillOutput
  }

  /**
   * 模拟器 LLM 调用重试（S1，3-strike 语义）：
   * 瞬态 provider 失败（网络/超时/限流/5xx）与「输出缺 reply」的语义失败最多尝试
   * BLACKBOX_SIMULATOR_RETRY_ATTEMPTS 次（含首次，即最多重试 2 次；退避间隔随尝试次数线性增长）；
   * 耗尽后落 degraded 标记并明确失败（不再单次失败即报废整场实验）。
   */
export async function executeSimulatorSkillWithRetry(runner: BlackboxRunnerHost, sessionId: string,
    definition: SkillDefinition,
    input: Record<string, unknown>,
    snapshot: ExperimentSnapshot,
    stage: 'goal' | 'teaching'): Promise<SimulatorSkillOutput> {
    let lastError: unknown = new Error(`虚拟学习者${stage === 'goal' ? 'Goal' : 'Learn'}动作生成失败`)
    for (let attempt = 1; attempt <= BLACKBOX_SIMULATOR_RETRY_ATTEMPTS; attempt += 1) {
      try {
        const output = await runner.executeSimulatorSkill(definition, input, snapshot, stage)
        if (output?.reply) return output
        lastError = new Error(`虚拟学习者${stage === 'goal' ? 'Goal' : 'Learn'}动作生成失败`)
      } catch (error: unknown) {
        lastError = error
        if (!runner.isRetryableSimulatorError(error)) break
      }
      if (attempt < BLACKBOX_SIMULATOR_RETRY_ATTEMPTS) {
        logger.warn('[Blackbox] 模拟器调用失败，准备重试', {
          sessionId,
          stage,
          attempt,
          error: lastError instanceof Error ? lastError.message : String(lastError)
        })
        await new Promise(resolve => setTimeout(resolve, BLACKBOX_SIMULATOR_RETRY_DELAY_MS * attempt))
      }
    }
    await runner.markSimulatorDegraded(sessionId, stage, lastError)
    // 标记可恢复：模拟器生成失败时平台副作用尚未发生，黑盒命令可用相同 key 重试续跑（不终局化实验）
    const retryableError = lastError instanceof Error
      ? Object.assign(lastError, { retryable: true } as { retryable: boolean })
      : Object.assign(new Error(String(lastError || '虚拟学习者模拟失败')), { retryable: true })
    throw retryableError
  }

export function isRetryableSimulatorError(runner: BlackboxRunnerHost, error: unknown): boolean {
    // 空消息按瞬态处理（超时/连接重置等在上层已归一化）
    const raw = error instanceof Error ? error.message : error ?? ''
    if (typeof raw === 'string' && !raw.trim()) return true
    return isTransientLlMFailure(error)
  }

  /**
   * 会话级可恢复瞬时失败：LLM/Provider 瞬态错误（超时、网络、5xx、限流、
   * 响应结构非法等）。此类失败发生时平台副作用尚未发生，命令可安全地用
   * 相同 Idempotency-Key 重试；实验保持 running，不终局化整场实验。
   */
export function isRecoverableExecutionFailure(runner: BlackboxRunnerHost, error: unknown): boolean {
    const err = asErrorLike(error)
    if (typeof err.retryable === 'boolean') return err.retryable
    return isTransientLlMFailure(error)
  }

  /** 重试耗尽时的降级标记：写入 stageResults.blackbox.simulatorDegraded（供裁判/审计降权评估），不删除任何数据 */
export async function markSimulatorDegraded(runner: BlackboxRunnerHost, sessionId: string, stage: 'goal' | 'teaching', error: unknown) {
    try {
      const session = await runner.getSession(sessionId)
      if (TERMINAL_SESSION_STATUSES.has(session.status)) return
      const state = parseStageResults(session.stageResults)
      const record = {
        stage,
        retryAttempts: BLACKBOX_SIMULATOR_RETRY_ATTEMPTS,
        degradedAt: clockNow().toISOString(),
        error: String(error instanceof Error ? error.message : error).slice(0, 500)
      }
      const history = Array.isArray(state.blackbox?.simulatorDegradedHistory)
        ? state.blackbox.simulatorDegradedHistory : []
      state.blackbox = {
        ...(state.blackbox || {}),
        simulatorDegraded: record,
        simulatorDegradedHistory: [...history, record].slice(-20)
      }
      await prisma.virtual_sessions.update({
        where: { id: sessionId },
        data: { stageResults: JSON.stringify(state), updatedAt: new Date() }
      })
    } catch {
      // 降级标记失败不影响主流程（原始异常继续上抛）
    }
  }
