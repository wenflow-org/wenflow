/**
 * goal→path 资料采集接线单测（全 mock：无网络、无 LLM）。
 *
 * 覆盖验收四点：
 *  1) needsMaterial 缺失 → 采集函数不被调用（零成本）
 *  2) 有需求 → resources.materials 被写入（含 pack 大纲/要点 + sectionId）
 *  3) 采集抛错 → 路径生成继续（fail-open）且记录 note + warn 日志
 *  4) 开关 MATERIAL_COLLECTION_DISABLED=1 → 不调用
 *
 * 额外覆盖：goal-path-visible-summary 白名单是否透传 needsMaterial。
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { buildGoalPathVisibleSummary } from '../../services/learning/goal-path-visible-summary'
import { writeMaterial } from '../../services/materials/material-store'

// 2026-10-08：原手写 mock 用 `goalFinalPayload.xxx` 旧路径（与内部 source 形状不匹配，
// pick() 全落空）；改为 requireActual 真默认配置，与现网（agent_lab_configs 为空）一致。
jest.mock('../../services/agents/agent-config.service', () => {
  const actual = jest.requireActual('../../services/agents/agent-config.service')
  return {
    getPathAgentInputConfig: jest.fn(async () => actual.DEFAULT_PATH_AGENT_INPUT_CONFIG),
  }
})

jest.mock('../../services/learning/learning.service', () => ({ __esModule: true, default: {} }))

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))

// 采集依赖（search/fetch）全 mock，避免任何真实网络加载
jest.mock('../../services/search', () => ({ searchWeb: jest.fn() }))
jest.mock('../../services/fetch', () => ({ fetchWeb: jest.fn() }))

// 只 mock 采集入口；hasMaterialNeed 用真实实现（验证早退判定语义）
jest.mock('../../skills/path-material-collect', () => ({
  ...jest.requireActual('../../skills/path-material-collect'),
  collectMaterialForGoal: jest.fn(),
}))

// 联网插件开关（2026-12-10）：path 侧直调采集，不经 executeSkill 的 plugin-gate，必须自检。
jest.mock('../../services/plugins/plugin-states.service', () => ({
  isPluginEnabledSync: jest.fn(() => true),
}))

import pathOrchestrator from '../path.coordinator'
import { collectMaterialForGoal } from '../../skills/path-material-collect'
import { isPluginEnabledSync } from '../../services/plugins/plugin-states.service'
import { logger } from '../../utils/logger'

// 绝对适配门（material-fit）在统一判定层配置好时会真的打决策模型，结果随网络波动，导致
// 「自动扫库/附件注入」用例时红时绿。本文件是资料接线单测（全 mock），文件级关掉 fit gate，
// 只验证选择→注入链路；rerank 闸在自动扫库用例里单独关。
process.env.MATERIAL_FIT_GATE_DISABLED = '1';
afterAll(() => { delete process.env.MATERIAL_FIT_GATE_DISABLED; });

type PreviewInput = Parameters<typeof pathOrchestrator.previewNormalizedGoalInput>[0]

const collectMock = collectMaterialForGoal as jest.Mock
const pluginEnabledMock = isPluginEnabledSync as jest.Mock
const warnMock = logger.warn as jest.Mock
const infoMock = logger.info as jest.Mock

const NEED = {
  kind: '指南',
  title: '《3-6 岁儿童学习与发展指南》',
  why: '路径要按官方领域设计',
  queries: ['3-6岁儿童学习与发展指南'],
}

const VISIBLE_BASE: Record<string, unknown> = {
  surfaceGoal: '按指南设计幼儿活动',
  realProblem: '没读过指南，活动设计没依据',
  painPoints: ['不知道从哪下手'],
  constraintsAndBoundaries: [],
  currentBaseline: { level: 'beginner', evidence: null },
  resources: { timeBudget: '每周3小时', timeBudgetCadence: 'per_week', timePerWeek: '每周3小时', timePerSession: '45分钟', timeHorizon: '1个月', deadlineText: '1个月' },
  successCriteria: { observableResult: '产出一次活动方案', acceptanceCheck: null },
  confirmedProposal: { learningDirection: '指南落地', firstDeliverable: '一份活动方案', keyStages: ['读懂领域', '设计活动'], outOfScope: [], scopeSize: null },
}

const VISIBLE_WITH_NEED = { ...VISIBLE_BASE, needsMaterial: NEED }

const FAKE_PACK_RESULT = {
  status: 'ok' as const,
  pack: {
    title: '《3-6 岁儿童学习与发展指南》',
    publisher: '教育部',
    sourceTier: 'official' as const,
    sourceUrl: 'https://www.moe.gov.cn/example',
    version: '2012',
    fetchedAt: '2026-01-02T03:04:05.000Z',
    license: null,
    tldr: '健康/语言/社会/科学/艺术五大领域。',
    sections: [{ id: 's-1', title: '健康领域', summary: '身心状况/动作发展/生活习惯' }],
    keyPoints: [{ text: '健康领域包含三方面目标', cite: '健康包括……', sourceUrl: 'https://www.moe.gov.cn/example' }],
  },
  provenance: [{ pointId: 'p-1', sourceUrl: 'https://www.moe.gov.cn/example', quote: '健康包括……' }],
  coverage: { covered: ['健康领域'], missing: [] },
  notes: [],
}

afterEach(() => {
  collectMock.mockReset()
  pluginEnabledMock.mockReturnValue(true)
  warnMock.mockReset()
  infoMock.mockReset()
  delete process.env.MATERIAL_COLLECTION_DISABLED
  delete process.env.MATERIAL_COLLECTION_TIMEOUT_MS
  delete process.env.MATERIAL_UPLOAD_INJECTION_DISABLED
  delete process.env.MATERIAL_SEMANTIC_DISABLED
  if (uploadRoot) {
    try { fs.rmSync(uploadRoot, { recursive: true, force: true }) } catch { /* 忽略清理失败 */ }
    uploadRoot = ''
  }
  delete process.env.MATERIAL_UPLOAD_DIR
})

// ---- 附件（用户上传资料）测试夹具：真实落盘到临时目录，读路径与生产同构 ----
let uploadRoot = ''

/** 固定 preview 的锚点（断言依赖第一条 cite 逐字不变）；其余 heading 用通用 preview。 */
const SEED_ANCHOR_PREVIEWS: Record<string, string> = {
  '一、健康领域': '健康包括身心状况、动作发展和生活习惯三个方面',
  '二、语言领域': '语言领域包括倾听与表达、阅读与书写准备',
}

function seedUpload(
  userId: string,
  name = '指南附件.pdf',
  // 缺省第三条 heading 含查询（按指南设计幼儿活动）的 ≥4 字片段「幼儿活动」→ phrase 排序加权命中
  headings: string[] = ['一、健康领域', '二、语言领域', '三、幼儿活动设计']
) {
  if (!uploadRoot) {
    uploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wenflow-upload-'))
    process.env.MATERIAL_UPLOAD_DIR = uploadRoot
  }
  writeMaterial({
    id: '11111111-2222-3333-4444-555555555555',
    userId,
    name,
    ext: '.pdf',
    format: 'pdf',
    size: 100,
    charCount: 400,
    structure: {
      pageCount: 2, slideCount: 0, sheetCount: 0, headingCount: headings.length,
      tableCount: 0, listCount: 0, paragraphCount: 8, chunkCount: 2,
    },
    anchors: headings.map((heading, index) => ({
      heading,
      location: String(index + 1),
      preview: SEED_ANCHOR_PREVIEWS[heading] || `${heading} 的原文片段`,
    })),
    warnings: [],
    createdAt: '2026-09-22T00:00:00.000Z',
  }, '附件正文……')
}

/** 联网资料夹具：与采集链回填的 materialId 同 id，正文带多个 ATX 标题（供宽化重建）。 */
function seedWebMaterial(userId: string, id: string, headings: string[], name = '联网资料正文缓存') {
  if (!uploadRoot) {
    uploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wenflow-upload-'))
    process.env.MATERIAL_UPLOAD_DIR = uploadRoot
  }
  writeMaterial({
    id,
    userId,
    name,
    ext: '.md',
    format: 'markdown',
    size: 1000,
    charCount: 2000,
    origin: 'web',
    sourceUrl: 'https://www.moe.gov.cn/example',
    fetchedAt: '2026-01-02T03:04:05.000Z',
    structure: {
      pageCount: 0, slideCount: 0, sheetCount: 0, headingCount: headings.length,
      tableCount: 0, listCount: 0, paragraphCount: headings.length, chunkCount: headings.length,
    },
    anchors: headings.map((heading, index) => ({
      heading,
      location: String(index + 1),
      preview: `${heading}的原文片段`,
    })),
    warnings: [],
    createdAt: '2026-01-02T03:04:05.000Z',
  }, headings.map((heading) => `# ${heading}\n\n${heading}的原文片段`).join('\n\n'))
}

describe('goal-path-visible-summary：needsMaterial 白名单透传', () => {
  it('understanding.needsMaterial 进入 visibleSummary', () => {
    const visible = buildGoalPathVisibleSummary({
      understanding: { surface_goal: 'x', needsMaterial: NEED },
      confirmedProposal: null,
      collected: {},
    })
    expect(visible.needsMaterial).toEqual(NEED)
  })

  it('缺 title / 为空时不透传（返回 null，保持既有字段行为不变）', () => {
    expect(buildGoalPathVisibleSummary({ understanding: {}, collected: {} }).needsMaterial).toBeNull()
    expect(buildGoalPathVisibleSummary({ understanding: { needsMaterial: {} }, collected: {} }).needsMaterial).toBeNull()
    expect(buildGoalPathVisibleSummary({ understanding: { needsMaterial: { title: '  ' } }, collected: {} }).needsMaterial).toBeNull()
  })
})

describe('path.coordinator 资料采集接线', () => {
  it('needsMaterial 缺失 → 采集函数不被调用，materials 不写入', async () => {
    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_BASE,
    } as unknown as PreviewInput)

    expect(collectMock).not.toHaveBeenCalled()
    expect(result.userProfile.normalizedInput.resources.materials).toBeUndefined()
  })

  it('联网插件停用 → 不调用采集、不写 materials（管理员开关对内部入口同样生效）', async () => {
    pluginEnabledMock.mockReturnValue(false)

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_WITH_NEED,
    } as unknown as PreviewInput)

    expect(collectMock).not.toHaveBeenCalled()
    expect(result.userProfile.normalizedInput.resources.materials).toBeUndefined()
    expect(infoMock.mock.calls.some(([message]) => String(message).includes('联网插件已停用'))).toBe(true)
  })

  it('有需求 → 调用采集并写入 resources.materials（含 sections[].id / keyPoints）', async () => {    collectMock.mockResolvedValue([FAKE_PACK_RESULT])

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_WITH_NEED,
    } as unknown as PreviewInput)

    expect(collectMock).toHaveBeenCalledTimes(1)
    const [needsArg, optionsArg] = collectMock.mock.calls[0]
    expect(Array.isArray(needsArg) ? needsArg[0].title : needsArg.title).toBe(NEED.title)
    expect(optionsArg?.signal).toBeDefined()

    const materials = result.userProfile.normalizedInput.resources.materials
    expect(materials).toHaveLength(1)
    expect(materials[0].pack.sections[0].id).toBe('s-1')
    expect(materials[0].pack.keyPoints[0].cite).toBe('健康包括……')
  })

  it('首采宽化（2026-11-23 带宽审计）：采集包按入库正文重建章节树，缺口信息不丢', async () => {
    process.env.MATERIAL_SEMANTIC_DISABLED = '1'
    const materialId = '99999999-8888-7777-6666-555555555555'
    const headings = ['一、健康领域', '二、语言领域', '三、社会领域', '四、科学领域', '五、艺术领域', '六、实施建议', '七、评价方式', '八、家园共育']
    seedWebMaterial('u1', materialId, headings)
    collectMock.mockResolvedValue([{
      ...FAKE_PACK_RESULT,
      status: 'partial' as const,
      pack: { ...FAKE_PACK_RESULT.pack, materialId },
      // 覆盖较完整的 partial（缺口不超过已覆盖）→ 保留，缺口照常透传
      coverage: { covered: ['健康领域', '语言领域'], missing: ['社会领域'] },
    }])

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_WITH_NEED,
    } as unknown as PreviewInput)

    const materials = result.userProfile.normalizedInput.resources.materials
    expect(materials).toHaveLength(1)
    // 采集链原本只给 1 个章节；宽化后按入库正文重建（标题 8 条 + 正文行兜底，与「库优先」同口径）
    expect(materials[0].pack.sections.length).toBeGreaterThan(5)
    expect(materials[0].pack.sections.map((section: unknown) => (section as { title?: string }).title)).toContain('八、家园共育')
    // 采集链判定的缺口与状态保留（不能被重建包的空覆盖冒充完整）
    expect(materials[0].coverage.missing).toEqual(['社会领域'])
    expect(materials[0].status).toBe('partial')
    expect(materials[0].notes.join(' ')).toContain('重建章节树')
    delete process.env.MATERIAL_SEMANTIC_DISABLED
  })

  it('零星局部的 partial（缺口多于已覆盖）→ 按未命中丢弃，不进入路径', async () => {
    process.env.MATERIAL_SEMANTIC_DISABLED = '1'
    const materialId = '88888888-7777-6666-5555-444444444444'
    seedWebMaterial('u1', materialId, ['三、简答题', '四、论述题'])
    collectMock.mockResolvedValue([{
      ...FAKE_PACK_RESULT,
      status: 'partial' as const,
      pack: { ...FAKE_PACK_RESULT.pack, materialId },
      coverage: { covered: ['三、简答题', '四、论述题'], missing: ['exam_paper', '专升本教育学真题', '教育学专升本简答论述真题'] },
    }])

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_WITH_NEED,
    } as unknown as PreviewInput)

    const materials = result.userProfile.normalizedInput.resources.materials
    expect(materials).toHaveLength(1)
    expect(materials[0].status).toBe('not_found')
    expect(materials[0].pack).toBeNull()
    expect(materials[0].notes.join(' ')).toContain('按未命中丢弃')
    delete process.env.MATERIAL_SEMANTIC_DISABLED
  })

  it('采集抛错 → fail-open：路径生成继续，materials 记 note + 一条 warn', async () => {
    collectMock.mockRejectedValue(new Error('检索服务不可用'))

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_WITH_NEED,
    } as unknown as PreviewInput)

    // 路径生成继续：基础输入仍在
    expect(result.userProfile.normalizedInput.learnerProfile.surfaceGoal).toBe('按指南设计幼儿活动')
    const materials = result.userProfile.normalizedInput.resources.materials
    expect(materials).toHaveLength(1)
    expect(materials[0].status).toBe('not_found')
    expect(materials[0].notes.join(' ')).toContain('fail-open')
    expect(warnMock).toHaveBeenCalledTimes(1)
  })

  it('开关关闭（MATERIAL_COLLECTION_DISABLED=1）→ 不调用采集', async () => {
    process.env.MATERIAL_COLLECTION_DISABLED = '1'

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_WITH_NEED,
    } as unknown as PreviewInput)

    expect(collectMock).not.toHaveBeenCalled()
    expect(result.userProfile.normalizedInput.resources.materials).toBeUndefined()
  })

  it('超时 → fail-open（不阻塞）', async () => {
    process.env.MATERIAL_COLLECTION_TIMEOUT_MS = '5'
    collectMock.mockImplementation(() => new Promise(() => { /* 永不 resolve，模拟检索卡死 */ }))

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_WITH_NEED,
    } as unknown as PreviewInput)

    const materials = result.userProfile.normalizedInput.resources.materials
    expect(materials[0].status).toBe('not_found')
    expect(materials[0].notes.join(' ')).toContain('TIMEOUT')
  })
})

describe('path.coordinator 附件注入（附件是主线）', () => {
  it('用户上传了附件但未声明 needsMaterial → 附件进入 materials，且联网采集零调用', async () => {
    seedUpload('u1')

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_BASE,
    } as unknown as PreviewInput)

    expect(collectMock).not.toHaveBeenCalled()
    const materials = result.userProfile.normalizedInput.resources.materials
    expect(materials).toHaveLength(1)
    expect(materials[0].status).toBe('ok')
    expect(materials[0].pack.sourceUrl).toContain('attachment://')
    expect(materials[0].pack.sections[0].id).toBe('s-1')
    expect(materials[0].pack.keyPoints[0].cite).toBe('健康包括身心状况、动作发展和生活习惯三个方面')
    expect(materials[0].notes.join(' ')).toContain('用户上传的本地附件')
  })

  it('附件 + 联网需求 → 合并，且**附件在前**（附件是主线，联网只补信息）', async () => {
    seedUpload('u1')
    collectMock.mockResolvedValue([FAKE_PACK_RESULT])

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_WITH_NEED,
    } as unknown as PreviewInput)

    const materials = result.userProfile.normalizedInput.resources.materials
    expect(materials).toHaveLength(2)
    expect(materials[0].pack.sourceUrl).toContain('attachment://')
    expect(materials[1].pack.sourceUrl).toBe('https://www.moe.gov.cn/example')
  })

  it('附件属于别的用户 → 不注入（用户隔离）', async () => {
    seedUpload('user-2')

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_BASE,
    } as unknown as PreviewInput)

    expect(result.userProfile.normalizedInput.resources.materials).toBeUndefined()
  })

  it('开关 MATERIAL_UPLOAD_INJECTION_DISABLED=1 → 附件不注入（灰度回滚）', async () => {
    seedUpload('u1')
    process.env.MATERIAL_UPLOAD_INJECTION_DISABLED = '1'

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_BASE,
    } as unknown as PreviewInput)

    expect(result.userProfile.normalizedInput.resources.materials).toBeUndefined()
  })

  it('附件与目标无 ≥4 字片段命中 → 仍注入（只日志不过滤），日志记 noPhraseHit', async () => {
    // 2026-10-21 对比裁决：片段闸门过滤会误杀"学科相关但措辞无重叠"的真引用资料（9/15），
    // 故降级为观测信号——selected 全量进资料包，无片段命中的名单只进日志。
    seedUpload('u1', '摄影构图笔记.pdf', ['一、摄影构图', '二、三分法'])

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u1',
      rawGoal: '按指南设计活动',
      visibleSummary: VISIBLE_BASE,
    } as unknown as PreviewInput)

    expect(collectMock).not.toHaveBeenCalled()
    expect(result.userProfile.normalizedInput.resources.materials).toHaveLength(1)
    const selectionLog = infoMock.mock.calls
      .map((call) => (call[0] === '[path-coordinator] 资料库选择' ? call[1] : null))
      .find(Boolean)
    expect(selectionLog?.noPhraseHit).toEqual(['摄影构图笔记.pdf'])
  })
})

describe('path.coordinator 显式挂载分支（资料跟路径生成走，2026-11-21）', () => {
  function seedMaterial(userId: string, id: string, name: string) {
    if (!uploadRoot) {
      uploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wenflow-upload-'))
      process.env.MATERIAL_UPLOAD_DIR = uploadRoot
    }
    writeMaterial({
      id,
      userId,
      name,
      ext: '.md',
      format: 'md',
      size: 10,
      charCount: 30,
      structure: {
        pageCount: null, slideCount: 0, sheetCount: 0, headingCount: 1,
        tableCount: 0, listCount: 0, paragraphCount: 1, chunkCount: 1,
      },
      anchors: [{ heading: '第一章', location: '1', preview: '片段' }],
      warnings: [],
      createdAt: '2026-11-21T00:00:00.000Z',
      origin: 'upload',
    } as unknown as Parameters<typeof writeMaterial>[0], '正文')
  }

  it('materialIds 提供时只按给定 id 直取记录建 pack（顺序保留），不做资料库排序', async () => {
    seedMaterial('u-explicit', '11111111-2222-3333-4444-555555555001', '第一份资料.md')
    seedMaterial('u-explicit', '11111111-2222-3333-4444-555555555002', '第二份资料.md')

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u-explicit',
      rawGoal: '学点东西',
      visibleSummary: VISIBLE_BASE,
      materialIds: ['11111111-2222-3333-4444-555555555002', '11111111-2222-3333-4444-555555555001'],
    } as unknown as PreviewInput)

    const materials = result.userProfile.normalizedInput.resources.materials
    expect(materials).toHaveLength(2)
    expect((materials as unknown as Array<{ pack: { materialId?: unknown } }>).map((entry) => entry.pack.materialId)).toEqual(['11111111-2222-3333-4444-555555555002', '11111111-2222-3333-4444-555555555001'])
    expect(infoMock.mock.calls.some((call) => String(call[0]) === '[path-coordinator] 资料挂载')).toBe(true)
  })

  it('挂载 id 缺失 → 忽略并留痕，不阻塞其余', async () => {
    seedMaterial('u-explicit', '11111111-2222-3333-4444-555555555001', '第一份资料.md')

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u-explicit',
      rawGoal: '学点东西',
      visibleSummary: VISIBLE_BASE,
      materialIds: ['missing-id', '11111111-2222-3333-4444-555555555001'],
    } as unknown as PreviewInput)

    const materials = result.userProfile.normalizedInput.resources.materials
    expect(materials).toHaveLength(1)
    expect(materials[0].pack.materialId).toBe('11111111-2222-3333-4444-555555555001')
    const attachLog = infoMock.mock.calls.find((call) => String(call[0]) === '[path-coordinator] 资料挂载')
    expect((attachLog?.[1] as { missing?: unknown } | null | undefined)?.missing).toEqual(['missing-id'])
  })

  it('显式空数组 → 零注入零扫描（新对话干净起步）', async () => {
    seedMaterial('u-explicit', '11111111-2222-3333-4444-555555555001', '第一份资料.md')

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u-explicit',
      rawGoal: '学点东西',
      visibleSummary: VISIBLE_BASE,
      materialIds: [],
    } as unknown as PreviewInput)

    expect(result.userProfile.normalizedInput.resources.materials).toBeUndefined()
    const attachLog = infoMock.mock.calls.find((call) => String(call[0]) === '[path-coordinator] 资料挂载')
    expect((attachLog?.[1] as { mode?: unknown } | null | undefined)?.mode).toBe('explicit-empty')
  })

  it('显式挂载 + goal 声明 needsMaterial → 不触发联网采集，避免外部结果顶掉挂载资料', async () => {
    seedMaterial('u-explicit', '11111111-2222-3333-4444-555555555001', '第一份资料.md')
    collectMock.mockClear()

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u-explicit',
      rawGoal: '按指南设计幼儿活动',
      visibleSummary: VISIBLE_WITH_NEED,
      materialIds: ['11111111-2222-3333-4444-555555555001'],
    } as unknown as PreviewInput)

    const materials = result.userProfile.normalizedInput.resources.materials
    expect(materials).toHaveLength(1)
    expect(materials[0].pack.materialId).toBe('11111111-2222-3333-4444-555555555001')
    expect(collectMock).not.toHaveBeenCalled()
  })

  it('显式空数组 + goal 声明 needsMaterial → 仍联网补公开资料（本地资料仍为零注入）', async () => {
    seedMaterial('u-explicit', '11111111-2222-3333-4444-555555555001', '第一份资料.md')
    collectMock.mockClear()
    collectMock.mockResolvedValue([FAKE_PACK_RESULT])

    const result = await pathOrchestrator.previewNormalizedGoalInput({
      userId: 'u-explicit',
      rawGoal: '按指南设计幼儿活动',
      visibleSummary: VISIBLE_WITH_NEED,
      materialIds: [],
    } as unknown as PreviewInput)

    // C 端新对话默认 materialIds=[]：不注入库里的本地附件，但 goal 明确要公开资料时仍应联网采集。
    // 若这里为 0，说明显式空数组把联网采料也锁死了（C 端新目标永远无联网资料）。
    expect(collectMock).toHaveBeenCalledTimes(1)
    const materials = result.userProfile.normalizedInput.resources.materials
    expect(materials).toHaveLength(1)
    expect(materials[0].pack.title).toContain('指南')
  })

  it('materialIds undefined（存量/VL/直连）→ 沿用资料库自动扫库，行为不变', async () => {
    seedMaterial('u-explicit', '11111111-2222-3333-4444-555555555001', '第一份资料.md')
    seedMaterial('u-explicit', '11111111-2222-3333-4444-555555555002', '第二份资料.md')
    // jest 会加载 .env 的真实 RERANK_API_URL：≥2 份资料会触发真实 rerank 闸（假资料全被
    // 判低分过滤）。本用例只验证「自动扫库链路仍在」，置空闸保持封闭。
    process.env.MATERIAL_RERANK_GATE_DISABLED = '1'

    try {
      const result = await pathOrchestrator.previewNormalizedGoalInput({
        userId: 'u-explicit',
        rawGoal: '学点东西',
        visibleSummary: VISIBLE_BASE,
      } as unknown as PreviewInput)

      const materials = result.userProfile.normalizedInput.resources.materials
      expect(materials).toHaveLength(2)
      expect(infoMock.mock.calls.some((call) => String(call[0]) === '[path-coordinator] 资料库选择')).toBe(true)
    } finally {
      delete process.env.MATERIAL_RERANK_GATE_DISABLED
    }
  })
})
