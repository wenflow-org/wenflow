<template>
  <!-- 模型选择器（2026-10-20 走查：借鉴 OpenRouter / LiteLLM / Dify 的做法）。
       此前路由与 Skill 运行时都是「手填模型 ID + datalist」，运营必须记得住 id 才能配；
       成熟产品的共同形态是：可搜索、按供应商分组、每行带层级与能力徽标、价格可见。
       本组件只管选择与展示；「不单独指定、用平台默认」由 allowInherit 提供一条显式选项，
       不再依赖空输入框的隐含语义。 -->
  <div ref="rootEl" class="mk-mp" :class="{ 'mk-mp--open': open, 'mk-mp--up': openUp, 'mk-mp--disabled': disabled, 'mk-mp--compact': compact }">
    <button
      v-bind="$attrs"
      type="button"
      class="mk-mp__control"
      :disabled="disabled"
      :aria-expanded="open"
      aria-haspopup="listbox"
      :title="controlTitle"
      @click="toggle"
    >
      <span class="mk-mp__value mono" :class="{ 'mk-mp__value--empty': !modelValue }">{{ displayText }}</span>
      <!-- 有值时可清除：× 顶替 ▾，同一条控件上只留一个入口（2026-12-09 用户「又是下拉又是x，
           可调强度那是通过 UI 实现的，加这种说明文字，没必要」——前一句说的是这枚双图标，
           后一句说的是选项行里的「（可调强度）」）。与 AdminFilterSelect 的 showClear 同一处理。 -->
      <ChevronDown v-if="!showClear" :size="14" class="mk-mp__chev" aria-hidden="true" />
    </button>
    <!-- 清除钮必须与主按钮平级：嵌在 button 里是非法交互元素；而外层 <label> 会把整块点击
         转给第一个可标注的子控件——放进来那次，点选择器等于点了清除。 -->
    <button
      v-if="showClear"
      type="button"
      class="mk-mp__clear"
      aria-label="清除"
      @click.stop="clear"
    ><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>

    <Teleport to="body">
    <div v-if="open" ref="popEl" class="mk-mp__pop mk-mp__pop--fixed" :style="popStyle">
      <input
        ref="searchEl"
        v-model="query"
        type="text"
        class="mk-mp__search"
        placeholder="搜索模型、供应商，或直接输入模型 ID"
        autocomplete="off"
        @keydown="onKeydown"
      />
      <div ref="listEl" class="mk-mp__list" role="listbox" aria-label="可选模型">
        <template v-for="row in rows" :key="row.key">
          <div v-if="row.kind === 'group'" class="mk-mp__group">
            <span>{{ row.label }}</span>
            <!-- 单价单位（2026-12-05 走查）：行尾只有「入 0.3 / 出 1.2」没有单位，
                 读者不知道是每千 token 还是每百万 token。挂分组头右侧一次，不逐行复读。 -->
            <em class="mk-mp__group-unit">USD / 1M tokens</em>
          </div>
          <button
            v-else
            type="button"
            class="mk-mp__opt"
            :class="{
              'is-active': row.index === activeIndex,
              'is-selected': row.opt.value === modelValue
            }"
            role="option"
            :aria-selected="row.opt.value === modelValue"
            @click="choose(row.opt)"
            @mousemove="activeIndex = row.index"
          >
            <span class="mk-mp__opt-main">
              <span class="mk-mp__id mono">{{ row.opt.value || row.opt.label }}</span>
              <span v-if="row.opt.value && row.opt.label && row.opt.label !== row.opt.value" class="mk-mp__opt-label">{{ row.opt.label }}</span>
              <span v-if="row.opt.note" class="mk-mp__opt-note">{{ row.opt.note }}</span>
            </span>
            <span class="mk-mp__meta">
              <span class="mk-mp__tags">
                <!-- 2026-12-05 走查：「思考」与「强度」原先是两枚标签，同一件事被拆成两个能力，
                     与页面上「支持思考 · 视觉」的口径也对不上。合并成一枚，挡位进 title。
                     2026-12-09 用户「可调强度那是通过 UI 实现的，加这种说明文字，没必要」：
                     标签只留能力名，可调强度由下面的挡位选择器自己表达，不再写在标签里。 -->
                <span
                  v-if="row.opt.thinking"
                  class="mk-badge mk-badge--muted"
                  :title="row.opt.efforts?.length ? `支持思考模式，可调强度：${row.opt.efforts.join(' / ')}` : '支持思考模式'"
                >思考</span>
                <span v-else-if="row.opt.efforts?.length" class="mk-badge mk-badge--muted" :title="`支持推理强度：${row.opt.efforts.join(' / ')}`">强度</span>
                <span v-if="row.opt.vision" class="mk-badge mk-badge--muted" title="支持图片输入">视觉</span>
              </span>
              <span v-if="priceText(row.opt)" class="mk-mp__price mono" title="单价单位：USD / 1M tokens">{{ priceText(row.opt) }}</span>
            </span>
          </button>
        </template>
        <div v-if="!optionRows.length" class="mk-mp__empty">
          {{ allowCustom && query.trim() ? '列表里没有这个模型' : '没有匹配的模型' }}
        </div>
      </div>
    </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
/**
 * MkModelPicker：可搜索的模型选择器（原语）。
 *
 * 设计依据（2026-10-20 外部调研）：
 * - OpenRouter：模型（能力契约）与通道（谁提供）两层分开表达，选择时要能看见供应商；
 * - LiteLLM / Dify：模型从注册表里挑，而不是让运营背 id；「默认模型」是显式的一档；
 * - Azure AI Foundry：每个部署行都带配额/能力读数，选择与核对在同一视线内。
 *
 * 行为约定：
 * - 未选项由 allowInherit 提供「继承…」一行，空输入不再承担继承语义；
 * - allowCustom 允许把搜索词直接当模型 ID 提交（别名、聚合网关 id 等注册表外的合法值）。
 * （2026-11-04 撤掉 tier 的展示与「层级不同」标注：目录里的 chat / reasoning 是模型分类，
 *   不是选择器要让运营做的决定；平台只有一档默认，长不长思考由调用方的思考模式决定。）
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ChevronDown } from 'lucide-vue-next'
import { resolveVisualScale, visualViewportHeight } from '@/utils/zoom'

export interface MkModelOption {
  /** 模型 ID 或逻辑别名；空字符串 = 继承 */
  value: string
  label?: string
  /** 目录里的模型分类（chat / reasoning）：只作数据，选择器不再展示，也不据此过滤 */
  tier?: string
  /** 分组名（缺省用 providerName，再缺省归到「模型」） */
  group?: string
  providerId?: string
  providerName?: string
  thinking?: boolean
  /** 这台模型声明的推理强度挡位；空/缺省 = 不支持该字段 */
  efforts?: string[]
  vision?: boolean
  priceIn?: number | null
  priceOut?: number | null
  /** 行内补充说明（如「别名指向」） */
  note?: string
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: MkModelOption[]
    placeholder?: string
    /** 展示「继承」行；选中即清空值 */
    allowInherit?: boolean
    inheritLabel?: string
    /** 允许把搜索词当模型 ID 提交 */
    allowCustom?: boolean
    /** 不可选的模型 ID（主模型、已选备用） */
    exclude?: string[]
    disabled?: boolean
    /** 紧凑档：取工具条档 --mk-ctrl-h（弹层内自动取表单档 --mk-field-h），
     *  与 `.mk-input` / `.mk-select` 同排时不再高出一头 */
    compact?: boolean
  }>(),
  {
    placeholder: '选择模型',
    allowInherit: false,
    inheritLabel: '用平台默认模型',
    allowCustom: true,
    exclude: () => [],
    disabled: false,
    compact: false
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

defineOptions({ inheritAttrs: false })

const rootEl = ref<HTMLElement | null>(null)
const searchEl = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)
const popEl = ref<HTMLElement | null>(null)
/** fixed 定位的候选层：卡片与滚动容器普遍 overflow:hidden，绝对定位会被卡片边缘裁掉 */
const popPos = ref<{ left: number; width: number; top?: number; bottom?: number }>({ left: 0, width: 430 })
/** 候选层 Teleport 到 body（不在 zoom 子树里）：用自身 zoom 还原页面视觉比例，
    坐标先按缩放折回，再由 zoom 放大回触发框的视觉位置。 */
const popZoom = ref(1)
const popStyle = computed(() => {
  const p = popPos.value
  return {
    left: `${p.left}px`,
    width: `${p.width}px`,
    ...(p.top != null ? { top: `${p.top}px` } : {}),
    ...(p.bottom != null ? { bottom: `${p.bottom}px` } : {}),
    zoom: String(popZoom.value)
  }
})

function place(): void {
  const rect = rootEl.value?.getBoundingClientRect()
  if (!rect) return
  /* rect / clientX 是视觉 px，弹层在 body（不随页面 zoom）：自身带 zoom，
     所以 left/top/width 先按缩放折回，再由 zoom 放大回视觉位置。 */
  const zoom = resolveVisualScale(rootEl.value) || 1
  popZoom.value = zoom
  const vw = window.innerWidth
  const vh = visualViewportHeight()
  const width = Math.min(Math.max(rect.width, 430), Math.max(320, vw - 32)) / zoom
  const below = vh - rect.bottom
  openUp.value = below < 320 && rect.top > below
  const left = Math.max(16, Math.min(rect.left, vw - width * zoom - 16)) / zoom
  popPos.value = openUp.value
    ? { left, width, bottom: (vh - rect.top + 5) / zoom }
    : { left, width, top: (rect.bottom + 5) / zoom }
}
const open = ref(false)
/** 候选层向上展开：控件贴近视口底部时向下会被裁掉（Skill 运行时的模型字段就在折线附近） */
const openUp = ref(false)
const query = ref('')
const activeIndex = ref(-1)

const selectedMeta = computed(() => props.options.find((o) => o.value === props.modelValue) ?? null)
const displayText = computed(() => {
  if (props.modelValue) return props.modelValue
  return props.allowInherit ? props.inheritLabel : props.placeholder
})
/** 有值且可用 → 右侧只留清除 ×（▾ 让位）：两个同权入口并排会被读成「两个动作」。
 *  与 AdminFilterSelect 的 showClear 同一判据。 */
const showClear = computed(() => !!props.modelValue && !props.disabled)
/** 关闭态只显示模型 ID（长 ID 在窄列里会被显示名挤成省略号）；显示名进 title 与候选行 */
const controlTitle = computed(() => {
  if (!props.modelValue) return displayText.value
  const label = selectedMeta.value?.label
  return label && label !== props.modelValue ? `${props.modelValue} · ${label}` : props.modelValue
})

function priceText(o: MkModelOption): string {
  const hasIn = typeof o.priceIn === 'number'
  const hasOut = typeof o.priceOut === 'number'
  if (!hasIn && !hasOut) return ''
  return `入 ${hasIn ? o.priceIn : '—'} / 出 ${hasOut ? o.priceOut : '—'}`
}

/** 过滤后的候选（继承行不参与过滤，始终置顶） */
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  const excluded = new Set(props.exclude)
  return props.options.filter((o) => {
    if (!o.value || excluded.has(o.value)) return false
    if (!q) return true
    return [o.value, o.label, o.providerName, o.group]
      .some((v) => typeof v === 'string' && v.toLowerCase().includes(q))
  })
})

type Row =
  | { kind: 'group'; label: string; key: string }
  | { kind: 'option'; opt: MkModelOption; index: number; key: string }

/** 扁平行 + 分组头；键盘导航只走 option 行 */
const rows = computed<Row[]>(() => {
  const out: Row[] = []
  const q = query.value.trim()
  let optionIndex = 0
  const pushOption = (opt: MkModelOption) => {
    out.push({ kind: 'option', opt, index: optionIndex, key: `o-${optionIndex}-${opt.value}` })
    optionIndex += 1
  }
  if (props.allowInherit) pushOption({ value: '', label: props.inheritLabel })
  let lastGroup = ''
  for (const opt of filtered.value) {
    const group = opt.group || opt.providerName || '模型'
    if (group !== lastGroup) {
      out.push({ kind: 'group', label: group, key: `g-${group}-${out.length}` })
      lastGroup = group
    }
    pushOption(opt)
  }
  // 只有候选全被过滤掉时才提供「按输入使用」：有命中时再补一行同词条，只是噪音
  if (props.allowCustom && q && filtered.value.length === 0 && !props.exclude.includes(q)) {
    pushOption({ value: q, label: '按输入的模型 ID 使用', note: '注册表外的值' })
  }
  return out
})

const optionRows = computed(() => rows.value.filter((r): r is Extract<Row, { kind: 'option' }> => r.kind === 'option'))

function openList(): void {
  if (props.disabled) return
  open.value = true
  query.value = ''
  // 没有当前值时先不预激活：第一次 ↓ 应落在第一行，而不是跳过它
  const selected = optionRows.value.findIndex((r) => r.opt.value === props.modelValue)
  activeIndex.value = selected >= 0 ? optionRows.value[selected].index : -1
  place()
  void nextTick(() => {
    if (listEl.value) listEl.value.scrollTop = 0
    searchEl.value?.focus()
  })
}

function close(): void {
  open.value = false
  query.value = ''
  activeIndex.value = -1
}

function toggle(): void {
  if (open.value) close()
  else openList()
}

function choose(opt: MkModelOption): void {
  emit('update:modelValue', opt.value)
  close()
}

function clear(): void {
  emit('update:modelValue', '')
}

function move(delta: number): void {
  if (!optionRows.value.length) return
  const current = optionRows.value.findIndex((r) => r.index === activeIndex.value)
  const next = current < 0 ? 0 : (current + delta + optionRows.value.length) % optionRows.value.length
  activeIndex.value = optionRows.value[next].index
}

function onKeydown(e: KeyboardEvent): void {
  // 弹层内的按键不回传给页面：后台的 Esc 是「关闭二级页」，在这里按 Esc 只应收起候选
  if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); move(1) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); move(-1) }
  else if (e.key === 'Enter') {
    e.preventDefault()
    e.stopPropagation()
    const hit = optionRows.value.find((r) => r.index === activeIndex.value)
    if (hit) choose(hit.opt)
  } else if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    close()
  }
}

function onDocDown(e: MouseEvent): void {
  const t = e.target as Node
  if (rootEl.value?.contains(t) || popEl.value?.contains(t)) return
  close()
}

/** 页面滚动会让 fixed 候选层脱离控件：重新贴回控件（候选层内部的滚动不算） */
function onScroll(e: Event): void {
  const t = e.target as Node | null
  if (t && popEl.value?.contains(t)) return
  if (open.value) place()
}

watch(open, (v) => {
  if (v) {
    document.addEventListener('mousedown', onDocDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    window.visualViewport?.addEventListener('resize', onScroll)
  } else {
    document.removeEventListener('mousedown', onDocDown)
    window.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', onScroll)
    window.visualViewport?.removeEventListener('resize', onScroll)
  }
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocDown)
  window.removeEventListener('scroll', onScroll, true)
  window.removeEventListener('resize', onScroll)
  window.visualViewport?.removeEventListener('resize', onScroll)
})
</script>

<style scoped>
.mk-mp { position: relative; min-width: 0; }
.mk-mp__control {  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  width: 100%;
  /* 表单档（2026-12-09）：此前写死 40——同排的 .mk-input / .mk-field__input 是
     --mk-field-h（38 / 2560 档 46 / 4K 档 52），基准差 2px，到 4K 差出 12px。
     高度与输入框同源，档位抬升时一起抬。 */
  min-height: var(--mk-field-h);
  padding: 9px 38px 9px 11px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface);
  color: var(--mk-ink);
  font: inherit;
  font-size: var(--mk-fs-body);
  text-align: left;
  cursor: pointer;
}
.mk-mp__control:hover { background: var(--mk-surface-2); }.mk-mp__control:focus-visible { border-color: var(--mk-blue); box-shadow: var(--mk-focus-ring); outline: none; }
/* 展开态（2026-12-05 走查）：原先这里也挂整圈焦点环，而弹层里的搜索框本来就有自己的焦点环，
   两圈饱和蓝同时亮起像「挂了两个 focus」。展开时外层只留 1px 细边表示「它正开着」，
   焦点环交给真正的输入焦点（内层搜索框）。 */
.mk-mp--open .mk-mp__control { border-color: var(--mk-blue); box-shadow: none; }
.mk-mp__control:disabled { opacity: 0.55; cursor: not-allowed; }
/* 紧凑档：工具条里与 .mk-pill / .mk-filter__input 并排（批量套用行、设置表单）。
   高度取令牌（2026-12-09 用户「输入框搜索框大小都不一样」）：此前写死 32，
   2560 档工具条抬到 40 时它还停在 32，同一行里比邻居矮 8px。 */
.mk-mp--compact .mk-mp__control { min-height: var(--mk-ctrl-h); padding: 6px 32px 6px 9px; font-size: var(--mk-fs-micro); }
/* 弹层内的表单行一律表单档——与 mk-select.css 的 `.mk-modal__panel .mk-select` 同判例：
   弹层里选模型这类控件旁边就是 .mk-input（--mk-field-h），紧凑档是工具条语汇，
   放进表单行会矮一头。 */
.mk-modal__panel .mk-mp--compact .mk-mp__control { min-height: var(--mk-field-h); }
.mk-mp--compact .mk-mp__clear { right: 32px; font-size: var(--mk-fs-micro); }
.mk-mp__value { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mk-mp__value--empty { color: var(--mk-faint); font-family: inherit; }
/* × 落在 ▾ 原来的槽位上（控件 padding-right 38；紧凑档 32）：两者互斥显示，
   位置一致才不会在「选了/没选」之间跳一下。 */
.mk-mp__clear {
  position: absolute;
  top: 50%;
  right: 38px;
  transform: translateY(-50%);
  padding: 0 2px;
  border: 0;
  background: none;
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  cursor: pointer;
}
.mk-mp__clear:hover { color: var(--mk-ink); }
.mk-mp__chev { flex: none; margin-left: auto; color: var(--mk-faint); }

.mk-mp__pop {
  position: fixed;
  z-index: 1200;
  /* 宽度由 place() 按控件宽度与视口计算（最小 430：候选行要放 ID + 徽标 + 单价） */
  display: grid;
  gap: var(--wf-space-2);
  padding: 8px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface);
  box-shadow: var(--wf-shadow-overlay);
}
.mk-mp__search {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface-2);
  color: var(--mk-ink);
  font: inherit;
  font-size: var(--mk-fs-body);
  outline: none;
}
/* 输入族统一：蓝边 + ring 是唯一一圈，屏蔽全局 :focus-visible outline 的双环 */
.mk-mp__search:focus { outline: none; border-color: var(--mk-blue); box-shadow: var(--mk-focus-ring); }
.mk-mp__list { max-height: 320px; overflow-y: auto; display: grid; gap: 2px; }
.mk-mp__group {
  padding: 6px 8px 2px;
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.04em;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wf-space-2);
}
/* 单价单位：比分组名再轻一档、不加大写间距——它是量纲注脚，不是第二个分组名 */
.mk-mp__group-unit {
  font-style: normal;
  font-weight: 400;
  letter-spacing: 0;
  color: var(--mk-faint);
  opacity: 0.75;
  font-family: var(--mk-mono, ui-monospace, monospace);
}
.mk-mp__opt {
  display: grid;
  gap: 2px;
  width: 100%;
  padding: 7px 8px;
  border: 0;
  border-radius: var(--wf-radius-sm);
  background: transparent;
  color: var(--mk-ink);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.mk-mp__opt.is-active { background: var(--mk-surface-2); }
.mk-mp__opt.is-selected { box-shadow: inset 2px 0 0 var(--mk-blue); }
.mk-mp__opt-main { display: flex; align-items: baseline; gap: var(--wf-space-2); min-width: 0; flex-wrap: wrap; }
.mk-mp__id { font-size: var(--mk-fs-body); overflow-wrap: anywhere; }
.mk-mp__opt-label { color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.mk-mp__opt-note { color: var(--mk-amber); font-size: var(--mk-fs-micro); }
.mk-mp__meta { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2); }
.mk-mp__tags { display: inline-flex; align-items: center; gap: var(--wf-space-1); flex-wrap: wrap; }
.mk-mp__price { color: var(--mk-muted); font-size: var(--mk-fs-micro); white-space: nowrap; }
.mk-mp__empty { padding: 14px 8px; color: var(--mk-faint); font-size: var(--mk-fs-micro); text-align: center; }
@media (max-width: 720px) {
  .mk-mp__pop { width: 100%; max-width: none; }
  .mk-mp__price { display: none; }
}
</style>
