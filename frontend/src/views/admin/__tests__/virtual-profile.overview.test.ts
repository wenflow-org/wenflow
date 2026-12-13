/**
 * 虚拟学习者概览的针对性调整（2026-10-24 用户「概览也要针对性的优化调整一下」）：
 *  1. 零运行画像：五环全部中性待办（2026-12-01 起不再点亮入口环），卡头不重复状态；
 *  2. 零运行画像：四读数全 0 不冒充「取样过」，按单行紧凑空态渲染；
 *  3. 概览新增「最近运行」卡（故事 / 终态 / 任务 / 回合 / 时长），运行次数不再在画像 kv 里复读。
 * 数据来源：详情接口 sessions + 绑定账号学习者模型 dynamicState.lessonMetrics。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { nextTick } from 'vue'

const stub = vi.hoisted(() => ({
  sessions: [] as Record<string, unknown>[],
  metrics: null as Record<string, number> | null,
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/utils/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('../live', async () => {
  const { ref } = await import('vue')
  return {
    liveRefreshSeq: ref(0),
    liveVirtuals: ref([]),
    liveGetVirtualDetail: vi.fn(async () => ({
      profile: { id: 'p1', nickname: '零运行画像', occupation: '备考生' },
      userId: 'u1',
      sessions: stub.sessions,
    })),
    timeAgo: () => '1 天前',
    errMsg: (e: unknown) => String(e),
  }
})
vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: new Proxy({}, { get: () => vi.fn(async () => ({ data: {} })) }),
  adminLearnerModelsApi: {
    getDetail: vi.fn(async () => ({
      data: {
        data: {
          dynamicState: { lessonMetrics: stub.metrics },
          freshness: { generatedAt: '2026-10-24T01:00:00Z' },
        },
      },
    })),
  },
}))

import VirtualProfile from '../VirtualProfile.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import { subPage } from '../store'

async function mountOverview() {
  const w = shallowMount(VirtualProfile)
  await flushPromises()
  await nextTick()
  await flushPromises()
  await nextTick()
  return w
}

beforeEach(() => {
  subPage.value = { view: 'virtual', id: 'p1', label: '零运行画像' }
  stub.sessions = []
  stub.metrics = null
})

describe('VirtualProfile 概览 · 零运行画像', () => {
  it('四读数全 0 → 空态，不挂 0.0 的条', async () => {
    stub.metrics = { lss: 0, ktl: 0, lf: 0, lsb: 0 }
    const w = await mountOverview()
    expect(w.findAll('.lsm__row')).toHaveLength(0)
    const lesson = w.findAllComponents(MkEmptyState).find((c) => c.props('title') === '暂无学习状态读数')
    expect(lesson, '全 0 读数应渲染空态').toBeTruthy()
    /* 2026-12-05 走查 P1：本页四个空态此前是「四张脸」——有的居中带图标、有的挂 --line 贴左裸字。
       现在统一走默认居中形态（图标 + 标题 + 一句说明），故不再要求说明为空；
       断言锁「统一口径」（有说明、非 --line 贴左形态），而不是某一句具体文案。 */
    expect(lesson!.props('compact')).toBe(true)
    expect(String(lesson!.props('description')).length).toBeGreaterThan(0)
    expect(lesson!.classes()).not.toContain('mk-empty--line')
    w.unmount()
  })

  it('零运行：五环全部中性待办，右栏只留一张「下一步」引导卡（不再叠空「最近运行」）', async () => {
    const w = await mountOverview()
    expect(w.findAll('.loop__step--active')).toHaveLength(0)
    expect(w.findAll('.loop__step--idle')).toHaveLength(5)
    expect(w.findAll('.loop__step--done')).toHaveLength(0)
    expect(w.text()).not.toContain('尚未运行')
    /* 2026-12-06 走查：原先「下一步」+「最近运行」空态并列，同一句「发起实验」复读两次。
       现在无运行记录时只渲染一张引导卡，按钮就近保留。 */
    expect(w.find('.vp-overview__side .mk-card').exists()).toBe(true)
    expect(w.findAll('.vp-overview__side .mk-card')).toHaveLength(1)
    expect(w.find('.vp-next').exists()).toBe(true)
    const empties = w.findAllComponents(MkEmptyState).map((c) => c.props('title'))
    expect(empties).not.toContain('暂无运行记录')
    // 该 fixture 没有 storyPool：没有故事时按钮落到「去故事池」；有故事则是「发起实验」
    expect(w.find('.vp-next button').text()).toBe('去故事池')
    w.unmount()
  })

  it('概览只回答下一步，不再复读画像字段（画像页签有完整字段）', async () => {
    const w = await mountOverview()
    expect(w.find('.vp-next').exists()).toBe(true)
    expect(w.find('.vp-kv').exists()).toBe(false)
    expect(w.find('.vp-lastrun').exists()).toBe(false)
    w.unmount()
  })
})

describe('VirtualProfile 概览 · 有运行的画像', () => {
  beforeEach(() => {
    stub.sessions = [{
      id: 's1',
      status: 'completed',
      createdAt: '2026-10-23T00:00:00Z',
      updatedAt: '2026-10-23T02:00:00Z',
      completedTasks: 3,
      totalTasks: 10,
      roundCount: 7,
      currentStage: 'learn',
      storyContext: { storyId: 'st1', title: '永远做不完的理综' },
    }]
    stub.metrics = { lss: 2.2, ktl: 0.6, lf: 3.3, lsb: -2.7 }
  })

  it('最近运行卡给出故事 / 任务 / 回合 / 时长', async () => {
    const w = await mountOverview()
    expect(w.find('.vp-lastrun__story').text()).toBe('永远做不完的理综')
    const meta = w.find('.vp-lastrun__meta').text()
    expect(meta).toContain('任务 3/10')
    expect(meta).toContain('7 次推进')
    expect(meta).toContain('2 小时')
    w.unmount()
  })

  it('有运行：概览「最近运行」直接给座舱入口（#45：已完成画像没有活跃会话，也不该没入口）', async () => {
    const w = await mountOverview()
    const btn = w.find('.vp-lastrun__cockpit')
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    await nextTick()
    expect(subPage.value?.view).toBe('session')
    expect(subPage.value?.id).toBe('s1')
    w.unmount()
  })

  it('有运行：有真实读数，闭环按当前阶段高亮；指针后未走过的环显示 idle（五轮 P1）', async () => {
    const w = await mountOverview()
    expect(w.findAll('.lsm__cell')).toHaveLength(4)
    // 夹具画像无路径（pathTotal=0）：指针钳制到「路径规划」，其后三环虚线待办
    expect(w.findAll('.loop__step--idle')).toHaveLength(3)
    expect(w.findAll('.loop__step--active')).toHaveLength(1)
    expect(w.text()).not.toContain('尚未运行')
    w.unmount()
  })
})
