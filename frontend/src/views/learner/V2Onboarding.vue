<template>
  <div class="ob v2-page">
    <main class="ob__main">
      <router-link to="/" class="ob__logo">
        <img :src="isDark ? '/logo-dark.png' : '/logo.png'" alt="问流 WenFlow" />
      </router-link>

      <section class="ob__card">
        <!-- 步骤进度（4 段）：对读屏可感知——当前步标 aria-current（走查 2026-09-27 P3）。
             第 1 屏是「总览」，正文只列 3 个能力步；这里补 1 / 4 文案，避免「下面 1-2-3 写完了，
             上面还有 3 格没走」的误读。
             2026-11-06 走查：页内 kicker pill（「第二步 · 输入」等）退场——顶部「第 N / 4 步」
             进度已表达页序号，同屏两处步骤计数是重复；各页标题直读。 -->
        <div class="ob__progress">
          <span v-for="i in totalSteps" :key="i" :class="{ 'is-on': i <= step }" :aria-current="i === step ? 'step' : undefined"></span>
          <small class="ob__progress-label">第 {{ step }} / {{ totalSteps }} 步</small>
        </div>

        <Transition name="ob-swap" mode="out-in">
          <!-- ===== 第 1 步：认识问流（平台做什么） ===== -->
          <!-- R14（2026-12-22）首次引导语气：说人话、给时长、给结果、低压力；不用内部术语与催促词，步骤数/状态机/导航功能名不动，第 4 步仍只有 R13 的两个出口 -->
          <div v-if="step === 1" key="s1" class="ob__page">
            <h1 class="ob__title">欢迎，{{ userName }}</h1>
            <!-- 「不用先囤课/不用写计划」的保证统一收在第 2 步的关键词条（走查 2026-09-27：跨步重复） -->
            <p class="ob__sub">第一次来？不用准备什么：说一件最近真想解决的事，问流会帮你排出一条学习路径——先学什么、后学什么、今天做什么，都写清楚。</p>

            <!-- 三步流程是信息性内容（全页唯一讲清产品用法的文案），不对读屏隐藏；
                 仅纯装饰的箭头图标标记 aria-hidden。
                 2026-11-11 复核：顶部「第 1 / 4 步」是引导自身进度，本卡片 1-2-3 是产品用法，
                 两组数字同屏且都带序号，仍会被读成「4 步里只走了 3 步」。加一行小标题把两组
                 计数分开说明，编号保留（顺序本身是信息）。 -->
            <p class="ob__flow-label">问流怎么用 · 3 步</p>
            <div class="ob__flow">
              <span class="ob__flow-item">
                <i>1</i>
                <strong>说出问题</strong>
                <small>一句话就行</small>
              </span>
              <span class="ob__flow-arrow" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8z"/></svg>
              </span>
              <span class="ob__flow-item">
                <i>2</i>
                <strong>生成路径</strong>
                <small>分成小步骤</small>
              </span>
              <span class="ob__flow-arrow" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8z"/></svg>
              </span>
              <span class="ob__flow-item">
                <i>3</i>
                <strong>开始学习</strong>
                <small>每天一步</small>
              </span>
            </div>
            <p class="ob__hint">4 步大约 1 分钟 · 不想看随时可以跳过</p>
            <div class="ob__nav">
              <span></span>
              <button type="button" class="ob__cta" @click="next">看看怎么用
                <svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8z"/></svg>
              </button>
            </div>
          </div>

          <!-- ===== 第 2 步：输入（怎么开始） ===== -->
          <div v-else-if="step === 2" key="s2" class="ob__page">
            <h1 class="ob__title">说说最近想解决的一件事</h1>
            <!-- R14：「边界」「目标/阶段安排」等术语换成第一次来能听懂的话；「随时」只用于讲可跳过/可调整 -->
            <p class="ob__sub">不用想得很完整，像聊天一样说一句就行。问流会再问你几句：之前接触过多少、每天能拿出多少时间，一般几分钟就能把方向定下来。</p>

            <div class="ob__demo" aria-hidden="true">
              <div class="ob__demo-bar">
                <span>目标规划</span>
                <span class="ob__chip">先聊几句</span>
              </div>
              <div class="ob__bubble ob__bubble--user">看数据报告总被相关性误导，想系统建立概率与贝叶斯思维</div>
              <div class="ob__bubble ob__bubble--ai">
                <img :src="isDark ? '/favicon-dark.png' : '/favicon.png'" alt="" />
                <div class="ob__bubble-body">
                  <p>好，我们先把问题说小一点。你更想先打通哪一块？</p>
                  <div class="ob__demo-tags">
                    <span class="is-on">基率与条件概率直觉</span>
                    <span>区分相关与因果</span>
                  </div>
                </div>
              </div>
            </div>

            <div class="ob__notes">
              <span>不用先选一门课</span><span>不用先写完整计划</span><span>方向可以改</span>
            </div>
            <p class="ob__hint">聊完会先给出方向方案，你确认后才开始生成路径</p>
            <div class="ob__nav">
              <button type="button" class="ob__back" @click="prev">‹ 上一步</button>
              <button type="button" class="ob__cta" @click="next">下一步
                <svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8z"/></svg>
              </button>
            </div>
          </div>

          <!-- ===== 第 3 步：生成路径 ===== -->
          <div v-else-if="step === 3" key="s3" class="ob__page">
            <h1 class="ob__title">聊完，你会拿到一条学习路径</h1>
            <p class="ob__sub">问流会把你的事拆成几个阶段，每个阶段再分成几件具体的小事。打开就知道今天先做哪一件。</p>

            <div class="ob__demo" aria-hidden="true">
              <div class="ob__demo-bar">
                <span>学习路径</span>
                <span class="ob__chip">概率与贝叶斯思维</span>
              </div>
              <div class="ob__demo-stages">
                <div class="ob__stage is-done"><i>✓</i><b>打基础</b><small>已完成</small></div>
                <div class="ob__stage is-on"><i>2</i><b>先验与更新</b><small>当前阶段</small></div>
                <div class="ob__stage"><i>3</i><b>因果推断</b><small>待开始</small></div>
              </div>
              <div class="ob__demo-prog"><i style="--w: 42%"></i></div>
              <div class="ob__demo-action ob__demo-action--stack">
                <span class="ob__demo-action__tag">今日行动</span>
                <span class="ob__demo-action__body"><b>用贝叶斯框架重算一次误报率</b><small>阶段 2 / 3</small></span>
              </div>
            </div>
            <!-- R14：原「拆成阶段与任务 / 生成失败信息不丢」是内部口径，换成能听懂的承诺 -->
            <div class="ob__notes">
              <span>大目标拆成小步骤</span><span>进度自动保存</span><span>不合适随时能调</span>
            </div>
            <p class="ob__hint">路径生成一般 1–2 分钟 · 没成功可以重试，不用重说</p>
            <div class="ob__nav">
              <button type="button" class="ob__back" @click="prev">‹ 上一步</button>
              <button type="button" class="ob__cta" @click="next">下一步
                <svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8z"/></svg>
              </button>
            </div>
          </div>

          <!-- ===== 第 4 步：学习 ===== -->
          <div v-else key="s4" class="ob__page">
            <h1 class="ob__title">每天打开学习台，今天做什么已经排好</h1>
            <p class="ob__sub">不用自己排计划：学习台会把今天的一小步放在最前面，点开就能学。</p>

            <!-- 这是写给所有新用户的静态样例（真实学习台此时是空态），故卡头带「示例」角标、指标只给不带具体数值的说明（走查 2026-10-08 #7） -->
            <div class="ob__demo" aria-hidden="true">
              <div class="ob__demo-bar">
                <span>学习台</span>
                <span class="ob__sample">示例</span>
                <!-- 2026-11-04 走查：卡头绿 chip 与下方行动行蓝标同写「今日行动」重复，删卡头一枚；
                     行动行标签保留（与第 3 步同款），故 .ob__chip--green 也一并退役 -->
              </div>
              <div class="ob__demo-action">
                <span class="ob__demo-action__tag">今日行动</span>
                <span class="ob__demo-action__body"><b>完成今日一步：先验与更新</b><small>来自「概率与贝叶斯思维」</small></span>
              </div>
              <!-- R14：样例指标从「健康度 / 学习疲劳 / 最优训练区」换成状态 / 精力 / 建议，第一次来也读得懂 -->
              <div class="ob__demo-metrics">
                <span><small>状态</small><b>良好</b></span><span><small>精力</small><b>够用</b></span><span><small>建议</small><b class="is-good">按常规节奏</b></span>
              </div>
              <div class="ob__demo-tip">边学边问 · 听不懂就换一种讲法 · 节奏可调</div>
            </div>
            <p class="ob__hint">{{ step4Hint }}</p>
            <div class="ob__nav">
              <button type="button" class="ob__back" @click="prev">‹ 上一步</button>
              <!-- 新用户此时还没有路径，学习台必然是空态；主按钮直接送到第一步真实动作
                   （规划目标），学习台降为可选的次入口（2026-12-11 学员走查）。 -->
              <button type="button" class="ob__cta" :disabled="finishing" @click="goGoal">
                <span v-if="finishing" class="spinner spinner--sm" aria-hidden="true"></span>
                {{ finishing ? '正在进入…' : (safeRedirect ? '继续' : '开始规划') }}
                <svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8z"/></svg>
              </button>
            </div>

            <router-link to="/dashboard" class="ob__goal" @click="finishing ? $event.preventDefault() : markDone()">先看看学习台 ›</router-link>
          </div>
        </Transition>

        <!-- 跳过引导（第 1–3 步可见）；第 4/4 步由上方「先看看学习台」承接唯一次级出口 -->
        <button v-if="step < totalSteps" type="button" class="ob__later" :disabled="finishing" @click="goDashboard">跳过引导</button>
      </section>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useIsDark } from '@/composables/useIsDark';

const isDark = useIsDark();
import { useRoute, useRouter } from 'vue-router'
import { useUserStore } from '@/stores/user'
import api from '@/utils/api'
import { sessionStorageSafe } from '@/utils/storage'

const router = useRouter()
const route = useRoute()
const userStore = useUserStore()

const userName = computed(() => userStore.user?.name || '同学')

const totalSteps = 4
const step = ref(1)

/* 待补发标记：onboarding 接口失败时本地已写 completed=true，store 的 false 缓存
   TTL 只对 false 生效、之后不会再有重拉，必须自己记一笔（走查 2026-09-27 P2） */
const ONBOARDING_PENDING_KEY = 'wf_onboarding_pending'

/* 与登录/注册页同一套同源校验：守卫把用户弹来引导页时存了 ?redirect=，
   完成/跳过后应回原目标而不是一刀切 /dashboard（走查 2026-09-27 P2） */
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

/* R14：第 4 步讲清主 CTA 去向；带 redirect 时主 CTA 是「继续」，说明换成回刚才的页面 */
const step4Hint = computed(() => safeRedirect.value ? '回到刚才的页面后，随时可以从「目标规划」开始；不着急的话，先逛逛学习台也行。' : '现在还没有学习路径：点「开始规划」先和问流聊几句，确认方向后就会生成；不着急的话，先逛逛学习台也行。');

function next() {
  if (step.value < totalSteps) step.value++
}

function prev() {
  if (step.value > 1) step.value--
}

/* 标记引导完成（完成或跳过时调用）。本地档案先写、回写请求后台发送，导航不等接口：
   此前 await 回写（默认 60s 超时），弱网下「跳过引导/开始规划/先看看学习台」会一直卡在引导页。
   失败写待补发标记，下次进入本页且仍为登录态时静默补发一次（onMounted 下方）。 */
function markDone(): Promise<void> {
  userStore.markOnboardingCompleted()
  return api.post('/users/me/onboarding').then(() => {
    sessionStorageSafe.removeItem(ONBOARDING_PENDING_KEY)
  }).catch(() => {
    /* 失败不阻塞导航；写待补发标记，下次进入本页且仍为登录态时静默补发一次 */
    try { sessionStorageSafe.setItem(ONBOARDING_PENDING_KEY, '1') } catch { /* 隐私模式静默放弃 */ }
  })
}

/* 补发：登出后补发只会 401，仅在仍登录时执行。
   同时兜底「已完成仍停在引导页」：路由守卫已双向门控，但组件直挂/缓存恢复时
   仍可能先渲染，这里拉一次档案并做同样的跳转，避免刷新后回到第 1 步。 */
onMounted(async () => {
  const profile = await userStore.ensureProfile().catch(() => null)
  if (profile?.onboardingCompleted === true) {
    router.replace(safeRedirect.value || '/dashboard')
    return
  }
  if (sessionStorageSafe.getItem(ONBOARDING_PENDING_KEY) && userStore.isLoggedIn) {
    markDone()
  }
})

const finishing = ref(false)

/* 引导只教「怎么用」，目标规划交给 /goal-conversation 自己完成 */
async function goDashboard() {
  if (finishing.value) return
  finishing.value = true
  try {
    const pending = markDone()
    router.replace(safeRedirect.value || '/dashboard')
    await pending
  } finally {
    finishing.value = false
  }
}

/* 第 4 步主入口：新用户没有路径时，真实下一步是规划目标而不是空学习台 */
async function goGoal() {
  if (finishing.value) return
  finishing.value = true
  try {
    const pending = markDone()
    router.replace(safeRedirect.value || '/goal-conversation')
    await pending
  } finally {
    finishing.value = false
  }
}
</script>

<style scoped>
.ob {
  /* 除以 zoom：1600+ 档有 zoom 时 min-height:100vh 会渲染成 1.08 个视口高，
     页面凭空多出 8% 滚动（v2.css zoom ⚠ 注释同款问题） */
  min-height: calc((100vh - var(--wf-anb-h, 0px)) / var(--vp-zoom, 1));
  position: relative;
}

.ob__main {
  position: relative;
  min-height: calc((100vh - var(--wf-anb-h, 0px)) / var(--vp-zoom, 1));
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 22px;
  padding: 40px 20px;
  /* overflow-safe 居中：空间充足时垂直居中，内容超高时从顶部排布（避免顶边被裁无法滚回） */
}
.ob__logo { margin-top: auto; }
.ob__card { margin-bottom: auto; }

.ob__logo { display: inline-flex; }
.ob__logo img { height: 44px; width: auto; display: block; }
/* 原型 wf-pob__logo：rise 0.6s（newui 1235 行），复用全局 v2-rise 关键帧 */
@media (prefers-reduced-motion: no-preference) {
  .ob__logo { animation: v2-rise 0.6s var(--wf-ease-out) both; }
}

.ob__card {
  width: min(520px, 100%);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl); /* 圆角阶梯：卡片 */
  box-shadow: none; /* 1.2 一致性：平面卡片 0 阴影 */
  padding: 26px 30px 24px;
  text-align: center;
  animation: ob-card-in 0.65s cubic-bezier(0.16,1,0.3,1) both;
}
@keyframes ob-card-in {
  from { opacity: 0; transform: translateY(16px); }
  to   { opacity: 1; transform: translateY(0); }
}

/* 大屏（2K/4K 桌面）：520px 定宽卡在 3840px 视口下视觉过小，按断点放大卡片与主字号
   （1600 档必须 ≥ 基准 21px：曾写 20px 造成「越大屏字越小」的反向跳变） */
@media (min-width: 1600px) {
  .ob__card { width: min(660px, 100%); padding: 34px 44px 32px; border-radius: var(--wf-radius-overlay); /* 大屏放大交给 zoom/宽度，圆角保持 16 阶 */ }
  .ob__title { font-size: calc(22px * var(--mk-fs-scale)); }
  .ob__sub { font-size: calc(15px * var(--mk-fs-scale)); }
  .ob__logo img { height: 52px; }
}
@media (min-width: 2560px) {
  .ob__card { width: min(780px, 100%); padding: 42px 56px 40px; }
  .ob__title { font-size: calc(30px * var(--mk-fs-scale)); }
  .ob__sub { font-size: calc(16.5px * var(--mk-fs-scale)); }
  .ob__logo img { height: 60px; }
}

/* 步骤进度：4 段 */
.ob__progress {
  display: flex;
  gap: 6px;
  justify-content: center;
  align-items: center;
  margin-bottom: 20px;
}
.ob__progress-label {
  margin-left: 8px;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--faint);
  font-variant-numeric: tabular-nums;
}
.ob__progress span {
  width: 34px; height: 4px;
  border-radius: var(--wf-radius-pill);
  background: color-mix(in srgb, var(--line) 70%, transparent);
  transition: background-color 0.18s ease, width 0.18s var(--wf-ease-out);
}
.ob__progress span.is-on { background: var(--blue); }
.ob__progress span[aria-current="step"] { width: 44px; }

/* 步骤切换动画：原型 wf-screen-in = 纵向 8px 上浮（原 translateX(±14px) 是横向推移）。
   2026-12-11 C 端移动走查：out-in 的 140+220ms 加进度条 280ms，快速连点会像卡了半秒；
   进出各自压到 80/160ms，并在过渡期禁掉旧页点击，避免连点跨两步。 */
.ob-swap-enter-active {
  transition: opacity 0.16s var(--wf-ease-out), transform 0.16s var(--wf-ease-out);
  pointer-events: none;
}
.ob-swap-leave-active {
  transition: opacity 0.08s ease-in, transform 0.08s ease-in;
  pointer-events: none;
}
.ob-swap-enter-from {
  opacity: 0;
  transform: translateY(8px);
}
.ob-swap-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}
@media (prefers-reduced-motion: reduce) {
  .ob__card { animation: none; }
  .ob-swap-enter-active,
  .ob-swap-leave-active { transition: none; }
}

.ob__page { display: grid; gap: 0; }

.ob__title {
  margin: 0 0 8px;
  font-size: calc(21px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--ink);
  line-height: 1.35;
}

.ob__sub {
  margin: 0 0 20px;
  font-size: calc(13.5px * var(--mk-fs-scale));
  line-height: 1.75;
  color: var(--muted);
}

/* ===== 第 1 步：三步流程条 ===== */
.ob__flow-label {
  margin: 0 0 8px;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--faint);
}
.ob__flow {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-bottom: 24px;
}
.ob__flow-item {
  display: grid;
  gap: 2px;
  justify-items: center;
  padding: 12px 10px 10px;
  flex: 1;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl); /* 圆角阶梯：卡片 */
  background: color-mix(in srgb, var(--surface) 96%, var(--canvas));
}
.ob__flow-item i {
  font-style: normal;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  width: 20px; height: 20px;
  display: grid; place-items: center;
  border-radius: 50%;
  margin-bottom: 3px;
}
.ob__flow-item strong { font-size: calc(13px * var(--mk-fs-scale)); color: var(--ink); }
.ob__flow-item small { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
.ob__flow-arrow { color: var(--blue); opacity: 0.7; flex: none; }

/* ===== 第 2-4 步：产品演示卡 ===== */
.ob__demo {
  text-align: left;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl); /* 圆角阶梯：卡片 */
  background: color-mix(in srgb, var(--surface) 97%, var(--canvas));
  padding: 14px;
  display: grid;
  gap: 10px;
  margin-bottom: 14px;
}
.ob__demo-bar {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--ink);
}
.ob__demo-bar span:first-child { flex: 1; }
/* 「示例」角标（走查 2026-10-08 #7）：演示卡里的数据是静态样例，
   必须一眼看出不是本人的学习台数据（真实学习台此刻还是空态） */
.ob__sample {
  flex: none;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--faint);
  border: 1px solid var(--line);
  padding: 2px 8px;
  border-radius: var(--wf-radius-pill);
}
.ob__chip {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  padding: 3px 8px;
  border-radius: var(--wf-radius-pill);
}

/* 聊天演示（第 2 步） */
.ob__bubble {
  display: flex;
  gap: var(--wf-space-2);
  padding: 9px 12px;
  border-radius: var(--wf-radius-lg) var(--wf-radius-lg) var(--wf-radius-lg) var(--wf-radius-xs); /* 圆角阶梯：面板 + 内芯尾角 */
  font-size: calc(12.5px * var(--mk-fs-scale));
  line-height: 1.55;
  max-width: 86%;
}
.ob__bubble--user {
  justify-self: end;
  border-radius: var(--wf-radius-lg) var(--wf-radius-lg) var(--wf-radius-xs) var(--wf-radius-lg);
  color: var(--ink);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--blue) 16%, transparent);
}
.ob__bubble--ai {
  color: var(--ink);
  background: var(--surface);
  border: 1px solid var(--line);
  /* 2026-12-16 P3 收口：静态 AI 气泡不是悬浮层/弹层，0 阴影 */
  box-shadow: none;
}
/* 原型 wf-pavatar：24px / radius 8 / 白底 + line 描边 */
.ob__bubble--ai img {
  width: 24px;
  height: 24px;
  flex: none;
  margin-top: 1px;
  border-radius: var(--wf-radius-md);
  background: var(--surface);
  border: 1px solid var(--line);
  object-fit: cover;
}
.ob__bubble-body p { margin: 0 0 7px; }
.ob__demo-tags { display: flex; gap: 6px; flex-wrap: wrap; }
.ob__demo-tags span {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--muted);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-pill);
  padding: 3px 9px;
}
.ob__demo-tags span.is-on {
  color: var(--blue-deep);
  border-color: color-mix(in srgb, var(--blue) 45%, transparent);
  background: color-mix(in srgb, var(--blue) 7%, transparent);
}

/* 路径演示（第 3 步） */
.ob__demo-stages { display: flex; gap: var(--wf-space-2); }
.ob__stage {
  flex: 1;
  display: grid;
  gap: 2px;
  padding: 9px 10px;
  /* 非当前阶段的弱化只落在边框/图标上，不整卡降透明度（走查 2026-10-08 #6）：
     原 opacity:.72 会把卡内 12px 的「已完成 / 待开始」一起压到 2.93:1（< 4.5:1），
     比当前阶段同名文字（5.07:1）淡一大截；边框仍按原 72% 合成值保持原有轻重。 */
  border: 1px solid color-mix(in srgb, var(--line) 72%, transparent);
  border-radius: var(--wf-radius-xl);
  background: var(--surface);
}
.ob__stage i {
  font-style: normal;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--faint);
  width: 18px; height: 18px;
  display: grid; place-items: center;
  border: 1px solid var(--line);
  border-radius: 50%;
  opacity: 0.72; /* 纯装饰图标照旧弱化；文字不参与这条透明度 */
}
.ob__stage b { font-size: calc(12px * var(--mk-fs-scale)); color: var(--ink); }
.ob__stage small { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
.ob__stage.is-done i {
  color: var(--green-ink);
  border-color: color-mix(in srgb, var(--mk-green) 40%, transparent);
  background: color-mix(in srgb, var(--mk-green) 10%, transparent);
}
.ob__stage.is-on {
  opacity: 1;
  border-color: color-mix(in srgb, var(--blue) 45%, transparent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--blue) 8%, transparent);
}
.ob__stage.is-on i {
  opacity: 1;
  color: var(--text-on-primary);
  border-color: var(--blue);
  background: var(--blue);
}
.ob__demo-prog {
  height: 5px;
  border-radius: var(--wf-radius-pill);
  background: color-mix(in srgb, var(--line) 60%, transparent);
  overflow: hidden;
}
.ob__demo-prog i {
  display: block;
  height: 100%;
  width: var(--w);
  background: linear-gradient(90deg, var(--blue), var(--blue-deep));
  border-radius: var(--wf-radius-pill);
}
@media (prefers-reduced-motion: no-preference) {
  .ob__demo-prog i {
    animation: ob-prog-fill 0.8s var(--wf-ease-out) 0.15s both;
  }
}
@keyframes ob-prog-fill {
  from { width: 0; }
  to { width: var(--w); }
}

/* 今日行动行（第 3/4 步共用） */
.ob__demo-action {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
  padding: 11px 12px;
  border: 1px solid color-mix(in srgb, var(--blue) 22%, transparent);
  border-radius: var(--wf-radius-xl);
  background: color-mix(in srgb, var(--blue) 6%, transparent);
}
/* 第 3 步：竖向堆叠（chip 在上、标题在下，与真实学习台「今日行动」样式一致，避免任何横向重叠） */
.ob__demo-action--stack {
  display: grid;
  justify-items: start;
  gap: 6px;
}
.ob__demo-action__tag {
  flex: none;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  line-height: 1;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  padding: 5px 7px;
  border-radius: var(--wf-radius-sm);
  white-space: nowrap;
}
.ob__demo-action__body { display: grid; gap: 3px; min-width: 0; }
.ob__demo-action b { font-size: calc(13px * var(--mk-fs-scale)); color: var(--ink); }
.ob__demo-action small { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }

/* 学习状态指标（第 4 步） */
.ob__demo-metrics {
  display: flex;
  gap: var(--wf-space-2);
}
.ob__demo-metrics span {
  flex: 1;
  display: grid;
  gap: 2px;
  padding: 9px 10px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  background: var(--surface);
}
.ob__demo-metrics small { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
.ob__demo-metrics b { font-size: calc(15px * var(--mk-fs-scale)); color: var(--ink); }
.ob__demo-metrics b.is-good { font-size: calc(12px * var(--mk-fs-scale)); color: var(--green-ink); }
.ob__demo-tip {
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--muted);
  text-align: center;
  padding-top: 2px;
}

/* 关键词条（第 2/3 步） */
.ob__notes {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
  margin-bottom: 18px;
}
.ob__notes span {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--muted);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-pill);
  padding: 4px 10px;
  background: var(--surface);
}

/* R14：每步一句预期说明（大概多久 / 会得到什么 / 没成功怎么办），低对比小字不抢主操作 */
.ob__hint { margin: -6px 0 16px; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.6; color: var(--faint); text-wrap: pretty; }

/* 底部导航 */
.ob__nav { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
/* 第 1 步只有一个动作（没有「上一步」）：与卡片自身的居中排版同轴（2026-12-03 多分辨率走查
   P3-1：桌面端 CTA 被空 span + space-between 顶到右下角，「跳过引导」居中在卡下方，两个出口
   不在同一条竖线上）。有「上一步」的步骤仍是两端对齐。判例同下方 ≤640 块的同一条注释。 */
.ob__nav:not(:has(.ob__back)) { justify-content: center; }
.ob__nav:not(:has(.ob__back)) > span:empty { display: none; }
.ob__back {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600;
  color: var(--muted);
  background: none; border: 0;
  padding: 6px 10px;
  cursor: pointer;
  border-radius: var(--wf-radius-md);
  transition: color 0.15s ease, background 0.15s ease, transform 0.12s ease;
}
.ob__back:hover { color: var(--blue-deep); background: color-mix(in srgb, var(--blue) 6%, transparent); }
.ob__back:active { transform: scale(0.98); }

.ob__cta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 11px 26px;
  font-size: calc(14.5px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--text-on-primary);
  /* 实色 --blue（原蓝渐变 + 25% 发光一并退役） */
  background: var(--blue);
  border: 0;
  /* 2026-12-16 设计契约首批：主 CTA 收回控件档 8px（原 16px）；高度/内边距/字号不变 */
  border-radius: var(--wf-radius-md);
  cursor: pointer;
  transition: transform 0.18s, background 0.18s;
}
/* 原型 wf-pob__cta:hover 的 translateY(-1px) + 投影加深已删（2026-10-02「友好而平」）：
   hover 只允许改底色；按压反馈移交给 :active。 */
.ob__cta:hover {
  background: var(--wf-color-primary-dark);
}
.ob__cta:active {
  transform: scale(0.98);
}

/* 第 4 步唯一一次级出口（不抢 goal 的活，只给入口；跳过引导在该步隐藏；主 CTA 收尾时拦截点击） */
.ob__goal {
  /* 整行可点且 ≥36px 高（走查 2026-09-27：原 19px 高的整条链接触控不达标） */
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  margin-top: 14px;
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  text-decoration: none;
  border-radius: var(--wf-radius-md);
  transition: color 0.15s ease, background 0.15s ease;
}
.ob__goal:hover { text-decoration: underline; }

.ob__later {
  display: block;
  margin: 14px auto 0;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--faint);
  background: none;
  border: 0;
  /* 28px → 36px（mobile:spec 的 lt36 门禁）：这是第 1–3 步的跳过出口（第 4 步换 .ob__goal）。
     保持 display:block + margin auto 居中，靠 line-height 居中文字；换 flex 会撑满整行、丢掉「一枚小字按钮」的样子。 */
  padding: 4px 8px;
  min-height: 44px;
  line-height: 36px;
  cursor: pointer;
  border-radius: var(--wf-radius-md);
  transition: color 0.15s, background 0.15s;
}
.ob__later:hover {
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 6%, transparent);
}

@media (max-width: 640px) {
  .ob__card { padding: 22px 16px 18px; border-radius: var(--wf-radius-overlay); }
  .ob__title { font-size: calc(18px * var(--mk-fs-scale)); }
  .ob__progress span { width: 24px; }
  .ob__progress span[aria-current="step"] { width: 32px; }
  .ob__flow-item { padding: 10px 6px 8px; }
  .ob__flow-item strong { font-size: calc(12px * var(--mk-fs-scale)); }
  .ob__stage small { display: none; }
}

/* 暗色卡片阴影：--wf-shadow-raised 暗档自动翻转，原字面量覆写退役 */
/* 暗色 CTA 投影不再单列：--blue 在暗档已翻转，color-mix 随之变亮（原型也只有一条） */

/* ===== 移动端收敛（2026-09-24 反馈） ===== */
@media (max-width: 640px) {
  /* logo 放大一档（44 → 56）：引导页里 logo 是唯一的品牌元素，
     44px 放在手机上比下方卡片还弱（2026-09-24 反馈「logo 可以再大一点」） */
  .ob__logo img { height: 56px; }
  /* 主容器留白：实测 390 下 .ob__main 上下 40px + 模块间距 22px，比卡片自己的
     22/16/18/16（≤640 块已收）还大——容器留白比内容卡还厚，收到 28/16 + 间距 16 */
  .ob__main { gap: var(--wf-space-4); padding: 28px 16px; }
}
@media (max-width: 640px) {
  /* 主 CTA 收一档：原 14.5px / 11×26 内边距在 390 宽下是 132×44 的实心蓝块，
     与卡内其余元素（12~13.5px）不成比例；降到 14px / 9×18（≈114×39）。
     纵向内边距保留 9px，触控高度仍在可用区间。 */
  .ob__cta {
    padding: 9px 18px;
    font-size: calc(14px * var(--mk-fs-scale));
    /* 圆角与基档同为控件档 8px（--wf-radius-md），此处不再重复声明 */
    /* 原此处还有一档移动端专用蓝色发光（0 5px 14px / 22%），随主 CTA 一并退役 */
  }
  /* 第 1 步只有 CTA 一个动作，原来的「空 span + space-between」把它顶到右下角，
     左侧留白比按钮还宽；卡片自身是居中排版，移动端让 CTA 居中、上一步贴左。
     空 span 是第 1 步的占位，居中时它仍占一个 10px gap，会让按钮偏右 5px，故隐藏。 */
  .ob__nav { position: relative; justify-content: center; }
  .ob__nav > span:empty { display: none; }
  .ob__back { position: absolute; left: 0; top: 50%; transform: translateY(-50%); }
}
@media (max-width: 420px) {
  .ob__nav:has(.ob__back) { justify-content: space-between; }
  .ob__back { position: static; transform: none; }
}
@media (max-width: 360px) {
  .ob__demo-metrics { flex-wrap: wrap; }
  .ob__demo-metrics span { min-width: calc(50% - 4px); }
}
</style>
