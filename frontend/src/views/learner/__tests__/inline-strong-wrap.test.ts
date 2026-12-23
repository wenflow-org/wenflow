/**
 * 2026-12-20 夜：行内加粗的浅蓝底胶囊跨行时，背景/圆角只在整段首尾各画一次，
 * 折行后的第二行会露出半个字符宽的底色，读起来像断掉的胶囊。
 * 用 box-decoration-break: clone 让每一行都拿到完整的内衬与圆角。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'src/views/learner/learning/styles/V2LearningPage.part-05.css'), 'utf8')
const light = /\.learn \.msg__bubble--html strong,\s*\n\.learn \.msg__bubble--html b \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
const dark = /\[data-theme='dark'\] \.learn \.msg__bubble--html strong,\s*\n\[data-theme='dark'\] \.learn \.msg__bubble--html b \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''

describe('行内强调胶囊跨行', () => {
  it('亮色与暗色的 strong 都声明标准 + WebKit 的 box-decoration-break: clone', () => {
    for (const block of [light, dark]) {
      expect(block.length).toBeGreaterThan(20)
      expect(block).toMatch(/box-decoration-break:\s*clone;/)
      expect(block).toMatch(/-webkit-box-decoration-break:\s*clone;/)
    }
  })
})
