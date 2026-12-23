/**
 * 目标规划页状态文案：首轮失败、终态锁定、停止等待、输入框 placeholder。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出，文案逐字不变。
 */
import { computed, type Ref } from 'vue';
import type { useGoalLive } from '@/views/learner/useGoalLive';

type GoalPhase = 'preview' | 'generating' | 'done';

export function useGoalStatusCopy(
  live: ReturnType<typeof useGoalLive>,
  isNarrow: Ref<boolean>,
  showProposal: Ref<boolean>,
  phase: Ref<GoalPhase>
) {
  /* 刷新恢复时 GET pending=generating（服务端仍在生成/已开始跑）：这是等待态，不是失败——
     不能显示「首轮对话失败」，也不能禁用输入假装失败。只有 failed 或超时才走失败分支。 */
  const pendingGenerating = computed(() => live.pendingStatus === 'generating');
  /* 首轮 start 失败且尚无任何 AI 回复：底部输入框不能继续「假装能问」，否则用户会再次失败 */
  const startFailed = computed(() => live.failed === 'start' && !live.stopped && !pendingGenerating.value);
  /* 停止等待 ≠ 取消任务：SSE/非流式都只中止本页请求，服务端生成可能仍在继续。
     有会话时「查看最新进展」走快照回读（useGoalLive.retry），无会话（首轮未创建）只能重新开始。 */
  const stoppedWaitText = computed(() =>
    live.hasSession()
      ? '已停止等待：已创建的对话保留，可查看最新进展（后台可能仍在继续生成）。'
      : '已停止等待，本轮未创建会话'
  );
  const stoppedRetryLabel = computed(() => (live.hasSession() ? '查看最新进展' : '重新开始'));
  /* 移动端输入框 placeholder 缩短（长文案换行后被裁，占两行以上无法完整显示） */
  const entryPlaceholder = computed(() => isNarrow.value ? '先说说你想解决什么…' : '先说说你最近想解决什么，或现在卡在哪里…');
  /** 已生成路径 = 对话终局（后端 /reply 只回终局快照，不再产生回合）；输入区锁定。 */
  const terminalLocked = computed(() => (live.stage === 'completed' || live.isCompleted) && !!live.learningPath);
  const chatPlaceholder = computed(() => {
    // 浮层打开期间输入区随遮罩锁定（P21 走查）：占位符改为交代「为什么发不了、出路在哪」。
    // 三个分支各说各的事实：Esc 只在审阅/完成态能关浮层，generating 态只能等或停止；
    // 不写「上方/下面」这类方位指路（文案门禁 R2）
    if (showProposal.value) {
      if (phase.value === 'generating') return '正在生成路径，进度见弹窗';
      if (phase.value === 'done') {
        // 合并取舍：develop 的硬阻断分支 + 本分支「done 但确实没有路径」的兜底。
        // 只取 develop 会把「非硬阻断的异常无路径态」说成「路径已创建」（假成功正是它的反面）。
        if (live.hardBlocked) return '这一目标不会生成路径，可回对话补充说明';
        if (live.reopenableTerminal) return '本次没有生成学习路径，可直接补充目标或继续追问';
        return live.learningPath
          ? '路径已创建，先在弹窗里选择下一步'
          : '本次没有生成学习路径，原因见弹窗';
      }
      return '先处理方案确认弹窗，Esc 可回到对话';
    }
    // 不写「上方」：输入框与重试按钮同屏，点哪儿由位置自明（文案门禁 R2）
    if (live.stage === 'completed' || live.isCompleted) {
      // 2026-12-12 操作流走查：已生成路径的会话在后端是终局——/reply 直接回快照，
      // 用户发出的追问不会落库也没有回复。输入框此前却写着「可继续追问」，
      // 实际发出去石沉大海。这里锁住并指路；无路径的 answer-only 终局仍可重开，保持可输入。
      if (!live.learningPath) return '本次对话已结束，可补充目标继续';
      /* 移动端输入框只有一行高（36px），长句会折行后被裁掉一半——手机上看不到「开始新规划」。
         窄屏只说最短的下一步；完整说法留给宽屏。 */
      return isNarrow.value
        ? '路径已创建；去「学习路径」继续'
        : '路径已创建，本会话已结束；去「学习路径」继续，或点「开始规划」';
    }
    if (startFailed.value) return '首轮对话失败，请先重试';
    if (live.stopped) {
      return live.hasSession()
        ? '已停止等待，可查看最新进展或开始规划'
        : '已停止等待，可重新开始或开始规划';
    }
    if (pendingGenerating.value) return '回复仍在生成中，自动同步中…';
    // 方案已成形（2026-11-18）：输入框的职责从「回答澄清问题」变成「说调整 or 去确认」，
    // 占位符必须跟着阶段走，否则用户还在按「回答问题」理解这个框，不知道可以直接确认。
    if (live.stage === 'proposing' && live.proposal) {
      return isNarrow.value
        ? '想调整哪块直接说。'
        : '想调整方向可直接输入。';
    }
    return isNarrow.value ? '回答问题，或补充基础、时间…' : '回答导师的问题，或补充你的基础、时间和限制…';
  });

  return { startFailed, pendingGenerating, stoppedWaitText, stoppedRetryLabel, entryPlaceholder, terminalLocked, chatPlaceholder };
}
