/**
 * 管理员登录页的「失效提示 / Cookie 自举」门控（2027-01-01 修复 SH-01 / SH-02 抽出）。
 *
 * 背景：登录页此前只消费 sessionStorage 里的失效 flash，并且在 onMounted 无条件把
 * 「管理员登录状态已过期，请重新登录。」显示成红色横幅 + 错误 toast：
 * - SH-01：全新未登录访客直达受保护管理页时，路由守卫自举 GET /admin-auth/me 401，
 *   拦截器按「受保护路径」写入过期 flash 并整页 replace 到登录页——访客从未登录，
 *   却被提示「登录状态已过期」。
 * - SH-02：已登录（Cookie 有效）但本地没有会话标记（新标签页 / 未勾「记住本机」时
 *   标记只在 sessionStorage）访问 /admin/login，守卫的「已登录回弹」分支只看本地标记，
 *   登录页停在表单上，不会回总览。
 *
 * 这里维护一个只用于文案判定的「曾在本浏览器成功登录过管理员」标记（localStorage）：
 * - 登录成功（Login.vue）时写入；
 * - 主动退出登录（Shell.vue）或登录页确认 Cookie 无效时清除；
 * - 收到过期 flash 且标记存在 → 才用「已过期」；没有标记 → 首次访问，用中性提示。
 * 注意：这是登录页文案层的判定，不参与鉴权；真正判据仍是 HttpOnly Cookie + /me。
 */
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { adminAuthApi, hasAdminSession, markAdminSession } from '@/api/adminApi'
import { consumeAuthFlashMessage } from '@/utils/authFlash'
import { localStorageSafe } from '@/utils/storage'
import { toast } from '@/utils/toast'

const ADMIN_PRESENCE_KEY = 'wenflow_admin_presence'
const EXPIRED_FLASH = '管理员登录状态已过期，请重新登录。'
const FIRST_VISIT_NOTICE = '请先登录管理员账号'

export function hasAdminPresence(): boolean {
  return localStorageSafe.getItem(ADMIN_PRESENCE_KEY) === '1'
}

export function rememberAdminPresence(): void {
  localStorageSafe.setItem(ADMIN_PRESENCE_KEY, '1')
}

export function forgetAdminPresence(): void {
  localStorageSafe.removeItem(ADMIN_PRESENCE_KEY)
}

export function useAdminLoginGate() {
  const router = useRouter()
  const loginError = ref('')
  const loginErrorKind = ref<'error' | 'info'>('error')

  function clearLoginError() {
    loginError.value = ''
    loginErrorKind.value = 'error'
  }
  function setNotice(message: string, kind: 'error' | 'info', toastIt: boolean) {
    loginError.value = message
    loginErrorKind.value = kind
    if (toastIt) toast.error(message)
  }

  /** Cookie 仍有效 → 补回本地标记并回总览；无效/网络失败返回 false（留在登录页） */
  async function bounceIfValidSession(): Promise<boolean> {
    try {
      await adminAuthApi.getMe()
    } catch {
      return false
    }
    markAdminSession(true)
    rememberAdminPresence()
    await router.replace('/admin/overview')
    return true
  }

  onMounted(async () => {
    const flash = consumeAuthFlashMessage()
    if (flash) {
      /* 只有「曾登录过」或本地仍有标记时，才值得为陈旧 flash 再确认一次 Cookie；
         全新访客的守卫已经探过 /me（401 才带 flash 来登录页），不再重复打一条注定 401 的请求。 */
      if ((hasAdminPresence() || hasAdminSession()) && await bounceIfValidSession()) return
      if (flash === EXPIRED_FLASH && !hasAdminPresence()) {
        setNotice(FIRST_VISIT_NOTICE, 'info', false)
      } else {
        setNotice(flash, 'error', true)
      }
      return
    }
    /* 无 flash：可能是已登录但新标签页没有本地标记（SH-02）——向 /me 确认一次 */
    if (hasAdminSession()) return
    if (await bounceIfValidSession()) return
    /* 会话无效/过期：清掉「曾登录」标记；之后未登录直达深链用中性提示 */
    forgetAdminPresence()
  })

  return { loginError, loginErrorKind, clearLoginError, markAdminPresence: rememberAdminPresence }
}
