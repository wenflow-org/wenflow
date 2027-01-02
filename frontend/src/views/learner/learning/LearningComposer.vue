<template>
  <!-- 输入区 -->
  <!-- 小测在场时只保留小测卡自己的作答框（2026-12-13 用户走查：底部再挂一条
       「本节的题还在等你 / 直接提问」仍是第二个输入入口，且是解释文案）。
       判定中/提交中也一并收起，避免判分时同屏出现两个输入框。 -->
  <div v-if="!checkpointTakesComposer" class="composer">
    <!-- 待发图片预览（发送前 chips）：小图 + 删除按钮；send() 即把图片移交 doSend 并清空，
         气泡侧用同一份数据乐观渲染。上限 4 张（视觉通道契约）。 -->
    <div v-if="pendingImages.length" class="composer__pending" role="list" aria-label="待发送图片">
      <span v-for="p in pendingImages" :key="p.id" class="composer__pending-item" role="listitem">
        <img :src="p.url" alt="待发送图片" />
        <button
          type="button"
          class="composer__pending-del"
          title="移除这张图片"
          aria-label="移除这张图片"
          @click="emit('remove-pending-image', p.id)"
        ><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </span>
      <span class="composer__pending-note">{{ pendingImages.length }} / 4</span>
    </div>
    <!-- 交互操作态上下文胶囊：发言前可见并可一键清除 -->
    <div v-if="lastBoardTelemetry && !completed" class="composer__board-pill" role="status">
      <span class="composer__board-pill-text">已附操作：{{ lastBoardTelemetry }}</span>
      <button
        type="button"
        class="composer__board-pill-del"
        title="本次发言不附带当前操作状态"
        aria-label="移除当前操作状态"
        @click="clearBoardInteraction"
      >×</button>
    </div>
    <!-- #224：本页编辑器与编辑态 textarea 共用 800 上限，后端在
         backend/src/routes/ai-teaching.routes.ts 以 TEACHING_MESSAGE_MAX_CHARS=800
         同口径强制（超限 400）；改一处必须同步改另一处。 -->
    <div class="composer__row">
      <div class="composer__box">
      <!-- 图片入口（用户发图给 AI 导师，模型支持视觉）：点击选文件，Ctrl+V 粘贴走 onComposerPaste -->
      <button
        type="button"
        class="composer__img-btn"
        title="添加图片（最多 4 张，也可直接 Ctrl+V 粘贴）"
        aria-label="添加图片"
        :disabled="completed || finalizing"
        @click="emit('pick-images')"
      ><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/></svg></button>
      <!-- 隐藏文件入口：选完清 value，同一张图可再次选择 -->
      <input
        :ref="registerImageInputEl"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        hidden
        @change="emit('pick-image-files', $event)"
      />
      <!-- 占位文案收短（2026-11-28 移动端走查）：textarea 单行高 ~38px，19 字占位在
           320/390 的可用宽里会折到第二行并被裁掉半行，读成残句。三个态都压到 11 字内，
           320px 可用宽 ~200px 下一行放得下。注释必须在标签外——属性区里写 HTML 注释
           会让 vue compiler 报 Illegal '/' in tags（52da9cba 引入，cc2b80cb 后修正）。 -->
      <textarea
        :ref="bindTextarea"
        v-model="input"
        class="composer__textarea"
        rows="1"
        maxlength="800"
        :disabled="completed || finalizing"
        :placeholder="placeholderText"
        @keydown.enter.exact.prevent="emit('send')"
        @paste="emit('paste', $event)"
      ></textarea>
      <!-- 字数只在接近上限时出现（2026-11-06 走查）：没打字时右侧常年顶着「0 / 800」
           是纯噪音；600 字起渐进显示，够用户在撞 800 之前看到余量 -->
      <span v-if="input.length > 600" class="composer__count">{{ input.length }} / 800</span>
      <!-- 发送/停止 同位置切换：导师流式中变停止（checkpointPending 判定中不可停止，保持禁用） -->
      <span
        v-if="!typing"
        class="composer__send"
        :class="{ 'composer__send--off': (!input.trim() && !pendingImages.length) || checkpointPending || completed }"
        role="button"
        tabindex="0"
        aria-label="发送"
        @click="emit('send')"
        @keydown.enter="emit('send')"
        @keydown.space.prevent="emit('send')"
      >
        <svg viewBox="0 0 24 24" width="19" height="19"><path fill="currentColor" d="M3 20v-6l8-2-8-2V4l19 8z"/></svg>
      </span>
      <span
        v-else
        class="composer__send composer__send--stop"
        role="button"
        tabindex="0"
        title="停止生成"
        @click="emit('stop')"
        @keydown.enter="emit('stop')"
        @keydown.space.prevent="emit('stop')"
      >
        <svg viewBox="0 0 24 24" width="13" height="13"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>
      </span>
      </div>
      <button
        v-if="!completed"
        type="button"
        class="composer__peer-side"
        :class="{ 'is-active': peerOpen, 'is-unread': peerUnread }"
        :aria-expanded="!!peerOpen"
        aria-label="打开问流伴学"
        title="问流伴学"
        @click="emit('open-peer')"
      >
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/></svg>
        <span>伴学</span>
        <i v-if="peerUnread" class="composer__peer-side-dot" aria-hidden="true"></i>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { clearBoardInteraction, lastBoardTelemetry } from '@/utils/boardTelemetry';

const props = defineProps<{
  checkpointTakesComposer: boolean;
  pendingImages: Array<{ id: string; url: string }>;
  completed: boolean;
  finalizing: boolean;
  typing: boolean;
  checkpointPending: boolean;
  peerUnread: boolean;
  peerOpen?: boolean;
  checkpoint: object | null;
  exitTicket: { status?: string } | null;
  registerImageInputEl: (el: unknown) => void;
  registerComposerEl: (el: unknown) => void;
}>();

const input = defineModel<string>('input', { required: true });

/* CL-01 配套（2027-01-01）：伴学按钮回到同行后，320–390 的输入框可用宽从 ~160px 收窄到
   63–133px，原先「压到 11 字内」的占位仍会在 390 被切掉尾字、在 320 只剩 4 个字。
   窄屏（≤420）改用更短的完整短句（不折行、不截断），宽屏文案保持不变。 */
const narrow = ref(false);
let narrowMq: MediaQueryList | null = null;
const syncNarrow = (event?: MediaQueryListEvent) => { narrow.value = event ? event.matches : !!narrowMq?.matches; };
onMounted(() => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  narrowMq = window.matchMedia('(max-width: 420px)');
  syncNarrow();
  narrowMq.addEventListener?.('change', syncNarrow);
});
onBeforeUnmount(() => { narrowMq?.removeEventListener?.('change', syncNarrow); });
const placeholderText = computed(() => {
  if (props.checkpoint && !props.completed) return narrow.value ? '想聊别的…' : '想聊别的，直接说…';
  if (props.exitTicket?.status === 'pending') return narrow.value ? '独立作答课末题…' : '在这里独立作答课末题…';
  return narrow.value ? '写下你的判断…' : '写下你的判断或卡点…';
});

const emit = defineEmits<{
  (e: 'send'): void;
  (e: 'stop'): void;
  (e: 'pick-images'): void;
  (e: 'pick-image-files', event: Event): void;
  (e: 'paste', event: ClipboardEvent): void;
  (e: 'remove-pending-image', id: string): void;
  (e: 'open-peer'): void;
}>();

/* CL-01 二次优化（2027-01-01 UX 复核）：390 下输入框只有 ~133px 宽，原来 textarea 固定单行
   36px、多出来的字靠内部滚动，真实输入两行以上就只露出半截字（上/下都被裁）。现在按内容
   自增高（与目标入口页一致），最高 120px（约 5 行），超出才在框内滚动；清空后回到单行。 */
const taEl = ref<HTMLTextAreaElement | null>(null);
const TA_MAX_H = 120;
/** 同时保留父级登记的 composer 元素与本地 ref（同一元素不能挂两个 ref 属性）。 */
function bindTextarea(el: unknown) {
  taEl.value = (el as HTMLTextAreaElement | null) || null;
  props.registerComposerEl(el);
}
function autogrow() {
  const el = taEl.value;
  if (!el) return;
  el.style.height = 'auto';
  const full = el.scrollHeight;
  if (!full) return;
  el.style.height = Math.min(full, TA_MAX_H) + 'px';
  el.style.overflowY = full > TA_MAX_H ? 'auto' : 'hidden';
}
watch(input, () => { void nextTick(autogrow); });
onMounted(() => { void nextTick(autogrow); window.addEventListener('resize', autogrow); });
onBeforeUnmount(() => { window.removeEventListener('resize', autogrow); });
</script>

<style scoped>
.composer__board-pill {
  display: inline-flex; align-items: center; justify-content: space-between; gap: 8px;
  width: 100%; max-width: 720px; padding: 5px 10px;
  border-radius: 999px; border: 1px solid color-mix(in srgb, var(--green, #059669) 36%, var(--line));
  background: color-mix(in srgb, var(--green, #059669) 8%, var(--surface));
  color: var(--ink); font-size: calc(12px * var(--mk-fs-scale, 1));
}
.composer__board-pill-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.composer__board-pill-del {
  flex: none; border: 0; background: transparent; color: var(--muted); cursor: pointer;
  font-size: 15px; line-height: 1; padding: 0 4px;
}
.composer__board-pill-del:hover { color: var(--ink); }
</style>
