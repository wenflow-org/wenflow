<template>
  <span ref="wrapRef" class="imm-menu">
    <button
      type="button"
      class="imm-menu__btn"
      :aria-expanded="open ? 'true' : 'false'"
      aria-haspopup="menu"
      title="更多"
      @click="toggle"
    >⋯</button>
    <!-- 窄屏遮罩（2026-11-06 走查）：菜单浮在聊天气泡上，边缘字贴字读起来很乱。
         只在 ≤1023 显示；点击即关（本元素在 wrapRef 之外，文档点击处理器也会兜一层）。 -->
    <div v-if="open && mask" class="imm-menu__mask" aria-hidden="true" @click="open = false"></div>
    <Transition name="imm-pop">
      <!-- 插槽内容是真 button 列表（keyboard 原生可达），容器只做点击委托收起菜单；
           不标 role="menu"——menu 语义要求子项为 menuitem，与真按钮不符 -->
      <div v-if="open" class="imm-menu__pop" @click="onItemClick">
        <slot />
      </div>
    </Transition>
  </span>
</template>

<script setup lang="ts">
/* 沉浸页「⋯ 更多」菜单（2026-09-26 批12 抽取）：
   课堂页与评估页此前各自维护一份触发器 + 弹层 + 点外关闭/Esc 逻辑，已出现漂移
   （评估页弹层被后续卡片盖住）。开合机制内聚到这里，菜单项由使用方以默认插槽传入
   （插槽内容编译在父作用域，沿用各自的 item 样式）；点击弹层内任意项自动关闭。 */
import { onBeforeUnmount, onMounted, ref } from 'vue';

/** 窄屏是否给弹层加背景遮罩（课堂页用；评估页不受影响） */
withDefaults(defineProps<{ mask?: boolean }>(), { mask: false });

const open = ref(false);
const wrapRef = ref<HTMLElement | null>(null);

function toggle() {
  open.value = !open.value;
}
function onItemClick() {
  open.value = false;
}
function onDocClick(e: MouseEvent) {
  if (!open.value || !wrapRef.value) return;
  if (!wrapRef.value.contains(e.target as Node)) open.value = false;
}
function onKey(e: KeyboardEvent) {
  // 只在菜单开着时响应并阻断冒泡：页面级 Esc 处理器挂在 window（document 之后触发），
  // 不阻断的话同一次 Esc 会既关菜单又触发页面语义（停止生成/跳过检查点——
  // 跳过会真调后端计数，必答检查点也会被绕过）
  if (e.key !== 'Escape' || !open.value) return;
  open.value = false;
  e.stopPropagation();
}

onMounted(() => {
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick);
  document.removeEventListener('keydown', onKey);
});
</script>

<style scoped>
.imm-menu { position: relative; display: inline-flex; flex-shrink: 0; }
.imm-menu__btn {
  position: relative; z-index: 39; /* 高于窄屏遮罩(38)、低于弹层(40)：触发键不被遮罩压暗 */
  width: 44px; height: 44px;
  display: grid; place-items: center;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-md);
  background: var(--surface);
  color: var(--muted);
  font-size: calc(17px * var(--mk-fs-scale));
  line-height: 1;
  padding: 0 0 2px;
  cursor: pointer;
  font-family: inherit;
}
.imm-menu__btn:hover { color: var(--blue-deep); border-color: color-mix(in srgb, var(--blue) 40%, transparent); }
.imm-menu__mask { display: none; }
@media (max-width: 1023px) {
  .imm-menu__mask {
    display: block;
    position: fixed; inset: 0; z-index: 38;
    background: color-mix(in srgb, #000 35%, transparent);
  }
}
.imm-menu__pop {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 40;
  min-width: 156px;
  display: grid;
  gap: 2px;
  padding: 6px;
  background: var(--surface);
  border: 1px solid var(--line);
  /* 菜单弹层 → 卡片·弹层档 16（§0.5 圆角阶梯）；阴影 → 浮层档 token（0 14px 34px 自写档退役） */
  border-radius: var(--wf-radius-xl);
  box-shadow: var(--wf-shadow-overlay);
}
.imm-pop-enter-active,
.imm-pop-leave-active { transition: opacity var(--wf-duration-fast, 120ms) var(--wf-ease-out, ease), transform var(--wf-duration-fast, 120ms) var(--wf-ease-out, ease); }
.imm-pop-enter-from,
.imm-pop-leave-to { opacity: 0; transform: translateY(-4px); }
</style>
