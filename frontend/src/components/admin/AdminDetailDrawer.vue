<template>
  <aside :id="id" class="admin-drawer" :class="{ 'admin-drawer--scrim': scrim }">
    <!-- 遮罩（2026-12-08）：默认无遮罩（列表行详情不该打断浏览）；模态预览（如 YAML 配置）
         必须开 scrim——否则右侧面板会物理盖住页面右上角的动作按钮，用户看到的是
         「按钮突然点不动」，而没有任何迹象说明页面已被这一层占用。点击遮罩即关闭。 -->
    <div v-if="scrim" class="admin-drawer__scrim" aria-hidden="true" @click="emit('close')" />
    <div
      ref="panelEl"
      class="admin-drawer__panel"
      :class="panelClass"
      tabindex="-1"
      :role="scrim ? 'dialog' : 'region'"
      :aria-modal="scrim ? 'true' : undefined"
      :aria-label="ariaLabel || title"
      :style="widthSize ? undefined : { width }"
    >
      <header class="admin-drawer__head">
        <div class="admin-drawer__heading">
          <div v-if="$slots.eyebrow" class="admin-drawer__eyebrow">
            <slot name="eyebrow" />
          </div>
          <h3 class="admin-drawer__title" :title="title">{{ title }}</h3>
          <p v-if="$slots.subtitle" class="admin-drawer__sub">
            <slot name="subtitle" />
          </p>
        </div>
        <button type="button" class="admin-drawer__close" :aria-label="closeLabel" @click="emit('close')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </header>
      <div class="admin-drawer__body">
        <slot />
      </div>
      <footer v-if="$slots.footer" class="admin-drawer__foot">
        <slot name="footer" />
      </footer>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

/**
 * 后台统一右侧详情抽屉（2026-12-01 收敛）：
 * - 默认无遮罩，列表位置不动（行详情不该打断浏览）；`scrim` 打开时加遮罩，
 *   供模态预览用（2026-12-08：YAML 配置预览原先无遮罩，右侧全高面板把页面右上角
 *   的「测试连通 / 连接与策略 / 全链路自检」整块盖住，点击全被面板截走，且没有任何
 *   视觉提示说明页面已被占用）；
 * - 桌面宽屏 clamp，窄屏铺满；
 * - 标题 + 可选眉标/副文 + 正文 + 底栏；Esc 由调用方通过 useEscape 关闭；
 * - 打开时焦点落到面板容器，调用方负责关闭后归还触发元素。
 * 页面不要再写行内展开长 JSON；详情一律进这里。
 */
const props = withDefaults(
  defineProps<{
    id?: string
    title: string
    ariaLabel?: string
    closeLabel?: string
    width?: string
    /** 宽度档（2026-12-09 抽屉审计）：直接用 mk-drawer 原语的档位类
     *  （`mk-drawer__panel--sm/--md/--wide`），页面因此不必各写 clamp / min() 字面量，
     *  4K 抬升也由原语的断点统一接管，不必每个抽屉抄一遍。给了它就忽略 `width`。 */
    widthSize?: 'sm' | 'md' | 'wide' | 'xl'
    /** 模态预览：加遮罩并截断对下层的点击（点遮罩关闭） */
    scrim?: boolean
  }>(),
  { id: 'admin-detail-drawer', ariaLabel: '', closeLabel: '关闭详情', width: 'clamp(var(--mk-drawer-w, 560px), 54vw, var(--mk-drawer-w-xxl, 1040px))', widthSize: undefined, scrim: false }
)

const panelClass = computed(() => (props.widthSize ? `mk-drawer__panel--${props.widthSize}` : ''))

const emit = defineEmits<{ close: [] }>()
const panelEl = ref<HTMLElement | null>(null)

/* 面板节点选择器对父组件可见：模态预览（scrim）时父级会用 useOverlay 接管焦点与锁滚，
   这里把 ref 暴露出去，避免各页再包一层 div 才能拿到它。 */
defineExpose({ panelEl })

onMounted(() => panelEl.value?.focus({ preventScroll: true }))
</script>

<style scoped>
.admin-drawer {
  position: fixed;
  inset: 0;
  z-index: var(--mk-z-drawer);
  display: flex;
  justify-content: flex-end;
  padding: 12px;
  pointer-events: none;
}
/* 模态预览的遮罩：只铺满容器（容器 pointer-events:none，所以遮罩自己接管点击），
   下层按钮再也不会被面板「无声」截走——要么点遮罩关闭，要么点面板。
   底色走全站 --wf-overlay（亮/暗各一档），不用固定 rgba：暗色主题下固定值几乎不可见。 */
.admin-drawer__scrim {
  position: absolute;
  inset: 0;
  pointer-events: auto;
  background: var(--wf-overlay);
  animation: admin-drawer-fade var(--wf-duration-fast) var(--wf-ease-out);
}
@keyframes admin-drawer-fade { from { opacity: 0; } to { opacity: 1; } }
.admin-drawer__panel {
  pointer-events: auto;
  /* 遮罩是 position:absolute，面板是 flex item（static）——不抬层级时，
     绝对定位的遮罩会画在面板**上面**，连抽屉一起压灰（2026-12-12 用户
     「点击 YAML 配置，全屏幕灰色遮罩」：整张截图连面板都是 overlay 色）。
     面板显式定位并高于遮罩，遮罩才只作用于下层页面。 */
  position: relative;
  z-index: 1;
  max-width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  background: var(--mk-surface);
  border-radius: var(--wf-radius-xl);
  box-shadow: var(--wf-shadow-overlay);
  animation: admin-drawer-in var(--wf-duration-normal) var(--wf-ease-out);
}
@keyframes admin-drawer-in {
  from { transform: translateX(28px); opacity: 0; }
  to { transform: none; opacity: 1; }
}
.admin-drawer__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wf-space-3);
  padding: 16px 18px 12px;
  border-bottom: 1px solid var(--mk-line);
}
.admin-drawer__heading { min-width: 0; display: grid; gap: var(--wf-space-1); }
.admin-drawer__eyebrow { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.admin-drawer__title {
  margin: 0;
  font-size: var(--mk-fs-emphasis);
  font-weight: 700;
  color: var(--mk-ink);
  overflow-wrap: anywhere;
}
.admin-drawer__sub {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.admin-drawer__close {
  flex: none;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--wf-radius-sm);
  background: var(--mk-drawer-close-bg);
  color: var(--mk-muted);
  cursor: pointer;
  font-size: var(--mk-fs-emphasis);
  line-height: 1;
}
.admin-drawer__close:hover { background: var(--mk-drawer-close-hover-bg); color: var(--mk-ink); }
.admin-drawer__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 14px 18px;
  display: grid;
  gap: 14px;
  align-content: start;
  /* 切换页签/切条目时，有无滚动条会让整块正文横向抖一下（与 mk-drawer__body 同处理） */
  scrollbar-gutter: stable;
}
.admin-drawer__foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  /* 窄屏收起时三枚按钮放不下会被 panel 的 overflow:hidden 裁掉最左一枚
     （2026-12-09 抽屉审计）——允许换行，且不参与 body 的高度分配。 */
  flex-wrap: wrap;
  flex: none;
  gap: var(--wf-space-2);
  padding: 10px 18px;
  border-top: 1px solid var(--mk-line);
  background: var(--mk-surface);
}
</style>
