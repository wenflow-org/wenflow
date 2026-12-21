/**
 * 课堂页「状态派生 + 阶段 + 契约 + 检查点 + 开场」域（`V2LearningPage.vue` 拆分第 1 块）。
 *
 * 这里只做读投影与展示判定：把运行时容器里的原始状态换算成模板直接消费的 computed
 * （阶段条、契约缺口、检查点抬头、开场构图），并持有检查点流（`useCheckpointFlow`）。
 * 纯视图骨架（消息流 / 滚动 / 板书 / 材料）在下游的 `useLearningPageFrame`，装配顺序更早。
 *
 * 状态本身不在这里创建（见 `learningPageRuntime.ts`）；需要早期就调用晚期模块能力的地方
 * （完课信号要结算、检查点要开课时同步）一律走容器上的 `links`，因此本文件对其它拆分模块
 * 只有 `import type`，不可能形成运行时环。
 */
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useCheckpointFlow } from './useCheckpointFlow';
import * as aiTeachingModule from '@/api/aiTeaching';
import type {
  EvidenceTruthTableView,
  LessonPhaseName,
  LessonPhaseStatePayload,
  LessonPhaseSummary,
} from '@/api/aiTeaching';
import { nowTime } from './learningChat';
import { resolveClosureGateCopy, shouldShowFinishGapBanner } from './closureGate';
import { formatIndependentProgressLabel, isOverloadRelaxedReport, resolveEffectiveRequiredIndependent } from './lessonProgress';
import { useKnowledgePanel } from './learningKp';
import type { LearningPageFrame } from './useLearningPageFrame';
import type { LearningPageRuntime, SettleGate, TaskDetailPayload } from './learningPageRuntime';

export function useLearningPageStage(rt: LearningPageRuntime, frame: LearningPageFrame) {
  const { links } = rt;
  /* 视图骨架（消息流 / 滚动 / 板书 / 材料）由 frame 提供：这里只解构自己用到的入口，
     其余随返回值原样透传，避免主文件变成一块巨型装配表。 */
  const {
    pushMsg, scrollDown, formatMessage, boardPayloadToFigure, currentBoardState, boardQuizExpanded,
  } = frame;
  const {
    route,
    isReviewMode,
    stageProgress,
    session,
    initError,
    typing,
    finalizing,
    composerEl,
    msgs,
    quickReplies,
    postQuizReplies,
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
    lastTaughtPoint,
    confirmCheck,
    checkpointWalkedPast,
    completed,
    settleBlock,
    closureProposal,
    closureDeclinedRevision,
    finishAction,
    resumedNotice,
    checkpointEl,
    checkpointAttention,
    extensionMode,
  } = rt;

  /* ---------- 证据派生真值表（C3，只读投影） ----------
     结课浮层的四标签（覆盖/独立/已学会/已掌握）+ 证据卡只读 learner_evidence(transfer:evidence)，
     不是 lessonReport 口径，也不是新 gate（met 仍 advisory）。
     失败/旧后端/接口缺失 → null：浮层回退到原契约文案，不阻塞收束、不伪造标签。
     writer 在 /end 后异步落账，所以完成后延迟取两次；不做无限轮询。 */
  const evidenceTruthTable = ref<EvidenceTruthTableView | null>(null);
  const EVIDENCE_TRUTH_REFRESH_DELAYS_MS = [1500, 12000] as const;
  let evidenceTruthTableTimers: Array<ReturnType<typeof setTimeout>> = [];
  let evidenceTruthTableSeq = 0;
  function clearEvidenceTruthTableTimers(): void {
    for (const timer of evidenceTruthTableTimers) clearTimeout(timer);
    evidenceTruthTableTimers = [];
  }
  async function refreshEvidenceTruthTable(): Promise<void> {
    const pathId = String(rt.pathId.value || '').trim();
    const sid = rt.session.value?.sessionId || null;
    if (!pathId) { evidenceTruthTable.value = null; return; }
    // 用模块命名空间取 aiTeachingAPI：部分历史单测 vi.mock('@/api/aiTeaching') 只提供部分成员，
    // 直接具名 import 会让那些用例在模块链接期就失败；这里缺失时按 fail-open 处理（浮层回退契约口径）。
    const api = (aiTeachingModule as unknown as {
      aiTeachingAPI?: { getEvidenceTruthTable?: (pathId: string, sessionId?: string | null) => Promise<EvidenceTruthTableView | null> };
    }).aiTeachingAPI;
    const getter = api && api.getEvidenceTruthTable;
    if (typeof getter !== 'function') { evidenceTruthTable.value = null; return; }
    const seq = ++evidenceTruthTableSeq;
    let table: EvidenceTruthTableView | null = null;
    try { table = await getter.call(api, pathId, sid); } catch { table = null; }
    if (seq !== evidenceTruthTableSeq) return;
    evidenceTruthTable.value = table && Array.isArray(table.kcs) && table.kcs.length > 0 ? table : null;
  }
  function scheduleEvidenceTruthTable(): void {
    clearEvidenceTruthTableTimers();
    evidenceTruthTableSeq += 1; // 作废上一轮在途结果
    for (const delay of EVIDENCE_TRUTH_REFRESH_DELAYS_MS) {
      const timer = setTimeout(() => {
        evidenceTruthTableTimers = evidenceTruthTableTimers.filter((item) => item !== timer);
        void refreshEvidenceTruthTable();
      }, delay);
      evidenceTruthTableTimers.push(timer);
    }
  }
  watch(
    [completed, () => rt.pathId.value, () => rt.session.value?.sessionId],
    ([isCompleted]) => {
      if (!isCompleted) {
        clearEvidenceTruthTableTimers();
        evidenceTruthTableSeq += 1;
        evidenceTruthTable.value = null;
        return;
      }
      scheduleEvidenceTruthTable();
    },
    { immediate: true }
  );
  onScopeDispose(() => { clearEvidenceTruthTableTimers(); evidenceTruthTableSeq += 1; });

  /* ---------- 基础 ---------- */

  /** 本节在当前阶段的序号（「第 N / M 节」）。数据来自任务详情自带的 milestones.subtasks，
      不新增请求；拿不到（旧数据/直进课堂）就不渲染，不猜。
      只有 1 节的阶段（2026-12-05 起合法：小目标允许 1 阶段 1–2 节）照常显示「第 1 / 1 节」。 */
  function updateStageProgress(task: TaskDetailPayload | null) {
    const list = task?.milestones?.subtasks
      || task?.milestone?.subtasks
      || task?.week?.subtasks;
    if (!Array.isArray(list) || list.length < 1) {
      stageProgress.value = null;
      return;
    }
    const tid = String(route.params.taskId || '');
    const idx = list.findIndex((s) => String(s?.id || '') === tid);
    stageProgress.value = idx >= 0 ? { index: idx + 1, total: list.length } : null;
  }

  function registerCheckpointEl(el: unknown): void {
    checkpointEl.value = el instanceof HTMLElement ? el : null;
  }
  function registerComposerEl(el: unknown): void {
    composerEl.value = el instanceof HTMLTextAreaElement ? el : null;
  }

  /* ---------- 结算门禁（409）常驻提示 ----------
     后端 teaching-closure 的三个「现在不能结」错误码原本只落 toast（约 4s 消失）。
     这类信息不是通知而是前置条件，必须留到用户真的做完（发出回复 / 收起检查点）。 */
  function showSettleGate(code: string, message: string, server = false) {
    const copy = resolveClosureGateCopy(code)
    /* 契约门的服务端原文带 KC / 独立证据 / 教学回合等内部词。页内已经用 learnerReport
       算好了「还差几个重点 / 几次独立作答 / 课末检查」的人话清单（finishMissingItems），
       有清单时优先用它；旧会话或报告还没回来才回退到服务端原文。 */
    const useLearnerChecklist = code === 'LESSON_CONTRACT_NOT_MET' && finishMissingItems.value.length > 0
    settleBlock.value = {
      code,
      title: useLearnerChecklist ? finishBlockedTitle.value : copy.title,
      action: copy.action,
      actionLabel: copy.actionLabel,
      message: useLearnerChecklist ? finishBlockedText.value : (message || '先完成课内问答，再结束课堂。'),
      guide: copy.guide,
      server
    }
  }
  function dismissSettleGate() {
    settleBlock.value = null
  }
  /** 门禁提示的去向：老师末问 → 焦点回输入区；检查点 → 滚到卡片并聚焦第一个控件；纯提示类 → 关掉 */
  function jumpToSettleGate() {
    const block: SettleGate | null = settleBlock.value
    if (!block) return
    if (block.action === 'dismiss') {
      dismissSettleGate()
      return
    }
    if (block.action === 'checkpoint') {
      checkpointEl.value?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      const target = checkpointEl.value?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
      target?.focus({ preventScroll: true })
      return
    }
    /* composer 出口（2026-11-28 走查）：只 focus 不滚动——输入框常在视口外，导师的
       课末题又被留在消息流底部，点击后页面纹丝不动，读作「按钮没反应」。复用
       goAnswerFinishGate：把最后一条教师消息带回视野 + 焦点交给输入框，两件事都有可见变化。 */
    goAnswerFinishGate()
  }

  /** 契约未过时把最后一条教师消息（通常就是课末终检题）带回视野，并把焦点交给输入框 */
  function goAnswerFinishGate() {
    const nodes = document.querySelectorAll<HTMLElement>('.tutor__scroll .msg--ai')
    nodes[nodes.length - 1]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    composerEl.value?.focus({ preventScroll: true })
  }

  const isLocked = computed(() => /尚未解锁|未解锁|前置阶段|locked/i.test(initError.value || ''));

  const friendlyError = computed(() => {
    const raw = initError.value || '';
    if (/429|Insufficient|insufficient|余额|额度|quota/i.test(raw)) {
      return 'AI 服务额度暂时不足，恢复后再试。你的任务和进度都还在，也可以先去别的页面看看。';
    }
    if (/not found|不存在|404/i.test(raw)) {
      return '没有找到这个学习任务，它可能已被删除或重建。';
    }
    return raw || '开课失败，请重试。';
  });

  /* 顶栏连接态（P2-25 附带核查 2026-10-04，评审记为「未稳定复现」的稳定形态）：
     此前 `session ? '学习中' : '连接中'` 与错误态无关——boot 失败（initError）时 session
     恒为 null，正文已是「本节暂时开不了课」而顶栏绿显「连接中」，同屏自相矛盾。
     失败显式（三态纪律）：错误态改红字「连接失败」；点「重新尝试」成功（initError 清空）
     自动回到「连接中/学习中」流转。 */
  const liveState = computed(() => {
    if (initError.value) return isLocked.value ? '未解锁' : '连接失败';
    return session.value ? '学习中' : '连接中';
  });


  /** 学员开始互动/进入小测后，把开场大卡折叠成一行摘要，避免挤压对话与小测 */
  function collapseOpeningScene() {
    if (openingScene.value && !openingSceneDone.value) sceneCollapsed.value = true;
  }

  const lessonAnchor = computed(() => lessonContract.value?.anchor ?? null);
  /** 认知对话课（去考场化模式）：不展示「待自测」与「跳过讲解，直接考我」等考场 UI */
  const isDialoguePhase = computed(() => lessonPhase.value?.profile === 'dialogue');
  /** 还没独立答过的要点：窄屏把它收成「要点」胶囊上的角标，桌面另有单独的待自测入口 */
  const gapKcCount = computed(() => (completed.value || isDialoguePhase.value ? 0 : (lessonPhase.value?.gapKcs?.length ?? 0)));
  const gapKcSet = computed(() => new Set((lessonPhase.value?.gapKcs ?? []).map((name) => name.trim())));

  function mergeLessonPhase(next: LessonPhaseSummary | null): LessonPhaseSummary | null {
    if (!next) return null;
    const prevSegments = lessonPhase.value?.segments;
    const segments = Array.isArray(next.segments) && next.segments.length ? next.segments : prevSegments;
    const gapKcs = Array.isArray(next.gapKcs) ? next.gapKcs : lessonPhase.value?.gapKcs;
    const segNo = Number(next.segment);
    const derivedTitle = next.currentSegmentTitle
      ?? (Array.isArray(segments) && Number.isInteger(segNo)
        ? segments.find((s) => s.index === segNo)?.title ?? null
        : null);
    return {
      ...next,
      ...(segments ? { segments } : {}),
      ...(gapKcs ? { gapKcs } : {}),
      ...(derivedTitle ? { currentSegmentTitle: derivedTitle } : {}),
    };
  }

  /** 建构阶段当前段标题（后端 segments[].title 或 currentSegmentTitle） */
  const currentSegmentTitle = computed<string>(() => {
    const summary = lessonPhase.value;
    if (!summary) return '';
    if (summary.currentSegmentTitle) return summary.currentSegmentTitle;
    const segNo = Number(summary.segment);
    if (summary.phase === 'build' && Array.isArray(summary.segments) && Number.isInteger(segNo)) {
      return summary.segments.find((s) => s.index === segNo)?.title || '';
    }
    return '';
  });

  /** 板书上方那行定位提示。
   *  只留「学生该拿板做什么」的行动句（点名看部件 / 审错找环节 / 迁移判新情境 / 完课复盘）。
   *  建构与整合阶段不出提示（2026-12-05 课堂走查）：那两句（「顺着板面骨架把前后关系串起来」
   *  「把各条分线合回同一张完整结构」）是给模型看的心法口径，落在学生眼前就是系统自言自语——
   *  板书在讲哪一段、该看哪一行，已经由板面高亮和上面老师的句子说了，这两句零信息增量，
   *  还会在矮视口上被左栏边缘切掉半截。 */
  const boardPhaseHint = computed(() => {
    if (completed.value || lessonReadyToFinish.value || lessonPhase.value?.phase === 'close') {
      return '整课知识骨架复盘，可对照总结回顾';
    }
    const phase = lessonPhase.value?.phase;
    if (phase === 'orient') return '先认清板上核心部件，不用急着记结论';
    if (phase === 'audit') return '对照板面，找出最容易判断错的环节';
    if (phase === 'transfer') return '带着这套骨架，去判断新的情境';
    return '';
  });
  const PHASE_LABELS: Array<{ phase: LessonPhaseName; label: string }> = [
    { phase: 'orient', label: '进入' },
    { phase: 'build', label: '学习' },
    { phase: 'integrate', label: '梳理' },
    { phase: 'transfer', label: '应用' },
    { phase: 'audit', label: '检查' },
    { phase: 'close', label: '完成' },
  ];
  const DIALOGUE_PHASE_LABELS: Array<{ phase: LessonPhaseName; label: string }> = [
    { phase: 'orient', label: '进入' },
    { phase: 'build', label: '探讨' },
    { phase: 'transfer', label: '迁移' },
    { phase: 'close', label: '收束' },
  ];
  const phaseSteps = computed(() => {
    const current = lessonPhase.value;
    if (!current?.phase) return [];
    // 认知对话课走 4 步自然对话进度；单段小课跳过整合与审错（后端 compact 轨）
    const steps = current.profile === 'dialogue'
      ? DIALOGUE_PHASE_LABELS
      : current.profile === 'compact'
        ? PHASE_LABELS.filter((step) => step.phase !== 'integrate' && step.phase !== 'audit')
        : PHASE_LABELS;
    /* 只有真的结算完（completed）或阶段机自己走到 close，才把终点切到「完成」。
       契约达标（lessonReadyToFinish）只说明可以提前结课，不代表后面的「检查」不会再发生——
       2026-12-12 全程实录：应用小测一过，契约先达标，阶段条把「检查」标成「未进行」、把
       「完成」点亮，下一回合老师却又出了一道检查题，进度条当场自己打脸。 */
    const effectivePhase: LessonPhaseName = (completed.value || current.phase === 'close') && steps.some((s) => s.phase === 'close')
      ? 'close'
      : current.phase;
    const passed = new Set(current.passedPhases || []);
    const currentIndex = steps.findIndex((item) => item.phase === effectivePhase);
    /* 提前结课（phase 还停在应用，completed/readyToFinish 把终点直接切到「完成」）时，
       实际没走过的「检查」不能按 index<currentIndex 打成已完成——那是进度条在替学生编造
       一段没发生的课堂。按真实 phase 划线：走过的打勾，没走的标「未进行」。 */
    const actualIndex = steps.findIndex((item) => item.phase === current.phase);
    const earlyClose = effectivePhase === 'close' && current.phase !== 'close';
    const doneLimit = earlyClose
      ? (actualIndex >= 0 ? actualIndex + 1 : currentIndex)
      : currentIndex;
    return steps.map((step, index) => {
      const done = step.phase !== effectivePhase && (passed.has(step.phase) || index < doneLimit);
      const isCurrent = step.phase === effectivePhase;
      const skipped = earlyClose && index >= doneLimit && index < currentIndex;
      return {
        ...step,
        done,
        skipped,
        current: isCurrent,
        detail: isCurrent && effectivePhase === 'build' && (current.segmentCount || 0) > 1
          // 加「段」：页头已有「第 2/3 节」、要点又有 0/2，裸 3/3 会被读成课次进度
          ? `${current.segment || 1}/${current.segmentCount} 段`
          : '',
      };
    });
  });
  const phaseModeBadge = computed<{ label: string; title: string } | null>(() => {
    const summary = lessonPhase.value;
    if (!summary) return null;
    if (summary.overloadDowngraded) {
      return { label: '已精简节奏', title: '已为你减轻本课节奏，聚焦核心应用' };
    }
    if (summary.scaffoldReclaimed) {
      return { label: '定点补漏', title: '针对刚暴露的盲区临时微补，补完即回检验' };
    }
    if (summary.scaffoldFaded) {
      return { label: '直测模式', title: '已跳过基础铺垫，直接进入应用检验' };
    }
    return null;
  });
  /** 会话详情里持久化的阶段状态 → 顶部阶段条用的摘要 */
  function phaseFromTeachingState(raw: unknown): LessonPhaseSummary | null {
    const state = raw as LessonPhaseStatePayload | null | undefined;
    const phase = state?.phase;
    if (!phase || !PHASE_LABELS.some((step) => step.phase === phase)) return null;
    const segments = Array.isArray(state?.segments) ? state.segments : [];
    const count = segments.length;
    const segNo = Number(state?.segment);
    const currentSegmentTitle = Number.isInteger(segNo)
      ? segments.find((s) => s.index === segNo)?.title ?? null
      : null;
    return {
      phase,
      profile: state?.profile === 'dialogue' ? 'dialogue' : state?.profile === 'compact' || count <= 1 ? 'compact' : 'full',
      segment: state?.segment,
      segmentCount: count,
      ...(count ? { segments } : {}),
      ...(currentSegmentTitle ? { currentSegmentTitle } : {}),
      passedPhases: state?.passedPhases || [],
      // 刷新还原时缺口也读回来：只还原阶段条、丢掉「待验证 N 个」会让同一节课两副面孔
      ...(Array.isArray(state?.gapKcs) ? { gapKcs: state.gapKcs } : {}),
      challengesUpheld: state?.challengesUpheld,
      overloadDowngraded: state?.overloadDowngraded === true,
      scaffoldFaded: state?.scaffoldFaded === true,
      scaffoldReclaimed: state?.scaffoldReclaimed === true,
    };
  }
  /**
   * 「快选确认」出现条件：AI 本轮抛出了需要学习者表态的确认点（当前知识点的掌握边界）
   * - 有 checkpoint 客观验证时不出（避免与验证题重复）
   * - 当前点已 mastered 或没有 learning/pending 的点时不出（无需表态）
   * - 开场建议 / 输入中 / 完成态 / 检查点态都不出
   */
  const shouldAskSelfAssess = computed(() => {
    // 动态确认动作组（teaching-turn 明确输出 confirmCheck）→ 显示；
    // 模型未输出则视为本轮不需要表态（新版 prompt 已由 AI 自主决定），不再弹固定按钮，
    // 避免"问环境/给操作指令"这类轮次也弹"掌握了/再讲一遍"的过触发。
    if (typing.value || completed.value || checkpoint.value || quickReplies.value.length) return false;
    return !!confirmCheck.value;
  });

  /**
   * 结构化收束卡（2026-12-10）：模型给出完成信号后**不再自动结算**，先把卡挂出来让学员判断。
   * 接受才走 finish；拒绝只关卡片继续上课。
   */
  const closureVisible = computed(() => !!closureProposal.value && !completed.value);
  /** 收束卡只列事实；「确认后会结算…」是在解释两颗按钮，按页面铁律不进卡片 */
  const closureFacts = computed(() =>
    (closureProposal.value?.lines || []).filter((line) => !String(line).startsWith('确认后会结算本节'))
  );
  function acceptClosure() {
    if (!closureProposal.value) return;
    const action = isReviewMode.value ? 'complete_review' : 'complete_task';
    closureProposal.value = null;
    // 收束卡「完成并结算」= 学员确认现在收课；带 confirmOpenQuestion 避免服务端二次弹 409，仍有待答 checkpoint 时服务端仍会拒绝。
    void links.finish(action, { confirmOpenQuestion: true });
  }
  function declineClosure() {
    if (closureProposal.value) closureDeclinedRevision.value = closureProposal.value.revision;
    closureProposal.value = null;
  }
  const finishHeading = computed(() => {
    if (finishAction.value === 'end_only') return '本次学习已结束';
    if (finishAction.value === 'complete_review' || isReviewMode.value) return '复习完成';
    return '本节完成';
  });

  const {
    checkpoint, selectedOptions, answerText, checkpointFeedback, checkpointPassed,
    checkpointPending, checkpointSubmitting, checkpointStreaming, lastSettledReply, lastAnswerEcho,
    sessionMistakes,
    toggleOption, dismissCheckpoint, submitCheckpoint, skipCheckpoint, disposeCheckpoint
  } = useCheckpointFlow(session, typing, completed, {
    append: (delta: string) => links.appendExplanationDelta(delta),
    settle: (fullText: string) => links.settleExplanation(fullText),
  }, (state) => {
    /* 小测提交回合的契约四件套（2026-11-22 链路#1 走查实锤）：小测是拿证据的主通道，
       首答即对后契约卡必须当场跳变——此前提交响应不带这四个字段，读数要等下一条
       普通消息或刷新才跟上（库里 lessonReport 已 1/1，页面还挂 0/1）。与 applyTurnResult
       的消息路径同一消费口径；缺席字段不动本地值。 */
    if (state.lessonContract) lessonContract.value = state.lessonContract;
    if (state.lessonReport) lessonReport.value = state.lessonReport;
    if (typeof state.activeHypothetical === 'boolean') hypotheticalActive.value = state.activeHypothetical;
    // 检查点作答会按后端规则结束假设态；提交响应不一定带该字段，补一次拉取纠偏。
    links.scheduleHypotheticalRefresh();
    if (state.exitTicket) exitTicket.value = state.exitTicket;
    if (state.branch) branchInfo.value = state.branch;
    if (state.lessonPhase !== undefined) lessonPhase.value = mergeLessonPhase(state.lessonPhase);
    if (state.board !== undefined) currentBoardState.value = boardPayloadToFigure(state.board);
    // 挂载提交回合产出的板书/结构图/配图到刚结算的那条导师回复，保证右侧/顶栏「板书」即时更新
    if (state.figures?.length || state.diagrams?.length || state.images?.length) {
      const lastAi = [...msgs.value].reverse().find((m) => m.role === 'ai');
      if (lastAi) {
        if (state.figures?.length) lastAi.figures = state.figures;
        if (state.diagrams?.length) lastAi.diagrams = state.diagrams;
        if (state.images?.length) lastAi.images = state.images;
      }
    }
    if (Array.isArray(state.knowledgePoints) && state.knowledgePoints.length) {
      knowledgePoints.value = state.knowledgePoints;
      if (state.knowledgePoint) lastTaughtPoint.value = String(state.knowledgePoint);
      const cc = state.confirmCheck;
      confirmCheck.value = (!state.reArmed && !state.isCompletion && cc && Array.isArray(cc.actions) && cc.actions.length === 2)
        ? {
            prompt: String(cc.prompt || '').trim(),
            actions: cc.actions
              .filter((a) => a && typeof a.label === 'string' && typeof a.message === 'string')
              .map((a) => ({ label: a.label, message: a.message })),
          }
        : null;
    }
    if (state.peerTriggered && state.peerMessage) {
      links.pushPeerItem({
        role: 'peer',
        text: String(state.peerMessage),
        time: nowTime(),
        strategy: state.peerStrategy || null,
        followUps: Array.isArray(state.peerFollowUpQuestions)
          ? state.peerFollowUpQuestions.filter((q) => typeof q === 'string' && q.trim()).slice(0, 3)
          : [],
      });
      links.openPeerByTrigger();
    }
    if (!state.reArmed && !state.isCompletion && !completed.value) {
      postQuizReplies.value = buildPostQuizReplies();
    }
    if (state.isCompletion && !extensionMode.value) {
      // 2026-12-10：完成信号不再自动结算——挂结构化收束卡，由学员自己判断。
      const proposal = state.closureProposal || null;
      if (proposal) {
        if (proposal.revision !== closureDeclinedRevision.value) {
          closureProposal.value = proposal;
          void scrollDown();
        }
      } else {
        // 旧载荷（无收束卡字段）保持原行为，避免灰度期卡住
        void links.finish(isReviewMode.value ? 'complete_review' : 'complete_task');
      }
    }
  }, () => links.reconcileFromServer())
  /* checkpoint 由上面的 useCheckpointFlow 解构注入；监听必须放在解构之后，否则 setup 期
     立即求值会命中文档顶部的 TDZ（Cannot access 'checkpoint' before initialization）。 */
  watch(() => checkpoint.value?.id, (id) => {
    if (!id) boardQuizExpanded.value = false;
  });
  /* F-W（2026-10-10 新人走查实锤）：检查点裁决+讲解此前只渲染在卡片内——答对后卡片 3 秒自动收起，
     整段回复（含「下一问」）随之消失，聊天流不追加该回合（刷新才在历史里见到），新人会以为
     答完没反应、也不知道下一问是什么。现于卡片关闭（或仍待落流时被下一个检查点替换）时，
     把本轮导师回复补进聊天流，与刷新后的历史视图一致。跳过/降级提示不入流（lastSettledReply 仅
     成功路径挂起）。 */
  watch(checkpoint, (now) => {
    const pending = lastSettledReply.value
    if (!pending) return
    if (now && now.id === pending.checkpointId) return // 同一卡片仍在展示：等真正关闭再落流
    lastSettledReply.value = null
    pushMsg({ role: 'ai', text: pending.text, time: nowTime() })
    /* 小测收起后的下一步（2026-10-31 用户走查）：讲解入流后页面没有任何续接提示，
       用户不知道该继续听讲、再练一道还是完课。给两个最常用的续接动作（点击即发送）；
       知识点全掌握时叠加完课提示。 */
    postQuizReplies.value = buildPostQuizReplies()
  })

  /* 首屏空洞修复（2026-11-11 实机走查 1280 浅色）：新开课堂只有一条导师开场白，
     消息区顶部一条气泡、底部快捷回复与输入框，中间约 450px 全空，第一眼像没加载完。
     两条措施都不造假数据：
     ① 首屏不再堆知识点胶囊，只留开场白；
     ② 开场白在滚动区里垂直居中，空白变成构图而不是漏渲染。
     学员一开口（msgs > 1）即恢复顶部起排。 */
  const introLayout = computed(
    () => msgs.value.length <= 1 && !openingScene.value && !checkpoint.value && !typing.value && !completed.value
  );

  /**
   * 小测收起后的续接快选（2026-11-02 用户反馈「快选没什么意义」）：
   * 原先是写死的「继续往下讲 / 同类题再练一个」——每节课、每道题后一字不差，
   * 读起来像两个万能按钮，学生看不出选完会发生什么。改为带本轮知识点名的具体动作，
   * 学生只看按钮就知道下一步会讲什么、练什么（点下去仍原样作为学生发言发出）。
   */
  function buildPostQuizReplies(): string[] {
    const point = lastTaughtPoint.value.trim();
    if (!point || point.length > 6) return ['换个角度再讲一遍', '再练一道新情境题'];
    return [`换个说法讲「${point}」`, `再出一道「${point}」的题`];
  }

  const { masteredCount, weightedProgressPct } = useKnowledgePanel(knowledgePoints);

  const displayMasteredCount = computed(() => {
    const total = knowledgePoints.value.length;
    if (!total) return 0;
    if (lessonReport.value?.met !== true) return masteredCount.value;
    const indKcs = new Set(lessonReport.value.independentKcs || []);
    let verifiedCount = 0;
    for (const kp of knowledgePoints.value) {
      const name = String(kp?.name || '').trim();
      const id = String(kp?.id || kp?.kcId || '').trim();
      if (kp?.status === 'mastered' || (name && indKcs.has(name)) || (id && indKcs.has(id))) {
        verifiedCount += 1;
      }
    }
    if (verifiedCount === 0 && total === 1) verifiedCount = 1;
    return Math.min(total, Math.max(masteredCount.value, verifiedCount));
  });
  const allKpMastered = computed(() => knowledgePoints.value.length > 0 && displayMasteredCount.value >= knowledgePoints.value.length);
  /* 完课入口不提前摆页头（2026-11-20 走查）；想提前离开走 ⋯「结束学习」；完成=已学完并计入进度，结束=不结算。 */
  const canCompleteLesson = computed(() => {
    if (!session.value || completed.value || extensionMode.value) return false
    /* 2026-12-18：到 close 阶段完成入口即可用（met 只做报告，不再决定能否下课）；服务端结构门仍在。 */
    if (lessonPhase.value?.phase === 'close') return true
    /* lessonReport 是后端契约权威口径（含课末终检）；没有报告时按知识点全部掌握兜底。 */
    if (lessonReport.value) return lessonReport.value.met === true
    if (knowledgePoints.value.length === 0) return true
    return allKpMastered.value
  });
  /* 知识点已学完但契约还没过（如课末终检未作答）：在输入区说明还差什么，不能继续摆必被拒的「完成本节」；
     判据含「老师已收尾（phase=close）」，缺口卡要给出「还差哪几条 + 继续练习」。 */
  const showFinishBlocked = computed(() =>
    !canCompleteLesson.value &&
    shouldShowFinishGapBanner({
      hasLessonReport: !!lessonReport.value,
      contractMet: lessonReport.value?.met,
      checkpointPending: !!checkpoint.value,
      settleBlockVisible: !!settleBlock.value,
      finalizing: finalizing.value,
      allKpMastered: allKpMastered.value,
      lessonPhase: lessonPhase.value?.phase ?? null,
    })
  )
  /* 完成受阻（2026-11-22 走查）：不再笼统说「检查与证据」，按契约账本列出真实缺口——
     缺哪几类（重点覆盖 / 独立作答 / 课末题）各说各的，学员才知道下一步做什么。 */
  /* 2026-12-16 过载降级复核：系统主动放宽课内负荷后，报告按最低门槛（≥1 独立证据 + 够回合，
     忽略缺失 KC / 终检 pending·failed）判 met；缺口提示与独立证据分母必须同口径，不能再逼学员补原门槛。 */
  const overloadRelaxed = computed(() => isOverloadRelaxedReport(lessonReport.value));
  const effectiveIndependentRequired = computed(() =>
    resolveEffectiveRequiredIndependent(lessonReport.value, lessonContract.value?.minIndependentEvidence)
  );
  const exitTicketUnpassed = computed(() => {
    if (overloadRelaxed.value) return false;
    const et = lessonReport.value?.exitTicket;
    return et?.asked === true && et.passed !== true;
  });
  const finishMissingItems = computed(() => {
    const items: string[] = [];
    const report = lessonReport.value;
    const coreKcs = lessonContract.value?.coreKcs || [];
    if (!overloadRelaxed.value && coreKcs.length) {
      const covered = new Set(report?.coveredKcs || []);
      const missing = coreKcs.filter((kc) => !covered.has(kc.name)).length;
      if (missing > 0) items.push(`还有 ${missing} 个重点需要练习`);
    }
    const required = effectiveIndependentRequired.value;
    const got = report?.independentCount ?? 0;
    if (required > 0 && got < required) items.push(`还需要独立完成 ${required - got} 个知识点`);
    const minTurns = lessonContract.value?.minTurns ?? 0;
    const turns = report?.teachingTurns ?? 0;
    if (minTurns > turns) items.push(`还要完成 ${minTurns - turns} 轮对话`);
    if (exitTicketUnpassed.value) items.push('课末检查还没通过，再试一次');
    return items;
  });
  const finishBlockedTitle = computed(() =>
    exitTicketUnpassed.value ? '课末检查还没通过' : '本节还差几个练习'
  )
  const finishBlockedText = computed(() => {
    const items = finishMissingItems.value;
    if (!items.length) return '继续完成课堂要求的检查后即可完成本节。';
    if (canCompleteLesson.value) {
      return `${items.join('，')}。你可以继续补充，也可以直接点「完成本节」并确认结算；缺口会如实留在报告里。`;
    }
    return `${items.join('，')}。完成这些就可以结束本节。`;
  })
  /* 结束提示（2026-11-20 用户走查）：满足完课条件后只在页头多一颗「完成」，
     对话里没有任何「这节课可以收了」的提示，学员会以为老师还在布置下一步。
     在输入区上方给一条常驻收束条；无知识点的课不提前摆，避免开课即「已达成」。 */
  const lessonReadyToFinish = computed(() =>
    canCompleteLesson.value
    && !typing.value
    && !checkpoint.value
    && (knowledgePoints.value.length > 0 || lessonReport.value?.met === true)
  )
  /** 底部绿色收束条实际在场时，顶栏不再重复摆第二颗「完成本节」。
      2026-12-13 生命周期走查：收束确认卡在场时，底部绿条与页头按钮又各给一颗
      「完成本节」——同一决策三处入口。统一由收束卡承载。 */
  const showReadyBanner = computed(() =>
    lessonReadyToFinish.value && !settleBlock.value && !finalizing.value && !closureVisible.value
  )

  /* 课堂契约卡（2026-11-19）：主线覆盖/独立证据/支线/停车区。契约是“最低必须完成集”，
     不是内容上限——UI 只展示达成度，不把未覆盖的探索内容判成失败。 */
  const contractCoreKcs = computed(() => lessonContract.value?.coreKcs || []);
  const contractCoveredCount = computed(() => {
    const covered = new Set(lessonReport.value?.coveredKcs || []);
    return contractCoreKcs.value.filter((kc) => covered.has(kc.name)).length;
  });
  /* 独立答对展示口径（2026-11-22 走查观察）：契约只要求 N 个 KC 有独立证据（requiredIndependent
     可以小于 coreKcs 总数），两个 KC 都独立答对时会读出「2/1」这种像出错的超额分数。
     超额时不写分数、改「达标线」措辞——数据照实（计数不减不藏），只是不再伪装成进度条。 */
  const independentProgressLabel = computed(() => {
    const done = lessonReport.value?.independentCount ?? 0;
    // 过载放宽时用报告的有效门槛（通常 1），避免 met=true 但条上仍写 1/2 的矛盾；
    // 没有放宽时保持原回退链。原始 requiredIndependent 仍留在报告里供审计。
    const required = effectiveIndependentRequired.value;
    return formatIndependentProgressLabel(done, required);
  });
  const contractParkingLot = computed(() => branchInfo.value?.parkingLot || lessonReport.value?.parkingLot || []);

  /* 作答回显（2026-10-31 复验）：提交路径此前从不追加用户气泡，后端却把这条作答落了库
     —— 刷新前看不见、刷新后看得见。成功落库后补一条（文本与后端落库一致，见 useCheckpointFlow）。
     必须 `flush: 'sync'`（2026-12-05 课堂走查 P0 渲染 Bug）：小测反馈的 AI 气泡是在 `onDelta`
     里**同步** push 的，默认 watcher 却攒到下一个 tick 才跑——于是「我的答案」这条用户气泡总是
     排在 AI 反馈气泡**下面**（连续两轮都倒序，时间线读起来是反的）。同步 flush 让回显先入流，
     与「先看到自己答了什么，再看老师怎么说」的直觉一致。 */
  watch(lastAnswerEcho, (pending) => {
    if (!pending) return
    lastAnswerEcho.value = null
    pushMsg({ role: 'user', text: pending.text, time: nowTime() })
  }, { flush: 'sync' })

  /* 结算门禁提示随条件解除：检查点卡片收起（作答 / 跳过 / 已处理）即撤掉，不再要求手动关 */
  watch(checkpoint, (cp, prev) => {
    /* 越过标记只跟「同一道题」走：收起（答完/跳过/已处理）或换到另一道题都复位。
       同一 id 的重复下发（服务端不会在有待答时清 pending）必须保留提示，否则每发一条消息
       提示就闪一下又消失。 */
    if (!cp) checkpointWalkedPast.value = false
    else if (prev && prev.id !== cp.id) checkpointWalkedPast.value = false
    if (cp) postQuizReplies.value = [] // 新检查点到达：续接 chips 让位给小测卡
    if (!cp && settleBlock.value?.action === 'checkpoint') {
      /* P25（2026-11-01 走查实锤，后端日志 3×409 + 截图佐证）：小测提交内含一次教学回合（数十秒），
         用户在回合落库前点「完成本节」必吃 409 FINALIZATION_PENDING_CHECKPOINT，横幅刚亮起；
         随后回合落库、卡片按通过态 1.2s 自动收起，这条 watcher 把刚亮的横幅一并抹掉——
         用户再点还是 409，全程零反馈只能干等。服务端亲口拒绝的门禁不随收卡消失：
         小测此刻已提交完成，横幅改述为「可再次结算」，直到结算成功（finish 成功路径清）或用户关闭。 */
      if (settleBlock.value.server) {
        settleBlock.value = {
          code: settleBlock.value.code,
          server: true,
          title: '小测已收起，可再次结算',
          message: '小测当时还没处理完，再点「完成本节」即可继续结算；仍不符合会再次提示原因。',
          action: 'dismiss',
          actionLabel: '知道了'
        }
      } else {
        settleBlock.value = null
      }
    }
    if (cp) collapseOpeningScene()
  })
  /** 检查点选项前缀（A/B/C/D…）：原型 .wf-cp__opt 里是字母小方块 + 文本两段 */
  function optionLetter(i: number): string {
    return String.fromCharCode(65 + Math.max(0, Math.min(25, i)));
  }
  /**
   * 选项对错态（原型 .wf-cp__opt--ok/--wrong）：
   * 代码裁决到达即 checkpointSubmitting 上锁 + checkpointFeedback 落地（见 useCheckpointFlow.onJudgement），
   * 两者同时成立才算「已判定」，此时按 checkpointPassed 给**被选中的**选项上绿/红；未判定不染色。
   */
  function cpOptionMark(id: string): 'ok' | 'wrong' | '' {
    if (!checkpointSubmitting.value || !checkpointFeedback.value) return '';
    if (!selectedOptions.value.includes(id)) return '';
    return checkpointPassed.value ? 'ok' : 'wrong';
  }
  /**
   * 检查点标题去重（2026-10-08 用户侧走查 #18）：
   * 服务端把题干截到 20 字 + 省略号当 title（teaching-turn-engine.ts），再原样带上完整 question。
   * 只按「完全相同」去重的旧逻辑会让两个版本同时上屏：大标题是断了半截的
   * 「日志里秒数写成一位数时（如 14:23:…」，其下紧接完整题干。改成「title 去掉尾部省略号后
   * 是 question 的前缀」即视为同源，只渲染完整题干；title 确为独立短文案时才分两行。
   *
   * 第二层去重（2026-11-02 走查实锤）：后端 ensureCheckpointQuestionVisible 为保证「刷新后
   * 逐字稿里仍能看到题面」会把题干补进本轮导师气泡；于是卡片抬头再打印一次完整题干，就成了
   * 「导师气泡末尾 + 卡片抬头」同一句话紧挨着出现两遍。题面在气泡里已可见时，卡片只出选项/输入。
   */
  function questionAlreadyInLastBubble(question: string): boolean {
    const q = String(question || '').replace(/\s+/g, '');
    if (!q) return false;
    const lastAi = [...msgs.value].reverse().find((m) => m.role === 'ai');
    return !!lastAi?.text && String(lastAi.text).replace(/\s+/g, '').includes(q);
  }
  function checkpointTitlePair(): { heading: string; detail: string } {
    const cp = checkpoint.value;
    const question = (cp?.question || '').trim();
    const title = (cp?.title || '').trim();
    if (!question) return { heading: title, detail: '' };
    const stem = title.replace(/[.…]+$/, '').trim();
    const titleIsIndependent = !!title && title !== question && !(stem && question.startsWith(stem));
    /* 题面就在上一句气泡里时，「让位」只在卡片**确实还有别的题面**的前提下才成立
       （2026-12-05 课堂走查：同一张卡首次弹和重试弹长成两个样子）。
       实录：首次出题时老师气泡里已带着题干 → 卡片让位成「只有空白输入框」，学员以为卡坏了；
       答错后就地换题重出（reArmed）时上一句气泡还是旧题干、匹配不上 → 卡片又带上完整题干。
       同一组件两种形态跳变。现在让位只在 titleIsIndependent 时生效（卡里还有独立短标题可读），
       否则题干必须留在卡内——一张能作答的卡自带题面，是比「不重复」更硬的要求。 */
    if (questionAlreadyInLastBubble(question) && titleIsIndependent) {
      return { heading: title, detail: '' };
    }
    if (!title || title === question) return { heading: question, detail: '' };
    if (!titleIsIndependent) return { heading: question, detail: '' };
    return { heading: title, detail: question };
  }
  const checkpointHeading = computed(() => checkpointTitlePair().heading);
  const checkpointDetail = computed(() => checkpointTitlePair().detail);
  /**
   * 小测在场时输入区完全由小测卡接管（2026-12-13 用户走查：底部那条「直接提问」窄带
   * 仍算第二个输入入口，且是解释文案）。判定中/提交中也不恢复常规输入栏，
   * 直到卡片收起（答对/跳过/换回合清空）。
   */
  const checkpointTakesComposer = computed(() => !!checkpoint.value && !completed.value);
  /**
   * 不可作答的检查点（2026-12-04 外部深测 P0-2）：没有题干也没有选项时不再渲染输入框，
   * 给一句「已作废，可跳过」的说明。正常出题已被服务端两道闸门拦住，这里只兜底存量。
   */
  const checkpointUnavailable = computed(() => {
    const cp = checkpoint.value;
    if (!cp) return false;
    const hasOptions = Array.isArray(cp.options) && cp.options.length > 0;
    const hasStem = !!(cp.question || '').trim() || !!checkpointHeading.value || !!checkpointDetail.value;
    return !hasOptions && !hasStem;
  });
  /** 判错讲解复用 AI 气泡的 markdown 管线：模型返回的 `\d{2}` / **加粗** 此前按纯文本插值，
   *  反引号与双星号会原样落在关键结论上（2026-10-08 用户侧走查 #19）。 */
  const checkpointFeedbackHtml = computed(() => formatMessage(checkpointFeedback.value));

  /** 检查点注意力脉冲（结算门禁「去作答」的落点） */
  let checkpointAttentionTimer = 0;
  function pulseCheckpoint() {
    checkpointAttention.value = true;
    window.clearTimeout(checkpointAttentionTimer);
    checkpointAttentionTimer = window.setTimeout(() => { checkpointAttention.value = false; }, 1600);
    checkpointEl.value?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  return {
    /* 视图骨架（消息流 / 滚动 / 板书 / 材料 / 弹层 / 消息渲染）原样透传 */
    ...frame,
    collapseOpeningScene,
    /* 页头 / 错误态 */
    isLocked, friendlyError, liveState, updateStageProgress,
    /* 结算门禁 */
    showSettleGate, dismissSettleGate, jumpToSettleGate, goAnswerFinishGate,
    /* 阶段 */
    PHASE_LABELS, mergeLessonPhase, phaseFromTeachingState, currentSegmentTitle, boardPhaseHint,
    phaseSteps, phaseModeBadge, isDialoguePhase, gapKcCount, gapKcSet,
    /* 契约与完课口径 */
    lessonAnchor, canCompleteLesson, showFinishBlocked, finishMissingItems, exitTicketUnpassed,
    finishBlockedTitle, finishBlockedText, lessonReadyToFinish, showReadyBanner,
    contractCoreKcs, contractCoveredCount, independentProgressLabel, contractParkingLot,
    displayMasteredCount, allKpMastered, introLayout, buildPostQuizReplies,
    masteredCount, weightedProgressPct,
    /* 收束卡 */
    closureVisible, closureFacts, acceptClosure, declineClosure, finishHeading,
    /* 检查点 */
    checkpoint, selectedOptions, answerText, checkpointFeedback, checkpointPassed,
    checkpointPending, checkpointSubmitting, checkpointStreaming, sessionMistakes,
    toggleOption, dismissCheckpoint, submitCheckpoint, skipCheckpoint, disposeCheckpoint,
    checkpointHeading, checkpointDetail, checkpointTakesComposer, checkpointUnavailable,
    checkpointFeedbackHtml, optionLetter, cpOptionMark, pulseCheckpoint, shouldAskSelfAssess,
    registerCheckpointEl,
    /* DOM 注册器 */
    registerComposerEl,
    /* 运行时引用 */
    resumedNotice,
    /* 证据派生真值表（C3）：四标签/证据卡只读数据源 */
    evidenceTruthTable, refreshEvidenceTruthTable,
  };
}

export type LearningPageStage = ReturnType<typeof useLearningPageStage>;
