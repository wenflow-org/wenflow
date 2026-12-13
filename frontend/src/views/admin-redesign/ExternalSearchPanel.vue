<template>
  <!-- 外部检索（2026-12-06）：插件页签下线后，联网搜索并入「模型与外部接入」。
       单列一张卡：能力说明、启停、当前搜索 / 抓取服务与配置入口都在同一处，
       这里只配置外部 provider 的密钥与入口，不碰 Skill 的 LLM 模型绑定。 -->
  <section class="mk-card xsp" aria-label="联网搜索">
    <div class="mk-card__head xsp__head">
      <div class="xsp__id">
        <div class="xsp__title-wrap">
          <!-- 2026-12-09 降噪：卡头那句说明（「在目标对话与资料采集时检索、抓取外部网页。」）
               原本是标题右边一行灰字。它回答的是「这个开关管什么」，属于口径，按全站纪律
               进 title——卡头只留名字、状态徽章与开关。
               2026-12-12 对齐走查：撤掉标题前那枚 26px 地球图标——它是全页唯一带图标
               的卡头，把「联网搜索」推到 x=153（其它卡标题在 x=101），卡高也多出 4px；
               同页的「对话模型 / 对话模型库」都没有图标，这里也不该有。 -->
          <h3 class="mk-card__title" :title="group.description">联网搜索与网页抓取</h3>
        </div>
        <span v-if="stateFailed" class="mk-badge mk-badge--warn">启停状态未读取</span>
        <span v-else-if="health.bad" class="mk-badge mk-badge--sm mk-badge--warn">{{ health.label }} 缺少密钥</span>
      </div>
      <MkSwitch
        :model-value="enabled"
        :state-text="enabled ? (health.bad ? '启用 · 待配置' : '启用') : '停用'"
        :tone="enabled && health.bad ? 'warn' : 'default'"
        :title="enabled && health.bad ? '允许先开后配：调用会失败，补齐主用服务密钥后自动恢复' : undefined"
        :busy="toggling"
        aria-label="联网搜索开关"
        @update:model-value="toggleEnabled"
      />
    </div>

    <div v-if="configFailed" class="mk-alert mk-alert--row xsp__error" role="alert">
      <span class="mk-alert__msg">{{ configErrorText }}</span>
      <button type="button" class="mk-alert__btn" @click="refresh">重试</button>
    </div>

    <div class="xsp__body">
      <div class="xsp__meta">
        <dl v-if="summary.length" class="xsp__facts">
          <div v-for="line in summary" :key="line.k">
            <dt>{{ line.k }}</dt>
            <dd :title="line.v">{{ line.v }}</dd>
          </div>
        </dl>
        <p v-else class="xsp__empty">{{ configFailed ? '服务配置未读取' : loading ? '服务配置读取中…' : '尚未配置搜索服务' }}</p>
        <span class="xsp__sep" aria-hidden="true"></span>
        <p class="xsp__members">{{ group.members.map((m) => m.name).join(' · ') }}</p>
      </div>

      <div class="xsp__foot">
        <button
          type="button"
          class="mk-link"
          :disabled="cardTesting || loading || !primaryProbeTargets.length"
          title="用已保存的密钥与地址，实测当前主用的搜索 / 抓取服务；不写库"
          @click="testPrimaryProviders"
        >{{ cardTesting ? '测试中…' : '测试' }}</button>
        <button type="button" class="mk-btn mk-btn--sm" @click="openConfig">配置</button>
      </div>
    </div>

    <p v-if="cardProbe" class="xsp__probe" :class="cardProbe.ok ? 'is-ok' : 'is-bad'" role="status">{{ cardProbe.text }}</p>

    <Teleport to="body">
      <div v-if="configOpen" ref="maskRef" class="mk-modal">
        <div ref="panelRef" class="mk-modal__panel mk-modal__panel--wide" role="dialog" aria-label="联网搜索服务配置">
          <div class="mk-modal__head">
            <h3 class="mk-modal__title">联网搜索 · 服务配置</h3>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeConfig">✕</button>
          </div>
          <div class="mk-modal__body xsp-config">
            <section class="xsp-sec">
              <h4 class="mk-section__title">服务</h4>
              <p class="xsp-sec__hint">搜索只选一家；抓取按顺序回退——主用失败时自动试下一家。</p>
              <div v-for="channel in configTarget?.channels ?? []" :key="channel.id" class="xsp-row">
                <span class="xsp-row__k">{{ channel.label }}</span>
                <div class="xsp-row__ctrl">
                  <template v-if="channel.single">
                    <MkSelect
                      :model-value="orderOf(channel.id)[0] || ''"
                      :options="providerOptions()"
                      :aria-label="`选择${channel.label}服务`"
                      @update:model-value="setSingleProvider(channel.id, $event)"
                    />
                  </template>
                  <template v-else>
                    <span
                      v-for="(pid, i) in orderOf(channel.id)"
                      :key="pid"
                      class="xsp-prio"
                      :title="providerConfiguredOf(pid) ? '已配置' : '缺少密钥'"
                    >
                      <span class="xsp-prio__rank">{{ i === 0 ? '主用' : `备用 ${i}` }}</span>
                      <strong class="xsp-prio__name">{{ providerLabelOf(pid) }}</strong>
                      <span v-if="orderOf(channel.id).length > 1" class="xsp-prio__ops">
                        <button type="button" class="xsp-prio__op" aria-label="上移" :disabled="i === 0"
                                @click="moveInOrder(channel.id, i, -1)">↑</button>
                        <button type="button" class="xsp-prio__op" aria-label="下移"
                                :disabled="i === orderOf(channel.id).length - 1"
                                @click="moveInOrder(channel.id, i, 1)">↓</button>
                        <button type="button" class="xsp-prio__op" aria-label="移出链"
                                @click="removeFromOrder(channel.id, i)">✕</button>
                      </span>
                    </span>
                    <MkSelect
                      v-if="availableOf(channel.id).length"
                      :model-value="''"
                      :options="addOptionsOf(channel.id)"
                      placeholder="＋ 加入备用"
                      :aria-label="`把 provider 加入${channel.label}备用`"
                      @change="onAddToOrder(channel.id, $event)"
                    />
                  </template>
                </div>
                <span v-if="channel.single && !providerConfiguredOf(orderOf(channel.id)[0])" class="xsp-row__state">
                  <span class="mk-badge mk-badge--sm mk-badge--warn">缺少密钥</span>
                </span>
              </div>
            </section>

            <section class="xsp-sec">
              <h4 class="mk-section__title">密钥与地址</h4>
              <!-- 测试语义（2026-12-13 用户「联网这块不顺手」）：探测走的是**已保存**的
                   provider 配置；刚改完密钥就点「测试」测到的仍是旧值，必须先保存。 -->
              <p class="xsp-sec__hint">测试使用已保存的密钥与地址；改完请先保存再测试。</p>
              <div v-for="provider in chainProviders" :key="provider.id" class="xsp-provider">
                <header class="xsp-provider__head">
                  <strong class="xsp-provider__name">{{ provider.label }}</strong>
                  <span v-if="provider.configured" class="mk-badge mk-badge--sm mk-badge--ok">已配置</span>
                  <span v-else class="mk-badge mk-badge--sm mk-badge--warn">缺少密钥</span>
                  <span class="xsp-provider__spacer"></span>
                  <button
                    v-if="hasChainChannel && inFetchChain(provider.id) && !isPrimaryOf(provider.id)"
                    type="button"
                    class="mk-link"
                    title="把这个服务提到抓取链首位（搜索主用在上面单独选）；密钥可以保存时一起补"
                    @click="setPrimaryOf(provider.id)"
                  >设为主用</button>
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
const loading = ref(false)
const configFailed = ref(false)
const configErrorText = ref('')
const enabled = ref(true)
const stateFailed = ref(false)
const toggling = ref(false)
/* 卡面直测（2026-12-13）：此前只有打开配置弹窗才能知道服务通不通，
   而弹窗里的「测试」读的是已保存配置，与卡面看到的是同一份。
   卡面给一条测试入口，用已保存的主用服务实测搜索 + 抓取，结果就地显示。 */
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
    lines.push({ k: '抓取', v: fetch.map(providerLabel).join(' → ') })
  }
  return lines
}

const summary = computed(() => (config.value ? summaryOf(config.value) : []))

/** 只判各通道链首：备选缺密钥不影响当前调用，不算「跑不起来」 */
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

/** 卡面测试只测两条链的链首（搜索单档 / 抓取主用），去重后逐个实测 */
const primaryProbeTargets = computed<Array<{ id: string; label: string }>>(() => {
  const cfg = config.value
  if (!cfg) return []
  const ids = [...new Set(cfg.channels.map((ch) => ch.order[0]).filter((id): id is string => !!id))]
  return ids.map((id) => ({ id, label: cfg.providers.find((p) => p.id === id)?.label || id }))
})

async function testPrimaryProviders() {
  if (cardTesting.value) return
  const targets = primaryProbeTargets.value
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
  stateFailed.value = false
  try {
    const res = await adminPluginsApi.list()
    const states = res.data?.data?.states
    if (states && typeof states === 'object') enabled.value = (states as Record<string, boolean>).web !== false
  } catch {
    stateFailed.value = true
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
function setOrder(channelId: string, next: string[]) {
  orderDraft.value = { ...orderDraft.value, [channelId]: next }
}
function setSingleProvider(channelId: string, id: string) {
  if (id) setOrder(channelId, [id])
}
function providerLabelOf(providerId: string): string {
  return configTarget.value?.providers.find((p) => p.id === providerId)?.label || providerId
}
function providerConfiguredOf(providerId: string): boolean {
  return configTarget.value?.providers.find((p) => p.id === providerId)?.configured ?? false
}
function providerOptions() {
  return (configTarget.value?.providers ?? []).map((p) => ({ value: p.id, label: p.label }))
}
function availableOf(channelId: string) {
  const used = new Set(orderOf(channelId))
  return (configTarget.value?.providers ?? []).filter((p) => !used.has(p.id))
}
function addOptionsOf(channelId: string) {
  return availableOf(channelId).map((p) => ({ value: p.id, label: p.label }))
}
function moveInOrder(channelId: string, index: number, delta: number) {
  const list = [...orderOf(channelId)]
  const target = index + delta
  if (target < 0 || target >= list.length) return
  ;[list[index], list[target]] = [list[target], list[index]]
  setOrder(channelId, list)
}
function removeFromOrder(channelId: string, index: number) {
  const list = orderOf(channelId)
  if (list.length <= 1) return
  setOrder(channelId, list.filter((_, i) => i !== index))
}
function onAddToOrder(channelId: string, id: string) {
  if (id) setOrder(channelId, [...orderOf(channelId), id])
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

const hasChainChannel = computed(() => (configTarget.value?.channels ?? []).some((ch) => !ch.single))
function isPrimaryOf(providerId: string): boolean {
  const chains = (configTarget.value?.channels ?? [])
    .filter((ch) => !ch.single && orderOf(ch.id).includes(providerId))
  return chains.length > 0 && chains.every((ch) => orderOf(ch.id)[0] === providerId)
}
/** 「设为主用」只作用于抓取链：搜索是单档选择，不该出现一枚点了没反应的按钮 */
function inFetchChain(providerId: string): boolean {
  return (configTarget.value?.channels ?? []).some(
    (ch) => !ch.single && orderOf(ch.id).includes(providerId),
  )
}
function setPrimaryOf(providerId: string) {
  const next: Record<string, string[]> = { ...orderDraft.value }
  for (const channel of configTarget.value?.channels ?? []) {
    if (channel.single) continue
    const list = orderOf(channel.id)
    if (!list.includes(providerId)) continue
    next[channel.id] = [providerId, ...list.filter((id) => id !== providerId)]
  }
  orderDraft.value = next
}

const chainProviders = computed<Provider[]>(() => {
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
    ? Object.fromEntries(cfg.channels.map((ch) => [ch.id, ch.single ? orderOf(ch.id).slice(0, 1) : orderOf(ch.id)]))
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
/* 内衬归 .mk-card__head（2026-12-12 对齐走查）：
   本卡原来自带 16px 18px 左右内衬，叠加卡头的 12px 16px 后，标题落在 x=34、
   正文落在 x=18——同页「对话模型」等卡标题与正文同在 x=16，只有这张卡缩进不一致。
   卡片自身只留下内衬，左右交给卡头/正文各自的 16px，三者才对齐。 */
.xsp { padding: 0; }
.xsp__head { align-items: center; gap: var(--wf-space-3); }
.xsp__id { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; min-width: 0; }
.xsp__title-wrap { display: flex; align-items: baseline; gap: var(--wf-space-2); flex-wrap: wrap; }
.xsp__error { margin: 10px 16px 0; }
.xsp__body {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  flex-wrap: wrap;
  padding: 12px 16px;
  border-top: 1px solid var(--mk-line);
}
.xsp__meta {
  display: flex;
  align-items: center;
  gap: 10px 16px;
  flex-wrap: wrap;
  min-width: 0;
}
.xsp__facts { display: flex; gap: 18px; flex-wrap: wrap; margin: 0; }
.xsp__facts > div { display: flex; align-items: baseline; gap: var(--wf-space-2); }
.xsp__facts dt { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.xsp__facts dd { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-ink); font-weight: 600; }
.xsp__sep { width: 1px; height: 12px; background: var(--mk-line); flex: none; }
.xsp__empty, .xsp__members { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.xsp__foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wf-space-3);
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
.xsp-sec__hint { margin: calc(-1 * var(--wf-space-1)) 0 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); line-height: 1.5; }
.xsp-row { display: flex; align-items: center; gap: var(--wf-space-3); }
.xsp-row__k { flex: none; width: 42px; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.xsp-row__ctrl { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; flex: 1 1 auto; }
.xsp-row__state { flex: none; }
.xsp-prio {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface-2);
}
.xsp-prio__rank { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.xsp-prio__name { font-size: var(--mk-fs-micro); color: var(--mk-ink); font-weight: 600; }
.xsp-prio__ops { display: inline-flex; align-items: center; gap: 2px; margin-left: 2px; }
.xsp-prio__op {
  border: 0;
  background: none;
  padding: 2px 3px;
  border-radius: var(--mk-radius-xs);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  cursor: pointer;
}
.xsp-prio__op:hover:not(:disabled) { background: var(--mk-hover-surface); color: var(--mk-ink); }
.xsp-prio__op:disabled { opacity: 0.35; cursor: not-allowed; }
.xsp-provider {
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-3);
  padding: 14px 16px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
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
  .xsp-provider__fields { grid-template-columns: minmax(0, 1fr); }
}
</style>
