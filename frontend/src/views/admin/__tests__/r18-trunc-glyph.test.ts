/**
 * R18 · 截断 / 缺字守卫（2026-12-22）
 *
 * 1) Skill 详情「运行概览 → 最近调用」：结果列曾 nowrap+ellipsis，390 下「已取消 · 调用方中止」
 *    只剩 42px 宽（显示成「已取消 · 调…」）。现在结果列可换行，≤768 改 flex 换行卡。
 * 2) 系统设置·会话安全：1440 下账号副行 admin@wenflow.local 被 ellipsis 截成
 *    admin@wenflow.loc…、设备列 Headless Chrome 145 被截成 Headless …。现在换行完整显示。
 * 3) 证据页「反复出现」琥珀标记原用 U+21BB 符号（部分 Windows 字体栈缺字 → 橙色 ☒），
 *    现改内联 RefreshCw SVG，源码不再出现该字形。
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const read = (p: string) => readFileSync(resolve(root, p), 'utf8').replace(/\r\n/g, '\n')
const cssOnly = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '')
const blockOf = (css: string, selector: string) => {
  const i = css.indexOf(selector)
  if (i < 0) return ''
  const j = css.indexOf('}', i)
  return css.slice(i, j + 1)
}

describe('R18 · 会话安全列不再截断关键信息', () => {
  const src = read('src/views/admin/SessionSecurity.vue')
  const css = cssOnly(src)

  it('设备浏览器名允许换行（不再 nowrap + ellipsis 截成 Headless …）', () => {
    const b = blockOf(css, '.ss-browser {')
    expect(b).toContain('white-space: normal')
    expect(b).toContain('overflow-wrap: anywhere')
    expect(b).not.toContain('white-space: nowrap')
    expect(b).not.toContain('text-overflow: ellipsis')
  })

  it('账号主行/副行（邮箱）允许换行完整显示', () => {
    const acc = blockOf(css, '.ss-account {')
    expect(acc).toContain('white-space: normal')
    expect(acc).toContain('overflow-wrap: anywhere')
    expect(css).toContain('.ss-table .mk-cell-sub { white-space: normal; overflow-wrap: anywhere;')
  })

  it('title 全量仍在（换行只是可见兜底，不是靠 tooltip）', () => {
    expect(src).toContain(':title="adminTitle(s)"')
    expect(src).toContain(':title="uaFull(s)"')
  })
})

describe('R18 · Skill 详情最近调用结果列完整可读', () => {
  const src = read('src/views/admin/SkillDetail.vue')
  const css = cssOnly(src)

  it('结果标题不再 nowrap + ellipsis，允许在窄列内换行', () => {
    const t = css.match(/\n\.skd-call__title \{[^}]*\}/)?.[0] ?? ''
    expect(t).toContain('white-space: normal')
    expect(t).toContain('overflow-wrap: anywhere')
    expect(t).not.toContain('text-overflow: ellipsis')
    expect(t).not.toContain('white-space: nowrap')
  })

  it('≤768 改 flex 换行卡：标题占首行（flex-grow），列头隐藏', () => {
    const m = css.match(/@media \(max-width: 768px\) \{[\s\S]*?\n\}/)?.[0] ?? ''
    expect(m).toContain('.skd-call { display: flex; flex-wrap: wrap;')
    expect(m).toContain('.skd-call--head { display: none; }')
    expect(m).toMatch(/\.skd-call__title \{ flex: 1 1 140px; \}/)
  })

  it('宽屏列宽契约保留（结果列不回到 1fr 空带）', () => {
    const grid = src.match(/\.skd-call \{[\s\S]*?grid-template-columns:[\s\S]*?;/)?.[0] ?? ''
    expect(grid).toContain('minmax(0, 0.5fr)')
    expect(grid).not.toContain('minmax(0, 1fr)')
  })
})

describe('R18 · 证据页橙色缺字清理（U+21BB → 内联 SVG）', () => {
  const ev = read('src/views/admin/learner-detail/LearnerEvidenceTab.vue')
  const part = read('src/views/admin/learner-detail/styles/learner-detail.part-02.css')

  it('源码不再含 U+21BB 符号 / 旧 ::before content', () => {
    expect(ev.includes('\u21bb')).toBe(false)
    expect(part.includes('\u21bb')).toBe(false)
    expect(ev).not.toContain(".ld-fnd__item--warn::before")
    expect(part).not.toContain(".ld-fnd__item--warn::before")
  })

  it('反复困惑行改内联 RefreshCw SVG（琥珀色，aria-hidden），语义不变', () => {
    expect(ev).toContain("import { RefreshCw } from 'lucide-vue-next'")
    expect(ev).toContain('<RefreshCw class="ld-fnd__warnico" :size="12" :stroke-width="2.2" aria-hidden="true" />')
    expect(ev).toContain('.ld-fnd__warnico { position: absolute; left: 9px; top: 9px; color: var(--mk-amber); }')
    expect(part).toContain('.ld-fnd__warnico { position: absolute; left: 9px; top: 9px; color: var(--mk-amber); }')
    // 行文本里的「N 次」与分组标签仍在：图标只是装饰，不改语义
    expect(ev).toContain('{{ rc.count }} 次')
  })
})
