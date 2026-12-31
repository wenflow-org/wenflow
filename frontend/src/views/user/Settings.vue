<template>
  <!-- P2-32（设计评审 4.2）：页名「设置」由顶栏承载（meta.title 同步改名，名实相符——
       页内容含密码/注销/MCP）；「API 接入」降为第一个分区的 H3 名 -->
  <CapabilityShell title="设置">
    <div class="user-settings-page">
      <!-- 2026-11-08 产品裁决：模型接入是平台级配置（管理台「模型与接入」统一管），
           学员侧暂不开放——状态开关 / API 接入 / MCP 工具三块整体隐藏。
           代码与流程保留（本批刚对齐过管理台口径），翻开下面两个开关即整块回来；
           隐藏期间不发起 api-config / mcp 的加载请求。 -->
      <UserApiConfigSection v-if="SHOW_CUSTOM_MODEL_API" />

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
          <p id="pwd-rule" class="pwd-rule">新密码至少 8 位，并同时包含字母和数字；修改后所有设备（含当前设备）会退出登录，需用新密码重新登录。</p>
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
              <p id="danger-desc">停用后当前账号会立即退出登录，数据保留；恢复请联系平台管理员。</p>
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
      <UserMcpToolsSection v-if="SHOW_MCP_TOOLS" />
    </div>
  </CapabilityShell>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import CapabilityShell from '@/components/user/CapabilityShell.vue';
import { askConfirm, doneConfirm, failConfirm } from '@/views/admin/useConfirm';
import { toast } from '../../utils/toast';
import request from '@/utils/api';
import { useUserStore } from '@/stores/user';
import { SHOW_CUSTOM_MODEL_API, SHOW_MCP_TOOLS } from './settings-features';
import UserApiConfigSection from './UserApiConfigSection.vue';
import UserMcpToolsSection from './UserMcpToolsSection.vue';
import '@/components/user/uc.css';

/* 2026-12-21 R11：进入页面不再自动聚焦「当前密码」；只有用户主动提交校验失败时，
   才把焦点送到对应出错字段（见 handleChangePassword）。 */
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
    toast.success('密码已更新，所有设备已退出登录，请用新密码重新登录');
    pwdForm.oldPassword = pwdForm.newPassword = pwdForm.confirmPassword = '';
    showPwd.old = showPwd.new = showPwd.confirm = false;
    await useUserStore().logout();
    await router.replace('/login');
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
    message: '停用后当前账号会立即退出登录；数据保留，需要管理员操作才能恢复。',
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

@media (min-width: 2560px) { .user-settings-page { margin-inline: auto; width: 100%; max-width: 720px; } } /* HIGHRES-C-05：4K 保 720 窄列、在版心内居中，不再贴左成小岛 */
</style>
