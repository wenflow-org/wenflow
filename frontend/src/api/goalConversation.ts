import api, { AI_REQUEST_TIMEOUT } from '@/utils/api';
import { streamSsePost } from '@/utils/sse';
// 共享 DTO 单源在 @wenflow/contracts；本模块只保留请求封装与流式回调。
import type {
  GoalConversationEnvelope,
  GoalConversationApiResponse,
  GoalConversationContextMode,
  GoalStreamAction,
  SseDeltaEventPayload,
  SseErrorEventPayload,
  SseFinalEventPayload,
} from '@wenflow/contracts';

export type {
  GoalUnderstanding,
  GoalRuntimeEnvelope,
  GoalTerminalKind,
  GoalConversationEnvelope,
  GoalConversationApiResponse,
  GoalConversationContextMode,
  GoalStreamAction,
} from '@wenflow/contracts';

interface GoalConversationRequestOptions {
  contextMode?: GoalConversationContextMode;
  confirmProposal?: boolean;
  /**
   * 显式挂载资料 id 列表（资料跟路径生成走）：undefined=未声明；数组（含 []）=显式口径
   * ——路径生成只使用这些资料，[] 表示零注入。整包覆盖会话挂载列表。
   */
  materialIds?: string[];
  /**
   * 专题包 id（仅 start 生效，兼容保留）：Web 端不再上送，会话归属由服务端解析。
   * 会话落库后由服务端记住，后续回合无需再传。
   */
  topicPackId?: string;
  /**
   * 入口链接上的专题 slug / 口令（学习者对专题无感，仅 start 生效）：原样透传 URL 上的
   * ?topic= / ?code=，由服务端解析会话归属；解析不出 = 普通会话，前端不展示任何专题界面。
   */
  topicSlug?: string;
  topicCode?: string;
  /** 回合幂等键：SSE 断线回退非流式时复用同一 key，避免服务端重复调用模型 */
  idempotencyKey?: string;
}

function idempotencyHeaders(idempotencyKey?: string): Record<string, string> | undefined {
  const key = idempotencyKey?.trim();
  return key ? { 'Idempotency-Key': key } : undefined;
}

export async function startGoalConversation(
  text: string,
  options: GoalConversationRequestOptions = {}
): Promise<GoalConversationEnvelope> {
  const headers = idempotencyHeaders(options.idempotencyKey);
  const response = await api.post('/goal-conversation/start', {
    input: { text },
    contextMode: options.contextMode || 'recent',
    ...(options.materialIds !== undefined ? { materialIds: options.materialIds } : {}),
    ...(options.topicPackId ? { topicPackId: options.topicPackId } : {}),
    ...(options.topicSlug ? { topicSlug: options.topicSlug } : {}),
    ...(options.topicCode ? { topicCode: options.topicCode } : {}),
  }, { timeout: AI_REQUEST_TIMEOUT, ...(headers ? { headers } : {}) }) as GoalConversationApiResponse;

  return response.data;
}

export async function replyGoalConversation(
  conversationId: string,
  text: string,
  options: GoalConversationRequestOptions = {}
): Promise<GoalConversationEnvelope> {
  const headers = idempotencyHeaders(options.idempotencyKey);
  const response = await api.post(`/goal-conversation/${conversationId}/reply`, {
    input: { text },
    contextMode: options.contextMode || 'recent',
    confirmProposal: options.confirmProposal === true,
    ...(options.materialIds !== undefined ? { materialIds: options.materialIds } : {}),
  }, { timeout: AI_REQUEST_TIMEOUT, ...(headers ? { headers } : {}) }) as GoalConversationApiResponse;

  return response.data;
}

export async function getGoalConversation(conversationId: string): Promise<GoalConversationEnvelope> {
  const response = await api.get(`/goal-conversation/${conversationId}`) as GoalConversationApiResponse;

  return response.data;
}

export async function regenerateGoalConversation(
  conversationId: string,
  adjustments?: string,
  options: { idempotencyKey?: string } = {}
): Promise<GoalConversationEnvelope> {
  const headers = idempotencyHeaders(options.idempotencyKey);
  const response = await api.post(`/goal-conversation/${conversationId}/regenerate`, {
    input: { text: adjustments || '' },
    adjustments
  }, { timeout: AI_REQUEST_TIMEOUT, ...(headers ? { headers } : {}) }) as GoalConversationApiResponse;

  return response.data;
}

/**
 * SSE 流式 Goal 请求（start/reply/regenerate 共用）。
 * goal skill 为 JSON 输出：不产生 delta，final 事件携带完整 envelope。
 * 失败时 reject，错误对象携带来源标记（transport=true 可安全回退非流式；
 * serverError=true 为服务端业务失败；422 恢复信封在 error.data）。
 */

/** 流式回调：后端 SSE 每收到一个 delta（模型输出 token 流）时触发。
    goal skill 为 JSON 输出，delta 为原始模型文本；最终以 final envelope 为准。 */
export interface GoalStreamHandlers {
  onDelta?: (text: string) => void;
  /** 逻辑重试重新生成时触发：客户端清空已流式显示的半截文本，避免新旧拼接 */
  onRestart?: () => void;
  /** 服务端心跳注释行到达（传输层活动，喂上层停滞看门狗） */
  onActivity?: () => void;
  /** start 在落完用户消息后先推的会话 id 事件：前端立即写 URL，刷新/断网也能回到会话 */
  onConversation?: (conversationId: string) => void;
  signal?: AbortSignal;
  idempotencyKey?: string;
}

async function streamGoalRequest(
  action: GoalStreamAction,
  conversationId: string | null,
  payload: { text?: string; contextMode?: GoalConversationContextMode; confirmProposal?: boolean; adjustments?: string; materialIds?: string[]; topicPackId?: string; topicSlug?: string; topicCode?: string },
  handlers: GoalStreamHandlers = {}
): Promise<GoalConversationEnvelope> {
  const { onDelta, onRestart, onActivity, signal, idempotencyKey } = handlers;
  const { onConversation } = handlers;
  const url = action === 'start'
    ? '/goal-conversation/start'
    : `/goal-conversation/${conversationId}/${action === 'reply' ? 'reply' : 'regenerate'}`;
  const body: Record<string, unknown> = {};
  if (payload.text !== undefined) {
    body.input = { text: payload.text };
    body.contextMode = payload.contextMode || 'recent';
  }
  if (payload.confirmProposal === true) body.confirmProposal = true;
  if (payload.materialIds !== undefined) body.materialIds = payload.materialIds;
  if (payload.topicPackId) body.topicPackId = payload.topicPackId;
  if (payload.topicSlug) body.topicSlug = payload.topicSlug;
  if (payload.topicCode) body.topicCode = payload.topicCode;
  if (payload.adjustments !== undefined) body.adjustments = payload.adjustments;

  return new Promise<GoalConversationEnvelope>((resolve, reject) => {
    let envelope: GoalConversationEnvelope | null = null;
    let receivedAnything = false;
    let serverError: { code?: string; status?: number; message: string; data?: unknown; details?: unknown } | null = null;
    let settled = false;
    const settleReject = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const headers = idempotencyHeaders(idempotencyKey);
    streamSsePost(url, body, {
      signal,
      onActivity,
      ...(headers ? { headers } : {}),
      // 空闲窗放宽到 5 分钟：sse.ts 的空闲超时修复接线后此参数首次真实生效，而目标回合
      // （尤其首条消息触发规划）出首个字节可以远超 60s——按默认会误杀慢回合。服务端 15s
      // 心跳注释行经 onActivity 喂上层看门狗后，此处只兜「连心跳都断了」的真死连接；
      // 连接阶段另有 sse.ts 的 30s 连接超时兜底（请求未达服务端的黑洞场景，#129）。
      idleTimeoutMs: 300_000,
      onEvent: (event, data) => {
        if (event === 'conversation') {
          const earlyId = (data as { conversationId?: unknown } | null)?.conversationId;
          if (typeof earlyId === 'string' && earlyId) onConversation?.(earlyId);
        } else if (event === 'final') {
          receivedAnything = true;
          const finalPayload = data as SseFinalEventPayload<GoalConversationEnvelope> | null;
          envelope = finalPayload?.data || (finalPayload as GoalConversationEnvelope | null);
        } else if (event === 'delta') {
          // 模型输出 token 流：实时上屏（渐进渲染），final 到达后以 envelope 为准替换
          receivedAnything = true;
          const deltaPayload = data as SseDeltaEventPayload | null;
          if (typeof deltaPayload?.text === 'string') onDelta?.(deltaPayload.text);
        } else if (event === 'restart') {
          receivedAnything = true;
          onRestart?.();
        } else if (event === 'error') {
          receivedAnything = true;
          // 恢复信封**只在 422/结构化输出错误**时成立（对齐后端 `resolveGoalError`）。
          // 其余错误（如 409 路径变更冲突）的 data 是 `{ details }` 这类业务细节：若把它当恢复
          // 信封喂给 `applyEnvelope`，会按"缺字段"把目标对话重置、且不弹任何提示（18 号复核报告 P1-6）。
          const errorPayload = data as SseErrorEventPayload | null;
          const isRecoveryEnvelope = errorPayload?.status === 422 || errorPayload?.code === 'STRUCTURED_OUTPUT_INVALID';
          const errorData = errorPayload?.data as { details?: unknown } | undefined;
          serverError = {
            code: errorPayload?.code,
            status: errorPayload?.status,
            message: errorPayload?.message || '处理失败',
            data: isRecoveryEnvelope ? errorPayload?.data : undefined,
            details: errorData?.details
          };
        }
      }
    }).then(
      () => {
        if (settled) return;
        settled = true;
        if (envelope) resolve(envelope);
        else if (serverError) {
          reject(Object.assign(new Error(serverError.message), {
            code: serverError.code,
            status: serverError.status,
            recoveryEnvelope: serverError.data,
            conflictDetails: serverError.details,
            serverError: true
          }));
        } else {
          // 流正常结束却没有 final（代理截断/连接中断/服务端异常收尾）：按传输层失败处理，
          // 让调用方用同一幂等键回退非流式重放，而不是当成业务失败/卡在等待态。
          reject(Object.assign(new Error('未收到最终结果'), { transport: true }));
        }
      },
      (error) => {
        if (serverError && !settled) {
          // 已收到服务端带内业务错误（如 422 恢复信封/409 冲突）后连接才断：业务结论优先，
          // 绝不能当传输层失败再回落重发（会重复调用模型）。
          settleReject(Object.assign(new Error(serverError.message), {
            code: serverError.code,
            status: serverError.status,
            recoveryEnvelope: serverError.data,
            conflictDetails: serverError.details,
            serverError: true,
            ...(receivedAnything ? { partialStream: true } : {})
          }));
          return;
        }
        const e = error as { partialStream?: boolean; transport?: boolean; serverError?: boolean; cancelled?: boolean };
        if (receivedAnything) e.partialStream = true;
        // 收到过 delta/心跳后断流同样可安全回退：服务端按幂等键重放/续等同一回合（不重复调模型）。
        // 仅服务端带内业务错误（serverError）与主动取消（cancelled）不回落。
        if (!e.serverError && !e.cancelled) e.transport = true;
        settleReject(error);
      }
    );
  });
}

export async function streamStartGoalConversation(
  text: string,
  options: GoalConversationRequestOptions = {},
  handlers: GoalStreamHandlers = {}
): Promise<GoalConversationEnvelope> {
  return streamGoalRequest('start', null, {
    text,
    contextMode: options.contextMode,
    materialIds: options.materialIds,
    topicPackId: options.topicPackId,
    topicSlug: options.topicSlug,
    topicCode: options.topicCode
  }, handlers);
}

export async function streamReplyGoalConversation(
  conversationId: string,
  text: string,
  options: GoalConversationRequestOptions = {},
  handlers: GoalStreamHandlers = {}
): Promise<GoalConversationEnvelope> {
  return streamGoalRequest('reply', conversationId, {
    text,
    contextMode: options.contextMode,
    confirmProposal: options.confirmProposal,
    materialIds: options.materialIds
  }, handlers);
}

export async function streamRegenerateGoalConversation(
  conversationId: string,
  adjustments?: string,
  handlers: GoalStreamHandlers = {}
): Promise<GoalConversationEnvelope> {
  return streamGoalRequest('regenerate', conversationId, { adjustments }, handlers);
}

export async function deleteGoalConversation(conversationId: string): Promise<void> {
  await api.delete(`/goal-conversation/${conversationId}`);
}
