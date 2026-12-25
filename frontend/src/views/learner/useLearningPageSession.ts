/**
 * 课堂页「续课分流 + 会话发送/恢复 + 开课」域（`V2LearningPage.vue` 拆分第 2 块）。
 *
 * 三件事在这里落地：
 * 1. 续课分流（`resumeDispatch.ts` 的判定在这里被消费）：恢复条上的「接着讲 / 重新发送 /
 *    补完这一句 / 回到最新」是同一出口 `dispatchResume()` 的不同分支，绝不再写死成「一点就续讲」；
 * 2. 会话链路：`useTeachingSession`（发送/在途留痕/结算进度）、`usePeerAssistant`（伴学浮窗）、
 *    `useExtensionChat`（延伸课）三个组合式的装配点，以及检查点讲解气泡的流式落点；
 * 3. 开课 `boot()`：单飞 + runId 丢弃迟到结果、409 BUSY 退避续试、恢复会话的历史回填。
 *
 * 状态全部来自运行时容器；需要晚期模块（回合应用 / 结算）的能力时走 `links`，
 * 本文件不 import 其它拆分模块。
 */
import { computed, watch } from 'vue';
import request from '@/utils/api';
import { localStorageSafe } from '@/utils/storage';
import {
  aiTeachingAPI,
  type ExitTicket,
  type LessonContract,
  type LessonReport,
  type TeachingClosureProposal,
} from '@/api/aiTeaching';
import { toast } from '@/utils/toast';
import { usePeerAssistant } from './usePeerAssistant';
import { useTeachingSession } from '@/composables/learning/useTeachingSession';
import { useExtensionChat } from '@/composables/learning/useExtensionChat';
import { createBootBusyWaiter, isBootBusyError } from './learningBootBusy';
import { BOOT_LONG_WAIT_SECONDS, BOOT_SLOW_NOTE_SECONDS, isBootTimeoutError, reconnectBoot, startBootWaitClock, withBootAttemptDeadline } from './learningBootWait';
import { createExplanationBubble } from './explanationBubble';
import { unwrap } from './unwrap';
import { formatMsgTime, nowTime } from './learningChat';
import {
  WEB_SUPPLEMENT_KEY,
  type AppRequestError,
  type LearningPageRuntime,
  type SessionStartPayload,
  type TaskDetailPayload,
} from './learningPageRuntime';
import type { LearningPageStage } from './useLearningPageStage';

/** 后端恢复会话时挂在 teachingState 上的产物（历史回填的契约口径来源） */
interface SessionArtifacts {
  lessonContract?: LessonContract | null;
  lessonReport?: LessonReport | null;
  activeHypothetical?: boolean;
  exitTicket?: ExitTicket | null;
  branchState?: {
    active?: string | null;
    budget?: number;
    turnsUsed?: number;
    parkingLot?: Array<{ at: string; topic: string; studentWords?: string | null }>;
  } | null;
}

/** 开场白消息 `analysis` 里回填面板所需的两项（question / quickReplies / 材料） */
interface OpeningAnalysis {
  openingMaterial?: { title?: string; text?: string };
  quickReplies?: Array<{ text?: string } | string>;
  question?: string;
}

export function useLearningPageSession(rt: LearningPageRuntime, stage: LearningPageStage) {
  const { links } = rt;
  const {
    route,
    router,
    taskId,
    isReviewMode,
    webSupplementAllowed,
    taskTitle,
    pathName,
    taskEstimatedMinutes,
    pathId,
    session,
    initing,
    initError,
    initRetrying,
    initStuck,
    initSlow,
    initWaitSeconds,
    typing,
    actionBusy,
    finalizing,
    input,
    msgs,
    quickReplies,
    postQuizReplies,
    openingQuestion,
    openingScene,
    openingSceneDone,
    sceneCollapsed,
    knowledgePoints,
    lessonContract,
    lessonReport,
    lessonPhase,
    hypotheticalActive,
    exitTicket,
    branchInfo,
    assessTarget,
    confirmCheck,
    completed,
    settleBlock,
    evaluationUrl,
    finishAction,
    closureProposal,
    closureDeclinedRevision,
    lastTaughtPoint,
    checkpointWalkedPast,
    wrapupText,
    finishStats,
    resumedNotice,
    extensionMode,
  } = rt;
  const {
    pushMsg, scrollDown, nearBottom, collapseOpeningScene, phaseFromTeachingState,
    boardPayloadToFigure, currentBoardState, updateStageProgress, revealLastTeachingBlock,
    checkpoint, checkpointPassed, checkpointPending, checkpointSubmitting, checkpointFeedback,
    selectedOptions, answerText, submitCheckpoint,
    gapsOpen,
  } = stage;

  /* ---------- 开课模式 ---------- */

  /** 按模式开课：常规 / 复习 / 延伸（三处调用点共用，避免各写一份三元）。 */
  function startSessionByMode() {
    if (isReviewMode.value) return aiTeachingAPI.startReviewSession(taskId.value);
    if (wantsExtension()) return aiTeachingAPI.startExtensionSession(taskId.value);
    // 闭卷模式（2026-11-23 同轮复调配套）：用户级偏好存 localStorage，开课时随创建参数下发
    return aiTeachingAPI.startSession(taskId.value, undefined, { allowWebSupplement: webSupplementAllowed.value });
  }

  /* 联网补充资料开关（闭卷模式，2026-11-23）：默认开；关掉 = 本节课老师不联网查资料，
     只按主线资料与通用知识教学——服务传了自有讲义/红皮书、严禁公网杂音的学习者。
     存 localStorage（'1'/'0'），开课时随 session 创建参数固化进会话；本页 ⋯ 菜单可改，
     改动对**下一节课**生效（当前会话已按开课时设定执行）。 */
  function toggleWebSupplement(): void {
    webSupplementAllowed.value = !webSupplementAllowed.value;
    localStorageSafe.setItem(WEB_SUPPLEMENT_KEY, webSupplementAllowed.value ? '1' : '0');
    toast.info(webSupplementAllowed.value ? '已开启联网查资料（下节生效）' : '已关闭联网查资料（下节生效）');
  }

  /* 讲解气泡（2026-11-02 用户定调「讲解归对话区」）：复用正常发送的流式气泡机制，见 explanationBubble.ts。
     （useTeachingSession 之后才解构出 streamingBubbleIndex，工厂调用放到那之后。） */

  /* ---------- 伴学浮窗（角色「伴学」，dock 式不占主对话区） ---------- */
  const {
    peerOpen, peerUnread, peerItems, peerInput, peerSending, peerScrollEl,
    peerHeadline, openPeerByUser, openPeerByTrigger, minimizePeer,
    pushPeerItem, sendPeer, sendPeerDirect, resetPeer, restorePeerHistory, abortPeer
  } = usePeerAssistant(session);

  /* 发送链路 / 图片附件 / 结算进度 / 对账：状态由组合式函数单实例持有，这里只解构使用 */
  const {
    send, sendDirect, doSend, retryLast, requestStop,
    syncRevisionFromServer, reconcileFromServer,
    streamingBubbleIndex, supplementSearching, turnStageHint, supplementPublishedLabel,
    pendingImages, imageInputEl, brokenImages, isImgBroken, markImgBroken,
    removePendingImage, pickImages, onPickImageFiles, onComposerPaste,
    clearInflight, readInflight, restoreInflightSend,
    settleStage, settleMode, startSettleProgress, onFinalizeProgress,
    evaluationRedirectLeft, cancelEvaluationRedirect, scheduleEvaluationRedirect,
  } = useTeachingSession({
    session, msgs, typing, input, completed, finalizing, resumedNotice,
    checkpoint, checkpointPassed, checkpointPending, checkpointSubmitting,
    checkpointFeedback, selectedOptions, answerText, checkpointWalkedPast,
    postQuizReplies, assessTarget, confirmCheck, quickReplies, openingQuestion,
    knowledgePoints, settleBlock, evaluationUrl, router, nearBottom,
    pushMsg, scrollDown, collapseOpeningScene: () => { collapseOpeningScene(); if (openingScene.value?.kind === 'resume') openingSceneDone.value = true; }, // LLM-CLASS-01：直接发送也收起 resume 提示
    applyTurnResult: (r, aiMsg) => links.applyTurnResult(r, aiMsg),
    onBoardUpdate: (board) => {
      if (board) currentBoardState.value = boardPayloadToFigure(board as Parameters<typeof boardPayloadToFigure>[0]);
    },
    startSessionByMode,
    getStreamAbort: () => rt.streamAbort,
    setStreamAbort: (controller) => { rt.streamAbort = controller; },
  });
  /* 模板 ref 注册器：写的是本模块持有的 DOM 锚点（伴学滚动容器 / 图片选择框），
     因此挂在拥有它们的模块里，而不是阶段域。 */
  const { appendExplanationDelta, settleExplanation } = createExplanationBubble({
    msgs, streamingBubbleIndex, nearBottom, pushMsg, scrollDown, nowTime,
  });
  links.appendExplanationDelta = appendExplanationDelta;
  links.settleExplanation = settleExplanation;
  function registerPeerScrollEl(el: unknown): void {
    peerScrollEl.value = el instanceof HTMLElement ? el : null;
  }
  function registerImageInputEl(el: unknown): void {
    imageInputEl.value = el instanceof HTMLInputElement ? el : null;
  }
  links.reconcileFromServer = reconcileFromServer;
  links.pushPeerItem = pushPeerItem;
  links.openPeerByTrigger = openPeerByTrigger;

  const { startExtension } = useExtensionChat({
    route, boot, resetPeer, actionBusy, cancelEvaluationRedirect,
    msgs, checkpoint, checkpointPending, completed, finalizing,
    extensionMode,
  });

  /** 开课请求按「当前 URL + 显式延伸意图」判模式，不只读 ref（2026-12-11 结算后继续练习竞态）：
   *  从总结页 router.push 进来时若组件实例/初始化时序让 ref 落后一帧，会误走常规开课，
   *  服务端把已完成任务回成 completed，又静默退回总结页——用户看到的就是「第一次点了没反应」。
   *  ref 仍保留：课堂内 startExtension() 用 history.replaceState 同步 URL，不一定触发 route 更新。 */
  const wantsExtension = () => extensionMode.value || route.query.mode === 'extension';

  const settleSteps = computed<Array<{ key: string; label: string; state: 'done' | 'active' | 'pending' }>>(() => {
    const stageName = settleStage.value;
    const steps: Array<{ key: string; label: string; state: 'done' | 'active' | 'pending' }> = [
      { key: 'closure', label: '关闭课堂并生成本次总结', state: stageName === 'closure' ? 'active' : 'done' }
    ];
    // end_only 只关课不结算任务：挂一条「结算任务」会让「不计入完成」的入口自相矛盾
    if (settleMode.value === 'complete') {
      steps.push({ key: 'settle', label: '结算任务与更新路径进度', state: stageName === 'closure' ? 'pending' : 'active' });
    }
    return steps;
  });

  /** 待自测抽屉的快捷动作：先收起抽屉再发送（与原模板内联 `gapsOpen = false; sendDirect(...)` 等价） */
  function onGapsSend(text: string) {
    gapsOpen.value = false;
    void sendDirect(text);
  }

  /* 恢复进度横幅只用于「刚续上、还没开始互动」这一小段；用户一旦打字或作答就自动收起，
     避免它长期占据聊天区顶部、还让「重新开始」这类高副作用入口一直可误触。 */
  function submitCheckpointFromUi() {
    resumedNotice.value = false
    submitCheckpoint()
  }
  watch(input, (value) => { if (value.trim()) resumedNotice.value = false })
  watch(selectedOptions, () => { resumedNotice.value = false }, { deep: true })

  /* 窄屏课堂（#7）：检查点/快捷块是消息滚动区之后的 flex 兄弟，出现时会压缩滚动区，
     其下边界会把正在讲解的代码块拦腰截断、末行紧贴检查点卡上边框，得手动再滚一次才读全。
     用户本就贴着底读最新内容（被截断的那行就在视野底部 → nearBottom 为真）时，
     优先把最后一张教学结构图完整露出；没有结构图再按原逻辑钉底。 */
  watch(checkpoint, (now, prev) => {
    if (now && !prev && nearBottom.value) void revealLastTeachingBlock();
  });

  /* ---------- 启动 ---------- */
  /* 409 TEACHING_SESSION_BUSY 的等待（2026-12-20 P0）：窗口/只读探测/退避见 learningBootBusy.ts。
     旧实现把任何 409 都当 BUSY 重试 8 次（约 34s）——刷新撞上仍在生成（60–170s）就丢错误页；
     现在等到回合提交（detail.revision 前进）再 resume，非 BUSY 的 409 立即失败。 */
  const bootBusy = createBootBusyWaiter({
    taskId: () => taskId.value,
    isIniting: () => initing.value,
    onRetry: () => { void boot({ auto: true }); },
    onGiveUp: (message) => { initRetrying.value = false; initError.value = message; finishInit(); },
  });
  /** boot 单飞：并发时先返回的旧请求会把页面 replace 回总结页；到 initStuck（90s 出口）后允许重新探测，旧结果用 runId 丢弃。 */
  let bootInFlight = false;
  let bootRunId = 0;
  /** initing 收尾统一出口：清挂起计时器（try 正常完成与 catch 失败两条路都要走） */
  function finishInit() {
    window.clearTimeout(rt.initStuckTimer);
    initRetrying.value = initSlow.value = initStuck.value = false;
    bootBusy.reset();
    initing.value = false;
  }

  async function boot(opts?: { auto?: boolean }) {
    // 单飞：健康请求进行中忽略重复点击；卸载/收尾后迟到的自动接续不再启动。
    if (opts?.auto && !initing.value) return;
    if (bootInFlight && !initStuck.value) return;
    const runId = ++bootRunId;
    bootInFlight = true;
    if (!opts?.auto) bootBusy.reset();
    initRetrying.value = opts?.auto ? initRetrying.value : false; // 仅用户点「重新尝试」才展示「正在接回」
    cancelEvaluationRedirect();
    initing.value = true;
    initError.value = '';
    // r15：20s 起只温和说明仍在生成，90s 才给出口；auto 接续沿用同一计时，不重置成新墙。
    if (!opts?.auto) {
      initSlow.value = false;
      initStuck.value = false;
      initWaitSeconds.value = 0;
      window.clearTimeout(rt.initStuckTimer);
      rt.initStuckTimer = startBootWaitClock((sec) => {
        initWaitSeconds.value = sec;
        initSlow.value = sec >= BOOT_SLOW_NOTE_SECONDS;
        initStuck.value = sec >= BOOT_LONG_WAIT_SECONDS;
      });
    }
    resumedNotice.value = false;
    assessTarget.value = null;
    confirmCheck.value = null;
    openingQuestion.value = '';
    stage.openingMaterial.value = null;
    openingScene.value = null;
    openingSceneDone.value = false;
    sceneCollapsed.value = false;
    /* boot 是「重开这一屏」，必须自带全量重置：此前漏清契约/知识点/阶段条/板书与结算门禁，
       重开或切课时会残留上一局的「本节目标已达成」与旧阶段进度。 */
    msgs.value = [];
    quickReplies.value = [];
    postQuizReplies.value = [];
    knowledgePoints.value = [];
    lastTaughtPoint.value = '';
    lessonContract.value = null;
    lessonReport.value = null;
    exitTicket.value = null;
    branchInfo.value = null;
    lessonPhase.value = null;
    currentBoardState.value = null;
    stage.boardOpen.value = false;
    settleBlock.value = null;
    supplementSearching.value = '';
    finishAction.value = null;
    wrapupText.value = '';
    finishStats.value = [];
    evaluationUrl.value = '';
    // 图片附件状态一并重置（同页重开课时，旧会话的待发图/坏图占位不该带进来）
    pendingImages.value = [];
    brokenImages.value = {};
    checkpoint.value = null;
    checkpointFeedback.value = '';
    checkpointPending.value = false;
    checkpointSubmitting.value = false;
    completed.value = false;
    // 重开/重试期间不能继续拿上一局的 session 驱动头部「完成本节」和 ⋯ 菜单
    session.value = null;
    finalizing.value = false;
    /* pathId 先用 query 兜底落一次（2026-11-03 锁课走查根因修复）：原先只在 startSessionByMode()
       之后才赋值，而「本节暂时开不了课」这条失败路径根本走不到那一行 —— 锁页的「返回路径详情」
       于是在 pathId 为空时退回列表页。失败路径也要知道自己在哪条路径上。 */
      pathId.value = (route.query.pathId as string) || ''; taskEstimatedMinutes.value = null;
    try {
      const activeTaskId = taskId.value;
      // 任务详情与开课无数据依赖(仅回填标题/路径名),与 LLM 开场生成并行,
      // 省掉开课路径上一个串行 RTT;拿不到任务信息也能上课(原语义)
      const taskPromise = request
        .get(`/learning/tasks/${activeTaskId}`)
        .then((t) => unwrap<TaskDetailPayload>(t))
        .catch(() => null);
      // 开课请求本身可能等十几秒（LLM）。任务详情并行返回后立刻回填标题，
      // 准备卡就不必再用「本节课」占位——用户刚点的任务名当屏可见
      // （2026-10-08 用户侧走查 #66）。
      void taskPromise.then((task) => {
        if (!initing.value || !task) return;
        taskTitle.value = task?.title || task?.displayLabel || '';
        pathName.value = task?.pathTitle || task?.learningPathTitle || task?.learningPath?.title || ''; taskEstimatedMinutes.value = Number(task?.estimatedMinutes) > 0 ? Number(task.estimatedMinutes) : null;
        updateStageProgress(task);
      });

      const s = (await withBootAttemptDeadline(startSessionByMode())) as unknown as SessionStartPayload;
      // 旧请求迟到返回（已重新探测/重开/卸载）时不能再改 UI / 再触发 completed 跳转
      if (runId !== bootRunId) return;
      if (!initing.value) return; // 已卸载：迟到结果不得再改状态/触发跳转

      const task = await taskPromise;
      taskEstimatedMinutes.value = Number(task?.estimatedMinutes) > 0 ? Number(task?.estimatedMinutes) : (Number(s.estimatedMinutes) > 0 ? Number(s.estimatedMinutes) : null);
      if (task) {
        taskTitle.value = task?.title || task?.displayLabel || '';
        pathName.value = task?.pathTitle || task?.learningPathTitle || task?.learningPath?.title || '';
        updateStageProgress(task);
      }
      /* pathId 取任务负载，query 兜底：任务负载偶发不带 learningPathId（旧路径/直进场），
         此时入口若带 ?pathId= （学习台 CTA）就靠它把「评估页 → 返回学习路径」接回详情页 */
      pathId.value = (route.query.pathId as string) || task?.learningPathId || task?.pathId || task?.learningPath?.id || '';
      if (s.mode === 'completed') {
        /* 延伸课明确请求了 extension，却回成 completed：不能静默 replace 回总结页
           （用户看到「继续练习点了没反应」）。给错误态 + 重新尝试，服务端下一轮会恢复已建会话。 */
        if (wantsExtension()) {
          throw new Error('延伸课还在准备中，请稍后重新尝试');
        }
        // P3：服务端已把上次「完成并结算」补结算完成（该任务已完成），直接进入学习反馈，不再新建课堂
        // pathId 透传不断：少了它，评估页的「返回学习路径」只能退回列表页（2026-09-25）
        router.replace({
          name: 'LearningEvaluationPage',
          params: { taskId: activeTaskId, sessionId: s.sessionId },
          query: pathId.value ? { pathId: pathId.value } : {},
        });
        return;
      }
      session.value = { sessionId: s.sessionId, revision: s.revision ?? 0 };
      // 开场景卡片数据（scene 驱动；resume/复习/重学/接续的结构化开场）
      const sceneRaw = s?.scene && typeof s.scene === 'object' ? s.scene : null;
      // 首课（first）不需要卡片：AI 真实开场白已足够，避免双重介绍
      openingScene.value = sceneRaw && sceneRaw.kind !== 'first' ? sceneRaw : null;
      openingSceneDone.value = !openingScene.value;
      // 重学卡不再在主舞台挂大蓝色「重新开始本节」：开课响应已经带开场白，
      // 学生看到按钮会以为不点不算开始，一点又起一轮（2026-11-26）。默认折叠成一行，
      // 需要时点「展开详情」再操作；其它场景保持原样（resume 的「从这继续」是必要入口）。
      sceneCollapsed.value = openingScene.value?.kind === 'relearn';
      const openingText = s.opening?.message || s.welcomeMessage;
      stage.openingMaterial.value = s.opening?.material && typeof s.opening.material.text === 'string'
        ? { title: s.opening.material.title, text: s.opening.material.text }
        : null;
      if (s.mode === 'resumed') {
        // 恢复：不再 push 模板双气泡（"已恢复…我们继续"），由场景卡片承接；
        // 快选也由卡片主按钮承担，避免「卡片按钮 + 底部开场建议」两处重复
        quickReplies.value = [];
        openingQuestion.value = '';
      } else {
        // 新开课（含接续/重学/首课）：保留 AI 的真实教学开场白（承接上节/切入本节）
        if (openingText) pushMsg({ role: 'ai', text: openingText, time: nowTime(), ...(s.opening?.figure ? { figures: [s.opening.figure] } : {}) });
        // 摸底 question 只作面板上一行可选引导，**不再单独成气泡**（2026-12-07 开场割裂修复）：
        // 此前无动作选项时会把 question 再 push 成第二条 AI 消息，而提问往往已写在开场白正文里，
        // 第一屏就成了「两个老师接力」。后端已保证 message 自带开放问题时 question 为空；
        // 这里即使收到 question，也只在正文尚未包含它时补一行，绝不另起一条气泡。
        const qActions = (s.opening?.quickReplies || [])
          .map((q) => q.text || q)
          .filter((text): text is string => typeof text === 'string' && text.length > 0);
        if (s.opening?.question) {
          const questionText = String(s.opening.question);
          const alreadyInBody = String(openingText || '').replace(/\s+/g, '').includes(questionText.replace(/\s+/g, ''));
          if (!alreadyInBody) openingQuestion.value = questionText;
        }
        quickReplies.value = qActions;
      }
      if (Array.isArray(s.knowledgePoints) && s.knowledgePoints.length) {
        knowledgePoints.value = s.knowledgePoints;
      }
      // 课堂契约（2026-11-19）：开课响应带契约；恢复会话也带同一份
      if (s.lessonContract) lessonContract.value = s.lessonContract;
      if (s.lessonReport) lessonReport.value = s.lessonReport;
      if (typeof s.activeHypothetical === 'boolean') hypotheticalActive.value = s.activeHypothetical;
      // 会话来源提示：恢复上次课堂 / 已学完重开（避免「从头开始」困惑）
      if (s.mode === 'resumed') {
        // 恢复上下文：回填历史对话与待处理检查点，避免刷新后课堂记忆断裂
        try {
          const detail = await aiTeachingAPI.getSessionDetail(s.sessionId);
          if (detail) {
            let restoredCount = 0;
            const hasLearnerTurn = Array.isArray(detail.messages) && detail.messages.some((m) => m.role === 'user' && !m.peer);
            if (Array.isArray(detail.messages)) {
              // 主对话历史（user/assistant 非 peer 标记）
              const restored = detail.messages
                .filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.peer)
                .map((m) => pushMsg({
                  role: m.role === 'user' ? 'user' : 'ai',
                  text: String(m.content || ''),
                  // 用后端时间戳（2026-10-31 走查 P1-2）：此前一律 nowTime()，刷新一次全部历史
                  // 消息都变成刷新那一刻的钟点，几条消息之间的真实间隔被抹平
                  time: formatMsgTime(m.timestamp),
                  ...(Array.isArray(m.images) && m.images.length ? { images: m.images } : {}),
                  ...(Array.isArray(m.diagrams) && m.diagrams.length ? { diagrams: m.diagrams } : {}),
                  ...(Array.isArray(m.figures) && m.figures.length ? { figures: m.figures } : {}),
                  ...(m.supplementaryMaterial?.materialId ? { supplement: { ...m.supplementaryMaterial, excerpt: m.supplementaryMaterial.excerpt ?? '' } } : {}),
                }));
              restoredCount = restored.length;
              /* 学员还没开口（只有开场白）时不贴底：否则滚动区比开场白矮时，第一段开头会被藏到折线以上（2026-12-03 多分辨率走查 P1-3）。
                 2026-12-18：场景/续课条移入滚动区；有 openingScene 停顶部，无场景或有待答检查点才贴底看最新一句。 */
              if (restored.some((m) => m.role === 'user') && (!openingScene.value || detail.pendingCheckpoint)) scrollDown();
              /* 开场引导的恢复对位（2026-11-02）：question/quickReplies 是面板上方那行的原料，
                 落库时与开场白分开存（见后端 messages[0].analysis）。只有当学习者还没开口
                 （历史里只有那条开场白）时才摆回面板——与直播时的形态逐字一致；
                 已经上过课再刷新，动作选项不该重新冒出来。 */
              const nonPeerMessages = detail.messages.filter(
                (m) => (m.role === 'user' || m.role === 'assistant') && !m.peer,
              );
              const firstAssistantAnalysis = nonPeerMessages.find((m) => m.role === 'assistant')
                ?.analysis as OpeningAnalysis | undefined;
              const restoredMaterial = firstAssistantAnalysis?.openingMaterial;
              stage.openingMaterial.value = restoredMaterial && typeof restoredMaterial.text === 'string'
                ? { title: restoredMaterial.title, text: restoredMaterial.text }
                : null;
              const openingAnalysis = nonPeerMessages.length === 1 && nonPeerMessages[0].role === 'assistant'
                ? (nonPeerMessages[0].analysis as OpeningAnalysis | undefined)
                : undefined;
              const restoredReplies = (openingAnalysis?.quickReplies || [])
                .map((q) => (typeof q === 'string' ? q : q?.text))
                .filter((text): text is string => typeof text === 'string' && text.length > 0);
              if (restoredReplies.length) quickReplies.value = restoredReplies;
              if (openingAnalysis?.question) {
                // 与直播同口径（2026-12-07）：question 只进面板，不成第二条气泡；
                // 开场白正文已经包含同一句时不再重复显示。
                const restoredQuestion = String(openingAnalysis.question);
                const firstAssistantText = String(nonPeerMessages.find((m) => m.role === 'assistant')?.content || '');
                const alreadyInBody = firstAssistantText.replace(/\s+/g, '').includes(restoredQuestion.replace(/\s+/g, ''));
                if (!alreadyInBody) openingQuestion.value = restoredQuestion;
              }
              // 伴学历史回填进伴学浮窗（刷新后不丢失）：
              // ① 主动伴学 = peer 标记消息；② 自动触发伴学 = assistant 消息内嵌的 peerMessage
              const peerRestored: Array<{ role: 'me' | 'peer'; text: string; strategy: string | null }> = [];
              for (const m of detail.messages) {
                if (m.peer) {
                  peerRestored.push({
                    role: m.role === 'user' ? 'me' : 'peer',
                    text: String(m.content || ''),
                    strategy: m.role === 'assistant' ? m.peerStrategy || null : null,
                  });
                } else if (m.role === 'assistant' && m.peerTriggered && m.peerMessage) {
                  peerRestored.push({
                    role: 'peer',
                    text: String(m.peerMessage),
                    strategy: m.peerStrategy || null,
                  });
                }
              }
              restorePeerHistory(peerRestored);
            }
            // 在途消息恢复（#6）：发送后中途刷新 → 回合在落库前被 abort 取消，服务端历史里
            // 既没有用户消息也没有回复。若留痕仍在且历史不含它，则恢复用户气泡 + 失败提示
            // （附「重试」重发入口），把「静默丢失」变成可感知、可重发；若历史已含该条
            // （刷新落在提交之后）则清除留痕，不重复渲染。
            const inflight = readInflight(s.sessionId);
            if (inflight) {
              const hasText = inflight.text.trim().length > 0;
              const landed = hasText
                ? (Array.isArray(detail.messages)
                    && detail.messages.some((m) => m.role === 'user' && String(m.content || '') === inflight.text))
                : (Array.isArray(detail.messages)
                    && detail.messages.some((m) => m.role === 'user' && Array.isArray(m.images) && m.images.length >= (inflight.imageCount || 1)));
              if (landed) {
                clearInflight(s.sessionId);
              } else if (!hasText && (inflight.imageCount || 0) > 0) {
                clearInflight(s.sessionId);
                pushMsg({
                  role: 'ai',
                  text: '刚才发送的图片没有送达，请重新选择图片发送。',
                  time: nowTime(),
                });
              } else {
                restoreInflightSend(inflight.text, inflight.key || null);
                pushMsg({ role: 'user', text: inflight.text, time: nowTime() });
                pushMsg({
                  role: 'ai',
                  text: '这条消息没有送达，点「重试」可以重新发送。',
                  time: nowTime(),
                  failed: true,
                });
              }
            }
            // 恢复提示分级（2026-10-09 用户反馈：刷新/几分钟内重进也弹三选一大卡是纯摩擦）：
            // 短中断（<30min）意图无歧义就是继续——不弹大卡，静默恢复历史走细条幅（附「接着讲」，
            // 不自动触发续讲回合：用户可能只是看看，自动开讲费 token 且可能打断节奏）；
            // 长回归（≥30min）才出重定向卡，recap 那时才有真实价值。取不到最后消息时间时
            // 保持原行为（出卡），不做猜测。
            if (openingScene.value && restoredCount > 0 && Array.isArray(detail.messages)) {
              const lastMsg = [...detail.messages].reverse().find((m) => m?.timestamp);
              const gapMs = lastMsg ? Date.now() - new Date(String(lastMsg.timestamp)).getTime() : NaN;
              // 仅开场白（学员尚未开口）不算上次进度；短中断(<30min)也静默恢复。
              if (!hasLearnerTurn || (Number.isFinite(gapMs) && gapMs >= 0 && gapMs < 30 * 60 * 1000)) {
                openingScene.value = null;
                void scrollDown(); /* REAL-C-LLM-02：清开场场景后补贴底，刷新才看得到最新 AI 回复 */
              }
            }
            // 有可续历史才显示恢复横幅；仅开场白/全新无历史不必打扰。
            resumedNotice.value = hasLearnerTurn && restoredCount > 0 && !openingScene.value;
            if (detail.pendingCheckpoint) {
              checkpoint.value = detail.pendingCheckpoint;
              checkpointFeedback.value = '';
              selectedOptions.value = [];
              answerText.value = '';
              checkpointSubmitting.value = false;
            }
            if (Array.isArray(detail.knowledgePoints) && detail.knowledgePoints.length) {
              knowledgePoints.value = detail.knowledgePoints;
            }
            /* 恢复会话的契约口径（2026-11-20 用户实测）：resumed 响应不一定带
               lessonContract/lessonReport，但 teachingState.sessionArtifacts 里一直有。
               不补这一步，刷新后前端只看到 4/4 就摆「完成本节」，点下去必被
               后端契约门 409 拒绝（课末终检未过）。 */
            const artifacts = (detail.state?.sessionArtifacts ?? {}) as SessionArtifacts;
            if (artifacts.lessonContract) lessonContract.value = artifacts.lessonContract;
            if (artifacts.lessonReport) lessonReport.value = artifacts.lessonReport;
            if (typeof artifacts.activeHypothetical === 'boolean') hypotheticalActive.value = artifacts.activeHypothetical;
            if (artifacts.exitTicket) exitTicket.value = artifacts.exitTicket;
            const bs = artifacts.branchState || (detail.state?.branchState as SessionArtifacts['branchState']);
            if (bs && typeof bs === 'object') {
              branchInfo.value = {
                kind: String(bs.active ? 'branch' : 'main'),
                need: '',
                active: bs.active ?? null,
                remaining: Math.max(0, Number(bs.budget || 0) - Number(bs.turnsUsed || 0)),
                parkingLot: Array.isArray(bs.parkingLot) ? bs.parkingLot : [],
              };
            } else if (artifacts.lessonReport?.parkingLot) {
              branchInfo.value = {
                kind: artifacts.lessonReport.branch?.active ? 'branch' : 'main',
                need: '',
                active: artifacts.lessonReport.branch?.active ?? null,
                remaining: 0,
                parkingLot: artifacts.lessonReport.parkingLot,
              };
            }
            // 课堂阶段（课堂阶段协议）：阶段状态持久化在 teachingState.lessonPhase，刷新后据此还原顶部阶段条
            lessonPhase.value = phaseFromTeachingState(detail.state?.lessonPhase);
            /* 收束卡恢复（2026-12-10 真人走查）：卡片出现时刷新，回合响应丢了但
               teachingState.closureProposal 已持久化——不还原就会既不显示卡、又无法确认结算。 */
            const restoredClosure = detail.state?.closureProposal as TeachingClosureProposal | null | undefined;
            if (
              restoredClosure
              && detail.state?.completionCandidate === true
              && !completed.value
              && restoredClosure.revision !== closureDeclinedRevision.value
            ) {
              closureProposal.value = restoredClosure;
            }
            if (detail.board !== undefined) currentBoardState.value = boardPayloadToFigure(detail.board);
            session.value.revision = typeof detail.revision === 'number' ? detail.revision : session.value.revision;
          }
        } catch { /* 历史回填失败不阻断上课 */ }
      } else if (s.mode === 'new' && !isReviewMode.value && !wantsExtension()) {
        // 复习 / 延伸不是「本课已学过、重新开始」——只在普通重开时提示。
        aiTeachingAPI.getLatestTaskEvaluation(taskId.value)
          .then((latest) => {
            if (latest?.sessionId) toast.info('本课已学过，本次将重新开始');
          })
          .catch(() => {});
      }
      finishInit();
    } catch (e) {
      if (runId !== bootRunId) return;
      const err = e as AppRequestError;
      const errorPayload = err?.response?.data?.error;
      const errorCode = typeof errorPayload === 'string' ? errorPayload : errorPayload?.code;
      const code = String(errorCode || err?.code || '');
      /* 只有「课堂正在处理另一项操作/启动/结束」的 409 才等待（旧实现见 409 就重试，STALE/
         PATH_NOT_STARTABLE 也被拖成假重试）。等待期间只读轮询 detail 到 revision 前进再 resume。 */
      if (isBootBusyError(err, code) && await bootBusy.schedule()) {
        initError.value = '';
        return;
      }
      if (isBootTimeoutError(err)) {
        // 硬上限到点（5min）：服务端开场生成可能仍在推进（不 abort，仍会落库）。不自动再开一次
        // （那只会重置等待、把原生成变 409）；落到错误页，由用户重新尝试接回已有生成。
        initError.value = '开课等待超时，请稍后重新尝试';
        finishInit();
        return;
      }
      initRetrying.value = false;
      initError.value = err?.message
        || (typeof errorPayload === 'string' ? errorPayload : errorPayload?.message)
        || '开课失败，请重试';
      finishInit();
    } finally {
      // 只有最新一次 boot 有权释放单飞锁；旧请求迟到时不能把新请求的锁清掉
      if (runId === bootRunId) bootInFlight = false;
    }
  }

  /** 「重新尝试」出口（≥90s 才出现）：重新只读探测/接回在途生成，不重开计时、不取消后台生成 */
  function retryBoot() {
    return reconnectBoot({ initing, initRetrying, initError, reconnect: () => bootBusy.reconnect(), boot: () => boot() });
  }

  return {
    /* 开课 */
    startSessionByMode, toggleWebSupplement, boot, retryBoot, wantsExtension,
    /* 讲解气泡 */
    appendExplanationDelta, settleExplanation,
    /* 发送链路 */
    send, sendDirect, doSend, retryLast, requestStop,
    syncRevisionFromServer, reconcileFromServer,
    streamingBubbleIndex, supplementSearching, turnStageHint, supplementPublishedLabel,
    pendingImages, imageInputEl, brokenImages, isImgBroken, markImgBroken,
    removePendingImage, pickImages, onPickImageFiles, onComposerPaste,
    clearInflight, readInflight, restoreInflightSend,
    settleStage, settleMode, startSettleProgress, onFinalizeProgress,
    evaluationRedirectLeft, cancelEvaluationRedirect, scheduleEvaluationRedirect,
    /* 延伸课 */
    extensionMode, startExtension,
    registerPeerScrollEl, registerImageInputEl,
    /* 伴学浮窗 */
    peerOpen, peerUnread, peerItems, peerInput, peerSending, peerScrollEl,
    peerHeadline, openPeerByUser, openPeerByTrigger, minimizePeer,
    pushPeerItem, sendPeer, sendPeerDirect, resetPeer, restorePeerHistory, abortPeer,
    /* 结算进度条与抽屉动作 */
    settleSteps, onGapsSend, submitCheckpointFromUi,
  };
}

export type LearningPageSession = ReturnType<typeof useLearningPageSession>;
