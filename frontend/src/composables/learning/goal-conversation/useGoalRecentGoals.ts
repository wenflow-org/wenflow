/**
 * 目标规划页最近会话：本地留存、回访入口、切号清理。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出，存储键与展示口径不变。
 */
import { ref, watch, type Ref } from 'vue';
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router';
import {
  forgetRecentGoalForUser,
  loadRecentGoalsForUser,
  rememberRecentGoalForUser,
  withoutResumedEntry,
  type RecentGoalEntry
} from '@/utils/recentGoals';
import { dropLegacyRecentGoalsStorage, getGoalConversationCid } from '@/utils/sessionCleanup';
import { toast } from '@/utils/toast';
import type { useGoalLive } from '@/views/learner/useGoalLive';
import type { useGoalGenerationTracking } from './useGoalGenerationTracking';

export function useGoalRecentGoals(
  live: ReturnType<typeof useGoalLive>,
  route: RouteLocationNormalizedLoaded,
  router: Router,
  recentGoalsUserId: Ref<string | null>,
  generation: Pick<ReturnType<typeof useGoalGenerationTracking>, 'genTrack' | 'stopGenPolling' | 'restoreGenTracking'>,
  resetToEntry: () => void,
  markOpeningOldSession: () => void = () => {}
) {
  /* 最近会话：本地留存当前账号最近 5 次会话的 id 与首句摘要；旧共享键不迁移。 */
  const recentGoals = ref<RecentGoalEntry[]>([]);
  let recentGoalsLoadGeneration = 0;
  function rememberGoal(id: string) {
    const ownerId = recentGoalsUserId.value;
    if (!id || !ownerId) return;
    const first = live.messages.find((m) => m.role === 'user' && m.content)?.content?.replace(/\s+/g, ' ').trim() || '';
    const preview = (first || '未命名规划').slice(0, 40);
    recentGoals.value = rememberRecentGoalForUser(ownerId, { id, preview, at: Date.now() });
  }
  function forgetRecentGoal(userId: string, id: string) {
    const next = forgetRecentGoalForUser(userId, id);
    if (recentGoalsUserId.value === userId) recentGoals.value = next;
  }
  /** 行尾手动移除（2026-11-17）：只删本地回访入口，不动云端会话；下次进来不再出现。 */
  function removeRecentGoal(entry: RecentGoalEntry) {
    const ownerId = recentGoalsUserId.value;
    if (!ownerId || !entry?.id) return;
    forgetRecentGoal(ownerId, entry.id);
  }
  /** 最近列表剔除恢复卡指向的那条（同一条会话不出现两个入口）。与 live.hasSession() 一样
      在渲染时现取本地会话 id：它随会话开始/重置变化，不挂在响应式源上，函数调用才是最新值。 */
  function visibleRecentGoals(): RecentGoalEntry[] {
    return withoutResumedEntry(recentGoals.value, getGoalConversationCid());
  }

  function resumeTitle(): string {
    if (live.failed === 'resume') return '上次恢复失败，点击重试';
    const cid = getGoalConversationCid();
    const match = cid ? recentGoals.value.find((r) => r.id === cid) : undefined;
    return match?.preview || '继续上次未完成的规划';
  }

  watch(recentGoalsUserId, (nextId, previousId) => {
    recentGoalsLoadGeneration += 1;
    dropLegacyRecentGoalsStorage();
    recentGoals.value = loadRecentGoalsForUser(nextId);
    if (previousId && previousId !== nextId) {
      if (live.started) resetToEntry();
      if (typeof route.params.conversationId === 'string') {
        void router.replace({ name: 'V2GoalConversation' });
      }
      // 切号：上一账号的生成跟踪作废，改读新账号的持久键（键按 userId 作用域）
      generation.stopGenPolling();
      generation.genTrack.value = null;
      void generation.restoreGenTracking();
    }
  }, { immediate: true });

  async function openRecentGoal(id: string) {
    const ownerId = recentGoalsUserId.value;
    if (!ownerId) return;
    const generationAtStart = recentGoalsLoadGeneration;
    // 打开旧会话不是本次新生成：不得重弹「路径已创建」或触发自动进入
    markOpeningOldSession();
    const ok = await live.resumeById(id);
    if (recentGoalsUserId.value !== ownerId || generationAtStart !== recentGoalsLoadGeneration) return;
    if (!ok) {
      if (live.resumeErrorStatus === 404) {
        forgetRecentGoal(ownerId, id);
        toast.info('这条会话已不可用，已从最近会话中移除');
      }
      return;
    }
    await router.push({ name: 'V2GoalConversation', params: { conversationId: id } });
  }

  function recentTime(at: number): string {
    const d = new Date(at);
    const now = new Date();
    const dayDiff = Math.floor((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
      - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000);
    if (dayDiff <= 0) return '今天';
    if (dayDiff === 1) return '昨天';
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }

  return {
    recentGoals,
    rememberGoal,
    removeRecentGoal,
    visibleRecentGoals,
    resumeTitle,
    openRecentGoal,
    recentTime
  };
}
