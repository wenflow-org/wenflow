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
          管理平台级 MCP Server（Streamable HTTP / SSE / stdio）与 HTTP 工具（如主题包资料同步）。
        </p>
      </div>
      <div class="mcp-sec__actions">
        <button type="button" class="mk-btn mk-btn--sm" :disabled="loading" @click="refresh">
          {{ loading ? '加载中…' : '刷新' }}
        </button>
        <button type="button" class="mk-btn mk-btn--sm mk-btn--primary" @click="openCreate">新增工具</button>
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
            <span v-if="tool.auth?.type === 'oauth'" class="mk-badge mk-badge--sm">OAuth</span>
            <span v-if="tool.config?.mcpTransport === 'stdio'" class="mk-badge mk-badge--sm">stdio</span>
          </div>
          <div class="mcp-sec__item-meta">
            <span :title="tool.endpoint">{{ tool.endpoint || '（无 endpoint）' }}</span>
            <span v-if="tool.description">· {{ tool.description }}</span>
          </div>
          <div v-if="tool.userAccessible" class="mcp-sec__item-meta">
            {{ tool.allowedTools?.length ? '可用工具：' + tool.allowedTools.join('、') : '可用工具：空（fail-closed，不向用户暴露任何工具）' }}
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

    <McpToolEditorModal
      v-if="modalOpen"
      :tool="editingTool"
      :saving="saving"
      :error="formError"
      @close="closeModal"
      @submit="handleSubmit"
    />
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { adminMcpApi } from '../../api/admin/ops'
import type { McpDiscoveredTool, McpToolItem, McpToolTestData, McpToolWritePayload } from '@wenflow/contracts'
import { askConfirm, doneConfirm, failConfirm } from './useConfirm'
import McpToolEditorModal from './McpToolEditorModal.vue'

const tools = ref<McpToolItem[]>([])
const loading = ref(false)
const loadError = ref('')
const saving = ref(false)
const testingId = ref('')
const discoveringId = ref('')
const deletingId = ref('')
const probeMap = ref<Record<string, { ok: boolean; text: string }>>({})
const discoveredMap = ref<Record<string, McpDiscoveredTool[]>>({})
const modalOpen = ref(false)
const editingTool = ref<McpToolItem | null>(null)
const formError = ref('')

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
    const list = res.data?.data?.tools ?? []
    tools.value = Array.isArray(list) ? list : []
  } catch (error) {
    loadError.value = extractError(error, '读取 MCP 工具列表失败')
  } finally {
    loading.value = false
  }
}

function openCreate(): void {
  editingTool.value = null
  formError.value = ''
  modalOpen.value = true
}

function openEdit(tool: McpToolItem): void {
  editingTool.value = tool
  formError.value = ''
  modalOpen.value = true
}

function closeModal(): void {
  modalOpen.value = false
  formError.value = ''
}

async function handleSubmit(payload: McpToolWritePayload, id: string): Promise<void> {
  saving.value = true
  formError.value = ''
  try {
    if (editingTool.value) {
      await adminMcpApi.updateTool(editingTool.value.id, payload)
    } else {
      await adminMcpApi.createTool({ id, ...payload })
    }
    closeModal()
    await refresh()
  } catch (error) {
    formError.value = extractError(error, '保存失败')
  } finally {
    saving.value = false
  }
}

/** 删除确认：把删除后会立刻发生的事、会连带消失的凭据一次说清（后端 deleteTool 直接改 mcp.json）。 */
function deleteToolConfirmMessage(): string {
  return '删除即写入 mcp.json 并生效：已允许用户不能再调用，引用该工具 ID 的 Skill 会失败；已保存的 API Key、OAuth 凭据与环境变量一并删除，无法恢复。'
}

async function removeTool(tool: McpToolItem): Promise<void> {
  const ok = await askConfirm({
    title: `删除 MCP 工具「${tool.name}」（${tool.id}）`,
    message: deleteToolConfirmMessage(),
    confirmText: '删除工具',
    danger: true,
    busy: true,
  })
  if (!ok) return
  deletingId.value = tool.id
  try {
    await adminMcpApi.removeTool(tool.id)
    doneConfirm()
    await refresh()
  } catch (error) {
    probeMap.value = {
      ...probeMap.value,
      [tool.id]: { ok: false, text: extractError(error, '删除失败') },
    }
    failConfirm()
  } finally {
    deletingId.value = ''
  }
}

async function testTool(id: string): Promise<void> {
  testingId.value = id
  try {
    const res = await adminMcpApi.testTool(id)
    // 后端失败也返回 HTTP 200：{ success:false, data:{ ok:false, latencyMs, error } }，必须以 data.ok 判定
    const data: Partial<McpToolTestData> | undefined = res.data?.data
    if (data?.ok === true) {
      const meta = [
        typeof data.latencyMs === 'number' ? '延迟 ' + data.latencyMs + ' ms' : '',
        typeof data.preview === 'string' ? data.preview.trim() : '',
      ].filter(Boolean).join(' · ')
      probeMap.value = {
        ...probeMap.value,
        [id]: { ok: true, text: meta ? '连通正常（' + meta + '）' : '连通正常' },
      }
    } else {
      const errorText = typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : '测试失败（未返回错误详情）'
      const latency = typeof data?.latencyMs === 'number' ? '（耗时 ' + data.latencyMs + ' ms）' : ''
      probeMap.value = {
        ...probeMap.value,
        [id]: { ok: false, text: '连通失败：' + errorText + latency },
      }
    }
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
    const list = res.data?.data?.tools
    discoveredMap.value = { ...discoveredMap.value, [id]: Array.isArray(list) ? list : [] }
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
</style>
