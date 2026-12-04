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
  const action = w.findAll('button').find((b) => b.text() === '处理')!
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
