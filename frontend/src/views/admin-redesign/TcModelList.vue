<template>
  <div class="tc-models" role="list" :aria-label="`${items.length} 个模型`">
    <div
      v-for="(r, i) in items"
      :key="r.key"
      class="tc-models__item"
      role="listitem"
      :title="rowTitle(r)"
    >
      <!-- 第 1 行：模型名 + 成本 · 占比（右侧细进度条）。
           窄卡（右上 38%）里硬塞 5 列表格会把数字列压成两三个字一行，
           改成两行列表后宽高都跟着内容走，卡不会为了对齐表格拉出死黑。 -->
      <div class="tc-models__line1">
        <i class="tc-models__rank" :class="{ 'is-top': i < 3 }">{{ i + 1 }}</i>
        <strong class="tc-models__name mono-id" :title="r.display || r.key">{{ r.display || r.key }}</strong>
        <span class="tc-models__cost">
          <span class="tc-models__usd" :class="{ 'is-none': !hasCost(r) }">{{ costText(r) }}</span>
          <span class="tc-models__pct">{{ sharePctOf(r) }}</span>
        </span>
      </div>
      <span class="tc-models__bar" aria-hidden="true">
        <span class="mk-minibar__fill" :style="{ width: shareWOf(r) }"></span>
      </span>
      <!-- 第 2 行：次数 · 总量（入/缓/出）· 单价；单价可点去配置（未定价显式写「未定价」） -->
      <div class="tc-models__line2">
        <span>{{ r.calls.toLocaleString() }} 次 · {{ fmtTokens(r.tokens) }}</span>
        <span class="tc-models__split">
          入 {{ fmtTokens(r.promptTokens) }} / 缓 {{ cachedText(r) }} / 出 {{ fmtTokens(r.completionTokens) }}
        </span>
        <em
          class="tc-models__price"
          :class="{ 'is-missing': !r.pricing }"
          :title="pricingTitle(r)"
          role="button"
          tabindex="0"
          @click="emit('config-pricing')"
          @keydown.enter.prevent="emit('config-pricing')"
          @keydown.space.prevent="emit('config-pricing')"
        >{{ priceText(r) }}</em>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import type { RankRow } from './TcRankTable.vue'
</script>

<script setup lang="ts">
/** 模型用量排行（紧凑两行列表，2026-12-04）
 *
 * 为什么不用 TcRankTable：该组件是 8 列单行表，塞进右上 38% 宽的卡里数字列会互相压字，
 * 而模型只有 2–4 个活跃项、天然不需要表格骨架。这里保留全部读数（次数 / 总量 / 入缓出 /
 * 单价 / 成本 / 占比），只是排成「标题行 + 读数行」，与左侧趋势图等高。
 */
import { formatUsd, formatTokens as fmtTokens, formatPct } from './costFormat'

const props = withDefaults(
  defineProps<{
    items: RankRow[]
    totalTokens: number
    shareBy?: 'cost' | 'tokens'
    totalUsd?: number
  }>(),
  { totalTokens: 0, shareBy: 'tokens', totalUsd: 0 }
)

const emit = defineEmits<{ (e: 'config-pricing'): void }>()

function hasCost(r: RankRow): boolean {
  return typeof r.usd === 'number'
}
function costText(r: RankRow): string {
  return hasCost(r) ? `$${formatUsd(r.usd as number)}` : '—'
}
function cachedText(r: RankRow): string {
  return (r.cachedPromptTokens ?? 0) > 0 ? fmtTokens(r.cachedPromptTokens) : '—'
}
/** 单价：只列实际配置的档位；未配置写「未定价 · 去配置」而不是静默 0。
 *  2026-12-11 走查：原行只写「单价 0.3 / 0.006 / 1.2」，三个数字没有单位也没有
 *  输入/缓存/输出标签，运营无法判断这是哪种价。 */
function priceText(r: RankRow): string {
  const p = r.pricing
  if (!p) return '未定价 · 去配置'
  const parts: string[] = []
  if (p.inputPer1M != null) parts.push(`入 ${p.inputPer1M}`)
  if (p.cachedInputPer1M != null) parts.push(`缓 ${p.cachedInputPer1M}`)
  if (p.outputPer1M != null) parts.push(`出 ${p.outputPer1M}`)
  return parts.length ? `单价 USD/1M · ${parts.join(' / ')}` : '未定价 · 去配置'
}
function pricingTitle(r: RankRow): string {
  const p = r.pricing
  if (!p) return '该模型未配置单价，成本列不计入金额。点击去「系统设置 → 模型与接入」补单价'
  return `当前生效单价（USD / 1M tokens）：输入 ${p.inputPer1M ?? '—'} / 缓存命中 ${p.cachedInputPer1M ?? '同输入价'} / 输出 ${p.outputPer1M ?? '—'}。点击去修改（改完立即影响本页全部历史窗口的金额）`
}

function sharePctNum(r: RankRow): number {
  if (props.shareBy === 'cost') {
    if (!props.totalUsd || typeof r.usd !== 'number') return 0
    return (r.usd / props.totalUsd) * 100
  }
  if (!props.totalTokens || r.tokens <= 0) return 0
  return (r.tokens / props.totalTokens) * 100
}
function shareWOf(r: RankRow): string {
  const p = sharePctNum(r)
  return `${Math.max(p > 0 ? 3 : 0, p)}%`
}
function sharePctOf(r: RankRow): string {
  if (props.shareBy === 'cost' && typeof r.usd !== 'number') return '—'
  return formatPct(sharePctNum(r))
}

function rowTitle(r: RankRow): string {
  const label = r.display || r.key
  const cost = hasCost(r) ? `成本 ≈ $${formatUsd(r.usd as number)}` : '成本未配置单价'
  return [label, `${r.calls.toLocaleString()} 次调用`, cost].join(' · ')
}
</script>

<style scoped>
/* 卡片与左侧趋势图 stretch 等高；只有 2–4 个模型时列表比卡矮，
   内容顶对齐会把剩余高度全堆在卡底（实测 2 个模型时卡 276px、列表 130px，
   下方 146px 是死黑）。改为整列表在卡内垂直居中，上下留白均分。 */
.tc-models {
  display: grid;
  align-content: center;
  gap: var(--wf-space-2);
  flex: 1 1 auto;
  padding: 4px 14px 12px;
}
.tc-models__item { display: grid; gap: var(--wf-space-1); min-width: 0; }
.tc-models__line1 { display: flex; align-items: baseline; gap: var(--wf-space-2); min-width: 0; }
.tc-models__rank {
  flex: 0 0 auto;
  font-style: normal;
  font-size: var(--mk-admin-fs-aux);
  color: var(--mk-table-secondary);
  font-variant-numeric: tabular-nums;
}
.tc-models__name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--mk-admin-fs-body);
  font-weight: 600;
  color: var(--mk-table-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tc-models__cost { flex: 0 0 auto; display: flex; align-items: baseline; gap: var(--wf-space-1); }
.tc-models__usd {
  font-family: var(--mk-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--mk-admin-fs-body);
  color: var(--mk-table-primary);
}
.tc-models__usd.is-none { color: var(--mk-faint); }
.tc-models__pct {
  font-size: var(--mk-admin-fs-aux);
  color: var(--mk-table-secondary);
  font-variant-numeric: tabular-nums;
  min-width: 34px;
  text-align: right;
}
/* 细进度条：轨道通栏、只有 3px 高——它是排名的量感，不与读数抢层级 */
.tc-models__bar {
  position: relative;
  display: block;
  height: 3px;
  border-radius: var(--mk-radius-pill);
  background: color-mix(in srgb, var(--mk-line) 60%, transparent);
  overflow: hidden;
}
.tc-models__bar > .mk-minibar__fill { position: absolute; inset: 0 auto 0 0; border-radius: var(--mk-radius-pill); background: var(--mk-blue); }
/* 第 2 行：极轻灰字，读数齐全但不抢第 1 行 */
.tc-models__line2 {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px var(--wf-space-2);
  font-size: var(--mk-admin-fs-aux);
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
  min-width: 0;
}
.tc-models__split { color: var(--mk-faint); }
.tc-models__price {
  display: inline-block;
  /* 桌面命中区：20px 单价补 2px 透明内衬到 24px，负外边距抵消，行高不变 */
  padding-block: 2px;
  margin-block: -2px;
  font-style: normal;
  color: var(--mk-faint);
  cursor: pointer;
  text-decoration: underline dotted;
  text-underline-offset: 2px;
}
.tc-models__price:hover { color: var(--mk-muted); }
.tc-models__price.is-missing { color: var(--mk-amber); }
.tc-models__price:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; border-radius: var(--mk-radius-xs); }

@media (min-width: 2000px) {
  .tc-models { gap: var(--wf-space-3); padding: 4px 16px 14px; }
}
</style>
