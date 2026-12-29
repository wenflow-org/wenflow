<template>
  <!-- P2-32（设计评审 4.2）：页名「设置」由顶栏承载（meta.title 同步改名，名实相符——
       页内容含密码/注销/MCP）；「API 接入」降为第一个分区的 H3 名 -->
  <CapabilityShell title="设置">
    <div class="user-settings-page">
      <!-- 状态条（P3-45，设计评审）：撤「已启用/未启用」徽章——标题是唯一状态句。
           开关绑的是 apiConfig.enabled（自定义模型服务是否启用），标签必须写明它真正控制的对象，
           不再用裸「启用/禁用」贴在标题右侧（会被读成「内置模型服务 禁用」）——走查 2026-10-08 #10。
           2026-11-04 走查：标签再挂「：开/关」是把标题已说的状态复述第二遍（同屏重复），
           故标签只留对象名，开合由开关轨道本身表达——状态句仍只由标题一处承载。 -->
      <!-- 2026-11-08 产品裁决：模型接入是平台级配置（管理台「模型与接入」统一管），
           学员侧暂不开放——状态开关 / API 接入 / MCP 工具三块整体隐藏。
           代码与流程保留（本批刚对齐过管理台口径），翻开下面两个开关即整块回来；
           隐藏期间不发起 api-config / mcp 的加载请求。 -->
      <div v-if="SHOW_CUSTOM_MODEL_API" class="settings-status">
        <div class="settings-status__left">
          <div>
            <strong>{{ apiConfig.enabled ? '自定义模型服务已启用' : '内置模型服务已启用' }}</strong>
            <p>对话模型 {{ apiConfig.chatModel || 'deepseek-v4.1-flash' }} · 推理模型 {{ apiConfig.reasoningModel || 'deepseek-v4.1-flash' }}</p>
          </div>
        </div>
        <label class="uc-switch" :class="{ 'uc-switch--off': !apiConfig.enabled }">
          <input
            ref="enabledSwitchEl"
            type="checkbox"
            v-model="apiConfig.enabled"
            :disabled="busy"
            @change="handleEnabledChange"
          />
          <span class="uc-switch__track"></span>
          <span class="uc-switch__label">自定义模型服务</span>
        </label>
      </div>

      <div v-if="SHOW_CUSTOM_MODEL_API && loadError" class="uc-errorbar" role="alert">
        {{ loadError }}
        <button type="button" class="uc-errorbar__retry" @click="loadApiConfig">重新加载</button>
      </div>

      <div v-if="SHOW_CUSTOM_MODEL_API && loading" class="uc-card">
        <div class="uc-loading">
          <span class="uc-spinner"></span>
          加载配置…
        </div>
      </div>

      <div v-else-if="SHOW_CUSTOM_MODEL_API && !loadError" class="settings-cols" :class="{ 'settings-cols--off': !apiConfig.enabled }">
        <!-- 左：配置表单（关闭态只显示一张紧凑说明卡 + 「展开配置」；展开后仍可先填端点/密钥再开开关） -->
        <article class="uc-card" :class="{ 'settings-off': !apiConfig.enabled }">
          <div class="uc-card__head">
            <div>
              <!-- P2-32：页名改「设置」后，「API 接入」降为第一个分区的 H3 名 -->
              <h3>API 接入</h3>
              <p>填写兼容 OpenAI 协议的自定义模型端点</p>
            </div>
            <button
              v-if="!apiConfig.enabled"
              type="button"
              class="uc-btn uc-btn--sm"
              @click="settingsFormOpen = !settingsFormOpen"
            >{{ settingsFormOpen ? '收起配置' : '展开配置' }}</button>
          </div>
          <p v-if="!apiConfig.enabled" class="settings-off__hint">
            当前使用内置模型服务，无需填写端点或密钥。
            <!-- 收起态摘要（对齐管理台「服务连接」折叠口径）：已保存过端点时把事实亮出来，
                 不让「内置模式」读成「我之前配的全丢了」 -->
            <template v-if="apiConfig.endpoint">
              已保存端点 <b>{{ apiConfig.endpoint }}</b>（{{ hasSavedApiKey ? '密钥已配置' : '未配置密钥' }}）。
            </template>
          </p>
          <div v-show="apiConfig.enabled || settingsFormOpen" class="api-form">
            <label class="uc-field">
              <span class="uc-field__label">端点</span>
              <input v-model="apiConfig.endpoint" class="uc-field__input" placeholder="例如 https://api.openai.com/v1" :disabled="busy" />
            </label>

            <label class="uc-field">
              <span class="uc-field__label">API Key</span>
              <div class="uc-field__pwd">
                <input
                  v-model="apiConfig.apiKey"
                  :type="showKey ? 'text' : 'password'"
                  class="uc-field__input"
                  :placeholder="hasSavedApiKey ? SAVED_KEY_HINT : '例如 sk-xxxxxxxx'"
                  :disabled="busy"
                />
                <button type="button" class="uc-field__eye" @click="showKey = !showKey" :aria-label="showKey ? '隐藏密钥' : '显示密钥'">
                  {{ showKey ? '隐藏' : '显示' }}
                </button>
              </div>
            </label>

            <div class="api-form__grid">
              <label class="uc-field">
                <span class="uc-field__label">对话模型</span>
                <MkModelPicker
                  v-model="apiConfig.chatModel"
                  :options="modelPickerOptions"
                  compact
                  allow-custom
                  aria-label="对话模型"
                  placeholder="deepseek-v4.1-flash"
                  :disabled="busy"
                />
              </label>
              <label class="uc-field">
                <span class="uc-field__label">推理模型</span>
                <MkModelPicker
                  v-model="apiConfig.reasoningModel"
                  :options="modelPickerOptions"
                  compact
                  allow-custom
                  aria-label="推理模型"
                  placeholder="deepseek-v4.1-flash"
                  :disabled="busy"
                />
              </label>
            </div>
            <div v-if="modelOptions.length" class="model-options-hint">
              来自端点的可用模型：<span v-for="m in modelOptions.slice(0, 6)" :key="m" class="model-chip">{{ m }}</span>
              <span v-if="modelOptions.length > 6" class="model-more">等 {{ modelOptions.length }} 个</span>
            </div>

            <div class="action-buttons">
              <button type="button" class="uc-btn" :disabled="busy" @click="testConnection">
                {{ testing ? '测试中…' : '测试连接' }}
              </button>
              <button
                type="button"
                class="uc-btn"
                :disabled="busy"
                :title="formDirty ? '拉取可用模型并保存配置' : '拉取可用模型（有改动会一并保存）'"
                @click="loadModels"
              >
                {{ loadingModels ? '获取中…' : '获取模型' }}
              </button>
              <!-- 保存常驻（对齐管理台口径）：无改动时也在、只是禁用——「脏了才出现」
                   会让人以为这段表单根本不能保存（管理台 2026-11-07 同判例） -->
              <button
                type="button"
                class="uc-btn uc-btn--primary"
                :disabled="busy || !formDirty"
                :title="formDirty ? '保存端点、密钥与模型选择' : '没有未保存的改动'"
                @click="saveApiConfig()"
              >
                {{ saving ? '保存中…' : '保存配置' }}
              </button>
              <button v-if="apiConfig.enabled" type="button" class="uc-btn uc-btn--danger" :disabled="busy" @click="disableConfig">
                {{ disabling ? '禁用中…' : '禁用' }}
              </button>
            </div>
          </div>
        </article>

        <!-- 右：说明卡（仅自定义服务开启时显示，关闭态只留一张紧凑说明） -->
        <aside v-if="apiConfig.enabled" class="settings-side">
          <article class="uc-card">
            <div class="uc-card__head">
              <div>
                <h3>什么是自定义 API？</h3>
              </div>
            </div>
            <ul class="help-list">
              <li><strong>自带模型服务</strong><span>接入你自己购买的模型服务（DeepSeek / OpenAI / 兼容端点），学习对话将使用你的模型</span></li>
              <li><strong>内置模型</strong><span>不配置时使用内置模型</span></li>
              <li><strong>密钥安全</strong><span>API Key 加密存储，仅用于平台调用你的模型服务</span></li>
            </ul>
            <div class="help-tip">
              需要帮助？先核对端点与 API Key 是否正确。
            </div>
          </article>
        </aside>
      </div>

      <!-- 账号安全（2026-09-30 自 Profile.vue 账户段整体迁入）：
           原型账户段（index.html 2038-2069）只有 资料卡 + 3 KPI + 快捷入口，
           「修改密码 / 注销账号」两张双栏卡属设置页职责，迁到这里与 API 接入、MCP 并列成区。
           双栏沿用 .settings-cols 的栅格与断点，仅覆写 align-items 让两卡等高（改密按钮贴底）。 -->
      <h2 class="settings-sec__title">账号安全</h2>
      <div class="settings-cols settings-cols--security">
        <form class="uc-card uc-card--pwd" novalidate aria-labelledby="pwd-title" @submit.prevent="handleChangePassword">
          <div class="uc-card__head">
            <div>
              <h3 id="pwd-title">修改密码</h3>
              <!-- 原「定期更换密码，保障账号安全」是无信息量泛化提示（走查 2026-09-27），删 -->
            </div>
          </div>
          <div class="pwd-grid">
            <label class="uc-field pwd-field pwd-field--wide" for="pwd-old">
              <span class="uc-field__label">当前密码</span>
              <div class="uc-field__pwd">
                <input
                  id="pwd-old" name="oldPassword" ref="pwdOldEl" v-model="pwdForm.oldPassword"
                  :type="showPwd.old ? 'text' : 'password'"
                  class="uc-field__input"
                  autocomplete="current-password"
                  placeholder="输入当前密码"
                  :aria-invalid="!!pwdErrors.old"
                  :aria-describedby="pwdErrors.old ? 'pwd-old-error' : undefined"
                  @input="clearPwdError('old')"
                  @keydown.enter.prevent="handleChangePassword"
                />
                <button
                  type="button"
                  class="uc-field__eye"
                  :aria-label="showPwd.old ? '隐藏当前密码' : '显示当前密码'"
                  @click="showPwd.old = !showPwd.old"
                >{{ showPwd.old ? '隐藏' : '显示' }}</button>
              </div>
              <span v-if="pwdErrors.old" id="pwd-old-error" class="uc-field__error" role="alert">{{ pwdErrors.old }}</span>
            </label>
            <label class="uc-field pwd-field" for="pwd-new">
              <span class="uc-field__label">新密码</span>
              <div class="uc-field__pwd">
                <input
                  id="pwd-new" name="newPassword" ref="pwdNewEl" v-model="pwdForm.newPassword"
                  :type="showPwd.new ? 'text' : 'password'"
                  class="uc-field__input"
                  autocomplete="new-password"
                  placeholder="输入新密码"
                  :aria-invalid="!!pwdErrors.new"
                  :aria-describedby="pwdErrors.new ? 'pwd-new-error' : 'pwd-rule'"
                  @input="onPwdInput('new')"
                  @keydown.enter.prevent="handleChangePassword"
                />
                <button
                  type="button"
                  class="uc-field__eye"
                  :aria-label="showPwd.new ? '隐藏新密码' : '显示新密码'"
                  @click="showPwd.new = !showPwd.new"
                >{{ showPwd.new ? '隐藏' : '显示' }}</button>
              </div>
              <span v-if="pwdErrors.new" id="pwd-new-error" class="uc-field__error" role="alert">{{ pwdErrors.new }}</span>
            </label>
            <label class="uc-field pwd-field" for="pwd-confirm">
              <span class="uc-field__label">确认新密码</span>
              <div class="uc-field__pwd">
                <input
                  id="pwd-confirm" name="confirmPassword" ref="pwdConfirmEl" v-model="pwdForm.confirmPassword"
                  :type="showPwd.confirm ? 'text' : 'password'"
                  class="uc-field__input"
                  autocomplete="new-password"
                  placeholder="再输入一次"
                  :aria-invalid="!!pwdErrors.confirm"
                  :aria-describedby="pwdErrors.confirm ? 'pwd-confirm-error' : undefined"
                  @input="onPwdInput('confirm')"
                  @keydown.enter.prevent="handleChangePassword"
                />
                <button
                  type="button"
                  class="uc-field__eye"
                  :aria-label="showPwd.confirm ? '隐藏确认密码' : '显示确认密码'"
                  @click="showPwd.confirm = !showPwd.confirm"
                >{{ showPwd.confirm ? '隐藏' : '显示' }}</button>
              </div>
              <span v-if="pwdErrors.confirm" id="pwd-confirm-error" class="uc-field__error" role="alert">{{ pwdErrors.confirm }}</span>
            </label>
          </div>
          <p id="pwd-rule" class="pwd-rule">新密码至少 8 位，并同时包含字母和数字。</p>
          <p v-if="pwdErrors.general" class="uc-field__error" role="alert">{{ pwdErrors.general }}</p>
          <div class="uc-card__foot">
            <button
              type="submit"
              class="uc-btn uc-btn--primary"
              :disabled="!pwdCanSubmit || pwdSubmitting"
              :title="pwdCanSubmit ? '保存新密码' : '请填写当前密码，并设置至少 8 位的新密码'"
            >
              {{ pwdSubmitting ? '修改中…' : '修改密码' }}
            </button>
          </div>
        </form>

        <!-- 危险操作：注销 -->
        <form class="uc-card uc-card--danger" aria-labelledby="danger-title" aria-describedby="danger-desc" novalidate @submit.prevent="handleDeactivate">
          <div class="uc-card__head">
            <div>
              <h3 id="danger-title">停用账号 <span class="danger-tag">可联系管理员恢复</span></h3>
              <p id="danger-desc">停用后无法登录，数据保留；恢复请联系 <a href="mailto:admin@wenflow.local" class="danger-contact">admin@wenflow.local</a>。</p>
            </div>
          </div>
          <div class="danger-form">
            <div class="uc-field__pwd danger-form__pwd">
              <label class="visually-hidden" for="deactivate-password">当前密码（确认停用）</label>
              <input
                id="deactivate-password" name="deactivatePassword" v-model="deactivatePassword"
                :type="showDeactivatePwd ? 'text' : 'password'"
                class="uc-field__input"
                placeholder="输入当前密码确认停用"
                aria-label="当前密码（确认停用）"
                :disabled="deactivating" autocomplete="current-password"
                @keydown.enter.prevent="handleDeactivate"
              />
              <button type="button" class="uc-field__eye" :aria-label="showDeactivatePwd ? '隐藏停用确认密码' : '显示停用确认密码'" :title="showDeactivatePwd ? '隐藏停用确认密码' : '显示停用确认密码'" @click="showDeactivatePwd = !showDeactivatePwd">{{ showDeactivatePwd ? '隐藏' : '显示' }}</button>
            </div>
            <button
              type="submit"
              class="uc-btn uc-btn--danger"
              :disabled="!deactivatePassword || deactivating"
              :title="deactivatePassword ? '停用此账号（可联系管理员恢复）' : '输入当前密码后可停用'"
            >
              {{ deactivating ? '停用中…' : '停用账号' }}
            </button>
          </div>
        </form>
      </div>

      <!-- 我的 MCP 工具（独立于自定义 API 的加载状态；2026-11-08 随模型接入一并隐藏） -->
      <article v-if="SHOW_MCP_TOOLS" class="uc-card">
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
    </div>
  </CapabilityShell>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import CapabilityShell from '@/components/user/CapabilityShell.vue';
import MkModelPicker from '@/components/mk/MkModelPicker.vue';
import MkSelect from '@/components/mk/MkSelect.vue';
import { askConfirm, doneConfirm, failConfirm } from '@/views/admin/useConfirm';
import { toast } from '../../utils/toast';
import request from '@/utils/api';
import { useUserStore } from '@/stores/user';
import {
  disableUserApiConfig,
  executeMcpTool,
  fetchApiModels,
  getUserApiConfig,
  getUserMcpConfig,
  testApiConnection,
  updateUserApiConfig,
  updateUserMcpConfig,
  type UserMcpToolConfig
} from '@/api/userCustom';
import '@/components/user/uc.css';

/* API Key 表单与 MCP 表单、两套校验路径共用同一句提示，收成单源避免改一处漏一处 */
const SAVED_KEY_HINT = '已保存，留空继续使用';
const ENDPOINT_FORMAT_MSG = '模型端点格式不正确，请输入以 http:// 或 https:// 开头的 URL';
const API_KEY_REQUIRED_MSG = '请先填写 API Key';

/* 2026-11-08 产品裁决：模型接入是平台级配置（管理台「模型与接入」统一管），学员侧
   暂不开放——状态开关 / API 接入 / MCP 三块模板已挂 v-if 整体隐藏，这里只控制
   「隐藏期间不发配置请求」。代码与流程本批刚对齐过管理台口径，翻开即整块回来。
   开关收在 settings-features.ts（测试可 mock 翻开跑行为回归），两个开关独立。 */
import { SHOW_CUSTOM_MODEL_API, SHOW_MCP_TOOLS } from './settings-features';

const saving = ref(false);
const testing = ref(false);
const loading = ref(false);
const loadError = ref('');
const disabling = ref(false);
const hasSavedApiKey = ref(false);
const showKey = ref(false);
/** 关闭态下用户主动展开配置表单（默认保持单卡紧凑） */
const settingsFormOpen = ref(false);
const loadingModels = ref(false);
const modelOptions = ref<string[]>([]);
/** 端点返回的模型 id → MkModelPicker 候选（2026-10-27 取代原生 datalist 弹层） */
const modelPickerOptions = computed(() => modelOptions.value.map((m) => ({ value: m, label: m })));
const busy = computed(() => loading.value || saving.value || testing.value || disabling.value || loadingModels.value);
/** 开关原生元素：拒绝启用/保存失败时要显式回写 checked——
    模型值 false→false 时 Vue 不会重绘，DOM 会停在用户点出来的「开」 */
const enabledSwitchEl = ref<HTMLInputElement | null>(null);

// 单配置模式
const apiConfig = reactive({
  enabled: false,
  endpoint: '',
  apiKey: '',
  chatModel: 'deepseek-v4.1-flash',
  reasoningModel: 'deepseek-v4.1-flash',
});

onMounted(async () => {
  /* 两块隐藏期间不白发起配置请求（后端照常可用，翻开开关即恢复加载） */
  const jobs: Array<Promise<void>> = [];
  if (SHOW_CUSTOM_MODEL_API) jobs.push(loadApiConfig());
  if (SHOW_MCP_TOOLS) jobs.push(loadMcpConfig());
  await Promise.all(jobs);
  /* 2026-12-21 R11：进入页面不再自动聚焦「当前密码」。此前 onMounted 直接 focus，
     切进设置页就抢走焦点（顶栏/读屏/鼠标用户都被打断）；只有用户点「更新密码」
     触发表单校验失败时，才把焦点送到对应出错字段（见 handleChangePassword）。 */
});

const loadApiConfig = async () => {
  loading.value = true;
  loadError.value = '';
  try {
    const res = await getUserApiConfig();
    const data = res.data;
    apiConfig.enabled = data.enabled || false;
    apiConfig.endpoint = data.endpoint || '';
    apiConfig.apiKey = '';
    hasSavedApiKey.value = !!data.hasApiKey;
    apiConfig.chatModel = data.chatModel || 'deepseek-v4.1-flash';
    apiConfig.reasoningModel = data.reasoningModel || 'deepseek-v4.1-flash';
    snapshotSaved();
  } catch {
    loadError.value = '无法读取已保存的配置，请检查网络或服务状态。';
  } finally {
    loading.value = false;
  }
};

const isValidEndpoint = (endpoint: string) => {
  if (!endpoint) return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

/* ---------- 脏检查（对齐管理台「保存常驻、无改动禁用」口径，2026-11-08） ----------
   快照 = 最近一次落库/载入的服务端现值；输入新 Key 也算改动（留空 = 沿用不算）。 */
const savedSnapshot = ref({ endpoint: '', chatModel: '', reasoningModel: '' });
function snapshotSaved() {
  savedSnapshot.value = {
    endpoint: apiConfig.endpoint,
    chatModel: apiConfig.chatModel,
    reasoningModel: apiConfig.reasoningModel,
  };
}
const formDirty = computed(
  () =>
    apiConfig.endpoint !== savedSnapshot.value.endpoint ||
    apiConfig.chatModel !== savedSnapshot.value.chatModel ||
    apiConfig.reasoningModel !== savedSnapshot.value.reasoningModel ||
    !!apiConfig.apiKey.trim()
);

const testConnection = async () => {
  if (!apiConfig.endpoint) {
    toast.warning('请先填写模型端点');
    return;
  }

  if (!isValidEndpoint(apiConfig.endpoint)) {
    toast.warning(ENDPOINT_FORMAT_MSG);
    return;
  }

  if (!apiConfig.apiKey && !hasSavedApiKey.value) {
    toast.warning(API_KEY_REQUIRED_MSG);
    return;
  }

  testing.value = true;
  try {
    await testApiConnection({
      endpoint: apiConfig.endpoint,
      apiKey: apiConfig.apiKey || undefined,
      model: apiConfig.chatModel,
    });
    toast.success('连接测试成功');
  } catch (error: any) {
    toast.error(`连接失败：${error.message}`);
  } finally {
    testing.value = false;
  }
};

// 获取端点可用模型列表（避免手填模型名）
const loadModels = async () => {
  if (!apiConfig.endpoint) {
    toast.warning('请先填写模型端点');
    return;
  }
  if (!isValidEndpoint(apiConfig.endpoint)) {
    toast.warning('模型端点格式不正确');
    return;
  }
  if (!apiConfig.apiKey && !hasSavedApiKey.value) {
    toast.warning(API_KEY_REQUIRED_MSG);
    return;
  }

  loadingModels.value = true;
  try {
    const res = await fetchApiModels({
      endpoint: apiConfig.endpoint,
      apiKey: apiConfig.apiKey || undefined
    });
    const models = res.data?.models || [];
    modelOptions.value = models;
    // 未填模型时自动填充第一个可用模型，减少手填
    if (!apiConfig.chatModel && models.length) apiConfig.chatModel = models[0];
    if (!apiConfig.reasoningModel && models.length) apiConfig.reasoningModel = models[0];
    /* 获取即保存（对齐管理台口径）：用户流程是「填端点和 Key → 获取模型」，
       这一步本身就是提交点，不该再要求单独点一次「保存配置」。
       保存失败不弹成功——配置没落盘，拉到的模型也用不上。 */
    const saved = await saveApiConfig({ silent: true });
    if (!saved) return;
    toast.success(`已保存配置，获取到 ${models.length} 个可用模型`);
  } catch (error: any) {
    modelOptions.value = [];
    toast.error(error?.message || '获取模型列表失败');
  } finally {
    loadingModels.value = false;
  }
};

const saveApiConfig = async (opts: { silent?: boolean } = {}): Promise<boolean> => {
  if (!apiConfig.endpoint) {
    toast.warning('请先填写模型端点');
    return false;
  }

  if (!isValidEndpoint(apiConfig.endpoint)) {
    toast.warning(ENDPOINT_FORMAT_MSG);
    return false;
  }

  if (apiConfig.enabled && !apiConfig.apiKey && !hasSavedApiKey.value) {
    toast.warning('启用时必须填写 API Key');
    return false;
  }

  saving.value = true;
  try {
    await updateUserApiConfig({
      enabled: apiConfig.enabled,
      endpoint: apiConfig.endpoint,
      apiKey: apiConfig.apiKey || undefined,
      chatModel: apiConfig.chatModel,
      reasoningModel: apiConfig.reasoningModel,
    });

    if (!opts.silent) toast.success('配置已保存');
    if (apiConfig.apiKey) {
      hasSavedApiKey.value = true;
      apiConfig.apiKey = '';
    }
    snapshotSaved();
    return true;
  } catch (error: any) {
    toast.error(`保存失败：${error.message}`);
    return false;
  } finally {
    saving.value = false;
  }
};

const disableConfig = async () => {
  const ok = await askConfirm({
    title: '禁用自定义 API',
    message: '禁用后将立即改用内置模型，已保存的端点和 API Key 会保留。',
    confirmText: '禁用',
    danger: true,
    busy: true
  })
  if (!ok) return
  disabling.value = true;
  try {
    await disableUserApiConfig();
    apiConfig.enabled = false;
    toast.success('已禁用自定义 API，将使用内置模型配置');
    doneConfirm();
  } catch (error: any) {
    apiConfig.enabled = true;
    toast.error(`操作失败：${error.message}`);
    failConfirm();
  } finally {
    disabling.value = false;
  }
};

/** 模型值没有翻转时 Vue 不会重绘 checked（false→false），必须显式把 DOM 拉回模型值 */
const syncSwitchDom = () => {
  if (enabledSwitchEl.value) enabledSwitchEl.value.checked = apiConfig.enabled
}

const handleEnabledChange = () => {
  const enabled = apiConfig.enabled
  if (!enabled) {
    /* 开关 UI 已翻到 false：先回滚为 true 保持「UI=服务端」一致，用户确认禁用后才由
       disableConfig 真正置 false —— 否则取消确认后开关/徽章/服务端三者失同步 */
    apiConfig.enabled = true
    syncSwitchDom()
    void disableConfig();
    return;
  }

  if (!apiConfig.endpoint || !isValidEndpoint(apiConfig.endpoint) || (!hasSavedApiKey.value && !apiConfig.apiKey)) {
    apiConfig.enabled = false;
    syncSwitchDom()
    toast.info('请先填写模型端点和 API Key，保存后再启用');
    return;
  }

  // 启用即保存，避免"界面显示已启用但服务端未生效"的不一致状态
  void saveApiConfig().then((saved) => {
    if (!saved) {
      apiConfig.enabled = false;
      syncSwitchDom()
    }
  });
};

/* ==================== 我的 MCP 工具 ==================== */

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

const errorText = (error: any): string =>
  error?.response?.data?.error?.message || error?.response?.data?.error || error?.message || '未知错误';

const clearMcpToolHint = (id: string) => {
  delete mcpToolHints[id];
};

/** 兼容 http 客户端归一化后的 error.details 与原始 axios 错误体，只展示 toolId 清单 */
const readAvailableMcpToolIds = (error: any): string[] => {
  const raw = error?.details?.availableTools ?? error?.response?.data?.error?.details?.availableTools;
  if (!Array.isArray(raw)) return [];
  const ids: string[] = [];
  for (const item of raw) {
    const toolId = typeof item === 'string' ? item : item?.toolId;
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
  } catch (error: any) {
    toast.error(`保存失败：${errorText(error)}`);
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
  } catch (error: any) {
    toast.error(`删除失败：${errorText(error)}`);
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
  } catch (error: any) {
    const available = readAvailableMcpToolIds(error);
    if (available.length) {
      const list = available.join('、');
      mcpToolHints[tool.id] = `可用工具：${list}`;
      toast.error(`调用失败：${errorText(error)}；可用工具：${list}`);
    } else {
      toast.error(`调用失败：${errorText(error)}`);
    }
  } finally {
    mcpTestingId.value = '';
  }
};
/* ==================== 账号安全（2026-09-30 自 Profile.vue 账户段迁入） ====================
   「修改密码」「注销账号」原是个人中心账户段的两张双栏卡；原型账户段只有
   资料卡 + 3 KPI + 快捷入口（index.html 2038-2069），故整体迁到本页作分区，
   表单校验、确认弹窗与文案保持原样（功能不删只移位）。 */
const router = useRouter();

/** 与原 Profile.vue 的 getErrorMessage 同口径（保留各自的兜底文案） */
const secErrorText = (e: any, fallback: string) =>
  e?.response?.data?.error?.message || e?.response?.data?.error || e?.message || fallback;

const pwdForm = reactive({ oldPassword: '', newPassword: '', confirmPassword: '' });
const pwdSubmitting = ref(false);
const pwdOldEl = ref<HTMLInputElement | null>(null);
const pwdNewEl = ref<HTMLInputElement | null>(null);
const pwdConfirmEl = ref<HTMLInputElement | null>(null);
const showPwd = reactive({ old: false, new: false, confirm: false });
/* 校验错误贴在对应字段下（toast 会把「第几个框错了」这件事说丢，错误一多也留不住）。
   general 只接服务端/网络失败——它无法归因到某个输入框。 */
const pwdErrors = reactive({ old: '', new: '', confirm: '', general: '' });
const pwdCanSubmit = computed(
  () => pwdForm.oldPassword.length > 0 && pwdForm.newPassword.length >= 8 && pwdForm.confirmPassword.length > 0
);

function clearPwdError(field: 'old' | 'new' | 'confirm') {
  pwdErrors[field] = '';
  pwdErrors.general = '';
  if (field === 'new') pwdErrors.confirm = '';
}

function onPwdInput(field: 'new' | 'confirm') {
  clearPwdError(field);
}

const handleChangePassword = async () => {
  if (pwdSubmitting.value) return;
  pwdErrors.old = '';
  pwdErrors.new = '';
  pwdErrors.confirm = '';
  pwdErrors.general = '';

  if (!pwdForm.oldPassword) {
    pwdErrors.old = '请输入当前密码';
    pwdOldEl.value?.focus({ preventScroll: true });
    return;
  }
  if (pwdForm.newPassword.length < 8) {
    pwdErrors.new = '新密码至少 8 位';
    pwdNewEl.value?.focus({ preventScroll: true });
    return;
  }
  if (!/[a-zA-Z]/.test(pwdForm.newPassword) || !/[0-9]/.test(pwdForm.newPassword)) {
    pwdErrors.new = '新密码需同时包含字母和数字';
    pwdNewEl.value?.focus({ preventScroll: true });
    return;
  }
  if (!pwdForm.confirmPassword) {
    pwdErrors.confirm = '请再次输入新密码';
    pwdConfirmEl.value?.focus({ preventScroll: true });
    return;
  }
  if (pwdForm.newPassword !== pwdForm.confirmPassword) {
    pwdErrors.confirm = '两次输入的新密码不一致';
    pwdConfirmEl.value?.focus({ preventScroll: true });
    return;
  }

  pwdSubmitting.value = true;
  try {
    await request.post('/auth/change-password', {
      oldPassword: pwdForm.oldPassword,
      newPassword: pwdForm.newPassword,
    });
    toast.success('密码已更新，下次登录请使用新密码');
    pwdForm.oldPassword = '';
    pwdForm.newPassword = '';
    pwdForm.confirmPassword = '';
    showPwd.old = showPwd.new = showPwd.confirm = false;
  } catch (error: any) {
    // 服务端原因（当前密码错误 / 网络）无法定位到具体字符，但保留在卡内可见，并给读屏播报
    pwdErrors.general = secErrorText(error, '修改失败，请稍后再试');
  } finally {
    pwdSubmitting.value = false;
  }
};

const deactivatePassword = ref(''); const showDeactivatePwd = ref(false);
const deactivating = ref(false);

const handleDeactivate = async () => {
  if (!deactivatePassword.value) {
    toast.error('请输入当前密码以确认停用');
    return;
  }
  const ok = await askConfirm({
    title: '停用账号',
    // 与后端一致：/users/me/deactivate 是软删除（deletedAt + deletedBy），管理员可 restore。
    // 此前写「不可撤销」同时又提示「联系管理员恢复」，两句话互相打脸。
    // 页面卡里已经讲过恢复路径，弹窗只确认这一步，不复读同一句。
    message: '确认停用当前账号？停用后需要管理员操作才能恢复。',
    confirmText: '停用',
    danger: true,
    busy: true,
  });
  if (!ok) return;
  deactivating.value = true;
  try {
    await request.post('/users/me/deactivate', { password: deactivatePassword.value });
    // store 在 handler 里取（不在 setup 取）：本页有挂载回归测试且未装 pinia
    await useUserStore().logout();
    toast.success('账号已停用');
    await router.replace('/login');
    doneConfirm();
  } catch (error: any) {
    toast.error(secErrorText(error, '停用失败，请稍后重试'));
    failConfirm();
  } finally {
    deactivating.value = false;
    deactivatePassword.value = ''; showDeactivatePwd.value = false;
  }
};
</script>

<style scoped>
.user-settings-page {
  display: grid;
  gap: var(--wf-space-4);
  min-width: 0;
  width: 100%;
  max-width: 760px;
  margin-inline: auto;
}
/* P2-32（设计评审 4.2）：移动端顶栏已承载页名（meta.title「设置」），页内 deeptitle H1 同屏复读——
   ≤1023.98px 撤视觉呈现（sr-only 保读屏大纲，对齐壳层 .uc__vh 惯例）；桌面顶栏不显标题，
   deeptitle 仍是唯一可见页名，保留 */
@media (max-width: 1023.98px) {
  :deep(.uc__deeptitle) {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
  }
}

/* 状态条 */
.settings-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-4);
  padding: 14px 18px;
  border: 1px solid var(--line, #e3e9f4);
  border-radius: var(--wf-radius-xl);
  background: var(--surface, #fff);
  flex-wrap: wrap;
}

.settings-status__left {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  min-width: 0;
}

.settings-status__left strong {
  display: block;
  font-size: calc(14px * var(--mk-fs-scale));
  color: var(--ink, #172033);
}

.settings-status__left p {
  margin: 3px 0 0;
  font-size: calc(12.5px * var(--mk-fs-scale));
  color: var(--faint, #67758f);
}

/* 两栏：表单 + 说明 */
.settings-cols {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
  gap: var(--wf-space-4);
  align-items: start;
}
/* 关闭态只留一张说明卡，不再保留空着的右栏和帮助长文 */
.settings-cols--off { grid-template-columns: minmax(0, 1fr); }

@media (max-width: 1100px) {
  .user-settings-page {
    padding-bottom: 24px;
  }

  .settings-cols {
    grid-template-columns: 1fr;
  }

  /* 账号安全双栏的移动端密度（随两张卡一起从 Profile.vue 迁来） */
  .pwd-grid {
    gap: 10px;
  }

  .uc-card__foot {
    margin-top: 12px;
    padding-top: 12px;
  }

  .uc-card--pwd .uc-card__foot {
    padding-top: 12px;
  }

  .danger-form {
    gap: var(--wf-space-2);
  }
}

/* ===== 账号安全（自 Profile.vue 账户段迁入的两张双栏卡） ===== */
/* 隐藏了模型接入后本页只剩这一区：给一个分区标题，别让两张卡直接漂在页头下面；
   两卡不再强制等高：注销卡内容短，拉齐会留下约 130px 空洞，按内容自然收口 */
.settings-sec__title {
  margin: 4px 0 -4px;
  font-size: calc(14px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--ink, #172033);
}

.settings-cols--security {
  align-items: start;
  /* 2026-12-05 走查：改密卡（三字段 + 按钮）比注销卡高近一倍，并排时右下方留一大块缺口；
     危险操作也不该与常规设置平起平坐。改单列、收到 720 宽。
     账号安全区改为纵向单列（改密在上、注销在下）。 */
  grid-template-columns: minmax(0, 1fr);
  max-width: none;
}
/* 危险区收在常规设置之下：一条发丝分隔 + 稍暗的卡面，不再与改密卡同权重 */
.settings-cols--security .uc-card--danger {
  margin-top: 4px;
  border-style: dashed;
}

.uc-card--pwd {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.uc-card--pwd .uc-card__foot {
  margin-top: auto;
  padding-top: 16px;
}

.uc-card--pwd .pwd-grid {
  flex: 0 0 auto;
  align-content: start;
}

.pwd-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wf-space-3);
}

.pwd-field--wide {
  grid-column: 1 / -1;
}

@media (max-width: 640px) {
  .pwd-grid {
    grid-template-columns: 1fr;
  }
}

.uc-card__foot {
  display: flex;
  gap: 10px;
  margin-top: 16px;
  flex-wrap: wrap;
}

.uc-card--danger {
  /* 危险区不只靠一枚红边按钮：整卡加一层极浅红底 + 更实的红边，与左侧安全表单分开；
     墨色仍走 --red-ink（暗色自动提亮），不新增硬编码色值。 */
  border-color: color-mix(in srgb, var(--red) 42%, var(--line));
  background: color-mix(in srgb, var(--red) 4%, var(--surface));
}

.uc-card--danger .uc-card__head h3 {
  color: var(--red-ink);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wf-space-2);
}

.danger-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: var(--wf-radius-sm);
  background: color-mix(in srgb, var(--red) 12%, transparent);
  color: var(--red-ink);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
}

.pwd-rule {
  margin: 10px 0 0;
  color: var(--faint, #67758f);
  font-size: calc(12px * var(--mk-fs-scale));
  line-height: 1.5;
}

/* 服务端错误是独立一行（不属于某个 label），与密码网格留一点气口 */
.uc-card--pwd > .uc-field__error {
  margin: 8px 0 0;
}

.danger-form {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
}

.danger-form__pwd { flex: 1 1 200px; max-width: 320px; min-width: 0; }
@media (max-width: 640px) {
  .danger-form {
    flex-direction: column;
    align-items: stretch;
  }
  .danger-form__pwd {
    flex: none;
    max-width: none;
    width: 100%;
  }
}
.danger-contact { color: var(--red-ink); font-weight: 700; text-decoration: underline; text-underline-offset: 2px; }

.settings-side {
  display: grid;
  gap: var(--wf-space-4);
}

.help-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 14px;
}

.help-list li {
  display: grid;
  gap: 3px;
}

.help-list strong {
  font-size: calc(13.5px * var(--mk-fs-scale));
  color: var(--ink, #172033);
}

.help-list span {
  font-size: calc(12.5px * var(--mk-fs-scale));
  color: var(--muted, #5b6577);
  line-height: 1.6;
}

.help-tip {
  margin-top: 16px;
  padding: 10px 12px;
  border-radius: var(--wf-radius-lg);
  background: var(--canvas, #f3f6fb);
  border: 1px dashed var(--line, #e3e9f4);
  font-size: calc(12.5px * var(--mk-fs-scale));
  color: var(--muted, #5b6577);
  line-height: 1.6;
}

.api-form {
  display: grid;
  gap: var(--wf-space-4);
  max-width: 640px;
}

/* 移动端表单密度：字段间距 16 → 12（同一张卡内 8~12px 是规范区间）。
   输入框/按钮的**尺寸不动**——见 uc.css 里 16px 字号与 ≥40px 高度的注释，那是 iOS/规范下限。 */
@media (max-width: 1100px) {
  .api-form { gap: var(--wf-space-3); }
  .api-form__grid { gap: 10px; }
  .action-buttons { gap: var(--wf-space-2); margin-top: 4px; }
  /* 移动端单列堆叠时，同宽卡片要共用一条内容轨道：状态条原来横向 18px、下面的
     .uc-card 是 14px，内容左缘落在 33/29 两条线上（2026-09-26 对齐走查）。
     只动横向，竖向内边距是它自己的节奏。 */
  .settings-status { padding-left: 14px; padding-right: 14px; }
}

.api-form__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wf-space-3);
}

@media (max-width: 640px) {
  .api-form__grid {
    grid-template-columns: 1fr;
  }
}

.action-buttons {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 6px;
}

.uc-field__pwd {
  position: relative;
}

.uc-field__pwd .uc-field__input {
  padding-right: 56px;
}

.uc-field__eye {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  border: 0;
  background: transparent;
  color: var(--faint, #67758f);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  cursor: pointer;
  /* 触控契约下沿 36（mobile-spec lt36 硬门）：原 6px 上下 padding 只有 30px 高 */
  min-height: 36px;
  display: inline-flex;
  align-items: center;
  padding: 6px 8px;
  border-radius: var(--wf-radius-md);
  transition: background var(--wf-duration-fast, 120ms) ease, color var(--wf-duration-fast, 120ms) ease;
}

.uc-field__eye:hover {
  background: var(--canvas, #f3f6fb);
  color: var(--muted, #5b6577);
}

.uc-switch__label {
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--muted, #5b6577);
}

.uc-switch--off .uc-switch__label {
  color: var(--faint, #67758f);
}

.model-options-hint {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--faint, #67758f);
}

.model-chip {
  padding: 2px 8px;
  border-radius: var(--wf-radius-pill);
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  color: var(--blue-deep, #1f57cc);
  font-family: var(--mk-mono);
  font-size: calc(12px * var(--mk-fs-scale));
}

.model-more {
  color: var(--muted, #5b6577);
}

/* ==================== 我的 MCP 工具 ==================== */
/* 空列表不再画虚线占位框（2026-11-07 全站巡检 准则4）：单句空态套 18px 内衬 + 虚线边框
   实测 57px，越过「空态不高于 56px」的上限，也把一句事实读成一块面板。
   压成单行轻量提示，与「没有配置」这件事的份量相称。 */
.mcp-empty {
  margin: 0;
  padding: 0;
  font-size: calc(13px * var(--mk-fs-scale));
  color: var(--faint, #8a93a3);
}

.mcp-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 10px;
}

.mcp-item {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line, #e3e9f4);
  border-radius: var(--wf-radius-lg);
  background: var(--surface, #fff);
}

.mcp-item__kind {
  display: inline-grid;
  place-items: center;
  min-width: 46px;
  padding: 2px 8px;
  border-radius: var(--wf-radius-pill);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  letter-spacing: 0.03em;
  background: var(--canvas, #f3f6fb);
  color: var(--faint, #67758f);
}

.mcp-item__kind.is-mcp {
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  color: var(--blue-deep, #1f57cc);
}

.mcp-item__main {
  flex: 1 1 200px;
  display: grid;
  gap: 2px;
  min-width: 0;
}

.mcp-item__main strong {
  font-size: calc(13.5px * var(--mk-fs-scale));
  color: var(--ink, #172033);
}

.mcp-item__sub {
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--faint, #67758f);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-family: var(--mk-mono);
}

.mcp-item__toolname {
  flex: 0 1 180px;
  min-width: 140px;
}

.mcp-item__hint {
  flex-basis: 100%;
  margin: 0;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--amber-deep, #a15c07);
  overflow-wrap: anywhere;
}

.mcp-item__actions {
  display: flex;
  gap: var(--wf-space-2);
  margin-left: auto;
}

.mcp-form {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px dashed var(--line, #e3e9f4);
  display: grid;
  gap: 14px;
  max-width: 640px;
}
@media (prefers-reduced-motion: no-preference) {
  .mcp-form { animation: settings-reveal 0.15s var(--wf-ease-out, ease) both; }
}
@keyframes settings-reveal {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
}

.mcp-hint {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--wf-radius-lg);
  background: var(--canvas, #f3f6fb);
  border: 1px dashed var(--line, #e3e9f4);
  font-size: calc(12.5px * var(--mk-fs-scale));
  color: var(--muted, #5b6577);
  line-height: 1.7;
}

.mcp-hint code {
  font-family: var(--mk-mono);
  font-size: calc(12px * var(--mk-fs-scale));
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  color: var(--blue-deep, #1f57cc);
  padding: 1px 5px;
  border-radius: var(--wf-radius-xs);
}
.settings-off__hint {
  margin: 0;
  color: var(--muted);
  font-size: calc(13px * var(--mk-fs-scale));
  line-height: 1.7;
}
.uc-btn--sm { height: 36px; padding: 0 12px; font-size: calc(12px * var(--mk-fs-scale)); }
@media (min-width: 2560px) { .user-settings-page { margin-inline: auto; width: 100%; max-width: 720px; } } /* HIGHRES-C-05：4K 保 720 窄列、在版心内居中，不再贴左成小岛 */
</style>
