import type { Ref } from 'vue';
import type { ChatMsg } from './learningChat';

/**
 * 检查点「讲解气泡」的流式落点（2026-11-02 用户定调「讲解归对话区」）：
 * 复用与正常发送同一条流式气泡机制——首个 delta 建气泡、逐段追加，收尾时用整段正文补齐。
 * 2026-12-20 r3：自 useLearningPageSession 抽出（该文件已顶 filesize 基线，开课等待改动需腾行）。
 */
export function createExplanationBubble(deps: {
  msgs: Ref<ChatMsg[]>;
  streamingBubbleIndex: Ref<number>;
  nearBottom: Ref<boolean>;
  pushMsg: (msg: ChatMsg) => unknown;
  scrollDown: () => unknown;
  nowTime: () => string;
}) {
  const { msgs, streamingBubbleIndex, nearBottom, pushMsg, scrollDown, nowTime } = deps;
  function appendExplanationDelta(delta: string) {
    if (!delta) return;
    let m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
    if (!m || m.role !== 'ai') {
      pushMsg({ role: 'ai', text: '', time: nowTime() });
      streamingBubbleIndex.value = msgs.value.length - 1;
      m = msgs.value[streamingBubbleIndex.value];
    }
    if (!m) return;
    m.text += delta;
    if (nearBottom.value) void scrollDown();
  }
  function settleExplanation(fullText: string) {
    const text = String(fullText || '');
    const m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
    if (m?.role === 'ai') {
      // 流式文本短于全文（被截断 / 只走到判定）→ 用全文补齐；不删已有内容
      if (text && m.text.length < text.length) m.text = text;
    } else if (text) {
      pushMsg({ role: 'ai', text, time: nowTime() });
    }
    streamingBubbleIndex.value = -1;
    if (nearBottom.value) void scrollDown();
  }
  return { appendExplanationDelta, settleExplanation };
}
