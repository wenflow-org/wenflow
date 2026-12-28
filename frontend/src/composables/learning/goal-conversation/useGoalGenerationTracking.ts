/**
 * 目标规划页路径生成跟踪：确认后按 generation-status 轮询、跨刷新恢复、完成弹层副文。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出，轮询节奏与终态判据不变。
 */
import { computed, getCurrentInstance, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import type { Router } from 'vue-router';
import { learningAPI, type GenerationLifecycleDTO } from '@/api/learning';
import { clearGoalGenTracking, getGoalConversationCid, getGoalGenTracking, setGoalGenTracking } from '@/utils/sessionCleanup';
import { isGenerationSettled } from '@/views/learner/learningPathProgress';
import type { useGoalLive } from '@/views/learner/useGoalLive';
import type { RecentGoalEntry } from '@/utils/recentGoals';

type GoalPhase = 'preview' | 'generating' | 'done';

/**
 * 完成弹层副文（GOAL-04，2026-12-19）：phase=ready 只表示本轮设计已收敛，不等于整条路径
 * 的课时都已就绪。渐进式路径在 designedStages < totalPathStages 时只设计了前 N 个阶段，
 * 其余阶段按设计要等学完上一阶段后再生成；此时还说「生成完成。」会被读成整条路径都齐了。
 * 数字只取 generation-status 的 design 字段，缺数字时回退旧句（不凭空猜阶段数）。
 */
export function buildDoneGenNote(lc: GenerationLifecycleDTO | null | undefined): string {
  if (!lc) return '路径已创建，正在确认生成进度…';
  if (lc.status === 'failed' || lc.status === 'stale') return '生成没有完成，可在学习路径里重试。';
  if (lc.phase === 'ready') {
    const design = lc.design;
    const designed = design?.designedStages ?? 0;
    const total = design?.totalPathStages ?? 0;
    if (design?.progressive && designed > 0 && total > designed) {
      return `已就绪 ${designed}/${total} 个阶段；其余阶段会在学完上一阶段后自动生成。`;
    }
    return '生成完成。';
  }
  return '正在后台生成阶段与课程，可先进入查看进度';
}

export function useGoalGenerationTracking(
  live: ReturnType<typeof useGoalLive>,
  recentGoalsUserId: Ref<string | null>,
  phase: Ref<GoalPhase>,
  router: Router,
  /** 本页这次真的确认过（打开旧会话时为 false）：自动进路径只对「本次生成」生效 */
  autoOpenDone: Ref<boolean>,
) {
  /* ---------- 真实生成进度跟踪（走查 2026-11-02 P22） ----------
     确认约 1.5s 后端就落路径记录、会话 isCompleted，但阶段/课时生成还在后端跑（实测约 7 分钟）。
     会话 phase 只能证明「任务受理」，不能证明「生成完成」——pill 与完成弹层注一律以
     generation-status（复用 /learning-paths 的接口与 5s 节奏）为准。 */
  const genTrack = ref<{ pathId: string; lc: GenerationLifecycleDTO | null } | null>(null);
  /** 发起这次生成的会话 id（2026-11-06 走查 图4）：入口页据此把状态挂回「最近会话」那一行。
      会话内在场时取 live.conversationId；跨刷新恢复时取持久键里存下的 cid。 */
  const genConversationId = ref('');
  let genPollTimer = 0;
  let genPollFails = 0;
  /** 轮询间隔与列表页 schedulePolling 同节奏 */
  const GEN_POLL_MS = 5000;
  function stopGenPolling() {
    if (genPollTimer) { window.clearTimeout(genPollTimer); genPollTimer = 0; }
  }
  function scheduleGenPolling() {
    stopGenPolling();
    if (!genTrack.value) return;
    genPollTimer = window.setTimeout(() => { void pollGenStatus(); }, GEN_POLL_MS);
  }
  async function pollGenStatus() {
    const track = genTrack.value;
    if (!track) return;
    try {
      const lc = await learningAPI.getPathGenerationStatus(track.pathId);
      // 跟踪目标已被替换（重新确认出了新路径）：过期响应丢弃
      if (genTrack.value?.pathId !== track.pathId) return;
      genPollFails = 0;
      genTrack.value = { pathId: track.pathId, lc };
      if (isGenerationSettled(lc)) {
        // 终态已确认：清持久键（下次挂载不再回查），pill 保留终态直至离页
        clearGoalGenTracking(recentGoalsUserId.value);
        stopGenPolling();
        return;
      }
      scheduleGenPolling();
    } catch {
      if (genTrack.value?.pathId !== track.pathId) return;
      // 单次失败静默续轮询；连续多次失败停表（状态接口不可用时不空转，与列表页断路口径一致）
      genPollFails += 1;
      if (genPollFails < 6) scheduleGenPolling();
    }
  }
  /** 会话内拿到 pathId（确认信封 / 恢复信封）即开始跟踪并持久化（跨刷新恢复用） */
  function trackPathGeneration(pathId: string) {
    const cid = live.conversationId || getGoalConversationCid() || '';
    if (cid) genConversationId.value = cid;
    if (genTrack.value?.pathId === pathId) return;
    // 新的一条路径开始跟踪：上一次「留在本页」的取消不该管到这一条
    autoEnterCancelled = false;
    autoEnterPathId = '';
    stopGenPolling();
    genPollFails = 0;
    genTrack.value = { pathId, lc: null };
    setGoalGenTracking(recentGoalsUserId.value, pathId, cid);
    // 立即问一次状态，别让「确认生成进度」的空窗撑到第一个 5s 节拍
    void pollGenStatus();
  }
  /** 挂载/切号恢复（P22 缺陷2）：本地记着 pathId 且其仍在生成 → 重显 pill 并续轮询。
      终态则清键；状态接口暂不可得则本次不显示（下次挂载再试），不凭空造进行态。 */
  let genRestoreSeq = 0;
  async function restoreGenTracking() {
    const seq = ++genRestoreSeq;
    const saved = getGoalGenTracking(recentGoalsUserId.value);
    if (!saved?.pathId || genTrack.value?.pathId === saved.pathId) return;
    try {
      const lc = await learningAPI.getPathGenerationStatus(saved.pathId);
      if (seq !== genRestoreSeq || genTrack.value?.pathId === saved.pathId) return;
      if (isGenerationSettled(lc)) {
        clearGoalGenTracking(recentGoalsUserId.value);
        return;
      }
      genPollFails = 0;
      genTrack.value = { pathId: saved.pathId, lc };
      // 恢复会话归属：优先持久键里记的 cid，老数据没有该字段时回落到本地 cid
      genConversationId.value = saved.conversationId || getGoalConversationCid() || '';
      scheduleGenPolling();
    } catch {
      /* 状态不可得：不显示、不轮询，等下次挂载 */
    }
  }
  watch(
    () => live.learningPath?.id,
    (pathId) => {
      if (pathId) trackPathGeneration(pathId);
    },
    { immediate: true }
  );

  /** 该「最近会话」是否就是当前正在生成路径的那条（2026-11-06 走查 图4）。
      只在真进行态（tone=run）挂状态字：终态/失败态在列表行里没有动作可给，
      挂在行上会让「点进去能干嘛」说不清——那两种态由路径列表承接。 */
  function isGeneratingRecent(r: RecentGoalEntry): boolean {
    const cid = genConversationId.value || getGoalConversationCid() || '';
    if (!cid || r.id !== cid) return false;
    if (phase.value === 'generating') return true;
    const lc = genTrack.value?.lc;
    // 跟踪已建立但 status 尚未应答的短暂窗口也算生成中（不提前给平静终态）。
    return !!genTrack.value && (!lc || !isGenerationSettled(lc));
  }

  /** 完成弹层的副文（P22 缺陷3）：跟随真实状态——生成完成后不再说「还在生成中」。
      跟踪未建立（旧信封无 learningPath 等）回退原句，不做无凭据的宣称。
      分诊硬阻断终局不走本句：阻断卡有自己的说明（见模板 hardBlocked 分支）。 */
  const doneGenNote = computed(() => {
    if (live.hardBlocked || live.reopenableTerminal) return '';
    /* 2026-11-24 走查：恢复旧会话时 genTrack 刚建立、状态尚未应答，原句直接断言「还在生成中」，
       对早已生成完的路径是假状态。未拿到状态只报「正在确认」，等轮询落地再说事实。 */
    return buildDoneGenNote(genTrack.value?.lc);
  });

  /* ---------- 生成就绪后自动进入路径（2026-12-23 用户走查） ----------
     「路径已创建」面板一直在，学员得自己找到「查看我的路径」才会离开——真课实测里
     生成用了 4 分钟，人早就切走了，回来只看到一张静态卡。现在：确认后生成一旦落定
     （ready / failed / stale）且用户仍在目标页、面板没被手动关掉，就给 4 秒倒计时自动
     进路径页；用户点「留在本页」立即取消。只在「本次确认触发的生成」上做一次，
     打开旧会话不自动跳。 */
  const AUTO_ENTER_SECONDS = 4;
  const autoEnterCountdown = ref(0);
  let autoEnterTimer = 0;
  let autoEnterPathId = '';
  let autoEnterCancelled = false;
  function cancelAutoEnter() {
    autoEnterCancelled = true;
    autoEnterCountdown.value = 0;
    if (autoEnterTimer) { window.clearInterval(autoEnterTimer); autoEnterTimer = 0; }
  }
  function startAutoEnter(pathId: string) {
    if (!pathId || autoEnterCancelled) return;
    if (autoEnterPathId === pathId && autoEnterTimer) return;
    autoEnterPathId = pathId;
    autoEnterCountdown.value = AUTO_ENTER_SECONDS;
    if (autoEnterTimer) window.clearInterval(autoEnterTimer);
    autoEnterTimer = window.setInterval(() => {
      if (autoEnterCancelled) { cancelAutoEnter(); return; }
      autoEnterCountdown.value -= 1;
      if (autoEnterCountdown.value > 0) return;
      cancelAutoEnter();
      if (live.conversationId) {
        void router.push(`/learning-path/${pathId}?from=goal&conversationId=${encodeURIComponent(live.conversationId)}`);
      } else {
        void router.push(`/learning-path/${pathId}`);
      }
    }, 1000);
  }
  watch(
    () => [phase.value, genTrack.value?.pathId, genTrack.value?.lc?.status, genTrack.value?.lc?.phase] as const,
    () => {
      if (phase.value !== 'done') return;
      // 打开旧会话时 autoOpenDone=false：不替用户跳走
      if (!autoOpenDone.value) return;
      const track = genTrack.value;
      if (!track?.pathId) return;
      // 失败/陈旧不自动跳（路径页此时没有内容可看，留在原页由用户决定重试）
      if (!track.lc || (track.lc.status !== 'ready' && track.lc.status !== 'failed' && track.lc.status !== 'stale')) return;
      if (track.lc.status !== 'ready') return;
      startAutoEnter(track.pathId);
    },
    { immediate: true }
  );
  // 单测会在组件外直接调用本 composable：只有真在 setup 里才注册卸载清理
  if (getCurrentInstance()) onBeforeUnmount(cancelAutoEnter);

  return {
    genTrack,
    genConversationId,
    stopGenPolling,
    restoreGenTracking,
    isGeneratingRecent,
    doneGenNote,
    autoEnterCountdown,
    cancelAutoEnter
  };
}
