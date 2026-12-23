<template>
  <div v-if="menuDefs.length" ref="rootEl" class="mk-cols">
    <button
      type="button"
      class="mk-btn mk-btn--sm mk-cols__trigger"
      :class="{ 'mk-cols__trigger--active': open }"
      :aria-expanded="open"
      aria-haspopup="true"
      aria-label="列设置：显示或隐藏表格列"
      title="列设置：显示 / 隐藏表格列"
      @click="open = !open"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <rect x="2" y="3" width="12" height="10" rx="1.5" />
        <path d="M6.4 3v10M9.6 3v10" />
      </svg>
      <span>列</span>
    </button>
    <div v-if="open" class="mk-cols__menu" role="group" aria-label="显示列" @click.stop>
      <div class="mk-cols__head">
        <span class="mk-cols__title">显示列</span>
        <span class="mk-cols__hint">{{ visibleCount }} / {{ menuDefs.length }}</span>
      </div>
      <label
        v-for="c in menuDefs"
        :key="c.key"
        class="mk-cols__item"
        :class="{
          'mk-cols__item--off': unavailableSet.has(c.key),
          'mk-cols__item--locked': lockedSet.has(c.key),
        }"
        :title="lockedSet.has(c.key) ? LOCKED_HINT : unavailableSet.has(c.key) ? UNAVAILABLE_HINT : c.title"
      >
        <input
          type="checkbox"
          :checked="lockedSet.has(c.key) || (!unavailableSet.has(c.key) && !hidden.has(c.key))"
          :disabled="lockedSet.has(c.key) || unavailableSet.has(c.key)"
          @change="toggle(c.key)"
        />
        <span>{{ c.label }}</span>
        <svg v-if="lockedSet.has(c.key)" class="mk-cols__lock" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <rect x="3.5" y="7" width="9" height="6" rx="1.4" />
          <path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" />
        </svg>
      </label>
      <!-- 「恢复默认」= 回到该页首访的默认集（不是一律全显）：
           像目标对话的「约束条件」、用户页的「选择框」本就默认收起，
           旧按钮写「恢复全部列」会把它们翻出来，与页面意图相反。 -->
      <button v-if="!isDefault" type="button" class="mk-cols__reset" @click="resetToDefault">恢复默认</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { localStorageSafe } from '@/utils/storage'

/**
 * 列显隐公共组件（P1-3）：卡片头「列」入口 + 勾选菜单 + localStorage 持久化。
 * 入口是中性线框小按钮 + 列图标，可见文案只有「列」，不带隐藏计数；可访问名与 title
 * 仍写全「列设置：显示或隐藏表格列」。
 * 用法：<MkCols :col-defs="[...]" storage-key="wf_xxx_hidden_cols" v-model:hidden="hiddenCols" />
 * 页面表头/行用 hidden.has('key') 控制 v-if。
 *
 * unavailable（P41「勾选即所见」）：页面按视口宽度强制收起、不随本菜单显隐的列 key。
 * 菜单里改为禁用 + 未勾选 + 悬停说明，不写入 hidden 集（视口变宽自动恢复可选）。
 *
 * locked（2026-11-29 五张列表统一）：主体标识列与操作列固定显示，菜单里勾选且禁用。
 * 只给 title 交代原因，不在菜单里写解释段落（2026-11-10 用户「没有意义，删除吧」）。
 * 旧本地配置里若藏着这些 key（历史上允许隐藏），读取时直接剔除。
 *
 * alwaysOn（R12）：常驻列（如虚拟学习者的批量选择框）始终显示，不进菜单、不计入「显示列 n / m」。
 * 旧本地配置里若藏着这些 key，读取时剔除；它不像 locked 那样在菜单里留一个禁用项。
 */
const props = defineProps<{
  colDefs: ReadonlyArray<{ key: string; label: string; title?: string }>
  storageKey: string
  /** 首次访问（本地尚无记录）时默认隐藏的列 key；已有记录则尊重用户配置 */
  defaultHidden?: ReadonlyArray<string>
  /** 当前视口下页面强制收起的列 key；缺省/空数组 = 无此行为 */
  unavailable?: ReadonlyArray<string>
  /** 始终显示、不可隐藏的列 key（主体标识列 / 操作列） */
  locked?: ReadonlyArray<string>
  /** 常驻列 key：始终显示、不进菜单、不计入显示列计数（不参与可切换列） */
  alwaysOn?: ReadonlyArray<string>
}>()
const hidden = defineModel<Set<string>>('hidden', { default: () => new Set<string>() })
const open = ref(false)
const rootEl = ref<HTMLElement | null>(null)

const UNAVAILABLE_HINT = '当前窗口宽度下自动收起，放大窗口后可在此开启'
const LOCKED_HINT = '固定列：始终显示'

const unavailableSet = computed(() => new Set(props.unavailable ?? []))
const lockedSet = computed(() => new Set(props.locked ?? []))
const alwaysOnSet = computed(() => new Set(props.alwaysOn ?? []))
/** 可切换列（常驻列不进菜单也不参与计数） */
const menuDefs = computed(() => props.colDefs.filter((c) => !alwaysOnSet.value.has(c.key)))
/** 菜单头「N / M」：真实可渲染的列数（固定列恒可见，强制收起的列不计入可见） */
const visibleCount = computed(
  () => menuDefs.value.filter((c) => lockedSet.value.has(c.key) || (!unavailableSet.value.has(c.key) && !hidden.value.has(c.key))).length
)

/** 默认集不允许包含固定列：否则「恢复默认」会制造一个不可见也删不掉的隐藏项 */
const defaultSet = computed(() => new Set((props.defaultHidden ?? []).filter((k) => !lockedSet.value.has(k) && !alwaysOnSet.value.has(k))))
/** 当前是否仍是「该页首访的默认集」——决定要不要出「恢复默认」 */
const isDefault = computed(() => {
  if (hidden.value.size !== defaultSet.value.size) return false
  for (const key of defaultSet.value) if (!hidden.value.has(key)) return false
  return true
})

/* 点击组件外部 / Esc 关闭菜单（此前只能再次点击入口关闭，菜单可长时间悬浮遮挡表格） */
function onDocMousedown(e: MouseEvent) {
  if (!open.value) return
  const root = rootEl.value
  if (root && e.target instanceof Node && !root.contains(e.target)) open.value = false
}
function onDocKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !open.value) return
  /* 拦下冒泡（2026-10-06 审核，与 useRowMenu.ts 既定做法同款）：列菜单若出现在
     抽屉/弹窗内，一次 Esc 会被 window 上的 useEscape LIFO 栈再关掉底层一层。
     当前调用方都在卡头（不在覆盖层内），但契约应与行内菜单一致。 */
  e.stopPropagation()
  open.value = false
}

onMounted(() => {
  try {
    const raw = localStorageSafe.getItem(props.storageKey)
    if (raw == null) {
      /* 首访：只有在给了 defaultHidden 时才覆盖 v-model 初值。
         若既无本地记录、也无 defaultHidden，不能拿空集覆盖页面传入的 v-model 初值
         （否则首访默认隐藏列永不生效，且 watch 会立刻把这枚空集写回 localStorage，
          把用户配置也一并钉死）。 */
      if (props.defaultHidden?.length) hidden.value = new Set(defaultSet.value)
    } else {
      const saved = JSON.parse(raw) as unknown
      if (Array.isArray(saved)) {
        hidden.value = new Set(
          saved.filter((x): x is string => typeof x === 'string' && !lockedSet.value.has(x) && !alwaysOnSet.value.has(x))
        )
      }
    }
  } catch { /* 隐私模式忽略 */ }
  /* 常驻列永不进 hidden：页面传入的初始 v-model 若带这些 key，也在此剔除 */
  if ([...hidden.value].some((k) => alwaysOnSet.value.has(k))) {
    hidden.value = new Set([...hidden.value].filter((k) => !alwaysOnSet.value.has(k)))
  }
  document.addEventListener('mousedown', onDocMousedown, true)
  document.addEventListener('keydown', onDocKeydown)
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocMousedown, true)
  document.removeEventListener('keydown', onDocKeydown)
})

watch(hidden, (s) => {
  try { localStorageSafe.setItem(props.storageKey, JSON.stringify([...s])) } catch { /* ignore */ }
}, { deep: true })

function toggle(key: string) {
  /* 常驻列 / 固定列 / 当前视口强制收起的列不可勾（复选框已 disabled，这里兜底程序化调用） */
  if (alwaysOnSet.value.has(key) || lockedSet.value.has(key) || unavailableSet.value.has(key)) return
  const next = new Set(hidden.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  hidden.value = next
}

function resetToDefault() {
  hidden.value = new Set(defaultSet.value)
}
</script>

<style scoped>
.mk-cols { position: relative; display: inline-flex; }
/* 触发器与工具条里的搜索框/筛选同一行盒：用中性线框小按钮，
   不再用纯蓝文字链（2026-11-29 五张列表统一）。
   高度不自持：触发器是 .mk-btn mk-btn--sm，随 --mk-ctrl-h 与同排 pill/下拉同比抬
   （原写死 min-height: 32px，2K/4K 下同排控件 40/46 时它仍是 32，卡头里独矮一头）。 */
.mk-cols__trigger { display: inline-flex; align-items: center; gap: 5px; }
.mk-cols__trigger svg {
  width: 14px;
  height: 14px;
  margin-right: 0;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linecap: round;
}
.mk-cols__trigger--active { border-color: var(--mk-blue); color: var(--mk-blue-text); }
.mk-cols__menu {
  position: absolute;
  right: 0;
  top: calc(100% + 4px);
  z-index: var(--mk-z-menu);
  min-width: 168px;
  max-height: min(70vh, 420px);
  overflow-y: auto;
  padding: 6px;
  display: grid;
  gap: 2px;
  background: var(--mk-surface);
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  box-shadow: var(--wf-shadow-overlay);
  transform-origin: top right;
  animation: mk-pop-in var(--wf-duration-fast) var(--wf-ease-out);
}
.mk-cols__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wf-space-3);
  margin-bottom: 2px;
  padding: 4px 8px 6px;
  border-bottom: 1px solid var(--mk-line);
}
.mk-cols__title { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-ink); }
.mk-cols__hint { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.mk-cols__item {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 6px 8px;
  border-radius: var(--wf-radius-sm);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
  transition: background var(--wf-duration-fast) var(--wf-ease-out);
}
.mk-cols__item:hover { background: var(--mk-graph-flow-bg); } /* #f0f5ff/暗#252627 的成对令牌，字面量+暗色覆写退役 */
/* 视口强制收起的列：禁用态（不撒谎的「不可勾」），悬停说明见 UNAVAILABLE_HINT */
.mk-cols__item--off { opacity: 0.55; cursor: default; }
.mk-cols__item--off:hover { background: transparent; }
.mk-cols__item--off input { cursor: default; }
/* 固定列：勾选 + 禁用 + 小锁，解释只在悬停 title 里 */
.mk-cols__item--locked { cursor: default; }
.mk-cols__item--locked:hover { background: transparent; }
.mk-cols__item--locked input { cursor: default; }
.mk-cols__lock {
  width: 11px;
  height: 11px;
  margin-left: auto;
  flex: 0 0 auto;
  fill: none;
  stroke: var(--mk-faint);
  stroke-width: 1.4;
  stroke-linecap: round;
}
.mk-cols__item input { accent-color: var(--mk-blue); }
.mk-cols__reset {
  margin-top: 4px;
  border: 0;
  background: transparent;
  padding: 6px 8px;
  border-radius: var(--wf-radius-sm);
  border-top: 1px dashed var(--mk-line);
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-blue-text);
  cursor: pointer;
  text-align: left;
}
.mk-cols__reset:hover { background: var(--mk-graph-hover-bg); } /* #eff6ff/暗#252627 的成对令牌，字面量+暗色覆写退役 */
</style>
