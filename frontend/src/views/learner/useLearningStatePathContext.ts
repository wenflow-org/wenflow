/**
 * 学习状态页的路径上下文（2026-12-20 P1 C 端一致性）。
 * - 当前课节：与学习台同源（/learning/paths → 拍平 tasks → pickCurrentTask）。
 *   guidance.summary.path 来自学习者快照，快照刷新未带 taskId 时没有 taskTitle，只剩阶段名，
 *   标题就会退化成阶段名，与学习台「今日行动」显示的课节名对不上。
 * - 调整策略门控：同一份 paths 顺带填 pathPolicies，不额外加请求；失败静默 fail-open。
 * - 趋势空态口径：状态曲线没有 lsb ≠ 没学过；已有学习记录时不再说「完成第一次学习后」。
 */
import { computed, ref } from 'vue';
import request from '@/utils/api';
import { pickCurrentTask } from '@/composables/useCurrentTask';
import { unwrapArray } from './unwrap';
import type { PathAdjustmentPolicyLike } from '@/utils/replanSignal';

interface LooseTask { id?: string; title?: string; displayLabel?: string; status?: string }
interface LooseWeek { subtasks?: LooseTask[]; tasks?: LooseTask[] }
interface LoosePath {
  id?: string;
  status?: string;
  adjustmentPolicy?: PathAdjustmentPolicyLike | null;
  milestones?: LooseWeek[];
  weeks?: LooseWeek[];
}

export function trendEmptyCopyFor(hasLearningRecord: boolean): string {
  return hasLearningRecord
    ? '已有学习记录；状态曲线需要积累连续读数，读数够了会自动出现在这里。'
    : '先规划第一个目标，完成第一次学习后，这里会记录状态曲线。';
}

export function useLearningStatePathContext(getGuidedPathId: () => string) {
  const paths = ref<LoosePath[]>([]);
  const pathPolicies = ref<Record<string, PathAdjustmentPolicyLike | null>>({});
  let pending: Promise<void> | null = null;

  function loadPathsContext(): Promise<void> {
    if (pending) return pending;
    pending = (async () => {
      try {
        const list = unwrapArray<LoosePath>(await request.get('/learning/paths'));
        paths.value = list;
        const map: Record<string, PathAdjustmentPolicyLike | null> = {};
        for (const p of list) map[String(p.id)] = p.adjustmentPolicy ?? null;
        pathPolicies.value = map;
      } catch { /* fail-open：策略不门控、课节名回退 guidance */ }
    })();
    return pending;
  }

  /** 与学习台 useCurrentTask/pickCurrentTask 同一算法：先认 guidance 指定路径，再 active/首条；
   *  拍平阶段任务后取第一个 in_progress，否则第一个 todo；拿不到返回 null 交调用方回退。 */
  const currentLesson = computed<{ id: string; title: string } | null>(() => {
    const list = paths.value;
    if (!list.length) return null;
    const guidedId = String(getGuidedPathId() || '');
    const path = (guidedId ? list.find((p) => String(p.id) === guidedId) : undefined)
      ?? list.find((p) => p.status === 'active')
      ?? list[0];
    const weeks: LooseWeek[] = Array.isArray(path?.milestones)
      ? path.milestones
      : (Array.isArray(path?.weeks) ? path.weeks : []);
    const tasks: LooseTask[] = weeks.flatMap((w) =>
      Array.isArray(w?.subtasks) ? w.subtasks : (Array.isArray(w?.tasks) ? w.tasks : [])
    );
    const task = pickCurrentTask(tasks);
    const title = String(task?.title || task?.displayLabel || '').trim();
    return task?.id && title ? { id: String(task.id), title } : null;
  });

  return { pathPolicies, loadPathsContext, currentLesson };
}
