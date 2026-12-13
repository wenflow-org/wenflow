<template>
  <div :class="embedded ? 'ac-host ac-host--embedded' : 'mk-page mk-page--fill ac-host'">
    <!-- 2026-11-03 用户拍板：本页**不做限宽，通栏**（推翻了当天上午按 SPEC §10 加的 .mk-narrow）。
         理由是同页五个页签宽度必须一致——「会话安全」是表格、「数据导出」是三列勾选，
         两者只能通栏；只有本页与「访问与注册」被收到 1200，来回切页签卡片会一宽一窄地跳。 -->
    <!-- 嵌入「系统设置」时页头归宿主，本组件不再自带页头与主操作——与访问与注册嵌入态同一写法。
         2026-11-03：页面级「刷新注册表」按钮从两个页头一并撤除（用户「最右上角那个多余的
         按钮…移入运维工具或合并处理，保持顶部干净」）——它重读的是本机登记文件，与卡片同源，
         现收进卡片右上的图标钮，悬停说明「不向上游拉取」。 -->
    <MkPageHead v-if="!embedded" title="模型与外部接入" />
    <!-- 页首 KPI 带已撤（2026-10-14 用户拍板「模型与接入的 kpi 也不要了」）：原两处带
         都是把下方卡里已有的读数抄一遍——密钥在连接页签（API Key 行的「留空 = 沿用已配置」
         + 连接徽标）、模型清单在模型页签、默认模型在生成参数页签。
         撤带后这些事实各有唯一出口，页首只留页名与主操作。 -->

    <!-- 单页（2026-10-26 用户「我不知为啥还要有默认设置。不就是配置的模型吗，这个页面我觉得
         可以和前面的合并了」）：一级页签「接入 / 调用」撤除，本页自上而下两段——
         ① 供应商面板：左列表 / 右详情；平台详情的二级页签 = 模型 / 连接 / 基础设施 / 生成参数
         ② 调用策略（尝试与重试、退避与超时、平台出站速率 + 近 1 小时 429 读数）
         「平台默认生成参数」并进平台详情第四个页签：它就是「这些模型默认怎么生成」，
         与模型表是同一个对象，此前单独一张卡叫「平台默认生成参数」，读起来像另一套设置。
         旧键 ?tab=routing / runtime / model-routing 仍归一到这里（TAB_ALIAS），书签不失效。 -->
    <div class="ac-tab-body ac-conn-body" id="ac-panel-access">
      <!-- 模型与接入是一个数据域：live 配置、对话模型、向量 / 重排任一失败都只出一处页面级
           错误态。子面板通过 error-change 上报，宿主统一接管重试；否则同一次后端失败会同时
           出现「接入通道读取失败」「模型配置读取失败」与「配置读取失败」三套文案。 -->
      <div v-if="panelFailure" class="mk-alert mk-alert--row" role="alert">
        <span class="mk-alert__msg" title="读取失败时列表为空，不代表未配置（可能只是没读到）。">{{ panelFailureText }}</span>
        <button type="button" class="mk-alert__btn" @click="retryAll">重试</button>
      </div>

      <!-- 01 接入 AI 服务接口：第一步先打通平台默认 API 地址与密钥 -->
      <section class="ac-stage" aria-label="第一步：接入 AI 服务接口">
        <div class="ac-stage__head">
          <span class="ac-stage__num mono">01</span>
          <h3 class="ac-stage__title">接入 AI 服务接口</h3>
          <span class="ac-stage__tag ac-stage__tag--req">必配</span>
          <span class="ac-stage__desc">填入模型服务商的 API 地址与密钥，打通平台调用 AI 的基础连接</span>
        </div>

        <div class="mk-card ac-topbar" aria-label="默认 AI 接口状态与连接设置">
          <div class="ac-topbar__main">
            <div class="ac-topbar__channel" :class="`ac-topbar__channel--${connectionState}`">
              <span class="ac-topbar__dot" aria-hidden="true"></span>
              <span class="mk-badge mk-badge--default-soft">默认接口</span>
              <span class="mono ac-topbar__host" :title="form.apiUrl || summaryHost">{{ configUnknown ? '配置读取失败' : summaryHost }}</span>
              <span class="ac-topbar__state">{{ connectionStateLabel }}</span>
              <span v-if="reliabilitySummary" class="ac-topbar__policy">{{ reliabilitySummary }}</span>
            </div>

            <button
              v-for="ch in independentHostPills"
              :key="ch.host"
              type="button"
              class="ac-topbar__pill"
              :title="`点击修改 ${ch.labels.join('、')} 的独立接口设置`"
              @click="infraRef?.openDrawer?.(ch.firstKind, 'connection')"
            >
              <span class="ac-topbar__dot" :class="`ac-topbar__dot--${ch.tone}`" aria-hidden="true"></span>
              <span class="ac-topbar__pill-cap">独立接口</span>
              <span class="mono ac-topbar__pill-host">{{ ch.host }}</span>
              <span class="ac-topbar__pill-cap">({{ ch.labels.join(' · ') }})</span>
            </button>
          </div>

          <div class="ac-topbar__acts">
            <button
              type="button"
              class="mk-link"
              :disabled="testing || connectionState === 'unknown' || connectionState === 'missing'"
              :title="connectionState === 'missing' ? '请先配置接口地址与密钥' : '检测接口地址与密钥能否连通，不消耗模型额度'"
              @click="testConn"
            >{{ testing ? '检测中…' : '测试连接' }}</button>
            <button type="button" class="mk-btn mk-btn--sm" @click="openConnDialog">配置接口与密钥</button>
            <button
              v-if="!embedded"
              type="button"
              class="mk-btn mk-btn--sm"
              :disabled="selfChecking || configUnknown"
              title="逐项实测已配置的对话、向量、重排与决策模型，确认平台可正常开课"
              @click="runFullSelfCheck"
            >{{ selfChecking ? '自检中…' : '全链路自检' }}</button>
            <button
              v-if="!embedded"
              type="button"
              class="mk-btn mk-btn--sm"
              @click="openConfigText"
            >YAML 快配</button>
          </div>
        </div>
      </section>

      <!-- 连接与策略（居中紧凑弹窗） -->
      <Teleport to="body">
        <div v-if="connOpen" ref="connMaskRef" class="mk-modal">
          <div ref="connPanelRef" class="mk-modal__panel ac-conn-dlg" role="dialog" aria-label="配置服务连接">
            <div class="mk-modal__head">
              <div class="ac-conn-dlg__head">
                <h3 class="mk-modal__title">配置接口与密钥</h3>
                <span v-if="configUnknown" class="mk-badge mk-badge--warn">读取失败</span>
                <span v-else-if="connReady" class="mk-badge mk-badge--ok">已连接</span>
                <span v-else class="mk-badge mk-badge--warn" :title="connMissingText">待配置</span>
              </div>
              <button type="button" class="mk-modal__close" aria-label="关闭连接配置" @click="closeConnDialog">✕</button>
            </div>
            <div class="mk-modal__body ac-conn-dlg__body">

        <div class="ac-conn-pair">
          <label class="mk-field">
            <span class="mk-field__label">服务地址</span>
            <input class="mk-field__input" v-model="form.apiUrl" placeholder="https://api.example.com/v1" @input="markDirty('conn')" />
          </label>
          <label class="mk-field">
            <span class="mk-field__label">API Key</span>
            <span class="ac-key-wrap">
              <span class="ac-key-input-row">
                <input
                  class="mk-field__input"
                  :type="keyVisible ? 'text' : 'password'"
                  v-model="form.apiKey"
                  autocomplete="new-password"
                  :placeholder="keySet ? '留空则沿用已配置' : '输入 API Key'"
                  @input="markDirty('conn')"
                />
                <button
                  v-if="keySet || form.apiKey"
                  type="button"
                  class="ac-key-toggle"
                  :title="keyVisible ? '隐藏' : '显示'"
                  @click="keyVisible = !keyVisible"
                ><Eye v-if="keyVisible" :size="15" :stroke-width="1.75" />
                  <EyeOff v-else :size="15" :stroke-width="1.75" /></button>
              </span>
              <em v-if="keyHintNeeded" class="ac-keyhint">更换服务地址需重新输入密钥</em>
            </span>
          </label>
        </div>

        <template v-if="isLive && reliability">
          <div class="ac-drawer-sec">
            <h4 class="ac-drawer-sec__title">调用策略</h4>
            <div class="ac-conn-policy">
              <label class="mk-field">
                <span class="mk-field__label">最大重试</span>
                <input v-model.number="reliability.maxUpstreamAttempts" type="number" min="1" :max="limMax('maxUpstreamAttempts', 10)" class="mk-field__input" @input="markDirty('reliability')" />
                <span class="mk-field__hint">含首次调用，单位为次</span>
              </label>
              <label class="mk-field">
                <span class="mk-field__label">重试间隔（毫秒）</span>
                <input v-model.number="reliability.retryBaseDelayMs" type="number" :min="limMin('minRetryBaseDelayMs', 100)" :max="limMax('maxRetryBaseDelayMs', 60000)" step="100" class="mk-field__input" @input="markDirty('reliability')" />
              </label>
              <label class="mk-field">
                <span class="mk-field__label">RPM 上限</span>
                <input v-model.number="reliability.platformRpmLimit" type="number" min="0" max="100000" step="10" class="mk-field__input" @input="markDirty('reliability')" />
                <span class="mk-field__hint">0 表示不限</span>
              </label>
            </div>
          </div>
        </template>

        <div v-if="configLoadFailed && !reliability" class="mk-alert mk-alert--row" role="alert">
          <span class="mk-alert__msg">调用策略读取失败</span>
          <button type="button" class="mk-alert__btn" @click="retryConfigLoad">重试</button>
        </div>
            </div>
            <div class="mk-modal__foot">
              <button
                type="button"
                class="mk-btn mk-btn--danger-ghost ac-conn__danger"
                :disabled="resetting"
                title="只清本条通道的地址、密钥与模型清单"
                @click="resetConfig"
              >{{ resetting ? '重置中…' : '重置此通道' }}</button>
              <!-- 2026-12-10 走查：填完地址/密钥后要关弹窗、到页头点「测试连通」才知道能不能用。
                   这里直接用弹窗里的当前值探活；不保存、不写库，失败时可继续改。 -->
              <button
                type="button"
                class="mk-btn ac-conn__test"
                :disabled="testing || !form.apiUrl.trim() || keyHintNeeded"
                :title="keyHintNeeded ? '更换服务地址后要先填新的 API Key 才能测试' : '只探活一次：使用当前填写的地址与密钥，不保存、不写库'"
                @click="testConn"
              >{{ testing ? '测试中…' : '测试当前配置' }}</button>
              <button type="button" class="mk-btn" @click="closeConnDialog">取消</button>
              <button
                type="button"
                class="mk-btn mk-btn--primary"
                :disabled="saving || fetching || !form.apiUrl.trim() || (!connDirty && !needsSetup)"
                :title="connDirty || needsSetup ? '保存连接配置（同时保存重试策略）' : '没有未保存的改动'"
                @click="saveConn"
              >{{ saving || fetching ? '保存中…' : (needsSetup ? '保存并获取模型' : '保存连接配置') }}</button>
            </div>
          </div>
        </div>
      </Teleport>

      <!-- YAML 快速配置（2026-12-13 升级）：纯文本编辑 + 实时校验 + 一键应用。
           回显与复制一律不含明文密钥；粘贴时支持可选写入 apiKey，留空则沿用已保存密钥。 -->
      <AdminDetailDrawer
        v-if="configTextOpen"
        ref="configTextDrawerRef"
        class="ac-text-dlg"
        title="YAML 快速配置"
        aria-label="YAML 快速配置"
        close-label="关闭 YAML 配置"
        width-size="wide"
        scrim
        @close="closeConfigText"
      >
        <template #eyebrow>
          <span class="ac-drawer-eyebrow">纯文本配置</span>
        </template>
        <template #subtitle>
          <span class="ac-yaml-sub">编辑或粘贴整套模型与连接配置，校验通过后一键生效</span>
        </template>

        <div class="ac-yaml-wrap">
          <div class="ac-yaml-bar">
            <span
              class="ac-yaml-status"
              :class="yamlStatusClass"
              role="status"
            >
              <span class="ac-yaml-status__dot" aria-hidden="true"></span>
              <span>{{ yamlStatusText }}</span>
            </span>
            <span class="ac-yaml-bar__hint">回显与复制不含密钥</span>
          </div>

          <div v-if="configTextError" class="mk-alert" role="alert">
            <span class="mk-alert__msg">{{ configTextError }}</span>
          </div>

          <div v-if="configTextLoading" class="ac-yaml-preview ac-yaml-preview--loading">读取当前配置…</div>
          <textarea
            v-else
            v-model="configTextDraft"
            class="ac-text-area mono"
            aria-label="YAML 配置编辑器"
            spellcheck="false"
            autocomplete="off"
            autocapitalize="off"
            :disabled="configTextSaving"
            @keydown.tab.prevent="onYamlTab"
          ></textarea>
        </div>

        <template #footer>
          <button
            type="button"
            class="mk-link ac-yaml-reset"
            :disabled="!configTextDirty || configTextLoading || configTextSaving"
            @click="resetConfigText"
          >还原</button>
          <button
            type="button"
            class="mk-btn mk-btn--sm"
            :disabled="configTextLoading || !configTextDraft.trim()"
            @click="copyConfigText"
          >复制 YAML</button>
          <button
            type="button"
            class="mk-btn mk-btn--sm mk-btn--primary"
            :disabled="!canApplyConfigText"
            @click="applyConfigText"
          >{{ configTextSaving ? '应用中…' : '应用配置' }}</button>
        </template>
      </AdminDetailDrawer>

      <!-- 02 选择教学对话模型：给 AI 老师选定主用默认模型与备选池 -->
      <section class="ac-stage" aria-label="第二步：选择教学对话模型">
        <div class="ac-stage__head">
          <span class="ac-stage__num mono">02</span>
          <h3 class="ac-stage__title">选择教学对话模型</h3>
          <span class="ac-stage__tag ac-stage__tag--req">必配</span>
          <span class="ac-stage__desc">添加可用对话模型并指定默认主用模型，用于目标澄清、路径规划与课堂教学</span>
        </div>

        <ModelProvidersPanel
          id="ac-llm-library"
          ref="providersRef"
          :upstream="models"
          :upstream-types="fetchedModelTypes"
          :default-model="defaultModel"
          :pull-loading="fetching"
          :pull-error="fetchError"
          :pull-stale="pullStale"
          :suppress-error="panelFailure"
          @open-skills="openSkillsForModel"
          @error-change="providersFailed = $event"
          @registered="onProvidersRegistered"
          @default-candidates="onDefaultCandidates"
          @models-change="onLlmModelsChange"
          @test-change="onLlmTestChange"
          @fetch-upstream="onFetchClick"
          @set-default="onSetDefault"
          @remove-model="onModelRemoved"
          @changed="persistCatalogSilently"
        >
          <template #head-status>
            <span
              class="mk-badge"
              :class="configUnknown ? 'mk-badge--warn' : connReady ? 'mk-badge--ok' : 'mk-badge--warn'"
              :title="connMissingText"
            >{{ configUnknown ? '读取失败' : connReady ? '已就绪' : '待配置' }}</span>
            <span
              v-if="defaultModel"
              class="ac-llm-default"
              :title="`默认主用模型：${defaultModelLabel || defaultModel}（所有未单独指定模型的教学环节都默认使用它）`"
            >
              <span class="ac-llm-default__k">默认主用</span>
              <span class="mono ac-llm-default__v">{{ defaultModel }}</span>
            </span>
            <span
              v-if="defaultModel && defaultLlmTest"
              class="mk-rowres ac-llm-probe"
              :class="{ 'mk-rowres--bad': !defaultLlmTest.ok }"
              :title="defaultLlmTest.text"
            ><span class="mk-rowres__verdict">{{ defaultLlmTest.ok ? '调用通过' : '调用失败' }}</span><span
              v-if="defaultLlmTest.ok && defaultLlmTest.latency"
              class="mk-rowres__meta"
            >· {{ defaultLlmTest.latency }}</span><span
              v-else-if="!defaultLlmTest.ok && defaultLlmTest.reason"
              class="mk-rowres__meta"
            >· {{ defaultLlmTest.reason }}</span></span>
          </template>
          <template #head-actions>
            <button
              v-if="defaultModel && connReady"
              type="button"
              class="mk-link"
              :disabled="selfChecking || testingDefaultLlm"
              title="用当前默认模型实际试跑一句回复，确认能正常对话"
              @click="testDefaultLlm"
            >{{ testingDefaultLlm ? '试跑中…' : '试跑默认' }}</button>
          </template>
          <template #models-meta>
            <p v-if="fetchError && !models.length" class="ac-models-meta ac-models__line">
              <span :title="`错误原文：${fetchError}`">获取失败，请检查接口地址与密钥</span>
            </p>
          </template>
        </ModelProvidersPanel>
      </section>

      <!-- 03 配置知识检索与辅助模型：记忆检索、资料精排与节奏决策 -->
      <section class="ac-stage" aria-label="第三步：配置知识检索与辅助模型">
        <div class="ac-stage__head">
          <span class="ac-stage__num mono">03</span>
          <h3 class="ac-stage__title">配置知识检索与辅助模型</h3>
          <span class="ac-stage__tag">2 项必配 · 1 项可选</span>
          <span class="ac-stage__desc">支撑知识点记忆检索、资料精准排序与课堂节奏判断；默认可直接复用第 1 步接口</span>
        </div>

        <InfraModelsPanel
          ref="infraRef"
          :suppress-error="panelFailure"
          @error-change="infraFailed = $event"
          @summary-change="onInfraSummary"
        />
      </section>

      <!-- 04 开启联网查资料：让 AI 实时搜索与读取外部网页 -->
      <section class="ac-stage" aria-label="第四步：开启联网查资料">
        <div class="ac-stage__head">
          <span class="ac-stage__num mono">04</span>
          <h3 class="ac-stage__title">开启联网查资料</h3>
          <span class="ac-stage__tag">可选</span>
          <span class="ac-stage__desc">开启后，AI 可在澄清目标和备课时实时上网搜索、读取最新网页资料</span>
        </div>

        <ExternalSearchPanel ref="searchRef" />
      </section>

    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
/* Eye 与 EyeOff 成对使用（密钥显隐两态）：此前只导入了 EyeOff，
   点「显示密钥」后切到 <Eye> 是空白图标（f66cd78d 漏了孪生图标，2026-09-29 补） */
import { Eye, EyeOff } from 'lucide-vue-next'
import { dump as dumpYaml, load as loadYaml } from 'js-yaml'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { dataSource, isLive } from './store'
import ModelProvidersPanel from './ModelProvidersPanel.vue'
import InfraModelsPanel, { type InfraSlotSummary } from './InfraModelsPanel.vue'
import ExternalSearchPanel from './ExternalSearchPanel.vue'
import {
  liveApiConfig as cfg,
  liveFetchModels,
  liveSaveApiConfig,
  liveSetDefaultModel,
  errMsg,
  liveFailures,
  loadLiveData
} from './live'
import { adminPlatformSettingsApi, adminApiConfigApi, adminModelProvidersApi, adminInfraModelsApi } from '@/api/adminApi'
import { askConfirm } from './useConfirm'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import AdminDetailDrawer from '@/components/admin/AdminDetailDrawer.vue'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import { copyText } from './clipboard'
import { toast } from '@/utils/toast'

/* ---------- 宿主：单页（2026-10-26 用户「我不知为啥还要有默认设置。不就是配置的模型吗，
   这个页面我觉得可以和前面的合并了」）----------
   一级页签「接入 / 调用」撤除，本页自上而下两段：供应商面板 / 调用策略。
   平台那条供应商的详情里再分二级页签：模型 / 连接 / 基础设施 / 生成参数。
   已迁出：虚拟学习者容量 → /admin/virtual-learners；联网搜索并入本页「外部检索」（2026-12-06 插件页签下线）。
   2026-11-01 起本页是「系统设置」宿主里的第一个页签（模型与接入），
   旧键（含 ?tab=model / virtual / security / access 等）的改投**全部在路由层**
   （router/index.ts 的 /admin/api-config 别名），本组件不再自己读写 ?tab=：
   组件里那份归一化 watch 会删掉宿主当前合法的页签（它把 access 当旧键清掉、
   把 security / virtual 整页弹走），合并后必须让位给路由。 */

defineOptions({ name: 'ApiConfigPage' })

/* 嵌入「系统设置」时不渲染自己的页头（页头与「刷新注册表」归宿主） */
const props = withDefaults(defineProps<{ embedded?: boolean; active?: boolean }>(), { embedded: false, active: true })
void props

const router = useRouter()
/** 路由使用下钻：模型页只带模型 id，筛选与清除由 Skill 目录自己的 URL 状态接管 */
function openSkillsForModel(modelId: string): void {
  void router.push({ path: '/admin/skills', query: { model: modelId } })
}

/** 供应商面板（BYOK）：页头「刷新注册表」与写后重取都走它的 refresh */
const providersRef = ref<{
  refresh?: (force?: boolean) => void
  openHostPull?: () => void
  openAdd?: () => void
  testModelById?: (modelId: string) => Promise<{ ok: boolean; latency: string; reason?: string }>
} | null>(null)
/** 向量 / 重排面板：页面级重试时一并重拉 */
const infraRef = ref<{
  load?: () => void
  openDrawer?: (kind: 'embedding' | 'rerank' | 'decision', tab?: 'models' | 'connection') => void
  testAllActive?: () => Promise<Record<'embedding' | 'rerank' | 'decision', { ok: boolean; skipped?: boolean; detail?: string }>>
} | null>(null)
/** 外部检索（联网搜索）：页面级重试与顶栏刷新一并重拉 */
const searchRef = ref<{ refresh?: () => void | Promise<void> } | null>(null)

const llmModels = ref<Array<{ id: string; label?: string }>>([])
const llmTestResults = ref<Record<string, { ok: boolean; latency: string; reason?: string; text: string }>>({})
const infraSummaries = ref<InfraSlotSummary[]>([])
const selfChecking = ref(false)
const testingDefaultLlm = ref(false)

function onLlmModelsChange(list: Array<{ id: string; label?: string }>): void {
  llmModels.value = list
}
function onLlmTestChange(res: { modelId: string; ok: boolean; latency: string; reason?: string; text: string }): void {
  llmTestResults.value = {
    ...llmTestResults.value,
    [res.modelId]: { ok: res.ok, latency: res.latency, reason: res.reason, text: res.text },
  }
}
function onInfraSummary(list: InfraSlotSummary[]): void {
  infraSummaries.value = list
}
const defaultLlmTest = computed(() => (defaultModel.value ? llmTestResults.value[defaultModel.value] ?? null : null))
async function testDefaultLlm(): Promise<void> {
  if (!defaultModel.value || testingDefaultLlm.value || !providersRef.value?.testModelById) return
  testingDefaultLlm.value = true
  try {
    await providersRef.value.testModelById(defaultModel.value)
  } finally {
    testingDefaultLlm.value = false
  }
}

/* ---------- 平台默认模型（P0 2026-11-04） ----------
   为什么这里要有：默认模型只认 DB `platform_api_configs.defaultModel`，文件里的 `defaults`
   只是展示（MODEL_GATEWAY_DESIGN.md §0 补记）。2026-10-28 把「平台默认与别名」整块撤出后，
   纯 UI 部署（不写 env AI_MODEL）走完「填地址 → 拉清单 → 挂模型」也没有落点，
   运行时 `router.resolveModel` 直接抛 `AI model is not configured`——流程缺的正是这一步。 */
const defaultModel = computed(() => cfg.value?.defaultModel ?? '')
/** 已挂载的模型 id（面板回传）：默认只能在这些里选，删模型时也用它挑替补 */
const mountedModelIds = ref<string[]>([])
/** 下拉里被截断时的完整读法：「id · 别名」——卡面宽度只够显示 id。 */
const defaultModelLabel = computed(() => {
  const m = llmModels.value.find((x) => x.id === defaultModel.value)
  if (!m) return defaultModel.value
  return m.label && m.label !== m.id ? `${m.id} · ${m.label}` : m.id
})

/**
 * 首个挂载模型自动成为平台默认（只在默认为空时兜底一次）。
 * 已有默认绝不改写——默认是「没单独配的 Skill 走哪个」的落点，静默换掉它等于换掉一批技能的行为。
 * 失败不抛给用户：这是兜底便利，不是用户动作；他仍可在模型行的 ⋯ 里手动设。
 * 2026-11-11 路径 A：本页只有平台通道，候选就是它挂载的对话模型。
 */
const defaultSeeded = ref(false)
async function seedDefaultModel(): Promise<void> {
  if (defaultSeeded.value || saving.value) return
  // 连接设置还有未保存改动时先不种：写默认会重拉配置回显，把未保存的连接改动冲掉
  if (dirty.value.has('conn')) return
  if (!cfg.value || defaultModel.value || !mountedModelIds.value.length) return
  defaultSeeded.value = true
  try {
    const first = mountedModelIds.value[0]
    await liveSetDefaultModel({ defaultModel: first })
    toast.success(`已把「${first}」设为平台默认模型`)
  } catch {
    defaultSeeded.value = false
  }
}

/** 显式设默认：连接设置还有未保存改动时先挡下——写默认会重新拉配置回显，
    未保存的连接改动会被「丢弃未保存的配置修改?」拦一次，把一次点击变成一次意外提问。 */
async function onSetDefault(modelId: string): Promise<void> {
  if (saving.value) return
  if (dirty.value.has('conn')) {
    toast.error('连接设置还有未保存的改动，先保存再设默认模型')
    return
  }
  try {
    await liveSetDefaultModel({ defaultModel: modelId })
    toast.success(`平台默认已设为 ${modelId}`)
  } catch (e) {
    toast.error(`设置默认模型失败：${errMsg(e)}`)
  }
}

/** 删掉默认模型后改指下一个可用模型：默认不能指向已不存在的 id，否则调用同样失败 */
async function onModelRemoved(modelId: string): Promise<void> {
  if (modelId !== defaultModel.value) return
  const next = mountedModelIds.value.find((id) => id !== modelId) ?? ''
  try {
    await liveSetDefaultModel({ defaultModel: next })
    toast.success(next ? `原默认模型已删除，平台默认改为 ${next}` : '原默认模型已删除，请另设平台默认模型')
  } catch (e) {
    toast.error(`更新默认模型失败：${errMsg(e)}`)
  }
}

function onProvidersRegistered(): void {
  /* 注册表就绪曾经用来解锁「保存并获取模型」按钮（首屏地址未回填时点不动）。
     合并弹窗后这颗按钮在弹窗里、拉取地址取自连接段，不再需要这个就绪位；
     保留处理器只为槽位契约不变（面板变更时仍会回传）。 */
}

/** 默认候选（平台通道挂载的对话模型）：空默认时顺手种一个 */
function onDefaultCandidates(ids: string[]): void {
  mountedModelIds.value = ids
  void seedDefaultModel()
}

/* 2026-11-05 用户「连接设置和添加模型合并到一起吧，只保留添加模型」：
   连接不再有自己的入口与弹层，它成了「添加模型」弹窗的第一段。
   因此这里不再有「先开连接设置填地址」的分支——地址空着也直接发拉取，
   拉取前的校验在 fetchModels 里（地址为空 / 换了地址没重填密钥，都先给一句人话）。 */
function onFetchClick(source: 'open' | 'refetch' = 'refetch') {
  void fetchModels(source)
}


/** 连接段有未保存改动：用户主动拉清单会连连接一起落盘，但只改重试 / RPM 时得有个显式保存出口 */
const connDirty = computed(() => dirty.value.has('conn') || dirty.value.has('reliability'))

/**
 * 保存连接（2026-11-07 提回页顶后改名：它不再属于那张弹窗）。
 * 「换了地址却没重填密钥」在这里也要拦：否则旧密钥会被存到新地址上，
 * 之后每次调用都撞一个不属于它的端点。
 *
 * 首次配置（没地址 / 没密钥）走另一条：保存并**立刻拉一份清单**，把用户直接送到勾选弹窗——
 * 这就是「填地址 + Key → 保存并获取模型」那一步，不该让人存完再自己去找入口。
 */
async function saveConn(): Promise<void> {
  if (!form.apiUrl.trim()) {
    toast.error('服务地址不能为空')
    return
  }
  if (keyHintNeeded.value) {
    toast.error('请先重填 API Key 再保存')
    return
  }
  if (needsSetup.value) {
    /* 首次配置：保存并立刻拉清单 → 关掉本弹窗，把位置让给「添加模型」勾选弹窗
       （fetchModels 成功后会 openHostPull，两个 .mk-modal 叠在一起会挡住勾选面板）；
       拉失败时把弹窗还给用户，好让他就地改地址 / 重填密钥。 */
    connOpen.value = false
    await fetchModels('refetch')
    if (props.active && connectionStatus.value === 'failed') connOpen.value = true
    return
  }
  const ok = await saveGroups(['conn', 'reliability'])
  if (ok) connOpen.value = false
}

/**
 * 模型注册表发生增删改后，把这次拉到的上游清单静默补进连接配置（2026-11-29）。
 *
 * 清单只服务「这台机器上次看到上游有什么」，不是运行时路由真源；它不该成为一个
 * 要用户单独点「保存清单」的提交状态。引入成功即视为这次连接的清单也确认了：
 * 只有「清单来自当前表单地址」且「与库里的 availableModels 不同」时才提交，
 * 换地址后未重拉 / 清单未变化都不写。
 *
 * 失败不阻断引入（模型已经写进注册表）：saveGroups 会弹出错误，用户可稍后重新获取。
 */
async function persistCatalogSilently(): Promise<void> {
  if (saving.value || !models.value.length) return
  if (fetchedModelsEndpoint.value !== form.apiUrl.trim()) return
  const saved = cfg.value?.availableModels ?? []
  const unchanged = models.value.length === saved.length && models.value.every((m, i) => m === saved[i])
  if (unchanged) return
  markDirty('conn')
  await saveGroups(['conn'], { silent: true })
}

/** 清单是不是过期：拉来的那批属于另一个地址（换了地址但还没重拉），先用旧的选模型会挂错端点 */
const pullStale = computed(
  () => models.value.length > 0 && fetchedModelsEndpoint.value !== form.apiUrl.trim()
)

/** 宿主（系统设置）的页头「刷新注册表」/「YAML 配置」经此转发，不必去摸供应商面板的子 ref */
defineExpose({ refresh: () => retryAll(), openConfigText, runFullSelfCheck })

/** 注册表读数（只读总览回传）：上游清单与「已添加」的对照只用 models 这一段。
    与生成参数页签的别名映射是同一份接口，不重复请求。
    2026-11-01：原先这里还有一条 ?tab= 归一化 watch（LEGACY_TAB_KEYS / MOVED_TABS），
    已随「系统设置」合并整体迁到路由层——宿主自己拥有 ?tab=，组件再删改就会冲掉宿主页签。 */
/* ---------- 表单状态（live 一套交互） ---------- */
/**
 * 接入域（live 层 getConfig）读取失败：表单全空 + 卡内 alert 显式说明「下方为空不代表未配置」。
 * 原实现失败时 keySet/models 全为初始值，读数伪装成确定态「未配置 / 未拉取」——把「读不到」
 * 说成「没配置」，是审计不可接受的假信号。（2026-10-14 页首 KPI 带撤除后，失败态只剩卡内
 * alert 一个出口，该 alert 因此不可省。）失败态由 liveFailures.apiConfig 驱动（live.ts 已导出；
 * 读取成功后自动清除，无需本地维护）。
 */
const apiConfigFailed = computed(() => !!liveFailures.value.apiConfig)
/** 子面板读取失败：由各自 error-change 上报，宿主统一出一处页面级错误态 */
const providersFailed = ref(false)
const infraFailed = ref(false)
const panelFailure = computed(() => apiConfigFailed.value || providersFailed.value || infraFailed.value)
/** 横幅按失败源分主语：只坏向量 / 重排时不能再说「列表为空」或泛指整页 */
const panelFailureText = computed(() => {
  const parts: string[] = []
  if (apiConfigFailed.value) parts.push('连接配置')
  if (providersFailed.value) parts.push('对话模型')
  if (infraFailed.value) parts.push('向量 / 重排')
  return parts.length ? `${parts.join('、')}读取失败` : '模型与接入读取失败'
})
/** 页面级重试：三条同域请求一起重拉，避免只恢复其中一块、错误态互相打架 */
function retryAll() {
  void loadLiveData()
  providersRef.value?.refresh?.(true)
  infraRef.value?.load?.()
  void searchRef.value?.refresh?.()
}
/* 2026-10-28 用户「这一块彻底不要了」：平台默认与别名（思考模式 / 思考强度 / 输出格式 /
   别名映射）整块撤出。模型级生成参数仍在模型编辑里，平台不再提供一份兜底默认。 */

const form = reactive({
  apiUrl: '',
  apiKey: '',
})
const fetchedModels = ref<string[]>([])
/** 上游模型软分类（id → llm/embedding/reranker/unknown）：与清单同一次拉取返回 */
const fetchedModelTypes = ref<Record<string, string>>({})
const keySet = ref(false)
/** 配置是否成功读到过：失败时 keySet/form 都是空初始值，不能当作「未配置」 */
const configLoaded = ref(false)
const keyVisible = ref(false)
const connectionStatus = ref('unknown')
/** 本次会话内「获取模型」成功的时刻（connBadge「N 前」的时间源优先级高于 DB 落库值） */
const connCheckedAt = ref('')
/** 最近一次「获取模型」的失败原因：展示在模型清单空态，避免错误上下文丢失（刷新即消失） */
const fetchError = ref('')
/** 曾成功拉取过模型列表（含从已保存配置载入）：此后提交才携带 availableModels，避免空数组清空后端列表 */
const modelsFetchedOnce = ref(false)
/** 模型清单的拉取来源端点:与表单地址一致才允许随连接保存 */
const fetchedModelsEndpoint = ref('')
/** 已保存的服务地址：endpoint 被改动且 Key 留空时提示重新输入密钥 */
const savedApiUrl = ref('')

const dirty = ref<Set<string>>(new Set())
/** 正在保存的域（#19）：保存请求在途时，实时配置会因这次保存而回显、触发下方守卫 watch，
 *  而 dirty 要到请求全部返回后才清。守卫据此把在途域排除出「未保存」，避免「保存成功却被
 *  问要不要丢弃未保存修改」的假信号（更坏情况是点「覆盖」丢改动）。 */
const savingGroups = ref<Set<string>>(new Set())
function markDirty(group: string) {
  dirty.value = new Set([...dirty.value, group])
  // 连接参数改了，上一次测试读数就不再代表当前配置，直接清掉。
  if (group === 'conn') {
    lastTestMs.value = null
    lastTestFailed.value = false
  }
}

/** 脏位分域标注：保存条列出具体未保存组（连接 / 全站策略） */
const DIRTY_GROUP_LABELS: Record<string, string> = {
  conn: '连接',
  reliability: '全站策略'
}
const dirtyGroups = computed(() => [...dirty.value].map((g) => DIRTY_GROUP_LABELS[g] || g))

/* AI 可靠性（live 加载） */
interface Reliability {
  maxUpstreamAttempts: number
  maxTransportRetries: number
  maxLogicalRetries: number
  defaultRequestTimeoutMs: number
  retryBaseDelayMs: number
  maxRetryAfterMs: number
  jitterEnabled: boolean
  platformRpmLimit: number
}
const reliability = ref<Reliability | null>(null)
const configLoadFailed = ref(false)


/** 可靠性设置硬上限(后端 platform settings GET 返回,前端不再自带一套) */
const reliabilityLimits = ref<Record<string, number> | null>(null)
/** 最近一次加载的设置快照:数字输入被清空时保存前回退到该值(后端要求全整数字段) */
const reliabilityBase = ref<Record<string, number | boolean> | null>(null)
function limMax(field: string, fallback: number): number {
  return Number(reliabilityLimits.value?.[field] ?? fallback)
}
function limMin(field: string, fallback: number): number {
  return Number(reliabilityLimits.value?.[field] ?? fallback)
}

async function loadReliability() {
  try {
    const res = await adminPlatformSettingsApi.getReliabilitySettings()
    const s = res.data?.data?.settings ?? res.data?.data ?? {}
    reliability.value = {
      maxUpstreamAttempts: Number(s.maxUpstreamAttempts ?? 3),
      maxTransportRetries: Number(s.maxTransportRetries ?? 1),
      maxLogicalRetries: Number(s.maxLogicalRetries ?? 1),
      defaultRequestTimeoutMs: Number(s.defaultRequestTimeoutMs ?? 600000),
      retryBaseDelayMs: Number(s.retryBaseDelayMs ?? 2000),
      maxRetryAfterMs: Number(s.maxRetryAfterMs ?? 30000),
      jitterEnabled: s.jitterEnabled !== false,
      platformRpmLimit: Number(s.platformRpmLimit ?? 0)
    }
    // 后端 hardLimits 是校验唯一真源:表单 min/max 与保存前的空值回退都以它为准
    reliabilityLimits.value = (res.data?.data?.hardLimits ?? null) as Record<string, number> | null
    reliabilityBase.value = { ...reliability.value }
    configLoadFailed.value = false
  } catch {
    reliability.value = null
    configLoadFailed.value = true
  }
}

/** 配置域重试：可靠性设置是这张卡唯一的配置源 */
function retryConfigLoad() {
  void loadReliability()
}

/** 连接配置弹窗开合（2026-11-09：原先是页面内展开的内联表单；没配地址时自动打开，
    首次部署就是要填它）。
    2026-12-05 视觉复核：这条 `ref` 原本声明在 applyLiveConfig 之后，而下面
    `watch(..., { immediate: true })` 会在 setup 阶段立刻调用 applyLiveConfig，
    此时 const 还没初始化 → 「Cannot access 'connOpen' before initialization」。
    只在「配置为空且通道首次展开」这条分支触发，所以平时看不见，空态才炸。
    声明提前到首次使用之前，从根上消掉这段暂时性死区。 */
const connOpen = ref(false)
const connPanelRef = ref<HTMLElement | null>(null)
const connMaskRef = ref<HTMLElement | null>(null)
useOverlay(connOpen, connPanelRef)

function applyLiveConfig() {
  if (!cfg.value) return
  configLoaded.value = true
  form.apiUrl = cfg.value.apiUrl
  form.apiKey = ''
  fetchedModels.value = [...cfg.value.availableModels]
  fetchedModelsEndpoint.value = cfg.value.apiUrl
  keySet.value = cfg.value.apiKeyConfigured
  connectionStatus.value = cfg.value.connectionStatus
  savedApiUrl.value = cfg.value.apiUrl
  modelsFetchedOnce.value = true
  dirty.value = new Set()
  /* 首次部署（启动脚本没给 AI_API_URL、库里也没有，或由欢迎引导带 ?setup=1 跳转且尚未配置 Key）：直接展开连接表单。
     这条判断必须放在这里而不是 setup 里——配置是异步拉回来的，初始那一拍 form.apiUrl
     恒为空，放在 setup 会让「已配好的通道」也一进来就展开。 */
  const setupRequested = router?.currentRoute?.value?.query?.setup === '1'
  if (props.active && (!cfg.value.apiUrl.trim() || (setupRequested && !cfg.value.apiKeyConfigured))) {
    connOpen.value = true
  }
}

watch(
  () => [dataSource.value, cfg.value] as const,
  async () => {
    // 全局刷新/数据源切换会用新配置覆盖表单:有未保存修改时先确认,拒绝则保留表单仅刷新后台状态
    // #19：把「正在保存」的域排除在未保存之外——保存带来的配置回显会先于 dirty 清除触发本 watch，
    // 不过滤就会在保存成功那一刻弹「丢弃未保存的配置修改」，把成功呈现成未保存。
    const pendingGroups = [...dirty.value].filter((g) => !savingGroups.value.has(g))
    if (pendingGroups.length > 0) {
      const ok = await askConfirm({
        title: '丢弃未保存的配置修改',
        message: `配置数据已刷新,继续将覆盖以下未保存的修改:${pendingGroups.map((g) => DIRTY_GROUP_LABELS[g] || g).join(' / ')}。`,
        confirmText: '覆盖'
      })
      if (ok) applyLiveConfig()
    } else {
      applyLiveConfig()
    }
    if (!reliability.value) void loadReliability()
  },
  { immediate: true, deep: true }
)

watch(
  () => [props.active, router?.currentRoute?.value?.query?.setup, cfg.value?.apiKeyConfigured] as const,
  ([active, setup, configured]) => {
    if (active && setup === '1' && configLoaded.value && !configured) {
      connOpen.value = true
    }
  }
)

// 路由离开守卫:与其他管理页(Skill 详情页等)同款,未保存修改不静默丢失
onBeforeRouteLeave(async () => {
  if (dirty.value.size === 0) return true
  const ok = await askConfirm({
    title: '有未保存的配置修改',
    message: `尚未保存的配置组:${dirtyGroups.value.join(' / ')}。离开将丢弃这些修改。`,
    confirmText: '丢弃并离开'
  })
  return ok === true
})

function onBeforeUnloadHandler(e: BeforeUnloadEvent) {
  if (dirty.value.size > 0) {
    e.preventDefault()
    e.returnValue = ''
  }
}
window.addEventListener('beforeunload', onBeforeUnloadHandler)
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnloadHandler)
})

const models = computed(() => fetchedModels.value)

/* 2026-10-21 用户走查：平台模型按 Skill 配置，默认路由三行退役（含解析读数与「未登记」警示）。
   2026-10-28 用户「这一块彻底不要了」：平台默认 / 思考 / 结构化输出整块也撤出，
   生成参数只保留在单个模型的编辑里。 */
/* modelListTitle / routeTitle 两个说明 computed 随页首 KPI 带一并删除（2026-10-14）：
   它们只喂过那三块 MkKpi 的 title。对应的诚实性提示改由卡内承接——模型清单卡的上游
   拉取失败行、路由行的逐条 title；清单落盘状态不再单独上屏（2026-11-29）。 */
/* 2026-10-04 状态条退役：页头红/黄/绿基调 statusTone 随状态条整块删除（读取失败信号由
   接入卡内 mk-alert + KPI 卡「—」读数承载，不再有整页基调色） */
/* 连接读数只留异常（2026-11-07）：原来这一带有整枚「上次获取模型：N 前成功」徽标，
   但它的位置是弹窗标题下——连接回页顶、弹窗只挑模型之后，这枚徽标没有落点了。
   成功是一次动作的正常结果（点「重新获取」当场有 toast），不值得常驻；
   失败必须留下来：它是「拉不到清单」的唯一线索。 */

/** 已配置密钥但改了服务地址且 Key 留空：密钥不会随地址迁移，需提示重新输入 */
const keyHintNeeded = computed(
  () => keySet.value && !!form.apiUrl && form.apiUrl !== savedApiUrl.value && !form.apiKey.trim()
)

/* ---------- 操作 ---------- */
const fetching = ref(false)
const saving = ref(false)
const testing = ref(false)
/** 最近一次通道测试的读数（只活在本次页面会话，不写库） */
const lastTestMs = ref<number | null>(null)
const lastTestFailed = ref(false)

/* 通道级「测试连通性」的判例（2026-11-03 撤过、2026-11-07 以新语义回来）：
   当时撤的是「一枚绿勾」——它盖不住「同地址上 A 能调、B 没权限」，还会与逐模型的
   「测试」读成两套口径。现在这枚按钮不做结论展示，只回答用户此刻最关心的一句：
   「地址 + 密钥到底能不能连上」。成功与否以 toast 说出返回了几个模型，不进徽章、
   不写库（写了就会冒充「上次获取模型」）。逐模型能不能调，仍然只看行内「测试」。 */

/** 首次配置：还没填地址、或密钥还没配 → 主动作是「保存并获取模型」而不是「保存连接配置」 */
const needsSetup = computed(() => !form.apiUrl.trim() || !keySet.value)
/** 配置读取失败且从未成功读到过：卡头/摘要不能把空初始值说成「待配置 / 未配置」 */
const configUnknown = computed(() => apiConfigFailed.value && !configLoaded.value)
/** 服务连接是否就绪：地址与密钥缺一不可（卡头徽标与页顶摘要共用同一判据） */
const connReady = computed(() => !configUnknown.value && !!form.apiUrl.trim() && keySet.value)
/** 「待配置」的具体缺口：徽标悬停要能回答还差什么，而不是只给一个状态词 */
const connMissingText = computed(() => {
  const missing: string[] = []
  if (!form.apiUrl.trim()) missing.push('服务地址')
  if (!keySet.value) missing.push('API Key')
  return missing.length ? `还缺：${missing.join('、')}` : '服务地址与 API Key 均已配置'
})
/** 连接配置弹窗开合（声明已上移到 applyLiveConfig 之前，见那里的注释）。 */
/** 通道状态：优先展示最近一次测试结果，其次才是配置是否齐全。 */
const connectionState = computed<'ready' | 'missing' | 'failed' | 'unknown'>(() => {
  if (configUnknown.value) return 'unknown'
  if (lastTestFailed.value) return 'failed'
  return connReady.value ? 'ready' : 'missing'
})
const connectionStateLabel = computed(() => {
  if (connectionState.value === 'unknown') return '读取失败'
  if (connectionState.value === 'failed') return '连接失败'
  if (connectionState.value === 'missing') {
    return form.apiUrl.trim() ? '缺密钥' : '待配置'
  }
  return '已连接'
})
const reliabilitySummary = computed(() => {
  if (!reliability.value) return ''
  const parts = [`失败重试 ${reliability.value.maxUpstreamAttempts} 次`]
  if (reliability.value.platformRpmLimit > 0) parts.push(`限速 ${reliability.value.platformRpmLimit} 次/分`)
  return parts.join(' · ')
})

const independentHostPills = computed(() => {
  const primaryHost = summaryHost.value
  const map = new Map<string, {
    host: string
    firstKind: 'embedding' | 'rerank' | 'decision'
    labels: string[]
    tone: 'ok' | 'warn' | 'muted'
  }>()
  for (const s of infraSummaries.value) {
    if (s.connectionMode !== 'own') continue
    if (!s.host || s.host === '未配置地址' || s.host === primaryHost) continue
    const existing = map.get(s.host)
    if (existing) {
      existing.labels.push(s.label.replace('模型', ''))
      if (s.statusTone === 'warn') existing.tone = 'warn'
    } else {
      map.set(s.host, {
        host: s.host,
        firstKind: s.kind,
        labels: [s.label.replace('模型', '')],
        tone: s.statusTone,
      })
    }
  }
  return [...map.values()]
})

async function runFullSelfCheck(): Promise<void> {
  if (selfChecking.value) return
  selfChecking.value = true
  try {
    const llmTask = defaultModel.value && connReady.value && providersRef.value?.testModelById
      ? providersRef.value.testModelById(defaultModel.value)
      : Promise.resolve(null)
    const infraTask = infraRef.value?.testAllActive
      ? infraRef.value.testAllActive()
      : Promise.resolve(null)
    const [llmRes, infraRes] = await Promise.all([llmTask, infraTask])
    let passed = 0
    let failed = 0
    /* 记下通过的项名（2026-12-08 外部走查 P1-1）：原本文案只说「通过（N 项）」，
       运维看完不知道到底验了哪几条（本轮实际是 1 个 LLM + 1 个 infra，向量/重排因
       未配置被跳过）。逐项落成短名，空项时退回只报数。 */
    const passedNames: string[] = []
    const failedNames: string[] = []
    if (llmRes) {
      if (llmRes.ok) { passed += 1; passedNames.push('对话模型') }
      else { failed += 1; failedNames.push('对话模型') }
    }
    if (infraRes) {
      const INFRA_LABEL: Record<string, string> = { embedding: '向量模型', rerank: '重排模型', decision: '决策模型' }
      for (const [kind, r] of Object.entries(infraRes)) {
        if (r.skipped) continue
        const name = INFRA_LABEL[kind] || kind
        if (r.ok) { passed += 1; passedNames.push(name) }
        else { failed += 1; failedNames.push(name) }
      }
    }
    const passedText = passed ? `通过 ${passed} 项${passedNames.length ? `（${passedNames.join('、')}）` : ''}` : ''
    const failedText = failed ? `失败 ${failed} 项（${failedNames.join('、')}）` : ''
    if (!passed && !failed) {
      toast.info('暂无可自检的已配置模型')
    } else if (!failed) {
      toast.success(`全链路自检通过：${passedText}`)
    } else {
      toast.error(`全链路自检完成：${[passedText, failedText].filter(Boolean).join('，')}`)
    }
  } catch (error) {
    /* 2026-12-08 外部走查 P1-1：原函数只有 try/finally，没有 catch。两个自检任务任一
       reject（网络断、超时、500）时会变成未处理的 Promise 拒绝——按钮复位、界面毫无变化、
       可以无限重复点击，使用者完全不知道发生了什么。这里统一收口成一条失败提示。 */
    const detail = error instanceof Error ? error.message : String(error || '')
    toast.error(`全链路自检未能完成${detail ? `：${detail}` : '，请稍后重试'}`)
  } finally {
    selfChecking.value = false
  }
}

/** 收起态摘要里的地址：只留主机（完整地址进 title 与弹窗），长 URL 不再拖在卡片头上 */
const summaryHost = computed(() => {
  const raw = form.apiUrl.trim()
  if (!raw) return '未配置服务地址'
  try {
    return new URL(raw).host
  } catch {
    // 还只是半截输入（没有协议头）时原样给，免得摘要空着看不出他在连哪
    return raw.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  }
})

function openConnDialog(): void {
  connOpen.value = true
}

/* 弹窗：Esc 或点击遮罩关闭，未保存改动先问；焦点由 useOverlay 接管。 */
useEscape(() => connOpen.value, closeConnDialog)
useMaskClose(connMaskRef, closeConnDialog)

/** 关窗：有未保存改动先问一句（原内联态是「先保存再收起」——改动不能藏进一次关闭里） */
function closeConnDialog(): void {
  if (!connOpen.value) return
  if (!connDirty.value) {
    connOpen.value = false
    return
  }
  void (async () => {
    const ok = await askConfirm({
      title: '关闭并放弃连接改动',
      message: '关闭后未保存的服务地址 / 密钥 / 重试策略改动会丢弃。',
      confirmText: '放弃改动'
    })
    if (!ok) return
    // 回滚草稿：配置回显（applyLiveConfig）会一并清 dirty；可靠性设置单独重取
    applyLiveConfig()
    void loadReliability()
    connOpen.value = false
  })()
}

/* ---------- YAML 快速配置（可编辑 + 实时校验 + 一键应用，2026-12-13） ----------
   打开时把当前生效配置（主通道地址/重试策略、默认模型、对话模型、向量/重排/决策模型）
   序列化成精简干净的 YAML；回显与复制均不含密钥，粘贴时支持可选写入 apiKey 留空沿用原密钥。 */
const CONFIG_TEXT_EMPTY = ''

interface YamlModel extends Record<string, unknown> {
  id: string
}
interface YamlInfra {
  mode: 'inherit' | 'own'
  endpoint?: string
  model: string
  models: string[]
  labels?: Record<string, string>
  timeoutMs?: number
  batchSize?: number | null
  dimensions?: number | null
}
interface ProviderModelView extends Record<string, unknown> {
  id: string
  label?: string
  tier?: string
  supportsThinking?: boolean
  vision?: boolean
  reasoningEfforts?: string[]
  description?: string | null
}
interface ProviderView extends Record<string, unknown> {
  id: string
  models?: ProviderModelView[]
}
interface InfraEntryView extends Record<string, unknown> {
  provider?: string
  connectionMode?: 'inherit' | 'own'
  endpoint?: string
  model?: string
  models?: string[]
  labels?: Record<string, string>
  timeoutMs?: number
  batchSize?: number | null
  dimensions?: number | null
  authStyle?: string
}
interface YamlSnapshot {
  text: string
  apiUrl: string
  maxUpstreamAttempts: number | null
  retryBaseDelayMs: number | null
  platformRpmLimit: number | null
  defaultModel: string
  defaultEvaluationModel: string
  platformModels: ProviderModelView[]
  infra: { embedding?: InfraEntryView; rerank?: InfraEntryView; decision?: InfraEntryView }
}
interface ParsedYamlDoc {
  connection?: {
    baseUrl?: string
    apiKey?: string
    maxUpstreamAttempts?: number
    retryBaseDelayMs?: number
    platformRpmLimit?: number
  }
  defaultModel?: string
  defaultEvaluationModel?: string
  models?: YamlModel[]
  embedding?: Record<string, unknown>
  rerank?: Record<string, unknown>
  decision?: Record<string, unknown>
}

const configTextOpen = ref(false)
const configTextDraft = ref('')
const configTextOriginal = ref('')
const configTextSnapshot = ref<YamlSnapshot | null>(null)
const configTextError = ref('')
const configTextLoading = ref(false)
const configTextSaving = ref(false)

function responseBody(res: { data?: unknown }): Record<string, unknown> {
  const outer = (res.data ?? {}) as Record<string, unknown>
  const inner = (outer.data ?? outer) as Record<string, unknown>
  return inner ?? {}
}

function parseProviderRows(res: { data?: unknown }): ProviderView[] {
  const body = responseBody(res)
  return Array.isArray(body.providers) ? body.providers as ProviderView[] : []
}
function parseInfraView(res: { data?: unknown }): { embedding?: InfraEntryView; rerank?: InfraEntryView; decision?: InfraEntryView } {
  return responseBody(res) as { embedding?: InfraEntryView; rerank?: InfraEntryView; decision?: InfraEntryView }
}

function yamlModelFromView(m: ProviderModelView): YamlModel {
  const out: YamlModel = {
    id: m.id,
    tier: m.tier ?? 'chat',
    supportsThinking: Boolean(m.supportsThinking),
    vision: Boolean(m.vision),
  }
  if (Array.isArray(m.reasoningEfforts) && m.reasoningEfforts.length) {
    out.reasoningEfforts = [...m.reasoningEfforts]
  }
  if (m.label && m.label !== m.id) out.label = m.label
  for (const key of ['defaultThinkingMode', 'defaultReasoningEffort', 'defaultResponseFormat', 'maxOutputTokens', 'defaultMaxTokens', 'reasoningReserveTokens', 'maxParallelRequests'] as const) {
    const value = m[key]
    if (value !== null && value !== undefined) out[key] = value
  }
  if (m.pricing && typeof m.pricing === 'object') out.pricing = { ...(m.pricing as Record<string, unknown>) }
  return out
}
function yamlInfraFromView(e: InfraEntryView | undefined): YamlInfra {
  const mode = e?.connectionMode === 'own' ? 'own' : 'inherit'
  const out: YamlInfra = {
    mode,
    model: e?.model ?? '',
    models: Array.isArray(e?.models) ? [...e.models] : [],
  }
  if (e?.labels && Object.keys(e.labels).length) out.labels = { ...e.labels }
  if (mode === 'own') out.endpoint = e?.endpoint ?? ''
  if (e?.timeoutMs != null) out.timeoutMs = e.timeoutMs
  if (e?.batchSize != null) out.batchSize = e.batchSize
  if (e?.dimensions != null) out.dimensions = e.dimensions
  return out
}

function yamlDecisionFromView(e: InfraEntryView | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {
    provider: e?.provider ?? 'startlux',
    endpoint: e?.endpoint ?? '',
    model: e?.model ?? '',
  }
  if (e?.authStyle) out.authStyle = e.authStyle
  if (e?.timeoutMs != null) out.timeoutMs = e.timeoutMs
  return out
}

function serializeConfigText(platform: ProviderView | undefined, infra: { embedding?: InfraEntryView; rerank?: InfraEntryView; decision?: InfraEntryView }): string {
  const current = cfg.value
  const rel = reliability.value
  const connDoc: Record<string, unknown> = {
    baseUrl: current?.apiUrl ?? form.apiUrl ?? '',
  }
  if (rel) {
    connDoc.maxUpstreamAttempts = rel.maxUpstreamAttempts
    connDoc.retryBaseDelayMs = rel.retryBaseDelayMs
    connDoc.platformRpmLimit = rel.platformRpmLimit
  }
  const doc: Record<string, unknown> = {
    connection: connDoc,
    defaultModel: current?.defaultModel ?? '',
    ...(current?.defaultEvaluationModel && current.defaultEvaluationModel !== current.defaultModel
      ? { defaultEvaluationModel: current.defaultEvaluationModel }
      : {}),
    models: (platform?.models ?? []).map(yamlModelFromView),
    embedding: yamlInfraFromView(infra.embedding),
    rerank: yamlInfraFromView(infra.rerank),
    decision: yamlDecisionFromView(infra.decision),
  }
  const body = dumpYaml(doc, { lineWidth: 88, noRefs: true })
  return `# 纯文本快速配置：修改后点击「应用配置」即时生效。\n# 回显默认不含密钥；如需更新密钥，可在对应段内补充 apiKey 字段（留空沿用原密钥）。\n${body}`
}

function validateYamlText(text: string): { ok: true; doc: ParsedYamlDoc } | { ok: false; error: string } {
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, error: '配置内容不能为空' }
  let parsed: unknown
  try {
    parsed = loadYaml(trimmed)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, error: `YAML 语法错误：${msg.split('\n')[0]}` }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '根节点必须是 YAML 对象（键值对）' }
  }
  const doc = parsed as ParsedYamlDoc
  if (doc.connection !== undefined && (!doc.connection || typeof doc.connection !== 'object' || Array.isArray(doc.connection))) {
    return { ok: false, error: 'connection 必须是对象' }
  }
  if (doc.models !== undefined) {
    if (!Array.isArray(doc.models) || !doc.models.length) {
      return { ok: false, error: 'models 必须是非空数组' }
    }
    const seen = new Set<string>()
    for (let i = 0; i < doc.models.length; i++) {
      const m = doc.models[i]
      if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.id !== 'string' || !m.id.trim()) {
        return { ok: false, error: `models[${i}] 必须包含非空字符串 id` }
      }
      const id = m.id.trim()
      if (seen.has(id)) return { ok: false, error: `models 中存在重复模型 ID：${id}` }
      seen.add(id)
      const pricing = m.pricing
      if (pricing !== undefined && pricing !== null) {
        if (typeof pricing !== 'object' || Array.isArray(pricing)) {
          return { ok: false, error: `模型 ${id} 的 pricing 必须是对象` }
        }
        for (const k of ['inputPer1M', 'cachedInputPer1M', 'outputPer1M'] as const) {
          const v = (pricing as Record<string, unknown>)[k]
          if (v !== undefined && v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v <= 0)) {
            return { ok: false, error: `模型 ${id} 的 pricing.${k} 必须是正数` }
          }
        }
      }
    }
    if (typeof doc.defaultModel === 'string' && doc.defaultModel.trim() && !seen.has(doc.defaultModel.trim())) {
      return { ok: false, error: `defaultModel「${doc.defaultModel}」不在 models 清单内` }
    }
  }
  for (const k of ['embedding', 'rerank', 'decision'] as const) {
    const sec = doc[k]
    if (sec !== undefined && (!sec || typeof sec !== 'object' || Array.isArray(sec))) {
      return { ok: false, error: `${k} 必须是对象` }
    }
  }
  return { ok: true, doc }
}

const configTextDirty = computed(() => configTextDraft.value !== configTextOriginal.value)
const yamlValidation = computed(() => (configTextLoading.value ? null : validateYamlText(configTextDraft.value)))
const yamlStatusClass = computed(() => {
  if (configTextLoading.value) return 'ac-yaml-status--muted'
  if (yamlValidation.value && !yamlValidation.value.ok) return 'ac-yaml-status--bad'
  return configTextDirty.value ? 'ac-yaml-status--dirty' : 'ac-yaml-status--ok'
})
const yamlStatusText = computed(() => {
  if (configTextLoading.value) return '读取中…'
  if (yamlValidation.value && !yamlValidation.value.ok) return yamlValidation.value.error
  return configTextDirty.value ? '已修改 · 语法校验通过' : '语法校验通过 · 未修改'
})
const canApplyConfigText = computed(
  () => !configTextLoading.value && !configTextSaving.value && configTextDirty.value && Boolean(yamlValidation.value?.ok),
)

function onYamlTab(e: KeyboardEvent): void {
  const el = e.target as HTMLTextAreaElement | null
  if (!el) return
  const start = el.selectionStart
  const end = el.selectionEnd
  configTextDraft.value = `${configTextDraft.value.slice(0, start)}  ${configTextDraft.value.slice(end)}`
  void nextTick(() => {
    el.selectionStart = el.selectionEnd = start + 2
  })
}

function resetConfigText(): void {
  configTextDraft.value = configTextOriginal.value
  configTextError.value = ''
}

function normalizeModelPayload(m: YamlModel, existing?: ProviderModelView): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: String(m.id).trim(),
    label: typeof m.label === 'string' && m.label.trim() ? m.label.trim() : String(m.id).trim(),
    tier: m.tier === 'reasoning' ? 'reasoning' : 'chat',
    supportsThinking: Boolean(m.supportsThinking),
    vision: Boolean(m.vision),
    reasoningEfforts: Array.isArray(m.reasoningEfforts) ? m.reasoningEfforts.map(String) : [],
  }
  for (const key of ['defaultThinkingMode', 'defaultReasoningEffort', 'defaultResponseFormat', 'maxOutputTokens', 'defaultMaxTokens', 'reasoningReserveTokens', 'maxParallelRequests'] as const) {
    if (m[key] !== undefined) payload[key] = m[key]
  }
  if (m.pricing && typeof m.pricing === 'object') payload.pricing = m.pricing
  if (typeof m.description === 'string') payload.description = m.description
  else if (existing?.description) payload.description = existing.description
  return payload
}

function normalizeInfraPatch(kind: 'embedding' | 'rerank' | 'decision', raw: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  if (kind === 'decision') {
    if (typeof raw.provider === 'string') patch.provider = raw.provider
    patch.connectionMode = 'own'
    if (typeof raw.endpoint === 'string') patch.endpoint = raw.endpoint.trim()
    if (typeof raw.model === 'string') {
      const model = raw.model.trim()
      patch.model = model
      patch.models = model ? [model] : []
    }
    if (typeof raw.authStyle === 'string') patch.authStyle = raw.authStyle
    if (typeof raw.timeoutMs === 'number') patch.timeoutMs = raw.timeoutMs
  } else {
    const mode = raw.mode === 'own' ? 'own' : 'inherit'
    patch.connectionMode = mode
    if (mode === 'own' && typeof raw.endpoint === 'string') patch.endpoint = raw.endpoint.trim()
    if (typeof raw.model === 'string') patch.model = raw.model.trim()
    if (Array.isArray(raw.models)) patch.models = raw.models.map((x) => String(x).trim()).filter(Boolean)
    if (raw.labels && typeof raw.labels === 'object' && !Array.isArray(raw.labels)) patch.labels = raw.labels
    if (typeof raw.timeoutMs === 'number') patch.timeoutMs = raw.timeoutMs
    if (raw.batchSize !== undefined) patch.batchSize = raw.batchSize
    if (raw.dimensions !== undefined) patch.dimensions = raw.dimensions
  }
  if (typeof raw.apiKey === 'string' && raw.apiKey.trim()) patch.apiKey = raw.apiKey.trim()
  return patch
}

async function loadConfigTextSnapshot(): Promise<void> {
  const [providersRes, infraRes] = await Promise.all([
    adminModelProvidersApi.get(),
    adminInfraModelsApi.get(),
  ])
  const platform = parseProviderRows(providersRes).find((p) => p.id === 'platform')
  if (!platform) throw new Error('模型注册表缺少平台通道')
  const infra = parseInfraView(infraRes)
  const text = serializeConfigText(platform, infra)
  configTextDraft.value = text
  configTextOriginal.value = text
  configTextSnapshot.value = {
    text,
    apiUrl: cfg.value?.apiUrl ?? form.apiUrl ?? '',
    maxUpstreamAttempts: reliability.value?.maxUpstreamAttempts ?? null,
    retryBaseDelayMs: reliability.value?.retryBaseDelayMs ?? null,
    platformRpmLimit: reliability.value?.platformRpmLimit ?? null,
    defaultModel: cfg.value?.defaultModel ?? '',
    defaultEvaluationModel: cfg.value?.defaultEvaluationModel ?? '',
    platformModels: [...(platform.models ?? [])],
    infra,
  }
}

async function openConfigText(): Promise<void> {
  if (saving.value || configTextLoading.value) return
  if (connDirty.value) {
    toast.error('连接设置还有未保存的改动，先保存再用 YAML 配置')
    return
  }
  configTextOpen.value = true
  configTextError.value = ''
  configTextDraft.value = CONFIG_TEXT_EMPTY
  configTextOriginal.value = CONFIG_TEXT_EMPTY
  configTextLoading.value = true
  try {
    await loadConfigTextSnapshot()
  } catch (e) {
    configTextError.value = `读取当前配置失败：${errMsg(e)}`
  } finally {
    configTextLoading.value = false
  }
}

async function applyConfigText(): Promise<void> {
  if (!canApplyConfigText.value || !configTextSnapshot.value) return
  const check = validateYamlText(configTextDraft.value)
  if (!check.ok) {
    configTextError.value = check.error
    return
  }
  const doc = check.doc
  const snap = configTextSnapshot.value
  configTextSaving.value = true
  configTextError.value = ''
  const applied: string[] = []
  try {
    // 1. 平台对话模型增删改（先写模型库，再设默认模型，避免默认模型指向尚未登记的新 ID）
    if (Array.isArray(doc.models)) {
      const prevById = new Map(snap.platformModels.map((m) => [m.id, m]))
      const nextById = new Map(doc.models.map((m) => [String(m.id).trim(), m]))
      const toAdd: Array<Record<string, unknown>> = []
      const toUpdate: Array<{ id: string; payload: Record<string, unknown> }> = []
      const toRemove: string[] = []
      for (const [id, nextModel] of nextById.entries()) {
        const prev = prevById.get(id)
        if (!prev) {
          toAdd.push(normalizeModelPayload(nextModel))
        } else {
          const prevCanon = JSON.stringify(yamlModelFromView(prev))
          const nextCanon = JSON.stringify(nextModel)
          if (prevCanon !== nextCanon) {
            toUpdate.push({ id, payload: normalizeModelPayload(nextModel, prev) })
          }
        }
      }
      for (const id of prevById.keys()) {
        if (!nextById.has(id)) toRemove.push(id)
      }
      if (toAdd.length) await adminModelProvidersApi.addModels('platform', toAdd)
      for (const item of toUpdate) {
        const rest = { ...item.payload }
        delete rest.id
        await adminModelProvidersApi.updateModel('platform', item.id, rest)
      }
      for (const id of toRemove) {
        await adminModelProvidersApi.removeModel('platform', id)
      }
      const totalModelChanges = toAdd.length + toUpdate.length + toRemove.length
      if (totalModelChanges > 0) applied.push(`对话模型 ${totalModelChanges} 项`)
    }

    // 2. 主通道连接（地址 / 可选密钥）与默认模型
    const conn = doc.connection ?? {}
    const nextUrl = typeof conn.baseUrl === 'string' ? conn.baseUrl.trim() : snap.apiUrl
    const nextKey = typeof conn.apiKey === 'string' ? conn.apiKey.trim() : ''
    const nextDefault = typeof doc.defaultModel === 'string' && doc.defaultModel.trim() ? doc.defaultModel.trim() : snap.defaultModel
    const nextEval = typeof doc.defaultEvaluationModel === 'string' && doc.defaultEvaluationModel.trim()
      ? doc.defaultEvaluationModel.trim()
      : nextDefault
    const connChanged = nextUrl !== snap.apiUrl || Boolean(nextKey)
    const defaultChanged = nextDefault !== snap.defaultModel || nextEval !== snap.defaultEvaluationModel
    if (connChanged) {
      await liveSaveApiConfig({
        apiUrl: nextUrl,
        apiKey: nextKey,
        defaultModel: nextDefault,
        defaultEvaluationModel: nextEval,
      } as Parameters<typeof liveSaveApiConfig>[0])
      applied.push('主通道连接')
    } else if (defaultChanged) {
      await liveSetDefaultModel({ defaultModel: nextDefault })
      applied.push('默认模型')
    }

    // 3. 调用策略（重试 / 间隔 / RPM）
    const rel = reliability.value
    const nextAttempts = typeof conn.maxUpstreamAttempts === 'number' ? conn.maxUpstreamAttempts : snap.maxUpstreamAttempts
    const nextDelay = typeof conn.retryBaseDelayMs === 'number' ? conn.retryBaseDelayMs : snap.retryBaseDelayMs
    const nextRpm = typeof conn.platformRpmLimit === 'number' ? conn.platformRpmLimit : snap.platformRpmLimit
    if (
      rel
      && nextAttempts !== null
      && nextDelay !== null
      && nextRpm !== null
      && (nextAttempts !== snap.maxUpstreamAttempts || nextDelay !== snap.retryBaseDelayMs || nextRpm !== snap.platformRpmLimit)
    ) {
      const nextRel = {
        ...rel,
        maxUpstreamAttempts: nextAttempts,
        retryBaseDelayMs: nextDelay,
        platformRpmLimit: nextRpm,
      }
      await adminPlatformSettingsApi.updateReliabilitySettings(nextRel)
      applied.push('调用策略')
    }

    // 4. 基础设施模型（embedding / rerank / decision）
    const infraPatch: Record<string, unknown> = {}
    for (const kind of ['embedding', 'rerank', 'decision'] as const) {
      const nextSec = doc[kind]
      if (!nextSec) continue
      const prevSec = kind === 'decision' ? yamlDecisionFromView(snap.infra.decision) : yamlInfraFromView(snap.infra[kind])
      if (JSON.stringify(nextSec) !== JSON.stringify(prevSec)) {
        infraPatch[kind] = normalizeInfraPatch(kind, nextSec)
      }
    }
    if (Object.keys(infraPatch).length) {
      await adminInfraModelsApi.update(infraPatch)
      applied.push('向量/重排/决策配置')
    }

    await Promise.all([
      loadLiveData(),
      loadReliability(),
      providersRef.value?.refresh?.(true),
      infraRef.value?.load?.(),
    ])
    await loadConfigTextSnapshot()
    toast.success(applied.length ? `YAML 配置已应用（${applied.join('、')}）` : '配置已是最新，无需更新')
  } catch (e) {
    configTextError.value = `应用失败：${errMsg(e)}`
    toast.error(`YAML 应用失败：${errMsg(e)}`)
  } finally {
    configTextSaving.value = false
  }
}

function closeConfigText(): void {
  if (configTextSaving.value) return
  configTextOpen.value = false
  configTextError.value = ''
}
useEscape(() => configTextOpen.value, closeConfigText)
/* 模态预览的焦点/滚动（2026-12-08）：本抽屉没有独立的遮罩层可挂 useMaskClose，
   但既是模态就该有焦点陷阱与背景锁滚。面板节点由 AdminDetailDrawer 暴露，这里取它。 */
const configTextDrawerRef = ref<{ panelEl?: HTMLElement | null } | null>(null)
const configTextPanelEl = computed<HTMLElement | null>(() => configTextDrawerRef.value?.panelEl ?? null)
useOverlay(configTextOpen, configTextPanelEl)

async function copyConfigText(): Promise<void> {
  if (!configTextDraft.value.trim()) return
  const ok = await copyText(configTextDraft.value)
  if (ok) toast.success('YAML 已复制')
  else toast.error('复制失败，请手动选中文本复制')
}

/** 测试连接：只探活，不落盘、不改「上次获取模型」读数 */
async function testConn(): Promise<void> {
  if (testing.value) return
  if (!form.apiUrl.trim()) {
    toast.error('先填服务地址')
    return
  }
  if (keyHintNeeded.value) {
    toast.error('换服务地址后要先填新的 API Key，再测试')
    return
  }
  testing.value = true
  lastTestMs.value = null
  lastTestFailed.value = false
  const startedAt = performance.now()
  try {
    const { models: list } = await liveFetchModels(form.apiUrl, form.apiKey)
    lastTestMs.value = Math.max(1, Math.round(performance.now() - startedAt))
    toast.success(list.length ? `连接成功，上游返回 ${list.length} 个模型` : '连接成功，上游未返回模型列表')
  } catch (e) {
    lastTestFailed.value = true
    toast.error(`连接失败：${errMsg(e)}`)
  } finally {
    testing.value = false
  }
}

/**
 * 拉一份上游清单。
 *
 * `source === 'open'` 是**打开弹窗时顺带拉的那一次**：它只读——不写连接、不弹成功提示
 * （2026-11-05 用户「为什么每次点开添加模型右上角会这样」，那枚「已保存连接，获取到 36 个模型」
 * 就是每次打开都落盘一次留下的）。只有用户自己点「获取模型 / 重新获取」才把连接一起落盘：
 * 那是「填地址和 key → 获取」这条流程的提交点，选模型顺带改连接不该反过来变成写连接的时机。
 */
async function fetchModels(source: 'open' | 'refetch' = 'refetch'): Promise<void> {
  if (fetching.value) return
  const background = source === 'open'
  /* 合并弹窗后这里是唯一拉取入口，校验必须给话：地址空着点「获取模型」不能毫无反应。
     打开弹窗的那一次不给——首次部署时地址本来就还是空的。 */
  if (!form.apiUrl.trim()) {
    if (!background) toast.error('先填服务地址')
    return
  }
  /* 流程第 1 步要求「填链接和 key」：换地址却没重填密钥时，不能拿旧密钥去试新端点 */
  if (keyHintNeeded.value) {
    if (!background) toast.error('更换服务地址后需重新输入 API Key')
    return
  }
  fetching.value = true
  try {
    const { models: list, types } = await liveFetchModels(form.apiUrl, form.apiKey)
    fetchedModels.value = list
    fetchedModelTypes.value = types
    fetchedModelsEndpoint.value = form.apiUrl.trim()
    modelsFetchedOnce.value = true
    connectionStatus.value = 'connected'
    connCheckedAt.value = new Date().toISOString()
    fetchError.value = ''
    if (!background) {
      /* 获取即保存：用户流程是「填地址和 key → 获取模型」，不该再要求点一次保存。
         保存失败时不再往下走——连接没落盘，配好的模型也用不上。 */
      markDirty('conn')
      const saved = await saveGroups(['conn'], { silent: true })
      if (!saved) return
      toast.success(list.length ? `已保存连接，获取到 ${list.length} 个模型` : '已保存连接，但服务未返回模型列表')
    }
    /* 2026-11-05 合并弹窗：清单换成这次拉到的，勾选面板原地刷新。
       走到这里时弹窗通常已经开着（入口就在弹窗里）；只有宿主从别处触发时才需要开。 */
    await nextTick()
    providersRef.value?.openHostPull?.()
  } catch (e) {
    connectionStatus.value = 'failed'
    connCheckedAt.value = new Date().toISOString()
    fetchError.value = errMsg(e)
    // 弹窗与模型卡已有行内错误，不再叠同次失败的 toast
  } finally {
    fetching.value = false
  }
}

/** 按域保存：只提交传入且处于脏状态的域，不动其他未保存改动。
    UI 在每个分段的标题上挂「保存」，调用方传该段对应的域。 */
async function saveGroups(groups: string[], opts: { silent?: boolean } = {}): Promise<boolean> {
  if (saving.value) return false
  const set = new Set(groups.filter((g) => dirty.value.has(g)))
  if (!set.size) return true
  saving.value = true
  savingGroups.value = set
  try {
    // 分域保存:连接与路由各自独立提交(后端 PUT 为 partial 合并语义),
    // 修复「保存路由顺带落盘改了一半的连接」的范围错位
    if (set.has('conn')) {
      const payload: {
        apiUrl: string
        apiKey: string
        availableModels?: string[]
        connectionStatus?: string
        lastCheckedAt?: string
      } = {
        apiUrl: form.apiUrl,
        apiKey: form.apiKey
      }
      // 仅当模型清单来自「当前服务地址」的拉取时才携带,
      // 防止换地址后把上一个服务商的列表挂到新地址(applyLiveConfig 的回显同理按 savedApiUrl 归属)
      if (fetchedModelsEndpoint.value === form.apiUrl.trim()) payload.availableModels = fetchedModels.value
      // 拉取/测试是连接状态的真实来源；随连接域一起落盘，刷新后徽章时间不再回退到旧值
      if (connCheckedAt.value) {
        payload.connectionStatus = connectionStatus.value
        payload.lastCheckedAt = connCheckedAt.value
      }
      await liveSaveApiConfig(payload as Parameters<typeof liveSaveApiConfig>[0])
    }
    if (set.has('reliability') && reliability.value) {
      // 空值容错:v-model.number 清空后是字符串,后端要求全整数字段(400 且不定位)。
      // 保存前回退到最近一次加载值,并写回输入框,所见即所存
      const intOr = (v: unknown, fb: unknown): number => {
        if (typeof v === 'number' && Number.isInteger(v)) return v
        const f = Number(fb)
        return Number.isInteger(f) ? f : 0
      }
      const base = reliabilityBase.value ?? {}
      /* 2026-10-26 界面只露「最大重试」（= maxUpstreamAttempts，本次调用的总尝试上限）。
         同模型重试数、超时、退避上限、抖动这几项不再上屏，但必须原样回传库里的现值：
         后端 PUT 是 partial 合并，少传一项就等于把它重置成默认值。
         刻意不把「最大重试」联动到同模型重试数：两者是各自独立的预算。
         2026-11-04 用户「去掉降级这个功能，不要」：模型降级整条下线，原先「降级永不触发」
         那条告警一并撤除。 */
      const sanitized = {
        maxUpstreamAttempts: intOr(reliability.value.maxUpstreamAttempts, base.maxUpstreamAttempts),
        maxTransportRetries: intOr(reliability.value.maxTransportRetries, base.maxTransportRetries),
        maxLogicalRetries: intOr(reliability.value.maxLogicalRetries, base.maxLogicalRetries),
        defaultRequestTimeoutMs: intOr(reliability.value.defaultRequestTimeoutMs, base.defaultRequestTimeoutMs),
        retryBaseDelayMs: intOr(reliability.value.retryBaseDelayMs, base.retryBaseDelayMs),
        maxRetryAfterMs: intOr(reliability.value.maxRetryAfterMs, base.maxRetryAfterMs),
        platformRpmLimit: intOr(reliability.value.platformRpmLimit, base.platformRpmLimit),
        jitterEnabled: reliability.value.jitterEnabled !== false
      }
      Object.assign(reliability.value, sanitized)
      await adminPlatformSettingsApi.updateReliabilitySettings(sanitized)
    }
    // 只清除本次已保存的域，保留其他未保存改动（探针为热生效开关，不走统一保存条）
    dirty.value = new Set([...dirty.value].filter((g) => !set.has(g)))
    if (!opts.silent) toast.success('配置已保存并生效')
    return true
  } catch (e) {
    toast.error(`保存失败：${errMsg(e)}`)
    return false
  } finally {
    saving.value = false
    savingGroups.value = new Set()
  }
}

/* 重置接入配置：后端 POST /admin/api-config/reset 只删 platform_api_configs 一行
   （服务地址 / 密钥 / 模型清单 / 平台默认生成参数），不动全站策略与访问策略。高风险不可撤销，走二次确认。 */
const resetting = ref(false)
async function resetConfig() {
  if (resetting.value) return
  const ok = await askConfirm({
    title: '重置平台通道的接入配置',
    message: '将删除平台通道已保存的服务地址、API Key、模型清单与平台默认生成参数。此操作不可撤销。',
    confirmText: '重置'
  })
  if (!ok) return
  resetting.value = true
  try {
    await adminApiConfigApi.resetConfig()
    await loadLiveData(true)
    await loadReliability()
    dirty.value = new Set()
    toast.success('配置已重置为默认值')
  } catch (e) {
    toast.error(`重置失败：${errMsg(e)}`)
  } finally {
    resetting.value = false
  }
}

</script>

<style scoped>
/* ================= 宿主布局（单页：内容内滚，嵌入子页占满剩余高度） ================= */
/* 内容在宿主 flex 列内独立滚动（页头固定；底部保存条 sticky 于滚动容器） */
.ac-tab-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: grid;
  gap: var(--wf-space-3);
  align-content: start;
}
/* 子组件根节点（.mk-page--fill + 父级 scope 属性）：占满剩余高度 */
.ac-host > .mk-page--fill { flex: 1 1 auto; min-height: 0; }

/* 嵌入「系统设置」宿主时：根节点不再是 .mk-page--fill，得自己把剩余高度吃下来，
   否则里面的 .ac-tab-body（flex:1 + overflow-y:auto）没有可解析的父高度，滚动会失效 */
.ac-host--embedded {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
@media (max-width: 900px) {
  .ac-host--embedded { flex: none; min-height: 0; overflow: visible; display: block; }
}

/* 接入页 = 供应商面板一张卡（连接与基础设施在平台详情页签里），按内容高度自上而下，页签体统一内滚。
   2026-10-25 用户「这个组整个页面我觉得做的不好」：此前供应商卡被设成 flex:1 吃掉整屏剩余高度，
   而它只有 2 个供应商 / 3 个模型，卡内下方 600px 全是空白——满高工作台适合长表，
   不适合这张会随注册表变短的清单。改为按内容占高：内容多就长、内容少就短，不留假空白。 */
.ac-conn-body {
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-3);
  overflow-y: auto;
  overflow-x: hidden;
}
/* 置顶告警（接入域读取失败）横跨全部列，不占卡位把卡片挤换行 */
.ac-conn-body > .mk-alert { grid-column: 1 / -1; }

/* 01 → 02 → 03 流程分节：每一步有清晰步骤号、标题与一句职责说明 */
.ac-stage {
  display: grid;
  gap: var(--wf-space-3);
  align-content: start;
  min-width: 0;
}
.ac-stage + .ac-stage { margin-top: 6px; }
.ac-stage__head {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  padding: 0 2px;
}
.ac-stage__num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 20px;
  padding: 0 6px;
  border-radius: var(--mk-radius-sm);
  background: color-mix(in srgb, var(--mk-blue) 12%, transparent);
  color: var(--mk-blue-text);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
}
.ac-stage__title {
  margin: 0;
  font-size: var(--mk-fs-body);
  font-weight: 700;
  color: var(--mk-ink);
}
.ac-stage__tag {
  padding: 1px 7px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xs);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
}
.ac-stage__tag--req {
  border-color: color-mix(in srgb, var(--mk-blue) 28%, var(--mk-line));
  background: color-mix(in srgb, var(--mk-blue) 8%, transparent);
  color: var(--mk-blue-text);
}
.ac-stage__desc {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
/* 对话模型卡头里的当前默认提示胶囊 */
.ac-llm-default {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface-2);
  font-size: var(--mk-fs-micro);
}
.ac-llm-default__k { color: var(--mk-faint); }
.ac-llm-default__v { color: var(--mk-ink); font-weight: 600; }
.ac-llm-probe { margin-left: 2px; }

/* 顶部：紧凑通道与自检栏 */
.ac-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  padding: 10px 16px;
}
.ac-topbar__main {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  min-width: 0;
  flex: 1 1 auto;
}
.ac-topbar__channel {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  min-width: 0;
}
.ac-topbar__dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: var(--mk-faint);
}
.ac-topbar__channel--ready .ac-topbar__dot,
.ac-topbar__dot--ok { background: var(--mk-green); }
.ac-topbar__channel--missing .ac-topbar__dot,
.ac-topbar__dot--warn { background: var(--mk-amber); }
.ac-topbar__channel--failed .ac-topbar__dot,
.ac-topbar__channel--unknown .ac-topbar__dot { background: var(--mk-red); }
.ac-topbar__dot--muted { background: var(--mk-faint); }
.ac-topbar__host {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-ink);
  font-size: var(--mk-fs-micro);
}
.ac-topbar__state {
  flex: none;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
}
.ac-topbar__channel--ready .ac-topbar__state { color: var(--mk-green); }
.ac-topbar__channel--missing .ac-topbar__state { color: var(--mk-amber); }
.ac-topbar__channel--failed .ac-topbar__state,
.ac-topbar__channel--unknown .ac-topbar__state { color: var(--mk-red); }
.ac-topbar__policy {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
}
.ac-topbar__pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface-2);
  color: var(--mk-ink);
  font-size: var(--mk-fs-micro);
  cursor: pointer;
}
.ac-topbar__pill:hover { border-color: var(--mk-blue); }
.ac-topbar__pill:focus-visible { outline: none; box-shadow: var(--mk-focus-ring); }
.ac-topbar__pill-host { color: var(--mk-ink); }
.ac-topbar__pill-cap { color: var(--mk-muted); }
.ac-topbar__acts {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  flex: none;
}

/* 第二层：默认对话模型槽位卡（与 InfraModelsPanel 4 列槽位卡同形） */
.ac-slot-card { display: flex; flex-direction: column; flex: none; height: 100%; }
.ac-slot-card__head { align-items: center; }
.ac-slot-card__id { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; min-width: 0; }
.ac-slot-type {
  padding: 1px 7px;
  border-radius: var(--mk-radius-sm);
  background: color-mix(in srgb, var(--mk-blue) 10%, transparent);
  color: var(--mk-blue-text);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  line-height: 1.5;
}
.ac-slot-card__face {
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-2);
  /* 2026-12-12 对齐走查：左右 14px 与卡头 16px 差 2px——同一张卡里标题在 16、
     地址/下拉/底部链接在 14，四张卡并排时右缘也对不齐卡头的状态徽标；统一到 16。 */
  padding: 10px 16px 12px;
  border-top: 1px solid var(--mk-line);
  flex: 1 1 auto;
}
.ac-slot-card__connline { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; flex-wrap: wrap; }
.ac-slot-card__host {
  flex: 1 1 100px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-ink);
  font-size: var(--mk-fs-micro);
}
.ac-slot-card__mode {
  flex: none;
  padding: 1px 6px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xs);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  font-weight: 400;
}
/* 2026-12-12 走查：标签 / 下拉 / 「池内 N 个」挤在同一行时，下拉只剩 ~110px，
   默认模型 ID 被截成「deepsee…」——这张卡存在的意义就是看当前用哪个模型。
   改成两行：标签与池计数一行，下拉独占下一行整宽。 */
.ac-slot-card__current {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 6px var(--wf-space-2);
  margin: 0 -16px;
  padding: 8px 16px;
  border-top: 1px solid var(--mk-line);
  border-bottom: 1px solid var(--mk-line);
}
.ac-slot-card__current-label { grid-column: 1; color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.ac-slot-card__select {
  display: flex;
  grid-column: 1 / -1;
  min-width: 0;
  max-width: 100%;
}
.ac-slot-card__empty { grid-column: 1 / -1; min-height: 34px; display: flex; align-items: center; color: var(--mk-muted); font-size: var(--mk-fs-body); }
.ac-slot-card__pool { grid-column: 2; grid-row: 1; color: var(--mk-faint); font-size: var(--mk-fs-micro); white-space: nowrap; }
.ac-slot-card__acts { display: flex; align-items: center; justify-content: flex-end; gap: var(--wf-space-3); margin-top: auto; padding-top: 4px; }

/* 2026-11-29 走查：地址与密钥各占一整行——并排时 URL 被截断、两串长值挤在 560px 里。
   三个数字策略仍一行三列（短值，并排可读）。 */
.ac-conn-pair { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-3); }
.ac-conn-policy {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--wf-space-3);
}
/* 三列等宽时两个错位同源于 .mk-field（display:grid 未写 align-content，默认 stretch
   会把自动行拉高填满容器）：
   ① 没有提示行的那一列，多出来的高度全灌进输入框（实测 53px vs 另有提示的 39px）；
   ② 「重试间隔（毫秒）」比另两个标签长，在 163px 栏里折成两行，把输入框顶下 14px。
   所以既要把行钉在顶部，也要让标签不折行——单加 align-items:start 治不了②（2026-11-03 实测）。 */
.ac-conn-policy .mk-field { align-content: start; }
.ac-conn-policy .mk-field__label { white-space: nowrap; }
@media (max-width: 640px) {
  .ac-conn-policy, .ac-conn-pair { grid-template-columns: minmax(0, 1fr); }
}
/* 危险动作贴左端（2026-11-29 修正：原 margin-left:auto 把整组推到右侧，
   重置与取消/保存紧挨着）；右侧留给取消 + 保存。 */
.ac-conn__danger { margin-right: auto; white-space: nowrap; }
.ac-conn-dlg { width: min(580px, 96vw); }
.ac-conn-dlg__head { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; min-width: 0; }
.ac-conn-dlg__body { display: grid; gap: var(--wf-space-3); }

/* 右侧抽屉（2026-12-03）：连接与 YAML 共用 AdminDetailDrawer 的头部/底栏，
   页面只补内容节奏。 */
.ac-drawer-eyebrow {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
}
.ac-drawer-sec { display: grid; gap: var(--wf-space-2); }
.ac-drawer-sec__title {
  margin: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
}
.ac-text-dlg :deep(.admin-drawer__body) {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ac-yaml-sub {
  display: block;
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
}
.ac-yaml-wrap {
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-2);
  flex: 1 1 auto;
  min-height: 0;
}
.ac-yaml-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
}
.ac-yaml-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  min-width: 0;
}
.ac-yaml-status__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--mk-faint);
}
.ac-yaml-status--ok { color: var(--mk-muted); }
.ac-yaml-status--ok .ac-yaml-status__dot { background: var(--mk-green); }
.ac-yaml-status--dirty { color: var(--mk-blue-text); }
.ac-yaml-status--dirty .ac-yaml-status__dot { background: var(--mk-blue); }
.ac-yaml-status--bad { color: var(--mk-red); }
.ac-yaml-status--bad .ac-yaml-status__dot { background: var(--mk-red); }
.ac-yaml-status--muted { color: var(--mk-muted); }
.ac-yaml-bar__hint {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  white-space: nowrap;
}
.ac-text-area {
  flex: 1 1 auto;
  width: 100%;
  min-height: 440px;
  padding: 12px 14px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface-2);
  color: var(--mk-ink);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  tab-size: 2;
  white-space: pre;
  overflow: auto;
  resize: none;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.ac-text-area:focus {
  border-color: var(--mk-blue);
  box-shadow: var(--mk-focus-ring);
}
.ac-yaml-reset { margin-right: auto; }
.ac-yaml-preview {
  margin: 0;
  padding: 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface-2);
  color: var(--mk-ink);
  font-size: var(--mk-fs-micro);
  line-height: 1.55;
  white-space: pre;
  overflow-x: auto;
}
.ac-yaml-preview--loading { color: var(--mk-muted); }

.ac-key-wrap { display: grid; gap: var(--wf-space-1); min-width: 0; }
.ac-key-input-row { display: flex; align-items: center; gap: var(--wf-space-1); }
.ac-key-input-row .mk-field__input { flex: 1; min-width: 0; }
.ac-key-toggle {
  flex-shrink: 0;
  border: 1px solid var(--mk-line);
  background: var(--mk-surface-2);
  border-radius: var(--mk-radius-sm);
  width: 32px;
  height: 32px;
  font-size: var(--mk-fs-body);
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.ac-key-toggle:hover { background: var(--mk-hover-surface); border-color: var(--mk-blue, #2f6ae0); }
.ac-keyhint {
  font-size: var(--mk-fs-micro);
  color: var(--mk-amber);
  font-weight: 600;
  font-style: normal;
  white-space: normal;
}
/* 上游清单关系句（2026-10-16 用户走查重排）：原 30+ 枚模型胶囊（.ac-models/.ac-model）退役——
   与下方登记表并列成两份模型名单，被读成「同一件事说两遍」。现在只说关系，逐个名字在登记表折叠里。 */
.ac-models__line { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.6; }
/* 上游对齐条（2026-10-20 从连接块搬进模型清单块）：嵌在模型标题行里只占一行读数，
   与「模型 N 个」并排（2026-10-24 走查：不再在表头之上单起一行） */
.ac-models-meta {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--wf-space-2);
  margin: 0;
}


/* ========== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大；zoom 档 ≥2800px→1.15、≥3600px→1.3） ========== */
@media (min-width: 2000px) {
  .mk-field__label { font-size: var(--mk-fs-micro); }
}
@media (min-width: 2800px) {
  /* zoom 1.15 档：字号继续放大 */
  .mk-field__label { font-size: var(--mk-fs-micro); }
}
@media (min-width: 3600px) {
  /* 4K（zoom 1.3 档）：字号继续放大，与页面基线对齐 */
  .mk-field__label { font-size: var(--mk-fs-body); }
}

/* ================= 暗色模式（D1 补完）：模型与接入 ================= */
html[data-theme='dark'] {
  .ac-key-toggle:hover { background: color-mix(in srgb, var(--wf-color-primary) 14%, transparent); }
  /* 补漏：密钥切换钮浅底（模型胶囊随清单胶囊退役，2026-10-16） */
  .ac-key-toggle { background: var(--mk-surface-2); color: var(--mk-muted); }
}
</style>
