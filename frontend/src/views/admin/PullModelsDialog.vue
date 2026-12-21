<template>
  <!-- 上游模型清单（2026-10-28 用户「应用商店级的选择弹窗」）。
       2026-11-04 用户「文案不要…我们不做模型类型区分。不分什么对话非对话，这个页面就是拉取列表测试添加」：
       撤掉按用途分的页签与「建议归入向量/重排」的判词，清单原样列出——能勾的勾、已添加的置灰。
       2026-11-05 用户「连接设置和添加模型合并到一起吧，只保留添加模型」：
       对话卡的连接（地址 / 密钥 / 重试 / RPM / 重置）搬到本弹窗顶部的 conn 槽里，
       卡头不再另挂一个「连接设置」入口——一次弹窗既配连接又选模型。
       2026-11-09 用户走查（图 2）：满屏绿色「可添加」既没有信息量（整列同值），
       又和「已添加」的真相打架（已挂上的模型仍显示可添加、还能重复勾）。
       现在：默认只看「未添加」，全选移到表头第一列，底部只留手动录入 + 已选数 + 两个按钮。
       2026-11-10 用户「这里到预判标签，不要了」：撤掉「预判标签」整列与底部那句
       「能力按模型名预判」——名字推断不落到卡面，能力改由引入后的「配置」里看；
       「已添加」标记并入名称格，仍能一眼区分已挂上的行。 -->
  <Teleport v-if="open" to="body">
    <div ref="maskRef" class="mk-modal">
      <div ref="panelRef" class="mk-modal__panel pmd" role="dialog" aria-modal="true" :aria-label="title" @keydown.enter="onEnterSubmit">
        <div class="mk-modal__head">
          <h3 class="mk-modal__title">{{ title }}</h3>
          <button type="button" class="mk-modal__close" aria-label="关闭" @click="close"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
        </div>

        <div class="mk-modal__body">
          <div class="pmd-toolbar">
            <input
              v-model="query"
              class="mk-field__input pmd-filter"
              placeholder="搜索模型名称或厂商…"
              aria-label="搜索模型"
              autocomplete="off"
            />
            <!-- 类型视图（2026-11-11 用户评审）：上游清单是混合的，对话弹窗默认只推荐对话模型；
                 向量 / 重排 / 其它不隐藏，切「全部模型」就能选，误判时也有出口。
                 规则在后端（inferModelType），前端不维护模型名单。 -->
            <!-- 两组筛选各带一枚小标签（2026-12-13 用户「接入不顺手」）：
                 原先五枚胶囊并排、只靠一条竖线分隔，「推荐对话」与「未添加」看起来像
                 同一组互斥页签，要读完才知道一个筛类型、一个筛添加状态。 -->
            <span v-if="showKinds" class="pmd-group-label" aria-hidden="true">类型</span>
            <div v-if="showKinds" class="mk-seg pmd-kind" role="group" aria-label="按模型类型筛选">
              <button
                v-for="k in kindOptions"
                :key="k.key"
                type="button"
                class="mk-seg__item"
                :class="{ 'mk-seg__item--active': kindView === k.key }"
                :aria-pressed="kindView === k.key"
                @click="kindView = k.key"
              >{{ k.label }}</button>
            </div>
            <!-- 添加状态（2026-11-09）：默认只看未添加——省掉整列同值的绿标签，
                 也免得已挂上的模型在「全部」里被再勾一次。计数是清单规模，不随搜索变。
                 键盘契约同 MkSubTabs：方向键在页签间移动并切换、roving tabindex、Home/End。 -->
            <span class="pmd-group-label" aria-hidden="true">状态</span>
            <div class="mk-seg pmd-view" role="tablist" aria-label="按添加状态筛选" @keydown="onViewKeydown">
              <button
                v-for="(v, i) in viewOptions"
                :key="v.key"
                :ref="(el) => setViewRef(el, i)"
                type="button"
                class="mk-seg__item"
                role="tab"
                :aria-selected="view === v.key"
                :tabindex="view === v.key ? 0 : -1"
                :class="{ 'mk-seg__item--active': view === v.key }"
                @click="view = v.key"
              >{{ v.label }}</button>
            </div>
            <!-- 清单是「这次拉取」的快照：改了连接就重拉（2026-11-05 合并弹窗后，
                 重拉与改连接同处一屏，不再需要回卡头找入口） -->
            <button
              type="button"
              class="mk-btn mk-btn--sm pmd-refetch"
              :disabled="loading"
              @click="emit('refetch')"
            >{{ loading ? '拉取中…' : models.length ? '重新获取' : '获取模型' }}</button>
          </div>

          <!-- 失败事实始终上屏：旧清单非空或连接已改动时，stale 文案不能顶替这次失败 -->
          <p v-if="error" class="pmd-empty pmd-empty--bad pmd-error-banner" role="alert">{{ error }}</p>
          <div class="pmd-list" :class="{ 'pmd-list--stale': stale && !loading }">
            <!-- 表头搬进滚动容器做 sticky（2026-12-09 走查「加载不全，测试结构」）：
                 原先表头在 .pmd-list 之外，而列表自带 1px 边框 + 纵向滚动条，
                 两边的可用宽度差 5px，栅格起点因此对不齐；更麻烦的是 .pmd-list 自己
                 max-height:44vh 内滚、.mk-modal__body 又一层 overflow-y:auto——
                 双层滚动，滚到哪儿由指针落点决定，首行被切掉半截、末行也被切掉半截，
                 看着像「只加载了一部分」。放进同一个滚动容器后，表头与行的内容宽度
                 必然一致（同一个 padding box），表头用 sticky 常驻。 -->
            <div class="pmd-cols">
              <!-- 全选移到表头（2026-11-09 用户「把右下角那句全选移回表头第一列」）：
                   点表头勾即全选当前列表里**可添加**的行 -->
              <label class="pmd-cols__pick" :title="allPickTitle">
                <input
                  type="checkbox"
                  :checked="allVisibleSelected"
                  :indeterminate="someVisibleSelected && !allVisibleSelected"
                  :disabled="!selectableVisibleRows.length"
                  :aria-label="allPickTitle"
                  @change="toggleAll"
                />
              </label>
              <span>模型标识</span>
              <span>连通状态</span>
              <span class="pmd-cols__act">操作</span>
            </div>
            <p v-if="loading" class="pmd-empty">正在拉取模型清单…</p>
            <p v-else-if="stale" class="pmd-empty">清单已过期</p>
            <p v-else-if="!models.length" class="pmd-empty">没有拉取到模型</p>
            <template v-else>
              <div
                v-for="row in visibleRows"
                :key="row.id"
                class="pmd-row"
                :class="{ 'pmd-row--done': row.added, 'pmd-row--off': !row.selectable }"
              >
                <label class="pmd-row__pick">
                  <input
                    v-model="selected"
                    type="checkbox"
                    :value="row.id"
                    :disabled="!row.selectable"
                    :aria-label="`选择 ${row.id}`"
                  />
                  <span class="pmd-row__name">
                    <span class="mono pmd-row__id" :title="row.id">{{ row.id }}</span>
                    <span v-if="row.display" class="pmd-row__alias" :title="row.display">{{ row.display }}</span>
                    <span v-if="aliasHintOf(row.id)" class="pmd-row__alias-hint" :title="`上游同一个模型的不同别名：${aliasHintOf(row.id)}`">{{ aliasHintOf(row.id) }}</span>
                    <!-- 已添加只在「已添加 / 全部」两个视图里出现：未添加视图里本行不存在 -->
                    <span v-if="row.added" class="mk-badge mk-badge--muted mk-badge--sm">已添加</span>
                    <!-- 「全部模型」里给非对话行一枚类型标，避免再次混选；推荐视图不印 -->
                    <span v-if="kindView === 'all' && typeLabel(row.id)" class="mk-badge mk-badge--muted mk-badge--sm">{{ typeLabel(row.id) }}</span>
                  </span>
                </label>
                <span class="pmd-row__res" :class="resClass(row.id)" :title="results[row.id]?.text">
                  <template v-if="results[row.id]">{{ resText(row.id) }}</template>
                  <span v-else class="mk-na">—</span>
                </span>
                <span v-if="providerId || tester" class="pmd-row__probe">
                  <button
                    type="button"
                    class="mk-link pmd-row__test"
                    :disabled="!!testing"
                    @click="runTest(row.id)"
                  >{{ testing === row.id ? '测试中…' : '测试' }}</button>
                </span>
                <span v-else class="pmd-row__probe"><span class="mk-na">—</span></span>
              </div>
              <p v-if="!visibleRows.length" class="pmd-empty">{{ emptyMessage }}</p>
            </template>
          </div>

          <div v-if="hint || hiddenCount" class="pmd-hint">
            <span class="pmd-hint__left">
              <span v-if="hint">{{ hint }}</span>
              <!-- 宿主按用途筛过清单时（向量 / 重排卡）给一条「看全部」的退路：
                   名字里没有 embedding / rerank 这类标记的模型会被筛掉，
                   没有这条退路就只能眼睁睁少几个能挂的模型。 -->
              <button
                v-if="hiddenCount"
                type="button"
                class="mk-link"
                @click="emit('showAll')"
              >显示全部模型（{{ models.length + hiddenCount }}）</button>
            </span>
          </div>
        </div>

        <div class="mk-modal__foot pmd-foot">
          <button v-if="allowManual" type="button" class="mk-link pmd-manual" @click="manual">
            找不到需要的模型？手动录入模型 ID
          </button>
          <span class="pmd-foot__count">已选 <b>{{ selected.length }}</b> 个</span>
          <button type="button" class="mk-btn" @click="close">取消</button>
          <!-- 单选时的直达配置（2026-11-29）：先按预设引入，再把同一行带进配置弹层，
               省掉「关弹窗 → 回列表找行 → 点配置」的折返。多选仍走批量引入。 -->
          <button
            v-if="allowConfigure && selected.length === 1"
            type="button"
            class="mk-btn"
            title="按预设引入这个模型，并立即打开配置补齐参数"
            @click="confirmAndConfigure"
          >引入并配置</button>
          <button
            type="button"
            class="mk-btn mk-btn--primary"
            :disabled="!selected.length || loading"
            @click="confirm"
          >确认引入</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { adminModelProvidersApi } from '@/api/adminApi'
import { useEscape } from './useEscape'
import { useMaskClose, useOverlay } from './useOverlay'
import { errMsg } from './live'
import { hasReadableName, readableModelName } from './modelCapabilityInference'
import { testFailureReason } from './modelTestHints'

/** 清单视图：默认「未添加」（2026-11-09 用户走查） */
type PickerView = 'missing' | 'added' | 'all'

interface PickerRow {
  id: string
  display: string
  added: boolean
  selectable: boolean
}

const props = withDefaults(defineProps<{
  /** 供应商 id：就地测试要用它自己的地址与密钥（未传 = 不渲染测试动作） */
  providerId?: string
  /** 本次拉取到的全部模型 id */
  models: string[]
  /** 上游模型的软分类（id → llm/embedding/reranker/unknown）：后端推断，前端不自建字典 */
  types?: Record<string, string>
  /** 「推荐对话 / 全部模型」切换条：只有对话卡需要；向量 / 重排卡自己按用途筛过了 */
  showKinds?: boolean
  /** 已登记进模型清单的 id：这些行只读标记「已添加」 */
  registered: string[]
  /** 弹窗标题：对话卡「添加对话模型」/ 向量卡「添加向量模型」… */
  title?: string
  /** 清单正在重新拉取（宿主在「获取模型」时置位）：列表区给进度，不给一份过期清单 */
  loading?: boolean
  /** 上一次拉取失败的人话原因：清单空时直接显示在这里 */
  error?: string
  /** 连接在清单之后被改过：清单过期，先重拉再选（避免把旧端点的模型挂到新连接上） */
  stale?: boolean
  /** 底栏「手动录入」出口（向量 / 重排的配置弹层里本来就能填模型 ID） */
  allowManual?: boolean
  /** 底栏说明；空串即不显示 */
  hint?: string
  /** 已配置模型的显示名称（id → 名称）：宿主起过名的行优先显示它 */
  labels?: Record<string, string>
  /** 宿主按用途筛掉了几条：给了就在清单下方多一条「显示全部」的出口 */
  hiddenCount?: number
  /** 清单为空时的说明（宿主自己有筛选口径时自己给：全量就是空 / 是被筛空了） */
  emptyText?: string
  /** 行内测试的实现：向量 / 重排的连接不是供应商，宿主传自己的测试函数过来；
      不传就按 providerId 走供应商测试端点。 */
  tester?: (modelId: string) => Promise<{ latency: string; text: string }>
  /** 单选时是否提供「引入并配置」（只有对话模型卡能接住这个后续动作） */
  allowConfigure?: boolean
}>(), {
  providerId: '',
  title: '添加模型',
  loading: false,
  error: '',
  stale: false,
  allowManual: true,
  allowConfigure: false,
  hint: '',
  hiddenCount: 0,
  labels: () => ({}),
  types: () => ({}),
  showKinds: true,
  emptyText: '',
  tester: undefined,
})

const emit = defineEmits<{
  /** 勾选完成：把 id 交给宿主批量引入 */
  confirm: [ids: string[]]
  /** 单选「引入并配置」：宿主先引入，成功后直接打开该模型的配置 */
  confirmConfigure: [ids: string[]]
  /** 上游没有需要的模型：转到手动录入 */
  manual: []
  /** 「获取模型 / 重新获取」：拉清单是宿主的连接动作，弹窗只发意图 */
  refetch: []
  /** 「显示全部」：把宿主筛掉的那些也要过来 */
  showAll: []
  /** 弹窗关闭（取消 / 确认 / 手动录入都算）：宿主据此收起连接的编辑态 */
  closed: []
  /** 弹窗打开：宿主据此记一份「开窗前的连接」，用于关窗回滚未保存改动 */
  opened: []
}>()

const open = ref(false)
const query = ref('')
const view = ref<PickerView>('missing')
/** 类型视图：默认推荐对话；向量 / 重排在「全部模型」里仍可选（不隐藏，只排后） */
const kindView = ref<'recommended' | 'all'>('recommended')
const selected = ref<string[]>([])
/** 正在测试的模型 id（同一时刻只跑一个：串行避免一把把上游打满） */
const testing = ref('')
/** 行内测试结果：ok 显耗时，失败显短判词（401 / 超时 / 连不上），完整报文进 title */
const results = ref<Record<string, { ok: boolean; latency: string; text: string; reason?: string }>>({})
const maskRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)

const registeredSet = computed(() => new Set(props.registered))

/** 同一个上游模型常以「裸 id / org/id / org/id:free」多行出现（如 muse-ember-1.1）。
 *  给非裸 id 标一行「同一上游：裸 id」，运营挂模型时不会把免费别名当成另一个模型。 */
function aliasHintOf(id: string): string {
  const m = /^[^/]+\/(.+?)(?::[a-z0-9._-]+)?$/i.exec(id)
  const bare = m?.[1] || ''
  return bare && props.models.includes(bare) ? `同一上游：${bare}` : ''
}

/** 预判标签（只服务「这行是什么模型」，不是落库事实）：
    非对话模型给用途，对话模型给能力；两者都判不出时给「对话」，免得单元格空着像没数据。 */
const rows = computed<PickerRow[]>(() => {
  const list = props.models.map((id) => {
    const added = registeredSet.value.has(id)
    return {
      id,
      // 运营起过名就用他的名字；没起名才按 id 现推一个可读名
      display: props.labels[id] || (hasReadableName(id) ? readableModelName(id) : ''),
      added,
      // 只有「已添加」勾不动；不再按模型角色判断能不能加（2026-11-04）
      selectable: !added,
    }
  })
  /* 已添加的行沉到末尾：首屏先给还没挂上的，sort 稳定，同组内保持上游原序。 */
  return list.sort((a, b) => Number(b.selectable) - Number(a.selectable))
})

/** 三个视图的计数用整份清单（不随搜索变），否则打字时数字乱跳 */
const viewOptions = computed<Array<{ key: PickerView; label: string }>>(() => {
  const scope = kindFilteredRows.value
  const added = scope.filter((r) => r.added).length
  return [
    { key: 'missing', label: `未添加 (${scope.length - added})` },
    { key: 'added', label: `已添加 (${added})` },
    /* 2026-12-03 视觉走查：与左侧「全部模型」并排时两个「全部」同字不同义，
       读起来像互斥页签。改名「全部状态」，与「未添加 / 已添加」成组。 */
    { key: 'all', label: `全部状态 (${scope.length})` },
  ]
})

/** 类型标签：只在「全部模型」视图里印，提醒这一行不是对话模型 */
const TYPE_LABEL: Record<string, string> = { embedding: '向量', reranker: '重排', unknown: '其它' }
function typeLabel(id: string): string {
  return TYPE_LABEL[props.types[id] || ''] || ''
}
/** 没有分类（旧后端 / 已保存清单）按对话处理：推荐视图不能因为缺字段就筛空 */
function isRecommendedType(id: string): boolean {
  const t = props.types[id]
  return !t || t === 'llm'
}
const kindOptions = computed(() => [
  { key: 'recommended' as const, label: `推荐对话 (${rows.value.filter((r) => isRecommendedType(r.id)).length})` },
  { key: 'all' as const, label: `全部模型 (${rows.value.length})` },
])
const kindFilteredRows = computed(() => {
  // 没有类型切换条（向量 / 重排卡）时，宿主已经把清单筛成该用途，这里不再二次过滤
  if (!props.showKinds || kindView.value === 'all') return rows.value
  return rows.value.filter((r) => isRecommendedType(r.id))
})

const visibleRows = computed(() => {
  const inView = kindFilteredRows.value.filter((row) =>
    view.value === 'all' ? true : view.value === 'added' ? row.added : !row.added
  )
  const q = query.value.trim().toLowerCase()
  if (!q) return inView
  return inView.filter((row) => row.id.toLowerCase().includes(q) || row.display.toLowerCase().includes(q))
})

const selectableVisibleRows = computed(() => visibleRows.value.filter((row) => row.selectable))

/** 空列表的缘由分四种：搜索无果 / 上游没回 / 当前视图下都挂上了 / 宿主自己筛过。
    宿主自己筛过清单时，它给的那句更准（是筛空了还是本来就没有）。 */
const emptyMessage = computed(() => {
  if (query.value.trim()) return '没有匹配的模型'
  if (!props.models.length) return props.emptyText || '没有拉取到模型'
  if (kindView.value === 'recommended' && kindFilteredRows.value.length < rows.value.length) {
    return '推荐视图下没有可添加的对话模型'
  }
  if (view.value === 'missing') return '暂无模型'
  if (view.value === 'added') return '暂无模型'
  return props.emptyText || '没有拉取到模型'
})
const allVisibleSelected = computed(() =>
  selectableVisibleRows.value.length > 0
  && selectableVisibleRows.value.every((row) => selected.value.includes(row.id))
)
const someVisibleSelected = computed(() =>
  selectableVisibleRows.value.some((row) => selected.value.includes(row.id))
)
const allPickTitle = computed(() =>
  selectableVisibleRows.value.length
    ? `全选当前可添加的 ${selectableVisibleRows.value.length} 个模型`
    : '当前列表没有可添加的模型'
)

/* 分段控件的键盘落点（与 MkSubTabs 同一套判据）：roving tabindex + 方向键/Home/End。 */
const viewEls = ref<(HTMLButtonElement | null)[]>([])
function setViewRef(el: unknown, i: number): void {
  viewEls.value[i] = (el as HTMLButtonElement) || null
}
function activateView(i: number): void {
  const opt = viewOptions.value[i]
  if (!opt) return
  view.value = opt.key
  // 焦点跟随选中（ARIA tabs 的 manual 激活惯例）
  requestAnimationFrame(() => viewEls.value[i]?.focus())
}
function onViewKeydown(e: KeyboardEvent): void {
  const keys = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End']
  if (!keys.includes(e.key)) return
  const n = viewOptions.value.length
  if (!n) return
  const cur = viewOptions.value.findIndex((o) => o.key === view.value)
  const from = cur >= 0 ? cur : 0
  let next = from
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (from + 1) % n
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (from - 1 + n) % n
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = n - 1
  e.preventDefault()
  activateView(next)
}

function toggleAll(): void {
  const ids = selectableVisibleRows.value.map((row) => row.id)
  if (allVisibleSelected.value) {
    selected.value = selected.value.filter((id) => !ids.includes(id))
  } else {
    selected.value = Array.from(new Set([...selected.value, ...ids]))
  }
}

function resClass(id: string): string[] {
  const r = results.value[id]
  if (!r) return []
  return [r.ok ? 'is-ok' : 'is-bad']
}

function openWith(): void {
  selected.value = []
  query.value = ''
  // 每次开窗都回「未添加」：默认视图是「这次能挂什么」（2026-11-09）
  view.value = 'missing'
  // 类型视图也回默认：上次切到「全部」不该让下一个用户再看见混合清单（2026-11-11）
  kindView.value = 'recommended'
  results.value = {}
  testing.value = ''
  open.value = true
  emit('opened')
}

/** 就地测试：向量 / 重排用宿主给的测试函数（走那条连接），对话卡走供应商测试端点。
    结果只落在本行——勾选清单不该因为一个模型失败而整块变红。 */
async function runTest(modelId: string): Promise<void> {
  if ((!props.providerId && !props.tester) || testing.value) return
  testing.value = modelId
  try {
    if (props.tester) {
      const r = await props.tester(modelId)
      results.value = { ...results.value, [modelId]: { ok: true, latency: r.latency, text: r.text || '连通正常' } }
      return
    }
    const res = await adminModelProvidersApi.test(props.providerId, { modelId })
    const data = res?.data?.data ?? {}
    results.value = {
      ...results.value,
      [modelId]: { ok: true, latency: `${data.durationMs ?? 0}ms`, text: data.content || '连通正常' },
    }
  } catch (e) {
    const text = errMsg(e)
    results.value = { ...results.value, [modelId]: { ok: false, latency: '', text, reason: testFailureReason(text) } }
  } finally {
    testing.value = ''
  }
}

/** 行内测试结果文案：成功给耗时，失败给短判词（列宽 104px，「失败 · 401」放得下） */
function resText(id: string): string {
  const r = results.value[id]
  if (!r) return ''
  if (r.ok) return `已连通 · ${r.latency}`
  return r.reason ? `失败 · ${r.reason}` : '连接失败'
}

function close(): void {
  if (!open.value) return
  open.value = false
  emit('closed')
}

function confirm(): void {
  if (!selected.value.length) return
  emit('confirm', [...selected.value])
  close()
}

/** 单选直达配置：只有宿主明确声明能接住配置弹层时才出现（向量 / 重排不渲染此按钮） */
function confirmAndConfigure(): void {
  if (!props.allowConfigure || selected.value.length !== 1) return
  emit('confirmConfigure', [...selected.value])
  close()
}

/** Enter 提交（2026-11-11 可用性）：勾选后回车即确认引入。
    搜索框里回车也走这里（有勾选时）；未勾选 / 拉取中不做任何事，避免误提交。 */
function onEnterSubmit(e: KeyboardEvent): void {
  if (e.isComposing) return
  const el = e.target as HTMLElement | null
  if (!el || el.closest('button, textarea, select, [role="tab"]')) return
  if (props.loading || !selected.value.length) return
  e.preventDefault()
  confirm()
}

function manual(): void {
  emit('manual')
  close()
}

useEscape(() => open.value, close)
useOverlay(open, panelRef)
useMaskClose(maskRef, close)

defineExpose({ openWith, isOpen: () => open.value })
</script>

<style scoped>
.pmd.mk-modal__panel { width: min(1040px, 96vw); max-width: none; height: min(880px, calc(100vh - 60px)); } /* R12：定高，防 loading→loaded 底栏「取消」下移 */
/* 面板内只有列表滚（2026-12-09）：body 改 flex 列，把剩余高度交给 .pmd-list，
   自己不再产生第二层滚动。 */
.pmd .mk-modal__body { display: flex; flex-direction: column; gap: var(--wf-space-3); overflow: hidden; flex: 1 1 auto; min-height: 0; }
.pmd .pmd-hint { flex: none; }
.pmd-toolbar {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  /* 不参与高度分配（2026-12-09）：body 改成 flex 列后，默认 flex-shrink:1 会在
     清单长时把工具栏压扁、输入框被裁。工具栏恒为内容高。 */
  flex: none;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--mk-line);
}
/* 2026-11-29 走查：搜索独占一行，两组分段与「重新获取」退到第二行——
   原先四件挤一行，1040px 弹窗里显得很局促。 */
.pmd-filter { flex: 1 1 100%; width: auto; }
/* 搜索框：撤掉浏览器原生那圈粗蓝 outline（与外层输入框边框叠成双层框），
   焦点改用本站口径——描边变蓝（2026-11-07 用户「把搜索框那圈粗大的原生蓝色 outline 焦点框去掉」） */
.pmd-filter:focus-visible { outline: none; border-color: var(--mk-blue); }
/* 两组筛选的组名（类型 / 状态）：替代原先的竖分隔线——
   标签直接说明这一组在筛什么，不必靠猜。 */
.pmd-group-label { flex: none; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.pmd-view { flex: none; }
.pmd-kind { flex: none; }
/* 拉取按钮靠右（分段与搜索留在左半：它们是同一次挑选的两步） */
.pmd-refetch { margin-left: auto; flex: none; }
.pmd-cols {
  display: grid;
  grid-template-columns: 26px minmax(0, 1fr) 104px 64px;
  gap: var(--wf-space-3);
  align-items: center;
  padding: 10px 12px 6px;
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  /* 表头与行同一套栅格 + 同一内衬，且在同一个滚动容器里（2026-12-09）：
     表头 sticky 常驻，滚动时不跟着走。底色必须与面板同面，否则行会从字下透出来。 */
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--mk-surface);
  border-bottom: 1px solid var(--mk-line);
}
.pmd-cols__pick { display: inline-flex; align-items: center; cursor: pointer; }
.pmd-cols__pick input { cursor: pointer; }
.pmd-cols__pick input:disabled { cursor: default; }
.pmd-cols__act { text-align: right; }
/* 列表是**唯一**滚动容器（2026-12-09 走查「加载不全」）：原先 .pmd-list 自己
   max-height:44vh 内滚，而外层 .mk-modal__body 也是 overflow-y:auto——两层都能滚，
   指针落在列表里滚列表、落在外层滚外层，于是首行/末行常被切一半，看着像没加载完。
   现在列表吃掉面板剩余高度（min-height:0 是 flex 子项能缩的前提），body 不再滚。
   scrollbar-gutter:stable 让有/无滚动条时行宽不跳，表头与行始终对齐。 */
.pmd-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-md);
}
.pmd-row {
  display: grid;
  grid-template-columns: 26px minmax(0, 1fr) 104px 64px;
  align-items: center;
  gap: var(--wf-space-3);
  min-height: 46px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
}
.pmd-row:last-child { border-bottom: 0; }
.pmd-row:hover { background: var(--mk-table-row-hover-bg); }
.pmd-row--off { cursor: default; }
.pmd-row--off .pmd-row__id { color: var(--mk-faint); }
@media (max-width: 900px) {
  .pmd-cols { display: none; }
  .pmd-row { grid-template-columns: 26px minmax(0, 1fr); }
  .pmd-row__res, .pmd-row__probe { grid-column: 2; }
}
.pmd-row__pick {
  display: contents;
  cursor: pointer;
}
.pmd-row--off .pmd-row__pick { cursor: default; }
.pmd-row__name { display: grid; gap: 1px; min-width: 0; }
.pmd-row__alias { color: var(--mk-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pmd-row__alias-hint { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
/* 预判标签：可能 2~3 枚（思考 / 视觉 / 代码），允许折行但行高仍受 46px 约束 */
.pmd-row__probe { display: inline-flex; align-items: center; justify-content: flex-end; }
.pmd-row__test { flex: none; font-size: var(--mk-fs-micro); }
.pmd-row__test:disabled { opacity: 0.55; cursor: default; }
.pmd-row__res {
  font-size: var(--mk-fs-micro);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pmd-row__res.is-ok { color: var(--mk-green); }
.pmd-row__res.is-bad { color: var(--mk-red); font-weight: 600; }
.pmd-row__id {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pmd-empty {
  margin: 0;
  padding: 14px 12px;
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
}
.pmd-empty--bad { color: var(--mk-red); }
/* 清单过期（连接改了还没重拉）：整块压暗，读起来像「这批不作数」而不是「可以选」 */
.pmd-list--stale { background: var(--mk-surface-2); }
.pmd-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  padding-top: 10px;
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
}
/* 说明与「显示全部」并排：两者之间要有缝，否则读成一句「…显示全部…」 */
.pmd-hint__left { display: inline-flex; align-items: center; gap: var(--wf-space-1) var(--wf-space-3); flex-wrap: wrap; min-width: 0; }
.pmd-foot { align-items: center; gap: var(--wf-space-2); }
.pmd-manual { margin-right: auto; font-size: var(--mk-fs-micro); }
.pmd-foot__count { color: var(--mk-muted); font-size: var(--mk-fs-micro); }
.pmd-foot__count b { color: var(--mk-ink); }
/* ≤640：底栏四项在手机宽度放不下一行，flex 会把按钮压到竖排换字。
   手动录入独占一行，已选数靠左、两个按钮靠右，按钮不收缩。 */
@media (max-width: 640px) {
  .pmd-foot { flex-wrap: wrap; row-gap: var(--wf-space-2); }
  .pmd-manual { width: 100%; margin-right: 0; }
  .pmd-foot__count { margin-right: auto; }
  .pmd-foot .mk-btn { flex: none; white-space: nowrap; }
}
</style>
