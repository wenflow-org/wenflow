<script setup lang="ts">
/**
 * 路径调整弹窗内的「课堂补充发现」区块（A10 学习者决定）。
 * - 只接收 usePathAdjust 提供的采纳 store；pending 可勾选（随本次调整提交 learner-accept），
 *   accepted 只读展示「已纳入待采用」；无候选 / 拉取失败不渲染。
 * - rebuild-all 由弹窗侧不渲染本组件（不展示、不承诺）。
 */
import { computed } from 'vue';
import type { EmergentAdoptionStore } from './useEmergentCandidateAdoption';
import EmergentAdoptionList from './EmergentAdoptionList.vue';

const props = defineProps<{ store: EmergentAdoptionStore }>();
const items = computed(() => props.store.items.value);
const selectedIds = computed(() => props.store.selectedIds.value);
const accepting = computed(() => props.store.accepting.value);
</script>

<template>
  <section v-if="items.length" class="pea" aria-label="课堂补充发现">
    <header class="pea__head">
      <h4 class="pea__title">课堂补充发现</h4>
      <span class="pea__count">{{ items.length }} 条</span>
    </header>
    <p class="pea__desc">
      课堂里出现、还没纳入本课的新理解或问题。勾选后会随这次调整一起纳入；已纳入的会在下次调整学习路径时生效。
    </p>
    <EmergentAdoptionList
      :items="items"
      :selected-ids="selectedIds"
      :disabled="accepting"
      id-prefix="adjust-emergent"
      @toggle="store.toggle"
    />
    <p v-if="selectedIds.length" class="pea__hint" role="status">
      提交调整前会先纳入已勾选的 {{ selectedIds.length }} 条；纳入失败仍会继续原调整。
    </p>
  </section>
</template>

<style scoped>
.pea {
  display: grid;
  gap: var(--wf-space-2);
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 1px dashed color-mix(in srgb, var(--blue) 30%, var(--line));
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--blue) 4%, var(--surface));
  min-width: 0;
}
.pea__head { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2); flex-wrap: wrap; }
.pea__title { margin: 0; color: var(--ink); font-size: calc(13.5px * var(--mk-fs-scale)); font-weight: 700; line-height: 1.45; }
.pea__count { color: var(--muted); font-size: calc(12px * var(--mk-fs-scale)); white-space: nowrap; }
.pea__desc { margin: 0; color: var(--muted); font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.6; overflow-wrap: anywhere; }
.pea__hint { margin: 0; color: var(--blue-deep); font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.55; }
</style>
