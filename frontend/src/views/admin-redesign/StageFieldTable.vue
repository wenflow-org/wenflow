<!--
  阶段字段流转表（2026-12-05 用户走查 Request D + 收尾第 2 轮）。

  替换掉的旧形态：三列自由画布（入口卡 → 步骤卡链 → 出口卡）+ 芯片网。

  2026-12-05 第二轮走查修掉四件事：
  1. P0 同一字段重复两行——`allRoutings` 是按「agentId × fieldId」展开的，
     一个字段既被内部 Skill 产出、又被阶段基座吸收去交接，就是两条 routing。
     实测 goal 阶段 `understanding` 撑到 55 行（23 个字段各 2 遍）、
     `confirmedProposal` 6 个字段撑到 11 行。现按 fieldId 合并成一行，
     产出方与去向一起写在同一个格里。
  2. P1「标记」列整列空置——列宽百分比合计 103%（24+15+11+8+11+18+16），
     加 40px 序号列后溢出，最后一列被压成 0 宽叠在「流向」列上。
     同时表格已按数据族分组，中间的「数据族」列逐行复读组名，整列删除。
  3. P1 代码注释与 Schema 文本漏进主标题——`understanding.time_dimensions`
     的描述里塞着 6 行开发注释、`prerequisiteDiagnostics` 直接裸露
     `[{kcId, name...}]`。主标题只留一句中文业务名，其余收进详情抽屉。
  4. P1 高饱和实心彩标降噪——必要性列与流向列统一走 Quiet UI 软标。
-->
<template>
  <div class="ft">
    <div class="ft__scroll">
      <table class="ft__table">
        <colgroup>
          <col class="ft__c-idx" />
          <col class="ft__c-field" />
          <col class="ft__c-producer" />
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
            <th scope="col" :title="roleHeadHint">必填性</th>
            <th scope="col">类型</th>
            <th scope="col">流向</th>
            <th scope="col">标记</th>
          </tr>
        </thead>

        <!-- 按数据族分组：每组一个表头行（族名 + 字段数 + 组级标记），组内逐字段一行。
             分组的意义是「同族字段一起读」，不是折叠设备——默认全展开，读者不必点开才看到内容。
             族名只在组头出现一次，不再占一列逐行复读。 -->
        <tbody v-for="g in groups" :key="g.family" class="ft__group">
          <tr class="ft__group-head">
            <th scope="colgroup" :colspan="7">
              <span class="ft__group-dot" :style="{ background: g.hue }"></span>
              <span class="ft__group-name">{{ g.family }}</span>
              <span class="ft__group-count">{{ g.rows.length }} 个字段</span>
              <span v-for="flag in groupFlags(g)" :key="flag" class="mk-badge mk-badge--muted ft__group-flag">{{ flag }}</span>
            </th>
          </tr>
          <tr v-for="(r, i) in g.rows" :key="r.fieldId" class="ft__row" :class="{ 'is-drift': r.drift }">
            <td class="ft__num">{{ g.offset + i + 1 }}</td>
            <td class="ft__field">
              <button
                type="button"
                class="ft__name ft__name--link"
                :title="`${r.fullLabel} · 打开字段详情`"
                @click="emit('open', r.chip)"
              >{{ r.label }}</button>
              <span class="ft__id mono" :title="r.fieldId">{{ r.fieldId }}</span>
            </td>
            <td class="ft__producer">
              <!-- 合并行后产出方可能有多个（skill 产出 + 阶段基座吸收）：
                   逐个列出，每个都带人话名前缀，读者能分清「谁写的」和「谁转交的」。 -->
              <span v-for="p in r.producers" :key="p.agentId" class="ft__producer-item">
                <span class="ft__producer-name">{{ p.label }}</span>
                <span class="ft__id mono" :title="p.agentId">{{ p.agentId }}</span>
              </span>
            </td>
            <td class="ft__role">
              <span v-if="r.role" class="mk-badge mk-badge--muted" :title="roleHintOf(r.role)">{{ roleLabel(r.role) }}</span>
              <span v-else class="mk-na" title="该字段没有声明角色">—</span>
            </td>
            <td class="ft__type mono">
              <span v-if="r.valueType">{{ r.valueType }}</span>
              <span v-else class="mk-na">—</span>
            </td>
            <td class="ft__flow">
              <div class="ft__chips">
                <span v-for="t in r.flows" :key="t.label + t.kind" class="ft__to" :class="`ft__to--${t.kind}`">{{ t.label }}</span>
                <span v-if="!r.flows.length" class="ft__to ft__to--none">留在本阶段</span>
              </div>
            </td>
            <td class="ft__marks">
              <div class="ft__chips">
                <span v-if="r.internal" class="mk-badge mk-badge--muted">内部字段</span>
                <span v-if="r.accumulate" class="mk-badge mk-badge--muted">累积进学习者状态</span>
                <span v-if="r.locked" class="mk-badge mk-badge--muted">平台锁定</span>
                <span v-if="r.drift" class="mk-badge mk-badge--warn" title="编排文件 / 契约声明与数据库登记不一致，见健康中心 field-routing / field-routing-contract">声明不一致</span>
                <span v-if="!marksOf(r).length" class="mk-na">—</span>
              </div>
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

/* ============ 主名清洗 ============

   编排文件里的 description 是给开发者看的注解，不是展示文案。实测样本：

   - `understanding.time_dimensions`：
     「timeModelVersion:2 时间维度快照 已废弃，仅供参考」+ 6 行 JSON 结构说明
   - `prerequisiteDiagnostics`：「[{kcId, name, reason}] 先修缺口诊断明细」
   - `conceptKcs`：「[{kcId, name, mastery}] 概念 KC 归属」

   直接当主标题会把新人的阅读节奏打断。这里的做法：只取第一句不含代码结构的中文短句，
   上限 24 字（超出截断加省略号），完整原文留在 title 与详情抽屉里。 */

/** 判定一段文字是否是「代码 / Schema / 开发备注」而不是业务说明 */
function looksLikeCode(s: string): boolean {
  return /[[\]{}]|=>|::|\bkcId\b|\bversion\b|\bTODO\b|\bFIXME\b|\bdeprecated\b|已废弃|待废/.test(s)
    || /[a-z][A-Z]/.test(s)          // camelCase
    || /[a-z]_[a-z]/i.test(s)        // snake_case（要两个字符夹一个下划线，避免误伤中文里的下划线标点）
    || /^\s*[a-z]+[A-Za-z]*\s*[:=]/.test(s)  // `key:` / `key=`
}

/** 业务主名：取第一句可读的中文，剔除代码片段；实在没有就用字段 id 的末段加中文提示 */
function humanLabel(c: FlowChip): string {
  const raw = (c.description || '').trim()
  if (!raw) return lastSegment(c.fieldId)

  /* 括号剥成对（2026-12-05 收尾第二轮）：原正则只删「左括号到含字母的内容」，
     `背景经验推断（prompt 明确不展示给前端）` 会剩下半截 `明确不展示给前端）`，
    `验收标准（…）` 剩 `验收标准）`。先整体剥掉成对括号及其内容，再句切分。 */
  const noParens = raw
    .replace(/（[^（）]*）/g, '')
    .replace(/\([^()]*\)/g, '')
    .replace(/[[［][^\[\]［］]*[\]］]/g, '')

  // 按句号 / 分号 / 换行切句，优先取「不含代码特征」的第一句
  const parts = noParens.split(/[。；;\n]+/).map((s) => s.trim()).filter(Boolean)
  const readable = parts.find((s) => !looksLikeCode(s))
  const picked = (readable || parts[0] || '').trim()

  const cleaned = picked
    .replace(/[{}\[\]]/g, '')
    .replace(/[（(]\s*[）)]/g, '')   // 剥内容后留下的空括号
    .replace(/[、·\s]*[）)]/g, '')   // 落单的右括号（连它前面的顿号一起清）
    .replace(/[（(]\s*$/, '')        // 落单的左括号
    .replace(/\s{2,}/g, ' ')
    .trim()

  if (!cleaned || looksLikeCode(cleaned)) {
    /* 原文整段都是代码/开发备注（如 time_dimensions 的「timeModelVersion:2 … 已废弃」）：
       不把机器串当主名，也不退回裸 id——从原文里捞出「第一个中文字段」当名字，
       例如「时间模型（R8，camel 化为 timeDimensions 透传 path 层）＝{…」→「时间模型」。 */
      const zh = extractZhHead(raw)
    return zh || lastSegment(c.fieldId)
  }
  return cleaned.length > 24 ? `${cleaned.slice(0, 24).trim()}…` : cleaned
}

/** 从一段混合文本里捞「开头那串连续中文」：跳过 JSON/标识符，取第一段 ≥2 字的中文 */
function extractZhHead(raw: string): string {
  // 去掉 JSON 结构、键名赋值与英文枚举后再找中文
  const stripped = raw
    .replace(/（[^（）]*）/g, '')
    .replace(/[a-zA-Z0-9_.:[\]{}|<>="',\-]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  const m = stripped.match(/[\u4e00-\u9fa5][\u4e00-\u9fa5A-Za-z0-9、（）()·\s]{1,23}/)
  if (!m) return ''
  return m[0]
    .replace(/[（(]\s*[）)]/g, '')
    .replace(/[、·\s]*[）)]/g, '')
    .replace(/[（(]\s*$/, '')
    .replace(/[、·\s]+$/, '')
    .trim()
}

/** 字段 id 末段：`understanding.time_dimensions` → `time_dimensions` */
function lastSegment(fieldId: string): string {
  const parts = fieldId.split('.')
  return parts[parts.length - 1] || fieldId
}

/** 产出方人话名：agentId 只有 skill:<id> 与 <stage>-agent 两类。 */
function producerLabel(agentId: string): string {
  if (agentId.endsWith('-agent')) {
    const stage = agentId.replace(/-agent$/, '')
    return `${stage} 阶段基座`
  }
  return `Skill · ${agentId.replace(/^skill:/, '')}`
}

interface MergedRow {
  /** 报告给父组件的代表 chip（详情抽屉用它） */
  chip: FlowChip
  fieldId: string
  /** 主名（已清洗） */
  label: string
  /** 未经截断的完整业务名，给 title 用 */
  fullLabel: string
  valueType: string
  role: string
  internal: boolean
  accumulate: boolean
  locked: boolean
  drift: boolean
  producers: Array<{ agentId: string; label: string }>
  flows: FlowChip['toTags']
}

/** 按 fieldId 合并：把同一字段的多条 routing 折成一行。
 *  这是 P0 修复的核心——分组表回答「这个字段是什么、谁产出、去哪」，
 *  一个字段就该只有一行；多一条 routing 只说明它被多方读写，不是多了一个字段。 */
function mergeByField(chips: FlowChip[]): MergedRow[] {
  const map = new Map<string, MergedRow>()
  for (const c of chips) {
    let row = map.get(c.fieldId)
    if (!row) {
      row = {
        chip: c,
        fieldId: c.fieldId,
        label: humanLabel(c),
        fullLabel: (c.description || '').trim() || lastSegment(c.fieldId),
        valueType: c.valueType,
        role: c.role,
        internal: c.internal,
        accumulate: c.accumulate,
        locked: c.locked,
        drift: props.driftFieldIds.has(c.fieldId),
        producers: [],
        flows: [],
      }
      map.set(c.fieldId, row)
    }
    // 任一条 routing 声明了这些属性，就认它（取并集，不互相覆盖）
    row.internal = row.internal || c.internal
    row.accumulate = row.accumulate || c.accumulate
    row.locked = row.locked || c.locked
    row.drift = row.drift || props.driftFieldIds.has(c.fieldId)
    if (!row.valueType && c.valueType) row.valueType = c.valueType
    if (!row.role && c.role) row.role = c.role
    if (!row.label && c.description) row.label = humanLabel(c)

    if (!row.producers.some((p) => p.agentId === c.agentId)) {
      row.producers.push({ agentId: c.agentId, label: producerLabel(c.agentId) })
    }
    for (const t of c.toTags) {
      // 「累积到学习者状态」与「标记」列的「累积进学习者状态」是同一件事，流向列不再复读
      if (t.label === '累积到学习者状态') continue
      if (!row.flows.some((x) => x.label === t.label && x.kind === t.kind)) {
        row.flows.push({ ...t })
      }
    }
  }
  return [...map.values()]
}

const groups = computed(() => {
  let offset = 0
  // groupChips 的桩：它按族分组并按数量排序，这里在每族内部再做 fieldId 合并
  return groupChips(props.chips).map((g: FlowChipGroup) => {
    const rows = mergeByField(g.chips)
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

function marksOf(r: MergedRow): string[] {
  const out: string[] = []
  if (r.internal) out.push('internal')
  if (r.accumulate) out.push('accumulate')
  if (r.locked) out.push('locked')
  if (r.drift) out.push('drift')
  return out
}
</script>

<style scoped>
/* 单列显式 minmax(0,1fr)（2026-12-05 1280 走查）：grid 的隐式 track 是 auto，
   下限是 max-content——子项的 min-width:0 也压不住它，表格的最小宽度会顶穿容器。 */
.ft { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; min-width: 0; }
/* 超宽屏上限（2026-12-05 4K 走查）：3495px 宽时每列被等比放大，短值列留白比正文还多。 */
.ft__scroll {
  overflow-x: auto;
  min-width: 0;
  max-width: 2000px;
  margin: 0 auto;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface);
}
/* table-layout: fixed 让 colgroup 的百分比真正生效（不设时列宽全由内容决定）。
   窄屏下限：固定布局下百分比列会被压到装不下一个键名，整表给最小宽度改为横向滚动。 */
.ft__table {
  width: 100%;
  min-width: 980px;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: var(--mk-fs-micro);
}

/* 列宽（2026-12-05 收尾第二轮）：这张表用 table-layout: fixed，colgroup 的宽度必须
   恰好铺满 100%。此前序号列写 40px 固定、其余六列合计正好 100%，总宽就超了 40px，
   浏览器把最后一列压成 0 宽叠在倒数第二列上——实测「标记」与「流向」同起点，
   看起来正像「标记列整列空置、内容错挤进流向格」。

   现在所有列都用百分比，合计严格 = 100：3 + 30 + 18 + 11 + 11 + 13 + 14 = 100。
   序号列 3%（1080px 表宽下约 32px）足够放三位数行号。 */
.ft__c-idx { width: 3%; }
.ft__c-field { width: 30%; }
.ft__c-producer { width: 18%; }
.ft__c-role { width: 11%; }
.ft__c-type { width: 11%; }
.ft__c-flow { width: 13%; }
.ft__c-marks { width: 14%; }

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
.ft__producer-item { display: block; }
.ft__producer-item + .ft__producer-item { margin-top: 3px; }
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

/* 类型名是一个整体 token（`array<object>`），断行只会产生 `array<stri|ng>` 这种假值 */
.ft__type { color: var(--mk-muted); white-space: nowrap; }
.ft__role { white-space: nowrap; }

/* flex 必须挂在 td 的内层 div 上（2026-12-05 收尾，这是「标记列错位」的真正病根）：
   给 <td> 写 display: flex 会让它失去 table-cell 身份、退出表格布局，
   于是「流向」和「标记」两个 td 变成普通 flex 兄弟挤在一起——
   实测两列同起点 x=1451，「标记」看起来整列空着而内容(平台锁定/内部字段)错挤进流向格。
   列宽百分比一度被误当成元凶，其实它是受害的第二个症状。 */
.ft__chips { display: flex; flex-wrap: wrap; gap: 4px; }
/* 流向标签降噪（2026-12-05 收尾）：原先是彩色描边胶囊，一屏几十个彩框抢注意力。
   改成 Quiet UI 的软底——中性与蓝色同族，只有「交给下一阶段」用一点蓝提示它是跨阶段动作。 */
.ft__to {
  display: inline-block;
  padding: 1px 6px;
  border-radius: var(--mk-radius-sm);
  border: 1px solid var(--mk-line);
  background: color-mix(in srgb, var(--mk-line) 22%, transparent);
  color: var(--mk-muted);
  line-height: 1.5;
  white-space: nowrap;
}
.ft__to--stage {
  border-color: color-mix(in srgb, var(--mk-blue) 26%, var(--mk-line));
  background: color-mix(in srgb, var(--mk-blue) 7%, transparent);
  color: var(--mk-blue-text);
}
.ft__to--none { color: var(--mk-faint); background: none; border-style: dashed; }

.ft__empty { margin: 0; padding: 14px; font-size: var(--mk-fs-micro); color: var(--mk-faint); text-align: center; }
</style>
