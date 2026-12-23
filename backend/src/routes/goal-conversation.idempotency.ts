/**
 * Goal conversation 幂等协调器（in-flight + 短窗口重放）。
 *
 * 解决 SSE 流式回合在断线/超时后，前端自动回退非流式 POST 导致同一回合
 * 触发两次完整 LLM 调用与重复落库的问题。
 * 同一个 (userId, action, conversationId, idempotencyKey) 在有效窗口内：
 * - 仍在执行时：直接复用同一个 in-flight Promise（不重复调模型）
 * - 已完成时：直接返回缓存结果
 * - 失败时：立即驱逐，允许用户显式重试
 */

export type GoalIdempotentAction = 'start' | 'reply' | 'regenerate';

interface IdempotencyEntry<T = unknown> {
  createdAt: number;
  inFlight?: Promise<T>;
  result?: T;
}

const GOAL_IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;
const GOAL_IDEMPOTENCY_MAX_ENTRIES = 2000;
const GOAL_IDEMPOTENCY_KEY_MAX_CHARS = 128;

const goalIdempotencyStore = new Map<string, IdempotencyEntry<unknown>>();

function buildGoalIdempotencyCompositeKey(params: {
  userId: string;
  action: GoalIdempotentAction;
  conversationId?: string | null;
  idempotencyKey: string;
}): string {
  return `${params.userId}:${params.action}:${params.conversationId || 'start'}:${params.idempotencyKey}`;
}

/** 该幂等键对应的回合是否仍在执行（GET 恢复快照据此区分「仍在生成」与「已失败」）。 */
export function isGoalTaskInFlight(params: {
  userId: string;
  action: GoalIdempotentAction;
  conversationId?: string | null;
  idempotencyKey?: string;
}): boolean {
  const key = params.idempotencyKey?.trim();
  if (!key) return false;
  return Boolean(goalIdempotencyStore.get(buildGoalIdempotencyCompositeKey({ ...params, idempotencyKey: key }))?.inFlight);
}

export function readGoalIdempotencyKey(rawHeader: unknown): string | undefined {
  if (typeof rawHeader !== 'string') return undefined;
  const trimmed = rawHeader.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, GOAL_IDEMPOTENCY_KEY_MAX_CHARS);
}

function pruneStore(now: number): void {
  for (const [k, entry] of goalIdempotencyStore.entries()) {
    if (!entry.inFlight && now - entry.createdAt >= GOAL_IDEMPOTENCY_TTL_MS) {
      goalIdempotencyStore.delete(k);
    }
  }
  while (goalIdempotencyStore.size >= GOAL_IDEMPOTENCY_MAX_ENTRIES) {
    const oldestKey = goalIdempotencyStore.keys().next().value;
    if (!oldestKey) break;
    goalIdempotencyStore.delete(oldestKey);
  }
}

export async function runIdempotentGoalTask<T>(
  params: {
    userId: string;
    action: GoalIdempotentAction;
    conversationId?: string | null;
    idempotencyKey?: string;
  },
  task: () => Promise<T>
): Promise<T> {
  const key = params.idempotencyKey?.trim();
  if (!key) {
    return task();
  }

  const now = Date.now();
  const compositeKey = buildGoalIdempotencyCompositeKey({ ...params, idempotencyKey: key });
  const existing = goalIdempotencyStore.get(compositeKey);
  if (existing) {
    if (existing.inFlight) {
      return existing.inFlight as Promise<T>;
    }
    if (now - existing.createdAt < GOAL_IDEMPOTENCY_TTL_MS && 'result' in existing) {
      return existing.result as T;
    }
    goalIdempotencyStore.delete(compositeKey);
  }

  pruneStore(now);

  const entry: IdempotencyEntry<T> = { createdAt: now };
  const promise = (async () => {
    try {
      const result = await task();
      entry.result = result;
      entry.inFlight = undefined;
      return result;
    } catch (error) {
      goalIdempotencyStore.delete(compositeKey);
      throw error;
    }
  })();

  entry.inFlight = promise;
  goalIdempotencyStore.set(compositeKey, entry);
  return promise;
}

export function clearGoalIdempotencyCache(): void {
  goalIdempotencyStore.clear();
}
