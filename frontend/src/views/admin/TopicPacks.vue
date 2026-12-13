<template>
  <div :class="embedded ? 'mk-page--fill tp-embedded' : 'mk-page'">
    <MkPageHead v-if="!embedded" title="专题与资料">
      <template #actions>
        <button type="button" class="mk-btn mk-btn--sm" :disabled="importing" @click="pickImportFile">
          {{ importing ? '导入中…' : '导入专题' }}
        </button>
        <button type="button" class="mk-btn mk-btn--sm mk-btn--primary" @click="openCreate">新建专题</button>
      </template>
    </MkPageHead>
    <!-- 导入入口：页头按钮触发隐藏 file input（共建包是 JSON 文件） -->
    <input ref="importInputEl" class="tp-hidden" type="file" accept="application/json,.json" @change="onImportFile" />

    <AdminKpiStrip label="专题与资料读数" :busy="loading && !rows.length">
      <MkKpi compact label="专题" :value="stats.total" hint="未归档的专题包总数" />
      <MkKpi compact label="启用" :value="stats.active" tone="ok" hint="status=active，可被入口访问" />
      <MkKpi compact label="有入口" :value="stats.entryOpen" tone="warn" hint="已开启入口链接的专题数" />
      <MkKpi compact label="资料" :value="stats.materialTotal" hint="全部专题挂载的资料份数" />
    </AdminKpiStrip>

    <div class="mk-card mk-card--fill">
      <div class="mk-card__head">
        <div class="mk-filter">
          <MkPillSelect
            v-model="statusFilter"
            label="状态"
            aria-label="按状态筛选"
            :options="statusOptions"
            :active="!!statusFilter"
            @update:model-value="reload(1)"
          />
        </div>
        <span class="mk-card__head-right">
          <span v-if="!loadError" class="mk-card__meta">共 {{ total }} 个</span>
          <MkFilterSearch v-model="keyword" placeholder="搜索名称 / 标识 / 简介" @update:model-value="onSearch" />
          <button type="button" class="mk-btn mk-btn--sm mk-btn--primary" @click="openCreate">新建专题</button>
        </span>
      </div>

      <MockSkeletonTable v-if="loading && !rows.length" :cols="7" />
      <MkEmptyState
        v-else-if="loadError"
        min
        tone="error"
        title="专题加载失败"
        description="专题列表加载失败，请重试。"
        action-text="重试"
        action-busy-text="重试中…"
        :action-busy="loading"
        @action="reload()"
      />
      <MkEmptyState
        v-else-if="!rows.length"
        min
        title="还没有专题"
        description="新建一个专题，挂上资料，就能在后台直接验课。"
        action-text="新建专题"
        @action="openCreate"
      />
      <div v-else class="mk-table-scroll tp-list">
        <table class="mk-table mk-table--nowrap">
          <thead>
            <tr>
              <th scope="col">专题</th>
              <th scope="col">受众</th>
              <th scope="col">资料</th>
              <th scope="col">状态</th>
              <th scope="col">入口</th>
              <th scope="col">最近同步</th>
              <th scope="col">更新时间</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.id" class="tp-row" @click="openDetail(row.id)">
              <td>
                <div class="mk-cell-main">{{ row.title }}</div>
                <div class="tp-sub">{{ row.slug }}</div>
              </td>
              <td>
                <span v-if="row.audience">{{ row.audience }}</span>
                <span v-else class="mk-na">—</span>
              </td>
              <td>{{ row.materialCount }} 份</td>
              <td>
                <span class="mk-badge" :class="statusBadgeClass(row.status)">{{ statusText(row.status) }}</span>
              </td>
              <td>
                <span class="mk-badge" :class="row.entryEnabled ? 'mk-badge--ok' : 'mk-badge--muted'">
                  {{ row.entryEnabled ? '已开放' : '未开放' }}
                </span>
              </td>
              <td>{{ formatTime(row.lastSyncedAt) }}</td>
              <td>{{ formatTime(row.updatedAt) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pagination
        :page="page"
        :page-size="pageSize"
        :total="total"
        :loading="loading"
        unit="个"
        @update:page="(next: number) => { page = next; reload() }"
        @update:page-size="(next: number) => { pageSize = next; reload(1) }"
      />
    </div>

    <!-- 新建 / 编辑弹层 -->
    <Teleport to="body">
      <div v-if="formOpen" ref="maskRef" class="mk-modal" role="dialog" aria-modal="true" aria-label="专题声明">
        <div ref="panelRef" class="mk-modal__panel tp-modal">
          <header class="mk-modal__head">
            <h3 class="mk-modal__title">{{ editingId ? '编辑专题' : '新建专题' }}</h3>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeForm">✕</button>
          </header>
          <div class="mk-modal__body tp-form">
            <label class="tp-field">
              <span class="tp-field__label">专题名称</span>
              <input v-model="form.title" class="mk-input" maxlength="80" placeholder="如：初三数学 · 二次函数专题" />
            </label>
            <label class="tp-field">
              <span class="tp-field__label">入口标识</span>
              <input
                v-model="form.slug"
                class="mk-input"
                maxlength="64"
                placeholder="如：quadratic-functions（小写字母/数字/连字符）"
                :disabled="!!editingId"
              />
            </label>
            <label class="tp-field">
              <span class="tp-field__label">简介</span>
              <textarea v-model="form.summary" class="mk-input tp-textarea" rows="2" maxlength="300" placeholder="一句话说明这个专题讲什么" />
            </label>
            <label class="tp-field">
              <span class="tp-field__label">适用对象</span>
              <input v-model="form.audience" class="mk-input" maxlength="120" placeholder="如：初三学生 / 新入职销售" />
            </label>
            <label class="tp-field">
              <span class="tp-field__label">本轮覆盖范围</span>
              <textarea
                v-model="form.scopeIncludeText"
                class="mk-input tp-textarea"
                rows="3"
                placeholder="每行一条，如：二次函数图像与性质"
              />
            </label>
            <label class="tp-field">
              <span class="tp-field__label">明确排除项（硬边界）</span>
              <textarea
                v-model="form.scopeExcludeText"
                class="mk-input tp-textarea"
                rows="3"
                placeholder="每行一条，如：竞赛题、三角函数"
              />
              <span class="tp-field__hint">路径生成不得把这里的内容写进任何里程碑或任务。</span>
            </label>
            <p v-if="formError" class="tp-form__error">{{ formError }}</p>
          </div>
          <footer class="mk-modal__foot">
            <button type="button" class="mk-btn mk-btn--sm" @click="closeForm">取消</button>
            <button type="button" class="mk-btn mk-btn--sm mk-btn--primary" :disabled="formSaving" @click="saveForm">
              {{ formSaving ? '保存中…' : '保存' }}
            </button>
          </footer>
        </div>
      </div>
    </Teleport>

    <!-- 详情抽屉 -->
    <AdminDetailDrawer
      v-if="detail"
      title="专题详情"
      :aria-label="detail.title"
      @close="closeDetail"
    >
      <template #eyebrow>
        <span class="tp-drawer__eyebrow">{{ detail.slug }}</span>
      </template>

      <section class="tp-sec">
        <div class="tp-sec__head">
          <strong>声明</strong>
          <button type="button" class="mk-btn mk-btn--sm" @click="openEdit">编辑</button>
        </div>
        <dl class="tp-kv">
          <dt>受众</dt>
          <dd>
            <span v-if="detail.audience">{{ detail.audience }}</span>
            <span v-else class="mk-na">—</span>
          </dd>
          <dt>覆盖范围</dt><dd>{{ detail.scopeInclude.length ? detail.scopeInclude.join('、') : '未声明' }}</dd>
          <dt>排除项</dt>
          <dd>
            <span v-if="detail.scopeExclude.length" class="tp-exclude">{{ detail.scopeExclude.join('、') }}</span>
            <span v-else class="mk-na">—</span>
          </dd>
          <dt>状态</dt>
          <dd>
            <span class="mk-badge" :class="statusBadgeClass(detail.status)">{{ statusText(detail.status) }}</span>
            <button
              v-if="detail.status !== 'active'"
              type="button"
              class="mk-btn mk-btn--xs"
              :disabled="statusSaving"
              @click="setStatus('active')"
            >启用</button>
            <button
              v-else
              type="button"
              class="mk-btn mk-btn--xs"
              :disabled="statusSaving"
              @click="setStatus('archived')"
            >下线</button>
          </dd>
        </dl>
      </section>

      <section class="tp-sec">
        <div class="tp-sec__head">
          <strong>资料池</strong>
          <span class="tp-sec__meta">{{ detail.materialCount }} / 12 份</span>
        </div>

        <div class="tp-source">
          <div class="tp-source__row">
            <span class="tp-source__label">后台上传</span>
            <input ref="fileInputEl" type="file" class="tp-hidden" multiple accept=".pdf,.docx,.pptx,.xlsx,.txt,.md,.markdown,.csv" @change="onPickFiles" />
            <button type="button" class="mk-btn mk-btn--sm" :disabled="syncing" @click="fileInputEl?.click()">上传资料</button>
          </div>
          <div class="tp-source__row">
            <span class="tp-source__label">本地目录</span>
            <input v-model="localDirPath" class="mk-input tp-source__input" placeholder="服务器白名单内的子目录，如 topics/linear-algebra" />
            <button
              type="button"
              class="mk-btn mk-btn--sm"
              :disabled="syncing || !capabilities.localDir"
              :title="capabilities.localDir ? '按内容哈希新增/更新/摘除' : '未配置允许挂载目录，该来源不可用'"
              @click="syncLocalDir"
            >重扫</button>
          </div>
          <div class="tp-source__row tp-source__row--mcp">
            <span class="tp-source__label">MCP 知识库</span>
            <input v-model="mcpToolId" class="mk-input tp-source__input" placeholder="知识库工具，如 kb-server:search" title="填 服务名:工具名，取自已配置的 MCP 服务器" />
            <input v-model="mcpQuery" class="mk-input tp-source__input" placeholder="查询参数，如 query=二次函数" />
            <button type="button" class="mk-btn mk-btn--sm" :disabled="syncing || !mcpToolId.trim()" @click="syncMcp">同步</button>
          </div>
          <p v-if="!capabilities.localDir" class="tp-source__hint">
            本地目录来源未启用：需要在服务端配置 <code>TOPIC_PACK_ALLOWED_ROOTS</code>。
          </p>
        </div>

        <p v-if="syncMessage" class="tp-sync-msg" :class="{ 'tp-sync-msg--bad': syncFailed.length > 0 }">
          {{ syncMessage }}
        </p>
        <ul v-if="syncFailed.length" class="tp-sync-failed">
          <li v-for="item in syncFailed" :key="item.name">{{ item.name }}：{{ item.reason }}</li>
        </ul>

        <div v-if="materials.length" class="mk-table-scroll tp-mat-list">
          <table class="mk-table mk-table--nowrap">
            <thead>
              <tr>
                <th scope="col">资料</th>
                <th scope="col">来源</th>
                <th scope="col">字数</th>
                <th scope="col">章节</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="m in materials" :key="m.materialId">
                <td><div class="mk-cell-main">{{ m.displayName }}</div></td>
                <td><span class="mk-badge mk-badge--muted">{{ sourceText(m.sourceKind) }}</span></td>
                <td>{{ m.charCount }}</td>
                <td>{{ m.headingCount }}</td>
                <td class="tp-mat-actions">
                  <button type="button" class="mk-btn mk-btn--xs" :disabled="syncing" @click="detach(m.materialId)">摘除</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else-if="materialsError" class="tp-sec__empty tp-sec__empty--error">资料加载失败，请刷新重试（不要据此判断包里没有资料）。</p>
        <p v-else class="tp-sec__empty">还没有资料。上传文件、挂载目录或从 MCP 同步都可以。</p>
      </section>

      <section class="tp-sec">
        <div class="tp-sec__head">
          <strong>入口</strong>
          <span class="mk-badge" :class="detail.entryEnabled ? 'mk-badge--ok' : 'mk-badge--muted'">
            {{ detail.entryEnabled ? '已开放' : '未开放' }}
          </span>
        </div>
        <div class="tp-entry">
          <div class="tp-entry__link">
            <input class="mk-input" readonly :value="entryLink" />
            <button type="button" class="mk-btn mk-btn--sm" @click="copyEntryLink">复制</button>
          </div>
          <label class="tp-field tp-field--inline">
            <input type="checkbox" :checked="detail.entryEnabled" :disabled="statusSaving" @change="toggleEntry" />
            <span>开启入口（需专题为启用状态）</span>
          </label>
          <div class="tp-entry__code">
            <input v-model="accessCode" class="mk-input tp-source__input" placeholder="访问口令（可选，至少 4 位）" />
            <button type="button" class="mk-btn mk-btn--sm" :disabled="statusSaving" @click="saveAccessCode">设置口令</button>
            <button
              v-if="detail.hasAccessCode"
              type="button"
              class="mk-btn mk-btn--sm"
              :disabled="statusSaving"
              @click="clearAccessCode"
            >清除口令</button>
          </div>
          <p class="tp-source__hint">
            {{ detail.hasAccessCode ? '已设置口令：入口链接需带 ?code=…' : '未设口令：登录用户可直接进入。' }}
          </p>
          <dl class="tp-kv">
            <dt>会话</dt><dd>{{ sessionStats.total }} 条</dd>
            <dt>已出路径</dt><dd>{{ sessionStats.withPath }} 条</dd>
          </dl>
        </div>
      </section>

      <!-- 验课：两个不同起点画像绑本专题跑 Goal→Path，看边界与资料引用是否真的生效。
           异步跑批（分钟级），这里只启动 + 轮询，不阻塞抽屉。 -->
      <section class="tp-sec">
        <div class="tp-sec__head">
          <strong>验课</strong>
          <button
            type="button"
            class="mk-btn mk-btn--sm mk-btn--primary"
            :disabled="validationStarting || detail.materialCount === 0"
            :title="detail.materialCount === 0 ? '先加资料再验课' : '挑两个画像跑一遍目标澄清与路径生成'"
            @click="startValidation"
          >{{ validationStarting ? '启动中…' : validationRun?.status === 'running' ? '重新验课' : '一键验课' }}</button>
        </div>
        <p v-if="!validationRun" class="tp-sec__empty">
          用两个不同起点的虚拟学习者跑一遍：能看出这套资料配出来的路径是否守边界、是否真引用了资料。
        </p>
        <template v-else>
          <p class="tp-sec__meta">
            {{ validationRun.status === 'running' ? '跑批中，稍后自动刷新…' : validationRun.status === 'completed' ? '已完成' : '失败' }}
            <span v-if="validationRun.finishedAt"> · {{ formatTime(validationRun.finishedAt) }}</span>
          </p>
          <dl v-if="validationRun.summary" class="tp-kv">
            <dt>路径就绪</dt><dd>{{ validationRun.summary.pathReady }} / {{ validationRun.summary.personaCount }}</dd>
            <dt>边界命中</dt>
            <dd>
              <span :class="validationRun.summary.canaryHits ? 'tp-danger' : ''">{{ validationRun.summary.canaryHits }}</span>
              <span class="tp-sec__meta">（排除项出现在路径里的次数，应为 0）</span>
            </dd>
            <dt>引用资料</dt><dd>{{ validationRun.summary.personasWithRefs }} 个画像用上了包内资料</dd>
            <dt>Token</dt>
            <dd>{{ validationRun.summary.totalPromptTokens }} / {{ validationRun.summary.totalCompletionTokens }}</dd>
            <dt>成本</dt>
            <dd>{{ validationRun.summary.totalUsd === null ? '单价未配置，无法折算' : `≈ $${validationRun.summary.totalUsd}` }}</dd>
          </dl>
          <ul class="tp-validate-list">
            <li v-for="item in validationRun.results" :key="item.profileId + (item.sessionId || '')">
              <strong>{{ item.name }}</strong>
              <span class="mk-badge mk-badge--muted">{{ item.goalType }}</span>
              <span class="tp-sec__meta">{{ validationStatusText(item.status) }}</span>
              <span v-if="item.pathTitle" class="tp-sec__meta">· {{ item.pathTitle }}（{{ item.stageCount }} 段 / {{ item.taskCount }} 任务）</span>
              <span v-if="item.referencedMaterials" class="tp-sec__meta">· 引用 {{ item.referencedMaterials }} / {{ item.materialCount }} 份</span>
              <span v-if="item.canaryHits.length" class="tp-danger">· 边界命中 {{ item.canaryHits.length }}</span>
              <span v-if="item.error" class="tp-danger">· {{ item.error }}</span>
            </li>
          </ul>
        </template>
      </section>

      <template #footer>
        <button type="button" class="mk-btn mk-btn--sm" :disabled="exporting" @click="exportPack">
          {{ exporting ? '导出中…' : '导出专题' }}
        </button>
        <button type="button" class="mk-btn mk-btn--sm tp-danger" :disabled="deleting" @click="removePack">
          {{ deleting ? '删除中…' : '删除专题' }}
        </button>
        <button type="button" class="mk-btn mk-btn--sm" @click="closeDetail">关闭</button>
      </template>
    </AdminDetailDrawer>
  </div>
</template>

<script setup lang="ts">
/**
 * 开放专题包管理页（运营中心 → 专题与资料）。
 *
 * 语义：一个专题 = 一份声明（名称/受众/覆盖/排除）+ 一套私有资料池；
 * 资料三源：后台上传 / 本地目录重扫 / MCP 知识库同步，统一落 `topic-<packId>` 归属目录。
 * 入口：/goal-conversation?topic=<slug>，可选访问口令。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { adminTopicPacksApi } from '@/api/adminApi'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import MkKpi from '@/components/mk/MkKpi.vue'
import AdminKpiStrip from '@/components/admin/AdminKpiStrip.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MockSkeletonTable from './SkeletonTable.vue'
import AdminDetailDrawer from '@/components/admin/AdminDetailDrawer.vue'
import Pagination from './Pagination.vue'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import { askConfirm, doneConfirm, failConfirm } from './useConfirm'
import { toast } from '@/utils/toast'
import { liveRefreshSeq } from './live'

withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

interface PackRow {
  id: string
  slug: string
  title: string
  summary: string | null
  audience: string | null
  status: string
  entryEnabled: boolean
  materialCount: number
  lastSyncedAt: string | null
  updatedAt: string
}

interface PackDetail extends PackRow {
  scopeInclude: string[]
  scopeExclude: string[]
  hasAccessCode: boolean
  createdBy: string | null
  createdAt: string
}

interface PackMaterial {
  id: string
  materialId: string
  sourceKind: string
  displayName: string
  sourceRef: string | null
  charCount: number
  headingCount: number
  ordinal: number
  createdAt: string
}

interface SyncResult {
  added: string[]
  updated: string[]
  removed: string[]
  failed: Array<{ name: string; reason: string }>
}

/** 同步接口的响应信封：`{ data: SyncResult }` 或 `{ data: { data: SyncResult } }` 两种都被后端用过。 */
interface SyncEnvelope {
  data?: SyncResult & { data?: SyncResult }
}

const STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'draft', label: '草稿' },
  { value: 'active', label: '启用' },
  { value: 'archived', label: '已归档' },
]
const statusOptions = STATUS_OPTIONS

const rows = ref<PackRow[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const statusFilter = ref('')
const keyword = ref('')
const loading = ref(false)
const loadError = ref(false)
const stats = reactive({ total: 0, active: 0, entryOpen: 0, materialTotal: 0 })
const capabilities = reactive({ upload: true, localDir: false, localRoots: [] as string[], mcp: true })

const detail = ref<PackDetail | null>(null)
const materials = ref<PackMaterial[]>([])
/** 资料池加载失败：不能把失败伪装成「还没有资料」，运营会据此重复上传。 */
const materialsError = ref(false)
const sessionStats = reactive({ total: 0, withPath: 0 })
const localDirPath = ref('')
const mcpToolId = ref('')
const mcpQuery = ref('')
const accessCode = ref('')
const syncing = ref(false)
const statusSaving = ref(false)
const deleting = ref(false)
const syncMessage = ref('')
const syncFailed = ref<Array<{ name: string; reason: string }>>([])
const fileInputEl = ref<HTMLInputElement | null>(null)

/* 验课（三期）：异步跑批，抽屉内启动 + 轮询；离开抽屉即停止轮询，不留后台请求。 */
interface ValidationPersonaResult {
  profileId: string
  name: string
  goalType: string
  sessionId: string | null
  status: 'pending' | 'goal_not_converged' | 'path_ready' | 'path_timeout' | 'failed'
  pathTitle: string | null
  stageCount: number
  taskCount: number
  referencedMaterials: number
  materialCount: number
  canaryHits: Array<{ term: string; where: string }>
  usd: number | null
  error: string | null
}
interface ValidationRun {
  id: string
  packId: string
  status: 'running' | 'completed' | 'failed'
  finishedAt: string | null
  results: ValidationPersonaResult[]
  summary: {
    personaCount: number
    pathReady: number
    canaryHits: number
    personasWithRefs: number
    totalPromptTokens: number
    totalCompletionTokens: number
    totalUsd: number | null
  } | null
}
const validationRun = ref<ValidationRun | null>(null)
const validationStarting = ref(false)
const exporting = ref(false)
const importing = ref(false)
const importInputEl = ref<HTMLInputElement | null>(null)
let validationTimer: ReturnType<typeof setTimeout> | null = null

function pickImportFile() {
  importInputEl.value?.click()
}

/** 导入：读 JSON → 交后端建新包（draft）→ 刷新列表并打开新包。 */
async function onImportFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || importing.value) return
  importing.value = true
  try {
    const raw = await file.text()
    let bundle: unknown
    try {
      bundle = JSON.parse(raw)
    } catch {
      toast.error('这个文件不是有效的 JSON')
      return
    }
    const res = await adminTopicPacksApi.importPack(bundle)
    const data = res?.data?.data || res?.data || {}
    const added = Array.isArray(data.added) ? data.added.length : 0
    const failed = Array.isArray(data.failed) ? data.failed.length : 0
    if (failed) toast.error(`已导入 ${added} 份，${failed} 份未入库，失败原因已列在资料面板`)
    else toast.success(`已导入 ${added} 份资料，新专题为草稿状态`)
    await reload(1)
    if (data.packId) void openDetail(String(data.packId))
  } catch (error) {
    toast.error((error as { message?: string })?.message || '导入失败')
  } finally {
    importing.value = false
  }
}

function validationStatusText(status: ValidationPersonaResult['status']): string {
  if (status === 'path_ready') return '路径就绪'
  if (status === 'goal_not_converged') return '目标未确认'
  if (status === 'path_timeout') return '路径超时'
  if (status === 'failed') return '失败'
  return '排队中'
}

function stopValidationPolling() {
  if (validationTimer) {
    clearTimeout(validationTimer)
    validationTimer = null
  }
}

async function pollValidation(runId: string) {
  stopValidationPolling()
  if (!detail.value) return
  const packId = detail.value.id
  validationTimer = setTimeout(async () => {
    try {
      const res = await adminTopicPacksApi.validationRun(packId, runId)
      if (!detail.value || detail.value.id !== packId) return
      validationRun.value = res.data as ValidationRun
      if (validationRun.value.status === 'running') {
        void pollValidation(runId)
      } else {
        toast.success(validationRun.value.status === 'completed' ? '验课完成' : '验课失败')
      }
    } catch {
      // 单次轮询失败不弹错（网络抖动常见）：下一轮继续，抽屉关闭即自然停止
      void pollValidation(runId)
    }
  }, 4000)
}

async function startValidation() {
  if (!detail.value || validationStarting.value) return
  validationStarting.value = true
  try {
    const res = await adminTopicPacksApi.startValidation(detail.value.id, { count: 2 })
    const runId = String(res?.data?.runId || '')
    if (!runId) {
      toast.error('验课启动失败：未返回运行 id')
      return
    }
    validationRun.value = {
      id: runId,
      packId: detail.value.id,
      status: 'running',
      finishedAt: null,
      results: [],
      summary: null,
    }
    toast.success('已启动验课，跑完会自动刷新')
    void pollValidation(runId)
  } catch (error) {
    toast.error((error as { message?: string })?.message || '验课启动失败')
  } finally {
    validationStarting.value = false
  }
}

/** 导出：下载成 JSON 文件（声明 + 资料正文 + 校验和），可拿去另一实例导入。 */
async function exportPack() {
  if (!detail.value || exporting.value) return
  exporting.value = true
  try {
    const res = await adminTopicPacksApi.exportPack(detail.value.id)
    const bundle = res?.data
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `topic-pack-${detail.value.slug}.json`
    link.click()
    URL.revokeObjectURL(url)
    const skipped = Array.isArray(bundle?.skipped) ? bundle.skipped.length : 0
    toast.success(skipped ? `已导出（${skipped} 份正文缺失被跳过）` : '已导出专题包')
  } catch (error) {
    toast.error((error as { message?: string })?.message || '导出失败')
  } finally {
    exporting.value = false
  }
}

const formOpen = ref(false)
const editingId = ref('')
const formSaving = ref(false)
const formError = ref('')
const form = reactive({
  title: '',
  slug: '',
  summary: '',
  audience: '',
  scopeIncludeText: '',
  scopeExcludeText: '',
})

const entryLink = computed(() => {
  const slug = detail.value?.slug || ''
  if (!slug) return ''
  return `${window.location.origin}/goal-conversation?topic=${encodeURIComponent(slug)}`
})

function statusText(status: string): string {
  if (status === 'active') return '启用'
  if (status === 'draft') return '草稿'
  if (status === 'archived') return '已归档'
  return status
}

function statusBadgeClass(status: string): string {
  if (status === 'active') return 'mk-badge--ok'
  if (status === 'draft') return 'mk-badge--info'
  return 'mk-badge--muted'
}

function sourceText(kind: string): string {
  if (kind === 'local_dir') return '本地目录'
  if (kind === 'mcp') return 'MCP'
  return '上传'
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

async function loadStats() {
  try {
    const res = await adminTopicPacksApi.stats()
    const data = res?.data?.data || res?.data || {}
    Object.assign(stats, {
      total: Number(data.total) || 0,
      active: Number(data.active) || 0,
      entryOpen: Number(data.entryOpen) || 0,
      materialTotal: Number(data.materialTotal) || 0,
    })
  } catch {
    // 读数失败不阻塞列表
  }
}

async function loadCapabilities() {
  try {
    const res = await adminTopicPacksApi.sourceCapabilities()
    const data = res?.data?.data || res?.data || {}
    capabilities.upload = data.upload !== false
    capabilities.localDir = data.localDir === true
    capabilities.localRoots = Array.isArray(data.localDirRoots) ? data.localDirRoots : []
    capabilities.mcp = data.mcp !== false
  } catch {
    capabilities.localDir = false
  }
}

async function reload(targetPage?: number) {
  if (typeof targetPage === 'number') page.value = targetPage
  loading.value = true
  loadError.value = false
  try {
    const res = await adminTopicPacksApi.list({
      page: page.value,
      limit: pageSize.value,
      status: statusFilter.value || undefined,
      keyword: keyword.value.trim() || undefined,
    })
    const payload = res?.data?.data || res?.data || {}
    rows.value = Array.isArray(payload.items) ? payload.items : []
    total.value = Number(payload.pagination?.total) || rows.value.length
  } catch {
    loadError.value = true
    rows.value = []
    total.value = 0
  } finally {
    loading.value = false
  }
}

let searchTimer: number | undefined
function onSearch() {
  if (searchTimer) window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => reload(1), 260)
}

async function openDetail(id: string) {
  syncMessage.value = ''
  syncFailed.value = []
  accessCode.value = ''
  localDirPath.value = ''
  mcpToolId.value = ''
  mcpQuery.value = ''
  stopValidationPolling()
  validationRun.value = null
  try {
    const res = await adminTopicPacksApi.detail(id)
    detail.value = res?.data?.data || res?.data || null
    if (!detail.value) return
    await Promise.all([loadMaterials(), loadSessions(), loadLatestValidation()])
  } catch (error) {
    toast.error(errorMessage(error, '专题详情加载失败'))
  }
}

/** 抽屉打开时回填最近一次验课结果（有跑批在途则继续轮询）。 */
async function loadLatestValidation() {
  if (!detail.value) return
  try {
    const res = await adminTopicPacksApi.validations(detail.value.id, 1)
    const list = res?.data?.data || res?.data || []
    const latest = Array.isArray(list) ? (list[0] as ValidationRun | undefined) : undefined
    validationRun.value = latest || null
    if (latest?.status === 'running' && latest.id) void pollValidation(latest.id)
  } catch {
    validationRun.value = null
  }
}

function closeDetail() {
  stopValidationPolling()
  detail.value = null
  materials.value = []
  materialsError.value = false
  validationRun.value = null
}

async function loadMaterials() {
  if (!detail.value) return
  try {
    const res = await adminTopicPacksApi.materials(detail.value.id)
    const data = res?.data?.data || res?.data || {}
    materials.value = Array.isArray(data.items) ? data.items : []
    materialsError.value = false
  } catch {
    // 失败要如实说，别清成空列表——那会让人以为包里没资料而去重复上传。
    materials.value = []
    materialsError.value = true
  }
}

async function loadSessions() {
  if (!detail.value) return
  try {
    const res = await adminTopicPacksApi.sessions(detail.value.id)
    const data = res?.data?.data || res?.data || {}
    sessionStats.total = Number(data.total) || 0
    sessionStats.withPath = Number(data.withPath) || 0
  } catch {
    sessionStats.total = 0
    sessionStats.withPath = 0
  }
}

function openCreate() {
  editingId.value = ''
  form.title = ''
  form.slug = ''
  form.summary = ''
  form.audience = ''
  form.scopeIncludeText = ''
  form.scopeExcludeText = ''
  formError.value = ''
  formOpen.value = true
}

function openEdit() {
  if (!detail.value) return
  editingId.value = detail.value.id
  form.title = detail.value.title
  form.slug = detail.value.slug
  form.summary = detail.value.summary || ''
  form.audience = detail.value.audience || ''
  form.scopeIncludeText = detail.value.scopeInclude.join('\n')
  form.scopeExcludeText = detail.value.scopeExclude.join('\n')
  formError.value = ''
  formOpen.value = true
}

function closeForm() {
  formOpen.value = false
  formError.value = ''
}

/* 弹层三件套（覆盖层行为不变量）：Esc 关闭、锁背景滚动 / 焦点进面板、遮罩按下松开才关 */
useEscape(() => formOpen.value, closeForm)
const panelRef = ref<HTMLElement | null>(null)
const maskRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => formOpen.value), panelRef)
useMaskClose(maskRef, closeForm)

async function saveForm() {
  const title = form.title.trim()
  if (!title) {
    formError.value = '专题名称不能为空'
    return
  }
  if (!editingId.value) {
    const slug = form.slug.trim().toLowerCase()
    if (!/^[a-z0-9](?:[a-z0-9-]{1,62})[a-z0-9]$/.test(slug)) {
      formError.value = '入口标识需为 3–64 位小写字母/数字/连字符'
      return
    }
  }
  formSaving.value = true
  formError.value = ''
  const payload = {
    title,
    summary: form.summary.trim() || null,
    audience: form.audience.trim() || null,
    scopeInclude: splitLines(form.scopeIncludeText),
    scopeExclude: splitLines(form.scopeExcludeText),
  }
  try {
    if (editingId.value) {
      await adminTopicPacksApi.update(editingId.value, payload)
      toast.success('专题已更新')
    } else {
      await adminTopicPacksApi.create({ ...payload, slug: form.slug.trim().toLowerCase() })
      toast.success('专题已创建')
    }
    formOpen.value = false
    await Promise.all([reload(), loadStats()])
    if (editingId.value && detail.value?.id === editingId.value) {
      await openDetail(editingId.value)
    }
  } catch (error) {
    formError.value = errorMessage(error, '保存失败')
  } finally {
    formSaving.value = false
  }
}

async function setStatus(status: 'active' | 'archived' | 'draft') {
  if (!detail.value) return
  statusSaving.value = true
  try {
    await adminTopicPacksApi.update(detail.value.id, { status })
    toast.success(status === 'active' ? '专题已启用' : '专题已下线')
    await Promise.all([openDetail(detail.value.id), reload(), loadStats()])
  } catch (error) {
    toast.error(errorMessage(error, '状态切换失败'))
  } finally {
    statusSaving.value = false
  }
}

async function toggleEntry(event: Event) {
  if (!detail.value) return
  const enabled = (event.target as HTMLInputElement).checked
  statusSaving.value = true
  try {
    await adminTopicPacksApi.update(detail.value.id, { entryEnabled: enabled })
    toast.success(enabled ? '入口已开启' : '入口已关闭')
    await Promise.all([openDetail(detail.value.id), reload(), loadStats()])
  } catch (error) {
    toast.error(errorMessage(error, '入口切换失败'))
  } finally {
    statusSaving.value = false
  }
}

async function saveAccessCode() {
  if (!detail.value) return
  const code = accessCode.value.trim()
  if (code && code.length < 4) {
    toast.error('访问口令至少 4 位')
    return
  }
  statusSaving.value = true
  try {
    await adminTopicPacksApi.setAccessCode(detail.value.id, code)
    toast.success(code ? '口令已设置' : '口令已清除')
    accessCode.value = ''
    await openDetail(detail.value.id)
  } catch (error) {
    toast.error(errorMessage(error, '口令设置失败'))
  } finally {
    statusSaving.value = false
  }
}

async function clearAccessCode() {
  accessCode.value = ''
  await saveAccessCode()
}

async function copyEntryLink() {
  const link = entryLink.value
  try {
    await navigator.clipboard.writeText(link)
    toast.success(detail.value?.hasAccessCode ? '已复制入口链接（口令另行告知）' : '已复制入口链接')
  } catch {
    toast.error('复制失败，请手动选择链接')
  }
}

async function onPickFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!detail.value || files.length === 0) return
  syncing.value = true
  syncMessage.value = ''
  syncFailed.value = []
  try {
    const res = await adminTopicPacksApi.uploadMaterials(detail.value.id, files)
    applySyncResult(res, files.length)
  } catch (error) {
    toast.error(errorMessage(error, '上传资料失败'))
  } finally {
    syncing.value = false
  }
}

async function syncLocalDir() {
  if (!detail.value) return
  const path = localDirPath.value.trim()
  if (!path) {
    toast.error('请填写要挂载的子目录')
    return
  }
  syncing.value = true
  syncMessage.value = ''
  syncFailed.value = []
  try {
    const res = await adminTopicPacksApi.syncLocalDir(detail.value.id, path)
    applySyncResult(res, 0)
  } catch (error) {
    toast.error(errorMessage(error, '本地目录同步失败'))
  } finally {
    syncing.value = false
  }
}

async function syncMcp() {
  if (!detail.value) return
  const toolId = mcpToolId.value.trim()
  if (!toolId) return
  const params: Record<string, unknown> = {}
  const query = mcpQuery.value.trim()
  if (query) {
    const eq = query.indexOf('=')
    if (eq > 0) params[query.slice(0, eq).trim()] = query.slice(eq + 1).trim()
    else params.query = query
  }
  syncing.value = true
  syncMessage.value = ''
  syncFailed.value = []
  try {
    const res = await adminTopicPacksApi.syncMcp(detail.value.id, { toolId, params })
    applySyncResult(res, 0)
  } catch (error) {
    toast.error(errorMessage(error, 'MCP 同步失败'))
  } finally {
    syncing.value = false
  }
}

function applySyncResult(res: SyncEnvelope | null | undefined, requested: number) {
  const data: SyncResult = res?.data?.data || res?.data || { added: [], updated: [], removed: [], failed: [] }
  const added = data.added?.length || 0
  const updated = data.updated?.length || 0
  const removed = data.removed?.length || 0
  const failed = data.failed || []
  syncFailed.value = failed
  syncMessage.value = `新增 ${added} · 更新 ${updated} · 摘除 ${removed} · 失败 ${failed.length}`
  if (requested > 0 && added + updated + failed.length < requested) {
    // 理论上不会发生；留一条显式提示，避免"点了上传但少了几份"无声过去
    syncMessage.value += `（共选择 ${requested} 份）`
  }
  if (failed.length === 0) toast.success(syncMessage.value)
  else toast.error(`有 ${failed.length} 份未入库，失败原因已列在资料面板`)
  void Promise.all([loadMaterials(), openDetailRefresh()])
}

async function openDetailRefresh() {
  if (!detail.value) return
  try {
    const res = await adminTopicPacksApi.detail(detail.value.id)
    const next = res?.data?.data || res?.data || null
    if (next) detail.value = next
  } catch {
    // 保留旧详情
  }
}

useEscape(() => formOpen.value, closeForm)
useEscape(() => !!detail.value, closeDetail)

async function detach(materialId: string) {
  if (!detail.value) return
  const ok = await askConfirm({
    title: '摘除资料',
    message: '摘除后该资料会同时从磁盘删除，无法从专题恢复。',
    confirmText: '摘除',
    danger: true,
  })
  if (!ok) return
  try {
    await adminTopicPacksApi.detachMaterial(detail.value.id, materialId)
    doneConfirm()
    toast.success('资料已摘除')
    await Promise.all([loadMaterials(), openDetailRefresh(), loadStats()])
  } catch (error) {
    failConfirm()
    toast.error(errorMessage(error, '摘除失败'))
  }
}

async function removePack() {
  if (!detail.value) return
  const ok = await askConfirm({
    title: '删除专题',
    message: `删除「${detail.value.title}」会连同其资料、索引与会话归属一起移除。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  deleting.value = true
  try {
    const id = detail.value.id
    await adminTopicPacksApi.remove(id)
    doneConfirm()
    toast.success('专题已删除')
    closeDetail()
    await Promise.all([reload(), loadStats()])
  } catch (error) {
    failConfirm()
    toast.error(errorMessage(error, '删除失败'))
  } finally {
    deleting.value = false
  }
}

function errorMessage(error: unknown, fallback: string): string {
  const anyError = error as { response?: { data?: { error?: unknown } }; message?: string }
  const payload = anyError?.response?.data?.error
  if (typeof payload === 'string') return payload
  if (payload && typeof payload === 'object' && typeof (payload as { message?: unknown }).message === 'string') {
    return String((payload as { message: string }).message)
  }
  return anyError?.message || fallback
}

onMounted(() => {
  void loadStats()
  void loadCapabilities()
  void reload(1)
})

// 离页停轮询：验课跑批在服务端继续，页面不再持有定时器
onBeforeUnmount(stopValidationPolling)

watch(liveRefreshSeq, () => {
  void Promise.all([loadStats(), reload(), detail.value ? openDetailRefresh() : Promise.resolve()])
})

defineExpose({ refresh: () => Promise.all([loadStats(), reload()]) })
</script>

<style scoped>
.tp-sub {
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
.tp-row {
  cursor: pointer;
}
.tp-list {
  /* 列宽交给 mk-table 的 nowrap 与单元格截断口径 */
}
.tp-sec {
  padding: 14px 0;
  border-bottom: 1px solid var(--mk-line);
}
.tp-sec:last-child {
  border-bottom: none;
}
.tp-sec__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.tp-sec__meta {
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
.tp-sec__empty {
  margin: 6px 0 0;
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
/* 加载失败要看得出来是失败，不是「空」——用危险色，不与普通空态同外观。 */
.tp-sec__empty--error {
  color: var(--mk-danger, #b42318);
}
.tp-drawer__eyebrow {
  font-family: var(--mk-mono);
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
.tp-kv {
  display: grid;
  grid-template-columns: 84px 1fr;
  gap: 6px 12px;
  margin: 0;
  font-size: var(--mk-admin-fs-body, 13px);
}
.tp-kv dt {
  color: var(--mk-muted);
}
.tp-kv dd {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.tp-exclude {
  color: var(--mk-amber);
}
.tp-source {
  display: grid;
  gap: 8px;
}
.tp-source__row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tp-source__row--mcp {
  flex-wrap: wrap;
}
.tp-source__label {
  flex: 0 0 72px;
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
.tp-source__input {
  flex: 1 1 180px;
  min-width: 140px;
}
.tp-source__hint {
  margin: 0;
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
.tp-hidden {
  display: none;
}
.tp-sync-msg {
  margin: 10px 0 0;
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-green);
}
.tp-sync-msg--bad {
  color: var(--mk-amber);
}
.tp-sync-failed {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-red);
  max-height: 120px;
  overflow: auto;
}
.tp-mat-list {
  margin-top: 10px;
  max-height: 280px;
}
.tp-mat-actions {
  text-align: right;
}
.tp-entry {
  display: grid;
  gap: 10px;
}
.tp-entry__link {
  display: flex;
  gap: 8px;
}
.tp-entry__code {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.tp-field {
  display: grid;
  gap: 4px;
}
.tp-field--inline {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tp-field__label {
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
.tp-field__hint {
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-amber);
}
.tp-form {
  display: grid;
  gap: 12px;
}
.tp-form__error {
  margin: 0;
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-red);
}
.tp-textarea {
  resize: vertical;
  min-height: 56px;
}
.tp-modal {
  width: min(560px, 92vw);
}
.tp-danger {
  color: var(--mk-red);
}
/* 验课结果逐画像列表：一行读完，长标题截断不再撑破抽屉 */
.tp-validate-list {
  display: grid;
  gap: 6px;
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
  font-size: var(--mk-admin-fs-aux, 12px);
}
.tp-validate-list li {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
</style>
