/**
 * 伴学浮窗域（V2LearningPage.vue 拆分）：角色「伴学」dock 式浮窗
 * 消息收发（流式 + 传输失败回退非流式）、触发频控自动展开、历史回填与重置
 */
import { computed, nextTick, ref, type Ref } from 'vue';
import { aiTeachingAPI } from '@/api/aiTeaching';
import { nowTime } from './learningChat';

export interface PeerChatItem {
  role: 'peer' | 'me';
  text: string;
  time: string;
  /** 伴学策略（英文枚举），展示为学法标签；主动消息/失败兜底为 null */
  strategy?: string | null;
  /** 伴学消息自带的后续追问快选（skill followUpQuestions） */
  followUps?: string[];
  /** 失败兜底气泡：可原地一键重试同一问题（不重复插入「我」的气泡） */
  failed?: boolean;
  /** 正在重试中（按钮禁用 + 文案「重试中…」；气泡保留不新增） */
  retrying?: boolean;
  /** 重试时要重发的原始问题文本（失败气泡保留状态供重试） */
  retryText?: string;
}

/** 伴学策略 → 学法标签（与 teaching-peer-reinforcement skill 枚举对齐） */
const PEER_STRATEGY_LABEL: Record<string, string> = {
  feynman: '费曼讲解',
  debate: '观点辩论',
  counterexample: '反例挑战',
  analogy: '类比迁移',
  'error-analysis': '错因复盘',
};

export function usePeerAssistant(session: Ref<{ sessionId: string; revision: number } | null>) {
  const peerOpen = ref(false);
  const peerUnread = ref(false);
  /** 伴学窗打开来源：'trigger'（AI 侦测卡点自动推）| 'user'（用户点 FAB 主动开聊）
      驱动头部状态行文案（不再固定死「看到你卡了一下」） */
  const peerEntry = ref<'trigger' | 'user'>('user');
  const peerItems = ref<PeerChatItem[]>([]);
  const peerInput = ref('');
  const peerSending = ref(false);
  const peerScrollEl = ref<HTMLElement | null>(null);
  /** 伴学窗流式发送的独立 AbortController（与主对话互不干扰） */
  let peerStreamAbort: AbortController | null = null;

  /** 最近一条伴学消息的策略：头部状态行展示「正在用 XX 陪你练」 */
  const peerLastStrategy = ref<string | null>(null);

  /** 头部状态行文案：随打开来源 + 最近策略动态变化 */
  const peerHeadline = computed(() => {
    const base = peerEntry.value === 'trigger'
      ? '看到你在这里卡了一下，来搭把手'
      : '随时找我聊卡点，陪你理一理';
    const s = peerLastStrategy.value ? PEER_STRATEGY_LABEL[peerLastStrategy.value] : null;
    return s ? `${base} · ${s}` : base;
  });

  function strategyLabelOf(p: PeerChatItem) {
    return p.strategy ? PEER_STRATEGY_LABEL[p.strategy] || null : null;
  }

  async function scrollPeerDown() {
    await nextTick();
    if (peerScrollEl.value) peerScrollEl.value.scrollTop = peerScrollEl.value.scrollHeight;
  }

  function openPeer() {
    peerOpen.value = true;
    peerUnread.value = false;
    scrollPeerDown();
  }

  /** 用户主动点 FAB 开聊：来源标记为 user，清掉旧的「自动触发」状态文案 */
  function openPeerByUser() {
    peerEntry.value = 'user';
    openPeer();
  }

  /** AI 侦测卡点推来消息：**只亮红点不自动展开**（2026-09-25 设计调整）。
      原自动展开会盖住老师刚发的消息/配图（真课实测：老师提问等学生作答时被伴学窗压住）——
      学生应先看老师，红点 + FAB 文案邀请学生自己点开，主动权在学生。 */
  function openPeerByTrigger() {
    peerEntry.value = 'trigger';
    peerUnread.value = true;
  }

  /** 用户手动收起：收起视为已读（红点清除）；想再聊点 FAB 即可 */
  function minimizePeer() {
    peerOpen.value = false;
    peerUnread.value = false;
  }

  /** 记录伴学消息并更新「最近策略」（驱动头部状态行）；新回合消息则清除入口标记 */
  function pushPeerItem(item: PeerChatItem) {
    peerItems.value.push(item);
    if (item.role === 'peer') {
      if (item.strategy) peerLastStrategy.value = item.strategy;
    } else {
      // 用户发言后，下一条伴学回复前保持「正在陪你聊」
      peerLastStrategy.value = null;
      peerEntry.value = 'user';
    }
  }

  async function sendPeerCore(text: string) {
    if (peerSending.value || !session.value) return;
    peerInput.value = '';
    pushPeerItem({ role: 'me', text, time: nowTime() });
    scrollPeerDown();
    peerSending.value = true;
    try {
      const r = await requestPeerReply(text);
      if (r?.peerResponse) {
        pushPeerItem(peerReplyItem(r));
      }
    } catch (e) {
      // 离页中止：静默丢弃
      if ((e as { cancelled?: boolean })?.cancelled) return;
      // 失败气泡保留原始问题：气泡内一键「重试这个问题」，同问题重发、不重复插入 me 气泡（2026-12-20 P1）
      pushPeerItem({ role: 'peer', text: PEER_FAIL_TEXT, time: nowTime(), failed: true, retryText: text });
    } finally {
      peerSending.value = false;
      scrollPeerDown();
    }
  }

  const PEER_FAIL_TEXT = '这次没接上，等下再跟我说一句试试。';

  /** peer skill 为 JSON 输出（无 delta）：非流式回退与重试共用同一请求路径。 */
  async function requestPeerReply(text: string): Promise<Record<string, any>> {
    try {
      peerStreamAbort = new AbortController();
      return await aiTeachingAPI.streamSendPeerMessage(session.value!.sessionId, text, { signal: peerStreamAbort.signal }) as unknown as Record<string, any>;
    } catch (peerError) {
      // 传输层失败且未收到任何内容：回退非流式重发；业务失败交给外层报错；
      // 用户离页触发的 abort 不重发
      const pe = peerError as { cancelled?: boolean; transport?: boolean };
      if (pe.cancelled) throw peerError;
      if (!pe.transport) throw peerError;
      return await aiTeachingAPI.sendPeerMessage(session.value!.sessionId, text) as unknown as Record<string, any>;
    } finally {
      peerStreamAbort = null;
    }
  }

  function peerReplyItem(r: Record<string, any>): PeerChatItem {
    return {
      role: 'peer',
      text: String(r.peerResponse),
      time: nowTime(),
      strategy: r.peerStrategy || null,
      followUps: Array.isArray(r.peerFollowUpQuestions)
        ? r.peerFollowUpQuestions.filter((q: unknown) => typeof q === 'string' && q.trim()).slice(0, 3)
        : [],
    };
  }

  /** 失败气泡一键重试：原地更新同一条失败气泡，不再插入 me，也不新增第二条失败气泡。
      重试中 retrying=true（按钮 disabled/重试中…），再次失败仍保留原问题可继续重试。 */
  async function retryPeer(text: string) {
    if (peerSending.value || !session.value) return;
    const q = String(text || '').trim();
    if (!q) return;
    const target = [...peerItems.value].reverse().find((p) => p.failed && p.retryText === q)
      || [...peerItems.value].reverse().find((p) => p.failed);
    if (!target) return;
    target.retrying = true;
    peerSending.value = true;
    try {
      const r = await requestPeerReply(q);
      if (r?.peerResponse) {
        Object.assign(target, peerReplyItem(r), { failed: false, retrying: false, retryText: undefined });
      } else {
        Object.assign(target, { failed: true, retrying: false, text: PEER_FAIL_TEXT, time: nowTime(), retryText: q });
      }
    } catch (e) {
      if ((e as { cancelled?: boolean })?.cancelled) {
        target.retrying = false;
        return;
      }
      // 再次失败：同一条气泡恢复失败态并保留原问题，重试入口仍在
      Object.assign(target, { failed: true, retrying: false, text: PEER_FAIL_TEXT, time: nowTime(), retryText: q });
    } finally {
      peerSending.value = false;
      scrollPeerDown();
    }
  }

  async function sendPeer(e?: unknown) {
    // IME 组合期守卫：拼音选词回车不发送
    const ke = e as KeyboardEvent | undefined;
    if (ke && (ke.isComposing || ke.keyCode === 229)) return;
    const t = peerInput.value.trim();
    if (!t) return;
    await sendPeerCore(t);
  }

  /** 点击伴学给的追问快选：直接发送该追问；失败气泡的重试复用同一事件（{retry:true,text}），
      由本地 retryPeer 原地重试、不重复 me（不新增 V2LearningPage 事件/改动页面）。 */
  async function sendPeerDirect(payload: string | { retry?: boolean; text?: string }) {
    if (payload && typeof payload === 'object' && payload.retry) {
      await retryPeer(String(payload.text || ''));
      return;
    }
    const t = String(payload || '').trim();
    if (!t || peerSending.value || !session.value) return;
    await sendPeerCore(t);
  }

  /** 重新开课时清空伴学窗（上一会话内容不残留到新开课）。
      清空前先中止在途伴学流式请求：旧会话的响应落到新会话的浮窗里就是串场 */
  function resetPeer() {
    peerStreamAbort?.abort();
    peerStreamAbort = null;
    peerItems.value = [];
    peerUnread.value = false;
    peerOpen.value = false;
  }

  /** 恢复会话时回填伴学历史：peer 标记消息 + assistant 内嵌 peerMessage（boot 专用） */
  function restorePeerHistory(restored: Array<{ role: 'me' | 'peer'; text: string; strategy: string | null }>) {
    if (!restored.length) return;
    peerItems.value = restored.map((m) => ({
      ...m,
      time: nowTime(),
      followUps: [],
    }));
    // 恢复入口标记为 trigger（历史里可能含自动伴学）
    peerEntry.value = 'trigger';
    // 回填最近策略（驱动头部「正在用 XX 陪你练」）
    const lastPeerStrategy = [...restored].reverse().find((m) => m.role === 'peer' && m.strategy)?.strategy;
    peerLastStrategy.value = lastPeerStrategy || null;
  }

  /** 离页/卸载时中止伴学在途流式请求 */
  function abortPeer() {
    peerStreamAbort?.abort();
  }

  return {
    peerOpen, peerUnread, peerItems, peerInput, peerSending, peerScrollEl,
    peerHeadline, strategyLabelOf, openPeerByUser, openPeerByTrigger, minimizePeer,
    pushPeerItem, sendPeer, sendPeerDirect, resetPeer, restorePeerHistory, abortPeer
  };
}
