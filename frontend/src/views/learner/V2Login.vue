<template>
  <V2AuthLayout>
    <div class="head">
      <h1>欢迎回来</h1>
      <p>{{ subtitle }}</p>
    </div>

    <form class="form" :aria-busy="loading" @submit.prevent="handleLogin">
      <!-- 会话失效的 flash 与「需要登录」的守卫说明只保留一处：同一次 401 不能解释两遍 -->
      <div v-if="authFlashMessage" class="notice">{{ authFlashMessage }}</div>
      <div v-else-if="redirectNotice" class="notice">{{ redirectNotice }}</div>
      <div v-if="formError" class="errorbar" role="alert">{{ formError }}</div>

      <label class="field" :class="{ 'field--error': errors.name }">
        <span class="field__label">用户名</span>
        <input
          id="login-name"
          ref="nameEl"
          v-model.trim="form.name"
          type="text"
          class="field__input"
          autocomplete="username"
          autofocus
          :aria-invalid="errors.name ? 'true' : undefined"
          :aria-describedby="errors.name ? 'login-name-error' : undefined"
          @blur="onBlur('name')"
          @input="formError = ''"
        />
        <span v-if="errors.name" id="login-name-error" class="field__error">{{ errors.name }}</span>
      </label>

      <label class="field" :class="{ 'field--error': errors.password }">
        <span class="field__label">密码</span>
        <span class="field__pwd">
          <input
            id="login-password"
            ref="passwordEl"
            v-model="form.password"
            :type="showPwd ? 'text' : 'password'"
            class="field__input"
            autocomplete="current-password"
            :aria-invalid="errors.password ? 'true' : undefined"
            :aria-describedby="errors.password ? 'login-password-error' : undefined"
            @blur="onBlur('password')"
            @input="formError = ''"
          />
          <button type="button" class="field__eye" :aria-label="showPwd ? '隐藏密码' : '显示密码'" @click="showPwd = !showPwd">
            <Eye v-if="showPwd" :size="17" :stroke-width="1.75" />
            <EyeOff v-else :size="17" :stroke-width="1.75" />
          </button>
        </span>
        <span v-if="errors.password" id="login-password-error" class="field__error">{{ errors.password }}</span>
      </label>

      <!-- 2026-12-16 设计契约首批：原生 checkbox → MkCheckbox 原语（根为 label，保留整行热区） -->
      <MkCheckbox v-model="remember" class="remember-row">记住我</MkCheckbox>

      <button type="submit" class="btn-primary btn-primary--block" :disabled="loading">
        <span v-if="loading" class="spinner spinner--sm" aria-hidden="true"></span>
        {{ loading ? '正在登录…' : '登录' }}
      </button>

      <div class="switch">
        <span>还没有账号？</span>
        <!-- 真链接：可中键/⌘+点击/新标签；普通左键点击用捕获阶段先查注册开关（PUB-05：
             RouterLink 自己的冒泡监听先于普通 @click，旧写法 preventDefault 晚于导航），未开放时原地提示 -->
        <router-link :to="registerTo" class="switch__link" :class="{ 'is-busy': registerChecking }" :aria-busy="registerChecking ? 'true' : undefined" @click.capture="onRegisterClick">{{ registerChecking ? '正在检查…' : '立即注册' }}</router-link>
      </div>

      <div class="forgot-row">
        <router-link :to="{ path: '/reset-password', query: safeRedirect ? { redirect: safeRedirect } : undefined }" class="forgot-link">
          忘记密码？
        </router-link>
      </div>
    </form>
  </V2AuthLayout>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Eye, EyeOff } from 'lucide-vue-next';
import { toast } from '@/utils/toast';
import { consumeAuthFlashMessage } from '@/utils/authFlash';
import { useUserStore } from '@/stores/user';
import { localStorageSafe } from '@/utils/storage';
import { authAPI } from '@/api/auth';
import V2AuthLayout from './V2AuthLayout.vue';
import MkCheckbox from '@/components/mk/MkCheckbox.vue';

const router = useRouter();
const route = useRoute();
const userStore = useUserStore();
const loading = ref(false);
const registerChecking = ref(false);

const LAST_NAME_KEY = 'v2_last_username';
/** 本机存着用户名 = 这台设备上登录过；否则按首次到访对待，文案不预设「上次」（走查 2026-10-08 #31）。
    刻意取挂载时的快照，不跟着输入框走：否则用户刚敲第一个字符，副标题就会跳成「上次停下的地方」。 */
const returningUser = Boolean(localStorageSafe.getItem(LAST_NAME_KEY));

const form = reactive({
  name: localStorageSafe.getItem(LAST_NAME_KEY) || '',
  password: ''
});
const errors = reactive({ name: '', password: '' });
const showPwd = ref(false);
const remember = ref(false);
const formError = ref('');
/** 会话失效 flash：整页 reload 后只消费一次，用常驻 notice 承接，不再与 redirectNotice 叠加 */
const authFlashMessage = ref('');
/* 错误定位：提交时把焦点送到第一个出错的输入框（原则 9/11）。视觉红框之外，
   aria-invalid / aria-describedby 让读屏也能把字段与错误文案关联起来。 */
const nameEl = ref<HTMLInputElement | null>(null);
const passwordEl = ref<HTMLInputElement | null>(null);

function touch(key: 'name' | 'password') {
  if (key === 'name') errors.name = form.name ? '' : '请输入用户名';
  if (key === 'password') errors.password = form.password ? '' : '请输入密码';
}

/* 失焦时只在「已经显示过该字段错误」时重算：首次 autofocus 聚焦在空用户名框，用户直接去点
   「立即注册 / 忘记密码 / 记住我 / 登录」会先触发 blur；若无条件校验，空表单会在用户还没提交时
   就跳出红字并把布局撑高，点击目标下移、首次点击落空（PUB-13 回归，真实浏览器实测）。
   提交（handleLogin 的 touch）与输入时仍按原口径即时校验。 */
function onBlur(key: 'name' | 'password') {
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

/** 回跳目标的页面名（取路由 meta.title，如 /dashboard → 学习台），取不到就退回中性说法 */
const redirectTitle = computed(() => {
  if (!safeRedirect.value) return null;
  const title = router.resolve(safeRedirect.value).meta.title;
  return typeof title === 'string' && title ? title : null;
});

/* 副标题要经得起「没账号、没记录的路人」：原句「登录后，从上次停下的地方继续。」对他是假的
   —— 本页没有任何读取历史的逻辑，无论有无历史都显示同一句（走查 2026-10-08 #31）。 */
const subtitle = computed(() => {
  if (safeRedirect.value) {
    return redirectTitle.value ? `登录后继续前往${redirectTitle.value}。` : '登录后继续前往你刚才要去的页面。';
  }
  if (returningUser) return '登录后，从上次停下的地方继续。';
  return '登录后，开始你的学习。';
});

/* 只说「为什么到这里」（去哪由副标题的落点说明负责，不重复）。被守卫弹回来时
   redirect 一定在 query 里；同页的会话失效还有 toast 兜底（V2Login.vue onMounted）。 */
const redirectNotice = computed(() =>
  safeRedirect.value ? '你刚才要去的页面需要登录后才能访问。' : ''
);

async function handleLogin() {
  touch('name');
  touch('password');
  if (errors.name || errors.password || loading.value) {
    if (errors.name) nameEl.value?.focus();
    else if (errors.password) passwordEl.value?.focus();
    return;
  }

  loading.value = true;
  try {
    await userStore.login(form.name, form.password, remember.value);
    // 「记住我」勾选才记住用户名：未勾选仍写入会让勾选框语义落空（走查 2026-09-27 P3）
    if (remember.value) localStorageSafe.setItem(LAST_NAME_KEY, form.name);
    else localStorageSafe.removeItem(LAST_NAME_KEY);
    toast.success('登录成功');
    // 新用户引导：未完成 onboarding → 跳转引导页。
    // 2026-12-13 局域网走查：这里此前固定 replace('/onboarding')，把 ?redirect= 丢掉，
    // 从专题/深链进来的新用户登录后完成引导会落到默认页，看起来就是「专题不见了」。
    if (userStore.user?.onboardingCompleted === false) {
      await router.replace(safeRedirect.value
        ? { path: '/onboarding', query: { redirect: safeRedirect.value } }
        : '/onboarding');
    } else {
      await router.replace(safeRedirect.value || '/dashboard');
    }
  } catch (error: unknown) {
    const message = error && typeof error === 'object' && 'message' in error
      ? String(error.message)
      : '登录失败，请检查用户名和密码';
    formError.value = message;
    // 网络与业务错误都只走可停留的 errorbar，不再叠同文案 toast
  } finally {
    loading.value = false;
  }
}

const registerTo = computed(() => ({
  path: '/register',
  query: safeRedirect.value ? { redirect: safeRedirect.value } : undefined,
}));

/* 「立即注册」是 router-link 渲染的真 <a href>：中键/⌘/Ctrl/Shift/Alt 点击不拦截，
   直接交给浏览器新标签/新窗口打开（注册页自己会显示「暂未开放注册」）；普通左键点击
   先查注册开关、未开放就 toast 拦截，查询失败则放行到注册页。
   复核（2027-01-01）：状态查询慢时按钮改为「正在检查…」并置 aria-busy，避免 1.5s 无反馈；
   查询中再次点击不再重复发请求。 */
async function onRegisterClick(event: MouseEvent) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (registerChecking.value) return;
  registerChecking.value = true;
  try {
    const status = await authAPI.getRegistrationStatus();
    if (!status.registrationEnabled) {
      toast.warning('当前暂未开放注册');
      return;
    }
  } catch {
    /* 状态查询失败时仍允许进入注册页，由注册页自行处理 */
  } finally {
    registerChecking.value = false;
  }
  await router.push(registerTo.value);
}

onMounted(() => {
  authFlashMessage.value = consumeAuthFlashMessage() ?? '';
});
</script>

<style scoped>
.head { display: grid; gap: 5px; }
.head h1 { margin: 0; font-size: calc(20px * var(--mk-fs-scale)); }
.head p { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted); }

/* 提示条：为什么被弹到登录页（走查 2026-10-08 #5）。底色用蓝色胶囊底 + 蓝字，
   与 .errorbar 的语义色分家；文字色走 --blue-deep（有暗色档），不写死颜色。 */
.notice {
  font-size: calc(12.5px * var(--mk-fs-scale));
  line-height: 1.5;
  color: var(--blue-deep);
  background: var(--mk-blue-bg);
  border-radius: var(--wf-radius-md);
  padding: 9px 12px;
}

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
  box-shadow: var(--mk-focus-ring);
  /* iOS 聚焦缩放解除：静止 14px 不变，聚焦瞬间升 16px（>=16 iOS 不整页放大，见 uc.css 注释） */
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
  padding: 5px 8px;
  min-height: 36px;
  border-radius: var(--wf-radius-md);
  text-decoration: none;
  transition: color 0.15s ease, background 0.15s ease;
}
.switch__link:hover { text-decoration: underline; }
.switch__link.is-busy { opacity: 0.65; cursor: progress; pointer-events: none; }

.forgot-row {
  display: flex;
  justify-content: center;
  margin-top: -4px;
}
.forgot-link {
  font-size: calc(12.5px * var(--mk-fs-scale));
  color: var(--muted);
  text-decoration: none;
  /* ≥36px 可点高度（走查 2026-09-27：19px 高的文字链触控不达标） */
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding: 0 6px;
  border-radius: var(--wf-radius-md);
  transition: color 0.15s ease, background 0.15s ease;
}
.forgot-link:hover {
  color: var(--blue-deep);
  text-decoration: underline;
}

/* 2026-12-16 设计契约首批：原生 checkbox 换成 MkCheckbox 原语（18px 方框 / 4px 圆角 /
   真实 input 保留键盘与读屏）。根节点就是 <label class="mk-checkbox remember-row">，
   这里只保留「记住我」整行 44px 点击热区与字号/配色，不再手写 .remember-cb。 */
.remember-row {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  font-size: calc(13px * var(--mk-fs-scale));
  color: var(--muted);
  cursor: pointer;
  /* 整行都是可点区域，高度给到 44（走查 2026-09-27：勾选框本体只有 24×24） */
  min-height: 44px;
  margin-bottom: 4px;
}
/* MkCheckbox 的文字槽默认 13px/1.5，登录页这里统一走继承的 13px 档。 */
.remember-row :deep(.mk-checkbox__label) {
  font-size: inherit;
  line-height: inherit;
}
@media (prefers-reduced-motion: no-preference) {
  .errorbar, .notice, .field__error { animation: login-alert-in 0.18s var(--wf-ease-out) both; }
}
@keyframes login-alert-in {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
}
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
