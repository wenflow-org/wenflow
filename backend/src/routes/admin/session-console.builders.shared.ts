export const TERMINAL_TEACHING_STATUSES = new Set(['completed', 'failed', 'timeout', 'superseded', 'discarded', 'finalization_failed']);

export function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

export interface ConsoleMessage {
  role: 'user' | 'assistant';
  content: string;
  time: string | null;
  /** 课堂视觉产物（2026-11-24）：此前控制台只回传文字，运营在座舱里看不到老师当时摆的图。
   *  侧表消息原本就有 figures/diagrams；这里只在存在时透传，旧会话/纯文字消息形状不变。 */
  figures?: unknown[];
  diagrams?: unknown[];
  /** 检查点作答消息的归属 id（2026-12-08 外部走查 P0-2）：座舱据此把「我的答案：…」配回具体题目。
   *  不透传时座舱只能按时间邻近猜，重问后会张冠李戴。仅在消息上有时透传。 */
  checkpointId?: string;
}

export function normalizeRole(role: string | null | undefined): 'user' | 'assistant' {
  const value = String(role || '').toLowerCase();
  return value === 'assistant' || value === 'ai' || value === 'teacher' ? 'assistant' : 'user';
}

/** teaching_sessions.messages → {role,content,time}（只保留最近 limit 条）
 *
 *  两种形态都要吃（2026-10-11 走查）：本文件两个 builder 都先调 hydrateTeachingSessionMessages，
 *  侧表有行时 messages 已被覆写成**解析好的数组**，旧会话仍是 JSON 字符串。
 *  只按字符串解析时 `JSON.parse(数组)` 抛错并被兜底吞成 []，于是侧表权威的会话课堂消息恒为 0 条：
 *  监控页「Learn 课堂」恒显示「该课堂暂未记录可展示消息」、回合记录只剩 Goal 半边、时间线缺课堂条目。
 *  全库 827/827 会话都有侧表行（10788 条消息），即修复前这条读法对**所有**有消息的会话都是假的。 */
export function teachingMessages(raw: unknown, limit = 60): ConsoleMessage[] {
  const messages: unknown[] = Array.isArray(raw)
    ? raw
    : parseJsonSafe<unknown[]>(raw as string | null | undefined, []);
  return messages
    .filter((m) => isRecord(m) && typeof m.content === 'string' && !!m.content.trim())
    .slice(-limit)
    .map((m) => {
      const item = m as Record<string, unknown>;
      const figures = item.figures;
      const diagrams = item.diagrams;
      return {
        role: normalizeRole(typeof item.role === 'string' ? item.role : null),
        content: String(item.content).trim(),
        time: typeof item.timestamp === 'string' ? item.timestamp : null,
        ...(Array.isArray(figures) && figures.length ? { figures } : {}),
        ...(Array.isArray(diagrams) && diagrams.length ? { diagrams } : {}),
        ...(typeof item.checkpointId === 'string' && item.checkpointId.trim() ? { checkpointId: item.checkpointId } : {}),
      };
    });
}

/** goal_conversations.collectedData.messages → {role,content,time}（role 含 ai，归一为 assistant） */
export function goalMessages(conversation: { messages: string | null; collectedData: string | null }): ConsoleMessage[] {
  const data = parseJsonSafe<Record<string, unknown>>(conversation.collectedData, {});
  const fromCollected = Array.isArray(data.messages) ? data.messages : [];
  const fromColumn = parseJsonSafe<unknown[]>(conversation.messages, []);
  const messages: unknown[] = fromCollected.length ? fromCollected : fromColumn;
  return messages
    .filter((m) => isRecord(m) && typeof m.content === 'string' && !!m.content.trim())
    .map((m) => {
      const item = m as Record<string, unknown>;
      return {
        role: normalizeRole(typeof item.role === 'string' ? item.role : null),
        content: String(item.content).trim(),
        time: typeof item.time === 'string' ? item.time : null,
      };
    });
}

export function goalStageReady(stage: string | null | undefined, status: string | null | undefined): boolean {
  const s = String(stage || '').toLowerCase();
  return ['ready', 'completed'].includes(s)
    || String(status || '').toLowerCase() === 'completed';
}

export function goalConfidence(conversation: { collectedData: string | null }): number | null {
  const data = parseJsonSafe<Record<string, unknown>>(conversation.collectedData, {});
  const value = typeof data.confidence === 'number' ? data.confidence : null;
  return value !== null && Number.isFinite(value) ? value : null;
}
