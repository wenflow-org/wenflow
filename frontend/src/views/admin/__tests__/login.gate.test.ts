/**
 * 管理员登录页门控（SH-01 / SH-02）回归：
 * - SH-01 全新未登录访客直达受保护页被带过期 flash 到登录页：显示中性「请先登录管理员账号」，
 *   不再红条 + 错误 toast，也不再重复请求 /me；确有会话失效（曾登录过）时仍显示「已过期」。
 * - SH-02 Cookie 有效但本地无标记（新标签页）访问 /admin/login：向后端确认后补标记并回总览。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import Login from '../Login.vue'

const state = vi.hoisted(() => ({ flash: '' }))
const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  getMe: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => false),
  toastError: vi.fn(),
  toastSuccess: vi.fn()
}))

vi.mock('@/api/adminApi', () => ({
  adminAuthApi: { login: mocks.login, getMe: mocks.getMe },
  markAdminSession: mocks.markAdminSession,
  hasAdminSession: mocks.hasAdminSession
}))
vi.mock('@/utils/toast', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError, warning: vi.fn(), info: vi.fn() }
}))
vi.mock('@/utils/authFlash', () => ({
  consumeAuthFlashMessage: () => { const v = state.flash; state.flash = ''; return v }
}))
vi.mock('@/composables/useIsDark', () => ({ useIsDark: () => false }))

const EXPIRED = '管理员登录状态已过期，请重新登录。'
const PRESENCE_KEY = 'wenflow_admin_presence'

async function mountLogin(path = '/admin/login') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/login', component: Login },
      { path: '/admin/overview', component: { template: '<div>overview</div>' } },
      { path: '/', component: { template: '<div />' } }
    ]
  })
  await router.push(path)
  await router.isReady()
  const w = mount(Login, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router }
}

function reject401() {
  return Promise.reject({ message: '会话已失效，请重新登录', status: 401 })
}

describe('登录页门控 SH-01/SH-02', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    state.flash = ''
    mocks.login.mockReset()
    mocks.getMe.mockReset()
    mocks.markAdminSession.mockReset()
    mocks.hasAdminSession.mockReset().mockReturnValue(false)
    mocks.toastError.mockReset()
    mocks.toastSuccess.mockReset()
  })

  it('SH-01 全新访客（无曾登录标记）被带过期 flash 到登录页：中性提示、非红条、无错误 toast、不重复探 /me', async () => {
    state.flash = EXPIRED
    mocks.getMe.mockImplementation(reject401)
    const { w } = await mountLogin()
    const bar = w.find('.errorbar')
    expect(bar.exists()).toBe(true)
    expect(bar.text()).toBe('请先登录管理员账号')
    expect(bar.classes()).toContain('errorbar--info')
    expect(bar.attributes('role')).toBe('status')
    expect(mocks.toastError).not.toHaveBeenCalled()
    // 守卫已为全新访客探过 /me；这里不再重复打一条注定 401 的请求
    expect(mocks.getMe).not.toHaveBeenCalled()
    w.unmount()
  })

  it('SH-01 确有会话失效（曾登录过）仍显示「已过期」+ 错误 toast', async () => {
    localStorage.setItem(PRESENCE_KEY, '1')
    state.flash = EXPIRED
    mocks.getMe.mockImplementation(reject401)
    const { w } = await mountLogin()
    const bar = w.find('.errorbar')
    expect(bar.text()).toBe(EXPIRED)
    expect(bar.classes()).not.toContain('errorbar--info')
    expect(bar.attributes('role')).toBe('alert')
    expect(mocks.getMe).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).toHaveBeenCalledWith(EXPIRED)
    w.unmount()
  })

  it('SH-02 Cookie 有效但本地无标记访问登录页：确认会话后补标记并回总览', async () => {
    mocks.getMe.mockResolvedValue({ status: 200 })
    const { w, router } = await mountLogin()
    await flushPromises()
    expect(mocks.getMe).toHaveBeenCalledTimes(1)
    expect(mocks.markAdminSession).toHaveBeenCalledWith(true)
    expect(router.currentRoute.value.path).toBe('/admin/overview')
    expect(localStorage.getItem(PRESENCE_KEY)).toBe('1')
    w.unmount()
  })

  it('SH-02 未登录访问登录页：探 /me 失败后留在登录页，不显示任何报错', async () => {
    mocks.getMe.mockImplementation(reject401)
    const { w, router } = await mountLogin()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/admin/login')
    expect(w.find('.errorbar').exists()).toBe(false)
    expect(mocks.markAdminSession).not.toHaveBeenCalled()
    w.unmount()
  })

  it('登录成功写入「曾登录」标记（供后续过期提示判定）', async () => {
    mocks.login.mockResolvedValue({ data: { success: true, data: { user: { id: 1, name: 'admin', email: '', role: 'admin' } } } })
    const { w, router } = await mountLogin()
    await w.find('input[autocomplete="username"]').setValue('admin')
    await w.find('input[autocomplete="current-password"]').setValue('secret')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(localStorage.getItem(PRESENCE_KEY)).toBe('1')
    expect(mocks.markAdminSession).toHaveBeenCalledWith(false)
    expect(router.currentRoute.value.path).toBe('/admin/overview')
    w.unmount()
  })
})
