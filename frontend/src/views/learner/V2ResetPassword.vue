<template>
  <V2AuthLayout>
    <form class="reset" :aria-busy="submitting" @submit.prevent="submit">
      <div class="head">
        <h1>{{ tokenInvalid ? '重置链接已失效' : hasToken ? '设置新密码' : '找回密码' }}</h1>
        <!-- 不再复述「输入用户名」（label 已说一次，走查 2026-09-27 冗余文案项）；
             也不承诺「发送链接」——当前链路是验证身份后直接设置新密码 -->
        <p v-if="tokenInvalid">请重新找回密码，获取新的重置链接。</p>
        <p v-else-if="!hasToken">提交后将提供重置密码的方式。</p>
        <p v-else>重置后所有已登录设备将退出。</p>
      </div>

      <!-- 带 token 但校验不过（伪造/截断链接）：此前静默降级为找回表单，用户不知道手里的链接已废（走查 2026-09-27 P2） -->
      <div v-if="formError" ref="errorEl" class="errorbar" role="alert" tabindex="-1">
        {{ formError }}
      </div>
      <div v-else-if="tokenRejected && !notice" class="errorbar" role="alert">
        链接无效或已过期，请重新找回。
      </div>

      <!-- 找回结果回执：不是错误，不复用红色 errorbar（走查 2026-09-27 P1） -->
      <div v-if="notice" class="noticebar" role="status">
        {{ notice }}
      </div>

      <template v-if="hasToken && !tokenInvalid">
        <label class="field" :class="{ 'field--error': errors.newPassword }">
          <span class="field__label">新密码</span>
          <span class="field__pwd">
            <input
              id="reset-new-password"
              ref="newPasswordEl"
              v-model="form.newPassword"
              :type="showPwd ? 'text' : 'password'"
              class="field__input"
              placeholder="至少 8 位，且需同时包含字母和数字"
              autocomplete="new-password"
              autofocus
              :disabled="submitting"
              :aria-invalid="errors.newPassword ? 'true' : undefined"
              :aria-describedby="errors.newPassword ? 'reset-new-password-error' : undefined"
              @blur="onBlur('newPassword')"
              @input="onFieldInput('newPassword')"
            />
            <button type="button" class="field__eye" @click="showPwd = !showPwd" :aria-label="showPwd ? '隐藏密码' : '显示密码'">
              <Eye v-if="showPwd" :size="17" :stroke-width="1.75" />
              <EyeOff v-else :size="17" :stroke-width="1.75" />
            </button>
          </span>
          <span v-if="errors.newPassword" id="reset-new-password-error" class="field__error">{{ errors.newPassword }}</span>
        </label>

        <label class="field" :class="{ 'field--error': errors.confirmPassword }">
          <span class="field__label">确认新密码</span>
          <input
            id="reset-confirm-password"
            ref="confirmPasswordEl"
            v-model="form.confirmPassword"
            :type="showPwd ? 'text' : 'password'"
            class="field__input"
            autocomplete="new-password"
            :disabled="submitting"
            :aria-invalid="errors.confirmPassword ? 'true' : undefined"
            :aria-describedby="errors.confirmPassword ? 'reset-confirm-password-error' : undefined"
            @blur="onBlur('confirmPassword')"
            @input="onFieldInput('confirmPassword')"
          />
          <span v-if="errors.confirmPassword" id="reset-confirm-password-error" class="field__error">{{ errors.confirmPassword }}</span>
        </label>
      </template>

      <template v-else-if="!hasToken">
        <label class="field" :class="{ 'field--error': errors.name }">
          <span class="field__label">用户名</span>
          <input
            id="reset-username"
            ref="nameEl"
            v-model="form.name"
            type="text"
            class="field__input"
            autocomplete="username"
            autofocus
            :disabled="submitting"
            :aria-invalid="errors.name ? 'true' : undefined"
            :aria-describedby="errors.name ? 'reset-username-error' : undefined"
            @blur="onBlur('name')"
            @input="onFieldInput('name')"
          />
          <span v-if="errors.name" id="reset-username-error" class="field__error">{{ errors.name }}</span>
        </label>
      </template>

      <!-- PUB-08 复核：64 位 token 被服务端判失效后，表单已无意义；给明确下一步「重新找回密码」 -->
      <router-link v-if="tokenInvalid" :to="forgotTo" replace class="btn-primary btn-primary--block">重新找回密码</router-link>
      <button v-else type="submit" class="btn-primary btn-primary--block" :disabled="submitting || !canSubmit">
        <span v-if="submitting" class="spinner spinner--sm" aria-hidden="true"></span>
        {{ submitting ? '提交中…' : (hasToken ? '重置密码' : '提交') }}
      </button>

      <div class="switch">
        <span>想起来了？</span>
        <router-link :to="loginTo" replace class="switch__link">返回登录</router-link>
      </div>
    </form>
  </V2AuthLayout>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Eye, EyeOff } from 'lucide-vue-next';
import { toast } from '@/utils/toast';
import { authAPI } from '@/api/auth';
import V2AuthLayout from './V2AuthLayout.vue';

const router = useRouter();
const route = useRoute();

function firstQueryString(value: unknown): string {
  if (Array.isArray(value)) return firstQueryString(value[0]);
  return typeof value === 'string' ? value : '';
}

/** 重置令牌兼容：现行邮件链接放 ?token=；旧式链接/#token=… 或 #/reset-password?token=… 放 hash。 */
function readResetToken(rawQuery: unknown, rawHash: unknown): string {
  const fromQuery = firstQueryString(rawQuery);
  if (fromQuery) return fromQuery;
  const hash = typeof rawHash === 'string' ? rawHash.replace(/^#/, '') : '';
  if (!hash) return '';
  const queryAt = hash.indexOf('?');
  const search = queryAt >= 0 ? hash.slice(queryAt + 1) : hash;
  try {
    return new URLSearchParams(search).get('token')?.trim() || '';
  } catch {
    return '';
  }
}

/* 重置令牌由后端 randomBytes(32).toString('hex') 生成，固定为 64 位小写十六进制。
   PUB-08：此前只按长度 >= 20 判定，20–63 位伪造/截断 token 也会直接展示「设置新密码」表单；
   现在形状不符一律视作无效链接，显式提示而不是先让用户填两遍密码再报错。 */
const RESET_TOKEN_RE = /^[a-f0-9]{64}$/;
const resetToken = computed(() => readResetToken(route.query.token, route.hash).trim());
const hasToken = computed(() => RESET_TOKEN_RE.test(resetToken.value));

/* 有 token 但形状不符：显式告知链接无效，而不是悄悄换成找回表单 */
const tokenRejected = computed(() => resetToken.value.length > 0 && !hasToken.value);

/** 回跳目标只接站内绝对路径（// 与外部 origin 一律丢弃），口径与登录/注册/引导一致。 */
const safeRedirect = computed(() => {
  const raw = firstQueryString(route.query.redirect);
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return null;
  try {
    const target = new URL(raw, window.location.origin);
    if (target.origin !== window.location.origin) return null;
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return null;
  }
});

const submitting = ref(false);
const showPwd = ref(false);
const formError = ref('');
const notice = ref('');
const form = reactive({
  name: '',
  newPassword: '',
  confirmPassword: ''
});
const errors = reactive({ name: '', newPassword: '', confirmPassword: '' });

/* PUB-08 复核：服务端明确判令牌失效后，收起无意义的改密表单并给出「重新找回密码」下一步。 */
const tokenInvalid = computed(() => hasToken.value && /(无效|过期|失效|invalid|expired)/i.test(formError.value));
const forgotTo = computed(() => safeRedirect.value
  ? { path: '/reset-password', query: { redirect: safeRedirect.value } }
  : '/reset-password');
/* 从失效 token 切回找回表单（同一路由组件复用）时清掉上一轮的报错与输入错误。 */
watch(resetToken, () => {
  formError.value = '';
  notice.value = '';
  errors.name = '';
  errors.newPassword = '';
  errors.confirmPassword = '';
  void nextTick(() => {
    const id = hasToken.value ? 'reset-new-password' : 'reset-username';
    document.getElementById(id)?.focus();
  });
});

const passwordChecks = computed(() => ({
  length: form.newPassword.length >= 8,
  letter: /[a-zA-Z]/.test(form.newPassword),
  digit: /[0-9]/.test(form.newPassword),
  match: form.confirmPassword.length > 0 && form.confirmPassword === form.newPassword,
}));

/* 必填为空或不合规时禁用提交钮（空表单不再点得动）；submit() 仍保留逐字段校验与焦点定位，
   失焦/输入时同步显示或重算错误，用户能看到为什么不可提交。 */
const canSubmit = computed(() => {
  if (submitting.value) return false;
  if (hasToken.value) {
    return passwordChecks.value.length && passwordChecks.value.letter
      && passwordChecks.value.digit && passwordChecks.value.match;
  }
  return form.name.trim().length > 0;
});

function validateField(key: 'name' | 'newPassword' | 'confirmPassword') {
  if (key === 'name') {
    errors.name = form.name.trim() ? '' : '请输入用户名';
    return;
  }
  if (key === 'newPassword') {
    if (!form.newPassword) errors.newPassword = '请输入新密码';
    else if (form.newPassword.length < 8 || !/[a-zA-Z]/.test(form.newPassword) || !/[0-9]/.test(form.newPassword)) {
      errors.newPassword = '密码至少 8 位，且需同时包含字母和数字';
    } else errors.newPassword = '';
    return;
  }
  if (!form.confirmPassword) errors.confirmPassword = '请再次输入新密码';
  else if (form.confirmPassword !== form.newPassword) errors.confirmPassword = '两次输入的密码不一致';
  else errors.confirmPassword = '';
}

function onFieldInput(key: 'name' | 'newPassword' | 'confirmPassword') {
  formError.value = '';
  if (errors[key]) validateField(key);
  /* 改新密码会改变两次输入是否一致：已显示错误时同步重算确认框。 */
  if (key === 'newPassword' && errors.confirmPassword) validateField('confirmPassword');
}

/* 失焦只在「该字段已有内容或已显示错误」时校验（PUB-13 回归）：空表单一加载就 autofocus，
   用户直接点「返回登录 / 返回首页」会先触发 blur；无条件校验会立刻跳红字、撑高表单，把点击目标
   顶走导致首次点击落空。空字段的必填错误仍由 submit() 统一给出。 */
function onBlur(key: 'name' | 'newPassword' | 'confirmPassword') {
  if (errors[key] || Boolean(form[key])) validateField(key);
}
/* 错误定位：提交时焦点落到第一个出错的字段（与登录/注册同口径） */
const nameEl = ref<HTMLInputElement | null>(null);
const newPasswordEl = ref<HTMLInputElement | null>(null);
const confirmPasswordEl = ref<HTMLInputElement | null>(null);
/* PUB-08：提交后服务端判定令牌无效时把焦点移到错误提示（role=alert），不再留在 BODY。 */
const errorEl = ref<HTMLElement | null>(null);

async function submit() {
  formError.value = '';
  notice.value = '';
  errors.name = '';
  errors.newPassword = '';
  errors.confirmPassword = '';

  if (hasToken.value) {
    validateField('newPassword');
    validateField('confirmPassword');
    if (errors.newPassword || errors.confirmPassword) {
      if (errors.newPassword) newPasswordEl.value?.focus();
      else confirmPasswordEl.value?.focus();
      return;
    }
  } else {
    validateField('name');
    if (errors.name) {
      nameEl.value?.focus();
      return;
    }
  }

  submitting.value = true;
  try {
    if (hasToken.value) {
      await authAPI.resetPassword(resetToken.value, form.newPassword);
      toast.success('密码已重置，请使用新密码登录');
      // 找回密码是从登录页（带 redirect）进来的：重置成功回登录要保留原回跳目标，不能掉回默认首页。
      await router.replace(safeRedirect.value ? { path: '/login', query: { redirect: safeRedirect.value } } : '/login');
    } else {
      const result = await authAPI.forgotPassword(form.name.trim());
      // 保留账号存在条件以避免账号枚举；只有真实邮件通道可用时才承诺“已发送”。
      // 自助通道不可用时只给「找管理员」这一条可走的路，不暴露内部邮箱域名与环境配置（AU-01）。
      notice.value = result.mailDeliveryAvailable === true
        ? '若该账号存在，重置链接会发送到注册邮箱，请查收（含垃圾邮件箱）。'
        : '若该账号存在，请联系管理员为你的账号重置密码。';
    }
  } catch (error: unknown) {
    const message = error && typeof error === 'object' && 'message' in error
      ? String(error.message)
      : '操作失败，请稍后重试';
    formError.value = message;
    // 网络与业务错误都只走可停留的 errorbar，不再叠同文案 toast
    await nextTick();
    errorEl.value?.focus();
  } finally {
    submitting.value = false;
  }
}

const loginTo = computed(() => safeRedirect.value
  ? { path: '/login', query: { redirect: safeRedirect.value } }
  : '/login');
</script>

<style scoped>
.head { display: grid; gap: 5px; }
.head h1 { margin: 0; font-size: calc(20px * var(--mk-fs-scale)); }
.head p { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted); }

.reset { display: grid; gap: 14px; }
.field { display: grid; gap: 6px; }
.field__label { font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 700; color: var(--muted); }
.field__input {
  width: 100%;
  /* 输入框描边用比 --line 实一档的专用档（走查 2026-10-08：发丝线在白卡面/暗卡面上都读不出控件范围） */
  border: 1px solid var(--mk-input-line);
  /* 2026-12-16 设计契约首批：输入框统一 8px 控件档（原 16px） */
  border-radius: var(--wf-radius-md);
  padding: 11px 14px;
  font: inherit; font-size: calc(14px * var(--mk-fs-scale));
  color: var(--ink);
  background: var(--surface);
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
  box-sizing: border-box;
}
.field__input:focus {
  border-color: color-mix(in srgb, var(--blue) 55%, transparent);
  box-shadow: var(--mk-focus-ring); /* 全站唯一一圈 */
  /* iOS 聚焦缩放解除：静止 14px 不变，聚焦瞬间升 16px（见 uc.css .uc-field__input:focus 注释） */
  font-size: calc(16px * var(--mk-fs-scale));
}
.field--error .field__input { border-color: color-mix(in srgb, var(--red) 60%, transparent); }
.field--error .field__input:focus { box-shadow: 0 0 0 3px color-mix(in srgb, var(--red) 12%, transparent); }
.v2-page .field__input:focus-visible { outline: none; }
.field__error { font-size: calc(12px * var(--mk-fs-scale)); color: var(--red-ink); font-weight: 600; }

.btn-primary--block {
  justify-content: center;
  width: 100%;
  padding: 12px;
  font-size: calc(14.5px * var(--mk-fs-scale));
}
.btn-primary--block:disabled { opacity: 0.6; cursor: default; box-shadow: none; }

.errorbar {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 12px 14px;
  border-radius: var(--wf-radius-xl);
  background: color-mix(in srgb, var(--red) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--red) 30%, transparent);
  color: var(--red-ink);
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 600;
}

/* 找回结果回执：中性蓝调（错误才用红，成功提示不复用告警样式） */
.noticebar {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 12px 14px;
  border-radius: var(--wf-radius-xl);
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--blue) 25%, transparent);
  color: var(--blue-deep);
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 600;
}

.switch {
  display: flex; align-items: center; justify-content: center; gap: var(--wf-space-2);
  font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted);
}
.switch__link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--blue-deep);
  font: inherit; font-weight: 800;
  cursor: pointer;
  min-height: 36px;
  padding: 5px 8px;
  border-radius: var(--wf-radius-md);
  text-decoration: none;
  transition: color 0.15s ease, background 0.15s ease;
}
.switch__link:hover { text-decoration: underline; }

.field__pwd { position: relative; display: block; }
.field__pwd .field__input { padding-right: 42px; }
/* 36×36 与登录/注册页同规格（走查 2026-09-27：原 padding:4px 的 ≈25×25 低于触控门禁；
   2026-11-11 复核发现本页仍是 34，与登录/注册的 36 不一致，一并收回 36） */
.field__eye {
  position: absolute;
  right: 4px; top: 50%;
  transform: translateY(-50%);
  width: 36px; height: 36px;
  border: 0; border-radius: var(--wf-radius-md);
  background: transparent;
  color: var(--faint);
  cursor: pointer;
  display: grid; place-items: center;
  transition: color 0.15s ease, background 0.15s ease, transform 0.12s ease;
}
.field__eye:hover { color: var(--blue-deep); background: color-mix(in srgb, var(--blue) 7%, transparent); }
.field__eye:active { transform: translateY(-50%) scale(0.94); }
.v2-page .field__eye:focus-visible { outline-offset: -2px; }

@media (prefers-reduced-motion: no-preference) {
  .errorbar, .noticebar, .field__error { animation: reset-alert-in 0.18s var(--wf-ease-out) both; }
}
@keyframes reset-alert-in {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
}
</style>
