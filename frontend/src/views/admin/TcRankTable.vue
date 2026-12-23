<template>
  <div class="tc-table" :class="`tc-table--${variant}`" role="table" :aria-label="`${nameLabel}维度调用排行`">
    <!-- 表头：与行共用同一列模板，保证列对齐；ARIA 表格语义让列标题可被读屏播报。
         2026-12-04 与「按 Skill 成本明细」并表：Token 由 3 行堆叠拆成 输入 / 缓存命中 / 输出
         三列单行，两张表数值列位置一致。 -->
    <div class="tc-table__head" role="row">
      <span class="tc-c tc-c--name" role="columnheader">{{ nameLabel }}</span>
      <span class="tc-c tc-c--num" role="columnheader">调用次数</span>
      <span class="tc-c tc-c--tok" role="columnheader">Token 用量</span>
      <span class="tc-c tc-c--num" role="columnheader">输入</span>
      <span class="tc-c tc-c--num" role="columnheader">缓存命中</span>
      <span class="tc-c tc-c--num" role="columnheader">输出</span>
      <!-- 成本列（审核 #112）：接口 RankEntry 已带成本桶，此前 user/model 排行未渲染，与页头
           「按模型、Skill 与时间维度追踪模型调用成本」承诺不符。2026-11-09 走查：币种与 ≈
           上提到表头，单元格只放纯数字（formatUsd 固定 4 位小数、tabular-nums 对齐）。 -->
      <span class="tc-c tc-c--cost" role="columnheader">预估成本 (USD)</span>
      <!-- 占比口径由整页切换（2026-12-05）：同名同序才能横向比，不在这张表里各定一套 -->
      <span class="tc-c tc-c--share" role="columnheader">{{ shareLabel }}</span>
    </div>

    <div
      v-for="(r, i) in items"
      :key="r.key"
      class="tc-table__row"
      role="row"
      :title="rowTitle(r)"
    >
      <!-- 身份列：名次退为名字前的小号数字（原先独占一列；8 列后与 Skill 表错位） -->
      <div class="tc-c tc-c--name" role="cell">
        <i class="tc-rank__no" :class="{ 'tc-rank__no--top': i < 3 }">{{ i + 1 }}</i>
        <template v-if="variant === 'user'">
          <!-- 审核 #135：显式给 tone（原不传 → MkCellAvatar 渲染幽灵类 mk-ava--undefined）。
               2026-11-11 困惑测试 #98：后端 by-user 已补 isVirtualLearner，虚拟账号头像转紫、
               副行标出「虚拟学习者」——本页不按账号类型过滤，行内必须能认出仿真消耗。 -->
          <MkCellAvatar :name="r.name || r.key" :tone="r.isVirtualLearner ? 'virtual' : 'default'" />
          <span class="tc-c__main">
            <strong :title="r.name || r.key">{{ r.name || shortId(r.key) }}</strong>
            <em class="tc-c__sub" :title="r.email || r.key">
              {{ r.email || (r.name ? shortId(r.key) : '') }}<template v-if="r.isVirtualLearner"> · 虚拟学习者</template>
            </em>
          </span>
        </template>
        <template v-else>
          <span class="tc-c__main">
            <!-- 模型名是机器串（deepseek-v4-flash / gpt-4o）：全站等宽口径，与 Skill 明细表一致 -->
            <strong class="mono-id" :title="r.display || r.key">{{ r.display || r.key }}</strong>
            <!-- 单价（2026-12-05 走查）：看不到「按哪个价算的」时，成本列是无从核对的数字；
                 未定价显式写「未定价」并可一键跳配置，而不是静默出 0。 -->
            <em
              class="tc-c__sub tc-c__price"
              :class="{ 'tc-c__price--missing': !r.pricing }"
              :title="pricingTitle(r)"
              role="button"
              tabindex="0"
              @click="emit('config-pricing')"
              @keydown.enter.prevent="emit('config-pricing')"
              @keydown.space.prevent="emit('config-pricing')"
            >
              <template v-if="pricingMissing(r)">
                <span>未定价</span><span class="tc-c__price-act">去配置</span>
              </template>
              <template v-else>{{ pricingText(r) }}</template>
            </em>
          </span>
        </template>
      </div>

      <span class="tc-c tc-c--num tc-num" role="cell">{{ r.calls.toLocaleString() }}</span>
      <span class="tc-c tc-c--tok tc-num" role="cell">{{ fmtTokens(r.tokens) }}</span>
      <span class="tc-c tc-c--num tc-num tc-num--dim" role="cell">{{ fmtTokens(r.promptTokens) }}</span>

      <!-- 缓存命中独立成列（2026-12-04）：此前它挤在「Token 用量」的第三行，把整行拉成三行高、
           且与「输入」粘成一串。命中率 = 缓存 ÷ 输入；没有命中写 —（不写 0% 冒充「测出来是 0」）。 -->
      <span class="tc-c tc-c--num tc-c--cached" role="cell" :title="cachedTitle(r)">
        <template v-if="(r.cachedPromptTokens ?? 0) > 0">
          {{ fmtTokens(r.cachedPromptTokens) }}<em class="tc-cached__pct">({{ cachedPct(r) }})</em>
        </template>
        <template v-else>—</template>
      </span>

      <span class="tc-c tc-c--num tc-num tc-num--dim" role="cell">{{ fmtTokens(r.completionTokens) }}</span>

      <!-- 成本（审核 #112）：照抄 SkillCostRow 取值口径——已定价 ≈$x，其余一律暗灰 — 占位。
           2026-10-14 用户评审：此前未定价行逐行打「单价未配置」（用户榜 5 行 + 模型榜 2 行），
           五个亮白字把占比条挤在 140px 列里，且同一状态在三个表里复读——状态词不再上行内，
           原因收进行 title（costTitle）与页顶「调用成本」卡 hint。 -->
      <span class="tc-c tc-c--cost tc-cost" :class="{ 'tc-cost--none': !hasCost(r) }" role="cell" :title="costTitle(r)">{{ costText(r) }}</span>

      <!-- 占比：迷你进度条（mk-minibar 原语，替代页内自搓渐变条）+ 百分比。
           口径（成本 / Token）由整页切换传入，两张排行表与上方 Skill 明细同序。 -->
      <div class="tc-c tc-c--share" role="cell">
        <span class="mk-minibar tc-share__bar"><span class="mk-minibar__fill" :style="{ width: shareWOf(r) }"></span></span>
        <span class="tc-share__num">{{ sharePctOf(r) }}</span>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
export interface RankRow {
  key: string
  display: string
  tokens: number
  promptTokens?: number
  completionTokens?: number
  calls: number
  failed: number
  name?: string | null
  email?: string | null
  /** 虚拟学习者账号（2026-11-11：by-user 补全，行内标出仿真消耗） */
  isVirtualLearner?: boolean
  /* 成本桶（审核 #112）：后端 RankEntry extends CostBucket，原样回传 usd/pricingKnown/
     pricedCalls/callsMissingPricing；此前未声明也未渲染，user/model 排行缺成本列 */
  usd?: number | null
  pricingKnown?: boolean
  pricedCalls?: number
  callsMissingPricing?: number
  /* 缓存命中与三段金额（2026-12-05 走查）：只捏总额时，拿配置单价手算必然对不上账——
     差额正是缓存命中按折扣价折掉的部分。这三项让页面能给出明算式。 */
  cachedPromptTokens?: number
  uncachedInputUsd?: number | null
  cachedInputUsd?: number | null
  outputUsd?: number | null
  /** 当前生效单价（USD / 1M tokens）；null = 未定价 */
  pricing?: { inputPer1M?: number; cachedInputPer1M?: number; outputPer1M?: number } | null
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import MkCellAvatar from '@/components/mk/MkCellAvatar.vue'
import { formatUsd, formatPct, formatTokens as fmtTokens } from './costFormat'

const props = withDefaults(
  defineProps<{
    items: RankRow[]
    /** user/model = 半宽侧表（Skill 明细表已由 TokenCost 页自有 .tc-skilltable 承担，
        本组件不再提供 skill 档——审核 #132 删除无消费者的死分支） */
    variant: 'user' | 'model'
    totalTokens: number
    /** 占比口径（整页统一切换，2026-12-05）：'cost' = 按成本占比，'tokens' = 按 Token 占比。
        此前本表固定 Token 占比，而上方 Skill 明细按成本占比——同一页两张表排序/条长不同序，
        读成「排名靠前 = 花得多」（实测 Token 占 34.7% 的行成本只占 9.3%）。 */
    shareBy?: 'cost' | 'tokens'
    /** 成本分母（shareBy='cost' 时用；由宿主按当前窗口已定价金额合计传入） */
    totalUsd?: number
  }>(),
  { totalTokens: 0, shareBy: 'tokens', totalUsd: 0 }
)

const nameLabel = computed(() => (props.variant === 'user' ? '用户' : '模型'))
const shareLabel = computed(() => (props.shareBy === 'cost' ? '成本占比' : 'Token 占比'))

const emit = defineEmits<{ (e: 'config-pricing'): void }>()

/** 单价摘要（模型行列副行）：只列实际配置了的那几档，未配置显式写「未定价」 */
function pricingText(r: RankRow): string {
  if (props.variant !== 'model') return ''
  const p = r.pricing
  if (!p) return '未定价 · 去配置'
  const parts: string[] = []
  if (p.inputPer1M != null) parts.push(`输入 ${p.inputPer1M}`)
  if (p.cachedInputPer1M != null) parts.push(`缓存 ${p.cachedInputPer1M}`)
  if (p.outputPer1M != null) parts.push(`输出 ${p.outputPer1M}`)
  return parts.length ? `单价 ${parts.join(' / ')}` : '未定价 · 去配置'
}
function pricingMissing(r: RankRow): boolean {
  if (props.variant !== 'model') return false
  const p = r.pricing
  if (!p) return true
  return p.inputPer1M == null && p.cachedInputPer1M == null && p.outputPer1M == null
}
function pricingTitle(r: RankRow): string {
  if (props.variant !== 'model') return ''
  const p = r.pricing
  if (!p) {
    return '该模型未配置单价，成本列不计入金额。点击去「系统设置 → 模型与接入」补单价'
  }
  return `当前生效单价（USD / 1M tokens）：输入 ${p.inputPer1M ?? '—'} / 缓存命中 ${p.cachedInputPer1M ?? '同输入价'} / 输出 ${p.outputPer1M ?? '—'}。点击去修改（改完立即影响本页全部历史窗口的金额：成本是查询时按当前单价实时换算的）`
}

function shortId(id: string): string {
  if (!id) return '—'
  return id.length > 18 ? `${id.slice(0, 12)}…${id.slice(-4)}` : id
}

/** 缓存命中率：命中 token ÷ 输入 token。命中或输入为 0 时不写 0%（那是「没测到」，不是「测出来是 0」） */
function cachedPct(r: RankRow): string {
  const cached = r.cachedPromptTokens ?? 0
  const prompt = r.promptTokens ?? 0
  if (!cached || !prompt) return '—'
  return formatPct((cached / prompt) * 100)
}

/** 单行在当前口径下的占比数值 */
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
  // 按成本口径下未定价行没有金额：写 — 而不是 0%，避免读成「花了 0 元」
  if (props.shareBy === 'cost' && typeof r.usd !== 'number') return '—'
  return formatPct(sharePctNum(r))
}

/* 成本取值口径（审核 #112）：只有已定价金额才显金额，其余暗灰 — 占位。
   2026-10-14 用户评审：未定价行原显「单价未配置」五个字（亮白、挤在 140px 列里接着占比条），
   现在是占位符——原因走行 title 与页顶卡 hint（同一状态不在三张表里各念一遍）。 */
function hasCost(r: RankRow): boolean {
  return typeof r.usd === 'number'
}
function costText(r: RankRow): string {
  return hasCost(r) ? formatUsd(r.usd as number) : '—'
}
/** 缓存命中的折算说明（悬停）：表格里现在只有「命中 X (46%)」，为什么便宜要能一眼看懂。
    用户行跨多个模型，行级没有单一单价（pricing 只有模型行才有），
    此时只讲事实、不编费率。 */
function cachedTitle(r: RankRow): string {
  const cached = r.cachedPromptTokens ?? 0
  if (!cached) return (r.promptTokens ?? 0) > 0 ? '这一行的调用没有命中前缀缓存' : ''
  const p = r.pricing
  const head = `命中缓存的 ${fmtTokens(cached)} 输入（占输入 ${cachedPct(r)}）`
  if (!p?.cachedInputPer1M && !p?.inputPer1M) {
    return `${head}按缓存价而非输入全价计，所以实际金额低于拿输入全价手算`
  }
  const hit = p?.cachedInputPer1M != null ? `$${p.cachedInputPer1M}` : '同输入价'
  const full = p?.inputPer1M != null ? `$${p.inputPer1M}` : '输入全价'
  return `${head}按缓存单价 ${hit} / 1M 计（未命中为 ${full} / 1M），所以实际金额低于拿输入全价手算`
}
/** 成本口径全称（行 title / 读屏用）：占位符本身不带原因，原因必须另有出口 */
function costDesc(r: RankRow): string {
  if (hasCost(r)) return `≈ $${formatUsd(r.usd as number)}`
  if ((r.callsMissingPricing ?? 0) > 0) return `单价未配置（${r.callsMissingPricing} 次调用未定价）`
  return '无已定价调用'
}
function costTitle(r: RankRow): string {
  if (hasCost(r)) return ''
  if ((r.callsMissingPricing ?? 0) > 0) return `${r.callsMissingPricing} 次调用未配置模型单价，不计入金额`
  return ''
}

function rowTitle(r: RankRow): string {
  const label = props.variant === 'user' ? (r.name || r.key) : (r.display || r.key)
  /* 2026-10-18 用户走查「这类文案」：行 title 只留调用/成本两项，
     输入/输出两列就在同一行里，悬停复读一遍只会让长串里更难找关心的那一项 */
  return [label, `${r.calls.toLocaleString()} 次调用`, `成本 ${costDesc(r)}`].join(' · ')
}
</script>

<style scoped>
/* —— 排行表 —— */
.tc-table {
  display: flex;
  flex-direction: column;
  padding: 2px 14px 0;
  /* 2026-11-04：390×844 窄屏七列最小内容宽实测 786px > 卡内容宽 305px，整表溢出卡右缘
     被 .mk-card 的 overflow:clip 静默裁掉「Token 用量 / 成本 / Token 占比」列，
     且祖先链无滚动容器、末列不可达（同页 .tc-skilltable 已按同判例接管横滚）。
     由表格自身接管横滚，列宽契约不删、数据不删。 */
  overflow-x: auto;
}
.tc-table__head,
.tc-table__row {
  display: grid;
  align-items: center;
  gap: var(--wf-space-2);
  /* 2026-11-04：行不得压到七列最小内容宽以下（否则数字列互相挤字），
     窄屏溢出交由 .tc-table 的横滚接管；宽屏 min-content 仍低于可用宽，行为不变。 */
  min-width: min-content;
}
/* 2026-12-04：与「按 Skill 成本明细」共用同一列骨架（数值列同宽、同序）；
   首列是唯一文本列（1fr 吸收余量），窄屏溢出交由 .tc-table 横滚接管。
   合计 160+76+84+68+100+68+112+200 + 7×10 = 938 ≤ 1280 档卡内容宽 968，
   所以 1280 起不需要横滚；更宽屏由首列吃余量，数值列不跟着膨胀。 */
.tc-table__head,
.tc-table__row {
  grid-template-columns: minmax(160px, 1fr) 76px 84px 68px 100px 68px 112px 200px;
}

/* 表头 */
.tc-table__head {
  padding: 7px 0 6px;
  border-bottom: 1px solid var(--mk-line);
  font-size: var(--mk-admin-fs-aux);
  font-weight: 600;
  letter-spacing: 0.05em;
  color: var(--mk-faint);
  /* 表头一律不折行：列宽是定值（占比 100px、成本 minmax(96px,·)），而中文表头加 0.05em
     字距后「Token 占比」在 86px 可用宽里会折成三行（实测高 64px，其它表头 21px），
     同一行表头高低不齐（2026-10-26 有数据走查实见）。 */
  white-space: nowrap;
}
/* 表头右缘对齐数值右缘：占比表头与行内 44px 数字槽同列右对齐；
   成本列同理（否则表头文字与金额各站一边） */
.tc-table__head .tc-c--share { text-align: right; padding-left: 14px; }
.tc-table__head .tc-c--cost,
.tc-table__head .tc-c--num,
.tc-table__head .tc-c--tok { text-align: right; }

/* 行（分隔线/hover 走 mk-table 同套 token，与原型 .tbl tbody 行语言一致） */
.tc-table__row {
  padding: 7px 0;
  border-bottom: 1px solid var(--mk-table-row-line);
  transition: background 0.12s;
}
.tc-table__row:last-child { border-bottom: none; }
.tc-table__row:hover { background: var(--mk-table-row-hover-bg); }

.tc-c { min-width: 0; }
/* 数值列统一右对齐、单行、等宽数字（2026-12-04：Token 不再 3 行堆叠） */
.tc-c--num,
.tc-c--tok { text-align: right; }
/* 缓存命中列：命中 token + 命中率括注；命中率为空时整格是占位「—」 */
.tc-c--cached {
  white-space: nowrap;
  cursor: help;
  font-size: var(--mk-admin-fs-body);
  color: var(--mk-table-secondary);
  font-variant-numeric: tabular-nums;
}
.tc-cached__pct { font-style: normal; margin-left: 2px; color: var(--mk-faint); font-variant-numeric: tabular-nums; }
/* 单价副行（模型榜）：可点去配置，样式保持副行体量，不做成按钮——它是注解，不是主操作 */
.tc-c__price {
  cursor: pointer;
  text-decoration: underline dotted;
  text-underline-offset: 2px;
}
.tc-c__price:hover { color: var(--mk-muted); }
/* 未定价行：「未定价」是状态，「去配置」是动作，分开排，不粘成一句「未定价·去配置」 */
.tc-c__price-act { margin-left: 6px; color: var(--mk-amber); }
.tc-c__price--missing { color: var(--mk-amber); }
.tc-c__price:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; border-radius: var(--wf-radius-xs); }
.tc-c--share {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 44px;
  align-items: center;  gap: var(--wf-space-2);
  /* 与左侧金额列的分隔 = 列间距 10 + 14 = 24px（2026-10-14 用户实测：金额文字右缘
     与占比条左缘只隔 10px，读成「贴在一起」） */
  padding-left: 14px;
}

/* 名次文字：暗色 --mk-faint 在 surface-3 上仅 3.97:1，升到 --mk-muted。
   2026-12-04 起名次并入身份列（不再独占一列），宽度收到 16px、不占高。 */
.tc-rank__no {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 16px;
  font-size: var(--mk-admin-fs-aux);
  font-weight: 400;
  font-style: normal;
  color: var(--mk-table-secondary);
  background: transparent;
  font-variant-numeric: tabular-nums;
}
/* 前三名徽章：文字用 accent-deep（暗色 #7aa2ff），--mk-blue 在暗色浅蓝底上仅 3.96:1 */
/* 2026-12-03：不再用蓝底方块 / 暗色圆圈区分名次，两张排行卡统一纯数字。 */
.tc-rank__no--top { background: transparent; color: var(--mk-table-secondary); }

/* 名称列 */
.tc-c--name { display: flex; align-items: center; gap: 9px; }
.tc-c__main { display: grid; gap: 1px; min-width: 0; }
.tc-c__main strong {
  display: block;
  font-size: var(--mk-admin-fs-body);
  font-weight: 600;
  color: var(--mk-table-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tc-c__sub {
  font-style: normal;
  font-size: var(--mk-admin-fs-aux);
  color: var(--mk-faint);
  /* 副行是「输入 7.1M · 输出 201.0K」这类中文标签 + 数字，走正文；对齐交给 tabular-nums */
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  /* max-width 必须显式给：作为 grid/flex 子项时 auto 宽度取 min-content，
     长于列宽的元素会溢出列（overflow:hidden 对自身超宽的元素无效），
     2026-09-29 实测 Token 副行 183px 在 112px 列里压到「调用次数」列 */
  max-width: 100%;
}

/* 输入 / 输出是 Token 总量的拆分，弱一档避免与总量抢层级（与 Skill 表同口径） */
.tc-num--dim { color: var(--mk-table-secondary); }


/* 数字：对齐靠 tabular-nums，字体跟正文（等宽只给 id / 代码） */
.tc-num {
  font-variant-numeric: tabular-nums;
  font-weight: 400;
  color: var(--mk-table-primary);
  white-space: nowrap;
  font-size: var(--mk-admin-fs-body);
}
/* 成本列（审核 #112）：等宽数字右对齐，未定价走暗灰占位（2026-10-14 用户评审：
   占位符不该是亮白字——那是「有值」的着装） */
.tc-cost {
  font-family: var(--mk-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--mk-admin-fs-body);
  font-weight: 400;
  color: var(--mk-table-primary);
  text-align: right;
  white-space: nowrap;
}
.tc-cost--none { color: var(--mk-faint); }

/* 占比条：走 mk-minibar 原语（轨道底/品牌蓝填充/暗色档由原语 token 接管），
   原页内渐变条（.tc-share__track/__bar 自搓 + 双暗色补丁）已删 */
.tc-share__num {
  text-align: right;
  font-size: var(--mk-admin-fs-body);
  font-weight: 400;
  color: var(--mk-table-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* 4K 档：跟随全站节奏（字号四档 token 已随视口自抬，这里只调密度）。
   名次并入身份列后不再给宽高——只抬字号，避免行高被名次格撑起。 */
@media (min-width: 2000px) {
  .tc-table { padding: 2px 16px 0; }
  .tc-c__main strong, .tc-num { font-size: var(--mk-admin-fs-body); }
  .tc-c__sub { font-size: var(--mk-admin-fs-aux); }
  .tc-rank__no { font-size: var(--mk-admin-fs-aux); }
  .tc-share__bar { height: 7px; }
  .tc-share__num { font-size: var(--mk-admin-fs-body); }
  /* MkCellAvatar 根节点（scoped 可命中子组件根）：排行表紧凑尺寸 + 大屏三档缩放 */
  .mk-ava { width: 22px; height: 22px; font-size: var(--mk-admin-fs-aux); }
}
@media (min-width: 2800px) {
  .tc-c__main strong, .tc-num { font-size: var(--mk-admin-fs-body); }
  .tc-c__sub { font-size: var(--mk-admin-fs-aux); }
  .tc-rank__no { font-size: var(--mk-admin-fs-aux); }
  .tc-share__bar { height: 8px; }
  .tc-share__num { font-size: var(--mk-admin-fs-body); }
  .mk-ava { width: 28px; height: 28px; font-size: var(--mk-admin-fs-aux); }
}
@media (min-width: 3600px) {
  .tc-c__main strong, .tc-num { font-size: var(--mk-admin-fs-body); }
  .tc-c__sub { font-size: var(--mk-admin-fs-aux); }
  .tc-rank__no { font-size: var(--mk-admin-fs-aux); }
  .tc-share__bar { height: 10px; }
  .tc-share__num { font-size: var(--mk-admin-fs-body); }
  .mk-ava { width: 32px; height: 32px; font-size: var(--mk-admin-fs-aux); }
}
/* HIGHRES-B-01（2026-12-19 高分屏走查）：3400+ 字重 20px 时缓存命中列（100px）与占比列（200px）
   的 nowrap 读数溢出压到相邻列；按实测 sw 121/214 给足 136/236px 并加宽百分比数字槽。 */
@media (min-width: 3400px) {
  .tc-table__head,
  .tc-table__row {
    grid-template-columns: minmax(160px, 1fr) 96px 118px 92px 136px 92px 146px 236px;
  }
  .tc-c--share { grid-template-columns: minmax(0, 1fr) 64px; }
}
</style>
