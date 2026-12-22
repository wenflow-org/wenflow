/**
 * R2 状态语义回归：管理台页头的「绿点」必须可信。
 *
 * 背景（ADMIN_VISUAL_LAYER_SPEC.md §0.5「状态语义色」）：ok 只表示「一切正常且无需行动」；
 * 失败必须落到 bad 并给出重试入口。以下两类假信号曾真实存在：
 *
 *  1) OpsHub 待办域用 .catch(() => count = 0)，后端故障时页面伪装成「全部已清零」——
 *     驾驶舱最不可接受的一种假信号，因为它恰好把「取不到」显示成「没事」。
 *  2) 运维工具面板（原 OpsCenter Tab1，2026-10-16 并入运营中心）用 `.is-bad` 作为告警类名，
 *     但该类全站零定义（页面 scoped 里也没有）→ 死信告警永远不标红（无效类名静默失效）。
 *
 * 2026-10-04 状态条退役：OpsHub 页头 .mk-status 整块下线（失败信号由 mk-alert +
 * 指标卡「加载失败」foot 承载；结论句并入「待办清单」卡头 meta），本文件对 .mk-status--bad/--ok
 * 的断言按原意图（失败不得伪装成已清零）改写为结构断言，并补状态条退役护栏。
 * 2026-10-18 用户拍板四张读数卡升到页签栏之上（页级概览 + 页签内工作台）：mk-alert 与读数卡
 * 随之上移到页级，页签内清单只留行动，本文件相应断言按新落位改写。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

const h = vi.hoisted(() => ({
  feedbackList: vi.fn(),
  contentStats: vi.fn(),
  outboxDead: vi.fn(),
  setOpsPending: vi.fn(),
}))

vi.mock('@/api/adminApi', () => ({
  adminFeedbackApi: {
    list: h.feedbackList,
    /* 默认页签改成「反馈」后 Feedback 挂载时会拉 30 天趋势；缺它会让 load 抛错落进失败态，
       把「读数是否如实」这类断言搅浑。 */
    getTrend: vi.fn(async () => ({ data: { data: [] } })),
  },
  adminLearningContentApi: { getStats: h.contentStats },
  adminDevtoolsApi: { getOutboxDead: h.outboxDead },
  adminAxios: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('../store', async () => {
  const { reactive } = await import('vue')
  return { intent: reactive({ scene: '', statusFilter: '', quickAction: '' }) }
})
vi.mock('../live', async () => {
  const { ref } = await import('vue')
  const liveOpsPending = ref({ feedback: 0, loaded: false })
  return {
    liveAnnouncements: ref([]),
    liveOpsPending,
    liveFailures: ref({}),
    liveLoading: ref(false),
    liveRefreshSeq: ref(0),
    liveCreateAnnouncement: vi.fn(async () => {}),
    liveUpdateAnnouncement: vi.fn(async () => {}),
    livePublishAnnouncement: vi.fn(async () => {}),
    liveArchiveAnnouncement: vi.fn(async () => {}),
    liveDeleteAnnouncement: vi.fn(async () => {}),
    // 侧栏角标回写（2026-11-01：OpsHub 拉完三域后同步给 live 共享读数）
    setLiveOpsPendingCounts: (part: { feedback?: number | null }) => {
      h.setOpsPending(part)
      if (part.feedback != null) liveOpsPending.value = { ...liveOpsPending.value, feedback: part.feedback, loaded: true }
    },
    loadLiveData: vi.fn(async () => {}),
    timeAgo: () => 'x',
    errMsg: (e: unknown) => (e instanceof Error ? e.message : String(e)),
    shortId: (s: string) => s,
    /* 2026-11-09 默认页签改成「反馈」后 Feedback 会随宿主挂载，它要读这两个页缓存接口
       （此前默认落运营待办、Feedback 不挂载，mock 里没有它们也不会被访问）。 */
    isPageCacheFresh: () => false,
    markPageFetched: vi.fn(),
    /* Feedback 内嵌 Pagination，分页器挂载即读 totalPagesOf。 */
    totalPagesOf: (total: number, pageSize: number) => Math.max(1, Math.ceil(total / Math.max(1, pageSize))),
  }
})
vi.mock('../opsShared', async () => {
  const { ref } = await import('vue')
  return {
    announcementCounts: ref({ rows: 0, published: 0, draft: 0, archived: 0 }),
    segmentPct: () => [],
    // OpsHub 路径四态标签已改走 opsShared 单源映射（原页内私写文案）
    PATH_STATUS_TEXT: { active: '学习中', completed: '已完成', failed: '生成失败', archived: '已下线' },
  }
})
vi.mock('../useConfirm', () => ({ askConfirm: vi.fn(async () => true) }))
vi.mock('@/utils/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import OpsHub from '../OpsHub.vue'
import ServerToolsPanel from '../ServerToolsPanel.vue'
import { liveOpsPending } from '../live'

describe('R2：OpsHub 失败不得伪装成「已清零」', () => {
  beforeEach(() => {
    h.feedbackList.mockReset()
    h.contentStats.mockReset()
    h.outboxDead.mockReset()
    liveOpsPending.value = { feedback: 0, loaded: false }
  })

  it('两个待办域全部失败 → 不渲染 KPI，也不把失败写成 0（页签角标同样隐藏）', async () => {
    h.feedbackList.mockRejectedValue(new Error('后端不可用'))
    h.contentStats.mockRejectedValue(new Error('后端不可用'))
    h.outboxDead.mockRejectedValue(new Error('后端不可用'))

    const w = mount(OpsHub)
    await flushPromises()

    // 护栏（判例 buckets-band.test.ts）：页头状态条已退役，失败不再由整页红基调承载
    expect(w.find('.mk-status').exists(), '本页状态条已退役').toBe(false)
    // 2026-12-05 方案 A：页级 KPI 带整体撤除，失败不再有「—」卡可读；
    // 失败域不得被伪装成 0——对应页签角标直接不渲染。
    expect(w.find('.oh-metrics').exists()).toBe(false)
    expect(w.find('.mk-kpi').exists()).toBe(false)
    expect(w.findAll('.tab__count')).toHaveLength(0)
    expect(w.findAll('.oh-task')).toHaveLength(0)
    expect(w.find('.oh-queue').exists()).toBe(false)
    expect(w.find(`[role="tab"][aria-selected="true"]`).text()).toBe('反馈')

    w.unmount()
  })

  it('两个待办域成功且全为 0 → 无 KPI、无角标，默认落「反馈」页签', async () => {
    // D16：mock 换 live 信封（后端体为 { success, data: [...], pagination: {...} }，pagination 与 data 平级），
    // 旧 mock 的 { data: {}, pagination } 形状与真实不符，会让「解析错位」在任何测试里不可见。
    h.feedbackList.mockResolvedValue({ data: { success: true, data: [], pagination: { total: 0 } } })
    h.contentStats.mockResolvedValue({ data: { data: { byStatus: { failed: 0 } } } })
    h.outboxDead.mockResolvedValue({ data: { data: { deadCount: 0 } } })

    const w = mount(OpsHub)
    await flushPromises()

    expect(w.find('.mk-status').exists(), '本页状态条已退役').toBe(false)
    expect(w.find('.oh-metrics').exists()).toBe(false)
    expect(w.findAll('.tab__count')).toHaveLength(0)
    expect(w.findAll('.oh-task')).toHaveLength(0)
    expect(w.find('.oh-queue').exists()).toBe(false)
    expect(w.find(`[role="tab"][aria-selected="true"]`).text()).toBe('反馈')
    const tabLabels = w.findAll('.tabs .tab').map((t) => t.text())
    expect(tabLabels).toEqual(['反馈', '成就', '公告', '站内通知', '平台方向'])

    w.unmount()
  })

  /* 2026-12-05 用户验收方案 A：页签栏不再被页级读数带顶下去，四个页签顶边一致。
     页签切换走 URL（?tab=），故用带 router 的挂载。 */
  it('任一页签都不渲染读数带，页签栏位置不再随 Tab 变化', async () => {
    h.feedbackList.mockResolvedValue({ data: { success: true, data: [], pagination: { total: 3 } } })
    h.contentStats.mockResolvedValue({ data: { data: { byStatus: { failed: 2 } } } })
    h.outboxDead.mockResolvedValue({ data: { data: { deadCount: 1 } } })

    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/admin/:page?', component: { template: '<div />' } }] })
    for (const t of ['feedback', 'achievements', 'announce', 'inapp']) {
      await router.push(`/admin/ops-hub?tab=${t}`)
      await router.isReady()
      const w = mount(OpsHub, { global: { plugins: [router] } })
      await flushPromises()
      expect(w.find('.oh-metrics').exists(), `${t} 仍渲染读数带`).toBe(false)
      expect(w.find('.tabs').element.previousElementSibling?.classList.contains('mk-pagehead')).toBe(true)
      // 刷新走顶栏：页头动作区不再有第二颗「刷新」
      expect(w.findAll('.mk-pagehead__actions > button').some((b) => b.text().includes('刷新'))).toBe(false)
      w.unmount()
    }
  })

  /* D7/D16 护栏：live 信封下未处理反馈计数必须从 pagination.total 解析，
     2026-12-05 起读数落到「反馈」页签角标（KPI 卡已撤）。 */
  it('未处理反馈 live 信封（data 数组 + pagination 平级）→ 页签角标=10', async () => {
    h.feedbackList.mockResolvedValue({ data: { success: true, data: [{ id: 'f1', status: 'new' }], pagination: { total: 10 } } })
    h.contentStats.mockResolvedValue({ data: { data: { byStatus: { failed: 0 } } } })
    h.outboxDead.mockResolvedValue({ data: { data: { deadCount: 0 } } })

    const w = mount(OpsHub)
    await flushPromises()

    const badge = w.find('#oh-tab-feedback .tab__count')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toBe('10')
    // 2026-11-01：待办读数同步给侧栏角标（角标口径 = 待办件数，不再是已发布公告数）
    expect(h.setOpsPending).toHaveBeenCalledWith(expect.objectContaining({ feedback: 10 }))

    w.unmount()
  })

  /* 2026-12-11 走查：死信从运营待办剔除。它的处置卡在健康中心，健康角标也由
     health.abnormal 里的 runtime-outbox-dead 计入；运营中心页内没有任何死信落点，
     再拉一次只会制造「角标 1、点进去找不到」的悬空待办。 */
  it('运营中心不再拉 outbox 死信，也不向角标回写 dead', async () => {
    h.feedbackList.mockResolvedValue({ data: { success: true, data: [], pagination: { total: 0 } } })
    h.contentStats.mockResolvedValue({ data: { data: { byStatus: { failed: 0 } } } })

    const w = mount(OpsHub)
    await flushPromises()

    expect(h.outboxDead).not.toHaveBeenCalled()
    expect(h.setOpsPending).not.toHaveBeenCalledWith(expect.objectContaining({ dead: expect.anything() }))
    expect(w.findAll('.tab__count')).toHaveLength(0)

    w.unmount()
  })
})

describe('R2：运维工具死信告警随死信卡呈现（状态条已按原型退役）', () => {
  beforeEach(() => {
    h.outboxDead.mockReset()
  })

  it('死信 > 0 → 卡头 warn 徽标计数（而非零定义的 .is-bad；状态条类不再出现）', async () => {
    h.outboxDead.mockResolvedValue({ data: { data: { deadCount: 3, items: [] } } })

    const w = mount(ServerToolsPanel)
    await flushPromises()

    const warn = w.find('.mk-card__head .mk-badge--warn')
    expect(warn.exists(), '死信积压要显式 warn 徽标（迁入死信卡头）').toBe(true)
    expect(warn.text()).toContain('3')
    expect(w.find('.mk-status').exists(), '本面板无状态条').toBe(false)
    // 计数 > 0 但窗口无行：不得落成「全部已送达」健康态
    expect(w.find('.stp-ok').exists()).toBe(false)
    expect(w.text()).toContain('当前窗口没有返回失败记录')
    // 无效类名不得再出现（它曾让告警静默失效）
    expect(w.find('.is-bad').exists()).toBe(false)

    w.unmount()
  })
})
