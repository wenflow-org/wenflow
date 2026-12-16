<template>
  <div :class="embedded ? 'acl-host acl-host--embedded' : 'mk-page acl-host'">
    <MkPageHead v-if="!embedded" title="访问与安全" />

    <div v-if="configFailed" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg" title="读取失败时页面为空，不代表策略未配置（可能只是没读到）。">网络策略读取失败</span>
      <button type="button" class="mk-alert__btn" @click="retryLoad">重试</button>
    </div>

    <!-- 2026-11-30 用户走查（4K 表单拧巴）：按业务性质拆两张卡——
         左「网络访问策略」= 入站+出站，整域保存；右「用户注册限制」= 开关即时生效。
         宽屏 1.6fr / 1fr 双栏，<1280px 回落上下单栏。卡内一律「上标题 + 下内容」，
         取消原先 30% 空标题列，开关/选项不再被拉到半个屏之外。 -->
    <div class="acl-grid">
      <section class="mk-card ac-card ac-card--network">
        <div class="mk-card__head">
          <h3 class="mk-card__title">网络访问策略</h3>
          <div class="mk-card__head-right">
            <span v-if="policyDirty" class="mk-badge mk-badge--warn">未保存</span>
          </div>
        </div>
        <div class="ac-body ac-body--network">
          <!-- 入站：谁能打开管理后台。当前来源挂在标题右侧，切档时不必再往下找。 -->
          <section class="ac-section">
            <div class="ac-section__head">
              <h4 class="ac-section__title">谁可以打开管理后台</h4>
              <span class="ac-current" :title="`当前请求来源 ${adminClientIp || '未知'}`">当前来源 {{ adminClientIpText }}</span>
            </div>
            <div class="ac-section__body">
              <div class="ac-opts" role="radiogroup" aria-label="管理后台访问范围" @keydown="onAdminKeydown">
                <button
                  v-for="(opt, i) in ADMIN_OPTIONS"
                  :key="opt.id"
                  :ref="(el) => setAdminRef(el, i)"
                  type="button"
                  role="radio"
                  class="ac-opt mk-choice"
                  :class="{ 'mk-choice--on': !configUnknown && adminModeDraft === opt.id }"
                  :tabindex="!configUnknown && adminModeDraft === opt.id ? 0 : -1"
                  :aria-checked="!configUnknown && adminModeDraft === opt.id"
                  @click="setAdminMode(opt.id)"
                >
                  <span class="ac-opt__head">
                    <component :is="opt.icon" :size="15" :stroke-width="1.8" aria-hidden="true" />
                    <b>{{ opt.label }}</b>
                  </span>
                  <span class="ac-opt__desc">{{ opt.desc }}</span>
                  <span class="ac-opt__radio" aria-hidden="true"></span>
                </button>
              </div>
              <label v-if="showAdminIpsField" class="mk-field ac-subfield">
                <span class="ac-subfield__head">
                  <span class="mk-field__label">额外放行 IP</span>
                  <button
                    v-if="!adminIpsDraft.trim()"
                    type="button"
                    class="mk-link ac-ip-collapse"
                    @click="adminIpsExpanded = false"
                  >收起</button>
                </span>
                <textarea
                  class="mk-field__textarea ac-textarea"
                  rows="2"
                  :value="adminIpsDraft"
                  placeholder="每行一个 IP，例如 203.0.113.8"
                  @input="adminIpsDraft = ($event.target as HTMLTextAreaElement).value"
                ></textarea>
              </label>
              <button
                v-else
                type="button"
                class="mk-link ac-ip-toggle"
                @click="adminIpsExpanded = true"
              >+ 添加额外放行 IP</button>
              <p v-if="adminLockoutRisk" class="mk-alert ac-risk" role="alert">
                <TriangleAlert :size="15" :stroke-width="2" aria-hidden="true" />
                当前来源 {{ adminClientIp }} 不在所选范围内，保存会立即失去管理端访问。请先把该 IP 加进白名单，或从服务器本机修改。
              </p>
            </div>
          </section>

          <section class="ac-section">
            <div class="ac-section__head">
              <h4 class="ac-section__title">平台可以连接哪些外部服务</h4>
            </div>
            <div class="ac-section__body">
              <div class="ac-opts" role="radiogroup" aria-label="本地与内网资源访问范围" @keydown="onOutboundKeydown">
                <button
                  v-for="(opt, i) in OUTBOUND_OPTIONS"
                  :key="opt.id"
                  :ref="(el) => setOutboundRef(el, i)"
                  type="button"
                  role="radio"
                  class="ac-opt mk-choice"
                  :class="{ 'mk-choice--on': !configUnknown && outboundMode === opt.id }"
                  :tabindex="!configUnknown && outboundMode === opt.id ? 0 : -1"
                  :aria-checked="!configUnknown && outboundMode === opt.id"
                  :title="opt.warn || undefined"
                  @click="setOutbound(opt.id)"
                >
                  <span class="ac-opt__head">
                    <component :is="opt.icon" :size="15" :stroke-width="1.8" aria-hidden="true" />
                    <b>{{ opt.label }}</b>
                  </span>
                  <span class="ac-opt__desc">{{ opt.desc }}</span>
                  <span class="ac-opt__radio" aria-hidden="true"></span>
                </button>
              </div>
              <label v-if="outboundMode === 'whitelist'" class="mk-field ac-subfield">
                <span class="mk-field__label">允许的 Host / IP</span>
                <textarea
                  class="mk-field__textarea ac-textarea"
                  rows="2"
                  :value="policy.privateNetworkHosts.join('\n')"
                  @input="policy.privateNetworkHosts = splitLines(($event.target as HTMLTextAreaElement).value)"
                  placeholder="每行一个 Host 或 CIDR 网段，例如 192.168.1.20"
                ></textarea>
              </label>
              <!-- 选「仅白名单」却把清单清空：多半是想禁内网却没换档，保存前挡住 -->
              <p v-if="outboundEmptyWarn" class="mk-alert ac-risk" role="alert">
                <TriangleAlert :size="15" :stroke-width="2" aria-hidden="true" />
                白名单为空：要禁止内网访问，请直接选「仅限公共互联网」。
              </p>
            </div>
          </section>
        </div>
        <div class="ac-foot">
          <button
            type="button"
            class="mk-btn mk-btn--primary"
            :disabled="!policyDirty || saving || saveBlocked"
            :title="!policyDirty && !saveBlocked && !configFailed ? '调整任一策略后可保存' : undefined"
            @click="savePolicy"
          >{{ saving ? '保存中…' : '保存策略' }}</button>
        </div>
      </section>

      <section class="mk-card ac-card ac-card--registration">
        <div class="mk-card__head">
          <h3 class="mk-card__title">用户注册限制</h3>
        </div>
        <div class="ac-body ac-body--registration">
          <RegistrationSettingsPanel />
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import RegistrationSettingsPanel from './RegistrationSettingsPanel.vue'
import { Network, ShieldCheck, ShieldOff, TriangleAlert, Laptop, Globe } from 'lucide-vue-next'
import { toast } from '@/utils/toast'
import { liveApiConfig as cfg, liveFailures, liveSaveNetworkPolicy, loadLiveData, errMsg } from './live'
import { askConfirm } from './useConfirm'

/* 嵌入系统设置时页头由宿主承担 */
withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

/* ---------- 入站访问范围（谁能打开管理后台） ---------- */
type AdminMode = 'loopback' | 'private' | 'any'
const ADMIN_OPTIONS: ReadonlyArray<{ id: AdminMode; label: string; icon: typeof Network; desc: string }> = [
  { id: 'loopback', label: '仅本机', icon: Laptop, desc: '只允许服务器本机访问管理端' },
  { id: 'private', label: '本机与局域网', icon: Network, desc: '内网设备可访问，公网拒绝' },
  { id: 'any', label: '公网开放', icon: Globe, desc: '任意来源可访问，建议同时配 IP 白名单' },
]
const adminModeDraft = ref<AdminMode>('private')
const adminIpsDraft = ref('')
const adminIpsExpanded = ref(false)
const showAdminIpsField = computed(() => adminIpsExpanded.value || adminIpsDraft.value.trim().length > 0)
const adminEls = ref<(HTMLElement | null)[]>([])
function setAdminRef(el: unknown, i: number): void {
  adminEls.value[i] = (el as HTMLElement) || null
}
function setAdminMode(mode: AdminMode): void {
  if (configUnknown.value) return
  adminModeDraft.value = mode
}
function onAdminKeydown(e: KeyboardEvent): void {
  const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End']
  if (!keys.includes(e.key)) return
  e.preventDefault()
  const n = ADMIN_OPTIONS.length
  const cur = ADMIN_OPTIONS.findIndex((o) => o.id === adminModeDraft.value)
  const from = cur >= 0 ? cur : 0
  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1
  let next = from
  if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = n - 1
  else next = (from + step + n) % n
  setAdminMode(ADMIN_OPTIONS[next].id)
  void nextTick(() => adminEls.value[next]?.focus())
}
const adminClientIp = computed(() => cfg.value?.networkPolicy?.clientIp || '')
/** 回环地址显示成「本机」，避免把 ::1 当成一个陌生 IP */
const adminClientIpText = computed(() => {
  const ip = adminClientIp.value
  if (!ip) return '未知'
  return ip === '127.0.0.1' || ip === '::1' ? `本机（${ip}）` : ip
})
const adminIps = computed(() => splitLines(adminIpsDraft.value))
/** 本地/内网判定（与后端 isLocalOrPrivateAddress 同口径的常用段；仅用于前端提前警示，
    真正的拦截在后端 PUT，避免前端漏判时保存成功却失联） */
function isPrivateIp(ip: string): boolean {
  if (ip === '127.0.0.1' || ip === '::1') return true
  if (/^10\./.test(ip) || /^192\.168\./.test(ip)) return true
  const m = ip.match(/^172\.(\d+)\./)
  return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31
}
/** 所选档位是否会把「当前正在操作的来源」挡在外面 */
const adminLockoutRisk = computed(() => {
  const ip = adminClientIp.value
  if (!ip) return false
  if (adminModeDraft.value === 'any') return false
  if (adminModeDraft.value === 'loopback') return !(ip === '127.0.0.1' || ip === '::1')
  return !isPrivateIp(ip) && !adminIps.value.includes(ip)
})

/* ---------- 出站网络策略（策略组，一次保存） ---------- */
const policy = reactive({
  allowPrivateNetwork: true,
  privateNetworkHosts: [] as string[],
})
const saving = ref(false)
/** 出站档位（草稿）：由 allowPrivateNetwork + 白名单推导出「禁止内网」这一显式档 */
type OutboundMode = 'all' | 'whitelist' | 'deny'
const outboundMode = ref<OutboundMode>('all')
/** 入表策略按档位归一：禁止内网 = 不放行内网且白名单清空（服务端就是这样判的） */
const effectiveOutbound = computed(() => ({
  allowPrivateNetwork: outboundMode.value === 'all',
  privateNetworkHosts: outboundMode.value === 'deny' ? [] : policy.privateNetworkHosts
}))
/** 接入域读取失败：空表单不得伪装成「未配置」 */
const configFailed = computed(() => !!liveFailures.value.apiConfig)
/** 从未读到 networkPolicy 且当前失败：选项区不能渲染默认档冒充当前生效值 */
const configUnknown = computed(() => configFailed.value && !cfg.value?.networkPolicy)

/** 列表字段按元素比：改回原值（含只增删空行）不算改动 */
function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}
/** 脏值 = 出站现值与已保存 networkPolicy 逐项不等（改回原值即不再算改动） */
const policyDirty = computed(() => {
  const saved = cfg.value?.networkPolicy
  if (!saved) return false
  const inboundDirty =
    adminModeDraft.value !== saved.adminAccessMode ||
    !sameList(adminIps.value, saved.adminAllowedIps)
  const outboundDirty =
    effectiveOutbound.value.allowPrivateNetwork !== saved.allowPrivateNetwork ||
    !sameList(effectiveOutbound.value.privateNetworkHosts, saved.privateNetworkHosts)
  return inboundDirty || outboundDirty
})

/** 表单按服务端值重置；数组另拷一份，草稿改动不会穿透到用于比较的快照 */
function applyPolicy(): void {
  const saved = cfg.value?.networkPolicy
  if (!saved) return
  adminModeDraft.value = saved.adminAccessMode
  adminIpsDraft.value = saved.adminAllowedIps.join('\n')
  policy.allowPrivateNetwork = saved.allowPrivateNetwork
  policy.privateNetworkHosts = [...saved.privateNetworkHosts]
  /* 已保存态回推档位：放行全部 → all；否则有白名单 → whitelist；空清单 → deny */
  outboundMode.value = saved.allowPrivateNetwork
    ? 'all'
    : (saved.privateNetworkHosts.length ? 'whitelist' : 'deny')
}
watch(() => cfg.value, applyPolicy, { immediate: true })

function splitLines(s: string): string[] {
  return s.split('\n').map((x) => x.trim()).filter(Boolean)
}
function retryLoad(): void {
  void loadLiveData()
}

/* 宿主刷新（顶栏）：策略表单有未保存改动时不动它——重取 cfg 会 applyPolicy 覆盖草稿 */
function reload(): void {
  if (policyDirty.value) return
  retryLoad()
}
defineExpose({ reload })

/** 选「仅白名单」却又把名单清空：多半是误操作（想禁内网请直接选「仅限公共互联网」），保存前挡住 */
const outboundEmptyWarn = computed(
  () => outboundMode.value === 'whitelist' && policy.privateNetworkHosts.length === 0,
)
const saveBlocked = computed(() => outboundEmptyWarn.value)

/** 出站三档：图标 + 场景化标签 + 一句影响 + 选中时的警示，键序固定供方向键用。
 *  2026-11-11：标签从「全部放行 / 仅公网」改成场景说法——运营要判断的是
 *  「能不能连局域网里的 Ollama / 本地知识库」，不是抽象的网络档位。 */
const OUTBOUND_OPTIONS: ReadonlyArray<{
  id: OutboundMode
  label: string
  icon: typeof Network
  desc: string
  warn: string
}> = [
  {
    id: 'all',
    label: '允许内网与本地服务',
    icon: Network,
    desc: '可连接局域网 / 本机的模型与知识库',
    warn: '出站目标可信时才保持这一档',
  },
  {
    id: 'whitelist',
    label: '仅白名单',
    icon: ShieldCheck,
    desc: '公网照常，内网只放行清单里的 Host / IP',
    warn: '',
  },
  {
    id: 'deny',
    label: '仅限公共互联网',
    icon: ShieldOff,
    desc: '禁止向内网 / 本机发请求，公网照常',
    warn: '保存后白名单会清空',
  },
]
function setOutbound(mode: OutboundMode): void {
  if (configUnknown.value) return
  if (outboundMode.value === mode) return
  outboundMode.value = mode
  policy.allowPrivateNetwork = mode === 'all'
}
const outboundEls = ref<(HTMLElement | null)[]>([])
function setOutboundRef(el: unknown, i: number): void {
  outboundEls.value[i] = (el as HTMLElement) || null
}
/** 键盘契约：roving tabindex + 方向键循环切换 */
function onOutboundKeydown(e: KeyboardEvent): void {
  const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End']
  if (!keys.includes(e.key)) return
  e.preventDefault()
  const n = OUTBOUND_OPTIONS.length
  const cur = OUTBOUND_OPTIONS.findIndex((o) => o.id === outboundMode.value)
  const from = cur >= 0 ? cur : 0
  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1
  let next = from
  if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = n - 1
  else next = (from + step + n) % n
  setOutbound(OUTBOUND_OPTIONS[next].id)
  void nextTick(() => outboundEls.value[next]?.focus())
}

async function savePolicy(): Promise<void> {
  if (saving.value || !policyDirty.value || saveBlocked.value) return
  if (adminLockoutRisk.value) {
    toast.error(`当前来源 ${adminClientIp.value} 不在所选访问范围内，保存会立即失去管理端访问`)
    return
  }
  const saved = cfg.value?.networkPolicy
  if (saved && adminModeDraft.value !== saved.adminAccessMode) {
    const label = ADMIN_OPTIONS.find((o) => o.id === adminModeDraft.value)?.label || adminModeDraft.value
    const ok = await askConfirm({
      title: '修改管理后台访问范围',
      message: `保存后立即生效：管理后台将只允许「${label}」来源访问。当前来源 ${adminClientIp.value || '未知'} 仍在范围内。`,
      confirmText: '保存',
      danger: false
    })
    if (!ok) return
  }
  saving.value = true
  try {
    await liveSaveNetworkPolicy({
      adminAccessMode: adminModeDraft.value,
      adminAllowedIps: adminIps.value,
      ...effectiveOutbound.value,
    })
    toast.success('网络策略已保存并生效')
  } catch (e) {
    toast.error(`保存失败：${errMsg(e)}`)
  } finally {
    saving.value = false
  }
}

/* 未保存保护：与 ApiConfig 同款，离开页面前拦一次 */
onBeforeRouteLeave(async () => {
  if (!policyDirty.value) return true
  const ok = await askConfirm({
    title: '有未保存的网络策略',
    message: '离开将丢弃这些修改。',
    confirmText: '丢弃并离开',
  })
  return ok === true
})
function onBeforeUnloadHandler(e: BeforeUnloadEvent) {
  if (policyDirty.value) {
    e.preventDefault()
    e.returnValue = ''
  }
}
onMounted(() => window.addEventListener('beforeunload', onBeforeUnloadHandler))
onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnloadHandler))
</script>

<style scoped>
/* 嵌入系统设置：宿主承担页头与页面内边距，本页只做页签面板并自管纵向滚动 */
.acl-host--embedded {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: grid;
  gap: var(--wf-space-3);
  align-content: start;
}
@media (max-width: 900px) {
  .acl-host--embedded { flex: none; overflow: visible; }
}
/* 上对称双栏（入站 / 出站）+ 下横向注册卡（2026-12-13 多分辨率收口）：
   此前 1.6fr / 1fr 宽屏双栏在 1440~4K 下右侧「用户注册限制」底下空出半屏黑洞，
   且三选一横排在小屏挤出孤字、440px 文本框在 4K 缩在角落。改为上下两张通栏卡，
   上卡内部左右等分入站/出站（各 3 行纵向单选，天然等高、文案不折孤字、文本框满宽）。 */
.acl-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--wf-space-4);
  align-items: start;
}
.ac-card { width: 100%; }
.ac-body { display: grid; gap: 18px; padding: 4px 16px 16px; }
.ac-body--network {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0;
  padding: 0;
  border-top: 1px solid var(--mk-line);
}
.ac-body .mk-field { margin: 0; min-width: 0; }
.ac-body--registration { gap: 0; padding: 0; border-top: 1px solid var(--mk-line); }

.ac-section { display: grid; align-content: start; gap: var(--wf-space-3); min-width: 0; padding: 16px 20px 18px; }
.ac-section + .ac-section { border-left: 1px solid var(--mk-line); }
@media (max-width: 959.98px) {
  .ac-body--network { grid-template-columns: minmax(0, 1fr); }
  .ac-section { padding: 14px 16px 16px; }
  .ac-section + .ac-section { border-left: 0; border-top: 1px solid var(--mk-line); }
}
.ac-section__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
}
.ac-section__body { display: grid; gap: var(--wf-space-2); min-width: 0; }
.ac-section__title { margin: 0; font-size: var(--mk-fs-body); font-weight: 700; color: var(--mk-ink); }
.ac-current {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* 互斥枚举 = 纵向等宽选项行：各分辨率下每行都有充裕横宽，不挤孤字，左右两栏天然等高 */
.ac-opts {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--wf-space-2);
}
.ac-opt {
  display: grid;
  align-content: start;
  gap: 3px;
  padding: 11px 36px 11px 14px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-md);
  color: var(--mk-muted);
  text-align: left;
  cursor: pointer;
  position: relative;
  transition: border-color 0.12s var(--wf-ease-out), background 0.12s var(--wf-ease-out);
}
.ac-opt:not(.mk-choice--on) { border-color: var(--mk-line); background: var(--mk-surface); }
.ac-opt:not(.mk-choice--on):hover { border-color: color-mix(in srgb, var(--mk-blue) 40%, var(--mk-line)); }
.ac-opt:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; }
.ac-opt.mk-choice--on { color: var(--mk-ink); }
.ac-opt__head { display: flex; align-items: center; gap: 7px; }
.ac-opt__head b { font-size: var(--mk-fs-body); font-weight: 700; color: inherit; }
.ac-opt__desc { font-size: var(--mk-fs-micro); line-height: 1.5; }
/* 右上角 ○/● 选中指示：卡片整体可点，这个点只负责说「这里能点、当前选的是它」 */
.ac-opt__radio {
  position: absolute;
  top: 13px;
  right: 13px;
  width: 14px;
  height: 14px;
  border: 1px solid var(--mk-line);
  border-radius: 50%;
  background: var(--mk-surface);
}
.ac-opt.mk-choice--on .ac-opt__radio { border-color: var(--mk-blue); background: var(--mk-blue); box-shadow: inset 0 0 0 3px var(--mk-surface); }
.ac-subfield { margin-top: 4px; }
.ac-subfield__head { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2); }
.ac-ip-toggle { justify-self: start; margin-top: 2px; font-size: var(--mk-fs-micro); }
.ac-ip-collapse { font-size: var(--mk-fs-micro); }
/* 与所在栏等宽，和上方单选行、下方警示条严丝合缝 */
.ac-textarea { width: 100%; resize: vertical; }
.ac-risk {
  display: flex;
  align-items: flex-start;
  gap: var(--wf-space-1);
  margin: 0;
  color: var(--mk-red);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
}
.ac-risk svg { flex: none; margin-top: 1px; }
.ac-foot {
  display: flex;
  justify-content: flex-end;
  gap: var(--wf-space-2);
  padding: 12px 20px;
  border-top: 1px solid var(--mk-line);
}
</style>
