/**
 * 长口径移动端「说明」入口（2026-12-01 P2）。
 *
 * 报告原话：「模型页 title 约 913 字符、插件页约 413 字符、证据页约 1865 字符；移动端不可达」。
 * 本测试锁三件事：
 * 1. 长文本才出现「说明」入口，短提示不占位置；
 * 2. 点开弹层展示完整口径，关闭/ Esc 可退出；
 * 3. 三页的已知长口径已接上共享入口（模型注册表 / 插件可用性 / 证据行）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import MkHint from '../MkHint.vue'

const here = dirname(fileURLToPath(import.meta.url))
const src = (file: string) => readFileSync(resolve(here, '..', file), 'utf8')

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

describe('三页长口径接线', () => {
  it('入口只在触屏/窄屏显示，桌面继续用原生 title', () => {
    const s = src('MkHint.vue')
    expect(s).toContain('@media (max-width: 768px), (hover: none), (pointer: coarse)')
    expect(s).toContain('aria-haspopup="dialog"')
    expect(s).toContain('.mk-hint__btn {')
  })

  it('模型页：注册表路径与模型告警接了 MkHint', () => {
    const s = src('ModelProvidersPanel.vue')
    expect(s).toContain('MkHint')
    expect(s).toContain(':text="registryPathTitle"')
    expect(s).toContain(':text="modelWarnings(m).join(\'\\n\')"')
  })

  it('插件页：可用性缺密钥与失败来源接了 MkHint', () => {
    const s = src('Addons.vue')
    expect(s).toContain('MkHint')
    expect(s).toContain(':text="capHealth(p).title"')
    expect(s).toContain(':text="failedTitle(p)"')
  })

  it('证据页：概念表、事件时间线与证据行都保留口径入口', () => {
    const s = src('LearnerDetail.vue')
    expect(s).toContain('MkHint')
    // 2026-12-03：四色胶囊墙改轻表格后，概念信号口径挂在表头 title；掌握度口径走单元格 title
    expect(s).toContain(':title="SIG_TIER_NOTE"')
    expect(s).toContain(':title="masteryTitle(c)"')
    expect(s).toContain(':text="EVIDENCE_CONCLUSION_TITLE"')
    expect(s).toContain(':text="EVIDENCE_LIST_TITLE"')
    expect(s).toContain(':text="evidenceFullTooltip(')
  })
})
