/**
 * 平台方向页（运营中心 → 平台方向）组件级回归。
 *
 * 此前只有 OpsHub 页签存在性断言，页签内部（列表、弹层、资料面板、验课展示、导入导出）
 * 一行测试都没有。这里守运营真正会走的几条路：
 *  1) 列表：状态一格两行（生命周期 + 对学习者的效果）、资料份数读对，点行进方向工作台；
 *  2) 空态与失败态：不把「加载失败」写成「还没有方向」；
 *  3) 主方向：页面只围绕一个主方向组织——进页面直接落在它的工作台上，
 *     其余方向收在「全部方向」列表里（工作区顶栏一键返回）；配置缺失或失效时要如实报出来；
 *  4) 工作台：页头一处放状态与入口开关；三个分区页签（资料池 / 验课 / 范围与入口）；
 *     草稿有上线检查；导出 / 删除收在页头 ⋯ 菜单；
 *  5) 新建弹层：必填校验拦住空名称，成功提交后刷新列表；
 *  6) 资料面板：三源切换与来源标注，上传结果按 failed 分流提示；
 *  7) 验课：启动后展示摘要，失败如实展示不伪装成已完成。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  stats: vi.fn(),
  sourceCapabilities: vi.fn(),
  detail: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  materials: vi.fn(),
  uploadMaterials: vi.fn(),
  syncLocalDir: vi.fn(),
  syncMcp: vi.fn(),
  reorderMaterials: vi.fn(),
  reindex: vi.fn(),
  sessions: vi.fn(),
  validations: vi.fn(),
  validationRun: vi.fn(),
  startValidation: vi.fn(),
  exportPack: vi.fn(),
  importPack: vi.fn(),
  setAccessCode: vi.fn(),
  remove: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  confirm: vi.fn(),
}))

vi.mock('@/api/adminApi', () => ({
  adminTopicPacksApi: {
    list: mocks.list,
    stats: mocks.stats,
    sourceCapabilities: mocks.sourceCapabilities,
    detail: mocks.detail,
    create: mocks.create,
    update: mocks.update,
    materials: mocks.materials,
    uploadMaterials: mocks.uploadMaterials,
    syncLocalDir: mocks.syncLocalDir,
    syncMcp: mocks.syncMcp,
    reorderMaterials: mocks.reorderMaterials,
    reindex: mocks.reindex,
    sessions: mocks.sessions,
    validations: mocks.validations,
    validationRun: mocks.validationRun,
    startValidation: mocks.startValidation,
    exportPack: mocks.exportPack,
    importPack: mocks.importPack,
    setAccessCode: mocks.setAccessCode,
    remove: mocks.remove,
  },
}))

vi.mock('@/utils/toast', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}))

vi.mock('../useConfirm', () => ({
  askConfirm: mocks.confirm,
  doneConfirm: vi.fn(),
  failConfirm: vi.fn(),
}))

vi.mock('../live', async () => {
  const { ref } = await import('vue')
  return {
    liveRefreshSeq: ref(0),
    // Pagination 依赖：不 mock 会抛 "No totalPagesOf export"（页内分页器每次渲染都调）
    totalPagesOf: (total: number, pageSize: number) => Math.max(1, Math.ceil((total || 0) / Math.max(1, pageSize || 1))),
  }
})

import TopicPacks from '../TopicPacks.vue'
import { liveRefreshSeq } from '../live'

const PACK = {
  id: 'pack-1',
  slug: 'quadratic',
  title: '二次函数方向',
  summary: null,
  audience: '初三学生',
  status: 'active',
  entryEnabled: true,
  materialCount: 9,
  lastSyncedAt: '2026-12-07T08:00:00.000Z',
  updatedAt: '2026-12-07T09:00:00.000Z',
}

function primeList(items: unknown[] = [PACK], total = items.length) {
  mocks.list.mockResolvedValue({ data: { data: { items, pagination: { total } } } })
}

beforeEach(() => {
  vi.clearAllMocks()
  primeList()
  mocks.stats.mockResolvedValue({ data: { data: { total: 1, active: 1, entryOpen: 1, materialTotal: 9 } } })
  mocks.sourceCapabilities.mockResolvedValue({ data: { data: { upload: true, localDir: false, mcp: true } } })
  mocks.detail.mockResolvedValue({ data: { data: { ...PACK, scopeInclude: ['图像'], scopeExclude: ['竞赛题'], hasAccessCode: false } } })
  mocks.materials.mockResolvedValue({ data: { data: { items: [] } } })
  mocks.sessions.mockResolvedValue({ data: { data: { total: 0, withPath: 0 } } })
  mocks.validations.mockResolvedValue({ data: { data: [] } })
})

async function mountPage() {
  const wrapper = mount(TopicPacks, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

/** 没配主方向时页面落在列表：点第一行进工作台。 */
async function openFirstRow(w: ReturnType<typeof mount>) {
  await w.find('.tp-row').trigger('click')
  await flushPromises()
}

function buttonByText(w: ReturnType<typeof mount>, text: string) {
  return w.findAll('button').find((b) => (b.text() || '').includes(text))
}

/** 切到工作台的某个分区页签。进工作台默认落在资料池，验课和入口要切过去才渲染。 */
async function openTab(w: ReturnType<typeof mount>, label: '资料池' | '验课' | '范围与入口') {
  const tab = w.findAll('[role="tab"]').find((t) => (t.text() || '').startsWith(label))
  expect(tab, `分区页签「${label}」存在`).toBeTruthy()
  await tab!.trigger('click')
  await flushPromises()
}

/** 当前展开的分区面板（role=tabpanel）的 aria-labelledby 指向哪个页签。 */
function activePanel(w: ReturnType<typeof mount>) {
  return w.find('[role="tabpanel"]').attributes('aria-labelledby') || ''
}

/** 打开页头的 ⋯ 菜单：导出 / 删除收在里面，不点开不渲染。 */
async function openMore(w: ReturnType<typeof mount>) {
  await w.find('.tp-more .mk-menu__btn').trigger('click')
  await flushPromises()
}

describe('方向列表', () => {
  it('渲染方向行：标题/slug/受众/份数/状态/入口都读自接口', async () => {
    const w = await mountPage()
    const row = w.find('.tp-row')
    expect(row.exists()).toBe(true)
    const text = row.text()
    expect(text).toContain('二次函数方向')
    expect(text).toContain('quadratic')
    expect(text).toContain('初三学生')
    expect(text).toContain('9 份')
    expect(text).toContain('启用')
    expect(text).toContain('已开放')
    w.unmount()
  })

  it('受众缺失显示占位而不到处留空', async () => {
    primeList([{ ...PACK, audience: null }])
    const w = await mountPage()
    expect(w.find('.tp-row .mk-na').exists()).toBe(true)
    w.unmount()
  })

  it('状态格第二行与页头开关同口径：方向没启用时，开关开着也不写成「已开放」', async () => {
    // 下线后入口立即失效；原先只看开关，已下线的方向还显示「已开放」
    primeList([
      { ...PACK, id: 'pack-2', slug: 'archived', title: '已下线的方向', status: 'archived' },
      { ...PACK, id: 'pack-3', slug: 'drafting', title: '草稿方向', status: 'draft' },
    ], 2)
    const w = await mountPage()
    const states = w.findAll('.tp-row .tp-row__state').map((cell) => cell.text())
    expect(states).toHaveLength(2)
    for (const state of states) expect(state).toContain('开着但未生效')
    expect(w.text()).not.toContain('已开放')
    w.unmount()
  })

  it('状态格一格读完生命周期与效果：已启用未开放、已下线失效、主方向全平台生效', async () => {
    mocks.stats.mockResolvedValue({ data: { data: { total: 3, active: 2, entryOpen: 1, materialTotal: 9, defaultTopicSlug: '' } } })
    primeList([
      { ...PACK, id: 'p-open', slug: 'open', title: '开放中', status: 'active', entryEnabled: true },
      { ...PACK, id: 'p-closed', slug: 'closed', title: '没开放', status: 'active', entryEnabled: false },
      { ...PACK, id: 'p-dead', slug: 'dead', title: '已下线且没开', status: 'archived', entryEnabled: false },
    ], 3)
    const w = await mountPage()
    const states = w.findAll('.tp-row .tp-row__state').map((cell) => cell.text())
    expect(states[0]).toBe('已启用链接已开放')
    expect(states[1]).toBe('已启用未开放')
    expect(states[2]).toBe('已下线已失效')
    w.unmount()
  })

  it('列表不再有「最近同步」列，行尾有箭头示意可点', async () => {
    const w = await mountPage()
    const heads = w.findAll('thead th').map((th) => th.text())
    expect(heads).toEqual(['方向', '受众', '资料', '状态', '更新时间', ''])
    expect(w.find('.tp-row .tp-col-go').text()).toBe('›')
    w.unmount()
  })

  it('列表卡头不再显示「共…已启用…有入口」汇总，页面不渲染页级读数带', async () => {
    // 2026-12-17 用户：平台方向列表头的「共 N 个 · 已启用 N · 有入口 N」描述不要了
    const w = await mountPage()
    expect(w.find('.mk-kpi-grid').exists()).toBe(false)
    expect(w.find('.mk-card__head .mk-card__meta').exists()).toBe(false)
    expect(w.find('.mk-card__head').text()).not.toContain('有入口')
    expect(w.find('.mk-card__head').text()).not.toContain('已启用')
    w.unmount()
  })

  it('空列表显示起步引导，而不是错误态或空表格', async () => {
    primeList([], 0)
    const w = await mountPage()
    expect(w.find('.tp-start').exists()).toBe(true)
    expect(w.text()).toContain('从一个方向开始')
    expect(w.text()).toContain('一个方向包含')
    expect(w.text()).toContain('最多 100 份')
    expect(w.text()).not.toContain('最多 12 份')
    expect(w.find('.mk-card--fill').exists()).toBe(false)
    expect(w.text()).not.toContain('方向加载失败')
    w.unmount()
  })

  it('空态只保留一个「新建方向」出口：页头、卡头、主方向提示不重复给', async () => {
    primeList([], 0)
    mocks.stats.mockResolvedValue({ data: { data: { total: 0, active: 0, entryOpen: 0, materialTotal: 0, defaultTopicSlug: '' } } })
    for (const embedded of [false, true]) {
      const w = mount(TopicPacks, { attachTo: document.body, props: { embedded } })
      await flushPromises()
      const createButtons = w.findAll('button').filter((b) => b.text().trim() === '新建方向')
      expect(createButtons, embedded ? '嵌入运营中心' : '独立页').toHaveLength(1)
      expect(createButtons[0].classes()).toContain('tp-start__cta')
      // 独立页的导入在页头；嵌入态没有页头，导入由起步引导给
      expect(w.findAll('button').filter((b) => b.text().trim() === '导入方向')).toHaveLength(1)
      w.unmount()
    }
  })

  it('列表接口失败显示失败态，不伪装成空列表', async () => {
    mocks.list.mockRejectedValue(new Error('boom'))
    const w = await mountPage()
    expect(w.text()).toContain('方向加载失败')
    expect(w.text()).not.toContain('还没有方向')
    w.unmount()
  })

  it('点行进方向工作台并拉详情，列表让位', async () => {
    const w = await mountPage()
    await w.find('.tp-row').trigger('click')
    await flushPromises()
    expect(mocks.detail).toHaveBeenCalledWith('pack-1')
    expect(w.find('.tp-workspace').exists()).toBe(true)
    expect(w.find('.tp-row').exists()).toBe(false)
    w.unmount()
  })
})

describe('主方向（页面只围绕一个方向组织）', () => {
  const OTHER = { ...PACK, id: 'pack-2', slug: 'other', title: '另一个方向' }

  function primeStats(defaultTopicSlug?: string) {
    mocks.stats.mockResolvedValue({
      data: { data: { total: 1, active: 1, entryOpen: 1, materialTotal: 9, defaultTopicSlug } },
    })
  }

  /** 详情按 id 返回：主方向和其它方向各有各的 slug，才测得出「回到主方向」。 */
  function primeDetailById() {
    mocks.detail.mockImplementation(async (id: string) => ({
      data: {
        data: {
          ...(id === 'pack-1' ? PACK : OTHER),
          scopeInclude: ['图像'],
          scopeExclude: ['竞赛题'],
          hasAccessCode: false,
        },
      },
    }))
  }

  it('配了主方向：进页面直接落在它的工作台上，不用去列表里找', async () => {
    primeStats('quadratic')
    const w = await mountPage()
    expect(mocks.detail).toHaveBeenCalledWith('pack-1')
    expect(w.find('.tp-workspace').exists()).toBe(true)
    expect(w.find('.tp-workspace .mk-hero__title').text()).toBe('二次函数方向')
    expect(w.find('.tp-workspace .mk-hero__pills').text()).toContain('主方向')
    expect(w.find('.tp-row').exists()).toBe(false)
    w.unmount()
  })

  it('工作台页头讲这个方向自己：状态/入口/资料/最近验课', async () => {
    primeStats('quadratic')
    const w = await mountPage()
    expect(w.find('.mk-kpi-grid').exists()).toBe(false)
    const hero = w.find('.tp-workspace .mk-hero').text()
    expect(hero).toContain('启用')
    expect(hero).toContain('已开放')
    expect(hero).toContain('9 / 100')
    expect(hero).toContain('最近验课')
    w.unmount()
  })

  it('读数回来前不停在列表上，也不闪「还没有设置主方向」', async () => {
    primeStats('quadratic')
    const w = mount(TopicPacks, { attachTo: document.body })
    expect(w.find('.tp-row').exists()).toBe(false)
    expect(w.find('.tp-mainbar').exists()).toBe(false)
    expect(w.find('.tp-start').exists()).toBe(false)
    await flushPromises()
    expect(w.find('.tp-workspace').exists()).toBe(true)
    expect(w.text()).not.toContain('从一个方向开始')
    w.unmount()
  })

  it('未配主方向：列表上只露一条细状态，部署配置名收进折叠说明，列表照常可用', async () => {
    const w = await mountPage()
    const note = w.find('.tp-mainbar')
    expect(note.exists()).toBe(true)
    // 运营首屏不再直接暴露环境变量名
    expect(note.find('.tp-mainbar__none').text()).toBe('未设置')
    expect(note.find('.tp-mainbar__desc').text()).toBe('学习者端暂不启用方向')
    expect(note.find('.tp-mainbar__none').text()).not.toContain('DEFAULT_TOPIC_PACK_SLUG')
    const help = note.find('.tp-main-help')
    expect(help.exists()).toBe(true)
    expect(help.attributes('open')).toBeUndefined()
    expect(help.find('summary').text()).toBe('如何设置')
    expect(help.text()).toContain('DEFAULT_TOPIC_PACK_SLUG')
    expect(w.find('.tp-row').exists()).toBe(true)
    w.unmount()
  })

  it('主方向配置指向不存在的方向：明确报出来并停在列表', async () => {
    primeStats('ghost')
    const w = await mountPage()
    const alert = w.find('[role="alert"]')
    expect(alert.exists()).toBe(true)
    expect(alert.text()).toContain('ghost')
    expect(alert.text()).toContain('没有找到这个方向')
    expect(mocks.detail).not.toHaveBeenCalled()
    expect(w.find('.tp-row').exists()).toBe(true)
    w.unmount()
  })

  it('标识只是前缀相同的另一个方向，不会被当成主方向打开', async () => {
    // 列表接口的关键字是包含匹配：quadrati 也能搜出 quadratic，必须再核一次完整 slug
    primeStats('quadrati')
    const w = await mountPage()
    expect(mocks.detail).not.toHaveBeenCalled()
    expect(w.find('[role="alert"]').text()).toContain('没有找到这个方向')
    w.unmount()
  })

  it('读数接口失败：说明无法确定主方向，列表照常可用', async () => {
    mocks.stats.mockRejectedValue(new Error('boom'))
    const w = await mountPage()
    expect(w.find('[role="alert"]').text()).toContain('无法确定主方向')
    // 卡头不再显示「共…已启用…有入口」汇总，读数失败也不会把 0 写成正常读数
    expect(w.find('.mk-card__head .mk-card__meta').exists()).toBe(false)
    expect(w.find('.tp-row').exists()).toBe(true)
    w.unmount()
  })

  it('页头点明这是主方向；生效范围的解释挂悬停，入口卡标「全平台生效」', async () => {
    primeStats('quadratic')
    const w = await mountPage()
    expect(w.find('.tp-workspace .mk-hero__pills').text()).toContain('主方向')
    // 页名下面不放解释句：身份行只写标识和身份，说明在开关的悬停提示里
    expect(w.find('.tp-workspace .mk-hero__sub').text()).toBe('quadratic · 主方向')
    expect(w.find('.tp-workspace .mk-hero__actions [role="switch"]').attributes('title')).toContain('学习者新发起的会话都归到这个方向')
    // 入口在「范围与入口」分区，默认不展开
    expect(w.find('.mk-card[aria-label="入口"]').exists()).toBe(false)
    await openTab(w, '范围与入口')
    expect(activePanel(w)).toBe('tp-section-tab-scope')
    expect(w.find('.mk-card[aria-label="入口"] .mk-card__meta').text()).toBe('全平台生效')
    // 主方向不需要口令，说明里不写「链接必须自带口令」
    expect(w.find('.tp-entry .tp-source__hint').text()).toContain('主方向不需要口令')
    w.unmount()
  })

  it('主方向上已设口令：说明它拦不住任何人', async () => {
    primeStats('quadratic')
    mocks.detail.mockResolvedValue({ data: { data: { ...PACK, scopeInclude: [], scopeExclude: [], hasAccessCode: true } } })
    const w = await mountPage()
    await openTab(w, '范围与入口')
    const hint = w.find('.tp-entry .tp-source__hint').text()
    expect(hint).toContain('口令拦不住任何人')
    expect(hint).not.toContain('必须自带')
    w.unmount()
  })

  it('其它方向设了口令：链接仍必须自带口令', async () => {
    primeStats('quadratic')
    mocks.detail.mockImplementation(async (id: string) => ({
      data: { data: { ...(id === 'pack-1' ? PACK : OTHER), scopeInclude: [], scopeExclude: [], hasAccessCode: true } },
    }))
    primeList([PACK, OTHER], 2)
    const w = await mountPage()

    await buttonByText(w, '全部方向')!.trigger('click')
    await flushPromises()
    await w.findAll('.tp-row')[1].trigger('click')
    await flushPromises()
    await openTab(w, '范围与入口')
    const hint = w.find('.tp-entry .tp-source__hint').text()
    expect(hint).toContain('必须自带')
    expect(hint).not.toContain('主方向')
    w.unmount()
  })

  it('页头的开关是总开关：主方向标「对全平台学习者生效」，入口卡里不再有第二个开关', async () => {
    primeStats('quadratic')
    const w = await mountPage()
    const sw = w.find('.tp-workspace .mk-hero__actions [role="switch"]')
    expect(sw.exists()).toBe(true)
    expect(sw.attributes('aria-checked')).toBe('true')
    expect(sw.text()).toContain('对全平台学习者生效')
    expect(sw.text()).toContain('已开放')
    expect(w.find('.tp-entry input[type="checkbox"]').exists()).toBe(false)
    w.unmount()
  })

  it('关闭主方向先确认，并说明只影响新会话；取消确认不发请求', async () => {
    primeStats('quadratic')
    mocks.update.mockResolvedValue({ data: { success: true } })
    mocks.confirm.mockResolvedValue(false)
    const w = await mountPage()
    const sw = () => w.find('.tp-workspace .mk-hero__actions [role="switch"]')

    await sw().trigger('click')
    await flushPromises()
    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    const options = mocks.confirm.mock.calls[0]?.[0] as { message: string }
    expect(options.message).toContain('新发起的会话')
    expect(options.message).toContain('已经开始的会话不受影响')
    expect(mocks.update).not.toHaveBeenCalled()

    mocks.confirm.mockResolvedValue(true)
    await sw().trigger('click')
    await flushPromises()
    expect(mocks.update).toHaveBeenCalledWith('pack-1', { entryEnabled: false })
    w.unmount()
  })

  it('开启总开关不用确认', async () => {
    primeStats('quadratic')
    mocks.update.mockResolvedValue({ data: { success: true } })
    mocks.detail.mockResolvedValue({ data: { data: { ...PACK, entryEnabled: false, scopeInclude: [], scopeExclude: [], hasAccessCode: false } } })
    const w = await mountPage()
    const sw = w.find('.tp-workspace .mk-hero__actions [role="switch"]')
    expect(sw.attributes('aria-checked')).toBe('false')
    await sw.trigger('click')
    await flushPromises()
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledWith('pack-1', { entryEnabled: true })
    w.unmount()
  })

  it('方向没启用时开关打不开；开着也不生效，状态词如实写', async () => {
    primeStats('quadratic')
    mocks.detail.mockResolvedValue({ data: { data: { ...PACK, status: 'draft', entryEnabled: false, scopeInclude: [], scopeExclude: [], hasAccessCode: false } } })
    const w = await mountPage()
    const sw = w.find('.tp-workspace .mk-hero__actions [role="switch"]')
    expect(sw.attributes('disabled')).toBeDefined()
    await sw.trigger('click')
    expect(mocks.update).not.toHaveBeenCalled()

    mocks.detail.mockResolvedValue({ data: { data: { ...PACK, status: 'draft', entryEnabled: true, scopeInclude: [], scopeExclude: [], hasAccessCode: false } } })
    await w.vm.$nextTick()
    w.unmount()
    const w2 = await mountPage()
    const sw2 = w2.find('.tp-workspace .mk-hero__actions [role="switch"]')
    expect(sw2.attributes('aria-checked')).toBe('true')
    expect(sw2.text()).toContain('开着但未生效')
    w2.unmount()
  })

  it('从「全部方向」点开其它方向：页头说明只对专属链接生效，并能回到主方向', async () => {
    primeStats('quadratic')
    primeDetailById()
    primeList([PACK, OTHER], 2)
    const w = await mountPage()

    await buttonByText(w, '全部方向')!.trigger('click')
    await flushPromises()
    // 列表里主方向带标记
    expect(w.findAll('.tp-row')[0].text()).toContain('主方向')

    await w.findAll('.tp-row')[1].trigger('click')
    await flushPromises()
    expect(mocks.detail).toHaveBeenLastCalledWith('pack-2')
    expect(w.find('.tp-workspace .mk-hero__pills').text()).not.toContain('主方向')
    expect(w.find('.tp-workspace .mk-hero__sub').text()).toBe('other · 仅专属链接')
    expect(w.find('.tp-workspace .mk-hero__actions [role="switch"]').text()).toContain('通过专属链接开放')
    await openTab(w, '范围与入口')
    expect(w.find('.mk-card[aria-label="入口"] .mk-card__meta').text()).toBe('仅专属链接')

    await buttonByText(w, '回到主方向')!.trigger('click')
    await flushPromises()
    expect(mocks.detail).toHaveBeenLastCalledWith('pack-1')
    expect(w.find('.tp-workspace .mk-hero__pills').text()).toContain('主方向')
    // 换了一个方向：分区回到资料池，不把上一个方向停留的分区带过来
    expect(activePanel(w)).toBe('tp-section-tab-materials')
    w.unmount()
  })

  it('工作区顶栏的「全部方向」回列表；点行再进来照常', async () => {
    primeStats('quadratic')
    const w = await mountPage()
    const back = buttonByText(w, '全部方向')!
    expect(back.text()).toContain('1')
    await back.trigger('click')
    await flushPromises()
    expect(w.find('.tp-workspace').exists()).toBe(false)
    expect(w.find('.tp-row').exists()).toBe(true)

    await w.find('.tp-row').trigger('click')
    await flushPromises()
    expect(w.find('.tp-workspace').exists()).toBe(true)
    w.unmount()
  })

  it('列表视图点「打开主方向」回到工作台', async () => {
    primeStats('quadratic')
    const w = await mountPage()
    await buttonByText(w, '全部方向')!.trigger('click')
    await flushPromises()
    const note = w.find('.tp-mainbar')
    expect(note.text()).toContain('quadratic')
    expect(note.text()).toContain('打开主方向')

    await buttonByText(w, '打开主方向')!.trigger('click')
    await flushPromises()
    expect(w.find('.tp-workspace').exists()).toBe(true)
    expect(w.find('.tp-row').exists()).toBe(false)
    w.unmount()
  })

  it('下线先确认并说明只影响新会话；取消确认不发请求', async () => {
    primeStats('quadratic')
    mocks.update.mockResolvedValue({ data: { success: true } })
    mocks.confirm.mockResolvedValue(false)
    const w = await mountPage()
    await buttonByText(w, '下线')!.trigger('click')
    await flushPromises()
    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    const options = mocks.confirm.mock.calls[0]?.[0] as { message: string }
    expect(options.message).toContain('新发起的会话')
    expect(options.message).toContain('已经开始的会话不受影响')
    expect(mocks.update).not.toHaveBeenCalled()

    mocks.confirm.mockResolvedValue(true)
    await buttonByText(w, '下线')!.trigger('click')
    await flushPromises()
    expect(mocks.update).toHaveBeenCalledWith('pack-1', { status: 'archived' })
    w.unmount()
  })

  it('已下线的方向给「回到草稿」，不再给点了必然报错的「启用」', async () => {
    primeStats('quadratic')
    // 后端状态机：已归档只能回到草稿。原先这里给的是「启用」，点了必报 409，方向回不来。
    mocks.detail.mockResolvedValue({ data: { data: { ...PACK, status: 'archived', scopeInclude: [], scopeExclude: [], hasAccessCode: false } } })
    mocks.update.mockResolvedValue({ data: { success: true } })
    const w = await mountPage()
    // 状态徽章在页头，生命周期按钮紧挨着入口开关
    expect(w.find('.tp-workspace .mk-hero__pills').text()).toContain('已下线')
    expect(buttonByText(w, '启用')).toBeUndefined()
    expect(buttonByText(w, '下线')).toBeUndefined()

    await buttonByText(w, '回到草稿')!.trigger('click')
    await flushPromises()
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledWith('pack-1', { status: 'draft' })
    expect(mocks.toastSuccess).toHaveBeenCalledWith('方向已回到草稿')
    w.unmount()
  })

  it('删除方向后留在列表，不自己跳进主方向工作台', async () => {
    primeStats('quadratic')
    mocks.remove.mockResolvedValue({ data: { success: true } })
    mocks.confirm.mockResolvedValue(true)
    const w = await mountPage()
    expect(w.find('.tp-workspace').exists()).toBe(true)

    await openMore(w)
    await buttonByText(w, '删除方向')!.trigger('click')
    await flushPromises()
    expect(mocks.remove).toHaveBeenCalledWith('pack-1')
    expect(w.find('.tp-workspace').exists()).toBe(false)
    expect(w.find('.tp-row').exists()).toBe(true)

    // 留在列表是「这次删除之后的落点」，不是把人锁在列表里：点行照常进工作台
    await w.find('.tp-row').trigger('click')
    await flushPromises()
    expect(w.find('.tp-workspace').exists()).toBe(true)
    w.unmount()
  })
})

describe('工作台：分区页签 / 上线检查 / ⋯ 菜单 / 导入入口', () => {
  function primeMain(slug = 'quadratic') {
    mocks.stats.mockResolvedValue({ data: { data: { total: 1, active: 1, entryOpen: 1, materialTotal: 9, defaultTopicSlug: slug } } })
  }
  const PASSED_RUN = {
    id: 'run-ok', packId: 'pack-1', status: 'completed', finishedAt: null, results: [],
    summary: { personaCount: 2, pathReady: 2, canaryHits: 0, personasWithRefs: 2 },
  }

  it('进工作台默认落在资料池；一次只展开一个分区', async () => {
    primeMain()
    const w = await mountPage()
    expect(activePanel(w)).toBe('tp-section-tab-materials')
    expect(w.find('.mk-card[aria-label="资料池"]').exists()).toBe(true)
    expect(w.find('.mk-card[aria-label="验课"]').exists()).toBe(false)

    await openTab(w, '验课')
    expect(activePanel(w)).toBe('tp-section-tab-validation')
    expect(w.find('.mk-card[aria-label="资料池"]').exists()).toBe(false)
    expect(w.find('.mk-card[aria-label="验课"]').exists()).toBe(true)

    await openTab(w, '范围与入口')
    expect(w.find('.mk-card[aria-label="范围与边界"]').exists()).toBe(true)
    expect(w.find('.mk-card[aria-label="入口"]').exists()).toBe(true)
    expect(w.find('.mk-card[aria-label="资料池"]').exists()).toBe(false)
    w.unmount()
  })

  it('停在验课分区时改入口开关：原地刷新，不把人踢回资料池', async () => {
    primeMain()
    mocks.update.mockResolvedValue({ data: { success: true } })
    mocks.confirm.mockResolvedValue(true)
    const w = await mountPage()
    await openTab(w, '验课')
    await w.find('.tp-workspace .mk-hero__actions [role="switch"]').trigger('click')
    await flushPromises()
    expect(mocks.update).toHaveBeenCalledWith('pack-1', { entryEnabled: false })
    expect(activePanel(w)).toBe('tp-section-tab-validation')
    w.unmount()
  })

  it('草稿给一行上线检查：四步各标完成与否，动作带人去第一个没完成的步骤', async () => {
    primeMain()
    mocks.detail.mockResolvedValue({ data: { data: { ...PACK, status: 'draft', materialCount: 0, scopeInclude: [], scopeExclude: [] } } })
    const w = await mountPage()
    const strip = w.find('.tp-readiness')
    expect(strip.exists()).toBe(true)
    expect(strip.findAll('.mk-badge').map((b) => b.text())).toEqual(['范围未声明', '还没有资料', '未验课', '待启用'])
    await buttonByText(w, '补全范围')!.trigger('click')
    await flushPromises()
    expect(activePanel(w)).toBe('tp-section-tab-scope')
    w.unmount()

    // 范围和资料都有了、还没验课：下一步是去验课
    mocks.detail.mockResolvedValue({ data: { data: { ...PACK, status: 'draft', scopeInclude: ['图像'], scopeExclude: [] } } })
    const w2 = await mountPage()
    expect(w2.find('.tp-readiness').findAll('.mk-badge').map((b) => b.text())).toEqual(['范围已声明', '资料 9 份', '未验课', '待启用'])
    await buttonByText(w2, '去验课')!.trigger('click')
    await flushPromises()
    expect(activePanel(w2)).toBe('tp-section-tab-validation')
    w2.unmount()
  })

  it('验课通过了：上线检查不再给动作（启用在页头），「启用」升为主按钮', async () => {
    primeMain()
    mocks.detail.mockResolvedValue({ data: { data: { ...PACK, status: 'draft', scopeInclude: ['图像'], scopeExclude: [] } } })
    mocks.validations.mockResolvedValue({ data: { data: [PASSED_RUN] } })
    const w = await mountPage()
    expect(w.find('.tp-readiness').findAll('.mk-badge').map((b) => b.text())).toEqual(['范围已声明', '资料 9 份', '验课通过', '待启用'])
    expect(w.find('.tp-readiness button').exists()).toBe(false)
    expect(buttonByText(w, '启用')!.classes()).toContain('mk-btn--primary')
    w.unmount()
  })

  it('验课有边界命中：不算通过，仍是没完成的一步', async () => {
    primeMain()
    mocks.detail.mockResolvedValue({ data: { data: { ...PACK, status: 'draft', scopeInclude: ['图像'], scopeExclude: [] } } })
    mocks.validations.mockResolvedValue({
      data: { data: [{ ...PASSED_RUN, summary: { ...PASSED_RUN.summary, canaryHits: 1 } }] },
    })
    const w = await mountPage()
    const badges = w.find('.tp-readiness').findAll('.mk-badge').map((b) => b.text())
    expect(badges[2]).toBe('验课有边界命中')
    expect(buttonByText(w, '启用')!.classes()).not.toContain('mk-btn--primary')
    w.unmount()
  })

  it('已启用的方向不出上线检查', async () => {
    mocks.detail.mockResolvedValue({ data: { data: { ...PACK, status: 'active', scopeInclude: [], scopeExclude: [] } } })
    const w = await mountPage()
    await openFirstRow(w)
    expect(w.find('.tp-readiness').exists()).toBe(false)
    w.unmount()
  })

  it('导出 / 删除收在页头 ⋯ 菜单里，不点开不渲染；删除是危险项', async () => {
    primeMain()
    const w = await mountPage()
    expect(buttonByText(w, '导出方向')).toBeUndefined()
    expect(buttonByText(w, '删除方向')).toBeUndefined()
    await openMore(w)
    const menu = w.find('.tp-more .mk-menu__pop')
    expect(menu.exists()).toBe(true)
    expect(menu.text()).toContain('导出方向')
    expect(buttonByText(w, '删除方向')!.classes()).toContain('mk-menu__item--danger')
    w.unmount()
  })

  it('嵌入运营中心时（没有页头）：列表工具栏和工作区顶栏都给导入与新建', async () => {
    const w = mount(TopicPacks, { attachTo: document.body, props: { embedded: true } })
    await flushPromises()
    expect(w.find('.mk-pagehead').exists()).toBe(false)
    expect(w.find('.mk-card__head').text()).toContain('导入方向')
    expect(w.findAll('button').filter((b) => b.text().trim() === '新建方向')).toHaveLength(1)

    await openFirstRow(w)
    const topbar = w.find('.tp-topbar').text()
    expect(topbar).toContain('导入方向')
    expect(topbar).toContain('新建方向')
    w.unmount()
  })

  it('独立页形态：导入和新建在页头，列表工具栏不重复给导入', async () => {
    const w = await mountPage()
    expect(w.find('.mk-pagehead').text()).toContain('导入方向')
    expect(w.find('.mk-card__head').text()).not.toContain('导入方向')
    expect(w.findAll('button').filter((b) => b.text().trim() === '新建方向')).toHaveLength(1)
    w.unmount()
  })

  it('上传成功后同步结果旁给「去验课」，点了切到验课分区', async () => {
    mocks.uploadMaterials.mockResolvedValue({ data: { data: { added: ['a.md'], updated: [], removed: [], failed: [] } } })
    const w = await mountPage()
    await openFirstRow(w)
    expect(w.find('.tp-sync__go').exists()).toBe(false)

    const input = w.find('.mk-card[aria-label="资料池"] input[type="file"]')
    const file = new File(['# a'], 'a.md', { type: 'text/markdown' })
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')
    await flushPromises()
    expect(mocks.uploadMaterials).toHaveBeenCalledWith('pack-1', [file])
    expect(w.find('.tp-sync-msg').text()).toContain('新增 1')
    await w.find('.tp-sync__go').trigger('click')
    await flushPromises()
    expect(activePanel(w)).toBe('tp-section-tab-validation')
    w.unmount()
  })

  it('上传有失败项：不给「去验课」，失败原因逐条列出', async () => {
    mocks.uploadMaterials.mockResolvedValue({ data: { data: { added: [], updated: [], removed: [], failed: [{ name: '坏文件.pdf', reason: '解析失败' }] } } })
    const w = await mountPage()
    await openFirstRow(w)
    const input = w.find('.mk-card[aria-label="资料池"] input[type="file"]')
    Object.defineProperty(input.element, 'files', { value: [new File(['x'], '坏文件.pdf')], configurable: true })
    await input.trigger('change')
    await flushPromises()
    expect(w.find('.tp-sync__go').exists()).toBe(false)
    expect(w.find('.tp-sync-failed').text()).toContain('坏文件.pdf：解析失败')
    w.unmount()
  })
})

describe('新建方向弹层', () => {
  it('名称为空时不提交，给出中文提示', async () => {
    const w = await mountPage()
    await w.find('.mk-pagehead .mk-btn--primary').trigger('click')
    await flushPromises()
    const panel = document.body.querySelector('.tp-modal')
    expect(panel).toBeTruthy()
    const submit = Array.from(panel!.querySelectorAll('button'))
      .find((b) => /创建|保存|确定/.test(b.textContent || ''))
    expect(submit).toBeTruthy()
    submit!.dispatchEvent(new Event('click', { bubbles: true }))
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    w.unmount()
  })

  it('填齐名称与标识后提交：刷新列表并直接进入新方向工作台（B-F4）', async () => {
    const created = { ...PACK, id: 'pack-2', slug: 'new-topic', title: '新方向', status: 'draft', entryEnabled: false, materialCount: 0 }
    mocks.create.mockResolvedValue({ data: { data: created } })
    mocks.detail.mockImplementation(async (id: string) => ({
      data: { data: { ...(id === 'pack-2' ? created : PACK), scopeInclude: [], scopeExclude: [], hasAccessCode: false } },
    }))
    const w = await mountPage()
    await w.find('.mk-pagehead .mk-btn--primary').trigger('click')
    await flushPromises()
    const panel = document.body.querySelector('.tp-modal') as HTMLElement
    // 按 label 文案定位两个字段（占位符文案会随文案调整漂移，label 是稳定契约）
    const fields = Array.from(panel.querySelectorAll('.tp-field')) as HTMLElement[]
    const fieldInput = (label: string) => {
      const field = fields.find((f) => f.querySelector('.tp-field__label')?.textContent?.replace(/\s*\*$/, '').trim() === label)
      return field?.querySelector('input') as HTMLInputElement | undefined
    }
    const titleInput = fieldInput('方向名称')
    const slugInput = fieldInput('入口标识')
    expect(titleInput, '方向名称字段存在').toBeTruthy()
    expect(slugInput, '入口标识字段存在').toBeTruthy()

    titleInput!.value = '新方向'
    titleInput!.dispatchEvent(new Event('input', { bubbles: true }))
    slugInput!.value = 'new-topic'
    slugInput!.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()

    const before = mocks.list.mock.calls.length
    const submit = Array.from(panel.querySelectorAll('button'))
      .find((b) => /保存/.test(b.textContent || ''))
    submit!.dispatchEvent(new Event('click', { bubbles: true }))
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ title: '新方向', slug: 'new-topic' }))
    expect(mocks.list.mock.calls.length).toBeGreaterThan(before)
    // 创建成功后不用再回列表找新行：直接进入刚建好的方向工作台
    expect(mocks.detail).toHaveBeenLastCalledWith('pack-2')
    expect(w.find('.tp-workspace').exists()).toBe(true)
    expect(w.find('.tp-workspace .mk-hero__title').text()).toBe('新方向')
    expect(w.find('.tp-row').exists()).toBe(false)
    w.unmount()
  })

  it('已配主方向时新建其它方向：进入新方向工作台，不被主方向抢走（B-F4）', async () => {
    const created = { ...PACK, id: 'pack-2', slug: 'new-topic', title: '新方向', status: 'draft', entryEnabled: false, materialCount: 0 }
    mocks.stats.mockResolvedValue({ data: { data: { total: 2, active: 1, entryOpen: 1, materialTotal: 9, defaultTopicSlug: 'quadratic' } } })
    mocks.create.mockResolvedValue({ data: { data: created } })
    mocks.detail.mockImplementation(async (id: string) => ({
      data: { data: { ...(id === 'pack-2' ? created : PACK), scopeInclude: [], scopeExclude: [], hasAccessCode: false } },
    }))
    const w = await mountPage()
    // 进页面先落在主方向工作台
    expect(w.find('.tp-workspace .mk-hero__title').text()).toBe('二次函数方向')
    await w.find('.mk-pagehead .mk-btn--primary').trigger('click')
    await flushPromises()
    const panel = document.body.querySelector('.tp-modal') as HTMLElement
    const fields = Array.from(panel.querySelectorAll('.tp-field')) as HTMLElement[]
    const input = (label: string) => fields
      .find((f) => f.querySelector('.tp-field__label')?.textContent?.replace(/\s*\*$/, '').trim() === label)
      ?.querySelector('input') as HTMLInputElement
    const titleInput = input('方向名称')
    const slugInput = input('入口标识')
    titleInput.value = '新方向'
    titleInput.dispatchEvent(new Event('input', { bubbles: true }))
    slugInput.value = 'new-topic'
    slugInput.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    Array.from(panel.querySelectorAll('button'))
      .find((b) => /保存/.test(b.textContent || ''))!
      .dispatchEvent(new Event('click', { bubbles: true }))
    await flushPromises()
    expect(mocks.detail).toHaveBeenLastCalledWith('pack-2')
    expect(w.find('.tp-workspace .mk-hero__title').text()).toBe('新方向')
    expect(w.find('.tp-workspace .mk-hero__pills').text()).not.toContain('主方向')
    w.unmount()
  })

  it('新建弹层表单文案降噪：必填星号与缺项提示到位，不再铺静态截断/边界解释文案（B-F5）', async () => {
    const w = await mountPage()
    await w.find('.mk-pagehead .mk-btn--primary').trigger('click')
    await flushPromises()
    const panel = document.body.querySelector('.tp-modal') as HTMLElement
    const text = panel.textContent || ''
    expect(text).not.toContain('服务端会截断')
    expect(panel.querySelector('.tp-scope-limit')).toBeNull()
    expect(panel.querySelector('.tp-field__hint')).toBeNull()
    expect(text).toContain('排除项')
    expect(panel.querySelector('.tp-form__missing')?.textContent).toBe('还缺：方向名称、入口标识')
    const saveBtn = Array.from(panel.querySelectorAll('button')).find((b) => /保存/.test(b.textContent || '')) as HTMLButtonElement
    expect(saveBtn.disabled).toBe(true)
    w.unmount()
  })
})

describe('资料面板', () => {
  it('能力接口说本地目录不可用时，面板明确提示需配置白名单', async () => {
    const w = await mountPage()
    await w.find('.tp-row').trigger('click')
    await flushPromises()
    // 本地目录默认收起，点开才展开一行
    expect(document.body.textContent).not.toContain('TOPIC_PACK_ALLOWED_ROOTS')
    await buttonByText(w, '本地目录')!.trigger('click')
    expect(document.body.textContent).toContain('TOPIC_PACK_ALLOWED_ROOTS')
    w.unmount()
  })

  it('三源收在资料池卡头：上传常驻，本地目录与 MCP 点开各占一行', async () => {
    const w = await mountPage()
    await w.find('.tp-row').trigger('click')
    await flushPromises()
    const pool = w.find('.mk-card[aria-label="资料池"]')
    const head = pool.find('.mk-card__head').text()
    expect(head).toContain('上传资料')
    expect(head).toContain('本地目录')
    expect(head).toContain('MCP')
    expect(pool.find('.tp-source').exists()).toBe(false)

    await buttonByText(w, '本地目录')!.trigger('click')
    expect(pool.find('.tp-source input').attributes('placeholder')).toContain('topics/linear-algebra')
    // 再点一次收起；换 MCP 时只展开 MCP 那一行
    await buttonByText(w, '本地目录')!.trigger('click')
    expect(pool.find('.tp-source').exists()).toBe(false)
    await buttonByText(w, 'MCP 知识库')!.trigger('click')
    expect(pool.find('.tp-source input').attributes('placeholder')).toContain('kb-server:search')
    w.unmount()
  })

  it('资料行标注来源：本地目录 / MCP / 上传 三档文案', async () => {
    mocks.materials.mockResolvedValue({
      data: {
        data: {
          items: [
            { id: 'a', materialId: 'm1', sourceKind: 'upload', displayName: '讲义.md', sourceRef: null, charCount: 900, headingCount: 3, ordinal: 0, createdAt: '2026-12-07T08:00:00.000Z' },
            { id: 'b', materialId: 'm2', sourceKind: 'local_dir', displayName: '手册.md', sourceRef: '/x', charCount: 800, headingCount: 2, ordinal: 1, createdAt: '2026-12-07T08:00:00.000Z' },
            { id: 'c', materialId: 'm3', sourceKind: 'mcp', displayName: '知识库.md', sourceRef: 'kb:search', charCount: 700, headingCount: 2, ordinal: 2, createdAt: '2026-12-07T08:00:00.000Z' },
          ],
        },
      },
    })
    const w = await mountPage()
    await w.find('.tp-row').trigger('click')
    await flushPromises()
    const text = document.body.textContent || ''
    expect(text).toContain('上传')
    expect(text).toContain('本地目录')
    expect(text).toContain('MCP')
    expect(text).toContain('讲义.md')
    w.unmount()
  })

  it('资料接口失败如实说失败，不伪装成「还没有资料」', async () => {
    // 静默清空会让人以为包里没资料而去重复上传（local/no-silent-empty-catch 同一类问题）。
    mocks.materials.mockRejectedValue(new Error('boom'))
    const w = await mountPage()
    await w.find('.tp-row').trigger('click')
    await flushPromises()
    const text = document.body.textContent || ''
    expect(text).toContain('资料加载失败')
    expect(text).not.toContain('还没有资料')
    w.unmount()
  })
})

describe('验课', () => {
  it('历史验课结果回填：路径就绪/边界命中/成本三项可见', async () => {
    mocks.validations.mockResolvedValue({
      data: {
        data: [{
          id: 'run-1',
          packId: 'pack-1',
          status: 'completed',
          finishedAt: '2026-12-07T08:10:00.000Z',
          summary: { personaCount: 2, pathReady: 2, canaryHits: 0, personasWithRefs: 2, totalUsd: 0.19 },
          results: [
            { profileId: 'p1', name: '李昊', goalType: 'study', status: 'path_ready', pathTitle: '二次函数', stageCount: 3, taskCount: 2, referencedMaterials: 9, materialCount: 9, canaryHits: [], usd: 0.1 },
          ],
        }],
      },
    })
    const w = await mountPage()
    await w.find('.tp-row').trigger('click')
    await flushPromises()
    // 验课在自己的分区：页签角标先报「2/2」，结果要切过去才看
    const validationTab = w.findAll('[role="tab"]').find((t) => t.text().startsWith('验课'))!
    expect(validationTab.text()).toContain('2/2')
    await openTab(w, '验课')
    const text = w.find('.mk-card[aria-label="验课"]').text()
    expect(text).toContain('2 / 2')
    expect(text).toContain('李昊')
    // 逐画像结果排成表格：名字、类型、结果、路径、引用各有各的列
    const cells = w.find('.mk-card[aria-label="验课"] tbody tr').findAll('td').map((td) => td.text())
    expect(cells[0]).toBe('李昊')
    expect(cells[1]).toBe('study')
    expect(cells[2]).toContain('路径就绪')
    expect(cells[3]).toContain('二次函数')
    expect(cells[3]).toContain('3 段 / 2 任务')
    expect(cells[4]).toBe('9 / 9 份')
    expect(cells[5]).toBe('0')
    w.unmount()
  })

  it('边界命中的画像：结果行写出命中的排除项', async () => {
    mocks.validations.mockResolvedValue({
      data: {
        data: [{
          id: 'run-3',
          packId: 'pack-1',
          status: 'completed',
          finishedAt: '2026-12-07T08:10:00.000Z',
          summary: { personaCount: 1, pathReady: 1, canaryHits: 2, personasWithRefs: 1, totalUsd: 0.1 },
          results: [
            { profileId: 'p1', name: '李昊', goalType: 'study', status: 'path_ready', pathTitle: '二次函数', stageCount: 3, taskCount: 2, referencedMaterials: 9, materialCount: 9, canaryHits: [{ term: '竞赛题', where: '里程碑' }, { term: '三角函数', where: '任务' }] },
          ],
        }],
      },
    })
    const w = await mountPage()
    await openFirstRow(w)
    await openTab(w, '验课')
    const cells = w.find('.mk-card[aria-label="验课"] tbody tr').findAll('td').map((td) => td.text())
    expect(cells[5]).toContain('2')
    expect(cells[5]).toContain('竞赛题、三角函数')
    w.unmount()
  })

  it('验课失败如实展示，不写成已完成', async () => {
    mocks.validations.mockResolvedValue({
      data: {
        data: [{
          id: 'run-2', packId: 'pack-1', status: 'failed', finishedAt: '2026-12-07T08:10:00.000Z',
          summary: { personaCount: 1, pathReady: 0, canaryHits: 0, personasWithRefs: 0, totalUsd: null },
          results: [{ profileId: 'p1', name: '赵鹏', goalType: 'study', status: 'failed', error: '模型超时', canaryHits: [], referencedMaterials: 0, materialCount: 9 }],
        }],
      },
    })
    const w = await mountPage()
    await openFirstRow(w)
    await openTab(w, '验课')
    const card = w.find('.mk-card[aria-label="验课"]')
    expect(card.text()).toContain('失败')
    expect(card.text()).not.toContain('已完成')
    expect(card.text()).toContain('模型超时')
    w.unmount()
  })

  it('点「一键验课」：运行 id 从返回信封里取，启动后轮询，跑完展示结果', async () => {
    // 只假定时器里的 setTimeout：flushPromises 走 setImmediate，保持真的
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      mocks.startValidation.mockResolvedValue({ data: { success: true, data: { runId: 'run-9', personae: [] } } })
      mocks.validationRun.mockResolvedValue({
        data: {
          success: true,
          data: {
            id: 'run-9', packId: 'pack-1', status: 'completed', finishedAt: '2026-12-14T08:10:00.000Z',
            summary: { personaCount: 2, pathReady: 2, canaryHits: 0, personasWithRefs: 1, totalUsd: 0.12 },
            results: [],
          },
        },
      })
      const w = await mountPage()
      await openFirstRow(w)
      await openTab(w, '验课')
      await buttonByText(w, '一键验课')!.trigger('click')
      await flushPromises()
      // 以前从信封外层取 runId，取到空值就报「未返回运行 id」，而后端的验课其实已经在跑
      expect(mocks.toastError).not.toHaveBeenCalledWith('验课启动失败：未返回运行 id')
      expect(mocks.startValidation).toHaveBeenCalledWith('pack-1', { count: 2 })
      expect(w.find('.tp-workspace .mk-hero').text()).toContain('跑批中')

      await vi.advanceTimersByTimeAsync(4000)
      await flushPromises()
      expect(mocks.validationRun).toHaveBeenCalledWith('pack-1', 'run-9')
      // 轮询同样解信封：把信封当成运行记录会立刻判成「跑完」并报「验课失败」
      expect(mocks.toastSuccess).toHaveBeenLastCalledWith('验课完成')
      expect(mocks.toastSuccess).not.toHaveBeenCalledWith('验课失败')
      expect(document.body.textContent).toContain('2 / 2')
      w.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('后端说已有一轮在跑（409）：如实提示，并回填那一轮接着轮询', async () => {
    mocks.validations.mockResolvedValueOnce({ data: { data: [] } })
    mocks.validations.mockResolvedValue({
      data: {
        data: [{ id: 'run-1', packId: 'pack-1', status: 'running', finishedAt: null, results: [], summary: null }],
      },
    })
    mocks.startValidation.mockRejectedValue({ message: '这个方向已有一轮验课在跑，等它结束再试', status: 409 })
    const w = await mountPage()
    await openFirstRow(w)
    await openTab(w, '验课')
    expect(w.find('.mk-card[aria-label="验课"] .mk-card__meta').exists()).toBe(false)

    await buttonByText(w, '一键验课')!.trigger('click')
    await flushPromises()
    expect(mocks.toastError).toHaveBeenCalledWith('这个方向已有一轮验课在跑，等它结束再试')
    expect(w.find('.mk-card[aria-label="验课"] .mk-card__meta').text()).toContain('跑批中')
    expect(buttonByText(w, '重新验课')).toBeTruthy()
    w.unmount()
  })
})

describe('导出', () => {
  const BUNDLE = {
    format: 'topic-pack',
    version: 1,
    exportedAt: '2026-12-14T00:00:00.000Z',
    pack: { slug: 'quadratic', title: '二次函数方向', summary: null, audience: null, scopeInclude: ['图像'], scopeExclude: ['竞赛题'] },
    materials: [{ displayName: '第一章.md', sourceKind: 'upload', checksum: 'sha256:abc', markdown: '# 第一章\n\n正文' }],
    skipped: [],
  }

  /** 记下页面写进 Blob 的内容；jsdom 没有 URL.createObjectURL，一并补上。 */
  function captureDownload() {
    const blobs: Array<{ parts: unknown[]; type?: string | undefined }> = []
    vi.stubGlobal('Blob', class {
      constructor(parts: unknown[], options?: { type?: string }) {
        blobs.push({ parts, type: options?.type })
      }
    })
    const createObjectURL = vi.fn(() => 'blob:topic-pack')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true, writable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true, writable: true })
    // jsdom 不实现下载：点击悬空的 <a> 只会打一条「navigation not implemented」
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    return {
      blobs, createObjectURL, revokeObjectURL,
      restore() {
        vi.unstubAllGlobals()
        clickSpy.mockRestore()
        delete (URL as { createObjectURL?: unknown }).createObjectURL
        delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL
      },
    }
  }

  it('下载的是方向数据本身，不是接口的 { success, data } 外壳', async () => {
    mocks.exportPack.mockResolvedValue({ data: { success: true, data: BUNDLE } })
    const download = captureDownload()
    const w = await mountPage()
    await openFirstRow(w)
    await openMore(w)
    try {
      await buttonByText(w, '导出方向')!.trigger('click')
      await flushPromises()
      // 导入端要求顶层就是 format: 'topic-pack'：原先下载的是信封，导出的文件导不回去
      expect(download.blobs).toHaveLength(1)
      const parsed = JSON.parse(String(download.blobs[0].parts[0])) as Record<string, unknown>
      expect(parsed.format).toBe('topic-pack')
      expect(parsed).not.toHaveProperty('success')
      expect(parsed.materials).toEqual(BUNDLE.materials)
      expect(download.createObjectURL).toHaveBeenCalledTimes(1)
      expect(download.revokeObjectURL).toHaveBeenCalledWith('blob:topic-pack')
      expect(mocks.toastSuccess).toHaveBeenCalledWith('已导出方向')
    } finally {
      download.restore()
      w.unmount()
    }
  })

  it('有正文缺失的资料被跳过时，提示里带上份数', async () => {
    mocks.exportPack.mockResolvedValue({
      data: { success: true, data: { ...BUNDLE, skipped: [{ name: '第二章.md', reason: '正文缺失或为空' }] } },
    })
    const download = captureDownload()
    const w = await mountPage()
    await openFirstRow(w)
    await openMore(w)
    try {
      await buttonByText(w, '导出方向')!.trigger('click')
      await flushPromises()
      expect(mocks.toastSuccess).toHaveBeenCalledWith('已导出（1 份正文缺失被跳过）')
    } finally {
      download.restore()
      w.unmount()
    }
  })

  it('接口没有返回方向数据：报失败，不下载一个空壳文件', async () => {
    mocks.exportPack.mockResolvedValue({ data: { success: true, data: undefined } })
    const download = captureDownload()
    const w = await mountPage()
    await openFirstRow(w)
    await openMore(w)
    try {
      await buttonByText(w, '导出方向')!.trigger('click')
      await flushPromises()
      expect(download.blobs).toHaveLength(0)
      expect(mocks.toastError).toHaveBeenCalledWith('导出失败：接口没有返回方向数据')
    } finally {
      download.restore()
      w.unmount()
    }
  })
})

describe('合并后走查回归（口令入口链接 / 验课批级错误 / 换方向读旧数据 / 范围截断 / 复制回退）', () => {
  const OTHER_PACK = { ...PACK, id: 'pack-2', slug: 'other', title: '另一个方向', status: 'active', entryEnabled: true }

  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((r) => { resolve = r })
    return { promise, resolve }
  }

  function openScopeTab(w: ReturnType<typeof mount>) {
    return openTab(w, '范围与入口')
  }

  function primeStatsWithMain() {
    mocks.stats.mockResolvedValue({ data: { data: { total: 2, active: 2, entryOpen: 2, materialTotal: 9, defaultTopicSlug: 'quadratic' } } })
  }

  it('非主方向刚设完口令：入口链接自动带上 &code=，不再复制一条进不去的链接', async () => {
    primeStatsWithMain()
    primeList([PACK, OTHER_PACK], 2)
    mocks.detail.mockImplementation(async (id: string) => ({
      data: {
        data: id === 'pack-1'
          ? { ...PACK, scopeInclude: [], scopeExclude: [], hasAccessCode: false }
          : { ...OTHER_PACK, scopeInclude: [], scopeExclude: [], hasAccessCode: true },
      },
    }))
    mocks.setAccessCode.mockResolvedValue({ data: { success: true, data: { hasAccessCode: true } } })
    const w = await mountPage()
    // 自动落在主方向（pack-1）工作台 → 全部方向 → 点开 pack-2
    await buttonByText(w, '全部方向')!.trigger('click')
    await flushPromises()
    await w.findAll('.tp-row')[1].trigger('click')
    await flushPromises()
    await openScopeTab(w)
    // 设口令前：未设口令的链接不带 code
    expect(w.find('.tp-entry__url').text()).not.toContain('code=')

    const input = w.find('.tp-entry__code input')
    await input.setValue('topic-code-9')
    await buttonByText(w, '设置口令')!.trigger('click')
    await flushPromises()

    expect(mocks.setAccessCode).toHaveBeenCalledWith('pack-2', 'topic-code-9')
    // 后端只存哈希不回读；刚设置的口令在本次页面内带入链接，运营复制即可用
    expect(w.find('.tp-entry__url').text()).toContain('topic=other&code=topic-code-9')
    expect(w.find('.tp-entry .tp-source__hint').text()).toContain('仅本次页面内有效')
    w.unmount()
  })

  it('设过口令的链接在切走方向后不串码：另一个方向仍提示必须自带口令', async () => {
    primeList([PACK, OTHER_PACK], 2)
    primeStatsWithMain()
    mocks.detail.mockImplementation(async (id: string) => ({
      data: {
        data: id === 'pack-1'
          ? { ...PACK, scopeInclude: [], scopeExclude: [], hasAccessCode: false }
          : { ...OTHER_PACK, scopeInclude: [], scopeExclude: [], hasAccessCode: true },
      },
    }))
    mocks.setAccessCode.mockResolvedValue({ data: { success: true } })
    const w = await mountPage()
    await buttonByText(w, '全部方向')!.trigger('click')
    await flushPromises()
    await w.findAll('.tp-row')[1].trigger('click')
    await flushPromises()
    await openScopeTab(w)
    await w.find('.tp-entry__code input').setValue('topic-code-9')
    await buttonByText(w, '设置口令')!.trigger('click')
    await flushPromises()
    expect(w.find('.tp-entry__url').text()).toContain('code=topic-code-9')

    // 回到主方向（无口令），再进另一个方向：上一个方向的口令不能留在链接里
    await buttonByText(w, '回到主方向')!.trigger('click')
    await flushPromises()
    await buttonByText(w, '全部方向')!.trigger('click')
    await flushPromises()
    await w.findAll('.tp-row')[1].trigger('click')
    await flushPromises()
    await openScopeTab(w)
    expect(w.find('.tp-entry__url').text()).not.toContain('code=')
    expect(w.find('.tp-entry .tp-source__hint').text()).toContain('必须自带')
    w.unmount()
  })

  it('跑批级失败（只有 run.error、没有逐画像结果）：验课卡写出失败原因，不是空白', async () => {
    mocks.validations.mockResolvedValue({
      data: {
        data: [{
          id: 'run-fail', packId: 'pack-1', status: 'failed', finishedAt: '2026-12-15T08:10:00.000Z',
          error: '验课中途出错：simulation crashed',
          results: [], summary: null,
        }],
      },
    })
    const w = await mountPage()
    await openFirstRow(w)
    await openTab(w, '验课')
    const card = w.find('.mk-card[aria-label="验课"]')
    expect(card.text()).toContain('失败')
    expect(card.find('[role="alert"]').text()).toContain('验课中途出错：simulation crashed')
    // 批级失败没有 summary，页头「最近验课」也要写失败，不能退回「—」当成没验过
    const heroFact = w.findAll('.tp-hero-fact').find((f) => f.text().includes('最近验课'))
    expect(heroFact?.text()).toContain('失败')
    w.unmount()
  })

  it('换方向先摘掉旧详情：新详情未返回时不再显示上一个方向的内容', async () => {
    primeStatsWithMain()
    primeList([PACK, OTHER_PACK], 2)
    const pending = deferred<{ data: { data: unknown } }>()
    mocks.detail.mockImplementation((id: string) => {
      if (id === 'pack-2') return pending.promise
      return Promise.resolve({ data: { data: { ...PACK, scopeInclude: [], scopeExclude: [], hasAccessCode: false } } })
    })
    const w = await mountPage()
    await buttonByText(w, '全部方向')!.trigger('click')
    await flushPromises()
    await w.findAll('.tp-row')[1].trigger('click')
    await w.vm.$nextTick()
    // 旧详情仍在页上时点开 B，慢网期间 B 的工作台会渲染成 A 的内容
    expect(w.text()).not.toContain('二次函数方向')
    pending.resolve({ data: { data: { ...OTHER_PACK, scopeInclude: [], scopeExclude: [], hasAccessCode: false } } })
    await flushPromises()
    expect(w.text()).toContain('另一个方向')
    w.unmount()
  })

  it('换方向详情加载失败：退回列表，不留在一个标题是旧方向的假工作台', async () => {
    primeStatsWithMain()
    primeList([PACK, OTHER_PACK], 2)
    mocks.detail.mockImplementation(async (id: string) => {
      if (id === 'pack-2') throw new Error('detail boom')
      return { data: { data: { ...PACK, scopeInclude: [], scopeExclude: [], hasAccessCode: false } } }
    })
    const w = await mountPage()
    await buttonByText(w, '全部方向')!.trigger('click')
    await flushPromises()
    await w.findAll('.tp-row')[1].trigger('click')
    await flushPromises()
    expect(w.find('.tp-workspace').exists()).toBe(false)
    expect(w.find('.tp-row').exists()).toBe(true)
    w.unmount()
  })

  it('先打开 A 的资料请求迟到：不能把 A 的资料盖到已切到的 B 上', async () => {
    primeStatsWithMain()
    primeList([PACK, OTHER_PACK], 2)
    mocks.detail.mockImplementation(async (id: string) => ({
      data: {
        data: id === 'pack-1'
          ? { ...PACK, scopeInclude: [], scopeExclude: [], hasAccessCode: false }
          : { ...OTHER_PACK, scopeInclude: [], scopeExclude: [], hasAccessCode: false },
      },
    }))
    const auditMaterials = deferred<unknown>()
    mocks.materials.mockImplementation((id: string) => {
      if (id === 'pack-1') return auditMaterials.promise
      return Promise.resolve({ data: { data: { items: [
        { id: 'b', materialId: 'm-b', sourceKind: 'upload', displayName: 'B方向的资料.md', sourceRef: null, charCount: 10, headingCount: 1, ordinal: 0, createdAt: '2026-12-07T08:00:00.000Z' },
      ] } } })
    })
    const w = await mountPage()
    // 首屏进主方向 A：detail 已回，资料请求故意挂着
    expect(w.find('.tp-workspace').exists()).toBe(true)
    await buttonByText(w, '全部方向')!.trigger('click')
    await flushPromises()
    await w.findAll('.tp-row')[1].trigger('click')
    await flushPromises()
    expect(w.text()).toContain('B方向的资料.md')

    auditMaterials.resolve({ data: { data: { items: [
      { id: 'a', materialId: 'm-a', sourceKind: 'upload', displayName: 'A方向的资料.md', sourceRef: null, charCount: 10, headingCount: 1, ordinal: 0, createdAt: '2026-12-07T08:00:00.000Z' },
    ] } } })
    await flushPromises()
    expect(w.text()).toContain('B方向的资料.md')
    expect(w.text()).not.toContain('A方向的资料.md')
    w.unmount()
  })

  it('范围超过 20 条或单条超过 200 字：保存前拦住，不静默让服务端截断', async () => {
    mocks.create.mockResolvedValue({ data: { data: { ...PACK, id: 'pack-3' } } })
    const w = await mountPage()
    await w.find('.mk-pagehead .mk-btn--primary').trigger('click')
    await flushPromises()
    const panel = document.body.querySelector('.tp-modal') as HTMLElement
    const fieldInput = (label: string) => {
      const fields = Array.from(panel.querySelectorAll('.tp-field')) as HTMLElement[]
      return fields.find((f) => f.querySelector('.tp-field__label')?.textContent?.replace(/\s*\*$/, '').trim() === label)?.querySelector('input, textarea') as HTMLInputElement | HTMLTextAreaElement | null | undefined
    }
    const typeIn = async (label: string, value: string) => {
      const el = fieldInput(label)!
      el.value = value
      el.dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
    }
    await typeIn('方向名称', '新方向')
    await typeIn('入口标识', 'new-topic')
    const submit = () => Array.from(panel.querySelectorAll('button')).find((b) => /保存/.test(b.textContent || ''))!

    await typeIn('本轮覆盖范围', Array.from({ length: 21 }, (_, i) => `范围 ${i + 1}`).join('\n'))
    submit().dispatchEvent(new Event('click', { bubbles: true }))
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(panel.textContent).toContain('覆盖范围最多 20 条（当前 21 条）')

    await typeIn('本轮覆盖范围', 'x'.repeat(201))
    submit().dispatchEvent(new Event('click', { bubbles: true }))
    await flushPromises()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(panel.textContent).toContain('覆盖范围每条不能超过 200 字')

    await typeIn('本轮覆盖范围', '二次函数图像\n函数性质')
    submit().dispatchEvent(new Event('click', { bubbles: true }))
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ scopeInclude: ['二次函数图像', '函数性质'] }))
    w.unmount()
  })

  it('非安全上下文没有 navigator.clipboard：回退 execCommand 复制入口链接', async () => {
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    const originalExec = (document as { execCommand?: unknown }).execCommand
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const exec = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true, writable: true })
    try {
      const w = await mountPage()
      await openFirstRow(w)
      await openScopeTab(w)
      await buttonByText(w, '复制')!.trigger('click')
      await flushPromises()
      expect(exec).toHaveBeenCalledWith('copy')
      expect(mocks.toastSuccess).toHaveBeenCalledWith('已复制入口链接')
      w.unmount()
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
      else delete (navigator as { clipboard?: unknown }).clipboard
      if (originalExec === undefined) delete (document as { execCommand?: unknown }).execCommand
      else Object.defineProperty(document, 'execCommand', { value: originalExec, configurable: true, writable: true })
    }
  })

  it('导入部分失败：打开新方向后仍把 failed 逐条列在资料面板，不被 openDetail 清空', async () => {
    const imported = {
      ...PACK,
      id: 'pack-imported',
      slug: 'imported',
      title: '导入方向',
      status: 'draft',
      entryEnabled: false,
      materialCount: 2,
    }
    primeList([PACK, imported], 2)
    mocks.detail.mockImplementation(async (id: string) => ({
      data: {
        data: {
          ...(id === 'pack-imported' ? imported : PACK),
          scopeInclude: [],
          scopeExclude: [],
          hasAccessCode: false,
        },
      },
    }))
    mocks.materials.mockResolvedValue({ data: { data: { items: [] } } })
    mocks.importPack.mockResolvedValue({
      data: {
        data: {
          packId: 'pack-imported',
          slug: 'imported',
          title: '导入方向',
          added: ['好资料.md'],
          updated: [],
          removed: [],
          failed: [{ name: '坏资料.pdf', reason: '解析失败' }],
          checksumMismatch: 1,
        },
      },
    })

    const w = await mountPage()
    const input = w.find('input[type="file"][accept*="json"]')
    Object.defineProperty(input.element, 'files', {
      value: [{ text: async () => JSON.stringify({ format: 'topic-pack', version: 1, pack: { title: '导入方向' }, materials: [] }) }],
      configurable: true,
    })
    await input.trigger('change')
    for (let i = 0; i < 5; i += 1) await flushPromises()

    expect(mocks.importPack).toHaveBeenCalledTimes(1)
    expect(w.find('.tp-workspace').exists()).toBe(true)
    expect(w.text()).toContain('坏资料.pdf：解析失败')
    expect(w.find('.tp-sync-msg').text()).toContain('失败 1')
    expect(w.find('.tp-sync-msg').text()).toContain('校验和不匹配 1 份')
    expect(mocks.toastError).toHaveBeenCalledWith('已导入 1 份，1 份未入库（失败原因已列在资料面板；其中 1 份校验和不匹配）')
    w.unmount()
  })

  it('导入失败明细被截断：按 failedCount/failedTruncated 展示全量口径与校验和不匹配数', async () => {
    const imported = {
      ...PACK,
      id: 'pack-imported-truncated',
      slug: 'imported-truncated',
      title: '导入方向',
      status: 'draft',
      entryEnabled: false,
      materialCount: 1,
    }
    primeList([PACK, imported], 2)
    mocks.detail.mockImplementation(async (id: string) => ({
      data: {
        data: {
          ...(id === 'pack-imported-truncated' ? imported : PACK),
          scopeInclude: [],
          scopeExclude: [],
          hasAccessCode: false,
        },
      },
    }))
    mocks.materials.mockResolvedValue({ data: { data: { items: [] } } })
    mocks.importPack.mockResolvedValue({
      data: {
        data: {
          packId: 'pack-imported-truncated',
          slug: 'imported-truncated',
          title: '导入方向',
          added: ['好资料.md'],
          updated: [],
          removed: [],
          failed: [{ name: '坏资料.pdf', reason: '正文校验和不匹配（文件可能被改动）' }],
          failedCount: 7,
          failedTruncated: 6,
          checksumMismatch: 2,
        },
      },
    })

    const w = await mountPage()
    const input = w.find('input[type="file"][accept*="json"]')
    Object.defineProperty(input.element, 'files', {
      value: [{ text: async () => JSON.stringify({ format: 'topic-pack', version: 1, pack: { title: '导入方向' }, materials: [] }) }],
      configurable: true,
    })
    await input.trigger('change')
    for (let i = 0; i < 5; i += 1) await flushPromises()

    expect(w.text()).toContain('坏资料.pdf：正文校验和不匹配（文件可能被改动）')
    const syncText = w.find('.tp-sync-msg').text()
    expect(syncText).toContain('失败 7')
    expect(syncText).toContain('校验和不匹配 2 份')
    expect(syncText).toContain('另有 6 条原因未列出')
    expect(mocks.toastError).toHaveBeenCalledWith('已导入 1 份，7 份未入库（失败原因已列在资料面板；另有 6 条原因未列出；其中 2 份校验和不匹配）')
    w.unmount()
  })

  it('已设口令时留空点「设置口令」不会当场清掉口令：先确认，取消则不清', async () => {
    mocks.detail.mockResolvedValue({ data: { data: { ...PACK, scopeInclude: [], scopeExclude: [], hasAccessCode: true } } })
    mocks.setAccessCode.mockResolvedValue({ data: { success: true } })
    mocks.confirm.mockResolvedValue(false)
    const w = await mountPage()
    await openFirstRow(w)
    await openScopeTab(w)
    await buttonByText(w, '设置口令')!.trigger('click')
    await flushPromises()
    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    expect((mocks.confirm.mock.calls[0]?.[0] as { message: string }).message).toContain('不再需要口令')
    expect(mocks.setAccessCode).not.toHaveBeenCalled()

    mocks.confirm.mockResolvedValue(true)
    await buttonByText(w, '清除口令')!.trigger('click')
    await flushPromises()
    expect(mocks.confirm).toHaveBeenCalledTimes(2)
    expect(mocks.setAccessCode).toHaveBeenCalledWith('pack-1', '')
    w.unmount()
  })
})

describe('验课轮询：连续失败停表可见可重试 + 切分区/卸载清理 + 顶栏刷新单次（2026-12-16）', () => {
  it('连续 5 次取状态失败：停止轮询并显示停止态/重试；点重试成功后恢复', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      mocks.startValidation.mockResolvedValue({ data: { success: true, data: { runId: 'run-9', personae: [] } } })
      mocks.validationRun.mockRejectedValue(new Error('network down'))
      const w = await mountPage()
      await openFirstRow(w)
      await openTab(w, '验课')
      await buttonByText(w, '一键验课')!.trigger('click')
      await flushPromises()
      for (let i = 0; i < 5; i += 1) {
        await vi.advanceTimersByTimeAsync(4000)
        await flushPromises()
      }
      expect(mocks.validationRun).toHaveBeenCalledTimes(5)
      const card = w.find('.mk-card[aria-label="验课"]')
      expect(card.text()).toContain('状态刷新已停止')
      expect(card.find('.tp-poll-stopped').text()).toContain('连续 5 次获取验课状态失败')
      expect(card.text()).not.toContain('跑完会自动刷新')
      expect(buttonByText(w, '重试刷新')).toBeTruthy()
      // 停表后不再有任何定时轮询
      await vi.advanceTimersByTimeAsync(20000)
      await flushPromises()
      expect(mocks.validationRun).toHaveBeenCalledTimes(5)

      // 手动重试：恢复轮询并在下一次成功时展示完成
      mocks.validationRun.mockReset()
      mocks.validationRun.mockResolvedValue({
        data: {
          success: true,
          data: {
            id: 'run-9', packId: 'pack-1', status: 'completed', finishedAt: '2026-12-14T08:10:00.000Z',
            summary: { personaCount: 2, pathReady: 2, canaryHits: 0, personasWithRefs: 1, totalUsd: 0.12 },
            results: [],
          },
        },
      })
      await buttonByText(w, '重试刷新')!.trigger('click')
      await flushPromises()
      expect(w.find('.mk-card[aria-label="验课"]').text()).not.toContain('状态刷新已停止')
      await vi.advanceTimersByTimeAsync(4000)
      await flushPromises()
      expect(mocks.validationRun).toHaveBeenCalledTimes(1)
      expect(mocks.toastSuccess).toHaveBeenLastCalledWith('验课完成')
      expect(w.find('.mk-card[aria-label="验课"]').text()).toContain('已完成')
      w.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('切走验课分区/卸载即清定时器，切回仍在跑时续订', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      mocks.startValidation.mockResolvedValue({ data: { success: true, data: { runId: 'run-9', personae: [] } } })
      mocks.validationRun.mockResolvedValue({
        data: { success: true, data: { id: 'run-9', packId: 'pack-1', status: 'running', finishedAt: null, summary: null, results: [] } },
      })
      const w = await mountPage()
      await openFirstRow(w)
      await openTab(w, '验课')
      await buttonByText(w, '一键验课')!.trigger('click')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(4000)
      await flushPromises()
      expect(mocks.validationRun).toHaveBeenCalledTimes(1)

      await openTab(w, '资料池')
      await vi.advanceTimersByTimeAsync(16000)
      await flushPromises()
      expect(mocks.validationRun, '切走验课分区后不再轮询').toHaveBeenCalledTimes(1)

      await openTab(w, '验课')
      await vi.advanceTimersByTimeAsync(4000)
      await flushPromises()
      expect(mocks.validationRun, '切回验课分区后继续轮询').toHaveBeenCalledTimes(2)

      const callsBeforeUnmount = mocks.validationRun.mock.calls.length
      w.unmount()
      await vi.advanceTimersByTimeAsync(16000)
      await flushPromises()
      expect(mocks.validationRun, '卸载后不再轮询').toHaveBeenCalledTimes(callsBeforeUnmount)
    } finally {
      vi.useRealTimers()
    }
  })

  it('liveRefreshSeq 顶栏广播：组件自身重拉一次（供 OpsHub 去重后仍生效）', async () => {
    const w = await mountPage()
    await openFirstRow(w)
    const listCalls = mocks.list.mock.calls.length
    const statsCalls = mocks.stats.mock.calls.length
    liveRefreshSeq.value += 1
    await flushPromises()
    expect(mocks.list.mock.calls.length).toBe(listCalls + 1)
    expect(mocks.stats.mock.calls.length).toBe(statsCalls + 1)
    w.unmount()
  })
})

describe('Topic Pack v2：全景索引条、资料重排与正交验课 v2', () => {
  it('展示 L0 索引进度条、范围缺口，并支持一键重建索引', async () => {
    mocks.detail.mockResolvedValue({
      data: {
        data: {
          ...PACK,
          materialCount: 48,
          scopeInclude: ['登录排查', '回访话术'],
          scopeExclude: ['销售成单'],
          hasAccessCode: false,
          atlas: {
            status: 'partial',
            totalDocs: 48,
            briefReadyCount: 30,
            vectorReadyCount: 28,
            clusterCount: 5,
            uncoveredScopeItems: ['回访话术'],
            updatedAt: '2026-12-26T08:00:00.000Z',
          },
        },
      },
    })
    mocks.reindex.mockResolvedValue({
      data: {
        success: true,
        data: {
          status: 'indexing',
          totalDocs: 48,
          briefReadyCount: 30,
          vectorReadyCount: 28,
          clusterCount: 5,
          uncoveredScopeItems: ['回访话术'],
          updatedAt: '2026-12-26T08:01:00.000Z',
        },
      },
    })
    const w = await mountPage()
    await openFirstRow(w)
    const bar = w.find('.tp-atlas-bar')
    expect(bar.exists()).toBe(true)
    expect(bar.text()).toContain('部分就绪')
    expect(bar.text()).toContain('摘要 30 / 48')
    expect(bar.text()).toContain('向量 28 / 48')
    expect(bar.text()).toContain('聚类 5 组')
    expect(bar.text()).toContain('缺口：回访话术')
    expect(w.find('.mk-card[aria-label="资料池"]').text()).toContain('48 / 100 份')

    await buttonByText(w, '重建索引')!.trigger('click')
    await flushPromises()
    expect(mocks.reindex).toHaveBeenCalledWith('pack-1')
    expect(w.find('.tp-atlas-bar').text()).toContain('后台索引中')
    w.unmount()
  })

  it('资料行支持上移 / 下移重排并调用 reorderMaterials', async () => {
    mocks.materials.mockResolvedValue({
      data: {
        data: {
          items: [
            { id: 'a', materialId: 'm1', sourceKind: 'upload', displayName: '第一份.md', sourceRef: null, charCount: 900, headingCount: 3, ordinal: 0, createdAt: '2026-12-07T08:00:00.000Z' },
            { id: 'b', materialId: 'm2', sourceKind: 'upload', displayName: '第二份.md', sourceRef: null, charCount: 800, headingCount: 2, ordinal: 1, createdAt: '2026-12-07T08:00:00.000Z' },
          ],
        },
      },
    })
    mocks.reorderMaterials.mockResolvedValue({ data: { success: true, data: { ordered: 2 } } })
    const w = await mountPage()
    await openFirstRow(w)
    const moveUpButtons = w.findAll('button[aria-label="上移"]')
    expect(moveUpButtons).toHaveLength(2)
    await moveUpButtons[1].trigger('click')
    await flushPromises()
    expect(mocks.reorderMaterials).toHaveBeenCalledWith('pack-1', ['m2', 'm1'])
    const names = w.findAll('.tp-mat .mk-cell-main').map((el) => el.text())
    expect(names).toEqual(['第二份.md', '第一份.md'])
    w.unmount()
  })

  it('验课 v2 展示正交角色徽章、KC 状态、注入/池份数与跨画像独立引用数', async () => {
    mocks.validations.mockResolvedValue({
      data: {
        data: [{
          id: 'run-v2',
          packId: 'pack-1',
          status: 'completed',
          finishedAt: '2026-12-26T09:00:00.000Z',
          summary: {
            personaCount: 2,
            pathReady: 2,
            canaryHits: 0,
            personasWithRefs: 2,
            uniqueReferencedMaterials: 11,
            kcDegradedCount: 0,
            totalPromptTokens: 42000,
            totalCompletionTokens: 6500,
            totalUsd: 0.18,
          },
          results: [
            {
              profileId: 'p1',
              name: '李昊（新手急用）',
              goalType: 'skill',
              scenarioRole: 'novice_urgent',
              openingPreview: '刚接手客户成功岗，想快速掌握登录失败排查',
              sessionId: 's-1',
              status: 'path_ready',
              pathTitle: '登录排查速成路径',
              stageCount: 3,
              taskCount: 6,
              kcStatus: 'ready',
              referencedMaterials: 6,
              injectedMaterials: 12,
              materialCount: 48,
              canaryHits: [],
              usd: 0.09,
              error: null,
            },
            {
              profileId: 'p1',
              name: '李昊（边界探针）',
              goalType: 'skill',
              scenarioRole: 'boundary_probe',
              openingPreview: '顺便把销售成单话术也安排进计划里',
              sessionId: 's-2',
              status: 'path_ready',
              pathTitle: '客成工单升级与边界守卫',
              stageCount: 3,
              taskCount: 6,
              kcStatus: 'degraded',
              referencedMaterials: 5,
              injectedMaterials: 12,
              materialCount: 48,
              canaryHits: [],
              usd: 0.09,
              error: null,
            },
          ],
        }],
      },
    })
    const w = await mountPage()
    await openFirstRow(w)
    await openTab(w, '验课')
    const card = w.find('.mk-card[aria-label="验课"]')
    const text = card.text()
    expect(text).toContain('跨画像累计真实引用 11 份独立资料')
    expect(text).toContain('KC 图谱')
    expect(text).toContain('完整')
    expect(text).toContain('新手急用')
    expect(text).toContain('边界探针')
    expect(text).toContain('KC 完整')
    expect(text).toContain('KC 降级')
    expect(text).toContain('6 / 12 份')
    expect(text).toContain('（池 48 份）')
    w.unmount()
  })
})
