/**
 * 运营中心宿主：页签结构 + URL 口径。
 *
 * 历史：本文件原锁「学习路径构成条只在 ≥2 个非零状态时渲染」（审计 3.4）。
 * 2026-10-26 评审：路径 / 公告两张状态卡的数字与页级读数带同源——两卡撤除。
 * 2026-11-09 用户「运营待办是空壳，直接砍掉」：删掉 todo 页签，反馈成为默认落点。
 * 2026-12-05 用户验收方案 A：页级四张待办 KPI 卡整体撤除（切 Tab 会把页签栏顶下去
 * 近 90px），待办数改挂对应页签角标；原「四卡快捷入口 / 失败卡显 —」用例随之退役。
 * 现在守三件事：
 *  1) 页签只有 反馈 / 成就 / 公告 / 站内通知，默认落在「反馈」；
 *  2) 页签体内不再有行动队列（同一事实只讲一次）；
 *  3) 裸进入 URL 补上 ?tab=feedback&status=new（可刷新/可分享的待处理视图）。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

const h = vi.hoisted(() => ({
  stats: { byStatus: { active: 1, completed: 0, failed: 0, archived: 0 } } as Record<string, unknown>,
  announcements: [] as Array<Record<string, unknown>>,
  liveFailures: {} as Record<string, string>,
  topicRefresh: vi.fn(),
}))

vi.mock('@/api/adminApi', () => ({
  adminFeedbackApi: {
    list: vi.fn(async () => ({ data: { data: [], pagination: { total: 0 } } })),
    /* 默认页签改成「反馈」后 Feedback 挂载会拉 30 天趋势。 */
    getTrend: vi.fn(async () => ({ data: { data: [] } })),
  },
  adminLearningContentApi: { getStats: vi.fn(async () => ({ data: { data: h.stats } })) },
  adminDevtoolsApi: { getOutboxDead: vi.fn(async () => ({ data: { data: { deadCount: 0 } } })) },
}))
vi.mock('../live', async () => {
  const { ref } = await import('vue')
  const liveAnnouncements = ref<Array<Record<string, unknown>>>([])
  const liveFailures = ref<Record<string, string>>({})
  const liveOpsPending = ref({ feedback: 0, loaded: false })
  return {
    timeAgo: () => 'x',
    liveAnnouncements,
    liveOpsPending,
    liveFailures,
    liveLoading: ref(false),
    liveRefreshSeq: ref(0),
    // 侧栏角标回写（2026-11-01：OpsHub 拉完三域后同步给 live 共享读数）
    setLiveOpsPendingCounts: (part: { feedback?: number | null }) => {
      if (part.feedback != null) liveOpsPending.value = { ...liveOpsPending.value, feedback: part.feedback, loaded: true }
    },
    loadLiveData: vi.fn(async () => {}),
    errMsg: (e: unknown) => String(e),
    liveCreateAnnouncement: vi.fn(async () => {}),
    liveUpdateAnnouncement: vi.fn(async () => {}),
    livePublishAnnouncement: vi.fn(async () => {}),
    liveArchiveAnnouncement: vi.fn(async () => {}),
    liveDeleteAnnouncement: vi.fn(async () => {}),
    totalPagesOf: (total: number, pageSize: number) => Math.max(1, Math.ceil(total / Math.max(1, pageSize))),
    isPageCacheFresh: () => false,
    markPageFetched: vi.fn(),
  }
})
vi.mock('../store', async () => {
  const { ref } = await import('vue')
  return { intent: {}, dataSource: ref('live'), isLive: ref(true) }
})
/* 平台方向子页在此文件用轻桩：只验证宿主收到 liveRefreshSeq 时不再调它的 refresh（避免双取数）；
   子页自身消费 liveRefreshSeq 的行为由 topic-packs.page.test.ts 覆盖。 */
vi.mock('../TopicPacks.vue', () => ({
  default: {
    name: 'TopicPacks',
    template: '<div class="topic-stub" />',
    methods: { refresh: h.topicRefresh },
  },
}))

import OpsHub from '../OpsHub.vue'
import Feedback from '../Feedback.vue'
import { liveAnnouncements, liveFailures, liveOpsPending, liveRefreshSeq } from '../live'

beforeEach(() => {
  h.stats = { byStatus: { active: 1, completed: 0, failed: 0, archived: 0 } }
  liveAnnouncements.value = []
  liveFailures.value = {}
  liveOpsPending.value = { feedback: 0, loaded: false }
})

async function mountAt(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
  })
  await router.push(path)
  await router.isReady()
  const w = mount(OpsHub, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router }
}

describe('运营中心：空壳「运营待办」页签下线', () => {
  it('页签只剩 反馈/成就/公告/站内通知，默认落「反馈」并直接渲染反馈面板', async () => {
    const w = mount(OpsHub)
    await flushPromises()

    expect(w.findAll('.tabs .tab').map((t) => t.text())).toEqual(['反馈', '成就', '公告', '站内通知', '平台方向'])
    expect(w.find(`[role="tab"][aria-selected="true"]`).text()).toBe('反馈')
    expect(w.findComponent(Feedback).exists(), '默认页签直接是反馈表').toBe(true)
    // 行动队列（原待办页签）与它的空态/清零行都不存在
    expect(w.find('.oh-queue').exists()).toBe(false)
    expect(w.findAll('.oh-task').length).toBe(0)
    expect(w.find('.oh-queue__empty').exists()).toBe(false)

    w.unmount()
  })

  it('裸进入只定「反馈」页签、不预置筛选；老深链 ?tab=todo 回落「反馈」', async () => {
    const bare = await mountAt('/admin/ops-hub')
    expect(bare.router.currentRoute.value.query.tab).toBe('feedback')
    /* 2026-12-05 走查：不再写 ?status=new。默认预筛会让页面一进来就是蓝激活「待处理」胶囊，
       且待处理为 0 时落成「当前筛选无匹配」异常态。 */
    expect(bare.router.currentRoute.value.query.status).toBeUndefined()
    expect(bare.w.find(`[role="tab"][aria-selected="true"]`).text()).toBe('反馈')
    bare.w.unmount()

    const legacy = await mountAt('/admin/ops-hub?tab=todo')
    expect(legacy.w.find(`[role="tab"][aria-selected="true"]`).text()).toBe('反馈')
    legacy.w.unmount()
  })
})

describe('运营中心：页签切换的 URL 口径', () => {
  it('切页签不带走上一个页签的 ?status=', async () => {
    const { w, router } = await mountAt('/admin/ops-hub?tab=feedback&status=new')
    await flushPromises()
    const tab = w.findAll('.tabs .tab').find((t) => t.text().includes('公告'))!
    await tab.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query.tab).toBe('announce')
    expect(router.currentRoute.value.query.status).toBeUndefined()
    w.unmount()
  })
})

describe('运营中心：平台方向页签的顶栏刷新只由 TopicPacks 自身消费', () => {
  it('liveRefreshSeq 广播时宿主不再经 topicRef.refresh 重复取数', async () => {
    h.topicRefresh.mockClear()
    const { w } = await mountAt('/admin/ops-hub?tab=topic')
    await flushPromises()
    expect(w.find('.topic-stub').exists()).toBe(true)
    liveRefreshSeq.value += 1
    await flushPromises()
    expect(h.topicRefresh, '宿主不得再经 topicRef 触发第二遍平台方向取数').not.toHaveBeenCalled()
    w.unmount()
  })
})

describe('运营中心：页签角标只在有待办时显示', () => {
  it('零待办时所有页签都不渲染角标（数字不再常驻）', async () => {
    const w = mount(OpsHub)
    await flushPromises()

    const tabsText = w.findAll('[role="tab"]').map((t) => t.text()).join(' ')
    expect(tabsText).not.toContain('未加载')
    expect(tabsText).not.toContain('待访问')
    expect(w.findAll('.tab__count')).toHaveLength(0)

    w.unmount()
  })
})
