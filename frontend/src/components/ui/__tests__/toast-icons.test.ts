// @vitest-environment node
/**
 * Toast 图标体系守卫（2026-12-14 用户「对和错的符号是什么体系，不喜欢手写体」）：
 * 右上角通知原先用 Unicode 字符 ✓ / ✗ / ⚠ / ℹ，字形由系统字体决定（Windows 上常落成
 * 手写感强的符号字体），与全站 Lucide 线稿不是一套。现改为 lucide-vue-next 的
 * Check / X / TriangleAlert / Info，禁止再退回字符实体。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const src = readFileSync(resolve(process.cwd(), 'src/components/ui/ToastHost.vue'), 'utf8')

describe('Toast 图标', () => {
  it('走 Lucide 线稿，不再用 Unicode 勾叉', () => {
    expect(src).toContain("import { Check, Info, TriangleAlert, X } from 'lucide-vue-next'")
    expect(src).toContain('<Check')
    expect(src).toContain('<TriangleAlert')
    expect(src).not.toContain('&#10003;')
    expect(src).not.toContain('&#10007;')
    expect(src).not.toContain('&#9888;')
    expect(src).not.toContain('&#8505;')
  })
})
