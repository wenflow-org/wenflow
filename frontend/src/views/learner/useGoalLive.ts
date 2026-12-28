/** 目标规划会话状态管理（goal-conversation skill 驱动）：只做交互/展示与本地视图恢复（localStorage），不新增落库。 */
import { computed, reactive, ref } from 'vue';
import { normalizeGoalProposal } from '@/components/goal/goalProposal';
import {
  getGoalConversationCid,
  getGoalConversationMsgs,
  setGoalConversationCid,
  setGoalConversationMsgs,
  setGoalPendingStart,
  removeGoalPendingStart,
  removeGoalConversationStorage
} from '@/utils/sessionCleanup';
import { createGoalLiveRecovery, createGoalTurnReconciler, turnSnapshotBaseline } from './goalLiveRecovery';
import {
  startGoalConversation,
  replyGoalConversation,
  getGoalConversation,
  regenerateGoalConversation,
  streamStartGoalConversation,
  streamReplyGoalConversation,
  streamRegenerateGoalConversation,
  type GoalConversationEnvelope,
  type GoalUnderstanding,
  type GoalTerminalKind
} from '@/api/goalConversation';
// 气泡时间标签单一实现（nowTime / formatMsgTime 同源），见 learningChat.ts 注释
import { nowTime, formatMsgTime } from './learningChat';
import { createStreamingDeltaBatcher } from '@/utils/streamingDeltaBatcher';
import { classifyFailure, isFailedEnvelope } from './goalLiveHelpers';
import { GOAL_FIELD_DEFS, buildGoalUnderstandingFields } from '@/components/goal/goalUnderstanding';
import { normalizeGoalActionWording } from './goal-conversation/goalWording';

// 字段读取与三态判定在 components/goal/goalUnderstanding（C 端与管理台共用）；旧测试从此处导入，保留再导出。
export { normalizeFieldValue, resolveFieldStatus } from '@/components/goal/goalUnderstanding';

export interface LiveMessage {
  role: 'user' | 'ai';
  content: string;
  time: string;
  failed?: boolean;
  id?: string;
  /** P2-14：随消息持久化的快捷补充选项（刷新/恢复后仍可点选） */
  quickReplies?: Array<{ text: string; icon?: string }>;
}

export interface LiveField {
  key: string;
  label: string;
  value: string;
  /** done=用户已确认；default=系统默认/推断（需校准）；todo=还没聊到 */
  status: 'done' | 'default' | 'todo';
  fresh?: boolean;
}

/** 会话代次：reset/resetView 自增；在途流式响应落地前校验代次，过期响应整体丢弃，避免把已清空状态写回。 */
let generation = 0;
/** 当前在途流式请求的 AbortController（stop() 中止生成用） */
let currentAbort: AbortController | null = null;
/** 用户主动点击「停止生成」：中止后置 failed 提供重试入口（区别于离页中止的静默） */
let userStopped = false;
/** 恢复出的未完成回合实时态（generating=服务端幂等缓存仍有同 key 在途任务） */
const pendingStatus = ref<'generating' | 'failed' | ''>('');
/** 最近一次逻辑发送的幂等键：失败重试复用同一 key（服务端重放），避免重试变成新的模型回合。 */
let lastRunKey: { key: string; action: 'start' | 'reply' | 'confirm' | 'supplement'; text: string; conversationId: string } | null = null;

/** 硬阻断拒绝文案标记（初判/重判两版都含此句）；#213：completed 无路径只有硬阻断一种正常终局要展示原因。 */
const HARD_BLOCK_REFUSAL_MARKER = '不会生成学习路径';

const conversationId = ref('');
const messages = ref<LiveMessage[]>([]);
/** 流式渐进渲染：SSE delta 累积的原始模型文本（goal skill 为 JSON 输出，final 到达前展示此文本；到达后以官方消息为准） */
const streamingText = ref('');
let messageSeq = 0;
const pushMessage = (m: LiveMessage): LiveMessage => {
  const withId: LiveMessage = { ...m, id: m.id ?? `m_${Date.now().toString(36)}_${++messageSeq}` };
  messages.value.push(withId);
  return withId;
};
const stage = ref<'understanding' | 'proposing' | 'ready' | 'completed' | ''>('');
const isCompleted = ref(false);
/** 分诊硬阻断终局（completed 且不会生成路径）：视图据此展示阻断说明而非「路径已创建」假成功 */
const hardBlocked = ref(false);
/** 显式终局类型（持久化在服务端 collectedData）：区分 path_bound / hard_blocked / answer_only / no_path。 */
const terminalKind = ref<GoalTerminalKind | ''>('');
/** 无路径终局（answer-only / no_path）可继续补充目标，不锁死对话 */
const reopenableTerminal = computed(() => terminalKind.value === 'answer_only' || terminalKind.value === 'no_path');
const understanding = ref<GoalUnderstanding>({});
const collected = ref<Record<string, unknown>>({});
const quickReplies = ref<Array<{ text: string; icon?: string }>>([]);
const confirmedProposal = ref<Record<string, unknown> | null>(null);
/** 进入态（2026-11-17）：exploratory 时左栏不展示「待补充维度」，避免把开放接触拍成问卷。 */
const entryState = computed<'focused' | 'exploratory' | ''>(() => (
  understanding.value.entry_state === 'exploratory'
    ? 'exploratory'
    : understanding.value.entry_state === 'focused' ? 'focused' : ''
));
const learningPath = ref<{ id: string; status?: string } | null>(null);
/** completed 无路径时服务端给出的说明（硬阻断拒绝文案已落库；普通成功终局收尾语仍由 done 面板承载）。 */
const completionNote = ref('');
const sending = ref(false);
const failed = ref<'start' | 'reply' | 'confirm' | 'supplement' | 'resume' | ''>('');
/** 最近一次失败的用户可读原因（如服务端 409 原文）：确认失败由方案面板展示，不丢原文。 */
const failedMessage = ref('');
const resumeErrorStatus = ref<number | null>(null);
/** 只按服务端明确配置错误或已知传输标记区分原因，未知失败不推断为断网。 */
const failureKind = ref<'configuration' | 'transport' | 'timeout' | ''>('');
const startFailureMessage = computed(() => {
  const receipt = '你的消息已保留，但尚未收到 AI 回复。';
  if (pendingStatus.value === 'generating') return `${receipt}回复仍在生成中，稍候会自动同步，也可点击重试继续。`;
  if (failureKind.value === 'configuration') return `${receipt}AI 模型尚未配置，请联系管理员配置后重试。`;
  if (failureKind.value === 'transport') return `${receipt}请求连接中断，请检查连接后重试。`;
  if (failureKind.value === 'timeout') return `${receipt}等待已超时，可以重试。`;
  return `${receipt}请重试。`;
});

/** 最近一次「用户主动停止」的动作：与 failed 并行记录。主动中止不是故障，
    视图据此显示「已停止」而非「连接失败」（failed 仍置位以保留重试入口） */
const stopped = ref<'start' | 'reply' | 'confirm' | 'supplement' | ''>('');
const lastPayload = ref('');
const freshKeys = ref<string[]>([]);
const started = ref(false);
/** 显式挂载资料 id：undefined=未声明（存量会话沿用自动扫库语义）；数组（含 []）=显式口径，随 start/reply/confirm 携带。 */
const attachedMaterialIds = ref<string[] | undefined>([]);
/** 入口链接的专题引用（?topic= / ?code=）：原样透传，由服务端在 start 时解析归属；前端不解析、不展示专题界面。 */
const topicEntryRef = ref<{ slug: string; code?: string } | null>(null);

/* 打字确认词表已退役：键入文本一律走普通 reply；确认只认界面「查看并确认」按钮。 */

const fields = computed<LiveField[]>(() =>
  buildGoalUnderstandingFields(understanding.value, collected.value, stage.value)
    .map((f) => ({ ...f, fresh: freshKeys.value.includes(f.key) }))
);

const filledCount = computed(() => fields.value.filter((f) => f.status === 'done').length);
/** 系统默认/推断项：展示但不计入「已确认」进度 */
const defaultCount = computed(() => fields.value.filter((f) => f.status === 'default').length);
/** 还没聊到的维度：进度提示只按这个算「还差几项」 */
const missingCount = computed(() => fields.value.filter((f) => f.status === 'todo').length);

const stageIndex = computed(() => {
  if (stage.value === 'completed' || stage.value === 'ready' || isCompleted.value) return 3;
  if (stage.value === 'proposing') return 2;
  return 1;
});

const proposal = computed(() => normalizeGoalProposal(confirmedProposal.value, understanding.value));
function applyEnvelope(env: GoalConversationEnvelope, opts: { userText?: string; replaceMessages?: boolean; markFailed?: boolean } = {}, gen = generation) {
  // 会话代次不一致：会话已被重置，丢弃过期响应
  if (gen !== generation) return;
  // final 到达：流式气泡完成，以官方消息为准
  streamingText.value = '';
  const core = env.internal?.core;
  const ext = env.internal?.ext?.goalConversation;
  // R14：确认入口在对话下方、输入框上方；模型生成的「点旁边的『查看并确认』」统一归一为
  // 「点下方的『查看并确认』」（final 的 userVisible 与恢复快照的 AI 消息都覆盖，历史会话同样生效）。
  const visibleText = normalizeGoalActionWording(env.userVisible || '');

  if (core?.conversationId) {
    conversationId.value = core.conversationId;
    setGoalConversationCid(core.conversationId);
    // 首轮已拿到会话 id：未完成出站记录不再需要（后续刷新走 URL/GET 恢复）
    removeGoalPendingStart();
  }
  // stage 兜底：后端字段缺省时按已开始对话处理（澄清阶段），避免 started=true 但
  // stage='' 的非法组合（A1：此前会导致 stageIndex 无意义回退第 1 步但无文案）
  const rawStage = core?.stage;
  stage.value = rawStage === 'understanding' || rawStage === 'proposing' || rawStage === 'ready' || rawStage === 'completed'
    ? rawStage
    : 'understanding';
  // confidence：信封仍带该字段，但页面从不渲染（2026-09-27 死状态清理），不再维护
  isCompleted.value = core?.isCompleted === true;  learningPath.value = core?.learningPath ?? null;
  // #213：completed 且无路径的硬阻断拒绝文案必须上屏（已落库，GET 可重建）；其余旧异常态不误判。
  const isHardBlockRefusal = !!visibleText && visibleText.includes(HARD_BLOCK_REFUSAL_MARKER);
  // 显式终局类型优先；老信封没有该字段时确定性回退（硬阻断标记 → 已绑路径 → 无路径）。
  const resolvedTerminalKind: GoalTerminalKind | '' = core?.terminalKind
    || (core?.hardBlocked === true
      ? 'hard_blocked'
      : stage.value === 'completed'
        ? (learningPath.value ? 'path_bound' : 'no_path')
        : '');
  terminalKind.value = resolvedTerminalKind;
  const hardBlockedTerminal = resolvedTerminalKind === 'hard_blocked' || core?.hardBlocked === true;
  completionNote.value = stage.value === 'completed' && !learningPath.value && hardBlockedTerminal
    ? visibleText
    : (stage.value === 'completed' && !learningPath.value && isHardBlockRefusal ? visibleText : '');
  // 服务端 structured 标记优先；completionNote 兜住老信封没有 hardBlocked 但带拒绝原文的场景。
  hardBlocked.value = hardBlockedTerminal;
  // 只有 path_bound 终局才清本地恢复入口；answer-only / 硬阻断仍允许回来补充。
  if (stage.value === 'completed' && resolvedTerminalKind === 'path_bound') removeGoalConversationStorage();

  const prevValues = new Map(fields.value.map((f) => [f.key, f.value]));
  if (ext?.understanding) understanding.value = ext.understanding;
  if (ext?.collected) collected.value = ext.collected;
  confirmedProposal.value = ext?.confirmedProposal ?? null;
  quickReplies.value = env.renderHints?.quickReplies ?? ext?.quickReplies ?? [];

  // 新收录字段高亮
  const fresh: string[] = [];
  for (const f of fields.value) {
    if (f.status === 'done' && prevValues.get(f.key) !== f.value) fresh.push(f.key);
  }
  freshKeys.value = fresh;

  // 消息：优先使用后端返回的完整历史
  if (Array.isArray(env.meta?.messages) && env.meta.messages.length > 0) {
    messages.value = env.meta.messages.map((m) => {
      const row = m as { role: 'user' | 'ai'; content: string; time: string; quickReplies?: Array<{ text: string; icon?: string }> };
      return {
        role: row.role,
        content: row.role === 'ai' ? normalizeGoalActionWording(row.content) : row.content,
        time: formatMsgTime(row.time),
        id: `h_${Math.random().toString(36).slice(2, 10)}`,
        ...(Array.isArray(row.quickReplies) && row.quickReplies.length ? { quickReplies: row.quickReplies } : {}),
      };
    });
  } else {
    // 乐观插入后可能已有用户气泡，避免重复
    if (opts.userText) {
      const last = messages.value[messages.value.length - 1];
      if (!(last?.role === 'user' && last.content === opts.userText)) {
        pushMessage({ role: 'user', content: opts.userText, time: nowTime() });
      }
    }
    // 普通成功终局的收尾语不落库（由 done 面板承载）；硬阻断 / answer-only / no_path 的正文必须上屏。
    const terminalNeedsText = !learningPath.value
      && (isHardBlockRefusal || resolvedTerminalKind === 'answer_only' || resolvedTerminalKind === 'no_path');
    if (visibleText && (stage.value !== 'completed' || terminalNeedsText)) {
      pushMessage({ role: 'ai', content: visibleText, time: nowTime() });
    }
  }
  // 硬阻断终局例外：阻断说明必须可见；resume 的 meta.messages 分支也只能在这里补挂（按内容去重）。
  if (visibleText && hardBlocked.value
    && !messages.value.some((m) => m.role === 'ai' && m.content === visibleText)) {
    pushMessage({ role: 'ai', content: visibleText, time: nowTime() });
  }
  // P2-14：恢复时只看最后一条 AI 消息回填当前轮快选；终态/最后一条是 user 时不跨回合复活旧胶囊。
  if (!quickReplies.value.length && stage.value !== 'completed' && !isCompleted.value && !hardBlocked.value) {
    const lastMsg = messages.value[messages.value.length - 1];
    if (lastMsg?.role === 'ai' && Array.isArray(lastMsg.quickReplies) && lastMsg.quickReplies.length) {
      quickReplies.value = lastMsg.quickReplies;
    }
  }
  // 失败信封：给最后一条 AI 消息补 failed 标记，页面即可用既有 msg__retry 提供重试入口。
  if (opts.markFailed) {
    for (let i = messages.value.length - 1; i >= 0; i -= 1) {
      if (messages.value[i].role === 'ai') { messages.value[i].failed = true; break; }
    }
  }
  setGoalConversationMsgs(JSON.stringify(messages.value.slice(-60)));
  started.value = true;
}

/** 可恢复回合（尾随 user 恢复/自动对账/无 cid 的 start 恢复）——实现见 goalLiveRecovery.ts */
const recovery = createGoalLiveRecovery({
  conversationId, messages, streamingText, started, failed, stopped, failureKind,
  pendingStatus, lastPayload,
  getGeneration: () => generation,
  isSending: () => sending.value,
  setLastRunKey: (entry) => { lastRunKey = entry; },
  pushMessage: (m) => { pushMessage(m); },
  applySnapshot: (env, gen) => { applyEnvelope(env, { replaceMessages: true }, gen); },
});

/** 发送停滞阈值 240s（> 后端 180s 硬超时；旧 90s 会把代理缓冲 `: hb` / 首轮 60–90s 慢回合误判成 failed='start'）；总闸 600s 保留 */
const GOAL_SEND_STALL_TIMEOUT_MS = 240_000;
/** 非流式回退期间没有 SSE 心跳续命：330s 覆盖 AI_REQUEST_TIMEOUT(300s) 超时 + 余量，不再沿用旧 90s 余时 */
const GOAL_FALLBACK_WATCHDOG_MS = 330_000;
/** 单次发送总闸：心跳只证明传输活着，总闸保证永挂任务最终有超时出口 */
const GOAL_SEND_TOTAL_TIMEOUT_MS = 600_000;
async function run(
  action: 'start' | 'reply' | 'confirm' | 'supplement',
  text: string,
  retryKey?: string,
) {
  const gen = generation;
  const reconcileBaseline = turnSnapshotBaseline(messages.value);
  sending.value = true;
  failed.value = '';
  pendingStatus.value = '';
  recovery.clearPoll();
  failedMessage.value = '';
  stopped.value = '';
  failureKind.value = '';
  lastPayload.value = text;
  // 流式渐进渲染：SSE delta 累积实时上屏，final 到达后以官方消息为准替换。
  streamingText.value = '';
  userStopped = false;
  // 停滞看门狗 + 总闸（#129）：此前本页对「请求未达服务端/连接挂起」没有任何超时出口——
  // sse.ts 连接超时与空闲超时触发后 abort 会被标成 cancelled，而这里把它当「离页中止」
  // 静默吞掉，sending 复位但无任何失败提示（实测一次卡 25 分钟）。现在 delta/心跳都续命，
  // 90s 无传输活动或 10min 总闸到点即中止，给「回复超时」失败气泡 + 重试入口。
  let timedOut = false;
  let watchdog = 0;
  let deadlineTimer = 0;
  const killTurn = () => {
    timedOut = true;
    abortRef?.abort();
  };
  const armWatchdog = (ms: number = GOAL_SEND_STALL_TIMEOUT_MS) => {
    if (watchdog) window.clearTimeout(watchdog);
    watchdog = window.setTimeout(killTurn, ms);
  };
  const abort = new AbortController();
  const abortRef = abort;
  deadlineTimer = window.setTimeout(killTurn, GOAL_SEND_TOTAL_TIMEOUT_MS);
  armWatchdog();
  /* 流式 UI 批处理：SSE 可能每几十毫秒来电一次，合并为每帧一次 streamingText 更新，
     避免整页每 chunk 重跑 Markdown + DOMPurify + 贴底布局。 */
  const deltaBatcher = createStreamingDeltaBatcher((delta) => {
    if (gen === generation) streamingText.value += delta;
  });
  const onDelta = (t: string) => {
    if (gen === generation) deltaBatcher.push(t);
    armWatchdog();
  };
  // start 的早期会话事件：一落完用户消息就拿到 conversationId，立刻写状态/localStorage，
  // URL watcher 随即替换到 /goal-conversation/:id——刷新/断网后仍能 GET 回本会话并识别 pending。
  const onConversation = (cid: string) => {
    if (gen !== generation || !cid) return;
    conversationId.value = cid;
    setGoalConversationCid(cid);
    removeGoalPendingStart();
  };
  currentAbort = abort;
  /* R14：发送期间终态兜底对账（实现见 goalLiveRecovery.createGoalTurnReconciler）。SSE 正常收尾
     时 finally 清定时器；连接半开（无 EOF）/丢 final/看门狗到点才靠 GET 快照接住已落库的终态：
     一次应用 messages/quickReplies/understanding/proposal 并退出 sending，不再永远停在等待文案。 */
  const turnReconciler = createGoalTurnReconciler({
    getGeneration: () => generation,
    isSending: () => sending.value,
    getConversationId: () => conversationId.value,
    getBaseline: () => reconcileBaseline,
    applySnapshot: (snapshot, g) => {
      failed.value = '';
      stopped.value = '';
      failureKind.value = '';
      pendingStatus.value = '';
      sending.value = false;
      applyEnvelope(snapshot, { replaceMessages: true }, g);
      streamingText.value = '';
    },
    handoffPending: (snapshot, cid) => {
      sending.value = false;
      recovery.restorePendingTurn(snapshot, cid);
    },
    abortInFlight: () => { if (currentAbort === abort) { try { abort.abort(); } catch { /* noop */ } } },
  });
  turnReconciler.start();
  // 非流式回退没有 signal 参数：停止等待时放弃其结果，不宣称取消服务端任务。
  const waitForFallback = <T>(request: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
    const onAbort = () => reject(Object.assign(new Error('已停止等待'), { cancelled: true }));
    abort.signal.addEventListener('abort', onAbort, { once: true });
    if (abort.signal.aborted) onAbort();
    request.then(resolve, reject).finally(() => abort.signal.removeEventListener('abort', onAbort));
  });
  const idempotencyKey = retryKey || (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `goal-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
  lastRunKey = { key: idempotencyKey, action, text, conversationId: conversationId.value };
  // 首轮出站记录：拿到 conversationId 前失败/刷新时，入口页据此恢复用户气泡 + 重试入口，
  // 重试复用同一幂等键（服务端 in-flight/结果缓存重放，不重复落用户消息/不重复调模型）。
  if (action === 'start') setGoalPendingStart(text, idempotencyKey);
  // 挂载列表始终上送本页的显式口径（没挂就是 []）：它只代表学习者自己的资料。
  // 专题会话的包内资料由服务端作底座合并，前端不感知专题（2026-12-13）。
  // 入口链接上的专题引用只在 start 回合透传，口令缺省时不上送该键。
  const topicEntry = topicEntryRef.value
    ? { topicSlug: topicEntryRef.value.slug, ...(topicEntryRef.value.code ? { topicCode: topicEntryRef.value.code } : {}) }
    : {};
  try {
    let env: GoalConversationEnvelope | null = null;
    try {
      if (action === 'start') {
        env = await streamStartGoalConversation(text, { materialIds: attachedMaterialIds.value, ...topicEntry }, { onDelta, onActivity: armWatchdog, onConversation, signal: abort.signal, idempotencyKey });
      } else if (action === 'confirm') {
        env = await streamReplyGoalConversation(conversationId.value, text, { confirmProposal: true, materialIds: attachedMaterialIds.value }, { onDelta, onActivity: armWatchdog, signal: abort.signal, idempotencyKey });
      } else if (action === 'supplement') {
        env = await streamRegenerateGoalConversation(conversationId.value, text, { onDelta, onActivity: armWatchdog, signal: abort.signal, idempotencyKey });
      } else {
        env = await streamReplyGoalConversation(conversationId.value, text, { materialIds: attachedMaterialIds.value }, { onDelta, onActivity: armWatchdog, signal: abort.signal, idempotencyKey });
      }
    } catch (streamError) {
      const e = streamError as { cancelled?: boolean; transport?: boolean; recoveryEnvelope?: GoalConversationEnvelope };
      // 超时/主动停止交给外层统一收尾，避免落两条错误消息，也绝不自动重发。
      if (timedOut || userStopped || e.cancelled || gen !== generation) throw streamError;
      if (e.recoveryEnvelope) {
        // 422 恢复信封：模型部分产出可用，先落屏；若信封标记失败（如结构化输出连续校验失败），
        // 同步置 failed 并给消息打 failed 标记，让页面既有「重试」入口可用
        const recoveryFailed = isFailedEnvelope(e.recoveryEnvelope);
        applyEnvelope(e.recoveryEnvelope, {
          userText: action === 'supplement' ? '' : text,
          markFailed: recoveryFailed
        }, gen);
        if (recoveryFailed) failed.value = action;
      } else if (!e.transport) {
        throw streamError;
      } else {
        // 传输层失败且未收到任何内容：回退非流式重发（复用同一 idempotencyKey 避免重复调模型）
        // 回退请求走 axios（300s，无 SSE 心跳）：必须把停滞看门狗重新按回退窗口续上，
        // 否则沿用 SSE 阶段剩下的旧 90s 期限，长回合会在回退中途被 killTurn 掐成「首轮失败」。
        armWatchdog(GOAL_FALLBACK_WATCHDOG_MS);
        if (action === 'start') {
          env = await waitForFallback(startGoalConversation(text, { materialIds: attachedMaterialIds.value, ...topicEntry, idempotencyKey }));
        } else if (action === 'confirm') {
          env = await waitForFallback(replyGoalConversation(conversationId.value, text, { confirmProposal: true, materialIds: attachedMaterialIds.value, idempotencyKey }));
        } else if (action === 'supplement') {
          env = await waitForFallback(regenerateGoalConversation(conversationId.value, text, { idempotencyKey }));
        } else {
          env = await waitForFallback(replyGoalConversation(conversationId.value, text, { materialIds: attachedMaterialIds.value, idempotencyKey }));
        }
      }
    }
    if (abort.signal.aborted) throw Object.assign(new Error('已停止等待'), { cancelled: true });
    if (env) {
      applyEnvelope(env, { userText: action === 'supplement' ? '' : text }, gen);
    }
  } catch (e) {
    // 会话已被重置：过期失败不写入状态
    if (gen !== generation) return;
    if (timedOut || userStopped) {
      // R14：看门狗到点但后台其实已完成（丢 final/半开连接）——先回读快照，命中终态直接落地，不误报超时
      if (!userStopped) {
        const recovered = await turnReconciler.reconcileOnce();
        if (recovered !== 'none') return;
      }
      failed.value = action;
      failedMessage.value = userStopped ? '' : '等待已超时，可以重试。';
      if (userStopped) stopped.value = action;
      else failureKind.value = 'timeout';
      deltaBatcher.flush();
      const partial = streamingText.value.trim();
      // 打 failed 标记：重试（重新运行时过滤失败气泡；有会话时改走快照回读整页替换）不残留旧片段
      if (partial) pushMessage({ role: 'ai', content: partial, time: nowTime(), failed: true });
      // 主动停止的说明与恢复操作由页面统一呈现，部分回复不伪装为已完成。
      if (!userStopped && action !== 'start') {
        pushMessage({ role: 'ai', content: '尚未收到完整回复，等待已超时。后台任务可能仍在继续。', time: nowTime(), failed: true });
      }
      return;
    }
    if ((e as { cancelled?: boolean })?.cancelled) return;
    // R14：传输失败/无 final 且回退也失败时再回读一次快照：后端可能已落库或仍在生成，
    // 命中终态直接应用；命中 pending 交给既有恢复轮询，不必让用户刷新。
    {
      const recovered = await turnReconciler.reconcileOnce();
      if (recovered !== 'none') return;
    }
    failureKind.value = classifyFailure(e);
    // 非流式回退请求的 422 恢复信封：http 拦截器把后端 `error.details` 提升到 error.details；
    // 兼容旧测试/旧拦截器仍放在 response.data.data 的形态。与 SSE 路径的 recoveryEnvelope
    // 对齐处理（模型部分产出可用，应用后视为本轮已处理）。
    const axiosErr = e as {
      status?: number;
      details?: GoalConversationEnvelope;
      response?: {
        data?: {
          error?: string | { code?: string; details?: GoalConversationEnvelope };
          data?: GoalConversationEnvelope;
        };
      };
    };
    const errorBody = axiosErr?.response?.data?.error;
    const errorCode = errorBody && typeof errorBody === 'object' ? errorBody.code : undefined;
    const errorDetails = errorBody && typeof errorBody === 'object' ? errorBody.details : undefined;
    const axiosRecovery = axiosErr?.details ?? errorDetails ?? axiosErr?.response?.data?.data;
    if (axiosRecovery && (errorCode === 'STRUCTURED_OUTPUT_INVALID' || errorBody === 'STRUCTURED_OUTPUT_INVALID' || axiosErr.status === 422)) {
      const recoveryFailed = isFailedEnvelope(axiosRecovery);
      applyEnvelope(axiosRecovery, {
        userText: action === 'supplement' ? '' : text,
        markFailed: recoveryFailed
      }, gen);
      if (recoveryFailed) failed.value = action;
      return;
    }
    failed.value = action;
    {
      const business = e as { message?: string; response?: { data?: { error?: { message?: string } | string } } };
      const body = business.response?.data?.error;
      const msg = typeof body === 'string' ? body : body?.message || business.message;
      failedMessage.value = typeof msg === 'string' ? msg.trim() : '';
    }
    if (action !== 'start' && action !== 'supplement' && action !== 'confirm') {
      // 确认失败由方案面板内的错误条 + 重试承接：这里再落一条失败气泡，同屏会出现
      // 两个「重试」（2026-12-11 C 端移动走查）。
      // 服务端业务错误（SSE 带内 error，serverError=true）优先展示真实原因
      // （如「有进行中的课堂」），而不是笼统的"这次没有成功处理"；恢复信封场景已在上方 return。
      const business = e as { serverError?: boolean; message?: string };
      const content = business.serverError === true && typeof business.message === 'string' && business.message
        ? business.message
        : '这次没有成功处理你的回答，可以重试继续。';
      pushMessage({ role: 'ai', content, time: nowTime(), failed: true });
    }
    throw e;
  } finally {
    turnReconciler.clear();
    if (watchdog) window.clearTimeout(watchdog);
    window.clearTimeout(deadlineTimer);
    deltaBatcher.reset();
    // 仅当前代次负责收尾 sending，避免过期 run 的 finally 打断新会话的进行中状态
    if (gen === generation) {
      sending.value = false;
      streamingText.value = '';
    }
    if (currentAbort === abort) currentAbort = null;
  }
}
/** 中止当前流式生成：SSE 连接断开；已流出的部分在 run 的 catch 里落成消息（不随
    finally 清空消失），并置 stopped/failed 提供「已停止」文案与重试入口 */
function stop() {
  userStopped = true;
  currentAbort?.abort();
  currentAbort = null;
}

/**
 * 离页卸载专用中止：只断开在途请求，不置 userStopped，也不写 failed/stopped。
 * 否则组件卸载后模块级状态残留「已停止」，用户返回同一会话 URL 时输入框会被锁住。
 * run 的 catch 会把取消当静默收尾（finally 复位 sending/streamingText）。
 */
function abortForUnmount() {
  recovery.clearPoll();
  currentAbort?.abort();
  currentAbort = null;
}

async function send(text: string, skipUserPush = false) {
  const t = text.trim();
  // generating 等待态（刷新恢复自动对账中）：不接新消息/编辑重发，防与在途回合并发；等恢复/失败后再操作
  if (!t || sending.value || stopped.value || pendingStatus.value === 'generating') return;
  // 先上屏，再等 AI（与 supplement 一致）；skipUserPush=true 时调用方已替换消息（内联编辑）
  if (!skipUserPush) pushMessage({ role: 'user', content: t, time: nowTime() });
  started.value = true;
  setGoalConversationMsgs(JSON.stringify(messages.value.slice(-60)));
  if (!conversationId.value) {
    await run('start', t);
  } else {
    // 打字一律走普通 reply（仅 UI「查看并确认」按钮走 confirm 触发建路）
    await run('reply', t);
  }
}

async function confirm(retryKey?: string) {
  // generating 等待态：自动对账/重试进行中，确认动作不得与在途回合并发（走同 key 的 run 会先清轮询）
  if (!conversationId.value || sending.value || stopped.value || pendingStatus.value === 'generating') return;
  const label = '确认并生成路径';
  pushMessage({ role: 'user', content: label, time: nowTime() });
  setGoalConversationMsgs(JSON.stringify(messages.value.slice(-60)));
  await run('confirm', label, retryKey);
}

async function supplement(text: string) {
  const t = text.trim();
  if (!conversationId.value || !t || sending.value || stopped.value || pendingStatus.value === 'generating') return;
  pushMessage({ role: 'user', content: t, time: nowTime() });
  await run('supplement', t);
}

/** 失败重试时复用的幂等键：仅当仍是同一次逻辑发送（同 action/文本/会话）才复用。 */
function getRetryKey(): string | undefined {
  const action = failed.value;
  if (!action || action === 'resume' || !lastRunKey) return undefined;
  if (lastRunKey.action !== action) return undefined;
  if (lastRunKey.text !== lastPayload.value) return undefined;
  // start 不依赖会话 id（拿到早推的 conversationId 后仍是同一个 /start 幂等回合）；
  // reply/confirm/supplement 必须仍指向同一会话才复用，避免把旧 key 带到新会话。
  if (action !== 'start' && lastRunKey.conversationId !== conversationId.value) return undefined;
  return lastRunKey.key || undefined;
}

async function retry() {
  const action = failed.value;
  if (!action || sending.value) return;
  // 停止等待后已有会话 id：只回读服务端快照，不自动重放回复/确认。
  if (stopped.value && conversationId.value) {
    await resumeById(conversationId.value);
    return;
  }
  if (action === 'resume') {
    await resume();
    return;
  }
  const nextAction = action === 'start' ? 'start' : action === 'confirm' ? 'confirm' : action === 'supplement' ? 'supplement' : 'reply';
  const retryKey = getRetryKey();
  // 去掉失败提示消息再重试
  messages.value = messages.value.filter((m) => !m.failed);
  await run(nextAction, lastPayload.value, retryKey);
}

async function resume(): Promise<boolean> {
  const cid = getGoalConversationCid();
  if (!cid) return false;
  return resumeById(cid);
}

async function resumeById(cid: string): Promise<boolean> {
  const gen = generation;
  failed.value = '';
  resumeErrorStatus.value = null;
  sending.value = true;
  try {
    const env = await getGoalConversation(cid);
    if (gen === generation) {
      resumeErrorStatus.value = null;
      stopped.value = '';
      failureKind.value = '';
      // 恢复请求的会话 id 是权威：即使服务端信封暂时缺少 internal.core.conversationId，
      // 也必须沿用 cid。否则恢复后下一条消息会走 start 分支，新建一个 gc_xxx 会话。
      conversationId.value = cid;
      setGoalConversationCid(cid);
      // 恢复的是已存在的会话：挂载口径以服务端快照为准。
      // materialIds 为数组 = 该会话当初就是显式口径，原样还原（回传同一列表是幂等的）；
      // null/缺省 = 未声明（存量/自动扫库语义），保持 undefined，不用空数组把语义改写成显式。
      const restoredExt = env.internal?.ext?.goalConversation;
      const restoredIds = restoredExt?.materialIds;
      attachedMaterialIds.value = Array.isArray(restoredIds) ? [...restoredIds] : undefined;
    }
    applyEnvelope(env, { replaceMessages: true }, gen);
    if (gen === generation && messages.value.length === 0) {
      const cached = getGoalConversationMsgs();
      if (cached) messages.value = JSON.parse(cached) as LiveMessage[];
    }
    // 可恢复的未完成回合：用户消息已落库（先落库再调模型）但 AI 回复尚未完成/仍在生成。
    // 不再只剩一个用户气泡：给出明确失败态 + 重试入口，并沿用服务端记录的幂等键/原动作。
    if (gen === generation) recovery.restorePendingTurn(env, cid);
    return true;
  } catch (error) {
    if (gen === generation) {
      failed.value = 'resume';
      const status = error && typeof error === 'object' ? (error as { status?: unknown }).status : null;
      resumeErrorStatus.value = typeof status === 'number' ? status : null;
    }
    return false;
  } finally {
    if (gen === generation) sending.value = false;
  }
}

function hasSession(): boolean {
  // R13-B：先读响应式 conversationId——只读 localStorage 时 computed(stoppedWaitText 等)
  // 没有响应式依赖，会在入口首帧缓存 false，会话已建（URL 已是 gc_…）后仍显示「未创建会话」。
  return !!conversationId.value || !!getGoalConversationCid();
}

function restorePendingStart(): boolean {
  return recovery.restorePendingStart();
}

function reset(clearStorage = true) {
  // 自增代次：作废所有在途请求的响应，防止其把已清空的状态写回
  generation += 1;
  recovery.clearPoll();
  resumeErrorStatus.value = null;
  currentAbort?.abort();
  currentAbort = null;
  userStopped = false;
  sending.value = false;
  streamingText.value = '';
  conversationId.value = '';
  messages.value = [];
  stage.value = '';
  isCompleted.value = false;
  hardBlocked.value = false;
  terminalKind.value = '';
  understanding.value = {};
  collected.value = {};
  quickReplies.value = [];
  confirmedProposal.value = null;
  learningPath.value = null;
  completionNote.value = '';
  freshKeys.value = [];
  failed.value = '';
  failedMessage.value = '';
  pendingStatus.value = '';
  lastRunKey = null;
  stopped.value = '';
  failureKind.value = '';
  lastPayload.value = '';
  started.value = false;
  // 挂载口径回到「新对话默认」：显式空列表（干净起步，旧资料不会静默跟到下一次生成）
  attachedMaterialIds.value = [];
  if (clearStorage) {
    removeGoalConversationStorage();
    removeGoalPendingStart();
  }
}

/** 页面把挂载器里的当前列表同步进来（增删都整包覆盖，进入显式口径）。 */
function setAttachedMaterials(ids: string[]) {
  attachedMaterialIds.value = [...ids];
}

/** 页面把 URL 上的入口链接引用同步进来（null = 无）；只在 start 回合随请求透传。 */
function setTopicEntryRef(ref: { slug: string; code?: string } | null) {
  topicEntryRef.value = ref;
}

/**
 * 仅清内存状态、保留本地恢复入口：
 * SPA 内从旧会话切换回来时调用，避免模块级残留的上一轮对话直接上屏；
 * localStorage 保留，初始页仍可「继续上次的规划」恢复。
 */
function resetView() {
  reset(false);
}

export function useGoalLive() {
  return reactive({
    conversationId,
    messages,
    stage,
    stageIndex,
    isCompleted,
    hardBlocked,
    terminalKind,
    reopenableTerminal,
    entryState,
    fields,
    filledCount,
    defaultCount,
    missingCount,
    totalFields: GOAL_FIELD_DEFS.length,
    quickReplies,
    proposal,
    learningPath,
    completionNote,
    sending,
    streamingText,
    failed,
    pendingStatus,
    failedMessage,
    startFailureMessage,
    resumeErrorStatus,
    stopped,
    started,
    attachedMaterialIds,
    setAttachedMaterials,
    setTopicEntryRef,
    send,
    confirm,
    supplement,
    retry,
    getRetryKey,
    resume,
    resumeById,
    restorePendingStart,
    hasSession,
    reset,
    resetView,
    stop,
    abortForUnmount
  });
}
