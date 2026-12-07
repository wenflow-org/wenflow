/* eslint-disable @typescript-eslint/no-explicit-any */
import { logger } from '../utils/logger';
import prisma from '../config/database';
import learningService from '../services/learning/learning.service';
import goalConversationService from '../services/learning/goal-conversation.service';
import { getSimulationAgentConfig } from '../services/agentConfig.service';
import { safeJsonParse } from '../utils/safe-json';
import { asErrorLike } from '../virtual-lab/vlab-types';
import { buildProbeAnswers, extractProbePrompts, type ProbePrompt } from '../virtual-lab/probe-answers';
import { simulatedNowOr, isSimulatedClockActive } from '../services/virtual-lab/simulation-clock-context';
import type { SimulationMilestone, StageResults, VirtualSessionWithProfile } from '../virtual-lab/vlab-types';
import type {
  AutoLoopOptions,
  LearnerLatentState,
  RunFullOptions,
  SimulationLogEntry,
  SimulationOrchestratorInput,
  SimulationStepResult,
} from './simulation.types';
import {
  boundTaskCompletionError,
  findTaskInPath,
  countTaskProgress,
  parseProfileData,
  parseStoryContextFromStageResults,
  getSessionFrictionBudget,
  finalizeGoalLearnerState,
  resolveSimLearnerState,
  shouldAutoConfirmGoalProposal,
  isGoalConverged,
  mapGoalStageToLearnerPhase,
  inferDisclosedGoalConcerns,
  getSessionPromptOverrides,
  buildProgressAfterTaskCompletion,
  findNextPendingMilestone,
  parseStageResultsPayload,
  resolveScenarioBudget,
  willEmitLessonCompletedOnEnd,
  isAbortLikeLearnError,
} from './simulation.helpers';
import {
  parseGoalConversationHistory,
  resolveGoalTurnState,
  buildGoalStepResult,
  isRepetitiveLearnerReply,
} from './simulation.goal.steps';
import { persistAssistedLearnerMemory } from './simulation.memory';
import aiTeachingOrchestrator from '../services/ai-teaching/AITeachingCoordinator';
import { teachingSessionRepository } from '../services/ai-teaching/TeachingSessionRepository';
import { applyWarmupExtractionForSession } from '../services/ai-teaching/warmup-writeback';
import { resolveStorySessionDemand } from '../virtual-lab/story-demand';
import type { SimulationOrchestrator } from './simulation.coordinator';

export async function executeSingleStep(ctx: SimulationOrchestrator, input: SimulationOrchestratorInput): Promise<SimulationStepResult> {
  const startTime = Date.now();
  const logs: SimulationLogEntry[] = [];
  
  try {
    logger.info('[simulation-coordinator] 执行单步模拟', {
      sessionId: input.sessionId,
      userId: input.userId
    });
    
    const session = await ctx.getVirtualSession(input.sessionId);
    const profile = parseProfileData(session.virtual_learner_profiles);
    const initialStageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});
    const storyContext = parseStoryContextFromStageResults(initialStageResults);
    // 终局入口闸（V-D1）：学习者已离场 / 平台已判不排课，任何驱动方再次 step 都不得
    // 重新拉起 Goal 模型调用——旧实现会在同一告别回合上反复追问、烧满预算。
    const goalTerminal = (initialStageResults.goal || {}) as Record<string, unknown>;
    if (goalTerminal.learnerEnded === true) {
      return {
        success: true,
        virtualUserReply: typeof goalTerminal.lastReply === 'string' ? goalTerminal.lastReply : '',
        currentStage: 'goal',
        goalReady: false,
        learnerEnded: true,
        learnerEndReason: typeof goalTerminal.learnerEndReason === 'string' ? goalTerminal.learnerEndReason : null,
        logs
      };
    }
    if (goalTerminal.noPath === true && session.status === 'completed') {
      return {
        success: true,
        virtualUserReply: typeof goalTerminal.lastReply === 'string' ? goalTerminal.lastReply : '',
        currentStage: 'goal',
        goalReady: false,
        noPath: true,
        logs
      };
    }
    // 管理面终态（批量终止/僵尸回收/失败）的会话不可再推进：防止执行器复活会话
    if (session.status === 'failed' || session.status === 'abandoned') {
      throw new Error(`会话已终止（${session.status}），无法继续执行`);
    }
    // 阶段闸（175-4）：本函数只驱动 Goal 回合。驾驶舱 /step、/auto 只过模式检查，
    // 任何已进入 path/teaching 的会话再被调用都会把 Goal 回合强行叠加到后继阶段上（阶段倒退）。
    if (session.currentStage !== 'goal') {
      throw new Error(`会话当前阶段为 ${session.currentStage}，仅 goal 阶段支持单步模拟推进`);
    }
    if (!session.goalConversationId) {
      // 故事当次需求 → Goal 开场（写入 conversation.description）→ 正式 Path 只吃 Goal，不读 story
      // description 固定用 storyDemand.text，保证传递链不被模拟者改写；模拟者只负责后续轮次。
      const storyDemand = resolveStorySessionDemand({
        story: storyContext,
        profileLearningGoal: profile.learningGoal,
      });
      // 场景卡预算必须在 Goal 开场就出现：R4/R5 实证虚拟学习者不会主动说时间，
      // goal 只能按内容估（F88 估到 16-32h，spec 只有 3.5h）。把卡上的
      // 「几天 × 每天多少分钟 × 总小时」作为学习者开场自述注入，goal v73 的
      // 容量收窄规则才有输入；真实用户链路不经过这里。
      const scenarioBudget = resolveScenarioBudget(profile.profile as Record<string, unknown>);
      const budgetLine = scenarioBudget?.dailyMinutes && scenarioBudget?.horizonDays && scenarioBudget?.expectedHours
        ? `\n\n时间上我这边是 ${scenarioBudget.horizonDays} 天内，每天大约 ${scenarioBudget.dailyMinutes} 分钟，总投入约 ${scenarioBudget.expectedHours} 小时。`
        : '';
      const openingReply = `${storyDemand.text}${budgetLine}`;
      if (!openingReply) {
        throw new Error('缺少 Goal 开场诉求：请绑定故事（visibleOpening / goalSeed）或填写画像长期倾向');
      }

      const openingStart = Date.now();
      // 外部审计 P2-10：开场 reply 固定用 storyDemand.text（保证需求原样传递），
      // 旧实现在此额外调用一次模拟者，reply 被丢弃、只留下一个描述"另一句话"的 learnerState，
      // 既白烧一次 LLM 调用，又让状态与实际开场不自洽。开场主观状态改为从画像确定性推导。
      const openingLearnerState = finalizeGoalLearnerState(
        profile,
        {},
        storyContext,
        'understanding'
      );

      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'virtual-reply',
        durationMs: Date.now() - openingStart,
        details: {
          output: {
            reply: openingReply,
            learnerState: openingLearnerState,
            opening: true,
            storyDemandSource: storyDemand.source,
            storyId: storyDemand.storyId,
          }
        }
      });

      await ctx.assertCurrentSessionLeaseOwned(input.sessionId);
      // 负荷画像：仅在画像确实带信号时才附加选项（无信号时 options 形状与改动前逐字节一致）。
      // 随 Goal 会话落库（collectedData.learnerLoadProfile），让"生成路径"的真实入口
      // （goal-conversation.service.buildGoalPathRequest）也能拿到并收紧体量。
      const learnerAvailableTime = profile.profile.availableTime ?? null;
      const learnerLoadTolerance = profile.profile.cognitiveLoadTolerance ?? null;
      // 开放专题包（2026-12-07）：验课会话在 simulationConfig 里绑了包 id 时，开场就走
      // 与 C 端入口完全相同的专题注入（边界声明 + 包内资料全集）。未绑定时不出现该键，
      // startConversation 的 options 形状与改动前逐字节一致。
      const topicPackId = typeof initialStageResults.simulationConfig?.topicPackId === 'string'
        ? String(initialStageResults.simulationConfig.topicPackId)
        : '';
      // goal agent 开场回应是真实 LLM 调用，计入会话 AI 调用预算
      const goalResult = await ctx.retryLearnUpstream(input.sessionId, 'goal-opening-turn', () =>
        goalConversationService.startConversation(
          input.userId,
          openingReply,
          {
            systemPromptOverrides: getSessionPromptOverrides(session),
            ...(learnerAvailableTime || learnerLoadTolerance
              ? { learnerLoadProfile: { availableTime: learnerAvailableTime, loadTolerance: learnerLoadTolerance } }
              : {}),
            // 模拟会话绑了包 = 后台验课：即使包还是草稿/未开入口也要注入，
            // 否则验的是一段与专题无关的普通会话（三期实测踩过）。
            ...(topicPackId ? { topicPackId, topicPackValidation: true } : {}),
          }
        )
      );
      
      await ctx.updateSessionStatus(
        input.sessionId,
        'running',
        'goal',
        goalResult.internal.core.conversationId
      );

      // P1-12/GD-2：把开场轮 learnerState 落 stageResults.goal，接回
      // previousLearnerState 链（下一轮回复分支据此恢复上一轮主观状态）。
      await ctx.updateStageResults(input.sessionId, 'goal', {
        ...((initialStageResults.goal as Record<string, unknown> | undefined) || {}),
        learnerState: openingLearnerState,
        opening: true,
        conversationId: goalResult.internal.core.conversationId,
      });

      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'goal-response',
        details: {
          output: {
            userVisible: goalResult.userVisible,
            stage: goalResult.internal.core.stage,
            confidence: goalResult.internal.core.confidence,
            conversationId: goalResult.internal.core.conversationId,
            // 分诊命中率遥测：goal 结果透出的 responseTriage.mode（缺失为 null，默认行为不变）
            responseTriageMode: goalResult.internal.ext?.goalConversation?.responseTriage?.mode ?? null,
            quickReplies: goalResult.internal.ext?.goalConversation?.quickReplies?.map(q =>
              typeof q === 'string' ? q : q.text
            ) || []
          }
        }
      });

      for (const log of logs) {
        await ctx.addSessionLog(input.sessionId, log);
      }

      const openingStage = String(goalResult.internal.core.stage || 'understanding');
      const openingReady = isGoalConverged(openingStage);
      const openingConversation = openingReady
        ? await ctx.getGoalConversation(goalResult.internal.core.conversationId, input.userId)
        : null;
      const openingPathId = openingConversation?.learningPathId ?? null;

      // answer-only / oneoff / referral 可能在开场一轮就完成且不生成路径：
      // 这是合法终局，不能把会话推进到 path 阶段空等（2026-11-11 游泳案例实证）。
      if (openingReady && !openingPathId) {
        await ctx.updateSessionStatus(input.sessionId, 'completed', 'goal', goalResult.internal.core.conversationId);
        await ctx.updateStageResults(input.sessionId, 'goal', {
          ...((initialStageResults.goal as Record<string, unknown> | undefined) || {}),
          learnerState: openingLearnerState,
          opening: true,
          conversationId: goalResult.internal.core.conversationId,
          finalStage: openingStage,
          noPath: true,
          responseTriage: goalResult.internal.ext?.goalConversation?.responseTriage ?? null,
        });
        logs.push({
          timestamp: new Date().toISOString(),
          phase: 'stage-transition',
          details: {
            output: {
              from: 'goal',
              to: 'goal',
              terminal: 'no-path',
              stage: openingStage,
              responseTriageMode: goalResult.internal.ext?.goalConversation?.responseTriage?.mode ?? null,
            }
          }
        });
        await ctx.addSessionLogs(input.sessionId, logs);
        return {
          success: true,
          virtualUserReply: openingReply,
          goalConversationResponse: {
            userVisible: goalResult.userVisible,
            stage: openingStage,
            confidence: goalResult.internal.core.confidence,
            quickReplies: goalResult.internal.ext?.goalConversation?.quickReplies?.map(q =>
              typeof q === 'string' ? q : q.text
            )
          },
          currentStage: 'goal',
          goalReady: false,
          noPath: true,
          logs
        };
      }

      if (openingReady && openingPathId) {
        await ctx.updateSessionStatus(
          input.sessionId,
          'running',
          'path',
          goalResult.internal.core.conversationId,
          openingPathId
        );
        return {
          success: true,
          virtualUserReply: openingReply,
          goalConversationResponse: {
            userVisible: goalResult.userVisible,
            stage: openingStage,
            confidence: goalResult.internal.core.confidence,
            quickReplies: goalResult.internal.ext?.goalConversation?.quickReplies?.map(q =>
              typeof q === 'string' ? q : q.text
            )
          },
          currentStage: 'path',
          goalReady: true,
          logs
        };
      }

      return {
        success: true,
        virtualUserReply: openingReply,
        goalConversationResponse: {
          userVisible: goalResult.userVisible,
          stage: openingStage,
          confidence: goalResult.internal.core.confidence,
          quickReplies: goalResult.internal.ext?.goalConversation?.quickReplies?.map(q => 
            typeof q === 'string' ? q : q.text
          )
        },
        currentStage: 'goal',
        goalReady: false,
        logs
      };
    }
    
    const conversation = await ctx.getGoalConversation(session.goalConversationId, input.userId);
    
    if (!conversation) {
      throw new Error('Goal对话不存在');
    }
    
    const { history: conversationHistory, lastAssistantMessage } = parseGoalConversationHistory(conversation.collectedData);

    const {
      stageResults,
      goalState,
      existingGoalState,
      activeStoryContext,
      concernPool,
      disclosedConcerns
    } = resolveGoalTurnState({
      profile,
      stageResultsRaw: session.stageResults,
      collectedData: conversation.collectedData
    });
    
    const virtualReplyStart = Date.now();
    const virtualReplyResult = await ctx.retryLearnUpstream(input.sessionId, 'simulate-goal-reply', () =>
      ctx.simulateGoalLearnerReply({
        profile,
        storyContext: activeStoryContext,
        conversationHistory,
        lastAssistantMessage,
        currentPhase: mapGoalStageToLearnerPhase(goalState?.stage || existingGoalState.stage as string | undefined),
        // goal 段在 StageResults 里是 Record<string, unknown>：这里的 learnerState 实际就是上一轮的潜在状态
        previousLearnerState: stageResults.goal?.learnerState as LearnerLatentState | undefined,
        goalState,
        userId: input.userId,
        frictionBudget: getSessionFrictionBudget(session)
      })
    );
    
    if (!virtualReplyResult.success || !virtualReplyResult.output?.reply) {
      throw new Error('虚拟用户回复生成失败');
    }

    const currentGoalLearnerState = finalizeGoalLearnerState(
      profile,
      resolveSimLearnerState(
        virtualReplyResult.output,
        virtualReplyResult.learnerStateFromEnvelope || {}
      ),
      activeStoryContext,
      // 优先取本次对话的实时 stage；stageResults.goal 的 finalStage/stage 仅作兜底，
      // 避免历史落库字段遮蔽实时进度（issue #4 健壮性观察）
      goalState?.stage || (existingGoalState.finalStage as string | undefined) || (existingGoalState.stage as string | undefined)
    );

    const learnerReply = virtualReplyResult.output.reply;
    // 真人会离场：模型自报 shouldEnd 是主信号；连续两条高度相似的告别/承诺是确定性兜底。
    // 两者任一命中都不再跑下一轮 Goal 对话，避免「AI 收口 → 学习者再答应 → AI 再收口」死循环。
    const learnedEndedByModel = virtualReplyResult.output.shouldEnd === true;
    const repeatedFarewell = !learnedEndedByModel
      && isRepetitiveLearnerReply(conversationHistory, learnerReply);

    logs.push({
      timestamp: new Date().toISOString(),
      phase: 'virtual-reply',
      durationMs: virtualReplyStart,
      details: {
        output: {
            reply: learnerReply,
          thoughtProcess: virtualReplyResult.output?.debug?.stateChangeReason,
          learnerState: currentGoalLearnerState,
          emotion: virtualReplyResult.output?.emotion,
          shouldEnd: learnedEndedByModel,
          endReason: virtualReplyResult.output?.endReason || null,
          repeatedFarewell,
          runtimeEnvelope: virtualReplyResult.runtimeEnvelope || virtualReplyResult.output?.runtimeEnvelope || null,
        }
      }
    });

    if (learnedEndedByModel || repeatedFarewell) {
      const endReason = learnedEndedByModel
        ? (virtualReplyResult.output.endReason || 'learner-ended')
        : 'repetition-loop';
      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'virtual-leave',
        details: {
          output: {
            reply: learnerReply,
            reason: endReason,
            source: learnedEndedByModel ? 'model' : 'repetition-guard',
          }
        }
      });
      await ctx.updateStageResults(input.sessionId, 'goal', {
        ...existingGoalState,
        concernPool,
        disclosedConcerns,
        learnerState: currentGoalLearnerState,
        learnerEnded: true,
        learnerEndReason: endReason,
        learnerEndedAt: new Date().toISOString(),
        lastReply: learnerReply,
      });
      await ctx.addSessionLogs(input.sessionId, logs);
      logger.info('[simulation-coordinator] 虚拟学习者离场，Goal 回合提前收尾', {
        sessionId: input.sessionId,
        reason: endReason,
        source: learnedEndedByModel ? 'model' : 'repetition-guard',
      });
      return buildGoalStepResult({
        virtualUserReply: learnerReply,
        goalResponse: {
          userVisible: '',
          stage: goalState?.stage || 'understanding',
          confidence: 0,
          quickReplies: [],
        },
        goalReady: false,
        learnerEnded: true,
        learnerEndReason: endReason,
        logs,
      });
    }

    const nextDisclosedConcerns = inferDisclosedGoalConcerns(
      virtualReplyResult.output.reply,
      concernPool,
      disclosedConcerns
    );

    await ctx.updateStageResults(input.sessionId, 'goal', {
      ...existingGoalState,
      concernPool,
      disclosedConcerns: nextDisclosedConcerns,
      learnerState: currentGoalLearnerState,
      lastRuntimeEnvelope: virtualReplyResult.runtimeEnvelope || virtualReplyResult.output?.runtimeEnvelope || null,
    });
    
    // C1（2026-11-21）：确认轮把上一轮方案里的前置自测作答一并提交。
    // 题目在上一轮 goalResult 的 confirmedProposal 里抽出并落 stageResults.goal.probePrompts；
    // 作答按画像 struggleConcepts 确定性生成（命中卡点→答错，否则答对）。
    const priorProbePrompts = Array.isArray(existingGoalState.probePrompts)
      ? existingGoalState.probePrompts as ProbePrompt[]
      : [];
    const probeAnswers = currentGoalLearnerState.readyToAdvance === true
      ? buildProbeAnswers(
          priorProbePrompts,
          Array.isArray(profile.struggleConcepts) ? profile.struggleConcepts : []
        )
      : [];

    const goalResponseStart = Date.now();
    await ctx.assertCurrentSessionLeaseOwned(input.sessionId);
    const goalResult = await ctx.retryLearnUpstream(input.sessionId, 'goal-conversation-turn', () =>
      goalConversationService.continueConversation(
        // 列可空；走到目标阶段时会话必然已挂上对话，取不到时按空串让下层按「会话不存在」失败
        session.goalConversationId ?? '',
        virtualReplyResult.output.reply,
        input.userId,
        {
          systemPromptOverrides: getSessionPromptOverrides(session),
          // 平台硬规则（仅 UI 按钮确认）：Goal 阶段方案确认必须由 UI confirmProposal flag 触发，
          // 用户侧打字不再走自然语言裁决直通。
          // 虚拟学习者模拟器没有浏览器 UI 按钮，因此默认（非 VIRTUAL_LEARNER_PROXY_CONFIRM=0）
          // 在学习者判断方案可行且未主动要求澄清/拒绝时，由编排层代发 confirmProposal flag。
          ...(process.env.VIRTUAL_LEARNER_PROXY_CONFIRM !== '0' &&
          shouldAutoConfirmGoalProposal(currentGoalLearnerState)
            ? { confirmProposal: true }
            : {}),
          ...(probeAnswers.length ? { probeAnswers } : {})
        }
      )
    );
    
    // 分诊命中率遥测：goal 结果透出的 responseTriage（缺失为 null，默认行为不变）
    // continueConversation 返回联合形状，部分分支不带该字段，故按可选读取。
    const goalResponseTriage = (goalResult.internal.ext?.goalConversation as
      | { responseTriage?: { mode?: string } | null }
      | undefined)?.responseTriage ?? null;
    // C1：把本轮方案里的前置自测题落到 stageResults，供下一轮确认时作答。
    // 抽不到题时写空数组，避免上一轮旧题在新方案上继续生效。
    const nextProbePrompts = extractProbePrompts(
      (goalResult.internal.ext?.goalConversation as { confirmedProposal?: unknown } | undefined)?.confirmedProposal
    );

    logs.push({
      timestamp: new Date().toISOString(),
      phase: 'goal-response',
      durationMs: Date.now() - goalResponseStart,
      details: {
        output: {
          userVisible: goalResult.userVisible,
          stage: goalResult.internal.core.stage,
          confidence: goalResult.internal.core.confidence,
          responseTriageMode: goalResponseTriage?.mode ?? null,
          quickReplies: goalResult.internal.ext?.goalConversation?.quickReplies?.map(q =>
            typeof q === 'string' ? q : q.text
          ) || []
        }
      }
    });

    const goalReady = isGoalConverged(goalResult.internal.core.stage);
    const finalGoalLearnerState = finalizeGoalLearnerState(
      profile,
      // 与 currentGoalLearnerState 同口径（含 envelope 回退），否则最终落库会丢掉
      // envelope.contextUpdate.nextState（issue #4 一致性观察）
      resolveSimLearnerState(virtualReplyResult.output, virtualReplyResult.learnerStateFromEnvelope || {}),
      activeStoryContext,
      goalResult.internal.core.stage
    );

    const updatedConversation = goalReady
      ? await prisma.goal_conversations.findUnique({ where: { id: session.goalConversationId } })
      : null;
    const goalPathId = updatedConversation?.learningPathId ?? null;
    const goalCompletedWithoutPath = goalReady && !goalPathId
      && (goalResult.internal.core.stage === 'completed' || goalResult.internal.core.stage === 'ready');

    if (goalCompletedWithoutPath) {
      // 合法的不排课终局：answer-only / oneoff 直答 / referral 硬阻断。
      // 会话到此完成，不再空转到 path 阶段（2026-11-11 游泳/心理案例实证）。
      await ctx.updateSessionStatus(
        input.sessionId,
        'completed',
        'goal',
        session.goalConversationId
      );
      await ctx.updateStageResults(input.sessionId, 'goal', {
        ...existingGoalState,
        success: true,
        durationMs: Date.now() - startTime,
        conversationId: session.goalConversationId,
        finalStage: goalResult.internal.core.stage,
        noPath: true,
        learnerState: finalGoalLearnerState,
        concernPool,
        disclosedConcerns: nextDisclosedConcerns,
        responseTriage: goalResponseTriage,
        probePrompts: nextProbePrompts,
      });
      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'stage-transition',
        details: {
          output: {
            from: 'goal',
            to: 'goal',
            terminal: 'no-path',
            stage: goalResult.internal.core.stage,
            responseTriageMode: goalResponseTriage?.mode ?? null,
          }
        }
      });
      await ctx.addSessionLogs(input.sessionId, logs);
      logger.info('[simulation-coordinator] Goal 对话终局且不生成路径', {
        sessionId: input.sessionId,
        stage: goalResult.internal.core.stage,
        responseTriageMode: goalResponseTriage?.mode ?? null,
      });
      return buildGoalStepResult({
        virtualUserReply: virtualReplyResult.output.reply,
        goalResponse: {
          userVisible: goalResult.userVisible,
          stage: goalResult.internal.core.stage,
          confidence: goalResult.internal.core.confidence,
          quickReplies: goalResult.internal.ext?.goalConversation?.quickReplies?.map(q =>
            typeof q === 'string' ? q : q.text
          ),
        },
        goalReady: false,
        noPath: true,
        logs,
      });
    }

    if (goalReady) {
      await ctx.updateSessionStatus(
        input.sessionId,
        'running',
        'path',
        undefined,
        goalPathId ?? undefined
      );
      
      await ctx.updateStageResults(input.sessionId, 'goal', {
        ...existingGoalState,
        success: true,
        durationMs: Date.now() - startTime,
        conversationId: session.goalConversationId,
        finalStage: goalResult.internal.core.stage,
        learningPathId: goalPathId,
        learnerState: finalGoalLearnerState,
        concernPool,
        disclosedConcerns: nextDisclosedConcerns,
        // 分诊命中率遥测：落 stageResults.goal.responseTriage（无迁移）
        responseTriage: goalResponseTriage,
        probePrompts: nextProbePrompts,
      });
      
      logs.push({
        timestamp: new Date().toISOString(),
        phase: 'stage-transition',
        details: {
          output: {
            from: 'goal',
            to: 'path',
            learningPathId: goalPathId,
            message: '路径已自动开始生成'
          }
        }
      });
      
    } else {
      // 非收束轮也要把本轮探测题落库，否则下一轮确认时 stageResults 里没有题可答。
      await ctx.updateStageResults(input.sessionId, 'goal', {
        ...existingGoalState,
        probePrompts: nextProbePrompts,
        learnerState: finalGoalLearnerState,
        concernPool,
        disclosedConcerns: nextDisclosedConcerns,
      });
    }

    await ctx.addSessionLogs(input.sessionId, logs);

    logger.info('[simulation-coordinator] 单步模拟完成', {
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      goalReady
    });
    
    const goalQuickReplies = goalResult.internal.ext?.goalConversation?.quickReplies?.map(q =>
      typeof q === 'string' ? q : q.text
    );

    return buildGoalStepResult({
      virtualUserReply: virtualReplyResult.output.reply,
      goalResponse: {
        userVisible: goalResult.userVisible,
        stage: goalResult.internal.core.stage,
        confidence: goalResult.internal.core.confidence,
        quickReplies: goalQuickReplies
      },
      goalReady,
      logs
    });
  } catch (error: unknown) {
    const durationMs = Date.now() - startTime;
    
    logger.error('[simulation-coordinator] 单步模拟失败', {
      sessionId: input.sessionId,
      error: asErrorLike(error).message,
      durationMs
    });
    
    logs.push({
      timestamp: new Date().toISOString(),
      phase: 'error',
      durationMs,
      details: {
        error: asErrorLike(error).message
      }
    });
    
    await ctx.addSessionLog(input.sessionId, logs[logs.length - 1]);
    
    return {
      success: false,
      virtualUserReply: '',
      currentStage: 'goal',
      goalReady: false,
      logs,
      error: asErrorLike(error).message
    };
  }
}

