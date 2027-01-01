/**
 * 目标规划页装配层：把视口、输入、资料、方案流程、生成跟踪、最近会话等
 * 单一职责 composable 组合成页面所需的完整状态与动作。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出，交互时序与文案保持不变。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useUserStore } from '@/stores/user';
import { currentUserId } from '@/utils/sessionCleanup';
import { askConfirm } from '@/views/admin/useConfirm';
import { proposalEntryCopy } from '@/views/learner/goalStageCopy';
import { useGoalLive } from '@/views/learner/useGoalLive';
import { getMaterialLibrary } from '@/api/materials';
import { useGoalViewport } from './useGoalViewport';
import { useGoalMaterials } from './useGoalMaterials';
import { useGoalInput } from './useGoalInput';
import { useGoalProposalFlow } from './useGoalProposalFlow';
import { useGoalFields } from './useGoalFields';
import { useGoalStageNav } from './useGoalStageNav';
import { useGoalStatusCopy } from './useGoalStatusCopy';
import { useGoalChatScroll } from './useGoalChatScroll';
import { useGoalMessageEditing } from './useGoalMessageEditing';
import { useGoalGenerationTracking } from './useGoalGenerationTracking';
import { useGoalRecentGoals } from './useGoalRecentGoals';
import { useGoalScenes } from '@/views/learner/goal-conversation/useGoalScenes';
import { isGoalHydrating } from './goalHydration';

export function useGoalConversation() {
  const route = useRoute();
  const router = useRouter();
  const live = useGoalLive();
  const userStore = useUserStore();
  /* 2026-12-10「有登录没登录」走查：此前是一枚 setup 时求值的 const（读 localStorage 标记）。
     另一个标签页完成登录后，本页不会重新求值：正文继续让你登录，顶栏却已按 cookie
     显示通知。改读 store 的响应式 hasSession，由 App.vue 的 storage 监听跨标签页同步。 */
  const loggedIn = computed(() => userStore.hasSession);
  /**
   * 未登录兜底链接：把当前完整路径（含 query 与会话 id）带进登录回跳。
   * 固定写 /goal-conversation 会在换设备/局域网首次访问时丢掉深链参数——登录后落到
   * 普通目标页（2026-12-13 局域网走查）。
   */
  const loginRedirectHref = computed(() => `/login?redirect=${encodeURIComponent(route.fullPath)}`);
  const recentGoalsUserId = computed(() => userStore.user?.id || currentUserId());

  const viewport = useGoalViewport();
  const materials = useGoalMaterials(live);
  const inputApi = useGoalInput(live, route);
  const proposal = useGoalProposalFlow(live, router, loggedIn, focusChatInput);
  const fields = useGoalFields(live);
  const stage = useGoalStageNav(live, proposal.phase);
  const status = useGoalStatusCopy(live, viewport.isNarrow, proposal.showProposal, proposal.phase);
  /* 刷新恢复的 pending generating 等待态：覆盖按秒切换的常规等待文案，统一说「自动同步中」
     （不是失败/不是超时）；正常流式发送时仍读 useGoalProposalFlow 的阶段文案。 */
  const pendingAwareChatWaitText = computed(() =>
    live.pendingStatus === 'generating' && !live.sending ? '回复仍在生成中，自动同步中…' : proposal.chatWaitText.value
  );
  const chatScroll = useGoalChatScroll(live, proposal.proposalInviteVisible, viewport.syncVvh);
  const editing = useGoalMessageEditing(live);
  const generation = useGoalGenerationTracking(live, recentGoalsUserId, proposal.phase, router, proposal.autoOpenDone);
  const { restoreGenTracking } = generation;
  /* 任何关闭 done 面板的方式（×、Esc、点遮罩）都取消自动进入；只用按钮关闭时原先才会停止计时。 */
  watch(() => proposal.proposalDismissed.value, (dismissed) => {
    if (dismissed) generation.cancelAutoEnter();
  });
  const scenes = useGoalScenes();
  const recent = useGoalRecentGoals(live, route, router, recentGoalsUserId, generation, () => resetToEntry(), () => {
    proposal.autoOpenDone.value = false;
  });

  const entryCopy = computed(() => proposalEntryCopy());

  /* R13-C：恢复已有会话的首屏骨架。路由已有 conversationId（深链/刷新）或正在 resume
     （「继续规划」/最近会话）时，先渲染骨架，不先出空白入口页 + 停止方块 + 自身横幅。 */
  const routeConversationId = computed(() => (typeof route.params.conversationId === 'string' ? route.params.conversationId : ''));
  /** R14：只有「这一条 route id 的 resume 确实失败了」才允许回落入口态；上一次会话的
      resume 失败残留（failed='resume'）不能把新打开的带 id 深链首帧误判成失败而闪空态。 */
  const resumeFailedId = ref('');
  /** GL-03（2027-01-01）：恢复失败的内联错误状态（保留原 cid 供「重试」；地址栏清理后仍可重试）。 */
  const resumeFailure = ref<{ cid: string; status: number | null } | null>(null);
  const resumeFailureText = computed(() => {
    if (!resumeFailure.value) return '';
    return resumeFailure.value.status === 404
      ? '原会话不存在或已被删除，可能已过期。可以重试，或直接开始新的规划。'
      : '原会话暂时无法恢复，可能是服务或网络波动。可以重试，或直接开始新的规划。';
  });
  const hydrating = computed(() => isGoalHydrating({
    loggedIn: loggedIn.value,
    started: live.started,
    sending: live.sending,
    failed: resumeFailedId.value === routeConversationId.value ? live.failed : '',
    routeConversationId: routeConversationId.value,
    currentConversationId: live.conversationId
  }));
  /** 模板兜底：带 id 的加载阶段绝不能渲染 GoalEntryState（空文案/快捷词）——只有本条
     恢复明确失败后才显示入口；即使 hydrating 计算漏判，也不会闪空态。 */
  const routeHasConversationId = computed(() => !!routeConversationId.value);

  /* 移动端信息清单折叠：桌面（>900px）恒展开，窄屏默认折叠，点击顶栏展开/收起 */
  const panelOpen = ref(false);
  const panelExpanded = computed(() => !viewport.isNarrow.value || panelOpen.value);
  function togglePanel() {
    if (!viewport.isNarrow.value) return;
    panelOpen.value = !panelOpen.value;
  }

  /** 快捷 chip 的激活路径（走查 2026-11-01 P24）：chips 是多选勾选语义——点击 = 填入、
      再点 = 取消。原生 button 的 Enter/Space 等价一次点击：点选后焦点仍留在 chip 上，
      用户按 Enter 想发送，实际触发的是「取消」——刚填入的选项被反选、输入框静默清空、
      无任何请求。两条修法（多选勾选语义保持不变）：
      1) 任何激活（点击/键盘）后把焦点交还输入框——下一次 Enter 落在 textarea 上就是发送；
      2) 键盘 Enter/Space 只做「填入」半边：已勾选的 chip 再按只还焦点、不反选，
         杜绝键盘路径上的静默丢字（取消仍可点 chip，或聚焦后直接编辑输入框文本）。 */
  function focusComposerInput() {
    void nextTick(() => {
      const entry = document.getElementById('goal-entry-input') as HTMLTextAreaElement | null;
      const el = inputApi.chatInputEl.value ?? entry;
      el?.focus();
    });
  }
  function focusChatInput() {
    void nextTick(() => inputApi.chatInputEl.value?.focus());
  }
  function pickReply(text: string) {
    inputApi.toggleReply(text);
    focusComposerInput();
  }
  function keyboardReply(text: string) {
    if (inputApi.pickedReplySet.value.has(text.trim())) {
      focusComposerInput();
      return;
    }
    pickReply(text);
  }

  async function doSend(e?: unknown) {
    if (status.terminalLocked.value) return;
    // IME 组合期守卫：中文拼音选词按回车（isComposing/keyCode 229）不应触发发送；
    // 点击调用无事件载荷，自然跳过守卫
    const ke = e as KeyboardEvent | undefined;
    if (ke && (ke.isComposing || ke.keyCode === 229)) return;
    if (status.startFailed.value) return;
    // 刷新恢复的 generating 等待态：自动对账进行中，暂不接新消息（避免与在途回合并发写同一会话）
    if (status.pendingGenerating.value) return;
    const t = inputApi.input.value.trim();
    if (!t || live.sending) return;
    inputApi.input.value = '';
    inputApi.clearDraft();
    /* 本页内继续对话并走到完成 → 应弹结果面板；若只是打开旧会话，autoOpenDone 已置 false。 */
    proposal.autoOpenDone.value = true;
    /* 历史回合的快捷胶囊随用户回复立即退场（2026-11-06 审计 §4）：本轮快选的使命是「点选填入」，
       用户既然已经发出回复，上一轮选项就与用户自己的话重复、只占空间。这里同步清空面板数据，
       不等下一轮 AI 回合的快选到达——避免同一份选项在后端回同样的值时被 deep watch 漏掉而不刷新。 */
    inputApi.currentQuickReplies.value = [];
    try {
      await live.send(t);
    } catch {
      /* 失败态由 live.failed 呈现 */
    }
  }

  /** R13-A：快捷词 / 示例（含入口链接 ?seed=）只把 seed 填入输入框并聚焦，绝不替用户发送；
      用户可继续编辑，再点发送或按 Enter 提交。 */
  function applySeed(seed: string) {
    const text = seed.trim();
    if (!text || live.sending || live.pendingStatus === 'generating') return;
    inputApi.input.value = text;
    void nextTick(() => focusComposerInput());
  }

  async function doRetry() {
    try {
      await live.retry();
    } catch {
      /* ignore */
    }
  }

  async function doResume() {
    // 「继续规划」是回看旧会话：不重弹成功面板、不自动跳路径（与深链恢复同口径）
    proposal.autoOpenDone.value = false;
    await live.resume();
  }

  async function doReset() {
    const ok = await askConfirm({
      title: '开始规划',
      message: '将结束当前规划并回到目标输入页，已保存的会话仍可再打开。',
      confirmText: '开始规划',
    });
    if (!ok) return;
    live.reset();
    resetToEntry();
    // 清掉 URL 中残留的 conversationId，避免刷新后 resumeById 恢复旧会话
    if (typeof route.params.conversationId === 'string') {
      router.replace({ name: 'V2GoalConversation' });
    }
  }

  onMounted(() => {
    window.addEventListener('keydown', proposal.onProposalKey);
    window.addEventListener('resize', chatScroll.onViewportResize);
    // iOS 键盘不改布局视口高度、只改 visualViewport，需单独监听（Android 的
    // viewport meta 带 interactive-widget=resizes-content，走上面的 resize）
    window.visualViewport?.addEventListener('resize', chatScroll.onViewportResize);
    viewport.narrowMq?.addEventListener('change', viewport.onNarrowChange);
    viewport.syncVvh();
    window.visualViewport?.addEventListener('scroll', chatScroll.onViewportResize);
    // 每次进入页面随机展示一批场景
    scenes.shuffleScenes();
    const cid = typeof route.params.conversationId === 'string' ? route.params.conversationId : '';
    // 入口链接上的专题引用（?topic= / ?code=，学习者无感）：先于任何自动发送同步，
    // 这样带 ?seed= 的直发也能带上它；归属由服务端在发起会话时解析。
    syncTopicEntryRef();
    // R13-A：首页/学习台预设方向带入（?seed=…）→ 只填入输入框并聚焦，由用户确认后再发送
    const seeded = typeof route.query.seed === 'string' ? route.query.seed.trim() : '';
    if (seeded) {
      // 带会话 id 的深链即使混入 ?seed= 也优先恢复会话，不能先 reset 成入口/骨架永挂。
      if (cid && cid !== live.conversationId) {
        resumeFromRoute(cid);
        return;
      }
      resetToEntry();
      // 不在此处手动清 query：用户发送后 conversationId watcher 会用 params 覆盖 URL（自然去掉 seed）。
      applySeed(seeded);
      return;
    }
    if (cid && cid !== live.conversationId) {
      resumeFromRoute(cid);
    } else if (cid) {
      // 组件复用且 URL 仍指向当前旧会话：同样是「打开旧会话」，不自动弹完成面板
      proposal.autoOpenDone.value = false;
    } else if (live.restorePendingStart()) {
      // 首轮 start 在拿到 conversationId 前失败/刷新：恢复用户气泡 + 重试入口（原幂等键），
      // 不再掉回空白入口态让用户重打一遍。
      proposal.autoOpenDone.value = true;
    } else if (live.started) {
      // SPA 内从旧会话切回无参路由（点底部「目标规划」tab、路径页「新目标」、知识图谱
      // 「开始学习」都会走到这里）：清掉模块级残留的上一轮对话回到初始态；
      // localStorage 保留，仍可「继续上次的规划」恢复。这也是移动端会话态唯一的
      // 「开始另一个目标」出口——页面内不再单设「新目标」按钮（见 .composer__hint 注释）。
      resetToEntry();
    }
    // 草稿回填：刷新后长草稿不丢，并聚焦到输入框（EG14）
    if (inputApi.restoreDraft()) {
      void nextTick(() => focusComposerInput());
    }
    // 生成跟踪恢复（P22 缺陷2）：本地记着 pathId 且仍在生成 → 重显 pill 并续轮询。
    // 放 onMounted（而非 immediate watcher）：genTrack 声明在下方，避免引用未初始化绑定。
    void restoreGenTracking();
    void preattachMaterialFromQuery();
  });

  /** 资料库「去规划 →」带来的 ?materialId：进入目标页即预挂载该上传资料，随后清掉查询串。 */
  async function preattachMaterialFromQuery() {
    const materialId = typeof route.query.materialId === 'string' ? route.query.materialId.trim() : '';
    if (!materialId) return;
    try {
      const data = await getMaterialLibrary();
      const item = data.items.find((m) => m.id === materialId && m.origin !== 'web');
      if (item && materials.attachedMaterials.value.length < 3 && !materials.attachedMaterials.value.some((m) => m.id === item.id)) {
        materials.attachedMaterials.value = [...materials.attachedMaterials.value, item];
      }
      const query = { ...route.query };
      delete query.materialId;
      await router.replace({ path: route.path, query });
    } catch {
      /* 资料库暂时不可用不阻塞规划；保留原查询串，刷新后可重试 */
    }
  }

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', proposal.onProposalKey);
    window.removeEventListener('resize', chatScroll.onViewportResize);
    window.visualViewport?.removeEventListener('resize', chatScroll.onViewportResize);
    window.visualViewport?.removeEventListener('scroll', chatScroll.onViewportResize);
    viewport.narrowMq?.removeEventListener('change', viewport.onNarrowChange);
    // 离页中止在途 SSE：旧实现只停轮询、不 abort 生成，切到学习台后请求仍跑到
    // 90s 停滞 / 10min 总闸，服务端把这轮生成跑完（计费+占槽位），结果写进已卸载实例。
    // 离页只用「卸载中止」：不置 userStopped/failed，避免返回同一会话时残留「已停止」锁住输入框。
    live.abortForUnmount();
    // 离页/刷新前把在途草稿落盘（防抖窗口内未落的那一版）
    inputApi.stopDraftTimer();
    inputApi.saveDraft();
    // 生成状态轮询只属于本页存活期：离页即停，不留后台常驻请求（P22 缺陷4 修法要求）
    generation.stopGenPolling();
  });

  /** 清回初始态（内存 + 组件局部状态；live.resetView 保留 localStorage 恢复入口） */
  function resetToEntry() {
    live.resetView();
    resumeFailedId.value = '';
    resumeFailure.value = null;
    proposal.phase.value = 'preview';
    /* 新开一条规划：确认后应该弹「路径已创建」结果面板。 */
    proposal.autoOpenDone.value = true;
    proposal.proposalDismissed.value = false;
    proposal.proposalReviewRequested.value = false;
    proposal.proposalSnapshot.value = null;
    proposal.readOnlyReview.value = false;
    proposal.confirmError.value = false;
    proposal.confirmErrorText.value = '';
    inputApi.input.value = '';
    // 挂载列表归零（资料跟路径生成走）：新目标干净起步，旧资料不会静默跟到下一次生成
    materials.attachedMaterials.value = [];
  }

  /* 入口链接上的专题引用（?topic= / ?code=，学习者对专题无感）：只原样交给 useGoalLive，
     由服务端在发起会话时解析归属——解析不出就是普通会话，页面不展示任何专题界面。
     部署默认方向同样由服务端绑定，这里无需知情。URL 变化时同步：会话开始后 URL 被会话 id
     覆盖，引用随之清空；已落库的归属由服务端持有，不受影响。 */
  function syncTopicEntryRef() {
    const slug = typeof route.query.topic === 'string' ? route.query.topic.trim() : '';
    const code = typeof route.query.code === 'string' ? route.query.code.trim() : '';
    live.setTopicEntryRef(slug ? { slug, ...(code ? { code } : {}) } : null);
  }
  watch(
    () => [route.query.topic, route.query.code],
    syncTopicEntryRef
  );

  /** 路由 cid 恢复入口：失败且本地无会话可回退时明示——否则坏 cid 链接打开
      只见全新初始页，用户以为内容丢了（P2）；本地有会话时初始页已有
      「恢复失败，点这里重试」按钮承接，不重复弹 */
  function resumeFromRoute(cid: string) {
    /* 从最近会话/深链打开旧会话：即使它已经是「路径已创建」终态，也不该再弹一次成功面板
       ——那是上一次生成的回执，不是这次操作的结果。只有本页内新确认/新完成才自动弹。 */
    proposal.autoOpenDone.value = false;
    resumeFailedId.value = '';
    resumeFailure.value = null;
    void live.resumeById(cid).then((ok) => {
      if (ok) return;
      resumeFailedId.value = cid;
      resumeFailure.value = { cid, status: live.resumeErrorStatus };
      proposal.autoOpenDone.value = true;
      /* 坏 cid 不再留在地址栏：刷新/分享不会反复失败；重试由 resumeFailure 记住原 cid。 */
      if (typeof route.params.conversationId === 'string' && route.params.conversationId) {
        void router.replace({ name: 'V2GoalConversation' });
      }
    });
  }
  function retryResumeFailure() {
    if (resumeFailure.value) resumeFromRoute(resumeFailure.value.cid);
  }

  // 会话 ID 变化时同步视图状态（分享链接 / 恢复旧会话）
  watch(
    () => route.params.conversationId,
    (cid) => {
      const next = typeof cid === 'string' ? cid : '';
      if (next && next !== live.conversationId) {
        resumeFromRoute(next);
        // 切到某会话的深链时回填该会话草稿（EG14）
        if (inputApi.restoreDraft()) void nextTick(() => inputApi.chatInputEl.value?.focus());
      } else if (!next && live.started) {
        // 导航到无参路由（如「规划新目标」）时组件被复用、onMounted 不重跑：
        // 这里清掉模块级残留的上一轮对话回到初始态；localStorage 保留，仍可恢复
        resetToEntry();
        live.restorePendingStart();
      }
    }
  );

  /* 会话开始后同步 URL（可刷新恢复、可分享） */
  watch(
    () => live.conversationId,
    (cid) => {
      if (cid) recent.rememberGoal(cid);
      const cur = typeof route.params.conversationId === 'string' ? route.params.conversationId : '';
      if (cid && cid !== cur) {
        router.replace({ name: 'V2GoalConversation', params: { conversationId: cid } });
      }
    }
  );

  return {
    live,
    loggedIn,
    loginRedirectHref,
    vvh: viewport.vvh,
    isNarrow: viewport.isNarrow,
    panelOpen,
    panelExpanded,
    togglePanel,
    input: inputApi.input,
    chatInputEl: inputApi.chatInputEl,
    uploadRef: materials.uploadRef,
    materialCount: materials.materialCount,
    attachedMaterials: materials.attachedMaterials,
    boxDropping: materials.boxDropping,
    onBoxDragEnter: materials.onBoxDragEnter,
    onBoxDragOver: materials.onBoxDragOver,
    onBoxDragLeave: materials.onBoxDragLeave,
    onBoxDrop: materials.onBoxDrop,
    startFailed: status.startFailed,
    pendingGenerating: status.pendingGenerating,
    stoppedWaitText: status.stoppedWaitText,
    stoppedRetryLabel: status.stoppedRetryLabel,
    entryPlaceholder: status.entryPlaceholder,
    terminalLocked: status.terminalLocked,
    chatPlaceholder: status.chatPlaceholder,
    phase: proposal.phase,
    confirming: proposal.confirming,
    proposalSnapshot: proposal.proposalSnapshot,
    readOnlyReview: proposal.readOnlyReview,
    reviewVisible: proposal.reviewVisible,
    reviewProposal: proposal.reviewProposal,
    confirmError: proposal.confirmError,
    confirmErrorText: proposal.confirmErrorText,
    proposalDismissed: proposal.proposalDismissed,
    proposalReviewRequested: proposal.proposalReviewRequested,
    showProposal: proposal.showProposal,
    chatWaitText: pendingAwareChatWaitText,
    genWaitText: proposal.genWaitText,
    doConfirm: proposal.doConfirm,
    dismissProposalX: proposal.dismissProposalX,
    openReadOnlyReview: proposal.openReadOnlyReview,
    onOverlayBackdrop: proposal.onOverlayBackdrop,
    openProposalReview: proposal.openProposalReview,
    goPaths: proposal.goPaths,
    supplementViaChat: proposal.supplementViaChat,
    continueSupplementalGoal: proposal.continueSupplementalGoal,
    doneFields: fields.doneFields,
    defaultFields: fields.defaultFields,
    todoFields: fields.todoFields,
    todoHeadLabel: fields.todoHeadLabel,
    stageLabel: stage.stageLabel,
    stageMark: stage.stageMark,
    stageCls: stage.stageCls,
    scrollEl: chatScroll.scrollEl,
    atBottom: chatScroll.atBottom,
    jumpToLatest: chatScroll.jumpToLatest,
    onScrollPin: chatScroll.onScrollPin,
    keyedMessages: editing.keyedMessages,
    repliesActive: editing.repliesActive,
    lastAiMessageKey: editing.lastAiMessageKey,
    editingMsgId: editing.editingMsgId,
    editingText: editing.editingText,
    canEditMessage: editing.canEditMessage,
    startEdit: editing.startEdit,
    cancelEdit: editing.cancelEdit,
    saveEdit: editing.saveEdit,
    formatMessage: editing.formatMessage,
    messageHtml: editing.messageHtml,
    doneGenNote: generation.doneGenNote,
    autoEnterCountdown: generation.autoEnterCountdown,
    cancelAutoEnter: generation.cancelAutoEnter,
    isGeneratingRecent: generation.isGeneratingRecent,
    displayScenes: scenes.displayScenes,
    shuffleScenes: scenes.shuffleScenes,
    visibleRecentGoals: recent.visibleRecentGoals,
    resumeTitle: recent.resumeTitle,
    openRecentGoal: recent.openRecentGoal,
    removeRecentGoal: recent.removeRecentGoal,
    recentTime: recent.recentTime,
    currentQuickReplies: inputApi.currentQuickReplies,
    availableReplies: inputApi.availableReplies,
    pickedReplySet: inputApi.pickedReplySet,
    pickReply,
    keyboardReply,
    doSend,
    applySeed,
    hydrating,
    routeHasConversationId,
    resumeFailureText,
    retryResumeFailure,
    doRetry,
    doResume,
    doReset,
    entryCopy
  };
}
