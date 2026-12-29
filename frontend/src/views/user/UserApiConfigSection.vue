<template>
  <!-- 状态条（P3-45，设计评审）：撤「已启用/未启用」徽章——标题是唯一状态句。
       开关绑的是 apiConfig.enabled（自定义模型服务是否启用），标签必须写明它真正控制的对象，
       不再用裸「启用/禁用」贴在标题右侧（会被读成「内置模型服务 禁用」）——走查 2026-10-08 #10。
       2026-11-04 走查：标签再挂「：开/关」是把标题已说的状态复述第二遍（同屏重复），
       故标签只留对象名，开合由开关轨道本身表达——状态句仍只由标题一处承载。 -->
  <div class="settings-status">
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

  <div v-if="loadError" class="uc-errorbar" role="alert">
    {{ loadError }}
    <button type="button" class="uc-errorbar__retry" @click="loadApiConfig">重新加载</button>
  </div>

  <div v-if="loading" class="uc-card">
    <div class="uc-loading">
      <span class="uc-spinner"></span>
      加载配置…
    </div>
  </div>

  <div v-else-if="!loadError" class="settings-cols" :class="{ 'settings-cols--off': !apiConfig.enabled }">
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
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import MkModelPicker from '@/components/mk/MkModelPicker.vue';
import { askConfirm, doneConfirm, failConfirm } from '@/views/admin/useConfirm';
import { toast } from '../../utils/toast';
import {
  disableUserApiConfig,
  fetchApiModels,
  getUserApiConfig,
  testApiConnection,
  updateUserApiConfig
} from '@/api/userCustom';
import { isValidEndpoint, SAVED_KEY_HINT, settingsErrorText } from './settings-shared';

/* API 接入区专属校验提示（MCP 区使用自己的 Endpoint 文案） */
const ENDPOINT_FORMAT_MSG = '模型端点格式不正确，请输入以 http:// 或 https:// 开头的 URL';
const API_KEY_REQUIRED_MSG = '请先填写 API Key';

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

/* 是否展示本区由 Settings.vue 的 SHOW_CUSTOM_MODEL_API v-if 控制：仅翻开时挂载并加载 */
onMounted(() => {
  void loadApiConfig();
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
  } catch (error) {
    toast.error(`连接失败：${settingsErrorText(error)}`);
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
  } catch (error) {
    modelOptions.value = [];
    toast.error(settingsErrorText(error, '获取模型列表失败'));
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
  } catch (error) {
    toast.error(`保存失败：${settingsErrorText(error)}`);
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
  } catch (error) {
    apiConfig.enabled = true;
    toast.error(`操作失败：${settingsErrorText(error)}`);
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
</script>

<style scoped src="./UserApiConfigSection.css"></style>
