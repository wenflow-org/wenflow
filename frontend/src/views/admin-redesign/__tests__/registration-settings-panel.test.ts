/**
 * 注册限制面板（2026-11-29 从「用户账号」页头的弹层迁入 系统设置 → 访问与安全）。
 *
 * 它管的是业务层账号入口：开放/关闭自助注册、单 IP 每日配额。
 * 两项都保存即生效，不参与同页底部「保存策略」的整域提交。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import RegistrationSettingsPanel from '../RegistrationSettingsPanel.vue'
import { registrationEnabled, registerIpQuotaEnabled, registerIpDailyQuota } from '../live'

const { updateSettingsMock, getRegistrationStatusMock } = vi.hoisted(() => ({
  updateSettingsMock: vi.fn(),
  getRegistrationStatusMock: vi.fn(),
}))

vi.mock('@/api/adminApi', () => ({
  adminPlatformSettingsApi: {
    updateRegistrationSetting: updateSettingsMock,
  },
}))

vi.mock('@/api/auth', () => ({
  authAPI: { getRegistrationStatus: getRegistrationStatusMock },
}))

vi.mock('../useConfirm', () => ({ askConfirm: vi.fn(async () => true) }))

function btn(w: ReturnType<typeof mount>, text: string) {
  return w.findAll('button').find((b) => b.text().trim() === text)!
}

describe('RegistrationSettingsPanel', () => {
  beforeEach(() => {
    updateSettingsMock.mockReset()
    getRegistrationStatusMock.mockReset()
    getRegistrationStatusMock.mockResolvedValue({ registrationEnabled: true, temporaryUnavailable: false })
    registrationEnabled.value = true
    registerIpQuotaEnabled.value = false
    registerIpDailyQuota.value = 5
  })

  it('两行都在（自助注册 + 单 IP 配额），面板常驻不依赖弹层', async () => {
    const w = mount(RegistrationSettingsPanel)
    await flushPromises()
    expect(w.find('[role="dialog"]').exists()).toBe(false)
    expect(w.text()).toContain('新用户注册')
    expect(w.text()).toContain('单 IP 每日注册配额')
    expect(w.find('[role="switch"][aria-label="新用户注册"]').attributes('aria-checked')).toBe('true')
    // 配额关闭时整行上限提示折叠，不亮着可填输入框，也不留「当前不限制」灰字
    expect(w.find('.rs-quota').exists()).toBe(false)
    expect(w.find('.rs-quota input').exists()).toBe(false)
    expect(w.text()).not.toContain('当前不限制')
    w.unmount()
  })

  it('关闭注册走确认后落盘，并把全局状态同步为关', async () => {
    updateSettingsMock.mockResolvedValue({ data: { data: {} } })
    const w = mount(RegistrationSettingsPanel)
    await flushPromises()
    await w.find('[role="switch"][aria-label="新用户注册"]').trigger('click')
    await flushPromises()
    expect(updateSettingsMock).toHaveBeenCalledWith({ registrationEnabled: false })
    expect(registrationEnabled.value).toBe(false)
    w.unmount()
  })

  it('配额开启后出现上限输入；改数字出现「保存上限」，提交新值', async () => {
    registerIpQuotaEnabled.value = true
    updateSettingsMock.mockResolvedValue({
      data: { data: { registerIpQuotaEnabled: true, registerIpDailyQuota: 20 } },
    })
    const w = mount(RegistrationSettingsPanel)
    await flushPromises()

    const input = w.find('.rs-quota input')
    expect(input.exists()).toBe(true)
    ;(input.element as HTMLInputElement).value = '20'
    await input.trigger('change')
    await nextTick()

    const save = btn(w, '保存上限')
    expect(save, '改上限后应出现保存钮').toBeTruthy()
    await save.trigger('click')
    await flushPromises()
    expect(updateSettingsMock).toHaveBeenCalledWith({
      registerIpQuotaEnabled: true,
      registerIpDailyQuota: 20,
    })
    expect(registerIpDailyQuota.value).toBe(20)
    w.unmount()
  })

  it('核心服务阻断时状态词显示「暂不可用」（配置开 ≠ 实际可用）', async () => {
    getRegistrationStatusMock.mockResolvedValue({ registrationEnabled: true, temporaryUnavailable: true })
    const w = mount(RegistrationSettingsPanel)
    await flushPromises()
    expect(w.text()).toContain('暂不可用')
    w.unmount()
  })
})
