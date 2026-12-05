// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { aggregateModelUsage, normalizeModelRef } from '../modelRoutingUsage'

describe('modelRoutingUsage · 模型路由使用聚合', () => {
  it('把 platform/ 限定式归一成裸模型 id', () => {
    expect(normalizeModelRef('platform/deepseek-v4.1-flash')).toBe('deepseek-v4.1-flash')
    expect(normalizeModelRef('deepseek-v4.1-flash')).toBe('deepseek-v4.1-flash')
    expect(normalizeModelRef('acme/foo')).toBe('acme/foo')
    expect(normalizeModelRef('  ')).toBe('')
  })

  it('默认（继承）与指定（显式）分开计数', () => {
    const usage = aggregateModelUsage([
      { effectiveModel: 'deepseek-v4.1-flash', inherited: true },
      { effectiveModel: 'platform/deepseek-v4.1-flash', inherited: true },
      { effectiveModel: 'deepseek-v4.1-flash', inherited: false },
      { effectiveModel: 'agnes-3.0-flash', inherited: false },
      { effectiveModel: null, inherited: true }
    ])
    expect(usage.get('deepseek-v4.1-flash')).toEqual({ inherited: 2, explicit: 1, total: 3 })
    expect(usage.get('agnes-3.0-flash')).toEqual({ inherited: 0, explicit: 1, total: 1 })
    expect(usage.size).toBe(2)
  })

  it('不同 provider 的限定式不会被算进 platform 行', () => {
    const usage = aggregateModelUsage([
      { effectiveModel: 'acme/foo', inherited: false },
      { effectiveModel: 'foo', inherited: true }
    ])
    expect(usage.get('foo')).toEqual({ inherited: 1, explicit: 0, total: 1 })
    expect(usage.get('acme/foo')).toEqual({ inherited: 0, explicit: 1, total: 1 })
  })
})
