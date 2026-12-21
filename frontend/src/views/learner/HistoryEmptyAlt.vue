<template>
  <p v-if="pathState === 'none'" class="history__empty-alt">
    想先看看知识图谱？<router-link to="/knowledge-map" class="history__empty-goal">去知识图谱 ›</router-link>
  </p>
  <p v-else-if="pathState === 'has'" class="history__empty-alt">
    已有学习路径，从路径开始第一节课吧。<router-link to="/learning-paths" class="history__empty-goal">查看学习路径 ›</router-link>
  </p>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import request from '@/utils/api';
import { unwrap } from './unwrap';

/* 学习历史空态的次级出口：主 CTA 已直达目标规划 /goal-conversation（R13），
   这里只给互补出口（无路径 → 知识图谱；有路径 → 查看学习路径），不再重复同一目的地。
   不能对已有路径/目标的人说「还没有目标？」（2026-12-19）；单独查询轻量
   paths/overview 判存在；未知/失败时两边都不说，避免误判。 */
const pathState = ref<'unknown' | 'has' | 'none'>('unknown');

async function loadPathPresence() {
  try {
    const data = unwrap<unknown>(await request.get('/learning/paths/overview'));
    const list = Array.isArray(data)
      ? data
      : (data && typeof data === 'object' ? ((data as { items?: unknown }).items ?? (data as { paths?: unknown }).paths ?? null) : null);
    if (Array.isArray(list)) pathState.value = list.length > 0 ? 'has' : 'none';
  } catch {
    pathState.value = 'unknown';
  }
}

onMounted(() => { void loadPathPresence(); });
</script>

<style scoped>
/* 与学习历史页原空态次级出口同款（根 p 仍由父页 .history__empty-wrap 居中）。 */
.history__empty-alt {
  margin: -10px 0 0;
  font-size: calc(13px * var(--mk-fs-scale));
  color: var(--faint);
}

.history__empty-goal {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 4px;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  text-decoration: none;
}
.history__empty-goal:hover { text-decoration: underline; }
</style>
