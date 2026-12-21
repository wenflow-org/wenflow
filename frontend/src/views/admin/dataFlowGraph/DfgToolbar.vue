<template>
  <div class="dfg-toolbar">
    <div class="dfg-toolbar__status">
      <span class="dfg-stage-dot" :style="{ background: toneOf(flow?.stageId || '').hue }"></span>
      <!-- 阶段名走 id（2026-11-10 与总览列头同语言），中文全名留在下方入口/出口的悬停句里 -->
      <strong class="dfg-title">{{ stageZh(flow?.stageId || '') }}&nbsp;<span class="dfg-title__agent mono">{{ flow?.agentId }}</span></strong>
      <span
        class="dfg-meta"
        :title="`步 = 入口闸口（有分发时）+ 编排链节点：Skill / 代码服务 / 跨阶段引用。与页签上的「N 个」名册 Skill 数不同源，不能直接比较`"
      >{{ flow ? flow.fieldCount : '—' }} 字段 · {{ flow ? flow.steps.filter((s) => !s.sidecar).length : '—' }} 步</span>
      <!-- 搜索命中反馈（审核 #114）：无命中此前与空闲态完全一致（画布原样、无提示），
           用户分不清「没这个字段」还是「搜索没生效」；有输入即报命中数，0 命中给醒目提示。
           清除入口复用搜索框右侧 ✕（v-if="query"） -->
      <span v-if="query.trim()" class="dfg-meta dfg-hitnote" :class="{ 'dfg-hitnote--none': !queryHitCount }">
        {{ queryHitCount ? `${queryHitCount} 个字段命中` : '无匹配字段' }}
      </span>
      <!-- 业务流程一句（2026-12-09）：长链默认按「适配宽度」缩到 26%，画布上那排相位带
           在整屏视图里只剩一道细带；这句在工具栏（画布外、不参与缩放），任何缩放档都读得到
           「这个阶段是怎么跑的」。悬停给每个相位的次数口径与一句话解释。 -->
      <span v-if="phaseSummary" class="dfg-flowline" :title="phaseSummaryHint">{{ phaseSummary }}</span>
      <button
        v-if="query.trim() && queryHitCount"
        type="button"
        class="mk-btn mk-btn--sm dfg-trace-btn"
        title="按当前搜索命中的字段展开跨阶段影响范围条"
        @click="emit('trace-from-query')"
      >追踪命中</button>
    </div>
    <div class="dfg-toolbar__controls">
      <div class="dfg-search">
        <input
          :value="query"
          type="search"
          class="dfg-search__input"
          placeholder="搜索字段 / 数据族 / Skill"
          spellcheck="false"
          @input="onQueryInput"
        />
        <button v-if="query" type="button" class="dfg-search__clear" title="清除" @click="emit('clear-query')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </div>
      <!-- 2026-12-09（core v21 对齐）：本页看的是「字段在 Skill 间怎么流」，默认口径
           改为数据面全量（含 render=hidden 的后台字段），否则 clarification /
           cognitive_profile 这些真实产出会被 learner 可见性过滤掉，图就只剩派生字段。
           「只看学习者可见」是**收窄**开关：勾选后仅保留 render=visible。 -->
      <label v-if="sidecarCount > 0" class="dfg-switch" title="展开不占主链序号的异步/后台辅助 Skill">
        <input type="checkbox" :checked="showSidecars" @change="onToggle('showSidecars', $event)" />
        <span>旁路 ({{ sidecarCount }})</span>
      </label>
      <label class="dfg-switch" title="只看对学习者可见的字段（取消勾选显示完整数据面，含后台隐藏字段）">
        <input type="checkbox" :checked="onlyVisible" @change="onToggle('onlyVisible', $event)" />
        <span>只看学习者可见</span>
      </label>
      <label class="dfg-switch" title="显示步间连线">
        <input type="checkbox" :checked="edgeFaded" @change="onToggle('edgeFaded', $event)" />
        <span>连线</span>
      </label>
      <!-- 缩放读数（2026-10-13）：滚轮在画布上直接连续缩放（指针为锚点），拖动可平移。
           2026-12-09：长链（9 步）默认就按「适配宽度」落一个 <100% 的比例，
           所以这里补一枚显式的「适配」动作——否则用户手动放大后没有办法一键回到整屏视图。 -->
      <button
        v-if="!compactShell"
        type="button"
        class="mk-btn mk-btn--sm dfg-zoom__val"
        title="当前缩放比例，点击回到 100%"
        @click="emit('reset-zoom')"
      >{{ Math.round(dfgZoom * 100) }}%</button>
      <button
        v-if="!compactShell"
        type="button"
        class="mk-btn mk-btn--sm dfg-zoom__fit"
        title="缩放到刚好放下整条链路（长链默认就是这一档）"
        @click="emit('fit-width')"
      >适配宽度</button>
      <!-- 数据族筛选（2026-12-09 从画布左下角移入工具栏）：它和搜索、三枚开关是同一组
           「画布显示什么」的控件，孤零零漂在画布底角既占走面积又不在视线动线上。 -->
      <details
        v-if="flow && flow.families.length"
        class="dfg-legend dfg-legend--inline"
        :class="{ 'is-dimmed': !!focusKey && !familyFocus }"
      >
        <summary class="dfg-legend__summary" title="按数据族筛选/高亮">
          <span class="dfg-legend__summary-label">数据族</span>
          <b class="dfg-legend__summary-count">{{ flow.families.length }}</b>
          <!-- 2026-12-21：chevron 改走内联 SVG。U+2304 在部分 Windows 字体栈里没有字形，
               用户看到的是「数据族 N ☒」——图标不应依赖字体覆盖。 -->
          <svg class="dfg-legend__chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </summary>
        <div class="dfg-legend__panel">
          <button
            v-for="f in flow.families.slice(0, 12)"
            :key="f.name"
            type="button"
            class="dfg-legend__item"
            :class="{ 'is-on': familyFocus === f.name }"
            @click="emit('toggle-family', f.name)"
            @mouseenter="emit('update:hoverFamily', f.name)"
            @mouseleave="emit('update:hoverFamily', '')"
          >
            <i class="dfg-legend__dot"></i>{{ familyZh(f.name) }}<b>{{ f.count }}</b>
          </button>
        </div>
      </details>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { StageFlow } from '../dataFlow'
import { familyZh, stageZh } from '../orchestratorCopy'
import { toneOf } from './helpers'

defineProps<{
  flow: StageFlow | undefined
  query: string
  queryHitCount: number
  phaseSummary: string
  phaseSummaryHint: string
  sidecarCount: number
  showSidecars: boolean
  onlyVisible: boolean
  edgeFaded: boolean
  compactShell: boolean
  dfgZoom: number
  focusKey: string
  familyFocus: string
}>()

const emit = defineEmits<{
  'update:query': [string]
  'query-input': []
  'clear-query': []
  'trace-from-query': []
  'update:showSidecars': [boolean]
  'update:onlyVisible': [boolean]
  'update:edgeFaded': [boolean]
  'reset-zoom': []
  'fit-width': []
  'toggle-family': [string]
  'update:hoverFamily': [string]
}>()

function onQueryInput(e: Event) {
  emit('update:query', (e.target as HTMLInputElement).value)
  emit('query-input')
}

function onToggle(key: 'showSidecars' | 'onlyVisible' | 'edgeFaded', e: Event) {
  const checked = (e.target as HTMLInputElement).checked
  if (key === 'showSidecars') emit('update:showSidecars', checked)
  else if (key === 'onlyVisible') emit('update:onlyVisible', checked)
  else emit('update:edgeFaded', checked)
}
</script>
