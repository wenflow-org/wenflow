/**
 * 管理端字体刻度守卫（2026-12-13 全站字体复核）：
 *
 * 本站 CJK 字体栈是 'Inter' → 'PingFang SC' → 'Microsoft YaHei'。Windows 上没有 Inter，
 * 落到微软雅黑，它只有 400 / Bold 两个面：**font-weight: 500 会被解析成 400**，
 * 600 / 700 / 800 / 900 全部落到同一个 Bold。于是「500 中等强调」在 Windows 上是空档——
 * 写了中等，渲染是常规，12px 的标签/表头/选中态就一直是「很细不好分辨」。
 *
 * 规则：管理端不再写 500；需要一步可见的强调用 600，纯弱化用 400。
 * 同时把两条被 500 拖累的排版固定下来：表头 600、分段控件选中项 600。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readCssBundle } from '../../../test-utils/cssBundle'

const root = process.cwd()

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return name === '__tests__' ? [] : walk(p)
    return /\.(css|vue)$/.test(name) ? [p] : []
  })
}

const files = [
  ...walk(resolve(root, 'src/styles')),
  ...walk(resolve(root, 'src/components/mk')),
  ...walk(resolve(root, 'src/views/admin')),
]

describe('管理端字体刻度', () => {
  it('不再出现 font-weight: 500（雅黑栈里等于 400 的幽灵档位）', () => {
    const offenders = files.filter((f) => readFileSync(f, 'utf8').includes('font-weight: 500'))
    expect(offenders.map((f) => f.replace(root, ''))).toEqual([])
  })

  it('表头与分段控件选中项是真实可见的 600', () => {
    const primitives = readCssBundle(resolve(root, 'src/styles/mk-primitives.css'))
    const th = primitives.match(/\.mk-table th \{[\s\S]*?\n\}/)
    expect(th?.[0]).toContain('font-weight: 600')
    const scopeOn = primitives.match(/\.mk-scope__item--on \{[\s\S]*?\n\}/)
    expect(scopeOn?.[0]).toContain('font-weight: 600')
  })

  it('中文小标题不再用英文 eyebrow 的 0.06em 跟踪', () => {
    const primitives = readCssBundle(resolve(root, 'src/styles/mk-primitives.css'))
    const section = primitives.match(/\.mk-section__title \{[\s\S]*?\n\}/)
    expect(section?.[0]).toContain('letter-spacing: 0.02em')
  })
})
