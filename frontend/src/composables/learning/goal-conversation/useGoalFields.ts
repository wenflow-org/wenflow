/**
 * 目标规划页学情画像分组：已确认 / 系统默认待校准 / 还没聊到。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出，分组口径不变。
 */
import { computed } from 'vue';
import type { useGoalLive } from '@/views/learner/useGoalLive';

export function useGoalFields(live: ReturnType<typeof useGoalLive>) {
  /* 学情画像按状态分组（2026-11-17）：已确认 / 系统默认待校准 / 还没聊到，三态不再混算 */
  const doneFields = computed(() => live.fields.filter((f) => f.status === 'done'));
  const defaultFields = computed(() => live.fields.filter((f) => f.status === 'default'));
  const todoFields = computed(() => live.fields.filter((f) => f.status === 'todo'));
  /* 终态下这些字段不会再补进已生成的路径，继续叫「待补充」会让用户以为还要回来填。
     方案已成/已可生成时它们也不是阻塞项，改叫「可选补充」，与「可生成路径」不打架。 */
  const todoHeadLabel = computed(() => {
    if (live.stage === 'completed' || live.isCompleted) return '当时未收集'
    if (live.stageIndex >= 2) return '可选补充'
    return '待补充'
  });

  return { doneFields, defaultFields, todoFields, todoHeadLabel };
}
