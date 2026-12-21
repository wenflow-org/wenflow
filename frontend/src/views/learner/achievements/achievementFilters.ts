/**
 * 成就页筛选态（2026-12-22 R13，从 V2Achievements.vue 抽出以守住 filesize 基线）：
 * ① 状态 / 类型与 URL 双向同步（?status=unlocked&type=efficiency）：深链、刷新、后退都可还原；
 * ② 空态文案按当前筛选动态解释「为什么空」，不再一律说「这个分类下还没有成就」。
 */
import { computed, ref, watch, type Ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { AchievementView } from './achievementPresentation';

export type AchievementStatusFilter = 'all' | 'unlocked' | 'locked';
const STATUS_KEYS: readonly AchievementStatusFilter[] = ['all', 'unlocked', 'locked'];

function firstQuery(v: unknown): string {
  if (typeof v === 'string') return v;
  return Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '';
}
function readStatus(v: unknown): AchievementStatusFilter {
  const s = firstQuery(v);
  return (STATUS_KEYS as readonly string[]).includes(s) ? (s as AchievementStatusFilter) : 'all';
}

/** 空态文案：状态与类型各自表达，叠加时两者都说清；一条成就都没有时统一说「还没有成就」。 */
export function achievementEmptyText(
  items: readonly AchievementView[],
  status: AchievementStatusFilter,
  type: string
): string {
  if (!items.length) return '还没有成就';
  const hasType = !!type;
  if (status === 'unlocked') return hasType ? '这个类型下还没有已解锁的成就' : '还没有已解锁的成就';
  if (status === 'locked') return hasType ? '这个类型下的成就都已解锁' : '全部成就都已解锁';
  return hasType ? '这个类型下还没有成就' : '还没有成就';
}

/** 筛选 ↔ URL：点 chip 只 replace 当前历史项（不额外制造历史）；返回/前进按 query 还原，保留无关 query。 */
export function useAchievementFilters(items: Ref<AchievementView[]>) {
  const route = useRoute();
  const router = useRouter();
  const statusFilter = ref<AchievementStatusFilter>(readStatus(route.query.status));
  const typeFilter = ref(firstQuery(route.query.type));
  const hasActiveFilter = computed(() => statusFilter.value !== 'all' || typeFilter.value !== '');
  function clearFilters() {
    statusFilter.value = 'all';
    typeFilter.value = '';
  }
  watch([statusFilter, typeFilter], () => {
    const query = { ...route.query };
    if (statusFilter.value === 'all') delete query.status;
    else query.status = statusFilter.value;
    if (typeFilter.value) query.type = typeFilter.value;
    else delete query.type;
    void router.replace({ query }).catch(() => {});
  });
  watch(
    () => [route.query.status, route.query.type] as const,
    ([s, t]) => {
      const nextStatus = readStatus(s);
      const nextType = firstQuery(t);
      if (statusFilter.value !== nextStatus) statusFilter.value = nextStatus;
      if (typeFilter.value !== nextType) typeFilter.value = nextType;
    }
  );
  const emptyText = computed(() => achievementEmptyText(items.value, statusFilter.value, typeFilter.value));
  return { statusFilter, typeFilter, hasActiveFilter, clearFilters, emptyText };
}
