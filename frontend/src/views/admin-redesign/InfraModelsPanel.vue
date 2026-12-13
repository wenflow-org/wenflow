<template>
  <div id="mpp-platform-panel-infra" class="mpp-infra">
    <slot name="primary-slot" />

    <p v-if="loading && !view" class="mpp-infra__state">模型配置读取中…</p>
    <p v-else-if="failed && !suppressError" class="mpp-infra__state">
      {{ failed }}
      <button type="button" class="mk-link" @click="load">重试</button>
    </p>
    <template v-else-if="!failed && view">
      <section
        v-for="g in groups"
        :key="g.kind"
        class="mk-card mpp-eng"
      >
        <div class="mk-card__head mpp-eng__head">
          <div class="mpp-eng__id">
            <h3 class="mk-card__title" :title="purposeOf(g.kind)">{{ cardTitleOf(g.kind) }}</h3>
            <span class="mpp-type">{{ typeBadge(g.kind) }}</span>
            <span class="mpp-eng__req" :class="g.kind === 'decision' ? 'mpp-eng__req--opt' : ''">{{ g.kind === 'decision' ? '可选' : '必配' }}</span>
          </div>
          <span class="mk-badge" :class="statusOf(g.entry).cls" :title="statusOf(g.entry).title">{{ statusOf(g.entry).label }}</span>
        </div>

        <div class="mpp-eng__face">
          <p class="mpp-eng__role">{{ cardDescOf(g.kind) }}</p>
          <div class="mpp-eng__connline">
            <span class="mono mpp-eng__host" :title="endpointOf(g.entry) || '未配置地址'">{{ hostOf(g.entry) }}</span>
            <span class="mpp-eng__mode">{{ connBadgeText(g.entry) }}</span>
          </div>

          <div class="mpp-eng__current">
            <!-- 标签随配置态切换（2026-12-08 外部走查 P2-2）：未配置地址时卡面仍列出模型名
                 （BAAI/bge-m3 等），原文叫「当前模型」，读者会当成「已经配好了，怎么又说未配置」。
                 没配地址时它只是**预置候选**，一个都不会被调用。 -->
            <span class="mpp-eng__current-label">{{ statusOf(g.entry).label === '未配置' ? '预置模型' : '当前模型' }}</span>
            <span v-if="g.entry.models.length > 1" class="mpp-eng__pool">池内 {{ g.entry.models.length }} 个</span>
            <span
              v-else-if="g.entry.model"
              class="mk-badge mk-badge--default-soft mpp-eng__default-tag"
              :title="`${g.label}当前启用模型`"
            >默认</span>
            <span v-if="g.entry.models.length > 1" class="mpp-eng__select">
              <MkSelect
                :model-value="g.entry.model"
                :options="modelOptionsOf(g.kind, g.entry.models)"
                :disabled="saving"
                mono
                block
                :aria-label="`切换${g.label}`"
                @change="(next: string) => onInlineModelChange(g.kind, next)"
              />
            </span>
            <span v-else-if="g.entry.model" class="mono mpp-eng__model mpp-eng__model-box" :title="g.entry.model">{{ g.entry.model }}</span>
            <span v-else class="mpp-eng__model mpp-eng__model--none mpp-eng__model-box">未选择模型</span>
          </div>

          <span
            v-if="g.entry.model && testOf(g.kind, g.entry.model)"
            class="mk-rowres"
            :class="{ 'mk-rowres--bad': !testOf(g.kind, g.entry.model)!.ok }"
            :title="testOf(g.kind, g.entry.model)!.text"
          ><span class="mk-rowres__verdict">{{ testOf(g.kind, g.entry.model)!.ok ? '调用通过' : '调用失败' }}</span><span
            v-if="testOf(g.kind, g.entry.model)!.detail"
            class="mk-rowres__meta"
          >· {{ testOf(g.kind, g.entry.model)!.detail }}</span></span>

          <div class="mpp-eng__acts mpp-eng__acts--face">
            <button
              v-if="g.entry.model && g.entry.configured"
              type="button"
              class="mk-link"
              :disabled="isTesting(g.kind, g.entry.model)"
              @click="test(g.kind, g.entry.model)"
            >{{ isTesting(g.kind, g.entry.model) ? '测试中…' : '测试' }}</button>
            <button
              type="button"
              class="mk-link"
              @click="openDrawer(g.kind, g.entry.model ? 'models' : 'connection')"
            >配置</button>
            <button
              v-if="g.kind !== 'decision'"
              type="button"
              class="mk-link"
              @click="openAdd(g.entry)"
            >添加模型</button>
          </div>
        </div>
      </section>

      <!-- 统一居中配置弹窗：模型池 + 内联参数 + 连接设置 -->
      <Teleport to="body">
        <div v-if="drawerEntry" ref="cfgMaskRef" class="mk-modal">
          <div ref="cfgPanelRef" class="mk-modal__panel infra-cfg-modal" role="dialog" :aria-label="`${kindLabel(drawerEntry.kind)}配置`">
            <div class="mk-modal__head">
              <div class="infra-cfg-modal__head">
                <h3 class="mk-modal__title">{{ drawerTitle }}</h3>
                <span class="mk-badge" :class="statusOf(drawerEntry).cls" :title="statusOf(drawerEntry).title">{{ statusOf(drawerEntry).label }}</span>
                <span class="mpp-eng__mode">{{ connBadgeText(drawerEntry) }}</span>
              </div>
              <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeDrawer">✕</button>
            </div>
            <div class="mk-modal__body">
              <div class="mpp-drawer-tabs" role="tablist" aria-label="配置分区" @keydown="onDrawerTabKeydown">
                <button
                  type="button"
                  class="mpp-drawer-tab"
                  :class="{ 'mpp-drawer-tab--active': drawerTab === 'models' }"
                  role="tab"
                  ref="modelsTabRef"
                  :tabindex="drawerTab === 'models' ? 0 : -1"
                  :aria-selected="drawerTab === 'models'"
                  @click="drawerTab = 'models'"
                >模型与参数</button>
                <button
                  type="button"
                  class="mpp-drawer-tab"
                  :class="{ 'mpp-drawer-tab--active': drawerTab === 'connection' }"
                  role="tab"
                  ref="connectionTabRef"
                  :tabindex="drawerTab === 'connection' ? 0 : -1"
                  :aria-selected="drawerTab === 'connection'"
                  @click="switchToConnTab"
                >连接设置</button>
              </div>

        <template v-if="drawerTab === 'models'">
          <div v-if="drawerEntry.models.length" class="mpp-pool">
            <div
              v-for="m in drawerEntry.models"
              :key="m"
              class="mpp-pool__row"
              :class="{ 'mpp-pool__row--active': m === editingModel }"
              @click="selectEditModel(drawerEntry, m)"
            >
              <div class="mpp-pool__main">
                <div class="mpp-pool__idline">
                  <span class="mono mpp-eng__model" :title="m">{{ m }}</span>
                  <span
                    v-if="m === drawerEntry.model"
                    class="mk-badge mk-badge--default-soft"
                    :title="`${kindLabel(drawerEntry.kind)}当前调用的模型，池内其余模型仅备用`"
                  >默认</span>
                </div>
                <span v-if="labelOf(drawerEntry.kind, m)" class="mpp-eng__label" :title="labelOf(drawerEntry.kind, m)">{{ labelOf(drawerEntry.kind, m) }}</span>
                <span
                  v-if="testOf(drawerEntry.kind, m)"
                  class="mk-rowres"
                  :class="{ 'mk-rowres--bad': !testOf(drawerEntry.kind, m)!.ok }"
                  :title="testOf(drawerEntry.kind, m)!.text"
                ><span class="mk-rowres__verdict">{{ testOf(drawerEntry.kind, m)!.ok ? '调用通过' : '调用失败' }}</span><span
                  v-if="testOf(drawerEntry.kind, m)!.detail"
                  class="mk-rowres__meta"
                >· {{ testOf(drawerEntry.kind, m)!.detail }}</span></span>
              </div>
              <div class="mpp-pool__acts" @click.stop>
                <button
                  v-if="m !== drawerEntry.model"
                  type="button"
                  class="mk-link"
                  :disabled="saving"
                  :title="`${kindLabel(drawerEntry.kind)}运行时改用这个模型，其余模型留在池子里备用`"
                  @click="activate(drawerEntry.kind, m)"
                >设为默认</button>
                <button
                  v-if="drawerEntry.configured"
                  type="button"
                  class="mk-link mk-link--hold mk-link--hold-test"
                  :disabled="isTesting(drawerEntry.kind, m)"
                  @click="test(drawerEntry.kind, m)"
                >{{ isTesting(drawerEntry.kind, m) ? '测试中…' : '测试' }}</button>
                <div class="mk-menu">
                  <button
                    type="button"
                    class="mk-menu__btn"
                    aria-label="更多操作"
                    aria-haspopup="menu"
                    :aria-expanded="openMenu === rowKey(drawerEntry.kind, m)"
                    @click.stop="toggleMenu(rowKey(drawerEntry.kind, m))"
                  >⋯</button>
                  <div
                    v-if="openMenu === rowKey(drawerEntry.kind, m)"
                    class="mk-menu__pop"
                    role="menu"
                    aria-label="更多操作"
                    :style="popStyle"
                    @click.stop
                  >
                    <button
                      type="button"
                      class="mk-menu__item mk-menu__item--danger"
                      role="menuitem"
                      :disabled="saving || m === drawerEntry.model"
                      :title="m === drawerEntry.model ? '当前为默认模型，请先将其他模型设为默认后再删除' : '删除这个模型'"
                      @click="removeFromMenu(drawerEntry.kind, m)"
                    >删除</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div v-else class="mpp-pool__empty">
            <span class="mpp-eng__model mpp-eng__model--none">未选择模型</span>
            <span class="mpp-pool__empty-hint">{{ NO_MODEL_HINT }}</span>
          </div>

          <section v-if="editingModel" class="infra-sec">
            <div class="infra-sec__head">
              <h4 class="infra-sec__title">运行参数</h4>
            </div>
            <div class="infra-formrow">
              <label class="mk-field">
                <span class="mk-field__label">模型 ID</span>
                <input class="mk-field__input mono infra-id--locked" :value="editingModel" disabled :title="editingModel" />
              </label>
              <label class="mk-field">
                <span class="mk-field__label">显示名称</span>
                <input v-model="form.label" class="mk-field__input" placeholder="默认跟随模型 ID" />
              </label>
            </div>
            <div v-if="drawerEntry.kind === 'embedding'" class="infra-formrow infra-formrow--triple">
              <label class="mk-field">
                <span class="mk-field__label">超时（毫秒）</span>
                <input v-model.number="form.timeoutMs" class="mk-field__input mono" type="number" min="1000" max="120000" step="1000" />
              </label>
              <label class="mk-field">
                <span class="mk-field__label">批量大小</span>
                <input v-model.number="form.batchSize" class="mk-field__input mono" type="number" min="1" max="128" />
              </label>
              <label class="mk-field">
                <span class="mk-field__label">向量维度</span>
                <input v-model.number="form.dimensions" class="mk-field__input mono" type="number" min="1" max="16384" placeholder="留空由上游返回" />
              </label>
            </div>
            <div v-else class="infra-formrow">
              <label class="mk-field">
                <span class="mk-field__label">超时（毫秒）</span>
                <input v-model.number="form.timeoutMs" class="mk-field__input mono" type="number" min="1000" max="120000" step="1000" />
              </label>
            </div>
          </section>
        </template>

        <div v-else class="mpp-conn-body">
          <template v-if="drawerEntry.kind === 'decision'">
            <div class="infra-conn infra-conn--decision">
              <label class="mk-field">
                <span class="mk-field__label">服务类型</span>
                <MkSelect v-model="addConn.provider" :options="PROVIDER_OPTIONS" block />
              </label>
              <label class="mk-field">
                <span class="mk-field__label">服务地址</span>
                <input
                  v-model="addConn.endpoint"
                  class="mk-field__input mono"
                  :title="addConn.endpoint"
                  :placeholder="addConn.provider === 'custom' ? 'https://decision.example/v1/systemone' : 'https://decision.startlux.com/v1/systemone'"
                />
              </label>
            </div>
            <div class="infra-conn infra-conn--decision">
              <label class="mk-field">
                <span class="mk-field__label">模型 ID</span>
                <input
                  v-model="addConn.model"
                  class="mk-field__input mono"
                  :placeholder="addConn.provider === 'custom' ? '自建端点可留空' : 'startlux-decision-27b-autothink'"
                />
              </label>
              <label v-if="addConn.provider === 'custom'" class="mk-field">
                <span class="mk-field__label">鉴权方式</span>
                <MkSelect v-model="addConn.authStyle" :options="AUTH_STYLE_OPTIONS" block />
              </label>
              <label class="mk-field">
                <span class="mk-field__label">API Key</span>
                <input
                  v-model="addConn.apiKey"
                  class="mk-field__input"
                  type="password"
                  autocomplete="new-password"
                  :placeholder="addKeyPlaceholder"
                />
              </label>
            </div>
            <p class="infra-endpoint" :title="addResolvedEndpoint">
              实际请求 <span class="mono">{{ addResolvedEndpoint || '—' }}</span>
            </p>
            <label v-if="addEntry?.keySource === 'db' && !addConn.apiKey.trim()" class="infra-clearkey">
              <input v-model="addConn.clearKey" type="checkbox" />
              <span>清除已保存的密钥</span>
            </label>
          </template>
          <template v-else>
            <label class="infra-own">
              <input v-model="addConn.mode" type="checkbox" true-value="own" false-value="inherit" />
              <span>使用独立接口地址覆盖主通道</span>
            </label>
            <p v-if="addConn.mode === 'inherit'" class="infra-inherit">
              地址与密钥复用主通道：<span class="mono">{{ view?.platformBaseUrl || '尚未配置主通道' }}</span>
            </p>
            <template v-else>
              <div class="infra-conn" :class="{ 'infra-conn--rerank': drawerEntry.kind === 'rerank' }">
                <label class="mk-field">
                  <span class="mk-field__label">服务地址</span>
                  <input v-model="addConn.endpoint" class="mk-field__input mono" :title="addConn.endpoint" placeholder="https://api.example.com" />
                </label>
                <label class="mk-field">
                  <span class="mk-field__label">API Key</span>
                  <input
                    v-model="addConn.apiKey"
                    class="mk-field__input"
                    type="password"
                    autocomplete="new-password"
                    :placeholder="addKeyPlaceholder"
                  />
                </label>
              </div>
              <p class="infra-endpoint" :title="addResolvedEndpoint">
                实际请求 <span class="mono">{{ addResolvedEndpoint || '—' }}</span>
              </p>
              <label v-if="addEntry?.keySource === 'db' && !addConn.apiKey.trim()" class="infra-clearkey">
                <input v-model="addConn.clearKey" type="checkbox" />
                <span>清除已保存的密钥</span>
              </label>
            </template>
          </template>
        </div>
            </div>
            <div class="mk-modal__foot">
              <button
                v-if="drawerTab === 'models' && drawerEntry.kind !== 'decision'"
                type="button"
                class="mk-btn infra-cfg-modal__add"
                title="按这条能力向上游拉模型清单，勾选要挂到这条连接的模型"
                @click="openAdd(drawerEntry)"
              >＋ 添加模型</button>
              <button type="button" class="mk-btn" @click="closeDrawer">取消</button>
              <button
                v-if="drawerTab === 'models' && editingModel"
                type="button"
                class="mk-btn mk-btn--primary"
                :disabled="saving"
                @click="saveParams"
              >{{ saving ? '保存中…' : '保存参数' }}</button>
              <button
                v-else-if="drawerTab === 'connection'"
                type="button"
                class="mk-btn mk-btn--primary"
                :disabled="saving || !addConnDirty"
                :title="addConnDirty ? '保存这条能力的连接' : '没有未保存的改动'"
                @click="saveCardConn"
              >{{ saving ? '保存中…' : '保存连接' }}</button>
            </div>
          </div>
        </div>
      </Teleport>
    </template>

    <PullModelsDialog
      ref="pullDialog"
      :title="addTitle"
      :models="addModels"
      :registered="addRegistered"
      :show-kinds="false"
      :labels="addEntry?.labels ?? {}"
      :allow-manual="false"
      :loading="addLoading"
      :error="addError"
      :stale="addStale"
      :hidden-count="addHiddenCount"
      :empty-text="addEmptyText"
      :tester="testPicked"
      :hint="addHint"
      @confirm="addPicked"
      @refetch="pullUpstream()"
      @show-all="addShowAll = true"
      @closed="onAddClosed"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import PullModelsDialog from './PullModelsDialog.vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import {
  adminInfraModelsApi,
  type InfraModelEntryView,
  type InfraModelsUpdateInput,
  type InfraModelsView,
  type InfraProviderView,
} from '@/api/adminApi'
import { errMsg } from './live'
import { MODEL_TYPE_LABEL } from './modelTypeLabels'
import { inferModelCapabilities } from './modelCapabilityInference'
import { askConfirm } from './useConfirm'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import { useRowMenu } from './useRowMenu'
import { toast } from '@/utils/toast'

export interface InfraSlotSummary {
  kind: 'embedding' | 'rerank' | 'decision'
  label: string
  model: string
  configured: boolean
  connectionMode: 'inherit' | 'own'
  host: string
  endpoint: string
  statusTone: 'ok' | 'warn' | 'muted'
  statusLabel: string
  testResult: { ok: boolean; detail: string; text: string } | null
}

/** 池子空着时的那句话：弹层里的空态与保存前的拦截说的是同一件事，收一处（文案守卫 R6） */
const NO_MODEL_HINT = '这条能力还没有模型，先用「添加模型」挑一个'

type InfraKind = 'embedding' | 'rerank' | 'decision'
type ConnectionMode = 'inherit' | 'own'
type DecisionAuthStyle = 'bearer' | 'raw' | 'header'

withDefaults(defineProps<{
  /** 宿主已经用页面级错误态接管本次失败：子面板不再重复渲染自己的错误行 */
  suppressError?: boolean
}>(), { suppressError: false })

const emit = defineEmits<{
  /** 读取失败状态变化：宿主据此决定是否用页面级错误态接管 */
  'error-change': [failed: boolean]
  /** 槽位汇总变化：宿主用于渲染顶部全链路就绪条与服务通道区 */
  'summary-change': [summaries: InfraSlotSummary[]]
}>()

const loading = ref(false)
const failed = ref('')
watch(failed, (v) => emit('error-change', !!v), { immediate: true })
const view = ref<InfraModelsView | null>(null)
const saving = ref(false)
/** 单层统一配置抽屉 */
const drawerKind = ref<InfraKind | null>(null)
const drawerTab = ref<'models' | 'connection'>('models')

/** 配置弹窗标题：能力名 + 当前模型 ID（与成本页「模型设置 · id」同一形态）。 */
const drawerTitle = computed(() => {
  if (!drawerEntry.value) return ''
  const id = drawerEntry.value.model || '未选择模型'
  return `${kindLabel(drawerEntry.value.kind)}设置 · ${id}`
})

const modelsTabRef = ref<HTMLButtonElement | null>(null)
const connectionTabRef = ref<HTMLButtonElement | null>(null)
/** 页签行方向键/Home/End 切换，焦点跟随（roving tabindex 的落点）。 */
function onDrawerTabKeydown(e: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
  e.preventDefault()
  const next = e.key === 'Home' ? 'models' : e.key === 'End' ? 'connection' : (drawerTab.value === 'models' ? 'connection' : 'models')
  if (next === 'models') drawerTab.value = 'models'
  else switchToConnTab()
  void nextTick(() => {
    (next === 'models' ? modelsTabRef.value : connectionTabRef.value)?.focus()
  })
}
const drawerEntry = computed(() => (drawerKind.value && view.value ? view.value[drawerKind.value] : null))
const cfgPanelRef = ref<HTMLElement | null>(null)
const cfgMaskRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => Boolean(drawerEntry.value)), cfgPanelRef)
const { openMenu, toggleMenu, closeMenu, popStyle } = useRowMenu()

const groups = computed(() =>
  view.value
    ? [
        { kind: 'embedding' as const, label: MODEL_TYPE_LABEL.embedding, entry: view.value.embedding },
        { kind: 'rerank' as const, label: MODEL_TYPE_LABEL.rerank, entry: view.value.rerank },
        { kind: 'decision' as const, label: MODEL_TYPE_LABEL.decision, entry: view.value.decision },
      ]
    : [],
)

/* ---------- 逐模型测试 ----------
   同一张卡里可能挂着好几个模型（2026-11-05 模型池）：测试因此按模型落结果，
   不再按能力落一条——否则测完 A 再点 B，结果会互相覆盖。 */
const testingKeys = ref<Set<string>>(new Set())
const testResults = ref<Record<string, { ok: boolean; detail: string; text: string }>>({})

/** 测试结果与 ⋯ 菜单都按「能力 + 模型」定位：两张卡里可能有同名模型 */
function rowKey(kind: InfraKind, model: string): string {
  return `${kind}|${model}`
}
function isTesting(kind: InfraKind, model: string): boolean {
  return testingKeys.value.has(rowKey(kind, model))
}
function testOf(kind: InfraKind, model: string) {
  return testResults.value[rowKey(kind, model)] ?? null
}

function kindLabel(kind: InfraKind): string {
  return MODEL_TYPE_LABEL[kind]
}

function typeBadge(kind: InfraKind): string {
  if (kind === 'embedding') return 'Embedding'
  if (kind === 'rerank') return 'Reranker'
  return 'Decision'
}

async function load() {
  loading.value = true
  failed.value = ''
  try {
    const res = await adminInfraModelsApi.get()
    view.value = (res.data?.data ?? res.data) as InfraModelsView
  } catch (e) {
    failed.value = `模型配置读取失败：${errMsg(e)}`
  } finally {
    loading.value = false
  }
}

async function test(kind: InfraKind, model: string): Promise<{ ok: boolean; detail: string; text: string }> {
  const key = rowKey(kind, model)
  if (testingKeys.value.has(key)) {
    return testResults.value[key] ?? { ok: false, detail: '', text: '测试中' }
  }
  const nextSet = new Set(testingKeys.value)
  nextSet.add(key)
  testingKeys.value = nextSet
  const { [key]: _stale, ...rest } = testResults.value
  testResults.value = rest
  try {
    const res = await adminInfraModelsApi.test(kind, model)
    const data = (res.data?.data ?? {}) as {
      ok?: boolean
      latencyMs?: number
      dimensions?: number
      error?: string
      code?: string
    }
    const result = data.ok
      ? {
          ok: true,
          detail: [
            data.latencyMs != null ? `${data.latencyMs}ms` : '',
            data.dimensions ? `${data.dimensions} 维` : '',
          ].filter(Boolean).join(' · '),
          text: '',
        }
      : { ok: false, detail: '', text: data.error || data.code || '调用失败' }
    testResults.value = { ...testResults.value, [key]: result }
    return result
  } catch (e) {
    const result = { ok: false, detail: '', text: errMsg(e) }
    testResults.value = { ...testResults.value, [key]: result }
    return result
  } finally {
    const doneSet = new Set(testingKeys.value)
    doneSet.delete(key)
    testingKeys.value = doneSet
  }
}

async function testAllActive(): Promise<Record<InfraKind, { ok: boolean; skipped?: boolean; detail?: string }>> {
  const out: Record<InfraKind, { ok: boolean; skipped?: boolean; detail?: string }> = {
    embedding: { ok: true, skipped: true },
    rerank: { ok: true, skipped: true },
    decision: { ok: true, skipped: true },
  }
  const tasks: Promise<void>[] = []
  for (const g of groups.value) {
    if (g.entry.configured && g.entry.model) {
      tasks.push(
        test(g.kind, g.entry.model).then((res) => {
          out[g.kind] = { ok: res.ok, detail: res.ok ? res.detail : res.text }
        })
      )
    }
  }
  await Promise.all(tasks)
  return out
}

/** 一次写回整条能力：连接 / 参数是这一份的，模型池一起交（后端按池子 + 启用项落库） */
async function persist(kind: InfraKind, patch: Record<string, unknown>) {
  try {
    const res = await adminInfraModelsApi.update({ [kind]: patch } as InfraModelsUpdateInput)
    view.value = (res.data?.data ?? res.data) as InfraModelsView
    return true
  } catch (e) {
    toast.error(`保存失败：${errMsg(e)}`)
    return false
  }
}

/** 池子改动只动 models / model 两项，连接与参数原样沿用（不发就不会被重置） */
async function updatePool(kind: InfraKind, models: string[], active: string): Promise<boolean> {
  saving.value = true
  const ok = await persist(kind, { models, model: active })
  saving.value = false
  return ok
}

/** 设为启用：只切启用项，其余模型留在池子里（用户「我可以选择其中一个作为启用吧」） */
async function activate(kind: InfraKind, model: string) {
  const entry = view.value?.[kind]
  if (!entry || entry.model === model) return
  if (await updatePool(kind, entry.models, model)) {
    toast.success(`${kindLabel(kind)}已启用 ${model}`)
  }
}

function onInlineModelChange(kind: InfraKind, nextModel: string) {
  if (nextModel) void activate(kind, nextModel)
}

async function removeModel(kind: InfraKind, model: string) {
  const entry = view.value?.[kind]
  if (!entry) return
  /* 默认项已在行内置灰（2026-11-07），删除只可能落在备选模型上；
     仍保留「删后改指」的兜底计算——别的入口（如接口脚本）仍可能删到启用项。 */
  const wasActive = model === entry.model
  const rest = entry.models.filter((id) => id !== model)
  const next = wasActive ? (rest[0] ?? '') : entry.model
  const ok = await askConfirm({
    title: `删除模型「${model}」`,
    message: '删除后它不再参与调用，运行时仍使用当前默认模型。',
    confirmText: '删除模型',
  })
  if (ok !== true) return
  if (await updatePool(kind, rest, next)) {
    const { [rowKey(kind, model)]: _dropped, ...kept } = testResults.value
    testResults.value = kept
    toast.success(next ? `${kindLabel(kind)}已改用 ${next}` : `${kindLabel(kind)}已清空模型`)
  }
}

/* ---------- 添加模型：与对话卡同一张上游清单弹窗（多选） ----------
   2026-11-04 用户「这两个拉取，弹窗怎么还不一样呢」：向量 / 重排与对话卡共用 PullModelsDialog。
   2026-11-05：一次可以勾多个——「我拉去了四个，配置了四个，那我可以选择其中一个作为启用吧」。
   2026-11-05：连接段也搬进本弹窗（用户「配置里面还有 url，添加模型还有」）——
   同一条连接此前能在两处填，现在与对话卡同序：连在上、清单在下、一次提交。 */
const pullDialog = ref<InstanceType<typeof PullModelsDialog> | null>(null)
const addKind = ref<InfraKind | null>(null)
const addEntry = ref<InfraModelEntryView | null>(null)
/** 上游这次拉到的**全量**清单：卡面按用途筛一份，其余留在「显示全部」后面 */
const addAll = ref<string[]>([])
/** 后端给的软分类（id → 类型）：筛清单只认它，前端不再自己维护「名字里带 embedding」的词表 */
const addTypes = ref<Record<string, string>>({})
/** 显示全部（含没被识别出用途的模型）：筛选猜错名字时还有一条退路 */
const addShowAll = ref(false)
const addLoading = ref(false)
const addError = ref('')
const addEmpty = ref('')
/** 清单是在哪条连接下拉的：勾选框改了就与它不符，清单随之过期 */
const addFetchedSig = ref('')
/* 下拉选项（2026-12-09 原生 <select> → MkSelect）：值与原 option 的 value 一致，
   标签沿用原文，避免迁移顺带改文案。 */
const PROVIDER_OPTIONS = [
  { value: 'startlux' as InfraProviderView, label: 'StartLux Decision' },
  { value: 'custom' as InfraProviderView, label: '自建 SystemOne' }
]
const AUTH_STYLE_OPTIONS: Array<{ value: DecisionAuthStyle; label: string }> = [
  { value: 'bearer', label: 'Bearer' },
  { value: 'raw', label: 'Authorization 原值' },
  { value: 'header', label: 'X-API-Key' }
]

const addConn = ref({
  mode: 'inherit' as ConnectionMode,
  /** 独立服务的**根地址**（路径由 addResolvedEndpoint 拼；存库时写完整端点） */
  endpoint: '',
  apiKey: '',
  clearKey: false,
  /** 仅 decision：SystemOne provider / 启用模型 / 自建端点鉴权方式 */
  provider: 'startlux' as InfraProviderView,
  model: '',
  authStyle: 'bearer' as DecisionAuthStyle,
})
/** 弹窗标题带上文（2026-11-09）：能力名本身已带「模型」（向量模型 / 重排模型），
    再补一枚类型标签，与对话卡「添加对话模型（LLM）」同一形态，一眼知道在给哪条能力挑模型。 */
const addTitle = computed(() =>
  addKind.value
    ? `添加${kindLabel(addKind.value)}（${typeBadge(addKind.value)}）`
    : '添加模型',
)
const addKindLabel = computed(() => (addKind.value ? kindLabel(addKind.value) : '模型'))
const addRegistered = computed(() => addEntry.value?.models ?? [])

/** 这个能力的路径尾巴：与后端按类型拼路径同一口径 */
function kindSuffix(kind: InfraKind): string {
  if (kind === 'decision') return ''
  return kind === 'rerank' ? '/v1/rerank' : '/v1/embeddings'
}
/** 已经带类型路径的地址原样用（自建服务可能不是 /v1），否则拼上标准路径；决策端点是完整 SystemOne 地址 */
function resolveEndpoint(kind: InfraKind, root: string): string {
  const raw = String(root || '').trim().replace(/\/+$/, '')
  if (!raw) return ''
  if (kind === 'decision') return raw
  if (/\/(embeddings|rerank)$/i.test(raw)) return raw
  return raw + kindSuffix(kind)
}
const addResolvedEndpoint = computed(() => (addKind.value ? resolveEndpoint(addKind.value, addConn.value.endpoint) : ''))

/** 后端的模型类型 → 这张卡认的用途；'' = 这次响应没带分类（旧后端） */
function backendRole(id: string): InfraKind | 'other' | '' {
  const t = addTypes.value[id]
  if (t === 'embedding') return 'embedding'
  if (t === 'reranker') return 'rerank'
  if (t === 'llm' || t === 'unknown') return 'other'
  return ''
}

/**
 * 按用途筛一份：优先用后端软分类（`inferModelType`，与对话卡同一套规则）；
 * 旧后端（返回里没有 modelOptions）才退回名字推断，保证升级期间不清空清单。
 * 「显示全部」时原样列。
 */
const addModels = computed(() => {
  if (!addKind.value || addShowAll.value) return addAll.value
  const kind = addKind.value
  return addAll.value.filter((id) => {
    const typed = backendRole(id)
    if (typed) return typed === kind
    return inferModelCapabilities(id).role === kind
  })
})
/** 被筛掉的条数：给弹窗底部的「显示全部」用 */
const addHiddenCount = computed(() => (addShowAll.value ? 0 : addAll.value.length - addModels.value.length))
const addEmptyText = computed(() => {
  if (addEmpty.value) return addEmpty.value
  if (addModels.value.length) return ''
  return addAll.value.length ? `上游 ${addAll.value.length} 个模型里没有识别出${addKindLabel.value}，可点「显示全部」自己找` : ''
})

/** 当前连接草稿的指纹：拉取时记一份，勾选框一改就能看出清单过期 */
const addConnSig = computed(() => {
  if (addKind.value === 'decision') {
    return `decision|${addConn.value.provider}|${addConn.value.model}|${addConn.value.authStyle}|${addResolvedEndpoint.value}`
  }
  return `${addConn.value.mode}|${addConn.value.mode === 'own' ? addResolvedEndpoint.value : ''}`
})
const addStale = computed(() => Boolean(addFetchedSig.value) && addFetchedSig.value !== addConnSig.value)
/** 连接是否有未保存改动（收起按钮与「保存连接」都看它） */
const addConnDirty = computed(() => {
  const entry = addEntry.value
  if (!entry) return false
  if (addConn.value.apiKey.trim() || addConn.value.clearKey) return true
  if (entry.kind === 'decision') {
    return addConn.value.provider !== entry.provider
      || addConn.value.model.trim() !== entry.model
      || addConn.value.authStyle !== (entry.authStyle ?? 'bearer')
      || addConn.value.endpoint.trim() !== rootOf(entry.endpoint)
  }
  if (addConn.value.mode !== entry.connectionMode) return true
  return addConn.value.mode === 'own' && addConn.value.endpoint.trim() !== rootOf(entry.endpoint)
})

const addKeyPlaceholder = computed(() => {
  const entry = addEntry.value
  const providerChanged = entry?.kind === 'decision' && addConn.value.provider !== entry.provider
  // 换 provider 后旧密钥不属于新服务，不能再说「留空沿用」。
  if (providerChanged) {
    return addConn.value.provider === 'custom' ? '可留空（无鉴权的本地端点）' : '粘贴 API Key'
  }
  /* 统一口径（2026-11-11 用户评审）：密钥存在哪是后端的事，用户只需要知道「留空不会清掉它」。
     db / env 两种来源都叫「已配置」，掩码跟在同一句里。 */
  const hint = entry?.keyHint ? `（${entry.keyHint}）` : ''
  if (entry?.keySource === 'db' || entry?.keySource === 'env') return `留空则沿用已配置${hint}`
  if (entry?.kind === 'decision' && entry.provider === 'custom') return '可留空（无鉴权的本地端点）'
  return '粘贴 API Key'
})

/** 这条能力实际连接的完整地址：独立连接用自身端点，跟随全局用平台地址。 */
function endpointOf(entry: InfraModelEntryView | null | undefined): string {
  if (!entry) return ''
  if (entry.connectionMode === 'own') return entry.endpoint || ''
  return view.value?.platformBaseUrl || entry.endpoint || ''
}
/** 卡面只留主机：完整地址进 title / 抽屉副标题。 */
function hostOf(entry: InfraModelEntryView | null | undefined): string {
  const raw = endpointOf(entry).trim()
  if (!raw) return '未配置地址'
  try {
    return new URL(raw).host
  } catch {
    return raw.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  }
}
function cardTitleOf(kind: InfraKind): string {
  if (kind === 'embedding') return '知识向量'
  if (kind === 'rerank') return '检索重排'
  return '教学决策'
}
function cardDescOf(kind: InfraKind): string {
  if (kind === 'embedding') return '把知识点与学习记录转为向量，用于记忆检索'
  if (kind === 'rerank') return '对召回的参考资料按相关度精排，减少答非所问'
  return '辅助判断课堂节奏与教学策略，不配置也可正常上课'
}
/** 一句用途：三张卡各说清楚「运行时拿它做什么」。决策模型叠一句「按需」——那是用法，
    不是健康度，放这里才不会和「未配置」抢同一个视觉位（2026-12-08 外部走查 V-2）。 */
function purposeOf(kind: InfraKind): string {
  if (kind === 'embedding') return '把知识点与学习记录转为向量，用于记忆检索。未配置会让语义检索退化'
  if (kind === 'rerank') return '对召回的参考资料按相关度精排，减少答非所问。未配置会影响检索精度'
  return '辅助判断课堂节奏与教学策略。按需启用，未配置不影响平台主链'
}
/** 鉴权 / 配置状态：已就绪（地址 + 密钥齐）、缺密钥、未配置。 */
function statusOf(entry: InfraModelEntryView | null | undefined): {
  label: string
  cls: string
  tone: 'ok' | 'warn' | 'muted'
  title: string
} {
  if (!entry) return { label: '读取中', cls: 'mk-badge--muted', tone: 'muted', title: '配置读取中' }
  if (entry.configured) {
    return {
      label: '已就绪',
      cls: 'mk-badge--ok',
      tone: 'ok',
      title: '地址与密钥齐全；连通性以「测试」结果为准',
    }
  }
  if (!endpointOf(entry)) {
    /* 未配置分两档（2026-12-08 外部走查 V-2）：决策模型是可选能力，没配是设计如此
       （muted）；向量 / 重排没配会让语义检索退化为关键词，属于「该配没配」，走 warn
       与「缺密钥」同档，扫一眼就能和「已就绪」「按需」分开。 */
    const optional = entry.kind === 'decision'
    return {
      label: '未配置',
      cls: optional ? 'mk-badge--muted' : 'mk-badge--warn',
      tone: optional ? 'muted' : 'warn',
      title: optional ? '决策模型是可选能力，未配置不影响平台主链' : '还没有配置服务地址，该能力当前不可用',
    }
  }
  return {
    label: '缺密钥',
    cls: 'mk-badge--warn',
    tone: 'warn',
    title: '地址已填，但缺少可用的 API Key',
  }
}
/** 连接标签：这条能力接在哪（弹窗里改，卡面只留这一枚轻量标签） */
function connBadgeText(entry: InfraModelEntryView | null | undefined): string {
  if (!entry) return ''
  if (entry.kind === 'decision') return '独立接口'
  return entry.connectionMode === 'own' ? '独立接口' : '复用默认接口'
}

function seedConnDraft(entry: InfraModelEntryView): void {
  addKind.value = entry.kind
  addEntry.value = entry
  addConn.value = {
    mode: entry.connectionMode,
    endpoint: entry.connectionMode === 'own' ? rootOf(entry.endpoint) : '',
    apiKey: '',
    clearKey: false,
    provider: entry.provider,
    model: entry.model,
    authStyle: entry.authStyle ?? 'bearer',
  }
}

function selectEditModel(entry: InfraModelEntryView, model: string): void {
  editingModel.value = model
  form.value = {
    label: entry.labels?.[model] ?? '',
    timeoutMs: entry.timeoutMs,
    batchSize: entry.batchSize ?? 32,
    dimensions: entry.dimensions,
  }
}

function openDrawer(kind: InfraKind, tab: 'models' | 'connection' = 'models'): void {
  const entry = view.value?.[kind]
  if (!entry) return
  drawerKind.value = kind
  drawerTab.value = tab
  seedConnDraft(entry)
  const targetModel = entry.model || entry.models[0] || ''
  if (targetModel) {
    selectEditModel(entry, targetModel)
  } else {
    editingModel.value = ''
  }
}

function switchToConnTab(): void {
  if (drawerEntry.value) seedConnDraft(drawerEntry.value)
  drawerTab.value = 'connection'
}

function closeDrawer(): void {
  if (!drawerKind.value) return
  if (drawerTab.value === 'connection' && addConnDirty.value) {
    void (async () => {
      const ok = await askConfirm({
        title: '关闭并放弃连接改动',
        message: '关闭后未保存的地址 / 密钥改动会丢弃。',
        confirmText: '放弃改动',
      })
      if (ok) {
        drawerKind.value = null
        closeMenu()
      }
    })()
    return
  }
  drawerKind.value = null
  closeMenu()
}
useEscape(() => Boolean(drawerKind.value), closeDrawer)
useMaskClose(cfgMaskRef, closeDrawer)

function removeFromMenu(kind: InfraKind, model: string): void {
  closeMenu()
  void removeModel(kind, model)
}

async function saveCardConn(): Promise<void> {
  const kind = drawerKind.value
  if (!kind) return
  addKind.value = kind
  addEntry.value = view.value?.[kind] ?? addEntry.value
  await saveAddConn()
  const updated = view.value?.[kind]
  if (updated) {
    seedConnDraft(updated)
    if (updated.model && !editingModel.value) {
      selectEditModel(updated, updated.model)
    }
  }
}

/** 弹窗底部那句筛选说明：别再讲「⋯ 里挑一个设为启用」（那份菜单已经不存在） */
const addHint = computed(() => (addKind.value ? `已自动筛选匹配的${kindLabel(addKind.value)}` : ''))

/** 行内测试：向量 / 重排走自己这条连接（不是供应商，所以由宿主给测试函数） */
async function testPicked(modelId: string): Promise<{ latency: string; text: string }> {
  const kind = addKind.value
  if (!kind) return { latency: '', text: '' }
  const res = await adminInfraModelsApi.test(kind, modelId)
  const data = (res.data?.data ?? {}) as { latencyMs?: number; dimensions?: number }
  return {
    latency: [
      data.latencyMs != null ? `${data.latencyMs}ms` : '',
      data.dimensions ? `${data.dimensions} 维` : '',
    ].filter(Boolean).join(' · '),
    text: '',
  }
}

/** 拉上游清单。`background` = 开窗时顺带拉的那一次：失败只在弹窗里说，不弹 toast。 */
async function pullUpstream(background = false): Promise<void> {
  const kind = addKind.value
  if (!kind || addLoading.value) return
  if (kind === 'decision') return
  if (addConn.value.mode === 'own' && !addConn.value.endpoint.trim()) {
    addEmpty.value = '还没有服务地址：勾「使用独立接口地址覆盖全局通道」并填一条。'
    if (!background) toast.error('先填服务地址')
    return
  }
  addLoading.value = true
  addError.value = ''
  addEmpty.value = ''
  try {
    /* 带草稿连接去拉：填完地址与密钥就能直接拉，不必先保存一次（与对话卡同一顺序）。
       沿用对话卡时不带草稿——让后端按平台那条通道解析。 */
    const draft = addConn.value.mode === 'own'
      ? { endpoint: addResolvedEndpoint.value, apiKey: addConn.value.apiKey.trim() }
      : {}
    const res = await adminInfraModelsApi.pull({ kind, ...draft })
    const all = ((res.data?.data?.models ?? []) as unknown[]).map((m) => String(m))
    const options = (res.data?.data?.modelOptions ?? []) as Array<{ id: string; inferredType: string }>
    const types: Record<string, string> = {}
    for (const o of options) {
      if (o?.id && o.inferredType) types[o.id] = o.inferredType
    }
    addAll.value = all
    addTypes.value = types
    addShowAll.value = false
    addFetchedSig.value = addConnSig.value
    if (!background) toast.success(all.length ? `获取到 ${all.length} 个模型` : '服务未返回模型列表')
  } catch (e) {
    addError.value = errMsg(e)
    addAll.value = []
    addTypes.value = {}
    addFetchedSig.value = ''
    // 弹窗内已有 addError 行内错误，不再叠同次失败的 toast
  } finally {
    addLoading.value = false
  }
}

/** 连接草稿 → 写回字段：沿用对话卡时只写「用哪条」，独立地址才带地址与密钥 */
function addConnPatch(): Record<string, unknown> {
  if (addKind.value === 'decision') {
    const model = addConn.value.model.trim()
    const patch: Record<string, unknown> = {
      provider: addConn.value.provider,
      connectionMode: 'own',
      endpoint: addResolvedEndpoint.value,
      model,
      models: model ? [model] : [],
      authStyle: addConn.value.provider === 'custom' ? addConn.value.authStyle : 'bearer',
    }
    if (addConn.value.apiKey.trim()) patch.apiKey = addConn.value.apiKey.trim()
    if (addConn.value.clearKey && !addConn.value.apiKey.trim()) patch.clearKey = true
    return patch
  }
  if (addConn.value.mode === 'inherit') return { connectionMode: 'inherit' }
  const patch: Record<string, unknown> = { connectionMode: 'own', endpoint: addResolvedEndpoint.value }
  if (addConn.value.apiKey.trim()) patch.apiKey = addConn.value.apiKey.trim()
  if (addConn.value.clearKey && !addConn.value.apiKey.trim()) patch.clearKey = true
  return patch
}

/** 「保存连接」：只提交连接（弹窗里也能只改地址不挑模型） */
async function saveAddConn(): Promise<void> {
  if (saving.value) return
  const kind = addKind.value
  if (!kind) return
  if (kind === 'decision' && !addConn.value.endpoint.trim()) {
    toast.error('决策模型需要填写完整 SystemOne 服务地址')
    return
  }
  if (kind === 'decision' && addConn.value.provider === 'startlux' && !addConn.value.model.trim()) {
    toast.error('StartLux 需要填写模型 ID')
    return
  }
  if (kind !== 'decision' && addConn.value.mode === 'own' && !addConn.value.endpoint.trim()) {
    toast.error('独立服务需要填写服务地址')
    return
  }
  saving.value = true
  const ok = await persist(kind, addConnPatch())
  saving.value = false
  if (!ok) return
  addConn.value.apiKey = ''
  addConn.value.clearKey = false
  if (kind === 'decision') {
    toast.success(`${kindLabel(kind)}的连接已保存`)
    return
  }
  // 连接换了，手里这份清单就是旧连接拉的：清掉，等用户点「获取模型」
  addAll.value = []
  addTypes.value = {}
  addFetchedSig.value = addConnSig.value
  addEmpty.value = '连接已保存，点「获取模型」拉一份新清单。'
  toast.success(`${kindLabel(kind)}的连接已保存`)
}

function onAddClosed(): void {
  addAll.value = []
  addTypes.value = {}
  addShowAll.value = false
  addError.value = ''
  addEmpty.value = ''
  addFetchedSig.value = ''
}

function onAddOpened(entry: InfraModelEntryView): void {
  addConn.value = {
    mode: entry.connectionMode,
    /* inherit 的 endpoint 是后端解析结果，不能回填成独立地址；own 的回填成根地址 */
    endpoint: entry.connectionMode === 'own' ? rootOf(entry.endpoint) : '',
    apiKey: '',
    clearKey: false,
    provider: entry.provider,
    model: entry.model,
    authStyle: entry.authStyle ?? 'bearer',
  }
}

async function openAdd(entry: InfraModelEntryView) {
  addKind.value = entry.kind
  addEntry.value = entry
  addAll.value = []
  addTypes.value = {}
  addShowAll.value = false
  addError.value = ''
  addEmpty.value = ''
  addFetchedSig.value = ''
  onAddOpened(entry)
  pullDialog.value?.openWith()
  void pullUpstream(true)
}

/** 勾选即入池：参数沿用；池子原来是空的，就把第一个勾选的设为启用。
    以当前视图（最新写回结果）为基准合并，而不是弹窗打开时的快照——
    弹窗开着期间池子可能已经被别的动作改过，拿旧快照合并会把那次改动覆盖掉。
    连接的未保存改动随这次提交一起落盘（弹窗里只有这一个提交点）。 */
async function addPicked(ids: string[]) {
  const kind = addKind.value
  if (!kind || !ids.length) return
  const current = view.value?.[kind] ?? addEntry.value
  if (!current) return
  const merged = [...current.models]
  for (const id of ids) if (!merged.includes(id)) merged.push(id)
  const active = current.model || ids[0]
  saving.value = true
  /* 参数与连接都沿用：只有连接被改过（勾选框 / 地址 / 密钥）才把那几个字段一起带上，
     没改就一个字段都不发——PUT 是 partial 合并，多带等于替用户重写一遍连接。 */
  const patch = { models: merged, model: active, ...(addConnDirty.value ? addConnPatch() : {}) }
  const ok = await persist(kind, patch)
  saving.value = false
  if (ok) {
    addConn.value.apiKey = ''
    addConn.value.clearKey = false
    toast.success(`已加入 ${ids.length} 个${kindLabel(kind)}，当前启用 ${active}`)
  }
}

/** 当前在抽屉内编辑的模型 id */
const editingModel = ref('')
const form = ref({
  /** 显示名称：空串 = 没起名（卡行与清单里退回显示 id） */
  label: '',
  timeoutMs: 20000,
  batchSize: 32,
  dimensions: null as number | null,
})

/** 卡行与清单行的次级说明：起过名就显示名称，没起名不硬编一句话（2026-11-04「版面自己说话」） */
function labelOf(kind: InfraKind, model: string): string {
  return view.value?.[kind]?.labels?.[model] ?? ''
}

/** MkSelect 的选项：有别名时「id · 别名」，否则只显示 id（与原 `<option>` 一致）。 */
function modelOptionsOf(kind: InfraKind, models: string[]): Array<{ value: string; label: string }> {
  return models.map((m) => {
    const label = labelOf(kind, m)
    return { value: m, label: label ? `${m} · ${label}` : m }
  })
}

/** 显示名称的写回值：清空即删掉这一条（不留一个空串键），其余行的名字原样带回 */
function labelPatch(base: Record<string, string> | undefined, model: string, name: string): Record<string, string> {
  const out = { ...(base ?? {}) }
  delete out[model]
  const trimmed = name.trim()
  if (trimmed) out[model] = trimmed
  return out
}

/** 回填时把完整端点还原成根地址（编辑一次不会把 /v1/embeddings 越叠越多） */
function rootOf(value: string): string {
  return String(value || '').trim().replace(/\/(v\d+\/)?(embeddings|rerank)\/?$/i, '').replace(/\/+$/, '')
}

async function saveParams() {
  if (saving.value) return
  const entry = drawerEntry.value
  if (!entry) return
  const kind = entry.kind
  if (!editingModel.value) {
    toast.error(NO_MODEL_HINT)
    return
  }
  if (!Number.isInteger(form.value.timeoutMs) || form.value.timeoutMs < 1000 || form.value.timeoutMs > 120000) {
    toast.error('超时必须是 1000-120000 之间的整数毫秒')
    return
  }
  if (kind === 'embedding' && (!Number.isInteger(form.value.batchSize) || form.value.batchSize < 1 || form.value.batchSize > 128)) {
    toast.error('批量大小必须是 1-128 之间的整数')
    return
  }
  const models = [...entry.models]
  const active = entry.model || editingModel.value
  if (!models.includes(editingModel.value)) models.push(editingModel.value)
  if (!models.includes(active)) models.push(active)

  const rawDimensions = form.value.dimensions as number | string | null
  const patch: Record<string, unknown> = {
    models,
    model: active,
    labels: labelPatch(entry.labels, editingModel.value, form.value.label),
    timeoutMs: form.value.timeoutMs,
    batchSize: kind === 'embedding' ? form.value.batchSize : null,
    dimensions: rawDimensions === null || rawDimensions === '' ? null : Number(rawDimensions),
  }
  saving.value = true
  const ok = await persist(kind, patch)
  saving.value = false
  if (!ok) return
  testResults.value = {}
  const updated = view.value?.[kind]
  if (updated && editingModel.value) {
    selectEditModel(updated, editingModel.value)
  }
  toast.success(`${kindLabel(kind)}参数已保存`)
}

watch(
  [groups, testResults],
  () => {
    const summaries: InfraSlotSummary[] = groups.value.map((g) => {
      const st = statusOf(g.entry)
      return {
        kind: g.kind,
        label: g.label,
        model: g.entry.model,
        configured: g.entry.configured,
        connectionMode: g.entry.kind === 'decision' ? 'own' : g.entry.connectionMode,
        host: hostOf(g.entry),
        endpoint: endpointOf(g.entry),
        statusTone: st.tone,
        statusLabel: st.label,
        testResult: g.entry.model ? testOf(g.kind, g.entry.model) : null,
      }
    })
    emit('summary-change', summaries)
  },
  { immediate: true, deep: true }
)

onMounted(load)
defineExpose({ load, openDrawer, testAllActive })
</script>

<style scoped>
/* 两张卡各自一条模型池：卡头一块、下面一行一个模型。
   2026-11-05 模型池上线后不再有「单例只有一行」的前提，行与行之间给发丝线。
   2026-11-07 曾按用户要求宽屏并排；2026-11-29 因整页收窄改回纵向堆叠；
   2026-11-29 晚些恢复全宽后再次左右并排（用户明确要求），窄屏才退回单列。 */
/* 2026-12-03：主推理引擎 + 3 列辅助运行时。三张卡等宽，窄屏单列；
   决策模型不再是「2+1」里的那一行，和两张必需卡同级。 */
/* 专项辅助引擎（向量 / 重排 / 决策）：固定 3 列齐整，所有桌面分辨率（1440 / 1920 / 2560 / 3840）结构一致 */
.mpp-infra { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--wf-space-3); align-items: stretch; }
@media (max-width: 959.98px) {
  .mpp-infra { grid-template-columns: minmax(0, 1fr); }
}
.mpp-infra__state { margin: 0; color: var(--mk-muted); font-size: var(--mk-fs-micro); }
.mpp-eng { display: flex; flex-direction: column; flex: none; height: 100%; }
.mpp-eng__head { align-items: center; }
.mpp-eng__face { display: flex; flex-direction: column; gap: var(--wf-space-2); padding: 10px 16px 12px; border-top: 1px solid var(--mk-line); flex: 1 1 auto; }
.mpp-eng__req {
  padding: 1px 6px;
  border-radius: var(--mk-radius-xs);
  border: 1px solid color-mix(in srgb, var(--mk-blue) 24%, var(--mk-line));
  color: var(--mk-blue-text);
  font-size: var(--mk-fs-micro);
}
.mpp-eng__req--opt {
  border-color: var(--mk-line);
  color: var(--mk-faint);
}
.mpp-eng__role {
  margin: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.45;
}
.mpp-eng__connline { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; flex-wrap: nowrap; }
/* 2026-12-09 降噪：host 行前面那颗状态点删了（用户「这个如果要降噪，会怎么设计」+ 采纳）。
   卡头已经有一枚状态徽标，点只是同一件事的第二种画法；同一张卡里状态说两遍，
   读者还要判断「点和徽章是不是两个指标」。 */
.mpp-eng__host {
  flex: 1 1 100px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-ink);
  font-size: var(--mk-fs-micro);
}
.mpp-eng__mode {
  flex: none;
  padding: 1px 6px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xs);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  font-weight: 400;
}
/* 当前模型：用上下两道 1px 线把卡面分成「通道 / 当前模型 / 操作」三段。
   不再用灰底盒子——白卡里套灰块会形成第三层材质，视觉发闷。 */
.mpp-eng__current {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 6px var(--wf-space-2);
  margin: 0 -16px;
  padding: 8px 16px;
  border: 0;
  border-top: 1px solid var(--mk-line);
  border-bottom: 1px solid var(--mk-line);
  border-radius: 0;
  background: transparent;
}
.mpp-eng__current-label { grid-column: 1; color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.mpp-eng__default-tag,
.mpp-eng__pool { grid-column: 2; justify-self: end; white-space: nowrap; }
.mpp-eng__pool { color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.mpp-eng__model-box {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  min-height: 34px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mpp-eng__select {
  display: flex;
  grid-column: 1 / -1;
  min-width: 0;
  max-width: 100%;
}
.mpp-eng__acts--face { margin: auto 0 0 auto; padding-top: 4px; justify-content: flex-end; gap: var(--wf-space-3); }
.mpp-eng__id { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; min-width: 0; flex: 0 0 auto; }
.mpp-eng__acts { display: inline-flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; justify-content: flex-end; margin-left: auto; }
.mpp-conn-body { display: grid; gap: var(--wf-space-3); }
.mpp-drawer-tabs {
  display: inline-flex;
  align-self: flex-start;
  justify-self: start;
  width: fit-content;
  gap: var(--wf-space-1);
  padding: 3px;
  margin-bottom: 14px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface-2);
}
.mpp-drawer-tab {
  padding: 5px 14px;
  border: 0;
  border-radius: var(--mk-radius-sm);
  background: transparent;
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  cursor: pointer;
}
.mpp-drawer-tab--active {
  background: var(--mk-surface);
  color: var(--mk-ink);
}
.mpp-pool { display: grid; gap: var(--wf-space-2); }
.mpp-pool__row {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  padding: 10px 14px;
  margin: 0;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface-2);
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.mpp-pool__row:hover { border-color: color-mix(in srgb, var(--mk-blue) 40%, var(--mk-line)); }
.mpp-pool__row--active {
  border-color: color-mix(in srgb, var(--mk-blue) 45%, var(--mk-line));
  background: color-mix(in srgb, var(--mk-blue) 7%, var(--mk-surface-2));
}
.mpp-pool__main { display: grid; gap: 3px; min-width: 0; flex: 1 1 auto; }
.mpp-pool__idline { display: flex; align-items: center; gap: var(--wf-space-1); flex-wrap: wrap; min-width: 0; }
.mpp-pool__acts { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; justify-content: flex-end; margin-left: auto; }
.mpp-pool__empty { display: grid; gap: var(--wf-space-1); padding: 12px 0; }
.mpp-pool__empty-hint { color: var(--mk-muted); font-size: var(--mk-fs-micro); }
/* 类型标识（Embedding / Reranker）：与对话卡那枚 LLM 徽标同一套蓝调（2026-11-05 用户
   「不喜欢这个灰色」）——三张卡同处一层，一个是蓝底、两个是灰底，读起来像两种来历。
   这里不引 .mpp-type--platform（那是对话卡局部的修饰类），直接给出同一组值。 */
.mpp-type {
  padding: 1px 7px;
  border-radius: var(--mk-radius-sm);
  background: color-mix(in srgb, var(--mk-blue) 10%, transparent);
  color: var(--mk-blue-text);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  line-height: 1.5;
}
.mpp-eng__model { color: var(--mk-ink); font-size: var(--mk-fs-body); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 显示名称：id 下面的一行，只在运营起过名时出现（没起名不硬编一句话） */
.mpp-eng__label {
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mpp-eng__model--none { color: var(--mk-muted); }

/* 弹层分区（2026-11-05）：与模型设置弹层同一套「分区标题 + 两列栅格」解剖。 */
.infra-sec { display: grid; gap: var(--wf-space-2); align-content: start; }
.infra-sec + .infra-sec { margin-top: 18px; padding-top: 18px; border-top: 1px solid var(--mk-line); }
.infra-sec__head { display: flex; align-items: baseline; gap: var(--wf-space-2); }
.infra-sec__title {
  margin: 0;
  color: var(--mk-ink);
  font-size: var(--mk-fs-body);
  font-weight: 700;
}
.infra-inherit {
  margin: 0;
  padding: 9px 11px;
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
}
.infra-conn {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
  gap: var(--wf-space-3);
  align-items: end;
}
.infra-conn--rerank { grid-template-columns: minmax(0, 1.4fr) 140px minmax(0, 1fr); }
.infra-conn--decision { grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr); }
.infra-conn--decision + .infra-conn--decision { margin-top: 12px; }
@media (max-width: 760px) {
  .infra-conn, .infra-conn--rerank, .infra-conn--decision { grid-template-columns: minmax(0, 1fr); }
}
/* 拼出来的实际请求地址：一行读完，放不下省略（它是用来核对地址的，折行反而读不出全貌） */
.infra-endpoint {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
}
.infra-clearkey {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
}
/* 收起时的连接摘要：接在哪 + 密钥从哪来（与对话卡同一条解剖：地址左、状态右） */
.infra-own {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  color: var(--mk-ink);
  font-size: var(--mk-fs-micro);
  cursor: pointer;
}
.infra-own input { margin: 0; flex: none; }
.infra-cfg-modal { width: min(640px, 96vw); }
.infra-cfg-modal__head { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; min-width: 0; }
.infra-cfg-modal__add { margin-right: auto; }
.mk-field__input.infra-id--locked {
  color: var(--mk-ink);
  -webkit-text-fill-color: currentColor;
  background: var(--mk-surface-2);
  opacity: 1;
}
.infra-formrow { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--wf-space-3); }
.infra-formrow--triple { grid-template-columns: repeat(3, minmax(0, 1fr)); }
@media (max-width: 640px) {
  .infra-formrow, .infra-formrow--triple { grid-template-columns: minmax(0, 1fr); }
}

</style>
