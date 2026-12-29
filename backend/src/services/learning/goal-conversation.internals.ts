import {
  parseConversationMaterialIds,
  sanitizeVisibleContent,
  getCore,
  getGoalExt,
  getStructuredOutputValid,
  resolveStageFromResponse,
  resolveConfidenceFromResponse,
  buildPreviousState,
  stripTrailingUserInput,
  normalizeQuickReplies,
  resolveUserTurnAppend,
} from './goal-conversation.helpers';
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { withTransaction } from '../../utils/with-transaction';
import { executeSkill } from '../../skills';
import { goalConversationAgentDefinition } from '../../skills/goal-conversation';
import type { GoalConversationAgentResult } from '../../skills/goal-conversation';
import { collectGoalUploadedMaterialSummaries, GOAL_EXPLICIT_DETAILED_BRIEF_LIMIT } from './goal-material-summaries.service';
import { formatTopicAtlasForPrompt, getOrBuildTopicPackAtlas, topicOwnerKey, type TopicScopeDeclaration } from './goal-conversation.topic-bridge';
import pathOrchestrator, { GoalPathRequest } from '../../coordinators/path.coordinator';
import { buildGoalPathVisibleSummary } from './goal-path-visible-summary';
import { deriveTriageHint, type LearnerLoadProfile, type TriageHint } from './path-planning-hints';
import {
  resolveLearnerLoadProfileFromCollectedData,
  resolvePrerequisiteCheckResultsFromUnderstanding,
} from './learner-load-profile';
import { selectGoalHistory, RECENT_CONTEXT_LIMIT } from './goal-conversation.context';
// stage 权威源收口（172-1）：读只认持久化值，降级时三处副本同步（见模块头）
import {
  RESPONSE_TRIAGE_KEY,
  RESPONSE_TRIAGE_PENDING_KEY,
  buildTriageAdvisoryLine,
  isHardBlockResponseTriage,
  resolveResponseTriageFromCollectedData,
  triageGoalResponse,
  type ResponseTriage,
  type ResponseTriageEnforcementMode,
} from './response-triage';

import {
  buildHardBlockMessage,
  buildHardBlockResult,
  clearGoalTerminal,
  markGoalTerminal,
  PATH_GENERATING_USER_VISIBLE,
} from './goal-conversation.exit';
import { getPathCompletionProjection } from './goal-conversation.path-projection';
import { type ClarificationContract } from './goal-clarification-contract';
import { enforceClarificationConfirmationGate, type GoalGateResponse } from './goal-clarification-gate';
import learningService from './learning.service';
import { bindGeneratingPath, kickPathGeneration, type GoalConversationRejudgeDeps } from './goal-conversation-rejudge';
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
   * 显式挂载的资料 id 列表（资料跟路径生成走）：进入即整包覆盖会话挂载列表。
   * undefined=调用方未声明（存量/VL 链路 → 沿用资料库自动扫库语义）；
   * 数组（含 []）=显式口径——路径生成只使用这些资料，[] 表示零注入。
   * 上限 GOAL_MATERIAL_ATTACH_LIMIT=3，与 MAX_UPLOAD_MATERIAL_PACKS 对齐。
   */
  materialIds?: string[];
}

interface GoalMessageRecord {
  role?: string;
  content?: string;
  time?: string;
  meta?: Record<string, number>;
  quickReplies?: unknown;
  [key: string]: unknown;
}

interface StructuredGoalDataRecord {
  learner?: { identity?: unknown; [key: string]: unknown };
  [key: string]: unknown;
}

type GoalConversationData = {
  messages?: GoalMessageRecord[];
  collected?: Record<string, unknown>;
  confidence?: number;
  understanding?: Record<string, unknown>;
  clarification?: unknown;
  clarificationContractVersion?: number;
  confirmedProposal?: Record<string, unknown> | null;
  structuredData?: StructuredGoalDataRecord | null;
  confidenceScores?: unknown;
  motivationSignal?: unknown;
  miFrames?: unknown;
  stage?: string;
  runtimeEnvelope?: unknown;
  runtimeNextState?: unknown;
  questions_to_ask?: unknown;
  nextAction?: unknown;
  proposalAction?: unknown;
  convergenceWindowStartUserTurn?: number;
  learningPath?: unknown;
  pendingUserTurn?: unknown;
  /** 专题边界快照（2026-12-07）：会话创建时写入，后续整包读改写时原样保留 */
  topicScope?: TopicScopeDeclaration | null;
  [key: string]: unknown;
};

type GoalConversationRow = {
  id: string;
  userId?: string;
  description?: string;
  stage?: string;
  collectedData?: string | null;
  learningPathId?: string | null;
  revision?: number;
  materialIds?: string | null;
  /** 开放专题包归属（2026-12-07）：会话从专题入口发起时绑定的包 id，普通会话为空 */
  topicPackId?: string | null;
};

interface GoalConversationEnvelope {
  userVisible: string;
  internal: {
    core: {
      conversationId?: string | null;
      stage: string;
      confidence: number;
      isCompleted: boolean;
      learningPath?: { id: string; status?: string } | null;
      terminalKind?: string;
      [key: string]: unknown;
    };
    ext?: {
      goalConversation: {
        understanding: Record<string, unknown>;
        confirmedProposal?: Record<string, unknown> | null;
        nextQuestions: unknown[];
        quickReplies: unknown[];
        collected?: Record<string, unknown>;
        responseTriage?: ResponseTriage;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
}

interface GoalConversationInternalsThis {
  MAX_FORMAT_RETRIES: number;
  resolveResponseTriageEnforcementMode(): Promise<ResponseTriageEnforcementMode>;
  updateConversationLifecycle(
    conversationId: string,
    stage: 'understanding' | 'proposing' | 'ready' | 'completed',
    options?: {
      status?: string;
      completedAt?: Date | null;
      expectedRevision?: number;
      appendMessage?: { role: 'user' | 'ai'; content: string } | Array<{ role: 'user' | 'ai'; content: string }>;
      mutateCollectedData?: (data: Record<string, unknown>) => void;
      learningPathId?: string | null;
      learningPath?: { id: string; status?: string } | null;
    }
  ): Promise<boolean>;
  buildConfirmedResult(
    conversationId: string,
    data: GoalConversationData,
    learningPath: {
      id: string;
      status?: string;
      lifecycle?: string | null;
      canStartLearning?: boolean | null;
    } | null
  ): GoalConversationEnvelope;
  rejudgeDeps(): GoalConversationRejudgeDeps;
  recordConfirmationMetering(
    currentData: Record<string, unknown>,
    channel: 'flag' | 'text' | 'flag-vetoed-by-text',
    refusalVetoed: boolean,
    userReply: string
  ): void;
  resolveConcurrentConfirmation(
    conversationId: string,
    fallbackData: GoalConversationData,
    options?: { appendMessage?: { role: 'user' | 'ai'; content: string } }
  ): Promise<GoalConversationEnvelope>;
  inferSubject(goal: string): string;
  /** 异步构建占位模板载荷；调用方必须 await，否则 JSON.stringify(Promise) 会把 aiPromptTemplate 落成 {}。 */
  buildPlaceholderPromptTemplatePayload(
    conversation: GoalConversationRow,
    aiResponse: unknown,
    existingPathId: string
  ): Promise<unknown>;
  buildGoalPathRequest(
    conversation: GoalConversationRow,
    aiResponse: unknown,
    existingPathId?: string,
    systemPromptOverrides?: GoalConversationOptions['systemPromptOverrides']
  ): Promise<GoalPathRequest>;
}


/**
 * 问题穿透对话系统设计 V2：
 *
 * 1. 角色定位：学习规划顾问（规划"学什么"），不是咨询师（告诉"怎么做"）
 * 2. 问题穿透：用户说的不是真正的问题，要找到真问题
 * 3. 渐进收集：五维度信息分阶段收集，每次只问1-2个问题
 * 4. 用户参与：方案轮廓先确认，再生成详细路径
 */

export async function reopenCompletedWithoutPathImpl(this: unknown,
    conversation: GoalConversationRow,
    completedData: GoalConversationData,
    userId: string
  ) {
    const self = this as unknown as GoalConversationInternalsThis;
    const hasProposal = Boolean(completedData?.confirmedProposal);
    const nextStage = hasProposal ? 'proposing' : 'understanding';
    await self.updateConversationLifecycle(conversation.id, nextStage, {
      status: 'active',
      completedAt: null,
      expectedRevision: conversation.revision,
      mutateCollectedData: (data: Record<string, unknown>) => {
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
export async function advanceConfirmedProposalImpl(this: unknown,
    conversationId: string,
    conversation: GoalConversationRow,
    userReply: string,
    options: GoalConversationOptions | undefined,
    data: GoalConversationData,
    saveUserTurn: boolean,
  ): Promise<GoalConversationEnvelope> {
    const self = this as unknown as GoalConversationInternalsThis;
    const understanding = data.understanding || {};

    // 幂等快路径（审计 §1.4）：该对话已确认过（并发重试/双击的第二次请求）→
    // 直接复用已存在的路径，不再新建占位路径。
    if (conversation.learningPathId) {
      const existingPath = await getPathCompletionProjection(conversation.learningPathId);
      if (existingPath) {
        return self.buildConfirmedResult(conversationId, data, {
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
    const triageMode = await self.resolveResponseTriageEnforcementMode();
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
      await self.updateConversationLifecycle(conversationId, 'completed', {
        status: 'completed',
            appendMessage: [
              ...(saveUserTurn ? [{ role: 'user' as const, content: userReply }] : []),
              { role: 'ai' as const, content: buildHardBlockMessage(hardBlockTriage) },
            ],
        mutateCollectedData: (currentData: Record<string, unknown>) => {
          currentData[RESPONSE_TRIAGE_KEY] = hardBlockTriage;
          delete currentData[RESPONSE_TRIAGE_PENDING_KEY];
          markGoalTerminal(currentData, 'hard_blocked');
        },
      });
      logger.info('[goal-conversation] 分诊硬阻断：不生成学习路径', { conversationId, mode: hardBlockTriage.mode, confidence: hardBlockTriage.confidence, platformJudgment: understanding?.platform_judgment ?? understanding?.platformJudgment ?? null });
      return buildHardBlockResult({ conversationId, understanding, confidence: data.confidence || 0, collected: data.collected || {} }, hardBlockTriage);
    }

    // gated 的语义是「负向出口要不要拦」，不是「凡非 learning_path 都拦」：
    // `combination` 已经是**正向**出口（照常建路径，只是在课堂侧叠加情绪缓冲），
    // 把它也拦成二次确认，等于让最焦虑的那批用户多点一次「是否仍要生成路径」——
    // 正好违背这次修复的目的（2026-12-08，见 deriveGoalRoute 注释）。
    if (triageMode === 'gated'
      && storedTriage
      && storedTriage.mode !== 'learning_path'
      && storedTriage.mode !== 'combination'
      && !triagePending) {
      const pendingTriage: ResponseTriage = {
        ...storedTriage,
        reasons: [...storedTriage.reasons, 'gated：分诊结论待用户确认，暂不自动生成路径'],
      };
      const gatedLine = buildTriageAdvisoryLine(pendingTriage).trim();
      const gatedVisible = `${gatedLine}\n\n若仍希望直接生成学习路径，请再次确认；也可以先补充说明，我们再一起调整方向。`;
      await self.updateConversationLifecycle(conversationId, 'proposing', {
        status: 'active',
        // #213：gated 提示同样落库（旧模式只落 user 回合，重载后提示消失）。
        appendMessage: [
          ...(saveUserTurn ? [{ role: 'user' as const, content: userReply }] : []),
          { role: 'ai' as const, content: gatedVisible },
        ],
        mutateCollectedData: (currentData: Record<string, unknown>) => {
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
      await self.updateConversationLifecycle(conversationId, 'understanding', {
        status: 'active',
        appendMessage: [
          ...(saveUserTurn ? [{ role: 'user' as const, content: userReply }] : []),
          { role: 'ai', content: prompt },
        ],
        mutateCollectedData: (currentData: Record<string, unknown>) => {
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
      const appendMessage = saveUserTurn ? { role: 'user' as const, content: userReply } : undefined;
      // 同意计量落库（拍板 #2，2026-10-08）：flag=按钮通道 / text=自然语言确认（UI 标志 or 模型 confirmIntent）；
      // 计数口径 SELECT json_extract(collectedData,'$.lastConfirmation.channel'), COUNT(*)
      const onBound = (currentData: Record<string, unknown>) => {
        self.recordConfirmationMetering(
          currentData,
          options?.confirmProposal === true ? 'flag' : 'text',
          false,
          userReply
        );
        // 显式路径终局：与 learningPathId 同笔事务落库，重载后不再靠「有没有路径」猜终局语义。
        markGoalTerminal(currentData, 'path_bound');
      };

      let attempt = await bindGeneratingPath(self.rejudgeDeps(), {
        conversation,
        data,
        appendMessage,
        expectedRevision: conversation.revision,
        onBound,
      });

      if (!attempt.bound) {
        // D2-01：CAS 失配时先区分赢家是谁——另一个确认（已绑路径）还是普通回合（只推进了 revision）。
        // 后者用最新 revision 重试一次绑定，避免用户点了确认却被普通回合挤掉、确认文本也被回滚吞掉。
        const latest = await prisma.goal_conversations.findUnique({ where: { id: conversationId } });
        if (
          latest
          && !latest.learningPathId
          && typeof latest.revision === 'number'
          && latest.revision !== conversation.revision
        ) {
          let latestData: GoalConversationData = data;
          try {
            latestData = JSON.parse(latest.collectedData || '{}') as GoalConversationData;
          } catch {
            latestData = data;
          }
          attempt = await bindGeneratingPath(self.rejudgeDeps(), {
            conversation: latest as GoalConversationRow,
            data: latestData,
            appendMessage,
            expectedRevision: latest.revision,
            onBound,
          });
        }
      }

      if (!attempt.bound) {
        // 落败方：bindGeneratingPath 已删除本请求的占位路径（#212）。若赢家已绑路径则复用；
        // 若赢家仍未绑路径，resolveConcurrentConfirmation 返回非终局可重试信封并补落确认文本，
        // 绝不构造 completed + path_bound 的假成功（D2-01）。
        return self.resolveConcurrentConfirmation(conversationId, data, { appendMessage });
      }

      const { placeholderPath, runId, seedResult } = attempt;
      await kickPathGeneration(self.rejudgeDeps(), {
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

export async function createGeneratingPlaceholderPathImpl(this: unknown, conversation: GoalConversationRow, aiResponse: unknown) {
    const self = this as unknown as GoalConversationInternalsThis;
    const response = aiResponse as GoalConversationAgentResult;
    const understanding = getGoalExt(response.internal).understanding || {};
    const realGoal = (understanding.real_problem as string | undefined) || (conversation.description as string);
    const subject = self.inferSubject(realGoal);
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
    // P0-1：buildPlaceholderPromptTemplatePayload 是 async（内部 await buildGoalPathRequest），
    // 漏 await 会让 JSON.stringify(Promise) === '{}'，goalFinalPayload.sourceConversationId 等交接载荷
    // 整包丢失（路径生成/重生成/判定凭证都读不到）。必须等待载荷真正构建完成再落库。
    const promptTemplatePayload = await self.buildPlaceholderPromptTemplatePayload(conversation, response, pathId);

    return prisma.learning_paths.create({
      data: {
        id: pathId,
        userId: conversation.userId as string,
        title,
        name: title,
        description: learnerFacingDescription as string,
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
   * 调用AI生成回复
   */
export async function callAIImpl(this: unknown,
    conversationId: string,
    userInput: string,
    isFirst: boolean,
    userId?: string,
    options?: GoalConversationOptions,
    callOptions?: { excludeTrailingUserInput?: boolean }
  ): Promise<GoalGateResponse> {
    const self = this as unknown as GoalConversationInternalsThis;
    const startTime = Date.now();

    try {
      // 获取对话历史
      const conversation = await prisma.goal_conversations.findUnique({
        where: { id: conversationId }
      });
      if (!conversation) {
        throw new Error(`目标会话不存在: ${conversationId}`);
      }

      const data = JSON.parse(conversation.collectedData || '{}') as GoalConversationData;
      // 显式挂载资料（资料跟路径生成走）：列非 null（含 []）=显式口径，summaries 只取挂载项；
      // null=存量/VL 语义，继续按资料库自动排序选取。
      const explicitMaterialIds = parseConversationMaterialIds(conversation.materialIds);
      const rawHistory: GoalMessageRecord[] = data.messages || [];
      // 落库/调用解耦（#160）：本轮用户消息在 callAI 之前已落库，若原样当历史喂入，
      // 同一句输入会既走 input 又出现在历史最后一条（重复喂给模型）。调用方声明后剔除。
      const history: GoalMessageRecord[] = callOptions?.excludeTrailingUserInput
        ? stripTrailingUserInput(rawHistory, userInput) as GoalMessageRecord[]
        : rawHistory;
      const previousState = buildPreviousState(data, conversation.stage as string);
      const previousUnderstanding = previousState.understanding || data.understanding || {};

      // 契约 contextMode：'full'（全量 + state-first）/ 'recent'（仅最近 RECENT_CONTEXT_LIMIT 条）。
      // 旧实现忽略该字段、恒用全量，契约被静默忽略（审计 §1.3）；结构化状态仍完整传入，不受截断影响。
      const contextMode: 'recent' | 'full' = options?.contextMode === 'recent' ? 'recent' : 'full';
      const selectedHistory = selectGoalHistory(history, contextMode, RECENT_CONTEXT_LIMIT);

      // L2 声明化装配（只读对账）：状态池形状由 sandbox-resolver 的 goal provider 声明，
      // 本链只提供原始 context（previousState + 可见历史）。缺键打 warn，不阻断。
      try {
        const { checkAgentSandboxRefsFromContext } = await import('../security/sandbox-resolver.service');
        const historyItems = selectedHistory.map((msg) => ({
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
        conversationHistory: selectedHistory.map((msg) => ({
          role: msg.role === 'user' ? 'user' : 'assistant',
          content: msg.content as string
        })),
        previousUnderstanding,
        previousStage: previousState.stage || data.stage || conversation.stage,
        previousState,
        maxFormatRetries: self.MAX_FORMAT_RETRIES,
        confirmProposal: options?.confirmProposal === true,
        systemPromptOverride: options?.systemPromptOverrides?.goalAgent,
        // 已上传资料清单（元信息 + 理解摘要）：让 goal-agent 知道用户提供了什么、资料讲什么，
        // 避免答出「没有收到文件」这类与事实不符的话；无上传=空数组=payload 无该键。
        // 显式挂载（列非 null，含 []）时只取挂载项，不做资料库排序。
        uploadedMaterials: await collectGoalUploadedMaterialSummaries(userId, materialSelectionQuery, {
          conversationId,
          surfaceGoal: (previousUnderstanding as { surface_goal?: string }).surface_goal,
          ...(explicitMaterialIds !== null ? { materialIds: explicitMaterialIds } : {}),
          ...(conversation.topicPackId ? { topicOwnerKey: topicOwnerKey(conversation.topicPackId) } : {})
        }),
        // L0 专题全景地图（2026-12-26 Topic Pack v2）：大规模专题包（>8 份）提供完整目录卡片，
        // 避免在 Goal 阶段遗漏未入选 Top-8 详细 Brief 的主题域，且跨轮/跨学习者逐字节稳定复用 KV 缓存。
        topicAtlas: await (async () => {
          if (!conversation.topicPackId) return null;
          try {
            const atlas = await getOrBuildTopicPackAtlas(conversation.topicPackId);
            if (!atlas || atlas.totalDocs <= GOAL_EXPLICIT_DETAILED_BRIEF_LIMIT) return null;
            const title = (data.topicScope as TopicScopeDeclaration | undefined)?.title || '当前专题';
            return formatTopicAtlasForPrompt(atlas, title);
          } catch {
            return null;
          }
        })(),
        // 专题边界（2026-12-07）：会话创建时快照在 collectedData.topicScope，供模型跳过泛化澄清。
        topicScope: data.topicScope || null
      }, {
        // 会话标识进 envelope（与教学链 A6 同模式）：此前只有 SSE 流式路由在 ALS 注入
        // conversationId，非流式路径（API 直连/驱动）恒 null → prompt_call_logs 缺值、
        // 缓存亲和退化为 agentId。接口层统一双写后两条路径口径一致（父上下文已有时优先）。
        contextEnvelope: {
          schemaVersion: 'context-envelope/v1',
          principal: { userId: userId || 'anonymous' },
          session: { sessionId: conversationId, conversationId },
        },
      }) as GoalConversationAgentResult;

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

      return aiResponse as unknown as GoalGateResponse;

    } catch (error) {
      const errorLike = error && typeof error === 'object'
        ? error as { message?: unknown; code?: unknown }
        : null;
      if (errorLike?.message === 'STRUCTURED_OUTPUT_INVALID' || errorLike?.code === 'STRUCTURED_OUTPUT_INVALID') {
        throw error;
      }
      logger.error('AI调用失败:', error);
      throw error;
    }
  }

  /**
   * 保存消息到历史
   */

export async function saveMessageImpl(this: unknown, conversationId: string, role: string, content: string, meta?: Record<string, number> | null, extra?: { quickReplies?: unknown; idempotentUserTurn?: boolean; idempotencyKey?: string; idempotencyAction?: string }) {
    // 乐观锁：messages/collectedData 是整包 JSON 读改写，同一会话的并发提交
    // （双击/重试）会互相覆盖丢消息。以 revision 条件更新，冲突时重读重放。
    for (let attempt = 0; attempt < 3; attempt++) {
      const conversation = await prisma.goal_conversations.findUnique({
        where: { id: conversationId }
      });
      if (!conversation) {
        throw new Error(`目标会话不存在: ${conversationId}`);
      }

      const data = JSON.parse(conversation.collectedData || '{}') as GoalConversationData;
      data.messages = data.messages || [];
      const messages = data.messages;
      const sanitizedContent = sanitizeVisibleContent(content);
      const lengthBeforeIdempotency = messages.length;
      let shouldAppend = true;
      let pendingMarkerPatched = false;
      if (extra?.idempotentUserTurn && role === 'user') {
        const pendingBefore = JSON.stringify(data.pendingUserTurn ?? null);
        shouldAppend = resolveUserTurnAppend(data, sanitizedContent, extra?.idempotencyKey, extra?.idempotencyAction);
        // 旧数据重试首次补上 idempotencyKey/action 时也必须落盘（否则刷新后仍拿不到原 key）。
        pendingMarkerPatched = JSON.stringify(data.pendingUserTurn ?? null) !== pendingBefore;
      }
      if (!shouldAppend) {
        // 本回合用户消息此前已落库（重试）：无需追加；若同时丢弃了上一回合未交付的 AI 回复，
        // 或补写了 pendingUserTurn 的幂等键/动作，才需要写回。
        if (messages.length === lengthBeforeIdempotency && !pendingMarkerPatched) return;
      } else {
        // P2-14：快捷补充随消息持久化（渲染时随历史消息一起回来，刷新不再只剩输入框）
        const quickReplies = normalizeQuickReplies(extra?.quickReplies);
        messages.push({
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
          messages: JSON.stringify(messages),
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
export async function updateCollectedDataImpl(this: unknown, conversationId: string, aiResponse: {
    userVisible: string;
    internal: unknown;
    runtimeEnvelope?: unknown;
  }): Promise<GoalConversationData> {
    // 乐观锁：与 saveMessage 同理，防止并发回合互相覆盖 collectedData
    for (let attempt = 0; attempt < 3; attempt++) {
    const conversation = await prisma.goal_conversations.findUnique({
      where: { id: conversationId }
    });
    if (!conversation) {
      throw new Error(`目标会话不存在: ${conversationId}`);
    }

    const data = JSON.parse(conversation.collectedData || '{}') as GoalConversationData;

    const core = getCore(aiResponse.internal);
    const goalExt = getGoalExt(aiResponse.internal);
    let stage = resolveStageFromResponse(aiResponse);
    const confidence = resolveConfidenceFromResponse(aiResponse);

    // 合并已收集的信息（从 ext.goalConversation.collected）
    data.collected = { ...data.collected, ...goalExt.collected };
    data.confidence = confidence;

    // 保存 understanding 供前端展示
    data.understanding = goalExt.understanding || data.understanding || {};

    // 澄清契约（2026-11-20 Phase 2）：先更新本轮 clarification 再跑分诊，
    // 避免 triageGoalResponse 读到上一轮过期的 clarification.blockingNeed。
    if (goalExt.clarification !== undefined) {
      data.clarification = goalExt.clarification;
    }

    // 响应分诊（纯函数，advisory 默认）：整包读改写只新增顶层键，不破坏既有键。
    // 落 collectedData.responseTriage 供后续确认提议读取/遥测统计「分诊命中率」。
    // 注意：分诊结论**只落库/遥测**，不写进面向用户的 reply——提示词明令 hidden 信号不得向用户
    // 宣布（primary_block_type / support_need 等），平台侧替它宣布会与之反向冲突。
    // 需要用户显式知情时走 gated 模式（那是产品化的确认闸门，不是静默附加）。
    const responseTriage = triageGoalResponse({
      ...data.understanding,
      clarification: data.clarification,
    });
    data[RESPONSE_TRIAGE_KEY] = responseTriage;

    // 保存 stage（优先 envelope.phase）
    data.stage = stage;

    // 统一运行契约：落盘最近一次 envelope 快照（state-refresh nextState）
    const runtimeEnvelope = aiResponse.runtimeEnvelope as { contextUpdate?: { nextState?: unknown } } | null | undefined;
    if (runtimeEnvelope) {
      data.runtimeEnvelope = runtimeEnvelope;
      const nextState = runtimeEnvelope?.contextUpdate?.nextState;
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

    if (goalExt.nextAction !== undefined) {
      data.nextAction = goalExt.nextAction;
    }
    if (goalExt.proposalAction !== undefined) {
      data.proposalAction = goalExt.proposalAction;
    }

    // 状态机自洽（2026-11-17）：已有可确认方案、且用户至少说过 2 轮时，stage 不能再停在
    // understanding——否则顶部步骤条写「澄清问题」、底部已弹出确认条，用户不知道是该继续答
    // 还是点确认。首轮 proposal 是允许的（exploratory 首轮可直接给起步提案），不走此补丁。
    const userMessageCount = Array.isArray(data.messages)
      ? data.messages.filter((m) => m?.role === 'user').length
      : 0;
    // 显式清空（用户大幅转向）：旧草稿已在上面被置 null；这里跳过自动提升，并把收敛
    // 窗口起点重置到当前轮，避免第 6 轮转向后被立即判“超时”。一次会话只允许一次重置
    // （已存在起点则不再覆盖），防止反复转向无限延长窗口。
    const explicitClear = goalExt.proposalAction === 'clear';
    if (explicitClear) {
      if (typeof data.convergenceWindowStartUserTurn !== 'number') {
        data.convergenceWindowStartUserTurn = userMessageCount;
      }
    }
    if (!explicitClear && stage === 'understanding' && data.confirmedProposal && userMessageCount >= 2) {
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

export async function buildGoalPathRequestImpl(this: unknown,
    conversation: GoalConversationRow,
    aiResponse: unknown,
    existingPathId?: string,
    systemPromptOverrides?: GoalConversationOptions['systemPromptOverrides']
  ): Promise<GoalPathRequest> {
    const data = JSON.parse(conversation.collectedData as string) as GoalConversationData;
    const response = aiResponse as GoalConversationAgentResult;
    const goalExt = getGoalExt(response.internal);
    const understanding = goalExt.understanding || data.understanding || {};
    const confirmedProposal = goalExt.confirmedProposal ?? data.confirmedProposal ?? null;
    // 响应分诊（纯函数）：透传进 GoalPathRequest.responseTriage（仅类型/透传，不改 path 生成逻辑）。
    const responseTriage = resolveResponseTriageFromCollectedData(data)
      || triageGoalResponse({
        ...understanding,
        clarification: goalExt.clarification ?? data.clarification,
      });
    // 路径体量分诊（2026-10-29）：把 understanding 的阻塞类型 × 复现性翻译成 Path 层
    // 真正消费的 `{ transferable, recurrence }`。此前只算 responseTriage（mode 轴），
    // triage 永不为空但 hints 永远收不到 ⇒「低可迁移 × 一次性」钳制在生产链路空转。
    const triageHint: TriageHint | null = deriveTriageHint(
      goalExt.understanding || data.understanding || null,
    );
    const conversationHistory = Array.isArray(data.messages)
      ? data.messages
          .map((message) => ({
            role: message?.role === 'user' ? 'user' : 'assistant',
            content: typeof message?.content === 'string' ? message.content : ''
          }))
          .filter((message) => message.content)
      : [];

    // 配置式值流转（P1 试点）：按 routings 表 goal 阶段（goal-agent 及其下辖 skill）交付行
    // + pathInRawOutput 从 skill 输出抽取 goal→path 字段，与 visibleSummary 并行产出
    // （golden 验证/后续装配切换）
    //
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
      // goal skill 产出的结构化画像透传（learner.identity/learning_context 等），供 path-planning scenario 判定
      structuredData: (data.structuredData || null) as Record<string, unknown> | null,
      conversationHistory,
      finalUserVisible: response.userVisible || null,
      // 虚拟学习者负荷画像（会话创建时写入 collectedData）；真实用户缺失 → null，
      // path.coordinator 的体量推导与今天完全一致。
      learnerLoadProfile: resolveLearnerLoadProfileFromCollectedData(data),
      // 前置探测题作答结果（goal skill 产出）：path-planning 的规则与代码都消费它
      // （防自评虚高），此前从未进过载荷 ⇒ 只有旁路路由生效，主流程拿不到。
      prerequisiteCheckResults: resolvePrerequisiteCheckResultsFromUnderstanding(understanding),
      // 响应分诊结论（advisory 默认；path 侧仅类型透传，不改变生成逻辑）
      responseTriage,
      // 澄清契约（2026-11-20 Phase 2）：Goal 的第一性产物，Path 直接读它而不是身份标签。
      clarification: (goalExt.clarification ?? data.clarification ?? null) as ClarificationContract | null,
      // 体量分诊（transferable × recurrence）：path.coordinator 写进 normalizedInput.triage，
      // 由 derivePlanningHints 消费；缺失时下游行为与今天完全一致。
      triageHint,
      // 开放专题包（2026-12-07）：会话归属 + 边界声明快照（创建时写入 collectedData.topicScope）。
      // 未携带 topicPackId 的普通会话两个键都不出现，载荷与今天逐键相同。
      ...(conversation.topicPackId ? { topicPackId: String(conversation.topicPackId) } : {}),
      ...(data.topicScope ? { topicScope: data.topicScope } : {}),
      systemPromptOverrides: systemPromptOverrides?.pathAgent
        ? { pathAgent: systemPromptOverrides.pathAgent }
        : undefined,
    };
  }

export async function buildPlaceholderPromptTemplatePayloadImpl(this: unknown, conversation: GoalConversationRow, aiResponse: unknown, existingPathId: string) {
    const self = this as unknown as GoalConversationInternalsThis;
    const goalPathRequest = await self.buildGoalPathRequest(conversation, aiResponse, existingPathId);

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
export async function generateLearningPathImpl(this: unknown,
    conversation: GoalConversationRow,
    aiResponse: unknown,
    systemPromptOverrides?: GoalConversationOptions['systemPromptOverrides']
  ) {
    const self = this as unknown as GoalConversationInternalsThis;
    try {
      const request = await self.buildGoalPathRequest(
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

      const goalExt = getGoalExt((aiResponse as { internal?: unknown }).internal);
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
export function inferSubjectImpl(this: unknown, goal: string): string {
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
