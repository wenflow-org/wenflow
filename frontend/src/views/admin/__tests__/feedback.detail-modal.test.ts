/**
 * 反馈详情：轻量反馈用标准居中弹窗，不再用全高抽屉。
 *
 * 2026-11-29 评审：
 *  ① 抽屉下半截纯白、按钮被推到屏幕底端 → 改 mk-modal，高度随内容；
 *  ② 有用度 / 清晰度 / 难度没填时不再渲染三个「—」的空格子；
 *  ③ 已解决的条目不再挂高亮「标记已解决」，改为「重新打开」（退回待处理）。
 */
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'

const h = vi.hoisted(() => ({
  list: vi.fn(),
  trend: vi.fn(async () => ({ data: { data: [] } })),
  detail: vi.fn(),
  update: vi.fn(async () => ({ data: { data: {} } })),
}))

vi.mock('@/api/adminApi', () => ({
  adminFeedbackApi: {
    list: h.list,
    getTrend: h.trend,
    getDetail: h.detail,
    update: h.update,
  },
}))
vi.mock('../store', async () => {
  const { ref } = await import('vue')
  return {
    isLive: ref(true),
    intent: { statusFilter: '', scene: '' },
    openSubPage: vi.fn(),
  }
})
vi.mock('../live', () => ({
  errMsg: (e: unknown) => String(e),
  timeAgo: () => '1 小时前',
  isPageCacheFresh: () => false,
  markPageFetched: vi.fn(),
  totalPagesOf: (total: number, pageSize: number) => Math.max(1, Math.ceil(total / Math.max(1, pageSize))),
}))
vi.mock('../useEscape', () => ({ useEscape: vi.fn() }))
vi.mock('../useOverlay', () => ({ useOverlay: vi.fn(), useMaskClose: vi.fn() }))
vi.mock('@/utils/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import Feedback from '../Feedback.vue'

describe('反馈列表学习者列', () => {
  it('用全站统一学习者组件：头像 + 昵称，邮箱只进 title 不重复占一行', async () => {
    seed()
    const w = mount(Feedback, { global: { stubs: { teleport: true } } })
    await flushPromises()
    const cell = w.find('tbody tr td')
    expect(cell.find('.mk-learner-cell').exists()).toBe(true)
    expect(cell.find('.mk-ava').exists()).toBe(true)
    expect(cell.text()).toContain('小明')
    expect(cell.text()).not.toContain('ming@example.com')
    expect(cell.find('.mk-learner-cell__name').attributes('title')).toContain('ming@example.com')
    w.unmount()
  })
})

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'fb_0123456789abcdef0123456789abcdef',
  user: { name: '小明', email: 'ming@example.com' },
  rating: 4,
  comment: '这一节的例子太少',
  agentId: '',
  strategy: '',
  status: 'new',
  taskId: '',
  sessionId: '',
  createdAt: '2026-11-29T08:00:00.000Z',
  ...overrides,
})

function seed(overrides: Record<string, unknown> = {}) {
  h.list.mockResolvedValue({ data: { data: [row(overrides)], pagination: { total: 1 } } })
}

async function open(rowOverrides: Record<string, unknown> = {}) {
  seed(rowOverrides)
  h.detail.mockResolvedValue({
    data: {
      data: {
        // 轻反馈：三维可选评分全为空
        helpfulness: null,
        clarity: null,
        difficulty: null,
        difficultyFit: '',
        roundNumber: null,
        suggestions: '',
        confusionPoint: '',
        reasonCodes: [],
        internalNote: '',
      },
    },
  })
  const w = mount(Feedback, { global: { stubs: { teleport: true } } })
  await flushPromises()
  const expectedAction = rowOverrides.status === 'resolved' || rowOverrides.status === 'dismissed' ? '查看' : '处理'
  const action = w.findAll('button').find((b) => b.text() === expectedAction)!
  await action.trigger('click')
  await flushPromises()
  return w
}

describe('反馈详情弹窗', () => {
  it('用标准 mk-modal，不是全高抽屉', async () => {
    const w = await open()
    expect(w.find('.mk-modal').exists()).toBe(true)
    expect(w.find('.mk-modal__panel').exists()).toBe(true)
    expect(w.find('.mk-modal__head').exists()).toBe(true)
    expect(w.find('.mk-modal__foot').exists()).toBe(true)
    expect(w.find('.mk-drawer').exists()).toBe(false)
    expect(w.find('.mk-drawer__panel').exists()).toBe(false)
    w.unmount()
  })

  it('有用度 / 清晰度 / 难度为空：整格隐藏，不留三个「—」', async () => {
    const w = await open()
    const facts = w.find('.mk-facts').text()
    expect(facts).toContain('评分')
    expect(facts).not.toContain('有用度')
    expect(facts).not.toContain('清晰度')
    expect(facts).not.toContain('难度')
    w.unmount()
  })

  it('三项有值时照常展示', async () => {
    seed()
    h.detail.mockResolvedValue({
      data: {
        data: {
          helpfulness: 4,
          clarity: 3,
          difficulty: 5,
          difficultyFit: '',
          roundNumber: null,
          suggestions: '',
          confusionPoint: '',
          reasonCodes: [],
          internalNote: '',
        },
      },
    })
    const w = mount(Feedback, { global: { stubs: { teleport: true } } })
    await flushPromises()
    await w.findAll('button').find((b) => b.text() === '处理')!.trigger('click')
    await flushPromises()
    const facts = w.find('.mk-facts').text()
    expect(facts).toContain('有用度')
    expect(facts).toContain('清晰度')
    expect(facts).toContain('难度')
    w.unmount()
  })

  it('已解决：只留「仅保存备注 / 重新打开」，不再出现忽略与分流', async () => {
    const w = await open({ status: 'resolved' })
    const foot = w.find('.mk-modal__foot').text()
    expect(foot).toContain('重新打开')
    expect(foot).toContain('仅保存备注')
    expect(foot).not.toContain('标记已解决')
    expect(foot).not.toContain('忽略')
    expect(foot).not.toContain('标记已分流')
    const reopen = w.findAll('.mk-modal__foot button').find((b) => b.text() === '重新打开')!
    expect(reopen.classes()).not.toContain('mk-btn--primary')
    w.unmount()
  })

  it('待处理：仍保留主按钮「标记已解决」', async () => {
    const w = await open()
    const resolve = w.findAll('.mk-modal__foot button').find((b) => b.text() === '标记已解决')!
    expect(resolve.classes()).toContain('mk-btn--primary')
    w.unmount()
  })
})

/** 列表接口（GET /admin/feedback）返回的完整详情字段（与详情接口同源） */
const detailFields = {
  helpfulness: 4,
  clarity: 5,
  difficulty: 3,
  difficultyFit: 'appropriate',
  roundNumber: 6,
  suggestions: '多给两个贴近生活的例子',
  confusionPoint: '第三步的推导没跟上',
  reasonCodes: ['need_examples', 'unclear_explanation'],
  internalNote: '待跟进',
}

describe('R10：评分点阵与数值间距 / 弹窗不折行', () => {
  it('列表评分：点阵与数字同处 .fb-rating（inline-flex + gap）', async () => {
    seed()
    const w = mount(Feedback, { global: { stubs: { teleport: true } } })
    await flushPromises()
    const rating = w.find('tbody .fb-rating')
    expect(rating.exists()).toBe(true)
    expect(rating.find('.mk-dots').exists()).toBe(true)
    expect(rating.find('b.mono').text()).toBe('4')
    w.unmount()
  })

  it('弹窗评分事实格：点阵与 4/5 同处 .fb-rating，数值不再单独折行', async () => {
    const w = await open({ rating: 4 })
    const cell = w.findAll('.mk-facts > div').find((d) => d.find('span').text() === '评分')!
    const rating = cell.find('.fb-rating')
    expect(rating.exists()).toBe(true)
    expect(rating.find('.mk-dots').exists()).toBe(true)
    expect(rating.find('b.mono').text()).toBe('4/5')
    w.unmount()
  })
})

describe('R10：反馈弹窗打开即完整展示，不延迟闪字段', () => {
  it('列表已带全量详情：点击打开即完整展示（不等 getDetail）', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    h.detail.mockImplementationOnce(async () => {
      await gate
      return { data: { data: detailFields } }
    })
    seed({ rating: 4, comment: 'nihao —— 讲解挺清晰', agentId: 'teaching-agent', strategy: 'explain', ...detailFields })
    const w = mount(Feedback, { global: { stubs: { teleport: true } } })
    await flushPromises()
    await w.findAll('button').find((b) => b.text() === '处理')!.trigger('click')
    await nextTick()
    const modal = w.find('.fb-modal')
    expect(modal.exists()).toBe(true)
    expect(modal.find('.fb-skeleton').exists()).toBe(false)
    const facts = modal.find('.mk-facts').text()
    expect(facts).toContain('有用度')
    expect(facts).toContain('清晰度')
    expect(facts).toContain('难度')
    expect(modal.text()).toContain('多给两个贴近生活的例子')
    expect(modal.text()).toContain('第三步的推导没跟上')
    expect(modal.find('.fb-pills').text()).toContain('轮次 6')
    expect((modal.find('.fb-note').element as HTMLTextAreaElement).value).toBe('待跟进')
    release()
    await flushPromises()
    w.unmount()
  })

  it('列表未带详情：先骨架占位（不渲染半截字段），详情到达后一次补齐', async () => {
    let release!: () => void
    h.detail.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ data: { data: detailFields } })
    }))
    seed()
    const w = mount(Feedback, { global: { stubs: { teleport: true } } })
    await flushPromises()
    await w.findAll('button').find((b) => b.text() === '处理')!.trigger('click')
    await nextTick()
    expect(w.find('.fb-skeleton').exists()).toBe(true)
    expect(w.find('.fb-skeleton').attributes('aria-label')).toContain('加载中')
    expect(w.find('.mk-facts').exists()).toBe(false)
    expect(w.find('.fb-foot').exists()).toBe(false)
    release()
    await flushPromises()
    expect(w.find('.fb-skeleton').exists()).toBe(false)
    expect(w.find('.mk-facts').text()).toContain('有用度')
    expect((w.find('.fb-note').element as HTMLTextAreaElement).value).toBe('待跟进')
    w.unmount()
  })

  it('详情失败：给出错误态与重试，不把半截壳当详情', async () => {
    h.detail.mockRejectedValueOnce(new Error('boom'))
    seed()
    const w = mount(Feedback, { global: { stubs: { teleport: true } } })
    await flushPromises()
    await w.findAll('button').find((b) => b.text() === '处理')!.trigger('click')
    await flushPromises()
    expect(w.find('.fb-skeleton').exists()).toBe(false)
    expect(w.find('.mk-alert[role="alert"]').text()).toContain('详情加载失败')
    expect(w.find('.mk-facts').exists()).toBe(false)
    h.detail.mockResolvedValueOnce({ data: { data: detailFields } })
    await w.find('.mk-alert__btn').trigger('click')
    await flushPromises()
    expect(w.find('.mk-alert[role="alert"]').exists()).toBe(false)
    expect(w.find('.mk-facts').text()).toContain('有用度')
    w.unmount()
  })

  it('后台详情刷新不覆盖用户正在输入的备注', async () => {
    let release!: () => void
    h.detail.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ data: { data: { ...detailFields, internalNote: '服务端旧值' } } })
    }))
    seed({ ...detailFields, internalNote: '待跟进' })
    const w = mount(Feedback, { global: { stubs: { teleport: true } } })
    await flushPromises()
    await w.findAll('button').find((b) => b.text() === '处理')!.trigger('click')
    await nextTick()
    const note = w.find('.fb-note')
    await note.setValue('我在补充备注')
    release()
    await flushPromises()
    expect((w.find('.fb-note').element as HTMLTextAreaElement).value).toBe('我在补充备注')
    w.unmount()
  })

  it('弹窗保存状态成功：回写列表行、关闭弹窗并联动待处理计数', async () => {
    const w = await open()
    await w.findAll('.mk-modal__foot button').find((b) => b.text() === '忽略')!.trigger('click')
    await flushPromises()
    expect(w.find('.fb-modal').exists()).toBe(false)
    expect(w.find('tbody .mk-badge').text()).toBe('已忽略')
    expect(w.emitted('count')!.flat()).toContain(0)
    w.unmount()
  })
})
