<template>
  <component
    :is="collapsible ? 'details' : 'div'"
    class="mk-distband"
    :class="{ 'mk-distband--card mk-card': card, 'mk-distband--fold': collapsible }"
    :open="collapsible && defaultOpen ? true : undefined"
  >
    <component
      :is="collapsible ? 'summary' : 'div'"
      v-if="collapsible || title || sub"
      class="mk-distband__head"
      :class="{ 'mk-card__head': card, 'mk-section__summary': collapsible }"
    >
      <span v-if="title" class="mk-distband__title" :class="{ 'mk-card__title': card }">{{ title }}</span>
      <span v-if="sub" class="mk-distband__sub" :class="{ 'mk-card__meta': card }">{{ sub }}</span>
    </component>
    <div class="mk-distband__cardbody">
      <div class="stageband mk-distband__band" role="group" :aria-label="ariaLabel || title || '状态分布'">
        <!-- 分段条是装饰层（2026-10-06 审核 #194）：此前每段 role=button + tabindex=0，
             与下方图例按钮渲染同一批桶 → 同一个桶两个 Tab 停靠点，n 个桶要穿 2n 次 Tab，
             且分段无可访问名（只有 title）。键盘选中收敛到图例按钮，分段只保留鼠标点击。 -->
        <template v-for="b in bins" :key="b.key">
          <span
            v-if="b.n > 0"
            class="mk-distband__seg"
            :class="{ 'mk-distband__seg--on': activeKey === b.key }"
            :style="{ width: widthOf(b), background: b.tone }"
            :title="segTitle(b)"
            @click="emit('select', b.key)"
          ></span>
        </template>
      </div>
      <div class="stageband__legend">
        <button
          v-for="b in bins"
          :key="b.key"
          type="button"
          class="sbl sbl--link"
          :class="{ 'sbl--on': activeKey === b.key }"
          :title="segTitle(b)"
          @click="emit('select', b.key)"
        >
          <span class="sbl__sw" :style="{ background: b.tone }" aria-hidden="true"></span>
          <span class="sbl__name">{{ b.label }}</span>
          <span class="sbl__n">{{ b.n }}</span>
        </button>
      </div>
    </div>
  </component>
</template>

<script setup lang="ts">
/** 贴表分布条（2026-10-04 教学组标准件，学习状态页 confBand 升格共享）：
 *  宏观切片紧贴数据行（邻近原则）——分段与图例均可点击下钻筛选下方表格，再点取消。
 *  分段条数不藏悬停（图例恒显计数，含 0 值档；非零才出段）；
 *  偏态保护：非零段宽度下限 minPercent%（默认 3）+ min-width 14px，1 人也露出可点色标。 */
export interface MkDistBin {
  key: string
  label: string
  n: number
  /** CSS 颜色值（var(--mk-*) 或字面量） */
  tone: string
  /** 组内合并口径等补充说明，追加在悬停 title 里 */
  hint?: string
}

const props = withDefaults(
  defineProps<{
    bins: MkDistBin[]
    /** 当前下钻命中的 bin key（null = 全量） */
    activeKey?: string | null
    title?: string
    sub?: string
    /** 悬停/图例计数单位：人 / 条 / 位 */
    unit?: string
    ariaLabel?: string
    minPercent?: number
    /** 卡装（2026-10-05 用户拍板「单独用个卡片包一下」，判例=原型 renderSessions/renderPaths
     *  的独立分布卡）：true 时套 mk-card 壳，标题/口径升入 mk-card__head，分段+图例进卡体。
     *  页面级摆放用 card，裸条模式保留给嵌在卡内的场景 */
    card?: boolean
    /** 可折叠（2026-10-14 用户：学习状态页置信度分布「做成可以折叠展开的区域，默认折叠」）。
     *  头改成 <summary>（复用共享 .mk-section__summary 的 ▸ 指示与键盘行为）、卡体收进 <details>；
     *  折叠态仍露出标题与口径副文，展开才见分段与图例。默认关——其余五处调用方（教学会话 /
     *  目标对话 / 记忆复习 / 学习路径 / 虚拟学习者运行条）不受影响 */
    collapsible?: boolean
    /** 可折叠时的初始展开态（仅 collapsible 生效）。默认折叠；只作初始值，之后由原生 details 管状态 */
    defaultOpen?: boolean
  }>(),
  { activeKey: null, title: '', sub: '', unit: '条', ariaLabel: '', minPercent: 3, card: false, collapsible: false, defaultOpen: false }
)

const emit = defineEmits<{ (e: 'select', key: string): void }>()

function widthOf(b: MkDistBin): string {
  const total = props.bins.reduce((s, x) => s + x.n, 0) || 1
  return `${Math.max((b.n / total) * 100, props.minPercent)}%`
}
function segTitle(b: MkDistBin): string {
  return `${b.label}：${b.n} ${props.unit}${b.hint ? ' · ' + b.hint : ''} · 点击${props.activeKey === b.key ? '取消' : '只看'}`
}
</script>

<style scoped>
.mk-distband { display: grid; gap: var(--wf-space-2); }
.mk-distband__head { display: flex; align-items: baseline; gap: var(--wf-space-2); flex-wrap: wrap; }
.mk-distband__title { font-weight: 700; font-size: var(--mk-fs-emphasis); color: var(--mk-ink); }
.mk-distband__sub { color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.mk-distband__band { height: 16px; }
.mk-distband__seg {
  cursor: pointer;
  min-width: 14px;
  transition: filter var(--wf-duration-normal) var(--wf-ease-out), box-shadow var(--wf-duration-normal) var(--wf-ease-out);
}
.mk-distband__seg:hover { filter: brightness(1.08); }
.mk-distband__seg--on { box-shadow: inset 0 0 0 2px var(--mk-surface), 0 0 0 1px var(--mk-ink); }
.mk-distband__seg:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; }
/* stageband__legend 全局有 margin-top:14px；组件用 grid gap 统一节奏，归零避免双倍间距 */
.mk-distband .stageband__legend { margin-top: 0; }
/* 卡装（card，2026-10-05 用户拍板「单独用个卡片包一下」；判例=原型 renderSessions/renderPaths
   的独立分布卡：mk-card 壳 + mk-card__head 标题/口径 + 卡体 16px 内边距，摆列表卡上方）。
   卡头与卡体之间不吃根级 gap（mk-card__head 自带 border-bottom 分隔），节奏在卡体内统一。
   档位保持「色点+标签+计数」小图例——KPI 级数值归各页 MkKpi 面板（学习路径统一面板设计），
   分布条只承载状态比例，不因页面缺 KPI 而改版（2026-10-05 撤销当日的卡内大值档试验） */
.mk-distband--card { gap: 0; }
.mk-distband--card .mk-distband__cardbody { display: grid; gap: var(--wf-space-2); padding: 16px; }
/* 折叠档（collapsible，2026-10-14 用户：学习状态页置信度分布默认折叠）：
   根是 <details>、头是 <summary>（同用 .mk-card__head，排版归后者），收起时卡体由原生行为隐藏。
   收起态要去掉头的分隔线——否则卡片底边悬着一条没有下文的横线。 */
.mk-distband--fold:not([open]) > .mk-distband__head { border-bottom: 0; }
</style>
