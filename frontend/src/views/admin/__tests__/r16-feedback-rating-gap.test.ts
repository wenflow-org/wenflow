// @vitest-environment node
/**
 * R16 · 评分点阵与数值间距（2026-12-22）：用户体感「评分数字紧贴圆点」。
 * 列表 Feedback.vue 与详情 feedback/detail.css 的 .fb-rating 必须同值，且点阵/数值保持一行。
 * 说明：全站页面文本检索不到「MB 评分」（见 evidence/r16-cards-ops-search.json），
 * 这里按实际存在的评分点阵组件 .fb-rating / .mk-dots 收敛间距。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const read = (p: string) => readFileSync(resolve(root, p), 'utf8').replace(/\r\n/g, '\n')
function ratingBlock(src: string): string {
  return src.match(/\.fb-rating \{[\s\S]*?\n\}/)?.[0] ?? ''
}

describe('R16 · .fb-rating 点阵与数值间距（列表与详情一致）', () => {
  it('列表 Feedback.vue：gap 6px（4px 过紧），inline-flex 单行不折行', () => {
    const block = ratingBlock(read('src/views/admin/Feedback.vue'))
    expect(block).toContain('display: inline-flex')
    expect(block).toContain('gap: 6px')
    expect(block).not.toContain('gap: var(--wf-space-1)')
    expect(block).toContain('white-space: nowrap')
  })

  it('详情 feedback/detail.css：与列表同一 gap 6px，不各写一套间距', () => {
    const block = ratingBlock(read('src/views/admin/feedback/detail.css'))
    expect(block).toContain('display: inline-flex')
    expect(block).toContain('gap: 6px')
    expect(block).not.toContain('gap: var(--wf-space-1)')
    expect(block).toContain('white-space: nowrap')
  })

  it('两处模板都把 .mk-dots 与数值 b.mono 包在同一个 .fb-rating 内（gap 才生效）', () => {
    const list = read('src/views/admin/Feedback.vue')
    const detail = read('src/views/admin/FeedbackDetail.vue')
    expect(list).toMatch(/class="fb-rating"[^>]*>[\s\S]*?class="mk-dots"[\s\S]*?<b class="mono">\{\{ r\.rating \}\}<\/b>/ )
    expect(detail).toMatch(/class="fb-rating"[^>]*>[\s\S]*?class="mk-dots"[\s\S]*?<b class="mono">\{\{ detail\.rating \}\}\/5<\/b>/ )
    // 点阵本体仍为 inline-flex + 3px 圆点间距（只加外层点阵↔数值间距，不改变点阵形状）
    const primitives = read('src/styles/mk-primitives/part-05.css')
    expect(primitives).toContain('.mk-dots { display: inline-flex; gap: 3px; align-items: center; }')
  })
})
