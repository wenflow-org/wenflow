/**
 * OPS-03 回归（2027-01-01 B 端审查）：未配置模型单价时成本页
 * 1) 页顶（KPI 之上）出现统一提示条 + 「去配置单价」CTA；
 * 2) 统计方式自动回落到「按 Token」，Skill 明细默认排序让给 Token 用量（不再按全空的成本排序）；
 * 3) 用户手动选过统计方式后，自动回落不再覆盖。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { nextTick } from 'vue'
import { isCostUnavailable } from '../tokenCostPricingFallback'

const { getSummaryMock, apiObject } = vi.hoisted(() => {
  const apiObject = (): Record<string, unknown> => new Proxy({} as Record<string, unknown>, {
    get: (_t, prop) => {
      if (typeof prop !== 'string' || prop === 'then') return undefined
      return vi.fn(async () => ({ data: {} }))
    }
  })
  return { getSummaryMock: vi.fn(), apiObject }
})

vi.mock('@/api/adminApi', () => ({
  adminTokenCostApi: {
    getSummary: getSummaryMock,
    getBySkill: vi.fn(async () => ({ data: { data: { items: [
      { key: 'teaching-turn', display: 'teaching-turn', calls: 100, tokens: 10_000_000, promptTokens: 9_500_000, completionTokens: 500_000, failed: 0, usd: null, pricingKnown: false, pricedCalls: 0, callsMissingPricing: 100 },
      { key: 'other-skill', display: 'other-skill', calls: 10, tokens: 1_000_000, promptTokens: 900_000, completionTokens: 100_000, failed: 0, usd: null, pricingKnown: false, pricedCalls: 0, callsMissingPricing: 10 }
    ] } } })),
    getByUser: vi.fn(async () => ({ data: { data: { items: [] } } })),
    getByModel: vi.fn(async () => ({ data: { data: { items: [] } } }))
  },
  adminAuthApi: apiObject(),
  adminSkillsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminLearningContentApi: apiObject(),
  clearAdminSession: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => true)
}))

import TokenCost from '../TokenCost.vue'
import { tokenCostFilters } from '../store'

function unpricedSummary() {
  return {
    data: {
      pricingStatus: { missingPricingModels: ['m-a', 'm-b'] },
      data: {
        days: 7,
        totals: { tokens: 12_000_000, promptTokens: 11_400_000, completionTokens: 600_000, calls: 955, failed: 119, usd: null, pricingKnown: false, pricedCalls: 0, callsMissingPricing: 498 },
        trend: []
      }
    }
  }
}

async function mountTokenCost() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/admin/:page?', component: { template: '<div />' } }] })
  await router.push('/admin/token-cost')
  await router.isReady()
  const w = mount(TokenCost, { global: { plugins: [router] } })
  await flushPromises()
  await nextTick()
  await flushPromises()
  return w
}

beforeEach(() => {
  vi.clearAllMocks()
  tokenCostFilters.scope = 'all'
  tokenCostFilters.days = 7
  getSummaryMock.mockResolvedValue(unpricedSummary())
})

describe('OPS-03 成本页未定价回落', () => {
  it('isCostUnavailable 纯函数：仅当加载完成/有数据/金额空/已定价 0 时为真', () => {
    expect(isCostUnavailable({ loading: false, failed: false, hasData: true, usd: null, pricedCalls: 0 })).toBe(true)
    expect(isCostUnavailable({ loading: true, failed: false, hasData: true, usd: null, pricedCalls: 0 })).toBe(false)
    expect(isCostUnavailable({ loading: false, failed: true, hasData: true, usd: null, pricedCalls: 0 })).toBe(false)
    expect(isCostUnavailable({ loading: false, failed: false, hasData: false, usd: null, pricedCalls: 0 })).toBe(false)
    expect(isCostUnavailable({ loading: false, failed: false, hasData: true, usd: 1.2, pricedCalls: 0 })).toBe(false)
    expect(isCostUnavailable({ loading: false, failed: false, hasData: true, usd: null, pricedCalls: 5 })).toBe(false)
  })

  it('全未定价：页顶出现统一提示（位于 KPI 之上）+ 去配置单价；统计方式自动回落按 Token', async () => {
    const w = await mountTokenCost()
    const notice = w.find('.tc-pricing-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('尚未配置模型单价')
    expect(notice.text()).toContain('已切换为按 Token')
    expect(notice.find('button').text()).toBe('去配置单价')
    // 页级提示在 KPI 带之前
    const kpi = w.find('.mk-kpi-grid').element
    expect(notice.element.compareDocumentPosition(kpi) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // 统计方式触发器显示「按 Token」
    const shareTrigger = w.findAll('.mk-select').find((s) => s.text().includes('按 Token') || s.text().includes('按成本'))
    expect(shareTrigger?.text()).toContain('按 Token')
    // Skill 明细标题跟着口径走
    expect(w.find('.tc-card--skill .mk-card__title').text()).toBe('按 Skill Token 明细')
    // 默认排序让给 Token 用量（成本全空时不再按成本降序）
    const tokenHeader = w.findAll('.tc-skilltable__head .tc-th--sortable').find((h) => h.text().includes('Token 用量'))!
    expect(tokenHeader.attributes('aria-sort')).toBe('descending')
    const costHeader = w.findAll('.tc-skilltable__head .tc-th--sortable').find((h) => h.text().includes('成本'))!
    expect(costHeader.attributes('aria-sort')).toBe('none')
    w.unmount()
  })

  it('已配置单价（有已定价调用）：不出现页级提示，统计方式保持按成本', async () => {
    getSummaryMock.mockResolvedValue({
      data: {
        pricingStatus: { missingPricingModels: [] },
        data: {
          days: 7,
          totals: { tokens: 12_000_000, promptTokens: 11_400_000, completionTokens: 600_000, calls: 140, failed: 0, usd: 1.5, pricingKnown: true, pricedCalls: 100, callsMissingPricing: 40 },
          trend: []
        }
      }
    })
    const w = await mountTokenCost()
    expect(w.find('.tc-pricing-notice').exists()).toBe(false)
    const shareTrigger = w.findAll('.mk-select').find((s) => s.text().includes('按 Token') || s.text().includes('按成本'))
    expect(shareTrigger?.text()).toContain('按成本')
    expect(w.find('.tc-card--skill .mk-card__title').text()).toBe('按 Skill 成本明细')
    w.unmount()
  })

  it('用户手动改回「按成本」后不被自动回落覆盖：统计方式留在按成本、提示条不再说「已切换」', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/admin/:page?', component: { template: '<div />' } }] })
    await router.push('/admin/token-cost')
    await router.isReady()
    // 下拉弹层 Teleport 到 body；原位渲染才能从 wrapper 里点选项
    const w = mount(TokenCost, { global: { plugins: [router], stubs: { teleport: true } } })
    await flushPromises()
    await nextTick()
    await flushPromises()
    // 自动回落后为按 Token
    expect(w.find('button[aria-label="统计方式"]').text()).toContain('按 Token')
    await w.find('button[aria-label="统计方式"]').trigger('click')
    const opt = w.findAll('.mk-listbox-opt').find((o) => o.text().includes('按成本'))!
    await opt.trigger('click')
    await nextTick()
    expect(w.find('button[aria-label="统计方式"]').text()).toContain('按成本')
    expect(w.find('.tc-card--skill .mk-card__title').text()).toBe('按 Skill 成本明细')
    // 手动选择后提示条仍告知单价缺失，但不再声称「已切换」
    const notice = w.find('.tc-pricing-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).not.toContain('已切换为按 Token')
    w.unmount()
  })
})
