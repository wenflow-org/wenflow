/**
 * 「系统工具」并入运营中心 · 迁移护栏（2026-10-16 用户拍板该场景解散并入运营中心）。
 *
 * 原系统工具页（OpsCenter.vue）三个页签（运维工具 / 数据导出 / 会话安全）整体迁入
 * 运营中心宿主（OpsHub）的同名页签；本文件守住三件容易在后续改动中走形的事：
 *  1) 数据导出 = 范围 chips 多选 + 右对齐「开始导出」；无选中时主钮禁用；
 *     后端导出接口不支持时间范围 / JSONL 格式，对应控件不得渲染（不暗示不存在的功能）。
 *  2) 运维工具 = 只剩事件投递失败（死信重发）；批量吞吐已迁「模型与接入」、内容抽检退役、时间推进退役。
 *  3) 运营中心宿主里这三个页签在位；「会话安全」未访问角标显「未加载」（不显 0/—）。
 *
 * 原型 renderOpsCenter（newui index.html 1848-1886）骨架保持不变，只是宿主换了。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

const apiObject = vi.hoisted(() => {
  const ok = <T,>(data: T) => ({ data: { data } })
  return {
    adminDevtoolsApi: {
      getOutboxDead: vi.fn(async () => ok({ deadCount: 0, items: [] })),
      requeueOutboxDead: vi.fn(async () => ok({ requeued: 0 })),
    },
    adminAxios: { get: vi.fn(async () => ({ headers: {}, data: new Blob(['x']) })) },
    adminFeedbackApi: { list: vi.fn(async () => ({ data: { data: { pagination: { total: 0 } } } })) },
    adminLearningContentApi: { getStats: vi.fn(async () => ok({ byStatus: {} })) },
  }
})

vi.mock('@/api/adminApi', async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>()
  return {
    ...orig,
    adminDevtoolsApi: apiObject.adminDevtoolsApi,
    adminAxios: apiObject.adminAxios,
    adminFeedbackApi: apiObject.adminFeedbackApi,
    adminLearningContentApi: apiObject.adminLearningContentApi,
  }
})
vi.mock('../live', async () => {
  const { ref } = await import('vue')
  const liveOpsPending = ref({ feedback: 0, loaded: false })
  return {
    timeAgo: () => 'x',
    liveAnnouncements: ref([]),
    liveOpsPending,
    liveFailures: ref({}),
    liveRefreshSeq: ref(0),
    // 侧栏角标回写（2026-11-01：OpsHub 拉完三域后同步给 live 共享读数）
    setLiveOpsPendingCounts: (part: { feedback?: number | null }) => {
      if (part.feedback != null) liveOpsPending.value = { ...liveOpsPending.value, feedback: part.feedback, loaded: true }
    },
    loadLiveData: vi.fn(async () => {}),
    errMsg: (e: unknown) => String(e),
    shortId: (s: string) => s,
    // 访问与注册（2026-10-27 并入宿主）：深链测试会挂载该面板
    liveApiConfig: ref(null),
    registrationEnabled: ref(null),
    registerIpQuotaEnabled: ref(null),
    registerIpDailyQuota: ref(null),
    liveSaveNetworkPolicy: vi.fn(async () => {}),
    updateRegistrationSetting: vi.fn(async () => {}),
    updateRegisterIpQuotaSetting: vi.fn(async () => {}),
  }
})
vi.mock('../store', async () => {
  const { ref } = await import('vue')
  return { intent: {}, isLive: ref(false) }
})
vi.mock('../useConfirm', () => ({ askConfirm: vi.fn(async () => true) }))
vi.mock('@/utils/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import ServerToolsPanel from '../ServerToolsPanel.vue'
import DataExportPanel from '../DataExportPanel.vue'
import OpsHub from '../OpsHub.vue'
import AccessControl from '../AccessControl.vue'
import { liveOpsPending, liveRefreshSeq } from '../live'
import { toast } from '@/utils/toast'

async function mountWithRouter(component: unknown, route = '/admin/ops-hub') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/:page?', component: { template: '<div/>' } }],
  })
  router.push(route)
  await router.isReady()
  const wrapper = mount(component as never, {
    global: {
      plugins: [router],
      stubs: {
        MkLoading: true,
        MkEmptyState: true,
        SessionSecurity: true,
        Feedback: true,
        OpsAchievements: true,
        Announcements: true,
        Notifications: true,
      },
    },
  })
  await flushPromises()
  return wrapper
}

describe('运维工具面板（原系统工具 Tab1）', () => {
  beforeEach(() => { vi.clearAllMocks(); liveOpsPending.value = { feedback: 0, loaded: false } })

  it('只剩事件投递一张卡；批量吞吐已迁走、内容抽检已退役，零死信显示健康态而不给假动作', async () => {
    const w = await mountWithRouter(ServerToolsPanel)
    const titles = w.findAll('.mk-card__title').map((t) => t.text())
    // 卡名取中性词，状态交给徽标（2026-11-02 评审：健康时标题仍写「失败」与「全部已送达」矛盾）
    expect(titles).toEqual(['事件投递'])
    expect(w.text()).not.toContain('时间推进')
    expect(w.text()).not.toContain('批量吞吐')
    expect(w.text()).not.toContain('内容抽检')
    // 卡片仍保留一句白话说明（这些记录从哪来、点按钮会发生什么），但 2026-11-02 起不再常驻
    // 屏面（「让布局自己说话」），改挂卡题 title；这里断言出口，不再断言那个已删的元素。
    expect(w.find('.mk-card__title').attributes('title')).toContain('第一次投递失败会记在这里')
    // 2026-10-27 重做：0 死信不再渲染禁用重发钮，改健康态摘要 + 刷新出口
    const requeue = w.findAll('button').find((b) => b.text() === '重新发送全部')
    expect(requeue, '零死信不渲染假动作').toBeFalsy()
    expect(w.find('.stp-ok').exists()).toBe(true)
    expect(w.find('.stp-ok').text()).toContain('没有投递失败的事件')
    expect(w.find('.mk-card__head .mk-badge--ok').text()).toContain('全部已送达')
    w.unmount()
  })

  it('有积压：卡头才出现重发主操作，正文给副作用提醒与清单', async () => {
    apiObject.adminDevtoolsApi.getOutboxDead.mockResolvedValueOnce({
      data: {
        data: {
          deadCount: 1,
          items: [
            {
              id: 'dead-1',
              eventType: 'teaching.session.completed',
              userId: 'user-1',
              aggregateId: 'sess-1',
              attemptCount: 3,
              lastError: 'upstream timeout',
              occurredAt: new Date().toISOString()
            }
          ]
        }
      }
    } as never)
    const w = await mountWithRouter(ServerToolsPanel)
    expect(w.find('.mk-card__head .mk-badge--warn').text()).toContain('1 条待重发')
    expect(w.findAll('button').some((b) => b.text() === '重新发送全部')).toBe(true)
    expect(w.find('.stp-warn').text()).toContain('重复副作用')
    expect(w.find('.stp-dead-table').text()).toContain('teaching.session.completed')
    expect(w.find('.stp-ok').exists()).toBe(false)
    w.unmount()
  })
})

describe('数据导出面板（原系统工具 Tab2）', () => {
  beforeEach(() => { vi.clearAllMocks(); liveOpsPending.value = { feedback: 0, loaded: false } })

  it('六张数据表按组平铺为选择卡 + 「开始导出」；无选中时主钮禁用', async () => {
    const w = await mountWithRouter(DataExportPanel)
    const boxes = w.findAll('.exp-item input[type="checkbox"]')
    expect(boxes.length, '六个导出数据表').toBe(6)
    expect(w.findAll('.exp-group')).toHaveLength(3)
    const go = w.findAll('button').find((b) => b.text() === '开始导出')
    expect(go?.attributes('disabled')).toBeDefined()
    await boxes[0]!.setValue(true)
    await boxes[1]!.setValue(true)
    expect(w.findAll('.exp-item.mk-choice--on').map((c) => c.find('.exp-item__title').text())).toEqual(['用户', '教学会话'])
    expect(w.text()).toContain('已选 2 张表')
    const go2 = w.findAll('button').find((b) => b.text() === '开始导出')
    expect(go2?.attributes('disabled')).toBeUndefined()
    // 行数上限归日志组：常驻在该组标题行，不再随勾选与否在底部操作条出现/消失
    const logGroup = w.findAll('.exp-group').find((g) => g.text().includes('日志与审计'))!
    expect(logGroup.find('.exp-limit').exists()).toBe(true)
    const otherGroup = w.findAll('.exp-group').find((g) => g.text().includes('账号与学习'))!
    expect(otherGroup.find('.exp-limit').exists()).toBe(false)
    const logBox = w.findAll('.exp-item input[type="checkbox"]')[4]!
    await logBox.setValue(true)
    expect(w.find('.exp-foot .exp-limit').exists()).toBe(false)
    w.unmount()
  })

  it('后端不支持的导出控件（时间范围输入 / JSONL 格式单选）不渲染', async () => {
    const w = await mountWithRouter(DataExportPanel)
    expect(w.text()).not.toContain('JSONL')
    expect(w.findAll('input[type="datetime-local"], input[placeholder*="时间"]').length).toBe(0)
    w.unmount()
  })

  it('卡头「全选 / 清空」批量选择六张表，导出中禁用', async () => {
    const w = await mountWithRouter(DataExportPanel)
    const all = () => w.find('.exp-all')
    expect(all().text()).toBe('全选')

    await all().trigger('click')
    expect(w.findAll('.exp-item.mk-choice--on')).toHaveLength(6)
    expect(w.text()).toContain('已选 6 张表')
    expect(all().text()).toBe('清空')

    await all().trigger('click')
    expect(w.findAll('.exp-item.mk-choice--on')).toHaveLength(0)
    expect(all().text()).toBe('全选')
    w.unmount()
  })

  it('多表导出：按钮与操作条显示第几张 / 共几张，成功只汇总一条 toast', async () => {
    // jsdom 没有对象 URL 与真实下载
    ;(URL as unknown as { createObjectURL: unknown }).createObjectURL = vi.fn(() => 'blob:x')
    ;(URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn()
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    let releaseFirst!: (v: { headers: Record<string, string>; data: Blob }) => void
    apiObject.adminAxios.get.mockImplementationOnce(
      () => new Promise<{ headers: Record<string, string>; data: Blob }>((resolve) => { releaseFirst = resolve }),
    )

    const w = await mountWithRouter(DataExportPanel)
    await w.find('.exp-all').trigger('click')
    await w.findAll('button').find((b) => b.text() === '开始导出')!.trigger('click')
    await flushPromises()

    // 第一张（用户）在途：按钮与操作条同时报进度，勾选被锁
    expect(w.find('.exp-go').text()).toBe('导出中 1/6…')
    expect(w.find('.exp-hint').text()).toBe('正在导出：用户（1 / 6）')
    expect(w.find('.exp-all').attributes('disabled')).toBeDefined()
    expect(w.findAll('.exp-item input[type="checkbox"]')[0]!.attributes('disabled')).toBeDefined()

    releaseFirst({ headers: {}, data: new Blob(['x']) })
    await flushPromises()

    expect(apiObject.adminAxios.get).toHaveBeenCalledTimes(6)
    // 六次逐表成功合并成一条汇总，不再刷屏
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('已导出 6 个 CSV 文件，已开始下载')
    expect(w.find('.exp-go').text()).toBe('开始导出')
    expect(w.find('.exp-hint').text()).toBe('已选 6 张表')
    anchorClick.mockRestore()
    w.unmount()
  })
})

describe('运营中心宿主：只剩内容运营四页签', () => {
  beforeEach(() => { vi.clearAllMocks(); liveOpsPending.value = { feedback: 0, loaded: false } })

  it('四个系统页签已迁出（2026-11-01 → 系统设置）；空壳「运营待办」也已下线（2026-11-09）', async () => {
    const w = await mountWithRouter(OpsHub)
    const tabs = w.findAll('.tabs .tab').map((t) => t.text())
    expect(tabs).toEqual(['反馈', '成就', '公告', '站内通知', '平台方向'])
    // 零待办时页签不挂角标（2026-12-05 方案 A：有值才显示）
    expect(w.findAll('.tab__count')).toHaveLength(0)
    expect(w.find('.mk-status').exists(), '宿主无状态条（信息各归其位）').toBe(false)
    w.unmount()
  })

  it('旧 ?tab=access 不再在本页挂载访问与注册面板（改投在路由层）', async () => {
    /* OpsHub 自己的 watch 会把不认识的 tab 静默回落到默认页签（feedback）；
       真正的改投见 router/__tests__/admin-routes.test.ts。这里只锁「本页不再有这些面板」。 */
    const w = await mountWithRouter(OpsHub, '/admin/ops-hub?tab=access')
    expect(w.findComponent(AccessControl).exists()).toBe(false)
    expect(w.find('#oh-panel-access').exists()).toBe(false)
    w.unmount()
  })

  it('四个页签统一无页级 KPI，页签栏紧贴页头（切 Tab 不产生垂直位移）', async () => {
    for (const t of ['feedback', 'achievements', 'announce', 'inapp']) {
      const w = await mountWithRouter(OpsHub, `/admin/ops-hub?tab=${t}`)
      expect(w.find('.oh-metrics').exists(), `${t} 仍渲染 KPI 读数带`).toBe(false)
      expect(w.find('.mk-kpi').exists(), `${t} 仍渲染 KPI 卡`).toBe(false)
      // 结构护栏：页签栏前一个兄弟就是页头，中间没有可增减的读数带
      const tabs = w.find('.tabs')
      expect(tabs.exists()).toBe(true)
      expect(tabs.element.previousElementSibling?.classList.contains('mk-pagehead')).toBe(true)
      w.unmount()
    }
  })

  it('待处理反馈以轻量角标挂在「反馈」页签，零值隐藏；顶栏广播仍刷新待办域', async () => {
    apiObject.adminFeedbackApi.list.mockResolvedValueOnce({
      data: { data: [], pagination: { total: 2 } },
    } as never)
    const w = await mountWithRouter(OpsHub, '/admin/ops-hub?tab=feedback')
    const count = w.find('#oh-tab-feedback .tab__count')
    expect(count.exists()).toBe(true)
    expect(count.text()).toBe('2')

    const before = apiObject.adminFeedbackApi.list.mock.calls.length
    liveRefreshSeq.value += 1
    await flushPromises()
    expect(apiObject.adminFeedbackApi.list.mock.calls.length).toBeGreaterThan(before)
    // 失败路径已不属于运营中心待办：刷新不再拉 learning-content/stats（否则侧栏角标会多出无落点的 1）
    expect(apiObject.adminLearningContentApi.getStats).not.toHaveBeenCalled()
    w.unmount()
  })
})
