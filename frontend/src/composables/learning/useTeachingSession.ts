/**
 * 从 V2LearningPage.vue 拆出，职责边界：
 * - 一轮教学回合的发送链路（流式优先 + 传输失败回退非流式 + 停滞看门狗/自动重试）；
 * - 在途消息留痕（sessionStorage）与「以数据库为准」的对账；
 * - composer 图片附件（压缩、待发 chips、粘贴/选择文件、坏图占位）；
 * - 结算进度浮层状态（阶段/文案）与结算后自动进入反馈的倒计时。
 * 会话启动（boot）、恢复续讲（continueFromScene）与结算动作（finish）因页面级门禁
 * 与契约测试仍留在主 SFC；本文件只通过参数接收它们的回调/ref，不改变任何请求时序。
 */
import { onScopeDispose, ref, type Ref } from 'vue';
import type { Router } from 'vue-router';
import {
  aiTeachingAPI,
  createTeachingIdempotencyKey,
  type MessageResult,
  type TeachingMessageImage,
} from '@/api/aiTeaching';
import { CHAT_IMAGE_RULES, compressChatImage } from '@/utils/imageCompress';
import { createStreamingDeltaBatcher } from '@/utils/streamingDeltaBatcher';
import { teachingTurnStageHintOf } from './teachingTurnStageHint';
import { awaitServerReconcile } from '@/composables/learning/sendFailureReconcile';
import { markInflight, clearInflight, readInflight } from './teachingInflight';
import { toast } from '@/utils/toast';
import { consumeBoardInteraction, onBoardSubmitRequest } from '@/utils/boardTelemetry';
import {
  isAutoRetryableSendError,
  nowTime,
  formatMsgTime,
  type ChatMsg,
} from '@/views/learner/learningChat';

export interface TeachingSessionDeps {
  session: Ref<{ sessionId: string; revision: number } | null>;
  msgs: Ref<ChatMsg[]>;
  typing: Ref<boolean>;
  input: Ref<string>;
  completed: Ref<boolean>;
  finalizing: Ref<boolean>;
  resumedNotice: Ref<boolean>;
  checkpoint: { value: unknown };
  checkpointPassed: Ref<boolean>;
  checkpointPending: Ref<boolean>;
  checkpointSubmitting: Ref<boolean>;
  checkpointFeedback: Ref<string>;
  selectedOptions: Ref<string[]>;
  answerText: Ref<string>;
  checkpointWalkedPast: Ref<boolean>;
  postQuizReplies: Ref<string[]>;
  assessTarget: Ref<{ name: string } | null>;
  confirmCheck: Ref<{ prompt: string; actions: Array<{ label: string; message: string }> } | null>;
  quickReplies: Ref<string[]>;
  openingQuestion: Ref<string>;
  knowledgePoints: { value: unknown };
  settleBlock: Ref<{ action: string } | null>;
  evaluationUrl: Ref<string>;
  router: Router;
  nearBottom: Ref<boolean>;
  pushMsg: (m: ChatMsg) => ChatMsg;
  scrollDown: () => Promise<void>;
  collapseOpeningScene: () => void;
  applyTurnResult: (r: MessageResult, aiMsg?: { role: string; text: string; confusion?: unknown[] } | undefined) => Promise<void>;
  /** 异步生成式白板在 final 解锁输入框后到达时的回调 */
  onBoardUpdate?: (board: unknown) => void;
  startSessionByMode: () => Promise<unknown>;
  getStreamAbort: () => AbortController | null;
  setStreamAbort: (controller: AbortController | null) => void;
}

/* 空响应占位文案单源（applyTurnResult 留在主 SFC，此处不再重复） */

/** 停滞判死阈值（delta/restart/心跳即重置）：r2 从 90s 抬到 240s（旧值=后端板书上限，代理缓冲心跳时先掐流）；另有 5 分钟只读对账兜底。 */
export const SEND_STALL_TIMEOUT_MS = 240_000;
/** 单次尝试总闸：心跳只证明传输活着、不证明有进展。若任务在服务端永挂（心跳持续、无 final），
 *  总闸保证 UI 最终给出超时出口而不是无限等待 */
export const SEND_TOTAL_TIMEOUT_MS = 300_000;
/** 自动重发次数（仅传输层/5xx/429） */
const SEND_MAX_AUTO_RETRIES = 2;
/** 流失败后的非流式回退超时：旧实现沿用 300s，停止键在中止不了它，等于把卡死延长到 5 分钟 */
const SEND_FALLBACK_TIMEOUT_MS = 90_000;

/* ---------- 在途消息留痕（#6 流式中途刷新静默丢失） ----------
   教学回合把「用户消息 + 导师回复」一次性原子落库（commitTurnState 单事务，基线 = 快照
   消息条数）；而请求级 abortSignal 绑在 res.close 上（acp-context.middleware），流式中途
   刷新会 abort 底层 LLM 调用 → 回合在落库前被取消 → 刚发出的用户消息与本轮回复双双不在
   服务端历史里，界面也不留任何痕迹（静默丢失）。
   前端在发送时把这条「尚未确认送达」的消息写进 sessionStorage，重启时若服务端历史不含它，
   就恢复用户气泡并给出重发入口；确认送达（收到 final）即清除。
   选前端留痕而非后端「先落用户消息」：回合同样是运营基线写入（messagesBaseCount + revision
   CAS），拆成两段写会破坏基线不变量，风险远大于收益。 */
/** 发送失败的已知形状（Axios 包装 + 流式错误标记）；其余字段在使用点按需收窄 */
interface SessionErrorPayload { code?: string; message?: string }
interface SessionErrorShape {
  message?: string;
  code?: string;
  status?: number;
  partialStream?: boolean;
  serverError?: boolean;
  cancelled?: boolean;
  turnTimedOut?: boolean;
  response?: { status?: number; data?: { error?: SessionErrorPayload | string } };
}
export function useTeachingSession(deps: TeachingSessionDeps) {
  const {
    session, msgs, typing, input, completed, finalizing, resumedNotice,
    checkpoint, checkpointPassed, checkpointPending, checkpointSubmitting,
    checkpointFeedback, selectedOptions, answerText, checkpointWalkedPast,
    postQuizReplies, assessTarget, confirmCheck, quickReplies, openingQuestion,
    knowledgePoints, settleBlock, evaluationUrl, router, nearBottom,
    pushMsg, scrollDown, collapseOpeningScene, applyTurnResult, onBoardUpdate, startSessionByMode,
    getStreamAbort, setStreamAbort,
  } = deps;

  /* ---------- 对话 ---------- */
  let lastUserText = '';
  /** 上一次逻辑发送随文的图片（视觉通道）：手动「重试」时沿用，失败重发不丢图 */
  let lastUserImages: TeachingMessageImage[] = [];
  /** 上一次逻辑发送的幂等键：手动「重试」同一文本时复用它（同 key = 服务端重放）。 */
  let lastSendKey: string | null = null;
  let lastSendKeyText = '';
  /** 幂等键签发时的课堂 revision：revision 变了说明请求体（含 expectedRevision）已不同，
      复用旧 key 会被服务端判成「同一 key 用于不同请求」而永久 409，此时必须换新 key。 */
  let lastSendKeyRevision: number | null = null;
  /** 用户点了停止（或看门狗中止）：用于区分「主动取消」与「传输失败」，前者绝不回退/重试 */
  let stopRequested = false;
  /** 本轮被停滞看门狗判死：展示「超时」而不是普通的「失败」 */
  let turnTimedOut = false;

  /**
   * 流式内容气泡下标（-1 = 尚无气泡）：
   * teaching-turn 为 JSON 输出无 delta，期间仅显示 typing 指示器；首个 delta 到达时才建气泡，
   * 避免「空气泡 + typing 指示器」双气泡。
   */
  const streamingBubbleIndex = ref(-1);
  /** 同轮补充材料进度（2026-11-23）：编排层 progress 事件带来的查阅主题，final/失败即清；
   *  非空时 turnstate 状态行显示「正在查阅外部资料：xxx…」 */
  const supplementSearching = ref('');
  /** 回合后段阶段提示（2026-12-24）：guarding/peer/board 进度事件映射成一句轻量状态文案；final/失败即清 */
  const turnStageHint = ref('');

  /** 来源卡发布时间展示（切口④）：只取年月日；空值不渲染（抓取时间不冒充发布时间） */
  function supplementPublishedLabel(iso: string): string {
    const at = Date.parse(String(iso || ''));
    return Number.isFinite(at) ? new Date(at).toLocaleDateString('zh-CN') : '';
  }

  /* ---------- composer 图片附件（用户发图给 AI 导师 · 视觉通道） ----------
     入口两个：按钮选文件 + textarea Ctrl+V 粘贴，统一走 addPendingImages
     （上限 4 张、canvas 压缩成 data URL，规则见 utils/imageCompress）。 */
  /** 待发送图片（压缩后的 data URL）：send() 移交 doSend 后即清空，气泡侧用同一份数据乐观渲染 */
  const pendingImages = ref<Array<{ id: string; url: string }>>([]);
  const imageInputEl = ref<HTMLInputElement | null>(null);
  let pendingImageSeq = 0;
  /** 加载失败的气泡图片（key = 消息id#序号）：渲染占位，不静默烂掉 */
  const brokenImages = ref<Record<string, boolean>>({});
  const imgBrokenKey = (mid: string | undefined, ii: number) => `${mid || 'm'}#${ii}`;
  function isImgBroken(mid: string | undefined, ii: number) {
    return !!brokenImages.value[imgBrokenKey(mid, ii)];
  }
  function markImgBroken(mid: string | undefined, ii: number) {
    brokenImages.value[imgBrokenKey(mid, ii)] = true;
  }
  /** 追加待发图片：超出 4 张提示并保留余量；单张压缩失败 toast 后继续，不影响其余 */
  async function addPendingImages(files: ArrayLike<File> | null) {
    const list = Array.from(files || []);
    if (!list.length) return;
    const room = CHAT_IMAGE_RULES.maxCount - pendingImages.value.length;
    if (room <= 0) {
      toast.error(`一次最多发 ${CHAT_IMAGE_RULES.maxCount} 张图片`);
      return;
    }
    if (list.length > room) toast.error(`一次最多发 ${CHAT_IMAGE_RULES.maxCount} 张图片，已保留前 ${room} 张`);
    for (const file of list.slice(0, room)) {
      try {
        const url = await compressChatImage(file);
        pendingImages.value.push({ id: `pi_${Date.now().toString(36)}_${++pendingImageSeq}`, url });
      } catch (e) {
        toast.error(e instanceof Error ? e.message : '这张图片处理失败，换一张试试');
      }
    }
  }
  function removePendingImage(id: string) {
    pendingImages.value = pendingImages.value.filter((p) => p.id !== id);
  }
  /** 打开文件选择器（隐藏 input） */
  function pickImages() {
    imageInputEl.value?.click();
  }
  /** 文件选择回调：选完清 value，同一张图之后还能再次选择 */
  function onPickImageFiles(e: Event) {
    const el = e.target as HTMLInputElement;
    void addPendingImages(el.files);
    el.value = '';
  }
  /** Ctrl+V 直接粘贴图片：剪贴板里有图片时接管这次粘贴，不往文本框插内容 */
  function onComposerPaste(e: ClipboardEvent) {
    const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    void addPendingImages(files);
  }

  /** 向服务端向前同步 revision（尽力而为）：中止流式生成后，服务端可能已消费该回合并 +1，
   *  本地 revision 落后。doSend 撞 TEACHING_SESSION_STALE 有自愈重发，但 finalize
   *  （finalizeSessionReliably）没有 STALE 自愈——必须在结算前主动拉一次权威 revision。 */
  async function syncRevisionFromServer(): Promise<void> {
    if (!session.value) return;
    try {
      const detail = await aiTeachingAPI.getSessionDetail(session.value.sessionId);
      if (detail && Number.isInteger(detail.revision) && session.value) {
        session.value.revision = detail.revision;
      }
    } catch { /* 拉取失败沿用本地值，由后端返回明确错误 */ }
  }

  /**
   * 以数据库为准的对账（2026-12-01）：回合/开场可能在后台已经落库，但流在 final 前断开、
   * 或被 409 BUSY/看门狗提前判失败，前端于是停在“停止生成/失败”。这里重新拉详情：
   * 服务端消息确实多出 assistant 回复时，直接重建消息区并前移 revision，而不是让用户刷新。
   */
  async function reconcileFromServer(): Promise<boolean> {
    const s = session.value;
    if (!s) return false;
    try {
      const detail = await aiTeachingAPI.getSessionDetail(s.sessionId);
      if (!detail || !Array.isArray(detail.messages)) return false;
      const serverMsgs = detail.messages.filter(
        (m) => (m.role === 'user' || m.role === 'assistant') && !m.peer,
      );
      const nextRev = Number(detail.revision);
      if (!Number.isFinite(nextRev)) return false;
      /* 判「服务端是否已有更新的助手回复」：同条数才比末条 AI 正文（2026-12-20 P0）；
         2026-12-21 真机丢 user 消息：服务端条数更少时绝不能用旧快照覆盖本地乐观/在途消息。 */
      const localMsgs = msgs.value.filter((m) => !m.failed);
      const lastServerAi = [...serverMsgs].reverse().find((m) => m.role === 'assistant');
      const lastLocalAi = [...localMsgs].reverse().find((m) => m.role === 'ai');
      const serverHasNewerReply = serverMsgs.length > localMsgs.length
        || (serverMsgs.length === localMsgs.length && !!lastServerAi && (!lastLocalAi || lastLocalAi.text !== String(lastServerAi.content || '')));
      if (!serverHasNewerReply) {
        // 没有新回复：只把 revision 追上（可能只是暂停/恢复推进），不重绘已有消息
        if (nextRev > s.revision) s.revision = nextRev;
        return false;
      }
      msgs.value = [];
      for (const m of serverMsgs) {
        pushMsg({
          role: m.role === 'user' ? 'user' : 'ai',
          text: String(m.content || ''),
          time: formatMsgTime(m.timestamp),
          ...(Array.isArray(m.images) && m.images.length ? { images: m.images } : {}),
          ...(Array.isArray(m.diagrams) && m.diagrams.length ? { diagrams: m.diagrams } : {}),
          ...(Array.isArray(m.figures) && m.figures.length ? { figures: m.figures } : {}),
        });
      }
      s.revision = nextRev;
      if (detail.pendingCheckpoint) {
        checkpoint.value = detail.pendingCheckpoint;
        checkpointFeedbackReset();
      } else {
        checkpoint.value = null;
      }
      if (Array.isArray(detail.knowledgePoints) && detail.knowledgePoints.length) {
        knowledgePoints.value = detail.knowledgePoints;
      }
      clearInflight(s.sessionId);
      typing.value = false;
      streamingBubbleIndex.value = -1;
      scrollDown();
      return true;
    } catch {
      return false;
    }
  }

  /** 小测作答态的复位（与主 SFC 原实现一致，字段由调用方解构传入） */
  function checkpointFeedbackReset() {
    checkpointFeedback.value = '';
    selectedOptions.value = [];
    answerText.value = '';
    checkpointSubmitting.value = false;
  }

  /** 用户主动输入即接管续接 */
  async function send(e?: unknown) {
    // IME 组合期守卫：拼音选词回车不发送
    const ke = e as KeyboardEvent | undefined;
    if (ke && (ke.isComposing || ke.keyCode === 229)) return;
    postQuizReplies.value = []; // 用户主动输入即接管续接
    const t = input.value.trim();
    // 图片随文字一起走（视觉通道）：只发图不打字也放行（message 传空字符串，契约允许）
    const imgs: TeachingMessageImage[] = pendingImages.value.map((p) => ({ url: p.url }));
    // 完课后输入即锁：完成候选轮教师常带一个收尾追问，若放行发送，回答会打给已终态化的会话
    // （服务端拒绝、消息不入库、误报失败，且陈旧重试会重复推送同一条用户消息）。
    // 结算中（finalizing）同样锁：finalize 含自动关课+wrapup，期间放行会打出面板后的幽灵教师回合。
    if ((!t && !imgs.length) || typing.value || checkpointPending.value || !session.value || completed.value || finalizing.value) return;
    if (checkpoint.value && !checkpointPassed.value) checkpointWalkedPast.value = true;
    input.value = '';
    // 待发 chips 即刻清空：图片已移交 doSend（气泡侧乐观渲染），失败由「重试」沿用同一份图
    pendingImages.value = [];
    assessTarget.value = null; // 用户已表态/新回合开始，快选确认清除
    confirmCheck.value = null;
    collapseOpeningScene();
    await doSend(t, true, false, undefined, imgs);
  }

  async function sendDirect(text: string) {
    if (typing.value || !session.value || completed.value || finalizing.value) return;
    if (checkpoint.value && !checkpointPassed.value) checkpointWalkedPast.value = true;
    postQuizReplies.value = []; // 点续接动作即接管
    assessTarget.value = null; // 点击快选确认/开场建议即表态，清除待确认
    collapseOpeningScene();
    await doSend(replySendText(text));
  }

  /** 快捷按钮真正发出去的文本：旧数据里的截断残词改写成不带隐藏名字的动作 */
  function replySendText(text: string): string {
    const t = String(text || '').trim();
    if (!/…|\.{3}/.test(t)) return t;
    if (/^先讲/.test(t)) return '先讲这一回合';
    if (/^拿/.test(t)) return '拿这一回合试一小步';
    if (/^回顾/.test(t)) return '回顾上次的内容';
    return t.replace(/「[^」]*…[^」]*」/g, '这一回合');
  }

  /**
   * 发送一回合（流式优先 + 传输失败回退非流式）。抽出来是为了让外层做自动重试与看门狗：
   * 回退请求也持有自己的 AbortController，用户点「停止」能真正中止它（#111：旧实现
   * 在回退阶段 streamAbort 已置空，停止键点了没有任何效果，typing 永久为 true）。
   */
  async function sendTurnOnce(
    text: string,
    onActivity: () => void,
    idempotencyKey: string,
    images: TeachingMessageImage[] = []
  ): Promise<MessageResult> {
    if (!session.value) throw Object.assign(new Error('会话不存在'), { cancelled: true });
    /* 流式 delta 批处理：多个网络 chunk 合并为每帧一次响应式更新，避免历史消息 Markdown 重算。 */
    const deltaBatcher = createStreamingDeltaBatcher((delta) => {
      const m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
      if (m?.role === 'ai') {
        m.text += delta;
        if (nearBottom.value) void scrollDown();
      }
    });
    const boardState = consumeBoardInteraction();
    const metaOpt = boardState ? { meta: { boardState } } : {};
    try {
      const streamCtrl = new AbortController(); setStreamAbort(streamCtrl);
      const result = await aiTeachingAPI.streamSendMessage(session.value.sessionId, text, session.value.revision, {
        signal: streamCtrl.signal, idempotencyKey, ...metaOpt,
        ...(images.length ? { images } : {}),
        onActivity: () => onActivity(),
        onDelta: (delta) => {
          // 空文本 delta 不算可见进展：不建气泡、不喂看门狗（#111——若链路上出现空 delta，
          // 喂狗会让「90s 无可见进展即中止」的判定永远不触发，发送键就一直卡在停止生成）。
          if (!delta) return;
          onActivity();
          // 首个 delta 到达时才建 AI 气泡，避免 JSON 输出（无 delta）产生空气泡
          const m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
          if (!m || m.role !== 'ai') {
            pushMsg({ role: 'ai', text: '', time: nowTime() });
            streamingBubbleIndex.value = msgs.value.length - 1;
          }
          deltaBatcher.push(delta);
        },
        onRestart: () => {
          onActivity();
          deltaBatcher.reset();
          const m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
          if (m?.role === 'ai') m.text = '';
        },
        onProgress: (stage, topic) => {
          // 编排层进度（2026-11-23）：searching/fusing=补充材料在查；reading-link=读学生贴的链接。
          // final 到达或回合失败时由下方清空
          onActivity();
          const stageHint = teachingTurnStageHintOf(stage);
          if (stageHint) turnStageHint.value = stageHint;
          else if (stage === 'searching' || stage === 'fusing') supplementSearching.value = topic;
          else if (stage === 'reading-link') supplementSearching.value = '你发来的链接';
        },
        ...(onBoardUpdate
          ? {
              onBoard: (board: unknown) => {
                if (session.value?.sessionId) onBoardUpdate(board);
              },
            }
          : {}),
      });
      deltaBatcher.flush();
      supplementSearching.value = '';
      turnStageHint.value = '';
      return result;
    } catch (streamError) {
      deltaBatcher.reset();
      supplementSearching.value = '';
      turnStageHint.value = '';
      // 用户停止 / 看门狗中止：不再走回退（否则会把「已取消」变成一次新请求）
      if (stopRequested || (streamError as { cancelled?: boolean })?.cancelled) {
        throw Object.assign(new Error('已停止'), { cancelled: true });
      }
      // idle 超时已出 delta 也带 transport；已有内容（partialStream）按契约不回退重跑，交外层对账。
      if (!(streamError as { transport?: boolean; partialStream?: boolean })?.transport || (streamError as { partialStream?: boolean })?.partialStream) throw streamError;
      if (streamingBubbleIndex.value >= 0) msgs.value.splice(streamingBubbleIndex.value, 1);
      streamingBubbleIndex.value = -1;
      // 回退请求单独持控制器：停止键在回退阶段也必须有效
      const fallbackCtrl = new AbortController(); setStreamAbort(fallbackCtrl);
      return await aiTeachingAPI.sendMessage(session.value.sessionId, text, session.value.revision, {
        timeout: SEND_FALLBACK_TIMEOUT_MS, signal: fallbackCtrl.signal, idempotencyKey, ...metaOpt, ...(images.length ? { images } : {}),
      });
    } finally {
      deltaBatcher.reset();
      setStreamAbort(null);
    }
  }

  async function doSend(text: string, allowStaleRetry = true, skipUserPush = false, retryKey?: string, images: TeachingMessageImage[] = []): Promise<boolean> {
    if (!session.value) return false;
    /* 学员真的推进了一轮 → 恢复横幅的使命结束（2026-11-03 心理课走查实锤）：
       横幅此前只在「输入框有字」（watch(input)）和「勾选小测选项」时收起，而真人常用
       「点快选」推进——那条路走 sendDirect → 这里，没人清，于是答完多轮它仍挂在聊天区顶部，
       与正在推进的内容长期并列。这里是所有发送路径的唯一漏斗，挂在这里一处即全覆盖。 */
    resumedNotice.value = false;
    lastUserText = text;
    // 随文图片（视觉通道）：手动「重试」同一文本时沿用，保证失败重发不丢图
    lastUserImages = images;
    // 同一逻辑发送的所有重试共用一个幂等键（自动退避 / 流式→非流式回退 / 刷新后手动重试）。
    // 丢失响应后的重发因此只会重放服务端已提交的结果，不会重复追加用户消息。
    // 发送新消息或重试前清掉残留的失败占位气泡，避免旧的红色「重试」按钮一直挂在历史消息中间
    msgs.value = msgs.value.filter((m) => !m.failed);
    const sendKey = retryKey || createTeachingIdempotencyKey('msg');
    lastSendKey = sendKey;
    lastSendKeyText = text;
    lastSendKeyRevision = session.value.revision;
    if (!skipUserPush) pushMsg({ role: 'user', text, time: nowTime(), ...(images.length ? { images } : {}) });
    // 发送即留痕（未确认送达）：中途刷新时据此恢复气泡/给重发入口（见 markInflight 注释）
    markInflight(session.value.sessionId, text, session.value.revision, sendKey, images.length);
    quickReplies.value = [];
    openingQuestion.value = '';
    confirmCheck.value = null;
    assessTarget.value = null;
    typing.value = true;
    stopRequested = false;
    scrollDown();
    let autoRetries = 0;
    try {
      let r: MessageResult | null = null;
      for (let attempt = 0; attempt <= SEND_MAX_AUTO_RETRIES; attempt += 1) {
        if (attempt > 0) {
          // 退避 0.8s → 2s；等待期间仍可点「停止」
          await new Promise((resolve) => window.setTimeout(resolve, attempt === 1 ? 800 : 2000));
          if (stopRequested || !session.value) return false;
        }
        // 停滞看门狗：流式与回退阶段都算——收到任意 delta/restart/心跳注释行会重置。
        // 90s 无任何传输活动即中止，避免 typing 永久为 true（#111/#113）；心跳续命后
        // 健康慢回合不再被误杀（#128），永挂任务由下方总闸兜底。
        let watchdog = 0;
        const armWatchdog = () => {
          if (watchdog) window.clearTimeout(watchdog);
          watchdog = window.setTimeout(() => {
            turnTimedOut = true;
            stopRequested = true;
            getStreamAbort()?.abort();
            setStreamAbort(null);
          }, SEND_STALL_TIMEOUT_MS);
        };
        armWatchdog();
        const deadline = window.setTimeout(() => {
          turnTimedOut = true;
          stopRequested = true;
          getStreamAbort()?.abort();
          setStreamAbort(null);
        }, SEND_TOTAL_TIMEOUT_MS);
        try {
          r = await sendTurnOnce(text, armWatchdog, sendKey, images);
        } catch (err) {
          if (turnTimedOut) throw Object.assign(new Error('回复超时'), { turnTimedOut: true });
          if (stopRequested || (err as { cancelled?: boolean })?.cancelled) throw err;
          if (attempt < SEND_MAX_AUTO_RETRIES && isAutoRetryableSendError(err)) {
            autoRetries += 1;
            if (streamingBubbleIndex.value >= 0) {
              msgs.value.splice(streamingBubbleIndex.value, 1);
              streamingBubbleIndex.value = -1;
            }
            continue;
          }
          throw err;
        } finally {
          if (watchdog) window.clearTimeout(watchdog);
          window.clearTimeout(deadline);
        }
        break;
      }
      if (!r) throw new Error('发送失败');
      session.value.revision = r.revision ?? session.value.revision + 1;
      // 收到 final 即代表服务端已原子落库本轮用户消息（commitTurnState 在 final 前完成）
      // → 送达确认，清除在途留痕，避免下次刷新误报未送达。
      clearInflight(session.value.sessionId);
      const aiMsg = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
      await applyTurnResult(r, aiMsg);
      // 本轮回复已送达：老师末问的结算门禁已回应，常驻提示撤掉（否则用户会以为还没回应）
      if (settleBlock.value?.action === 'composer') settleBlock.value = null;
      return true;
    } catch (e) {
      // 离页/用户停止：静默丢弃，不重发也不展示失败气泡
      if ((e as { cancelled?: boolean })?.cancelled || stopRequested && !turnTimedOut) return false;
      // 流式气泡可能已有部分内容：移除后展示统一失败气泡
      if (streamingBubbleIndex.value >= 0) msgs.value.splice(streamingBubbleIndex.value, 1);
      const raw = e as SessionErrorShape;
      const status = Number(raw?.response?.status || raw?.status || 0);
      const errorPayload = raw?.response?.data?.error;
      const staleCode = String(
        (typeof errorPayload === 'string' ? errorPayload : errorPayload?.code) || raw?.code || ''
      );
      /* 后台先落库、前端先失败：先按数据库对账。异常/超时后进入持续「同步中」只读轮询（2.5s，窗口 300s，
         覆盖 169–269s 长回合+板书 90s）；已落库即收尾，只有窗口耗尽才落失败气泡。不写不重发，保留同 key 幂等。 */
      if (!stopRequested || turnTimedOut) {
        // 服务端明确失败（带内 error / 4xx）不进入长等；超时/断流/传输错误/5xx/幂等 in-flight 才持续对账
        const transient = turnTimedOut || !!raw?.partialStream || staleCode === 'TEACHING_MESSAGE_IN_FLIGHT'
          || (!raw?.serverError && (status === 0 || status >= 500));
        const outcome = await awaitServerReconcile({
          reconcile: reconcileFromServer,
          cancelled: () => !session.value || !typing.value,
          transient,
        });
        if (outcome === 'synced') { toast.info('已同步最新回复'); return true; }
        if (outcome === 'cancelled') return false;
      }
      if ((e as { turnTimedOut?: boolean })?.turnTimedOut) {
        // 超时中止后清空旧幂等键：用户点「重试」时按新请求重发，与手动重发保持同一逻辑
        lastSendKey = null;
        pushMsg({ role: 'ai', text: '回复超时，已停止等待。你可以点重试或直接继续输入。', time: nowTime(), failed: true });
        return false;
      }
      // 陈旧 revision（多标签页/刷新竞态）：同步最新 revision 后重发一次，避免重试死循环
      if (staleCode.includes('TEACHING_SESSION_STALE') && session.value && allowStaleRetry) {
        try {
          const fresh = (await startSessionByMode()) as { revision?: number } | null;
          if (typeof fresh?.revision === 'number') session.value.revision = fresh.revision;
        } catch { /* 同步失败则直接展示失败气泡 */ }
        // 重发不再重复推送用户气泡：首轮已经乐观渲染过，再推一次就是两条同样的「你」
        return await doSend(text, false, true, undefined, images);
      }
      // 服务端明确拒绝（4xx，如图片超限/格式不符 400）：带上原文，用户知道该删图还是改字
      const serverMsg = String(typeof errorPayload === 'string' ? '' : errorPayload?.message || '').trim();
      // 服务端已明确返回失败时清空旧幂等键，保证点红色「重试」与手动重发行为完全一致（不复放失败状态）
      lastSendKey = null;
      pushMsg({
        role: 'ai',
        text: serverMsg
          ? `这条消息没有发出去：${serverMsg}`
          : autoRetries > 0 ? `这次回复失败了（已自动重试 ${autoRetries} 次）。` : '这次回复失败了。',
        time: nowTime(),
        failed: true,
      });
      return false;
    } finally {
      streamingBubbleIndex.value = -1;
      typing.value = false;
      turnTimedOut = false;
      scrollDown();
    }
  }

  async function retryLast() {
    // 发送中/结算中/已完课不放行重试：防连点竞态与幽灵回合
    if (typing.value || finalizing.value || completed.value) return;
    msgs.value = msgs.value.filter((m) => !m.failed);
    // 只发图不打字的失败回合也要能重试（text 为空但图片仍在）
    if (!lastUserText && !lastUserImages.length) return;
    // 失败回合的用户气泡还留在列表里（过滤只清失败气泡）：重试复用它，不再追加第二条同样的「你」
    const last = msgs.value[msgs.value.length - 1];
    const reuseUserBubble = last?.role === 'user' && last.text === lastUserText;
    // 幂等键只在「同一文本 + 同一 revision」时复用：对账可能把 revision 追到服务端最新值，
    // 这时请求体已变化，再用旧 key 会被判成 key 复用冲突（409），重试永远打不通。
    const reuseSendKey = lastSendKeyText === lastUserText && lastSendKeyRevision === session.value?.revision
      ? lastSendKey || undefined
      : undefined;
    await doSend(lastUserText, true, reuseUserBubble, reuseSendKey, lastUserImages);
  }

  /** 停止生成时把「本轮是主动取消」传给发送链路（状态本身仍由主 SFC 的停止按钮维护） */
  function requestStop() {
    stopRequested = true;
  }

  /** 刷新后恢复在途留痕：让「重试」沿用刷新前的文本与幂等键（服务端已提交则只重放结果） */
  function restoreInflightSend(text: string, key: string | null) {
    lastUserText = text;
    lastSendKey = key;
    lastSendKeyText = text;
  }

  /* ---------- 结算进度（#115 复测） ----------
     结算链 = 自动关课 + wrapup LLM + 任务结算，实测约 60s。旧实现只有一个静默 Promise：
     没有 loading、没有阶段、没有计时，用户无法区分「正在处理」和「点了没反应」。
     阶段来自 finalizeSessionReliably 的轮询回调（服务端 finalization 状态），不是假进度条。 */
  const settleStage = ref<'closure' | 'settle'>('closure');
  /** end_only（结束学习、不计入完成）没有任务结算步；模型判定完课不自动进反馈 */
  const settleMode = ref<'complete' | 'end'>('complete');
  const settleAutoEnter = ref(true);
  /* 2026-12-18：用户要求撤除「已等待 N 秒」计时显示，连秒表与慢提示一起删，只留阶段步骤。 */
  function startSettleProgress(mode: 'complete' | 'end', autoEnter: boolean) {
    settleMode.value = mode;
    settleAutoEnter.value = autoEnter;
    settleStage.value = 'closure';
  }
  /** 轮询到的服务端状态：taskCompletion=processing/completed 或会话已完结 → 进入第二阶段。
      阶段只前进不回退（轮询偶发拿回旧状态时不把进度倒放）。 */
  function onFinalizeProgress(state: {
    session?: { status?: string }
    finalization?: { taskCompletion?: string; sessionClosure?: string } | null
  }) {
    if (settleMode.value === 'end' || settleStage.value === 'settle') return;
    const taskStep = state.finalization?.taskCompletion;
    if (
      taskStep === 'processing' || taskStep === 'completed'
      || state.finalization?.sessionClosure === 'completed'
      || state.session?.status === 'completed'
    ) {
      settleStage.value = 'settle';
    }
  }

  /* ---------- 结算成功后的自动进入反馈 ----------
     用户复测：结算完成后停在「本节完成」浮层，没人点就不知道反馈已经好了。
     自动进入带可见倒计时与「留在此页」——延伸学习等出口不被自动跳转吃掉。 */
  const EVALUATION_AUTO_ENTER_SECONDS = 6;
  const evaluationRedirectLeft = ref(0);
  let evaluationRedirectTimer = 0;
  function cancelEvaluationRedirect() {
    if (evaluationRedirectTimer) window.clearInterval(evaluationRedirectTimer);
    evaluationRedirectTimer = 0;
    evaluationRedirectLeft.value = 0;
  }
  function scheduleEvaluationRedirect() {
    cancelEvaluationRedirect();
    evaluationRedirectLeft.value = EVALUATION_AUTO_ENTER_SECONDS;
    evaluationRedirectTimer = window.setInterval(() => {
      evaluationRedirectLeft.value -= 1;
      if (evaluationRedirectLeft.value > 0) return;
      cancelEvaluationRedirect();
      if (evaluationUrl.value) router.replace(evaluationUrl.value);
    }, 1000);
  }

  const offBoardSubmit = onBoardSubmitRequest((prompt) => {
    if (!typing.value && !completed.value && !finalizing.value && !checkpointPending.value) void doSend(prompt);
  });
  onScopeDispose(offBoardSubmit);

  return {
    // 发送链路
    send, sendDirect, doSend, retryLast, requestStop,
    syncRevisionFromServer, reconcileFromServer,
    streamingBubbleIndex, supplementSearching, turnStageHint, supplementPublishedLabel,
    // 图片附件
    pendingImages, imageInputEl, brokenImages, isImgBroken, markImgBroken,
    removePendingImage, pickImages, onPickImageFiles, onComposerPaste,
    // 在途留痕（boot 恢复历史时使用）
    markInflight, clearInflight, readInflight, restoreInflightSend,
    // 结算进度 / 自动进反馈
    settleStage, settleMode,
    startSettleProgress, onFinalizeProgress,
    evaluationRedirectLeft, cancelEvaluationRedirect, scheduleEvaluationRedirect,
  };
}

export type TeachingSession = ReturnType<typeof useTeachingSession>;
