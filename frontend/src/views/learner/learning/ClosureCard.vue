<template>
  <div class="closure" role="region" aria-label="本节收束确认">
    <div class="closure__head">
      <span class="closure__badge">收束确认</span>
      <strong>{{ proposal.title }}</strong>
    </div>
    <ul class="closure__facts">
      <li v-for="(line, i) in facts" :key="i">{{ line }}</li>
    </ul>
    <div class="closure__actions">
      <button type="button" class="btn-primary" :disabled="finalizing" @click="$emit('accept')">
        {{ proposal.acceptLabel }}
      </button>
      <button type="button" class="btn-ghost" :disabled="finalizing" @click="$emit('decline')">
        {{ proposal.declineLabel }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 从 V2LearningPage.vue 拆出，职责边界：
 * 只负责结构化收束卡的展示；是否展示、接受/拒绝后的结算与继续逻辑仍由主 SFC 决定。
 */
defineProps<{
  proposal: { title: string; acceptLabel: string; declineLabel: string };
  facts: string[];
  finalizing: boolean;
}>();
defineEmits<{
  (e: 'accept'): void;
  (e: 'decline'): void;
}>();
</script>

<style scoped>
/* 收束确认卡（2026-12-10）：与小测卡同槽位、同边距；语气是「提议」不是「判定」，
   用品牌蓝细边 + 中性底，让两颗动作（结算/继续）等权，不替学员做决定。 */
.closure {
  /* 2027-01-02：底部留 8px，与输入区顶线分开（同 .ready / .gate） */
  margin: 8px 14px 8px;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--blue) 26%, transparent);
  background: var(--surface);
  border-radius: var(--wf-radius-overlay);
  display: grid;
  gap: 8px;
}
.closure__head { display: grid; gap: 4px; }
.closure__head strong { font-size: calc(13.5px * var(--mk-fs-scale)); line-height: 1.5; }
.closure__badge {
  justify-self: start;
  font-size: calc(11.5px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  border-radius: 999px;
  padding: 2px 8px;
}
.closure__facts {
  margin: 0;
  padding-left: 16px;
  display: grid;
  gap: 3px;
  font-size: calc(12.5px * var(--mk-fs-scale));
  color: var(--muted);
}
.closure__actions { display: flex; gap: 8px; align-items: center; }
</style>
