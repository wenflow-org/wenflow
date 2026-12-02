// 对话式学习目标收集服务 - 问题穿透模式 V2
// 核心理念：穿透表象，找到真问题，渐进式收集信息
import { createHash } from 'crypto';
import {
  GOAL_MATERIAL_ATTACH_LIMIT,
  sanitizeMaterialIdsInput,
  parseConversationMaterialIds,
  sanitizeVisibleContent,
  hasAiReplyInCollectedData,
  getCore,
  getGoalExt,
  getStructuredOutputValid,
  resolveStageFromResponse,
  resolveConfidenceFromResponse,
  buildPreviousState,
  withConversationId,
  toServiceResult,
  stripTrailingUserInput,
  normalizeQuickReplies,
  resolveUserTurnAppend,
  writeProposalTriageSnapshot,
} from './goal-conversation.helpers';
export { GOAL_MATERIAL_ATTACH_LIMIT, sanitizeMaterialIdsInput, parseConversationMaterialIds, writeProposalTriageSnapshot };
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { withTransaction } from '../../utils/with-transaction';
import { executeSkill } from '../../skills';
import { goalConversationAgentDefinition } from '../../skills/goal-conversation';
import { collectGoalUploadedMaterialSummaries, clearGoalMaterialRankCache } from './goal-material-summaries.service';
import pathOrchestrator, { GoalPathRequest } from '../../coordinators/path.coordinator';
import { buildGoalPathVisibleSummary } from './goal-path-visible-summary';
import { derivePlannedOutline, deriveTriageHint, type LearnerLoadProfile, type TriageHint } from './path-planning-hints';
import {
  normalizeLearnerLoadProfile,
  resolveLearnerLoadProfileFromCollectedData,
  resolvePrerequisiteCheckResultsFromUnderstanding,
} from './learner-load-profile';
import { selectGoalHistory, RECENT_CONTEXT_LIMIT } from './goal-conversation.context';
import { hasConfirmableProposal } from './goal-proposal-guard';
import { mergeProbeAnswersIntoUnderstanding, normalizeProbeAnswerInput } from './goal-probe-answers';
import { applyConversationLifecycle, type ConversationLifecycleDb } from './goal-conversation.lifecycle';
// stage 权威源收口（172-1）：读只认持久化值，降级时三处副本同步（见模块头）
import { resolveAuthoritativeGoalStage, syncDegradedGoalStage } from './goal-conversation.stage-authority';
import systemPrisma from '../../config/system-database';
import {
  DEFAULT_RESPONSE_TRIAGE_ENFORCEMENT,
  RESPONSE_TRIAGE_KEY,
  RESPONSE_TRIAGE_PENDING_KEY,
  RESPONSE_TRIAGE_SETTING_KEY,
  buildTriageAdvisoryLine,
  isHardBlockResponseTriage,
  normalizeResponseTriageEnforcementMode,
  resolveResponseTriageFromCollectedData,
  triageGoalResponse,
  type ResponseTriage,
  type ResponseTriageEnforcementMode,
} from './response-triage';
import { assembleGoalHandoff } from '../../services/field-dispatcher';
import {
  buildCompletedConversationResult,
  buildHardBlockMessage,
  buildHardBlockResult,
  clearGoalTerminal,
  isReopenableGoalTerminal,
  markGoalTerminal,
  PATH_COMPLETED_USER_VISIBLE,
  PATH_GENERATING_USER_VISIBLE,
  resolveConversationUserVisible,
  resolveGoalTerminalKind,
  resolvePathCompletionUserVisible,
  type GoalTerminalKind,
} from './goal-conversation.exit';
import { getPathCompletionProjection } from './goal-conversation.path-projection';
import { buildGoalConversationExt } from './goal-conversation.ext';
import { buildClarificationShadowObservation } from './goal-clarification-contract';
import { enforceClarificationConfirmationGate, enforceClarificationGate } from './goal-clarification-gate';
import learningService from './learning.service';
import { bindGeneratingPath, kickPathGeneration, rejudgeHardBlockedCompletion, type GoalConversationRejudgeDeps } from './goal-conversation-rejudge';
import { createDomainEvent } from '../../events/contracts';
import { enqueueDomainEvent } from '../../events/outbox.repository';

interface GoalConversationOptions {
  contextMode?: 'recent' | 'full';
  confirmProposal?: boolean;
  systemPromptOverrides?: {
    goalAgent?: string;
    pathAgent?: string;
  };
  /** 前端交互特征（认知负荷量测 · 前端情报层）：随用户消息落库，供后续多目标核算等使用 */
  meta?: Record<string, number> | null;
  /**
   * 会话级学习者负荷画像（可选）。仅**虚拟学习者**链路会提供，落到
   * `collectedData.learnerLoadProfile`，后续 `buildGoalPathRequest` 读回透传给 Path。
   * 真实用户不传 ⇒ 不落库、不参与体量推导（行为与今天完全一致）。
   */
  learnerLoadProfile?: LearnerLoadProfile | null;
  /**
   * 前置自测作答（2026-11-02 业务口径梳理）：面板内本地作答、随「确认」一次性提交。
   * 服务端按 `confirmedProposal.prerequisiteDiagnostics[].correctOption` 确定性判分，
   * 合并进 `understanding.prerequisiteCheckResults`（不再让模型逐题读对话消息回填）。
   * 入参是请求原始形态，逐项校验见 goal-probe-answers.normalizeProbeAnswerInput。
   */
  probeAnswers?: unknown[];
  /**
   * 显式挂载的资料 id 列表（资料跟路径生成走）：进入即整包覆盖会话挂载列表。
   * undefined=调用方未声明（存量/VL 链路 → 沿用资料库自动扫库语义）；
   * 数组（含 []）=显式口径——路径生成只使用这些资料，[] 表示零注入。
   * 上限 GOAL_MATERIAL_ATTACH_LIMIT=3，与 MAX_UPLOAD_MATERIAL_PACKS 对齐。
   */
  materialIds?: string[];
}


/**
 * 问题穿透对话系统设计 V2：
 *
 * 1. 角色定位：学习规划顾问（规划"学什么"），不是咨询师（告诉"怎么做"）
 * 2. 问题穿透：用户说的不是真正的问题，要找到真问题
 * 3. 渐进收集：五维度信息分阶段收集，每次只问1-2个问题
 * 4. 用户参与：方案轮廓先确认，再生成详细路径
 */
class GoalConversationService {
  private readonly MAX_FORMAT_RETRIES = 2;


  /**
   * 把负荷画像合并进既有会话的 `collectedData`（复用未完成会话时补写）。
   * 整包读改写、只新增顶层键；不改 revision（不干扰 saveMessage/updateCollectedData 的 CAS）。
   * 失败不阻断会话创建（画像只是体量推导的增强信号）。
   */
  private async persistLoadProfileIntoConversation(
    conversationId: string,
    profile: LearnerLoadProfile
  ): Promise<void> {
    try {
      const current = await prisma.goal_conversations.findUnique({ where: { id: conversationId } });
      if (!current) return;
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(current.collectedData || '{}');
      } catch {
        data = {};
      }
      data.learnerLoadProfile = profile;
      await prisma.goal_conversations.update({
        where: { id: conversationId },
        data: { collectedData: JSON.stringify(data) }
      });
    } catch (error) {
      logger.warn('写入会话负荷画像失败（不影响会话创建）', {
        conversationId,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  /**
   * 分诊执行模式（平台设置 platform_settings.responseTriageMode，默认 advisory）。
   * 复用既有「systemPrisma.platform_settings.findUnique({ where: { key } })」读取方式；
   * 读取失败/无记录一律回退默认值 —— 保证线上默认零行为变化。
   */
  private async resolveResponseTriageEnforcementMode(): Promise<ResponseTriageEnforcementMode> {
    try {
      const stored = await systemPrisma.platform_settings.findUnique({
        where: { key: RESPONSE_TRIAGE_SETTING_KEY }
      });
      return normalizeResponseTriageEnforcementMode(stored?.value);
    } catch (error) {
      logger.warn('[goal-conversation] 读取 responseTriageMode 平台设置失败，回退默认 advisory', {
        error: error instanceof Error ? error.message : String(error)
      });
      return DEFAULT_RESPONSE_TRIAGE_ENFORCEMENT;
    }
  }


  private throwStructuredOutputInvalid(result: any): never {
    const error: any = new Error('STRUCTURED_OUTPUT_INVALID');
    error.status = 422;
    error.code = 'STRUCTURED_OUTPUT_INVALID';
    error.result = result;
    throw error;
  }

  /**
   * 同意计量（拍板 #2，2026-10-08）：确认/否决事件写进 collectedData——
   * `lastConfirmation`（最近一次，json_extract 单键可查）+ `confirmationLog`（环形 5 条）。
   * channel ∈ flag（按钮）| text（自然语言白名单）| flag-vetoed-by-text（flag 被拒绝文本压过）；
   * 假同意率分子 = channel='flag' 且 refusalVetoed=false 但用户实际未生成/后悔的复核数（人工口径），
   * 分母 = channel 计数。全程只写 collectedData，不另建表。
   */
  private recordConfirmationMetering(
    currentData: Record<string, any>,
    channel: 'flag' | 'text' | 'flag-vetoed-by-text',
    refusalVetoed: boolean,
    userReply: string
  ): void {
    const entry = {
      channel,
      refusalVetoed,
      at: new Date().toISOString(),
      replyPreview: String(userReply ?? '').slice(0, 40),
    };
    currentData.lastConfirmation = entry;
    const log = Array.isArray(currentData.confirmationLog) ? currentData.confirmationLog : [];
    currentData.confirmationLog = [...log.slice(-4), entry];
  }

  private async updateConversationLifecycle(
    conversationId: string,
    stage: 'understanding' | 'proposing' | 'ready' | 'completed',
    options: {
      status?: string;
      completedAt?: Date | null;
      learningPathId?: string | null;
      learningPath?: { id: string; status?: string } | null;
      appendMessage?: { role: 'user' | 'ai'; content: string } | Array<{ role: 'user' | 'ai'; content: string }>;
      mutateCollectedData?: (data: Record<string, any>) => void;
      /** 传值 = revision 条件更新（CAS）；失配返回 false 且不写入（审计 §1.4） */
      expectedRevision?: number;
    } = {}
  ): Promise<boolean> {
    const result = await applyConversationLifecycle(
      prisma as unknown as ConversationLifecycleDb,
      conversationId,
      {
        ...options,
        stage,
        sanitizeContent: (text: string) => sanitizeVisibleContent(text),
        // 回合级幂等标记（#160）清理收口：终局路径（proposing 确认 / 硬阻断 / gated）由
        // appendMessage 落用户消息并直接收尾，不经过 updateCollectedData；标记若不在这些
        // 路径一并清除，会永留在 collectedData 里，把后续「内容相同」的消息误判为重试而不追加。
        // 只对「落用户消息的 lifecycle 写入」清（appendMessage.role === 'user' 即回合提交）；
        // 否决计量 / ready 回落等中途 lifecycle 写入不清，避免打断失败回合的重试去重。
        mutateCollectedData: (data: Record<string, any>) => {
          const appended = options.appendMessage
            ? (Array.isArray(options.appendMessage) ? options.appendMessage : [options.appendMessage])
            : [];
          if (appended.some((message) => message.role === 'user')) delete data.pendingUserTurn;
          // 提案时刻分诊快照（修复批 30-①，u07 reeval26 goal→path 断链）：提案对用户可见即
          // 平台承诺「点确认就排路径」——把此刻的分诊结论定格进 collectedData。确认轮的硬阻断
          // 读 storedTriage（快照）而非重新分诊：understanding 在确认轮漂移（primary_block_type
          // 缺失 + supportNeed=emotional → fresh 分诊翻成 emotional_support）不再翻转已展示的
          // 承诺。F96/F97 预提案保护不变：提案前若已是 referral/emotional，快照本身就是阻断结论，
          // 确认时照旧拦。
          writeProposalTriageSnapshot(stage, data);
          options.mutateCollectedData?.(data);
        }
      }
    );
    if (result && stage === 'completed') clearGoalMaterialRankCache(conversationId); // #176-4：会话收尾清排序缓存
    return result;
  }

  /**
   * 死路修复的依赖注入（2026-10-29 抽取，见 goal-conversation-rejudge.ts）：补充说明重判流程与
   * 确认共用段被抽到独立模块，本服务用到的私有方法以回调（.bind(this)）注入，避免模块反向依赖。
   */
  private rejudgeDeps(): GoalConversationRejudgeDeps {
    return {
      createGeneratingPlaceholderPath: this.createGeneratingPlaceholderPath.bind(this),
      updateConversationLifecycle: this.updateConversationLifecycle.bind(this),
      buildGoalPathRequest: this.buildGoalPathRequest.bind(this),
      callAI: this.callAI.bind(this),
      withConversationId: withConversationId,
      getStructuredOutputValid: getStructuredOutputValid,
      throwStructuredOutputInvalid: this.throwStructuredOutputInvalid.bind(this),
      saveMessage: this.saveMessage.bind(this),
      getGoalExt: getGoalExt,
      updateCollectedData: this.updateCollectedData.bind(this),
      buildConfirmedResult: this.buildConfirmedResult.bind(this),
    };
  }

  /**
   * 确认完成后的对外信封（幂等复用 / 并发落败方复用赢家结果时使用）。
   * 注意：路径仍在生成时与已完成时的文案不同。
   */
  private buildConfirmedResult(
    conversationId: string,
    data: Record<string, any>,
    learningPath: {
      id: string;
      status?: string;
      lifecycle?: string | null;
      canStartLearning?: boolean | null;
    } | null
  ) {
    // #228：与 GET 快照 / /reply 早退共用同一个分档函数（原先此处另写一份 status 判定）；
    // 未绑路径时保持「正在生成」，绝不谎称已生成。
    const userVisible = learningPath
      ? resolvePathCompletionUserVisible({
          lifecycle: learningPath.lifecycle,
          status: learningPath.status,
          canStartLearning: learningPath.canStartLearning,
          readyText: PATH_COMPLETED_USER_VISIBLE,
        })
      : PATH_GENERATING_USER_VISIBLE;
    return {
      userVisible,
      internal: {
        core: {
          conversationId,
          stage: 'completed',
          confidence: data.confidence || 0.9,
          isCompleted: true,
          // lifecycle 只是文案的输入，不进响应信封（保持既有 payload 形状）
          learningPath: learningPath ? { id: learningPath.id, status: learningPath.status } : null,
          terminalKind: 'path_bound' as const
        },
        ext: {
          goalConversation: buildGoalConversationExt({
            understanding: data.understanding,
            collected: data.collected,
            clarification: data.clarification,
          })
        }
      }
    };
  }

  /** 并发确认的落败方：读最新状态，返回赢家已绑定的路径（不再创建/绑定任何新路径） */
  private async resolveConcurrentConfirmation(conversationId: string, fallbackData: Record<string, any>) {
    const latest = await prisma.goal_conversations.findUnique({ where: { id: conversationId } });
    const latestData = latest?.collectedData ? JSON.parse(latest.collectedData) : fallbackData;
    const winnerPath = latest?.learningPathId
      ? await getPathCompletionProjection(latest.learningPathId)
      : null;
    return this.buildConfirmedResult(
      conversationId,
      latestData,
      winnerPath
        ? {
            id: winnerPath.id,
            status: winnerPath.status,
            lifecycle: winnerPath.lifecycle,
            canStartLearning: winnerPath.canStartLearning,
          }
        : null
    );
  }

  /**
   * 开始新的对话会话（新格式：分离 userVisible 和 internal）
   */
  async startConversation(userId: string, initialGoal: string, options?: GoalConversationOptions) {
    try {
      logger.info('开始问题穿透对话会话', { userId, initialGoal });

      // S2 数据质量修复（防重复 active 会话堆积）：
      // 同 userId + 同 description 且仍 active 的会话若"开始未完成"（无 AI 回复，start 失败/超时后的残留），
      // 直接复用而非新建，避免重试/超时重发把同 description 的空会话越堆越多。
      // 注意：不覆盖"有真实对话历史"的会话 —— 前端有显式"规划新目标"入口（V2GoalConversation.vue/Profile.vue），
      // 用户重复输入相同目标属合法新对话，必须新建。
      let conversation = await prisma.goal_conversations.findFirst({
        where: { userId, description: initialGoal, status: 'active' },
        orderBy: { createdAt: 'desc' }
      });

      // 负荷画像（虚拟学习者链路提供；真实用户为空 ⇒ 零写入、零行为变化）
      const loadProfile = normalizeLearnerLoadProfile(options?.learnerLoadProfile);

      // 显式挂载资料（资料跟路径生成走）：本次请求声明的列表整包落库（复用/新建两分支同口径）。
      // undefined=调用方未声明（VL 链路等）→ 不写列，沿用存量自动扫库语义。
      const attachedMaterialIds = sanitizeMaterialIdsInput(options?.materialIds);
      if (conversation && !hasAiReplyInCollectedData(conversation)) {
        logger.warn('复用未完成的相同目标会话（防止重复 active 会话堆积）', {
          userId,
          initialGoal,
          existingConversationId: conversation.id
        });
        if (loadProfile) {
          await this.persistLoadProfileIntoConversation(conversation.id, loadProfile);
        }
        if (attachedMaterialIds) {
          await prisma.goal_conversations.update({
            where: { id: conversation.id },
            data: { materialIds: JSON.stringify(attachedMaterialIds) }
          });
        }
      } else {
        conversation = await prisma.goal_conversations.create({
          data: {
            id: `gc_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
            userId,
            description: initialGoal,
            stage: 'understanding',
            messages: '[]', // 初始化为空 JSON 数组（后续 append 双写同步，见 saveMessage/updateConversationLifecycle）
            ...(attachedMaterialIds ? { materialIds: JSON.stringify(attachedMaterialIds) } : {}),
            collectedData: JSON.stringify({
              messages: [],       // 对话历史
              collected: {},      // 已收集的信息
              understanding: {},  // 问题理解状态
              stage: 'understanding',
              confidence: 0,
              confirmedProposal: null,
              structuredData: null,
              confidenceScores: null,
              learningPath: null,
              clarificationContractVersion: 1,
              // 顶层承载负荷画像：后续 updateCollectedData / lifecycle 都是整包读改写，
              // 未知顶层键会被原样保留（不会被覆盖），故放在这里最稳。
              ...(loadProfile ? { learnerLoadProfile: loadProfile } : {})
            })
          }
        });
      }

      // 本轮用户输入（目标）与 continueConversation 同口径（#160）：先落库再调模型。
      // callAI 抛错时目标仍留在 collectedData.messages（description 列之外多一处痕迹），
      // 重试时按 pendingUserTurn 幂等去重；callAI 侧剔除末尾同内容用户消息，避免重复喂入。
      await this.saveMessage(conversation.id, 'user', initialGoal, null, { idempotentUserTurn: true });

      // 让AI生成第一个回复
      const aiResponse = await this.callAI(conversation.id, initialGoal, true, userId, options, {
        excludeTrailingUserInput: true
      });

      if (!getStructuredOutputValid(aiResponse)) {
        // 用户目标已落库（上方），AI 回复不落库 → 422 恢复信封刷新后对话上下文不丢
        logger.warn('开始对话结构化输出失败，状态未更新', {
          conversationId: conversation.id,
          userId,
          attemptCount: aiResponse?.debug?.attemptCount || 0
        });
        this.throwStructuredOutputInvalid(withConversationId(aiResponse, conversation.id));
      }

      let responseWithConversationId = withConversationId(aiResponse, conversation.id);
      // Phase 3：契约不允许提案时，把本轮改写成澄清回合（默认开启，GOAL_CLARIFICATION_ENFORCE=0 回滚）。
      responseWithConversationId = enforceClarificationGate(responseWithConversationId, {
        conversationId: conversation.id,
        requireContract: true,
        onBlocked: (info) => logger.warn('[goal-clarification-enforce] 提案已拦截并改写为澄清提问', info),
      });

      const openingGoalExt = getGoalExt(responseWithConversationId.internal);
      await this.saveMessage(conversation.id, 'ai', responseWithConversationId.userVisible, null, { quickReplies: openingGoalExt.quickReplies });

      // 更新收集的数据（stage 优先取 runtimeEnvelope.phase）
      const persistedOpeningData = await this.updateCollectedData(conversation.id, responseWithConversationId);

      const stage = resolveStageFromResponse(responseWithConversationId);
      // 首轮即 completed 且没有提案：answer-only / not_judgeable 的合法收口。
      // 显式落终局类型并把 status 一并收口，避免行停在 active、前端把无路径完成当成功。
      if (stage === 'completed' && !persistedOpeningData?.confirmedProposal) {
        await this.updateConversationLifecycle(conversation.id, 'completed', {
          status: 'completed',
          completedAt: new Date(),
          mutateCollectedData: (data) => markGoalTerminal(data, 'answer_only'),
        });
        logger.info('首轮 answer-only / not_judgeable 收口，不生成学习路径', {
          conversationId: conversation.id,
        });
        return toServiceResult(responseWithConversationId, conversation.id, {
          stage: 'completed',
          isCompleted: true,
          terminalKind: 'answer_only',
        });
      }

      logger.info('对话会话创建成功', {
        conversationId: conversation.id,
        stage,
        confidence: resolveConfidenceFromResponse(responseWithConversationId)
      });

      return toServiceResult(responseWithConversationId, conversation.id, { stage });
    } catch (error) {
      logger.error('开始对话会话失败:', error);
      throw error;
    }
  }

  /**
   * 用户回复，推进对话（新格式：分离 userVisible 和 internal）
   */
async continueConversation(
    conversationId: string,
    userReply: string,
    userId: string,
    options?: GoalConversationOptions
  ) {
      try {
        // 获取当前对话状态（重开无路径终局时会重新读取，故用 let）
        let conversation = await prisma.goal_conversations.findFirst({
          where: { id: conversationId, userId }
        });

        if (!conversation) {
          throw new Error('对话会话不存在');
        }

        // 显式挂载资料（资料跟路径生成走）：reply 可中途调整挂载列表，整包覆盖语义。
        // undefined=未声明 → 不写列（存量/VL 自动语义不变）；数组（含 []）=显式口径落库。
        const attachedMaterialIds = sanitizeMaterialIdsInput(options?.materialIds);
        if (attachedMaterialIds) {
          await prisma.goal_conversations.update({
            where: { id: conversation.id },
            data: { materialIds: JSON.stringify(attachedMaterialIds) }
          });
          conversation = { ...conversation, materialIds: JSON.stringify(attachedMaterialIds) };
        }

        // 已完成的会话先按「显式终局类型」分流，不再把所有 completed 都当成同一种成功。
        if (conversation.status === 'completed') {
          const completedData = JSON.parse(conversation.collectedData || '{}');
          const terminalKind = resolveGoalTerminalKind(completedData, {
            learningPathId: conversation.learningPathId,
            status: conversation.status,
          });

          // 硬阻断终局的补充说明重判（2026-10-29 H-1/H-2、M-10/M-11 修复）：
          // 存档分诊为硬阻断且尚未绑定路径的 completed 会话，/reply 的新消息不再 0 秒重放旧文案，
          // 而是追加进对话并对「原目标 + 补充说明」重新分诊，解除硬阻断则按确认链路生成路径。
          if (!conversation.learningPathId && terminalKind === 'hard_blocked') {
            const rejudged = await rejudgeHardBlockedCompletion(this.rejudgeDeps(), conversation, userReply, userId, options);
            if (rejudged) return rejudged;
            // 显式标记为硬阻断但存档分诊缺失：按可重开的无路径终局继续，不再造成死路。
          }

          // 无路径的 answer-only / no_path 终局：重新打开会话，让本轮输入真正被模型读取。
          // 旧实现无论说什么都 0 秒重放「已生成」/终局文案，用户补充目标完全无效。
          if (!conversation.learningPathId && isReopenableGoalTerminal(terminalKind)) {
            conversation = await this.reopenCompletedWithoutPath(conversation, completedData, userId);
          } else if (!conversation.learningPathId && terminalKind === 'hard_blocked' && !conversation.learningPathId) {
            // 硬阻断重判链已返回 null（存档证据缺失）→ 同样按可重开处理
            conversation = await this.reopenCompletedWithoutPath(conversation, completedData, userId);
          } else {
            return buildCompletedConversationResult({
              conversationId,
              collectedData: conversation.collectedData,
              learningPathId: conversation.learningPathId,
              // #228：文案的权威信号是 lifecycle（活动 run 推导），不是路径 status——
              // 这里注入的投影与 GET 快照同源，保证同一状态两接口给同一口径。
              findPath: (id) => getPathCompletionProjection(id),
            });
          }
        }

        // 确认单通道（仅 UI 按钮 flag）：
        // 方案确认必须由用户通过前端 UI「查看并确认」显式点击发起（options.confirmProposal=true），
        // 对话框内打字不再经 goal-confirm-adjudicator 直接推进或触发路径生成；
        // 打字发言一律落库走正常 goal-conversation 回合，由模型引导点击 UI 按钮或继续微调方案。
        // 提案内容门禁（#162）：没有可用提案时不代签——转普通回合由模型先补提案。
        const collected = JSON.parse(conversation.collectedData || '{}');
        const proposalConfirmable = hasConfirmableProposal(conversation.collectedData, { conversationId, userId, stage: conversation.stage })
          && (conversation.stage === 'proposing' || Boolean((JSON.parse(conversation.collectedData || '{}') as Record<string, unknown>).confirmedProposal));
        // answer-only 出口（一句话能讲透的理解型诉求不排路径）：
        // 分诊判 answer_only / answer_then_hook 且用户通过 UI 按钮坚持 <2 次 → 转普通回合直答；
        // 坚持 ≥2 次 → 放行照常排路径（用户 agency 兜底）。
        const answerOnlyTriage = resolveResponseTriageFromCollectedData(collected);
        const answerOnlyGate = (answerOnlyTriage?.mode === 'answer_only'
          || answerOnlyTriage?.mode === 'answer_then_hook') && proposalConfirmable;
        const answerOnlyNudges = Number((collected as any)?.answerOnlyNudges || 0);
        // 按钮 flag 的判据只看「有没有可确认的方案」，不再要求 stage==='proposing'
        const flagConfirmWanted = options?.confirmProposal === true
          && proposalConfirmable;
        const confirmIntentArrived = flagConfirmWanted;
        // 「坚持 ≥2 次」按**累计 UI 确认意图**计数（含本次）：第一次仍先直答，第二次才放行。
        const persistedConfirmCount = answerOnlyNudges + (confirmIntentArrived ? 1 : 0);
        const confirmAllowed = !answerOnlyGate || persistedConfirmCount >= 2;
        if (confirmIntentArrived && confirmAllowed) {
          if (answerOnlyGate) {
            logger.info('[goal-conversation] answer-only：用户坚持 ≥2 次，放行排路径', { conversationId, userId });
          }
          // 推进收口到 advanceConfirmedProposal；saveUserTurn=true=用户消息尚未落库。
          return this.advanceConfirmedProposal(conversationId, conversation, userReply, options, collected, true);
        }
        if (confirmIntentArrived && answerOnlyGate) {
          // 计一次坚持并落库；不放行、不跑确认链路——落普通回合由模型直答
          // （提示词层规则接管：直接给完整解答，不出方案；模型若仍出方案会被 ready 回落守卫拦住）。
          await this.updateConversationLifecycle(conversationId, 'proposing', {
            status: 'active',
            mutateCollectedData: (currentData) => {
              (currentData as Record<string, unknown>).answerOnlyNudges = persistedConfirmCount;
              currentData[RESPONSE_TRIAGE_KEY] = answerOnlyTriage;
            },
          });
          logger.info('[goal-conversation] answer-only：确认拦截（第 ' + persistedConfirmCount + ' 次），转普通回合直答', {
            conversationId,
            userId,
          });
        }

      // 本轮用户消息**先落库再调模型**（#160）：落库与调用解耦后，任何失败路径用户输入都不丢。
      // 旧实现只在 422（结构化失败）与成功两支补写，网关/网络/LLM 抖动让 callAI 抛错时，
      // 用户这一轮输入在库与模型上下文里都不存在（刷新即消失），与 422「先落库避免丢上下文」自相矛盾。
      // 代价是本条已在历史里，故 callAI 侧传 excludeTrailingUserInput 把它剔出上下文，避免重复喂入；
      // 失败重试由 saveMessage 的回合级幂等（pendingUserTurn）护栏挡住重复写入。
      await this.saveMessage(conversation.id, 'user', userReply, options?.meta, { idempotentUserTurn: true });

      // 被门禁否决的确认（会话内没有可用提案）不再当作确认喂给模型：
      // 否则模型会按「用户已确认」推进，而本轮实际上只是在补提案（#162，develop 侧语义并入）。
      // 判据不绑 stage：按钮在 understanding 阶段也可能被点（方案入口已放开），
      // 没有可用提案时同样不能把 flag 传给模型。
      const guardVetoedFlag = options?.confirmProposal === true
        && !proposalConfirmable;
      const aiOptions = guardVetoedFlag
        ? { ...options, confirmProposal: false }
        : options;
      const aiResponse = await this.callAI(conversation.id, userReply, false, userId, aiOptions, {
        excludeTrailingUserInput: true
      });
      let responseWithConversationId = withConversationId(aiResponse, conversationId);

      if (!getStructuredOutputValid(aiResponse)) {
        // 用户消息已落库（上方），AI 回复不落库 → 422 恢复信封刷新后对话上下文不丢
        logger.warn('继续对话结构化输出失败，状态未更新', {
          conversationId,
          userId,
          attemptCount: aiResponse?.debug?.attemptCount || 0,
          previousStage: conversation.stage
        });
        this.throwStructuredOutputInvalid(responseWithConversationId);
      }

      responseWithConversationId = enforceClarificationGate(responseWithConversationId, {
        conversationId,
        requireContract: JSON.parse(conversation.collectedData || '{}').clarificationContractVersion === 1,
        onBlocked: (info) => logger.warn('[goal-clarification-enforce] 提案已拦截并改写为澄清提问', info),
      });

      const replyGoalExt = getGoalExt(responseWithConversationId.internal);
      await this.saveMessage(conversation.id, 'ai', responseWithConversationId.userVisible, null, { quickReplies: replyGoalExt.quickReplies });

      // 更新收集的数据（stage 优先取 runtimeEnvelope.phase）
      const persistedData = await this.updateCollectedData(conversation.id, responseWithConversationId);
      const rawStage = resolveStageFromResponse(responseWithConversationId);
      // updateCollectedData 在存在 confirmedProposal 且 userMessageCount>=2 时会把 DB stage 提升为 proposing；
      // 响应体必须同步采信该提升，避免前端确认条晚一轮（刷新后才出现）。
      const stage = (rawStage === 'understanding' && persistedData?.stage === 'proposing')
        ? 'proposing'
        : rawStage;
      const confidence = resolveConfidenceFromResponse(responseWithConversationId);
      const goalExt = getGoalExt(responseWithConversationId.internal);

      // 模型本轮未复述的持久化字段回填（#159）：响应与 DB 保持同口径，
      // 否则 proposing 阶段前端会因 confirmedProposal 为空清掉提案卡与确认入口。
      const fallbackGoalExt = persistedData ? {
        confirmedProposal: persistedData.confirmedProposal,
        structuredData: persistedData.structuredData,
        confidenceScores: persistedData.confidenceScores
      } : null;

      // 模型自报 ready/completed 不产生学习路径：路径生成只能由用户通过 UI 按钮显式确认触发
      // （见上方 confirmProposal 硬规则路径）。模型自报 ready、或 completed 但带提案，一律回落 proposing。
      // completed 且无提案是 answer-only / not_judgeable 的合法收口：它不生成路径，直接结束会话。
      const hasConfirmedProposal = Boolean(
        (goalExt as any)?.confirmedProposal
        || (persistedData as any)?.confirmedProposal
      );
      if (stage === 'completed' && !hasConfirmedProposal) {
        await this.updateConversationLifecycle(conversationId, 'completed', {
          status: 'completed',
          completedAt: new Date(),
          mutateCollectedData: (data) => markGoalTerminal(data, 'answer_only'),
        });
        logger.info('模型输出 completed 且无提案，按 answer-only / not_judgeable 收口', { conversationId });
        return toServiceResult(responseWithConversationId, conversationId, {
          stage: 'completed',
          confidence,
          isCompleted: true,
          terminalKind: 'answer_only',
          fallbackGoalExt,
        });
      }
      if (stage === 'ready' || stage === 'completed') {
        // 172-1：降级按 proposing 档（0.75~0.94）重算 confidence，不沿用 ready 档自报值（floor 0.95）
        const degradedConfidence = Math.min(Math.max(Number.isFinite(confidence) ? confidence : 0.75, 0.75), 0.94);
        await this.updateConversationLifecycle(conversationId, 'proposing', {
          status: 'active',
          completedAt: null,
          mutateCollectedData: (data) => {
            syncDegradedGoalStage(data, 'proposing');
            for (const target of [data, data.runtimeNextState, data.runtimeEnvelope?.contextUpdate?.nextState]) {
              if (target && typeof target === 'object') target.confidence = degradedConfidence;
            }
          }
        });
        logger.warn('模型自报 ready 已被回落为 proposing，等待用户显式确认', {
          conversationId,
          userId,
          confidence: { reported: confidence, degraded: degradedConfidence }
        });
        return toServiceResult(responseWithConversationId, conversationId, {
          stage: 'proposing',
          confidence: degradedConfidence,
          isCompleted: false,
          fallbackGoalExt,
        });
      }

      // 新格式返回：正常对话状态
      return toServiceResult(responseWithConversationId, conversationId, {
        stage,
        isCompleted: false,
        fallbackGoalExt,
      });

    } catch (error) {
      logger.error('继续对话失败:', error);
      throw error;
    }
  }

  /**
   * 把「completed 但无路径」的可重开终局重新打开为可聊状态。
   *
   * 为什么必须重开：answer-only / no_path 只是「本次没有生成路径」，不是会话死亡。
   * 旧实现把 `status=completed` 当唯一终态，后续 /reply 无论说什么都短路回放，
   * 用户补充目标/追问完全无效，刷新后前端也只能看到假的「路径已创建」。
   *
   * CAS 语义：终局标记与 status 在同一次 lifecycle 写入中清除；并发写落败时重读最新行，
   * 由调用方继续按最新状态处理（不重复 claim/生成）。
   */
  private async reopenCompletedWithoutPath(
    conversation: any,
    completedData: Record<string, any>,
    userId: string
  ) {
    const hasProposal = Boolean(completedData?.confirmedProposal);
    const nextStage = hasProposal ? 'proposing' : 'understanding';
    await this.updateConversationLifecycle(conversation.id, nextStage, {
      status: 'active',
      completedAt: null,
      expectedRevision: conversation.revision,
      mutateCollectedData: (data) => {
        clearGoalTerminal(data);
        data.reopenedAt = new Date().toISOString();
      },
    });
    const refreshed = await prisma.goal_conversations.findFirst({
      where: { id: conversation.id, userId }
    });
    if (!refreshed) throw new Error('对话会话不存在');
    logger.info('[goal-conversation] 无路径终局重新打开，继续本轮输入', {
      conversationId: conversation.id,
      nextStage,
      hadProposal: hasProposal,
    });
    return refreshed;
  }


  /** 确认推进（UI flag / 打字裁决两通道共用出口）。saveUserTurn 控制用户消息是否由 appendMessage 落库（两通道都是回合前未落 → true）。 */
  private async advanceConfirmedProposal(
    conversationId: string,
    conversation: any,
    userReply: string,
    options: GoalConversationOptions | undefined,
    data: Record<string, any>,
    saveUserTurn: boolean,
  ): Promise<any> {
    /* 前置自测：确认时一次性提交的作答在此确定性合并（2026-11-02）。
       旧链路是「每答一题发一个对话回合、由模型回填」，两题场景会把面板锁死 30-90s
       且题目随重渲染漂移；现在作答只随确认到达，判分键取 confirmedProposal。 */
    const incomingProbeAnswers = normalizeProbeAnswerInput(options?.probeAnswers);
    if (incomingProbeAnswers.length > 0) {
      data.understanding = mergeProbeAnswersIntoUnderstanding(data.understanding, data.confirmedProposal, incomingProbeAnswers);
    }
    const understanding = data.understanding || {};

    // 幂等快路径（审计 §1.4）：该对话已确认过（并发重试/双击的第二次请求）→
    // 直接复用已存在的路径，不再新建占位路径。
    if (conversation.learningPathId) {
      const existingPath = await getPathCompletionProjection(conversation.learningPathId);
      if (existingPath) {
        return this.buildConfirmedResult(conversationId, data, {
          id: existingPath.id,
          status: existingPath.status,
          lifecycle: existingPath.lifecycle,
          canStartLearning: existingPath.canStartLearning,
        });
      }
    }

    // ── 分诊负向出口（gated 模式）：非学习路径且尚未被显式放行时，不自动推进路径生成，
    //    把分诊结论作为待确认项写回 collectedData.responseTriagePending，保持可手动推进。
    //    再次确认（responseTriagePending 已存在）即放行，走下方原路径生成逻辑。
    //    默认 advisory 下此分支不进入，现有行为零变化。
    const triageMode = await this.resolveResponseTriageEnforcementMode();
    const storedTriage = resolveResponseTriageFromCollectedData(data);
    const triagePending = (data as Record<string, unknown>)[RESPONSE_TRIAGE_PENDING_KEY];

    // 当前验收不可判定时，以当前分诊替换旧的存档分诊；再次确认不能绕过硬门。
    const currentTriage = triageGoalResponse({
      ...understanding,
      clarification: data.clarification,
    });
    const hardBlockTriage = isHardBlockResponseTriage(null, understanding)
      ? currentTriage
      : storedTriage ?? currentTriage;
    if (isHardBlockResponseTriage(hardBlockTriage, understanding)) {
      // #213：拒绝文案随终局落库（user 回合 + ai 拒绝回合同笔原子写入）。此前文案
      // 只进返回值，重载后用户只看到自己那句确认，无从知道为什么没生成路径。
      await this.updateConversationLifecycle(conversationId, 'completed', {
        status: 'completed',
            appendMessage: [
              ...(saveUserTurn ? [{ role: 'user' as const, content: userReply }] : []),
              { role: 'ai' as const, content: buildHardBlockMessage(hardBlockTriage) },
            ],
        mutateCollectedData: (currentData) => {
          currentData[RESPONSE_TRIAGE_KEY] = hardBlockTriage;
          delete currentData[RESPONSE_TRIAGE_PENDING_KEY];
          markGoalTerminal(currentData, 'hard_blocked');
        },
      });
      logger.info('[goal-conversation] 分诊硬阻断：不生成学习路径', { conversationId, mode: hardBlockTriage.mode, confidence: hardBlockTriage.confidence, platformJudgment: (understanding as any)?.platform_judgment ?? (understanding as any)?.platformJudgment ?? null });
      return buildHardBlockResult({ conversationId, understanding, confidence: data.confidence || 0, collected: data.collected || {} }, hardBlockTriage);
    }

    if (triageMode === 'gated'
      && storedTriage
      && storedTriage.mode !== 'learning_path'
      && !triagePending) {
      const pendingTriage: ResponseTriage = {
        ...storedTriage,
        reasons: [...storedTriage.reasons, 'gated：分诊结论待用户确认，暂不自动生成路径'],
      };
      const gatedLine = buildTriageAdvisoryLine(pendingTriage).trim();
      const gatedVisible = `${gatedLine}\n\n若仍希望直接生成学习路径，请再次确认；也可以先补充说明，我们再一起调整方向。`;
      await this.updateConversationLifecycle(conversationId, 'proposing', {
        status: 'active',
        // #213：gated 提示同样落库（旧模式只落 user 回合，重载后提示消失）。
        appendMessage: [
          ...(saveUserTurn ? [{ role: 'user' as const, content: userReply }] : []),
          { role: 'ai' as const, content: gatedVisible },
        ],
        mutateCollectedData: (currentData) => {
          currentData[RESPONSE_TRIAGE_KEY] = storedTriage;
          currentData[RESPONSE_TRIAGE_PENDING_KEY] = pendingTriage;
        },
      });
      logger.info('[goal-conversation] gated 分诊拦截：非学习路径结论待确认，暂不生成路径', {
        conversationId,
        mode: storedTriage.mode,
      });
      return {
        userVisible: gatedVisible,
        internal: {
          core: {
            conversationId,
            stage: 'proposing',
            confidence: data.confidence || 0,
            isCompleted: false,
          },
          ext: {
            goalConversation: {
              understanding,
              nextQuestions: [],
              quickReplies: [],
              collected: data.collected || {},
              responseTriage: pendingTriage,
            },
          },
        },
      };
    }

    const clarification = enforceClarificationConfirmationGate({
      clarification: data.clarification,
      requireContract: data.clarificationContractVersion === 1,
    });
    if (clarification.blocked && clarification.prompt) {
      const prompt = clarification.prompt;
      await this.updateConversationLifecycle(conversationId, 'understanding', {
        status: 'active',
        appendMessage: [
          ...(saveUserTurn ? [{ role: 'user' as const, content: userReply }] : []),
          { role: 'ai', content: prompt },
        ],
        mutateCollectedData: (currentData) => {
          currentData.confirmedProposal = null;
          clearGoalTerminal(currentData);
        },
      });
      return {
        userVisible: prompt,
        internal: {
          core: { conversationId, stage: 'understanding', confidence: data.confidence || 0, isCompleted: false },
          ext: { goalConversation: { understanding, confirmedProposal: null, nextQuestions: [prompt], quickReplies: [] } },
        },
      };
    }

    try {
      const { bound, placeholderPath, runId, seedResult } = await bindGeneratingPath(this.rejudgeDeps(), {
        conversation,
        data,
        appendMessage: saveUserTurn ? { role: 'user', content: userReply } : undefined,
        expectedRevision: conversation.revision,
        // 同意计量落库（拍板 #2，2026-10-08）：flag=按钮通道 / text=自然语言确认（UI 标志 or 模型 confirmIntent）；
        // 计数口径 SELECT json_extract(collectedData,'$.lastConfirmation.channel'), COUNT(*)
        onBound: (currentData) => {
          this.recordConfirmationMetering(
            currentData,
            options?.confirmProposal === true ? 'flag' : 'text',
            false,
            userReply
          );
          // 显式路径终局：与 learningPathId 同笔事务落库，重载后不再靠「有没有路径」猜终局语义。
          markGoalTerminal(currentData, 'path_bound');
          // 自测作答一并落库（刷新后回看方案时仍能显示哪些题已答）
          if (incomingProbeAnswers.length > 0) {
            currentData.understanding = mergeProbeAnswersIntoUnderstanding(
              currentData.understanding,
              currentData.confirmedProposal,
              incomingProbeAnswers,
            );
          }
        }
      });

      if (!bound) {
        // 落败方：bindGeneratingPath 已删除本请求的占位路径（#212），直接复用赢家已绑定的路径
        return this.resolveConcurrentConfirmation(conversationId, data);
      }

      await kickPathGeneration(this.rejudgeDeps(), {
        conversation,
        seedResult,
        pathId: placeholderPath.id,
        runId,
        systemPromptOverrides: options?.systemPromptOverrides
      });
      return {
        userVisible: PATH_GENERATING_USER_VISIBLE,
        internal: {
          core: {
            conversationId,
            stage: 'completed',
            confidence: 0.95,
            isCompleted: true,
            learningPath: { id: placeholderPath.id, status: 'generating' }
          },
          ext: {
            goalConversation: {
              understanding,
              nextQuestions: [],
              quickReplies: [],
              collected: data.collected || {}
            }
          }
        }
      };
    } catch (pathError) {
      logger.error('硬规则触发生成路径失败', pathError);
      throw pathError;
    }
  }

  private async createGeneratingPlaceholderPath(conversation: any, aiResponse: any) {
    const understanding = getGoalExt(aiResponse.internal).understanding || {};
    const realGoal = understanding.real_problem || conversation.description;
    const subject = this.inferSubject(realGoal);
    // description 面向学习者（生成失败时这条占位会长期留在列表/学习台）：
    // real_problem 是第三人称内部分析（实测「…他都拿不准…本人…」），学习者口径取 surface_goal
    // （用户原话），无则退回对话描述（2026-10-12 走查）
    const learnerFacingDescription = typeof understanding.surface_goal === 'string' && understanding.surface_goal.trim()
      ? understanding.surface_goal.trim()
      : conversation.description;
    // 占位标题用中性文案（2026-09-27 用户端走查）：真名由路径生成落地时写入；
    // 生成期间列表/学习台引用的都是这条占位——拼问题原句会出现「……无学习路径学习路径」式怪标题，
    // 且生成失败时占位名会长期留在列表里。状态语义交给 status 字段（列表有「生成中/待重试」筛选），
    // 标题不掺状态词，失败态也不会自相矛盾。
    const title = '个性化学习路径';
    const pathId = `lp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const promptTemplatePayload = this.buildPlaceholderPromptTemplatePayload(conversation, aiResponse, pathId);

    return prisma.learning_paths.create({
      data: {
        id: pathId,
        userId: conversation.userId,
        title,
        name: title,
        description: learnerFacingDescription,
        subject,
        status: 'generating',
        difficulty: 'beginner',
        estimatedHours: 0,
        aiGenerated: true,
        aiPromptTemplate: JSON.stringify(promptTemplatePayload),
        updatedAt: new Date()
      }
    });
  }

  /**

  /**
   * 调用AI生成回复
   */
  private async callAI(
    conversationId: string,
    userInput: string,
    isFirst: boolean,
    userId?: string,
    options?: GoalConversationOptions,
    callOptions?: { excludeTrailingUserInput?: boolean }
  ) {
    const startTime = Date.now();

    try {
      // 获取对话历史
      const conversation = await prisma.goal_conversations.findUnique({
        where: { id: conversationId }
      });

      const data = JSON.parse(conversation.collectedData);
      // 显式挂载资料（资料跟路径生成走）：列非 null（含 []）=显式口径，summaries 只取挂载项；
      // null=存量/VL 语义，继续按资料库自动排序选取。
      const explicitMaterialIds = parseConversationMaterialIds(conversation.materialIds);
      const rawHistory = data.messages || [];
      // 落库/调用解耦（#160）：本轮用户消息在 callAI 之前已落库，若原样当历史喂入，
      // 同一句输入会既走 input 又出现在历史最后一条（重复喂给模型）。调用方声明后剔除。
      const history = callOptions?.excludeTrailingUserInput
        ? stripTrailingUserInput(rawHistory, userInput)
        : rawHistory;
      const previousState = buildPreviousState(data, conversation.stage);
      const previousUnderstanding = previousState.understanding || data.understanding || {};

      // 契约 contextMode：'full'（全量 + state-first）/ 'recent'（仅最近 RECENT_CONTEXT_LIMIT 条）。
      // 旧实现忽略该字段、恒用全量，契约被静默忽略（审计 §1.3）；结构化状态仍完整传入，不受截断影响。
      const contextMode: 'recent' | 'full' = options?.contextMode === 'recent' ? 'recent' : 'full';
      const selectedHistory = selectGoalHistory(history, contextMode, RECENT_CONTEXT_LIMIT);

      // L2 声明化装配（只读对账）：状态池形状由 sandbox-resolver 的 goal provider 声明，
      // 本链只提供原始 context（previousState + 可见历史）。缺键打 warn，不阻断。
      try {
        const { checkAgentSandboxRefsFromContext } = await import('../sandbox-resolver.service');
        const historyItems = selectedHistory.map((msg: any) => ({
          role: msg.role === 'user' ? 'user' : 'assistant',
          content: String(msg.content || ''),
        }));
        await checkAgentSandboxRefsFromContext(
          'goal-conversation',
          'goal',
          { previousState, history: historyItems },
          { warnContext: { conversationId } }
        );
      } catch {
        // 对账失败不影响主流程
      }

      // 调用专用 GoalConversationAgent
      const materialSelectionQuery = [
        (previousUnderstanding as { surface_goal?: string }).surface_goal,
        (previousUnderstanding as { real_problem?: string }).real_problem,
        userInput,
      ]
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        .join(' ');
      const aiResponse = await executeSkill(goalConversationAgentDefinition, {
        input: userInput,
        userId: userId || 'anonymous',
        conversationHistory: selectedHistory.map((msg: any) => ({
          role: msg.role === 'user' ? 'user' : 'assistant',
          content: msg.content
        })),
        previousUnderstanding,
        previousStage: previousState.stage || data.stage || conversation.stage,
        previousState,
        maxFormatRetries: this.MAX_FORMAT_RETRIES,
        confirmProposal: options?.confirmProposal === true,
        systemPromptOverride: options?.systemPromptOverrides?.goalAgent,
        // 已上传资料清单（元信息 + 理解摘要）：让 goal-agent 知道用户提供了什么、资料讲什么，
        // 避免答出「没有收到文件」这类与事实不符的话；无上传=空数组=payload 无该键。
        // 显式挂载（列非 null，含 []）时只取挂载项，不做资料库排序。
        uploadedMaterials: await collectGoalUploadedMaterialSummaries(userId, materialSelectionQuery, {
          conversationId,
          surfaceGoal: (previousUnderstanding as { surface_goal?: string }).surface_goal,
          ...(explicitMaterialIds !== null ? { materialIds: explicitMaterialIds } : {})
        })
      }, {
        // 会话标识进 envelope（与教学链 A6 同模式）：此前只有 SSE 流式路由在 ALS 注入
        // conversationId，非流式路径（API 直连/驱动）恒 null → prompt_call_logs 缺值、
        // 缓存亲和退化为 agentId。接口层统一双写后两条路径口径一致（父上下文已有时优先）。
        contextEnvelope: {
          schemaVersion: 'context-envelope/v1',
          principal: { userId: userId || 'anonymous' },
          session: { sessionId: conversationId, conversationId },
        },
      });

        logger.debug('AI响应', {
        contextMode,
        historyCount: selectedHistory.length,
        stage: resolveStageFromResponse(aiResponse),
        confidence: resolveConfidenceFromResponse(aiResponse),
        responseLength: aiResponse.userVisible.length,
        promptVersion: aiResponse?.debug?.promptVersion || 'agent-managed',
        attemptCount: aiResponse?.debug?.attemptCount || 0,
        actualRetryCount: aiResponse?.debug?.actualRetryCount || 0,
        formatFailureCount: aiResponse?.debug?.formatFailureCount || 0,
        structuredOutputValid: getStructuredOutputValid(aiResponse)
      });

      return aiResponse;

    } catch (error: any) {
      if (error?.message === 'STRUCTURED_OUTPUT_INVALID' || error?.code === 'STRUCTURED_OUTPUT_INVALID') {
        throw error;
      }
      logger.error('AI调用失败:', error);
      throw error;
    }
  }

  /**
   * 保存消息到历史
   */

  private async saveMessage(conversationId: string, role: string, content: string, meta?: Record<string, number> | null, extra?: { quickReplies?: unknown; idempotentUserTurn?: boolean }) {
    // 乐观锁：messages/collectedData 是整包 JSON 读改写，同一会话的并发提交
    // （双击/重试）会互相覆盖丢消息。以 revision 条件更新，冲突时重读重放。
    for (let attempt = 0; attempt < 3; attempt++) {
      const conversation = await prisma.goal_conversations.findUnique({
        where: { id: conversationId }
      });
      if (!conversation) {
        throw new Error(`目标会话不存在: ${conversationId}`);
      }

      const data = JSON.parse(conversation.collectedData);
      data.messages = data.messages || [];
      const sanitizedContent = sanitizeVisibleContent(content);
      const lengthBeforeIdempotency = data.messages.length;
      let shouldAppend = true;
      if (extra?.idempotentUserTurn && role === 'user') {
        shouldAppend = resolveUserTurnAppend(data, sanitizedContent);
      }
      if (!shouldAppend) {
        // 本回合用户消息此前已落库（重试）：无需追加；仅当同时丢弃了上一回合未交付的
        // AI 回复、确实改动了 messages 时才需要写回。
        if (data.messages.length === lengthBeforeIdempotency) return;
      } else {
        // P2-14：快捷补充随消息持久化（渲染时随历史消息一起回来，刷新不再只剩输入框）
        const quickReplies = normalizeQuickReplies(extra?.quickReplies);
        data.messages.push({
          role,
          content: sanitizedContent,
          time: new Date().toISOString(),
          ...(meta && Object.keys(meta).length > 0 ? { meta } : {}),
          ...(quickReplies.length ? { quickReplies } : {})
        });
      }

      // S1 数据质量修复：messages 列与 collectedData.messages 双写（追加后整列同步为完整对话数组）。
      // 消费方（admin 详情兜底解析）按 {role, content, time} 数组读取该列，与 collectedData 语义一致。
      const updated = await prisma.goal_conversations.updateMany({
        where: { id: conversationId, revision: conversation.revision },
        data: {
          collectedData: JSON.stringify(data),
          messages: JSON.stringify(data.messages),
          revision: { increment: 1 }
        }
      });
      if (updated.count === 1) return;
    }
    throw new Error('目标会话并发写入冲突（连续 3 次 revision 失配），请重试');
  }

  /**
   * 更新收集的数据 - 问题穿透模式（新格式）
   */
  private async updateCollectedData(conversationId: string, aiResponse: {
    userVisible: string;
    internal: any;
    runtimeEnvelope?: any;
  }): Promise<any> {
    // 乐观锁：与 saveMessage 同理，防止并发回合互相覆盖 collectedData
    for (let attempt = 0; attempt < 3; attempt++) {
    const conversation = await prisma.goal_conversations.findUnique({
      where: { id: conversationId }
    });
    if (!conversation) {
      throw new Error(`目标会话不存在: ${conversationId}`);
    }

    const data = JSON.parse(conversation.collectedData);

    const core = getCore(aiResponse.internal);
    const goalExt = getGoalExt(aiResponse.internal);
    let stage = resolveStageFromResponse(aiResponse);
    const confidence = resolveConfidenceFromResponse(aiResponse);

    // 合并已收集的信息（从 ext.goalConversation.collected）
    data.collected = { ...data.collected, ...goalExt.collected };
    data.confidence = confidence;

    // 保存 understanding 供前端展示
    data.understanding = goalExt.understanding || data.understanding || {};

    // 响应分诊（纯函数，advisory 默认）：整包读改写只新增顶层键，不破坏既有键。
    // 落 collectedData.responseTriage 供后续确认提议读取/遥测统计「分诊命中率」。
    // 注意：分诊结论**只落库/遥测**，不写进面向用户的 reply——提示词明令 hidden 信号不得向用户
    // 宣布（primary_block_type / support_need 等），平台侧替它宣布会与之反向冲突。
    // 需要用户显式知情时走 gated 模式（那是产品化的确认闸门，不是静默附加）。
    const responseTriage = triageGoalResponse({
      ...data.understanding,
      clarification: (data as Record<string, unknown>).clarification,
    });
    data[RESPONSE_TRIAGE_KEY] = responseTriage;

    // 保存 stage（优先 envelope.phase）
    data.stage = stage;

    // 统一运行契约：落盘最近一次 envelope 快照（state-refresh nextState）
    if (aiResponse.runtimeEnvelope) {
      data.runtimeEnvelope = aiResponse.runtimeEnvelope;
      const nextState = aiResponse.runtimeEnvelope?.contextUpdate?.nextState;
      if (nextState && typeof nextState === 'object') {
        data.runtimeNextState = nextState;
      }
    }

    // 保存待问问题
    if (goalExt.nextQuestions) {
      data.questions_to_ask = goalExt.nextQuestions;
    }

    if (goalExt.confirmedProposal !== undefined) {
      data.confirmedProposal = goalExt.confirmedProposal;
    }

    // 澄清契约（2026-11-20 Phase 2）：随 collectedData 持久化，Path 生成时直接读取；
    // nextAction 只作诊断留痕（enforce 模式下会被改写为 ask）。
    if (goalExt.clarification !== undefined) {
      data.clarification = goalExt.clarification;
    }
    if (goalExt.nextAction !== undefined) {
      data.nextAction = goalExt.nextAction;
    }

    // 状态机自洽（2026-11-17）：已有可确认方案、且用户至少说过 2 轮时，stage 不能再停在
    // understanding——否则顶部步骤条写「澄清问题」、底部已弹出确认条，用户不知道是该继续答
    // 还是点确认。首轮 proposal 是允许的（exploratory 首轮可直接给起步提案），不走此补丁。
    const userMessageCount = Array.isArray(data.messages)
      ? data.messages.filter((m: any) => m?.role === 'user').length
      : 0;
    if (stage === 'understanding' && data.confirmedProposal && userMessageCount >= 2) {
      stage = 'proposing';
      data.stage = stage;
    }

    if (goalExt.structuredData !== undefined) {
      data.structuredData = goalExt.structuredData;
    }

    if (goalExt.confidenceScores !== undefined) {
      data.confidenceScores = goalExt.confidenceScores;
    }

    // 动机信号/动机帧跨轮累积（hidden，仅供对话节奏参考）：模型输出经 parse 提取到 goalExt
    if (goalExt.motivationSignal !== undefined) {
      data.motivationSignal = goalExt.motivationSignal;
    }
    if (goalExt.miFrames !== undefined) {
      data.miFrames = goalExt.miFrames;
    }

    if (core.learningPath !== undefined) {
      data.learningPath = core.learningPath || null;
    }

    // 回合提交（#160）：清除回合级幂等标记——本回合成功收尾后，同一句话再发按新回合处理。
    // 提交失败（下方 3 次 revision 冲突后抛出）时标记保留，重试才能被识别为同一回合。
    delete data.pendingUserTurn;

    try {
      await withTransaction(async (tx) => {
        const updated = await tx.goal_conversations.updateMany({
          where: { id: conversationId, revision: conversation.revision },
          data: {
            collectedData: JSON.stringify(data),
            stage,
            revision: { increment: 1 }
          }
        });
        if (updated.count !== 1) {
          // 触发事务回滚（含未发出的领域事件），外层重读重放
          throw new Error('GOAL_REVISION_CONFLICT');
        }
        await enqueueDomainEvent(tx, createDomainEvent({
          type: 'goal:understanding:updated',
          aggregateType: 'goal',
          aggregateId: conversationId,
          userId: conversation.userId,
          source: 'goal-conversation-service',
          data: {
            conversationId,
            stage,
            confidence,
            understanding: data.understanding,
            confirmedProposal: data.confirmedProposal || null,
            structuredData: data.structuredData || null,
            responseTriage
          }
        }));
      }, { label: 'goal-conversation.persistUnderstanding' });
      // 返回写入后的持久化快照，供本轮响应回填模型未复述的字段（#159）
      return data;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('GOAL_REVISION_CONFLICT') || attempt === 2) {
        throw error;
      }
      // revision 冲突：重读最新状态重放
    }
    }
  }

  private async buildGoalPathRequest(
    conversation: any,
    aiResponse: any,
    existingPathId?: string,
    systemPromptOverrides?: GoalConversationOptions['systemPromptOverrides']
  ): Promise<GoalPathRequest> {
    const data = JSON.parse(conversation.collectedData);
    const goalExt = getGoalExt(aiResponse.internal);
    const understanding = goalExt.understanding || data.understanding || {};
    const confirmedProposal = goalExt.confirmedProposal ?? data.confirmedProposal ?? null;
    // 响应分诊（纯函数）：透传进 GoalPathRequest.responseTriage（仅类型/透传，不改 path 生成逻辑）。
    const responseTriage = resolveResponseTriageFromCollectedData(data)
      || triageGoalResponse({
        ...understanding,
        clarification: goalExt.clarification ?? (data as Record<string, unknown>).clarification,
      });
    // 路径体量分诊（2026-10-29）：把 understanding 的阻塞类型 × 复现性翻译成 Path 层
    // 真正消费的 `{ transferable, recurrence }`。此前只算 responseTriage（mode 轴），
    // triage 永不为空但 hints 永远收不到 ⇒「低可迁移 × 一次性」钳制在生产链路空转。
    const triageHint: TriageHint | null = deriveTriageHint(
      goalExt.understanding || data.understanding || null,
    );
    const conversationHistory = Array.isArray(data.messages)
      ? data.messages
          .map((message: any) => ({
            role: message?.role === 'user' ? 'user' : 'assistant',
            content: typeof message?.content === 'string' ? message.content : ''
          }))
          .filter((message: { role: string; content: string }) => message.content)
      : [];

    // 配置式值流转（P1 试点）：按 routings 表 goal 阶段（goal-agent 及其下辖 skill）交付行
    // + pathInRawOutput 从 skill 输出抽取 goal→path 字段，与 visibleSummary 并行产出
    // （golden 验证/后续装配切换）
    //
    // 交接源必须是「累计 understanding ⊕ 本轮输出」（2026-11-13 20 用户实证）：
    // 旧实现只传 aiResponse，抽的是**最后一轮**模型输出。goal 模型在确认轮经常不再复述
    // needsMaterial（u04 的年报需求、u01 的合同需求都只在前几轮出现），于是
    // `understanding.needsMaterial` 被判 `missing-or-unmapped`，path 收不到声明 →
    // 联网采集整链静默失效（u01 68 条课堂消息零法条出处、u04 公开年报需求零采集）。
    // 累计 understanding 才是 goal 会话的事实沉淀；本轮输出覆盖同名字段即可。
    const handoffSource = {
      ...(aiResponse as any),
      understanding: {
        ...((data as any)?.understanding || {}),
        ...(goalExt.understanding || {}),
      },
      confirmedProposal: goalExt.confirmedProposal ?? (data as any)?.confirmedProposal ?? null,
      collected: (data as any)?.collected || {},
    };
    const goalHandoffFields = await assembleGoalHandoff(handoffSource).catch((err) => {
      logger.warn('[goal-conversation] assembleGoalHandoff failed, falling back to visibleSummary', {
        conversationId: conversation.id,
        error: (err as Error).message,
      });
      return null;
    });
    if (goalHandoffFields && goalHandoffFields.skipped.length > 0) {
      logger.warn('[goal-conversation] goal→path handoff fields skipped (config-driven extraction)', {
        conversationId: conversation.id,
        skipped: goalHandoffFields.skipped,
      });
    }

    // 显式挂载资料（资料跟路径生成走）：随 GoalPathRequest 透传给 path.coordinator；
    // null（列缺失）=存量/VL 自动扫库语义，不进载荷。
    const explicitMaterialIds = parseConversationMaterialIds(conversation.materialIds);
    return {
      userId: conversation.userId,
      sourceConversationId: conversation.id,
      existingPathId: existingPathId || conversation.learningPathId || undefined,
      source: 'goal',
      mode: 'generate',
      rawGoal: conversation.description,
      ...(explicitMaterialIds !== null ? { materialIds: explicitMaterialIds } : {}),
      visibleSummary: buildGoalPathVisibleSummary({
        understanding,
        confirmedProposal,
        collected: data.collected || {},
      }),
      ...(goalHandoffFields ? { goalHandoffFields: goalHandoffFields.fields } : {}),
      // goal skill 产出的结构化画像透传（learner.identity/learning_context 等），供 path-planning scenario 判定
      structuredData: (data as any)?.structuredData || null,
      conversationHistory,
      finalUserVisible: aiResponse.userVisible || null,
      // 虚拟学习者负荷画像（会话创建时写入 collectedData）；真实用户缺失 → null，
      // path.coordinator 的体量推导与今天完全一致。
      learnerLoadProfile: resolveLearnerLoadProfileFromCollectedData(data),
      // 前置探测题作答结果（goal skill 产出）：path-planning 的规则与代码都消费它
      // （防自评虚高），此前从未进过载荷 ⇒ 只有旁路路由生效，主流程拿不到。
      prerequisiteCheckResults: resolvePrerequisiteCheckResultsFromUnderstanding(understanding),
      // 响应分诊结论（advisory 默认；path 侧仅类型透传，不改变生成逻辑）
      responseTriage,
      // 澄清契约（2026-11-20 Phase 2）：Goal 的第一性产物，Path 直接读它而不是身份标签。
      clarification: goalExt.clarification ?? (data as any)?.clarification ?? null,
      // 体量分诊（transferable × recurrence）：path.coordinator 写进 normalizedInput.triage，
      // 由 derivePlanningHints 消费；缺失时下游行为与今天完全一致。
      triageHint,
      systemPromptOverrides: systemPromptOverrides?.pathAgent
        ? { pathAgent: systemPromptOverrides.pathAgent }
        : undefined,
    };
  }

  private async buildPlaceholderPromptTemplatePayload(conversation: any, aiResponse: any, existingPathId: string) {
    const goalPathRequest = await this.buildGoalPathRequest(conversation, aiResponse, existingPathId);

    return {
      source: 'goal',
      mode: 'generate',
      goalFinalPayload: goalPathRequest,
      normalizedInput: null,
      sceneFraming: null,
      suggestedMilestones: [],
      cognitiveDesign: null,
      adjustmentPolicy: null,
      adjustmentEvidence: null,
      generationStatus: {
        sourceConversationId: goalPathRequest.sourceConversationId || null,
        phase: 'core',
        status: 'started',
        message: 'Goal 占位路径已创建，等待 Path 主生成写入正式结果。'
      }
    };
  }

  /**
   * 生成学习路径 - 基于真问题（新格式：从 internal 读取数据）
   */
  private async generateLearningPath(
    conversation: any,
    aiResponse: any,
    systemPromptOverrides?: GoalConversationOptions['systemPromptOverrides']
  ) {
    try {
      const request = await this.buildGoalPathRequest(
        conversation,
        aiResponse,
        conversation.learningPathId || undefined,
        systemPromptOverrides
      );
      if (request.existingPathId) {
        const path = await prisma.learning_paths.findUnique({
          where: { id: request.existingPathId },
          select: { activeGenerationRunId: true }
        });
        if (!path) {
          // Goal 上的 learningPathId 可能因 Path 被重建/删除而过期；降级为新建路径，
          // 由调用方把新 pathId 写回 goal_conversations，恢复 Goal ↔ Path 1:1 指针。
          logger.warn('会话绑定的学习路径已不存在，改为生成新路径', {
            conversationId: conversation.id,
            stalePathId: request.existingPathId
          });
          request.existingPathId = undefined;
        } else {
          request.generationRunId = await learningService.claimPathCoreGeneration(
            request.existingPathId,
            path.activeGenerationRunId
          );
        }
      }
      const learningPath = await pathOrchestrator.generateFromGoal(request);

      const goalExt = getGoalExt(aiResponse.internal);
      const understanding = goalExt.understanding || {};
      const structuredData = goalExt.structuredData || null;

      logger.info('学习路径生成成功', {
        pathId: learningPath?.id,
        realProblem: understanding.real_problem,
        hasStructuredData: !!structuredData,
        learnerIdentity: structuredData?.learner?.identity
      });

      // 直接返回学习路径对象（不要包装，因为 continueConversation 已经会包装）
      return learningPath;

    } catch (error) {
      logger.error('生成学习路径失败:', error);
      throw error;
    }
  }

  /**
    * 推断学科
    */
   private inferSubject(goal: string): string {
    if (!goal) return '综合';
    
    const keywords = {
      '编程': ['python', 'java', 'javascript', 'vue', 'react', '编程', '代码', '开发', '自动化'],
      '英语': ['英语', 'english', '四级', '六级', '雅思', '托福', '口语', '日常交流'],
      '心理学': ['心理', '咨询', '阿德勒', '荣格', '弗洛伊德'],
      '数学': ['数学', '代数', '几何', '微积分', '函数', '方程'],
      '经济学': ['经济', '通胀', '利率', '财经', '金融', 'gdp', 'cpi', '货币'],
      '设计': ['设计', 'ui', 'ux', '平面', '产品']
    };

    const lowerGoal = goal.toLowerCase();
    for (const [subject, words] of Object.entries(keywords)) {
      if (words.some(w => lowerGoal.includes(w))) {
        return subject;
      }
    }
    return '综合';
  }

  /**
   * 重新生成学习路径（基于已完成的对话）
   */
  /**
   * 同步重新生成并落库一版路径（完成态）。
   *
   * ⚠️ 入口语义（审计 §1.1）：本方法是**虚拟学习者 path-review→replan** 的入口——
   * `simulation.coordinator` 调完后立刻读 `internal.core.learningPath.id`，因此必须同步生成。
   * 真实用户「再补充点信息」**不得**走这里（那会绕过显式确认）；用户侧走
   * `continueConversation`（`step()`）：只更新方案、停在 proposing，等 confirmProposal 才生成。
   */
  async regeneratePath(
    conversationId: string,
    userId: string,
    adjustments?: string,
    systemPromptOverrides?: GoalConversationOptions['systemPromptOverrides']
  ) {
    try {
      logger.info('重新生成学习路径', { conversationId, userId, adjustments });

      const conversation = await prisma.goal_conversations.findFirst({
        where: { id: conversationId, userId }
      });

      if (!conversation) {
        throw new Error('对话会话不存在');
      }

      const data = JSON.parse(conversation.collectedData || '{}');
      const understanding = data.understanding || {};
      const collected = data.collected || {};

      // 如果有调整建议，更新 understanding
      if (adjustments) {
        understanding.adjustments = adjustments;
        understanding.adjusted_at = new Date().toISOString();
      }

      // 重置状态为 proposing，准备重新生成
      await this.updateConversationLifecycle(conversationId, 'proposing', {
        status: 'active',
        completedAt: null,
        mutateCollectedData: (currentData) => {
          currentData.understanding = understanding;
        }
      });

      const updatedConversation = {
        ...conversation,
        stage: 'proposing',
        status: 'active',
        collectedData: JSON.stringify({
          ...data,
          stage: 'proposing',
          understanding
        })
      };

      // 重新生成学习路径
      const learningPath = await this.generateLearningPath(updatedConversation, {
        userVisible: '正在重新生成学习路径...',
        internal: {
          core: {
            stage: 'ready',
            confidence: data.confidence || 0.8,
            isCompleted: true
          },
          ext: {
            goalConversation: buildGoalConversationExt({ understanding, collected, clarification: data.clarification })
          }
        }
      }, systemPromptOverrides);

      // 更新状态为完成
      await this.updateConversationLifecycle(conversationId, 'completed', {
        status: 'completed',
        completedAt: new Date(),
        learningPathId: learningPath?.id,
        learningPath: learningPath?.id
          ? { id: learningPath.id, status: learningPath.status }
          : null,
        mutateCollectedData: learningPath?.id
          ? (currentData) => markGoalTerminal(currentData, 'path_bound')
          : undefined,
      });

      logger.info('学习路径重新生成成功', {
        conversationId,
        newPathId: learningPath?.id
      });

      return {
        userVisible: adjustments
          ? `已根据您的反馈重新生成学习路径！${adjustments}`
          : '已为您重新生成学习路径！',
        internal: {
          core: {
            conversationId,
            stage: 'completed',
            confidence: 0.9,
            isCompleted: true,
            learningPath,
            terminalKind: 'path_bound' as const
          },
          ext: {
            goalConversation: buildGoalConversationExt({ understanding, collected, clarification: data.clarification })
          }
        }
      };
    } catch (error) {
      logger.error('重新生成学习路径失败:', error);
      throw error;
    }
  }

  /**
   * 删除/重置对话（允许用户重新开始）
   */
  async deleteConversation(conversationId: string, userId: string) {
    try {
      const conversation = await prisma.goal_conversations.findFirst({
        where: { id: conversationId, userId }
      });

      if (!conversation) {
        throw new Error('对话会话不存在');
      }

      // 删除对话记录
      await prisma.goal_conversations.delete({
        where: { id: conversationId }
      });
      clearGoalMaterialRankCache(conversationId); // #176-4：会话已删除，排序缓存一并清掉

      logger.info('对话已删除', { conversationId, userId });

      return { success: true };
    } catch (error) {
      logger.error('删除对话失败:', error);
      throw error;
    }
  }

  /**
   * 获取对话会话详情
   */
  async getConversation(conversationId: string, userId: string) {
    const conversation = await prisma.goal_conversations.findFirst({
      where: { id: conversationId, userId }
    });

    if (!conversation) {
      throw new Error('对话会话不存在');
    }

    const data = JSON.parse(conversation.collectedData);

    // 已绑路径的会话不信 collectedData 里冻结的 learningPath（#211）：确认时只写入一次
    // status:'generating'，异步生成完成回调不回写，冻结值会永久停在「生成中」，与 /reply 及
    // GET /api/learning/paths/:id 自相矛盾。这里改用权威行鲜查（与 buildCompletedConversationResult
    // 同源）；#228：status 在 stage design 窗口恒为 active，故连同活动 run 推导的 lifecycle 一起投影。
    let learningPath = data.learningPath || (conversation.learningPathId ? { id: conversation.learningPathId } : null);
    let learningPathForVisible: { id: string; name?: string | null; status?: string | null; lifecycle?: string | null } | null = null;
    if (conversation.learningPathId) {
      const projection = await getPathCompletionProjection(conversation.learningPathId);
      learningPath = projection ? { id: projection.id, status: projection.status } : null;
      // lifecycle 只喂给文案函数，不落进响应的 learningPath（保持既有 payload 形状）
      learningPathForVisible = projection ? { ...projection } : null;
    }

    // #213/#221：GET 快照的 userVisible 按状态取值——硬阻断重建拒绝文案，已有路径给
    // 「学习路径已生成：<名字>」，进行中给最后一条 AI 回复；不再用 HTTP 占位串兜底。
    const userVisible = resolveConversationUserVisible({
      conversationId: conversation.id, status: conversation.status,
      collectedData: conversation.collectedData, learningPathId: conversation.learningPathId,
      learningPath: learningPathForVisible,
      messages: data.messages,
    });

    return {
      id: conversation.id,
      description: conversation.description,
      stage: conversation.stage,
      status: conversation.status,
      userVisible,
      messages: data.messages || [],
      collected: data.collected || {},
      understanding: data.understanding || {},
      nextQuestions: data.questions_to_ask || [],
      confirmedProposal: data.confirmedProposal || null,
      structuredData: data.structuredData || null,
      confidenceScores: data.confidenceScores || null,
      // #251③：分诊结论（与 hardBlocked 同一判据的数据源）。GET 恢复信封要透出它，
      // 此前服务层只把 responseTriage 写进 collectedData、返回值里没有该键，
      // 路由层白名单重建也就无从携带。
      responseTriage: resolveResponseTriageFromCollectedData(data),
      // 合并取舍：保留本分支的 learningPath（已被 getPathCompletionProjection 增强过 status，
      // develop 侧那行是未经投影的原始表达式，取它会丢掉 #228/#221 的状态投影），
      // 同时接入 develop 新增的硬阻断终局标记。
      learningPath,
      // 硬阻断终局标记（2026-11-05 UX 审计 P0）：与 buildCompletedConversationResult 同判据
      // （completed + 无路径 + 分诊硬阻断）。GET 恢复信封缺此标记时，前端重进已完成会话
      // 会把「completed 且 learningPath:null」当普通完成，重弹「路径已创建」假成功弹层。
      hardBlocked:
        conversation.status === 'completed'
        && !conversation.learningPathId
        && isHardBlockResponseTriage(resolveResponseTriageFromCollectedData(data), data.understanding || {}),
      // 终局的显式、持久化原因（path_bound / hard_blocked / answer_only / no_path）。
      // 前端恢复页据此区分「路径已创建」「硬阻断」「无路径可继续补充」三种完全不同的 UI，
      // 不再用「completed + 无路径」猜。
      terminalKind: resolveGoalTerminalKind(data, {
        learningPathId: conversation.learningPathId,
        status: conversation.status,
      }),
      confidence: data.confidence || 0,
      createdAt: conversation.createdAt,
      completedAt: conversation.completedAt
    };
  }

  /**
   * 快速生成学习路径（跳过对话，用于测试）- 新格式返回
   */
  async quickGeneratePath(userId: string, params: {
    goal: string;
    level: string;
    timePerDay: string;
    learningStyle: string;
  }) {
    logger.info('快速生成学习路径', { userId, params });

    // 构建模拟的 understanding 数据
    const understanding = {
      surface_goal: params.goal,
      real_problem: params.goal,
      motivation: '快速测试',
      urgency: '中',
      background: {
        current_level: params.level,
        available_time: params.timePerDay,
        constraints: [],
        strengths: []
      },
      learning_style: {
        preferred_format: params.learningStyle === 'project-based' ? '动手' : '混合',
        theory_vs_practice: params.learningStyle === 'project-based' ? '实践优先' : '理论与实践结合'
      }
    };

    // 创建一个模拟的 conversation 对象
    const mockConversation = {
      id: 'quick-test',
      userId,
      description: params.goal,
      collectedData: JSON.stringify({
        messages: [],
        collected: understanding,
        understanding
      })
    };

    // 直接调用生成学习路径（使用新格式）
    const pathResult = await this.generateLearningPath(mockConversation as any, {
      userVisible: '快速生成学习路径完成！',
      internal: {
        core: {
          stage: 'ready',
          confidence: 0.9,
          isCompleted: true
        },
        ext: {
          goalConversation: {
            understanding,
            nextQuestions: [],
            collected: understanding
          }
        }
      }
    });

    logger.info('快速生成学习路径成功', {
      pathId: pathResult?.id
    });

    // 新格式返回
    return {
      userVisible: `已为您快速生成学习路径「${pathResult?.name || '未命名'}」！`,
      internal: {
        core: {
          stage: 'completed',
          confidence: 0.9,
          isCompleted: true,
          learningPath: pathResult
        },
        ext: {
          goalConversation: {
            understanding,
            nextQuestions: [],
            collected: understanding
          }
        }
      }
    };
  }

}

export default new GoalConversationService();

/**
 * 从对话生成学习路径（供路由使用）- 新格式适配
 */
export async function generateLearningPathFromConversation(conversationId: string) {
  const conversation = await prisma.goal_conversations.findUnique({
    where: { id: conversationId },
    include: { users: true }
  });

  if (!conversation) {
    throw new Error('对话不存在');
  }

  const service = new GoalConversationService();
  const data = JSON.parse(conversation.collectedData);
  const collected = data.collected || {};
  const understanding = data.understanding || collected;

  // 使用真问题生成学习路径
  const realGoal = understanding.real_problem || collected.real_problem || conversation.description;
  const surfaceGoal = understanding.surface_goal || collected.surface_goal || '';

  // 构造新格式参数
  const learningPath = await service['generateLearningPath'](conversation, {
    userVisible: '',  // 此场景无对话文本
    internal: {
      core: {
        stage: 'ready',
        confidence: data.confidence || 0.9,
        isCompleted: true
      },
      ext: {
        goalConversation: {
          understanding: {
            ...understanding,
            real_problem: realGoal,
            surface_goal: surfaceGoal
          },
          nextQuestions: [],
          collected
        }
      }
    }
  });

  /* 2026-11-01 实测修复：这里原来只生成、不回写，于是管理端「生成学习路径」之后
     对话仍停在「未生成路径」，新路径也没有任何对话指向它——学习路径列表点详情只能
     落在「该路径没有关联的目标对话」空态（孤儿路径）。
     `regeneratePath` 一直有这段回写，本入口是唯一遗漏的调用点。 */
  if (learningPath?.id) {
    await applyConversationLifecycle(
      prisma as unknown as ConversationLifecycleDb,
      conversationId,
      {
        stage: 'completed',
        status: 'completed',
        completedAt: new Date(),
        learningPathId: learningPath.id,
        learningPath: { id: learningPath.id, status: learningPath.status },
        mutateCollectedData: (currentData) => markGoalTerminal(currentData, 'path_bound'),
      }
    );
  }

  return learningPath;
}
