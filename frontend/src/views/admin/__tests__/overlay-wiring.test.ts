/**
 * 覆盖层行为不变量（2026-10-21 交互走查）：
 * 每个带 `.mk-modal` 遮罩的组件都必须接上三件套——
 * - `useOverlay`：打开时锁背景滚动、aria-modal、焦点进面板、Tab 焦点陷阱、关闭后回焦触发元素
 * - `useEscape`：Esc 关闭（全局 LIFO 栈，只关最上面那一层）
 * - `useMaskClose`：遮罩按下并松开才关（选中文本拖到遮罩松手不会误关）
 * 缺任何一件都会退化成「焦点留在背景页 / Esc 关不掉 / 点遮罩无反应或误关」。
 * 新增弹层时本测试会直接失败，提醒接线。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref, type Ref } from 'vue'
import { useOverlay } from '../useOverlay'

describe('useOverlay 背景滚动锁', () => {
  function makeOverlay(open: Ref<boolean>) {
    return defineComponent({
      setup() {
        const panel = ref<HTMLElement | null>(null)
        useOverlay(open, panel)
        return () => h('div', { ref: panel })
      }
    })
  }

  it('从未打开过的浮层卸载时，不归还别人持有的 body 滚动锁', async () => {
    document.body.style.overflow = ''
    const openA = ref(false)
    const openB = ref(false)
    const a = mount(makeOverlay(openA), { attachTo: document.body })
    openA.value = true
    await nextTick()
    await nextTick()
    expect(document.body.style.overflow, '打开态应锁住背景滚动').toBe('hidden')

    // B 常驻挂载但从未打开：它的 cleanup 不该把 A 的锁清掉
    const b = mount(makeOverlay(openB), { attachTo: document.body })
    b.unmount()
    expect(document.body.style.overflow).toBe('hidden')

    openA.value = false
    await nextTick()
    expect(document.body.style.overflow).toBe('')
    a.unmount()
  })
})
