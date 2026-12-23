/**
 * 版本卡「同 KPI 口径」切换：原「版本生效后」与同窗口/同剔除的 Prompt 调用归因并存；
 * 同口径下多出「未归因 / 其他版本」行，保证各版本 + 其他 = 本窗 Prompt 调用总数。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'

const h = vi.hoisted(() => ({
  getPromptVariants: vi.fn(),
  getPromptVersions: vi.fn(),
}))

vi.mock('@/api/adminApi', () => ({
  adminPromptWorkbenchApi: { getPromptVariants: h.getPromptVariants },
  adminAgentPromptsApi: { getPromptVersions: h.getPromptVersions },
}))
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import VersionsTab from '../skill-design/versions-tab.vue'
import { liveSkillStatsRange } from '../live'
import { dataSource, liveSkillStatsMap } from '../store'

const baseline = {
  id: 'p5', version: 5, name: 'v5', variant: null, trafficWeight: null,
  metrics: { calls: 5, successRate: 0.6, avgDurationMs: 1200 },
  alignedMetrics: { calls: 3, successRate: 1, avgDurationMs: 700 },
}
const arm = {
  id: 'p4', version: 4, name: 'v4', variant: 'A', trafficWeight: 30,
  metrics: { calls: 2, successRate: 0.5, avgDurationMs: 800 },
  alignedMetrics: { calls: 1, successRate: 0, avgDurationMs: 300 },
}
function alignedResponse() {
  return {
    data: {
      baseline, variants: [arm], metricsRange: '7d',
      aligned: {
        range: '7d', since: '2026-12-14T00:00:00.000Z',
        total: { calls: 5, successRate: 0.8, avgDurationMs: 536 },
        unattributed: { calls: 1, successRate: 0, avgDurationMs: 100 },
        otherVersions: { calls: 0, successRate: null, avgDurationMs: null },
      },
    },
  }
}

async function mountTab() {
  const w = mount(VersionsTab, { props: { skillId: 'skill-a', refreshTick: 0 } })
  await flushPromises()
  await nextTick()
  return w
}
describe('VersionsTab · 同 KPI 口径切换', () => {
  beforeEach(() => {
    h.getPromptVariants.mockReset()
    h.getPromptVariants.mockResolvedValue(alignedResponse())
    h.getPromptVersions.mockReset()
    h.getPromptVersions.mockResolvedValue({ data: { data: [] } })
    dataSource.value = 'live'
    liveSkillStatsMap.value = { 'skill-a': { calls: 3, errors: 0, avgMs: 700, lastAt: '刚刚' } }
    liveSkillStatsRange.value = '7d'
  })

  it('默认「版本生效后」；切「同 KPI 口径」后改用 alignedMetrics，并出现未归因/其他版本对账行', async () => {
    const w = await mountTab()
    expect(h.getPromptVariants).toHaveBeenCalledWith('skill-a', '7d')
    const baselineRow = () => w.findAll('tbody tr').find((tr) => tr.text().includes('基线'))!
    expect(baselineRow().findAll('td.mk-num').map((x) => x.text())).toEqual(['5', '60%', '1.2s'])
    expect(w.text()).toContain('版本生效后')
    expect(w.find('thead').text()).toContain('生效后调用')
    expect(w.text()).not.toContain('未归因 / 其他版本')

    await w.findAll('button').find((b) => b.text().includes('同 KPI 口径'))!.trigger('click')
    await nextTick()
    expect(baselineRow().findAll('td.mk-num').map((x) => x.text())).toEqual(['3', '100%', '700ms'])
    expect(w.find('thead').text()).toContain('同窗调用')
    const armRow = w.findAll('tbody tr').find((tr) => tr.text().includes('A') && tr.text().includes('30'))!
    expect(armRow.findAll('td.mk-num').map((x) => x.text())).toEqual(['1', '0%', '300ms'])
    const otherRow = w.findAll('tbody tr').find((tr) => tr.text().includes('未归因 / 其他版本'))!
    expect(otherRow.exists()).toBe(true)
    expect(otherRow.findAll('td.mk-num').map((x) => x.text())).toEqual(['1', '0%', '100ms'])
    expect(otherRow.findAll('td.mk-num')[0].attributes('title')).toBe('未归因 1 次；非当前版本 0 次')
    // 2026-12-22 用户要求删掉可见口径说明段：不再常驻“本窗合计/上方 KPI 次数”解释
    expect(w.text()).not.toContain('本窗 Prompt 调用合计')
    expect(w.text()).not.toContain('上方 KPI 的调用次数')
    w.unmount()
  })

  it('KPI 统计窗口变化会按新 range 重拉版本同口径数据', async () => {
    const w = await mountTab()
    liveSkillStatsRange.value = '30d'
    await flushPromises()
    await nextTick()
    expect(h.getPromptVariants).toHaveBeenLastCalledWith('skill-a', '30d')
    w.unmount()
  })

  it('aligned 查询失败（null）时同口径指标显 — 并告知失败，不把 0 冒充结论', async () => {
    h.getPromptVariants.mockResolvedValue({ data: {
      baseline: { ...baseline, alignedMetrics: null },
      variants: [{ ...arm, alignedMetrics: null }],
      aligned: null,
    } })
    const w = await mountTab()
    await w.findAll('button').find((b) => b.text().includes('同 KPI 口径'))!.trigger('click')
    await flushPromises()
    await nextTick()
    const row = w.findAll('tbody tr').find((tr) => tr.text().includes('基线'))!
    expect(row.findAll('td.mk-num').map((x) => x.text())).toEqual(['—', '—', '—'])
    expect(w.text()).toContain('同口径指标读取失败')
    w.unmount()
  })
})
