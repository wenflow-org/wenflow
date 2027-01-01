<template>
  <div class="auth v2-page">
    <main class="auth__main">
      <div class="auth__topbar">
        <!-- 顶/底 Logo 同一落点：营销首页 /。底标在 V2Footer 通过 brand-to="/" 接收同一目标。 -->
        <router-link to="/" class="auth__logo">
          <img :src="isDark ? '/logo-dark.png' : '/logo.png'" alt="问流 WenFlow" />
        </router-link>
        <!-- 三页共用主题切换：与 MarketingNav / V2Nav 同用 useIsDark + 主题 SSOT（v2_theme），
             图标沿用 Sun / Moon 线性样式；title 与 aria-label 同步说明目标模式。 -->
        <button
          type="button"
          class="auth__theme"
          :aria-label="isDark ? '切换为亮色模式' : '切换为暗色模式'"
          :title="isDark ? '切换为亮色模式' : '切换为暗色模式'"
          @click="toggleTheme"
        >
          <Sun v-if="isDark" :size="18" :stroke-width="1.75" aria-hidden="true" />
          <Moon v-else :size="18" :stroke-width="1.75" aria-hidden="true" />
        </button>
      </div>

      <!-- 一体式双栏卡：左表单 右演示，天然 1:1 平衡 -->
      <div class="auth__card">
        <section class="auth__form-side">
          <slot />
          <router-link to="/" class="auth__back auth__back--bottom">← 返回首页</router-link>
        </section>

        <aside class="auth__demo-side">
          <!-- 演示面板（目标对话 demo）抽为共享组件：管理端登录同款（2026-10-14 用户拍板「保持用户侧一样」） -->
          <AuthGoalDemo />
        </aside>
      </div>
    </main>

    <!-- compact：认证页是终端用户入口，页脚不露 GitHub 链接 -->
    <V2Footer compact brand-to="/" />
  </div>
</template>

<script setup lang="ts">
import { Moon, Sun } from 'lucide-vue-next';
import V2Footer from './V2Footer.vue';
import AuthGoalDemo from '@/components/ui/AuthGoalDemo.vue';
import { useIsDark } from '@/composables/useIsDark';
import { applyDocumentThemeInstant, writeTheme } from '@/utils/theme';

const isDark = useIsDark();

/* 与 MarketingNav.useMarketingNav / V2Nav 的 toggleTheme 同口径：
   <html data-theme> 为单一事实源，同时写 v2_theme（+兼容 key），路由切换后保持选择。 */
function toggleTheme() {
  const next = !isDark.value;
  applyDocumentThemeInstant(next ? 'dark' : 'light');
  writeTheme(next ? 'dark' : 'light');
}
</script>

<style scoped>
.auth { min-height: 100vh; position: relative; }
/* 顶栏与卡片同宽；宽度档必须跟随 v2.part-02.css 对 .v2-page.auth .auth__card 的 2800/3600 覆写，
   否则 2K/4K 下主题按钮会与卡片右缘错位。 */
.auth { --auth-w: min(820px, 100%); }
@media (min-width: 2000px) and (max-width: 2799px) { .auth { --auth-w: min(1080px, 100%); } }
@media (min-width: 2800px) and (max-width: 3599px) { .auth { --auth-w: min(920px, 100%); } }
@media (min-width: 3600px) { .auth { --auth-w: min(980px, 100%); } }

.auth__main {
  position: relative;
  /* 页脚现在带使用条款/隐私说明（桌面约 99px 高），预留从 129 调到 165；
     1440×900 下让说明随页脚一起落在首屏内，不再被折线切掉。 */
  min-height: calc(100vh - 165px);
  display: grid;
  justify-items: center;
  align-content: center;
  gap: 24px;
  padding: 28px 20px 20px;
  /* 自居中（2026-11-07 用户报「登录怎么跑左侧去了」）：本节点是满宽块 + 内部
     justify-items: center，居中完全依赖「盒子本身就是整屏宽」。v2.css 的共享容器档
     一度把它扣到 min(92vw,1360px)——盒子贴左边缘（块级默认左对齐），卡片于是在这口
     窄盒里居中，整页左移：实测 1904 下卡片左 270（应为 542，差 272 = (1360−820)/2）、
     1280 下差 51 = (1178−820)/2。该档现在已显式排除本节点，这行 auto 外边距作为
     兜底留着——将来若再收紧宽度，盒子会自己居中，不会再整页左移。 */
  margin: 0 auto;
}

/* 顶栏：品牌标保持水平居中（与既有视觉一致），主题钮贴齐卡片右缘；
   1fr auto 1fr 栅格让 390 下左右各分到 (358−180)/2≈89px，44px 主题钮不会挤出。 */
.auth__topbar {
  width: var(--auth-w);
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
}
.auth__logo { display: inline-flex; grid-column: 2; justify-self: center; border-radius: var(--wf-radius-md); }
.auth__logo img { height: 84px; width: auto; display: block; }
.auth__theme {
  grid-column: 3;
  justify-self: end;
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-md);
  background: var(--surface);
  color: var(--muted);
  cursor: pointer;
  transition: color 0.15s ease, border-color 0.15s ease, background 0.15s ease;
}
.auth__theme:hover { color: var(--blue-deep); border-color: color-mix(in srgb, var(--blue) 40%, var(--line)); background: color-mix(in srgb, var(--blue) 6%, var(--surface)); }
.auth__theme:active { transform: translateY(1px); }

/* 矮视口（≤820 高，即 1080p 开 150% 缩放后的真实视口）：
   品牌标 84 + 间距 30 + 双栏卡 ~600 + 上下内衬 88 ≈ 800px，装不进 720 高的视口——
   实测 1280×720 下 .auth 底 843 > 720，页脚被顶出可视区，壳背景只铺到 100vh，
   下方露出一条灰带。这里收紧上下的呼吸与品牌标，把整块压回视口内。 */
@media (max-height: 820px) {
  .auth__main {
    min-height: calc(100vh - 96px);
    gap: 18px;
    padding: 24px 20px 20px;
  }
  .auth__logo img { height: 60px; }
}

/* ---------- 一体式双栏卡 ---------- */
.auth__card {
  width: var(--auth-w);
  display: grid;
  grid-template-columns: 1fr 1fr;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-overlay); /* 圆角阶梯：卡片/弹层 16 */
  box-shadow: none; /* 1.2 一致性：登录卡也是平面卡片，不用模态投影 */
  overflow: hidden;
}

/* 左：表单 */
.auth__form-side {
  padding: 28px 28px 22px;
  display: grid;
  gap: 18px;
  align-content: start;
}
.auth__back {
  font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 600; color: var(--faint); text-decoration: none; justify-self: start;
  /* ≥36px 可点高度（走查 2026-09-27：19px 高的文字链触控不达标） */
  display: inline-flex; align-items: center; min-height: 36px; padding: 0 4px;
  border-radius: var(--wf-radius-md);
  transition: color 0.15s ease, background 0.15s ease;
}
.auth__back:hover { color: var(--blue-deep); }
.auth__back--bottom { margin-top: 4px; }

/* 右：演示（柔和蓝调分区）；.demo 子树样式在共享组件 AuthGoalDemo */
.auth__demo-side {
  background: color-mix(in srgb, var(--blue) 5%, var(--surface));
  border-left: 1px solid var(--line);
  padding: 26px 26px 28px;
  display: grid;
  align-content: center;
}

/* 整卡入场：上浮回正（reduced-motion 下瞬显；演示面板内部动画在组件内兜底） */
.auth__card {
  animation: auth-card-in 0.7s cubic-bezier(0.16, 1, 0.3, 1) both;
}
@keyframes auth-card-in {
  from { opacity: 0; transform: translateY(18px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .auth__card { animation: none; }
}

/* ---------- 移动端：上下堆叠 ---------- */
@media (max-width: 900px) {
  .auth__card { grid-template-columns: 1fr; }
  .auth__demo-side {
    border-left: 0;
    border-top: 1px solid var(--line);
    padding: 20px 22px 22px;
  }
  .auth__form-side { padding: 22px 20px 24px; }
}
@media (max-width: 640px) {
  .auth__demo-side { display: none; }
}

/* ===== 移动端密度（2026-09-24）=====
   实测 390 下：.auth__main 上下 48/40px + gap 30px、品牌 logo 64px、认证卡圆角 20px。
   另外三个认证页（登录/注册/重置）的输入框是 14px——低于 iOS Safari 聚焦缩放阈值，
   点输入框整页会被放大；uc.css、学习页、目标页都按 16px 处理了，这三页此前漏了。
   .field__input 定义在三个页面组件里（不在本文件），从壳上用 :deep 统一收口。
   注意必须带上 .auth__form-side 这个祖先类：单独写 `:deep(.field__input)` 编译出来是
   `[data-v-壳] .field__input`，权重 (0,2,0)，和页面里的 `.field__input[data-v-页]` 打平，
   而页面样式后注入 → 平局下壳会输（实测就是这样：算出来仍是 14px）。
   写成 `.auth__form-side :deep(...)` → `.auth__form-side[data-v-壳] .field__input`，
   权重 (0,3,0)，稳赢。
   2026-09-24 二次修正：字号从 16 收回 14。理由是和个人中心一致的——输入文字比它
   自己的标签（.field__label 12.5px）还大 28%，390 下输入框是全页最重的块。
   低于 16px 在 iOS Safari 聚焦时会有一次整页 zoom——2026-11-28 移动端走查后
   该取舍已解除：各认证页在 .field__input:focus 里聚焦瞬间升 16px（静止排版不动），
   iOS 以聚焦时字号判定缩放，>=16 即不放大。见 uc.css .uc-field__input:focus 注释。 */
@media (max-width: 640px) {
  .auth__main { gap: var(--wf-space-5); padding: 28px 16px 24px; }
  .auth__logo img { height: 60px; }
  .auth__card { border-radius: var(--wf-radius-overlay); }
  .auth__form-side :deep(.field__input) { font-size: calc(14px * var(--mk-fs-scale)); }
}

/* ---------- 超大屏（2K）：卡片放大；演示面板字级阶梯在共享组件内；2800+ 交由 v2.css zoom ---------- */
@media (min-width: 2000px) and (max-width: 2799px) {
  .auth__logo img { height: 96px; }
  .auth__main { gap: 36px; }
  .auth__card {
    border-radius: var(--wf-radius-overlay); /* 与基档同阶 16（4K 缩放交给 v2.css zoom 机制） */
  }
  .auth__form-side { padding: 36px 40px 28px; gap: 22px; }
  .auth__demo-side { padding: 36px 36px 38px; }
  .auth__back { font-size: calc(14px * var(--mk-fs-scale)); }
}

/* ---------- 暗色模式：演示面板底色覆写（面板内部底色/芯片直引 var(--surface) 随主题翻转） ---------- */
[data-theme='dark'] .auth__demo-side {
  background: color-mix(in srgb, var(--blue) 9%, var(--surface));
}
</style>
