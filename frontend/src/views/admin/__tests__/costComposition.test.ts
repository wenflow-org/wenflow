import { describe, expect, it } from 'vitest'
import { buildPricedCallsHint, buildPricedCallsNote, resolveCallComposition } from '../costComposition'

/** R12：已定价调用 vs 总调用的 85/127 缺口必须说清，且数字全部由聚合字段算出 */
describe('costComposition · 已定价调用口径对账', () => {
  it('214/42/87/85 同型：127 无 Token（85 成功 + 42 失败），副行与 title 都写全', () => {
    const c = resolveCallComposition({
      calls: 214, failed: 42, pricedCalls: 87, callsMissingPricing: 0,
      tokenCalls: 87, nonTokenCalls: 127, tokenFailed: 0, nonTokenFailed: 42,
    })
    expect(c.tokenCalls).toBe(87)
    expect(c.nonTokenCalls).toBe(127)
    expect(c.nonTokenFailed).toBe(42)
    expect(c.nonTokenSucceeded).toBe(85)
    expect(c.tokenFailed).toBe(0)
    expect(buildPricedCallsNote(c)).toBe('全部已定价 · 其余 127 次无 Token 用量不计价（成功 85 / 失败 42）')
    const hint = buildPricedCallsHint(c, 7)
    expect(hint).toContain('总调用 214 次 = 已定价 87 + 未定价 0 + 无 Token 127')
    expect(hint).toContain('无 Token 127 次中成功 85 次、失败 42 次')
    expect(hint).toContain('失败 42 次均为无 Token 调用')
    expect(hint).toContain('成功 172 次 = 带 Token 成功 87 次 + 无 Token 成功 85 次')
  })

  it('真实 7d/all 形态 3100/319：1500 + 167 + 1433，无 Token 成功 1114', () => {
    const c = resolveCallComposition({
      calls: 3100, failed: 319, pricedCalls: 1500, callsMissingPricing: 167,
      tokenCalls: 1667, nonTokenCalls: 1433, tokenFailed: 0, nonTokenFailed: 319,
    })
    expect(c.nonTokenSucceeded).toBe(1114)
    expect(buildPricedCallsNote(c)).toBe('未定价 167 次 · 其余 1,433 次无 Token 用量不计价（成功 1,114 / 失败 319）')
    const hint = buildPricedCallsHint(c, 7)
    expect(hint).toContain('总调用 3,100 次 = 已定价 1,500 + 未定价 167 + 无 Token 1,433')
    expect(hint).toContain('成功 2,781 次 = 带 Token 成功 1,667 次 + 无 Token 成功 1,114 次')
    expect(hint).toContain('失败 319 次均为无 Token 调用')
  })

  it('真实 7d/real 形态 2570/301/1240/0（全部已定价）：1330 无 Token 也写清', () => {
    const c = resolveCallComposition({
      calls: 2570, failed: 301, pricedCalls: 1240, callsMissingPricing: 0,
      tokenCalls: 1240, nonTokenCalls: 1330, tokenFailed: 0, nonTokenFailed: 301,
    })
    expect(buildPricedCallsNote(c)).toBe('全部已定价 · 其余 1,330 次无 Token 用量不计价（成功 1,029 / 失败 301）')
  })

  it('零差额（9/0/9/0）：保留原「全部已定价」，不虚报缺口', () => {
    const c = resolveCallComposition({
      calls: 9, failed: 0, pricedCalls: 9, callsMissingPricing: 0,
      tokenCalls: 9, nonTokenCalls: 0, tokenFailed: 0, nonTokenFailed: 0,
    })
    expect(buildPricedCallsNote(c)).toBe('全部已定价')
    const hint = buildPricedCallsHint(c, 1)
    expect(hint).toContain('总调用 9 次 = 已定价 9 + 未定价 0 + 无 Token 0')
    expect(hint).not.toContain('无 Token 用量不计价')
    expect(hint).not.toContain('成功 9 次 =')
  })

  it('未定价与无 Token 并存且失败含带 Token 行：失败按来源拆，不误写「均为无 Token」', () => {
    const c = resolveCallComposition({
      calls: 10, failed: 3, pricedCalls: 4, callsMissingPricing: 1,
      tokenCalls: 5, nonTokenCalls: 5, tokenFailed: 1, nonTokenFailed: 2,
    })
    expect(c.nonTokenSucceeded).toBe(3)
    expect(buildPricedCallsNote(c)).toBe('未定价 1 次 · 其余 5 次无 Token 用量不计价（成功 3 / 失败 2）')
    const hint = buildPricedCallsHint(c, 7)
    expect(hint).toContain('失败 3 次 = 带 Token 1 次 + 无 Token 2 次')
    expect(hint).toContain('已定价 4 次中含带 Token 的失败 1 次（已定价 ≠ 成功）')
    expect(hint).not.toContain('均为无 Token')
  })

  it('旧响应缺 nonToken 字段：回退 calls−priced−missing 算出 127，但不编造成功/失败拆分', () => {
    const c = resolveCallComposition({ calls: 214, failed: 42, pricedCalls: 87, callsMissingPricing: 0 })
    expect(c.nonTokenCalls).toBe(127)
    expect(c.nonTokenFailed).toBeNull()
    expect(c.nonTokenSucceeded).toBeNull()
    expect(buildPricedCallsNote(c)).toBe('全部已定价 · 其余 127 次无 Token 用量不计价')
    const hint = buildPricedCallsHint(c, 7)
    expect(hint).toContain('总调用 214 次 = 已定价 87 + 未定价 0 + 无 Token 127')
    expect(hint).not.toContain('成功 85')
    expect(hint).not.toContain('失败 42 次均')
  })

  it('完全无成本字段的旧响应：不把全部调用误报成无 Token', () => {
    const c = resolveCallComposition({ calls: 12, failed: 0 })
    expect(c.hasCostFields).toBe(false)
    expect(c.nonTokenCalls).toBe(0)
    expect(buildPricedCallsNote(c)).toBe('全部已定价')
  })
})
