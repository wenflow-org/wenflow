import { describe, expect, it } from 'vitest'

import { cssPx } from '../cssPx'

describe('cssPx', () => {
  it('解析 px / rem 字面量', () => {
    expect(cssPx('8px')).toBe(8)
    expect(cssPx('13px')).toBe(13)
    expect(cssPx('0.75rem')).toBe(12)
  })

  it('解析 token 与别名链', () => {
    expect(cssPx('var(--wf-space-2)')).toBe(8)
    expect(cssPx('var(--wf-space-3)')).toBe(12)
    expect(cssPx('var(--mk-radius-sm)')).toBe(6)
    expect(cssPx('var(--mk-radius-md)')).toBe(8)
    expect(cssPx('var(--mk-radius-pill)')).toBe(999)
  })

  it('未知 token 或空值返回 null', () => {
    expect(cssPx('var(--not-a-token)')).toBeNull()
    expect(cssPx(null)).toBeNull()
    expect(cssPx('')).toBeNull()
  })
})
