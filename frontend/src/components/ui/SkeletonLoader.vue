<template>
  <div class="skeleton-loader" :class="{ 'skeleton-loader--cards': variant === 'cards' }">
    <!-- Card variant: renders card-shaped placeholders -->
    <template v-if="variant === 'cards'">
      <div v-for="i in count" :key="i" class="skel-card">
        <div class="skel-card__header">
          <div class="skel skel--circle"></div>
          <div class="skel skel--badge"></div>
        </div>
        <div class="skel skel--title"></div>
        <div class="skel skel--text"></div>
        <div class="skel skel--text skel--text-short"></div>
      </div>
    </template>

    <!-- List variant: renders list-item-shaped placeholders -->
    <template v-else-if="variant === 'list'">
      <div v-for="i in count" :key="i" class="skel-list-item">
        <div class="skel skel--circle-sm"></div>
        <div class="skel-list-item__text">
          <div class="skel skel--text"></div>
          <div class="skel skel--text skel--text-short"></div>
        </div>
      </div>
    </template>

    <!-- Dashboard variant: renders dashboard-shaped placeholders -->
    <template v-else-if="variant === 'dashboard'">
      <div class="skel-dash">
        <div class="skel-dash-header">
          <div class="skel skel--title skel--text-wide"></div>
          <div class="skel skel--pill"></div>
        </div>
        <div class="skel-dash-grid">
          <div class="skel skel--card-hero"></div>
          <div class="skel skel--card-side"></div>
        </div>
        <div class="skel-dash-grid skel-dash-grid--2">
          <div class="skel skel--card-sm"></div>
          <div class="skel skel--card-sm"></div>
        </div>
      </div>
    </template>

    <!-- Default: simple lines -->
    <template v-else>
      <div v-for="i in count" :key="i" class="skel-row">
        <div class="skel" :style="{ width: widths[i % widths.length] }"></div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
withDefaults(defineProps<{
  variant?: 'lines' | 'cards' | 'list' | 'dashboard'
  count?: number
}>(), {
  variant: 'lines',
  count: 3
})

const widths = ['100%', '85%', '70%', '90%', '60%']
</script>

<style scoped>
/* ---- 容器 ---- */
.skeleton-loader {
  display: grid;
  gap: var(--wf-space-3);
  /* 始终占满父级内容列：父容器是 grid 且 justify-items:center 时，默认 stretch 会被收缩成
     内容宽（居中窄条），显式 width:100% 让首帧骨架就与最终内容同宽。 */
  width: 100%;
  min-width: 0;
}

/* ---- 基础 shimmer（原型 .wf-skel__bar：100deg / 1.4s linear / 220% 位移） ---- */
.skeleton-loader {
  /* 原型 --soft 口径：surface 向 ink 压 8%；mk token 自带暗色翻转，双主题通用 */
  --soft: color-mix(in srgb, var(--mk-surface) 92%, var(--mk-ink));
}
.skel {
  border-radius: var(--wf-radius-md);
  background: linear-gradient(
    100deg,
    var(--soft) 30%,
    color-mix(in srgb, var(--soft) 45%, var(--mk-surface)) 50%,
    var(--soft) 70%
  );
  background-size: 220% 100%;
  animation: skel-shimmer 1.4s linear infinite;
}

@keyframes skel-shimmer {
  from { background-position: 140% 0; }
  to { background-position: -40% 0; }
}

/* ---- 尺寸修饰 ---- */
.skel--circle {
  width: 40px; height: 40px;
  border-radius: 50%;
  flex: 0 0 auto;
}
.skel--circle-sm {
  width: 32px; height: 32px;
  border-radius: 50%;
  flex: 0 0 auto;
}
.skel--title {
  height: 20px; width: 60%;
}
.skel--text {
  height: 14px; width: 100%;
}
.skel--text-short {
  width: 50%;
}
.skel--text-wide {
  width: 80%;
}
.skel--badge {
  height: 24px; width: 80px;
  border-radius: var(--wf-radius-pill);
  flex: 0 0 auto;
}
.skel--pill {
  height: 36px; width: 120px;
  border-radius: var(--wf-radius-pill);
  flex: 0 0 auto;
}
.skel--card-hero {
  height: 200px;
  border-radius: var(--wf-radius-lg);
}
.skel--card-side {
  height: 160px;
  border-radius: var(--wf-radius-lg);
}
.skel--card-sm {
  height: 120px;
  border-radius: var(--wf-radius-lg);
}

/* ---- rows（默认 lines 变体） ---- */
.skel-row {
  display: grid;
  gap: 10px;
}

/* ---- cards 变体 ---- */
.skeleton-loader--cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 14px;
}
.skel-card {
  display: grid;
  gap: 10px;
  padding: 16px;
  border-radius: var(--wf-radius-xl);
  background: var(--mk-surface);
  border: 1px solid var(--mk-line);
}
.skel-card__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

/* ---- list 变体 ---- */
.skel-list-item {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  padding: 12px 0;
}
.skel-list-item + .skel-list-item {
  border-top: 1px solid var(--mk-line);
}
.skel-list-item__text {
  display: grid;
  gap: 6px;
  flex: 1;
}

/* ---- dashboard 变体 ---- */
.skel-dash {
  display: grid;
  gap: var(--wf-space-4);
}
.skel-dash-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.skel-dash-grid {
  display: grid;
  /* 与学习台最终双栏同轨：左 1.55fr + 右 minmax(340px, 1fr)。 */
  grid-template-columns: 1.55fr minmax(340px, 1fr);
  gap: var(--wf-space-4);
}
.skel-dash-grid--2 {
  grid-template-columns: 1fr 1fr;
}
/* 学习台在 <1024 收成单列：骨架首帧同步单列，不先画双栏再跳单列。 */
@media (max-width: 1023px) {
  .skel-dash-grid:not(.skel-dash-grid--2) { grid-template-columns: 1fr; }
}
</style>
