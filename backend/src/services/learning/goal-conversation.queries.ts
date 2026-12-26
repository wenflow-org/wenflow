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
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { withTransaction } from '../../utils/with-transaction';
import { executeSkill } from '../../skills';
import { goalConversationAgentDefinition } from '../../skills/goal-conversation';
import { collectGoalUploadedMaterialSummaries, clearGoalMaterialRankCache } from './goal-material-summaries.service';
import pathOrchestrator, { GoalPathRequest } from '../../coordinators/path.coordinator';
import { buildGoalPathVisibleSummary } from './goal-path-visible-summary';
import { resolveTopicPackMaterialIds } from '../topic-pack/topic-pack.service';
import { derivePlannedOutline, deriveTriageHint, type LearnerLoadProfile, type TriageHint } from './path-planning-hints';
import {
  normalizeLearnerLoadProfile,
  resolveLearnerLoadProfileFromCollectedData,
  resolvePrerequisiteCheckResultsFromUnderstanding,
} from './learner-load-profile';
import { selectGoalHistory, RECENT_CONTEXT_LIMIT } from './goal-conversation.context';
import { hasConfirmableProposal } from './goal-proposal-guard';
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

type GeneratedLearningPathResult = {
  id?: string;
  status?: string;
  name?: string;
  [key: string]: unknown;
} | null;

type GoalConversationQueriesHost = {
  updateConversationLifecycle(
    conversationId: string,
    stage: 'understanding' | 'proposing' | 'ready' | 'completed',
    options?: {
      status?: string;
      completedAt?: Date | null;
      learningPathId?: string | null;
      learningPath?: { id: string; status?: string } | null;
      appendMessage?: { role: 'user' | 'ai'; content: string } | Array<{ role: 'user' | 'ai'; content: string }>;
      mutateCollectedData?: (data: Record<string, unknown>) => void;
      expectedRevision?: number;
    }
  ): Promise<boolean>;
  generateLearningPath(
    conversation: unknown,
    aiResponse: unknown,
    systemPromptOverrides?: GoalConversationOptions['systemPromptOverrides']
  ): Promise<GeneratedLearningPathResult>;
};

export async function regeneratePathImpl(this: GoalConversationQueriesHost, 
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
        mutateCollectedData: (currentData: Record<string, unknown>) => {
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
          ? (currentData: Record<string, unknown>) => markGoalTerminal(currentData, 'path_bound')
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
export async function deleteConversationImpl(this: unknown, conversationId: string, userId: string) {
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
export async function getConversationImpl(this: unknown, conversationId: string, userId: string) {
    const conversation = await prisma.goal_conversations.findFirst({
      where: { id: conversationId, userId }
    });

    if (!conversation) {
      throw new Error('对话会话不存在');
    }

    const data = JSON.parse(conversation.collectedData || '{}');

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

    // 可恢复的未完成回合：用户消息已落库（先落库再调模型）但还没有对应的 AI 回复。
    // 优先信 pendingUserTurn 标记；历史存量没有标记时，用「active + 最后一条是 user」兜底，
    // 保证线上已经卡住的老会话刷新后也能看到重试出口，而不是只剩一个用户气泡。
    const conversationMessages = Array.isArray(data.messages) ? data.messages : [];
    const lastMessage = conversationMessages[conversationMessages.length - 1] as { role?: unknown; content?: unknown } | undefined;
    const pendingMarker = (data.pendingUserTurn && typeof data.pendingUserTurn === 'object')
      ? data.pendingUserTurn as { idempotencyKey?: unknown; action?: unknown; at?: unknown }
      : null;
    const pendingTurn = conversation.status !== 'completed'
      && !!lastMessage && lastMessage.role === 'user'
      ? {
          text: String(lastMessage.content || ''),
          ...(typeof pendingMarker?.idempotencyKey === 'string' && pendingMarker.idempotencyKey
            ? { idempotencyKey: pendingMarker.idempotencyKey }
            : {}),
          ...(pendingMarker?.action === 'start' || pendingMarker?.action === 'reply' || pendingMarker?.action === 'regenerate'
            ? { action: pendingMarker.action }
            : {}),
          ...(typeof pendingMarker?.at === 'number' ? { startedAt: pendingMarker.at } : {})
        }
      : null;

    return {
      id: conversation.id,
      description: conversation.description,
      stage: conversation.stage,
      status: conversation.status,
      userVisible,
      messages: conversationMessages,
      pendingTurn,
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
      // 显式挂载列表与专题归属（2026-12-07 / 2026-12-26 Topic Pack v2）：
      // 专题会话在持久化列里合并了包内全池（最多 100 份）与学习者个人资料；恢复会话给前端时
      // 剔除当前包内资料 ID，只回显学习者个人挂载（后续 reply 会自动补回最新包底座，避免包更新后
      // 前端把旧包 ID 当个人上传原样回传）。非专题会话直接透传，零额外查询。
      materialIds: await (async () => {
        const persisted = parseConversationMaterialIds(conversation.materialIds);
        if (!persisted || !conversation.topicPackId) return persisted;
        try {
          const packIds = new Set(await resolveTopicPackMaterialIds(conversation.topicPackId));
          return packIds.size > 0 ? persisted.filter((id) => !packIds.has(id)) : persisted;
        } catch {
          return persisted;
        }
      })(),
      topicPackId: conversation.topicPackId ?? null,
      createdAt: conversation.createdAt,
      completedAt: conversation.completedAt
    };
  }

  /**
   * 快速生成学习路径（跳过对话，用于测试）- 新格式返回
   */
export async function quickGeneratePathImpl(this: GoalConversationQueriesHost, userId: string, params: {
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
    const pathResult = await this.generateLearningPath(mockConversation, {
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
