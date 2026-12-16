<template>
  <header class="mknav" :class="{ 'mknav--scrolled': scrolled }">
    <div class="mknav__shell mknav__in">
      <router-link to="/" class="mknav__logo" @click="closeMenu">
        <img :src="isDark ? '/logo-dark.png' : '/logo.png'" alt="问流 WenFlow" />
      </router-link>
      <nav class="mknav__links" aria-label="页面导航">
        <router-link
          to="/"
          class="mknav__link"
          :class="{ 'is-on': route.path === '/' }"
          @click="onNavHome"
        >首页</router-link>
        <router-link
          to="/vision"
          class="mknav__link"
          :class="{ 'is-on': route.path === '/vision' }"
          @click="closeMenu"
        >愿景</router-link>
        <a href="https://github.com/wenflow-org/wenflow" target="_blank" rel="noreferrer" class="mknav__link" @click="closeMenu">GitHub</a>
      </nav>
      <div class="mknav__acts">
        <!-- 主题切换降噪（原型 wf-pnav 同款）：顶栏内不描边，只留 hover 反馈，
             让「登录 / 从一个问题开始」保持为唯一两个按钮 -->
        <button
          type="button"
          class="mknav__icon"
          :aria-label="isDark ? '切换为亮色模式' : '切换为暗色模式'"
          @click="toggleTheme"
        >
          <Sun v-if="isDark" :size="19" :stroke-width="1.75" aria-hidden="true" />
          <Moon v-else :size="19" :stroke-width="1.75" aria-hidden="true" />
        </button>
        <router-link :to="secondaryPath" class="mknav__btn mknav__btn--ghost">{{ secondaryLabel }}</router-link>
        <router-link :to="primaryPath" class="mknav__btn mknav__btn--primary">{{ primaryLabel }}</router-link>
        <button
          type="button"
          class="mknav__burger"
          :class="{ 'mknav__burger--open': menuOpen }"
          :aria-label="menuOpen ? '关闭菜单' : '打开菜单'"
          :aria-expanded="menuOpen"
          @click="menuOpen = !menuOpen"
        >
          <span /><span /><span />
        </button>
      </div>
    </div>
    <div v-if="menuOpen" class="mknav__backdrop" aria-hidden="true" @click="closeMenu" />
    <Transition name="mknav-drawer">
      <div v-if="menuOpen" class="mknav__drawer mknav__shell">
        <router-link
          to="/"
          class="mknav__link"
          :class="{ 'is-on': route.path === '/' }"
          @click="onNavHome"
        >首页</router-link>
        <router-link
          to="/vision"
          class="mknav__link"
          :class="{ 'is-on': route.path === '/vision' }"
          @click="closeMenu"
        >愿景</router-link>
        <a href="https://github.com/wenflow-org/wenflow" target="_blank" rel="noreferrer" class="mknav__link" @click="closeMenu">GitHub</a>
        <!-- 两颗 CTA 同排（2026-11-06 走查：移动端抽屉里上下两行太占高，页头本来也是同排） -->
        <div class="mknav__cta-row">
          <router-link :to="secondaryPath" class="mknav__btn mknav__btn--ghost" @click="closeMenu">{{ secondaryLabel }}</router-link>
          <router-link :to="primaryPath" class="mknav__btn mknav__btn--primary" @click="closeMenu">{{ primaryLabel }}</router-link>
        </div>
      </div>
    </Transition>
  </header>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Moon, Sun } from 'lucide-vue-next'
import { useIsDark } from '@/composables/useIsDark';
import { applyDocumentTheme, writeTheme } from '@/utils/theme';

const isDark = useIsDark();
import { useRoute } from 'vue-router'

const props = defineProps<{ loggedIn: boolean }>()

const route = useRoute()
const menuOpen = ref(false)
/* 顶栏只在离开页首后浮出实底：首页/愿景都滚 window */
const scrolled = ref(false)
function updateScrolled() {
  scrolled.value = (window.scrollY || 0) > 4
}

/* 主题切换：与用户侧唯一事实源同一套读写（v2_theme + 兼容 key），
   公开页此前没有任何切换入口（原型 wf-pnav 带降噪图标钮） */
function toggleTheme() {
  const next = !isDark.value
  applyDocumentTheme(next ? 'dark' : 'light')
  writeTheme(next ? 'dark' : 'light')
}

const primaryPath = computed(() => (props.loggedIn ? '/goal-conversation' : '/register'))
const secondaryPath = computed(() => (props.loggedIn ? '/dashboard' : '/login'))
const primaryLabel = computed(() => (props.loggedIn ? '规划新目标' : '从一个问题开始'))
const secondaryLabel = computed(() => (props.loggedIn ? '回到学习台' : '登录'))

function closeMenu() {
  menuOpen.value = false
}

/* 已在首页时点击「首页」→ 平滑回到顶部 */
function onNavHome() {
  if (route.path === '/') {
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  closeMenu()
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && menuOpen.value) closeMenu()
}

watch(menuOpen, (open) => {
  document.body.style.overflow = open ? 'hidden' : ''
})

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('scroll', updateScrolled, { passive: true })
  updateScrolled()
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('scroll', updateScrolled)
  document.body.style.overflow = ''
})
</script>

<style scoped>
.mknav {
  --ink: var(--mk-ink);
  --muted: var(--mk-muted);
  --line: var(--mk-line);
  --surface: var(--mk-surface);
  /* 品牌蓝全站同一事实源（原型 --blue / --blue-deep 与 --mk-* 同值，暗色随主题自动翻转） */
  --blue: var(--mk-blue);
  --blue-deep: var(--mk-accent-deep);
  --nav-bg: var(--surface);
  --nav-shadow: var(--wf-shadow-overlay);
  --btn-ghost-bg: var(--surface);
  --burger-bg: var(--surface);
  --drawer-bg: var(--surface);
  --link-row-bg: color-mix(in srgb, var(--blue) 6%, transparent);
  --ease: var(--mk-ease-out);
  [data-theme='dark'] & {
    --link-row-bg: color-mix(in srgb, var(--blue) 8%, transparent);
  }
  /* 与学习端同一套壳：页首透明、滚动后实底；中间导航组是紧凑分段器
     （2026-12-16 设计契约首批：外轨 12px / 项 8px / 高约 36px；这是全站顶栏品牌导航，
     非页内二级导航，保留三区居中布局与既有 shadow，不改左对齐），
     logo/操作仍贴正文左右轴线（shell 与首页/愿景正文同宽）。 */
  position: sticky;
  top: 0;
  z-index: 30;
  background: transparent;
  border-bottom: 1px solid transparent;
  transition: background 0.18s ease, border-color 0.18s ease;
}
.mknav--scrolled {
  /* 设计系统规则 18 退役毛玻璃；没有模糊时半透明会透出下滚文字，
     滚动后落到页面同色实底，只留发丝线分层。 */
  background: var(--mk-bg);
  border-bottom-color: color-mix(in srgb, var(--line) 45%, transparent);
}
.mknav__shell {
  width: min(1180px, calc(100% - 48px));
  margin: 0 auto;
}
@media (max-width: 1366px) {
  /* 与首页/愿景同一档：720p/768p 桌面不要顶到只剩 50px 边距 */
  .mknav__shell {
    width: min(1120px, calc(100% - 48px));
  }
}
.mknav__in {
  min-height: 72px;
  /* 三区栅格：品牌居左 · 导航居中 · 操作居右（原型 wf-pnav__in） */
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  grid-template-areas: 'brand links acts';
  align-items: center;
  column-gap: var(--wf-space-5);
}
.mknav__logo {
  grid-area: brand;
  justify-self: start;
  display: inline-flex;
  align-items: center;
  border-radius: var(--wf-radius-xl);
}
.mknav__logo img {
  height: 44px;
  display: block;
}
.mknav__links {
  grid-area: links;
  justify-self: center;
  display: flex;
  gap: 2px;
  /* 高约 36px = 30px 项 + 2px 上下内衬 + 1px 上下边框；外轨 12px、分段项 8px */
  padding: 2px;
  background: var(--surface);
  border: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
  border-radius: var(--wf-radius-lg);
  box-shadow: var(--wf-shadow-raised);
}
.mknav__link {
  /* 2026-12-16 设计契约首批：页内导航项 8px（外轨 12px），不再用 pill */
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
  padding: 0 14px;
  border-radius: var(--wf-radius-md);
  font-size: calc(14px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--muted);
  text-decoration: none;
  transition: background 0.2s var(--ease), color 0.2s var(--ease);
}
.mknav__link:hover {
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  color: var(--blue-deep);
}
.mknav__link.is-on {
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
}
.mknav__acts {
  grid-area: acts;
  justify-self: end;
  display: flex;
  align-items: center;
  gap: 10px;
}
/* 主题切换：降噪图标钮（原型 wf-pnav .wf-piconbtn：44px、12px 圆角、无描边底，
   仅 hover/焦点反馈）——公开页此前无任何主题入口 */
.mknav__icon {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: var(--wf-radius-lg);
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.mknav__icon:hover {
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  color: var(--blue-deep);
}
.mknav__icon:focus-visible {
  outline: none;
  box-shadow: var(--mk-focus-ring);
}
.mknav__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 18px;
  /* 2026-12-16 设计契约首批：顶栏 CTA 走控件档 8px（原 pill），高度/内边距/字号不变 */
  border-radius: var(--wf-radius-md);
  font-size: calc(15px * var(--mk-fs-scale));
  font-weight: 800;
  text-decoration: none;
  border: 1px solid transparent;
  /* 平面化后按钮已无彩色投影，transition 里一并去掉 box-shadow，只留 :active 用到的 transform 与悬停色彩过渡 */
  transition: transform 0.18s var(--ease), background 0.18s var(--ease), border-color 0.18s var(--ease), color 0.18s var(--ease);
  width: fit-content;
}
/* 「友好而平」：取消 hover 上浮。悬停只允许改背景/描边/文字，位移一律不做，
   按压反馈留给 :active 的 scale(0.98)。 */
.mknav__btn:active {
  transform: scale(0.98);
}
.mknav__btn:focus-visible {
  outline: none;
  box-shadow: var(--mk-focus-ring);
}
/* 主按钮：实心品牌蓝，不再用 linear-gradient(135deg, …)；
   原先的 0 14px 30px 蓝色投影属于彩色光晕，一并退休。 */
.mknav__btn--primary {
  color: var(--wf-text-on-primary);
  background: var(--blue);
}
/* 悬停改用 darker 蓝档（--blue-deep 即 --wf-color-primary-dark），不给投影 */
.mknav__btn--primary:hover {
  background: var(--blue-deep);
}
/* 桌面顶栏只降尺寸，不降成「浅蓝底蓝字」：主 CTA 必须保持实心品牌蓝，
   否则会和中间导航的当前选中态撞脸（2026-11-30 用户走查）。 */
@media (min-width: 1024px) {
  .mknav__acts .mknav__btn {
    min-height: 38px;
    padding: 0 14px;
    font-size: calc(14px * var(--mk-fs-scale));
  }
}
.mknav__btn--ghost {
  color: var(--ink);
  background: var(--btn-ghost-bg);
  border-color: var(--line);
}
.mknav__btn--ghost:hover {
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
  border-color: color-mix(in srgb, var(--blue) 28%, var(--line));
  color: var(--blue-deep);
}
.mknav__burger {
  display: none;
  width: 42px;
  height: 42px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-md);
  background: var(--burger-bg);
  cursor: pointer;
  transition: background 0.18s var(--ease), border-color 0.18s var(--ease);
}
.mknav__burger:hover {
  background: color-mix(in srgb, var(--blue) 6%, var(--burger-bg));
  border-color: color-mix(in srgb, var(--blue) 28%, var(--line));
}
.mknav__burger:focus-visible {
  outline: none;
  box-shadow: var(--mk-focus-ring);
}
.mknav__burger span {
  display: block;
  width: 18px;
  height: 2px;
  margin: 4px auto;
  background: var(--ink);
  border-radius: var(--wf-radius-pill);
  transition: transform 0.28s var(--ease), opacity 0.2s var(--ease);
}
.mknav__burger--open span:nth-child(1) {
  transform: translateY(6px) rotate(45deg);
}
.mknav__burger--open span:nth-child(2) {
  opacity: 0;
}
.mknav__burger--open span:nth-child(3) {
  transform: translateY(-6px) rotate(-45deg);
}
.mknav__backdrop {
  display: none;
}
.mknav__drawer {
  display: none;
}
.mknav-drawer-enter-active,
.mknav-drawer-leave-active {
  transition: opacity 0.22s var(--ease), transform 0.22s var(--ease);
}
.mknav-drawer-enter-from,
.mknav-drawer-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}

@media (max-width: 1023px) {
  /* 断点对齐首页页身 1023（页身 2026-10-05 由 980 归并到 1023；导航原先留在 980，981–1023
     会出现「单栏页身 + 桌面导航」两套断点同屏）。
     原型 wf-pnav ≤980：两区栅格（品牌 · 操作），主导航折叠；64px 条高 + 36px logo。
     汉堡是比原型多带的移动端导航能力（原型窄屏不提供页间跳转）。 */
  .mknav__in {
    grid-template-columns: 1fr auto;
    grid-template-areas: 'brand acts';
    min-height: 64px;
  }
  .mknav__links {
    display: none;
  }
  .mknav__acts {
    display: flex;
  }
  .mknav__logo img {
    height: 36px;
  }
  .mknav__burger {
    display: block;
  }
  .mknav__backdrop {
    display: block;
    position: fixed;
    inset: 65px 0 0;
    z-index: 29;
    background: var(--wf-overlay);
  }
  .mknav__drawer {
    position: absolute;
    top: calc(100% + 8px);
    left: 0;
    right: 0;
    z-index: 31;
    display: grid;
    gap: var(--wf-space-2);
    margin: 0 auto;
    padding: 16px;
    border-radius: var(--wf-radius-xl);
    background: var(--drawer-bg);
    border: 1px solid var(--line);
    /* 悬浮抽屉：投影对齐中性 overlay 档（--wf-shadow-overlay），去掉原先自定的 4 档阴影值 */
    box-shadow: var(--nav-shadow);
  }
  .mknav__drawer a:not(.mknav__btn) {
    padding: 12px;
    border-radius: var(--wf-radius-xl);
    text-decoration: none;
    color: var(--ink);
    font-weight: 700;
    background: var(--link-row-bg);
  }
  .mknav__drawer .mknav__link.is-on {
    color: var(--blue-deep);
    background: color-mix(in srgb, var(--blue) 10%, transparent);
  }
  /* 两颗 CTA 并排各占半格：次级 ghost 在左、主 primary 在右（与页头同序） */
  .mknav__cta-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--wf-space-2);
  }
  .mknav__cta-row .mknav__btn {
    width: 100%;
    min-width: 0;
    padding: 0 8px;
  }
}

/* 原型 wf-pub ≤760：容器收窄 + 按钮降档（40/14/14） */
@media (max-width: 760px) {
  .mknav__shell {
    width: min(100% - 48px, 1180px);
  }
  .mknav__acts {
    gap: var(--wf-space-2);
  }
  .mknav__btn {
    min-height: 40px;
    padding: 0 14px;
    font-size: calc(14px * var(--mk-fs-scale));
  }
}

@media (max-width: 640px) {
  /* 与首页/愿景 ≤640 的 28px 边距对齐；641–760 仍用 48px，避免导航比页身宽 20px */
  .mknav__shell {
    width: min(100% - 28px, 1180px);
  }
}

/* 原型 wf-pnav ≤600：操作区只留主题图标（两个文字钮移入页面/抽屉），logo 放大到 40px */
@media (max-width: 600px) {
  .mknav__in {
    column-gap: var(--wf-space-3);
  }
  .mknav__logo img {
    height: 40px;
  }
  .mknav__acts .mknav__btn {
    display: none;
  }
  .mknav__icon {
    width: 42px;
    height: 42px;
  }
}

/* 超大屏（2K/4K）：nav 随视口放大，与页面容器同宽 */
@media (min-width: 2000px) {
  .mknav__shell {
    width: min(1560px, calc(100% - 64px));
  }
  .mknav__in {
    min-height: 84px;
  }
  .mknav__logo img {
    height: 58px;
  }
  .mknav__link {
    font-size: calc(16px * var(--mk-fs-scale));
    padding: 10px 18px;
  }
  .mknav__btn {
    min-height: 48px;
    padding: 0 20px;
    font-size: calc(16px * var(--mk-fs-scale));
  }
}
</style>
