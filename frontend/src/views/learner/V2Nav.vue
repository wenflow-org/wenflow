<template>
  <!-- ===== 顶栏：品牌居左 · 胶囊导航居中 · 操作居右（原型 2026-09-30 版 wf-appbar：桌面无侧栏）=====
       data-notitle：顶栏标题隐藏集合（学习台 + 知识图谱——页内已有可见 H1，见 script titleHidden），
       窄屏左槽亮品牌 logo 与学习台先例一致 -->
  <header class="v2nav-bar" :class="{ 'v2nav-bar--scrolled': scrolled }" :data-notitle="titleHidden || undefined">
    <div class="v2nav-inner">
    <div class="v2nav-bar__left">
      <!-- 返回钮放左组首位（bare/25）：原先夹在 logo 与页标题之间，无页标题的页面
           （如资料库）「‹」孤悬 logo 右侧，读不出返回语义——贴左缘才是标准返回位 -->
      <button v-if="showBack" type="button" class="v2nav-back" aria-label="返回上一页" @click="goBack">
        <ChevronLeft :size="20" :stroke-width="2" aria-hidden="true" />
      </button>
      <router-link to="/dashboard" class="v2nav-bar__brand" aria-label="问流 WenFlow，返回工作台">
        <img :src="isDark ? '/logo-dark.png' : '/logo.png'" alt="" class="v2nav-bar__logo" />
      </router-link>
      <strong v-if="pageTitle" class="v2nav-bar__title">{{ pageTitle }}</strong>
    </div>

    <!-- 桌面主导航（≥1024）：图标+文字胶囊，<1024 由底部 dock 接管 -->
    <nav class="v2nav-topnav" aria-label="主导航">
      <router-link
        v-for="item in items"
        :key="item.to"
        :to="item.to"
        class="v2nav-topnav__link"
        :class="{ 'v2nav-topnav__link--active': isActive(item) }"
        :aria-current="isActive(item) ? 'page' : undefined"
      >
        <component :is="item.icon" :size="18" :stroke-width="1.75" aria-hidden="true" />
        <span>{{ item.label }}</span>
      </router-link>
    </nav>

    <div class="v2nav-bar__right">
      <V2NotifCenter />
      <div class="v2nav__user" ref="userMenuRef">
        <button
          type="button"
          class="v2nav__avatar"
          :aria-expanded="menuOpen ? 'true' : 'false'"
          aria-haspopup="menu"
          aria-controls="v2nav-user-menu"
          :aria-label="`账户菜单：${userName}`"
          @click="toggleMenu"
          @keydown.down.prevent="openMenuAt(0)"
          @keydown.up.prevent="openMenuAt(-1)"
        >
          <i>{{ avatarLetter }}</i>
        </button>
        <Transition name="v2menu">
          <div v-if="menuOpen" id="v2nav-user-menu" ref="menuRef" class="v2nav__menu" role="menu" @keydown="onMenuKeydown">
            <div class="v2nav__menu-head">
              <span class="v2nav__name">{{ userName }}</span>
              <span class="v2nav__menu-role">学习者</span>
            </div>
            <router-link to="/user/account" role="menuitem" @click="menuOpen = false">
              <UserRound :size="15" :stroke-width="1.75" aria-hidden="true" />
              <span>个人中心</span>
            </router-link>
            <router-link to="/user/achievements" role="menuitem" @click="menuOpen = false">
              <Trophy :size="15" :stroke-width="1.75" aria-hidden="true" />
              <span>我的成就</span>
            </router-link>
            <router-link to="/user/learning-history" role="menuitem" @click="menuOpen = false">
              <History :size="15" :stroke-width="1.75" aria-hidden="true" />
              <span>学习历史</span>
            </router-link>
            <router-link to="/user/settings" role="menuitem" @click="menuOpen = false">
              <Settings :size="15" :stroke-width="1.75" aria-hidden="true" />
              <span>设置</span>
            </router-link>
            <button type="button" role="menuitem" class="v2nav__menu-theme" @click="toggleTheme">
              <!-- 图标与其余行同一规格（2026-11-06 走查：原 22px 键帽芯片与上下裸图标不一致） -->
              <Sun v-if="isDark" :size="15" :stroke-width="1.75" aria-hidden="true" />
              <Moon v-else :size="15" :stroke-width="1.75" aria-hidden="true" />
              <span>{{ isDark ? '使用亮色模式' : '使用暗色模式' }}</span>
            </button>
            <button type="button" role="menuitem" class="v2nav__menu-danger" @click="handleLogout">
              <LogOut :size="15" :stroke-width="1.75" aria-hidden="true" />
              <span>退出登录</span>
            </button>
          </div>
        </Transition>
      </div>
    </div>
    </div>
  </header>

  <!-- ===== 底部导航：<1024px（独立于 header，避免 backdrop-filter 成为 fixed 包含块）===== -->
  <nav ref="dockRef" class="v2nav__dock" aria-label="底部导航">
    <router-link
      v-for="item in items"
      :key="item.to"
      :to="item.to"
      class="v2nav__dock-item"
      :class="{ 'v2nav__dock-item--active': isActive(item) }"
      :aria-current="isActive(item) ? 'page' : undefined"
    >
      <span class="v2nav__dock-icon" aria-hidden="true">
        <component :is="item.icon" :size="22" :stroke-width="1.75" />
      </span>
      <span class="v2nav__dock-label">{{ item.label }}</span>
    </router-link>
  </nav>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch, type Component } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Activity, ChevronLeft, History, House, Layers2, Library, LogOut, MessageCircle, Moon, Settings, Sun, Trophy, UserRound, Waypoints } from 'lucide-vue-next';
import { useUserStore } from '@/stores/user';
import { toast } from '@/utils/toast';
import { applyDocumentTheme, applyDocumentThemeInstant, readTheme, writeTheme } from '@/utils/theme';
import { useIsDark } from '@/composables/useIsDark';
import V2NotifCenter from './V2NotifCenter.vue';

const route = useRoute();
const router = useRouter();
const userStore = useUserStore();

const menuOpen = ref(false);
const userMenuRef = ref<HTMLElement | null>(null);
const menuRef = ref<HTMLElement | null>(null);

/* 账户菜单的键盘可达性（原则 3/11）：菜单是 role=menu，但此前只有鼠标点击与
   document 级 Esc——Esc 关掉后焦点随 DOM 一起消失（落到 body），方向键也不生效。
   现在：打开即把焦点放到第一项；↑/↓/Home/End 在项间移动；Esc 关闭并把焦点还给头像；
   Tab 关闭菜单后继续按文档顺序离开（不让焦点困在被卸载的节点上）。 */
function menuItems(): HTMLElement[] {
  return menuRef.value
    ? Array.from(menuRef.value.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    : [];
}

function focusMenuItem(index: number) {
  const items = menuItems();
  if (!items.length) return;
  const target = index < 0 ? items[items.length - 1] : items[Math.min(index, items.length - 1)];
  target?.focus({ preventScroll: true });
}

function openMenuAt(index = 0) {
  menuOpen.value = true;
  void nextTick(() => focusMenuItem(index));
}

function toggleMenu() {
  if (menuOpen.value) closeMenu();
  else openMenuAt(0);
}

function closeMenu(returnFocus = false) {
  if (!menuOpen.value) return;
  menuOpen.value = false;
  if (returnFocus) {
    void nextTick(() => {
      userMenuRef.value?.querySelector<HTMLElement>('.v2nav__avatar')?.focus({ preventScroll: true });
    });
  }
}

function onMenuKeydown(e: KeyboardEvent) {
  const items = menuItems();
  if (!items.length) return;
  const current = items.indexOf(document.activeElement as HTMLElement);
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    focusMenuItem(current < 0 ? 0 : (current + 1) % items.length);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    focusMenuItem(current < 0 ? -1 : (current - 1 + items.length) % items.length);
  } else if (e.key === 'Home') {
    e.preventDefault();
    focusMenuItem(0);
  } else if (e.key === 'End') {
    e.preventDefault();
    focusMenuItem(-1);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeMenu(true);
  }
}

/* #20 / 跟踪单 #45：窄屏底栏避让不能写死 66px——字号缩放或 iOS 安全区（env(safe-area-inset-bottom)）
   都会改变实际高度。这里实测 dock 盒高（含内边距与安全区）写入根上的 --v2-dock-h，
   由 v2.css 的窄屏壳层规则用它给滚动视口预留空间。desktop 档 dock 为 display:none（高度 0），
   只在量到正高度时写入，避免把移动档预留量刷成 0。 */
const dockRef = ref<HTMLElement | null>(null);
let dockObserver: ResizeObserver | null = null;

/* 顶栏只在离开页首后浮出实底：桌面滚动在 window，窄屏滚动在 .v2-page 容器，
   两处都监听，任何一个 scrollTop > 4 就进入 scrolled 态。 */
const scrolled = ref(false);
let pageScrollEl: HTMLElement | null = null;
function bindPageScroll() {
  const nextEl = document.querySelector<HTMLElement>('.v2-page');
  if (nextEl === pageScrollEl) return;
  pageScrollEl?.removeEventListener('scroll', updateScrolled);
  pageScrollEl = nextEl;
  pageScrollEl?.addEventListener('scroll', updateScrolled, { passive: true });
}
function updateScrolled() {
  if (!pageScrollEl || !pageScrollEl.isConnected) bindPageScroll();
  const pageTop = pageScrollEl?.scrollTop ?? 0;
  scrolled.value = (window.scrollY || 0) + pageTop > 4;
}
watch(
  () => route.path,
  () => {
    void nextTick(() => {
      bindPageScroll();
      updateScrolled();
    });
  }
);
function publishDockHeight() {
  const h = dockRef.value?.getBoundingClientRect().height ?? 0;
  if (h > 0) document.documentElement.style.setProperty('--v2-dock-h', `${Math.round(h * 100) / 100}px`);
}

/* 图标统一走 lucide（1.75 线宽与全站一致）；逐项对齐原型 2026-09-30 版顶栏：
   学习台=House、目标规划=圆角气泡 MessageCircle（原型对话气泡，非方框带线）、
   学习路径=两层叠 Layers2（原型双层，非三层）、知识图谱=Waypoints、学习状态=Activity、资料库=Library */
const items: Array<{ to: string; label: string; match: string[]; icon: Component }> = [
  { to: '/dashboard', label: '学习台', match: ['/dashboard'], icon: House },
  { to: '/goal-conversation', label: '目标规划', match: ['/goal-conversation'], icon: MessageCircle },
  { to: '/learning-paths', label: '学习路径', match: ['/learning-paths', '/learning-path'], icon: Layers2 },
  { to: '/knowledge-map', label: '知识图谱', match: ['/knowledge-map'], icon: Waypoints },
  { to: '/learning-state', label: '学习状态', match: ['/learning-state'], icon: Activity }, { to: '/library', label: '资料库', match: ['/library'], icon: Library }
];
/* 「成就」「学习历史」不进主导航（2026-09-24 用户拍板收进个人中心分段），
   头像菜单保留两条捷径（原型 wf-user-menu 同款五项） */

function isActive(item: { to: string; match: string[] }) {
  // P2-31（2026-10-04 全站评审 confirmed）：/user/*（个人中心）域内 dock 与顶导航全部不点亮。
  // 旧注释「/user/* 挂学习台簇下，给入口一个当前态」是有意设计，但复核确认客观效果是
  // 导航 active 不唯一指示位置（/user/account 与 /dashboard 的 dock 状态完全相同），
  // 读屏 aria-current 也标错域；个人中心的入口已由头像菜单与顶栏头像承担，不需要假当前态。
  return item.match.some((m) => route.path.startsWith(m));
}

/* 原型壳语义：5 个 tab 屏不带返回钮，其余（路径详情/个人中心等）带 */
const onTabSection = computed(() => items.some((item) => route.path.startsWith(item.to)));
const showBack = computed(() => !onTabSection.value && !route.path.startsWith('/learning-path/'));
/**
 * 顶栏标题隐藏集合（P2-23 2026-10-04 全站评审 confirmed）：页内已有可见 H1 的 tab 屏，
 * 顶栏 17px 标题与之同屏复读。集合从 dashboard 扩到 dashboard+knowledge-map——
 * 知识图谱窄屏曾同屏三处「知识图谱」（导航高亮 + 顶栏标题 + 正文 H1，顶栏与 H1 相距 62px）。
 * 对齐学习台先例：进页隐藏顶栏标题、窄屏左槽亮品牌 logo（header 上的 data-notitle），
 * 正文 H1 保留为唯一页题。
 */
const titleHidden = computed(
  // 2026-11-04：学习状态窄屏同屏三处「学习状态」（导航高亮 + 顶栏标题 + 正文 H1，顶栏与 H1 相距 62px），按本集合 P2-23 同口径收进来
  // 2026-11-05 屏效比：目标规划进集合——底部 dock 已高亮同一 tab，顶栏标题与之同屏复读（页内还有步骤条承载阶段语境），窄屏左槽亮品牌
  // 2026-11-20 移动端走查：路径列表页同样顶栏「学习路径」+ 正文 H1「学习路径」上下复读，按同口径收进来（详情页保留顶栏标题）
  () => route.path.startsWith('/dashboard') || route.path.startsWith('/knowledge-map') || route.path === '/learning-paths' || route.path.startsWith('/library') || route.path.startsWith('/learning-state') || route.path.startsWith('/goal-conversation') || route.path.startsWith('/user/agent-logs')
);
const pageTitle = computed(() => {
  const t = route.meta?.title;
  return typeof t === 'string' ? t : '';
});
/** 返回：有站内历史就回退；深链直达（无上一页）兜底回学习台 */
function goBack() {
  const state = window.history.state as { back?: string } | null;
  if (state?.back) router.back();
  else void router.push('/dashboard');
}

const userName = computed(() => userStore.user?.name || '学习者');
const avatarLetter = computed(() => (userStore.user?.name || '学').charAt(0));

/* 主题切换：单一事实源 = <html data-theme>（useIsDark），入口在头像菜单；主动切换走瞬时版 */
const isDark = useIsDark();
function applyTheme(dark: boolean, instant = false) {
  (instant ? applyDocumentThemeInstant : applyDocumentTheme)(dark ? 'dark' : 'light');
  writeTheme(dark ? 'dark' : 'light');
}
function toggleTheme() {
  applyTheme(!isDark.value, true);
}

async function handleLogout() {
  menuOpen.value = false;
  // 等 logout 真正结束再按结果提示：此前不等结果就报成功——网络失败时
  // store 已 toast「登出失败」，会再叠一条自相矛盾的「已退出登录」
  if (await userStore.logout()) toast.success('已退出登录');
  // 本地会话状态在 store.logout 里先行清理，无论后端登出成败都应回登录页；replace 掉当前页避免返回陷阱
  await router.replace('/login');
}

function onDocClick(e: MouseEvent) {
  if (!menuOpen.value || !userMenuRef.value) return;
  if (!userMenuRef.value.contains(e.target as Node)) closeMenu();
}

function onKey(e: KeyboardEvent) {
  // 焦点在菜单内时由 onMenuKeydown 处理（并 stopPropagation）；这里兜住焦点已移出菜单的情况
  if (e.key === 'Escape' && menuOpen.value) closeMenu(true);
}

onMounted(() => {
  applyTheme(readTheme() === 'dark');
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKey);
  pageScrollEl = document.querySelector<HTMLElement>('.v2-page');
  window.addEventListener('scroll', updateScrolled, { passive: true });
  pageScrollEl?.addEventListener('scroll', updateScrolled, { passive: true });
  updateScrolled();
  publishDockHeight();
  /* 字号/安全区/视口宽度变化都会改变 dock 高度；ResizeObserver 在 display 切换（desktop↔narrow）
     时同样会回调，故无需自己监听 matchMedia。jsdom 无 ResizeObserver，测试里跳过。 */
  if (typeof ResizeObserver !== 'undefined' && dockRef.value) {
    dockObserver = new ResizeObserver(publishDockHeight);
    dockObserver.observe(dockRef.value);
  }
});

onUnmounted(() => {
  document.removeEventListener('click', onDocClick);
  document.removeEventListener('keydown', onKey);
  window.removeEventListener('scroll', updateScrolled);
  pageScrollEl?.removeEventListener('scroll', updateScrolled);
  pageScrollEl = null;
  dockObserver?.disconnect();
  dockObserver = null;
});
</script>

<style scoped>
/* ===== 顶栏：全宽透明三段式，只有中间导航进悬浮胶囊 =====
   2026-11-30 二次走查：上一版把 logo/导航/操作一起塞进 1120px 胶囊，与正文
   （共享 92vw / --vp-container 容器）的左右轴线脱节。现在外层全宽透明，
   内层复用与 .v2-page > main 同一条容器 + 同档 28/14 内衬——logo 与页标题/卡片
   左缘、头像与卡片右缘对齐；只有中间 nav 组保留白色胶囊。滚动后外层浮出实底。
   后台顶栏不在 V2Nav 体系内，不受影响。 */
.v2nav-bar {
  /* 吸顶 top 让位公告横幅（2026-11-21 重叠修复）：AnnouncementBanner 也是 sticky top:0
     （z-index 200 > 本栏 30），横幅展示期两者同点吸顶会叠字。横幅把实测高度写进
     :root 的 --wf-anb-h，本栏吸顶点贴其下缘堆叠；横幅隐藏/关闭后变量清除回落。 */
  position: sticky; top: var(--wf-anb-h, 0px); z-index: 30;
  background: transparent;
  border-bottom: 1px solid transparent;
  transition: background 0.18s ease, border-color 0.18s ease;
}
.v2nav-bar--scrolled {
  /* 设计系统规则 18 已整体退役 backdrop-filter（合成层/长列表掉帧）。
     没有模糊时半透明底会让下滚文字透出来（92% 实测仍能看到残影），
     所以滚动后直接落到与画布同色的实底，只留发丝线分层。 */
  background: var(--canvas);
  border-bottom-color: color-mix(in srgb, var(--line) 45%, transparent);
}
.v2nav-inner {
  width: 100%;
  max-width: min(92vw, var(--vp-container, 1360px));
  margin: 0 auto;
  padding: 0 28px;
  min-height: 60px;
  display: flex; align-items: center; gap: var(--wf-space-2);
}
/* 与各页主列同一档内衬：1024–1100 页面收到 14px；901–1023 共享 720 列；≤900 满宽 */
@media (max-width: 1100px) {
  .v2nav-inner { padding-left: 14px; padding-right: 14px; }
}
@media (min-width: 901px) and (max-width: 1023.98px) {
  .v2nav-inner { max-width: 720px; }
}
@media (max-width: 900px) {
  .v2nav-inner { max-width: none; }
}
.v2nav-bar__left { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
/* 返回钮：44px 圆形触控（HIG 下限），仅非 tab 屏渲染 */
.v2nav-back {
  display: grid; place-items: center;
  width: 44px; height: 44px; flex: none;
  border: 0; border-radius: 50%;
  background: transparent; color: var(--ink);
  cursor: pointer; transition: background 0.14s ease;
}
.v2nav-back:hover { background: color-mix(in srgb, var(--blue) 8%, transparent); }
/* 桌面端已有主导航与页内面包屑，Logo 右侧的孤立返回箭头会被读成「收起侧栏」；仅移动端保留 */
@media (min-width: 1024px) {
  .v2nav-back { display: none; }
}
.v2nav-bar__brand { display: flex; align-items: center; flex: none; }
/* 2026-11-30 走查：38px 整图里图形标只有 ~21px，和 44px 导航胶囊/头像相比偏单薄。
   整图抬到 50px 后图形标约 27px、字标约 17px，视觉重量与右组拉平。 */
.v2nav-bar__logo { height: 50px; width: auto; object-fit: contain; display: block; }
.v2nav-bar__title {
  margin: 0;
  /* P3-43（设计评审）：17px 是硬编码游离字号——归 --text-lg（18px，design-system 档位），
     全组 6 页共享页头一次归档 */
  font-size: var(--text-lg); font-weight: 800; letter-spacing: -0.01em;
  color: var(--ink);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.v2nav-bar__right { display: flex; align-items: center; gap: 2px; margin-left: auto; }

/* 桌面主导航（原型 wf-topnav）：默认隐藏，≥1024 居中胶囊 */
.v2nav-topnav { display: none; }
@media (min-width: 1024px) {
  /* 品牌与操作两翼 flex:1 把导航推到真正居中（原型同款三段式） */
  .v2nav-bar__left { flex: 1 1 0; }
  .v2nav-bar__right { flex: 1 1 0; justify-content: flex-end; margin-left: 0; }
  .v2nav-topnav {
    display: flex; align-items: center; gap: 2px; flex: none;
    margin: 0 8px;
    /* 只有这一组进白胶囊：外层透明，胶囊与 logo/头像之间留出页面轴线 */
    padding: 4px;
    background: var(--mk-surface);
    border: 1px solid color-mix(in srgb, var(--mk-line) 55%, transparent);
    border-radius: var(--wf-radius-pill);
    box-shadow: var(--wf-shadow-raised);
  }
  .v2nav-topnav__link {
    display: flex; align-items: center; gap: 7px;
    min-height: 40px; padding: 0 12px;
    border-radius: var(--wf-radius-pill);
    color: var(--muted);
    font-size: calc(13.5px * var(--mk-fs-scale)); font-weight: 600; text-decoration: none;
    white-space: nowrap;
    transition: background 0.14s ease, color 0.14s ease;
  }
  .v2nav-topnav__link svg { flex: none; opacity: 0.82; }
  .v2nav-topnav__link:hover { background: var(--mk-surface-2); color: var(--ink); }
  .v2nav-topnav__link--active { background: color-mix(in srgb, var(--blue) 10%, transparent); color: var(--blue-deep); }
  .v2nav-topnav__link--active svg { opacity: 1; }
  .v2nav-topnav__link:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
}
@media (min-width: 1024px) and (max-width: 1180px) { .v2nav-topnav { margin: 0 4px; } .v2nav-topnav__link { padding: 0 8px; gap: 5px; } } /* 2026-12-20 P1：6 项顶栏 1024–1180 余量仅 ~43px，资料库排最后、最先被挤出；收窄内衬/间距把余量抬到 ~100px，不改断点与 6 项结构 */
/* 窄屏：顶栏标题隐藏屏（学习台/知识图谱——正文 H1 是唯一页题，P2-23 2026-10-04）左槽显品牌，
   其余屏显标题（原型同款互斥）；≥1024 品牌常驻（位置感由导航胶囊表达，原型已在桌面隐藏页题）。
   标题的 display:none 由基座规则承担，data-notitle 只负责窄屏的品牌/标题互换。 */
.v2nav-bar__brand { display: none; }
.v2nav-bar__title { display: none; }
@media (max-width: 1023.98px) {
  .v2nav-bar[data-notitle] .v2nav-bar__brand { display: flex; }
  .v2nav-bar:not([data-notitle]) .v2nav-bar__title { display: block; }
}
@media (min-width: 1024px) {
  .v2nav-bar__brand { display: flex; }
}

/* ===== 头像菜单（沿用既有类名：v2nav.fallback 测试与页内样式依赖）===== */
.v2nav__user { position: relative; }
/* 头像-only（原型 wf-avatar）：名字移进菜单头，正文区不再重复身份 */
.v2nav__avatar {
  /* 触控盒 44 不动（mobile:spec 下沿），但**不再自绘外层圆环**（2026-11-06 走查 图3）：
     44px 钮 + 34px 内圆 + hover 灰底 = 深灰大圆套深蓝小圆的「套娃」，还占掉一圈视觉重量。 */
  display: inline-flex; align-items: center; justify-content: center;
  width: 44px; height: 44px; padding: 0;
  font: inherit;
  background: transparent;
  border: 0;
  border-radius: 50%;
  cursor: pointer;
}
/* hover 反馈下沉到内圆本身（外层保持透明），不再出现第二层圆 */
.v2nav__avatar i {
  width: 32px; height: 32px; border-radius: 50%;
  /* 扁平强调色底 + 同色系首字母（2026-09-24 去炫彩口径），与导航活跃态同一语言 */
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  color: var(--blue-deep);
  font-style: normal; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 800;
  /* 首字母一律大写（图3：小写 c 夹在中文界面里读作排版错误） */
  text-transform: uppercase;
  /* 严格居中：inline-flex + line-height:1，grid 的基线对齐在 32px 圆里会偏上偏左 */
  display: inline-flex; align-items: center; justify-content: center;
  line-height: 1;
  transition: background 0.15s ease;
}
.v2nav__avatar:hover i,
.v2nav__avatar:focus-visible i { background: color-mix(in srgb, var(--blue) 22%, transparent); }
.v2nav__menu {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  /* 4K 档随字级一起放大（2026-12-03 多分辨率走查 P2-8）：原固定 180px 在 3840 宽画布上
     只有屏幕的 4.7%，菜单里的字却已经按档位放大——按 --mk-fs-scale 同倍率放宽。2026-12-20 P1：长用户名（wf_test_2026_…）不再被 180px 菜单截断，按内容放宽到 320px 上限，更长则菜单头换行。 */
  min-width: calc(180px * var(--mk-fs-scale)); width: max-content; max-width: min(calc(320px * var(--mk-fs-scale)), calc(100vw - 24px));
  padding: 6px;
  border-radius: var(--wf-radius-xl);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--wf-shadow-overlay); /* 弹层档 */
  display: grid;
  gap: 2px;
  z-index: 50;
  transform-origin: top right;
}
.v2menu-enter-active,
.v2menu-leave-active {
  transition: opacity var(--wf-duration-fast, 120ms) var(--wf-ease-out, ease),
    transform var(--wf-duration-fast, 120ms) var(--wf-ease-out, ease);
}
.v2menu-enter-from,
.v2menu-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.97);
}
/* 菜单头（原型 wf-popover__title）：名字 + 身份签，替代旧顶栏常显用户名。
   左内边距 = 菜单项内边距(12) + 行内图标外边距(3.5) = 15.5 —— 名字左缘与下面
   每一行的**图标左缘**落在同一条竖线上（2026-11-06 走查 图3：此前写 12，
   与图标列差 3.5px，读作「名字没对齐」）。 */
.v2nav__menu-head {
  padding: 8px 12px 6px 15.5px;
  display: flex; align-items: center; gap: 6px;
  border-bottom: 1px solid var(--line);
  margin-bottom: 4px;
}
.v2nav__name {
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 800;
  color: var(--ink);
  flex: 1 1 auto; min-width: 0; line-height: 1.35; white-space: normal; overflow-wrap: anywhere;
}
/* 角色签（2026-11-06 走查 图3）：原来是与名字同字号的散排文字，左右各飘各的；
   收成 11px 小方签，紧跟名字右侧，成为身份的「标签」而不是第二行信息 */
.v2nav__menu-role {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--wf-radius-xs);
  background: color-mix(in srgb, var(--ink) 8%, transparent);
  /* 12px 而不是 11px：仓库字号硬下沿 = 12（design:check 规则 16 / mobile:spec fonts），
     11px 会直接破门禁；紧凑感由 1px/6px 内衬与 4px 小圆角承担，不靠压字号 */
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; line-height: 1.4;
  color: var(--faint);
}
.v2nav__menu a,
.v2nav__menu button {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  width: 100%;
  text-align: left;
  padding: 10px 12px;
  border: 0;
  border-radius: var(--wf-radius-md);
  background: transparent;
  font: inherit;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--ink);
  text-decoration: none;
  cursor: pointer;
  transition: background var(--wf-duration-fast, 120ms) ease, color var(--wf-duration-fast, 120ms) ease;
}
/* 行内直接子图标：统一 15px 裸线图标（主题切换与其余行同规格，2026-11-06 走查拆芯片），
   染 muted + 3.5px 对称边距（图标槽 15 + 3.5×2 = 22，各行文字同一左缘） */
.v2nav__menu a > svg,
.v2nav__menu button > svg {
  color: var(--muted);
  flex-shrink: 0;
  margin: 0 3.5px;
}
.v2nav__menu button.v2nav__menu-danger > svg {
  color: var(--red-ink);
}
.v2nav__menu a:hover,
.v2nav__menu button:hover {
  background: color-mix(in srgb, var(--blue) 8%, var(--surface));
}
/* 键盘焦点与顶栏导航同口径（2px 实线 + 2px 外距）；菜单项贴边，焦点环内收 1px 免被弹层裁切 */
.v2nav__menu a:focus-visible,
.v2nav__menu button:focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: -1px;
}
.v2nav__menu-danger {
  color: var(--red-ink) !important;
  border-top: 1px solid var(--line) !important;
  margin-top: 2px;
  border-radius: 0 0 var(--wf-radius-md) var(--wf-radius-md) !important;
}
/* 窄屏顶栏：头像 44px 触控（已由基线保证），图标微缩 */
@media (max-width: 1023.98px) {
  .v2nav-bar__right { gap: var(--wf-space-1); }
  .v2nav-bar__right :deep(.nc__bell) { width: 44px; height: 44px; }
  .v2nav-bar__right :deep(.nc__bell svg) { width: 19px; height: 19px; }
  /* 内圆与桌面同一档 32（2026-11-06 走查 图3）：28 只差 4px 却让同一头像在两档两种大小 */
  /* 窄屏吸顶 top 必须归零（2026-11-26 DOM 探针实测）：窄屏的滚动容器是 .v2-page，
     公告横幅在它外面（App.vue 壳层），--wf-anb-h 在滚动容器里会被重复计一次，
     顶栏整体下移一个公告高度。同时窄屏固定实底 --canvas，防止下滚卡片从透明顶栏透底。 */
  .v2nav-bar { background: var(--canvas); border-bottom-color: color-mix(in srgb, var(--line) 45%, transparent); }
  .v2-page .v2nav-bar { top: 0; }
}
</style>

<style scoped>
/* ===== 底部导航（<1024）：6 列 dock，课堂等沉浸页不挂本组件 ===== */
.v2nav__dock { display: none; }

@media (max-width: 1023.98px) {
  .v2nav__dock {
    display: grid;
    /* 列数必须与 items 数量一致（6 个），否则多出的 tab 换行把导航撑成两行。
       minmax(0,1fr)：1fr 的下限是 min-content，标签变长会把整页撑出横向滚动。 */
    grid-template-columns: repeat(6, minmax(0, 1fr));
    position: fixed;
    left: 0; right: 0; bottom: 0;
    z-index: 40;
    background: color-mix(in srgb, var(--surface) 96%, transparent);
    border-top: 1px solid var(--line);
    padding: 6px 4px calc(6px + env(safe-area-inset-bottom, 0px));
  }
  .v2nav__dock-item {
    display: grid;
    justify-items: center;
    gap: 3px;
    min-height: 48px;
    padding: 6px 2px 4px;
    border-radius: var(--wf-radius-xl);
    color: var(--muted);
    text-decoration: none;
    transition: background 0.14s ease, color 0.14s ease;
  }
  .v2nav__dock-icon { display: grid; place-items: center; opacity: 0.75; }
  .v2nav__dock-label { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  /* hover 态（#21）：桌面顶栏 .v2nav-topnav__link 有 hover，窄屏改由 dock 接管后这一态漏了，
     补成与顶栏同口径（surface-2 底 + ink 字），避免「移上去像没反应」。 */
  .v2nav__dock-item:hover { background: var(--mk-surface-2); color: var(--ink); }
  .v2nav__dock-item--active { color: var(--blue-deep); }
  .v2nav__dock-item--active .v2nav__dock-icon { opacity: 1; }
  .v2nav__dock-item:active { background: color-mix(in srgb, var(--blue) 8%, transparent); }
  /* ≤360px 窄屏：6 列每列 ~59px，4 字标签在 360 会逼近宽度，只去左右内边距并略收标签字号。 */
  @media (max-width: 360px) {
    .v2nav__dock { padding-left: 0; padding-right: 0; }
    .v2nav__dock-item { padding-left: 0; padding-right: 0; } .v2nav__dock-label { font-size: calc(11px * var(--mk-fs-scale)); }
  }
}
</style>
