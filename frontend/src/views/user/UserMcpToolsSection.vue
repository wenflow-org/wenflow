<template>
  <!-- 我的 MCP 工具（独立于自定义 API 的加载状态；2026-11-08 随模型接入一并隐藏） -->
  <article class="uc-card">
    <div class="uc-card__head">
      <div>
        <h3>我的 MCP 工具</h3>
        <p>接入你自己的 MCP 服务或 HTTP 工具，供学习对话按需调用</p>
      </div>
      <button type="button" class="uc-btn uc-btn--primary" @click="openMcpCreate">新增工具</button>
    </div>

    <div v-if="mcpError" class="uc-errorbar" role="alert">
      {{ mcpError }}
      <button type="button" class="uc-errorbar__retry" @click="loadMcpConfig">重新加载</button>
    </div>
    <div v-else-if="mcpLoading" class="uc-loading">
      <span class="uc-spinner"></span>
      加载 MCP 工具…
    </div>
    <p v-else-if="!mcpTools.length" class="mcp-empty">
      还没有配置 MCP 工具。
    </p>
    <ul v-else class="mcp-list">
      <li v-for="t in mcpTools" :key="t.id" class="mcp-item">
        <span class="mcp-item__kind" :class="{ 'is-mcp': t.transport === 'mcp' }">
          {{ t.transport === 'mcp' ? 'MCP' : 'HTTP' }}
        </span>
        <div class="mcp-item__main">
          <strong>{{ t.name }}</strong>
          <span class="mcp-item__sub" :title="t.endpoint">{{ t.id }} · {{ t.endpoint }}</span>
        </div>
        <span class="uc-badge" :class="t.enabled ? 'uc-badge--ok' : 'uc-badge--muted'">
          {{ t.enabled ? '启用' : '停用' }}
        </span>
        <input
          v-if="t.transport === 'mcp'"
          v-model="mcpToolName[t.id]"
          class="uc-field__input mcp-item__toolname"
          placeholder="工具名，如 search"
          :disabled="mcpTestingId === t.id"
          @input="clearMcpToolHint(t.id)"
        />
        <div class="mcp-item__actions">
          <button type="button" class="uc-btn" :disabled="mcpTestingId === t.id" @click="testMcpTool(t)">
            {{ mcpTestingId === t.id ? '测试中…' : '测试' }}
          </button>
          <button type="button" class="uc-btn" :disabled="mcpSaving" @click="openMcpEdit(t)">编辑</button>
          <button type="button" class="uc-btn uc-btn--danger" :disabled="mcpSaving" @click="removeMcpTool(t)">删除</button>
        </div>
        <p v-if="mcpToolHints[t.id]" class="mcp-item__hint" role="status">{{ mcpToolHints[t.id] }}</p>
      </li>
    </ul>

    <!-- 新增 / 编辑表单 -->
    <div v-if="mcpFormOpen" class="mcp-form">
      <div class="api-form__grid">
        <label class="uc-field">
          <span class="uc-field__label">ID</span>
          <input v-model="mcpForm.id" class="uc-field__input" placeholder="如 my-search" :disabled="!!mcpEditingId" />
        </label>
        <label class="uc-field">
          <span class="uc-field__label">名称</span>
          <input v-model="mcpForm.name" class="uc-field__input" placeholder="如 我的搜索服务" />
        </label>
      </div>
      <div class="api-form__grid">
        <label class="uc-field">
          <span class="uc-field__label">连接方式</span>
          <MkSelect
            v-model="mcpForm.transport"
            :options="MCP_TRANSPORT_OPTIONS"
            aria-label="连接方式"
            block
          />
        </label>
        <label class="uc-field">
          <span class="uc-field__label">状态</span>
          <MkSelect
            v-model="mcpForm.enabled"
            :options="MCP_ENABLED_OPTIONS"
            aria-label="状态"
            block
          />
        </label>
      </div>
      <label class="uc-field">
        <span class="uc-field__label">{{ mcpForm.transport === 'mcp' ? 'MCP 服务地址' : 'Endpoint' }}</span>
        <input
          v-model="mcpForm.endpoint"
          class="uc-field__input"
          :placeholder="mcpForm.transport === 'mcp' ? 'https://…/mcp' : 'https://…'"
        />
      </label>
      <label class="uc-field">
        <span class="uc-field__label" title="选填">API Key</span>
        <input
          v-model="mcpForm.apiKey"
          type="password"
          class="uc-field__input"
          :placeholder="mcpFormHadKey ? SAVED_KEY_HINT : '如 sk-…'"
        />
      </label>
      <p v-if="mcpForm.transport === 'mcp'" class="mcp-hint">
        <!-- 「由服务端 tools/list 自动发现」是实现机制，删；但「无需逐个登记」是用户要不要干活的
             结论，不能一起删——否则下面那个 &lt;toolName&gt; 会让人以为得自己把每个工具都填进来。 -->
        无需逐个登记工具；测试与调用时以 <code>{{ mcpForm.id || 'id' }}:&lt;toolName&gt;</code> 寻址。
      </p>
      <div class="action-buttons">
        <button type="button" class="uc-btn uc-btn--primary" :disabled="mcpSaving" @click="saveMcpTool">
          {{ mcpSaving ? '保存中…' : '保存' }}
        </button>
        <button type="button" class="uc-btn" :disabled="mcpSaving" @click="mcpFormOpen = false">取消</button>
      </div>
    </div>
  </article>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import MkSelect from '@/components/mk/MkSelect.vue';
import { askConfirm, doneConfirm, failConfirm } from '@/views/admin/useConfirm';
import { toast } from '../../utils/toast';
import {
  executeMcpTool,
  getUserMcpConfig,
  updateUserMcpConfig,
  type UserMcpToolConfig
} from '@/api/userCustom';
import { isValidEndpoint, SAVED_KEY_HINT, settingsErrorText } from './settings-shared';

/** 与后端 MCP_TOOL_ID_PATTERN 对齐 */
const MCP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

const mcpTools = ref<UserMcpToolConfig[]>([]);
const mcpLoading = ref(false);
const mcpSaving = ref(false);
const mcpError = ref('');
const mcpFormOpen = ref(false);
const mcpEditingId = ref('');
const mcpFormHadKey = ref(false);
const mcpTestingId = ref('');
/** 每个 MCP server 的测试工具名（用于拼 serverId:toolName 寻址） */
const mcpToolName = reactive<Record<string, string>>({});
/** D5-08：执行失败时展示后端透传的可用工具清单（按工具 ID 记录，重新测试/改工具名时清除） */
const mcpToolHints = reactive<Record<string, string>>({});
/* MCP 表单下拉选项（2026-10-27 原生 select → MkSelect 自绘弹层），文案与原 option 逐字一致 */
const MCP_TRANSPORT_OPTIONS: ReadonlyArray<{ value: 'http' | 'mcp'; label: string }> = [
  { value: 'http', label: 'HTTP 接口' },
  { value: 'mcp', label: 'MCP 服务' },
];
const MCP_ENABLED_OPTIONS: ReadonlyArray<{ value: boolean; label: string }> = [
  { value: true, label: '启用' },
  { value: false, label: '停用' },
];
const mcpForm = reactive({
  id: '',
  name: '',
  transport: 'http' as 'http' | 'mcp',
  endpoint: '',
  apiKey: '',
  enabled: true,
});

/* 是否展示本区由 Settings.vue 的 SHOW_MCP_TOOLS v-if 控制：仅翻开时挂载并加载 */
onMounted(() => {
  void loadMcpConfig();
});

const clearMcpToolHint = (id: string) => {
  delete mcpToolHints[id];
};

/** 兼容 http 客户端归一化后的 error.details 与原始 axios 错误体，只展示 toolId 清单 */
const readAvailableMcpToolIds = (error: unknown): string[] => {
  const e = error as {
    details?: { availableTools?: unknown };
    response?: { data?: { error?: { details?: { availableTools?: unknown } } } };
  } | null | undefined;
  const raw = e?.details?.availableTools ?? e?.response?.data?.error?.details?.availableTools;
  if (!Array.isArray(raw)) return [];
  const ids: string[] = [];
  for (const item of raw) {
    const toolId = typeof item === 'string' ? item : (item as { toolId?: unknown } | null)?.toolId;
    if (typeof toolId !== 'string') continue;
    const trimmed = toolId.trim();
    if (!trimmed || ids.includes(trimmed)) continue;
    ids.push(trimmed);
    if (ids.length >= 20) break;
  }
  return ids;
};

const loadMcpConfig = async () => {
  mcpLoading.value = true;
  mcpError.value = '';
  try {
    const res = await getUserMcpConfig();
    const data = res.data?.data ?? res.data ?? {};
    mcpTools.value = Array.isArray(data.tools) ? data.tools : [];
  } catch {
    mcpError.value = '无法读取 MCP 配置，请检查网络或服务状态。';
  } finally {
    mcpLoading.value = false;
  }
};

const openMcpCreate = () => {
  mcpEditingId.value = '';
  mcpFormHadKey.value = false;
  Object.assign(mcpForm, { id: '', name: '', transport: 'http', endpoint: '', apiKey: '', enabled: true });
  mcpFormOpen.value = true;
};

const openMcpEdit = (tool: UserMcpToolConfig) => {
  mcpEditingId.value = tool.id;
  mcpFormHadKey.value = Boolean(tool.apiKeyConfigured);
  Object.assign(mcpForm, {
    id: tool.id,
    name: tool.name || tool.id,
    transport: (tool.transport || 'http') as 'http' | 'mcp',
    endpoint: tool.endpoint || '',
    apiKey: '',
    enabled: tool.enabled !== false,
  });
  mcpFormOpen.value = true;
};

/** 新增或更新单个工具：读改写整表 tools（后端按 id 保留未回传的 apiKey） */
const saveMcpTool = async () => {
  const id = mcpForm.id.trim().toLowerCase();
  const name = mcpForm.name.trim();
  const endpoint = mcpForm.endpoint.trim();

  if (!id) return toast.warning('请填写工具 ID');
  if (!MCP_ID_PATTERN.test(id)) return toast.warning('工具 ID 仅允许字母数字与 . _ : -');
  if (!name) return toast.warning('请填写名称');
  if (!endpoint) return toast.warning('请填写 Endpoint');
  if (!isValidEndpoint(endpoint)) return toast.warning('Endpoint 格式不正确，请输入以 http:// 或 https:// 开头的 URL');

  // 编辑时 id 不可改，存在即为「更新」；新增时重复 id 才是冲突
  const isEditing = Boolean(mcpEditingId.value);
  const exists = mcpTools.value.some((t) => t.id.toLowerCase() === id);
  if (!isEditing && exists) {
    return toast.warning(`工具 ${id} 已存在`);
  }

  const next: UserMcpToolConfig = {
    id,
    name,
    description: '',
    type: mcpForm.transport === 'mcp' ? 'mcp' : 'remote',
    transport: mcpForm.transport,
    endpoint,
    enabled: mcpForm.enabled,
    ...(mcpForm.apiKey ? { apiKey: mcpForm.apiKey } : {}),
  };

  const tools = exists
    ? mcpTools.value.map((t) => (t.id.toLowerCase() === id ? { ...t, ...next } : t))
    : [...mcpTools.value, next];

  mcpSaving.value = true;
  try {
    await updateUserMcpConfig({ tools });
    await loadMcpConfig();
    mcpFormOpen.value = false;
    toast.success(exists ? 'MCP 工具已更新' : 'MCP 工具已新增');
  } catch (error) {
    toast.error(`保存失败：${settingsErrorText(error)}`);
  } finally {
    mcpSaving.value = false;
  }
};

const removeMcpTool = async (tool: UserMcpToolConfig) => {
  const ok = await askConfirm({
    title: '删除 MCP 工具',
    message: `确认删除「${tool.name}」（${tool.id}）？删除后对话将无法再调用它。`,
    confirmText: '删除',
    danger: true,
    busy: true
  });
  if (!ok) return;

  mcpSaving.value = true;
  try {
    const tools = mcpTools.value.filter((t) => t.id.toLowerCase() !== tool.id.toLowerCase());
    await updateUserMcpConfig({ tools });
    await loadMcpConfig();
    toast.success('MCP 工具已删除');
    doneConfirm();
  } catch (error) {
    toast.error(`删除失败：${settingsErrorText(error)}`);
    failConfirm();
  } finally {
    mcpSaving.value = false;
  }
};

/** 测试：HTTP 直接执行；MCP 需带工具名，以 id:toolName 寻址 */
const testMcpTool = async (tool: UserMcpToolConfig) => {
  let callId = tool.id;
  if (tool.transport === 'mcp') {
    const toolName = (mcpToolName[tool.id] || '').trim();
    if (!toolName) return toast.warning('请先填写该 MCP 服务的工具名');
    callId = `${tool.id}:${toolName}`;
  }

  mcpTestingId.value = tool.id;
  clearMcpToolHint(tool.id);
  try {
    const res = await executeMcpTool(callId, {});
    const data = res.data?.data ?? res.data;
    const preview = typeof data === 'string' ? data.slice(0, 80) : JSON.stringify(data).slice(0, 80);
    toast.success(`调用成功：${preview || '（空返回）'}`);
  } catch (error) {
    const available = readAvailableMcpToolIds(error);
    if (available.length) {
      const list = available.join('、');
      mcpToolHints[tool.id] = `可用工具：${list}`;
      toast.error(`调用失败：${settingsErrorText(error)}；可用工具：${list}`);
    } else {
      toast.error(`调用失败：${settingsErrorText(error)}`);
    }
  } finally {
    mcpTestingId.value = '';
  }
};
</script>

<style scoped src="./UserMcpToolsSection.css"></style>
