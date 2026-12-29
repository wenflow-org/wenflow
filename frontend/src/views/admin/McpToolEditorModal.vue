<template>
  <Teleport to="body">
    <div class="mk-modal" role="dialog" :aria-label="editingId ? '编辑 MCP 工具' : '新增 MCP 工具'">
      <div class="mk-modal__panel">
        <div class="mk-modal__head">
          <h3 class="mk-modal__title">{{ editingId ? '编辑工具 · ' + editingId : '新增 MCP 工具' }}</h3>
          <button type="button" class="mk-modal__close" aria-label="关闭" @click="emit('close')">×</button>
        </div>
        <form class="mk-modal__body mcp-sec__form" @submit.prevent="submit">
          <label class="mcp-sec__field">
            <span>工具 ID</span>
            <input v-model="form.id" class="mk-input" type="text" :disabled="Boolean(editingId)" placeholder="例如 docs-mcp" required />
          </label>
          <label class="mcp-sec__field">
            <span>名称</span>
            <input v-model="form.name" class="mk-input" type="text" placeholder="例如 文档检索" required />
          </label>
          <div class="mcp-sec__row">
            <label class="mcp-sec__field">
              <span>传输协议</span>
              <select v-model="form.transport" class="mk-input">
                <option value="mcp">MCP Server</option>
                <option value="http">HTTP POST</option>
              </select>
            </label>
            <label v-if="isMcp" class="mcp-sec__field">
              <span>MCP 传输方式</span>
              <select v-model="form.mcpTransport" class="mk-input">
                <option value="streamable-http">Streamable HTTP</option>
                <option value="sse">SSE（旧版 HTTP+SSE）</option>
                <option value="stdio">stdio（本地进程）</option>
              </select>
            </label>
          </div>
          <label class="mcp-sec__field">
            <span>Endpoint{{ isStdio ? '（stdio 可留空）' : '' }}</span>
            <input
              v-model="form.endpoint"
              class="mk-input"
              :type="isStdio ? 'text' : 'url'"
              :placeholder="isStdio ? 'stdio 可留空' : 'https://example.com/mcp'"
              :required="!isStdio"
            />
          </label>
          <label class="mcp-sec__field">
            <span>API Key（留空表示{{ editingId ? '保留原密钥' : '无密钥' }}）</span>
            <input
              v-model="form.apiKey"
              class="mk-input"
              type="password"
              autocomplete="new-password"
              :disabled="form.clearApiKey"
              :placeholder="editingId && editingHasKey ? '已配置密钥，留空不修改' : '可选'"
            />
          </label>
          <label v-if="editingId && editingHasKey" class="mcp-sec__check-line">
            <input v-model="form.clearApiKey" type="checkbox" /> 清除已保存 API Key
          </label>
          <p v-if="editingId && editingHasKey" class="mcp-sec__hint">修改 Endpoint 会清空已保存的 API Key，除非同时填写新密钥。</p>
          <label class="mcp-sec__field">
            <span>说明</span>
            <input v-model="form.description" class="mk-input" type="text" placeholder="可选" />
          </label>
          <div class="mcp-sec__checks">
            <label><input v-model="form.enabled" type="checkbox" /> 启用</label>
            <label><input v-model="form.userAccessible" type="checkbox" /> 允许用户调用</label>
          </div>
          <label class="mcp-sec__field">
            <span>允许用户调用的工具白名单（allowedTools，逗号或换行分隔）</span>
            <textarea v-model="form.allowedTools" class="mk-input mcp-sec__textarea" rows="2" placeholder="例如 searchDocs, getDoc"></textarea>
          </label>
          <p v-if="form.userAccessible && !allowedToolsList.length" class="mcp-sec__hint mcp-sec__hint--warn">
            已允许用户调用但 allowedTools 为空：fail-closed，不向用户暴露任何工具。
          </p>
          <p v-else class="mcp-sec__hint">留空 = 空数组；userAccessible 时 fail-closed，不暴露任何工具。</p>
          <div class="mcp-sec__row">
            <label v-for="field in MCP_RUNTIME_NUMBER_FIELDS" :key="field.key" class="mcp-sec__field">
              <span>{{ field.label }}</span>
              <input v-model="form[field.key]" class="mk-input" type="number" :min="field.min" :max="field.max" step="1" :placeholder="field.placeholder" />
            </label>
          </div>
          <template v-if="isStdio">
            <label class="mcp-sec__field">
              <span>启动命令 config.command（必填）</span>
              <input v-model="form.command" class="mk-input" type="text" placeholder="例如 node 或 /usr/local/bin/mcp-server" required />
            </label>
            <label class="mcp-sec__field">
              <span>启动参数 config.args（每行一个）</span>
              <textarea v-model="form.args" class="mk-input mcp-sec__textarea" rows="3" placeholder="每行一个参数，例如 /opt/mcp/server.js"></textarea>
            </label>
            <label class="mcp-sec__field">
              <span>工作目录 config.cwd</span>
              <input v-model="form.cwd" class="mk-input" type="text" placeholder="可选，例如 /opt/mcp" />
            </label>
            <label class="mcp-sec__field">
              <span>环境变量 config.env（KEY=VALUE 每行一条，或 JSON 对象文本）</span>
              <textarea
                v-model="form.env"
                class="mk-input mcp-sec__textarea"
                rows="3"
                :disabled="form.clearEnv"
                :placeholder="editingId && form.envKeys.length ? '留空保持不变；填写将整体替换（如 API_TOKEN=xxx，或 JSON 对象）' : '例如 API_TOKEN=xxx；或 JSON 对象'"
              ></textarea>
            </label>
            <label v-if="editingId && form.envKeys.length" class="mcp-sec__check-line">
              <input v-model="form.clearEnv" type="checkbox" /> 清除已保存的环境变量
            </label>
            <p v-if="editingId && form.envKeys.length" class="mcp-sec__hint">
              已保存变量：{{ form.envKeys.join('、') }}（值不回显）。留空 = 保持不变；填写将整体替换；勾选可清空。
            </p>
          </template>
          <div v-if="isMcp" class="mcp-sec__section">
            <p class="mcp-sec__section-title">鉴权 auth（仅 MCP Server；stdio 运行时忽略）</p>
            <div class="mcp-sec__row">
              <label class="mcp-sec__field">
                <span>鉴权方式</span>
                <select v-model="form.authType" class="mk-input">
                  <option value="bearer">Bearer（使用 API Key）</option>
                  <option value="header">自定义 Header（使用 API Key）</option>
                  <option value="none">无鉴权</option>
                  <option value="oauth">OAuth 2.0</option>
                </select>
              </label>
              <label v-if="form.authType === 'header'" class="mcp-sec__field">
                <span>Header 名称</span>
                <input v-model="form.headerName" class="mk-input" type="text" placeholder="X-API-Key" />
              </label>
            </div>
            <template v-if="form.authType === 'oauth'">
              <div class="mcp-sec__row">
                <label v-for="field in MCP_OAUTH_FIELDS" :key="field.key" class="mcp-sec__field">
                  <span>{{ field.label }}</span>
                  <input v-model="form[field.key]" class="mk-input" type="text" :placeholder="field.placeholder" />
                </label>
                <label class="mcp-sec__field">
                  <span>刷新提前量 refreshSkewSeconds（0–3600）</span>
                  <input v-model="form.refreshSkewSeconds" class="mk-input" type="number" min="0" max="3600" step="1" placeholder="可选" />
                </label>
              </div>
              <div class="mcp-sec__row">
                <label v-for="secret in MCP_OAUTH_SECRETS" :key="secret.key" class="mcp-sec__field">
                  <span>{{ secret.label }}</span>
                  <input
                    v-model="form[secret.key]"
                    class="mk-input"
                    type="password"
                    autocomplete="new-password"
                    :disabled="form[secret.clear]"
                    :placeholder="form[secret.flag] ? '已保存，留空保持不变' : '可选（三选一）'"
                  />
                </label>
              </div>
              <div v-if="editingId" class="mcp-sec__checks">
                <label v-for="secret in MCP_OAUTH_SECRETS" v-show="form[secret.flag]" :key="secret.key">
                  <input v-model="form[secret.clear]" type="checkbox" /> 清除已保存的 {{ secret.label }}
                </label>
              </div>
              <p class="mcp-sec__hint">
                已保存的 OAuth 密钥不回显：留空保持、填写覆盖、勾选清除传空串；clientSecret / refreshToken / accessToken 至少需一个可用。
              </p>
            </template>
          </div>
          <p v-if="displayError" class="mcp-sec__form-error" role="alert">{{ displayError }}</p>
          <div class="mk-modal__foot mcp-sec__foot">
            <button type="button" class="mk-btn mk-btn--sm" @click="emit('close')">取消</button>
            <button type="submit" class="mk-btn mk-btn--sm mk-btn--primary" :disabled="saving">
              {{ saving ? '保存中…' : '保存' }}
            </button>
          </div>
        </form>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import type { McpToolItem, McpToolWritePayload } from '@wenflow/contracts'
import {
  MCP_OAUTH_FIELDS,
  MCP_OAUTH_SECRETS,
  MCP_RUNTIME_NUMBER_FIELDS,
  buildMcpToolPayload,
  createInitialMcpToolForm,
  formFromMcpTool,
  parseAllowedTools,
  type McpToolFormState,
} from './mcpToolForm'

const props = defineProps<{
  /** null = 新增；否则为当前编辑的工具 */
  tool: McpToolItem | null
  saving: boolean
  /** 父组件提交 API 失败时的错误文案 */
  error: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'submit', payload: McpToolWritePayload, id: string): void
}>()

const form = reactive<McpToolFormState>(props.tool ? formFromMcpTool(props.tool) : createInitialMcpToolForm())
const localError = ref('')
const editingId = computed(() => props.tool?.id || '')
const editingHasKey = computed(() => Boolean(props.tool?.hasApiKey))
const isMcp = computed(() => form.transport === 'mcp')
const isStdio = computed(() => isMcp.value && form.mcpTransport === 'stdio')
const allowedToolsList = computed(() => parseAllowedTools(form.allowedTools))
const displayError = computed(() => localError.value || props.error)

function submit(): void {
  if (props.saving) return
  localError.value = ''
  try {
    const editing = Boolean(props.tool)
    const payload = buildMcpToolPayload(form, editing)
    emit('submit', payload, editing ? props.tool!.id : form.id.trim())
  } catch (error) {
    localError.value = error instanceof Error ? error.message : '保存失败'
  }
}
</script>

<style scoped>
.mcp-sec__form { display: flex; flex-direction: column; gap: 10px; }
.mcp-sec__field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.mcp-sec__checks { display: flex; gap: 16px; flex-wrap: wrap; font-size: 13px; }
.mcp-sec__check-line { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.mcp-sec__row { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; }
.mcp-sec__textarea { min-height: 56px; resize: vertical; font-family: inherit; }
.mcp-sec__hint { margin: 0; font-size: 11px; color: var(--mk-text-muted, #6b7280); }
.mcp-sec__hint--warn { color: var(--mk-warning, #b45309); }
.mcp-sec__section { display: flex; flex-direction: column; gap: 8px; padding-top: 6px; border-top: 1px dashed var(--mk-border, #e5e7eb); }
.mcp-sec__section-title { margin: 0; font-size: 12px; font-weight: 600; }
.mcp-sec__form-error { margin: 0; font-size: 12px; color: var(--mk-danger, #b91c1c); }
.mcp-sec__foot { display: flex; justify-content: flex-end; gap: 8px; padding-top: 8px; }
</style>
