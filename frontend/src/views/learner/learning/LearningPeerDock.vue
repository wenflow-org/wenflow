<template>
  <!-- 伴学浮窗：问流伴学（平台蓝，独立于导师对话）；不占主对话区，可回复、可收起成悬浮球 -->
  <div v-if="peerOpen" class="peer-backdrop" aria-hidden="true" @click="emit('minimize')"></div>
  <Transition name="peer-pop">
    <div v-if="peerOpen" class="peerdock" :style="dockStyle" role="dialog" aria-label="问流伴学" aria-live="polite">
      <div class="peerdock__head">
        <span class="peerdock__avatar" aria-hidden="true">
          <svg class="peerdock__avatar-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/>
          </svg>
        </span>
        <div class="peerdock__title">
          <span class="peerdock__name">
            <strong>问流伴学</strong>
          </span>
          <span class="peerdock__status">
            <i class="peerdock__status-dot"></i>
            <!-- 文案必须包一层自己的元素（2026-12-05 课堂走查）：这一行是 flex 容器，
                 `text-overflow: ellipsis` 只对「块级容器自己的行内内容」生效，对 flex 里的
                 匿名文本节点不生效——所以副标题一直是硬裁掉的（「…类比迁」末尾被切），
                 既不折行也没有省略号。给文字一个 span 才接得住 ellipsis。 -->
            <span class="peerdock__status-text">{{ peerHeadline }}</span>
          </span>
        </div>
        <!-- 关闭键换成 ×（2026-12-05 课堂走查）：原来只有一根横线「−」，看起来是装饰而不是
             关闭入口，学生的判断是「这个窗没有关闭按钮，只能一直贴在右下角」——而它其实真的会关。
             语义不变（minimizePeer 收起整窗、留悬浮球当入口），只是把图标换成无歧义的 ×。 -->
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
  <!-- 伴学入口常驻（2026-12-04 外部深测 P2-9）：此前只有「伴学已推过消息」才挂 FAB，
       续学会话里学员想主动问一次却找不到入口。dock 自带空态引导，可以随时打开。 -->
  <button
    v-if="!peerOpen && sessionActive && !completed"
    type="button"
    class="peerfab"
    :style="fabStyle"
    :class="{ 'peerfab--quiz': checkpointActive, 'peerfab--gate': settleActive, 'peerfab--ready': readyActive }"
    aria-label="打开问流伴学"
    @click="emit('open')"
  >
    <svg class="peerfab__icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/>
    </svg>
    <span class="peerfab__label" aria-hidden="true">伴学</span>
    <i v-if="peerUnread" class="peerfab__dot"></i>
    <span v-if="peerUnread" class="peerfab__hint" role="status">伴学有新消息</span>
  </button>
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
/** 2026-12-22 用户 PC 走查：FAB 原先 bottom:22 会悬在课堂面板底边以下（宽屏看起来掉在面板外）。
 *  桌面档按 .tutor 面板底边对齐（面板底边往上 14px），不再依赖固定视口值；≤1100 仍走原响应式规则。 */
const fabStyle = ref<Record<string, string>>({});
/**
 * FAB 位置：默认贴课堂面板底边（2026-12-22 PC 走查），但**不能压在输入区控件上**。
 * 2026-12-23 用户走查实测：1280 档内联 bottom:50 正好扣住发送键（1280 命中面积 640px²），
 * 收束态更糟——绿色条尾的「继续练习」被整颗球盖住。只加 CSS 没用，因为桌面档是内联
 * 样式，必须在这里把「被挡元素的顶边」也算进去：谁高就抬到谁上面。
 */
function placePeerFab() {
  if (typeof window === 'undefined') return;
  if (window.innerWidth <= 1100) { fabStyle.value = {}; return; }
  const tutor = document.querySelector('.tutor') as HTMLElement | null;
  const rect = tutor?.getBoundingClientRect();
  if (!rect || !rect.height) { fabStyle.value = {}; return; }
  let bottom = Math.max(22, Math.round(window.innerHeight - rect.bottom) + 14);
  // 只在**真的会压住**控件时才抬：先按面板底边算一次落位，命中了才抬到该控件上方。
  // 无条件抬会把球顶到消息区中间（1440 档实测高出一百多像素，看着像飘在半空）。
  const fab = document.querySelector('.peerfab') as HTMLElement | null;
  const fabHeight = fab?.getBoundingClientRect().height || 52;
  for (let guard = 0; guard < 3; guard += 1) {
    const top = window.innerHeight - bottom - fabHeight;
    // 只认真正会被点到的控件：整条 composer 是通栏容器，按它算会把球顶到消息区中间
    const blocked = ['.composer__send', '.composer__textarea', '.ready']
      .map((sel) => document.querySelector(sel)?.getBoundingClientRect())
      .filter((box): box is DOMRect => !!box && Number.isFinite(box.top))
      .filter((box) => top + fabHeight > box.top + 2 && top < box.bottom - 2);
    if (!blocked.length) break;
    const nextBottom = Math.round(window.innerHeight - Math.min(...blocked.map((box) => box.top))) + 12;
    if (nextBottom <= bottom) break;
    bottom = nextBottom;
  }
  fabStyle.value = { bottom: `${bottom}px` };
}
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
function placePeerDock() {
  if (typeof window === 'undefined') return;
  if (window.innerWidth <= 640) { dockStyle.value = {}; return; }
  const composer = document.querySelector('.composer') as HTMLElement | null;
  observeComposer(composer);
  const rect = composer?.getBoundingClientRect();
  if (!rect || !rect.height || rect.bottom <= 0) { dockStyle.value = {}; return; }
  const gap = 12;
  dockStyle.value = { bottom: `${Math.max(12, Math.round(window.innerHeight - rect.top + gap))}px` };
}
function schedulePlacePeerDock() {
  if (measureRaf) return;
  measureRaf = requestAnimationFrame(() => { measureRaf = 0; placePeerDock(); placePeerFab(); });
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
  window.addEventListener('resize', placePeerFab);
  window.addEventListener('resize', schedulePlacePeerDock);
  window.addEventListener('scroll', schedulePlacePeerDock, true);
  placePeerFab();
  placePeerDock();
});
onBeforeUnmount(() => {
  window.removeEventListener('resize', placePeerFab);
  window.removeEventListener('resize', schedulePlacePeerDock);
  window.removeEventListener('scroll', schedulePlacePeerDock, true);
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
