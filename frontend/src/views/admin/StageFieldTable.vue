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
  <!-- 2026-12-13 用户「字段表/连线图来回切，页面一跳一跳」：
       表格原先高度随行数增长（实测 5117px），把整页撑成滚动容器；切到连线图后
       页面内容只剩一屏，滚动位置被浏览器夹回 0，再切回来又从头开始——所以像在跳。
       表里有行时给根节点挂 is-filled，让表格在阶段面板内部滚动、页面本身不滚。
       空态不撑满（否则「没有命中」的提示会被推到面板底部看不见）。 -->
  <div ref="rootEl" class="ft" :class="{ 'is-filled': !!groups.length }" :aria-busy="loading || undefined">
    <!-- 横向可达（2026-12-10 新人走查）：表宽 980 在 900px 窗口里溢出 188px，
         而横向滚动条挂在整表底部——要滚几十屏才看得到。这里给一个常驻提示，
         并在滚动时给首列加投影，让「右边还有东西」这件事不再靠猜。 -->
    <div class="ft__scroll-shell" :class="{ 'is-scrolled': scrolled }">
    <div ref="scrollEl" class="ft__scroll" @scroll.passive="onScroll" @wheel.passive="onWheel">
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
            <th scope="col" :title="roleHeadHint">字段角色</th>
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
              <span class="ft__group-name" :title="g.family">{{ familyZh(g.family) }}</span>
              <span class="ft__group-count">{{ g.rows.length }} 个字段</span>
              <span v-for="flag in groupFlags(g)" :key="flag" class="mk-badge mk-badge--muted ft__group-flag">{{ flag }}</span>
            </th>
          </tr>
          <tr
            v-for="(r, i) in g.rows"
            :key="r.fieldId"
            class="ft__row"
            :class="{ 'is-drift': r.drift, 'is-flash': flashField === r.fieldId }"
            :data-field-row="r.fieldId"
          >
            <td class="ft__num">{{ g.offset + i + 1 }}</td>
            <td class="ft__field">
              <button
                type="button"
                class="ft__name ft__name--link"
                :title="`${r.fullLabel} · 打开字段详情`"
                @click="emit('open', r.chip)"
              >{{ r.label }}</button>
              <span class="ft__id mono" :title="r.fieldId">{{ r.fieldId }}</span>
              <span v-if="r.fieldId === 'clarification'" class="mk-badge mk-badge--muted ft__source" title="澄清契约是唯一真相源，其余兼容字段由后端派生">事实源</span>
            </td>
            <td class="ft__producer">
              <!-- 单行单一产出方（2026-12-05 收尾第 3 轮）：此前每个产出方占两行
                   （人话名 + 机器 id），goal 阶段一个字段有 skill 产 + 阶段基座转交，
                   于是「goal 阶段基座 / goal-agent / Skill · goal-conversation /
                   skill:goal-conversation」四行把整行撑到 89px，一屏只放得下 6 行。
                   现在只留真正写这个字段的那一个（skill 优先），标识合并进一行、
                   完整链路退到 title。转交关系由「流向」列表达，不在这里复读。 -->
              <span
                v-if="r.derivedFrom"
                class="ft__producer-name mono"
                :title="`兼容字段：由后端从 ${r.derivedFrom} 派生，路由里的产出方是历史声明`"
              >后端派生 · {{ r.derivedFrom }}</span>
              <span
                v-else
                class="ft__producer-name"
                :class="{ 'is-mono': r.producers.length === 0 }"
                :title="producerTitle(r)"
              >{{ producerText(r) }}</span>
            </td>
            <td class="ft__role">
              <span v-if="r.role" class="mk-badge mk-badge--muted" :title="roleHintOf(r.role)">{{ roleLabel(r.role) }}</span>
              <span v-else class="mk-na" title="该字段没有声明角色">—</span>
            </td>
            <td class="ft__type mono">
              <span v-if="r.valueType">{{ r.valueType }}</span>
              <span v-else class="mk-na">—</span>
              <span
                v-if="r.enumCount > 0 || r.constraintHint || r.derivedFrom"
                class="mk-badge mk-badge--muted ft__constraint"
                :title="r.constraintHint"
              >{{ r.derivedFrom ? '派生' : r.enumCount > 0 ? `枚举 ${r.enumCount}` : '含约束' }}</span>
            </td>
            <td class="ft__flow">
              <div class="ft__chips">
                <span
                  v-for="t in r.flows"
                  :key="t.label + t.kind"
                  class="ft__to"
                  :class="`ft__to--${t.kind}`"
                  :title="flowTitle(t)"
                >{{ t.label }}</span>
                <span v-if="!r.flows.length && !r.consumers.length" class="ft__to ft__to--none">留在本阶段</span>
                <span
                  v-for="c in r.consumers"
                  :key="c"
                  class="ft__to ft__to--consumer"
                  :title="r.consumers.join('\n')"
                >{{ shortConsumer(c) }}</span>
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
    <button
      v-if="overflowing && !atEnd"
      type="button"
      class="ft__more"
      title="表格右侧还有列（标记 / 数据族等），点击向右滚动"
      @click="scrollMore"
    >还有列 →</button>
    </div>

    <!-- 空态分两种（2026-12-10 用户走查）：搜「掌握度」得 0 行时，原话是
         「本阶段编排文件未声明字段路由」——那是在撒谎（本阶段有 39 条，只是没命中筛选）。
         读者会据此以为这个阶段压根没字段。带筛选时给「无命中 + 清除」出口。 -->
    <div v-if="loading" class="ft__empty ft__empty--loading" role="status">
      <p>正在加载本阶段字段路由…</p>
    </div>
    <div v-else-if="!groups.length" class="ft__empty">
      <template v-if="filterActive">
        <p>没有字段命中当前筛选条件。</p>
        <button type="button" class="mk-btn mk-btn--sm" @click="emit('clear-filters')">清除筛选</button>
      </template>
      <p v-else>本阶段编排文件未声明字段路由。</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { groupChips, type FlowChip, type FlowChipGroup } from './dataFlow'
import { extractFieldConstraints, familyZh } from './orchestratorCopy'

interface RoleMeta { id: string; label: string; hint: string }

const props = defineProps<{
  chips: FlowChip[]
  /** 阶段详情仍在加载：空态先不要下结论，避免把「路上」说成「未声明」 */
  loading?: boolean
  driftFieldIds: Set<string>
  promptRoleMeta: RoleMeta[]
  lineageEntries?: Array<{ skillId: string; field: string; consumers: string[]; note?: string }>
  /** 从连线图「在字段表查看」带过来的字段 id：滚到那一行并闪一下（2026-12-10 各司其职） */
  focusFieldId?: string
  /** 是否有筛选生效：只用于空态文案——「筛掉了」与「真的没声明」必须分开说 */
  filterActive?: boolean
}>()

const emit = defineEmits<{ open: [chip: FlowChip]; 'clear-filters': [] }>()

/* ---- 定位（2026-12-10）：连线图点「在字段表查看」时，表格负责把人送到那一行 ----
   只做滚动 + 1.6s 高亮；不改筛选（调用方已经把筛选清空了，否则这一行可能根本不在表里）。 */
const rootEl = ref<HTMLElement | null>(null)
const flashField = ref('')
/* 横向溢出探测：只控制「还有列 →」提示与首列投影，不影响布局 */
const scrollEl = ref<HTMLElement | null>(null)
const overflowing = ref(false)
const atEnd = ref(false)
const scrolled = ref(false)
let ro: ResizeObserver | null = null
function measureOverflow() {
  const el = scrollEl.value
  if (!el) return
  overflowing.value = el.scrollWidth > el.clientWidth + 2
  atEnd.value = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2
  scrolled.value = el.scrollLeft > 2
}
function onScroll() { measureOverflow() }
/** 滚动状态补测：程序化改 scrollLeft 不一定派发 scroll（实测本环境 events=[]），
    requestAnimationFrame 循环也不可靠，所以用两次 setTimeout 补测——滚轮动作在
    默认行为之后 0/120ms 各测一次，点击「还有列」在同步改位后同样补一次。 */
function onWheel() {
  window.setTimeout(measureOverflow, 0)
  window.setTimeout(measureOverflow, 120)
}
function scrollMore() {
  const el = scrollEl.value
  if (!el) return
  /* 用瞬时定位而不是 scrollBy({behavior:'smooth'})：实测该环境里平滑滚动被忽略，
     点击后画布纹丝不动（提示也不会消失）。瞬时滚动在任何渲染环境下都确定生效。 */
  const step = Math.max(160, el.clientWidth * 0.5)
  el.scrollLeft = Math.min(el.scrollWidth - el.clientWidth, el.scrollLeft + step)
  measureOverflow()
  window.setTimeout(measureOverflow, 120)
}
onMounted(() => {
  measureOverflow()
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => measureOverflow())
    if (scrollEl.value) ro.observe(scrollEl.value)
  }
  /* 窗口变宽/收窄（含分屏、侧栏展开）时溢出状态会翻转：宽屏要收起「还有列」提示，
     窄屏要重新出现。ResizeObserver 在本环境偶尔漏拍，再挂一个 resize 兜底。 */
  window.addEventListener('resize', measureOverflow)
})
onBeforeUnmount(() => {
  ro?.disconnect()
  window.removeEventListener('resize', measureOverflow)
})
/* 待定位字段：来自别的阶段时，行要等 chips 换过一轮才出现——
   命中一次就清掉，之后用户改筛选/搜索不会再把人拽回那一行。 */
const pendingFocus = ref('')
async function moveToPending() {
  const id = pendingFocus.value
  if (!id) return
  await nextTick()
  const row = rootEl.value?.querySelector<HTMLElement>(`[data-field-row="${CSS.escape(id)}"]`)
  if (!row) return
  pendingFocus.value = ''
  /* 瞬时定位而不是 smooth：跨阶段跳一次要滚 3000+ px，平滑动画期间 tbody 会被下一轮
     渲染换掉，浏览器直接取消滚动——实测点完停在原处。瞬时定位没有这个窗口。 */
  row.scrollIntoView({ block: 'center' })
  flashField.value = id
  window.setTimeout(() => { if (flashField.value === id) flashField.value = '' }, 1600)
}
watch(() => props.focusFieldId, (id) => { pendingFocus.value = id || ''; void moveToPending() }, { immediate: true })
watch(() => props.chips, () => { if (pendingFocus.value) void moveToPending() })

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
    .replace(/[[［][^[\]［］]*[\]］]/g, '')

  // 按句号 / 分号 / 换行切句，优先取「不含代码特征」的第一句
  const parts = noParens.split(/[。；;\n]+/).map((s) => s.trim()).filter(Boolean)
  const readable = parts.find((s) => !looksLikeCode(s))
  const picked = (readable || parts[0] || '').trim()

  const cleaned = picked
    .replace(/[{}[\]]/g, '')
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
    .replace(/[a-zA-Z0-9_.:[\]{}|<>="',-]+/g, ' ')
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
  consumers: string[]
  enumCount: number
  constraintHint: string
  /** 兼容字段的派生来源（描述里的「后端由 clarification 派生兼容」） */
  derivedFrom: string | null
}

function matchConsumers(producers: Array<{ agentId: string }>, fieldId: string): string[] {
  const entries = props.lineageEntries || []
  if (!entries.length) return []
  const skillIds = new Set(producers.map((p) => p.agentId.replace(/^skill:/, '')))
  const rootSeg = fieldId.split('.')[0]
  const out: string[] = []
  for (const e of entries) {
    if (!skillIds.has(e.skillId)) continue
    if (e.field === '*' || e.field === fieldId || e.field === rootSeg || fieldId.startsWith(`${e.field}.`)) {
      for (const c of e.consumers) {
        if (!out.includes(c)) out.push(c)
      }
    }
  }
  /* 展示口径去重（2026-12-10 全量展开后暴露）：原始串里同一个消费方常有两种写法——
     `backend: x（备注）` 与 `backend: x`（shortConsumer 会剥掉括号注记），
     或 `A` 与 `A / B`（后者是同一调用点的完整文件列表）。按展示标签去掉重复与子集，
     否则「全部展开」会读出两条一模一样的去向。 */
  const uniq: string[] = []
  for (const raw of out) {
    const lab = shortConsumer(raw)
    if (uniq.some((u) => {
      const ul = shortConsumer(u)
      return ul === lab || ul.startsWith(`${lab} / `)
    })) continue
    for (let i = uniq.length - 1; i >= 0; i--) {
      if (lab.startsWith(`${shortConsumer(uniq[i])} / `)) uniq.splice(i, 1)
    }
    uniq.push(raw)
  }
  return uniq
}

function shortConsumer(raw: string): string {
  return raw
    .replace(/^frontend:\s*/i, '前端 ')
    .replace(/^backend:\s*/i, '后端 ')
    .replace(/^skill:/i, 'Skill ')
    .replace(/（[^）]*）$/, '')
    .trim()
}

/** 按 fieldId 合并：把同一字段的多条 routing 折成一行。
 *  这是 P0 修复的核心——字段表回答「这个字段是什么、谁产出、去哪」，
 *  一个字段就该只有一行；多一条 routing 只说明它被多方读写，不是多了一个字段。 */
function mergeByField(chips: FlowChip[]): MergedRow[] {
  const map = new Map<string, MergedRow>()
  for (const c of chips) {
    let row = map.get(c.fieldId)
    if (!row) {
      const parsed = extractFieldConstraints(c.description)
      const hintParts: string[] = []
      if (parsed.derivedFrom) hintParts.push(`派生自 ${parsed.derivedFrom}（后端兼容字段，非模型直出）`)
      if (parsed.enumValues.length) hintParts.push(`枚举：${parsed.enumValues.join(' | ')}`)
      if (parsed.notes.length) hintParts.push(parsed.notes.join(' · '))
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
        consumers: [],
        enumCount: parsed.enumValues.length,
        constraintHint: hintParts.join('\n'),
        derivedFrom: parsed.derivedFrom,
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
      // 阶段内 Skill 的原始标签就是 agentId 裸串（`teaching-turn`），在中文表格里读作机器码。
      // 加「阶段内 →」前缀，读者一眼知道这是一步本地交接，不是对外导出。
      const label = t.kind === 'skill'
        ? `阶段内 → ${t.label}`
        : t.kind === 'agent'
          ? `→ ${t.label}`
          : t.label
      if (!row.flows.some((x) => x.label === label && x.kind === t.kind)) {
        row.flows.push({ ...t, label })
      }
    }
  }
  /* 流向只留最终去向（2026-12-05 收尾第 3 轮）：
     `汇入出口` 是阶段基座把字段收进出口闸口的**中间站**，真正的业务去向是下一阶段。
     两者并排时读者要自己推断「先到出口、再到规划」，而出口这一步对「这字段去哪」没有增量。
     所以有跨阶段目标时丢掉 bridge，只留 `交给 X 阶段`。
     只剩 bridge 的行（字段交给本阶段基座、没有跨阶段目标）不会离开本阶段——
     对它来说「出口」是实话里的反话（没出口），改说 `本阶段基座`：谁收下了它。 */
  for (const row of map.values()) {
    if (row.flows.some((f) => f.kind === 'stage')) {
      row.flows = row.flows.filter((f) => f.kind !== 'bridge')
    } else {
      for (const f of row.flows) {
        if (f.kind === 'bridge') f.label = '本阶段基座'
      }
    }
    row.consumers = matchConsumers(row.producers, row.fieldId)
  }
  return [...map.values()]
}

/* ============ 产出方展示（单行） ============
   一个字段可能同时有「Skill 真正写入」和「阶段基座转交」两条 routing。
   表格回答的是「谁写的」，转交关系由「流向」列承担，所以这里只取写入方：
   skill:* 优先（那才是产出这个字段的实现），没有 skill 时退回阶段基座。
   完整链路（含被折叠的转交方）留在 title，排障时仍可读。 */
function primaryProducer(r: MergedRow): { agentId: string; label: string } | null {
  return r.producers.find((p) => p.agentId.startsWith('skill:')) || r.producers[0] || null
}

function producerText(r: MergedRow): string {
  const p = primaryProducer(r)
  if (!p) return '—'
  // skill 的人话名与 id 同源（`skill:goal-conversation` → `goal-conversation`），
  // 一行里同时写「Skill · x」和「skill:x」纯属复读，只留人话名。
  return p.label
}

function producerTitle(r: MergedRow): string {
  const p = primaryProducer(r)
  if (!p) return '本字段没有声明产出方'
  const others = r.producers.filter((x) => x.agentId !== p.agentId)
  const lines = [`产出：${p.agentId}`]
  if (others.length) lines.push(`同一字段另有 ${others.length} 条转交声明：${others.map((x) => x.agentId).join('、')}`)
  return lines.join('\n')
}

/** 去向标签悬停释义：说明这一步在业务上意味着什么，以及它交接给谁。 */
function flowTitle(t: FlowChip['toTags'][number]): string {
  if (t.kind === 'stage') return `交给下一阶段：${t.target}`
  // 只剩 bridge 的行上文已把它改写成「本阶段基座」：字段被本阶段基座收下，不出本阶段
  if (t.kind === 'bridge') return '本阶段基座收下该字段，不出本阶段'
  if (t.kind === 'skill') return `阶段内交给 ${t.target}`
  return t.target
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
    ? `字段角色来自字段声明的 promptRole（后端词表单源）：${parts.join('；')}`
    : '字段角色来自字段声明的 promptRole'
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

/* 视图来回切换时找回阅读位置（2026-12-13「页面一跳一跳」）：
   表格是 v-if 挂载，切到连线图再切回来会重新挂载、scrollTop 归零；
   宿主在离开前取一次、回来挂载后写回，读者不会从第 40 行被丢回第 1 行。 */
function getScrollTop(): number {
  return scrollEl.value?.scrollTop ?? 0
}
function setScrollTop(top: number) {
  if (scrollEl.value) scrollEl.value.scrollTop = top
}
defineExpose({ getScrollTop, setScrollTop })
</script>

<style scoped>
/* 定位高亮：琥珀底 + 左侧 2px 竖条，1.6s 后自动退场；底色取表体所在的 --mk-bg（用 --mk-surface 会让 sticky 字段列成浅色块，2026-12-17） */
.ft__row.is-flash td {
  background: color-mix(in srgb, var(--mk-amber) 14%, var(--mk-bg));
  box-shadow: inset 0 0 0 0 transparent;
}
.ft__row.is-flash td:first-child {
  box-shadow: inset 2px 0 0 var(--mk-amber);
}
/* 横向滚动时固定「字段」列（第 2 列；第 1 列是序号，随内容滚走即可）：
   窄窗读一行时字段名是唯一不能丢的锚点。只有溢出时才会产生横向滚动，
   所以 left:0 不会与其它列错位。 */
.ft__table thead th:nth-child(2),
.ft__table tbody .ft__row td:nth-child(2) {
  position: sticky;
  left: 0;
  background: var(--ft-row-bg, var(--mk-surface));
}
.ft__table thead th:nth-child(2) { z-index: 3; }
.ft__table tbody .ft__row td:nth-child(2) { z-index: 1; }
.ft__scroll-shell.is-scrolled .ft__table thead th:nth-child(2),
.ft__scroll-shell.is-scrolled .ft__table tbody .ft__row td:nth-child(2) {
  box-shadow: 8px 0 10px -10px color-mix(in srgb, var(--mk-ink) 55%, transparent);
}
/* 单列显式 minmax(0,1fr)（2026-12-05 1280 走查）：grid 的隐式 track 是 auto，
   下限是 max-content——子项的 min-width:0 也压不住它，表格的最小宽度会顶穿容器。 */
.ft { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-2); min-width: 0; }
/* 有行时表格自己滚（2026-12-13「页面一跳一跳」）：
   行数多时 .ft 会长到 5000+px，穿透 .sfb / .orch-stage-view（都是 overflow:visible），
   把 .mk-page 变成滚动容器；切到连线图后页面内容只剩一屏，浏览器把 scrollTop 夹回 0，
   切回表格又从头开始——两次切换各跳一次。现在把剩余视高交给表格：
   根节点吃掉 .sfb 的 1fr，滚动壳和滚动区逐层 min-height:0，纵向滚动条落在表格自己身上，
   页面不再产生滚动条，两个视图的内容宽度也不再差一条滚动条的 4px。
   scrollbar-gutter:stable 让筛选把行数筛少时列宽不横跳。 */
.ft.is-filled {
  flex: 1 1 auto;
  min-height: 0;
  grid-template-rows: minmax(0, 1fr);
}
.ft.is-filled .ft__scroll-shell { min-height: 0; display: flex; flex-direction: column; }
.ft.is-filled .ft__scroll { flex: 1 1 auto; min-height: 0; overflow: auto; scrollbar-gutter: stable; }
/* 宽度完全交给页面容器（2026-12-05 收尾第 3 轮）：这里原先自己挂着 max-width: 2000px
   + margin: 0 auto，与「本阶段三层机制」各挂一份，超宽屏下两块的收窄点不同，页面出现
   两条右缘基准线。全页宽度上限现在只由 Orchestrator 的 --orch-max 一处定义
   （页头 / 页签 / 机制卡 / 工具栏 / 表格 / 连线图共用），组件内不再自钉宽度。 */
.ft__scroll-shell {
  position: relative;
  min-width: 0;
}
.ft__scroll {
  overflow-x: auto;
  min-width: 0;
  /* 不再自己描边（2026-12-09 框套框审计）：.ft__table 表头已有底线、每行已有分隔线，
     外面再套一圈 border + 圆角等于同一份边界画两遍。全站其他表格滚动壳
     （.mk-table-scroll / .frt__scroll / .tc-table）都只有 overflow-x，这里是唯一例外。 */
}
/* 右侧「还有列 →」提示：贴在表格滚动视口的右上角，只在溢出且未滚到底时出现 */
.ft__more {
  position: absolute;
  top: 4px;
  right: 6px;
  z-index: 4;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--mk-blue) 35%, var(--mk-line));
  background: var(--mk-surface);
  /* 文字/链接用 blue-text：暗色 --mk-blue 只有 3.5:1（2026-12-13 对比度复核）。 */
  color: var(--mk-blue-text);
  font-size: var(--mk-fs-micro);
  line-height: 1.5;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 1px 4px color-mix(in srgb, var(--mk-ink) 18%, transparent);
}
.ft__more:hover { background: color-mix(in srgb, var(--mk-blue) 10%, var(--mk-surface)); }
/* 空态里的「清除筛选」与工具栏同高（变量从 .sfb 继承下来；不在 sfb 内时退回 32） */
.ft__empty .mk-btn--sm { height: var(--sfb-ctl-h, 32px); }

/* table-layout: fixed 让 colgroup 的百分比真正生效（不设时列宽全由内容决定）。
   窄屏下限：固定布局下百分比列会被压到装不下一个键名，整表给最小宽度改为横向滚动。 */
.ft__table {
  width: 100%;
  min-width: 980px;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: var(--mk-fs-micro);
}

/* 列宽（2026-12-10 全量展示后重排）：这张表用 table-layout: fixed，colgroup 必须
   恰好铺满 100%。去向不再折叠成「+N」以后，15% 的流向列会把
   「后端 simulation.coordinator / quick-learn.service」切成三四行；
   字段主列让 3%、产出方让 1%，流向从 15% 提到 19%（主名列仍放得下中文名 + 机器标识）。
   合计严格 = 100：3 + 28 + 14 + 11 + 11 + 19 + 14 = 100。 */
.ft__c-idx { width: 3%; }
.ft__c-field { width: 28%; }
.ft__c-producer { width: 14%; }
.ft__c-role { width: 11%; }
.ft__c-type { width: 11%; }
.ft__c-flow { width: 19%; }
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
.ft__group-flag { margin-left: 6px; font-weight: 400; }

.ft__row td {
  padding: 7px 10px;
  /* 顶端对齐（2026-12-10 用户「对齐」）：去向不再折叠成「+N」后，一行里常有三四枚胶囊，
     行高由它们决定；再把「类型 / 标记」垂直居中，就会落在第一枚胶囊和最后一枚之间，
     与左侧字段名、右侧去向都不成线。统一顶对齐后，四列的起始行在同一条水平线上。 */
  vertical-align: top;
  border-bottom: 1px solid color-mix(in srgb, var(--mk-line) 60%, transparent);
  /* table-layout: fixed 下单元格必须能换行，否则长 id 会顶破列宽 */
  overflow-wrap: anywhere;
  line-height: 1.45;
}
.ft__row:last-child td { border-bottom: none; }
/* 行状态色写成变量：sticky 首列必须不透明，否则横向滚动时内容从底下穿过；hover / 漂移 / 闪烁统一到 --ft-row-bg。
   底色取 --mk-bg（表体所在的页面画布），不取更亮的 --mk-surface：普通单元格透明露出画布，字段列若用卡面色会成浅色块。 */
.ft__row { --ft-row-bg: var(--mk-bg); }
.ft__row:hover { --ft-row-bg: color-mix(in srgb, var(--mk-blue) 5%, var(--mk-bg)); }
.ft__row.is-drift { --ft-row-bg: color-mix(in srgb, var(--mk-amber) 7%, var(--mk-bg)); }
.ft__row.is-flash { --ft-row-bg: color-mix(in srgb, var(--mk-amber) 14%, var(--mk-bg)); }
.ft__row:hover td { background: color-mix(in srgb, var(--mk-blue) 5%, var(--mk-bg)); }
.ft__row.is-drift td { background: color-mix(in srgb, var(--mk-amber) 7%, var(--mk-bg)); }

.ft__field, .ft__producer { min-width: 0; }
.ft__name { display: block; font-weight: 600; color: var(--mk-ink); line-height: 1.4; }
/* 可点的主名：样式像正文（不是蓝色链接），悬停才给出可点的信号——表格里几十行全涂蓝
   会把「哪列是主信息」这件事彻底打散。 */
.ft__name--link {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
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
/* 产出方单行（2026-12-05 收尾第 3 轮）：只显示真正写这个字段的那一个来源。
   完整链路（含被折叠的转交方）在 title 里，悬停可读，不占行高。 */
.ft__producer-name {
  display: block;
  color: var(--mk-ink);
  line-height: 1.4;
  /* 2026-12-10 新人走查：固定列宽 + nowrap 把「Skill · profile-learner-model」截成
     「Skill · profile-learner…」，人话名恰好被切掉。允许折行（20 字符的机器 id 折两行即可）。 */
  white-space: normal;
  overflow-wrap: anywhere;
}
.ft__producer-name.is-mono { color: var(--mk-faint); }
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
.ft__source { margin-top: 3px; }
.ft__type { color: var(--mk-muted); white-space: normal; overflow-wrap: anywhere; }
.ft__constraint { display: inline-flex; margin: 4px 0 0 0; vertical-align: middle; }
.ft__role { white-space: nowrap; }

/* flex 必须挂在 td 的内层 div 上（2026-12-05 收尾，这是「标记列错位」的真正病根）：
   给 <td> 写 display: flex 会让它失去 table-cell 身份、退出表格布局，
   于是「流向」和「标记」两个 td 变成普通 flex 兄弟挤在一起——
   实测两列同起点 x=1451，「标记」看起来整列空着而内容(平台锁定/内部字段)错挤进流向格。
   列宽百分比一度被误当成元凶，其实它是受害的第二个症状。 */
.ft__chips { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
/* 流向标签降噪（2026-12-05 收尾）：原先是彩色描边胶囊，一屏几十个彩框抢注意力。
   改成 Quiet UI 的软底——中性与蓝色同族，只有「交给下一阶段」用一点蓝提示它是跨阶段动作。
   2026-12-05 第三轮补一条硬约束：`阶段内 → teaching-peer-reinforcement` 实测 253px，
   比流向列（247px）宽 16px 直接压进标记列。标签是 flex 项，nowrap 的单行文本溢出时
   不会撑开父级也不会被裁——纯靠 nowrap 维持形状，长值必然越界。
   现在允许折行 + max-width:100%，长标签在自己的格子内折成两行（行高仍 ≤2 行）。 */
.ft__to {
  display: inline-block;
  max-width: 100%;
  padding: 1px 6px;
  border-radius: var(--wf-radius-sm);
  border: 1px solid var(--mk-line);
  background: color-mix(in srgb, var(--mk-line) 22%, transparent);
  color: var(--mk-muted);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.ft__to--stage {
  border-color: color-mix(in srgb, var(--mk-blue) 26%, var(--mk-line));
  background: color-mix(in srgb, var(--mk-blue) 7%, transparent);
  color: var(--mk-blue-text);
}
.ft__to--consumer {
  border-color: color-mix(in srgb, var(--mk-role-base, var(--mk-green)) 28%, var(--mk-line));
  background: color-mix(in srgb, var(--mk-role-base, var(--mk-green)) 7%, transparent);
  color: var(--mk-ink);
}
.ft__to--none { color: var(--mk-faint); background: none; border-style: dashed; }

.ft__empty { margin: 0; padding: 14px; font-size: var(--mk-fs-micro); color: var(--mk-faint); text-align: center; }
.ft__empty--loading { color: var(--mk-muted); }
</style>
