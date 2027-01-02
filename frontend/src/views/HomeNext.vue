<template>
  <div class="hn">
    <MarketingNav :logged-in="loggedIn" />

    <main id="top">
      <!-- Hero：大字 + 舞台示意 -->
      <section class="hn-hero hn-shell">
        <div class="hn-hero__copy">
          <span class="hn-pill">问流 · 从问题到学习路径</span>
          <h1>先说清你想解决的事，<br />再开始学习。</h1>
          <!-- 2026-11-04 去「帮你」代劳预设，改陈述动作 -->
          <p>
            不用整理成完美目标。问流理出方向、生成路径，学习台直接给出今天能动手的一步。没有预置课程和题库，路径和课都按你的问题现场生成。
          </p>
          <div class="hn-hero__cta">
            <router-link :to="primaryPath" class="hn-btn hn-btn--primary hn-btn--lg" @click.capture="onPrimaryClick">{{ primaryLabel }}</router-link>
            <!-- 2026-11-28：全局 html smooth 已撤（性能走查），锚点平滑改为显式 scrollTo——
                 behavior 写在调用里，不再依赖全局 CSS。 -->
            <a href="#how" class="hn-btn hn-btn--ghost hn-btn--lg" @click.prevent="scrollToHow">看产品怎么走</a>
          </div>
        </div>

        <!-- 2026-12-20 P2：页脚 Demo 不再指回站点根（https://wenflow.org/ 是本站，等同重载首页）；
             给 Hero 交互演示一个本页锚点，页脚「产品演示」落到这里。 -->
        <aside id="demo" class="hn-stage" aria-label="产品演示（静态示例，不可交互）" ref="stageEl">
          <div class="hn-stage__chat" aria-hidden="true">
            <div class="hn-stage__bar">
              <span>目标规划<em class="hn-demo-sample">示例演示</em></span>
              <span class="hn-chip">澄清问题</span>
            </div>
            <div class="hn-bubble hn-bubble--user" :class="{ 'hn-demo--off': phase < 1 }">翻开上市公司财报就懵，想系统看懂企业真实盈利质量</div>
            <div class="hn-bubble hn-bubble--ai" :class="{ 'hn-demo--off': phase < 2 }">
              <img :src="isDark ? '/favicon-dark.png' : '/favicon.png'" alt="" />
              <div>
                <!-- 回复常驻布局，只把可见性交给相位：打字态若换成矮一截的 dots，
                     卡片会从 317 长到 378，首屏下面的 band 整段下移（2026-11-26 用户反馈）。 -->
                <div v-if="phase < 3" class="hn-typing__dots" aria-label="正在输入"><i /><i /><i /></div>
                <p :class="{ 'hn-demo--hidden': phase < 3 }">先不急着背指标。你现在卡在哪一步？</p>
                <div class="hn-tags" :class="{ 'hn-demo--hidden': phase < 3 }">
                  <span class="hn-tag" :class="{ 'hn-tag--on': phase >= 4 }">✓ 分不清三张表勾稽</span>
                  <span class="hn-tag">看不出利润水分</span>
                </div>
              </div>
            </div>
            <div class="hn-stage__result" :class="{ 'hn-demo--off': phase < 5, 'is-hot': phase === 5 }">
              <small>下一步</small>
              <strong>生成可执行的学习路径</strong>
              <em>约 2 分钟</em>
            </div>
          </div>
          <div class="hn-stage__desk" aria-hidden="true">
            <div class="hn-stage__bar">
              <span>学习台<em class="hn-demo-sample">示例演示</em></span>
              <span class="hn-chip hn-chip--green">今日行动</span>
            </div>
            <p class="hn-stage__from">来自「系统读懂公司财报」</p>
            <h3>从利润表和现金流的反差看盈利质量</h3>
            <div class="hn-stage__meta">
              <span>阶段 1 / 3</span>
              <span>约 25 分钟</span>
            </div>
            <div class="hn-stage__prog"><i style="--w: 11%" /></div>
            <span class="hn-stage__go">下一步 · 开始学习</span>
          </div>
        </aside>
      </section>

      <!-- 痛点：全宽对比带 -->
      <section class="hn-band">
        <div class="hn-shell hn-band__in">
          <div class="hn-band__side" v-reveal>
            <span>常见开始</span>
            <h2>先囤课、囤资料、囤清单。</h2>
            <p>内容越来越多，今天仍不知道做哪一步。</p>
          </div>
          <div class="hn-band__arrow" aria-hidden="true"><span>→</span></div>
          <div class="hn-band__side hn-band__side--on" v-reveal="{ delay: 120 }">
            <span>问流的开始</span>
            <h2>先说出真实场景。</h2>
            <p>追问边界、基础与时间，再落到今天能动手的任务。</p>
          </div>
        </div>
      </section>

      <!-- 怎么走：四步闭环（对应 目标规划 / 学习路径 / 学习台 / 学习状态 四个面） -->
      <section id="how" class="hn-flow hn-shell">
        <div class="hn-section" v-reveal>
          <span class="hn-pill">怎么开始</span>
          <h2>从一句话，到一次完整的学习闭环。</h2>
          <p>不用先写完整计划。先聊清目标，再生成<span class="hn-keep">路径</span>，然后按回合学，学完看状态、排复习。</p>
        </div>
        <ol class="hn-flow__grid">
          <li v-for="(s, i) in steps" :key="s.t" v-reveal="{ delay: i * 70 }">
            <span>{{ i + 1 }}</span>
            <strong>{{ s.t }}</strong>
            <p>{{ s.d }}</p>
            <em>{{ s.where }}</em>
          </li>
        </ol>
      </section>

      <!-- 学习台：错位分栏 -->
      <section class="hn-desk hn-shell">
        <div class="hn-desk__copy" v-reveal>
          <h2>边学边管住节奏与复习。</h2>
          <p>学完之后，薄弱点下节课<span class="hn-keep">接着练</span>，复习按遗忘曲线排。学习负荷和学习疲劳<span class="hn-keep">一起看</span>，状态低就把节奏放慢。</p>
          <ul>
            <li><strong>学习负荷</strong>这周一共学了多少</li>
            <li><strong>学习疲劳</strong>现在还能不能继续</li>
            <li><strong>复习安排</strong>薄弱点按遗忘曲线回来</li>
          </ul>
        </div>
        <div class="hn-desk__card" v-reveal="{ delay: 140 }">
          <div class="hn-panel">
            <div class="hn-stage__bar">
              <span>学习状态</span>
              <span class="hn-chip hn-chip--green">近 7 天</span>
            </div>
            <div class="hn-state__metrics">
              <div><span>学习负荷</span><b>42.0</b></div>
              <div><span>学习疲劳</span><b>58.5</b></div>
              <div><span>整体状态</span><b class="hn-state__form">需要休息</b></div>
            </div>
            <div class="hn-stage__prog"><i style="--w: 58%" /></div>
            <!-- 2026-11-04 删「按…即可」教用法尾巴，只留状态陈述 -->
            <div class="hn-state__hint">
              整体状态偏低，今天以复习或轻量任务为主。
            </div>
          </div>
        </div>
      </section>

      <!-- 全宽收尾 -->
      <section class="hn-end">
        <div class="hn-end__in" v-reveal>
          <h2>用 2 分钟，理出<span class="hn-keep">一条</span>能执行的路径。</h2>
          <div class="hn-end__acts">
            <router-link :to="primaryPath" class="hn-btn hn-btn--primary hn-btn--lg" @click.capture="onPrimaryClick">{{ primaryLabel }}</router-link>
            <!-- 原型 wf-pend：主 CTA「从一个问题开始」→ 注册；次 CTA「已有账号，登录」→ 登录 -->
            <router-link v-if="showSecondary" :to="secondaryPath" class="hn-btn hn-btn--light hn-btn--lg">{{ loggedIn ? '回到学习台' : '已有账号，登录' }}</router-link>
          </div>
        </div>
      </section>
    </main>

    <footer class="hn-foot">
      <div class="hn-shell hn-foot__in">
        <div class="hn-foot__brand">
          <img :src="isDark ? '/favicon-dark.png' : '/favicon.png'" alt="" />
          <span>问流 WenFlow</span>
          <em>从问题到学习路径</em>
        </div>
        <div class="hn-foot__links">
          <router-link to="/">首页</router-link>
          <router-link to="/vision">愿景</router-link>
          <a href="https://github.com/wenflow-org/wenflow" target="_blank" rel="noreferrer">GitHub</a>
          <!-- 2026-12-20 P2：仓库无独立 Demo 路由/域名，原外链是本站根地址（点回自己）。
               改为本页 Hero 交互演示锚点（真实目标 #demo，平滑滚动同 scrollToHow）。 -->
          <a href="#demo" @click.prevent="scrollToDemo">产品演示</a>
        </div>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useIsDark } from '@/composables/useIsDark';
import { scrollToDemo, scrollToHow } from '@/utils/homeDemoAnchor';

const isDark = useIsDark();
import MarketingNav from '@/components/MarketingNav.vue'
import { usePublicSession } from '@/composables/usePublicSession'
import { usePublicCta } from '@/composables/usePublicCta'

/* 登录态：本地标记 + 仅 Cookie 有效时的会话自举（PUB-04）；CTA 跟随注册开关（PUB-06）。 */
const { loggedIn } = usePublicSession()
const { primaryPath, primaryLabel, secondaryPath, showSecondary, onPrimaryClick } = usePublicCta(loggedIn)

const steps = [
  { t: '澄清目标', d: '从最近卡住的事开始。\n把范围收到今天能动手。', where: '目标规划' },
  { t: '生成路径', d: '先得到阶段与任务。\n之后按学习情况重排。', where: '学习路径' },
  { t: '回合学习', d: '讲、问、检查，白板随讲解更新\n答偏了当场指出。', where: '学习台' },
  { t: '复习与状态', d: '薄弱点按遗忘曲线回头练。\n状态低就放缓节奏。', where: '学习状态' }
]

/* Hero 对话演示：用户提问 → 正在输入 → AI 回复 → 选中标签 → 高亮结果，然后停在结果上。
   phase 99 = 全部静态可见（reduced-motion 时的兜底，不跑时间轴）。

   2026-11-07 用户反馈「首页这个地方循环播放了」：原先播完两轮会整卡淡出（phase 7）
   再回到 phase 0 重播，淡出那一帧整张卡变成半透明灰（截图里就是这一帧）——落地页
   反复闪一下再重来，读起来像卡住重启，而不是演示。现在只播一遍并停在完成态：
   - 去掉 phase 7 淡出与回 0 的循环项（不再有半透明帧）；
   - 时间轴跑完即停（demoDone），IntersectionObserver 重进视口也不再重播；
   - 观察视口只为「进视口才开始播」（首屏以下的访客滑动到舞台时才启动），不是循环开关。 */
const phase = ref(
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 99
    : 0
)

const demoTimeline: Array<[number, number]> = [
  [1, 220],   // 用户气泡出现
  [2, 320],   // 输入中
  [3, 420],   // AI 回复
  [4, 420],   // 选中标签
  [5, 360],   // 高亮结果
  [6, 1200]   // 停留（终态，不再淡出/重播）
]

const stageEl = ref<HTMLElement | null>(null)
let demoTimer: ReturnType<typeof setTimeout> | null = null
let demoIndex = 0
let demoDone = false
let demoVisible = false
let demoObserver: IntersectionObserver | null = null

function stopDemo() {
  if (demoTimer) {
    clearTimeout(demoTimer)
    demoTimer = null
  }
}

function runDemoStep() {
  if (!demoVisible || demoDone || phase.value === 99) return
  if (demoIndex >= demoTimeline.length) {
    demoDone = true
    return
  }
  const [nextPhase, delay] = demoTimeline[demoIndex]
  demoIndex++
  demoTimer = setTimeout(() => {
    if (!demoVisible) return
    phase.value = nextPhase
    runDemoStep()
  }, delay)
}

onMounted(() => {
  if (phase.value === 99) return
  /* 只在舞台首次进入视口时启动时间轴；播完即停（不重播，见上方注释）。
     离屏期间不必暂停——时间轴最多 4 秒就跑完，没有常驻空转。 */
  demoObserver = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      demoVisible = true
      runDemoStep()
      // 时间轴只走一遍：进视口一次后就不再需要观察
      demoObserver?.disconnect()
    },
    { threshold: 0.15 }
  )
  if (stageEl.value) demoObserver.observe(stageEl.value)
})

onUnmounted(() => {
  stopDemo()
  demoObserver?.disconnect()
})
</script>

<style scoped>
.hn {
  --ink: var(--mk-ink);
  --muted: var(--mk-muted);
  --faint: var(--mk-faint);
  --line: var(--mk-line);
  --canvas: var(--mk-bg);
  --surface: var(--mk-surface);
  /* 原型 --soft：浅灰实色，band / end / footer 的全宽底色（亮暗两档自动推导） */
  --soft: color-mix(in srgb, var(--surface) 92%, var(--ink));
  /* 收尾 CTA：亮色用 --wf-neutral-900 的深藏青；暗色不能用会翻转的 --mk-ink，
     改用画布与品牌蓝混合，保持「比页面更深一层」的压页效果。 */
  --navy: var(--wf-neutral-900);
  --on-navy: var(--wf-text-on-primary);
  --tint-blend: color-mix(in srgb, var(--blue) 10%, transparent);
  /* 唯一品牌蓝走 --mk-*（暗色由 --mk-blue 自动翻转到 #5b8def，不再写暗色覆写） */
  --blue: var(--mk-blue);
  --blue-deep: var(--mk-accent-deep);
  --cyan: #43b0d8;
  /* 原型 --green-ink：绿字与 ink 混 78%，亮/暗两档随 --mk-green / --mk-ink 自动推导 */
  --green: var(--mk-green);
  --green-deep: color-mix(in srgb, var(--mk-green) 78%, var(--mk-ink));
  --accent: var(--mk-purple);
  --ease: var(--wf-ease-out);
  [data-theme='dark'] & {
    --ink: var(--mk-ink);
    --muted: var(--mk-muted);
    --faint: var(--mk-faint);
    --line: var(--mk-line);
    --canvas: var(--mk-bg);
    --surface: var(--mk-surface);
    --cyan: #5fc3e6;
    --navy: color-mix(in srgb, var(--mk-bg) 76%, var(--mk-blue) 24%);
    --tint-blend: color-mix(in srgb, var(--blue) 14%, transparent);
  }
  min-height: 100vh;
  background: var(--canvas);
  color: var(--ink);
  font-family: "PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", Inter, sans-serif;
  overflow-x: clip;
}

.hn-shell {
  width: min(1180px, calc(100% - 48px));
  margin: 0 auto;
}
@media (max-width: 1366px) {
  /* 与顶栏/愿景同一条 1120 边界：720p/768p 桌面整页不再贴边 */
  .hn-shell {
    width: min(1120px, calc(100% - 48px));
  }
}

/* Nav 由 MarketingNav 组件提供（首页/愿景共用同一份导航） */

main {
  position: relative;
  z-index: 1;
}

/* Hero：对照原型 .wf-phero（985-991）。导航已改 sticky，不再需要 120px 顶部让位 */
.hn-hero {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(300px, 420px);
  gap: 44px;
  align-items: center;
  padding: 64px 0 52px;
}
/* 首屏浅方格底纹（2026-11-30）：借回七月版的展厅空气感——
   只在 hero 背后铺一层 36px 网格，中心向外淡出，不干扰正文可读性。 */
.hn-hero::before {
  content: '';
  position: absolute;
  z-index: 0;
  inset: -72px -96px auto;
  height: calc(100% + 150px);
  pointer-events: none;
  background-image:
    linear-gradient(to right, color-mix(in srgb, var(--line) 30%, transparent) 1px, transparent 1px),
    linear-gradient(to bottom, color-mix(in srgb, var(--line) 30%, transparent) 1px, transparent 1px);
  background-size: 36px 36px;
  -webkit-mask-image: radial-gradient(120% 90% at 62% 32%, black 0%, transparent 74%);
  mask-image: radial-gradient(120% 90% at 62% 32%, black 0%, transparent 74%);
}
/* 右侧柔蓝光晕（2026-11-30）：和方格一起借回签名档的展厅空气感，
   只铺在演示卡背后，不改变卡片本身的材质。 */
.hn-hero::after {
  content: '';
  position: absolute;
  z-index: 0;
  top: -80px;
  right: -70px;
  width: min(560px, 52vw);
  aspect-ratio: 1;
  pointer-events: none;
  background: radial-gradient(closest-side, color-mix(in srgb, var(--blue) 10%, transparent), transparent 72%);
}
.hn-hero > * { position: relative; z-index: 1; }
@media (max-width: 900px) {
  .hn-hero::after { display: none; }
}
.hn-hero__copy {
  display: grid;
  gap: var(--wf-space-4);
}
.hn-pill {
  width: fit-content;
  padding: 7px 12px;
  border-radius: var(--wf-radius-pill);
  background: color-mix(in srgb, var(--blue) 9%, transparent);
  color: var(--blue-deep);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  letter-spacing: 0.04em;
}
.hn-hero h1 {
  margin: 0;
  font-size: clamp(34px, 5vw, 58px);
  line-height: 1.08;
  letter-spacing: -0.04em;
  max-width: 10em;
}
.hn-hero__copy > p {
  margin: 0;
  /* 36ch → 36em：2026-12-09 多分辨率走查实测，36ch 在 1440 视口下算出 373.8px，
     只放得下 21 个汉字，而父容器有 716px——右侧空 342px 却把文字折成 4 行。
     ch 量的是数字「0」宽度（17.71px 字号下 10.38px），中文正文是它的 1.71 倍。 */
  max-width: 36em;
  font-size: calc(17px * var(--mk-fs-scale));
  line-height: 1.75;
  color: var(--muted);
}
.hn-hero__cta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-3);
  margin-top: 4px;
}
/* 首屏 CTA：两个按钮统一宽度（原型 .wf-phero__cta .wf-pbtn） */
.hn-hero__cta .hn-btn {
  width: 200px;
  max-width: 100%;
}

/* 按钮基础样式（此前缺失导致 .hn-btn 全部渲染为裸文字链接；档位参照 vn-btn 体系） */
.hn-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 18px;
  /* 2026-12-16 设计契约首批：主 CTA 走控件档 8px（原 pill）；高度/内边距/字号不变 */
  border-radius: var(--wf-radius-md);
  font-size: calc(15px * var(--mk-fs-scale));
  font-weight: 800;
  text-decoration: none;
  border: 1px solid transparent;
  cursor: pointer;
  width: fit-content;
  /* 平面化后按钮已无投影，transition 里一并去掉 box-shadow */
  transition: transform 0.2s var(--ease), background 0.2s var(--ease), border-color 0.2s var(--ease), color 0.2s var(--ease);
}
/* 「友好而平」：取消 hover 上浮，悬停只允许改背景/描边/文字；
   按压反馈留给 :active 的 scale(0.98)。 */
.hn-btn:active {
  transform: scale(0.98);
}
/* 主按钮：实心品牌蓝，不再用 linear-gradient(135deg, …)；
   原先的 0 14px 30px 蓝色投影属于彩色光晕，一并退休。 */
.hn-btn--primary {
  color: var(--text-on-primary);
  background: var(--blue);
}
.hn-btn--primary:hover {
  background: var(--blue-deep);
}
/* 原型 wf-pbtn--ghost / --light：surface 实底 + line 描边（暗色随 --surface 自动跟随，无需覆写） */
.hn-btn--ghost {
  color: var(--ink);
  background: var(--surface);
  border-color: var(--line);
}
.hn-btn--ghost:hover {
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
  border-color: color-mix(in srgb, var(--blue) 28%, var(--line));
  color: var(--blue-deep);
}
.hn-btn--light {
  color: var(--blue-deep);
  background: var(--surface);
  border-color: var(--line);
}
.hn-btn--light:hover {
  background: color-mix(in srgb, var(--blue) 8%, var(--surface));
  border-color: color-mix(in srgb, var(--blue) 32%, var(--line));
}
.hn-btn--lg {
  min-height: 52px;
  padding: 0 26px;
  font-size: calc(16px * var(--mk-fs-scale));
}

/* Hero 入场编排：依次上浮，舞台卡从更大倾角回正 */
@media (prefers-reduced-motion: no-preference) {
  .hn-hero .hn-pill { animation: hn-rise 0.7s var(--ease) 0.05s both; }
  .hn-hero h1 { animation: hn-rise 0.8s var(--ease) 0.14s both; }
  .hn-hero__copy > p { animation: hn-rise 0.8s var(--ease) 0.24s both; }
  .hn-hero__cta { animation: hn-rise 0.8s var(--ease) 0.34s both; }
}
@keyframes hn-rise {
  from { opacity: 0; transform: translateY(26px); }
  to { opacity: 1; transform: translateY(0); }
}

/* 移动端：桌面装饰位移（translateX(18px)+rotate）会把卡片推出窄视口，归零防裁切 */
@media (max-width: 1023px) {
  .hn-stage__desk {
    transform: none;
  }
}

/* Stage */
.hn-stage {
  position: relative;
  display: grid;
  gap: 0;
  /* 单卡聚焦（2026-11-30）：原来上下两张各自旋转的微缩卡，视觉上像两个独立浮层；
     现在收成一张完整的产品卡——外层承担圆角/边框，内部两段用分隔线分区。
     2026-12-16 1.2 一致性：平面 1px solid var(--line)、0 阴影。 */
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  box-shadow: none;
  padding: 12px;
}
.hn-stage__chat,
.hn-stage__desk {
  background: transparent;
  border: 0;
  border-radius: var(--wf-radius-lg);
  padding: 14px;
  /* 去旋转：单卡内不再需要错位装饰；入场位移也一并取消，避免首屏截图出现半透明歪卡 */
  transform: none;
  animation: none;
}
.hn-stage__chat {
  background: color-mix(in srgb, var(--blue) 3%, transparent);
}
.hn-stage__desk {
  border-top: 1px solid color-mix(in srgb, var(--line) 45%, transparent);
  margin-top: 4px;
  padding-top: 16px;
}
/* 首屏之外的面板仍保持独立卡片语言（学习状态预览等）；1.2：平面 1px line + 0 阴影 */
.hn-panel {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  padding: 18px;
  box-shadow: none;
}
.hn-stage__bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  color: var(--ink);
}
.hn-chip {
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  padding: 4px 9px;
  border-radius: var(--wf-radius-pill);
}
.hn-chip--green {
  color: var(--green-deep);
  background: color-mix(in srgb, var(--green) 12%, transparent);
}
.hn-bubble {
  font-size: var(--mk-fs-micro);
  line-height: 1.55;
  margin-bottom: 10px;
}
.hn-bubble--user {
  margin-left: auto;
  /* 单列断点下卡片会拉到 ~975px，92% 的气泡跟着变成一条横幅；
     420px 上限只在宽卡时生效，桌面 420 卡和手机 362 卡都保持原宽度。 */
  max-width: min(92%, 420px);
  padding: 10px 13px;
  border-radius: var(--wf-radius-xl) var(--wf-radius-xl) var(--wf-radius-xs) var(--wf-radius-xl);
  color: var(--text-on-primary);
  /* 用户气泡同样退掉渐变，改实心品牌蓝（主色实心化是全站口径） */
  background: var(--blue);
}
.hn-bubble--ai {
  display: flex;
  gap: var(--wf-space-2);
}
.hn-bubble--ai img {
  width: 24px;
  height: 24px;
  border-radius: var(--wf-radius-md);
  border: 1px solid var(--line);
  background: var(--surface);
  flex: 0 0 auto;
}
.hn-bubble--ai > div {
  position: relative;
  background: var(--soft);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xs) var(--wf-radius-xl) var(--wf-radius-xl) var(--wf-radius-xl);
  padding: 10px 13px;
  color: var(--ink);
}
.hn-bubble--ai p {
  margin: 0;
  color: var(--ink);
  text-wrap: balance;
}
.hn-bubble--ai strong {
  color: var(--ink);
}
.hn-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 8px;
}
.hn-tag {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--muted);
  /* PUB-11：静态演示文本去胶囊外观，不再像可点选的筛选按钮（整卡标「示例演示」并 aria-hidden） */
  border: 0;
  background: transparent;
  padding: 2px 0;
}
.hn-tag--on {
  color: var(--blue-deep);
}
.hn-demo-sample {
  font-style: normal;
  margin-left: 6px;
  padding: 1px 6px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-pill);
  color: var(--faint);
  font-weight: 700;
}
/* 下一步结果条（原型外有意增强）：配色跟 --on 卡同语言 —— 蓝 5% 实底 + 蓝 18% 描边 */
.hn-stage__result {
  display: grid;
  gap: var(--wf-space-1);
  margin-top: 8px;
  padding: 14px;
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--blue) 5%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--blue) 18%, transparent);
}
.hn-stage__result small {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--blue-deep);
}
.hn-stage__result strong {
  font-size: var(--mk-fs-emphasis);
}
.hn-stage__result em {
  font-style: normal;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--faint);
  font-weight: 700;
}

/* 对话演示：相位切换由 script 时间轴驱动，这里只负责过渡 */
.hn-bubble--user,
.hn-bubble--ai,
.hn-stage__result {
  transition: opacity 0.45s var(--ease), transform 0.45s var(--ease);
}
.hn-bubble--ai p,
.hn-tags {
  transition: opacity 0.35s var(--ease);
}
.hn-demo--off {
  opacity: 0;
  transform: translateY(10px);
  pointer-events: none;
}
/* 只隐藏可见性、不撤出布局：回复的高度从第一帧就占住，打字态不会把卡片撑开 */
.hn-demo--hidden {
  visibility: hidden;
  opacity: 0;
}
.hn-typing__dots {
  /* 覆盖在常驻回复的中心，不参与高度计算 */
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  display: inline-flex;
  gap: var(--wf-space-1);
  align-items: center;
  min-height: 20px;
  min-width: 44px;
}
.hn-typing__dots i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--faint);
}
@media (prefers-reduced-motion: no-preference) {
  .hn-typing__dots i {
    animation: hn-dot 1s ease-in-out infinite;
  }
  .hn-typing__dots i:nth-child(2) { animation-delay: 0.15s; }
  .hn-typing__dots i:nth-child(3) { animation-delay: 0.3s; }
}
@keyframes hn-dot {
  0%, 100% { opacity: 0.35; transform: translateY(0); }
  50% { opacity: 1; transform: translateY(-3px); }
}
.hn-tag {
  transition: color 0.3s var(--ease), border-color 0.3s var(--ease), background 0.3s var(--ease);
}
.hn-stage__result.is-hot {
  animation: hn-glow 1.8s var(--ease) 1;
}
/* 「本阶段刚产出高热结果」的一次性提示脉冲。
   原实现是蓝色外扩光环（box-shadow 0 0 0 0→18px），已退役（批次 D）：
   环形阴影在本仓是**焦点环的专属形态**（唯一全站一圈 --mk-focus-ring），
   拿它做装饰动画等于让「键盘焦点」和「刚出了热结果」长得一样——
   两者一个可键盘到达、一个纯视觉事件，混用会污染焦点态的可辨识性。
   改为只脉冲 border-color：语义强度不变（蓝描边闪一下再退回常态），
   不产生任何投影，且不与焦点环撞形。
   终值必须与基础样式的实际 border-color 一致（.hn-stage__result 的
   color-mix(blue 18%, transparent)，不是 --line），否则动画结束会闪一下变色。 */
@keyframes hn-glow {
  0% { border-color: color-mix(in srgb, var(--blue) 55%, transparent); }
  100% { border-color: color-mix(in srgb, var(--blue) 18%, transparent); }
}
.hn-stage__from {
  margin: 0 0 5px;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--faint);
}
.hn-stage__desk h3,
.hn-panel h3 {
  margin: 0 0 10px;
  font-size: calc(17px * var(--mk-fs-scale));
  letter-spacing: -0.02em;
}
.hn-stage__meta {
  display: flex;
  gap: 10px;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--muted);
  margin-bottom: 10px;
}
.hn-stage__prog {
  height: 6px;
  border-radius: var(--wf-radius-pill);
  background: color-mix(in srgb, var(--ink) 8%, transparent);
  overflow: hidden;
  margin-bottom: 12px;
}
.hn-stage__prog i {
  display: block;
  height: 100%;
  width: var(--w, 0);
  border-radius: var(--wf-radius-pill);
  background: linear-gradient(90deg, var(--blue), var(--cyan));
}
/* hero 进度条随入场充能；desk 卡片的进度条随 v-reveal 充能 */
@media (prefers-reduced-motion: no-preference) {
  .hn-stage .hn-stage__prog i {
    animation: hn-prog 1.2s var(--ease) 1.15s both;
  }
}
@keyframes hn-prog {
  from { width: 0; }
  to { width: var(--w, 0); }
}
.rv .hn-stage__prog i {
  width: 0;
  transition: width 0.8s var(--ease) 0.15s;
}
.rv-in .hn-stage__prog i {
  width: var(--w, 0);
}
.hn-stage__go {
  display: inline-flex;
  /* PUB-11：改为静态「下一步」提示（原蓝底实心按钮外观让访客误以为可点，实际不可交互） */
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--blue-deep);
}

/* Band full-bleed：对照原型 .wf-pband（1015-1023）——卡片无 hover 位移 */
.hn-band {
  margin: 8px 0 44px;
  padding: 36px 0;
  background: var(--soft);
  border-block: 1px solid var(--line);
}
.hn-band__in {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  gap: 22px;
  /* stretch 让两张对比卡等高（4K 档左卡 h2 换行时右卡不再矮一截） */
  align-items: stretch;
}
.hn-band__side {
  display: grid;
  gap: var(--wf-space-2);
  padding: 22px;
  border-radius: var(--wf-radius-xl);   /* 批次 D：22px（档外）→ 16px */
  background: var(--surface);
  border: 1px solid var(--line);
}
.hn-band__side--on {
  background: color-mix(in srgb, var(--blue) 5%, var(--surface));
  border-color: color-mix(in srgb, var(--blue) 18%, transparent);
}
.hn-band__side span {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--faint);
}
.hn-band__side--on span {
  color: var(--blue-deep);
}
.hn-band__side h2 {
  margin: 0;
  font-size: clamp(20px, 2.4vw, 26px);
  letter-spacing: -0.02em;
  line-height: 1.2;
}
.hn-band__side p {
  margin: 0;
  font-size: var(--mk-fs-body);
  line-height: 1.7;
  color: var(--muted);
}
.hn-band__arrow {
  /* 卡片改 stretch 等高后，圆形徽章自身保持垂直居中（固定高不被拉伸） */
  align-self: center;
  width: 48px;
  height: 48px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: var(--text-on-primary);
  font-size: calc(20px * var(--mk-fs-scale));
  font-weight: 900;
  /* 圆形箭头徽标：品牌蓝实心化，不再用渐变 */
  background: var(--blue);
}
.hn-band__arrow span {
  display: block;
}
@media (prefers-reduced-motion: no-preference) {
  .hn-band__arrow span {
    animation: hn-nudge 2.4s var(--ease) infinite;
  }
}
@keyframes hn-nudge {
  0%, 100% { transform: translateX(0); }
  50% { transform: translateX(7px); }
}

/* Flow：四步闭环，卡片左对齐；不再用波浪线把五列串起来 */
.hn-flow {
  padding: 32px 0 64px;
  scroll-margin-top: 84px;
}
.hn-section {
  max-width: 44em;
  margin-bottom: 28px;
  display: grid;
  gap: var(--wf-space-3);
}
.hn-section h2 {
  margin: 0;
  font-size: clamp(28px, 3.6vw, 44px);
  letter-spacing: -0.035em;
  line-height: 1.1;
  text-wrap: balance;
}
/* 词组不拆行：balance 只均分行长，仍会把「今天」「一条」拆到两行 */
.hn-keep {
  white-space: nowrap;
}
.hn-section p {
  margin: 0;
  font-size: calc(16px * var(--mk-fs-scale));
  line-height: 1.75;
  max-width: 34em;
  color: var(--muted);
  text-wrap: balance;
}
.hn-flow__grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--wf-space-4);
}
/* 步骤卡：四列左对齐，内容吃满卡宽，不再把中文挤成居中的窄行 */
.hn-flow__grid li {
  display: grid;
  gap: 9px;
  justify-items: start;
  text-align: left;
  /* 默认 align-content:stretch 会把余量按行数摊开，序号/标题不在一条线上 */
  align-content: start;
  min-height: 196px;
  padding: 20px 18px;
  /* 批次 D：22px 圆角（档外）→ --wf-radius-xl；第四档投影 ink@6% 删除。
     步骤卡是静态卡，靠 border 分层即可。 */
  border-radius: var(--wf-radius-xl);
  background: var(--surface);
  border: 1px solid var(--line);
}
.hn-flow__grid span {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: var(--text-on-primary);
  font-size: calc(14px * var(--mk-fs-scale));
  font-weight: 900;
  /* 步骤序号圆牌：品牌蓝实心化，不再用渐变 */
  background: var(--blue);
}
.hn-flow__grid strong {
  font-size: var(--mk-fs-emphasis);
}
.hn-flow__grid p {
  margin: 0;
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  color: var(--muted);
  max-width: 100%;
  /* 卡描述按两句手动分两行，四张卡的行数和标签位置保持一致 */
  white-space: pre-line;
}
.hn-flow__grid em {
  font-style: normal;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  padding: 4px 9px;
  border-radius: var(--wf-radius-pill);
}

/* Desk */
.hn-desk {
  display: grid;
  grid-template-columns: 1.05fr 0.95fr;
  gap: var(--wf-space-12);
  align-items: center;
  padding: 64px 0 88px;
}
.hn-desk__copy h2 {
  margin: 0 0 14px;
  font-size: clamp(30px, 4vw, 44px);
  letter-spacing: -0.04em;
  line-height: 1.12;
  text-wrap: balance;
}
.hn-desk__copy > p {
  margin: 0 0 18px;
  font-size: var(--mk-fs-emphasis);
  line-height: 1.75;
  color: var(--muted);
  /* 38ch → 38em（ch 在中文下只有汉字的 0.58 倍，原值实际只放 22 字） */
  max-width: 38em;
}
.hn-desk__copy ul {
  list-style: none;
  margin: 0;
  padding: 2px 0 2px 18px;
  display: grid;
  gap: 14px;
  /* 一条细左竖线代替三张白卡：层次靠线，不靠再叠三层白底 */
  border-left: 2px solid color-mix(in srgb, var(--blue) 22%, var(--line));
}
.hn-desk__copy li {
  font-size: var(--mk-fs-body);
  line-height: 1.6;
  color: var(--muted);
}
.hn-desk__copy li strong {
  margin-right: 6px;
  color: var(--ink);
  font-weight: 800;
}
.hn-desk__card {
  margin-top: 12px;
}
.hn-state__metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 16px;
}
.hn-state__metrics > div {
  display: grid;
  gap: 3px;
  padding: 12px 14px;
  border-radius: var(--wf-radius-lg);
  background: var(--surface);
  border: 1px solid var(--line);
}
.hn-state__metrics span {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--faint);
}
.hn-state__metrics b {
  font-size: calc(20px * var(--mk-fs-scale));
  letter-spacing: -0.02em;
}
.hn-state__metrics .hn-state__form {
  font-size: calc(12px * var(--mk-fs-scale));
  line-height: 1.3;
  align-self: center;
  /* 12px 小字给深一档的绿（--green 是 5.0:1，这里 7.1:1 更稳，走查 2026-09-27） */
  color: var(--green-deep);
}
.hn-state__hint {
  margin-top: 12px;
  font-size: calc(13px * var(--mk-fs-scale));
  line-height: 1.6;
  color: var(--muted);
}

/* End full bleed：对照原型 .wf-pend（1036-1039） */
.hn-end {
  position: relative;
  padding: 60px 0 68px;
  /* 深藏青收尾（2026-11-30）：从签名档捞回「压住全页」的收尾块，
     亮色取 --wf-neutral-900，暗色走本地 --navy 混合，避免 --mk-ink 翻转成浅色。 */
  background: var(--navy);
  color: var(--on-navy);
  overflow: hidden;
  text-align: center;
}
.hn-end__in {
  position: relative;
  z-index: 1;
  /* 原型 .wf-pend 内层是 wf-pwrap（自带 48px 视口留白），这里等价收口到 640px */
  width: min(640px, calc(100% - 48px));
  margin: 0 auto;
  display: grid;
  gap: var(--wf-space-4);
  justify-items: center;
}
.hn-end h2 {
  margin: 0;
  font-size: clamp(26px, 3.6vw, 44px);
  letter-spacing: -0.035em;
  line-height: 1.12;
  /* 18ch → 18em（ch 在中文下只有汉字的 0.58 倍，原值实际只放 11 字） */
  max-width: 18em;
  text-wrap: balance;
  color: var(--on-navy);
}
.hn-end p {
  margin: 0;
  color: color-mix(in srgb, var(--on-navy) 72%, transparent);
  font-size: var(--mk-fs-emphasis);
  line-height: 1.7;
}
.hn-end__acts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-3);
  justify-content: center;
  margin-top: 8px;
}
/* 收尾块内的次按钮：深底上改成半透明白描边，保持与主按钮同一层级 */
.hn-end .hn-btn--light {
  color: var(--on-navy);
  background: color-mix(in srgb, var(--on-navy) 8%, transparent);
  border-color: color-mix(in srgb, var(--on-navy) 26%, transparent);
}
.hn-end .hn-btn--light:hover {
  color: var(--on-navy);
  background: color-mix(in srgb, var(--on-navy) 14%, transparent);
  border-color: color-mix(in srgb, var(--on-navy) 34%, transparent);
}

/* Foot */
.hn-foot {
  border-top: 1px solid var(--line);
  background: var(--soft);
}
.hn-foot__in {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 22px 0;
}
.hn-foot__brand {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-2);
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
}
.hn-foot__brand img {
  width: 22px;
  height: 22px;
}
.hn-foot__brand em {
  font-style: normal;
  font-weight: 500;
  color: var(--faint);
  padding-left: 8px;
  border-left: 1px solid var(--line);
  font-size: calc(12px * var(--mk-fs-scale));
}
.hn-foot__links {
  display: flex;
  gap: var(--wf-space-4);
}
.hn-foot__links a {
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--muted);
  text-decoration: none;
  /* 触控热区 ≥36×36（2026-10-08 用户侧走查）：原 padding 7px 2px 在 390 触屏档实测 30×34，
     高度差 2px、两字链接宽度只有 30px。min-height 抬高度、左右 5px 内边距把宽度撑到 ≥36，
     再用等量负外边距抵消，行内视觉间距与原来一致。 */
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding: 0 5px;
  margin: 0 -5px;
}
.hn-foot__links a:hover {
  color: var(--blue-deep);
}
@media (max-width: 1023px) {
  .hn-hero {
    grid-template-columns: 1fr;
    /* 断点 1023 与页身对齐（原 980 注释已过时）；原型 wf-phero ≤980：44px 上 / 40px 下 */
    padding: 44px 0 40px;
    gap: 28px;
  }
  /* 平板竖屏（641–1023）保留横排双按钮；仅手机窄屏（≤640）纵向堆叠 */
  .hn-hero__cta {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
  }
  .hn-hero__cta .hn-btn {
    width: auto;
    max-width: 100%;
  }
  @media (max-width: 640px) {
    .hn-hero__cta {
      flex-direction: column;
      align-items: flex-start;
    }
    .hn-hero__cta .hn-btn {
      width: 200px;
      max-width: 100%;
    }
  }
  .hn-stage__chat,
  .hn-stage__desk {
    transform: none;
  }
  .hn-band__in,
  .hn-flow__grid,
  .hn-desk {
    grid-template-columns: 1fr;
  }
  .hn-band__arrow {
    justify-self: center;
    transform: rotate(90deg);
  }
  .hn-flow__grid li {
    min-height: 0;
    justify-items: start;
    text-align: left;
    grid-template-columns: 40px 1fr;
    column-gap: var(--wf-space-3);
  }
  .hn-flow__grid span {
    grid-row: span 3;
  }
  /* 移动端描述允许换行（原型 .wf-psteps 未做单行截断） */
  .hn-flow__grid p {
    font-size: calc(13px * var(--mk-fs-scale));
    max-width: 100%;
  }
  .hn-hero h1 br {
    display: none;
  }
}
@media (max-width: 640px) {
  .hn-shell {
    width: min(100% - 28px, 1180px);
  }
  /* 原型 wf-phero h1 = clamp(34px,5vw,58px)，390 视口落 34px（与基础档一致，保留兜底） */
  .hn-hero h1 {
    font-size: calc(34px * var(--mk-fs-scale));
    line-height: 1.08;
  }
  .hn-state__metrics {
    gap: var(--wf-space-2);
  }
  .hn-state__metrics > div {
    padding: 10px 8px;
  }
}
/* ---------- 超大屏（2K/4K）：随视口放大容器与字号，避免整页缩在中间 ---------- */
/* 超大屏档（≥2000）。字号纪律见 ADMIN_VISUAL_LAYER_SPEC §7.5 与守卫规则 13：
   文本只有三个角色 token（micro 12 / body 14 / emphasis 15），档位块**只覆写 token**，
   逐个选择器写 16px / 17px / 13px 这类半档字面量正是「同一页在 1440 有 10 个字号档、
   3840 变 17 个」的根源 —— 规则 13 就是为此而设，本档原来 8 处全部在违规。
   现在改成覆写三个角色 token，一次声明让全页文本同步放大；
   展示型字号（hero h1 / 副文案）不在文本带内，保留各自的字面量。 */
@media (min-width: 2400px) {
  /* 档位文本尺度：×1.15（与 admin 的 4K 档倍率同口径） */
  /* 2026-11-04 修：三条自定义属性原为裸写（无选择器），解析器会把紧随其后的
     .hn-shell 规则整条丢弃；补挂 .hn 选择器让声明合法，后续 .hn-shell 恢复正常。 */
  .hn {
    --mk-fs-micro: 13.8px;
    --mk-fs-body: 16.1px;
    --mk-fs-emphasis: 17.25px;
  }
  .hn-shell {
    width: min(clamp(1560px, 52vw, 1960px), calc(100% - 96px)); /* C-06：4K 随视口放宽（3400→1768、3840→1960），不再 41% 小岛 */
  }
  .hn-btn {
    min-height: 48px;
    padding: 0 20px;
  }
  .hn-btn--lg {
    min-height: 56px;
    padding: 0 28px;
  }
  /* HIGHRES-C-03（2026-12-19 高分屏走查）：3400/3840 档 22.67px 时 200px 定宽把「从一个问题开始」
     折成「从一个问题开 / 始」；放宽为内容宽 + 240 最小宽（两键仍等宽同排、不折行）。 */
  .hn-hero__cta .hn-btn { width: auto; min-width: 240px; white-space: nowrap; }
  /* hero 超大屏档：随新口径（基础档 64/52 + clamp(34,5vw,58)）等比放大，不再有 120px 顶部让位 */
  .hn-hero {
    grid-template-columns: minmax(0, 1fr) minmax(400px, 560px);
    gap: 72px;
    padding: 96px 0 76px;
  }
  /* 展示型字号（> emphasis × 1.15 = 19.8px）：不在文本带内，规则 13 允许 */
  .hn-hero h1 {
    font-size: clamp(58px, 4.2vw, 90px);
  }
  .hn-hero__copy > p {
    font-size: calc(22px * var(--mk-fs-scale));
    max-width: 34em;
  }
  .hn-pill {
    padding: 8px 14px;
  }
  .hn-stage__chat,
  .hn-stage__desk,
  .hn-panel {
    padding: 24px;
  }
  /* 以下文本档选择器（.hn-stage__bar / .hn-bubble / .hn-stage__result strong /
     .hn-flow__grid p / .hn-desk__copy li 等）原先在本档
     各写一个字面量（15/16/16.5/18/19/20px）。现已删除：它们继承基础档的
     --mk-fs-* 引用，由本档顶部的三个角色 token 统一放大。
     基础档 → 本档的实际倍率随之从「各写各的」收敛为 ×1.15 一档：
       .hn-stage__bar        13 → 14.95（原 15）
       .hn-bubble            13 → 14.95（原 16）
       .hn-stage__result     15 → 17.25（原 16，**变大**）
       .hn-band__side p      14 → 16.10（原 18）
       .hn-flow__grid strong 15 → 17.25（原 19）
       .hn-flow__grid p      13 → 14.95（原 15.5）
       .hn-desk__copy li     14 → 16.10（原 16）
       .hn-desk__copy > p    16 → 18.40（原 19）
       .hn-end p             16 → 18.40（原 19）
     差异在 ±2px 内，属「从 12 个独立倍率收敛为 1 档」的必然代价 ——
     收益是这一档不再是字号孤岛。展示型（.hn-stage__desk h3 21px、
     .hn-flow__grid strong 之类 > emphasis×1.15 的）保留字面量。 */
  .hn-stage__desk h3,
  .hn-panel h3 {
    font-size: calc(21px * var(--mk-fs-scale));
  }
  .hn-band {
    padding: 56px 0;
  }
  .hn-band__side {
    padding: 34px;
  }
  .hn-band__side h2 {
    font-size: clamp(30px, 2vw, 42px);
  }
  /* .hn-band__side p 的字号继承基础档 --mk-fs-body，随本档 token 放大到 16.1px */
  .hn-section {
    gap: 14px;
  }
  .hn-section h2 {
    font-size: clamp(48px, 3.2vw, 72px);
  }
  .hn-section p {
    font-size: calc(20px * var(--mk-fs-scale));
  }
  .hn-flow__grid li {
    min-height: 220px;
    padding: 26px 20px;
  }
  /* .hn-flow__grid strong / p 同样继承基础档 token（17.25 / 14.95） */
  .hn-desk {
    gap: var(--wf-space-16);
  }
  .hn-desk__copy h2 {
    font-size: clamp(40px, 2.8vw, 60px);
  }
  /* .hn-desk__copy > p 继承基础档 --mk-fs-emphasis（17.25），仅保留行长约束 */
  .hn-desk__copy > p {
    max-width: 20em;
  }
  .hn-desk__copy ul {
    gap: 18px;
  }
  .hn-state__metrics b {
    font-size: calc(24px * var(--mk-fs-scale));
  }
  .hn-end {
    padding: 116px 24px 132px;
  }
  .hn-end h2 {
    font-size: clamp(48px, 3.2vw, 72px);
  }
  /* .hn-end p 继承基础档 --mk-fs-emphasis（17.25） */
  .hn-foot__in {
    padding: 26px 0;
  }
}
</style>
<style scoped>
/* ===== 移动端密度（2026-09-24；2026-09-30 随原型公开层口径更新）=====
   判据与用户侧一致：卡片内边距 12–18px、按钮 44–46px 档、微标签 ≥12px。
   对齐原型 .wf-pcard2 / .wf-pband__side / .wf-psteps 后：舞台卡 18×14、band 卡 22×18、
   流程卡 22×16（×4）；hero CTA 是 .hn-btn--lg
   （基础档 52px 高 / 26px 横向内边距 / 16px 字 → 移动端 46 / 22 / 15）。
   展示型字号（hero 的 clamp）与 18/22px 圆角是这一页的视觉语言，不动。 */
@media (max-width: 1023px) {
  .hn-stage__chat,
  .hn-stage__desk,
  .hn-panel { padding: 14px; }
  .hn-band__side { padding: 18px; }
  .hn-flow__grid li { padding: 16px 14px; }
  .hn-btn--lg { min-height: 46px; padding: 0 22px; font-size: calc(15px * var(--mk-fs-scale)); }
  .hn-chip,
  .hn-tag,
  .hn-flow__grid em,
  .hn-state__metrics span,
  .hn-stage__result small { font-size: calc(12px * var(--mk-fs-scale)); }
}
</style>
