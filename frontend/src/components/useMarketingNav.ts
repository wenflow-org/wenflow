import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useIsDark } from '@/composables/useIsDark'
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
    closeMenu,
    onNavHome,
  }
}
