<template>
  <V2AuthLayout>
    <div class="head">
      <h1>加入问流</h1>
      <p>注册后进入学习台，从一个真实问题开始推进。</p>
    </div>

    <!-- 注册状态：查询中（PUB-07：状态接口慢/挂起时也保留登录出口，不让用户只能返回首页） -->
    <div v-if="status === 'checking'" class="state">
      <span class="spinner spinner--sm spinner--blue"></span>
      <p>正在准备注册页面…</p>
      <div class="switch">
        <span>已有账号？</span>
        <router-link :to="loginTo" replace class="switch__link">立即登录</router-link>
      </div>
    </div>

    <!-- 注册状态：暂不可用 -->
    <div v-else-if="status !== 'enabled'" class="state state--warn">
      <template v-if="status === 'temporaryUnavailable'">
        <strong>注册服务正在恢复</strong>
        <p>暂时无法创建账号，稍后再试。</p>
      </template>
      <template v-else-if="status === 'disabled'">
        <strong>当前暂未开放注册</strong>
        <p>如需账号，请联系管理员。</p>
      </template>
      <template v-else>
        <strong>无法确认注册状态</strong>
        <p>网络异常，请重试。</p>
      </template>
      <div class="state__actions">
        <button type="button" class="btn-primary" @click="loadStatus">重新查询</button>
      </div>
      <div class="switch">
        <span>已有账号？</span>
        <router-link :to="loginTo" replace class="switch__link">立即登录</router-link>
      </div>
    </div>

    <form v-else class="form" :aria-busy="loading" @submit.prevent="handleRegister">
      <div v-if="formError" class="errorbar" role="alert">{{ formError }}</div>

      <label class="field" :class="{ 'field--error': errors.name }">
        <span class="field__label">用户名</span>
        <input id="register-name" ref="nameEl" v-model.trim="form.name" type="text" class="field__input" placeholder="2 - 64 个字符" autocomplete="username" autofocus :aria-invalid="errors.name ? 'true' : undefined" :aria-describedby="errors.name ? 'register-name-error' : undefined" @blur="onBlur('name')" @input="revalidateWhileTyping('name')" />
        <span v-if="errors.name" id="register-name-error" class="field__error">{{ errors.name }}</span>
      </label>

      <label class="field" :class="{ 'field--error': errors.password }">
        <span class="field__label">密码</span>
        <span class="field__pwd">
          <input id="register-password" ref="passwordEl" v-model="form.password" :type="showPwd ? 'text' : 'password'" class="field__input" autocomplete="new-password" :aria-invalid="errors.password ? 'true' : undefined" :aria-describedby="errors.password ? 'register-password-error' : undefined" @blur="onBlur('password')" @input="revalidateWhileTyping('password')" />
          <button type="button" class="field__eye" :aria-label="showPwd ? '隐藏密码' : '显示密码'" @click="showPwd = !showPwd">
            <Eye v-if="showPwd" :size="17" :stroke-width="1.75" />
            <EyeOff v-else :size="17" :stroke-width="1.75" />
          </button>
        </span>
        <ul v-if="form.password.length > 0" class="rules">
          <li :class="{ 'is-ok': checks.length }"><i>{{ checks.length ? '✓' : '○' }}</i>至少 8 位</li>
          <li :class="{ 'is-ok': checks.letter }"><i>{{ checks.letter ? '✓' : '○' }}</i>包含字母</li>
          <li :class="{ 'is-ok': checks.digit }"><i>{{ checks.digit ? '✓' : '○' }}</i>包含数字</li>
        </ul>
        <p v-else class="hint">密码至少 8 位，且需同时包含字母和数字。</p>
        <span v-if="errors.password" id="register-password-error" class="field__error">{{ errors.password }}</span>
      </label>

      <label class="field" :class="{ 'field--error': errors.confirm }">
        <span class="field__label">确认密码</span>
        <input id="register-confirm" ref="confirmEl" v-model="form.confirm" :type="showPwd ? 'text' : 'password'" class="field__input" autocomplete="new-password" :aria-invalid="errors.confirm ? 'true' : undefined" :aria-describedby="errors.confirm ? 'register-confirm-error' : undefined" @blur="onBlur('confirm')" @input="revalidateWhileTyping('confirm')" />
        <span v-if="errors.confirm" id="register-confirm-error" class="field__error">{{ errors.confirm }}</span>
      </label>

      <button type="submit" class="btn-primary btn-primary--block" :disabled="loading">
        <span v-if="loading" class="spinner spinner--sm" aria-hidden="true"></span>
        {{ loading ? '正在创建账号…' : '创建账号' }}
      </button>

      <!-- 每 IP 配额不在页首预展示具体数字（走查 2026-09-27 P3：向访客泄露风控阈值）；
           触达限制时后端错误信息会经下方 errorbar 自然提示 -->

      <div class="switch">
        <span>已有账号？</span>
        <!-- 真链接（replace 保持原行为，避免返回键回到已填写的注册页）：可中键/新标签打开 -->
        <router-link :to="loginTo" replace class="switch__link">立即登录</router-link>
      </div>
    </form>
  </V2AuthLayout>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Eye, EyeOff } from 'lucide-vue-next';
import { toast } from '@/utils/toast';
import { useUserStore } from '@/stores/user';
import { authAPI } from '@/api/auth';
import V2AuthLayout from './V2AuthLayout.vue';

const router = useRouter();
const route = useRoute();
const userStore = useUserStore();
const loading = ref(false);

const status = ref<'checking' | 'enabled' | 'disabled' | 'temporaryUnavailable' | 'failed'>('checking');

const form = reactive({ name: '', password: '', confirm: '' });
const errors = reactive({ name: '', password: '', confirm: '' });
const showPwd = ref(false);
const formError = ref('');
/* 错误定位：提交时把焦点送到第一个出错的输入框；aria-invalid/describedby 把字段与错误文案关联 */
const nameEl = ref<HTMLInputElement | null>(null);
const passwordEl = ref<HTMLInputElement | null>(null);
const confirmEl = ref<HTMLInputElement | null>(null);

const checks = computed(() => ({
  length: form.password.length >= 8,
  letter: /[a-zA-Z]/.test(form.password),
  digit: /[0-9]/.test(form.password)
}));

function touch(key: 'name' | 'password' | 'confirm') {
  if (key === 'name') {
    if (!form.name) errors.name = '请输入用户名';
    // 与后端契约一致：auth.ts registerSchema 为 .min(2).max(64)。界面自造的 20 位上限会把
    // 21–64 位的合法用户名挡在门外（2026-10-31 走查 P1-4）。
    else if (form.name.length < 2 || form.name.length > 64) errors.name = '用户名长度需为 2 到 64 个字符';
    else if (!/^[\p{L}\p{N}_-]+$/u.test(form.name)) errors.name = '用户名仅支持字母、数字、下划线和连字符';
    else errors.name = '';
  }
  if (key === 'password') {
    if (!form.password) errors.password = '请输入密码';
    else if (!checks.value.length) errors.password = '密码至少 8 位';
    else if (!checks.value.letter) errors.password = '密码必须包含字母';
    else if (!checks.value.digit) errors.password = '密码必须包含数字';
    else errors.password = '';
  }
  if (key === 'confirm') {
    if (!form.confirm) errors.confirm = '请再次输入密码';
    else if (form.confirm !== form.password) errors.confirm = '两次输入密码不一致';
    else errors.confirm = '';
  }
}

/**
 * 输入时只重算「已经有错」的字段：错误文案不该活到下一次失焦。
 * 2026-10-31 走查 P1-5：确认密码已填满，红字「请再次输入密码」仍挂在下面，用户以为填错了去反复重填
 * （该字段此前只有 @blur 会重算）。
 */
function revalidateWhileTyping(key: 'name' | 'password' | 'confirm') {
  formError.value = '';
  if (errors[key]) touch(key);
  if (key === 'password' && errors.confirm) touch('confirm');
}

/* 失焦只在「该字段已经显示错误」时重算（PUB-13 回归）：注册页用户名框 autofocus，用户直接点
   「立即登录 / 创建账号」会先触发 blur；无条件校验会在未提交时就跳红字、撑高表单、把点击目标
   顶走（真实浏览器首次点击落空）。提交（handleRegister 的 touch）与输入时仍按原口径校验。 */
function onBlur(key: 'name' | 'password' | 'confirm') {
  if (errors[key] || form[key]) touch(key);
}

const safeRedirect = computed(() => {
  const value = Array.isArray(route.query.redirect) ? route.query.redirect[0] : route.query.redirect;
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null;
  try {
    const target = new URL(value, window.location.origin);
    if (target.origin !== window.location.origin) return null;
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return null;
  }
});

async function loadStatus() {
  status.value = 'checking';
  try {
    const s = await authAPI.getRegistrationStatus();
    if (s.registrationEnabled) status.value = 'enabled';
    else status.value = s.temporaryUnavailable ? 'temporaryUnavailable' : 'disabled';
  } catch {
    status.value = 'failed';
  }
}

async function handleRegister() {
  formError.value = '';
  touch('name');
  touch('password');
  touch('confirm');
  if (errors.name || errors.password || errors.confirm || loading.value) {
    if (errors.name) nameEl.value?.focus();
    else if (errors.password) passwordEl.value?.focus();
    else if (errors.confirm) confirmEl.value?.focus();
    return;
  }

  loading.value = true;
  try {
    // 注册成功本就应保持登录：记住会话不做成选项（走查 2026-09-27：注册页「记住我」语义冗余）
    await userStore.register(form.name, form.password, true);
    toast.success('注册成功');
    // 新用户引导透传回跳目标（与 V2Login 同口径）：从深链进来注册，引导完成后要回到原页面。
    await router.replace(safeRedirect.value
      ? { path: '/onboarding', query: { redirect: safeRedirect.value } }
      : '/onboarding');
  } catch (error: unknown) {
    const message = error && typeof error === 'object' && 'message' in error
      ? String(error.message)
      : '注册失败，请稍后重试';
    // 网络与业务错误都只走可停留的 errorbar，不再叠同文案 toast
    formError.value = message;
    /* PUB-15：服务端 409（用户名已存在）是字段级错误：把错误关联到用户名输入框
       （aria-invalid + aria-describedby）并把焦点送回该字段，而不是丢失在 BODY。 */
    const status = error && typeof error === 'object' && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : 0;
    if (status === 409 || /已被使用|已存在|已被占用|重复/.test(message)) {
      errors.name = message;
      nameEl.value?.focus();
    }
  } finally {
    loading.value = false;
  }
}

const loginTo = computed(() => ({
  path: '/login',
  query: safeRedirect.value ? { redirect: safeRedirect.value } : undefined,
}));

onMounted(loadStatus);
</script>

<style scoped>
.head { display: grid; gap: 5px; }
.head h1 { margin: 0; font-size: calc(20px * var(--mk-fs-scale)); }
.head p { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted); }

.state {
  display: grid; justify-items: center; gap: 10px;
  padding: 28px 12px;
  text-align: center;
  color: var(--muted); font-size: calc(13px * var(--mk-fs-scale));
}
.state strong { font-size: calc(15px * var(--mk-fs-scale)); color: var(--ink); }
.state p { margin: 0; }
.state__actions { display: flex; gap: 10px; margin-top: 8px; }
.state .btn-primary, .state .btn-ghost { padding: 9px 16px; font-size: calc(13px * var(--mk-fs-scale)); }
.spinner--blue { border-color: color-mix(in srgb, var(--blue) 20%, transparent); border-top-color: var(--blue); width: 26px; height: 26px; border-width: 3px; }

.form { display: grid; gap: 14px; }
.field { display: grid; gap: 6px; }
.field__label { font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 700; color: var(--muted); }
.field__input {
  width: 100%;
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
/* 错误态只留一圈红色焦点环：v2.css 的 .v2-page :is(...):focus-visible 蓝描边特异性高于组件里的
   outline:none，会叠成「蓝圈套红框」两层（2026-10-31 走查 P1-5）。这里用同级更高的选择器压掉它。 */
.v2-page .field__input:focus-visible { outline: none; }
.field__error { font-size: calc(12px * var(--mk-fs-scale)); color: var(--red-ink); font-weight: 600; }

.hint { margin: 0; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
.rules { list-style: none; margin: 0; padding: 0; display: flex; gap: var(--wf-space-3); flex-wrap: wrap; }
.rules li {
  display: inline-flex; align-items: center; gap: var(--wf-space-1);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; color: var(--faint);
  transition: color 0.18s ease;
}
.rules li.is-ok { color: var(--green-ink); }
.rules li i { font-style: normal; display: inline-block; }

@media (prefers-reduced-motion: no-preference) {
  .rules { animation: reg-rules-in 0.18s var(--wf-ease-out) both; }
  .rules li.is-ok i { animation: reg-check-pop 0.22s cubic-bezier(0.34, 1.56, 0.64, 1) both; }
  .errorbar, .field__error { animation: reg-alert-in 0.18s var(--wf-ease-out) both; }
}
@keyframes reg-rules-in {
  from { opacity: 0; transform: translateY(-3px); }
  to { opacity: 1; transform: none; }
}
@keyframes reg-check-pop {
  from { transform: scale(0.75); }
  to { transform: scale(1); }
}
@keyframes reg-alert-in {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
}

.btn-primary--block { justify-content: center; width: 100%; padding: 12px; font-size: calc(14.5px * var(--mk-fs-scale)); }
.btn-primary--block:disabled { opacity: 0.6; cursor: default; box-shadow: none; }

.switch { display: flex; align-items: center; justify-content: center; gap: var(--wf-space-2); font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted); }
.switch__link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--blue-deep);
  font: inherit; font-weight: 800;
  cursor: pointer;
  padding: 5px 8px;
  min-height: 36px;
  border-radius: var(--wf-radius-md);
  text-decoration: none;
  transition: color 0.15s ease, background 0.15s ease;
}
.switch__link:hover { text-decoration: underline; }
</style>

<style scoped>
.field__pwd { position: relative; display: block; }
.field__pwd .field__input { padding-right: 42px; }
.field__eye {
  position: absolute;
  right: 4px; top: 50%;
  transform: translateY(-50%);
  /* 34→36：低于仓库「可点元素不低于 36px」的硬线；登录/注册不在 mobile:spec 的
     测量清单里，所以一直没被门禁抓到（2026-10-08 用户侧视觉检查报出）。 */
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
</style>
