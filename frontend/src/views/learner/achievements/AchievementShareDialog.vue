<template>
  <AchievementModalShell :open="open && !!achievement" labelledby="ach-share-title" close-label="关闭分享预览" @close="emit('close')">
    <template v-if="achievement">
      <h2 id="ach-share-title" class="ach-share__title">分享成就</h2>

      <!-- 预览：先看再决定分享，不再点一下就静默写剪贴板 -->
      <div class="ach-share__preview">
        <span class="ach-share__icon" :class="`ach-share__icon--${tone}`" aria-hidden="true">
          <component :is="icon" />
        </span>
        <div class="ach-share__preview-text">
          <span class="ach-share__eyebrow">我在问流解锁了成就</span>
          <strong class="ach-share__name">{{ achievement.name }}</strong>
          <p class="ach-share__desc">{{ achievement.description }}</p>
          <p v-if="dateText" class="ach-share__date">解锁于 {{ dateText }}</p>
        </div>
      </div>

      <label class="ach-share__label" for="ach-share-text">分享文案</label>
      <textarea
        id="ach-share-text"
        class="ach-share__text"
        readonly
        rows="2"
        :value="shareText"
        @focus="onTextFocus"
      ></textarea>

      <p
        v-if="statusText"
        class="ach-share__status"
        :class="{ 'ach-share__status--error': isError }"
        role="status"
        aria-live="polite"
      >{{ statusText }}</p>

      <footer class="ach-share__foot">
        <button type="button" class="ach-btn" @click="emit('close')">关闭</button>
        <button v-if="canSystemShare" type="button" class="ach-btn" @click="systemShare">系统分享</button>
        <button type="button" class="ach-btn ach-btn--primary" @click="copyText">复制分享文案</button>
      </footer>
    </template>
  </AchievementModalShell>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import AchievementModalShell from './AchievementModalShell.vue';
import {
  achievementIcon,
  achievementTone,
  buildAchievementShareText,
  formatAchDate,
  type AchievementView,
} from './achievementPresentation';

const props = defineProps<{ open: boolean; achievement: AchievementView | null }>();
const emit = defineEmits<{ close: []; copied: [] }>();

type ShareStatus = '' | 'copied' | 'copy-failed' | 'shared' | 'share-failed';
const status = ref<ShareStatus>('');

const tone = computed(() => achievementTone(props.achievement?.type || ''));
const icon = computed(() => achievementIcon(props.achievement?.type || ''));
const dateText = computed(() => formatAchDate(props.achievement?.earnedAt));
const shareText = computed(() => buildAchievementShareText(props.achievement?.name || ''));
const canSystemShare = computed(() => typeof navigator !== 'undefined' && typeof navigator.share === 'function');

const statusText = computed(() => {
  switch (status.value) {
    case 'copied': return '已复制到剪贴板';
    case 'copy-failed': return '复制失败，请长按或全选上方文案手动复制';
    case 'shared': return '已调起系统分享';
    case 'share-failed': return '系统分享未完成，可改用复制分享文案';
    default: return '';
  }
});
const isError = computed(() => status.value === 'copy-failed' || status.value === 'share-failed');

watch(() => props.open, (open) => { if (open) status.value = ''; });

function onTextFocus(event: FocusEvent) {
  const el = event.target as HTMLTextAreaElement | null;
  el?.select?.();
}

/** 旧浏览器兜底：临时 textarea + execCommand('copy')。 */
function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;
  const el = document.createElement('textarea');
  el.value = text;
  el.setAttribute('readonly', '');
  el.style.position = 'fixed';
  el.style.top = '-1000px';
  el.style.opacity = '0';
  document.body.appendChild(el);
  el.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  document.body.removeChild(el);
  return ok;
}

async function copyText() {
  status.value = '';
  const text = shareText.value;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      status.value = 'copied';
      emit('copied');
      return;
    }
  } catch {
    /* 落到下方旧式复制兜底 */
  }
  if (legacyCopy(text)) {
    status.value = 'copied';
    emit('copied');
  } else {
    status.value = 'copy-failed';
  }
}

async function systemShare() {
  if (!canSystemShare.value || !props.achievement) return;
  status.value = '';
  try {
    await navigator.share({ title: props.achievement.name, text: shareText.value });
    status.value = 'shared';
  } catch (error) {
    // 用户主动取消系统分享不算失败，不报红
    if ((error as { name?: string } | null)?.name === 'AbortError') return;
    status.value = 'share-failed';
  }
}
</script>

<style scoped>
.ach-share__title { margin: 0; padding-right: 34px; font-size: calc(17px * var(--mk-fs-scale)); font-weight: 800; color: var(--ink); }
.ach-share__preview {
  display: flex; align-items: flex-start; gap: 12px;
  padding: 14px;
  border: 1px solid var(--line); border-radius: var(--wf-radius-xl);
  background: color-mix(in srgb, var(--ink) 3%, var(--surface));
}
.ach-share__icon {
  position: relative; flex: none;
  width: 44px; height: 44px;
  border-radius: var(--wf-radius-lg);
  display: grid; place-items: center;
}
.ach-share__icon svg { width: 22px; height: 22px; }
.ach-share__icon--neutral { background: color-mix(in srgb, var(--line) 30%, transparent); color: var(--muted); }
.ach-share__icon--streak { background: color-mix(in srgb, var(--amber) 15%, transparent); color: var(--amber-ink); }
.ach-share__icon--complete { background: color-mix(in srgb, var(--green) 14%, transparent); color: var(--green-ink); }
.ach-share__icon--mastery { background: color-mix(in srgb, var(--blue) 13%, transparent); color: var(--blue-deep); }
.ach-share__icon--milestone { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); }
.ach-share__icon--efficiency { background: color-mix(in srgb, var(--cyan) 16%, transparent); color: var(--cyan-ink); }
.ach-share__icon--social { background: color-mix(in srgb, var(--cyan) 16%, transparent); color: var(--cyan-ink); }
/* 2026-12-21 R11 暗色：里程碑图标与 --ink 混合提亮（同成就卡/详情弹窗）。 */
html[data-theme='dark'] .ach-share__icon--milestone { color: color-mix(in srgb, var(--accent) 55%, var(--ink)); }
.ach-share__preview-text { min-width: 0; display: grid; gap: 2px; }
.ach-share__eyebrow { font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
.ach-share__name { font-size: calc(16px * var(--mk-fs-scale)); font-weight: 800; color: var(--ink); overflow-wrap: anywhere; }
.ach-share__desc { margin: 2px 0 0; font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.55; color: var(--muted); }
.ach-share__date { margin: 2px 0 0; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); font-variant-numeric: tabular-nums; }
.ach-share__label { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--muted); }
.ach-share__text {
  width: 100%; box-sizing: border-box; resize: none; min-height: 72px;
  padding: 10px 12px;
  border: 1px solid var(--line); border-radius: var(--wf-radius-md);
  background: var(--surface); color: var(--ink);
  font: inherit; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.6;
}
.ach-share__text:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.ach-share__status { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 700; color: var(--green-ink); }
.ach-share__status--error { color: var(--red-ink); }
.ach-share__foot { display: flex; justify-content: flex-end; gap: var(--wf-space-2); flex-wrap: wrap; margin-top: 2px; }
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
/* 2026-12-21 R11：分享文案主按钮 hover 在暗色下原用 --blue-deep（暗色=浅蓝 #9db8f5）→ 白字仅 ~2.0:1。
   对齐全站主按钮 hover 用 --wf-color-primary-dark（白字 6.4:1）。 */
.ach-btn--primary:hover { background: var(--wf-color-primary-dark); }
</style>
