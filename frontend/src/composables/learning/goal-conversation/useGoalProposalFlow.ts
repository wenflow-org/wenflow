/**
 * 目标规划页方案确认流程：预览 / 提交中 / 生成中 / 完成四态的挂载与收起、
 * Escape 与遮罩关闭、等待文案。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出，状态机与文案逐字不变。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import type { Router } from 'vue-router';
import type { GoalProposal } from '@/components/goal/goalProposal';
import type { useGoalLive } from '@/views/learner/useGoalLive';

type GoalPhase = 'preview' | 'generating' | 'done';

export function useGoalProposalFlow(
  live: ReturnType<typeof useGoalLive>,
  router: Router,
  loggedIn: Ref<boolean>,
  focusChatInput: () => void
) {
  const phase = ref<GoalPhase>('preview');
  /* 本页内新完成的路径才自动弹「路径已创建」；从最近会话/深链打开旧的已完成会话时，
     默认收起结果面板，先让用户看到对话与方案（2026-12-11 走查：每次重进都弹一次成功框）。 */
  const autoOpenDone = ref(true);
  /** 确认提交中（2026-12-05）：弹窗不卸载，主按钮原位变加载态。 */
  const confirming = ref(false);
  /* 只读回看（2026-11-05 UX 审计）：确认进入生成期后，方案卡的两个重开入口都以
     stage=proposing 为门槛，用户再无入口复查自己刚确认过的方案。方案数据在确认响应
     落地后随信封清空（completed ext 不带 confirmedProposal），这里在页面留存最后一份
     快照供只读回看；foot 只给「返回」，不给确认/补充动作（方案已消费）。 */
  const proposalSnapshot = ref<GoalProposal | null>(null);
  watch(() => live.proposal, (p) => { if (p) proposalSnapshot.value = p; }, { immediate: true });
  const readOnlyReview = ref(false);
  const reviewReturnPhase = ref<'generating' | 'done'>('done');
  /** 预览卡的展示条件：正常确认流（phase=preview + 实时方案）或只读回看（快照）。
      回看期间 phase 保持 generating/done 不变——生成计时与 phase 对齐 watch 都不被打断。
      confirming 期间必须继续挂载：确认回包会清空 live.proposal，此时用快照渲染，
      否则浮层会空一帧（2026-12-05 闪窗修复）。 */
  const reviewVisible = computed(() =>
    readOnlyReview.value
      ? !!proposalSnapshot.value
      : phase.value === 'preview' && (!!live.proposal || confirming.value)
  );
  /** 预览卡渲染的方案数据：回看用快照，正常流用实时方案；提交中方案被消费时回落快照 */
  const reviewProposal = computed(() =>
    (readOnlyReview.value || (confirming.value && !live.proposal))
      ? proposalSnapshot.value
      : live.proposal
  );
  function openReadOnlyReview() {
    if (!proposalSnapshot.value) return;
    reviewReturnPhase.value = phase.value === 'generating' ? 'generating' : 'done';
    readOnlyReview.value = true;
    confirmError.value = false;
    proposalDismissed.value = false;
    proposalReviewRequested.value = false;
  }
  function closeReadOnlyReview() {
    readOnlyReview.value = false;
  }
  /** 预览卡 ×：回看态返回原相位；正常确认流关闭浮层（可从「查看方案」重开） */
  function dismissProposalX() {
    if (confirming.value) return;
    if (readOnlyReview.value) { closeReadOnlyReview(); return; }
    proposalDismissed.value = true;
    proposalReviewRequested.value = false;
  }
  /* P2-12：等待态加阶段文案（比三点动画更能留住人）。每秒 tick，按已等待秒数切换文案。 */
  const waitTick = ref(0);
  let waitTimer: ReturnType<typeof setInterval> | undefined;
  function stopWaitTimer() { if (waitTimer) { clearInterval(waitTimer); waitTimer = undefined; } }
  function startWaitTimer() { stopWaitTimer(); waitTick.value = 0; waitTimer = setInterval(() => { waitTick.value += 1; }, 1000); }
  const waiting = computed(() => live.sending || phase.value === 'generating');
  watch(waiting, (on) => { if (on) startWaitTimer(); else stopWaitTimer(); });
  onBeforeUnmount(stopWaitTimer);
  const CHAT_WAIT_STAGES: Array<[number, string]> = [
    [4, '正在读你的想法…'],
    [12, '正在把关键信息整理一下…'],
    [30, '内容多一点，还在整理，请再等等…'],
    [Infinity, '还在生成中。可以继续等；也可以点输入框右侧的停止按钮，稍后回来查看结果。'],
  ];
  const GEN_WAIT_STAGES: Array<[number, string]> = [
    [15, '正在把方案变成学习路径…'],
    [45, '还在生成学习路径，再等一会儿…'],
    [Infinity, '比平时久一些。可以继续等；也可以先停止等待，稍后到「学习路径」查看。'],
  ];
  function stageText(stages: Array<[number, string]>) {
    for (const [until, text] of stages) if (waitTick.value < until) return text;
    return stages[stages.length - 1][1];
  }
  const chatWaitText = computed(() => stageText(CHAT_WAIT_STAGES));
  /* 2026-12-20 P2：生成等待态明确报「已等待 N 秒」（只读真实计时 waitTick，不编造进度/阶段）；
     chat 等待气泡仍不报秒数（2026-11-06 用户裁定，只对会话回复等待生效）。 */
  const genWaitText = computed(() => `${stageText(GEN_WAIT_STAGES)} · 已等待 ${waitTick.value} 秒`);
  /* 等待态只说「仍在生成」，不虚构内部阶段（拆解/排布/收尾前端无从得知，秒数推测会编造进度）；
     生成等待的秒数只是真实计时。超时档改说「可停止等待、稍后查看」，
     与停止语义（只中止本页等待，不取消后台任务）一致。 */
  const confirmError = ref(false);
  /** 确认失败的用户可读原因（服务端 409 原文 / 超时 / 网络）：不再只剩笼统「确认失败」。 */
  const confirmErrorText = ref('');
  /** 用户点了「停止等待」：本页已停止等待，但后台可能仍在继续（无 C 端取消接口，不谎称已取消）。 */
  const stoppedWaiting = ref(false);
  /** 最近一次确认的幂等键：失败/停止后保留，下一次重试/再确认复用同一键，服务端重放而非重复建路。 */
  const confirmRetryKey = ref<string | undefined>(undefined);
  /** 确认提交中（2026-12-05）：弹窗不卸载，主按钮原位变加载态。
     此前 doConfirm 先切 phase='generating'、回包后再落回 'preview'——而 confirmed 回包
     已清空 live.proposal，preview 分支无内容可渲染，浮层整块消失，等 learningPath 落地
     才被 watcher 重新拉起，这是「闪一下窗口」的根因。 */
  async function doConfirm() {
    // 刷新恢复的 generating 等待态（自动对账中）不得与在途回合并发；等恢复为终态/失败后再确认
    if (live.sending || confirming.value || live.pendingStatus === 'generating') return;
    /* 2026-12-20 P2（r2）：进入确认即进 generating 面板（这是此前从未被赋值的死分支）——
       有已等待秒数、有「停止等待」、失败/停止后回到预览态给重试。
       - 首次确认：live.confirm() 新幂等键；
       - 失败/停止后的重试：live.retry() 先 GET 快照对账（停止态不自动重放确认），
         失败态用同幂等键重放；不重复 confirm、不重复建路径；
       - 下一次确认（停止对账后仍未生成）：沿用保存的 confirmRetryKey，仍不重复建路。 */
    const stoppedNow = stoppedWaiting.value || live.stopped === 'confirm';
    // D2-01：非终局的确认回包（并发普通回合抢先/重试仍失配）也会置 confirmError 提示再确认，
    // 但 live.failed 仍为空——此时不能走 live.retry()（没有失败动作可重放），应按新确认重新提交。
    const retrying = (confirmError.value || stoppedNow) && (stoppedNow || Boolean(live.failed));
    const retryKey = confirmRetryKey.value || (retrying ? live.getRetryKey() : undefined);
    confirmError.value = false;
    confirmErrorText.value = '';
    // 生成/完成面板取代审阅卡（浮层从审阅态切到进度态，不被 dismissed 拦住）
    autoOpenDone.value = true;
    proposalDismissed.value = false;
    phase.value = 'generating';
    confirming.value = true;
    try {
      if (retrying) {
        await live.retry();
        if (live.learningPath?.id || live.stage === 'completed' || live.isCompleted) {
          phase.value = 'done';
          proposalReviewRequested.value = false;
          stoppedWaiting.value = false;
          confirmRetryKey.value = undefined;
          return;
        }
        if (live.failed) {
          phase.value = 'preview';
          proposalReviewRequested.value = true;
          stoppedWaiting.value = false;
          confirmError.value = true;
          confirmErrorText.value = (live.failedMessage || '').trim()
            || (live.failed === 'resume' ? '状态同步失败，请稍后重试。' : '确认失败，请重试。');
          if (retryKey) confirmRetryKey.value = retryKey;
          return;
        }
        if (stoppedNow) {
          // 停止等待已生效：只同步到当前状态，不自动重放确认；同幂等键留给下一次确认
          stoppedWaiting.value = false;
          phase.value = 'preview';
          proposalReviewRequested.value = true;
          confirmError.value = false;
          confirmErrorText.value = '';
          if (retryKey) confirmRetryKey.value = retryKey;
          return;
        }
        // 失败态 live.retry() 已消费但未进终态：不自动再发一次，回预览让人决定
        phase.value = 'preview';
        proposalReviewRequested.value = true;
        confirmError.value = true;
        confirmErrorText.value = '还没有生成路径，请再试一次。';
        if (retryKey) confirmRetryKey.value = retryKey;
        return;
      }
      await live.confirm(retryKey);
      if (live.stopped === 'confirm') {
        // 用户点「停止等待」：live.confirm 会正常 resolve（abort 当停止处理，不抛错）。
        // 本页停止等待不等于后端已取消：后台可能仍在生成；回预览给重试出口。
        stoppedWaiting.value = true;
        confirmRetryKey.value = live.getRetryKey() || retryKey;
        phase.value = 'preview';
        proposalReviewRequested.value = true;
        confirmError.value = true;
        confirmErrorText.value = '已停止等待：本页不再等待这次确认，后台可能仍在继续生成。可重试同步最新状态（不会重复建路径）。';
        return;
      }
      // 服务端失败信封（run 内已落 failed 但未抛错，如 422 恢复信封判失败）：留在浮层给重试
      if (live.failed === 'confirm' || live.failed === 'reply') {
        confirmRetryKey.value = live.getRetryKey() || retryKey;
        phase.value = 'preview';
        proposalReviewRequested.value = true;
        confirmError.value = true;
        confirmErrorText.value = (live.failedMessage || '').trim() || '确认失败，请重试。';
        return;
      }
      // D2-01：确认回包不保证已到终局。并发普通回合抢先/重试仍失配时，服务端返回
      // internal.core.isCompleted=false 的可重试信封（stage 仍为 proposing/understanding、
      // learningPath=null）；此时绝不能切 done 面板假报「路径已创建」。回预览并提示再确认一次，
      // 下一次确认使用新的幂等键重新提交。
      const completed = live.isCompleted === true || live.stage === 'completed' || Boolean(live.learningPath?.id);
      if (!completed) {
        confirmRetryKey.value = undefined;
        stoppedWaiting.value = false;
        phase.value = 'preview';
        proposalReviewRequested.value = true;
        confirmError.value = true;
        confirmErrorText.value = '刚才的对话有了新进展，学习路径还没有创建。请再确认一次，我会立即为你生成路径。';
        return;
      }
      // 成功后不再回 preview：路径已创建（骨架可能仍在生成），统一进 done 面板。
      // 回包到 learningPath 落地之间只有这一种状态，浮层全程不卸载。
      confirmRetryKey.value = undefined;
      stoppedWaiting.value = false;
      phase.value = 'done';
      proposalReviewRequested.value = false;
    } catch (e) {
      confirmRetryKey.value = live.getRetryKey() || retryKey;
      phase.value = 'preview';
      confirmError.value = true;
      const detail = (live.failedMessage || (e instanceof Error ? e.message : '') || '').trim();
      confirmErrorText.value = detail || '确认失败，请重试。';
      proposalReviewRequested.value = true;
    } finally {
      confirming.value = false;
    }
  }

  /** Escape 关闭方案浮层（状态保留，对话可继续）。
      【2026-10-31 一锤定音修复】proposing 阶段不再自动弹浮层：方案先在对话流里完整落地
      （AI 本来就以「你看要不要调整？」收尾，后端非确认回复会再出新方案——多轮协商本就存在），
      浮层只在用户点「查看方案并确认」显式进入时出现；generating/done 两个阶段仍自动出现
      （那是生成进度与结果面板，不是方案本身）。 */
  const proposalDismissed = ref(false);
  /** 用户显式请求查看方案卡（对话流内的确认入口按钮） */
  const proposalReviewRequested = ref(false);

  /** 浮层挂载判据（2026-12-05 闪窗修复）：confirming 期间必须保持挂载——
     此前确认时先清 proposalReviewRequested，浮层整块卸载，等 done 才重挂，
     中间那一帧就是「闪过去的窗口」。现在三种态（preview/generating/done）全程同一壳。 */
  const showProposal = computed(
    () => !proposalDismissed.value
      && (confirming.value || proposalReviewRequested.value || phase.value === 'generating' || phase.value === 'done')
  );
  /** 「学习方案 · 待确认」条可见（判据与模板 v-if 同源）。
   *  2026-11-18 用户复选：确认条保持在输入框上方（贴底坞内），不随消息流滚动。
   *  它出现/消失会改变滚动视口高度；用户本就在贴底时重新贴底，避免最后一行被挤出视野。 */
  const proposalInviteVisible = computed(
    () => loggedIn.value && live.started && !live.sending
      && live.stage === 'proposing'
      && !!live.proposal && !showProposal.value
  );
  /* 焦点管理（P2）：浮层组件内部负责打开时移焦、关闭时归还；父级只保留全局 Escape 监听，
     键盘用户不至于被「丢」在页面里。
     键鼠交互：Escape 关闭方案浮层。 */
  function onProposalKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && showProposal.value && !live.sending && !confirming.value) {
      proposalDismissed.value = true;
      proposalReviewRequested.value = false;
    }
  }
  /** 点遮罩关闭：仅 done 态（preview 需用户显式选「确认 / 再补充（回聊天）」，generating 需等/停止） */
  function onOverlayBackdrop() {
    if (phase.value === 'done') {
      proposalDismissed.value = true;
      proposalReviewRequested.value = false;
    }
  }
  /** 对话流内的显式确认入口：打开方案卡审阅（替代旧的 stage 翻转即弹 modal） */
  function openProposalReview() {
    proposalDismissed.value = false;
    proposalReviewRequested.value = true;
    // 从只读回看/生成态切回正常确认流：清残留的回看状态，foot 恢复确认动作
    readOnlyReview.value = false;
  }

  function goPaths() {
    router.push(`/learning-paths?from=goal&conversationId=${live.conversationId}`);
  }

  // 相位对齐（2026-09-27 绕圈修复的前端半边）：文本确认走普通 reply 通道、不经 doConfirm，
  // 恢复/重试/URL 直进也可能「打开时已是 completed」——phase 停在 preview 会出现
  // 「后端已完成、页面静默」（completed 信封按设计不落 AI 气泡，收尾语由 done 面板承载）。
  // 统一在会话终态出现时对齐到 done 面板。
  watch(
    () => [live.stage, live.isCompleted, live.learningPath?.id] as const,
    () => {
      if (!live.started && !live.conversationId) return;
      if (live.isCompleted || live.stage === 'completed' || live.stage === 'ready' || live.learningPath) {
        const wasDone = phase.value === 'done';
        phase.value = 'done';
        // 用户先关闭方案弹窗、随后用自然语言确认（「就按这个来」）时，proposalDismissed 仍为 true；
        // 首次进入终态时清掉该标记，让 done 面板立即弹出，避免页面静默卡死。
        // 但「打开旧会话时它已经是终态」不是本次完成，不弹成功面板（autoOpenDone=false）。
        if (!wasDone) {
          proposalDismissed.value = !autoOpenDone.value;
          proposalReviewRequested.value = false;
        }
        return;
      }
      // 无路径终局被重新打开（用户「继续补充目标」后服务端把会话置回 proposing/understanding）：
      // 收尾面板必须退出，否则新一轮的澄清/提案会被旧的 done 面板盖住。
      if (phase.value === 'done') phase.value = 'preview';
    },
    { immediate: true }
  );

  /** 「继续微调方向」→ 退回聊天界面（2026-11-05 用户裁定）：方案本就活在对话流里，
      补充 = 发一条普通消息让 AI 更新方案；关浮层并聚焦聊天输入框，之后可从「查看方案」重开确认 */
  function supplementViaChat() {
    proposalDismissed.value = true;
    proposalReviewRequested.value = false;
    void nextTick(() => focusChatInput());
  }

  /** 无路径终局（answer-only / no_path）：「继续补充目标」关掉结果面板并聚焦输入框。
      会话不被锁死——下一次发送由后端重新打开同一会话继续处理。 */
  function continueSupplementalGoal() {
    proposalDismissed.value = true;
    proposalReviewRequested.value = false;
    void nextTick(() => focusChatInput());
  }

  return {
    phase,
    autoOpenDone,
    confirming,
    proposalSnapshot,
    readOnlyReview,
    reviewVisible,
    reviewProposal,
    confirmError,
    confirmErrorText,
    proposalDismissed,
    proposalReviewRequested,
    showProposal,
    proposalInviteVisible,
    chatWaitText,
    genWaitText,
    doConfirm,
    dismissProposalX,
    openReadOnlyReview,
    onProposalKey,
    onOverlayBackdrop,
    openProposalReview,
    goPaths,
    supplementViaChat,
    continueSupplementalGoal
  };
}
