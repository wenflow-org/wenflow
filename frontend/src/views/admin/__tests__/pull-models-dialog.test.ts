/**
 * 上游模型清单（2026-10-28 用户「应用商店级的选择弹窗」）：
 * 单一入口、搜索、预判标签、就地测试、手动录入兜底。
 * 2026-11-04 用户「不分什么对话非对话，这个页面就是拉取列表测试添加」：
 * 分类页签与「建议归入向量/重排」一并撤除，清单原样列出。
 * 2026-11-09 用户走查（图 2）：满屏绿色「可添加」既无信息量又与「已添加」打架。
 * 现在默认只看「未添加」，全选移到表头第一列，相关断言按新形态重写。
 * 2026-11-10 用户「这里到预判标签，不要了」：预判标签整列撤除，「已添加」并入名称格。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import PullModelsDialog from '../PullModelsDialog.vue'

const { testMock } = vi.hoisted(() => ({ testMock: vi.fn() }))
vi.mock('@/api/adminApi', () => ({
  adminModelProvidersApi: { test: testMock }
}))

const MODELS = [
  'deepseek-v4.1-flash',
  'agnes-3.0-flash',
  'mimo-v2.5-flash',
  'BAAI/bge-m3',
  'BAAI/bge-reranker-v2-m3',
  'deepseek-r1',
  'gpt-4o',
  'step-fun/step-1v',
]

function mountDialog(registered: string[] = ['deepseek-v4.1-flash'], providerId = '', models = MODELS, types: Record<string, string> = {}) {
  return mount(PullModelsDialog, {
    props: { providerId, models, registered, types },
    global: { stubs: { teleport: true } },
  })
}

async function open(wrapper: ReturnType<typeof mountDialog>) {
  (wrapper.vm as unknown as { openWith: () => void }).openWith()
  await nextTick()
  await flushPromises()
}

function rowOf(wrapper: ReturnType<typeof mountDialog>, needle: string) {
  return wrapper.findAll('.pmd-row').find((r) => r.text().includes(needle))!
}

const rowIds = (wrapper: ReturnType<typeof mountDialog>) =>
  wrapper.findAll('.pmd-row .pmd-row__id').map((r) => r.text())

/** 切视图（未添加 / 已添加 / 全部）：按分段控件的可见文案点 */
async function switchView(wrapper: ReturnType<typeof mountDialog>, prefix: string) {
  const item = wrapper.findAll('.pmd-view .mk-seg__item').find((b) => b.text().startsWith(prefix))!
  await item.trigger('click')
  await nextTick()
}

/** 切类型视图（推荐对话 / 全部模型） */
async function switchKind(wrapper: ReturnType<typeof mountDialog>, prefix: string) {
  const item = wrapper.findAll('.pmd-kind .mk-seg__item').find((b) => b.text().startsWith(prefix))!
  await item.trigger('click')
  await nextTick()
}

describe('PullModelsDialog', () => {
  beforeEach(() => { testMock.mockReset() })

  it('默认只看未添加：已添加的在「已添加 / 全部」里，且置灰不可勾', async () => {
    const w = mountDialog()
    await open(w)
    expect(w.find('.mk-modal__title').text()).toBe('添加模型')
    // 默认「未添加」：上游 8 个里 1 个已添加 → 列表 7 行，且已添加那行不出现
    expect(rowIds(w)).toEqual([
      'agnes-3.0-flash', 'mimo-v2.5-flash', 'BAAI/bge-m3', 'BAAI/bge-reranker-v2-m3',
      'deepseek-r1', 'gpt-4o', 'step-fun/step-1v',
    ])
    expect(w.find('.pmd-view').text()).toContain('未添加 (7)')
    expect(w.find('.pmd-view').text()).toContain('已添加 (1)')

    // 已添加视图：只剩那一行，勾不动
    await switchView(w, '已添加')
    expect(rowIds(w)).toEqual(['deepseek-v4.1-flash'])
    const added = rowOf(w, 'deepseek-v4.1-flash')
    expect(added.text()).toContain('已添加')
    expect(added.find('input').attributes('disabled')).toBeDefined()

    // 全部视图：8 行，已添加的沉到末尾
    await switchView(w, '全部')
    expect(rowIds(w)).toEqual([
      'agnes-3.0-flash', 'mimo-v2.5-flash', 'BAAI/bge-m3', 'BAAI/bge-reranker-v2-m3',
      'deepseek-r1', 'gpt-4o', 'step-fun/step-1v', 'deepseek-v4.1-flash',
    ])

    // 每次开窗都回到「未添加」（默认视图是「这次能挂什么」）
    await open(w)
    expect(rowIds(w)).not.toContain('deepseek-v4.1-flash')
  })

  it('预判标签整列已撤（2026-11-10 用户「这里到预判标签，不要了」）', async () => {
    const w = mountDialog()
    await open(w)
    // 表头：勾选列 + 三列；预判标签列与底部那句「能力按模型名预判」都不再出现
    expect(w.find('.pmd-cols').text()).toBe('模型标识连通状态操作')
    expect(w.find('.pmd-cols__pick input').exists()).toBe(true)
    expect(w.findAll('.pmd-row__tags')).toHaveLength(0)
    expect(w.text()).not.toContain('预判标签')
    expect(w.text()).not.toContain('能力按模型名预判')

    // 「已添加」并入名称格：已登记的行（默认注册 deepseek-v4.1-flash）在「全部」视图里仍能一眼看出
    await switchView(w, '全部')
    expect(rowOf(w, 'deepseek-v4.1-flash').find('.pmd-row__name').text()).toContain('已添加')

    // 「可添加」整列与能力特性都不回来
    expect(w.text()).not.toContain('可添加')
    expect(w.text()).not.toContain('能力特性')
  })

  it('勾选后确认：按勾选顺序回传，底部只留已选数 + 取消 + 确认引入', async () => {
    const w = mountDialog()
    await open(w)
    await rowOf(w, 'agnes-3.0-flash').find('input').setValue(true)
    await nextTick()
    await rowOf(w, 'mimo-v2.5-flash').find('input').setValue(true)
    await nextTick()
    expect(w.find('.pmd-foot__count').text()).toContain('2')

    // 主按钮不再复述已选数：页脚「已选 N 个」已是唯一出口
    const confirm = w.findAll('button').find((b) => b.text().includes('确认引入'))!
    await confirm.trigger('click')
    expect(w.emitted('confirm')?.[0]).toEqual([['agnes-3.0-flash', 'mimo-v2.5-flash']])
  })

  /* 2026-11-29 P0：单选时省掉「关弹窗 → 回列表找行 → 点配置」的折返。 */
  it('单选「引入并配置」：只在已选 1 个且宿主支持配置时出现', async () => {
    const w = mount(PullModelsDialog, {
      props: { models: MODELS, registered: [], allowConfigure: true },
      global: { stubs: { teleport: true } },
    })
    await open(w)
    expect(w.findAll('.pmd-foot button').some((b) => b.text() === '引入并配置')).toBe(false)

    await rowOf(w, 'gpt-4o').find('input').setValue(true)
    await nextTick()
    const configure = w.findAll('.pmd-foot button').find((b) => b.text() === '引入并配置')!
    expect(configure).toBeTruthy()

    // 多选回到批量语义，直达配置入口消失
    await rowOf(w, 'agnes-3.0-flash').find('input').setValue(true)
    await nextTick()
    expect(w.findAll('.pmd-foot button').some((b) => b.text() === '引入并配置')).toBe(false)

    await rowOf(w, 'agnes-3.0-flash').find('input').setValue(false)
    await nextTick()
    await w.findAll('.pmd-foot button').find((b) => b.text() === '引入并配置')!.trigger('click')
    expect(w.emitted('confirmConfigure')?.[0]).toEqual([['gpt-4o']])
    expect(w.emitted('closed')).toBeTruthy()
  })

  /* 2026-11-11 用户评审：上游清单是混合的，对话弹窗默认只推荐对话模型；
     不硬藏——切「全部模型」仍可选，非对话行带类型标。规则由后端推断传入 types。 */
  it('类型视图：默认推荐对话，向量 / 重排收进「全部模型」并带类型标', async () => {
    const types = {
      'BAAI/bge-m3': 'embedding',
      'BAAI/bge-reranker-v2-m3': 'reranker',
    }
    const w = mountDialog(['deepseek-v4.1-flash'], '', MODELS, types)
    await open(w)
    expect(rowIds(w)).not.toContain('BAAI/bge-m3')
    expect(rowIds(w)).not.toContain('BAAI/bge-reranker-v2-m3')
    expect(w.find('.pmd-kind').text()).toContain('推荐对话 (6)')
    expect(w.find('.pmd-kind').text()).toContain('全部模型 (8)')

    await switchKind(w, '全部模型')
    expect(rowIds(w)).toContain('BAAI/bge-m3')
    expect(rowOf(w, 'BAAI/bge-m3').text()).toContain('向量')
    expect(rowOf(w, 'BAAI/bge-reranker-v2-m3').text()).toContain('重排')

    // 重开弹窗回默认推荐视图（上次切到全部不该成为下一次的默认）
    await open(w)
    expect(rowIds(w)).not.toContain('BAAI/bge-m3')
  })

  it('没有分类页签，也没有「建议归入哪张卡」的判词（推荐/全部是筛选，不是分类页签）', async () => {
    const w = mountDialog([], '', MODELS)
    await open(w)
    expect(w.find('.pmd-tab').exists()).toBe(false)
    expect(w.find('.pmd-tabs').exists()).toBe(false)
    expect(w.text()).not.toContain('非对话')
    expect(w.text()).not.toContain('建议归入')
    expect(w.text()).not.toContain('不在此添加')
    expect(w.findAll('.pmd-row')).toHaveLength(MODELS.length)
  })

  it('表头全选只数可添加的行；空清单给空态且勾不动', async () => {
    const w = mountDialog()
    await open(w)
    // 默认 8 个上游模型里 1 个已添加 → 可添加 7 个
    expect(w.find('.pmd-cols__pick input').attributes('aria-label')).toBe('全选当前可添加的 7 个模型')
    // 2026-12-09 文案降噪：默认不再常驻「引入后点该行配置」的交互说明（步骤在引入后的模型行里）
    expect(w.text()).not.toContain('引入后可点该行')

    await w.find('.pmd-cols__pick input').setValue(true)
    await nextTick()
    expect(w.find('.pmd-foot__count').text()).toContain('7')

    const empty = mount(PullModelsDialog, {
      props: { models: [], registered: [] },
      global: { stubs: { teleport: true } },
    })
    await open(empty)
    expect(empty.find('.pmd-empty').text()).toContain('没有拉取到模型')
    // 空清单：表头那枚全选点不动，标题也说明没有可添加的
    expect(empty.find('.pmd-cols__pick input').attributes('disabled')).toBeDefined()
    expect(empty.find('.pmd-cols__pick').attributes('title')).toBe('当前列表没有可添加的模型')
  })

  it('全选只作用于当前搜索结果里的可添加行', async () => {
    const w = mountDialog(['deepseek-v4.1-flash'])
    await open(w)
    await w.find('.pmd-filter').setValue('flash')
    await nextTick()
    expect(rowIds(w)).toEqual(['agnes-3.0-flash', 'mimo-v2.5-flash'])
    await w.find('.pmd-cols__pick input').setValue(true)
    await nextTick()
    expect(w.find('.pmd-foot__count').text()).toContain('2')

    // 切到「全部」，已添加那行仍在搜索命中里，但它勾不动、也没被全选带上
    await switchView(w, '全部')
    const addedRow = rowOf(w, 'deepseek-v4.1-flash')
    expect((addedRow.find('input').element as HTMLInputElement).checked).toBe(false)
    expect(addedRow.find('input').attributes('disabled')).toBeDefined()
  })

  it('分段控件兑现 tablist 键盘契约：roving tabindex + 方向键切视图', async () => {
    const w = mountDialog()  // 已添加 deepseek-v4.1-flash
    await open(w)
    expect(w.findAll('.pmd-view .mk-seg__item').map((b) => b.attributes('tabindex')))
      .toEqual(['0', '-1', '-1'])

    await w.findAll('.pmd-view .mk-seg__item')[0].trigger('keydown', { key: 'ArrowRight' })
    await nextTick()
    expect(w.findAll('.pmd-view .mk-seg__item').map((b) => b.attributes('aria-selected')))
      .toEqual(['false', 'true', 'false'])
    expect(w.findAll('.pmd-view .mk-seg__item')[1].attributes('tabindex')).toBe('0')
    // 真的换了视图：只剩已添加的那一行
    expect(w.findAll('.pmd-row .pmd-row__id').map((r) => r.text())).toEqual(['deepseek-v4.1-flash'])

    await w.findAll('.pmd-view .mk-seg__item')[1].trigger('keydown', { key: 'Home' })
    await nextTick()
    expect(w.findAll('.pmd-view .mk-seg__item')[0].attributes('aria-selected')).toBe('true')
    expect(w.findAll('.pmd-row')).toHaveLength(7)
  })

  it('手动录入是兜底出口：点链接只发事件，不携带勾选', async () => {
    const w = mountDialog()
    await open(w)
    await w.find('.pmd-manual').trigger('click')
    expect(w.emitted('manual')).toHaveLength(1)
    expect(w.emitted('confirm')).toBeUndefined()
  })

  /* 2026-11-04 用户「这两个拉取，弹窗怎么还不一样呢」：向量 / 重排复用这同一张弹窗。
     2026-11-05 模型池上线后它不再是单选——一次可以勾几个进池子，
     所以这里钉的是「同形状 + 已有模型标已添加 + 不给手动录入」。 */
  it('向量 / 重排也用这张弹窗：标题带上文、多选、已有模型标「已添加」、不给手动录入', async () => {
    const w = mount(PullModelsDialog, {
      props: { title: '添加向量模型（Embedding）', models: ['BAAI/bge-m3', 'BAAI/bge-reranker-v2-m3'], registered: ['BAAI/bge-m3'], allowManual: false, hint: '' },
      global: { stubs: { teleport: true } },
    })
    await open(w)
    expect(w.find('.mk-modal__title').text()).toBe('添加向量模型（Embedding）')
    // 与对话卡同一张弹窗：勾选框 + 表头全选、没有 radio；hint 空串时说明行整条不渲染
    expect(w.findAll('input[type="radio"]')).toHaveLength(0)
    expect(w.findAll('.pmd-row input[type="checkbox"]')).toHaveLength(1)
    expect(w.find('.pmd-cols__pick input').exists()).toBe(true)
    expect(w.find('.pmd-hint').exists()).toBe(false)
    expect(w.find('.pmd-manual').exists()).toBe(false)

    // 已添加的那个在「未添加」里不出现；勾上剩下那个就回传
    await rowOf(w, 'BAAI/bge-reranker-v2-m3').find('input').setValue(true)
    await nextTick()
    expect(w.find('.pmd-foot__count').text()).toContain('1')
    await w.findAll('.pmd button').find((b) => b.text() === '确认引入')!.trigger('click')
    expect(w.emitted('confirm')?.[0]).toEqual([['BAAI/bge-reranker-v2-m3']])
  })

  /* 2026-11-05 合并弹窗：连接段由宿主注入，弹窗只负责标题下那行读数与本段动作。 */
  /* 2026-11-07：弹窗只做「搜索并勾选模型」——连接回页顶的「服务连接」卡，
     弹窗里既没有 conn 槽也没有标题下那行连接读数（两处同一事实会互相打架）。 */
  it('弹窗不含连接段与连接读数：连接只属于页顶那张卡', async () => {
    const w = mount(PullModelsDialog, {
      props: { models: ['m-1'], registered: [] },
      global: { stubs: { teleport: true } },
    })
    await open(w)
    expect(w.find('.pmd-conn').exists()).toBe(false)
    expect(w.find('.pmd-head__state').exists()).toBe(false)
    // 标题行只剩「标题 + 关闭」两件事，没有标题下方的读数行
    expect(w.find('.mk-modal__head').text()).toBe('添加模型')
    // 关闭钮必须是 SVG 图标，不能再依赖系统字体里可能缺失的 U+2715 字符
    expect(w.find('.mk-modal__close svg').exists()).toBe(true)
  })

  /* 合并弹窗后「获取模型 / 重新获取」在弹窗里：拉取归宿主（它持有地址与密钥），
     弹窗只发意图；拉取中与过期时清单区说清状态，确认按钮点不动。 */
  it('「获取模型」只发 refetch；拉取中与过期时清单区说清状态', async () => {
    const w = mount(PullModelsDialog, {
      props: { models: [], registered: [] },
      global: { stubs: { teleport: true } },
    })
    await open(w)
    await w.findAll('.pmd-toolbar button').find((b) => b.text() === '获取模型')!.trigger('click')
    expect(w.emitted('refetch')).toHaveLength(1)

    await w.setProps({ loading: true })
    expect(w.find('.pmd-list').text()).toContain('正在拉取模型清单')
    // 拉取中不摆出旧行，确认按钮也点不动
    expect(w.findAll('.pmd-row')).toHaveLength(0)
    expect(w.findAll('.pmd-foot button').find((b) => b.text() === '确认引入')!.attributes('disabled')).toBeDefined()

    await w.setProps({ loading: false, error: '连接被拒绝' })
    expect(w.find('.pmd-empty--bad').text()).toBe('连接被拒绝')

    await w.setProps({ error: '', models: ['m-1', 'm-2'], stale: true })
    expect(w.find('.pmd-list--stale').text()).toContain('清单已过期')
    expect(w.findAll('.pmd-foot button').find((b) => b.text() === '确认引入')!.attributes('disabled')).toBeDefined()
  })

  it('全部已添加时空态只说「暂无模型」，表头全选点不动', async () => {
    const all = mount(PullModelsDialog, {
      props: { models: ['BAAI/bge-m3'], registered: ['BAAI/bge-m3'] },
      global: { stubs: { teleport: true } },
    })
    await open(all)
    expect(all.findAll('.pmd-row')).toHaveLength(0)
    expect(all.find('.pmd-empty').text()).toBe('暂无模型')
    expect(all.find('.pmd-cols__pick input').attributes('disabled')).toBeDefined()

    await switchView(all, '已添加')
    expect(all.findAll('.pmd-row')).toHaveLength(1)
    expect(all.find('.pmd-row input').attributes('disabled')).toBeDefined()
  })

  /* 2026-10-26 用户「拉取模型那里可以测试了」：勾选前就地验一次，
     结果只落本行；点「测试」不得顺带切换勾选。 */
  it('就地测试：成功显耗时、失败显「连接失败」（原因进 title），且不误触勾选', async () => {
    testMock.mockResolvedValueOnce({ data: { data: { durationMs: 845, content: '好的' } } })
    const w = mountDialog([], 'platform')
    await open(w)

    await rowOf(w, 'deepseek-v4.1-flash').find('.pmd-row__test').trigger('click')
    await flushPromises()
    expect(testMock).toHaveBeenCalledWith('platform', { modelId: 'deepseek-v4.1-flash' })
    const okRes = rowOf(w, 'deepseek-v4.1-flash').find('.pmd-row__res')
    expect(okRes.text()).toBe('已连通 · 845ms')
    expect(okRes.classes()).toContain('is-ok')
    expect((rowOf(w, 'deepseek-v4.1-flash').find('input').element as HTMLInputElement).checked).toBe(false)

    testMock.mockRejectedValueOnce({ message: 'HTTP 401' })
    await rowOf(w, 'agnes-3.0-flash').find('.pmd-row__test').trigger('click')
    await flushPromises()
    const bad = rowOf(w, 'agnes-3.0-flash').find('.pmd-row__res')
    // 2026-11-11 用户评审：失败要带可行动的短判词（401 / 超时 / 连不上），不只「连接失败」
    expect(bad.text()).toBe('失败 · 401')
    expect(bad.classes()).toContain('is-bad')
    expect(bad.attributes('title')).toContain('401')
  })

  it('未传 providerId 时不渲染测试动作（独立复用时保持纯勾选）', async () => {
    const w = mountDialog()
    await open(w)
    expect(w.find('.pmd-row__test').exists()).toBe(false)
  })

  it('同一上游多别名：非裸 id 标注「同一上游：裸 id」', async () => {
    const w = mountDialog([], '', ['muse-ember-1.1', 'meta/muse-ember-1.1:free', 'BAAI/bge-m3'])
    await open(w)
    expect(rowOf(w, 'meta/muse-ember-1.1:free').find('.pmd-row__alias-hint').text()).toBe('同一上游：muse-ember-1.1')
    expect(rowOf(w, 'BAAI/bge-m3').find('.pmd-row__alias-hint').exists()).toBe(false)
  })

  /* R12（2026-12-21）：/admin/system-settings?tab=api → 配置 → ＋ 添加模型。打开先「拉取中…」，
     清单到达后面板从 344px 长到 940px，底部「取消」被顶下 298px（1440×1000 实测）。
     根因：面板只有 max-height、没有定高，.pmd-list 的 flex:1 没有可分配的高度可吃。
     修法：面板定高 + body flex 吃满剩余高度 + list 自己滚；底栏是滚动区外的兄弟节点。
     jsdom 不做布局，这里锁 CSS 契约与 DOM 归属；矩形实测见 evidence/r12-api-*.png + json。 */
  it('R12：面板定高、清单区吃剩余高度自己滚；loading → loaded 取消按钮始终在滚动区外的底栏', async () => {
    const src = readFileSync(resolve(process.cwd(), 'src/views/admin/PullModelsDialog.vue'), 'utf8')
    const css = src.match(/<style[^>]*>([\s\S]*?)<\/style>/)![1]
    const rule = (selector: string) => {
      const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return css.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))?.[1] ?? ''
    }
    expect(rule('.pmd.mk-modal__panel')).toMatch(/height:\s*min\([^;]*calc\(100vh - 60px\)/)
    expect(rule('.pmd .mk-modal__body')).toMatch(/flex:\s*1 1 auto/)
    expect(rule('.pmd .mk-modal__body')).toMatch(/min-height:\s*0/)
    expect(rule('.pmd-list')).toMatch(/flex:\s*1 1 auto/)
    expect(rule('.pmd-list')).toMatch(/min-height:\s*0/)
    expect(rule('.pmd-list')).toContain('overflow-y: auto')

    const w = mount(PullModelsDialog, {
      props: { models: [], registered: [], loading: true },
      global: { stubs: { teleport: true } },
    })
    await open(w)
    const cancel = () => w.find('.pmd-foot button.mk-btn:not(.mk-btn--primary)')
    expect(cancel().text()).toBe('取消')
    expect(w.find('.pmd-list').text()).toContain('正在拉取模型清单')
    // 取消在底栏（滚动区外），不在会随行数变化的 .pmd-list 里
    expect(w.find('.pmd-list').element.closest('.mk-modal__body')).not.toBeNull()
    expect(w.find('.pmd-list .pmd-foot').exists()).toBe(false)
    expect(w.find('.mk-modal__body .pmd-foot').exists()).toBe(false)
    expect(w.find('.pmd > .mk-modal__foot.pmd-foot').exists()).toBe(true)

    await w.setProps({ loading: false, models: ['m-1', 'm-2', 'm-3'] })
    await nextTick()
    expect(w.findAll('.pmd-row')).toHaveLength(3)
    // 行数变化只影响 .pmd-list 内部：取消仍渲染在滚动区外的底栏
    expect(cancel().text()).toBe('取消')
    expect(w.find('.pmd-list .pmd-foot').exists()).toBe(false)
    expect(w.find('.mk-modal__body .pmd-foot').exists()).toBe(false)
    expect(w.find('.pmd > .mk-modal__foot.pmd-foot').exists()).toBe(true)
  })
})
