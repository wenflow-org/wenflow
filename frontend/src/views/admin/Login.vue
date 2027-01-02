<template>
  <div class="auth v2-page">
    <main class="auth__main">
      <router-link to="/" class="auth__logo">
        <img :src="isDark ? '/logo-dark.png' : '/logo.png'" alt="问流 WenFlow" />
      </router-link>

      <div class="auth__card">
        <section class="auth__form-side">
          <div class="auth__card-top">
            <span class="auth__pill">管理后台</span>
            <router-link to="/" class="auth__back">← 返回首页</router-link>
          </div>

          <div class="head">
            <!-- 标题已说明这是管理员登录；「登录后管理用户、日志与系统配置」只是把标题换个说法
                 （右侧栏已列出四个域），不再上屏（2026-10-29 冗余副文审计） -->
            <h1>管理员登录</h1>
          </div>

          <form class="form" :aria-busy="loading" @submit.prevent="handleLogin">
            <div v-if="loginError" class="errorbar" :class="{ 'errorbar--info': loginErrorKind === 'info' }" :role="loginErrorKind === 'info' ? 'status' : 'alert'">{{ loginError }}</div>
            <label class="field" :class="{ 'field--error': errors.name }">
              <span class="field__label">管理员账号</span>
              <input
                ref="nameInput"
                v-model.trim="loginForm.name"
                type="text"
                class="field__input"
                placeholder="请输入管理员账号"
                autocomplete="username"
                :aria-invalid="!!errors.name"
                :aria-describedby="errors.name ? 'login-err-name' : undefined"
                @blur="touch('name')"
                @input="clearLoginError"
              />
              <span v-if="errors.name" id="login-err-name" class="field__error" role="alert">{{ errors.name }}</span>
            </label>

            <label class="field" :class="{ 'field--error': errors.password }">
              <span class="field__label">密码</span>
              <span class="field__pwd">
                <input
                  ref="passwordInput"
                  v-model="loginForm.password"
                  :type="showPwd ? 'text' : 'password'"
                  class="field__input"
                  placeholder="请输入密码"
                  autocomplete="current-password"
                  :aria-invalid="!!errors.password"
                  :aria-describedby="errors.password ? 'login-err-password' : undefined"
                  @blur="touch('password')"
                  @input="clearLoginError"
                />
                <button
                  type="button"
                  class="field__eye"
                  :title="showPwd ? '隐藏密码' : '显示密码'"
                  :aria-label="showPwd ? '隐藏密码' : '显示密码'"
                  @click="showPwd = !showPwd"
                >
                  <Eye v-if="showPwd" :size="17" :stroke-width="1.75" />
                  <EyeOff v-else :size="17" :stroke-width="1.75" />
                </button>
              </span>
              <span v-if="errors.password" id="login-err-password" class="field__error" role="alert">{{ errors.password }}</span>
            </label>

            <label class="remember">
              <input v-model="loginForm.remember" type="checkbox" />
              <span>记住本机登录状态</span>
            </label>

            <button type="submit" class="btn-primary btn-primary--block" :disabled="loading">
              {{ loading ? '正在登录…' : '登录后台' }}
            </button>

            <div class="switch">
              <span>没有账号或无法登录？</span>
              <strong>请联系平台所有者开通</strong>
            </div>
          </form>
        </section>

        <aside class="auth__demo-side">
          <!-- 2026-10-15 用户拍板「结合设计语言设计属于 admin 的登录页，不照搬用户侧」：
               右侧是管理控制台的导航概览——分组与图标取自侧栏清单（manifest），
               沿用管理端设计语言（大写小字分组标签 + 线性图标条目 + --mk-* 令牌）。
               2026-12-09 文案降噪曾删掉标题与每组页面清单；2026-12-10 用户反问
               「怎么被改成这样子了」——降噪的理由是「侧栏里本来就能看到」，但登录页是
               未登录访客唯一能看到控制台结构的地方，侧栏此时并不在场。页面清单恢复；
               标题「真实学习者与虚拟学习者的教学观测台」按用户 2026-12-10 要求不再上屏。 -->
          <div class="cpreview">
            <p class="cpreview__cap">管理控制台</p>
            <ul class="cpreview__list">
              <li v-for="d in DOMAINS" :key="d.label" class="cpreview__row">
                <span class="cpreview__ico" aria-hidden="true">
                  <component :is="d.icon" :size="17" :stroke-width="1.75" />
                </span>
                <span class="cpreview__text">
                  <strong>{{ d.label }}</strong>
                  <small>{{ d.sub }}</small>
                </span>
              </li>
            </ul>
          </div>
        </aside>
      </div>
    </main>

    <footer class="auth__footer">
      <img :src="isDark ? '/favicon-dark.png' : '/favicon.png'" alt="" class="auth__footer-logo" />
      <span>WenFlow Admin</span>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref, type Component } from 'vue'
/* 密码显隐图标：模板用了 <Eye>/<EyeOff> 却从未 import → 按钮点得动但图标空白
   （同 EyeOff 幽灵图标一类，2026-09-29 修） */
import {
  Eye, EyeOff, FlaskConical, Megaphone, ScrollText, Sparkles, Users,
} from 'lucide-vue-next'
import { useIsDark } from '@/composables/useIsDark';

const isDark = useIsDark();

/* 右侧导览的域清单：分组名与图标与侧栏清单（manifest.ts）同源，是「控制台里有什么」的
   静态事实，不含任何运行期计数——登录页不展示会过期的数字。
   2026-12-10：sub 恢复（2026-12-09 曾以「侧栏里能看到」为由删除，但登录页没有侧栏）。
   2026-10-27 用户「账号与接入组不要了，组内页面移到运营」：侧栏收成 5 组，
   本清单同步；2026-11-01 模型与接入与系统运维四页签合并为「系统设置」，仍在运营组。 */
const DOMAINS: { label: string; sub: string; icon: Component }[] = [
  { label: '总览与运营', sub: '平台总览、运营中心（反馈、成就、公告、站内通知与平台方向）', icon: Megaphone },
  { label: '学习业务', sub: '目标对话、学习路径、教学会话、学习状态与复习积压', icon: Users },
  { label: '仿真评测', sub: '学习者卡库、虚拟学习者运行与会话评审报告', icon: FlaskConical },
  { label: '引擎编排', sub: '字段流转与 Skill 目录', icon: Sparkles },
  { label: '观测与系统', sub: '健康中心、执行日志、成本分析、用户账号、审计日志与系统设置', icon: ScrollText }
]
import { useRoute, useRouter } from 'vue-router'
import { adminAuthApi, markAdminSession } from '@/api/adminApi'
import { toast } from '../../utils/toast'
import { localStorageSafe, sessionStorageSafe, STORAGE_KEYS } from '../../utils/storage'
import { useAdminLoginGate } from './admin-shell/useAdminLoginGate'

const router = useRouter()
const route = useRoute()
const loading = ref(false)
const showPwd = ref(false)

/* 凭证错误兜底文案单源（R6 复读单源化）：服务端无 message 与请求异常两条路径共用一份 */
const LOGIN_FAILED_MSG = '登录失败，请检查账号密码'

const loginForm = reactive({
  name: '',
  password: '',
  remember: false
})

const errors = reactive({
  name: '',
  password: ''
})
/* 登录页失效提示 / Cookie 自举门控（SH-01/SH-02）：loginError 由 gate 持有，kind 决定红/中性提示 */
const { loginError, loginErrorKind, clearLoginError, markAdminPresence } = useAdminLoginGate()
/** 是否已提交过一次（审核 #23）：首次提交前 blur 不出字段级红字 */
const submitted = ref(false)
const nameInput = ref<HTMLInputElement | null>(null)
const passwordInput = ref<HTMLInputElement | null>(null)

/* 侧栏右侧面板的两次迭代留痕：审核 #26 的自创「安全机制」三牌（2026-10-14 退役）→
   用户侧目标对话演示的复制（同日）→ 2026-10-15 用户拍板「设计属于 admin 的登录页，
   不照搬」回收为控制台导览。三条机制的「可核实性」一直由实现保证、与面板无关：
   HttpOnly Cookie（adminApi.ts 会话标记）、429 限流（本页 handleLogin 分支）、
   跨标签广播（adminApi.ts clearAdminSession）。 */

function touch(key: 'name' | 'password') {
  // 审核 #23（2026-10-06）：首次提交前的 blur 不该报错——只是从账号框点到密码框，
  // 红字与 aria-invalid 就出现，读作「刚填的就被判错」。提交过一次后 blur 校验照旧。
  if (!submitted.value) return
  if (key === 'name') errors.name = loginForm.name ? '' : '请输入管理员账号'
  if (key === 'password') errors.password = loginForm.password ? '' : '请输入密码'
}

const safeRedirect = () => {
  const value = Array.isArray(route.query.redirect) ? route.query.redirect[0] : route.query.redirect
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/admin/overview'
  try {
    const target = new URL(value, window.location.origin)
    if (target.origin !== window.location.origin || !target.pathname.startsWith('/admin/')) {
      return '/admin/overview'
    }
    // 旧运营后台书签 /admin/console → 新总览（router 亦有 /admin/console 兼容重定向）
    if (
      target.pathname === '/admin/console' ||
      target.pathname === '/admin/login'
    ) {
      return '/admin/overview'
    }
    // 深链恢复：校验通过后回到管理员原本要去的页面（含 query/hash）
    return `${target.pathname}${target.search}${target.hash}`
  } catch {
    return '/admin/overview'
  }
}

const handleLogin = async () => {
  // 审核 #24②：重试必须先清掉上一次的横幅，否则旧失败文案跨请求留着
  clearLoginError()
  // 审核 #23：提交过一次后，blur 才允许出字段级红字
  submitted.value = true
  touch('name')
  touch('password')
  if (errors.name || errors.password) {
    // 审核 #25①：字段级错误已内联（role=alert），焦点同时落到第一个非法输入
    const firstInvalid = errors.name ? nameInput.value : passwordInput.value
    firstInvalid?.focus()
    return
  }
  if (loading.value) return

  loading.value = true
  try {
    const response = await adminAuthApi.login(loginForm)

    if (response.data.success) {
      const { user } = response.data.data

      markAdminSession(loginForm.remember)
      markAdminPresence()
      const storage = loginForm.remember ? localStorageSafe : sessionStorageSafe
      storage.setItem(STORAGE_KEYS.ADMIN_USER, JSON.stringify(user))

      toast.success('登录成功')
      await router.replace(safeRedirect())
    } else {
      const msg = response.data.message || LOGIN_FAILED_MSG
      // 服务端失败统一进顶部横幅：凭证错误不属于「用户名格式」字段级问题，不挂到 errors.name。
      // 审核 #25③：横幅 role=alert 已播报一次，同文 toast 是第二次重复播报——只留横幅（常驻可读）。
      loginError.value = msg
    }
  } catch (error: any) {
    const status = error?.response?.status
    /* 后端对登录失败有账号/IP 双维度锁定，429 会带「登录失败次数过多，请 N 秒后重试」与
       remainingTime（默认锁 15 分钟）——直接用它，别在前端猜一个时长。
       其余失败也优先用服务端 message；都没有时给「是什么故障 + 下一步」，不用泛泛的兜底话术。 */
    const rawMessage = error?.response?.data?.error?.message
    const serverMsg = typeof rawMessage === 'string' ? rawMessage.trim() : ''
    const msg = status === 429
      ? serverMsg || '登录失败次数过多，请等待一段时间后再登录'
      : !status || status >= 500 ? '登录服务暂时不可用，稍后可重新提交'
      : serverMsg || LOGIN_FAILED_MSG
    loginError.value = msg
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  // 审核 #33（2026-10-06）：模板 autofocus 在懒加载路由下不可靠（实测落地焦点停在 div，
  // 键盘用户要 Tab 4 次才进账号框）。改为挂载后显式聚焦账号输入框。
  // 延后到路由 afterEach（router/index.ts:492 把焦点交给 #app-main）之后执行，
  // 否则会被它覆盖回 div；rAF 在浏览器下一帧跑，晚于 nextTick 的 afterEach 回调。
  requestAnimationFrame(() => nameInput.value?.focus())
})
</script>

<style scoped>
.auth {
  min-height: 100vh;
  position: relative;
}

.auth__main {
  position: relative;
  min-height: 0; /* HIGHRES-B-03：footer 在 3400 档 58.5px，原减 56 猜高会纵溢 3px；由 flex 分配 */
  display: grid;
  justify-items: center;
  align-content: center;
  gap: 30px;
  padding: 48px 20px 40px;
}

.auth__logo {
  display: inline-flex;
}

.auth__logo img {
  height: 84px;
  width: auto;
  display: block;
}

.auth__card {
  width: min(820px, 100%);
  display: grid;
  grid-template-columns: 1fr 1fr;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  box-shadow: var(--wf-shadow-overlay);
  overflow: hidden;
}

/* 大屏（2000-2799）：卡片与内容放大；2800+ 交由 v2.css zoom 机制 */
@media (min-width: 2000px) and (max-width: 2799px) {
  .auth__logo img { height: 96px; }
  .auth__card {
    width: min(1080px, 100%);
    border-radius: var(--wf-radius-xl);
  }
  .auth__form-side { padding: 36px 40px 28px; gap: 22px; }
  .auth__demo-side { padding: 36px 36px 38px; }
  .auth__main { gap: 36px; }
}

.auth__form-side {
  padding: 26px 28px 28px;
  display: grid;
  gap: 18px;
  align-content: start;
}

.auth__card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.auth__pill {
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  /* 审核 #30（2026-10-06）：静态文字不用交互蓝（SPEC §0「蓝只许出现在可交互/选中上」），
     胶囊保留形状，文字降为中性色 */
  color: var(--mk-muted);
  background: color-mix(in srgb, var(--mk-blue) 9%, transparent);
  padding: 5px 12px;
  border-radius: var(--wf-radius-sm);
}

.auth__back {
  /* 热区：原来只有文字行高 19px，低于 24px 鼠标可点下限；纵向补内边距到 ~27px */
  display: inline-block;
  padding: 4px 2px;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--faint);
  text-decoration: none;
  transition: color 0.15s ease;
}

.auth__back:hover {
  color: var(--blue-deep);
}

.head {
  display: grid;
  gap: 5px;
}

.head :is(h1, h2) {
  margin: 0;
  font-size: var(--mk-fs-display);
}

.form {
  display: grid;
  gap: var(--wf-space-3);
}

.field {
  display: grid;
  gap: var(--wf-space-1);
}

.field__label {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--muted);
}

.field__input {
  width: 100%;
  border: 1px solid var(--line);
  /* 审核 #21（2026-10-06）：控件档圆角 = --wf-radius-md(8px)，原 12px 是面板档 */
  border-radius: var(--wf-radius-md);
  padding: 11px 14px;
  font: inherit;
  font-size: var(--mk-fs-body);
  color: var(--ink);
  background: var(--surface);
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
  box-sizing: border-box;
}

/* 禁用态底色档（对齐 .mk-field__input:disabled）：缺了它禁用输入框与可编辑态同貌 */
.field__input:disabled {
  background: var(--mk-input-disabled-bg);
  cursor: not-allowed;
}

.field__input:focus {
  border-color: var(--mk-blue);
  box-shadow: var(--mk-focus-ring);
}

/* 审核 #32（2026-10-06）：输入族焦点环收敛为一套——本地已是「蓝边 + ring」，
   再叠 v2.css 全局 :focus-visible 的 2px outline 会成双环（中间留缝）。
   此处对输入框关掉全局 outline，保留蓝边 + ring（SPEC §0.5 输入族口径）。 */
.field__input:focus-visible {
  outline: none;
}

.field--error .field__input {
  border-color: color-mix(in srgb, var(--wf-color-danger) 60%, transparent);
}

.field--error .field__input:focus {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--wf-color-danger) 12%, transparent);
}

/* 审核 #21：错误文字对齐原语 .mk-field__err（micro/600），原 body/500 既大一档又轻 */
.field__error {
  font-size: var(--mk-fs-micro);
  color: var(--mk-red-strong);
  font-weight: 600;
}

/* 中性提示（SH-01 首次未登录直达）：沿用 errorbar 的条状版式，但不标红——「请先登录」不是错误 */
.v2-page .errorbar.errorbar--info { background: var(--mk-blue-bg); border-color: color-mix(in srgb, var(--mk-blue) 26%, transparent); color: var(--mk-blue-text); }

.field__pwd {
  position: relative;
  display: block;
}

.field__pwd .field__input {
  padding-right: 42px;
}

.field__eye {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  width: 28px;
  height: 28px;
  border: 0;
  /* 审核 #21：眼睛钮同属控件档（8px），原 6px 是行内芯片档 */
  border-radius: var(--wf-radius-md);
  background: transparent;
  color: var(--faint);
  cursor: pointer;
  display: grid;
  place-items: center;
  transition: color 0.15s ease, background 0.15s ease, transform 0.12s ease;
}

.field__eye:hover {
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--mk-blue) 7%, transparent);
}

.field__eye:active {
  transform: translateY(-50%) scale(0.94);
}

/* 审核 #31（2026-10-06）：整行 18px / 复选框 15px 低于本文件为「返回首页」定的 24px 可点下限，
   纵向补内边距到 ~24px（与 .auth__back 同判例）；勾选框同步微调 */
.remember {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 3px 0;
  min-height: 24px;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--muted);
  cursor: pointer;
  user-select: none;
}

.remember input {
  width: 17px;
  height: 17px;
  accent-color: var(--blue);
}

.btn-primary--block {
  justify-content: center;
  width: 100%;
  /* 审核 #27（2026-10-06）：登录主按钮此前走用户侧面板档（实测 47px 高 / 16px 圆角），
     是全 admin 侧唯一一颗——收敛为控件档 8px 圆角 + lg 高度（padding 9px 22px ≈ 41px，
     对齐 SPEC §0.5「lg 36-40 / 登录主按钮 40」与 .mk-btn 的 8px）。
     只在本页 scoped 收敛（不动 v2.css 的认证页共享基线，避免连带注册页）；
     ≥2000 档 v2.css 的认证页阶梯（padding 14px / 16px）特异性更高，照旧接管。 */
  border-radius: var(--wf-radius-md);
  padding: 9px 22px;
  font-size: var(--mk-fs-emphasis);
  transition: background 0.15s ease, transform 0.15s ease;
}

.btn-primary--block:active:not(:disabled) {
  transform: scale(0.98);
}

.btn-primary--block:disabled {
  opacity: 0.6;
  cursor: default;
  box-shadow: none;
}

.switch {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  font-size: var(--mk-fs-body);
  color: var(--muted);
  text-align: center;
}

.switch strong {
  color: var(--ink);
  font-weight: 800;
}

.auth__demo-side {
  /* 管理端「次级表面」令牌做右侧分区底：亮色 #eef2fa / 暗色 #27282c，明暗自动翻转，
     与白色表单侧形成两色卡片（管理端侧栏与内容区的分色语言）。 */
  background: var(--mk-surface-2);
  border-left: 1px solid var(--mk-line);
  padding: 26px 26px 28px;
  display: grid;
  align-content: center;
}

/* ---------- 控制台导览（右侧）：管理端设计语言的大写小字分组标签 + 线性图标条目 ---------- */
.cpreview {
  display: grid;
  gap: var(--wf-space-3);
}
.cpreview__cap {
  margin: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.12em;
  color: var(--mk-faint);
  user-select: none;
}
/* .cpreview__title：定位标题按用户 2026-12-10 要求不上屏（分组说明保留） */
.cpreview__list {
  list-style: none;
  margin: 2px 0 0;
  padding: 0;
  display: grid;
  gap: 11px;
}
.cpreview__row {
  display: grid;
  grid-template-columns: 28px 1fr;
  gap: var(--wf-space-3);
  align-items: start;
}
.cpreview__ico {
  display: inline-flex;
  width: 28px;
  height: 28px;
  align-items: center;
  justify-content: center;
  border-radius: var(--wf-radius-md);
  background: var(--surface);
  border: 1px solid var(--line);
  color: var(--muted);
}
.cpreview__ico svg { display: block; }
@media (prefers-reduced-motion: no-preference) {
  .auth__card {
    animation: admin-auth-in 0.45s var(--wf-ease-out) both;
  }
  .errorbar,
  .field__error {
    animation: admin-alert-in 0.18s var(--wf-ease-out) both;
  }
}
@keyframes admin-auth-in {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: none; }
}
@keyframes admin-alert-in {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
}
.cpreview__text {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.cpreview__text strong {
  font-size: var(--mk-fs-body);
  font-weight: 600;
  color: var(--ink);
}
.cpreview__text small {
  font-size: var(--mk-fs-micro);
  color: var(--muted);
  line-height: 1.55;
}

.auth__footer {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--wf-space-2);
  padding: 14px 20px 18px;
  border-top: 1px solid var(--line);
  color: var(--faint);
  font-size: var(--mk-fs-micro);
  background: var(--v2nav-bg);
}

.auth__footer-logo {
  height: 14px;
  width: 14px;
  border-radius: var(--wf-radius-xs);
  opacity: 0.8;
}

/* ===== 深色模式（data-theme=dark）：卡片阴影随变量反转（.auth__demo-side 底色走
   --mk-surface-2，明暗自动翻转，无需覆写） ===== */
[data-theme='dark'] .auth__card {
  box-shadow: var(--wf-shadow-overlay);
}

@media (max-width: 760px) {
  .auth__logo img { height: 60px; }

  .auth__card {
    grid-template-columns: 1fr;
  }

  .auth__demo-side {
    border-left: 0;
    border-top: 1px solid var(--line);
    padding: 20px 22px 22px;
  }

  .auth__form-side {
    padding: 22px 20px 24px;
  }
}

@media (max-width: 480px) {
  .auth__demo-side {
    display: none;
  }

  .auth__main {
    padding: 36px 14px 28px;
    min-height: calc(100vh - 52px);
  }
}
/* 审核 #35（2026-10-06）：登录页带 .v2-page 类，继承了 v2.css「为底部 dock 留白 72px」的规则，
   而 /admin/login 不渲染 V2Nav（底部 dock）——390 视口下文档比视口高 71px、页脚之下凭空多出
   一条可滚动空白带。scoped 选择器特异性高于 v2.css 的 .v2-page，就地还给真正有 dock 的页面。 */
@media (max-width: 1023.98px) {
  .auth { padding-bottom: 0; }
}
@media (min-width: 2800px) { .auth.v2-page .auth__card { width: min(1080px, 100%); } } /* HIGHRES-B-03：2800+ 保持 1080，别比 2560 窄 */
</style>
