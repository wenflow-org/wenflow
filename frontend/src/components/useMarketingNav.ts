import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useIsDark } from '@/composables/useIsDark'
import { usePublicCta } from '@/composables/usePublicCta'
import { applyDocumentTheme, writeTheme } from '@/utils/theme'

/** MarketingNav 的交互/主题/路由状态（从 SFC 拆出，模板绑定保持同名）。 */
export function useMarketingNav(props: { loggedIn: boolean }) {
  const isDark = useIsDark()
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

  /* CTA 跟随登录态 + 注册开关（PUB-06）：注册关闭时未登录主 CTA 改送 /login 并隐藏重复的「登录」 */
  const { primaryPath, secondaryPath, primaryLabel, secondaryLabel, showSecondary } = usePublicCta(() => props.loggedIn)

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

  /* PUB-13：公开页是首次加载（afterEach 不抢焦），从 BODY 按 Tab 会先经过全局 .skip-link，
     再 Tab 到页头品牌 Logo；若照常走，还要依次穿过主题切换/登录/注册/汉堡才到正文。
     Logo 上按 Tab（非 Shift）时把焦点直接交给主内容第一个可聚焦元素；Shift+Tab 维持回退。 */
  function onLogoKeydown(e: KeyboardEvent) {
    if (e.key !== 'Tab' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return
    const main = document.querySelector<HTMLElement>('.hn main, .vn main, main')
    const first = main?.querySelector<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
    if (!first) return
    e.preventDefault()
    first.focus()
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

  return {
    isDark,
    route,
    menuOpen,
    scrolled,
    toggleTheme,
    primaryPath,
    secondaryPath,
    primaryLabel,
    secondaryLabel,
    showSecondary,
    closeMenu,
    onNavHome,
    onLogoKeydown,
  }
}
