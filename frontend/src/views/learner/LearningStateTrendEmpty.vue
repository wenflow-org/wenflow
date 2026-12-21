<!-- 学习状态页「曲线还在积累」空态（2026-12-21 R10 从 V2LearningState.vue 拆出，压低单文件体积）：
     已有学习记录时只给互补的「查看学习记录」次级出口，「继续学习 / 去调整学习安排」主入口统一由调控建议给，
     不在此处并排第二枚同义「去开始学习」；尚无学习记录时才保留「去开始学习」。
     R13：无记录时「去开始学习」与 /knowledge-map 的空态入口同一落点，直达 /goal-conversation，
     不再中转同样为空的 /learning-paths。 -->
<template>
  <div class="chart__empty chart__empty--first">
    <span class="chart__empty-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 19V5" /><path d="M4 19h16" />
        <path d="M7.5 15.5 11 11l3 2.5L19 7" />
      </svg>
    </span>
    <strong>学习状态正在积累中</strong>
    <!-- 2026-12-20 P1：此块在 stateEmpty 之外渲染（页面已有复习/掌握/学习记录），
         不能再说「完成第一次学习后」——下方调控建议/复习台账可能早有真实内容。
         有记录时只描述曲线还在积累；真新用户由上方 state__hero 整卡承接。 -->
    <p>{{ copy }}</p>
    <router-link
      v-if="hasLearningRecord"
      to="/user/learning-history"
      class="chart__empty-link"
    >查看学习记录 ›</router-link>
    <router-link v-else to="/goal-conversation" class="chart__empty-cta">去开始学习</router-link>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { trendEmptyCopyFor } from './useLearningStatePathContext';

const props = defineProps<{ hasLearningRecord: boolean }>();
const copy = computed(() => trendEmptyCopyFor(props.hasLearningRecord));
</script>

<style scoped>
/* 首用空态（无任何学习状态数据）：补一枚图标与一个可执行的下一步——
   只说「还在积累」而不给去处，用户只能停在原地。图标用蓝底圆盘，与「失败/告警」的红黄态区分开。 */
.chart__empty--first { padding: 28px 20px 26px; display: grid; justify-items: center; gap: 6px; }
.chart__empty-icon {
  display: grid; place-items: center;
  width: 52px; height: 52px; margin-bottom: 6px;
  border-radius: 50%;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
}
.chart__empty--first strong { font-size: calc(15px * var(--mk-fs-scale)); color: var(--ink); }
.chart__empty--first p { max-width: 42em; line-height: 1.7; }
.chart__empty-cta {
  margin-top: 14px;
  display: inline-flex; align-items: center;
  min-height: 44px; padding: 0 22px;
  border-radius: var(--wf-radius-xl);
  background: var(--blue); color: var(--text-on-primary);
  font-size: calc(14px * var(--mk-fs-scale)); font-weight: 700; text-decoration: none;
  transition: background 0.16s ease;
}
.chart__empty-cta:hover { background: var(--blue-deep); }
/* 已有学习记录时的次级出口（回看历史）：文字链而非第二枚主按钮，避免与调控建议的「继续学习」抢主入口 */
.chart__empty-link {
  margin-top: 10px;
  display: inline-flex; align-items: center;
  min-height: 44px; padding: 0 6px;
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700;
  color: var(--blue-deep); text-decoration: none;
}
.chart__empty-link:hover { color: var(--blue); text-decoration: underline; }
</style>
