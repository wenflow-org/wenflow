<!--
  阶段字段流转表（2026-12-05 用户走查 Request D）。

  替换掉的旧形态：三列自由画布（入口卡 → 步骤卡链 → 出口卡）+ 芯片网。
  病根四条，逐条对应本组件的解法：
  1. 用自由画布装高密度文本——画布里芯片只能塞缩写，读者看到的是 `und.*` 这类
     机器串；改成表格，每格都是能读的名字与中文说明。
  2. 人话与代码主次倒挂——列头先给中文业务名，机器标识放次行小字（.ft__id）。
  3. 满屏单字暗号（↗ / 累 / 内 / 漂 / 踪）——全部换成右侧「标记」列的完整词。
  4. 同一概念三套数字——表头右侧写明本表口径，与页签名册数、栅栏遥测数不是一回事。

  连线视图保留为可切换项（见 StageFlowBoard），本表是默认档。
-->
<template>
  <div class="ft">
    <div class="ft__scroll">
      <table class="ft__table">
        <colgroup>
          <col class="ft__c-idx" />
          <col class="ft__c-field" />
          <col class="ft__c-producer" />
          <col class="ft__c-family" />
          <col class="ft__c-role" />
          <col class="ft__c-type" />
          <col class="ft__c-flow" />
          <col class="ft__c-marks" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col" class="ft__num">#</th>
            <th scope="col">字段</th>
            <th scope="col">产出方</th>
            <th scope="col">数据族</th>
            <th scope="col" :title="roleHeadHint">必填性</th>
            <th scope="col">类型</th>
            <th scope="col">流向</th>
            <th scope="col">标记</th>
          </tr>
        </thead>

        <!-- 按数据族分组：每组一个表头行（族名 + 字段数 + 组级标记），组内逐字段一行。
             分组的意义是「同族字段一起读」，不是折叠设备——默认全展开，读者不必点开才看到内容。 -->
        <tbody v-for="g in groups" :key="g.family" class="ft__group">
          <tr class="ft__group-head">
            <th scope="colgroup" :colspan="8">
              <span class="ft__group-dot" :style="{ background: g.hue }"></span>
              <span class="ft__group-name">{{ g.family }}</span>
              <span class="ft__group-count">{{ g.count }} 个字段</span>
              <span v-for="flag in groupFlags(g)" :key="flag" class="mk-badge mk-badge--muted ft__group-flag">{{ flag }}</span>
            </th>
          </tr>
          <tr v-for="(r, i) in g.rows" :key="r.id" class="ft__row" :class="{ 'is-drift': r.drift }">
            <td class="ft__num">{{ g.offset + i + 1 }}</td>
            <td class="ft__field">
              <!-- 主名 = 编排文件里的 description（人话），次行才是字段 id。
                   2026-12-05 走查发现：早先只看 shortName（截断的机器串），于是主名与
                   次行是同一个 analysis.cognitiveLevel，读者两行读到同一串代码。
                   没有 description 的历史字段退回 id 当主名，不再硬造名字。
                   主名是按钮：表格视图里也要能打开字段详情（画布芯片原本就能点，
                   换成表格后少了这个入口，等于把详情页藏起来了）。 -->
              <button
                type="button"
                class="ft__name ft__name--link"
                :title="`${r.label} · 打开字段详情`"
                @click="emit('open', r)"
              >{{ r.label }}</button>
              <span class="ft__id mono" :title="r.fieldId">{{ r.fieldId }}</span>
            </td>
            <td class="ft__producer">
              <span class="ft__producer-name">{{ r.producerLabel }}</span>
              <span class="ft__id mono" :title="r.agentId">{{ r.agentId }}</span>
            </td>
            <td class="ft__family-cell">
              <span class="ft__group-dot" :style="{ background: r.hue }"></span>
              <span class="mono">{{ r.family }}</span>
            </td>
            <td class="ft__role">
              <span
                v-if="r.role"
                class="mk-badge"
                :class="`mk-badge--role-${r.role}`"
                :title="roleHintOf(r.role)"
              >{{ roleLabel(r.role) }}</span>
              <span v-else class="mk-na" title="该字段没有声明角色">—</span>
            </td>
            <td class="ft__type mono">
              <span v-if="r.valueType">{{ r.valueType }}</span>
              <span v-else class="mk-na">—</span>
            </td>
            <td class="ft__flow">
              <!-- 2026-12-05 走查：链尾阶段会把 bridge 去向改写成「累积到学习者状态」，
                   而这件事在「标记」列已有「累积进学习者状态」——同一件事说两遍。
                   流向列只说「交给谁」（Skill / 阶段 / 汇入出口），累积归标记列。 -->
              <span v-for="t in flowTagsOf(r)" :key="t.label + t.kind" class="ft__to" :class="`ft__to--${t.kind}`">{{ t.label }}</span>
              <span v-if="!flowTagsOf(r).length" class="ft__to ft__to--none">留在本阶段</span>
            </td>
            <td class="ft__marks">
              <span v-if="r.internal" class="mk-badge mk-badge--muted">内部字段</span>
              <span v-if="r.accumulate" class="mk-badge mk-badge--muted">累积进学习者状态</span>
              <span v-if="r.locked" class="mk-badge mk-badge--muted">平台锁定</span>
              <span v-if="r.drift" class="mk-badge mk-badge--warn" title="编排文件 / 契约声明与数据库登记不一致，见健康中心 field-routing / field-routing-contract">声明不一致</span>
              <span v-if="!marksOf(r).length" class="mk-na">—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <p v-if="!groups.length" class="ft__empty">本阶段编排文件未声明字段路由。</p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { groupChips, type FlowChip, type FlowChipGroup } from './dataFlow'

interface RoleMeta { id: string; label: string; hint: string }

const props = defineProps<{
  chips: FlowChip[]
  driftFieldIds: Set<string>
  promptRoleMeta: RoleMeta[]
}>()

const emit = defineEmits<{ open: [chip: FlowChip] }>()

/** 主名：编排文件声明的人话描述；没有就退回字段 id。
 *  描述里的英文枚举（`（enum positive|neutral|frustrated|confused|bored）`）
 *  在表格里会把单行撑成三行，剥到 title 里，主名只留中文那半句。 */
function humanLabel(c: FlowChip): string {
  const raw = (c.description || '').trim()
  if (!raw) return c.short
  const head = raw.replace(/（[^）]*[a-zA-Z][^）]*）/g, '').replace(/\([^)]*[a-zA-Z][^)]*\)/g, '').trim()
  return head || raw
}

/** 产出方人话名：agentId 只有 skill:<id> 与 <stage>-agent 两类。
 *  2026-12-05 走查：早先两行都写 id（`teaching-turn` / `skill:teaching-turn`），
 *  读者读到同一串代码两遍。现主名说「它是什么」，次行才给 id。 */
function producerLabel(agentId: string): string {
  if (agentId.endsWith('-agent')) {
    const stage = agentId.replace(/-agent$/, '')
    return `${stage} 阶段基座`
  }
  return `Skill · ${agentId.replace(/^skill:/, '')}`
}

interface Row extends FlowChip {
  producerLabel: string
  /** 主名：编排文件声明的人话描述；没有就退回字段 id */
  label: string
  drift: boolean
}

const groups = computed(() => {
  let offset = 0
  return groupChips(props.chips).map((g: FlowChipGroup) => {
    const rows: Row[] = g.chips.map((c) => ({
      ...c,
      producerLabel: producerLabel(c.agentId),
      label: humanLabel(c),
      drift: props.driftFieldIds.has(c.fieldId),
    }))
    const out = { ...g, rows, offset }
    offset += rows.length
    return out
  })
})

function roleLabel(role: string): string {
  if (!role) return '未标注'
  const m = props.promptRoleMeta.find((x) => x.id === role)
  return m?.label || role
}

/** 单格悬停释义：后端词表的 hint，让「隐式推断」这类标签不必回页头查 */
function roleHintOf(role: string): string {
  const m = props.promptRoleMeta.find((x) => x.id === role)
  return m ? `${m.label}：${m.hint}` : role
}

const roleHeadHint = computed(() => {
  const parts = props.promptRoleMeta.map((m) => `${m.label}：${m.hint}`)
  return parts.length
    ? `必填性来自字段声明的角色（后端词表单源）：${parts.join('；')}`
    : '必填性来自字段声明的角色'
})

/** 组级标记：把原先芯片上那几枚单字暗号翻成完整词，组头一次说清组内情况 */
function groupFlags(g: FlowChipGroup): string[] {
  const out: string[] = []
  if (g.hasHandoff) out.push('有跨阶段移交')
  if (g.hasAccumulate) out.push('含累积字段')
  if (g.hasInternal) out.push('含内部字段')
  if (g.chips.some((c) => props.driftFieldIds.has(c.fieldId))) out.push('有声明不一致')
  return out
}

function marksOf(r: Row): string[] {
  const out: string[] = []
  if (r.internal) out.push('internal')
  if (r.accumulate) out.push('accumulate')
  if (r.locked) out.push('locked')
  if (r.drift) out.push('drift')
  return out
}

/** 流向标签：去掉与「标记」列重复的那条（累积进学习者状态），只留「交给谁」。 */
function flowTagsOf(r: Row): FlowChip['toTags'] {
  return r.toTags.filter((t) => t.label !== '累积到学习者状态')
}
</script>

<style scoped>
/* 单列显式 minmax(0,1fr)（2026-12-05 1280 走查）：grid 的隐式 track 是 auto，
   下限是 max-content——子项的 min-width:0 也压不住它，表格的最小宽度（1080）
   会顶穿容器。写成 minmax(0,1fr) 这条轨道才允许收窄，横向滚动由 .ft__scroll 接管。 */
.ft { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; min-width: 0; }
/* 超宽屏上限（2026-12-05 4K 走查）：3495px 宽时每列被等比放大，短值列（数据族 / 类型）
   留出大片空白，长句列反而一行只有一句。限一个上限并居中，与全站内容栏同一思路。 */
.ft__scroll {
  overflow-x: auto;
  /* grid 子项默认 min-width:auto，会随内容撑到表格的最小宽度（1080）而不是
     留在容器里滚动。显式 0 才能让它在窄容器内收住、由 overflow-x 接管。 */
  min-width: 0;
  max-width: 2000px;
  margin: 0 auto;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface);
}
/* table-layout: fixed（2026-12-05 走查）：不设它时 colgroup 的百分比只是建议值，
   单元格内容会把列撑破——实测「标记」列声明 16% 却渲染成 325px，而「数据类型」
   声明 8% 反而占 129px，列宽全由内容决定。固定布局让下面那组百分比真正生效。
   窄屏下限（2026-12-05 1280 走查）：固定布局下百分比列会被压到装不下一个族名，
   `understanding` 显示成 `understandin`、`array<string>` 断成两行。整表给最小宽度，
   窄屏改为横向滚动（表格本来就该滚，不该把键名截断）。 */
.ft__table {
  width: 100%;
  min-width: 1080px;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: var(--mk-fs-micro);
}

/* 列宽（2026-12-05）：字段列最宽（主名是中文短句 + 次行 id），产出方次之；
   数据族/必填性/类型是短值，压窄；流向与标记是会长长的文字列，各留一档。 */
.ft__c-idx { width: 40px; }
.ft__c-field { width: 24%; }
.ft__c-producer { width: 15%; }
.ft__c-family { width: 11%; }
.ft__c-role { width: 8%; }
/* 类型列要装得下 `array<object>` / `array<string>`（13 字符 mono），10% × 1080 ≈ 108px */
.ft__c-type { width: 11%; }
.ft__c-flow { width: 18%; }
.ft__c-marks { width: 16%; }

.ft__table thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 7px 10px;
  text-align: left;
  font-weight: 600;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  background: var(--mk-surface);
  border-bottom: 1px solid var(--mk-line);
  white-space: nowrap;
}
.ft__num { text-align: right; color: var(--mk-faint); font-variant-numeric: tabular-nums; padding: 7px 8px; }
.ft__table thead th.ft__num { text-align: right; }

.ft__group-head th {
  padding: 7px 10px;
  text-align: left;
  background: color-mix(in srgb, var(--mk-line) 30%, var(--mk-surface));
  border-top: 1px solid var(--mk-line);
  border-bottom: 1px solid var(--mk-line);
  font-weight: 700;
}
.ft__group:first-of-type .ft__group-head th { border-top: none; }
.ft__group-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  margin-right: 6px;
  vertical-align: middle;
}
.ft__group-name { color: var(--mk-ink); }
.ft__group-count { margin-left: 8px; font-weight: 400; color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.ft__group-flag { margin-left: 6px; font-weight: 500; }

.ft__row td {
  padding: 6px 10px;
  vertical-align: top;
  border-bottom: 1px solid color-mix(in srgb, var(--mk-line) 60%, transparent);
  /* table-layout: fixed 下单元格必须能换行，否则长 id 会顶破列宽 */
  overflow-wrap: anywhere;
  line-height: 1.45;
}
.ft__row:last-child td { border-bottom: none; }
.ft__row:hover td { background: color-mix(in srgb, var(--mk-blue) 5%, var(--mk-surface)); }
.ft__row.is-drift td { background: color-mix(in srgb, var(--mk-amber) 7%, var(--mk-surface)); }

.ft__field, .ft__producer { min-width: 0; }
.ft__name { display: block; font-weight: 600; color: var(--mk-ink); line-height: 1.4; }
/* 可点的主名：样式像正文（不是蓝色链接），悬停才给出可点的信号——表格里几十行全涂蓝
   会把「哪列是主信息」这件事彻底打散。 */
.ft__name--link {
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  font-weight: 600;
  color: var(--mk-ink);
  text-align: left;
  line-height: 1.4;
  cursor: pointer;
}
.ft__name--link:hover { color: var(--mk-blue-text); text-decoration: underline; }
.ft__producer-name { display: block; color: var(--mk-ink); line-height: 1.4; }
/* 机器标识退为次行小字：读者先读人话名，需要排障时按 id 搜 */
.ft__id {
  display: block;
  margin-top: 1px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  line-height: 1.35;
  /* 机器标识按「点号/下划线分段」断行，但不在段内硬断——`time_per_sess|ion`
     这种断法看着像两个不同的键名。overflow-wrap 仍开着兜底超长段。 */
  overflow-wrap: anywhere;
  word-break: normal;
}

.ft__family-cell { white-space: nowrap; color: var(--mk-muted); }
/* 类型名是一个整体 token（`array<object>`），断行只会产生 `array<stri|ng>` 这种假值 */
.ft__type { color: var(--mk-muted); white-space: nowrap; }
.ft__role { white-space: nowrap; }

.ft__flow { display: flex; flex-wrap: wrap; gap: 4px; }
.ft__to {
  display: inline-block;
  padding: 1px 6px;
  border-radius: var(--mk-radius-sm);
  border: 1px solid var(--mk-line);
  color: var(--mk-muted);
  line-height: 1.5;
  white-space: nowrap;
}
.ft__to--stage { border-color: color-mix(in srgb, var(--mk-blue) 40%, var(--mk-line)); color: var(--mk-blue-text); }
.ft__to--skill { border-color: color-mix(in srgb, var(--mk-teal) 40%, var(--mk-line)); color: var(--mk-teal); }
.ft__to--none { color: var(--mk-faint); border-style: dashed; }

.ft__marks { display: flex; flex-wrap: wrap; gap: 4px; }
.ft__empty { margin: 0; padding: 14px; font-size: var(--mk-fs-micro); color: var(--mk-faint); text-align: center; }
</style>
