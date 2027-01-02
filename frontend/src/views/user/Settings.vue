<template>
  <!-- P2-32（设计评审 4.2）：页名「设置」由顶栏承载（meta.title 同步改名，名实相符——
       页内容含密码/注销/MCP）；「API 接入」降为第一个分区的 H3 名 -->
  <CapabilityShell title="设置">
    <div class="user-settings-page">
      <!-- ACC-13：偏好设置（外观主题 / 通知入口）——设置页不再只有账号安全两卡 -->
      <SettingsPreferences />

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
                ref="deactivateInputEl"
                :type="showDeactivatePwd ? 'text' : 'password'"
                class="uc-field__input"
                placeholder="输入当前密码确认停用"
                aria-label="当前密码（确认停用）"
                :aria-invalid="!!deactivateError"
                :aria-describedby="deactivateError ? 'deactivate-error' : undefined"
                :disabled="deactivating" autocomplete="current-password"
                @input="clearDeactivateError"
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
            <!-- ACC-07：停用失败的内联错误（role=alert，输入框 aria-describedby 指向它）；
                 弹窗关闭后仍留在危险卡内，密码值与焦点都保留，用户改完可直接重试。
                 2027-01-01 复核：错误放进表单内，移动端排在密码框与按钮之间，桌面端换行到表单下方。 -->
            <p v-if="deactivateError" id="deactivate-error" class="uc-field__error danger-error" role="alert">{{ deactivateError }}</p>
          </div>
        </form>
      </div>

      <!-- 我的 MCP 工具（独立于自定义 API 的加载状态；2026-11-08 随模型接入一并隐藏） -->
      <UserMcpToolsSection v-if="SHOW_MCP_TOOLS" />
    </div>
  </CapabilityShell>
</template>

<script setup lang="ts">
import CapabilityShell from '@/components/user/CapabilityShell.vue';
import { SHOW_CUSTOM_MODEL_API, SHOW_MCP_TOOLS } from './settings-features';
import UserApiConfigSection from './UserApiConfigSection.vue';
import UserMcpToolsSection from './UserMcpToolsSection.vue';
import SettingsPreferences from './SettingsPreferences.vue';
import { useSettingsSecurity } from './useSettingsSecurity';
import '@/components/user/uc.css';

/* 2026-12-21 R11：进入页面不再自动聚焦「当前密码」；只有用户主动提交校验失败时，
   才把焦点送到对应出错字段（见 useSettingsSecurity.handleChangePassword）。
   账号安全（改密/停用）逻辑在 useSettingsSecurity（ACC-07/08 的错误反馈在此收敛）。 */
const {
  pwdForm, pwdSubmitting, pwdOldEl, pwdNewEl, pwdConfirmEl, showPwd,
  pwdErrors, pwdCanSubmit, clearPwdError, onPwdInput, handleChangePassword,
  deactivatePassword, showDeactivatePwd, deactivating, deactivateError,
  deactivateInputEl, clearDeactivateError, handleDeactivate,
} = useSettingsSecurity();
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
/* ACC-07 二次优化：停用失败的错误跟着密码框走——移动端在输入框与按钮之间，
   桌面端换行到表单下方（视觉顺序用 order；读屏仍经 aria-describedby 关联输入框）。 */
.danger-error {
  order: 3;
  flex: 1 0 100%;
  margin: -4px 0 0;
}

.danger-form {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
}

.danger-form__pwd { order: 1; flex: 1 1 200px; max-width: 320px; min-width: 0; }
.danger-form > .uc-btn--danger { order: 2; }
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
  .danger-error { order: 2; margin: -6px 0 0; }
  .danger-form > .uc-btn--danger { order: 3; }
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

@media (min-width: 2560px) { .user-settings-page { margin-inline: auto; width: 100%; max-width: 760px; } } /* HIGHRES-C-05 + ACC-06：4K 与账户页统一 760 窄列，分段器同轨居中 */
</style>
