/**
 * 画像 · 故事池（2026-10-24 用户「生成故事做的太简单，故事池设计得太乱」）：
 *  - 生成故事改为弹窗：样本 / 方向 / 数量，数量 N 时依次调用 N 次并带同一方向；
 *  - 列表状态中文化（completed/pending 不再裸透英文）；
 *  - 单选的 radio 圈撤除（只留批量 checkbox + 行底色）；
 *  - 场景诊断从行内折叠区迁进弹窗。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'

const h = vi.hoisted(() => ({
  stories: [] as Record<string, unknown>[],
  draft: vi.fn(async () => ({ data: {} })),
  projectionToken: vi.fn(async () => ({ data: { data: { token: 'pt_test' } } })),
}))

const { apiObject } = vi.hoisted(() => ({
  apiObject: (custom: Record<string, unknown>): Record<string, unknown> =>
    new Proxy(custom, {
      get: (target, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined
        if (prop in target) return (target as Record<string, unknown>)[prop]
        return vi.fn(async () => ({ data: {} }))
      }
    })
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
      profile: { id: 'p1', nickname: '孙浩', storyPool: h.stories },
      userId: 'u1',
      sessions: [],
    })),
    timeAgo: () => '1 天前',
    errMsg: (e: unknown) => String(e),
    refreshLiveVirtuals: vi.fn(),
  }
})
vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: apiObject({
    draftVirtualLearnerStories: h.draft,
    createProjectionToken: h.projectionToken,
  }),
  adminLearnerModelsApi: apiObject({}),
}))

import VirtualProfile from '../VirtualProfile.vue'
import { subPage } from '../store'
import { toast } from '@/utils/toast'

const MkSubTabsStub = defineComponent({
  props: { tabs: { type: Array, default: () => [] }, modelValue: { type: String, default: '' } },
  emits: ['update:modelValue'],
  template: `<div><button v-for="t in tabs" :key="t.key" type="button" class="tab-stub" @click="$emit('update:modelValue', t.key)">{{ t.label }}</button></div>`,
})

async function mountStories() {
  /* mount（非 shallow）：生成/诊断弹窗用 Teleport 挂到 body，shallowMount 会把内容整个桩掉。
     其余子组件按 shallow 的粒度手动桩掉，避免把图表/运行态组件一起拉起来。 */
  const w = mount(VirtualProfile, {
    attachTo: document.body,
    global: {
      stubs: {
        teleport: true,
        MkSubTabs: MkSubTabsStub,
        VirtualLearnerLaunch: { template: '<div />' },
        MkDetailHero: true,
        MkLoading: true,
        MkEmptyState: true,
        MkSkeleton: true,
        MkKpi: true,
        RunStateBadge: true,
        RunStageBar: true,
        MemoryCurve: true,
      },
    },
  })
  await flushPromises()
  await nextTick()
  await flushPromises()
  const storiesTab = w.findAll('.tab-stub').find((b) => b.text().includes('故事池'))
  if (!storiesTab) throw new Error('故事池 tab 未渲染')
  await storiesTab.trigger('click')
  await nextTick()
  return w
}

function buttonByText(w: ReturnType<typeof mount>, text: string) {
  const b = w.findAll('button').find((x) => x.text().trim() === text)
  if (!b) throw new Error(`button not found: ${text}`)
  return b
}

beforeEach(() => {
  h.draft.mockClear()
  ;(toast.success as unknown as ReturnType<typeof vi.fn>).mockClear()
  h.stories = [
    {
      storyId: 's1',
      storyTitle: '永远做不完的理综',
      storyOutline: '二模理综又没做完。',
      status: 'completed',
      misdiagnosis: '以为是熟练度不够，其实是用时策略问题。',
      projection: { formal: { goal: '/learning/goal?gc=1', path: '/learning/path?lp=1', learning: '/learning/task?t=1' } },
    },
    { storyId: 's2', storyTitle: '化学实验题的陷阱', status: 'pending' },
  ]
  subPage.value = { view: 'virtual', id: 'p1', label: '孙浩' }
})

describe('生成故事弹窗', () => {
  it('操作台顺序：视图筛选在左，生成动作在右（2026-10-24 用户）', async () => {
    const w = await mountStories()
    const kids = [...w.find('.vp-toolbar').element.children]
    const filterIdx = kids.findIndex((el) => el.classList.contains('vp-filters'))
    const genIdx = kids.findIndex((el) => el.textContent?.includes('生成故事'))
    expect(filterIdx).toBeGreaterThanOrEqual(0)
    expect(genIdx).toBeGreaterThan(filterIdx)
    w.unmount()
  })

  /* 2026-12-01 走查 Bug：点「运行」后筛选胶囊整排消失、标题变「故事池 · 0」、
     又出现「当前筛选无匹配」——筛选行被 displayStories（筛选结果）而不是池总数控制。
     锁住：筛到 0 时筛选条仍在、标题仍是池总数、空提示是一行内联并能复位。 */
  it('筛选命中 0 时：筛选条不消失，标题仍显示池总数，内联提示可复位', async () => {
    const w = await mountStories()
    const filterRow = w.find('.vp-filters')
    expect(filterRow.exists()).toBe(true)

    const runningPill = filterRow.findAll('button').find((b) => b.text().startsWith('进行中'))
    expect(runningPill, '缺少「进行中」筛选胶囊').toBeTruthy()
    await runningPill!.trigger('click')
    await nextTick()

    expect(w.findAll('.vp-story')).toHaveLength(0)
    // 筛选条还在：用户可以切回「全部」
    expect(w.find('.vp-filters').exists()).toBe(true)
    expect(w.find('.vp-filters').text()).toContain('全部')
    // 标题读池总数，不读筛选结果
    const title = w.findAll('.mk-card__title').find((t) => t.text().startsWith('故事池'))
    expect(title!.text()).toContain('故事池 · 2')
    // 一行内联提示 + 复位链接（不是图标居中的块级空态）
    const empty = w.find('.vp-filter-empty')
    expect(empty.exists()).toBe(true)
    expect(empty.text()).toContain('当前筛选无匹配')
    await empty.find('button').trigger('click')
    await nextTick()
    expect(w.findAll('.vp-story')).toHaveLength(2)
    w.unmount()
  })

  /* 2026-12-01 根因补齐：新会话在 goal/path 阶段 status=created，仍属于「在跑」。
     此前「进行中」只认 status=running，点完运行再筛「进行中」立刻变成 0 条。 */
  it('created 阶段的新会话算「进行中」：计数 1、筛选后仍在列表里', async () => {
    h.stories = [{
      storyId: 's1',
      storyTitle: '刚启动的故事',
      status: 'pending',
      latestRun: { sessionId: 'sess-created', status: 'created', currentStage: 'goal' },
    }]
    const w = await mountStories()
    const runningPill = w.find('.vp-filters').findAll('button').find((b) => b.text().startsWith('进行中'))
    expect(runningPill!.text()).toContain('1')
    await runningPill!.trigger('click')
    await nextTick()
    expect(w.findAll('.vp-story')).toHaveLength(1)
    expect(w.find('.vp-filter-empty').exists()).toBe(false)
    w.unmount()
  })

  it('默认「通用 / 1 个」，可切传统学生、填方向、选 2 个后依次生成', async () => {
    const w = await mountStories()
    await buttonByText(w, '生成故事').trigger('click')
    await nextTick()

    const dialog = w.find('[role="dialog"][aria-label="生成故事"]')
    expect(dialog.exists()).toBe(true)
    await dialog.findAll('[role="radio"]').find((b) => b.text().includes('传统学生'))!.trigger('click')
    await dialog.find('input.mk-field__input').setValue('  化学实验误差分析  ')
    await dialog.findAll('[role="radio"]').find((b) => b.text().includes('2 个'))!.trigger('click')
    await buttonByText(w, '开始生成').trigger('click')
    await flushPromises()

    expect(h.draft).toHaveBeenCalledTimes(2)
    expect(h.draft).toHaveBeenNthCalledWith(1, 'p1', { sampleType: 'student', direction: '化学实验误差分析' })
    expect(toast.success).toHaveBeenCalledWith('已生成 2 个故事')
    expect(w.find('[role="dialog"][aria-label="生成故事"]').exists()).toBe(false)
    w.unmount()
  })

  it('通用 + 不填方向 → 不传空字段', async () => {
    const w = await mountStories()
    await buttonByText(w, '生成故事').trigger('click')
    await nextTick()
    await buttonByText(w, '开始生成').trigger('click')
    await flushPromises()
    expect(h.draft).toHaveBeenCalledWith('p1', undefined)
    w.unmount()
  })
})

describe('故事池列表', () => {
  it('未运行的故事不再挂生命周期同义词徽章（只有行尾一处「未运行」）', async () => {
    const w = await mountStories()
    const badges = w.findAll('.vp-story__meta .mk-badge').map((b) => b.text())
    // 2026-12-05 走查：同一行曾同时出现绿色「✓ 已完成」与「未运行」。
    // 运行态由行尾 RunStateBadge / 「未运行」唯一承载，模板生命周期不再复读。
    expect(badges).toEqual([])
    expect(w.text()).not.toContain('completed')
    expect(w.text()).not.toContain('pending')
    w.unmount()
  })

  it('故事生成失败仍单独出声（运行态说不出来的信息）', async () => {
    h.stories = [{ storyId: 's9', storyTitle: '生成失败的故事', status: 'failed' }]
    const w = await mountStories()
    const badges = w.findAll('.vp-story__meta .mk-badge').map((b) => b.text())
    expect(badges).toContain('生成失败')
    w.unmount()
  })

  it('不再渲染单选圆圈，也没有行内「高级诊断」折叠区', async () => {
    const w = await mountStories()
    expect(w.findAll('.vp-story__radio')).toHaveLength(0)
    expect(w.find('.vp-story__diag').exists()).toBe(false)
    expect(w.text()).not.toContain('高级诊断')
    w.unmount()
  })

  it('场景诊断在 ⋯ 菜单里打开弹窗，含易误诊与原始结构', async () => {
    const w = await mountStories()
    await w.findAll('.vp-story .mk-menu__btn')[0].trigger('click')
    await nextTick()
    const item = w.findAll('.mk-menu__pop .mk-menu__item').find((b) => b.text() === '场景诊断')!
    await item.trigger('click')
    await nextTick()
    const dialog = w.find('[role="dialog"][aria-label="场景诊断"]')
    expect(dialog.exists()).toBe(true)
    expect(dialog.text()).toContain('易误诊')
    expect(dialog.text()).toContain('用时策略问题')
    w.unmount()
  })
})

describe('故事菜单 → 真实前台（2026-10-24 用户「对应的功能无法运行」）', () => {
  async function clickProjectionItem() {
    const w = await mountStories()
    await w.findAll('.vp-story .mk-menu__btn')[0].trigger('click')
    await nextTick()
    const item = w.findAll('.mk-menu__pop .mk-menu__item').find((b) => b.text() === '看真实目标对话')!
    await item.trigger('click')
    return w
  }

  it('先同步开窗再取 token，成功后导航（避免 await 后弹窗被拦截）', async () => {
    const fakeWin = {
      opener: null as unknown,
      document: { title: '', body: { textContent: '' } },
      location: { replace: vi.fn() },
      close: vi.fn(),
    }
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakeWin as unknown as Window)
    h.projectionToken.mockClear()
    const w = await clickProjectionItem()
    // window.open 必须在 await 之前调用，否则浏览器不认作用户手势
    expect(openSpy).toHaveBeenCalledWith('', '_blank')
    await flushPromises()
    expect(h.projectionToken).toHaveBeenCalledWith('p1', { scope: 'dashboard' })
    expect(fakeWin.opener).toBeNull()
    expect(fakeWin.location.replace).toHaveBeenCalledWith('/learning/goal?gc=1')
    openSpy.mockRestore()
    w.unmount()
  })

  it('开窗被拦截 → 直接提示，不再签发 token', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
    h.projectionToken.mockClear()
    ;(toast.error as unknown as ReturnType<typeof vi.fn>).mockClear()
    const w = await clickProjectionItem()
    expect(h.projectionToken).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('拦截'))
    openSpy.mockRestore()
    w.unmount()
  })
})

describe('故事预算与默认运行预算的关系（2026-12-17）', () => {
  it('故事池卡头直接写明：故事单独设置优先，留空按默认预算', async () => {
    const w = await mountStories()
    const rule = w.find('.vp-stories__budget-rule')
    expect(rule.exists()).toBe(true)
    expect(rule.text()).toBe('预算规则：故事单独设置优先，留空按默认预算')
    expect(rule.attributes('title')).toContain('优先于默认运行预算')
    w.unmount()
  })

  it('页签改为「默认预算」，pane 标题与说明回答和故事预算的优先级', async () => {
    const w = await mountStories()
    const budgetTab = w.findAll('.tab-stub').find((b) => b.text().includes('默认预算'))
    expect(budgetTab, '应出现「默认预算」页签').toBeTruthy()
    await budgetTab!.trigger('click')
    await nextTick()
    await flushPromises()
    expect(w.find('.vp-budget-note').text()).toContain('故事池 → 编辑故事')
    expect(w.find('.vp-budget-note').text()).toContain('优先')
    expect(w.find('.vp-budget-note').text()).toContain('留空的字段沿用这里的默认值')
    w.unmount()
  })

  it('编辑故事弹窗：写明本故事单独预算、只对当前故事生效，留空沿用默认运行预算', async () => {
    const w = await mountStories()
    await w.findAll('.vp-story .mk-menu__btn')[0].trigger('click')
    await nextTick()
    const edit = w.findAll('.mk-menu__pop .mk-menu__item').find((b) => b.text() === '编辑')!
    await edit.trigger('click')
    await nextTick()
    await flushPromises()
    const modal = w.find('[role="dialog"][aria-label="编辑故事"]')
    expect(modal.exists()).toBe(true)
    expect(modal.text()).toContain('本故事单独预算')
    expect(modal.text()).toContain('只对当前故事生效，优先于「默认预算」')
    expect(modal.text()).toContain('留空字段沿用默认运行预算')
    expect(modal.text()).toContain('故事可单独覆盖单步重试与单次调用上限')
    w.unmount()
  })
})
