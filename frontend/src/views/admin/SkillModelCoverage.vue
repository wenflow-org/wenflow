<template>
  <!-- Skill × 模型 × 参数 覆盖矩阵（2026-10-19：原「兜底」与同表列头「备用模型」同义不同词）。
       2026-11-04 用户「去掉降级这个功能，不要」：备用模型列 / 筛选 / 计数随降级整条下线。
       embedded：宿主（Skills.vue 的「批量模型配置」弹窗）已经给了面板与内衬，
       这里不再套第二层卡壳，也不重复弹窗标题。 -->
  <div :class="['skc', embedded ? 'skc--embedded' : 'mk-card']">
    <!-- 原型 .card__head（title + sub）：独立成卡时走 mk-card 词表；嵌入时只留计数与搜索 -->
    <div class="mk-card__head" :class="{ 'skc__head--flat': embedded }">
      <div>
        <h3 v-if="!embedded" class="mk-card__title">Skill 模型路由</h3>
        <span class="mk-card__meta">
          <template v-if="isFiltered">命中 {{ visibleRows.length }} / 共 {{ rows.length }} 个技能</template>
          <template v-else>共 {{ rows.length }} 个技能</template>
        </span>
      </div>
      <div class="mk-card__head-right">
        <MkFilterSearch v-model="keyword" placeholder="搜索 Skill / 模型" />
      </div>
    </div>
    <div class="skc__body">
      <!-- 说明段已删（2026-10-17 用户走查：这类文案没有用）：
           「未配置的技能会走平台默认」是下面「路由来源」列的原文复述；
           「对多个技能套用同一份…配置：」是表单自身的用途，输入框占位与按钮已说明。
           原 p 的 title 还挂着一条 2026-09-28 的研发事故记录，属实现历史，不该出现在界面上。 -->
      <!-- 可筛选的来源视图（2026-10-20 走查）：此前只有一张不可筛的矩阵，
           看不出「多少 Skill 在用平台默认、多少独立配置」。计数取全量口径，不随其它筛选变化。 -->
      <div class="skc__filters">
          <MkPillSelect
            v-model="sourceSelect"
            label="来源"
            aria-label="按来源筛选"
            :options="sourceOptions"
            :active="sourceFilter !== 'all'"
          />
        <button
          type="button"
          class="mk-link skc__preset"
          :disabled="!hasMainChain || bulkSaving"
          title="选中目标对话、路径规划、阶段设计、教学回合四个主链路 Skill"
          @click="selectMainChain"
        >选中主链路（4）</button>
        <!-- 2026-10-26：原「把默认还原成继承」的按钮改口「用平台默认」——
             这个动作的结果就是「本 Skill 不再单独指定模型，改用平台默认那个」，
             直接说结果，不引入「继承」这层中间概念。
             只清 model，通道/思考/参数保持原样；放筛选行右端，不挤占通道套用那一行。 -->
        <button
          type="button"
          class="mk-btn mk-btn--sm skc__inherit"
          :disabled="bulkSaving || !selected.length"
          title="清空所选技能单独指定的模型，改用平台默认模型。通道、思考与参数保持不变"
          @click="clearModelOverride"
        >用平台默认模型</button>
      </div>

      <!-- 两个独立动作（2026-12-10 走查后拆分）：此前「换模型」和「换通道」挤在同一行、
           同一个按钮里，想换模型的用户必须先填 endpoint + apiKey，否则被 guard 拦下——
           语义完全反着。模型选择器当时只是「换通道时顺带改模型」的附属品。
           现在按用户实际想做的事分成三档：
             ① 只换模型（不需要通道）：上面的「用平台默认模型」清空覆盖，下面的「设为指定模型」写死一个；
             ② 换通道（必然要 endpoint + apiKey），模型可留空不动。
           三个动作互不覆盖对方字段：只换模型的路径不碰通道，换通道的路径在 model 留空时不碰模型。 -->
      <div class="skc__apply skc__apply--model">
        <MkModelPicker
          v-model="bulk.model"
          :options="pickerOptions"
          compact
          allow-custom
          aria-label="要设为的模型"
          placeholder="选或输入模型名"
        />
        <button
          type="button"
          class="mk-btn mk-btn--primary"
          :disabled="bulkSaving || !selected.length || !bulk.model.trim()"
          title="把所选技能的模型设为这个值，不改动它们的通道与密钥"
          @click="applyModelOnly"
        >设为指定模型（{{ selected.length }}）</button>
      </div>

      <!-- 换通道是低频高级动作：默认收起，避免 endpoint / apiKey 两个空输入框
           对「只想换模型」的运营造成必须填写的压迫感。 -->
      <div class="skc__apply skc__apply--channel">
        <button
          type="button"
          class="mk-link skc__channel-toggle"
          :aria-expanded="channelOpen"
          @click="channelOpen = !channelOpen"
        >{{ channelOpen ? '收起换通道' : '换通道（高级）' }}</button>
        <template v-if="channelOpen">
          <input v-model="bulk.endpoint" class="mk-input mono" placeholder="endpoint（换通道必填，http://host:30001）" :class="{ 'is-err': bulkErr }" />
          <input v-model="bulk.apiKey" class="mk-input mono" type="password" placeholder="apiKey（换通道必填）" :class="{ 'is-err': bulkErr }" />
          <button type="button" class="mk-btn" :disabled="bulkSaving || !selected.length" @click="applyBulk">
            {{ bulkSaving ? '处理中…' : `换通道（${selected.length}）` }}
          </button>
          <span class="skc__hint">换通道只改 endpoint / apiKey；模型留空则模型不动</span>
        </template>
        <button type="button" class="mk-link" :disabled="loading" @click="load"><MkLoading v-if="loading" inline min text="加载中…" /><template v-else>刷新</template></button>
      </div>
      <!-- 刷新失败但表内仍有上次数据时：顶部错误条（空表时由下方 tone=error 空态承载，不重复） -->
      <p v-if="loadErr && rows.length" class="note note--bad" role="alert">刷新失败：{{ loadErr }}（下表仍为上次成功的数据）</p>
      <p v-if="bulkMsg" class="note" :class="{ 'note--bad': bulkErr }" :role="bulkErr ? 'alert' : 'status'" aria-live="polite">{{ bulkMsg }}</p>

      <!-- 原型 .tbl：统一 mk-table--dense 词表；长内容列（参数）走 wrap 列 -->
      <div v-if="visibleRows.length" class="mk-table-scroll">
        <table class="mk-table mk-table--dense skc__table">
          <thead>
            <tr>
              <th scope="col">
                <input
                  type="checkbox"
                  aria-label="全选技能"
                  :checked="allChecked"
                  :indeterminate="someChecked"
                  @change="toggleAll(($event.target as HTMLInputElement).checked)"
                />
              </th>
              <th
                scope="col"
                class="mk-th--sortable"
                :aria-sort="covSortState('skill')"
                @click="toggleCovSort('skill')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleCovSort('skill')">Skill<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th
                scope="col"
                class="mk-th--sortable"
                :aria-sort="covSortState('source')"
                @click="toggleCovSort('source')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleCovSort('source')">路由来源<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th
                scope="col"
                class="mk-th--sortable"
                :aria-sort="covSortState('model')"
                @click="toggleCovSort('model')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleCovSort('model')">模型<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th
                scope="col"
                class="mk-th--sortable"
                :aria-sort="covSortState('params')"
                @click="toggleCovSort('params')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleCovSort('params')" title="按覆盖项数排序">参数覆盖<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <!-- 完成度：原只读路由表独有列，合并后保留在同一行（不参与排序，属上下文状态） -->
              <th scope="col" title="上线完成度：草稿 → 已上线（来自完成度一致性核查）">完成度</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in visibleRows" :key="s.skillId">
              <td><input v-model="selected" type="checkbox" :value="s.skillId" :aria-label="`选择技能 ${s.skillId}`" /></td>
              <td>
                <!-- 英文主行（2026-10-25 用户「以英文为主」）：与 Skills 列表、详情 hero 同口径——
                     canonical id 是身份，中文 displayName 降为副行别名 -->
                <button type="button" class="mk-link skc__name mono" :title="nameTitleOf(s.skillId)" @click="emit('open-skill', s.skillId)">{{ s.skillId }}</button>
                <span v-if="aliasOf(s.skillId)" class="skc__alias" :title="aliasOf(s.skillId)">{{ aliasOf(s.skillId) }}</span>
                <!-- 归属：目录外的行（平台守门/工具链 Skill 未登记进 Skill 目录）显式说清，
                     不再落一个无解释的「—」（2026-10-31 四轮评审 P1-5） -->
                <span class="skc__agent" :title="agentTitleOf(s.skillId)">{{ agentTextOf(s.skillId) }}</span>
              </td>
              <td>
                <span class="mk-badge" :class="s.source === 'platform-default' ? 'mk-badge--muted' : 'mk-badge--ok'">
                  {{ s.source === 'platform-default' ? '用平台默认' : s.source === 'skill-channel' ? '独立通道' : '技能覆盖' }}
                </span>
              </td>
              <!-- 模型/参数两格的值可能是中文（未配置 / 平台默认），走正文；对齐靠 tabular-nums。
                   2026-10-24 用户「还 chat 上了，没有这种了」：tier 是技能自己的档位字段，
                   不是模型名的一部分；对话档是全站默认，挂在模型后面只会被读成
                   「deepseek-v4.1-flash chat」这种不存在的模型名。
                   2026-11-04 用户「为什么还在区分默认推理和对话，没有这个了。所谓的推理，是取决于
                   使用者开启的思考强度」：推理不再是「另一个模型」，连「推理」档徽章也一并撤掉——
                   一个 Skill 要不要长思考，看它的思考模式 / 推理强度，不靠档位标注。
                   2026-10-26 用户「不太想走继承这个说法」：徽章由「继承」改为「平台默认」——
                   这一格说的是「本 Skill 没单独指定，实际跑的是平台那个模型」，
                   而模型 id 就在左边写着，说「平台默认」比说「继承」更直接。 -->
              <td>
                <span class="skc__model">
                  <template v-if="s.model">
                    <span class="skc__model-id">{{ s.model }}</span>
                  </template>
                  <template v-else>
                    <span class="skc__model-id skc__model-id--inherit">{{ inheritedModelOf(s) }}</span>
                    <span class="mk-badge mk-badge--muted" :title="inheritTitleOf(s)">平台默认</span>
                  </template>
                </span>
              </td>
              <!-- 2026-10-18：整串 JSON 挤在单元格里属开发向；表内只给项数，原文进 title -->
              <td class="skc__wrap" :title="s.paramOverrides ? JSON.stringify(s.paramOverrides) : undefined">{{ overrideText(s.paramOverrides) }}</td>
              <td>
                <span
                  v-if="props.completion[s.skillId]"
                  class="mk-badge"
                  :class="props.completion[s.skillId].cls"
                  :title="props.completion[s.skillId].title"
                >{{ props.completion[s.skillId].text }}</span>
                <span v-else-if="props.recLoading" class="mk-na" title="完成度核查加载中">…</span>
                <span v-else-if="props.recError" class="mk-na" :title="`完成度核查加载失败：${props.recError}`">状态未知</span>
                <span v-else class="mk-na" :title="NOT_IN_RECON_TITLE">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <!-- 筛空 ≠ 目录空：筛选控件保留，只换空态文案（控件不能折叠/隐藏） -->
      <MkEmptyState
        v-else-if="rows.length && !loading"
        title="没有符合筛选的技能"
        description="当前来源筛选与搜索词没有命中任何 Skill。"
        action-text="清除筛选"
        @action="clearFilters"
      />
      <MkEmptyState
        v-else-if="!loading && loadErr"
        tone="error"
        title="技能覆盖数据加载失败"
        :description="loadErr"
        action-text="重试"
        @action="load"
      />
      <MkEmptyState
        v-else-if="!loading"
        title="暂无技能覆盖数据"
        description="覆盖表里还没有 Skill 记录。"
        action-text="刷新"
        @action="load"
      />
    </div>

    <!-- 模型目录候选（File-as-Truth llm-providers.json）已由 MkModelPicker 直接消费，
         datalist 不再需要（2026-10-27 原生弹层收口） -->
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { adminSkillsApi } from '@/api/adminApi'
import { useModelCatalog } from '@/composables/useModelCatalog'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import MkModelPicker from '@/components/mk/MkModelPicker.vue'
import { askConfirm, doneConfirm, failConfirm } from './useConfirm'
import { useTableSort } from './useTableSort'

/** 套用成功 → 通知宿主 Skills.vue 重拉 coverageById（#93：否则页头四张 KPI
    仍用挂载时的旧值，与矩阵同屏互相打架）；行内 Skill 名 → 打开该 Skill 运行时页签。
    2026-10-24 起宿主把原只读路由表的上下文（归属 Agent / 完成度 / 平台默认兜底链解析）
    作为映射传入，两张表合成一张。 */
const emit = defineEmits<{ (e: 'applied'): void; (e: 'open-skill', skillId: string): void }>()

const props = withDefaults(defineProps<{
  /** 嵌在宿主面板里（Skills.vue 的批量模型配置弹窗）：不渲染 mk-card 卡壳与自己的标题 */
  embedded?: boolean
  /** 平台默认模型（registry 解析后的具体 id）：未配模型的技能「生效的是什么」靠它显示。
      平台只有一个默认（2026-11-04 起不再有「平台推理默认模型」）。 */
  platformDefaultModel?: string
  /** skillId → 展示名（宿主从 Skill 目录映射；缺省回落到 skillId） */
  skillNames?: Record<string, string>
  /** skillId → 归属 Agent 文案（宿主从 Skill 目录映射） */
  agentLabels?: Record<string, string>
  /** skillId → 完成度徽章（无记录即不在对账范围） */
  completion?: Record<string, { text: string; cls: string; title: string }>
  recLoading?: boolean
  recError?: string
}>(), {
  embedded: false,
  platformDefaultModel: '',
  skillNames: () => ({}),
  agentLabels: () => ({}),
  completion: () => ({}),
  recLoading: false,
  recError: '',
})

const NOT_IN_RECON_TITLE = '一致性核查清单中没有此 Skill（不是故障）'

const { pickerOptions, load: loadModelCatalog } = useModelCatalog()
loadModelCatalog()

interface Row {
  skillId: string
  endpoint: string | null
  model: string | null
  tier: string
  source: 'skill-channel' | 'skill-model-only' | 'platform-default'
  paramOverrides: Record<string, number> | null
}

const rows = ref<Row[]>([])
/* 来源筛选 + 搜索（2026-10-20）：两者 AND；计数取全量口径 */
type SourceFilter = 'all' | Row['source']
const keyword = ref('')
const sourceFilter = ref<SourceFilter>('all')
/** 卡头「来源」下拉的字符串代理（sourceFilter 是 SourceFilter 联合） */
const sourceSelect = computed({
  get: () => sourceFilter.value,
  set: (v: string) => { sourceFilter.value = (v as SourceFilter) }
})
const sourceOptions = computed(() => [
  { value: 'all', label: `全部（${counts.value.all}）` },
  { value: 'platform-default', label: `用平台默认（${counts.value.platformDefault}）` },
  { value: 'skill-model-only', label: `技能覆盖（${counts.value.skillModelOnly}）` },
  { value: 'skill-channel', label: `独立通道（${counts.value.skillChannel}）` }
])
const counts = computed(() => {
  const out = { all: rows.value.length, platformDefault: 0, skillModelOnly: 0, skillChannel: 0 }
  for (const r of rows.value) {
    if (r.source === 'platform-default') out.platformDefault += 1
    else if (r.source === 'skill-model-only') out.skillModelOnly += 1
    else if (r.source === 'skill-channel') out.skillChannel += 1
  }
  return out
})
const isFiltered = computed(() => sourceFilter.value !== 'all' || !!keyword.value.trim())
function clearFilters(): void {
  sourceFilter.value = 'all'
  keyword.value = ''
}

/* 矩阵排序（2026-10-17 用户走查「有的列没有排序」）：数据是全量覆盖清单，
   客户端排序诚实；参数覆盖按覆盖项数排（无覆盖 = 0）。 */
const { sortState: covSortState, toggle: toggleCovSort, sortRows: sortCovRows } = useTableSort<Row>({
  accessors: {
    skill: (r) => r.skillId,
    source: (r) => r.source,
    model: (r) => r.model || '未配置',
    params: (r) => (r.paramOverrides ? Object.keys(r.paramOverrides).length : 0)
  },
  storageKey: 'wf_skc_sort'
})
/** 中文别名（displayName）：主行是英文 id，别名只在它与 id 不同时进副行（2026-10-25 英文为主） */
function aliasOf(skillId: string): string {
  const alias = String(props.skillNames[skillId] || '').trim()
  return alias && alias !== skillId ? alias : ''
}
function nameTitleOf(skillId: string): string {
  const alias = aliasOf(skillId)
  return alias ? `${skillId} · ${alias}` : skillId
}
/** 归属文案：目录有行 → Agent；目录外（覆盖表多于目录的那几个）→ 明说「平台内部 · 未入目录」，
    不再用一个「—」把「查不到归属」和「本就没有归属」混成同一格（2026-10-31 四轮评审 P1-5） */
function agentTextOf(skillId: string): string {
  return props.agentLabels[skillId] || '平台内部 · 未入目录'
}
function agentTitleOf(skillId: string): string {
  const label = props.agentLabels[skillId]
  if (label) return `归属 Agent：${label}`
  return 'Skill 目录中无此条目：该 Skill 为平台内部调用（守门 / 工具链），不参与编排阶段'
}
/** 参数覆盖单元格：只给项数（原文在 title）；整串 JSON 在列里读不出「覆盖了几项」 */
function overrideText(p: Record<string, number> | null): string {
  const n = p ? Object.keys(p).length : 0
  return n ? `${n} 项参数` : '—'
}
/** 未配模型时，这一行实际会用到哪个模型：平台只有一个默认，谁来都走它。
    （2026-11-04 前的「推理档走平台推理默认」已随该概念一并撤除。） */
function inheritedModelOf(_row: Row): string {
  return props.platformDefaultModel || '—'
}
function inheritTitleOf(_row: Row): string {
  const model = inheritedModelOf(_row)
  if (model === '—') return '本 Skill 没有单独指定模型，用平台默认模型（平台默认模型暂未加载）'
  return `本 Skill 没有单独指定模型，实际用平台默认：${model}`
}
const sortedRows = computed(() => sortCovRows(rows.value))
const visibleRows = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return sortedRows.value.filter((r) => {
    if (sourceFilter.value !== 'all' && r.source !== sourceFilter.value) return false
    if (!q) return true
    // 别名也能搜到（主行是英文 id，运营常按中文名找）；id / 模型 / endpoint 保持原口径
    return [aliasOf(r.skillId), r.skillId, r.model, r.endpoint].some((v) => typeof v === 'string' && v.toLowerCase().includes(q))
  })
})
const loading = ref(false)
const selected = ref<string[]>([])
/* 主链路 = 目标对话 → 路径规划 → 阶段设计 → 教学回合。运营通常不知道这四个 skillId，
   却最常需要一起换模型；给一枚预设勾选，避免在 33 行里凭记忆找。 */
const MAIN_CHAIN_SKILL_IDS = ['goal-conversation', 'path-planning', 'path-task-design', 'teaching-turn']
const hasMainChain = computed(() => rows.value.some((r) => MAIN_CHAIN_SKILL_IDS.includes(r.skillId)))
function selectMainChain(): void {
  const wanted = new Set(MAIN_CHAIN_SKILL_IDS)
  selected.value = rows.value.filter((r) => wanted.has(r.skillId)).map((r) => r.skillId)
}
const bulk = ref({ endpoint: '', apiKey: '', model: '' })
/** 换通道输入默认收起（低频高级动作；见模板注释） */
const channelOpen = ref(false)
const bulkSaving = ref(false)
const bulkMsg = ref('')
const bulkErr = ref(false)
/** 列表加载失败（#92）：与「套用失败」分开——此前共用一个 bulkErr，
    加载失败时 endpoint/apiKey 被染红（用户什么都没填却被指为无效） */
const loadErr = ref('')

/** axios 错误文本归一（unknown 收窄；管理端错误体 {error:{message}}） */
function httpErrText(e: unknown): string {
  const err = e as { response?: { data?: { error?: { message?: string } } }; message?: string }
  return err?.response?.data?.error?.message || err?.message || String(e)
}

/* 全选只作用于当前可见（筛选后）的行：否则「筛出 3 行、点全选」会静默选上全部 32 个。
   取消全选也只撤可见行，筛选外的已选项保留。 */
const allChecked = computed(() => visibleRows.value.length > 0 && visibleRows.value.every((r) => selected.value.includes(r.skillId)))
/** 部分选中（可见行里有选中的且未全选）：全选框呈 indeterminate，用户才看得出「已选 M/N」 */
const someChecked = computed(() => visibleRows.value.some((r) => selected.value.includes(r.skillId)) && !allChecked.value)

function toggleAll(on: boolean) {
  const ids = visibleRows.value.map((r) => r.skillId)
  selected.value = on
    ? Array.from(new Set([...selected.value, ...ids]))
    : selected.value.filter((id) => !ids.includes(id))
}

async function load() {
  loading.value = true
  loadErr.value = ''
  try {
    const res = await adminSkillsApi.getSkillModelCoverage()
    const data = res.data?.data as { skills?: Row[] } | undefined
    rows.value = data?.skills || []
  } catch (e) {
    loadErr.value = httpErrText(e)
    rows.value = []
  } finally {
    loading.value = false
  }
}

/** 用平台默认模型：只把 model 置空，其余配置不动（后端 clearModel 契约） */
async function clearModelOverride() {
  if (bulkSaving.value || !selected.value.length) return
  const count = selected.value.length
  const ok = await askConfirm({
    title: '用平台默认模型',
    // 2026-11-04 文案口径：删尾巴「可随时在 Skill 运行时重新指定模型」——教用法/自我宣告，只留状态陈述
    message: `将清空选中的 ${count} 个技能单独指定的模型，改用平台默认模型。通道与参数覆盖保持不变。`,
    confirmText: '清空模型覆盖',
    busy: true,
    danger: false,
  })
  if (!ok) return
  bulkSaving.value = true
  bulkMsg.value = ''
  bulkErr.value = false
  /* busy 模式契约：Confirmed 后由业务收尾关窗（success → doneConfirm / 失败 → failConfirm）。
     此前这里两个都没调 → 弹窗永久停在「处理中…」；busy 态下取消/Esc/遮罩点击全被禁用，
     用户只能刷新页面。后端其实已经写成功，所以表现为「看起来没生效」。 */
  let settled = false
  try {
    const res = await adminSkillsApi.bulkApplySkillModelConfig({
      skillIds: selected.value,
      clearModel: true,
    })
    const data = res.data?.data as { applied?: number; failed?: number; results?: Array<{ skillId: string; ok: boolean; error?: string }> } | undefined
    const failed = (data?.results || []).filter((r) => !r.ok)
    const applied = data?.applied ?? 0
    bulkErr.value = failed.length > 0
    bulkMsg.value = failed.length
      ? `已改为用平台默认 ${applied} 个，失败 ${failed.length} 个：${failed.map((f) => `${f.skillId}（${f.error}）`).join('；')}`
      : `已改为用平台默认模型 ${applied} 个`
    /* 部分失败也属「业务已结束」：关窗并让下方 bulkMsg 承担结果说明 */
    doneConfirm()
    settled = true
    await load()
    /* 全部成功就清掉勾选：弹窗还开着时留着上一次选择，容易手滑再提交一遍。
       部分失败保留选择，方便只处理失败行。 */
    if (!failed.length) selected.value = []
    emit('applied')
  } catch (e) {
    bulkErr.value = true
    bulkMsg.value = `清空失败：${httpErrText(e)}`
    failConfirm()
    settled = true
  } finally {
    bulkSaving.value = false
    /* 兜底：任何意外路径（如 load() 抛错）都必须关窗，否则同样死锁 */
    if (!settled) failConfirm()
  }
}

/** 只把模型设为指定值：不碰 endpoint / apiKey / 思考 / 参数。
   后端 bulk-apply 在缺省字段时原样跳过（pickEditableConfig → undefined → Prisma 不改），
    故这里只需提交 skillIds + model；不走通道校验（那是换通道才需要的）。 */
async function applyModelOnly() {
  if (bulkSaving.value || !selected.value.length) return
  const model = bulk.value.model.trim()
  if (!model) {
    bulkErr.value = true
    bulkMsg.value = '请先选择或输入要设为的模型。想改用平台默认，用上面的「用平台默认模型」。'
    return
  }
  const count = selected.value.length
  const ok = await askConfirm({
    title: '设为指定模型',
    message: `将把选中的 ${count} 个技能的模型设为 ${model}。它们的通道、密钥、思考与参数覆盖保持不变。`,
    confirmText: '设为该模型',
    busy: true,
    /* 可随时改回：不是不可恢复操作 */
    danger: false,
  })
  if (!ok) return
  bulkSaving.value = true
  bulkMsg.value = ''
  bulkErr.value = false
  let settled = false
  try {
    const res = await adminSkillsApi.bulkApplySkillModelConfig({
      skillIds: selected.value,
      model,
      tier: 'chat',
    })
    const data = res.data?.data as { applied?: number; failed?: number; results?: Array<{ skillId: string; ok: boolean; error?: string }> } | undefined
    const failed = (data?.results || []).filter((r) => !r.ok)
    const applied = data?.applied ?? 0
    bulkErr.value = failed.length > 0
    bulkMsg.value = failed.length
      ? `已把 ${applied} 个技能的模型设为 ${model}，失败 ${failed.length} 个：${failed.map((f) => `${f.skillId}（${f.error}）`).join('；')}`
      : `已把 ${applied} 个技能的模型设为 ${model}`
    doneConfirm()
    settled = true
    await load()
    /* 全部成功就清掉勾选：弹窗还开着时留着上一次选择，容易手滑再提交一遍。
       部分失败保留选择，方便只处理失败行。 */
    if (!failed.length) selected.value = []
    emit('applied')
  } catch (e) {
    bulkErr.value = true
    bulkMsg.value = `设置失败：${httpErrText(e)}`
    failConfirm()
    settled = true
  } finally {
    bulkSaving.value = false
    if (!settled) failConfirm()
  }
}

async function applyBulk() {  if (bulkSaving.value || !selected.value.length) return
  // 空 endpoint/apiKey 会把所选技能的通道与密钥覆写成空串（静默清掉已配的独立通道，
  // 正是本卡开头那句「未配置 = 走平台默认」的同型事故）。这里显式拦住并给出原因。
  const endpoint = bulk.value.endpoint.trim()
  const apiKey = bulk.value.apiKey.trim()
  if (!endpoint || !apiKey) {
    bulkErr.value = true
    bulkMsg.value = `换通道需要 endpoint 与 apiKey：留空提交会把所选技能的通道/密钥清空。只想换模型的话，用上面的「设为指定模型」，它不需要填通道。`
    return
  }
  const ok = await askConfirm({
    title: '批量套用通道配置',
    message: `将把 endpoint 与 apiKey 覆盖到选中的 ${selected.value.length} 个技能（model 留空则不覆盖）。\n这会替换这些技能已有的独立通道与密钥，且不可撤销。`,
    confirmText: '覆盖套用',
    busy: true,
    /* 不可撤销地替换已配通道与密钥：按危险操作处理（红底确认钮） */
    danger: true,
  })
  if (!ok) return
  bulkSaving.value = true
  bulkMsg.value = ''
  bulkErr.value = false
  /* busy 模式契约同 clearModelOverride：业务结束必须关窗，否则「处理中…」死锁 */
  let settled = false
  try {
    const res = await adminSkillsApi.bulkApplySkillModelConfig({
      skillIds: selected.value,
      endpoint,
      apiKey,
      model: bulk.value.model.trim() || undefined,
      tier: 'chat',
    })
    const data = res.data?.data as { applied?: number; failed?: number; results?: Array<{ skillId: string; ok: boolean; error?: string }> } | undefined
    const failed = (data?.results || []).filter(r => !r.ok)
    const applied = data?.applied ?? 0
    bulkErr.value = failed.length > 0
    // 结果句拆成「已套用 N 个 / 失败 M 个」两个可读片段（读屏也拿得到唯一反馈）
    bulkMsg.value = failed.length
      ? `已套用 ${applied} 个，失败 ${failed.length} 个：${failed.map(f => `${f.skillId}（${f.error}）`).join('；')}`
      : `已套用 ${applied} 个，全部成功`
    doneConfirm()
    settled = true
    await load()
    // 通知宿主重拉 coverage（#93）：页头四张 KPI 同屏跟随
    emit('applied')
  } catch (e) {
    bulkErr.value = true
    bulkMsg.value = `套用失败：${httpErrText(e)}`
    failConfirm()
    settled = true
  } finally {
    bulkSaving.value = false
    if (!settled) failConfirm()
  }
}

onMounted(load)
</script>

<style scoped>
/* 卡体：与 mk-card__head 的 16px 内边距同档 */
.skc { display: grid; }
/* 嵌入宿主面板（2026-10-24）：「批量模型配置」弹窗已给标题与内衬，这里不再套卡壳，
   卡头只留计数与搜索，正文不再二次缩进。
   2026-11-02 评审：嵌入档 gap 归零后，筛选行右端的「用平台默认模型」按钮紧贴卡头搜索框，
   压住它的焦点环（两个控件的边框叠在一起）。仍不留内衬，但保留卡头与正文的间距。 */
.skc--embedded { min-width: 0; gap: var(--mk-space-3, 12px); }
.skc--embedded .skc__head--flat { padding: 0; border-bottom: 0; }
.skc--embedded .skc__body { padding: 0; }
.skc__body { display: grid; gap: var(--mk-space-3); padding: var(--mk-space-4); }
/* 原型 .note：说明行（surface-2 底 + muted 小字） */
.note {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
}
.note b { color: var(--mk-ink); }
.note--bad { background: var(--mk-red-bg); color: var(--mk-red); }
/* 筛选行：pills 与动作同一节奏 */
.skc__filters { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-2) var(--wf-space-3); }
/* 右端常驻的批量动作：与左侧筛选分开，避免被误读成一种筛选 */
.skc__inherit { margin-left: auto; }
.skc__name { font-family: var(--mk-mono); text-align: left; }
/* 中文别名：主行是英文 id，别名降为副行（2026-10-25 英文为主） */
.skc__alias { display: block; margin-top: 2px; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.4; }
/* 归属 Agent：Skill 名下副行（原只读路由表的列，合并后不另占一列） */
.skc__agent { display: block; margin-top: 2px; font-size: var(--mk-fs-micro); color: var(--mk-faint); line-height: 1.4; }
.skc__model { display: inline-flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.skc__model-id { overflow-wrap: break-word; }
/* 继承值：弱化色，和「技能覆盖」的实值区分开（值是真的，来源不是本行） */
.skc__model-id--inherit { color: var(--mk-muted); }
/* model 列给下限：表格 auto 布局在卡片里会把这一列压到 20px，模型 ID 被拆成一字一行。
   2026-10-24 合并后加了两列：下限从 220 收到 160，连同 wrap 列收窄，避免 1280 下必须横滚 */
.skc__table th:nth-child(4),
.skc__table td:nth-child(4) { min-width: 160px; }
/* 完成度列（2026-11-04 备用模型列下线后由第 7 列前移为第 6 列）：徽章宽度固定，不需要参与伸展 */
.skc__table th:nth-child(6),
.skc__table td:nth-child(6) { width: 84px; }
.skc__apply { display: flex; flex-wrap: wrap; gap: var(--wf-space-2); align-items: center; }
/* 两行动作分档（2026-12-10）：模型一行、通道一行，中间一条细分割线告诉眼睛「这是两件事」，
   而不是一串同样样式的控件并排（此前用户会以为必须全填）。 */
.skc__apply--channel {
  padding-top: 10px;
  border-top: 1px dashed var(--mk-line);
}
.skc__apply--model :deep(.mk-mp__control) { min-width: 240px; }
.skc__hint { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.skc__apply .mk-input { max-width: 280px; }
.skc__apply .is-err { border-color: var(--mk-red); }
/* 控件同高（2026-12-09 用户「这个页面是不是就没检测到，输入框搜索框大小都不一样」）：
   本弹窗同屏四种高度——搜索框 / 胶囊走 --mk-ctrl-h，输入框走 --mk-field-h，
   按钮走 ctrl+2，模型选择器还写死过 32。弹层内部是表单语境（mk-select.css 已有
   「弹层内一律 --mk-field-h」判例），这里把三行里的交互控件统一到表单档。 */
.skc :deep(.mk-filter__input),
.skc :deep(.mk-pill),
.skc__filters .mk-btn,
.skc__apply .mk-input,
.skc__apply .mk-btn,
.skc__apply :deep(.mk-mp__control) {
  height: var(--mk-field-h);
}
/* 原型 .tbl td.wrap：长文本列（参数覆盖）换行不截断 */
.skc__table td.skc__wrap { white-space: normal; overflow-wrap: anywhere; min-width: 140px; max-width: 240px; }
</style>
