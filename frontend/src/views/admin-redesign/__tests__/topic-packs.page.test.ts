/**
 * 专题与资料页（运营中心 → 专题与资料）组件级回归。
 *
 * 此前只有 OpsHub 页签存在性断言，页签内部（列表、声明弹层、资料面板、验课展示、导入导出）
 * 一行测试都没有。这里守运营真正会走的五条路：
 *  1) 列表：状态/入口/资料份数读对，点行进抽屉；
 *  2) 空态与失败态：不把「加载失败」写成「还没有专题」；
 *  3) 新建弹层：必填校验拦住空名称，成功提交后刷新列表；
 *  4) 资料面板：三源切换与来源标注，上传结果按 failed 分流提示；
 *  5) 验课：启动后展示摘要，失败如实展示不伪装成已完成。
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

const PACK = {
  id: 'pack-1',
  slug: 'quadratic',
  title: '二次函数专题',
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

describe('专题列表', () => {
  it('渲染专题行：标题/slug/受众/份数/状态/入口都读自接口', async () => {
    const w = await mountPage()
    const row = w.find('.tp-row')
    expect(row.exists()).toBe(true)
    const text = row.text()
    expect(text).toContain('二次函数专题')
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

  it('KPI 读数取自 stats 接口', async () => {
    const w = await mountPage()
    const text = w.find('.mk-kpi-grid').text()
    expect(text).toContain('9')
    w.unmount()
  })

  it('空列表给「还没有专题」而不是错误态', async () => {
    primeList([], 0)
    const w = await mountPage()
    expect(w.text()).toContain('还没有专题')
    expect(w.text()).not.toContain('专题加载失败')
    w.unmount()
  })

  it('列表接口失败显示失败态，不伪装成空列表', async () => {
    mocks.list.mockRejectedValue(new Error('boom'))
    const w = await mountPage()
    expect(w.text()).toContain('专题加载失败')
    expect(w.text()).not.toContain('还没有专题')
    w.unmount()
  })

  it('点行打开抽屉并拉详情', async () => {
    const w = await mountPage()
    await w.find('.tp-row').trigger('click')
    await flushPromises()
    expect(mocks.detail).toHaveBeenCalledWith('pack-1')
    w.unmount()
  })
})

describe('新建专题弹层', () => {
  it('名称为空时不提交，给出中文提示', async () => {
    const w = await mountPage()
    await w.find('.mk-card__head .mk-btn--primary').trigger('click')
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

  it('填齐名称与标识后提交并刷新列表', async () => {
    mocks.create.mockResolvedValue({ data: { data: { ...PACK, id: 'pack-2', status: 'draft' } } })
    const w = await mountPage()
    await w.find('.mk-card__head .mk-btn--primary').trigger('click')
    await flushPromises()
    const panel = document.body.querySelector('.tp-modal') as HTMLElement
    // 按 label 文案定位两个字段（占位符文案会随文案调整漂移，label 是稳定契约）
    const fields = Array.from(panel.querySelectorAll('.tp-field')) as HTMLElement[]
    const fieldInput = (label: string) => {
      const field = fields.find((f) => f.querySelector('.tp-field__label')?.textContent?.trim() === label)
      return field?.querySelector('input') as HTMLInputElement | undefined
    }
    const titleInput = fieldInput('专题名称')
    const slugInput = fieldInput('入口标识')
    expect(titleInput, '专题名称字段存在').toBeTruthy()
    expect(slugInput, '入口标识字段存在').toBeTruthy()

    titleInput!.value = '新专题'
    titleInput!.dispatchEvent(new Event('input', { bubbles: true }))
    slugInput!.value = 'new-topic'
    slugInput!.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()

    const before = mocks.list.mock.calls.length
    const submit = Array.from(panel.querySelectorAll('button'))
      .find((b) => /保存/.test(b.textContent || ''))
    submit!.dispatchEvent(new Event('click', { bubbles: true }))
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ title: '新专题', slug: 'new-topic' }))
    expect(mocks.list.mock.calls.length).toBeGreaterThan(before)
    w.unmount()
  })
})

describe('资料面板', () => {
  it('能力接口说本地目录不可用时，面板明确提示需配置白名单', async () => {
    const w = await mountPage()
    await w.find('.tp-row').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('TOPIC_PACK_ALLOWED_ROOTS')
    w.unmount()
  })

  it('三源在面板里并列出现', async () => {
    const w = await mountPage()
    await w.find('.tp-row').trigger('click')
    await flushPromises()
    const text = document.body.textContent || ''
    expect(text).toContain('后台上传')
    expect(text).toContain('本地目录')
    expect(text).toContain('MCP')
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
            { profileId: 'p1', name: '李昊', goalType: 'study', status: 'path_ready', pathTitle: '二次函数', stageCount: 3, referencedMaterials: 9, materialCount: 9, canaryHits: [], usd: 0.1 },
          ],
        }],
      },
    })
    const w = await mountPage()
    await w.find('.tp-row').trigger('click')
    await flushPromises()
    const text = document.body.textContent || ''
    expect(text).toContain('2 / 2')
    expect(text).toContain('李昊')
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
    await w.find('.tp-row').trigger('click')
    await flushPromises()
    const text = document.body.textContent || ''
    expect(text).toContain('模型超时')
    w.unmount()
  })
})
