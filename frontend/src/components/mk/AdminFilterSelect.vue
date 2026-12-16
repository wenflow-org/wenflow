<template>
  <!-- 后台统一筛选下拉（2026-12-03）：
       胶囊触发器 + 自绘 listbox。与 MkPillSelect 同一套 useListbox 行为，
       视觉上补齐「主副字阶 / 状态圆点 / 命中计数 / 分组细线 / 激活清除」五件事。 -->
  <div ref="rootEl" class="mk-pillselect-wrap afs">
    <button
      ref="triggerEl"
      type="button"
      class="mk-pill mk-pillselect afs__trigger"
      :class="{
        'mk-pill--active': active,
        'mk-pillselect--open': open,
        'mk-pillselect--has-clear': showClear,
      }"
      role="combobox"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="menuId"
      :aria-activedescendant="open && activeIndex >= 0 ? optionId(activeIndex) : undefined"
      :aria-label="ariaLabel || label || currentLabel"
      :data-value="modelValue"
      :title="currentLabel"
      @click="toggleMenu"
      @keydown="onTriggerKeydown"
      @keydown.delete="onClearKeydown"
      @keydown.backspace="onClearKeydown"
    >
      <span v-if="label" class="mk-pillselect__k">{{ label }}</span>
      <span class="mk-pillselect__pick">
        <span class="mk-pillselect__txt" :class="{ mono }" aria-hidden="true">{{ currentLabel }}</span>
        <ChevronDown v-if="!showClear" :size="12" :stroke-width="2" aria-hidden="true" />
      </span>
    </button>
    <!-- 清除按钮是触发器的兄弟节点（不能把 button 嵌进 button）：
         绝对定位到胶囊右缘，替换 ▾ 的位置；键盘可 Tab 到它。 -->
    <button
      v-if="showClear"
      type="button"
      class="afs__clear"
      aria-label="清除筛选"
      title="清除筛选"
      @click.stop="clear"
    >
      <X :size="12" :stroke-width="2.2" aria-hidden="true" />
    </button>

    <Teleport to="body">
      <ul
        v-show="open"
        :id="menuId"
        ref="menuEl"
        class="mk-listbox-pop mk-pillselect__menu afs__menu"
        :style="popStyle"
        role="listbox"
        :aria-label="ariaLabel || label"
      >
        <li
          v-for="(o, i) in options"
          :id="optionId(i)"
          :key="o.value"
          :data-value="o.value"
          class="mk-listbox-opt afs__opt"
          :class="{
            'is-active': i === activeIndex,
            'is-selected': o.value === modelValue,
            'afs__opt--divider': o.dividerBefore,
            'afs__opt--zero': o.count === 0,
          }"
          role="option"
          :aria-selected="o.value === modelValue"
          @mouseenter="activeIndex = i"
          @click="choose(o)"
        >
          <span class="afs__opt-main">
            <span
              v-if="o.tone"
              class="afs__dot"
              :class="`afs__dot--${o.tone}`"
              aria-hidden="true"
            ></span>
            <span class="mk-listbox-opt__text">
              <span class="mk-listbox-opt__label" :title="o.hint ? `${o.label}：${o.hint}` : o.label">{{ o.label }}</span>
              <span v-if="o.hint" class="mk-listbox-opt__hint">{{ o.hint }}</span>
            </span>
          </span>
          <span class="afs__opt-tail">
            <span v-if="typeof o.count === 'number'" class="afs__count">{{ o.count }}</span>
            <Check v-if="o.value === modelValue" :size="13" :stroke-width="2.2" aria-hidden="true" />
          </span>
        </li>
      </ul>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Check, ChevronDown, X } from 'lucide-vue-next'
import { useListbox } from './useListbox'
import type { FilterOption } from './adminFilterSelect'

/**
 * 后台统一筛选下拉。
 *
 * 用法：
 *   <AdminFilterSelect v-model="status" label="状态" :options="statusOptions" :active="!!status" />
 *
 * 纪律：
 * - 只在卡头工具条里用；表单字段仍走 MkSelect。
 * - `active` 由调用方按默认值算；激活时触发器右侧出现清除 ×。
 * - 计数由调用方给，组件不猜；不传则不渲染计数列。
 */
const props = withDefaults(defineProps<{
  modelValue: string
  /** 触发器里的维度名（「状态」「时间范围」…）。**页头动作区传空**：
   *  按钮本身已经显示当前值，再挂一个维度名前缀会把那一排控件挤满，
   *  也会让「近 7 天」读成「时间范围 近 7 天」这种表单项口吻（2026-12-05 成本页判例）。 */
  label?: string
  options: ReadonlyArray<FilterOption>
  active?: boolean
  ariaLabel?: string
  mono?: boolean
  /** 激活时是否给一键清除入口（默认给）。 */
  clearable?: boolean
}>(), { label: '', active: false, ariaLabel: '', mono: false, clearable: true })

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const currentLabel = computed(
  () => props.options.find((o) => o.value === props.modelValue)?.label ?? ''
)

/** 清除目标：优先 value='' 的「全部」，其次 label='全部' 的项；
 *  没有默认项的维度不给 ×，避免清成一个非法值。 */
const defaultOption = computed(
  () => props.options.find((o) => o.value === '') ?? props.options.find((o) => o.label === '全部')
)
const showClear = computed(
  () => props.clearable
    && props.active
    && !!defaultOption.value
    && props.modelValue !== defaultOption.value.value
)

const {
  open,
  popStyle,
  activeIndex,
  rootEl,
  triggerEl,
  menuEl,
  menuId,
  optionId,
  toggleMenu,
  choose,
  closeMenu,
  onTriggerKeydown,
} = useListbox(
  () => props.options,
  (o) => o.value === props.modelValue,
  (o) => emit('update:modelValue', o.value),
  { minMenuWidth: 260 }
)

function clear() {
  if (!defaultOption.value) return
  emit('update:modelValue', defaultOption.value.value)
  closeMenu()
  triggerEl.value?.focus()
}
/** Delete/Backspace = 清除当前筛选（只在真有清除目标时拦截按键）。 */
function onClearKeydown(e: KeyboardEvent) {
  if (!showClear.value) return
  e.preventDefault()
  e.stopPropagation()
  clear()
}
</script>

<style scoped>
/* 弹层：比通用 listbox 略宽，容纳「标题 + 解释 + 计数」三列。 */
.afs__menu {
  min-width: 260px;
  max-width: 340px;
  padding: 4px;
}

/* 触发胶囊：展开但未筛时只把边框点亮，值保持深灰——避免「还没筛就整颗变蓝」。
   悬停规则会把值染蓝，这里在 open 态明确压回 ink。 */
.afs__trigger.mk-pillselect--open {
  border-color: var(--mk-blue);
}
.afs__trigger.mk-pillselect--open:not(.mk-pill--active) .mk-pillselect__pick > .mk-pillselect__txt {
  color: var(--mk-ink);
}
.afs__trigger.mk-pillselect--has-clear .mk-pillselect__pick > svg {
  display: none;
}
.afs__clear {
  position: absolute;
  /* 桌面命中区：16px 清除按钮补到 24px；right 同比收 4px，圆心不动 */
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: var(--wf-radius-xs);
  background: transparent;
  color: var(--mk-pill-active-fg);
  cursor: pointer;
  isolation: isolate;
}
/* 悬停底色仍只铺原来的 16px 方块，避免命中区扩大后视觉块变重 */
.afs__clear::before {
  content: '';
  position: absolute;
  inset: 4px;
  z-index: -1;
  border-radius: var(--wf-radius-xs);
  background: transparent;
}
.afs__clear:hover::before {
  background: color-mix(in srgb, var(--mk-blue) 12%, transparent);
}
.afs__clear:focus-visible {
  outline: 2px solid var(--mk-blue);
  outline-offset: 1px;
}

/* 选项行：主标题 13/600 深色，解释 12/400 浅灰，主副紧贴 2px；
   行与行之间用 8px 内衬拉开，hover 铺浅底圆角块。 */
.afs__opt {
  align-items: flex-start;
  gap: var(--wf-space-3);
  padding: 8px 10px;
  white-space: normal;
  border-radius: var(--wf-radius-sm);
}
.afs__opt.is-active {
  background: var(--mk-btn-hover-bg);
  color: var(--mk-ink);
}
.afs__opt-main {
  display: flex;
  align-items: flex-start;
  gap: var(--wf-space-2);
  min-width: 0;
}
.afs__opt .mk-listbox-opt__text {
  gap: 2px;
  min-width: 0;
}
.afs__opt .mk-listbox-opt__label {
  font-size: var(--mk-admin-fs-body);
  font-weight: 600;
  color: var(--mk-ink);
  line-height: 1.35;
}
.afs__opt.is-selected .mk-listbox-opt__label {
  color: var(--mk-blue-text);
}
.afs__opt .mk-listbox-opt__hint {
  margin-top: 2px;
  font-size: var(--mk-admin-fs-aux);
  font-weight: 400;
  color: var(--mk-faint);
  line-height: 1.35;
  white-space: normal;
}

/* 状态圆点：只编码档位，不替代文字。 */
.afs__dot {
  width: 6px;
  height: 6px;
  margin-top: 5px;
  flex: none;
  border-radius: 50%;
  background: var(--mk-faint);
}
.afs__dot--ok { background: var(--mk-green); }
.afs__dot--warn { background: var(--mk-amber); }
.afs__dot--bad { background: var(--mk-red); }
.afs__dot--muted { background: var(--mk-faint); }

.afs__opt-tail {
  display: flex;
  align-items: center;
  gap: var(--wf-space-1);
  flex: none;
  padding-top: 1px;
}
.afs__count {
  min-width: 24px;
  text-align: right;
  font-size: var(--mk-admin-fs-aux);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--mk-muted);
}
.afs__opt.is-selected .afs__count {
  color: var(--mk-blue-text);
}
/* 0 命中项整行退暗：运营一眼看出今天没有这一档，不用点开再发现空表。
   2026-12-13 对比度复核：.45 把仍可点选的选项文字压到 2.66:1，改为 .72（≈5.5:1）；
   键盘 active 项再抬到 .88，焦点位置始终比其余 0 计选项清楚。 */
.afs__opt--zero { opacity: 0.72; }
.afs__opt--zero.is-active { opacity: 0.88; }

/* 分组细线：画在行内，不占额外 DOM 节点，键盘 activeIndex 不受影响。 */
.afs__opt--divider {
  position: relative;
  margin-top: 4px;
}
.afs__opt--divider::before {
  content: '';
  position: absolute;
  top: 0;
  left: 10px;
  right: 10px;
  height: 1px;
  background: var(--mk-line);
}
</style>
