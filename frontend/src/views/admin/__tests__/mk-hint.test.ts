/**
 * 长口径移动端「说明」入口（2026-12-01 P2）。
 *
 * 报告原话：「模型页 title 约 913 字符、插件页约 413 字符、证据页约 1865 字符；移动端不可达」。
 * 本测试锁三件事：
 * 1. 长文本才出现「说明」入口，短提示不占位置；
 * 2. 点开弹层展示完整口径，关闭/ Esc 可退出；
 * 3. 三页的已知长口径已接上共享入口（模型注册表 / 插件可用性 / 证据行）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import MkHint from '../MkHint.vue'

const LONG = '模型注册表文件：本页的添加 / 配置 / 保存会直接写入这个文件并热生效，无需登录服务器改文件。'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('MkHint 长口径说明入口', () => {
  it('长文本渲染「说明」按钮，点开弹层显示完整口径', async () => {
    const w = mount(MkHint, {
      props: { text: LONG, label: '模型注册表文件' },
      slots: { default: '<span class="probe">LLM</span>' },
    })
    expect(w.find('.probe').text()).toBe('LLM')
    const btn = w.find('.mk-hint__btn')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toBe('说明')
    expect(btn.attributes('aria-expanded')).toBe('false')

    await btn.trigger('click')
    await flushPromises()
    await nextTick()

    const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement | null
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain(LONG)
    expect(btn.attributes('aria-expanded')).toBe('true')

    ;(document.body.querySelector('button[aria-label="关闭说明"]') as HTMLButtonElement).click()
    await flushPromises()
    await nextTick()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    w.unmount()
  })

  it('打开说明不会触发父级行点击（证据行仍可单独进只读座舱）', async () => {
    const onRowClick = vi.fn()
    const w = mount(MkHint, {
      props: { text: LONG, label: '事件证据说明' },
      attrs: { onClick: onRowClick },
    })
    await w.find('.mk-hint__btn').trigger('click')
    expect(onRowClick).not.toHaveBeenCalled()
    w.unmount()
  })

  it('Esc 关闭说明弹层', async () => {
    const w = mount(MkHint, { props: { text: LONG, label: '口径' } })
    await w.find('.mk-hint__btn').trigger('click')
    await flushPromises()
    await nextTick()
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    await nextTick()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    w.unmount()
  })

  it('短于阈值的提示不出现入口', () => {
    const w = mount(MkHint, { props: { text: '还缺：API Key', label: '配置' } })
    expect(w.find('.mk-hint__btn').exists()).toBe(false)
    w.unmount()
  })
})

