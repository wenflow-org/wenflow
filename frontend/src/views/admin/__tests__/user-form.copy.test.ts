/**
 * H-08 回归：用户表单把 name 如实称为登录用户名；改名不踢下线（当前后端只在改密时吊销），
 * 重置密码与角色变更的会话/权限后果在保存前说清。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'

const h = vi.hoisted(() => ({
  getLoginLockoutStatus: vi.fn(),
  unlockLogin: vi.fn(async () => ({ data: { success: true } })),
  updateUser: vi.fn(async () => ({ data: { success: true } })),
  toastSuccess: vi.fn(),
}))
vi.mock('@/api/adminApi', () => ({
  adminUsersApi: {
    getLoginLockoutStatus: h.getLoginLockoutStatus,
    unlockLogin: h.unlockLogin,
    updateUser: h.updateUser,
  },
}))
vi.mock('../store', async () => ({ isLive: (await import('vue')).ref(true) }))
vi.mock('../live', () => ({ liveCreateUser: vi.fn(), errMsg: (e: unknown) => String((e as Error)?.message || e) }))
vi.mock('@/utils/toast', () => ({ toast: { success: h.toastSuccess, error: vi.fn() } }))
vi.mock('../useConfirm', () => ({ askConfirm: vi.fn(async () => true) }))

import UserFormDialog from '../UserFormDialog.vue'
import MkSelect from '@/components/mk/MkSelect.vue'

const USER = { id: 'u1', name: '张三', email: 'a@b.c', admin: false }
const UNLOCKED = { locked: false, accountLocked: false, nameIpLocked: false, remainingSeconds: 0, scopes: [] }

function mountDialog(user: typeof USER = USER) {
  return mount(UserFormDialog, { props: { open: true, user }, global: { stubs: { teleport: true } } })
}

beforeEach(() => {
  h.getLoginLockoutStatus.mockReset()
  h.getLoginLockoutStatus.mockResolvedValue({ data: { data: UNLOCKED } })
  h.updateUser.mockClear()
  h.toastSuccess.mockClear()
})

describe('UserFormDialog · 用户名与会话后果', () => {
  it('字段称「用户名」；改名提示与当前后端一致，不再声称会踢下线', async () => {
    const w = mountDialog()
    await flushPromises()
    expect(w.text()).toContain('用户名')
    expect(w.text()).not.toContain('昵称')
    const nameInput = w.findAll('label').find((l) => l.text().includes('用户名'))!.find('input')
    await nameInput.setValue('李四')
    await nextTick()
    expect(w.text()).toContain('同时用于登录和找回密码')
    expect(w.text()).toContain('改名后旧用户名不能再登录')
    expect(w.text()).toContain('当前会话不受影响')
    expect(w.text()).toContain('仍可用邮箱登录')
    expect(w.text()).not.toContain('现有登录会失效')
    expect(w.text()).toContain('所有设备退出')
    w.unmount()
  })

  it('角色升级：说明保存后需重新管理员登录', async () => {
    const w = mountDialog()
    await flushPromises()
    await (w.findComponent(MkSelect) as unknown as { vm: { $emit: (event: string, value: unknown) => void } }).vm.$emit('update:modelValue', true)
    await nextTick()
    expect(w.text()).toContain('保存后需重新进行管理员登录')
    w.unmount()
  })

  it('角色降级：说明保存后立即失去管理后台访问权限', async () => {
    const admin = { ...USER, admin: true }
    const w = mountDialog(admin)
    await flushPromises()
    await (w.findComponent(MkSelect) as unknown as { vm: { $emit: (event: string, value: unknown) => void } }).vm.$emit('update:modelValue', false)
    await nextTick()
    expect(w.text()).toContain('保存后该账号会立即失去管理后台访问权限')
    w.unmount()
  })

  it('重置密码保存成功后明确所有设备已退出', async () => {
    const w = mountDialog()
    await flushPromises()
    const pwd = w.findAll('label').find((l) => l.text().includes('重置密码'))!.find('input')
    await pwd.setValue('Abcd1234')
    await w.findAll('button').find((b) => b.text() === '保存修改')!.trigger('click')
    await flushPromises()
    expect(h.updateUser).toHaveBeenCalledWith('u1', expect.objectContaining({ password: 'Abcd1234' }))
    expect(h.toastSuccess).toHaveBeenCalledWith('用户已更新，密码已重置，该用户所有设备已退出')
    w.unmount()
  })
})
