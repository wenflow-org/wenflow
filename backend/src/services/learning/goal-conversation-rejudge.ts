/**
 * Goal 对话「completed 硬阻断补充说明重判」与确认链路共用段（2026-10-29 抽自 goal-conversation.service）。
 *
 * 为什么单独成文件：死路修复（H-1/H-2、M-10/M-11）新增的 ~240 行（重判全流程 +
 * bindGeneratingPath / kickPathGeneration 确认共用段）顶破了 services-layering 对
 * goal-conversation.service 的基线；抽出来后 service 只保留状态机判断与薄委托调用。
 *
 * 依赖注入约定（与 goal-conversation.lifecycle.ts 同款）：本模块**不 import service**，
 * 用到的 service 私有方法（callAI / saveMessage / updateCollectedData 等）以 deps 回调
 * 由 service 在调用点 `.bind(this)` 注入，避免循环依赖；prisma / logger / 学习服务 /
 * 路径编排器等横切依赖直接 import（与 service 同一模块，单测按同一路径 mock 即可生效）。
 */
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import pathOrchestrator, { GoalPathRequest } from '../../coordinators/path.coordinator';
import {
  isHardBlockResponseTriage,
  resolveResponseTriageFromCollectedData,
  triageGoalResponse,
} from './response-triage';
import {
  buildHardBlockMessage,
  clearGoalTerminal,
  markGoalTerminal,
} from './goal-conversation.exit';
import { getPathCompletionProjection } from './goal-conversation.path-projection';
import { isConfirmableProposal } from './goal-proposal-guard';
import { enforceClarificationGate, type GoalGateResponse } from './goal-clarification-gate';
import learningService from './learning.service';
import type { QuickReply } from '../../skills/goal-conversation';

/** service 侧 GoalConversationOptions 的结构子集（重判链路只读 meta / systemPromptOverrides 并原样透传） */
interface RejudgeConversationOptions {
  meta?: Record<string, number> | null;
  idempotencyKey?: string;
  systemPromptOverrides?: {
    goalAgent?: string;
    pathAgent?: string;
  };
}

/** 会话行的最小结构面（prisma 行天然满足；userId/description 供 D2-04 落最小恢复快照） */
interface ConversationRef {
  id: string;
  userId?: string;
  description?: string | null;
}

/** 模型回合信封的最小结构面（callAI 实际返回更宽的形状，调用点断言收窄仅发生在类型层面） */
interface AiTurnResponse {
  userVisible: string;
  internal?: unknown;
  debug?: { attemptCount?: number } | null;
}

type RejudgeGoalConversation = {
  [key: string]: unknown;
  quickReplies?: Array<QuickReply | string>;
  responseTriage?: unknown;
};

type RejudgeEnvelope = {
  userVisible: string;
  internal: {
    [key: string]: unknown;
    core?: {
      [key: string]: unknown;
      conversationId?: string;
      stage?: string;
      confidence?: number;
      isCompleted?: boolean;
      learningPath?: unknown;
      hardBlocked?: boolean;
      terminalKind?: string | null;
    };
    ext?: {
      [key: string]: unknown;
      goalConversation?: RejudgeGoalConversation;
    };
  };
  runtimeEnvelope?: {
    [key: string]: unknown;
    businessState?: { [key: string]: unknown; phase?: string; isTerminal?: boolean };
  } | null;
};

/**
 * service 以 `.bind(this)` 注入的私有方法集合（避免本模块反向依赖 service）。
 * 参数/返回口径取本模块真正用到的最小面；service 侧更宽的签名在参数双向协变（仓库 strict 关闭）下天然兼容。
 */
export interface GoalConversationRejudgeDeps {
  createGeneratingPlaceholderPath: (conversation: ConversationRef, seedResult: unknown) => Promise<{ id: string }>;
  updateConversationLifecycle: (
    conversationId: string,
    stage: 'understanding' | 'proposing' | 'ready' | 'completed',
    options?: {
      status?: string;
      completedAt?: Date | null;
      learningPathId?: string | null;
      learningPath?: { id: string; status?: string } | null;
      appendMessage?: { role: 'user' | 'ai'; content: string };
      mutateCollectedData?: (data: Record<string, unknown>) => void;
      /** 传值 = revision 条件更新（CAS）；失配返回 false 且不写入（审计 §1.4） */
      expectedRevision?: number;
    }
  ) => Promise<boolean>;
  buildGoalPathRequest: (
    conversation: ConversationRef,
    seedResult: unknown,
    existingPathId?: string,
    systemPromptOverrides?: RejudgeConversationOptions['systemPromptOverrides']
  ) => Promise<GoalPathRequest>;
  callAI: (
    conversationId: string,
    userInput: string,
    isFirst: boolean,
    userId?: string,
    options?: RejudgeConversationOptions,
    callOptions?: { excludeTrailingUserInput?: boolean }
  ) => Promise<unknown>;
  withConversationId: (result: unknown, conversationId: string) => unknown;
  getStructuredOutputValid: (aiResponse: unknown) => boolean;
  throwStructuredOutputInvalid: (result: unknown) => never;
  saveMessage: (
    conversationId: string,
    role: string,
    content: string,
    meta?: Record<string, number> | null,
    extra?: { quickReplies?: unknown; idempotentUserTurn?: boolean; idempotencyKey?: string; idempotencyAction?: string }
  ) => Promise<void>;
  getGoalExt: (internal: unknown) => { quickReplies?: unknown; confirmedProposal?: unknown };
  updateCollectedData: (
    conversationId: string,
    aiResponse: { userVisible: string; internal: unknown; runtimeEnvelope?: unknown }
  ) => Promise<unknown>;
  buildConfirmedResult: (
    conversationId: string,
    data: Record<string, unknown>,
    learningPath: {
      id: string;
      status?: string;
      lifecycle?: string | null;
      canStartLearning?: boolean | null;
    } | null
  ) => unknown;
}

/**
 * 确认链路共用段（2026-10-29 抽取）：建占位路径 → 认领生成 run → 以 revision CAS 把路径
 * 原子绑定到会话。两个调用方：proposing 阶段的 confirmProposal 硬规则、
 * completed 硬阻断会话的补充说明重判通过（rejudgeHardBlockedCompletion）。
 * 返回 bound=false 表示 CAS 失配（并发写赢了自己）：本条占位路径已被本函数删除，不留在用户
 * 可见列表里（#212），调用方只需按最新状态复用赢家路径。
 */
export async function bindGeneratingPath(
  deps: GoalConversationRejudgeDeps,
  input: {
    conversation: ConversationRef;
    data: Record<string, unknown>;
    appendMessage?: { role: 'user' | 'ai'; content: string };
    expectedRevision?: number;
    onBound?: (currentData: Record<string, unknown>) => void;
    systemPromptOverrides?: RejudgeConversationOptions['systemPromptOverrides'];
  }
) {
  const seedResult = {
    userVisible: '',
    internal: {
      core: {
        stage: 'ready',
        confidence: input.data.confidence || 0.9,
        isCompleted: true
      },
      ext: {
        goalConversation: {
          understanding: input.data.understanding || {},
          // 交接声明（prompts/orchestration/goal.yaml 的 pathInRawOutput）把以下键当作
          // skill 原始输出里的物理位置；seed 是确认链路里 skill 输出的替代品。
          confirmedProposal: input.data.confirmedProposal ?? null,
          // structuredData/confidenceScores 只在确有值时落键：写成 `?? null` 会把「skill 没产出
          // 该字段」伪装成「产出为 null」，assembleGoalHandoff 的 skip 诊断（goal-conversation
          // .service 的 warn）随之静默——缺值就照实报缺，由消费方回退旧的直连字段。
          ...(input.data.structuredData != null ? { structuredData: input.data.structuredData } : {}),
          ...(input.data.confidenceScores != null ? { confidenceScores: input.data.confidenceScores } : {}),
          nextQuestions: [],
          collected: input.data.collected || {}
        }
      }
    }
  };

  const placeholderPath = await deps.createGeneratingPlaceholderPath(input.conversation, seedResult);
  let runId: string | null = null;
  try {
    // D2-04：core run 认领即落最小 inputSnapshot（与占位路径同一确认链路、先于 CAS 绑定）。
    // 此前 inputSnapshot 只在后台 job 真正开始执行时才写；若进程在「CAS 绑定成功 → job 启动」
    // 窗口崩溃，租约恢复读到 inputSnapshot=null，canAutoReplace=false，只会把占位标 failed 而
    // 不会自动重建，会话却已 completed/path_bound。最小快照足以让恢复链走自动替换。
    const understanding = input.data.understanding && typeof input.data.understanding === 'object'
      ? input.data.understanding as Record<string, unknown>
      : {};
    const snapshotDescription = typeof input.conversation.description === 'string' && input.conversation.description.trim()
      ? input.conversation.description
      : (typeof understanding.surface_goal === 'string' ? understanding.surface_goal : '');
    runId = await learningService.claimPathCoreGeneration(placeholderPath.id, null, {
      inputSnapshot: {
        sourceConversationId: input.conversation.id,
        userId: typeof input.conversation.userId === 'string' ? input.conversation.userId : '',
        description: snapshotDescription,
        createdPlaceholder: true,
      },
    });

    // 原子确认（审计 §1.4）：以 revision 条件把「确认权 + 占位路径」一次性绑定；
    // 并发/重试的落败方 CAS 失配：不写库、不推进对话。
    const bound = await deps.updateConversationLifecycle(input.conversation.id, 'completed', {
      status: 'completed',
      completedAt: new Date(),
      learningPathId: placeholderPath.id,
      learningPath: { id: placeholderPath.id, status: 'generating' },
      ...(input.appendMessage ? { appendMessage: input.appendMessage } : {}),
      ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
      // 路径终局与 learningPathId 同笔事务落库：读侧不再用「有没有路径」猜终局语义。
      // 落败方 CAS 失配时整笔事务回滚，终局标记不会残留。
      mutateCollectedData: (data) => {
        markGoalTerminal(data, 'path_bound');
        input.onBound?.(data);
      },
    });

    if (!bound) {
      await discardLosingPlaceholder(placeholderPath.id, runId, '并发确认，本条占位路径作废');
      return { bound, placeholderPath: null, runId: null, seedResult };
    }

    return { bound, placeholderPath, runId, seedResult };
  } catch (error) {
    // D2-04：占位已创建后的任何异常（claim 失败 / CAS 写库失败等）都要清理，不能留下
    // 无 active run 指针或无人绑定的「生成中」占位；清理失败才退回标 failed。
    await discardLosingPlaceholder(placeholderPath.id, runId, '确认绑定失败，占位路径作废');
    throw error;
  }
}

/**
 * 作废并发确认落败方的占位路径（#212）。
 *
 * 落败方的占位路径从未被任何会话/学习会话引用，也没有 kick 过生成，直接删除即可；
 * `path_generation_runs` / `milestones` 由 learning_paths 的 ON DELETE CASCADE 一并清掉，
 * 否则它会以 `failed` 占位（标题「个性化学习路径」）出现在用户路径列表里，点重试还会
 * 在同一目标下再造一条真路径。
 *
 * 删除失败时退回旧行为（标 failed）：至少不让带 processing run 的生成中占位被
 * recoverStaleGeneratingPaths 恢复成一条没人要的真路径。
 */
async function discardLosingPlaceholder(pathId: string, runId: string | null, reason = '并发确认，本条占位路径作废'): Promise<void> {
  try {
    await prisma.learning_paths.delete({ where: { id: pathId } });
  } catch (error) {
    logger.warn('[goal-conversation] 占位路径删除失败，退回标记失败', {
      pathId,
      reason,
      error: String(error),
    });
    if (runId) {
      await learningService
        .markActiveGenerationFailed(pathId, new Error(reason), runId)
        .catch(() => undefined);
    }
  }
}

/**
 * 确认链路共用段：绑定成功后异步跑 Path 生成（失败回调作废占位路径，供 markActiveGenerationFailed 兜底）。
 *
 * #175 实例 1：`buildGoalPathRequest` 原先直接写在 `runGoalAsync` 的**实参展开**里，
 * 因此先于 `runGoalAsync` 求值——它一抛错就逃出本函数：`onError` 只覆盖异步运行失败，
 * 调用方的 catch 又只 rethrow，于是留下「会话已 completed + 路径停在 generating」，
 * 用户拿到 500 并要等 5 分钟租约过期才被 `recoverStaleGeneratingPaths` 兜住。
 * 现把「准备请求」与「投递」一起纳入 try：准备阶段失败就**就地**把该 run 标失败
 * （`markActiveGenerationFailed` 按 activeRunId 幂等/fenced，可安全重入），
 * 让路径立刻落到 failed + 可重试文案，而不是靠租约兜底。
 */
export async function kickPathGeneration(
  deps: GoalConversationRejudgeDeps,
  input: {
    conversation: ConversationRef;
    seedResult: unknown;
    pathId: string;
    runId: string;
    systemPromptOverrides?: RejudgeConversationOptions['systemPromptOverrides'];
  }
) {
  type GoalPathRequest = Awaited<ReturnType<GoalConversationRejudgeDeps['buildGoalPathRequest']>> & {
    generationRunId: string;
    createdPlaceholder: boolean;
  };
  let request: GoalPathRequest;
  try {
    request = {
      ...(await deps.buildGoalPathRequest(
        input.conversation,
        input.seedResult,
        input.pathId,
        input.systemPromptOverrides
      )),
      generationRunId: input.runId,
      createdPlaceholder: true
    };
  } catch (prepareError) {
    logger.error('硬规则触发：路径生成请求准备失败，就地置该 run 为失败', {
      conversationId: input.conversation.id,
      pathId: input.pathId,
      error: String(prepareError)
    });
    await learningService.markActiveGenerationFailed(input.pathId, prepareError, input.runId);
    return;
  }

  pathOrchestrator.runGoalAsync(request, {
    failureAction: { type: 'markActiveGenerationFailed', pathId: input.pathId, runId: input.runId },
  });
}

/**
 * completed 硬阻断会话的补充说明重判（2026-10-29 H-1/H-2、M-10/M-11 修复）。
 *
 * 背景：确认被分诊硬阻断后会话强制 completed，旧逻辑对后续 /reply 一律 0 秒重放同一段
 * 拒绝文案（buildCompletedConversationResult 短路，新消息不被读取、库中零痕迹），而文案却
 * 承诺「补充说明后我会重新判断」——用户做无用功后死路。本方法让承诺成真：
 *   1. 新消息照常入对话（用户补充 + 模型回合都落库）；
 *   2. 模型按「原目标 + 补充说明」重新提取 understanding，updateCollectedData 内重算分诊；
 *   3. 仍硬阻断 → 返回更新后的拒绝文案（明说重判仍不通过，建议换知识型框架重开对话）；
 *      硬阻断解除 → 重新打开会话。本轮有可确认提案就进入 proposing，否则继续澄清。
 *      之后由用户确认，本轮补充说明不触发路径生成。
 *
 * 返回 null = 不适用重判（存档分诊非硬阻断），调用方回落既有 completed 行为（不回归）。
 * 与 proposing 确认分支「不允许再次确认放行」的关系：那条规则拦的是对同一份旧证据的重复
 * 确认动作，这里重判的是用户补充后的新证据，二者不冲突。
 */
export async function rejudgeHardBlockedCompletion(
  deps: GoalConversationRejudgeDeps,
  conversation: { id: string; collectedData: string | null; learningPathId: string | null },
  userReply: string,
  userId: string,
  options?: RejudgeConversationOptions
): Promise<RejudgeEnvelope | null> {
  const data = JSON.parse(conversation.collectedData || '{}');
  const storedTriage = resolveResponseTriageFromCollectedData(data);
  if (!isHardBlockResponseTriage(storedTriage, data.understanding)) {
    return null;
  }

  logger.info('[goal-conversation] 硬阻断会话收到补充说明，重新分诊', {
    conversationId: conversation.id,
    userId,
    replyPreview: userReply.slice(0, 40),
  });

  // 用户补充说明**先落库再调模型**（#160：落库与调用解耦，callAI 非结构化失败也不丢这一轮输入）。
  // 本条已在历史里，故 callAI 侧传 excludeTrailingUserInput 把它剔出上下文，避免重复喂入；
  // 失败重试由 saveMessage 的回合级幂等（pendingUserTurn）护栏挡住重复写入。
  await deps.saveMessage(conversation.id, 'user', userReply, options?.meta, {
    idempotentUserTurn: true,
    ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
    idempotencyAction: 'reply'
  });

  const aiResponse = (await deps.callAI(conversation.id, userReply, false, userId, options, {
    excludeTrailingUserInput: true
  })) as AiTurnResponse;
  const responseWithConversationId = enforceClarificationGate(
    deps.withConversationId(aiResponse, conversation.id) as GoalGateResponse,
    { conversationId: conversation.id, requireContract: data.clarificationContractVersion === 1 },
  );

  if (!deps.getStructuredOutputValid(aiResponse)) {
    // 用户补充说明已落库（上方），AI 回复不落库 → 422 恢复信封刷新后仍不丢（与普通回合同款兜底）
    logger.warn('[goal-conversation] 硬阻断重判结构化输出失败，状态未更新', {
      conversationId: conversation.id,
      userId,
      attemptCount: aiResponse?.debug?.attemptCount || 0
    });
    deps.throwStructuredOutputInvalid(responseWithConversationId);
  }

  // 模型回合追加进对话（补充说明已在上方落库，不再重复写）
  await deps.saveMessage(conversation.id, 'ai', responseWithConversationId.userVisible, null, { quickReplies: deps.getGoalExt(responseWithConversationId.internal).quickReplies });

  // 持久化更新后的 understanding，并重算落库分诊结论（updateCollectedData 内重算 RESPONSE_TRIAGE_KEY）
  await deps.updateCollectedData(conversation.id, responseWithConversationId);

  // 重读最新状态做重判（与落库口径一致：understanding / responseTriage 都取刚写入的值）
  const latest = await prisma.goal_conversations.findUnique({ where: { id: conversation.id } });
  if (!latest) {
    throw new Error('对话会话不存在');
  }
  const latestData = JSON.parse(latest.collectedData || '{}');

  // 幂等护栏：重判期间路径已被并发写绑定（另一条补充说明的赢家）→ 复用已有路径，不再建第二条
  if (latest.learningPathId) {
    const boundPath = await getPathCompletionProjection(latest.learningPathId);
    return deps.buildConfirmedResult(
      conversation.id,
      latestData,
      boundPath
        ? {
            id: boundPath.id,
            status: boundPath.status,
            lifecycle: boundPath.lifecycle,
            canStartLearning: boundPath.canStartLearning,
          }
        : null
    ) as RejudgeEnvelope;
  }

  const rejudgedTriage = resolveResponseTriageFromCollectedData(latestData)
    || triageGoalResponse(latestData.understanding || {});
  if (isHardBlockResponseTriage(rejudgedTriage, latestData.understanding)) {
    const rejudgedMessage = buildHardBlockMessage(rejudgedTriage, { rejudged: true });
    // 仍被拦：恢复终态语义（stage 列写回 completed，status 保持 completed），返回更新后的拒绝文案。
    // #213：这段文案必须落库——此前只进返回值，GET 会按初判重建另一段文案，重载后「结论不变」这句
    // 凭空消失，用户以为补充说明没被读到。历史里紧邻的那条 ai 是模型原始回合（平台并不把原文交给用户），
    // 用拒绝文案就地取代它，保持「user 补充 → ai 结论」的回合形状。
    await deps.updateConversationLifecycle(conversation.id, 'completed', {
      status: 'completed',
      mutateCollectedData: (data) => {
        markGoalTerminal(data, 'hard_blocked');
        const messages = Array.isArray(data.messages) ? (data.messages as Array<Record<string, unknown>>) : [];
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const role = messages[i]?.role;
          if (role !== 'ai' && role !== 'assistant') continue;
          messages[i] = { ...messages[i], content: rejudgedMessage };
          data.messages = messages;
          return;
        }
        messages.push({ role: 'ai', content: rejudgedMessage, time: new Date().toISOString() });
        data.messages = messages;
      },
    });
    logger.info('[goal-conversation] 硬阻断重判仍不通过', {
      conversationId: conversation.id,
      mode: rejudgedTriage.mode,
      confidence: rejudgedTriage.confidence
    });
    return {
      userVisible: rejudgedMessage,
      internal: {
        core: {
          conversationId: conversation.id,
          stage: 'completed' as const,
          confidence: latestData.confidence || 0,
          isCompleted: true,
          learningPath: null,
          // 与 buildHardBlockResult 同口径（2026-11-05 UX 审计 P0）：重判仍被拦也是
          // 「completed 且无路径」终局，缺此标记前端会把它当普通完成弹「路径已创建」
          // 假成功——这正是阻断卡引导的「回复补充说明重判」退路上，不可漏。
          hardBlocked: true,
          terminalKind: 'hard_blocked' as const,
        },
        ext: {
          goalConversation: {
            understanding: latestData.understanding || {},
            nextQuestions: [] as string[],
            quickReplies: [] as string[],
            collected: latestData.collected || {},
            responseTriage: rejudgedTriage
          }
        }
      }
    };
  }

  // 补充说明不是确认。只有本轮产出的可用提案能进入下一次确认，旧目标的提案应失效。
  const goalExt = deps.getGoalExt(responseWithConversationId.internal) as RejudgeGoalConversation;
  const proposal = isConfirmableProposal(goalExt.confirmedProposal) ? goalExt.confirmedProposal : null;
  const stage = proposal ? 'proposing' : 'understanding';
  await deps.updateConversationLifecycle(conversation.id, stage, {
    status: 'active',
    completedAt: null,
    mutateCollectedData: (currentData) => {
      currentData.stage = stage;
      currentData.confirmedProposal = proposal;
      clearGoalTerminal(currentData);
    },
  });
  return {
    ...responseWithConversationId,
    internal: {
      ...responseWithConversationId.internal,
      core: {
        ...responseWithConversationId.internal.core, conversationId: conversation.id,
        stage, isCompleted: false, hardBlocked: false, learningPath: null, terminalKind: null,
      },
      ext: {
        ...responseWithConversationId.internal.ext,
        goalConversation: { ...goalExt, confirmedProposal: proposal, responseTriage: rejudgedTriage },
      },
    },
    runtimeEnvelope: responseWithConversationId.runtimeEnvelope ? {
      ...responseWithConversationId.runtimeEnvelope,
      businessState: { ...responseWithConversationId.runtimeEnvelope.businessState, phase: stage, isTerminal: false },
    } : undefined,
  };
}
