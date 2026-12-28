/**
 * SSE 事件契约（类型层，运行时零依赖）。
 *
 * 覆盖 ai-teaching 课堂回合与 goal-conversation 目标对话实际下发的事件：
 *   delta / restart / progress / judgement / final / done / error（以及默认 message）。
 *
 * 服务端实现：
 * - backend/src/routes/ai-teaching.routes.helpers.ts `writeSseEvent`
 * - backend/src/routes/goal-conversation.ts `writeSseEvent`
 * 客户端解析：
 * - frontend/src/utils/sse.ts `streamSsePost`（data 优先 JSON.parse，失败保留原文）
 *
 * 注意：`final` 的载荷按端点而异——部分端点整包即业务数据，部分端点外包一层 `{ data }`。
 * 消费方必须先从 `unknown` 收窄，不能假定统一信封。
 */

import type { StudentBoardPayload } from './ai-teaching.types';

/** 已识别的 SSE 事件名（后端还可能下发未列出的自定义事件，按 `message` 兜底）。 */
export type SseEventName =
  | 'delta'
  | 'restart'
  | 'progress'
  | 'judgement'
  | 'conversation'
  | 'board'
  | 'final'
  | 'done'
  | 'error'
  | 'message';

/** 模型增量输出（教学/目标对话文本逐段推送）。 */
export interface SseDeltaEventPayload {
  text: string;
}

/** 模型输出中断后从头重试。 */
export interface SseRestartEventPayload {
  attempt: number;
}

/** 编排层阶段提示（如补充材料联网检索：「正在查阅外部资料」）。 */
export interface SseProgressEventPayload {
  stage: 'searching' | 'fusing' | 'reading-link' | string;
  topic: string;
}

/** 会话已落库的早期通知（goal start）：前端收到即写 URL，刷新后仍能回到会话。 */
export interface SseConversationEventPayload {
  conversationId: string;
}

/** 检查点代码裁决（ai-teaching `/checkpoints/:id/submit/stream` 的前奏事件）。 */
export interface SseCheckpointJudgement {
  passed: boolean;
  judgedBy: string;
  detail: string | null;
}

/**
 * judgement 事件载荷：当前服务端直接下发 `{ passed, judgedBy, detail }`；
 * 历史/包装形态可能是 `{ judgement: {...} }`，消费方两种都要兼容。
 */
export type SseJudgementEventPayload =
  | SseCheckpointJudgement
  | { judgement: SseCheckpointJudgement };

/**
 * final 事件载荷：通常为 `{ data: <业务数据> }` 或业务数据整包。
 * 泛型参数用于调用方标注期望的业务 DTO。
 */
export interface SseFinalEventPayload<T = unknown> {
  data?: T;
  [key: string]: unknown;
}

/** 兼容 `{ data: T }` 包装与裸包 `T` 两种端点形状（ai-teaching 裸包，goal-conversation 包装）。 */
export type SseFinalEnvelope<T = unknown> = SseFinalEventPayload<T> | T;

/** error 事件载荷（HTTP 已提交后的带内错误；422 恢复信封随 `data` 下发）。 */
export interface SseErrorEventPayload {
  status?: number;
  code?: string;
  message?: string;
  data?: unknown;
  [key: string]: unknown;
}

/** 异步生成式白板就绪事件（ai-teaching 首轮/增量白板在 final 解锁输入框后异步推送）。 */
export interface SseBoardEventPayload {
  board: StudentBoardPayload | null;
  sessionId?: string;
  taskId?: string;
}

/** done 事件载荷为空对象。 */
export type SseDoneEventPayload = Record<string, never>;

/** 默认 message 事件：JSON.parse 成功时为对象/值，失败时保留原始字符串。 */
export type SseMessageEventPayload = unknown;

/** 事件名 → 载荷类型映射（供判别联合与消费方收窄使用）。 */
export interface SseEventPayloadMap {
  delta: SseDeltaEventPayload;
  restart: SseRestartEventPayload;
  progress: SseProgressEventPayload;
  judgement: SseJudgementEventPayload;
  conversation: SseConversationEventPayload;
  board: SseBoardEventPayload;
  final: SseFinalEventPayload;
  done: SseDoneEventPayload;
  error: SseErrorEventPayload;
  message: SseMessageEventPayload;
}

/** 带事件名的判别联合（适合事件队列/日志回放）。 */
export type SseEvent = {
  [K in keyof SseEventPayloadMap]: { event: K; data: SseEventPayloadMap[K] };
}[keyof SseEventPayloadMap];

/** 按事件名取载荷类型；未知事件回退为 `unknown`。 */
export type SseEventPayload<K extends string = SseEventName> =
  K extends keyof SseEventPayloadMap ? SseEventPayloadMap[K] : unknown;

/** 解析后的 SSE 数据：JSON 解析成功为对象/值，失败为原始字符串。 */
export type SseDecodedPayload = unknown;
