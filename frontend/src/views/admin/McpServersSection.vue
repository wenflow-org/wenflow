<template>
  <section class="mk-card mcp-sec" aria-label="MCP 与外部工具">
    <div class="mk-card__head mcp-sec__head">
      <div class="mcp-sec__main">
        <div class="mcp-sec__title-row">
          <h3 class="mk-card__title">MCP 与外部工具</h3>
          <span class="mcp-sec__opt">可选</span>
          <span class="mk-badge mk-badge--sm">{{ tools.length }} 项</span>
        </div>
        <p class="mcp-sec__sub">
          管理平台级 Streamable HTTP MCP Server 与 HTTP 工具（如主题包资料同步）。
        </p>
      </div>
      <div class="mcp-sec__actions">
        <button type="button" class="mk-btn mk-btn--sm" :disabled="loading" @click="refresh">
          {{ loading ? '加载中…' : '刷新' }}
        </button>
        <button type="button" class="mk-btn mk-btn--sm mk-btn--primary" @click="openCreate">
          新增工具
        </button>
      </div>
    </div>

    <div v-if="loadError" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg">{{ loadError }}</span>
      <button type="button" class="mk-alert__btn" @click="refresh">重试</button>
    </div>

    <div v-else-if="tools.length" class="mcp-sec__list">
      <article v-for="tool in tools" :key="tool.id" class="mcp-sec__item">
        <div class="mcp-sec__item-main">
          <div class="mcp-sec__item-title">
            <strong>{{ tool.name }}</strong>
            <code class="mcp-sec__code">{{ tool.id }}</code>
            <span class="mk-badge mk-badge--sm">{{ tool.transport === 'mcp' ? 'MCP' : 'HTTP' }}</span>
            <span v-if="!tool.enabled" class="mk-badge mk-badge--sm mk-badge--warn">已停用</span>
            <span v-if="tool.userAccessible" class="mk-badge mk-badge--sm">用户可调</span>
            <span v-if="tool.hasApiKey" class="mk-badge mk-badge--sm">已配密钥</span>
          </div>
          <div class="mcp-sec__item-meta">
            <span :title="tool.endpoint">{{ tool.endpoint }}</span>
            <span v-if="tool.description">· {{ tool.description }}</span>
          </div>
          <p
            v-if="probeMap[tool.id]"
            class="mcp-sec__probe"
            :class="probeMap[tool.id].ok ? 'is-ok' : 'is-bad'"
            role="status"
          >{{ probeMap[tool.id].text }}</p>
          <div v-if="discoveredMap[tool.id]" class="mcp-sec__discovered">
            <div class="mcp-sec__discovered-head">
              已发现 {{ discoveredMap[tool.id].length }} 个工具：
            </div>
            <div v-if="discoveredMap[tool.id].length" class="mcp-sec__discovered-list">
              <code
                v-for="item in discoveredMap[tool.id]"
                :key="item.name"
                class="mcp-sec__code"
                :title="item.description || item.name"
              >{{ tool.id }}:{{ item.name }}</code>
            </div>
            <span v-else class="mcp-sec__sub">上游未返回任何工具。</span>
          </div>
        </div>
        <div class="mcp-sec__item-actions">
          <button
            v-if="tool.transport === 'mcp'"
            type="button"
            class="mk-link"
            :disabled="discoveringId === tool.id || !tool.enabled"
            @click="discoverTools(tool.id, true)"
          >{{ discoveringId === tool.id ? '发现中…' : '发现工具' }}</button>
          <button
            type="button"
            class="mk-link"
            :disabled="testingId === tool.id"
            @click="testTool(tool.id)"
          >{{ testingId === tool.id ? '测试中…' : '测试' }}</button>
          <button type="button" class="mk-btn mk-btn--sm" @click="openEdit(tool)">编辑</button>
          <button
            type="button"
            class="mk-btn mk-btn--sm mk-btn--danger"
            :disabled="deletingId === tool.id"
            @click="removeTool(tool)"
          >{{ deletingId === tool.id ? '删除中…' : '删除' }}</button>
        </div>
      </article>
    </div>

    <p v-else class="mcp-sec__empty">尚未配置平台 MCP 工具。</p>

    <Teleport to="body">
      <div v-if="modalOpen" class="mk-modal" role="dialog" :aria-label="editingId ? '编辑 MCP 工具' : '新增 MCP 工具'">
        <div class="mk-modal__panel">
          <div class="mk-modal__head">
            <h3 class="mk-modal__title">{{ editingId ? `编辑工具 · ${editingId}` : '新增 MCP 工具' }}</h3>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeModal">×</button>
          </div>
          <form class="mk-modal__body mcp-sec__form" @submit.prevent="submitForm">
            <label class="mcp-sec__field">
              <span>工具 ID</span>
              <input
                v-model="form.id"
                class="mk-input"
                type="text"
                :disabled="Boolean(editingId)"
                placeholder="例如 docs-mcp"
                required
              />
            </label>
            <label class="mcp-sec__field">
              <span>名称</span>
              <input v-model="form.name" class="mk-input" type="text" placeholder="例如 文档检索" required />
            </label>
            <label class="mcp-sec__field">
              <span>传输协议</span>
              <select v-model="form.transport" class="mk-input">
                <option value="mcp">MCP (Streamable HTTP)</option>
                <option value="http">HTTP POST</option>
              </select>
            </label>
            <label class="mcp-sec__field">
              <span>Endpoint</span>
              <input
                v-model="form.endpoint"
                class="mk-input"
                type="url"
                placeholder="https://example.com/mcp"
                required
              />
            </label>
            <label class="mcp-sec__field">
              <span>API Key（留空表示{{ editingId ? '保留原密钥' : '无密钥' }}）</span>
              <input
                v-model="form.apiKey"
                class="mk-input"
                type="password"
                autocomplete="new-password"
                :placeholder="editingId && editingHasKey ? '已配置密钥，留空不修改' : '可选'"
              />
            </label>
            <label class="mcp-sec__field">
              <span>说明</span>
              <input v-model="form.description" class="mk-input" type="text" placeholder="可选" />
            </label>
            <div class="mcp-sec__checks">
              <label><input v-model="form.enabled" type="checkbox" /> 启用</label>
              <label><input v-model="form.userAccessible" type="checkbox" /> 允许用户调用</label>
            </div>
            <p v-if="formError" class="mcp-sec__probe is-bad" role="alert">{{ formError }}</p>
            <div class="mk-modal__foot mcp-sec__foot">
              <button type="button" class="mk-btn mk-btn--sm" @click="closeModal">取消</button>
              <button type="submit" class="mk-btn mk-btn--sm mk-btn--primary" :disabled="saving">
                {{ saving ? '保存中…' : '保存' }}
              </button>
            </div>
          </form>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { adminMcpApi } from '../../api/admin/ops'

interface McpToolItem {
  id: string
  name: string
  description?: string
  type?: string
  transport?: 'mcp' | 'http'
  endpoint: string
  enabled: boolean
  userAccessible?: boolean
  hasApiKey?: boolean
}

interface DiscoveredMcpTool {
  name: string
  description?: string
}

const tools = ref<McpToolItem[]>([])
const loading = ref(false)
const loadError = ref('')
const saving = ref(false)
const testingId = ref('')
const discoveringId = ref('')
const deletingId = ref('')
const probeMap = ref<Record<string, { ok: boolean; text: string }>>({})
const discoveredMap = ref<Record<string, DiscoveredMcpTool[]>>({})

const modalOpen = ref(false)
const editingId = ref('')
const editingHasKey = ref(false)
const formError = ref('')
const form = reactive({
  id: '',
  name: '',
  transport: 'mcp' as 'mcp' | 'http',
  endpoint: '',
  apiKey: '',
  description: '',
  enabled: true,
  userAccessible: false,
})

function extractError(error: unknown, fallback: string): string {
  const err = error as { response?: { data?: { error?: { message?: string } | string } }; message?: string }
  const msg = typeof err?.response?.data?.error === 'string'
    ? err.response.data.error
    : err?.response?.data?.error?.message
  return msg || err?.message || fallback
}

async function refresh(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    const res = await adminMcpApi.list()
    const payload = (res as { data?: { data?: { tools?: McpToolItem[] }; tools?: McpToolItem[] } })?.data
    const list = payload?.data?.tools ?? payload?.tools ?? []
    tools.value = Array.isArray(list) ? list : []
  } catch (error) {
    loadError.value = extractError(error, '读取 MCP 工具列表失败')
  } finally {
    loading.value = false
  }
}

function openCreate(): void {
  editingId.value = ''
  editingHasKey.value = false
  formError.value = ''
  form.id = ''
  form.name = ''
  form.transport = 'mcp'
  form.endpoint = ''
  form.apiKey = ''
  form.description = ''
  form.enabled = true
  form.userAccessible = false
  modalOpen.value = true
}

function openEdit(tool: McpToolItem): void {
  editingId.value = tool.id
  editingHasKey.value = Boolean(tool.hasApiKey)
  formError.value = ''
  form.id = tool.id
  form.name = tool.name
  form.transport = tool.transport === 'mcp' ? 'mcp' : 'http'
  form.endpoint = tool.endpoint
  form.apiKey = ''
  form.description = tool.description || ''
  form.enabled = tool.enabled !== false
  form.userAccessible = Boolean(tool.userAccessible)
  modalOpen.value = true
}

function closeModal(): void {
  modalOpen.value = false
  formError.value = ''
}

async function submitForm(): Promise<void> {
  saving.value = true
  formError.value = ''
  try {
    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      transport: form.transport,
      endpoint: form.endpoint.trim(),
      description: form.description.trim(),
      enabled: form.enabled,
      userAccessible: form.userAccessible,
    }
    if (form.apiKey.trim()) payload.apiKey = form.apiKey.trim()
    if (editingId.value) {
      await adminMcpApi.updateTool(editingId.value, payload)
    } else {
      await adminMcpApi.createTool({ id: form.id.trim(), ...payload })
    }
    closeModal()
    await refresh()
  } catch (error) {
    formError.value = extractError(error, '保存失败')
  } finally {
    saving.value = false
  }
}

async function removeTool(tool: McpToolItem): Promise<void> {
  if (!window.confirm(`确认删除工具「${tool.name}（${tool.id}）」？`)) return
  deletingId.value = tool.id
  try {
    await adminMcpApi.removeTool(tool.id)
    await refresh()
  } catch (error) {
    probeMap.value = {
      ...probeMap.value,
      [tool.id]: { ok: false, text: extractError(error, '删除失败') },
    }
  } finally {
    deletingId.value = ''
  }
}

async function testTool(id: string): Promise<void> {
  testingId.value = id
  try {
    const res = await adminMcpApi.testTool(id)
    const data = (res as { data?: { data?: { ok?: boolean; status?: number; message?: string; toolCount?: number } } })?.data?.data
    const ok = data?.ok !== false
    const detail = data?.message || (typeof data?.toolCount === 'number' ? `连通正常（发现 ${data.toolCount} 个工具）` : '连通正常')
    probeMap.value = { ...probeMap.value, [id]: { ok, text: detail } }
  } catch (error) {
    probeMap.value = { ...probeMap.value, [id]: { ok: false, text: extractError(error, '测试失败') } }
  } finally {
    testingId.value = ''
  }
}

async function discoverTools(id: string, force = false): Promise<void> {
  discoveringId.value = id
  try {
    const res = await adminMcpApi.listMcpTools(id, force)
    const data = (res as { data?: { data?: { tools?: DiscoveredMcpTool[] } } })?.data?.data
    const list = Array.isArray(data?.tools) ? data.tools : []
    discoveredMap.value = { ...discoveredMap.value, [id]: list }
  } catch (error) {
    probeMap.value = { ...probeMap.value, [id]: { ok: false, text: extractError(error, '发现工具失败') } }
  } finally {
    discoveringId.value = ''
  }
}

defineExpose({ refresh })
onMounted(() => { void refresh() })
</script>

<style scoped>
.mcp-sec { display: flex; flex-direction: column; gap: 12px; }
.mcp-sec__head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
.mcp-sec__main { display: flex; flex-direction: column; gap: 4px; }
.mcp-sec__title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.mcp-sec__opt { font-size: 12px; color: var(--mk-text-muted, #6b7280); }
.mcp-sec__sub, .mcp-sec__empty { font-size: 12px; color: var(--mk-text-muted, #6b7280); margin: 0; }
.mcp-sec__actions, .mcp-sec__item-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.mcp-sec__list { display: flex; flex-direction: column; gap: 8px; }
.mcp-sec__item { display: flex; justify-content: space-between; gap: 12px; padding: 10px 12px; border: 1px solid var(--mk-border, #e5e7eb); border-radius: 8px; flex-wrap: wrap; }
.mcp-sec__item-main { display: flex; flex-direction: column; gap: 4px; min-width: 240px; flex: 1; }
.mcp-sec__item-title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 13px; }
.mcp-sec__item-meta { font-size: 12px; color: var(--mk-text-muted, #6b7280); word-break: break-all; }
.mcp-sec__code { font-size: 11px; padding: 1px 6px; border-radius: 4px; background: var(--mk-surface-muted, #f3f4f6); }
.mcp-sec__probe { font-size: 12px; margin: 0; }
.mcp-sec__probe.is-ok { color: var(--mk-success, #15803d); }
.mcp-sec__probe.is-bad { color: var(--mk-danger, #b91c1c); }
.mcp-sec__discovered { font-size: 12px; display: flex; flex-direction: column; gap: 4px; }
.mcp-sec__discovered-head { color: var(--mk-text-muted, #6b7280); }
.mcp-sec__discovered-list { display: flex; gap: 6px; flex-wrap: wrap; }
.mcp-sec__form { display: flex; flex-direction: column; gap: 10px; }
.mcp-sec__field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.mcp-sec__checks { display: flex; gap: 16px; font-size: 13px; }
.mcp-sec__foot { display: flex; justify-content: flex-end; gap: 8px; padding-top: 8px; }
</style>
