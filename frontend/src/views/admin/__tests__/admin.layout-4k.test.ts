/**
 * 4K 版面守卫（2026-12-13 真机全量走查）：
 *
 * 1. 3840 下页面原先通栏 3776px，固定列表格被余量均摊成「时间→耗时隔一整屏」；
 *    整页收到 2800px 并居中，卡片/工具栏/表格同一左缘。
 * 2. 学习者画像的两张 13/14 行参数卡原先被「行为基线」通栏卡隔开，各自占半列、
 *    右半列留 898px 空白；把「课程控制」提到「行为基线」之前，两卡自然并排。
 * 只做源码级守卫，防止后续模板重排又把顺序换回去。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readCssBundle } from '../../../test-utils/cssBundle'

const root = process.cwd()
const read = (p: string) => (p.endsWith('.css') ? readCssBundle(resolve(root, p)) : readFileSync(resolve(root, p), 'utf8').replace(/\r\n/g, '\n'))

describe('4K 可读栏宽', () => {
  it('≥3000 时整页收在 2800px 并居中', () => {
    const css = read('src/styles/mk-primitives.css')
    expect(css).toContain('@media (min-width: 3000px)')
    const block = css.match(/@media \(min-width: 3000px\) \{[\s\S]*?\.mk-page \{[\s\S]*?\n {2}\}/)?.[0] ?? ''
    expect(block).toContain('max-width: 2800px')
    expect(block).toContain('margin-inline: auto')
  })
})

describe('折叠导航尺寸', () => {
  it('折叠轨 72 起，2560 / 4K 递进，且栏宽与批量条偏移同源', () => {
    const src = read('src/views/admin/Shell.vue')
    expect(src).toContain('--mshell-collapsed-w: 72px')
    expect(src).toContain('--mshell-collapsed-w: 80px')
    expect(src).toContain('--mshell-collapsed-w: 96px')
    expect(src).toContain('grid-template-columns: var(--mshell-collapsed-w) minmax(0, 1fr)')
    expect(src).toContain('--mk-batchbar-inset: var(--mshell-collapsed-w)')
    expect(src).not.toContain('grid-template-columns: 64px minmax(0, 1fr)')
  })

  it('折叠项撑满轨道，图标 20 起，置顶区不再把列收成图标宽', () => {
    const src = read('src/views/admin/Shell.vue')
    const item = src.match(/\.mshell\[data-collapsed='true'\] \.mshell__item \{[^}]*\}/)?.[0] ?? ''
    expect(item).toContain('width: 100%')
    expect(item).toContain('padding: 9px 0')
    expect(src).toMatch(/\.mshell\[data-collapsed='true'\] \.mshell__item-glyph,\n\.mshell\[data-collapsed='true'\] \.mshell__item-glyph svg \{[^}]*width: 20px/)
    const pinned = src.match(/\.mshell\[data-collapsed='true'\] \.mshell__pinned \{[^}]*\}/)?.[0] ?? ''
    expect(pinned).not.toContain('justify-content: center')
  })
})

describe('画像参数卡并排', () => {
  it('课程控制在行为基线之前，两张半宽卡落在同一行', () => {
    const src = read('src/views/admin/LearnerDetail.vue')
    const grid = src.indexOf('<div class="ld-pf-grid">')
    const curriculumTitle = src.indexOf('课程控制', grid)
    const behavior = src.indexOf('ld-pf-behavior', grid)
    const narrative = src.indexOf('ld-pf-narr', grid)
    expect(curriculumTitle).toBeGreaterThan(grid)
    expect(curriculumTitle).toBeLessThan(behavior)
    expect(behavior).toBeLessThan(narrative)
  })
})
