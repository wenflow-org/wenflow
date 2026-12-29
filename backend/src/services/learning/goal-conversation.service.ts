import {
  reopenCompletedWithoutPathImpl,
  advanceConfirmedProposalImpl,
  createGeneratingPlaceholderPathImpl,
  callAIImpl,
  saveMessageImpl,
  updateCollectedDataImpl,
  buildGoalPathRequestImpl,
  buildPlaceholderPromptTemplatePayloadImpl,
  generateLearningPathImpl,
  inferSubjectImpl,
} from './goal-conversation.internals';
import {
  regeneratePathImpl,
  deleteConversationImpl,
  getConversationImpl,
  quickGeneratePathImpl,
} from './goal-conversation.queries';
// 对话式学习目标收集服务 - 问题穿透模式 V2
// 核心理念：穿透表象，找到真问题，渐进式收集信息
import {
  GOAL_MATERIAL_ATTACH_LIMIT,
  GOAL_TOPIC_MATERIAL_ATTACH_LIMIT,
  sanitizeMaterialIdsInput,
  mergeLearnerMaterialIds,
  parseConversationMaterialIds,
  sanitizeVisibleContent,
  hasAiReplyInCollectedData,
  getGoalExt,
  getStructuredOutputValid,
  resolveStageFromResponse,
  resolveConfidenceFromResponse,
  withConversationId,
  toServiceResult,
  writeProposalTriageSnapshot,
} from './goal-conversation.helpers';
export { GOAL_MATERIAL_ATTACH_LIMIT, GOAL_TOPIC_MATERIAL_ATTACH_LIMIT, sanitizeMaterialIdsInput, parseConversationMaterialIds, writeProposalTriageSnapshot };
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { clearGoalMaterialRankCache } from './goal-material-summaries.service';
import { type LearnerLoadProfile } from './path-planning-hints';
import { resolveEntryTopicPack, resolveTopicPackMaterialIds, resolveTopicPackForValidation } from './goal-conversation.topic-bridge';
import {
  normalizeLearnerLoadProfile,
} from './learner-load-profile';
import { hasConfirmableProposal } from './goal-proposal-guard';
import { applyConversationLifecycle, type ConversationLifecycleDb } from './goal-conversation.lifecycle';
// stage 权威源收口（172-1）：读只认持久化值，降级时三处副本同步（见模块头）
import { syncDegradedGoalStage } from './goal-conversation.stage-authority';
import systemPrisma from '../../config/system-database';
import {
  DEFAULT_RESPONSE_TRIAGE_ENFORCEMENT,
  RESPONSE_TRIAGE_KEY,
  RESPONSE_TRIAGE_SETTING_KEY,
  normalizeResponseTriageEnforcementMode,
  resolveResponseTriageFromCollectedData,
  type ResponseTriageEnforcementMode,
} from './response-triage';
import {
  buildCompletedConversationResult,
  isReopenableGoalTerminal,
  markGoalTerminal,
  PATH_COMPLETED_USER_VISIBLE,
  PATH_GENERATING_USER_VISIBLE,
  resolveGoalTerminalKind,
  resolvePathCompletionUserVisible,
} from './goal-conversation.exit';
import { getPathCompletionProjection } from './goal-conversation.path-projection';
import { buildGoalConversationExt } from './goal-conversation.ext';
import {
  adjudicateGoalTriageByDecisionModel,
  applyDecisionTriageOverlay,
  enforceClarificationGate,
} from './goal-clarification-gate';
import { rejudgeHardBlockedCompletion, type GoalConversationRejudgeDeps } from './goal-conversation-rejudge';

/** D2-01：并发确认落败且赢家未绑定路径时的可重试提示（绝不说路径已创建/正在生成）。 */
const PATH_CONFIRM_RETRY_USER_VISIBLE = '刚才的对话有了新进展，学习路径还没有创建。请再确认一次，我会立即为你生成路径。';

interface GoalConversationOptions {
  contextMode?: 'recent' | 'full';
  confirmProposal?: boolean;
  /** 回合幂等键（前端 Idempotency-Key）：写入 pendingUserTurn，供刷新后「继续回复」复用与幂等重放 */
  idempotencyKey?: string;
  /** 该幂等键对应的原始动作（start / reply / regenerate）：刷新后按原动作重放才能命中同一幂等缓存 */
  idempotencyAction?: 'reply' | 'regenerate';
  /** start 落完用户消息后立刻回调会话 id（SSE 路由据此先推 conversation 事件让前端早写 URL） */
  onConversation?: (conversationId: string) => void;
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
   * 显式挂载的资料 id 列表（资料跟路径生成走）：进入即整包覆盖会话挂载列表。
   * undefined=调用方未声明（存量/VL 链路 → 沿用资料库自动扫库语义）；
   * 数组（含 []）=显式口径——路径生成只使用这些资料，[] 表示零注入。
   * 上限 GOAL_MATERIAL_ATTACH_LIMIT=3，与 MAX_UPLOAD_MATERIAL_PACKS 对齐。
   */
  materialIds?: string[];
  /**
   * 开放专题包入口（2026-12-07）：从专题链接进入时携带包 id。
   * 服务端校验包 active + entryEnabled 后，把包内资料全集自动挂载（上限 12 份），
   * 并把边界声明快照写进 `collectedData.topicScope` 供 goal/path 消费。
   * 未提供 = 普通会话，行为与今天完全一致。
   */
  topicPackId?: string;
  /**
   * 验课通道（2026-12-07 三期）：为 true 时按「不要求入口已开放」解析专题包。
   * 只有后台验课会传——运营要在**开放之前**验包；C 端入口永远走默认的
   * active+entryEnabled 门槛，不因这个开关放宽。
   */
  topicPackValidation?: boolean;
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


  private throwStructuredOutputInvalid(result: unknown): never {
    const error = new Error('STRUCTURED_OUTPUT_INVALID') as Error & {
      status?: number;
      code?: string;
      result?: unknown;
    };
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
    currentData: Record<string, unknown>,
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
      mutateCollectedData?: (data: Record<string, unknown>) => void;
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
        mutateCollectedData: (data: Record<string, unknown>) => {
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
    data: Record<string, unknown>,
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
            understanding: data.understanding as Record<string, unknown> | null | undefined,
            collected: data.collected as Record<string, unknown> | null | undefined,
            clarification: data.clarification,
          })
        }
      }
    };
  }

  /** 并发确认的落败方：读最新状态，返回赢家已绑定的路径（不再创建/绑定任何新路径） */
  private async resolveConcurrentConfirmation(
    conversationId: string,
    fallbackData: Record<string, unknown>,
    options?: { appendMessage?: { role: 'user' | 'ai'; content: string } }
  ) {
    const latest = await prisma.goal_conversations.findUnique({ where: { id: conversationId } });
    const latestData = latest?.collectedData ? JSON.parse(latest.collectedData) : fallbackData;
    if (latest?.learningPathId) {
      const winnerPath = await getPathCompletionProjection(latest.learningPathId);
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
    // D2-01：赢家没有绑定路径（并发赢家是普通回合，或重试后仍失配）。会话实际仍在
    // understanding/proposing，绝不能构造成 completed + path_bound 的假终态——前端
    // useGoalProposalFlow 依赖 isCompleted/stage 切 done 面板，假完成会让用户以为路径已创建。
    // 返回可重试的非终局信封，并把本次确认文本补落库（CAS 事务已回滚，否则确认被静默吞掉）。
    const latestStage: 'understanding' | 'proposing' = latest?.stage === 'understanding' ? 'understanding' : 'proposing';
    if (latest && options?.appendMessage) {
      await this.updateConversationLifecycle(conversationId, latestStage, {
        appendMessage: options.appendMessage,
      });
    }
    return {
      userVisible: PATH_CONFIRM_RETRY_USER_VISIBLE,
      internal: {
        core: {
          conversationId,
          stage: latestStage,
          confidence: typeof latestData.confidence === 'number' ? latestData.confidence : 0.9,
          isCompleted: false,
          learningPath: null,
        },
        ext: {
          goalConversation: buildGoalConversationExt({
            understanding: latestData.understanding as Record<string, unknown> | null | undefined,
            collected: latestData.collected as Record<string, unknown> | null | undefined,
            clarification: latestData.clarification,
          }),
        },
      },
    };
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

      // 开放专题包入口（2026-12-07）：C 端要求 active+entryEnabled；验课通道（topicPackValidation）
      // 放宽到「非归档即可」——运营必须在开放前验包，否则验的是一段与专题无关的普通会话。
      // 未提供 topicPackId = 普通会话，本段零 DB 写入、行为与今天完全一致。
      const entryPack = options?.topicPackValidation
        ? await resolveTopicPackForValidation(options?.topicPackId)
        : await resolveEntryTopicPack(options?.topicPackId);
      const topicPackId = entryPack?.scope.id ?? null;
      // 显式挂载资料（资料跟路径生成走）：本次请求声明的列表落库（复用/新建两分支同口径）。
      // 学习者通道：绑了专题时包内资料作底座；验课通道：undefined=调用方未声明（VL 链路等）→
      // 专题包补全包内全集，显式列表照旧整包生效。无专题则按声明原样、未声明不写列。
      const declaredMaterialIds = sanitizeMaterialIdsInput(
        options?.materialIds,
        topicPackId ? GOAL_TOPIC_MATERIAL_ATTACH_LIMIT : GOAL_MATERIAL_ATTACH_LIMIT
      );
      const attachedMaterialIds = options?.topicPackValidation
        ? (declaredMaterialIds ?? (entryPack ? entryPack.materialIds.slice(0, GOAL_TOPIC_MATERIAL_ATTACH_LIMIT) : undefined))
        : (entryPack
          ? mergeLearnerMaterialIds(declaredMaterialIds, entryPack.materialIds)
          : declaredMaterialIds);
      if (conversation && !hasAiReplyInCollectedData(conversation)) {
        logger.warn('复用未完成的相同目标会话（防止重复 active 会话堆积）', {
          userId,
          initialGoal,
          existingConversationId: conversation.id
        });
        // 复用必须与新建同口径：本次请求没有专题时，上一次失败尝试留下的 topicPackId /
        // topicScope / 包资料不能被沿用（否则普通会话会继续按旧专题注入，属跨请求归属污染）。
        // 首次失败尝试可能已建行但还没有 AI 回复，故只需按本次入口解析结果重写归属列。
        let reuseCollected: Record<string, unknown> | null = null;
        try {
          const parsed = JSON.parse(conversation.collectedData || '{}');
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) reuseCollected = parsed as Record<string, unknown>;
        } catch {
          reuseCollected = null;
        }
        // 负荷画像与专题边界必须合并在同一次 collectedData 写里：此前先补 profile 再拿旧
        // collectedData 写 topicScope，会把刚写入的 learnerLoadProfile 覆盖丢失（验课重试触发）。
        const hasStaleTopicScope = !!reuseCollected && Object.prototype.hasOwnProperty.call(reuseCollected, 'topicScope');
        let nextCollectedData: string | undefined;
        if (loadProfile || entryPack || hasStaleTopicScope) {
          const next = reuseCollected ?? {};
          if (loadProfile) next.learnerLoadProfile = loadProfile;
          if (entryPack) next.topicScope = entryPack.scope;
          else delete next.topicScope;
          nextCollectedData = JSON.stringify(next);
        }
        await prisma.goal_conversations.update({
          where: { id: conversation.id },
          data: {
            materialIds: attachedMaterialIds !== undefined ? JSON.stringify(attachedMaterialIds) : null,
            topicPackId: topicPackId ?? null,
            ...(nextCollectedData !== undefined ? { collectedData: nextCollectedData } : {})
          }
        });
      } else {
        conversation = await prisma.goal_conversations.create({
          data: {
            id: `gc_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
            userId,
            description: initialGoal,
            stage: 'understanding',
            messages: '[]', // 初始化为空 JSON 数组（后续 append 双写同步，见 saveMessage/updateConversationLifecycle）
            ...(attachedMaterialIds ? { materialIds: JSON.stringify(attachedMaterialIds) } : {}),
            ...(topicPackId ? { topicPackId } : {}),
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
              ...(loadProfile ? { learnerLoadProfile: loadProfile } : {}),
              // 专题边界快照：不随后续包编辑漂移（与路径模板快照同语义），供 goal 提示词与 path 注入读取。
              ...(entryPack ? { topicScope: entryPack.scope } : {})
            })
          }
        });
      }

      // 本轮用户输入（目标）与 continueConversation 同口径（#160）：先落库再调模型。
      // callAI 抛错时目标仍留在 collectedData.messages（description 列之外多一处痕迹），
      // 重试时按 pendingUserTurn 幂等去重；callAI 侧剔除末尾同内容用户消息，避免重复喂入。
      await this.saveMessage(conversation.id, 'user', initialGoal, null, {
        idempotentUserTurn: true,
        ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
        idempotencyAction: 'start'
      });
      // 用户消息已落库、AI 未开始：此刻把会话 id 交给调用方（SSE 先推 conversation 事件），
      // 刷新/断网也能回到本会话；GET 快照据 pendingUserTurn 给出「继续回复」出口。
      options?.onConversation?.(conversation.id);

      // 让AI生成第一个回复
      const aiResponse = await this.callAI(conversation.id, initialGoal, true, userId, options, {
        excludeTrailingUserInput: true
      });

      if (!getStructuredOutputValid(aiResponse)) {
        // 用户目标已落库（上方），AI 回复不落库 → 422 恢复信封刷新后对话上下文不丢
        logger.warn('开始对话结构化输出失败，状态未更新', {
          conversationId: conversation.id,
          userId,
          attemptCount: (aiResponse as { debug?: { attemptCount?: number } } | null | undefined)?.debug?.attemptCount || 0
        });
        this.throwStructuredOutputInvalid(withConversationId(aiResponse, conversation.id));
      }

      let responseWithConversationId = withConversationId(aiResponse, conversation.id);
      // Phase 3：契约不允许提案时，把本轮改写成澄清回合（默认开启，GOAL_CLARIFICATION_ENFORCE=0 回滚）。
      const preGateExt = getGoalExt(responseWithConversationId.internal);
      const decisionTriage = await adjudicateGoalTriageByDecisionModel({
        userMessage: initialGoal,
        understanding: preGateExt.understanding && typeof preGateExt.understanding === 'object'
          ? (preGateExt.understanding as Record<string, unknown>)
          : undefined,
        proposedStage: resolveStageFromResponse(responseWithConversationId),
        hasProposal: Boolean(preGateExt.confirmedProposal),
      });
      responseWithConversationId = applyDecisionTriageOverlay(responseWithConversationId, decisionTriage);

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
        // 专题会话按 12 份上限净化（与其入口自动挂载同口径）。
        const declaredMaterialIds = sanitizeMaterialIdsInput(
          options?.materialIds,
          conversation.topicPackId ? GOAL_TOPIC_MATERIAL_ATTACH_LIMIT : GOAL_MATERIAL_ATTACH_LIMIT
        );
        if (declaredMaterialIds) {
          // 专题会话（学习者通道）：回传的列表只代表学习者自己的挂载，包内底座在这里补回——
          // 否则前端默认回传的 [] 会把发起时挂上的包内资料冲掉。
          // 包已删除/无资料时 resolveTopicPackMaterialIds 为空，按声明原样落库。
          const packMaterialIds = conversation.topicPackId && !options?.topicPackValidation
            ? await resolveTopicPackMaterialIds(conversation.topicPackId)
            : [];
          const attachedMaterialIds = packMaterialIds.length
            ? mergeLearnerMaterialIds(declaredMaterialIds, packMaterialIds)
            : declaredMaterialIds;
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
        // 对话框内打字不再直接推进或触发路径生成；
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
        const answerOnlyNudges = Number(collected?.answerOnlyNudges || 0);
        // 按钮 flag 的判据只看「有没有可确认的方案」，不再要求 stage==='proposing'
        const flagConfirmWanted = options?.confirmProposal === true
          && proposalConfirmable;
        const confirmIntentArrived = flagConfirmWanted;
        // 「坚持 ≥2 次」按**累计 UI 确认意图**计数（含本次）：第一次仍先直答，第二次才放行。
        const persistedConfirmCount = answerOnlyNudges + (confirmIntentArrived ? 1 : 0);
        const confirmAllowed = !answerOnlyGate || persistedConfirmCount >= 2;
        // 首次点确认被 answer-only 门拦下时，本轮不能把 confirmProposal=true 传给模型：
        // parser 会因 previousStage='proposing' + confirmProposal 强制 ready，service 又回落
        // proposing，造成日志/置信度与实际直答口径不一致。
        const answerOnlyIntercepted = confirmIntentArrived && answerOnlyGate;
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
      await this.saveMessage(conversation.id, 'user', userReply, options?.meta, {
        idempotentUserTurn: true,
        ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
        idempotencyAction: options?.idempotencyAction || 'reply'
      });

      // 被门禁否决的确认（会话内没有可用提案）不再当作确认喂给模型：
      // 否则模型会按「用户已确认」推进，而本轮实际上只是在补提案（#162，develop 侧语义并入）。
      // 判据不绑 stage：按钮在 understanding 阶段也可能被点（方案入口已放开），
      // 没有可用提案时同样不能把 flag 传给模型。
      const guardVetoedFlag = options?.confirmProposal === true
        && !proposalConfirmable;
      const aiOptions = guardVetoedFlag || answerOnlyIntercepted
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
          attemptCount: (aiResponse as { debug?: { attemptCount?: number } } | null | undefined)?.debug?.attemptCount || 0,
          previousStage: conversation.stage
        });
        this.throwStructuredOutputInvalid(responseWithConversationId);
      }

      const preGateExt = getGoalExt(responseWithConversationId.internal);
      const decisionTriage = await adjudicateGoalTriageByDecisionModel({
        userMessage: userReply,
        understanding: preGateExt.understanding && typeof preGateExt.understanding === 'object'
          ? (preGateExt.understanding as Record<string, unknown>)
          : undefined,
        proposedStage: resolveStageFromResponse(responseWithConversationId),
        hasProposal: Boolean(preGateExt.confirmedProposal),
      });
      responseWithConversationId = applyDecisionTriageOverlay(responseWithConversationId, decisionTriage);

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
        goalExt?.confirmedProposal
        || persistedData?.confirmedProposal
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
            const runtimeEnvelope = data.runtimeEnvelope;
            const nextState = runtimeEnvelope && typeof runtimeEnvelope === 'object'
              ? (runtimeEnvelope as { contextUpdate?: { nextState?: unknown } }).contextUpdate?.nextState
              : undefined;
            for (const target of [data, data.runtimeNextState, nextState]) {
              if (target && typeof target === 'object') {
                (target as Record<string, unknown>).confidence = degradedConfidence;
              }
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
  private reopenCompletedWithoutPath(...args: Parameters<OmitThisParameter<typeof reopenCompletedWithoutPathImpl>>): ReturnType<typeof reopenCompletedWithoutPathImpl> { return reopenCompletedWithoutPathImpl.apply(this, args); }
  private advanceConfirmedProposal(...args: Parameters<OmitThisParameter<typeof advanceConfirmedProposalImpl>>) { return advanceConfirmedProposalImpl.apply(this, args); }
  private createGeneratingPlaceholderPath(...args: Parameters<OmitThisParameter<typeof createGeneratingPlaceholderPathImpl>>) { return createGeneratingPlaceholderPathImpl.apply(this, args); }
  private callAI(...args: Parameters<OmitThisParameter<typeof callAIImpl>>) { return callAIImpl.apply(this, args); }
  private saveMessage(...args: Parameters<OmitThisParameter<typeof saveMessageImpl>>) { return saveMessageImpl.apply(this, args); }
  private updateCollectedData(...args: Parameters<OmitThisParameter<typeof updateCollectedDataImpl>>) { return updateCollectedDataImpl.apply(this, args); }
  private buildGoalPathRequest(...args: Parameters<OmitThisParameter<typeof buildGoalPathRequestImpl>>) { return buildGoalPathRequestImpl.apply(this, args); }
  private buildPlaceholderPromptTemplatePayload(...args: Parameters<OmitThisParameter<typeof buildPlaceholderPromptTemplatePayloadImpl>>) { return buildPlaceholderPromptTemplatePayloadImpl.apply(this, args); }
  private generateLearningPath(...args: Parameters<OmitThisParameter<typeof generateLearningPathImpl>>) { return generateLearningPathImpl.apply(this, args); }
  private inferSubject(...args: Parameters<OmitThisParameter<typeof inferSubjectImpl>>) { return inferSubjectImpl.apply(this, args); }
  regeneratePath(...args: Parameters<OmitThisParameter<typeof regeneratePathImpl>>) { return regeneratePathImpl.apply(this as unknown as ThisParameterType<typeof regeneratePathImpl>, args); }
  deleteConversation(...args: Parameters<OmitThisParameter<typeof deleteConversationImpl>>) { return deleteConversationImpl.apply(this, args); }
  getConversation(...args: Parameters<OmitThisParameter<typeof getConversationImpl>>) { return getConversationImpl.apply(this, args); }
  quickGeneratePath(...args: Parameters<OmitThisParameter<typeof quickGeneratePathImpl>>) { return quickGeneratePathImpl.apply(this as unknown as ThisParameterType<typeof quickGeneratePathImpl>, args); }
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
  const data = JSON.parse(conversation.collectedData || '{}');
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
