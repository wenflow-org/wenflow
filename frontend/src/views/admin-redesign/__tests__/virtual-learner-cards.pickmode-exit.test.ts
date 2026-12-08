/**
 * 批量态必须有常驻退出位（2026-12-08 外部走查 P2-1）。
 *
 * 事故形态：点开「批量选择」后一张卡都不勾 —— 「批量选择」按钮因 `!pickMode` 隐藏，
 * 而唯一能退出批量态的「取消选择」挂在 `v-if="selected.length"` 的批量条里，
 * selected 为 0 时整条不渲染。两条出口同时归零，用户只能刷新或切页。
 *
 * 用组件级断言锁住：批量态下同一颗按钮变成「退出批量」，点它回到非批量态。
 * 这里用源码级断言而不是挂载组件：VirtualLearnerCards 依赖一整串 live/api mock，
 * 而本缺陷的判据是「模板里有没有这颗按钮」，正是源码级最容易忠实锁定的部分。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const SRC = readFileSync(resolve(__dirname, '..', 'VirtualLearnerCards.vue'), 'utf8')

describe('VirtualLearnerCards · 批量态退出入口（P2-1）', () => {
  it('批量开关在 pickMode 下仍然渲染（不能靠 !pickMode 把它整颗藏掉）', () => {
    // 取模板里那颗批量开关按钮
    const m = /<button\s+v-if="pagedCards\.length"[^>]*>([\s\S]*?)<\/button>/.exec(SRC)
    expect(m).not.toBeNull()
    const tag = m![0]
    // 守卫：不能再出现 `&& !pickMode` —— 那正是按钮消失的原因
    expect(tag).not.toContain('!pickMode')
    // 批量态下文案变成退出
    expect(tag).toContain('退出批量')
  })

  it('点它时批量态下走 exitPickMode（不是无操作/再次进入）', () => {
    const m = /<button\s+v-if="pagedCards\.length"[^>]*>([\s\S]*?)<\/button>/.exec(SRC)
    expect(m![0]).toMatch(/pickMode\s*\?\s*exitPickMode\(\)/)
  })

  it('exitPickMode 同时清选中，不只改开关（否则下次进入还留着上次的勾选）', () => {
    const fn = /function exitPickMode\(\)\s*\{([\s\S]*?)\n\}/.exec(SRC)
    expect(fn).not.toBeNull()
    expect(fn![1]).toContain('pickMode.value = false')
    expect(fn![1]).toContain('clearPick()')
  })
})
