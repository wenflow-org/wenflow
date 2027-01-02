/**
 * 目标规划页消息渲染与内联编辑：稳定 key、可编辑判据、Markdown 缓存、长回复分段。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出，渲染与编辑语义不变。
 */
import { computed, ref } from 'vue';
import { cachedMessageHtml, plainMessageHtml } from '@/utils/messageMarkdown';
import type { LiveMessage, useGoalLive } from '@/views/learner/useGoalLive';

/** GL-02：确认动作由界面按钮触发，不是用户手输的消息；历史里后端仍以 user 行持久化
 *  「确认并生成路径」，展示层统一识别为动作注记而不是用户气泡。 */
const CONFIRM_ACTION_TEXTS = new Set(['确认并生成路径', '确认，生成我的路径']);
export function isConfirmActionMessage(msg: LiveMessage): boolean {
  return msg.role === 'user' && CONFIRM_ACTION_TEXTS.has(String(msg.content || '').trim());
}

export function useGoalMessageEditing(live: ReturnType<typeof useGoalLive>) {
  /** 稳定 key 渲染消息列表（失败气泡移除/追加时避免 DOM 复用错乱） */
  const keyedMessages = computed(() => live.messages.map((m, i) => {
    const action = isConfirmActionMessage(m);
    return {
      key: m.id ?? `i_${i}`,
      msg: m,
      action,
      actionText: action ? '已确认方案 · 生成学习路径' : ''
    };
  }));
  /** 快捷补充挂载门控（2026-11-05 屏效比「旧选项销毁」）：只在最新一条消息是 AI 时挂载——
      用户一旦回复（点胶囊或手动打字），上一轮胶囊立刻消失；AI 新回合到位时换装本轮新选项 */
  const repliesActive = computed(
    () => live.messages.length > 0 && live.messages[live.messages.length - 1]?.role === 'ai'
  );
  /** GOAL-01（2026-12-19）：终态下最后一条 AI 回复是「确认前」的方案回复，其中
   *  「点旁边『查看并确认』」的指引已随方案入口一起收起。模板按这个 key 给它补状态注。 */
  const lastAiMessageKey = computed(() => {
    for (let i = live.messages.length - 1; i >= 0; i -= 1) {
      const m = live.messages[i];
      if (m.role === 'ai') return m.id ?? `i_${i}`;
    }
    return '';
  });

  /* ---------- 用户消息内联编辑（仅最后一条用户消息可编辑） ---------- */
  const editingMsgId = ref<string | null>(null);
  const editingText = ref('');
  function canEditMessage(msg: LiveMessage): boolean {
    if (isConfirmActionMessage(msg)) return false;
    if (live.sending || live.pendingStatus === 'generating' || editingMsgId.value) return false;
    if (live.isCompleted || live.stage === 'completed' || !!live.stopped) return false;
    const lastUserIdx = live.messages.map((x) => x.role).lastIndexOf('user');
    return lastUserIdx >= 0 && live.messages[lastUserIdx] === msg;
  }

  function startEdit(msg: LiveMessage, key: string) {
    editingMsgId.value = key;
    editingText.value = msg.content;
  }

  function cancelEdit() {
    editingMsgId.value = null;
    editingText.value = '';
  }

  /** 保存编辑：替换文本 → 裁掉其后所有消息 → 重新发送 */
  async function saveEdit(msg: LiveMessage) {
    const t = editingText.value.trim();
    if (!t || t === msg.content) { cancelEdit(); return; }
    const idx = live.messages.indexOf(msg);
    if (idx < 0) { cancelEdit(); return; }
    live.messages.splice(idx, live.messages.length - idx, { ...msg, content: t });
    editingMsgId.value = null;
    editingText.value = '';
    try {
      await live.send(t, true);
    } catch { /* handled by live.failed */ }
  }

  const formatMessage = (text: string) => plainMessageHtml(text);
  /* 长回复分段（2026-11-18 用户走查）：模型常把一整轮说成 6–8 行不断句的一段，
     在 13.5px 气泡里读成一堵墙。这里只对「没有空行/列表/代码块的单段长文本」做
     展示层切分：按句末标点每 2 句一段，最多保留原句序；短回复、已有结构的内容不动。
     只影响渲染，不改消息原文（复制/编辑拿到的仍是原话）。 */
  const PARAGRAPH_MIN_CHARS = 90;
  function withReadableParagraphs(text: string): string {
    const raw = (text || '').trim();
    if (raw.length < PARAGRAPH_MIN_CHARS) return text;
    if (/\n\s*\n/.test(raw)) return text;
    if (raw.includes('```') || /^\s*(?:[-*+]\s|\d+\.\s|#{1,6}\s|>)/m.test(raw)) return text;
    const sentences = raw.match(/[^。！？!?]+[。！？!?]+|[^。！？!?]+$/g);
    if (!sentences || sentences.length < 3) return text;
    const paragraphs: string[] = [];
    for (let i = 0; i < sentences.length; i += 2) {
      paragraphs.push(sentences.slice(i, i + 2).join('').trim());
    }
    return paragraphs.filter(Boolean).join('\n\n');
  }
  /* 历史消息 HTML 走 WeakMap 缓存（键=消息对象，对象稳定不重建）：响应式重渲不再每条
     重跑 markdown-it+DOMPurify（P2）。cachedMessageHtml 按 {text} 盒取缓存，这里给每条
     消息配一个稳定内容盒；流式文本是字符串字面量，保持 plainMessageHtml 直渲染 */
  const htmlBoxCache = new WeakMap<object, { raw: string; text: string }>();
  function messageHtml(m: LiveMessage): string {
    let box = htmlBoxCache.get(m);
    if (!box) {
      box = { raw: m.content, text: withReadableParagraphs(m.content) };
      htmlBoxCache.set(m, box);
    } else if (box.raw !== m.content) {
      box.raw = m.content;
      box.text = withReadableParagraphs(m.content);
    }
    return cachedMessageHtml(box);
  }

  return {
    keyedMessages,
    repliesActive,
    lastAiMessageKey,
    editingMsgId,
    editingText,
    canEditMessage,
    startEdit,
    cancelEdit,
    saveEdit,
    formatMessage,
    messageHtml
  };
}
