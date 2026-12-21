<template>
  <div class="mshell" :data-collapsed="collapsed || forcedCollapse ? 'true' : 'false'" :data-navopen="mobileNavOpen ? 'true' : 'false'">
    <!-- 迷你侧边栏（导航 + 侧栏再设计展示）。≤768 时它变移动端抽屉（#191）：
         打开态加 role=dialog/aria-modal，焦点陷阱/背景锁滚/关闭回焦由 useOverlay 提供
         （与 AdminGlossaryDrawer 同款）。 -->
    <aside
      ref="sideRef"
      class="mshell__side"
      :role="mobileNavOpen ? 'dialog' : undefined"
      :aria-label="mobileNavOpen ? '管理导航' : undefined"
      :data-nav-more-down="navMoreDown ? 'true' : undefined"
      :data-nav-more-up="navMoreUp ? 'true' : undefined"
    >
      <div class="mshell__brand">
        <!-- 展开：长方形全 logo（图标 + 问流）；折叠：正方形图标。
             暗色用深色版资产（深墨字标→浅色，保留品牌蓝），而非 CSS 提亮滤镜。
             折叠开关不在这里——原型把「收起导航」放在侧栏底部（见 .mshell__foot），
             品牌行只承担品牌。 -->
        <div class="mshell__brand-lockup">
          <img :src="theme === 'dark' ? '/logo-dark.png' : '/logo.png'" alt="问流" class="mshell__logo-full" />
        </div>
        <img :src="theme === 'dark' ? '/favicon-dark.png' : '/favicon.png'" alt="问流" class="mshell__logo-mark" />
      </div>
      <!-- aria-label：页面内存在多个 <nav>/地标时读屏需要可区分的名称 -->
      <nav ref="navRef" class="mshell__nav" aria-label="管理导航">
        <!-- 置顶独立入口（D5）：驾驶舱类页面渲染在分组上方，无组标题 -->
        <div v-if="pinnedScenes.length" class="mshell__pinned">
          <button
            v-for="item in pinnedScenes"
            :key="item.id"
            type="button"
            class="mshell__item"
            :class="{ 'mshell__item--active': item.id === current }"
            :aria-current="item.id === current ? 'page' : undefined"
            :title="item.label"
            @click="go(item)"
          >
            <span class="mshell__item-glyph" aria-hidden="true"><component :is="item.icon" :size="17" :stroke-width="1.75" /></span>
            <span class="mshell__item-label">{{ item.label }}</span>
            <span
              v-if="dotOf(item)"
              class="mshell__item-dot"
              :title="dotTitle(item)"
              @click.stop="goBadge(item)"
            ></span>
            <span
              v-if="badgeOf(item)"
              class="mshell__item-badge"
              :class="{ 'mshell__item-badge--alarm': isExceptionBadge(item) }"
              :title="badgeTitle(item)"
              @click.stop="goBadge(item)"
            >{{ badgeLabelOf(item) }}</span>
          </button>
        </div>
        <!-- 分组标题是「标签」不是入口（走查 2026-09-27 用户反馈「组名比组大」：
             原组头=可点按钮+图标+徽章+箭头，视觉比组内页面项还重，层级倒置。
             现改为纯文字小标签、分组恒展开，页面项成为导航唯一主体） -->
        <section v-for="group in groupedScenes" :key="group.title" class="mshell__group">
          <div class="mshell__caption">{{ group.title }}</div>
          <div class="mshell__group-body">
            <button
              v-for="item in group.items"
              :key="item.id"
              type="button"
              class="mshell__item"
              :class="{ 'mshell__item--active': item.id === current }"
              :aria-current="item.id === current ? 'page' : undefined"
              :title="item.label"
              @click="go(item)"
            >
              <span class="mshell__item-glyph" aria-hidden="true"><component :is="item.icon" :size="17" :stroke-width="1.75" /></span>
              <span class="mshell__item-label">{{ item.label }}</span>
              <span
                v-if="dotOf(item)"
                class="mshell__item-dot"
                :title="dotTitle(item)"
                @click.stop="goBadge(item)"
              ></span>
              <span
                v-if="badgeOf(item)"
                class="mshell__item-badge"
                :class="{ 'mshell__item-badge--alarm': isExceptionBadge(item) }"
                :title="badgeTitle(item)"
                @click.stop="goBadge(item)"
              >{{ badgeLabelOf(item) }}</span>
            </button>
          </div>
        </section>
      </nav>
      <!-- 左侧底部：收起/展开导航一行（原型 .side__foot = 单个 nav__item）。
           刷新/术语/主题 三个工具钮已上移顶栏右侧（原型侧栏底部只有这一行）。 -->
      <footer class="mshell__foot">
        <button
          type="button"
          class="mshell__collapse"
          :title="forcedCollapse ? COLLAPSE_LOCK_HINT : collapsed ? '展开导航' : '收起导航'"
          :aria-label="forcedCollapse ? COLLAPSE_LOCK_HINT : collapsed ? '展开导航' : '收起导航'"
          :aria-expanded="collapsed || forcedCollapse ? 'false' : 'true'"
          :disabled="forcedCollapse"
          @click="toggleCollapse"
        >
          <span class="mshell__collapse-icon" aria-hidden="true">
            <!-- 展开态显示「收起」（面板箭头向左），收起态显示「展开」（箭头向右） -->
            <PanelLeftClose v-if="!collapsed && !forcedCollapse" :size="17" :stroke-width="1.75" />
            <PanelLeftOpen v-else :size="17" :stroke-width="1.75" />
          </span>
          <span class="mshell__collapse-label">{{ collapsed ? '展开导航' : '收起导航' }}</span>
        </button>
      </footer>
    </aside>

    <!-- 移动端抽屉遮罩（原型 .navscrim 判例：点遮罩收抽屉；≤768 渲染）。
         关闭走 useMaskClose（按下+松开同点守卫，防抽屉内选中文本拖到遮罩误关）。 -->
    <div
      v-if="mobileNavOpen"
      ref="navScrimRef"
      class="mshell__navscrim"
      role="presentation"
    ></div>

    <!-- 主区：顶栏（面包屑 / 搜索 / 主题 / 账户，newui/admin 原型壳）+ 内容 -->
    <div class="mshell__main">
      <header class="mshell__top">
        <!-- 移动端菜单钮（原型 ≤768 判例：抽屉开合；桌面 display:none） -->
        <button
          type="button"
          class="mshell__menu-btn mshell__square-btn"
          :title="mobileNavOpen ? '关闭导航' : '打开导航'"
          :aria-label="mobileNavOpen ? '关闭导航' : '打开导航'"
          :aria-expanded="mobileNavOpen ? 'true' : 'false'"
          @click="mobileNavOpen = !mobileNavOpen"
        >
          <Menu :size="18" :stroke-width="1.75" aria-hidden="true" />
        </button>
        <button
          v-if="crumbClickable === true || ((crumb || crumbTitle) && crumbClickable !== false)"
          type="button"
          class="mshell__top-back mshell__square-btn"
          :title="backHint"
          :aria-label="backHint"
          @click="$emit('crumb-click')"
        >
          <ChevronLeft :size="18" :stroke-width="1.75" aria-hidden="true" />
        </button>
        <div class="mshell__top-crumb" :title="crumbTitleText">
          <span v-if="topSub" class="mshell__top-sub">{{ topSub }}</span>
          <span v-if="topSub" class="mshell__top-sep" aria-hidden="true">/</span>
          <strong class="mshell__top-title">{{ topTitle }}</strong>
        </div>
        <div class="mshell__top-grow" aria-hidden="true"></div>
        <div class="mshell__search" ref="searchRef">
          <Search :size="15" :stroke-width="1.75" aria-hidden="true" class="mshell__search-icon" />
          <!-- combobox 语义 + 方向键导航（2026-10-06 审核 #192）：此前输入框与结果弹层
               之间没有 ARIA 关系（无 combobox/aria-expanded/aria-controls/aria-activedescendant），
               结果项是 role=option 的按钮却不参与任何键盘导航，键盘只能 Enter 去第一条。 -->
          <input
            v-model="searchQuery"
            class="mshell__search-input"
            type="text"
            role="combobox"
            :aria-expanded="searchPopoverOpen ? 'true' : 'false'"
            :aria-controls="searchPopoverOpen ? 'mshell-search-list' : undefined"
            aria-autocomplete="list"
            aria-keyshortcuts="/"
            :aria-activedescendant="searchActiveId || undefined"
            placeholder="搜索页面"
            aria-label="搜索页面，按 / 聚焦"
            @focus="searchOpen = true"
            @input="onSearchInput"
            @keydown.enter.prevent="searchGoActive"
            @keydown.down.prevent="searchMove(1)"
            @keydown.up.prevent="searchMove(-1)"
            @keydown.escape.prevent="closeSearch"
          />
          <kbd class="mshell__search-kbd" aria-hidden="true" title="按 / 快速聚焦搜索">/</kbd>
          <div v-if="searchPopoverOpen" id="mshell-search-list" class="mshell__search-pop" role="listbox" aria-label="页面搜索结果">
            <button
              v-for="(hit, i) in searchHits"
              :id="`mshell-search-opt-${hit.scene.id}`"
              :key="hit.scene.id"
              type="button"
              role="option"
              :aria-selected="i === searchActiveIndex"
              class="mshell__search-hit"
              :class="{ 'mshell__search-hit--active': i === searchActiveIndex }"
              @mousemove="searchActiveIndex = i"
              @click="searchGo(hit.scene, hit.keyword)"
            >
              <component :is="hit.scene.icon" :size="15" :stroke-width="1.75" aria-hidden="true" />
              <span class="mshell__search-hit-label">
                <template v-for="(part, pi) in hitParts(hit.scene.label)" :key="`l${pi}`">
                  <mark v-if="part.hit" class="mshell__search-hit-mark">{{ part.text }}</mark>
                  <template v-else>{{ part.text }}</template>
                </template>
              </span>
              <!-- 命中只在关键词上时说清是哪个词（页名/分组命中已在原地高亮，不再解释一遍） -->
              <span v-if="hit.keyword" class="mshell__search-hit-why">相关词「{{ hit.keyword }}」</span>
              <span class="mshell__search-hit-group">
                <template v-for="(part, pi) in hitParts(hit.scene.group)" :key="`g${pi}`">
                  <mark v-if="part.hit" class="mshell__search-hit-mark">{{ part.text }}</mark>
                  <template v-else>{{ part.text }}</template>
                </template>
              </span>
            </button>
            <div v-if="!searchHits.length" class="mshell__search-empty">
              <p class="mshell__search-empty-title">没有匹配的页面</p>
              <button
                v-for="f in searchFallbacks"
                :key="f.label"
                type="button"
                class="mshell__search-fallback"
                @click="searchTo(f)"
              >{{ f.label }}：搜「{{ searchQuery.trim() }}」</button>
            </div>
          </div>
        </div>
        <!-- 工具钮：刷新 / 术语表（原型侧栏底部只有「收起导航」一行，
             这三个低频工具钮回归顶栏右侧；主题钮紧随其后） -->
        <button
          type="button"
          class="mshell__top-btn"
          :disabled="liveLoading"
          :title="liveLoading ? '刷新中…' : '刷新真实数据'"
          :aria-label="liveLoading ? '刷新中…' : '刷新真实数据'"
          @click="refreshData"
        >
          <RotateCw :size="16" :stroke-width="1.75" :class="{ 'mshell__spin': liveLoading }" aria-hidden="true" />
        </button>
        <!-- 2026-11-11 困惑测试 #109：纯图标按钮在页面上没有任何可见文字，
             读健康检查的人找不到术语解释的入口；改带可见「术语表」文字。 -->
        <button
          v-if="current !== 'glossary'"
          type="button"
          class="mshell__top-btn mshell__top-btn--text"
          :title="GLOSSARY_BTN_LABEL"
          :aria-label="GLOSSARY_BTN_LABEL"
          @click="$emit('glossary')"
        >
          <CircleHelp :size="16" :stroke-width="1.75" aria-hidden="true" />
          <span>术语表</span>
        </button>
        <button
          type="button"
          class="mshell__top-btn"
          :title="theme === 'dark' ? '切换至浅色模式' : '切换至暗色模式'"
          :aria-label="theme === 'dark' ? '切换至浅色模式' : '切换至暗色模式'"
          @click="toggleTheme"
        >
          <Sun v-if="theme === 'dark'" :size="16" :stroke-width="1.75" aria-hidden="true" />
          <Moon v-else :size="16" :stroke-width="1.75" aria-hidden="true" />
        </button>
        <div v-if="release" class="mshell__user" ref="userMenuRef">
          <button
            type="button"
            class="mshell__userchip"
            :title="adminName"
            :aria-expanded="userMenuOpen ? 'true' : 'false'"
            aria-haspopup="menu"
            @click="userMenuOpen = !userMenuOpen"
          >
            <span class="mshell__user-avatar" aria-hidden="true">{{ adminName.slice(0, 1).toUpperCase() }}</span>
            <span class="mshell__user-name">{{ adminName }}</span>
          </button>
          <div v-if="userMenuOpen" class="mshell__user-menu" role="menu">
            <!-- 身份行（2026-11-02 评审 R5）：此前菜单只有「退出登录」，看不出当前登的是哪个账号。
                 身份不是动作项，不加 role=menuitem、不进 Tab 序，只做认人用的抬头。 -->
            <div class="mshell__user-meta">
              <span class="mshell__user-meta-name">{{ adminName }}</span>
              <span v-if="adminRoleLabel" class="mshell__user-meta-role">{{ adminRoleLabel }}</span>
              <span
                v-if="adminUser.email"
                class="mshell__user-meta-line"
                :title="adminUser.email"
              >{{ adminUser.email }}</span>
            </div>
            <!-- 账户菜单只剩动作项：退出登录（销毁当前会话）。
                 原型的「登录页预览 / 账户设置」2026-10-05 用户拍板删除——前者是原型残留
                 （已登录守卫会把新标签页弹回总览，永远看不到登录页），后者开到用户侧
                 /user/account（管理端无独立账户页，跨侧跳转语义错误，且暗示了不存在的功能） -->
            <button type="button" role="menuitem" class="mshell__user-item" @click="confirmLogout">
              <LogOut :size="15" :stroke-width="1.75" aria-hidden="true" />
              <span>退出登录</span>
            </button>
          </div>
        </div>
      </header>
      <main ref="contentEl" class="mshell__content">
        <slot />
      </main>
      <!-- 滚动修复 #9：回到顶部（真正下滚 >400px 才出现，全站统一由 Shell 挂载）
           隐藏态只靠 opacity:0 + pointer-events:none 不足（2026-10-06 审核 §主题 6）：
           按钮仍在 Tab 序里，键盘用户每次进页第一个 Tab 就落在完全看不见的控件上。
           tabindex/aria-hidden 随可见态翻转，双保险。
           2026-12-06 列表页走查：原「↑ 回到顶部」文字胶囊压在分页器上；收成 36×36 纯图标，
           bottom 抬到 68px 让出分页栏，短页不再渲染。 -->
      <button
        type="button"
        class="mk-backtop"
        :class="{ 'mk-backtop--show': backtopVisible }"
        :tabindex="backtopVisible ? 0 : -1"
        :aria-hidden="!backtopVisible"
        aria-label="回到顶部"
        title="回到顶部"
        @click="backToTop"
      >
        <span class="mk-backtop__icon" aria-hidden="true">↑</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronLeft, CircleHelp, LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, RotateCw, Search, Sun } from 'lucide-vue-next'
import { ADMIN_SCENES, type AdminSceneDef } from './manifest'
import type { Router } from 'vue-router'
import { liveNavBadges, liveNavDots, exceptionNavBadges, loadLiveData, liveLoading, liveFailures } from './live'
import { adminAuthApi, clearAdminSession } from '@/api/adminApi'
import { askConfirm } from './useConfirm'
import { useEscape, hasActiveEscapeLayer } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import { readTheme, writeTheme, applyDocumentTheme } from '@/utils/theme'
import { localStorageSafe, sessionStorageSafe } from '@/utils/storage'
import { toast } from '@/utils/toast'

const props = defineProps<{ current: string; crumb?: string; crumbTitle?: string; crumbClickable?: boolean; release?: boolean; backLabel?: string }>()
const emit = defineEmits<{
  (e: 'navigate', id: string, query?: Record<string, string>): void
  (e: 'glossary'): void
  (e: 'crumb-click'): void
}>()
/** 返回钮文案：子页是「上一级」，帮助页（术语表）是「上一页」——都由调用方给，默认按子页口径 */
const backHint = computed(() => props.backLabel || '返回上一级')

/* 文案单源（R6 复读单源化）：title 与 aria-label 同文案各渲染一份 */
const COLLAPSE_LOCK_HINT = '窄屏下侧栏保持图标轨'
const GLOSSARY_BTN_LABEL = '运营术语表'

/* 滚动修复 #9：回到顶部按钮（内容区真正下滚后才出现）；
   应用式布局下真正滚动的是页面级容器（admin 为 .mk-page），
   而非 .mshell__content —— 故运行时解析实际滚动宿主，并以捕获阶段监听其滚动。
   2026-12-06 列表页走查：原先阈值 200 且只在滚动事件里更新——从长页切到短页时
   宿主不再产生 scroll 事件，按钮会停在上一页的可见态、压住分页器。现在阈值 400，
   并额外监听导航切换与内容区尺寸变化，短页（scrollTop 恒 0）一律收起。 */
const contentEl = ref<HTMLElement | null>(null)
const backtopVisible = ref(false)

/** 解析当前真正可滚动的内容容器：优先 .mshell__content，其次页面级 .mk-page。 */
function scrollHost(): HTMLElement | null {
  const el = contentEl.value
  if (!el) return null
  if (el.scrollHeight - el.clientHeight > 4) return el
  const inner = el.querySelector<HTMLElement>('.mk-page')
  if (inner && inner.scrollHeight - inner.clientHeight > 4) return inner
  return el
}
function onScroll() {
  const host = scrollHost()
  backtopVisible.value = !!host && host.scrollTop > 400
}
function backToTop() {
  const host = scrollHost()
  if (!host) return
  /* 2026-11-11（困惑测试 #5）：平滑滚动是 rAF 驱动的动画，在无帧输出的浏览上下文
     （窗口失焦 / 被遮挡 / 自动化环境）里永不推进，按钮点了「零反应」。改为「能动画就动画，
     否则必达」：先按 prefers-reduced-motion 决定是否 smooth，再用 250ms 看门狗兜底——
     还没动就瞬时回顶。功能按钮不允许有「点了没反应」的分支。 */
  const reduced = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
  const before = host.scrollTop
  try {
    host.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
  } catch {
    host.scrollTop = 0
  }
  window.setTimeout(() => {
    // 平滑动画在 250ms 内至少应前进一段；原地不动（含 0 帧环境）就直接落到顶部
    if (host.scrollTop >= before - 1) host.scrollTop = 0
  }, 250)
}

/* 导航/页码切换后重算回顶按钮：短页没有 scroll 事件，只在滚动里更新会停在上一页的可见态。
   crumb 覆盖同 current 下的列表→详情切换。 */
watch(
  () => [props.current, props.crumb] as const,
  () => nextTick(() => onScroll()),
  { flush: 'post' }
)

/* 导航溢出提示（2026-12-03 多分辨率走查 P1-5）：1280×720 / 1536×864 / 1024×768 下侧栏
   一屏放不完，「观测与排查」4 项落在滚动区里；滚动条几乎不可见，底部的「收起导航」又长得
   像列表末尾——一屏看不全等于没有。导航还能往下 / 往上滚时，在相邻边缘挂渐隐遮罩
   （.mshell__foot::before / .mshell__brand::after），提示后面还有内容。 */
const navRef = ref<HTMLElement | null>(null)
const navMoreDown = ref(false)
const navMoreUp = ref(false)
let navRo: ResizeObserver | null = null
let navMo: MutationObserver | null = null
function syncNavMore() {
  const el = navRef.value
  if (!el) return
  const max = el.scrollHeight - el.clientHeight
  navMoreDown.value = max > 1 && el.scrollTop < max - 1
  navMoreUp.value = el.scrollTop > 1
}
onMounted(() => {
  // 滚动事件不冒泡，但捕获阶段可命中后代滚动容器（.mk-page）
  contentEl.value?.addEventListener('scroll', onScroll, { passive: true, capture: true })
  onScroll()
  document.addEventListener('click', onDocDown)
  document.addEventListener('keydown', onGlobalKey)
  window.addEventListener('storage', onStorage)
  collapseMq = window.matchMedia('(max-width: 1024px)')
  syncForcedCollapse()
  collapseMq.addEventListener('change', syncForcedCollapse)
  mobileMq = window.matchMedia('(max-width: 768px)')
  syncMobileNavViewport()
  mobileMq.addEventListener('change', syncMobileNavViewport)
  // 导航滚动提示：首帧量一次 + 跟随滚动/尺寸/内容变化（徽章晚到会把导航从不溢出变溢出）
  navRef.value?.addEventListener('scroll', syncNavMore, { passive: true })
  if (navRef.value && typeof ResizeObserver !== 'undefined') {
    navRo = new ResizeObserver(syncNavMore)
    navRo.observe(navRef.value)
  }
  if (navRef.value && typeof MutationObserver !== 'undefined') {
    navMo = new MutationObserver(syncNavMore)
    navMo.observe(navRef.value, { childList: true, subtree: true, characterData: true })
  }
  syncNavMore()
})
onBeforeUnmount(() => {
  contentEl.value?.removeEventListener('scroll', onScroll, true)
  document.removeEventListener('click', onDocDown)
  document.removeEventListener('keydown', onGlobalKey)
  window.removeEventListener('storage', onStorage)
  collapseMq?.removeEventListener('change', syncForcedCollapse)
  mobileMq?.removeEventListener('change', syncMobileNavViewport)
  navRef.value?.removeEventListener('scroll', syncNavMore)
  navRo?.disconnect()
  navMo?.disconnect()
})

/* —— 顶栏（newui/admin 原型壳）：面包屑 / 页面搜索 / 主题 / 账户菜单 —— */
const userMenuOpen = ref(false)
const userMenuRef = ref<HTMLElement | null>(null)
const searchRef = ref<HTMLElement | null>(null)
const searchQuery = ref('')
const searchOpen = ref(false)
/* 结果弹层真实可见的条件：聚焦/打开 + 有关键词。aria-expanded / aria-controls 跟它走——
   此前 aria-expanded 还要求「有命中」，无命中时空态弹层明明显示着，读屏却报「已折叠」。 */
const searchPopoverOpen = computed(() => searchOpen.value && !!searchQuery.value.trim())
/* 转搜出口要 push 深链；无 Router 上下文（单测直接 mount 本组件）时整体降级为不发导航，
   不调 useRouter()（那会往控制台打注入告警）。 */
const router = getCurrentInstance()?.appContext.config.globalProperties.$router as Router | undefined

const currentScene = computed(() => ADMIN_SCENES.find((s) => s.id === props.current))
/* 详情页（有 crumb）：主标题=子页实体名；副行=父页名（原型：如「用户与学习者」）。
   L1 页：主标题=页面名、副行=分组。
   修复：原先无 from 时副行取 crumbTitle（与实体名相同），顶栏出现「沈奕航 / 沈奕航」重复。
   现详情页副行取父页名：有上级取上级（crumb 首段），无上级取当前一级页名；
   若与主标题同名则退到分组，确保主副不再同名。 */
const topTitle = computed(() => {
  if (props.crumb) {
    const parts = props.crumb.split(' / ')
    return parts[parts.length - 1] || props.crumb
  }
  return currentScene.value?.label ?? '管理控制台'
})
const topSub = computed(() => {
  if (props.crumb) {
    const parts = props.crumb.split(' / ')
    /* 多层链（最多 3 段）副行保留「除当前实体外的整条上级链」。
       原实现只取第一个真实段，把中间的学习者层吃掉了：用户账号 / cs / 课堂
       在顶栏只剩「用户账号 / 课堂」（2026-11-11 课堂面包屑走查）。 */
    if (parts.length > 1) return parts.slice(0, -1).join(' / ')
    const parentPage = currentScene.value?.label ?? ''
    if (parentPage && parentPage !== topTitle.value) return parentPage
    return currentScene.value?.group ?? ''
  }
  /* L1：副行＝分组；分组名与页面同名时留空（2026-10-23 走查：虚拟学习者页出现过
     「虚拟学习者 / 虚拟学习者」的头——同详情页「沈奕航 / 沈奕航」同一条判例） */
  const group = currentScene.value?.group ?? ''
  return group === currentScene.value?.label ? '' : group
})
/* 顶栏可见面包屑可能被 CSS 省略号截断（长实体名 / 深链），把完整链路放进 title。
   优先用父级传来的完整链（超过 3 段时 AdminConsole 的可见文本会被折成「… / a / b / c」），
   否则用当前渲染的两段——title 至少与屏幕上的文字一致。 */
const crumbTitleText = computed(() => {
  const visible = [topSub.value, topTitle.value].filter(Boolean).join(' / ')
  const full = props.crumbTitle || ''
  return full.length > visible.length ? full : visible
})

/** 页面搜索结果：额外带上「为什么命中」（2026-11-02 评审 R6）。
    此前只回 ADMIN_SCENES 条目，搜「健康」时「健康中心」（页面名命中）与「平台总览」
    （只是 keywords 里登记了「健康」）并排出现，两条都不说命中在哪，读起来像误报。
    现在页名/分组命中就照亮那一段文字，只在 keywords 命中时把该词亮出来。 */
interface SearchHit { scene: AdminSceneDef; keyword: string }
const searchHits = computed<SearchHit[]>(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return []
  const hits: SearchHit[] = []
  for (const s of ADMIN_SCENES) {
    const inLabel = s.label.toLowerCase().includes(q)
    const inGroup = s.group.toLowerCase().includes(q)
    const keyword = (s.keywords || []).find((k) => k.toLowerCase().includes(q)) || ''
    if (!inLabel && !inGroup && !keyword) continue
    hits.push({ scene: s, keyword: inLabel || inGroup ? '' : keyword })
    if (hits.length >= 8) break
  }
  return hits
})
/** 把命中片段切成「高亮/普通」两段文本（大小写不敏感，查询词只取原文一段） */
function hitParts(text: string): Array<{ text: string; hit: boolean }> {
  const q = searchQuery.value.trim().toLowerCase()
  const src = String(text || '')
  if (!q) return [{ text: src, hit: false }]
  const lower = src.toLowerCase()
  const parts: Array<{ text: string; hit: boolean }> = []
  let from = 0
  let at = lower.indexOf(q, from)
  while (at >= 0) {
    if (at > from) parts.push({ text: src.slice(from, at), hit: false })
    parts.push({ text: src.slice(at, at + q.length), hit: true })
    from = at + q.length
    at = lower.indexOf(q, from)
  }
  if (from < src.length) parts.push({ text: src.slice(from), hit: false })
  return parts
}
/* 结果项键盘导航（#192）：activeIndex 是列表内高亮位，-1 = 未选（Enter 回落到第一条）。 */
const searchActiveIndex = ref(-1)
const searchActiveId = computed(() => {
  const hit = searchHits.value[searchActiveIndex.value]
  return hit ? `mshell-search-opt-${hit.scene.id}` : ''
})
function onSearchInput() {
  searchOpen.value = true
  searchActiveIndex.value = -1
}
function searchMove(delta: number) {
  const n = searchHits.value.length
  if (!n) return
  if (!searchOpen.value) searchOpen.value = true
  // 环形移动：从 -1 向下到 0、向上到末条
  searchActiveIndex.value = (searchActiveIndex.value + delta + n) % n
}
/** 关键词落页签（2026-12-12 点击走查）：搜「公告 / 成就 / 站内通知」命中的是运营中心的
    keywords，但落地只按 scene.id 跳 /admin/ops-hub，永远停在默认「反馈」页签——
    搜到了却看不到搜的那一栏。命中页签名时带 ?tab= 直接落到对应页签。
    只在词本身是页签名（或页签名包含该词，如「站内」）时生效，「待办」仍落默认页签。 */
const SEARCH_TAB_TARGETS: Record<string, Array<{ keyword: string; tab: string }>> = {
  'ops-hub': [
    { keyword: '反馈', tab: 'feedback' },
    { keyword: '成就', tab: 'achievements' },
    { keyword: '公告', tab: 'announce' },
    { keyword: '站内通知', tab: 'inapp' },
    // 2026-12-16 合并后：运营中心新增「平台方向」页签，同一口径登记，搜到即直达 ?tab=topic。
    { keyword: '平台方向', tab: 'topic' },
    { keyword: '专题包', tab: 'topic' },
  ],
  // 2026-12-17：运维工具收进系统设置（?tab=tools），检索词挂在 system-settings 上；
  // 搜「后台任务 / 结算 / 重试 / 运维工具」命中后必须带 ?tab=tools，不能只落默认 api 页签。
  'system-settings': [
    { keyword: '运维工具', tab: 'tools' },
    { keyword: '后台任务', tab: 'tools' },
    { keyword: '任务队列', tab: 'tools' },
    { keyword: '队列', tab: 'tools' },
    { keyword: '重排', tab: 'tools' },
    { keyword: '重新排队', tab: 'tools' },
    { keyword: '取消任务', tab: 'tools' },
    { keyword: '结算', tab: 'tools' },
    { keyword: '重试', tab: 'tools' },
    { keyword: 'finalization', tab: 'tools' },
    { keyword: 'retry', tab: 'tools' },
  ],
}
function searchGo(scene: AdminSceneDef, keyword = '') {
  closeSearch()
  const hit = (SEARCH_TAB_TARGETS[scene.id] || []).find(
    (t) => keyword && (t.keyword.includes(keyword) || keyword.includes(t.keyword))
  )
  if (hit) {
    emit('navigate', scene.id, { tab: hit.tab })
    return
  }
  go(scene)
}

/** 无页面命中时的转搜出口（2026-10-13 运营走查 O1）：运营最常搜的是实体（人 / 路径 / 调用），
    而本搜索只索引页面名——搜「孙浩」得到「没有匹配的页面」，容易被读成「平台上没有这个人」。
    给三条实体列表页的深链：这些页的搜索词住进 URL（?q=，见 learner-profile useListQueryState），
    落地即是筛好的结果。 */
const searchFallbacks = [
  { label: '用户账号', path: (q: string) => `/admin/people?q=${encodeURIComponent(q)}` },
  { label: '学习路径', path: (q: string) => `/admin/learning-paths?q=${encodeURIComponent(q)}` },
  { label: '执行日志', path: (q: string) => `/admin/execution-logs?q=${encodeURIComponent(q)}` },
  // 2026-12-20 走查：搜实体时只兜底这 3 类，教学会话 / 目标对话 / Skill 目录没有出口，
  // 搜了这些名字的结果只剩「没有匹配的页面」。三页都已把 keyword 接进 ?q=。
  { label: '教学会话', path: (q: string) => `/admin/teaching-sessions?q=${encodeURIComponent(q)}` },
  { label: '目标对话', path: (q: string) => `/admin/goal-conversations?q=${encodeURIComponent(q)}` },
  { label: 'Skill 目录', path: (q: string) => `/admin/skills?q=${encodeURIComponent(q)}` }
]
function searchTo(f: { label: string; path: (q: string) => string }) {
  const q = searchQuery.value.trim()
  if (!q) return
  closeSearch()
  if (router) void router.push(f.path(q))
}
/* Enter：落到当前高亮项；无高亮（未用方向键）时回落到第一条，保持既有手感 */
function searchGoActive() {
  const hit = searchHits.value[searchActiveIndex.value] ?? searchHits.value[0]
  // 键盘 Enter 与鼠标点击同口径：关键词命中的页签也要带 ?tab=（此前 Enter 丢 keyword，
  // 搜「公告」按回车仍落运营中心默认「反馈」页签，只有点一下才直达）。
  if (hit) searchGo(hit.scene, hit.keyword)
}
function closeSearch() {
  searchOpen.value = false
  searchQuery.value = ''
  searchActiveIndex.value = -1
}
/** `/` 全局聚焦页面搜索（输入态不抢焦点） */
function onGlobalKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    // useEscape 栈上有激活中的浮层/详情时让位：本监听在 document（冒泡先于 window 上的
    // useEscape 全局监听），无条件关 userMenu/mobileNav 会抢在栈顶层之前吃掉 Esc，
    // 一次按键连关两层（详情页+搜索弹层同开场景）。栈顶层会 stopPropagation，不会落到这里。
    if (hasActiveEscapeLayer()) return
    userMenuOpen.value = false
    mobileNavOpen.value = false
    // 焦点已离开搜索框时（Tab 到结果/别处），输入框自己的 Esc 收不到，弹层会一直浮着
    if (searchPopoverOpen.value) closeSearch()
    return
  }
  if (e.key !== '/') return
  const t = e.target as HTMLElement | null
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
  /* ≤768 顶栏搜索框按原型判例整块 display:none：此时不要再抢焦点。
     浏览器对 display:none 元素 focus 通常无操作，但这依赖 UA 实现且焦点会莫名丢失；
     与 CSS 断点共用同一个 MediaQueryList，窄屏下 `/` 明确不处理。 */
  if (mobileMq?.matches) return
  e.preventDefault()
  searchRef.value?.querySelector<HTMLInputElement>('input')?.focus()
}
function onDocDown(e: MouseEvent) {
  if (userMenuRef.value && !userMenuRef.value.contains(e.target as Node)) userMenuOpen.value = false
  if (searchRef.value && !searchRef.value.contains(e.target as Node)) searchOpen.value = false
}

/* ≤1024 强制折叠（原型口径：窄屏只留图标轨）；用户的手动折叠只在宽屏生效 */
const forcedCollapse = ref(false)
let collapseMq: MediaQueryList | null = null
function syncForcedCollapse() {
  forcedCollapse.value = !!collapseMq?.matches
}

/* 移动端抽屉（原型 ≤768 判例：菜单钮 + 滑入侧栏 + 遮罩；桌面无此态）。
   关闭时机：点遮罩 / Esc / 切导航（current 变化）/ 放大回桌面宽度。 */
const mobileNavOpen = ref(false)
let mobileMq: MediaQueryList | null = null
function syncMobileNavViewport() {
  if (mobileMq && !mobileMq.matches) mobileNavOpen.value = false
}
watch(() => props.current, () => { mobileNavOpen.value = false })

/* 移动端抽屉的覆盖层行为（2026-10-06 审核 #191）：此前只是 CSS 位移 + 手写遮罩，
   无焦点陷阱/无 role=dialog/aria-modal/无背景锁滚，Tab 可逃到遮罩与页面内容。
   与 AdminGlossaryDrawer 同款接法：useEscape + useOverlay + useMaskClose。
   仅移动端打开态才生效（桌面侧栏常驻，不该被当模态）。 */
const sideRef = ref<HTMLElement | null>(null)
const navScrimRef = ref<HTMLElement | null>(null)
useEscape(() => mobileNavOpen.value, () => { mobileNavOpen.value = false })
useOverlay(computed(() => mobileNavOpen.value), sideRef)
useMaskClose(navScrimRef, () => { mobileNavOpen.value = false })

/* D1 暗色模式：统一走 utils/theme.ts SSOT（readTheme/writeTheme）。
   背景：主题 key 已收敛到 v2_theme（用户侧 ThemeToggle 原 key）+ wenflow-theme 兼容 key，
   Shell 若仍独立写 wf_admin_theme 会与用户侧脱节——用户切日间后换页被
   readTheme() 按 v2_theme 旧值覆盖（黑白闪/主题随页面变化）。 */
const theme = ref<'light' | 'dark'>(readTheme())
function applyTheme() {
  applyDocumentTheme(theme.value)
  writeTheme(theme.value)
}
function toggleTheme() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark'
  applyTheme()
}
applyTheme()

/* 侧栏折叠（D5 导航优化）：用户可切换 完整 ↔ 图标 64px，localStorage 持久化；
   <860px 由媒体查询强制折叠（兜底） */
const COLLAPSE_KEY = 'wf_admin_collapsed'
const collapsed = ref(false)
try {
  collapsed.value = localStorageSafe.getItem(COLLAPSE_KEY) === '1'
} catch { /* 隐私模式忽略 */ }
function toggleCollapse() {
  collapsed.value = !collapsed.value
  try { localStorageSafe.setItem(COLLAPSE_KEY, collapsed.value ? '1' : '0') } catch { /* ignore */ }
}

/* 刷新反馈里的失败域人话名（2026-12-08）：域键是 live.ts 内部标识，直接甩给用户
   读不懂；表只覆盖会出现在顶栏刷新里的那一组，缺项回落原键。 */
const LIVE_DOMAIN_LABEL: Record<string, string> = {
  spans: '链路',
  skills: 'Skill 统计',
  overview: '总览',
  users: '用户',
  learners: '学习者',
  virtuals: '虚拟学习者',
  apiConfig: '接入配置',
  topology: '编排结构',
  catalog: 'Skill 目录',
  registration: '注册开关',
  announcements: '公告',
  opsPending: '运营待办',
  healthSummary: '健康中心',
  virtualStats: '仿真统计',
}

/* 顶栏「刷新真实数据」（2026-12-08 外部走查）：此前只转图标、成功失败都无 toast，
   而 prefers-reduced-motion 下图标旋转会被全局压成 0.01ms——用户可能完全看不到反馈。
   现在按结果给一条 toast：全部成功 / 部分失败（点名失败域）；旋转动画保留。 */
async function refreshData() {
  if (liveLoading.value) return
  await loadLiveData(true)
  const failed = Object.entries(liveFailures.value)
  if (failed.length) {
    const names = failed.map(([k]) => LIVE_DOMAIN_LABEL[k] || k).join('、')
    toast.warning(`刷新完成，部分数据未更新：${names}`)
  } else {
    toast.success('数据已刷新')
  }
}

function badgeOf(item: AdminSceneDef): string {
  return liveNavBadges.value[item.id] || ''
}

/* 2026-12-11 走查：执行失败 297 次把侧栏角标撑成一枚长条，和其他 1~2 位角标不在一个
   重量级。超过 99 只显示 99+，真实数字仍留在 title 与落地页 KPI。 */
function badgeLabelOf(item: AdminSceneDef): string {
  const raw = badgeOf(item)
  const n = Number(raw)
  return Number.isFinite(n) && n > 99 ? '99+' : raw
}

function dotOf(item: AdminSceneDef): string {
  return liveNavDots.value[item.id] || ''
}
function dotTitle(item: AdminSceneDef): string {
  return `${dotOf(item)} 个仿真会话进行中`
}

/* 角标只保留三类动态异常：运营待办 / 健康异常 / 近 7 天执行失败。
   静态总数（Skill 数量、虚拟学习者总数）不再挂角标——那是每次进页都一样的噪音。
   2026-11-01：「运营中心」角标曾写「已发布公告数量」，发布越多角标越大，与页内待办读
   数打架；现统一为待办件数（见 live.ts liveOpsPending）。
   2026-12-11：死信从运营待办里剔除——处置卡在健康中心，它的 1 已经计入健康异常角标，
   运营中心页内没有对应落点（2026-12-05 读数带撤除后）。 */
function badgeTitle(item: AdminSceneDef): string {
  const count = badgeOf(item)
  if (!count) return ''
  if (item.id === 'ops-hub') {
    return `运营待办 ${count} 件（待处理反馈 / 生成失败路径 / 草稿公告）`
  }
  if (item.id === 'health-center') {
    return `健康检查异常 ${count} 项（error / warn，不含 info 观测项）`
  }
  if (item.id === 'execution-logs') {
    /* 2026-10-28 数据审计 P1：角标读全量 stats.error + stats.timeout，与落地页
       ?range=week&status=err 的「失败（N）」同源（旧口径是 200 行采样）。 */
    return `近 7 天执行失败 ${count} 次（与执行日志页同源）`
  }
  return `${item.label}：${count}`
}

/* 动态异常角标一律浅红；不再按「已读」转灰——待办/异常只有真正清零才消失。 */
function isExceptionBadge(item: AdminSceneDef): boolean {
  return exceptionNavBadges.has(item.id)
}

function go(item: AdminSceneDef) {
  emit('navigate', item.id)
}

/* 角标口径与落地页对齐：执行日志角标统计近 7 天失败数，点进落地页默认是「今天」——
   点角标即带 ?range=week&status=err，看到的数与角标是同一批。 */
const BADGE_LANDING_QUERY: Record<string, Record<string, string>> = {
  'execution-logs': { range: 'week', status: 'err' },
  // 绿点 = 有仿真会话在跑；点进列表直接筛「进行中」，与点的信号同义。
  'virtual-learners': { pill: 'running' },
}
function goBadge(item: AdminSceneDef) {
  const query = BADGE_LANDING_QUERY[item.id]
  if (item.id === props.current && !query) return
  if (query) emit('navigate', item.id, query)
  else emit('navigate', item.id)
}

/* release 模式：管理员信息与退出登录 */
/** localStorage 非响应式：computed 无响应式依赖会永久缓存，登录写入后本页不刷新名字。
     改为 setup 时读一次 ref + storage 事件（跨标签页写入也会同步刷新）。
     2026-11-02 评审 R5：菜单里只剩「退出登录」，看不出当前登的是哪个账号——
     名字/邮箱/角色随登录响应一起落在这个键里（admin-auth 返回 id/email/name/role），
     一次读出整份身份，头像与菜单共用同一份来源。 */
const ADMIN_USER_KEY = 'admin_user'
interface AdminIdentity { name: string; email: string; role: string }
function readAdminUser(): AdminIdentity {
  try {
    const raw = localStorageSafe.getItem(ADMIN_USER_KEY) || sessionStorageSafe.getItem(ADMIN_USER_KEY)
    if (!raw) return { name: 'admin', email: '', role: '' }
    const d = JSON.parse(raw)
    return { name: String(d.name || 'admin'), email: String(d.email || ''), role: String(d.role || '') }
  } catch {
    return { name: 'admin', email: '', role: '' }
  }
}
const adminUser = ref(readAdminUser())
const adminName = computed(() => adminUser.value.name)
/** 角色枚举只有 admin / user 两档（鉴权看 isAdmin）；未知值不硬翻成「管理员」 */
const adminRoleLabel = computed(() => (adminUser.value.role === 'admin' ? '管理员' : adminUser.value.role === 'user' ? '普通用户' : ''))
/** 跨标签页登录/登出同步。放在 onMounted/onBeforeUnmount 里成对注册：
    在 setup 顶层直接 addEventListener 会让监听随每次挂载累积，且持有已卸载组件的 ref。 */
function onStorage(e: StorageEvent) {
  if (e.key === ADMIN_USER_KEY || e.key === null) adminUser.value = readAdminUser()
}

/* 退出登录确认（2026-10-06 审核）：一次点击即销毁管理会话并跳转登录页，菜单里唯一一项就是它，
   此前无二次确认。走全站统一确认层（Confirm.vue + useConfirm）。
   危险档口径（useConfirm 文案契约 4）：danger 只给数据不可恢复的删除/终止；退出登录可重新登录
   回到控制台，故 danger:false——红按钮会把「可以回来」误读成「会丢东西」。 */
async function confirmLogout() {
  userMenuOpen.value = false
  const ok = await askConfirm({
    title: '退出登录',
    message: '当前管理会话将结束，需要重新登录才能回到控制台。',
    confirmText: '退出登录',
    danger: false
  })
  if (!ok) return
  await logout()
}

async function logout() {
  try {
    await adminAuthApi.logout()
  } catch {
    // 登出接口失败：本地清理会话再跳转，避免守卫检测到残留会话又弹回控制台
    clearAdminSession()
  }
  // 带 redirect：登录成功后回到登出时的深链（含二级页 ?view=&id=，Login.safeRedirect 已做同源校验）
  const back = encodeURIComponent(window.location.pathname + window.location.search + window.location.hash)
  window.location.replace(`/admin/login?redirect=${back}`)
}

/* 账户菜单导航项（原型 2772-2776）已于 2026-10-05 整体删除：登录页预览是原型残留
   （已登录时守卫弹回总览，功能不可达）；账户设置开到用户侧 /user/account 是跨侧跳转，
   管理端无对应功能页。菜单只保留「退出登录」动作。 */

/** 置顶独立入口（D5）：pinned 项渲染在分组上方（无组标题） */
const pinnedScenes = computed(() => ADMIN_SCENES.filter((s) => s.pinned))

const groupedScenes = computed(() => {
  const groups: Array<{ title: string; items: AdminSceneDef[] }> = []
  for (const scene of ADMIN_SCENES) {
    if (scene.pinned) continue // 置顶项不进分组
    // 隐藏场景（manifest hidden: true，如运营术语表）不进侧栏：入口是顶栏帮助按钮跳转
    if (scene.hidden) continue
    let g = groups.find((x) => x.title === scene.group)
    if (!g) {
      g = { title: scene.group, items: [] }
      groups.push(g)
    }
    g.items.push(scene)
  }
  return groups
})

/* 分组标题恒为沉默灰：不再跟随当前页上强调色（2026-12-03 用户「分组名永远别变蓝」）。
   分组已恒展开，当前页定位只由页面项的选中胶囊承担。
   异常角标也不按「已读」平息：待办 / 健康异常 / 失败数只有清零才消失，避免把未处理项
   读成已解决。 */
</script>

<style scoped>
.mshell {
  display: grid;
  /* 2026-12-16 呼吸感改版：200 → 212 起（1440 档），1920 档 236 封顶；较原 200–230 各宽 6–12，
     配合行高/组间距一起松开（用户反馈「太严肃、太紧凑」）。仍远低于 2026-11-07 收窄前的 244–260，
     不再用「一屏硬塞」换空白。 */
  --mshell-side-w: clamp(212px, 14vw, 236px);
  /* 展开态纵向节奏：默认（高视口）档；视口高度分档见文件末尾，所有分档只改这几个变量。 */
  --mshell-item-py: 8px;
  --mshell-cap-pt: 8px;
  --mshell-cap-pb: 4px;
  --mshell-group-mt: 8px;
  --mshell-nav-gap: 4px;
  --mshell-pinned-pb: 8px;
  /* 折叠轨宽度：64px 时图标与可点区只有 20×28，4K 下尤其像一排小点（2026-12-13 用户反馈）。
     基础档 72，随 2560 / 4K 字级递增；折叠态的所有尺寸都从这里派生。 */
  --mshell-collapsed-w: 72px;
  grid-template-columns: var(--mshell-side-w) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  /* 悬浮批量命令栏的左侧偏移与侧栏同源，宽屏下自动保持内容区居中 */
  --mk-batchbar-inset: var(--mshell-side-w);
  height: 100dvh;
  min-height: 0;
  overflow: hidden;
  background: var(--mk-bg, #f7f8fa);
  color: var(--mk-ink);
  font-size: var(--mk-fs-body);
}

/* 侧边栏 */
.mshell__side {
  display: flex;
  flex-direction: column;
  /* 2026-12-16：顶部一层极淡的品牌蓝渐变暖场，避免整条侧栏像灰色目录；深色用同公式混侧栏底。 */
  background: linear-gradient(180deg, color-mix(in srgb, var(--wf-color-primary) 7%, var(--mk-side-bg)) 0%, var(--mk-side-bg) 46%);
  border-right: 1px solid var(--mk-side-line);
  /* 左右 12（与选中胶囊同边距），上 12 / 下 8；模块间距 12 由 gap 统一给。 */
  padding: 12px 12px 8px;
  gap: var(--wf-space-3);
  /* 高于抽屉遮罩(200)：抽屉打开时侧栏仍可点击，
     点击导航由 AdminConsole watch(scene) 联动关闭抽屉 */
  position: relative;
  z-index: var(--mk-z-sidebar);
}
.mshell__brand {
  position: relative; /* 承载导航上缘渐隐（::after，见下方「导航溢出提示」） */
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: var(--wf-space-2);
  min-height: 50px;
  padding: 0 4px;
}
.mshell__brand-lockup {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  min-width: 0;
}
.mshell__logo-full {
  height: 34px;
  width: auto;
  display: block;
}
.mshell__logo-mark {
  display: none;
  height: 34px;
  width: 34px;
}
/* 组间距 8px：组标题自带 padding-top，原 14px gap 叠加后组间隔 ≈28px 过散（用户反馈 2026-09-29）；
   对齐原型后组间隔由 .mshell__group 的 margin-top 统一表达，容器 gap 收到 4px */
.mshell__nav {
  flex: 1;
  overflow-y: auto;
  display: grid;
  gap: var(--mshell-nav-gap, var(--wf-space-1));
  align-content: start;
  padding-bottom: 8px;
  /* 徽章计数晚到会让导航从「不溢出」变「溢出」，滚动条出现时整列文字横向跳 10px。
     预留稳定槽位后，加载前后导航项左缘不动、也不压住标签与徽章。
     2026-12-09 去掉 scrollbar-width: thin——thin 在 Chromium 下会**关掉**
     `::-webkit-scrollbar` 整族（design-system.css 的 4px 细滑块随之落空），退回原生
     10px 带箭头的槽；实测导航预留宽度 10px，交给自绘 4px 槽后只占 4px，文字多出 6px。
     Firefox 不认 webkit 伪元素，仍由 design-system.css 的 @supports(-moz-appearance) 给 thin。 */
  scrollbar-gutter: stable;
}
/* 置顶独立入口区（D5）：驾驶舱入口，与分组间用分隔线区分 */
.mshell__pinned {
  display: grid;
  gap: 2px;
  padding-bottom: var(--mshell-pinned-pb, 12px);
  border-bottom: 1px solid var(--mk-side-line, #e1e8f2);
  margin-bottom: 0;
}
/* 置顶入口比组内子项略收高度：驾驶舱入口不再显高（用户反馈 2026-09-05）。
   注意：这里**不能写 color**——`.mshell__pinned .mshell__item`（0,2,0）会压过
   `.mshell__item--active`（0,1,0），而置顶项（平台总览）恰恰常年是选中项，
   于是它的文字被这条抢成灰色，选中态只剩浅蓝底、没有主色字。
   文字色统一由 .mshell__item / --active 决定。 */
.mshell__pinned .mshell__item { font-weight: 600; }
.mshell__group { display: grid; gap: 1px; margin-top: var(--mshell-group-mt, 12px); }
/* 分组标题 = 纯文字小标签，不是可点入口（走查 2026-09-27「组名比组大」整改：
   原组头是按钮+图标+徽章+箭头，比组内页面项还重。现在页面项是导航唯一主体，
   标签只负责分区命名；恒展开，折叠状态机已删）。
   规格对齐原型 .nav__cap：字距 0.12em + 大写，与导航项同一左起点（不再缩进子项）。 */
.mshell__caption {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: var(--mshell-cap-pt, 8px) var(--wf-space-2) var(--mshell-cap-pb, 4px);
  margin-bottom: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: none;
  color: var(--mk-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  user-select: none;
}
/* 组名前的品牌蓝小圆点：给纯文字标签一点温度；不承担状态语义（红/黄/绿仍归状态语义色）。 */
.mshell__caption::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wf-color-primary);
  opacity: 0.55;
  flex: none;
}
.mshell__group-body { display: grid; gap: 1px; }
/* 子项不再缩进：原型里分组标签与导航项共用同一左起点，层级由标签的小字/大写/字距承担，
   缩进会把「组内从属」重复表达一次并把标签+计数挤到折行 */
.mshell__group-body .mshell__item { padding-left: var(--wf-space-3); }
.mshell__item {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  /* 宽度交给 grid 拉伸（保持整行可点）。2026-12-16：行内边距改由 --mshell-item-py 随视口高度分档，
     图标与文字间距 8→12、行高 1.38，并把选中胶囊维持为整行浅蓝。 */
  padding: var(--mshell-item-py, 8px) var(--wf-space-3);
  border: 0;
  border-radius: var(--wf-radius-md);
  background: transparent;
  color: var(--mk-muted);
  font: inherit;
  font-size: var(--mk-fs-body);
  font-weight: 400;
  line-height: 1.38;
  text-align: left;
  cursor: pointer;
  transition: background var(--wf-duration-fast) var(--wf-ease-out), color var(--wf-duration-fast) var(--wf-ease-out);
  margin: 0;
}
.mshell__item:hover { background: var(--mk-side-hover); color: var(--mk-ink); }
.mshell__item:hover .mshell__item-glyph { color: var(--wf-color-primary); }
/* 点击导航后不残留聚焦描边环（选中态由 --active 底色表达）；键盘 Tab 仍有可见环 */
.mshell__item:focus { outline: none; }
.mshell__item:focus-visible { outline: 2px solid var(--mk-blue, #2f6ae0); outline-offset: -2px; }
.mshell__item--active {
  background: var(--mk-blue-bg);
  color: var(--mk-blue-text);
  font-weight: 600;
}
/* 图标常显（展开态=图标+文字，折叠轨=仅图标）。保持裸线性图标（不做 28px 芯片底，
   否则每一项都像可点的方块、稀释选中态）；2026-12-16 起用柔和的品牌蓝给图标一点温度，
   不再整列只有灰字；悬停回主色，选中态继承当前字色。 */
.mshell__item-glyph {
  display: inline-flex;
  width: 20px;
  height: 20px;
  align-items: center;
  justify-content: center;
  color: color-mix(in srgb, var(--wf-color-primary) 58%, var(--mk-muted));
  flex-shrink: 0;
  transition: color var(--wf-duration-fast) var(--wf-ease-out);
}
.mshell__item--active .mshell__item-glyph { color: inherit; }
.mshell__item-glyph svg { display: block; }
/* 实时运行绿点：只表达「有仿真会话在跑」，不显示总数；点它进入列表并筛「进行中」 */
.mshell__item-dot {
  flex: none;
  width: 6px;
  height: 6px;
  margin-left: auto;
  border-radius: 50%;
  background: var(--mk-green);
}
.mshell__item-dot + .mshell__item-badge { margin-left: 2px; }
/* 子项角标紧跟标签（不右推）：短标签 + 右对齐计数会在行中间拉出一条空洞。
   规格对齐原型 .nav__badge（中性灰底 / 选中蓝底） */
.mshell__item-badge {
  margin-left: auto;
  padding: 0 2px;
  border-radius: var(--wf-radius-xs);
  background: transparent;
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.mshell__item--active .mshell__item-badge {
  background: transparent;
  color: var(--mk-blue-text);
  font-weight: 600;
}
.mshell__item-badge--alarm {
  padding: 1px 6px;
  background: var(--mk-red-bg-strong);
  color: var(--mk-red-strong);
  font-weight: 600;
  /* 2026-10-22 用户：不要闪烁特效；告警只靠红底/红字表达 */
}

/* 左侧底部：收起/展开导航一行（原型 .side__foot = 单个 nav__item）。
   规格对齐原型：上边框 1px、padding 8px 0 0、gap 2px，行本身是导航项样式
   （图标 17px + 文字，8px 10px 内边距、8px 圆角，高约 39px）。 */
.mshell__foot {
  position: relative; /* 承载导航下缘渐隐（::before，见下方「导航溢出提示」） */
  display: grid;
  gap: 2px;
  padding: var(--wf-space-3) 0 0;
  border-top: 1px solid var(--mk-side-line);
  flex-shrink: 0;
}
/* 导航溢出提示（2026-12-03 多分辨率走查 P1-5）：短视口下导航一屏放不完，滚动条几乎不可见，
   底部「收起导航」又长得像列表末尾。导航还能往下 / 往上滚时（Shell 以 data-nav-more-* 标在
   .mshell__side 上），在滚动区相邻边缘盖一层与侧栏同底的渐隐，遮住被裁的半行并提示后面还有内容。
   与 Users.vue .ul-tablewrap / mk 表格滚动区同一套渐隐语言；纯装饰，不拦点击。 */
.mshell__side[data-nav-more-down] .mshell__foot::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 100%;
  height: 36px;
  background: linear-gradient(to top, var(--mk-side-bg) 18%, transparent);
  pointer-events: none;
}
.mshell__side[data-nav-more-up] .mshell__brand::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 100%;
  height: 36px;
  background: linear-gradient(to bottom, var(--mk-side-bg) 18%, transparent);
  pointer-events: none;
}
.mshell__collapse {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  width: 100%;
  padding: var(--wf-space-2) var(--wf-space-3);
  border: 0;
  border-radius: var(--wf-radius-md);
  background: transparent;
  color: var(--mk-muted);
  font: inherit;
  font-size: var(--mk-fs-body);
  font-weight: 400;
  line-height: 1.38;
  text-align: left;
  cursor: pointer;
  transition: background var(--wf-duration-fast) var(--wf-ease-out), color var(--wf-duration-fast) var(--wf-ease-out);
}
.mshell__collapse:hover { background: var(--mk-side-hover); color: var(--mk-ink); }
.mshell__collapse:disabled { cursor: default; opacity: 0.5; }
.mshell__collapse:focus { outline: none; }
.mshell__collapse:focus-visible { outline: 2px solid var(--mk-blue, #2f6ae0); outline-offset: -2px; }
.mshell__collapse-icon { display: inline-flex; width: 20px; height: 20px; align-items: center; justify-content: center; flex-shrink: 0; color: color-mix(in srgb, var(--wf-color-primary) 55%, var(--mk-muted)); }
.mshell__collapse-icon svg { display: block; }
.mshell__collapse-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mshell__spin { animation: mshell-spin 0.8s linear infinite; }
@keyframes mshell-spin { to { transform: rotate(360deg); } }

/* 用户区（顶栏账户 chip）：头像 + 名字 → 退出菜单。
   原侧栏底部版本（带 border-top / 竖排折叠态）随底部改版删除，
   账户现在只出现在顶栏（原型 .userchip 同位置）。 */
.mshell__user-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--mk-blue-bg-strong);
  color: var(--mk-accent-deep, var(--mk-accent-deep));
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  flex-shrink: 0;
}
.mshell__user-name {
  flex: 1;
  min-width: 0;
  /* 管理员名可能是真实姓名/邮箱前缀：不限宽会把长名字撑成一条宽带，把顶栏其余钮挤出视口 */
  max-width: 160px;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 主区：高度锁定在壳层（shell 100dvh）内，content 行 1fr 承接剩余高度 */
.mshell__main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  min-height: 0;
}

/* ====== 顶栏（newui 原型壳）：56px 毛玻璃条——返回/面包屑/搜索/主题/账户 ====== */
.mshell__top {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  height: 56px;
  /* 左右 20px = 原型 .top（--sp-5），与页面容器的 20px 内边距对齐成同一条竖线 */
  padding: 0 20px;
  /* 顶栏材质：86% 半透明 + backdrop-filter: blur(8px) 的毛玻璃已退役
     （批次 D，2026-10-02）。改为不透明平面，靠 1px 发丝线与页面分层。

     为什么必须改而不是「保留毛玻璃作为例外」：SPEC v4 的 Posture rules 写死
     「材质一律平面、不使用亚克力/毛玻璃浮层」，而本条毛玻璃是 v3 文档里
     「顶栏 56px 毛玻璃」的遗留明文规则。文档已在本批次同步改写
     （ADMIN_VISUAL_LAYER_SPEC.md），代码与规范现在指向同一件事。

     视觉代价是真实的：顶栏不再透出下滚内容。补偿手段是发丝线保持原样——
     规范认为「1px 发丝线就是全部质感」，分层靠线不靠模糊。
     86% 的不透明度也一并去掉：半透明底在无模糊时会让下滚内容「透出来但糊」，
     比纯平面更脏。 */
  background: var(--mk-surface);
  border-bottom: 1px solid var(--mk-line, #e6ebf4);
  position: relative;
  z-index: 20;
}
/* 顶栏方形描边钮基类（2026-10-06 审核 #190）：顶栏返回钮与移动端菜单钮
   此前是两份逐字拷贝的 border/radius/background/color/hover——改一处必漏另一处。
   抽成基类，各自只保留 display 差异。 */
.mshell__square-btn {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  flex: none;
  border: 1px solid var(--mk-line, #e6ebf4);
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface, #fff);
  color: var(--mk-ink);
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease;
}
.mshell__square-btn:hover { border-color: color-mix(in srgb, var(--mk-blue, #2f6ae0) 40%, transparent); color: var(--mk-blue, #2f6ae0); }
.mshell__square-btn:active:not(:disabled) { transform: scale(0.98); }
.mshell__top-crumb { display: flex; align-items: baseline; gap: var(--wf-space-2); min-width: 0; overflow: hidden; }
.mshell__top-title {
  font-size: var(--mk-fs-emphasis, 15px);
  /* 2026-12-13 字体复核：面包屑当前页名原先 800，比同名的页面标题（600）还重；
     800 在雅黑上仍是 700，在平黑上直接掉回 semibold，跨平台只是「更粗/一样粗」的噪声。
     与卡标题/页标题统一到 600。 */
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--mk-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mshell__top-sub {
  font-size: var(--mk-fs-micro, 12px);
  color: var(--mk-faint);
  white-space: nowrap;
  /* 父链（用户账号 / 学习者名）也是 flex 项：不显式给 0 最小宽会拒绝收缩，
     把标题顶出顶栏或被搜索框压住。截断后完整链路在 .mshell__top-crumb 的 title 上。 */
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mshell__top-sep { color: var(--mk-faint); }
.mshell__top-grow { flex: 1 1 auto; }
.mshell__top-btn {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  flex: none;
  border: 0;
  border-radius: var(--wf-radius-md);
  background: transparent;
  color: var(--mk-muted);
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.mshell__top-btn:hover { background: var(--mk-hover-surface); color: var(--mk-ink); }
.mshell__top-btn:active:not(:disabled) { transform: scale(0.98); }
/* 禁用态视觉（2026-10-06 审核）：刷新钮在 liveLoading 时被 :disabled 禁用却无任何视觉，
   看起来仍可点（与 .mk-btn:disabled{opacity:.65} 同口径）。 */
.mshell__top-btn:disabled { opacity: 0.5; cursor: default; }
.mshell__top-btn:disabled:hover { background: transparent; color: var(--mk-muted); }
/* 带文字的顶栏按钮（术语表）：同一套观感，宽度交给内容（#109） */
.mshell__top-btn--text {
  display: inline-flex;
  gap: var(--wf-space-1);
  width: auto;
  padding: 0 10px;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  white-space: nowrap;
}

/* 页面搜索：场景跳转（label/组名过滤，Enter 去第一个命中） */
.mshell__search { position: relative; flex: 0 1 280px; min-width: 200px; }
.mshell__search-icon {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--mk-faint);
  pointer-events: none;
}
.mshell__search-input {
  width: 100%;
  height: 34px;
  padding: 0 34px 0 30px;
  border: 1px solid var(--mk-line, #e6ebf4);
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface, #fff);
  color: var(--mk-ink);
  font: inherit;
  font-size: var(--mk-fs-micro, 12px);
  outline: none;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.mshell__search-input::placeholder { color: var(--mk-faint); }
.mshell__search-input:focus {
  /* 输入族统一：蓝边 + ring 是唯一一圈，屏蔽全局 :focus-visible 的 2px outline */
  outline: none;
  border-color: color-mix(in srgb, var(--mk-blue, #2f6ae0) 45%, transparent);
  box-shadow: var(--mk-focus-ring);
}
.mshell__search-kbd {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  font-family: var(--mk-mono, monospace);
  font-size: var(--mk-fs-micro, 12px);
  color: var(--mk-faint);
  border: 1px solid var(--mk-line, #e6ebf4);
  border-radius: var(--wf-radius-xs);
  padding: 0 5px;
  background: var(--mk-surface-2, #eef2fa);
  pointer-events: none;
}
.mshell__search-pop {
  position: absolute;
  top: calc(100% + 6px);
  /* 弹层比输入框宽、向右不对齐（2026-12-12 走查）：280px 输入框宽度装不下
     「图标 + 页名 + 相关词胶囊 + 分组」四项，带「相关词」的行会折成两行
     （搜「会话」时「系统设置 / 系统与安全」各断成两行，行高 35→54）。
     按内容撑宽、贴右缘向左长，落点仍在顶栏空白区，不遮面包屑。 */
  left: auto;
  right: 0;
  min-width: 100%;
  width: max-content;
  max-width: min(420px, calc(100vw - 32px));
  padding: 6px;
  border: 1px solid var(--mk-line, #e6ebf4);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface, #fff);
  box-shadow: var(--wf-shadow-overlay);
  display: grid;
  gap: 2px;
  z-index: 60;
  transform-origin: top center;
  animation: mshell-pop-in var(--wf-duration-fast) var(--wf-ease-out);
}
.mshell__search-hit {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--wf-radius-md);
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro, 12px);
  font-weight: 600;
  color: var(--mk-ink);
  cursor: pointer;
  text-align: left;
  /* 页名 / 相关词 / 分组各占一行内一段，任何一段都不折行（弹层已按内容撑宽） */
  white-space: nowrap;
  transition: background var(--wf-duration-fast) var(--wf-ease-out);
}
.mshell__search-hit svg { color: var(--mk-muted); flex: none; }
.mshell__search-hit:hover { background: var(--mk-hover-surface); }
/* 键盘高亮项与 hover 同款（方向键导航时鼠标可能不在项上） */
.mshell__search-hit--active { background: var(--mk-hover-surface); }
/* 极端长页名（> 400px）在 max-width 内省略，分组仍贴右，不把行挤成两行 */
.mshell__search-hit-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.mshell__search-hit-group { margin-left: auto; color: var(--mk-faint); font-weight: 400; }
/* 命中高亮：只提亮字形，不铺底色——弹层本身就是浮层，再叠一层色块会把「这是一项可点的结果」读淡 */
.mshell__search-hit-mark { background: transparent; color: var(--mk-blue-text); font-weight: 800; }
.mshell__search-hit-why {
  padding: 1px 6px;
  border-radius: var(--wf-radius-pill);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  font-weight: 400;
  white-space: nowrap;
}
.mshell__search-empty { padding: 10px; font-size: var(--mk-fs-micro, 12px); color: var(--mk-faint); }
/* 无页面命中时的转搜出口（走查 O1）：三条实体列表页深链，关键词跟着走 */
.mshell__search-empty-title { margin: 0 0 8px; font-weight: 600; color: var(--mk-ink); }
.mshell__search-fallback {
  display: block; width: 100%; margin-top: 4px; padding: 6px 8px; text-align: left;
  border: 1px solid var(--mk-line); border-radius: var(--wf-radius-sm, 6px);
  background: var(--mk-surface); color: var(--mk-ink); font-size: var(--mk-fs-micro, 12px); cursor: pointer;
}
.mshell__search-fallback:hover { background: var(--mk-hover-surface); }

/* 账户菜单（userchip）：头像 + 名字 → 退出登录。
   顶栏账户区定位（原侧栏底部的 .mshell__user 规则随底部改版删除——
   原型侧栏底部只有「收起导航」一行，账户在顶栏） */
.mshell__user { position: relative; flex: none; }
.mshell__userchip {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  border: 0;
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro, 12px);
  font-weight: 700;
  color: var(--mk-ink);
  padding: 4px 8px 4px 4px;
  border-radius: var(--wf-radius-md);
  cursor: pointer;
  transition: background 0.14s ease;
}
.mshell__userchip:hover { background: var(--mk-hover-surface); }
.mshell__user-menu {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  min-width: 210px;
  padding: 6px;
  border: 1px solid var(--mk-line, #e6ebf4);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface, #fff);
  box-shadow: var(--wf-shadow-overlay);
  display: grid;
  gap: 2px;
  z-index: 60;
  transform-origin: top right;
  /* 进场动效直接用 animation（Vue Transition 的 name 派生类会被死类门禁误报） */
  animation: mshell-pop-in 0.14s var(--wf-ease-out, ease);
}
/* 身份抬头（2026-11-02 评审 R5）：名字 + 角色 + 邮箱。邮箱可能很长，
   单行省略并把全文留在 title 上，避免把菜单撑成一条宽带 */
.mshell__user-meta {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 2px 8px;
  padding: 6px 12px 8px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--mk-line);
}
.mshell__user-meta-name {
  font-size: var(--mk-fs-micro, 12px);
  font-weight: 700;
  color: var(--mk-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mshell__user-meta-role {
  grid-row: 1;
  grid-column: 2;
  padding: 1px 6px;
  border-radius: var(--wf-radius-pill);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro, 12px);
  font-weight: 600;
  white-space: nowrap;
}
.mshell__user-meta-line {
  grid-column: 1 / -1;
  font-size: var(--mk-fs-micro, 12px);
  color: var(--mk-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@keyframes mshell-pop-in {
  from { opacity: 0; transform: translateY(-6px) scale(0.97); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .mshell__user-menu,
  .mshell__search-pop { animation: none; }
}
.mshell__user-item {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  width: 100%;
  padding: 9px 12px;
  border: 0;
  border-radius: var(--wf-radius-md);
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro, 12px);
  font-weight: 600;
  color: var(--mk-ink);
  cursor: pointer;
  text-align: left;
  transition: background var(--wf-duration-fast) var(--wf-ease-out);
}
.mshell__user-item svg { color: var(--mk-muted); flex: none; }
.mshell__user-item:hover { background: var(--mk-hover-surface); }

/* 内容区：应用式布局的唯一滚动容器（顶栏/侧栏固定，内容区内滚；
   列表页用 .mk-page--fill 让表格区内滚、分页器吸底。
   flex 列：页面块独占顶栏之下的剩余高度并内滚）
   注：原多标签栏（.mk-tabbar）已删除，每个页面因此多回 36px 可用高度 */
.mshell__content {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.mshell__content > * {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
/* 大屏内容居中限宽见 main.css 吸收的 admin 壳层杂项块（原 admin-theme.css）：
   本文件是 scoped，`:root { --mshell-container }` 会编译成 `:root[data-v-x]`
   而永不命中 <html>（2026-11-07 实测：写完上限仍读到 none）。 */

/* 1440px 中间档：侧栏适度放大（幅度约为 2000 档一半）。
   260 → 216（2026-11-07 收窄，实测该档 trailingGap 97px）：收的是纯空白，标签不缩。 */
@media (min-width: 1440px) {
  .mshell__item { font-size: var(--mk-fs-body); padding-left: var(--wf-space-3); padding-right: var(--wf-space-3); }
  .mshell__caption { font-size: var(--mk-fs-micro); }
  .mshell__item-badge { font-size: var(--mk-fs-micro); }
  .mshell__logo-full { height: 36px; }
}

@media (min-width: 1920px) {
  .mshell__item { font-size: var(--mk-fs-body); padding-left: var(--wf-space-3); padding-right: var(--wf-space-3); }
  .mshell__caption { font-size: var(--mk-fs-micro); }
  .mshell__item-badge { font-size: var(--mk-fs-micro); }
  .mshell__logo-full { height: 38px; }
}
@media (min-width: 2560px) {
  .mshell { --mshell-collapsed-w: 80px; }
  .mshell__side { padding: 16px 16px 12px; gap: var(--wf-space-3); }
  .mshell__logo-full { height: 42px; }
  .mshell__caption { font-size: var(--mk-fs-micro); }
  .mshell__item { font-size: var(--mk-fs-body); padding: var(--mshell-item-py, 8px) var(--wf-space-4); gap: var(--wf-space-3); }
  .mshell__item-badge { font-size: var(--mk-fs-micro); padding: 2px 8px; }
  .mshell__foot { font-size: var(--mk-fs-micro); }
  .mshell__user-avatar { width: 28px; height: 28px; }
}

/* 4K@100%（3400+）：侧栏与顶栏随全局 4K 字级一起抬一档。
   退除 CSS zoom 后，.ac 内只剩 token 放大；导航/顶栏仍是 2560 档的
   56px 高与 200~256px 轨宽，在 3840 宽画布上显得过细。 */
@media (min-width: 3400px) {
  .mshell { --mshell-side-w: clamp(260px, 8vw, 300px); --mshell-collapsed-w: 96px; }
  .mshell__side { padding: 20px 16px 16px; gap: var(--wf-space-4); }
  .mshell__logo-full { height: 48px; }
  .mshell__item { padding: var(--mshell-item-py, 8px) var(--wf-space-4); gap: var(--wf-space-3); }
  .mshell__item-badge { padding: 3px 10px; }
  .mshell__user-avatar { width: 34px; height: 34px; }
  .mshell__top { height: 68px; padding: 0 26px; }
  .mshell__top-title { font-size: var(--mk-fs-emphasis); }
  .mshell__top-btn { width: 38px; height: 38px; }
  .mshell__search { flex: 0 1 440px; max-width: 440px; }
}

/* ≥3000 时内容收在 2800px 并居中（mk-primitives.css）。顶栏若继续通栏，
   面包屑停在 x≈326、H1 从 x≈693 起（4K@100% 实测错位 367px），页头被读成两截。
   这里把顶栏左右内衬算成与页内容同一列：main 宽 3540 → 内衬 392，
   面包屑与 H1 都落在 x≈692；折叠/展开侧栏都成立。 */
@media (min-width: 3000px) {
  .mshell__top {
    padding-inline: max(22px, calc((100% - 2800px) / 2 + 22px));
  }
}

/* 侧栏折叠（D5）：用户切换 data-collapsed 驱动 icon-only 模式；
   与 <860px 媒体查询兜底共用同一套隐藏规则 */
.mshell[data-collapsed='true'] { grid-template-columns: var(--mshell-collapsed-w) minmax(0, 1fr); --mk-batchbar-inset: var(--mshell-collapsed-w); }
.mshell[data-collapsed='true'] .mshell__item-label,
.mshell[data-collapsed='true'] .mshell__item-badge,
.mshell[data-collapsed='true'] .mshell__item-dot,
.mshell[data-collapsed='true'] .mshell__caption { display: none; }
/* 折叠轨里「收起导航」只剩图标（文字会撑破 64px 轨道） */
.mshell[data-collapsed='true'] .mshell__foot { padding: 8px 0 0; }
.mshell[data-collapsed='true'] .mshell__collapse { justify-content: center; padding: 9px 0; }
.mshell[data-collapsed='true'] .mshell__collapse-label { display: none; }
.mshell[data-collapsed='true'] .mshell__collapse-icon svg { width: 20px; height: 20px; }
/* 折叠轨的画布只有 72px：图标 17→20、行高 28→38，可点区不再比鼠标指针还窄。
   展开态图标仍是 17，折叠态的放大只在这里生效，不影响列表密度。 */
/* width:100% 是必要的：button 作为 grid 子项时 auto 宽按内容收缩，实测只拿到图标那 20px，
   折叠轨里整条 48px 只有中间一小块可点。撑满后选中胶囊也才是一整条。 */
.mshell[data-collapsed='true'] .mshell__item { width: 100%; justify-content: center; padding: 9px 0; }
.mshell[data-collapsed='true'] .mshell__group-body .mshell__item { padding-left: 0; }
.mshell[data-collapsed='true'] .mshell__item-glyph,
.mshell[data-collapsed='true'] .mshell__item-glyph svg { display: inline-flex; width: 20px; height: 20px; }
.mshell[data-collapsed='true'] .mshell__logo-full { display: none; }
.mshell[data-collapsed='true'] .mshell__logo-mark { display: block; }
.mshell[data-collapsed='true'] .mshell__brand-lockup { display: none; }
.mshell[data-collapsed='true'] .mshell__brand { justify-content: center; padding: 2px 0 0; min-height: 44px; }
/* 不要在这里写 justify-content:center：置顶区是 grid，center 会把自动列收到图标的 24px，
   按钮跟着只剩 24 宽（组内区没有这条，所以一直是整条可点）。居中交给按钮自己的
   justify-content，列宽保持撑满。 */
.mshell[data-collapsed='true'] .mshell__pinned { padding-bottom: 8px; border-bottom: 0; }
.mshell[data-collapsed='true'] .mshell__group { margin-top: 10px; }
/* 折叠态组间分隔线:单字按钮平铺无分组上下文,用细线+留白恢复结构 */
.mshell[data-collapsed='true'] .mshell__group + .mshell__group {
  margin-top: 14px;
  padding-top: 10px;
  border-top: 1px solid var(--mk-line, #2f3239);
}
/* 大屏折叠轨随字级再抬一档：2560 图标 22 / 行高 42，4K 图标 24 / 行高 48。
   放在折叠规则之后，避免被上面的 4px/9px 内边距覆盖。 */
@media (min-width: 2560px) {
  .mshell[data-collapsed='true'] .mshell__item { padding: 10px 0; }
  .mshell[data-collapsed='true'] .mshell__item-glyph,
  .mshell[data-collapsed='true'] .mshell__item-glyph svg { width: 22px; height: 22px; }
  .mshell[data-collapsed='true'] .mshell__collapse { padding: 9px 0; }
  .mshell[data-collapsed='true'] .mshell__collapse-icon,
  .mshell[data-collapsed='true'] .mshell__collapse-icon svg { width: 22px; height: 22px; }
}
@media (min-width: 3400px) {
  .mshell[data-collapsed='true'] .mshell__item { padding: 12px 0; }
  .mshell[data-collapsed='true'] .mshell__item-glyph,
  .mshell[data-collapsed='true'] .mshell__item-glyph svg { width: 24px; height: 24px; }
  .mshell[data-collapsed='true'] .mshell__collapse { padding: 10px 0; }
  .mshell[data-collapsed='true'] .mshell__collapse-icon,
  .mshell[data-collapsed='true'] .mshell__collapse-icon svg { width: 24px; height: 24px; }
  .mshell[data-collapsed='true'] .mshell__logo-mark { width: 40px; height: 40px; }
}

@media (max-width: 860px) {
  .mshell { grid-template-columns: var(--mshell-collapsed-w) minmax(0, 1fr); --mk-batchbar-inset: var(--mshell-collapsed-w); }
  .mshell__item-label,
  .mshell__item-badge,
  .mshell__item-dot,
  .mshell__caption { display: none; }
  .mshell__foot { padding: 8px 0 0; }
  .mshell__collapse { justify-content: center; padding: 8px 0; }
  .mshell__collapse-label { display: none; }
  /* 窄屏图标栏：显示单字图标，悬停提示全名 */
  .mshell__item { justify-content: center; padding: 4px 0; }
  .mshell__pinned .mshell__item { padding-top: 4px; padding-bottom: 4px; }
  .mshell__group-body .mshell__item { padding-left: 0; }
  .mshell__item-glyph { display: inline-flex; }

  /* 折叠：长方形 logo 换正方形图标 */
  .mshell__logo-full { display: none; }
  .mshell__logo-mark { display: block; }
  .mshell__brand { justify-content: center; padding: 2px 0 0; }
}

/* 短视口纵向节奏（2026-12-16 呼吸感改版，替换原「1100 / 900 / 740」三档压缩）：
   水平宽度/字号仍按上面的宽屏断点走；这里只按视口高度改展开态节奏变量与折叠轨行高。
   900 以上尽量把空间还给行高/组标签/组间距；只有 768 / 720 及以下回到紧凑档，
   仍放不下的交给滚动 + 边缘渐隐（[data-nav-more-down/up]）。
   数字来自 1440/1920 × 720/768/900/1000/1080 实测，改档请复测。 */
@media (max-height: 1060px) {
  .mshell { --mshell-item-py: 7px; --mshell-cap-pt: 4px; --mshell-cap-pb: 2px; --mshell-group-mt: 8px; --mshell-nav-gap: 4px; --mshell-pinned-pb: 8px; }
  .mshell[data-collapsed='true'] .mshell__item { padding-top: 8px; padding-bottom: 8px; }
}
@media (max-height: 980px) {
  .mshell { --mshell-item-py: 6px; --mshell-cap-pt: 2px; --mshell-cap-pb: 0px; --mshell-group-mt: 8px; --mshell-nav-gap: 0px; --mshell-pinned-pb: 8px; }
  .mshell__nav { padding-bottom: var(--wf-space-1); }
  .mshell[data-collapsed='true'] .mshell__item { padding-top: 7px; padding-bottom: 7px; }
}
@media (max-height: 880px) {
  .mshell { gap: var(--wf-space-2); --mshell-item-py: 4px; --mshell-cap-pt: 2px; --mshell-cap-pb: 0px; --mshell-group-mt: 4px; --mshell-nav-gap: 0px; --mshell-pinned-pb: 4px; }
  .mshell__brand { min-height: 44px; }
  .mshell__foot { padding-top: var(--wf-space-2); }
  .mshell[data-collapsed='true'] .mshell__item { padding-top: 5px; padding-bottom: 5px; }
  .mshell[data-collapsed='true'] .mshell__group { margin-top: 4px; }
  .mshell[data-collapsed='true'] .mshell__group + .mshell__group { margin-top: 6px; padding-top: 4px; }
}
@media (max-height: 800px) {
  /* 1366×768 这一档差 ~12px，行 28→26 刚好一屏放下；≤740 再收一档 */
  .mshell { --mshell-item-py: 3px; }
}
@media (max-height: 740px) {
  .mshell { --mshell-item-py: 2px; --mshell-cap-pt: 2px; --mshell-cap-pb: 0px; --mshell-group-mt: 4px; --mshell-nav-gap: 0px; --mshell-pinned-pb: 4px; }
  .mshell__brand { min-height: 38px; }
  .mshell[data-collapsed='true'] .mshell__item { padding-top: 3px; padding-bottom: 3px; }
  .mshell[data-collapsed='true'] .mshell__group { margin-top: 2px; }
}

/* ================= 暗色模式（D1）：壳层硬编码色覆写 ================= */
html[data-theme='dark'] {
  .mshell { background: var(--mk-bg); color: var(--mk-ink); }
  /* 侧栏夹在 bg 与 surface 之间（bg < side < card < 表头条带）。原 #19191a 距 bg 仅 5 级，
     卡片抬到 #202124 后侧栏反而比内容更"浅"，主次颠倒。 */
  .mshell__side { background: linear-gradient(180deg, color-mix(in srgb, var(--wf-color-primary) 9%, var(--mk-side-bg)) 0%, var(--mk-side-bg) 46%); border-right-color: var(--mk-side-line); }
  .mshell__pinned { border-bottom-color: var(--mk-line); }
  /* 分组标签（次级文字）：走查实测 #808389 在侧栏底 --mk-side-bg(#1b1c1f) 上对比度 4.43:1，
     未达 WCAG 4.5:1。同色相等量提亮为 #898d94（WCAG 公式复算 5.11:1），达标且不明显破坏次级层级。 */
  .mshell__caption { color: #898d94; }
  .mshell__item-badge--alarm { background: color-mix(in srgb, var(--mk-red-fill) 18%, transparent); color: var(--wf-color-danger); }
  .mshell__item:hover { background: var(--mk-side-hover); color: var(--mk-ink); }
  /* 选中态与亮色同构：整行浅蓝胶囊 + 主色字（左条/图标芯片已随扁平导航撤除） */
  .mshell__item--active { background: color-mix(in srgb, var(--wf-color-primary) 10%, transparent); color: var(--mk-accent-deep); }
  .mshell__item-badge { background: var(--mk-side-inset); color: var(--mk-faint); }
  .mshell__item--active .mshell__item-badge { background: color-mix(in srgb, var(--wf-color-primary) 22%, transparent); color: var(--mk-accent-deep); }
  .mshell__foot { border-top-color: var(--mk-side-hover); }
  .mshell__collapse { color: var(--mk-muted); }
  .mshell__collapse:hover { background: var(--mk-side-hover); color: var(--mk-accent-deep); }
  .mshell__user-avatar { background: var(--mk-side-inset); color: var(--mk-accent-deep); }
  .mshell__user-name { color: var(--mk-ink); }
}

/* ===== 移动端抽屉（原型 ≤768 判例：menu-btn + 滑入侧栏 + navscrim）=====
   ≤1024 的强制图标轨与手动折叠在抽屉态下全部失效：抽屉永远呈现完整标签导航。
   放在折叠规则之后，靠源序覆盖同特异性选择器。 */
.mshell__menu-btn { display: none; }
@media (max-width: 768px) {
  .mshell { grid-template-columns: minmax(0, 1fr); --mk-batchbar-inset: 0px; }
  /* 原型 ≤1100 即隐藏顶栏搜索（.search{display:none}）：390 视口下搜索框挤压面包屑 */
  .mshell__search { display: none; }
  /* 尺寸/描边/悬停复用 .mshell__square-btn 基类，此处只切 display（移动端才出现） */
  .mshell__menu-btn { display: inline-grid; }
  .mshell__side {
    position: fixed;
    top: 0;
    bottom: 0;
    left: 0;
    width: min(280px, 82vw);
    transform: translateX(-100%);
    transition: transform var(--wf-duration-normal) var(--wf-ease-out);
    z-index: 210;
  }
  .mshell[data-navopen='true'] .mshell__side { transform: none; box-shadow: var(--wf-shadow-overlay); }
  /* 抽屉态下折叠（强制/手动）不生效：恢复完整标签导航 */
  .mshell[data-collapsed='true'] { grid-template-columns: minmax(0, 1fr); }
  .mshell[data-collapsed='true'] .mshell__item-label,
  .mshell[data-collapsed='true'] .mshell__item-badge,
  .mshell[data-collapsed='true'] .mshell__item-dot { display: block; }
  .mshell[data-collapsed='true'] .mshell__caption { display: flex; }
  .mshell[data-collapsed='true'] .mshell__item { justify-content: flex-start; padding: var(--mshell-item-py, 8px) var(--wf-space-3); }
  .mshell[data-collapsed='true'] .mshell__group-body .mshell__item { padding-left: var(--wf-space-3); }
  .mshell[data-collapsed='true'] .mshell__brand-lockup { display: flex; }
  .mshell[data-collapsed='true'] .mshell__logo-full { display: block; }
  .mshell[data-collapsed='true'] .mshell__logo-mark { display: none; }
  .mshell[data-collapsed='true'] .mshell__collapse-label { display: inline; }
  .mshell[data-collapsed='true'] .mshell__collapse { justify-content: flex-start; padding: var(--wf-space-2) var(--wf-space-3); }
  .mshell[data-collapsed='true'] .mshell__foot { padding: 8px 0 0; }
  .mshell__navscrim {
    position: fixed;
    inset: 0;
    border: 0;
    padding: 0;
    background: var(--wf-overlay);
    z-index: 200;
    cursor: pointer;
    animation: mk-fade-in var(--wf-duration-fast) var(--wf-ease-out);
  }
}

/* 窄屏（≤560）顶栏换行（2026-11-04 走查）：390×844 下单行装不下「分组名 / 页名」+
   菜单钮 + 4 个工具钮 + 账户，面包屑被压到 28px——分组名溢出盒子压住刷新钮、页名塌成
   0 宽。工具钮是 flex:none 的固定 34px，压不动，故改为两行：首行菜单钮与工具钮/账户，
   面包屑以 flex-basis:100% 独占次行；组名/页名各自省略号截断，数据不删。
   横向间距收到 4px（6 个 34px 方钮 + 菜单钮 + 账户，320 宽也放得进首行），
   两行内容 34 + 24 + 行距 6 + 上下各 4 = 顶栏高 72px（Feedback.vue 的抽屉让位量按此同步）。 */
@media (max-width: 560px) {
  .mshell__top { flex-wrap: wrap; height: auto; min-height: 56px; padding: 4px 20px; gap: var(--wf-space-1) 4px; }
  .mshell__top-crumb { order: 10; flex: 1 1 100%; }
}

</style>
