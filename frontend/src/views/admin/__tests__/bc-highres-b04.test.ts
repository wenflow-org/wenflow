/**
 * HIGHRES-B-04（2026-12-19）：3400/3840 4K 字级档（--mk-admin-fs-body: 20px）省略号回潮回归守卫。
 * 覆盖：审计日志目标列、教学会话学习者列、系统设置·会话安全 UA 降级片段、
 *       Skill 工作台 skill id、学习者详情路径范围选择器 + 目标对话长摘要。
 * 约束：只在 ≥3400 生效（1440/1920/2560 版式不变）；会话安全不改共享 --mk-cell-main-max。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

describe('HIGHRES-B-04锛?K 字级档 20px 省略号回潮修复（2026-12-19）', () => {
  it('main.css 引入专用 4K 文本适配表；规则全部收在 ≥3400 媒体查询内', () => {
    expect(read('src/styles/main.css')).toContain("@import './admin-4k-text-fit.css';")
    const css = read('src/styles/admin-4k-text-fit.css')
    expect(css.match(/@media \(min-width: 3400px\)/g) || []).toHaveLength(1)
    const beforeMedia = css
      .slice(0, css.indexOf('@media (min-width: 3400px)'))
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .trim()
    expect(beforeMedia, '3400 之前不应有规则（≤3399 版式不变）').toBe('')
    expect(css).toContain('.al-table th.al-c-target {')
    expect(css).toContain('width: 118px;')
    expect(css).toContain('.ts-table th.ts-c-user {')
    expect(css).toContain('width: 240px;')
    expect(css).toContain('.ss-table strong.ss-device {')
    expect(css).toContain('max-width: 640px;')
    expect(css).toContain('.mk-page.ld .ld-tabbar .ld-scope__select {')
    expect(css).toContain('max-width: min(640px, 100%);')
    expect(css).toContain('.mk-page.ld .ld-goalsub .mk-row__title {')
    expect(css).toContain('white-space: normal;')
  })
  it('会话安全只在本页放宽 UA 上限，不动共享 --mk-cell-main-max token', () => {
    const css = read('src/styles/admin-4k-text-fit.css').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).not.toContain('--mk-cell-main-max')
    expect(read('src/styles/mk-primitives/part-05.css')).toContain('--mk-cell-main-max: 480px;')
  })
  it('Skill 工作台首列：仅 ≥3400 放开 280px 上限，完整显示长 skill id', () => {
    const pw = read('src/views/admin/PromptWorkbench.vue')
    expect(pw).toContain('@media (min-width: 3400px) {\n  .pw-table td:first-child code {\n    max-width: none;\n  }\n}')
    expect(pw).toContain('max-width: 280px;')
  })
})
