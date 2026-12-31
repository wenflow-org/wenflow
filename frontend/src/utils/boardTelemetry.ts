/**
 * 课堂交互白板操作态遥测暂存（Board → Teacher Telemetry）与主动同步事件通道。
 *
 * 学生在交互白板内拖动滑块/切换情境/推演步骤/开关条件/自标要件时：
 * - 本地实时响应，绝不自动触发 LLM 请求；
 * - 记录最新一条操作摘要（≤280 字符）并同步响应式状态给底部提示条与输入框胶囊；
 * - 学生点击「让老师看当前状态」或主动发送下一轮消息时消费并随 `meta.boardState` 回传。
 */
import { ref } from 'vue';

const BOARD_STATE_MAX_CHARS = 280;
const DEFAULT_BOARD_PROMPT = '按我刚调的这个状态，帮我看看说明了什么？';

export const lastBoardTelemetry = ref<string | null>(null);

type SubmitListener = (prompt: string) => void;
const submitListeners = new Set<SubmitListener>();

function cleanText(raw: string): string {
  return Array.from(String(raw ?? ''), (ch) => {
    const code = ch.charCodeAt(0);
    return code <= 0x1f || code === 0x7f ? ' ' : ch;
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

export function recordBoardInteraction(title: string, summary: string): void {
  const cleanSummary = cleanText(summary);
  if (!cleanSummary) return;
  const cleanTitle = cleanText(title);
  const combined = cleanTitle ? `「${cleanTitle}」${cleanSummary}` : cleanSummary;
  lastBoardTelemetry.value = combined.slice(0, BOARD_STATE_MAX_CHARS);
}

export function peekBoardInteraction(): string | null {
  return lastBoardTelemetry.value;
}

export function consumeBoardInteraction(): string | null {
  const val = lastBoardTelemetry.value;
  lastBoardTelemetry.value = null;
  return val;
}

export function clearBoardInteraction(): void {
  lastBoardTelemetry.value = null;
}

export function requestBoardSubmit(prompt?: string): void {
  const text = cleanText(prompt || '') || DEFAULT_BOARD_PROMPT;
  for (const fn of submitListeners) fn(text);
}

export function onBoardSubmitRequest(handler: SubmitListener): () => void {
  submitListeners.add(handler);
  return () => { submitListeners.delete(handler); };
}
