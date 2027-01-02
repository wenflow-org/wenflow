/**
 * 壳层修复回归（2027-01-01）：
 * - SH-03 收起为图标轨后，异常角标/运行绿点仍在 DOM 且 title 含计数口径；
 * - SH-04 移动端抽屉提供页面搜索入口（与顶栏同一检索逻辑），`/` 打开抽屉并聚焦搜索。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import Shell from '../Shell.vue'

vi.mock('@/api/adminApi', () => ({
  adminAuthApi: { logout: vi.fn(async () => ({ data: {} })) },
  clearAdminSession: vi.fn()
}))

vi.mock('../live', () => ({
  loadLiveData: vi.fn(async () => undefined),
  liveLoading: ref(false),
  liveFailures: ref<Record<string, string>>({}),
  liveNavBadges: ref<Record<string, string>>({}),
  liveNavDots: ref<Record<string, string>>({}),
  liveOpsBadgeBreakdown: ref({ feedback: 0, drafts: 0 }),
  alarmNavBadges: new Set<string>(['execution-logs']),
  exceptionNavBadges: new Set<string>(['ops-hub', 'health-center', 'execution-logs'])
}))

function stubMatchMedia(maxWidth768: boolean): () => void {
  const saved = window.matchMedia
  window.matchMedia = ((query: string) => ({
    matches: maxWidth768 && query.includes('max-width: 768px'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia
  return () => { window.matchMedia = saved }
}

function mountShell(attach = false) {
  return mount(Shell, { props: { current: 'overview' }, ...(attach ? { attachTo: document.body } : {}) })
}

describe('SH-03 收起态保留角标与计数 title', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear() })

  it('收起为图标轨后：异常角标/绿点仍在 DOM，按钮 title 带计数口径', async () => {
    const { liveNavBadges, liveNavDots } = await import('../live')
    const badges = liveNavBadges as unknown as { value: Record<string, string> }
    const dots = liveNavDots as unknown as { value: Record<string, string> }
    badges.value = { 'ops-hub': '4', 'health-center': '2', 'execution-logs': '119' }
    dots.value = { 'virtual-learners': '3' }
    localStorage.setItem('wf_admin_collapsed', '1')
    const wrapper = mountShell()
    expect(wrapper.find('.mshell').attributes('data-collapsed')).toBe('true')
    const items = wrapper.findAll('.mshell__item')
    const exec = items.find((n) => n.text().includes('执行日志'))!
    expect(exec.find('.mshell__item-badge').exists()).toBe(true)
    expect(exec.find('.mshell__item-badge').text()).toBe('99+')
    expect(exec.attributes('title')).toContain('执行日志')
    expect(exec.attributes('title')).toContain('近 7 天执行失败 119 次')
    expect(exec.attributes('aria-label')).toBe(exec.attributes('title'))
    const ops = items.find((n) => n.text().includes('运营中心'))!
    expect(ops.attributes('title')).toContain('运营待办 4 件')
    const vl = items.find((n) => n.text().includes('虚拟学习者'))!
    expect(vl.find('.mshell__item-dot').exists()).toBe(true)
    expect(vl.attributes('title')).toContain('3 个仿真会话进行中')
    badges.value = {}
    dots.value = {}
    wrapper.unmount()
  })
})

describe('SH-04 移动端抽屉搜索入口', () => {
  let restore: (() => void) | null = null
  beforeEach(() => { localStorage.clear(); sessionStorage.clear() })
  afterEach(() => { restore?.(); restore = null; document.body.innerHTML = '' })

  it('抽屉内有搜索框；搜「公告」直达运营中心公告页签', async () => {
    restore = stubMatchMedia(true)
    const wrapper = mountShell(true)
    await wrapper.find('.mshell__menu-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.mshell').attributes('data-navopen')).toBe('true')
    const input = wrapper.find('.mshell__dsearch-input')
    expect(input.exists()).toBe(true)
    await input.setValue('公告')
    await flushPromises()
    const hits = wrapper.findAll('.mshell__side .mshell__search-hit-label').map((n) => n.text())
    expect(hits).toContain('运营中心')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    const events = wrapper.emitted('navigate') || []
    expect(events[events.length - 1]).toEqual(['ops-hub', { tab: 'announce' }])
    wrapper.unmount()
  })

  it('≤768 按 / 打开抽屉并把焦点落到抽屉搜索框', async () => {
    restore = stubMatchMedia(true)
    const wrapper = mountShell(true)
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))
    await flushPromises()
    await wrapper.vm.$nextTick()
    await flushPromises()
    expect(wrapper.find('.mshell').attributes('data-navopen')).toBe('true')
    const input = wrapper.find('.mshell__dsearch-input').element as HTMLInputElement
    expect(document.activeElement).toBe(input)
    wrapper.unmount()
  })
})
