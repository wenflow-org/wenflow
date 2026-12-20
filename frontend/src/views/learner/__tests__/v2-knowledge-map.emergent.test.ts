/**
 * C 端 /knowledge-map：data.emergentCandidates 接入（task-13）。
 *
 * 钉住：
 *  1) load() 读 data.emergentCandidates → 在图卡（MkGraphExplorer）下方渲染候选面板；
 *  2) 缺失 / 空数组 / 非数组 → 面板不渲染，原图谱/空态/错误态行为不变；
 *  3) 换 pathId 重新 load：候选随新响应更新；新请求进行中/返回空/失败时清空；
 *  4) learner 视角不暴露原始 sessionId/messageId/taskId。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'

const getConceptGraph = vi.hoisted(() => vi.fn())
const replaceMock = vi.hoisted(() => vi.fn())
const pushMock = vi.hoisted(() => vi.fn())
const routeMock = vi.hoisted(() => ({ query: {} as Record<string, unknown> }))

vi.mock('@/api/learning', () => ({ learningAPI: { getConceptGraph } }))
vi.mock('@/composables/useIsDark', () => ({ useIsDark: () => ({ value: false }) }))
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRoute: () => routeMock,
    useRouter: () => ({ replace: replaceMock, push: pushMock }),
  }
})

import V2KnowledgeMap from '../V2KnowledgeMap.vue'

const ExplorerStub = defineComponent({
  name: 'MkGraphExplorer',
  props: {
    nodes: { type: Array, default: () => [] },
    edges: { type: Array, default: () => [] },
    pathId: { type: String, default: null },
    error: { type: String, default: '' },
    errorActionText: { type: String, default: '' },
    loading: { type: Boolean, default: false },
  },
  emits: ['retry', 'update:path-id'],
  template:
    '<div class="ge-stub" :data-error="error" :data-path="pathId || \'\'" :data-loading="String(loading)">' +
    '<button class="ge-switch" type="button" @click="$emit(\'update:path-id\', \'path-2\')">换路径</button>' +
    '<button class="ge-switch-empty" type="button" @click="$emit(\'update:path-id\', \'path-3\')">换空路径</button>' +
    '<button class="ge-retry" type="button" @click="$emit(\'retry\')">重试</button>' +
    '</div>',
})

const NODES = [{ id: 'n-lr', label: '梯度下降', level: 'kc', masteryScore: 0.4, stability: 'learning', extractionCount: 1 }]

const CAND_A = {
  candidateId: 'cand-a',
  label: '学习率与步长',
  claim: '学习率决定每次参数更新的步长。',
  kind: 'new_knowledge_point',
  relation: 'extension',
  novelty: 'novel',
  relevance: 'next_lesson',
  confidence: 0.75,
  rationale: '学生自己总结的。',
  anchorKc: 'kc-lr',
  anchorNodeId: 'n-lr',
  anchorNodeLabel: '梯度下降',
  quote: '学习率太大就会一步跨过去，来回震荡。',
  quoteSource: 'learner_message',
  messageId: 501,
  sessionId: 'sess-emergent-1',
  taskId: 'task-em-1',
  pathId: 'p1',
  createdAt: '2026-12-20T02:00:00.000Z',
  feedEligible: true,
}

const CAND_B = {
  ...CAND_A,
  candidateId: 'cand-b',
  label: '正则化',
  claim: '正则化用于约束模型复杂度。',
  anchorKc: null,
  anchorNodeId: null,
  anchorNodeLabel: null,
  quote: '加一点惩罚项是不是就不容易过拟合？',
  quoteSource: 'parking_lot',
  messageId: 602,
  sessionId: 'sess-emergent-2',
  taskId: 'task-em-2',
  pathId: 'p2',
}

function graphPayload(extra: Record<string, unknown> = {}) {
  return { nodes: NODES, edges: [], meta: { paths: [] }, ...extra }
}

async function mountMap(query: Record<string, unknown> = {}) {
  routeMock.query = query
  const w = mount(V2KnowledgeMap, {
    global: { stubs: { V2Nav: true, MkGraphExplorer: ExplorerStub } },
  })
  await flushPromises()
  return w
}

describe('V2KnowledgeMap · 课堂涌现候选接入', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.clearAllMocks()
    routeMock.query = {}
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy.mockRestore()
    errorSpy.mockRestore()
  })

  it('load() 读取 data.emergentCandidates，并在 MkGraphExplorer 图卡下方渲染候选面板（learner 视角）', async () => {
    getConceptGraph.mockResolvedValueOnce(graphPayload({ emergentCandidates: [CAND_A] }))
    const w = await mountMap({ pathId: 'p1' })

    expect(getConceptGraph).toHaveBeenCalledWith({ pathId: 'p1' })
    // 主图仍在、原错误态为空
    const stub = w.find('.ge-stub')
    expect(stub.exists()).toBe(true)
    expect(stub.attributes('data-error')).toBe('')
    expect(stub.attributes('data-path')).toBe('p1')
    // 候选面板接在图卡下方，根上带 km--emergent（宿主据此解除一屏定高）
    const main = w.find('.km__main')
    const children = Array.from(main.element.children).map((el) => el.className)
    expect(children).toContain('km__card')
    expect(children[children.length - 1]).toContain('ecp')
    expect(w.find('.km').classes()).toContain('km--emergent')
    expect(w.find('.ecp__title').text()).toBe('课堂涌现候选')
    expect(w.find('.ecp__pending').text()).toBe('待验证')
    expect(w.find('.ecp__desc').text()).toBe('课堂里出现、尚未纳入契约的新理解或问题；仅作线索，不计入掌握度')
    expect(w.find('.ecp__label').text()).toBe('学习率与步长')
    expect(w.find('.ecp__claim').text()).toBe(CAND_A.claim)
    expect(w.find('.ecp__quote').text()).toContain(CAND_A.quote)
    expect(w.find('.ecp__anchor-label').text()).toBe('梯度下降')
    expect(w.find('.ecp__confidence').text()).toContain('75%')
    expect(w.find('.ecp__source').text()).toContain('学生原话')
    // learner 端隐藏原始 id
    expect(w.find('.ecp__prov').exists()).toBe(false)
    expect(w.html()).not.toContain('sess-emergent-1')
    expect(w.html()).not.toContain('task-em-1')
    expect(w.html()).not.toContain('#501')
    w.unmount()
  })

  it('emergentCandidates 缺失 / 空数组 / 非数组：面板不渲染，原图谱与空态行为不变', async () => {
    getConceptGraph
      .mockResolvedValueOnce(graphPayload())
      .mockResolvedValueOnce(graphPayload({ emergentCandidates: [] }))
      .mockResolvedValueOnce(graphPayload({ nodes: [], edges: [], emergentCandidates: null }))

    const w1 = await mountMap()
    expect(getConceptGraph).toHaveBeenCalledWith(undefined)
    expect(w1.find('.ecp').exists()).toBe(false)
    expect(w1.find('.ge-stub').exists()).toBe(true)
    expect(w1.find('.km').classes()).not.toContain('km--emergent')
    expect(w1.find('.km__main').text()).not.toContain('课堂涌现候选')
    w1.unmount()

    const w2 = await mountMap()
    expect(w2.find('.ecp').exists()).toBe(false)
    expect(w2.find('.ge-stub').exists()).toBe(true)
    w2.unmount()

    const w3 = await mountMap()
    expect(w3.find('.ecp').exists()).toBe(false)
    expect(w3.find('.km').classes()).not.toContain('km--emergent')
    w3.unmount()
  })

  it('pathId 变化重新 load：候选随新响应更新；新响应为空时清空并撤掉 km--emergent', async () => {
    getConceptGraph
      .mockResolvedValueOnce(graphPayload({ emergentCandidates: [CAND_A] }))
      .mockResolvedValueOnce(graphPayload({ emergentCandidates: [CAND_B] }))
      .mockResolvedValueOnce(graphPayload({ emergentCandidates: [] }))

    const w = await mountMap({ pathId: 'p1' })
    expect(w.find('.ecp__label').text()).toBe('学习率与步长')

    await w.find('.ge-switch').trigger('click')
    await flushPromises()
    expect(getConceptGraph).toHaveBeenLastCalledWith({ pathId: 'path-2' })
    expect(replaceMock).toHaveBeenCalledWith({ query: { pathId: 'path-2' } })
    expect(w.find('.ecp__label').text()).toBe('正则化')
    expect(w.text()).not.toContain('学习率与步长')
    // 无 anchor 的候选归到「未挂接现有概念」
    expect(w.find('.ecp__anchor-label').text()).toBe('未挂接现有概念')
    // learner 仍隐藏原始 id
    expect(w.html()).not.toContain('sess-emergent-2')
    expect(w.html()).not.toContain('task-em-2')

    await w.find('.ge-switch-empty').trigger('click')
    await flushPromises()
    expect(getConceptGraph).toHaveBeenLastCalledWith({ pathId: 'path-3' })
    expect(w.find('.ecp').exists()).toBe(false)
    expect(w.find('.km').classes()).not.toContain('km--emergent')
    w.unmount()
  })

  it('重新 load 进行中即清空旧候选；返回空候选保持不渲染', async () => {
    let resolveThird: ((value: unknown) => void) | null = null
    getConceptGraph
      .mockResolvedValueOnce(graphPayload({ emergentCandidates: [CAND_A] }))
      .mockResolvedValueOnce(graphPayload({ emergentCandidates: [CAND_B] }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveThird = resolve }))

    const w = await mountMap({ pathId: 'p1' })
    await w.find('.ge-switch').trigger('click')
    await flushPromises()
    expect(w.find('.ecp__label').text()).toBe('正则化')

    await w.find('.ge-switch-empty').trigger('click')
    // 请求尚未返回：旧路径候选不能残留在新路径下
    expect(w.find('.ecp').exists()).toBe(false)
    expect(w.find('.km').classes()).not.toContain('km--emergent')
    expect(resolveThird).not.toBeNull()
    resolveThird!(graphPayload({ nodes: [], emergentCandidates: [] }))
    await flushPromises()
    expect(w.find('.ecp').exists()).toBe(false)
    expect(w.find('.ge-stub').attributes('data-loading')).toBe('false')
    w.unmount()
  })

  it('候选请求失败：清空旧候选并保留原「知识图谱加载失败」错误态与重试入口', async () => {
    getConceptGraph
      .mockResolvedValueOnce(graphPayload({ emergentCandidates: [CAND_A] }))
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(graphPayload({ nodes: [], emergentCandidates: [] }))

    const w = await mountMap({ pathId: 'p1' })
    expect(w.find('.ecp').exists()).toBe(true)

    await w.find('.ge-switch').trigger('click')
    await flushPromises()
    expect(w.find('.ge-stub').attributes('data-error')).toBe('知识图谱加载失败，请稍后重试。')
    expect(errorSpy).toHaveBeenCalled()
    expect(w.find('.ecp').exists()).toBe(false)
    expect(w.find('.km').classes()).not.toContain('km--emergent')

    // 重试仍走原路径：成功但无候选 → 面板保持不渲染、错误态清除
    await w.find('.ge-retry').trigger('click')
    await flushPromises()
    expect(getConceptGraph).toHaveBeenLastCalledWith({ pathId: 'path-2' })
    expect(w.find('.ge-stub').attributes('data-error')).toBe('')
    expect(w.find('.ecp').exists()).toBe(false)
    w.unmount()
  })
})
