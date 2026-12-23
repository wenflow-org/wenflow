<template>
  <!-- 外部检索（2026-12-06）：插件页签下线后，联网搜索并入「模型与外部接入」。
       单列一张卡：能力说明、启停、当前搜索 / 抓取服务与配置入口都在同一处，
       这里只配置外部 provider 的密钥与入口，不碰 Skill 的 LLM 模型绑定。 -->
  <section class="mk-card xsp" aria-label="联网查资料">
    <div class="xsp__row mk-card__head">
      <div class="xsp__main">
        <div class="xsp__head">
          <h3 class="mk-card__title" :title="group.description">联网查资料</h3>
          <span class="xsp__opt">可选</span>
          <span v-if="stateFailed" class="mk-badge mk-badge--warn">启停状态未读取</span>
          <span v-else-if="health.bad" class="mk-badge mk-badge--sm mk-badge--warn">{{ health.label }} 缺少密钥</span>
        </div>
        <span class="xsp__sep" aria-hidden="true"></span>
        <dl v-if="summary.length" class="xsp__facts">
          <div v-for="line in summary" :key="line.k">
            <dt>{{ line.k }}</dt>
            <dd :title="line.v">{{ line.v }}</dd>
          </div>
        </dl>
        <p v-else class="xsp__empty">{{ configFailed ? '服务配置读取失败' : loading ? '正在读取服务配置…' : '尚未配置搜索服务' }}</p>
      </div>

      <div class="xsp__foot">
        <button
          type="button"
          class="mk-link"
          :disabled="cardTesting || loading || configFailed || !probeTargets.length"
          title="用已保存的密钥与地址，实测当前选择的搜索 / 抓取服务；不写库"
          @click="testProviders"
        >{{ cardTesting ? '测试中…' : '测试' }}</button>
        <button type="button" class="mk-btn mk-btn--sm" @click="openConfig">配置</button>
        <!-- 启停状态未落地（读取中 / 配置或状态读取失败）时不画一枚「先亮绿、后翻面」的开关：
             enabled 初值不是真值，开态绿轨配「—」会被读成健康状态（R11）。
             改用中性灰 dash，并把「读取中 / 未知」写进 title 与 aria-label；
             状态真实读完（启用 / 停用 / 待配置）后才渲染 MkSwitch 并给可见状态词。 -->
        <span
          v-if="stateUnknown"
          class="xsp__state-unknown"
          role="status"
          :title="stateUnknownTitle"
          :aria-label="stateUnknownTitle"
        >—</span>
        <MkSwitch
          v-else
          :model-value="enabled"
          :state-text="enabled ? (health.bad ? '待配置' : '启用') : '停用'"
          :tone="enabled && health.bad ? 'warn' : 'default'"
          :title="enabled && health.bad ? '允许先开后配：调用会失败，补齐搜索 / 抓取服务密钥后自动恢复' : undefined"
          :busy="toggling"
          aria-label="联网搜索开关"
          @update:model-value="toggleEnabled"
        />
      </div>
    </div>

    <div v-if="configFailed" class="mk-alert mk-alert--row xsp__error" role="alert">
      <span class="mk-alert__msg">{{ configErrorText }}</span>
      <button type="button" class="mk-alert__btn" @click="refresh">重试</button>
    </div>

    <p v-if="cardProbe" class="xsp__probe" :class="cardProbe.ok ? 'is-ok' : 'is-bad'" role="status">{{ cardProbe.text }}</p>

    <Teleport to="body">
      <div v-if="configOpen" ref="maskRef" class="mk-modal">
        <div ref="panelRef" class="mk-modal__panel mk-modal__panel--wide" role="dialog" aria-label="联网搜索服务配置">
          <div class="mk-modal__head">
            <h3 class="mk-modal__title">联网搜索 · 服务配置</h3>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeConfig"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
          </div>
          <div class="mk-modal__body xsp-config">
            <section class="xsp-sec">
              <h4 class="mk-section__title">服务</h4>
              <div v-for="channel in configTarget?.channels ?? []" :key="channel.id" class="xsp-row">
                <span class="xsp-row__k">{{ channel.label }}</span>
                <div class="xsp-row__ctrl">
                  <MkSelect
                    :model-value="orderOf(channel.id)[0] || ''"
                    :options="providerOptions()"
                    :aria-label="`选择${channel.label}服务`"
                    @update:model-value="setSingleProvider(channel.id, $event)"
                  />
                </div>
                <span v-if="!providerConfiguredOf(orderOf(channel.id)[0])" class="xsp-row__state">
                  <span class="mk-badge mk-badge--sm mk-badge--warn">缺少密钥</span>
                </span>
              </div>
            </section>

            <section class="xsp-sec">
              <h4 class="mk-section__title">密钥与地址</h4>
              <!-- 测试语义（2026-12-13 用户「联网这块不顺手」）：探测走的是**已保存**的
                   provider 配置；刚改完密钥就点「测试」测到的仍是旧值，必须先保存。 -->
              <div v-for="provider in selectedProviders" :key="provider.id" class="xsp-provider">
                <header class="xsp-provider__head">
                  <strong class="xsp-provider__name">{{ provider.label }}</strong>
                  <span v-if="provider.configured" class="mk-badge mk-badge--sm mk-badge--ok">已配置</span>
                  <span v-else class="mk-badge mk-badge--sm mk-badge--warn">缺少密钥</span>
                  <span class="xsp-provider__spacer"></span>
                  <button
                    type="button"
                    class="mk-link mk-link--hold"
                    :disabled="probeBusy === provider.id"
                    @click="probeProvider(provider.id)"
                  >{{ probeBusy === provider.id ? '测试中…' : '测试' }}</button>
                </header>
                <div class="xsp-provider__fields">
                  <label
                    v-for="field in orderedFields(provider)"
                    :key="field.key"
                    class="mk-field"
                    :class="{ 'xsp-field--full': field.secret }"
                  >
                    <span class="mk-field__label">{{ field.label }}</span>
                    <input
                      v-model="draft[provider.id][field.key]"
                      class="mk-field__input"
                      :class="{ mono: !field.secret }"
                      :type="field.type"
                      :placeholder="fieldPlaceholder(field)"
                      :autocomplete="field.secret ? 'new-password' : 'off'"
                    />
                  </label>
                </div>
                <p
                  v-if="probeResult?.providerId === provider.id"
                  class="xsp-provider__probe"
                  :class="probeResult.ok ? 'is-ok' : 'is-bad'"
                >{{ probeResult.ok ? `${probeResult.detail} · ${probeResult.latencyMs}ms` : probeResult.detail }}</p>
                <div v-if="provider.keySource === 'db' || clearKeys[provider.id]" class="xsp-provider__foot">
                  <button type="button" class="mk-link" @click="toggleClearKey(provider.id)">
                    {{ clearKeys[provider.id] ? '取消清除' : '清除已保存密钥' }}
                  </button>
                </div>
              </div>
            </section>
          </div>
          <div class="mk-modal__foot">
            <button type="button" class="mk-btn" @click="closeConfig">取消</button>
            <button type="button" class="mk-btn mk-btn--primary" :disabled="configSaving" @click="saveConfig">
              {{ configSaving ? '保存中…' : '保存' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { adminPluginsApi } from '@/api/adminApi'
import { errMsg } from './live'
import { PLUGIN_GROUPS } from './capabilityCatalog'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import MkSelect from '@/components/mk/MkSelect.vue'
import MkSwitch from '@/components/mk/MkSwitch.vue'
import { toast } from '@/utils/toast'

const group = PLUGIN_GROUPS[0]

interface ProviderField {
  key: string
  label: string
  type: 'text' | 'password'
  value: string
  placeholder: string
  secret: boolean
}
interface Provider {
  id: string
  label: string
  configured: boolean
  keySource: 'db' | 'env' | 'none'
  fields: ProviderField[]
}
interface PluginConfig {
  id: string
  label: string
  channels: Array<{ id: string; label: string; order: string[]; single?: boolean }>
  providers: Provider[]
}

const config = ref<PluginConfig | null>(null)
/* 首帧就按「读取中」渲染：此前 loading 初值 false，mount 前会闪一帧「尚未配置搜索服务」。 */
const loading = ref(true)
const configFailed = ref(false)
const configErrorText = ref('')
/* enabled 初值不可用 true：真值是 loadState() 返回的 states.web，读取完成前它只是占位。 */
const enabled = ref(false)
const stateReading = ref(true)
const stateFailed = ref(false)
const toggling = ref(false)
/* 卡面直测（2026-12-13）：此前只有打开配置弹窗才能知道服务通不通，
   而弹窗里的「测试」读的是已保存配置，与卡面看到的是同一份。
   卡面给一条测试入口，用已保存的搜索 / 抓取服务实测，结果就地显示。 */
const cardProbe = ref<{ ok: boolean; text: string } | null>(null)
const cardTesting = ref(false)

function applyConfig(cfg: PluginConfig | null) {
  config.value = cfg
  cardProbe.value = null
}

function summaryOf(cfg: PluginConfig): Array<{ k: string; v: string }> {
  const providerLabel = (pid: string) => cfg.providers.find((p) => p.id === pid)?.label || pid
  const chain = (channelId: string) => cfg.channels.find((c) => c.id === channelId)?.order ?? []
  const lines: Array<{ k: string; v: string }> = []
  const search = chain('search')
  const fetch = chain('fetch')
  if (search.length) {
    lines.push({ k: '搜索', v: search.map(providerLabel).join(' · ') })
  }
  if (fetch.length && fetch.join(',') !== search.join(',')) {
    lines.push({ k: '抓取', v: fetch.map(providerLabel).join(' · ') })
  }
  return lines
}

const summary = computed(() => (config.value ? summaryOf(config.value) : []))

/** 启停开关只在「配置 + 启停状态都读到」后渲染；其余情况给中性占位，不拿绿色轨道假装已启用。 */
const stateUnknown = computed(() => loading.value || configFailed.value || stateReading.value || stateFailed.value)
const stateUnknownTitle = computed(() => {
  if (stateFailed.value) return '启停状态读取失败，当前值未知'
  if (configFailed.value) return '服务配置读取失败，暂无法确认启停状态'
  if (stateReading.value) return '正在读取启停状态'
  return '正在读取服务配置'
})

/** 只判各通道当前选择：选中的服务缺密钥才算「跑不起来」 */
const health = computed<{ bad: boolean; label: string }>(() => {
  const cfg = config.value
  if (!cfg) return { bad: false, label: '' }
  const missing = cfg.channels
    .map((channel) => channel.order[0])
    .filter((id): id is string => !!id)
    .map((pid) => cfg.providers.find((p) => p.id === pid))
    .filter((p): p is Provider => !!p && !p.configured)
  return { bad: missing.length > 0, label: missing.map((p) => p.label).join(' / ') }
})

/** 卡面测试只测搜索 / 抓取当前选中的服务，去重后逐个实测 */
const probeTargets = computed<Array<{ id: string; label: string }>>(() => {
  const cfg = config.value
  if (!cfg) return []
  const ids = [...new Set(cfg.channels.map((ch) => ch.order[0]).filter((id): id is string => !!id))]
  return ids.map((id) => ({ id, label: cfg.providers.find((p) => p.id === id)?.label || id }))
})

async function testProviders() {
  if (cardTesting.value) return
  const targets = probeTargets.value
  if (!targets.length) {
    toast.error('还没有配置搜索服务')
    return
  }
  cardTesting.value = true
  cardProbe.value = null
  try {
    const parts: string[] = []
    for (const target of targets) {
      const res = await adminPluginsApi.testProvider('web', target.id)
      const data = res.data?.data ?? {}
      if (!data.ok) {
        cardProbe.value = { ok: false, text: `${target.label}：${String(data.detail || '测试失败')}` }
        return
      }
      parts.push(`${target.label} ${String(data.detail || '可达')}（${Number(data.latencyMs || 0)}ms）`)
    }
    cardProbe.value = { ok: true, text: parts.join('；') }
  } catch (e) {
    cardProbe.value = { ok: false, text: errMsg(e) }
  } finally {
    cardTesting.value = false
  }
}

async function loadConfig() {
  loading.value = true
  configFailed.value = false
  try {
    const res = await adminPluginsApi.getConfig()
    const list = res.data?.data?.plugins
    const cfg = Array.isArray(list) ? (list as PluginConfig[]).find((p) => p?.id === 'web') : null
    applyConfig(cfg ?? null)
  } catch (e) {
    configFailed.value = true
    configErrorText.value = errMsg(e)
  } finally {
    loading.value = false
  }
}

async function loadState() {
  stateReading.value = true
  stateFailed.value = false
  try {
    const res = await adminPluginsApi.list()
    const states = res.data?.data?.states
    if (states && typeof states === 'object') enabled.value = (states as Record<string, boolean>).web !== false
  } catch {
    stateFailed.value = true
  } finally {
    stateReading.value = false
  }
}

async function refresh() {
  await Promise.all([loadConfig(), loadState()])
}

async function toggleEnabled(next: boolean) {
  if (toggling.value) return
  toggling.value = true
  try {
    const res = await adminPluginsApi.setEnabled('web', next)
    const states = res.data?.data?.states
    enabled.value = states && typeof states === 'object' ? (states as Record<string, boolean>).web !== false : next
    toast.success(next ? '联网搜索已启用' : '联网搜索已停用')
  } catch (e) {
    toast.error(`保存失败：${errMsg(e)}`)
  } finally {
    toggling.value = false
  }
}

/* ---------- 服务配置弹窗 ---------- */
const configOpen = ref(false)
const configTarget = ref<PluginConfig | null>(null)
const configSaving = ref(false)
const draft = ref<Record<string, Record<string, string>>>({})
const orderDraft = ref<Record<string, string[]>>({})
const clearKeys = ref<Record<string, boolean>>({})
const maskRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
useEscape(() => configOpen.value, () => closeConfig())
useOverlay(computed(() => configOpen.value), panelRef)
useMaskClose(maskRef, () => closeConfig())

function openConfig() {
  if (!config.value) {
    toast.error('服务配置尚未加载，请重试')
    return
  }
  configTarget.value = config.value
  const next: Record<string, Record<string, string>> = {}
  for (const provider of config.value.providers) {
    next[provider.id] = {}
    for (const field of provider.fields) {
      if (!field.secret) next[provider.id][field.key] = field.value || field.placeholder
    }
  }
  draft.value = next
  orderDraft.value = Object.fromEntries(config.value.channels.map((channel) => [channel.id, [...channel.order]]))
  clearKeys.value = {}
  probeResult.value = null
  configOpen.value = true
}

function closeConfig() {
  configOpen.value = false
  configTarget.value = null
  orderDraft.value = {}
  clearKeys.value = {}
  probeResult.value = null
}

function orderOf(channelId: string): string[] {
  return orderDraft.value[channelId] ?? []
}
function setSingleProvider(channelId: string, id: string) {
  if (id) orderDraft.value = { ...orderDraft.value, [channelId]: [id] }
}
function providerConfiguredOf(providerId: string): boolean {
  return configTarget.value?.providers.find((p) => p.id === providerId)?.configured ?? false
}
function providerOptions() {
  return (configTarget.value?.providers ?? []).map((p) => ({ value: p.id, label: p.label }))
}
function fieldPlaceholder(field: ProviderField): string {
  return field.secret ? '留空则不修改' : field.placeholder
}
function orderedFields(provider: Provider): ProviderField[] {
  return [...provider.fields].sort((a, b) => Number(b.secret) - Number(a.secret))
}
function toggleClearKey(providerId: string) {
  clearKeys.value = { ...clearKeys.value, [providerId]: !clearKeys.value[providerId] }
}

/** 当前已选服务（搜索 / 抓取并集）的密钥与地址卡 */
const selectedProviders = computed<Provider[]>(() => {
  const ids: string[] = []
  for (const channel of configTarget.value?.channels ?? []) {
    for (const id of orderOf(channel.id)) if (!ids.includes(id)) ids.push(id)
  }
  return ids
    .map((id) => configTarget.value?.providers.find((p) => p.id === id))
    .filter((p): p is Provider => Boolean(p))
})

const ordersDirty = computed(() => {
  const cfg = configTarget.value
  if (!cfg) return false
  return cfg.channels.some((ch) => orderOf(ch.id).join(',') !== ch.order.join(','))
})

const probeBusy = ref('')
const probeResult = ref<{ providerId: string; ok: boolean; detail: string; latencyMs: number } | null>(null)

async function probeProvider(providerId: string) {
  if (probeBusy.value) return
  probeBusy.value = providerId
  probeResult.value = null
  try {
    const res = await adminPluginsApi.testProvider('web', providerId)
    const data = res.data?.data ?? {}
    probeResult.value = {
      providerId,
      ok: !!data.ok,
      detail: String(data.detail || ''),
      latencyMs: Number(data.latencyMs || 0),
    }
  } catch (e) {
    probeResult.value = { providerId, ok: false, detail: errMsg(e), latencyMs: 0 }
  } finally {
    probeBusy.value = ''
  }
}

async function saveConfig() {
  const cfg = configTarget.value
  if (!cfg || configSaving.value) return
  const providers: Record<string, Record<string, string | null> & { clearKey?: boolean }> = {}
  for (const provider of cfg.providers) {
    const patch: Record<string, string | null> & { clearKey?: boolean } = {}
    for (const field of provider.fields) {
      const now = (draft.value[provider.id]?.[field.key] ?? '').trim()
      if (field.secret) {
        if (now) patch[field.key] = now
      } else if (now !== (field.value || field.placeholder).trim()) {
        patch[field.key] = now
      }
    }
    if (clearKeys.value[provider.id]) patch.clearKey = true
    if (Object.keys(patch).length) providers[provider.id] = patch
  }
  const orders = ordersDirty.value
    ? Object.fromEntries(cfg.channels.map((ch) => [ch.id, orderOf(ch.id).slice(0, 1)]))
    : undefined
  if (!Object.keys(providers).length && !orders) {
    closeConfig()
    return
  }
  configSaving.value = true
  try {
    const res = orders
      ? await adminPluginsApi.saveConfig(cfg.id, providers, orders)
      : await adminPluginsApi.saveConfig(cfg.id, providers)
    const saved = res.data?.data?.plugin as PluginConfig | undefined
    if (saved?.id) applyConfig(saved)
    toast.success('联网搜索服务配置已保存')
    closeConfig()
  } catch (e) {
    toast.error(`保存失败：${errMsg(e)}`)
  } finally {
    configSaving.value = false
  }
}

onMounted(() => { void refresh() })
defineExpose({ refresh })
</script>

<style scoped>
/* 与同页三张卡统一：卡头使用共享 .mk-card__head（12px 16px），正文同 16px 左缘；
   本卡是单行紧凑卡，无正文时去掉卡头底边线。2026-12-17 去掉「04」编号，编号体系整体退场。 */
.xsp { padding: 0; }
.xsp__row {
  gap: 12px 20px;
  flex-wrap: wrap;
  padding: 12px 16px;
  border-bottom: 0;
}
.xsp__main {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1 1 auto;
}
.xsp__head {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.xsp__opt { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.xsp__error { margin: 0 16px 12px; }
.xsp__facts { display: flex; gap: 16px; flex-wrap: wrap; margin: 0; }
.xsp__facts > div { display: flex; align-items: baseline; gap: 6px; }
.xsp__facts dt { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.xsp__facts dd { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); font-weight: 600; }
.xsp__sep { width: 1px; height: 14px; background: var(--mk-line); flex: none; }
.xsp__empty { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* 启停状态未知/读取中的中性占位：不画开关轨道，不借用健康绿；说明挂 title / aria-label。 */
.xsp__state-unknown {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  min-height: 24px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  cursor: help;
}
.xsp__foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 14px;
  margin-left: auto;
  flex: none;
}
/* 卡面直测结果：与卡片正文同左缘，成功绿 / 失败红；长错误在 60em 内折行 */
.xsp__probe {
  margin: 0;
  padding: 0 16px 12px;
  max-width: 60em;
  font-size: var(--mk-fs-micro);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.xsp__probe.is-ok { color: var(--mk-green); }
.xsp__probe.is-bad { color: var(--mk-red); }

.xsp-config { display: flex; flex-direction: column; gap: 18px; }
.xsp-sec { display: flex; flex-direction: column; gap: var(--wf-space-3); }
.xsp-sec + .xsp-sec { padding-top: 18px; border-top: 1px solid var(--mk-line); }
.xsp-row { display: flex; align-items: center; gap: var(--wf-space-3); }
.xsp-row__k { flex: none; width: 42px; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.xsp-row__ctrl { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; flex: 1 1 auto; }
.xsp-row__state { flex: none; }
.xsp-provider {
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-3);
  padding: 14px 16px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface-2);
}
.xsp-provider__head { display: flex; align-items: center; gap: var(--wf-space-2); }
.xsp-provider__name { font-size: var(--mk-fs-body); font-weight: 600; color: var(--mk-ink); }
.xsp-provider__spacer { flex: 1 1 auto; }
.xsp-provider__fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--wf-space-3); }
.xsp-field--full { grid-column: 1 / -1; }
.xsp-provider__fields .mk-field { margin: 0; min-width: 0; }
.xsp-provider__probe { margin: 0; font-size: var(--mk-fs-micro); }
.xsp-provider__probe.is-ok { color: var(--mk-green); }
.xsp-provider__probe.is-bad { color: var(--mk-red); }
.xsp-provider__foot { display: flex; justify-content: flex-end; }

@media (max-width: 720px) {
  .xsp__sep { display: none; }
  .xsp__foot { margin-left: 0; }
  .xsp__error .mk-alert__btn { min-width: 44px; min-height: 44px; display: inline-flex; align-items: center; justify-content: center; }
  .xsp-provider__fields { grid-template-columns: minmax(0, 1fr); }
}
</style>
