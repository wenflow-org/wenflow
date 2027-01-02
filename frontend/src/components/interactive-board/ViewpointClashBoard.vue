<template>
  <div class="wfi-clash" data-wf-clash>
    <p v-if="board.question" class="wfi-clash__q">{{ board.question }}</p>
    <div class="wfi-clash__grid">
      <section
        v-for="side in board.sides"
        :key="side.id"
        class="wfi-clash__side"
        :class="{ 'is-picked': pickedSideId === side.id }"
        :data-wf-side="side.id"
      >
        <div class="wfi-clash__head">
          <strong class="wfi-clash__label">{{ side.label }}</strong>
          <span v-if="pickedSideId === side.id" class="wfi-clash__badge">
            {{ pickedAction === 'support' ? '支持' : '挑漏洞' }}
          </span>
        </div>
        <p class="wfi-clash__stance">{{ side.stance }}</p>
        <ul class="wfi-clash__reasons">
          <li v-for="(reason, idx) in side.reasons" :key="idx">{{ reason }}</li>
        </ul>
        <div class="wfi-clash__actions">
          <button
            type="button"
            class="wfi-clash__btn"
            :class="{ 'is-active': pickedSideId === side.id && pickedAction === 'support' }"
            @click="pick(side.id, side.label, 'support')"
          >支持此方</button>
          <button
            type="button"
            class="wfi-clash__btn wfi-clash__btn--critique"
            :class="{ 'is-active': pickedSideId === side.id && pickedAction === 'critique' }"
            @click="pick(side.id, side.label, 'critique')"
          >挑出漏洞</button>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import type { InteractiveViewpointSide } from '@/utils/interactiveBoardMath';

const props = defineProps<{
  board: {
    schema: 'interactive-board/v1';
    kind: 'viewpoint-clash';
    title: string;
    question?: string;
    sides: InteractiveViewpointSide[];
  };
}>();

const emit = defineEmits<{
  (e: 'interact', summary: string): void;
}>();

const pickedSideId = ref('');
const pickedAction = ref<'support' | 'critique' | ''>('');

watch(
  () => props.board,
  () => {
    pickedSideId.value = '';
    pickedAction.value = '';
  },
);

function pick(sideId: string, label: string, action: 'support' | 'critique') {
  pickedSideId.value = sideId;
  pickedAction.value = action;
  const verb = action === 'support' ? '支持' : '挑漏洞';
  emit('interact', `${verb}「${label}」`);
}
</script>

<style scoped>
.wfi-clash {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.wfi-clash__q {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--wf-accent);
  line-height: 1.45;
}
.wfi-clash__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
@media (max-width: 640px) {
  .wfi-clash__grid {
    grid-template-columns: 1fr;
  }
}
.wfi-clash__side {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--wf-surface);
  border: 1px solid var(--wf-border);
  transition: border-color 0.15s ease, background 0.15s ease;
}
.wfi-clash__side.is-picked {
  border-color: var(--wf-accent);
  background: var(--wf-accent-soft);
}
.wfi-clash__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.wfi-clash__label {
  font-size: 12.5px;
  color: var(--wf-ink);
}
.wfi-clash__badge {
  font-size: 11px;
  font-weight: 600;
  color: var(--wf-accent);
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--wf-accent);
}
.wfi-clash__stance {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--wf-ink);
}
.wfi-clash__reasons {
  margin: 0;
  padding-left: 16px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--wf-muted);
}
.wfi-clash__actions {
  margin-top: auto;
  padding-top: 4px;
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.wfi-clash__btn {
  padding: 3px 9px;
  font-size: 11.5px;
  border-radius: 999px;
  border: 1px solid var(--wf-border);
  background: var(--wf-surface-2);
  color: var(--wf-ink);
  cursor: pointer;
}
.wfi-clash__btn.is-active {
  border-color: var(--wf-accent);
  background: var(--wf-accent);
  color: var(--wf-bg);
}
.wfi-clash__btn--critique.is-active {
  border-color: var(--wf-warm);
  background: var(--wf-warm);
  color: var(--wf-bg);
}
</style>
