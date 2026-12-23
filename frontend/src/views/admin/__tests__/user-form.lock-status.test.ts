/**
 * 回归：编辑用户弹窗先读登录锁定状态；未锁时不无条件显示「解除登录锁定」，
 * 读取失败也不能伪装成未锁定，解锁成功后刷新状态。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const h = vi.hoisted(() => ({
  getLoginLockoutStatus: vi.fn(),
  unlockLogin: vi.fn(async () => ({ data: { success: true } })),
}))
vi.mock('@/api/adminApi', () => ({
  adminUsersApi: { getLoginLockoutStatus: h.getLoginLockoutStatus, unlockLogin: h.unlockLogin, updateUser: vi.fn() },
}))
vi.mock('../store', async () => ({ isLive: (await import('vue')).ref(true) }))
vi.mock('../live', () => ({ liveCreateUser: vi.fn(), errMsg: (e: unknown) => String((e as Error)?.message || e) }))
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import UserFormDialog from '../UserFormDialog.vue'

const USER = { id: 'u1', name: '张三', email: 'a@b.c', admin: false }
const UNLOCKED = { locked: false, accountLocked: false, nameIpLocked: false, remainingSeconds: 0, scopes: [] }
const LOCKED = { locked: true, accountLocked: true, nameIpLocked: false, remainingSeconds: 300, scopes: ['user'] }

function mountDialog() {
  return mount(UserFormDialog, { props: { open: true, user: USER }, global: { stubs: { teleport: true } } })
}
const buttonByText = (w: ReturnType<typeof mount>, text: string) => w.findAll('button').find((b) => b.text().includes(text))

beforeEach(() => {
  h.getLoginLockoutStatus.mockReset()
  h.unlockLogin.mockClear()
})

describe('UserFormDialog · 登录状态', () => {
  it('未锁定：显示未锁定，不摆「解除登录锁定」按钮', async () => {
    h.getLoginLockoutStatus.mockResolvedValue({ data: { data: UNLOCKED } })
    const w = mountDialog()
    await flushPromises()
    expect(h.getLoginLockoutStatus).toHaveBeenCalledWith('u1')
    expect(w.text()).toContain('未锁定')
    expect(buttonByText(w, '解除登录锁定')).toBeUndefined()
    w.unmount()
  })

  it('已锁定：显示剩余时间与解除按钮，点击后刷新回未锁定', async () => {
    h.getLoginLockoutStatus.mockResolvedValueOnce({ data: { data: LOCKED } }).mockResolvedValue({ data: { data: UNLOCKED } })
    const w = mountDialog()
    await flushPromises()
    expect(w.text()).toContain('已锁定')
    expect(w.text()).toContain('5 分钟')
    const unlock = buttonByText(w, '解除登录锁定')!
    await unlock.trigger('click')
    await flushPromises()
    expect(h.unlockLogin).toHaveBeenCalledWith('u1')
    expect(h.getLoginLockoutStatus).toHaveBeenCalledTimes(2)
    expect(w.text()).toContain('未锁定')
    expect(buttonByText(w, '解除登录锁定')).toBeUndefined()
    w.unmount()
  })

  it('状态读取失败：明确说读取失败，不说未锁定，并可重新查询', async () => {
    h.getLoginLockoutStatus.mockRejectedValueOnce(new Error('503 服务不可用')).mockResolvedValue({ data: { data: UNLOCKED } })
    const w = mountDialog()
    await flushPromises()
    expect(w.text()).toContain('登录状态读取失败')
    expect(w.find('.ufd-lock__state').text()).toBe('登录状态读取失败')
    expect(w.text()).toContain('不会把未知当作未锁定')
    expect(buttonByText(w, '解除登录锁定')).toBeUndefined()
    await buttonByText(w, '重新查询')!.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('未锁定')
    w.unmount()
  })
})
