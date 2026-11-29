/**
 * MkSwitch 状态语义（2026-11-29）：
 * 开关只回答「开没开」；但「开着但缺密钥 / 未配置」不能继续画成全绿——
 * 轨道转琥珀、状态词同色，仍保留 role=switch 与 aria-checked=true。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import MkSwitch from '../MkSwitch.vue'

describe('MkSwitch 未就绪态', () => {
  it('默认 tone 不改变开启色', () => {
    const w = mount(MkSwitch, { props: { modelValue: true, stateText: '启用' } })
    expect(w.classes()).toContain('mk-switch--on')
    expect(w.classes()).not.toContain('mk-switch--warn')
    expect(w.attributes('aria-checked')).toBe('true')
  })

  it('tone=warn 时仍为开启，但带 warn 标记与待配置状态词', () => {
    const w = mount(MkSwitch, {
      props: { modelValue: true, stateText: '启用 · 待配置', tone: 'warn' as const },
    })
    expect(w.classes()).toContain('mk-switch--on')
    expect(w.classes()).toContain('mk-switch--warn')
    expect(w.find('.mk-switch__state').text()).toBe('启用 · 待配置')
    expect(w.attributes('aria-checked')).toBe('true')
  })
})
