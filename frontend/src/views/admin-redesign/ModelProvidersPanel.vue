<template>
  <!-- 对话模型卡（BYOK，2026-10-18 起；2026-11-11 路径 A 收敛为单通道）。
       一条通道 = 页顶「服务连接」（地址 + Key），本卡只管这条通道下挂了哪些对话模型：
       模型清单可增删改、「设为默认」、行内测试与上游清单勾选。
       2026-11-11 用户「这页已经概念打架」：供应商 Tab / 供应商设置 / 「地址与密钥沿用服务连接」
       全撤——没有独立 Key 的「供应商」只是个文件夹，不值得占一层导航。多供应商仍可在
       backend/config/llm-providers.json 里配置并由运行时解析，只是不在这页做切换入口。
       编辑是**即时保存**：点保存就落盘并热生效，不并入页脚保存条；连接的保存与重试策略
       留在页顶那张「服务连接」卡里。
       运行面读数（配置漂移告警）另取 GET /admin/model-registry：编辑面只有配置值，
       把「这个模型现在能不能用」也算在这里会让两个接口互相复述。 -->
  <section class="mk-card mpp">
    <!-- 2026-10-27 用户「这个重新设计，可以先放到第三个」：卡头承接通道身份与状态——
         平台通道 + 平台内置 + 连接状态，右侧是写盘状态与本页动作；详情里不再单起一行标题。
         2026-10-28 三卡重构：本卡只负责「对话模型」这一类能力，连接参数仍是平台通道。
         2026-11-04 用户「还是不要左右结构了，把链接做到这个卡片右上角吧」：
         连接从独立左栏挪进卡头右组——卡片恢复单列（模型清单独占整卡宽度），
         「这条通道接在哪」与「这张卡是什么」同处一行，右边就是它接的地址与密钥状态。
         2026-11-04 用户「对话与推理模型是不是换个标准名字好点」：卡题改「对话模型」，
         与「向量模型 / 重排模型」同一套角色命名；「推理」不再是一类模型。 -->
    <div class="mk-card__head">
      <div class="mpp-head__id">
        <h3 class="mk-card__title">对话模型</h3>
        <MkHint :text="registryPathTitle" label="模型注册表文件">
          <span class="mpp-type mpp-type--platform" :title="registryPathTitle">LLM</span>
        </MkHint>
        <!-- 宿主注入的连接状态（「连接正常 · N 前」）：与通道身份同一行 -->
        <slot v-if="selected" name="head-status" />
      </div>
      <div class="mk-card__head-right mpp-head__conn">
        <span v-if="registry?.readOnly" class="mk-badge mk-badge--warn" title="当前为只读状态，无法在本页修改，请让部署人员开放写权限">只读</span>
        <!-- 2026-11-05 用户「连接设置和添加模型合并到一起吧，只保留添加模型」：
             卡头右组只剩这一颗按钮。连接（地址 / 密钥 / 重试 / RPM / 重置此通道）
             与上游模型清单一并收进弹窗——此前是「连接设置」与「添加模型」两个入口，
             填地址、拉清单、挑模型本来是同一件事，却要分三处点。 -->
        <button
          v-if="selected"
          type="button"
          class="mk-btn mk-btn--sm mk-btn--primary mpp-add"
          :disabled="busy || registry?.readOnly"
          :title="pullAddTitle"
          @click="onPullAdd"
        >＋ 添加对话模型</button>
      </div>
    </div>

    <div v-if="actionError" class="mk-alert mk-alert--row mpp-alert" role="alert">
      <span class="mk-alert__msg">{{ actionError }}</span>
      <button type="button" class="mk-alert__btn" @click="actionError = ''">知道了</button>
    </div>
    <div v-for="(w, i) in writeWarnings" :key="`w-${i}`" class="mk-alert mk-alert--row mpp-alert" role="status">
      <span class="mk-alert__msg">{{ w }}</span>
    </div>


    <MkLoading v-if="loading && !view" inline text="读取接入通道…" />
    <MkEmptyState
      v-else-if="failed && !suppressError"
      tone="error"
      title="接入通道读取失败"
      :description="errorText"
      action-text="重试"
      @action="refresh(true)"
    />

    <div v-else-if="!failed" class="mpp-body">
      <!-- 2026-11-11 用户「这页已经概念打架」：撤掉供应商条与「供应商设置」。
           本页只有一条通道（页顶「服务连接」），对话模型平铺，向量 / 重排各自独立连接，
           不再出现「地址与密钥沿用服务连接」这类补丁式说明。多供应商能力仍留在注册表文件里，
           运行时照常解析，只是不在这页做切换入口。 -->
      <template v-if="selected">
        <!-- 服务连接（2026-12-03）：从页顶独立卡并入主推理引擎卡。
             一条浅灰通道条只回答「接在哪 / 通不通 / 最近什么时候测过」，
             编辑与测试仍在宿主抽屉里；卡面不再让连接和模型抢同一层视觉。 -->
        <div class="mpp-channel" :class="`mpp-channel--${connectionState}`">
          <span class="mpp-channel__dot" aria-hidden="true"></span>
          <span class="mpp-channel__label">服务连接</span>
          <span class="mono mpp-channel__host" :title="connectionHost">{{ connectionHost }}</span>
          <span class="mpp-channel__state">{{ connectionStateLabel }}</span>
          <span v-if="connectionMeta" class="mpp-channel__meta">{{ connectionMeta }}</span>
          <div class="mpp-channel__acts">
            <button
              type="button"
              class="mk-link"
              :disabled="connectionTesting || connectionState === 'unknown' || connectionState === 'missing'"
              :title="connectionState === 'missing' ? '先补服务地址与密钥' : '探活一次，不写库'"
              @click="emit('test-connection')"
            >{{ connectionTesting ? '测试中…' : '测试连接' }}</button>
            <button type="button" class="mk-link" @click="emit('config-connection')">连接配置</button>
            <button v-if="showYaml" type="button" class="mk-link" @click="emit('open-yaml')">YAML</button>
          </div>
        </div>

        <section id="mpp-platform-panel-models" class="mpp-models">
          <!-- 上游拉取失败（清单状态不再单独上屏）与卡头徽标同源，跟着列表一起看 -->
          <slot name="models-meta" />

          <!-- 空模型时的下一步（2026-10-28 新人视角）：不丢一张空表，直接说清先做什么。
               2026-11-05 合并弹窗后，连接与模型清单在同一处，「去配置连接」不再指向卡头，
               而是直接把那张弹窗打开。 -->
          <div v-if="selected.enabled && !selected.models.length && !pullError" class="mpp-setup">
            <div class="mpp-setup__text">
              <strong>还没有挂载模型</strong>
              <span>点「＋ 添加对话模型」向上游拉取清单，勾选要挂的模型。手动录入在弹窗底部。</span>
            </div>
            <button
              type="button"
              class="mk-btn mk-btn--sm"
              :disabled="busy || registry?.readOnly"
              @click="onPullAdd"
            >添加模型</button>
          </div>

          <!-- 对话模型列表（2026-10-28 用户「喜欢下面的设计」）：与向量 / 重排区同一套
               「身份 + 状态 + 行内动作」语言，不用带列头的表格。
               2026-11-03：每行补一行参数摘要——行里必须看得见配了什么，
               否则「配置」仍是一枚通向未知的按钮。 -->
          <div v-if="selected.models.length" class="mpp-models__list">
            <!-- 列语义（2026-11-29 用户走查）：全宽下改成标准四列表——
                 模型 ID / 能力标签 / 状态 / 操作各占一列，比例固定，
                 不再把能力与状态全塞进名称列、动作甩到最右端。 -->
            <div class="mpp-models__head">
              <span>模型 ID</span>
              <span>能力标签</span>
              <span>路由使用</span>
              <span>状态</span>
              <span class="mpp-models__head-act">操作</span>
            </div>
            <div v-for="m in selected.models" :key="m.id" class="mpp-model-row">
              <div class="mpp-model-row__main">
                <div class="mpp-model-row__idline">
                  <span class="mono mpp-model-row__id" :title="m.id">{{ m.id }}</span>
                </div>
                <!-- 显示名称改完要能在主表看到反馈（2026-11-30）：2026-11-30 二次走查改为
                     ID 下方浅灰副标题——同行右推会在无表头的列里悬空，像多出一列。 -->
                <span
                  v-if="m.label && m.label !== m.id"
                  class="mpp-model-row__label"
                  :title="m.label"
                >{{ m.label }}</span>
                <!-- 测试结果是这一行的第二行读数，与 id 行同一左缘。
                     判词带色，时延退成弱色——一条读数里只有「通过 / 失败」是结论。 -->
                <span
                  v-if="testResults[m.id]"
                  class="mk-rowres"
                  :class="{ 'mk-rowres--bad': !testResults[m.id].ok }"
                  :title="testResults[m.id].text"
                ><span class="mk-rowres__verdict">{{ testResults[m.id].ok ? '调用通过' : '调用失败' }}</span><span
                  v-if="testResults[m.id].ok && testResults[m.id].latency"
                  class="mk-rowres__meta"
                >· {{ testResults[m.id].latency }}</span><span
                  v-else-if="!testResults[m.id].ok && testResults[m.id].reason"
                  class="mk-rowres__meta"
                >· {{ testResults[m.id].reason }}</span></span>
              </div>
              <div class="mpp-model-row__caps">
                <span v-for="tag in functionTags(m)" :key="tag" class="mk-badge mk-badge--muted mpp-fn__chip" :title="functionTagTitle(tag)">{{ tag }}</span>
                <span v-if="!functionTags(m).length" class="mpp-cell-empty">—</span>
              </div>
              <!-- 路由使用（2026-12-03）：覆盖表口径，默认与指定分开数；点击带 ?model= 下钻。 -->
              <div class="mpp-model-row__usage">
                <button
                  v-if="usageState === 'ready' && usageOf(m).total"
                  type="button"
                  class="mk-link mpp-usage"
                  :title="usageTitle(m)"
                  :aria-label="`查看使用 ${m.id} 的 Skill`"
                  @click="openSkills(m)"
                >
                  <span class="mpp-usage__line">
                    <template v-if="usageOf(m).inherited">默认 {{ usageOf(m).inherited }}</template>
                    <template v-if="usageOf(m).inherited && usageOf(m).explicit"> · </template>
                    <template v-if="usageOf(m).explicit">指定 {{ usageOf(m).explicit }}</template>
                  </span>
                </button>
                <span v-else-if="usageState === 'loading'" class="mpp-cell-empty" title="路由覆盖读取中">…</span>
                <span v-else-if="usageState === 'failed'" class="mpp-cell-empty" title="路由覆盖读取失败">—</span>
                <span v-else class="mpp-cell-empty" title="没有 Skill 使用这个模型">未使用</span>
              </div>
              <div class="mpp-model-row__status">
                <span v-if="!selected.enabled" class="mk-badge mk-badge--muted">已停用</span>
                <span
                  v-if="isDefaultModel(m)"
                  class="mk-badge mk-badge--default-soft"
                  title="平台当前默认，未单独配模型的 Skill 都继承它"
                >默认</span>
                <MkHint
                  v-if="modelWarnings(m).length"
                  :text="modelWarnings(m).join('\n')"
                  label="模型告警"
                >
                  <span
                    class="mk-badge mk-badge--warn mpp-label"
                    :title="modelWarnings(m).join('\n')"
                  >⚠ {{ warningLabel(m) }}</span>
                </MkHint>
              </div>
              <div class="mpp-rowacts">
                <!-- 设为默认（2026-11-07 从 ⋯ 里提出来）：已停用的供应商不渲染——
                     默认候选只取启用通道，指过去运行时没有可用 transport。 -->
                <button
                  v-if="selected.enabled && !isDefaultModel(m)"
                  type="button"
                  class="mk-link"
                  :disabled="busy || registry?.readOnly"
                  title="没单独指定模型的 Skill 都走这个模型"
                  @click="requestDefault(m)"
                >设为默认</button>
                <button
                  type="button"
                  class="mk-link"
                  :disabled="busy || registry?.readOnly"
                  title="配置这个模型的生成参数、能力、限额与价格"
                  @click="modelEditor?.openWith({ providerId: selected.id, model: m })"
                >配置</button>
                <button type="button" class="mk-link mk-link--hold mk-link--hold-test" :disabled="testingId === m.id" @click="testModel(selected, m.id)">{{ testingId === m.id ? '测试中…' : '测试' }}</button>
                <!-- 删除收进 ⋯（2026-12-03 用户「删除塞进菜单里」）：
                     默认模型不可删，先切默认；文件默认同样置灰。 -->
                <div class="mk-menu mpp-rowacts__menu">
                  <button
                    type="button"
                    class="mk-menu__btn"
                    aria-label="更多操作"
                    aria-haspopup="menu"
                    :aria-expanded="openMenu === m.id"
                    @click.stop="toggleMenu(m.id)"
                  >⋯</button>
                  <div
                    v-if="openMenu === m.id"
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
                      :disabled="deleteBlocked(m)"
                      :title="deleteTitle(m)"
                      @click="removeFromMenu(m)"
                    >删除</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <p v-if="!selected.enabled" class="mpp-empty">
            这条通道已停用，其中的模型不会被调用。
          </p>
        </section>
      </template>
      <MkEmptyState v-else compact title="还没有接入通道" />
    </div>

    <PullModelsDialog
      ref="pullDialog"
      :provider-id="selected?.id ?? ''"
      :models="upstream"
      :types="upstreamTypes"
      :registered="[...registeredIds]"
      title="添加对话模型（LLM）"
      :loading="pullLoading"
      :error="pullError"
      :stale="pullStale"
      :allow-manual="!registry?.readOnly"
      allow-configure
      @confirm="addSelected"
      @confirm-configure="addSelectedAndConfigure"
      @manual="openManualAdd"
      @refetch="emit('fetchUpstream', 'refetch')"
    >
      <!-- 2026-11-07 连接配置提回页顶（用户「提回去」）：本面板不再往弹窗里透传
           连接段——一处事实一个控件，连接只属于页顶那张「服务连接」卡。 -->
    </PullModelsDialog>
    <ModelEditorDialog ref="modelEditor" @saved="onModelSaved" />
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { adminApiConfigApi, adminModelProvidersApi, adminSkillsApi } from '@/api/adminApi'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import ModelEditorDialog, { type ModelLike } from './ModelEditorDialog.vue'
import PullModelsDialog from './PullModelsDialog.vue'
import MkHint from './MkHint.vue'
import { inferModelCapabilities } from './modelCapabilityInference'
import { testFailureReason } from './modelTestHints'
import { askConfirm } from './useConfirm'
import { errMsg } from './live'
import { useRowMenu } from './useRowMenu'
import { aggregateModelUsage, type ModelUsage } from './modelRoutingUsage'
import { toast } from '@/utils/toast'

/** 注册表编辑视图（后端 services/admin/model-providers.service.ts 的 ProviderRegistryView） */
interface ProviderView {
  id: string
  name: string
  description: string | null
  enabled: boolean
  recommended: boolean
  endpointSource: 'inherit' | 'own'
  baseUrl: string | null
  apiKeyEnv: string | null
  keySource: 'db' | 'env' | 'none'
  keyHint: string | null
  status: 'ready' | 'unconfigured' | 'inherit' | 'disabled'
  supportsSystemRole: boolean | null
  models: ModelLike[]
}
interface ProvidersView {
  registry: { path: string; source: 'file' | 'embedded-fallback'; mtimeMs: number | null; lastError: string | null; readOnly: boolean }
  providers: ProviderView[]
}
/** 运行面读数（GET /admin/model-registry 的子集）：告警 + 文件默认（删除守卫的第二处写源） */
interface RegistryHealth {
  models: Array<{ id: string; providerId: string }>
  warnings: string[]
  registry?: { fileDefaults?: { chat: string; reasoning: string } }
}

const props = withDefaults(defineProps<{
  /** 上游模型清单（宿主连接设置里拉到的，平台通道用） */
  upstream?: string[]
  /** 上游模型软分类（id → 类型）：弹窗的「推荐对话 / 全部」视图用 */
  upstreamTypes?: Record<string, string>
  /** 平台默认模型：没单独指定模型的 Skill 都走它。空 = 未设置，运行时不可用。
      平台只有这一个默认（2026-11-04 用户「为什么还在区分默认推理和对话，没有这个了」）。 */
  defaultModel?: string
  /** 上游清单正在拉取（宿主在执行「获取模型」）：弹窗列表区给进度 */
  pullLoading?: boolean
  /** 上一次拉取失败的人话原因（弹窗里清单空时显示） */
  pullError?: string
  /** 连接在清单之后被改过：清单过期，先重拉再选 */
  pullStale?: boolean
  /** 宿主已经用页面级错误态接管本次失败：子面板不再重复渲染自己的错误块 */
  suppressError?: boolean
  /** 服务连接摘要（宿主持有地址 / 密钥 / 最近测试状态） */
  connectionHost?: string
  connectionState?: 'ready' | 'missing' | 'failed' | 'unknown'
  connectionMeta?: string
  connectionTesting?: boolean
  /** 独立页才给 YAML 入口；嵌入系统设置时宿主页签已有 */
  showYaml?: boolean
}>(), {
  upstream: () => [],
  upstreamTypes: () => ({}),
  defaultModel: '',
  pullLoading: false,
  pullError: '',
  pullStale: false,
  connectionHost: '未配置服务地址',
  connectionState: 'unknown',
  connectionMeta: '',
  connectionTesting: false,
  showYaml: false,
})

const emit = defineEmits<{
  /** 注册表被改动（增删改）→ 宿主决定是否重取别名/默认解析 */
  changed: []
  /** 已登记的模型 id（宿主用它算「上游还有几个没登记」的关系句，避免两处各算一遍） */
  registered: [ids: string[]]
  /** 平台默认的候选（本页可见的对话模型）：宿主据此种/校正默认 */
  defaultCandidates: [ids: string[]]
  /** ③ 点「添加模型」时清单还没拉过：请宿主先做 ②（拉取 + 落盘连接，成功后宿主会开勾选浮窗）。
      这条把原先「静默转手动录入」的死路补成一步可预期的动作。 */
  /** open = 打开弹窗时顺带拉的一次（只读）；refetch = 用户点「获取模型 / 重新获取」 */
  fetchUpstream: [source: 'open' | 'refetch']
  /** 设为平台默认（P0）：默认模型存 DB platform_api_configs，不在注册表文件里，
      所以本面板只发意图，由宿主（持有 live 配置）落盘。平台只有一个默认——推理与否
      由 Skill 的思考模式 / 推理强度决定，不由换模型决定。 */
  setDefault: [modelId: string]
  /** 模型被删除后通知宿主：若删的正是平台默认，宿主负责改指到下一个可用模型，
      否则默认会指向一个已不存在的 id（运行时同样报错）。 */
  removeModel: [modelId: string]
  /** 本面板读取失败状态变化：宿主据此决定是否用页面级错误态接管，避免同屏两套错误 */
  'error-change': [failed: boolean]
  /** 服务连接动作（宿主持有连接表单 / 测试状态） */
  'test-connection': []
  'config-connection': []
  'open-yaml': []
  /** 路由使用下钻：宿主负责带 ?model= 跳到 Skill 目录 */
  openSkills: [modelId: string]
}>()

const view = ref<ProvidersView | null>(null)
const health = ref<RegistryHealth | null>(null)
const loading = ref(false)
const failed = ref(false)
const errorText = ref('')
watch(failed, (v) => emit('error-change', v), { immediate: true })
const busy = ref(false)
const actionError = ref('')
const writeWarnings = ref<string[]>([])
const testingId = ref('')
/** 单模型测试结果（按模型 id 落在行内，不再用卡上方一条全局结果条）
    reason：失败时的短判词（401 / 超时 / 连不上）——行内先给结论，完整报文进 title */
const testResults = ref<Record<string, { ok: boolean; latency: string; text: string; reason?: string }>>({})
/** 行内 ⋯ 菜单（低频/危险操作）：与公告、账号、虚拟学习者同一套实现 */
const { openMenu, toggleMenu, closeMenu, popStyle } = useRowMenu()
/** 路由使用：覆盖表单独拉取，失败只让这一列显示「—」，不拖垮整张模型卡 */
type UsageState = 'loading' | 'ready' | 'failed'
const usageState = ref<UsageState>('loading')
const usageByModel = ref<Map<string, ModelUsage>>(new Map())

const modelEditor = ref<InstanceType<typeof ModelEditorDialog> | null>(null)
const pullDialog = ref<InstanceType<typeof PullModelsDialog> | null>(null)

const providers = computed(() => view.value?.providers ?? [])
/** 目录文件状态（路径/可写/最近一次热重载错误）：模板里多处按它决定是否禁用编辑 */
const registry = computed(() => view.value?.registry ?? null)
/** 本页只呈现平台通道（2026-11-11 路径 A：供应商概念不上屏）：自建通道仍可由注册表文件配置 */
const selected = computed(() => providers.value.find((p) => p.id === 'platform') ?? null)

/* 2026-10-21 用户「不要了」：卡头不再挂数据来源 / 生效方式；路径与最近错误进 LLM 徽标 title
   2026-11-11 困惑测试 #101：全页统一叫「模型注册表文件」（后端报错同词），并说明本页保存即写文件 */
const registryPathTitle = computed(() => {
  const r = view.value?.registry
  if (!r) return ''
  const parts = [`模型注册表文件：${r.path}`, '本页的添加 / 配置 / 保存会直接写入这个文件并热生效，无需登录服务器改文件']
  if (r.lastError) parts.push(`最近更新失败：${r.lastError}`)
  return parts.join('\n')
})

const registeredIds = computed(() => new Set(selected.value?.models.map((m) => m.id) ?? []))
/** 添加入口的悬停全文：它自带「先拉清单」这一步（这条暗规则写在按钮上，不藏） */
const pullAddTitle = '按服务连接条中的服务地址与密钥向上游拉取模型清单，拉到后勾选要挂载的模型'

/* ---------- 服务连接条（2026-12-03 从独立卡并入本卡） ---------- */
const connectionStateLabel = computed(() => {
  if (props.connectionState === 'unknown') return '读取失败'
  if (props.connectionState === 'failed') return '连接失败'
  if (props.connectionState === 'missing') return '缺密钥'
  return '已就绪'
})

/* ---------- 路由使用（2026-12-03） ---------- */
const EMPTY_USAGE: ModelUsage = { inherited: 0, explicit: 0, total: 0 }
function usageOf(m: ModelLike): ModelUsage {
  return usageByModel.value.get(m.id) ?? EMPTY_USAGE
}
function usageTitle(m: ModelLike): string {
  const u = usageOf(m)
  const parts: string[] = []
  if (u.inherited) parts.push(`${u.inherited} 个 Skill 未单独配置，跟随平台默认`)
  if (u.explicit) parts.push(`${u.explicit} 个 Skill 单独指定这个模型`)
  parts.push('统计方式：覆盖表与 Skill 目录的交集。可下钻查看明细')
  return parts.join('；')
}
function openSkills(m: ModelLike): void {
  emit('openSkills', m.id)
}
async function loadUsage(): Promise<void> {
  usageState.value = 'loading'
  try {
    const [coverageRes, skillsRes] = await Promise.all([
      adminSkillsApi.getSkillModelCoverage(),
      // 目录是点击下钻后的可见集合：计数与下钻结果保持同一口径。
      adminSkillsApi.getSkills().catch(() => null),
    ])
    const body = (coverageRes?.data?.data ?? coverageRes?.data ?? {}) as {
      skills?: Array<{ skillId?: string; effectiveModel?: string | null; inherited?: boolean }>
    }
    const catalogRaw = skillsRes?.data?.data ?? skillsRes?.data
    const catalog = Array.isArray(catalogRaw)
      ? catalogRaw
      : Array.isArray((catalogRaw as { skills?: unknown[] } | null)?.skills)
        ? (catalogRaw as { skills: unknown[] }).skills
        : []
    const catalogIds = new Set<string>()
    for (const entry of catalog) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as { id?: unknown; name?: unknown }
      const id = String(row.id ?? row.name ?? '').trim()
      if (id) catalogIds.add(id)
    }
    const skills = (body.skills ?? []).filter((row) => {
      // 目录读不到时退回覆盖表全量，不把整列清空。
      if (!catalogIds.size) return true
      return row.skillId ? catalogIds.has(row.skillId) : false
    })
    usageByModel.value = aggregateModelUsage(skills, selected.value?.id ?? 'platform')
    usageState.value = 'ready'
  } catch {
    usageByModel.value = new Map()
    usageState.value = 'failed'
  }
}

/* ---------- 平台默认模型（P0 2026-11-04） ---------- */
/**
 * 删除守卫的「这个模型被哪一处默认引用」（空串 = 可以删）。判据必须与后端 deleteModel 一致。
 *
 * - **注册表文件 `defaults.chat/reasoning`**：后端会拒（它删掉文件自身就不自洽，selfCheck 也过不去），
 *   所以这里置灰，别让用户走完确认弹窗才被告知。
 * - **平台 DB 默认（这个模型的「默认」徽章判据）有意不挡**：后端 #177（2026-11-05）下线了
 *   「运行期引用门禁」一族，DB 默认是可修复的——删完 onModelRemoved 会把默认改指下一个已挂载模型。
 *   此前这里连 DB 默认一起置灰，等于把 #177 决定允许、且下面已经写好修复流程的动作又锁死，
 *   而且提示语指向错的源（说「请先将其他模型设为默认」，用户照着做也解不开文件那一处）。
 *
 * 数据来自本面板已拉取的 `/admin/model-registry`（`registry.fileDefaults`），不加请求。
 */
function defaultRefOf(m: ModelLike): string {
  const fd = health.value?.registry?.fileDefaults
  if (fd && (m.id === fd.chat || m.id === fd.reasoning)) return '模型注册表文件里的默认模型'
  return ''
}
/**
 * 行内「默认」徽章的判据：默认存 DB，可能是裸 id，也可能是 `providerId/modelId` 限定式。
 * 本页只展示平台通道，所以只认平台这一行。
 */
function isDefaultModel(m: ModelLike): boolean {
  const d = props.defaultModel
  if (!d) return false
  return d === m.id || d === `${selected.value?.id}/${m.id}`
}
/** 「设为默认」只发意图：默认模型存 DB，由持有 live 配置的宿主落盘 */
function requestDefault(m: ModelLike): void {
  emit('setDefault', m.id)
}
/** 删除守卫（2026-12-03 用户拍板）：默认模型先置灰，先切默认再删。
    文件默认与 DB 默认两处都挡——后者虽可在删后改指，但让用户先切默认更安全、也更少一次隐式写入。 */
function deleteBlocked(m: ModelLike): boolean {
  return busy.value || !!registry.value?.readOnly || !!defaultRefOf(m) || isDefaultModel(m)
}
function deleteTitle(m: ModelLike): string {
  const fileRef = defaultRefOf(m)
  if (fileRef) return `${fileRef}，请先把那一处默认模型改到别的模型再删除`
  if (isDefaultModel(m)) return '平台当前默认模型，请先把其他模型设为默认再删除'
  return '删除这个模型'
}
function removeFromMenu(m: ModelLike): void {
  closeMenu()
  void removeModel(m)
}

/** 已登记模型 id 回传宿主（上游清单的关系句由宿主渲染，数据同源一次算） */
function emitRegistered(): void {
  emit('registered', providers.value.flatMap((p) => p.models.map((m) => m.id)))
  // 默认候选 = 本页可见的对话模型（平台通道）；停用通道不参与
  emit('defaultCandidates', selected.value?.enabled ? selected.value.models.map((m) => m.id) : [])
}

function modelWarnings(m: ModelLike): string[] {
  return (health.value?.warnings ?? []).filter((w) => w.includes(`模型「${m.id}」`))
}
/**
 * 状态列里的告警徽标必须自带一句人话（2026-10-24 用户「警告图标是什么」）：
 * 只有 ⚠ 时没人知道该修什么。当前唯一的告警类型是「未被别名引用」，
 * 其它新增类型统一退回「告警」，细节仍在 title 里。
 */
function warningLabel(m: ModelLike): string {
  const ws = modelWarnings(m)
  return ws.length && ws.every((w) => w.includes('未被任何别名引用')) ? '未被引用' : '告警'
}
/** 未配单价 = 成本分析页这个模型的金额会显示「—」，是可在模型编辑高级设置里补的配置缺口 */
/** 模型能力标签：能力列只列「有没有」，类型不在这张表里猜。
 *  推理强度带档位读数（2026-11-05）：一台模型认哪几档是它自己的事，
 *  只写「推理强度」看不出这台模型到底能发 low 还是 max。
 *  2026-11-30：标签压成「推理挡位 low / high / max」——「支持」是默认态说明词，删掉。 */
function functionTags(m: ModelLike): string[] {
  const tags: string[] = []
  if (m.supportsThinking) tags.push('思考')
  if (m.reasoningEfforts.length) tags.push(`推理挡位 ${m.reasoningEfforts.join(' / ')}`)
  if (m.vision) tags.push('视觉')
  return tags
}
function functionTagTitle(tag: string): string {
  if (tag.startsWith('推理挡位')) return '这台模型声明支持哪些推理挡位（请求里原样发出这些词，可在「配置」弹层增删）。当前默认挡位在「配置 → 默认推理挡位」里选'
  if (tag === '思考') return '这台模型支持开思考（reasoning）'
  if (tag === '视觉') return '这台模型支持图片输入'
  return tag
}
async function refresh(force = false): Promise<void> {
  if (view.value && !force) return
  loading.value = true
  failed.value = false
  try {
    const [providersRes, registryRes] = await Promise.all([
      adminModelProvidersApi.get(),
      adminModelRegistryHealth()
    ])
    view.value = (providersRes?.data?.data ?? null) as ProvidersView | null
    health.value = registryRes
    emitRegistered()
  } catch (e) {
    failed.value = true
    errorText.value = errMsg(e)
  } finally {
    loading.value = false
  }
}

/**
 * 运行面读数失败不该让整块面板报「读取失败」：它只喂状态列与告警角标，
 * 缺了就按「没有告警」渲染，编辑面照常用。
 */
async function adminModelRegistryHealth(): Promise<RegistryHealth | null> {
  try {
    const res = await adminApiConfigApi.getModelRegistry()
    return (res?.data?.data ?? null) as RegistryHealth | null
  } catch {
    return null
  }
}

/** 写接口统一回吐最新视图：直接换掉本地数据，不再多一次 GET */
function adopt(payload: unknown, warnings: string[]): void {
  const data = (payload as { data?: unknown })?.data ?? payload
  if (data && typeof data === 'object' && 'providers' in (data as object)) {
    view.value = data as ProvidersView
    emitRegistered()
  }
  writeWarnings.value = warnings
  emit('changed')
}

async function removeModel(m: ModelLike): Promise<void> {
  const ok = await askConfirm({
    title: `删除模型「${m.id}」`,
    message: '删除后它不再参与模型调用。若它仍被别名引用，系统会拦下并提示。',
    confirmText: '删除模型'
  })
  if (ok !== true) return
  busy.value = true
  actionError.value = ''
  try {
    const provider = selected.value!
    const res = await adminModelProvidersApi.removeModel(provider.id, m.id)
    adopt(res?.data, res?.data?.warnings ?? [])
    // 通知宿主：删的若正是平台默认，宿主改指下一个可用模型（默认不能指向已删的 id）
    emit('removeModel', m.id)
  } catch (e) {
    actionError.value = errMsg(e)
  } finally {
    busy.value = false
  }
}

async function onModelSaved(payload: { modelId: string; warnings: string[] }): Promise<void> {
  await reloadAfterDialog(payload.warnings)
}

/**
 * 弹层保存后：写接口的回吐在弹层里被吃掉了，这里重新拉一次视图（唯一需要再拉一次的场景），
 * 并把告警透传到面板顶部。
 */
async function reloadAfterDialog(warnings: string[]): Promise<void> {
  await refresh(true)
  writeWarnings.value = warnings
  emit('changed')
}

async function testModel(p: ProviderView, modelId: string): Promise<void> {
  /* 测试进行中不再接受第二次点（按钮已按 testingId 禁用，这里再挡一次
     同一 tick 内的双击/回车重复触发）。 */
  if (testingId.value) return
  testingId.value = modelId
  actionError.value = ''
  try {
    const res = await adminModelProvidersApi.test(p.id, { modelId })
    testResults.value = {
      ...testResults.value,
      [modelId]: { ok: true, latency: `${res?.data?.data?.durationMs ?? 0}ms`, text: res?.data?.data?.content ?? '' }
    }
  } catch (e) {
    const text = errMsg(e)
    testResults.value = { ...testResults.value, [modelId]: { ok: false, latency: '', text, reason: testFailureReason(text) } }
  } finally {
    testingId.value = ''
  }
}

/** ③ 入口一「从上游清单添加」：清单拉过就开勾选浮窗；没拉过就先把 ② 做掉
    （宿主拉取 → 落盘连接 → 成功后宿主自己开浮窗）。这条次序写在按钮悬停里，不藏。 */
/**
 * 「＋ 添加模型」（2026-11-05 用户「连接设置和添加模型合并到一起吧，只保留添加模型」）：
 * 这一枚就是添加模型的**唯一入口**，打开的是「连接 + 上游清单」同一张弹窗。
 * 每次打开都先向上游拉一份新清单（上游新增的模型要能立刻看到）；拉取由宿主做——
 * 它持有地址与密钥。**这次拉取只读**：不写连接、不弹成功提示（2026-11-05 用户
 * 「为什么每次点开添加模型右上角会这样」）；要落盘连接得用户自己点「获取模型 / 重新获取」。
 */
function onPullAdd(): void {
  if (!selected.value) return
  pullDialog.value?.openWith()
  emit('fetchUpstream', 'open')
}

/** 打开弹窗（清单只用于勾选，不在详情里铺开）。
    已经没有「清单还没拉就不能开」这条限制：连接段就在弹窗里，空清单也能填地址重拉。 */
function openPull(): void {
  if (!selected.value) return
  if (pullDialog.value?.isOpen?.()) return
  pullDialog.value?.openWith()
}

/** 宿主拉完清单后开弹窗。
    2026-11-04：上游返回 0 个模型也开——手动录入只剩弹窗底栏这一处，不开窗就等于
    「清单里没有」没有出口；空清单的说明由弹窗自己给（「这次没有拉取到模型」）。
    2026-11-05：弹窗多半已经开着（入口就在弹窗里），此时只换清单不重开——
    重开会把用户已经勾上的选择清掉。 */
function openHostPull(): void {
  if (!selected.value) return
  if (pullDialog.value?.isOpen?.()) return
  pullDialog.value?.openWith()
}

/** 手动新增（选择器底部的兜底通道） */
function openManualAdd(): void {
  if (!selected.value) return
  modelEditor.value?.openWith({ providerId: selected.value.id, model: null })
}

/**
 * 勾选即引入（2026-11-07 用户「砍掉」二层「确认模型能力」弹窗）。
 *
 * 历史：2026-11-04 曾要求「让用户自己去勾选能力」，于是引入前多一层核对弹窗。
 * 实测那次点击的收益远小于成本——弹窗本体是四列表格 + 一个手敲档位的输入框，
 * 与「配置」里那套胶囊选择器还不是同一种语言；而真正要调能力的人本来就会去点「配置」。
 * 现在按模型名预判的能力**直接入库**，一次点击完成引入；要精修就去行内「配置」。
 *
 * 风险已知并接受：supportsThinking / vision 是运行时的硬闸门，
 * 预判错了不会立刻报错（会在带图 / 带思考参数的调用上才暴露）。缓解手段是引入时的
 * toast 明说「能力与常用参数已预填」，且每行都有「配置」可当场改。
 * 2026-11-29：前端只上报为真的能力，限额 / 价格 / 已知推理挡位由后端只读预设补齐。
 */
type InferredModelInput = {
  id: string
  supportsThinking?: boolean
  reasoningEfforts?: string[]
  vision?: boolean
}

function inferredCapabilities(ids: string[]): InferredModelInput[] {
  return ids.map((id) => {
    const inf = inferModelCapabilities(id)
    const out: InferredModelInput = { id }
    /* 只上报「推断为真」的能力：false 不写，让后端只读预设有机会补上
       （已知模型族的思考 / 视觉 / 限额在服务端统一维护，前端不复制一份词典）。 */
    if (inf.supportsThinking) out.supportsThinking = true
    if (inf.vision) out.vision = true
    return out
  })
}

/** 批量引入：能力按模型名预判、限额/价格由后端预设补齐；单选时可直接进入配置 */
async function addSelected(ids: string[], opts: { configure?: boolean } = {}): Promise<void> {
  if (!selected.value || !ids.length) return
  const providerId = selected.value.id
  const models = inferredCapabilities(ids)
  let configureModel: ModelLike | null = null
  busy.value = true
  actionError.value = ''
  try {
    const res = await adminModelProvidersApi.addModels(providerId, models)
    adopt(res?.data, res?.data?.warnings ?? [])
    if (opts.configure && ids.length === 1) {
      const payload = (res?.data as { data?: ProvidersView } | undefined)?.data ?? (res?.data as unknown as ProvidersView | undefined)
      configureModel = payload?.providers?.find((p) => p.id === providerId)?.models.find((m) => m.id === ids[0]) ?? null
      toast.success(`已引入 ${models.length} 个模型，继续补齐参数`)
    } else {
      toast.success(`已引入 ${models.length} 个模型（能力与常用参数已预填，可在「配置」里调整）`)
    }
  } catch (e) {
    actionError.value = errMsg(e)
  } finally {
    busy.value = false
  }
  if (configureModel) {
    await nextTick()
    modelEditor.value?.openWith({ providerId, model: configureModel })
  }
}

/** 单选「引入并配置」：先按预设引入，成功后直接把同一行带进配置弹层 */
function addSelectedAndConfigure(ids: string[]): void {
  void addSelected(ids, { configure: true })
}

onMounted(() => {
  void refresh()
  void loadUsage()
})

defineExpose({ refresh, openPull, openHostPull, openAdd: onPullAdd })
</script>

<style scoped>
/* 卡片两侧统一 16px 槽（与 .mk-card__head 的 padding 一致）：告警条、说明行、
   四步正文都从这个槽开始，正文不再顶着卡片边框 */
.mpp-alert { margin: 8px 16px 0; }
/* 2026-10-27 用户「这个区域不要了」：左栏通道清单撤掉后，详情独占整卡宽度。
   2026-10-28 用户「两个卡片合成一个卡片」：接入与模型清单同卡，卡片按内容自然撑高。
   2026-11-04 用户「还是不要左右结构了，把链接做到这个卡片右上角吧」：连接上移卡头右组后，
   正文回到单列——只有模型清单一块，独占整卡宽度。 */
.mpp { display: flex; flex-direction: column; flex: none; }
.mpp-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  border-top: 1px solid var(--mk-line);
  padding: 14px 16px 18px;
  flex: 1 1 auto;
  min-height: 0;
}
/* 卡头右组：只剩「只读」与「＋ 添加模型」两颗按钮。连接块已经不在这里——
   2026-11-05 用户「连接设置和添加模型合并到一起吧，只保留添加模型」后，
   连接整段搬进了那张弹窗，右组只负责不被压扁、窄屏可折行。 */
.mpp-head__conn { flex-wrap: wrap; justify-content: flex-end; min-width: 0; }

/* 服务连接条（2026-12-03）：纯白元信息条，只用下方 1px 线与模型表分界。
   不再用灰底通栏——白卡里套灰盒会读成第二层卡片，与全站「纯白 + 细线」材质冲突。 */
.mpp-channel {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 8px 2px 10px;
  border: 0;
  border-bottom: 1px solid var(--mk-line);
  border-radius: 0;
  background: transparent;
}
.mpp-channel__dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: var(--mk-faint);
}
.mpp-channel--ready .mpp-channel__dot { background: var(--mk-green); }
.mpp-channel--missing .mpp-channel__dot { background: var(--mk-amber); }
.mpp-channel--failed .mpp-channel__dot,
.mpp-channel--unknown .mpp-channel__dot { background: var(--mk-red); }
.mpp-channel__label {
  flex: none;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
}
.mpp-channel__host {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-ink);
  font-size: var(--mk-fs-micro);
}
.mpp-channel__state {
  flex: none;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
}
.mpp-channel--ready .mpp-channel__state { color: var(--mk-green); }
.mpp-channel--missing .mpp-channel__state { color: var(--mk-amber); }
.mpp-channel--failed .mpp-channel__state,
.mpp-channel--unknown .mpp-channel__state { color: var(--mk-red); }
.mpp-channel__meta {
  flex: none;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
}
.mpp-channel__acts {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-left: auto;
  flex: none;
}

.mpp-models { display: grid; gap: 10px; min-width: 0; }
/* 卡头左组：通道名 + 类型 + 连接状态（2026-10-27 由详情头并入卡头） */
.mpp-head__id { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
/* 通道类型：平台内置 / 自建通道 */
.mpp-type {
  padding: 1px 7px;
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  line-height: 1.5;
}
.mpp-type--platform {
  background: color-mix(in srgb, var(--mk-blue) 10%, transparent);
  color: var(--mk-blue-text);
}
.mpp-label {
  margin-left: 6px;
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
}
/* 对话模型列表：全宽下的标准四列表（2026-11-29 用户走查）。
   ID / 能力 / 状态 / 操作 各自成列，比例固定；动作列只吃内容宽。 */
.mpp-models__list { display: grid; margin: 0 -16px; }
.mpp-models__head {
  display: grid;
  grid-template-columns: minmax(200px, 1.3fr) minmax(180px, 1.2fr) 124px minmax(90px, 0.55fr) 190px;
  gap: 18px;
  align-items: center;
  padding: 0 16px 6px;
  border-bottom: 1px solid var(--mk-line);
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
}
.mpp-models__head-act { text-align: right; }
.mpp-model-row {
  display: grid;
  grid-template-columns: minmax(200px, 1.3fr) minmax(180px, 1.2fr) 124px minmax(90px, 0.55fr) 190px;
  align-items: center;
  gap: 18px;
  min-height: 52px;
  padding: 9px 16px;
  border-bottom: 1px solid var(--mk-line);
  transition: background 0.12s var(--mk-ease-out);
}
/* 悬停整行高亮（2026-11-03 评审）：四列之间仍有留白，鼠标不跟着走就极易串行点错。 */
.mpp-model-row:hover { background: var(--mk-table-row-hover-bg); }
.mpp-model-row:last-child { border-bottom: 0; }
/* 菜单打开时给所属行留底（2026-11-02 评审）：菜单浮在行与行之间，
   没有行高亮就分不清它是从哪一行的 ⋯ 打开的 */
.mpp-model-row__main { display: grid; gap: 3px; min-width: 0; }
.mpp-model-row__idline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
/* 模型 ID 独占首行；显示名称作为同左缘的浅灰副标题，不再被 ID 的 flex 剩余宽度推到半空。 */
.mpp-model-row__id { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mpp-model-row__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  line-height: 1.35;
}
.mpp-model-row__caps { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
/* 路由使用：单行读数（默认 29 · 指定 4），不把行高撑成两行。 */
.mpp-model-row__usage { min-width: 0; }
.mpp-usage {
  display: inline-flex;
  align-items: baseline;
  gap: 0;
  text-align: left;
  font-size: var(--mk-fs-micro);
  line-height: 1.35;
  white-space: nowrap;
}
.mpp-usage__line { color: var(--mk-muted); }
.mpp-usage:hover .mpp-usage__line { color: var(--mk-blue-text); }
.mpp-model-row__status { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.mpp-cell-empty { color: var(--mk-faint); font-size: var(--mk-fs-micro); }
/* 空模型时的下一步：一句话 + 一个动作，不丢一张只有表头的空表 */
.mpp-setup {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border: 1px dashed var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface-2);
}
.mpp-setup__text { display: grid; gap: 4px; min-width: 0; }
.mpp-setup__text strong { font-size: var(--mk-fs-body); color: var(--mk-ink); }
.mpp-setup__text span { font-size: var(--mk-fs-micro); line-height: 1.5; color: var(--mk-muted); }
/* 能力标签：跟在模型 ID 后面；没有额外能力时留空，不写占位文案 */
/* 能力胶囊（2026-11-05 用户「右侧 pill 优化一下」）：中性灰底弱字，整行退到二线。
   与「默认」分家——那是「这一台正在被用」（状态），这是「这一台会什么」（能力）。
   间距不再自己加 margin-right：行容器 .mpp-model-row__idline 已有 8px gap，
   再叠一个 margin 会让「id→默认」是 8px、「默认→能力」是 14px（实测），同一行两种间距。 */
.mpp-fn__chip { font-weight: 600; }
/* 默认徽章：实心主色 + 白字，全行唯一高亮。
   不用 --mk-blue 当底：它在暗色档被有意提亮成 #5b8def，白字只有 3.23:1
   （与 .mk-btn--primary 同款坑，见 mk-primitives.css:1631）。 */
.mpp-rowacts { display: flex; align-items: center; gap: 8px; white-space: nowrap; justify-self: end; }
/* ⋯ 与左侧高频动作留一点距离：菜单里的删除不可撤销（准则 2 防误触）。 */
.mpp-rowacts__menu { margin-left: 4px; }
.mpp-empty { color: var(--mk-muted); font-size: var(--mk-fs-micro); }

/* 窄屏（≤1023）两行重排（2026-11-26 管理端手机走查 AM-02）：
   三列栅格 minmax(0,1fr) 96px auto 在 390 宽放不下——动作列 4 枚链接 + 状态列把
   名称列压到 0 宽，实测 6 个模型里 5 个完全没有名字、第 6 个截成「deepseek…」，
   而「设为默认」就在这些行里，属于高危误操作入口。名称独占一行，状态与动作落到第二行。 */
@media (max-width: 1023.98px) {
  .mpp-models__head { display: none; }
  .mpp-model-row {
    grid-template-columns: minmax(0, 1fr);
    row-gap: 8px;
    align-items: start;
  }
  .mpp-model-row__main,
  .mpp-model-row__caps,
  .mpp-model-row__usage,
  .mpp-model-row__status,
  .mpp-rowacts { grid-column: 1; }
  .mpp-model-row__id { width: auto; }
  .mpp-rowacts {
    flex-wrap: wrap;
    justify-content: flex-start;
    row-gap: 4px;
  }
  .mpp-channel { flex-wrap: wrap; }
  .mpp-channel__acts { margin-left: 0; width: 100%; }
}
</style>
