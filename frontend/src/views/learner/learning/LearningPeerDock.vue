<template>
  <!-- 伴学抽屉（≥1200 右侧静音停靠；平板浮窗；手机底部抽屉） -->
  <div v-if="peerOpen" class="peer-backdrop" aria-hidden="true" @click="emit('minimize')"></div>
  <Transition name="peer-pop">
    <div v-if="peerOpen" class="peerdock" :style="dockStyle" role="dialog" aria-label="问流伴学" aria-live="polite">
      <div class="peerdock__head">
        <div class="peerdock__head-left">
          <svg class="peerdock__icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/>
          </svg>
          <strong class="peerdock__label">伴学</strong>
          <span v-if="strategyTag" class="peerdock__tag">{{ strategyTag }}</span>
        </div>
        <button type="button" class="peerdock__min" title="关闭" aria-label="关闭伴学窗" @click="emit('minimize')">
          <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </div>
      <div :ref="registerScrollEl" class="peerdock__scroll">
        <div v-if="!peerItems.length && !peerSending" class="peerdock__empty">
          可以问我
        </div>
        <div v-for="(p, i) in peerItems" :key="i" class="peerdock__msg" :class="`peerdock__msg--${p.role}`">
          <div class="peerdock__bubble" v-html="formatMessage(p.text)"></div>
          <template v-if="p.role === 'peer'">
            <!-- 2026-12-20 P1：失败气泡内一键重试同一问题（不重复 me、原地复用气泡；重试中/再次失败可辨） -->
            <div v-if="p.failed && p.retryText" class="peerdock__retrybar">
              <span v-if="p.retrying" class="peerdock__retry-state" role="status">正在重试这个问题…</span>
              <button
                type="button"
                class="peerdock__retry"
                :disabled="peerSending"
                :aria-busy="p.retrying ? 'true' : undefined"
                @click="emit('send-direct', { retry: true, text: p.retryText })"
              >{{ p.retrying ? '重试中…' : '重试这个问题' }}</button>
            </div>
            <div v-if="p.followUps?.length" class="peerdock__follows">
              <button
                v-for="(q, qi) in p.followUps"
                :key="qi"
                type="button"
                class="peerdock__follow"
                :disabled="peerSending"
                @click="emit('send-direct', q)"
              >{{ q }}</button>
            </div>
          </template>
        </div>
        <div v-if="peerSending && !peerRetrying" class="peerdock__msg peerdock__msg--peer">
          <div class="peerdock__bubble peerdock__bubble--typing"><i></i><i></i><i></i></div>
        </div>
      </div>
      <!-- 输入条与主界面同形：外框负责描边/聚焦环，input 与发送键同为框内子项，
           发送键贴在输入框右端（不再是输入框外另起一颗按钮）。 -->
      <div class="peerdock__input">
        <div class="peerdock__inputbox">
          <input
            v-model="peerInput"
            type="text"
            maxlength="500"
            placeholder="输入你的问题…"
            @keydown.enter.exact.prevent="emit('send')"
          />
          <button
            type="button"
            class="peerdock__send"
            :disabled="!peerInput.trim() || peerSending"
            aria-label="发送"
            title="发送"
            @click="emit('send')"
          >
            <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M3 20v-6l8-2-8-2V4l19 8z"/></svg>
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { PeerChatItem } from '@/views/learner/usePeerAssistant';

const props = defineProps<{
  peerOpen: boolean;
  peerItems: PeerChatItem[];
  peerSending: boolean;
  peerHeadline: string;
  peerUnread: boolean;
  sessionActive: boolean;
  completed: boolean;
  checkpointActive: boolean;
  settleActive: boolean;
  readyActive: boolean;
  formatMessage: (text: string) => string;
  registerScrollEl: (el: unknown) => void;
}>();

const peerInput = defineModel<string>('peerInput', { required: true });

const emit = defineEmits<{
  (e: 'minimize'): void;
  (e: 'open'): void;
  (e: 'send'): void;
  (e: 'send-direct', payload: string | { retry: true; text: string }): void;
}>();

/** 重试中：隐藏通用 typing 三点，只由失败气泡显示「正在重试这个问题…」，避免双重等待指示 */
const peerRetrying = computed(() => props.peerItems.some((p) => p.retrying));

/** 2026-12-20 P1：伴学浮窗固定在主输入区（composer）上方 12px，随 composer 高度/视口重算。
 *  写死 bottom:132 在 900 高视口下会让 dock 底边落到 composer 顶边附近，且水平盖住发送/停止键；
 *  改成量 composer.getBoundingClientRect().top 后反推 bottom，窗口缩放/输入区变高/滚动都实时跟随。
 *  ≤640 手机档仍走原底部抽屉（不覆盖）。 */
const dockStyle = ref<Record<string, string>>({});
let measureRaf = 0;
let composerObserver: ResizeObserver | null = null;
let observedComposer: HTMLElement | null = null;
function observeComposer(composer: HTMLElement | null) {
  if (!composer || composer === observedComposer) return;
  composerObserver?.disconnect();
  observedComposer = composer;
  if (typeof ResizeObserver !== 'undefined') {
    composerObserver = new ResizeObserver(schedulePlacePeerDock);
    composerObserver.observe(composer);
  }
}
const strategyTag = computed(() => {
  const raw = String(props.peerHeadline || '').trim();
  const idx = raw.lastIndexOf('·');
  return idx >= 0 ? raw.slice(idx + 1).trim() : '';
});
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.peerOpen) emit('minimize');
}
function placePeerDock() {
  if (typeof window === 'undefined') return;
  if (window.innerWidth <= 640 || window.innerWidth >= 1200) { dockStyle.value = {}; return; }
  const composer = document.querySelector('.composer') as HTMLElement | null;
  observeComposer(composer);
  const dockWidth = window.innerWidth >= 3400 ? 620 : window.innerWidth >= 2560 ? 460 : 320;
  const tutorRect = document.querySelector('.tutor')?.getBoundingClientRect();
  if (tutorRect && tutorRect.width > 0 && window.innerWidth - tutorRect.right >= dockWidth + 32) {
    dockStyle.value = {
      left: `${Math.round(tutorRect.right + 16)}px`,
      right: 'auto',
      bottom: `${Math.max(16, Math.round(window.innerHeight - tutorRect.bottom))}px`,
    };
    return;
  }
  const rect = composer?.getBoundingClientRect();
  if (!rect || !rect.height || rect.bottom <= 0) { dockStyle.value = {}; return; }
  const boxRect = document.querySelector('.composer__box')?.getBoundingClientRect();
  const rightEdge = boxRect?.right ?? tutorRect?.right ?? window.innerWidth - 16;
  const gap = 8;
  dockStyle.value = {
    left: 'auto',
    right: `${Math.max(16, Math.round(window.innerWidth - rightEdge))}px`,
    bottom: `${Math.max(12, Math.round(window.innerHeight - rect.top + gap))}px`,
  };
}
function schedulePlacePeerDock() {
  if (measureRaf) return;
  measureRaf = requestAnimationFrame(() => { measureRaf = 0; placePeerDock(); });
}
watch(() => props.peerOpen, (open) => {
  if (!open) { dockStyle.value = {}; return; }
  void nextTick(() => { placePeerDock(); schedulePlacePeerDock(); });
}, { immediate: true });
/* 收束条/小测卡/门禁卡是后出现的：它们一出现就改变了 FAB 下方可用的空间，
   只在 resize/scroll 里量会漏掉这一帧（2026-12-23 实测：收束条出来后球还停在原位压住按钮）。 */
watch(
  () => [props.readyActive, props.checkpointActive, props.settleActive, props.completed] as const,
  () => { void nextTick(() => schedulePlacePeerDock()); },
);
onMounted(() => {
  window.addEventListener('resize', schedulePlacePeerDock);
  window.addEventListener('scroll', schedulePlacePeerDock, true);
  window.addEventListener('keydown', onKeydown);
  placePeerDock();
});
onBeforeUnmount(() => {
  window.removeEventListener('resize', schedulePlacePeerDock);
  window.removeEventListener('scroll', schedulePlacePeerDock, true);
  window.removeEventListener('keydown', onKeydown);
  composerObserver?.disconnect();
  if (measureRaf) cancelAnimationFrame(measureRaf);
});
</script>

<style scoped>
/* 2026-12-20 P2（r2）：641–1023 时 `.peer-backdrop`（z-index 78，半透明蒙层）原本压在
   `.learn .peerdock`（z-index 60；只有 ≤640 档才改 80）之上——浮窗被 45% 蒙层盖住，
   既显得「背景偏透、下面内容透出来」，点浮窗任何位置还会命中蒙层直接关窗。
   这里只把 641–1023 的浮窗抬到蒙层（78）之上，蒙层仍负责遮住页面内容；不透明度/圆角/
   阴影/尺寸/交互全不动（1440 与 ≤640 原状，浮窗本身一直是 opaque var(--surface)）。
   `.peerdock.peerdock` 提高一级特异性，压过页面懒加载样式里同权重的 `.learn .peerdock`。 */
@media (min-width: 641px) and (max-width: 1023px) {
  .peerdock.peerdock { z-index: 80; }
}
/* 2026-12-20 P1：641–1023 有蒙层时，把主输入区抬到蒙层（78）之上——伴学打开时主发送/停止仍可点，
   点输入区也不会误触蒙层关窗；蒙层继续盖住其余页面内容、点空白仍可关窗。
   composer 在 .tutor（position:relative/overflow:hidden，无 z-index，不构成层叠上下文）内，
   position:relative + z-index 可在根层叠上下文压过蒙层；再高一级 specificity 防页面样式反压。 */
.peerdock__head-left { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.peerdock__icon { color: var(--muted); flex: 0 0 auto; }
.peerdock__label { font-size: calc(13px * var(--mk-fs-scale, 1)); font-weight: 600; color: var(--ink); }
.peerdock__tag {
  font-size: 11px; color: var(--muted); padding: 1px 6px; border-radius: 999px;
  border: 1px solid var(--line); background: var(--mk-surface-2); white-space: nowrap;
}
.peerdock.peerdock .peerdock__head { justify-content: space-between; }
@media (min-width: 641px) {
  .peerdock.peerdock {
    width: 320px; max-height: 360px;
    border: 1px solid var(--line);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);
  }
  .peerdock.peerdock .peerdock__head { padding: 8px 12px; background: var(--surface); }
}
@media (min-width: 2560px) {
  .peerdock.peerdock { width: 460px; min-height: 520px; max-height: 660px; }
}
@media (min-width: 3400px) {
  .peerdock.peerdock { width: 620px; min-height: 720px; max-height: 920px; }
}
@media (min-width: 1200px) {
  :global(.learn .peer-backdrop) { display: none; }
}
@media (max-width: 1023px) {
  :global(.learn:has(.peerdock) .composer) { position: relative; z-index: 79; }
}
/* 失败气泡重试控件（体量小、只在伴学窗内出现） */
.peerdock__retrybar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.peerdock__retry-state { font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
.peerdock__retry {
  min-height: 32px; padding: 4px 10px;
  border: 1px solid color-mix(in srgb, var(--blue) 32%, var(--line));
  border-radius: var(--wf-radius-sm);
  background: var(--surface); color: var(--blue-deep);
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  cursor: pointer;
}
.peerdock__retry:hover:not(:disabled) { background: color-mix(in srgb, var(--blue) 8%, var(--surface)); }
.peerdock__retry:disabled { opacity: 0.55; cursor: default; }
.peerdock__retry:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
</style>
