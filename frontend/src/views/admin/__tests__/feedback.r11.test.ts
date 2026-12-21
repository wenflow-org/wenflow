// @vitest-environment jsdom
/**
 * R11 反馈页低优三项回归（2026-12-21）：
 *  ① 搜索占位词只提真实可搜字段：taskId 是详情里的「任务 ID」，列表没有「任务」列；
 *  ② 「共 N 条」同屏只出现一次（卡头复读已撤，总数由分页器单源承担）；
 *  ③ 列表加载成功前不向宿主上报初始 0（否则运营中心挂载即把侧栏真实待办清掉，角标闪动）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const h = vi.hoisted(() => ({
  list: vi.fn(),
  trend: vi.fn(),
  detail: vi.fn(),
  update: vi.fn(),
  intent: null as null | { statusFilter: string; scene: string },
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
  const { ref, reactive } = await import('vue')
  h.intent = reactive({ statusFilter: '', scene: '' })
  return { isLive: ref(true), intent: h.intent, openSubPage: vi.fn() }
})
vi.mock('../live', () => ({
  errMsg: (e: unknown) => String(e),
  timeAgo: () => '刚刚',
  isPageCacheFresh: () => false,
  markPageFetched: vi.fn(),
  totalPagesOf: (total: number, pageSize: number) => Math.max(1, Math.ceil(total / Math.max(1, pageSize))),
}))
vi.mock('../useEscape', () => ({ useEscape: vi.fn() }))
vi.mock('../useOverlay', () => ({ useOverlay: vi.fn(), useMaskClose: vi.fn() }))
vi.mock('@/utils/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import Feedback from '../Feedback.vue'

type RowInput = Record<string, unknown>
const mkRow = (over: RowInput = {}) => ({
  id: 'fb_row',
  user: { name: '小明', email: 'ming@example.com' },
  rating: 4,
  comment: '这一节的例子太少',
  agentId: 'teaching-agent',
  strategy: 'explain',
  uiType: 'session-report-v1',
  taskId: 'st_task_alpha',
  sessionId: 'sess_alpha',
  status: 'new',
  createdAt: '2026-12-20T08:00:00.000Z',
  ...over,
})

/** 反馈页并发三笔：limit=1000 主列表、status=new 待处理计数、trend。 */
function seed(rows: RowInput[], pending = rows.filter((r) => r.status === 'new').length) {
  h.list.mockImplementation(async (params?: { status?: string }) => {
    if (params?.status === 'new') return { data: { data: rows.slice(0, 1), pagination: { total: pending } } }
    return { data: { data: rows, pagination: { total: rows.length } } }
  })
}

beforeEach(() => {
  h.list.mockReset()
  h.trend.mockReset()
  h.trend.mockResolvedValue({ data: { data: [] } })
  h.detail.mockReset()
  h.detail.mockResolvedValue({ data: { data: {} } })
  h.update.mockReset()
  h.update.mockResolvedValue({ data: { data: {} } })
  h.intent!.statusFilter = ''
})

describe('R11 · 反馈搜索占位词只提真实可搜字段', () => {
  it('占位词写「任务 ID」而不是含糊的「任务」；taskId 可搜、列表没有任务列', async () => {
    seed([
      mkRow({ id: 'fb_a', user: { name: '小明', email: 'ming@example.com' }, comment: '例子太少', taskId: 'st_task_alpha' }),
      mkRow({ id: 'fb_b', user: { name: '小红', email: 'hong@example.com' }, comment: '节奏太快', taskId: 'st_task_beta' }),
      mkRow({ id: 'fb_c', user: { name: '小刚', email: 'gang@example.com' }, comment: '内容清晰', taskId: 'st_task_gamma' }),
    ])
    const w = mount(Feedback)
    await flushPromises()
    const input = w.find('.mk-filter__input')
    const placeholder = input.attributes('placeholder') || ''
    // 含糊的「任务」→ 明确的「任务 ID」；且不把不参与搜索的节点/策略/状态写进占位词
    expect(placeholder).toBe('搜索学习者 / 评论 / 任务 ID')
    expect(placeholder).not.toMatch(/节点|策略|状态/)
    // 列表实际列：没有「任务」列（taskId 只进详情弹窗的「任务 ID」事实格）
    const headers = w.findAll('.fb-table thead th').map((t) => t.text().replace(/\s+/g, ' ').trim())
    expect(headers).toEqual(['学习者', '评分', '评论', '节点', '策略', '状态', '时间', '操作'])
    expect(headers.some((t) => t.includes('任务'))).toBe(false)
    // 占位词里的每一项都是真能搜的：学习者（昵称/邮箱）、评论、任务 ID
    const search = async (kw: string) => {
      await input.setValue(kw)
      return w.findAll('.fb-table tbody tr').map((tr) => tr.text())
    }
    let hits = await search('小刚')
    expect(hits).toHaveLength(1); expect(hits[0]).toContain('小刚')
    hits = await search('hong@example.com')
    expect(hits).toHaveLength(1); expect(hits[0]).toContain('小红')
    hits = await search('节奏太快')
    expect(hits).toHaveLength(1); expect(hits[0]).toContain('小红')
    hits = await search('st_task_beta')
    expect(hits).toHaveLength(1); expect(hits[0]).toContain('小红')
    w.unmount()
  })

  it('详情事实格与列表占位词同口径：写「任务 ID」', async () => {
    seed([mkRow({ id: 'fb_a', taskId: 'st_task_alpha' })])
    const w = mount(Feedback, { global: { stubs: { teleport: true } } })
    await flushPromises()
    await w.findAll('button').find((b) => b.text() === '处理')!.trigger('click')
    await flushPromises()
    const facts = w.find('.mk-facts').text()
    expect(facts).toContain('任务 ID')
    expect(facts).not.toMatch(/任务(?! ID)/)
    w.unmount()
  })
})

describe('R11 ·「共 N 条」同屏只出现一次', () => {
  it('未筛选 2 条：卡头不再复读，分页器「共 2 条」只出现一次', async () => {
    seed([
      mkRow({ id: 'fb_a', user: { name: '小明', email: 'ming@example.com' } }),
      mkRow({ id: 'fb_b', user: { name: '小红', email: 'hong@example.com' } }),
    ])
    const w = mount(Feedback)
    await flushPromises()
    expect(w.text().match(/共 2 条/g)).toHaveLength(1)
    expect(w.find('.mk-card__head .mk-card__meta').exists()).toBe(false)
    expect(w.find('.mk-card__head').text()).not.toContain('共')
    expect(w.find('.mk-pagination__total').text()).toBe('共 2 条 · 第 1 / 1 页')
    w.unmount()
  })

  it('筛选后：分页器只报命中后的条数，卡头不叠服务器总数；差异由「命中 x / y 条」说明', async () => {
    seed([
      mkRow({ id: 'fb_a', user: { name: '小明', email: 'ming@example.com' }, comment: '例子太少' }),
      mkRow({ id: 'fb_b', user: { name: '小红', email: 'hong@example.com' }, comment: '节奏太快' }),
      mkRow({ id: 'fb_c', user: { name: '小刚', email: 'gang@example.com' }, comment: '内容清晰' }),
    ])
    const w = mount(Feedback)
    await flushPromises()
    await w.find('.mk-filter__input').setValue('小刚')
    expect(w.findAll('.fb-table tbody tr')).toHaveLength(1)
    expect(w.find('.mk-pagination__total').text()).toBe('共 1 条 · 第 1 / 1 页')
    expect(w.find('.mk-card__head').text()).toContain('命中 1 / 3 条')
    // 同屏只有分页器的「共 1 条」；加载总数 3 只在「命中 1 / 3 条」里出现
    expect(w.text().match(/共 \d+ 条/g)).toEqual(['共 1 条'])
    w.unmount()
  })
})

describe('R11 · 待处理计数只有真实加载完成才上报', () => {
  it('加载中不 emit 初始 0；列表返回后只 emit 一次真实待处理数', async () => {
    const rows = [mkRow({ id: 'fb_a' }), mkRow({ id: 'fb_b' })]
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    h.list.mockImplementation(async (params?: { status?: string }) => {
      if (params?.status === 'new') return { data: { data: [], pagination: { total: 2 } } }
      await gate
      return { data: { data: rows, pagination: { total: 2 } } }
    })
    const w = mount(Feedback, { props: { embedded: true } })
    await flushPromises()
    // 旧实现 immediate emit(0) 会在这里把宿主已加载的待办数清成 0（侧栏角标闪动）
    expect(w.emitted('count')).toBeUndefined()
    release()
    await flushPromises()
    expect((w.emitted('count') ?? []).map((a) => a[0])).toEqual([2])
    w.unmount()
  })

  it('首载失败不上报假 0；重试成功后才上报真实待处理数', async () => {
    const rows = [mkRow({ id: 'fb_a', status: 'new' })]
    let fail = true
    h.list.mockImplementation(async (params?: { status?: string }) => {
      if (params?.status === 'new') return { data: { data: [], pagination: { total: 1 } } }
      if (fail) throw new Error('boom')
      return { data: { data: rows, pagination: { total: 1 } } }
    })
    const w = mount(Feedback, { props: { embedded: true } })
    await flushPromises()
    expect(w.emitted('count')).toBeUndefined()
    expect(w.text()).toContain('反馈数据加载失败')
    fail = false
    await w.findAll('button').find((b) => b.text() === '重试')!.trigger('click')
    await flushPromises()
    expect((w.emitted('count') ?? []).map((a) => a[0])).toEqual([1])
    w.unmount()
  })
})
