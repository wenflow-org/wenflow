<template>
  <AchievementModalShell :open="open && !!achievement" labelledby="ach-detail-title" close-label="关闭成就详情" @close="emit('close')">
    <template v-if="achievement">
      <header class="ach-detail__hero">
        <span class="ach-detail__icon" :class="`ach-detail__icon--${tone}`" aria-hidden="true">
          <component :is="icon" />
          <span v-if="!achievement.unlocked" class="ach-detail__lock">
            <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
          </span>
        </span>
        <div class="ach-detail__heading">
          <span class="ach-detail__type">{{ typeLabel }}</span>
          <h2 id="ach-detail-title" class="ach-detail__name">{{ achievement.name }}</h2>
          <span class="ach-detail__state" :class="{ 'ach-detail__state--on': achievement.unlocked }">
            {{ achievement.unlocked ? '已解锁' : '未解锁' }}
            <template v-if="achievement.unlocked && dateText"> · {{ dateText }}</template>
          </span>
        </div>
      </header>

      <section class="ach-detail__section" aria-label="解锁条件">
        <h3 class="ach-detail__label">解锁条件</h3>
        <p class="ach-detail__desc">{{ achievement.description || '完成指定学习目标后解锁' }}</p>
      </section>

      <section v-if="achievement.unlocked" class="ach-detail__section" aria-label="解锁时间">
        <h3 class="ach-detail__label">解锁时间</h3>
        <p class="ach-detail__desc ach-detail__date">{{ fullDate || '已解锁' }}</p>
      </section>

      <section v-else class="ach-detail__section" aria-label="当前进度">
        <div class="ach-detail__progress-head">
          <h3 class="ach-detail__label">当前进度</h3>
          <span class="ach-detail__progress-num">{{ fmtNum(progress.current) }} / {{ fmtNum(progress.total) }}</span>
        </div>
        <div class="ach-detail__bar" role="img" :aria-label="`解锁进度 ${pct}%`">
          <i :style="{ width: pct + '%' }"></i>
        </div>
        <p class="ach-detail__hint">达到解锁条件后会自动解锁，进度随学习记录更新。</p>
      </section>

      <footer class="ach-detail__foot">
        <button type="button" class="ach-btn" @click="emit('close')">关闭</button>
        <button v-if="achievement.unlocked" type="button" class="ach-btn ach-btn--primary" @click="emit('share')">分享成就</button>
      </footer>
    </template>
  </AchievementModalShell>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import AchievementModalShell from './AchievementModalShell.vue';
import {
  achievementIcon,
  achievementTone,
  achievementTypeLabel,
  achProgressOf,
  achProgressPct,
  fmtAchNum,
  formatAchDate,
  formatAchDateTime,
  type AchievementView,
} from './achievementPresentation';

const props = defineProps<{ open: boolean; achievement: AchievementView | null }>();
const emit = defineEmits<{ close: []; share: [] }>();

const tone = computed(() => achievementTone(props.achievement?.type || ''));
const icon = computed(() => achievementIcon(props.achievement?.type || ''));
const typeLabel = computed(() => achievementTypeLabel(props.achievement?.type || ''));
const dateText = computed(() => formatAchDate(props.achievement?.earnedAt));
const fullDate = computed(() => formatAchDateTime(props.achievement?.earnedAt));
const progress = computed(() => achProgressOf(props.achievement ?? { id: '', name: '', description: '', type: '', unlocked: false }));
const pct = computed(() => {
  const raw = props.achievement ? achProgressPct(props.achievement) : 0;
  return Math.max(0, Math.min(100, Math.round(raw)));
});
const fmtNum = fmtAchNum;
</script>

<style scoped>
.ach-detail__hero { display: flex; align-items: flex-start; gap: 12px; padding-right: 34px; }
.ach-detail__icon {
  position: relative; flex: none;
  width: 48px; height: 48px;
  border-radius: var(--wf-radius-lg);
  display: grid; place-items: center;
}
.ach-detail__icon svg { width: 24px; height: 24px; }
.ach-detail__icon--neutral { background: color-mix(in srgb, var(--line) 30%, transparent); color: var(--muted); }
.ach-detail__icon--streak { background: color-mix(in srgb, var(--amber) 15%, transparent); color: var(--amber-ink); }
.ach-detail__icon--complete { background: color-mix(in srgb, var(--green) 14%, transparent); color: var(--green-ink); }
.ach-detail__icon--mastery { background: color-mix(in srgb, var(--blue) 13%, transparent); color: var(--blue-deep); }
.ach-detail__icon--milestone { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); }
.ach-detail__icon--efficiency { background: color-mix(in srgb, var(--cyan) 16%, transparent); color: var(--cyan-ink); }
.ach-detail__icon--social { background: color-mix(in srgb, var(--cyan) 16%, transparent); color: var(--cyan-ink); }
/* 2026-12-21 R11 暗色：里程碑图标在暗色下与 --ink 混合提亮，避免淡紫压在淡紫底上发暗。 */
html[data-theme='dark'] .ach-detail__icon--milestone { color: color-mix(in srgb, var(--accent) 55%, var(--ink)); }
.ach-detail__lock {
  position: absolute; right: -5px; bottom: -5px;
  width: 18px; height: 18px; border-radius: 50%;
  border: 1px solid var(--line); background: var(--surface); color: var(--muted);
  display: grid; place-items: center;
}
.ach-detail__heading { min-width: 0; display: grid; gap: 2px; }
.ach-detail__type { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--muted); }
.ach-detail__name { margin: 0; font-size: calc(20px * var(--mk-fs-scale)); font-weight: 800; line-height: 1.35; color: var(--ink); overflow-wrap: anywhere; }
.ach-detail__state { font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 700; color: var(--faint); }
.ach-detail__state--on { color: var(--green-ink); }
.ach-detail__section { display: grid; gap: 8px; }
.ach-detail__label { margin: 0; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--muted); }
.ach-detail__desc { margin: 0; font-size: calc(14px * var(--mk-fs-scale)); line-height: 1.7; color: var(--ink); }
.ach-detail__date { font-variant-numeric: tabular-nums; }
.ach-detail__progress-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.ach-detail__progress-num { font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700; color: var(--ink); font-variant-numeric: tabular-nums; }
.ach-detail__bar { height: 8px; border-radius: var(--wf-radius-pill); background: color-mix(in srgb, var(--ink) 8%, transparent); overflow: hidden; }
.ach-detail__bar i { display: block; height: 100%; border-radius: var(--wf-radius-pill); background: linear-gradient(90deg, var(--blue), var(--cyan)); }
.ach-detail__hint { margin: 0; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.6; color: var(--faint); }
.ach-detail__foot { display: flex; justify-content: flex-end; gap: var(--wf-space-2); flex-wrap: wrap; margin-top: 2px; }
.ach-btn {
  min-height: 44px; padding: 0 16px;
  border: 1px solid var(--line); border-radius: var(--wf-radius-md);
  background: var(--surface); color: var(--ink);
  font: inherit; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700;
  cursor: pointer;
}
.ach-btn:hover { background: color-mix(in srgb, var(--ink) 4%, transparent); }
.ach-btn:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.ach-btn--primary { border-color: transparent; background: var(--blue); color: #fff; }
/* 2026-12-21 R11：暗色下 --blue-deep 翻成浅蓝 #9db8f5，白字对比仅 ~2.0:1。
   对齐全站 .btn-primary:hover → 统一用 --wf-color-primary-dark（白字 6.4:1）。 */
.ach-btn--primary:hover { background: var(--wf-color-primary-dark); }
</style>
