<template>
  <!-- 外部检索（2026-12-06）：插件页签下线后，联网搜索并入「模型与外部接入」。
       单列一张卡：能力说明、启停、当前搜索 / 抓取服务与配置入口都在同一处，
       这里只配置外部 provider 的密钥与入口，不碰 Skill 的 LLM 模型绑定。 -->
  <section class="mk-card xsp" aria-label="联网搜索">
    <div class="mk-card__head xsp__head">
      <div class="xsp__id">
        <span class="xsp__glyph" aria-hidden="true">
          <Globe :size="15" :stroke-width="1.8" />
        </span>
        <div class="xsp__title-wrap">
          <!-- 2026-12-09 降噪：卡头那句说明（「在目标对话与资料采集时检索、抓取外部网页。」）
               原本是标题右边一行灰字。它回答的是「这个开关管什么」，属于口径，按全站纪律
               进 title——卡头只留名字、状态徽章与开关。 -->
          <h3 class="mk-card__title" :title="group.description">联网搜索</h3>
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
      <dl v-if="summary.length" class="xsp__facts">
        <div v-for="line in summary" :key="line.k">
          <dt>{{ line.k }}</dt>
          <dd :title="line.v">{{ line.v }}</dd>
        </div>
      </dl>
      <p v-else class="xsp__empty">{{ configFailed ? '服务配置未读取' : loading ? '服务配置读取中…' : '尚未配置搜索服务' }}</p>
      <p class="xsp__members">{{ group.members.map((m) => m.name).join(' · ') }}</p>
    </div>

    <div class="xsp__foot">
      <button type="button" class="mk-btn mk-btn--sm" @click="openConfig">配置</button>
    </div>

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
              <div v-for="provider in chainProviders" :key="provider.id" class="xsp-provider">
                <header class="xsp-provider__head">
                  <strong class="xsp-provider__name">{{ provider.label }}</strong>
                  <span v-if="!provider.configured" class="mk-badge mk-badge--sm mk-badge--warn">缺少密钥</span>
                  <span class="xsp-provider__spacer"></span>
                  <button
                    v-if="hasChainChannel && !isPrimaryOf(provider.id)"
                    type="button"
                    class="mk-link"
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
                  <label class="mk-field" v-for="field in orderedFields(provider)" :key="field.key">
                    <span class="mk-field__label">{{ field.label }}</span>
                    <input
                      v-model="draft[provider.id][field.key]"
                      class="mk-field__input"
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
import { Globe } from 'lucide-vue-next'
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

function applyConfig(cfg: PluginConfig | null) {
  config.value = cfg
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
.xsp { padding: 16px 18px 14px; }
.xsp__head { align-items: flex-start; gap: var(--wf-space-3); }
.xsp__id { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; min-width: 0; }
.xsp__glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface-3);
  color: var(--mk-muted);
}
.xsp__title-wrap { display: flex; align-items: baseline; gap: var(--wf-space-2); flex-wrap: wrap; }
.xsp__error { margin-top: 10px; }
.xsp__body { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; margin-top: 10px; }
.xsp__facts { display: flex; gap: 22px; flex-wrap: wrap; margin: 0; }
.xsp__facts > div { display: flex; align-items: baseline; gap: var(--wf-space-2); }
.xsp__facts dt { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.xsp__facts dd { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-ink); font-weight: 600; }
.xsp__empty, .xsp__members { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.xsp__members { margin-left: auto; }
.xsp__foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wf-space-4);
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--mk-line);
}

.xsp-config { display: flex; flex-direction: column; gap: 18px; }
.xsp-sec { display: flex; flex-direction: column; gap: var(--wf-space-3); }
.xsp-row { display: flex; align-items: center; gap: var(--wf-space-3); }
.xsp-row__k { flex: none; width: 42px; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.xsp-row__ctrl { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; flex: 1 1 auto; }
.xsp-row__state { flex: none; }
.xsp-prio {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  padding: 3px 8px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
}
.xsp-prio__rank { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.xsp-prio__name { font-size: var(--mk-fs-micro); color: var(--mk-ink); }
.xsp-prio__ops { display: inline-flex; gap: 2px; }
.xsp-prio__op {
  border: 0;
  background: none;
  padding: 0 2px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  cursor: pointer;
}
.xsp-prio__op:disabled { opacity: 0.4; cursor: not-allowed; }
.xsp-provider { display: flex; flex-direction: column; gap: var(--wf-space-2); }
.xsp-provider + .xsp-provider { padding-top: 14px; border-top: 1px solid var(--mk-line); }
.xsp-provider__head { display: flex; align-items: center; gap: var(--wf-space-2); }
.xsp-provider__name { font-size: var(--mk-fs-body); font-weight: 600; color: var(--mk-ink); }
.xsp-provider__spacer { flex: 1 1 auto; }
.xsp-provider__fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--wf-space-2); }
.xsp-provider__probe { margin: 0; font-size: var(--mk-fs-micro); }
.xsp-provider__probe.is-ok { color: var(--mk-green); }
.xsp-provider__probe.is-bad { color: var(--mk-red); }
.xsp-provider__foot { display: flex; justify-content: flex-end; }

@media (max-width: 720px) {
  .xsp__members { margin-left: 0; }
  .xsp__foot { align-items: flex-start; flex-direction: column; }
  .xsp-provider__fields { grid-template-columns: minmax(0, 1fr); }
}
</style>
