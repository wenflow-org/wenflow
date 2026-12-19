/**
 * 主课堂 transcript 过滤：伴学（问流伴学）消息与主课堂同表落库（peer:true），
 * 但它不是教学回合：不得计入 teachingTurns / previousTeachingAssistantCount、
 * 不得触发 lessonPhase 初始化，也不得作为老师 prompt 历史或“老师上一句”。
 */

export interface MainTranscriptMessageLike {
  role?: unknown;
  peer?: unknown;
  analysis?: unknown;
}

/** 伴学浮窗消息（手动问/答成对落库，带 peer:true）。 */
export function isPeerSideChatMessage(message: unknown): boolean {
  return !!message && typeof message === 'object' && (message as { peer?: unknown }).peer === true;
}

/** 主课堂可见的教学消息：剔除伴学对话。 */
export function withoutPeerSideChat<T>(messages: readonly T[] | null | undefined): T[] {
  return (messages ?? []).filter((message) => !isPeerSideChatMessage(message));
}

/** 是否是老师的主课堂回复（排除伴学 assistant；默认不排除开课 welcome）。 */
export function isMainTeachingAssistantMessage(
  message: unknown,
  options: { excludeOpening?: boolean } = {},
): boolean {
  if (!message || typeof message !== 'object') return false;
  const m = message as MainTranscriptMessageLike;
  if (m.role !== 'assistant' || isPeerSideChatMessage(m)) return false;
  if (options.excludeOpening === true) {
    const analysis = m.analysis;
    if (analysis && typeof analysis === 'object' && 'openingMode' in analysis) return false;
  }
  return true;
}

/** 主课堂里所有老师回复（含 welcome/开场消息，不含伴学）。 */
export function mainAssistantMessages<T>(messages: readonly T[] | null | undefined): T[] {
  return (messages ?? []).filter((message) => isMainTeachingAssistantMessage(message));
}

/** 最近一条主课堂老师回复（不含伴学；含开场欢迎语，沿用既有 lastAssistant 语义）。 */
export function lastMainAssistantMessage<T>(messages: readonly T[] | null | undefined): T | undefined {
  return [...(messages ?? [])].reverse().find((message) => isMainTeachingAssistantMessage(message));
}

/** 教学回合数：主课堂 assistant 消息数（含开场，沿用 2026-11 前的口径；不含伴学）。 */
export function countTeachingAssistantTurns(messages: readonly unknown[] | null | undefined): number {
  return mainAssistantMessages(messages).length;
}

/** 上一轮已有的教学回复数：剔除开场 welcome 与伴学消息（用于 lessonPhase 首轮/初始化与首次出题判断）。 */
export function countPreviousTeachingAssistantTurns(messages: readonly unknown[] | null | undefined): number {
  return (messages ?? []).filter((message) => isMainTeachingAssistantMessage(message, { excludeOpening: true })).length;
}
