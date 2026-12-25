/**
 * 课堂涌现候选面板（EmergentCandidatesPanel）单测。
 *
 * 钉住五件事：
 *  1) candidates 为空/缺失/全是脏行时整个面板不渲染（不占位，不改宿主空态）；
 *  2) 有候选时：标题/待验证徽章/说明 + label/claim/quote + 中文标签；
 *  3) 仅 anchorNodeId 非空才按 anchorNodeLabel 建实线「锚点概念」组；未命中/无锚点一律归
 *     「未挂接现有概念」，未命中的 anchorKc 只在候选卡内以虚线弱化为「模型提出锚点：…（主图未找到）」；
 *  4) audience：admin 展示原始出处（sessionId/messageId/taskId…），learner 默认隐藏；
 *  5) 只读候选语义：confidence 仅数值时转百分比，绝不出现「已掌握 / 通过」等 mastery 读数。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const getConceptGraph = vi.hoisted(() => vi.fn())

vi.mock('@/composables/useIsDark', () => ({ useIsDark: () => ({ value: false }) }))
vi.mock('@/api/learning', () => ({ learningAPI: { getConceptGraph } }))

import EmergentCandidatesPanel, {
  EMERGENT_UNANCHORED_LABEL,
  formatEmergentConfidence,
  groupEmergentCandidates,
  type EmergentCandidate,
} from '../EmergentCandidatesPanel.vue'
import LearnerGraphTab from '@/views/admin/learner-detail/LearnerGraphTab.vue'
import LearningLessonBar from '@/views/learner/learning/LearningLessonBar.vue'

const BASE: EmergentCandidate = {
  candidateId: 'cand-1',
  label: '条件概率',
  claim: '条件概率是在已知某事件发生的条件下，另一事件发生的概率。',
  kind: 'new_knowledge_point',
  relation: 'extension',
  novelty: 'novel',
  relevance: 'next_lesson',
  confidence: 0.8,
  rationale: '课堂里学生自己举了新的例子。',
  anchorKc: 'kc-condition',
  anchorNodeId: 'n1',
  anchorNodeLabel: '条件概率',
  quote: '如果已经知道今天下雨，那明天下雨的概率就变了。',
  quoteSource: 'learner_message',
  messageId: 12,
  sessionId: 'sess-abc-123',
  taskId: 'task-777',
  pathId: 'path-9',
  createdAt: '2026-12-20T06:30:00.000Z',
  feedEligible: true,
}

function candidate(overrides: EmergentCandidate = {}): EmergentCandidate {
  return { ...BASE, ...overrides }
}

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(EmergentCandidatesPanel, { props: { candidates: [candidate()], ...props } })
}

describe('EmergentCandidatesPanel · 空态不渲染', () => {
  it('candidates 为空数组时整个面板不渲染（连根节点都没有）', () => {
    const w = mount(EmergentCandidatesPanel, { props: { candidates: [] } })
    expect(w.find('.ecp').exists()).toBe(false)
    expect(w.text()).toBe('')
    expect(w.html()).not.toContain('课堂涌现候选')
  })

  it('candidates 缺失、或只有缺 label/claim 的脏行时也不渲染', () => {
    expect(mount(EmergentCandidatesPanel).find('.ecp').exists()).toBe(false)
    const w = mount(EmergentCandidatesPanel, {
      props: { candidates: [{} as EmergentCandidate, { label: '   ', claim: '' }] },
    })
    expect(w.find('.ecp').exists()).toBe(false)
  })
})

describe('EmergentCandidatesPanel · 候选内容与标签', () => {
  it('渲染标题、待验证徽章、说明、粗体 label、claim、带引号的 quote 与来源', () => {
    const w = mountPanel()
    expect(w.find('.ecp__title').text()).toBe('课堂涌现候选')
    expect(w.find('.ecp__pending').text()).toBe('待验证')
    expect(w.find('.ecp__desc').text()).toBe('课堂里出现、尚未纳入契约的新理解或问题；仅作线索，不计入掌握度')
    expect(w.find('.ecp__count').text()).toBe('1 条线索')
    expect(w.find('.ecp__label').text()).toBe('条件概率')
    expect(w.find('.ecp__kind').text()).toBe('新知识点')
    expect(w.find('.ecp__claim').text()).toBe(BASE.claim)
    const quote = w.find('.ecp__quote').text()
    expect(quote).toContain('“')
    expect(quote).toContain('”')
    expect(quote).toContain(BASE.quote as string)
    expect(quote).not.toContain('sess-abc-123')
    expect(w.find('.ecp__source').text()).toContain('学生原话')
  })

  /**
   * 2026-12-23 用户走查：引用框里原样出现了老师消息里的加粗标记
   * （「按哪个时点的状态判」），读起来像乱码。引用是证据原文——只收标记，不改词。
   */
  it('引用只收 markdown 强调标记，正文一个字不改', () => {
    const w = mountPanel({
      candidates: [candidate({ quote: '但过滤边界看的是订单的**状态**，而状态会变——所以得写清 **按哪个时点的状态判**，否则对不上。' })],
    })
    const quote = w.find('.ecp__quote').text()
    expect(quote).not.toContain('**')
    expect(quote).toContain('看的是订单的状态，而状态会变')
    expect(quote).toContain('按哪个时点的状态判')
  })

  it('relation / novelty / relevance 翻译为中文标签（未判定值走虚线中性态）', () => {
    const w = mountPanel({
      candidates: [
        candidate(),
        candidate({
          candidateId: 'cand-2',
          label: '开放问题：为什么不是 1/2？',
          relation: 'unreviewed',
          novelty: 'unreviewed',
          relevance: 'unknown',
          kind: 'open_question',
        }),
        candidate({ candidateId: 'cand-3', relation: 'misconception', novelty: 'already_covered', relevance: 'low', label: '负概率' }),
      ],
    })
    const cards = w.findAll('.ecp__card')
    expect(cards).toHaveLength(3)
    expect(cards[0].findAll('.ecp__tag').map((n) => n.text().replace(/\s+/g, ''))).toEqual([
      '关系延伸',
      '新颖度全新',
      '相关度下一课',
    ])
    expect(cards[0].findAll('.ecp__tag--unsettled')).toHaveLength(0)
    expect(cards[1].findAll('.ecp__tag').map((n) => n.text().replace(/\s+/g, ''))).toEqual([
      '关系未分诊',
      '新颖度未分诊',
      '相关度未知',
    ])
    expect(cards[1].findAll('.ecp__tag--unsettled')).toHaveLength(3)
    expect(cards[1].find('.ecp__kind').text()).toBe('开放问题')
    expect(cards[2].findAll('.ecp__tag').map((n) => n.text().replace(/\s+/g, ''))).toEqual([
      '关系可能误解',
      '新颖度已被覆盖',
      '相关度低相关',
    ])
  })

  it('缺省分诊字段按 unreviewed / unreviewed / unknown 处理，缺失 quoteSource 标为「未标注来源」', () => {
    const w = mountPanel({
      candidates: [
        candidate({
          relation: undefined,
          novelty: undefined,
          relevance: undefined,
          quoteSource: undefined,
          quote: '',
          confidence: null,
          kind: undefined,
          anchorNodeId: null,
          anchorNodeLabel: null,
          anchorKc: null,
          candidateId: 'cand-raw',
        }),
      ],
    })
    const card = w.find('.ecp__card')
    expect(card.findAll('.ecp__tag').map((n) => n.text().replace(/\s+/g, ''))).toEqual([
      '关系未分诊',
      '新颖度未分诊',
      '相关度未知',
    ])
    expect(card.findAll('.ecp__tag--unsettled')).toHaveLength(3)
    expect(card.find('.ecp__quote').exists()).toBe(false)
    expect(card.find('.ecp__kind').exists()).toBe(false)
    expect(card.find('.ecp__source').text()).toContain('未标注来源')
    expect(card.find('.ecp__confidence').exists()).toBe(false)
  })

  it('来源中文：教师补充 / 停车区 / 学生原话', () => {
    const w = mountPanel({
      candidates: [
        candidate({ candidateId: 's1', quoteSource: 'learner_message' }),
        candidate({ candidateId: 's2', quoteSource: 'teacher_message' }),
        candidate({ candidateId: 's3', quoteSource: 'parking_lot' }),
      ],
    })
    expect(w.findAll('.ecp__source').map((n) => n.text().replace(/\s+/g, ''))).toEqual([
      '来源学生原话',
      '来源教师补充',
      '来源停车区',
    ])
  })
})

describe('EmergentCandidatesPanel · confidence 只作线索置信度', () => {
  it('0.8 → 80%：显示为「线索置信度」，不出现掌握度读数', () => {
    const w = mountPanel()
    const conf = w.find('.ecp__confidence')
    expect(conf.exists()).toBe(true)
    expect(conf.text().replace(/\s+/g, ' ')).toContain('线索置信度 80%')
    expect(conf.text()).not.toContain('掌握')
    expect(conf.attributes('title')).toContain('不代表掌握度')
  })

  it('confidence 非数值/缺失时不渲染置信度（不能把 0 或 null 当成读数）', () => {
    const none = mountPanel({ candidates: [candidate({ confidence: null })] })
    expect(none.find('.ecp__confidence').exists()).toBe(false)
    const text = mountPanel({ candidates: [candidate({ confidence: 'high' as unknown as number })] })
    expect(text.find('.ecp__confidence').exists()).toBe(false)
    const zero = mountPanel({ candidates: [candidate({ confidence: 0 })] })
    expect(zero.find('.ecp__confidence').text()).toContain('0%')
  })

  it('formatEmergentConfidence：0–1 小数转百分比，大于 1 的按已是百分数处理，越界/非法返回 null', () => {
    expect(formatEmergentConfidence(0.8)).toBe('80%')
    expect(formatEmergentConfidence(0)).toBe('0%')
    expect(formatEmergentConfidence(1)).toBe('100%')
    expect(formatEmergentConfidence(0.855)).toBe('85.5%')
    expect(formatEmergentConfidence(85)).toBe('85%')
    expect(formatEmergentConfidence(120)).toBeNull()
    expect(formatEmergentConfidence(-0.2)).toBeNull()
    expect(formatEmergentConfidence(null)).toBeNull()
    expect(formatEmergentConfidence(undefined)).toBeNull()
    expect(formatEmergentConfidence('')).toBeNull()
    expect(formatEmergentConfidence('high')).toBeNull()
  })
})

describe('EmergentCandidatesPanel · 分组图谱布局', () => {
  it('仅 anchorNodeId 非空才建实线「锚点概念」组；未命中/无锚点一律归「未挂接现有概念」', () => {
    const w = mountPanel({
      candidates: [
        candidate({ candidateId: 'a1', label: '候选A1', anchorNodeId: 'n1', anchorNodeLabel: '条件概率', anchorKc: 'kc-a' }),
        candidate({ candidateId: 'b1', label: '候选B1', anchorNodeId: null, anchorNodeLabel: null, anchorKc: '贝叶斯定理' }),
        candidate({ candidateId: 'a2', label: '候选A2', anchorNodeId: 'n1', anchorNodeLabel: '条件概率', anchorKc: 'kc-a' }),
        candidate({ candidateId: 'c1', label: '候选C1', anchorNodeId: null, anchorNodeLabel: null, anchorKc: null }),
        // 旧契约数据：anchorKc 未命中时 anchorNodeLabel 被回填成原文——也不能当实线锚点
        candidate({ candidateId: 'd1', label: '候选D1', anchorNodeId: null, anchorNodeLabel: '旧锚点原文', anchorKc: '旧锚点原文' }),
      ],
    })
    const groups = w.findAll('.ecp__group')
    expect(groups).toHaveLength(2)
    expect(groups.map((g) => g.find('.ecp__anchor-label').text())).toEqual(['条件概率', EMERGENT_UNANCHORED_LABEL])
    // 实线锚点组只有命中主图节点的那一个；未命中的 anchorKc / 旧回填 label 不得变成锚点 pill
    expect(w.findAll('.ecp__anchor')).toHaveLength(2)
    expect(w.findAll('.ecp__anchor:not(.ecp__anchor--loose)')).toHaveLength(1)
    expect(w.find('.ecp__anchor:not(.ecp__anchor--loose) .ecp__anchor-label').text()).toBe('条件概率')
    expect(w.findAll('.ecp__anchor-label').map((n) => n.text())).not.toContain('贝叶斯定理')
    expect(w.findAll('.ecp__anchor-label').map((n) => n.text())).not.toContain('旧锚点原文')

    expect(groups[0].findAll('.ecp__label').map((n) => n.text())).toEqual(['候选A1', '候选A2'])
    expect(groups[0].find('.ecp__anchor-note').text()).toContain('锚点概念')
    expect(groups[0].find('.ecp__anchor-note').text()).toContain('2 条候选')
    expect(groups[0].find('.ecp__anchor').classes()).not.toContain('ecp__anchor--loose')
    expect(groups[1].find('.ecp__anchor').classes()).toContain('ecp__anchor--loose')
    expect(groups[1].find('.ecp__anchor-note').text()).toContain('尚未挂接现有概念')
    expect(groups[1].findAll('.ecp__label').map((n) => n.text())).toEqual(['候选B1', '候选C1', '候选D1'])
    expect(groups[1].find('.ecp__anchor-note').text()).toContain('3 条候选')

    // 未命中的 anchorKc 只在候选卡内以虚线弱化提示，不落在锚点 pill 里
    const hints = w.findAll('.ecp__suggested')
    expect(hints.map((n) => n.text())).toEqual([
      '模型提出锚点：贝叶斯定理（主图未找到）',
      '模型提出锚点：旧锚点原文（主图未找到）',
    ])
    expect(w.find('.ecp__anchor .ecp__suggested').exists()).toBe(false)
    expect(groups[1].findAll('.ecp__suggested')).toHaveLength(2)
    // 已锚定 / 无 anchorKc 的候选不出现该弱提示
    expect(groups[0].find('.ecp__suggested').exists()).toBe(false)
    expect(groups[1].findAll('.ecp__card')[1].find('.ecp__suggested').exists()).toBe(false)

    expect(w.findAll('.ecp__branch')).toHaveLength(5)
    expect(w.find('.mk-ge').exists()).toBe(false)
  })

  it('已锚定组的组名取 anchorNodeLabel；命中但 label 缺失时仅防御性回落，且不产生弱提示', () => {
    const w = mountPanel({
      candidates: [
        candidate({ candidateId: 'h1', label: '命中节点', anchorNodeId: 'n9', anchorNodeLabel: '主图概念名', anchorKc: 'kc-raw' }),
        candidate({ candidateId: 'h2', label: '仅 node id', anchorNodeId: 'n10', anchorNodeLabel: null, anchorKc: '仅由 id 兜底' }),
      ],
    })
    expect(w.findAll('.ecp__anchor-label').map((n) => n.text())).toEqual(['主图概念名', '仅由 id 兜底'])
    expect(w.findAll('.ecp__anchor:not(.ecp__anchor--loose)')).toHaveLength(2)
    expect(w.find('.ecp__suggested').exists()).toBe(false)
  })

  it('groupEmergentCandidates 纯函数：按 node id 合并、未命中归未挂接、脏行丢弃', () => {
    const groups = groupEmergentCandidates([
      candidate({ candidateId: 'g1', anchorNodeId: 'n-rec', anchorNodeLabel: '  递归  ' }),
      candidate({ candidateId: 'g2', anchorNodeId: 'n-rec', anchorNodeLabel: '递归' }),
      candidate({ candidateId: 'g3', anchorNodeId: null, anchorNodeLabel: null, anchorKc: ' 闭包 ' }),
      candidate({ candidateId: 'g4', anchorNodeId: null, anchorNodeLabel: '旧 label', anchorKc: '旧 label' }),
      {} as EmergentCandidate,
    ])
    expect(groups.map((g) => g.label)).toEqual(['递归', EMERGENT_UNANCHORED_LABEL])
    expect(groups[0].unanchored).toBe(false)
    expect(groups[0].items).toHaveLength(2)
    expect(groups[0].items[0].anchored).toBe(true)
    expect(groups[0].items[0].suggestedAnchor).toBe('')
    expect(groups[1].unanchored).toBe(true)
    expect(groups[1].items).toHaveLength(2)
    expect(groups[1].items[0].label).toBe('条件概率')
    expect(groups[1].items[0].relationLabel).toBe('延伸')
    expect(groups[1].items[0].anchored).toBe(false)
    expect(groups[1].items[0].suggestedAnchor).toBe('闭包')
    // 旧契约回填的 anchorNodeLabel 不会让它变成锚定组；anchorKc 原文仍用于弱提示
    expect(groups[1].items[1].anchored).toBe(false)
    expect(groups[1].items[1].suggestedAnchor).toBe('旧 label')
  })
})

describe('EmergentCandidatesPanel · audience 出处可见性', () => {
  it('默认 learner：隐藏 sessionId/messageId/taskId/pathId 等原始 id，仅留弱化课堂记录', () => {
    const w = mountPanel({ candidates: [candidate({ anchorKc: 'kc-condition' })] })
    expect(w.find('.ecp__prov').exists()).toBe(false)
    expect(w.find('.ecp__record').exists()).toBe(true)
    expect(w.find('.ecp__record').text()).toContain('课堂记录')
    const html = w.html()
    expect(html).not.toContain('sess-abc-123')
    expect(html).not.toContain('task-777')
    expect(html).not.toContain('path-9')
    expect(html).not.toContain('cand-1')
    expect(html).not.toContain('#12')
    // 候选内容照常可读
    expect(w.find('.ecp__label').text()).toBe('条件概率')
  })

  it('audience=admin：展示 sessionId / messageId / taskId / pathId / candidateId / 时间出处', () => {
    const w = mountPanel({ audience: 'admin' })
    const prov = w.find('.ecp__prov')
    expect(prov.exists()).toBe(true)
    const text = prov.text()
    expect(text).toContain('会话')
    expect(text).toContain('sess-abc-123')
    expect(text).toContain('消息')
    expect(text).toContain('#12')
    expect(text).toContain('任务')
    expect(text).toContain('task-777')
    expect(text).toContain('路径')
    expect(text).toContain('path-9')
    expect(text).toContain('候选')
    expect(text).toContain('cand-1')
    expect(text).toContain('记录于')
    expect(prov.find('dd[title="2026-12-20T06:30:00.000Z"]').exists()).toBe(true)
    expect(w.find('.ecp__record').exists()).toBe(false)
    // admin 同样保留来源中文
    expect(w.find('.ecp__source').text()).toContain('学生原话')
  })

  it('admin 下缺失的出处字段不渲染空标签', () => {
    const w = mountPanel({
      audience: 'admin',
      candidates: [candidate({ sessionId: '', messageId: null, taskId: null, pathId: null, candidateId: '', createdAt: '' })],
    })
    const prov = w.find('.ecp__prov')
    expect(prov.exists()).toBe(true)
    expect(prov.findAll('.ecp__prov-item')).toHaveLength(0)
    expect(w.find('.ecp__source').text()).toContain('学生原话')
  })
})

describe('EmergentCandidatesPanel · 只读候选语义与主题', () => {
  it('不把未验证候选渲染为已掌握 / 通过，也不含 mastery 数字', () => {
    const w = mountPanel({ candidates: [candidate(), candidate({ candidateId: 'c2', relation: 'misconception', novelty: 'already_covered', relevance: 'low', confidence: 0.9 })] })
    const text = w.text()
    expect(text).not.toContain('已掌握')
    expect(text).not.toContain('已通过')
    expect(text).not.toMatch(/掌握度\s*[:：]?\s*\d/)
    expect(w.html()).not.toMatch(/mastery|passed|through/i)
    expect(w.find('.ecp__title').text()).toBe('课堂涌现候选')
    expect(w.find('.ecp__pending').text()).toBe('待验证')
  })

  it('theme prop 落到根节点 data-theme；不传时跟随 useIsDark（此处为 light）', () => {
    expect(mountPanel().find('.ecp').attributes('data-theme')).toBe('light')
    expect(mountPanel({ theme: 'light' }).find('.ecp').attributes('data-theme')).toBe('light')
    expect(mountPanel({ theme: 'dark' }).find('.ecp').attributes('data-theme')).toBe('dark')
  })

  it('候选超过一条时仍按组渲染全部候选（不截断）', () => {
    const w = mountPanel({
      candidates: Array.from({ length: 12 }, (_, i) => candidate({ candidateId: `m-${i}`, label: `候选${i}` })),
    })
    expect(w.findAll('.ecp__card')).toHaveLength(12)
    expect(w.find('.ecp__count').text()).toBe('12 条线索')
    expect(w.findAll('.ecp__group')).toHaveLength(1)
  })
})


/* ===== A11：课堂「本节要点」popover 内的补充发现（popover 变体 / teacher 口径） ===== */
describe('EmergentCandidatesPanel · popover 变体（课堂「本节要点」浮层）', () => {
  it('默认折叠：只渲染触发条，不渲染标题/候选卡；点击展开、点收起、Esc 均可收起', async () => {
    const w = mountPanel({ variant: 'popover', audience: 'teacher' })
    expect(w.find('.ecp').classes()).toContain('ecp--popover')
    const trigger = w.find('.ecp__trigger')
    expect(trigger.exists()).toBe(true)
    expect(trigger.text().replace(/\s+/g, ' ')).toContain('补充发现 1 条 · 待验证 · 不计入本课目标')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(w.find('.ecp__title').exists()).toBe(false)
    expect(w.find('.ecp__card').exists()).toBe(false)
    expect(w.find('.ecp__groups').exists()).toBe(false)

    await trigger.trigger('click')
    expect(w.find('.ecp__trigger').attributes('aria-expanded')).toBe('true')
    expect(w.find('.ecp__title').text()).toBe('补充发现')
    expect(w.find('.ecp__card').exists()).toBe(true)
    expect(w.find('.ecp__label').text()).toBe('条件概率')
    expect(w.find('.ecp__scope-note').text()).toBe('补充线索 · 待验证 · 不计入本课目标')
    // aria-controls 指向展开后的候选分组容器
    expect(w.find('.ecp__groups').attributes('id')).toBe(w.find('.ecp__trigger').attributes('aria-controls'))

    await w.find('.ecp__close').trigger('click')
    expect(w.find('.ecp__card').exists()).toBe(false)
    expect(w.find('.ecp__trigger').attributes('aria-expanded')).toBe('false')

    await w.find('.ecp__trigger').trigger('click')
    expect(w.find('.ecp__card').exists()).toBe(true)
    await w.find('.ecp').trigger('keydown', { key: 'Escape' })
    expect(w.find('.ecp__card').exists()).toBe(false)
    expect(w.find('.ecp__trigger').attributes('aria-expanded')).toBe('false')
  })

  it('popover 空候选/脏行：整个组件不渲染（连触发条都没有）', () => {
    expect(mount(EmergentCandidatesPanel, { props: { candidates: [], variant: 'popover' } }).find('.ecp').exists()).toBe(false)
    expect(mount(EmergentCandidatesPanel, { props: { candidates: [], variant: 'popover' } }).find('.ecp__trigger').exists()).toBe(false)
    const dirty = mount(EmergentCandidatesPanel, { props: { candidates: [{ label: ' ', claim: '' }], variant: 'popover' } })
    expect(dirty.find('.ecp').exists()).toBe(false)
    expect(dirty.find('.ecp__trigger').exists()).toBe(false)
  })

  it('popover 默认 learner 口径也保持只读：无原始 id，无掌握度/通过读数，展开后仍可看 quote', async () => {
    const w = mountPanel({ variant: 'popover' })
    await w.find('.ecp__trigger').trigger('click')
    const text = w.text()
    expect(text).not.toContain('已掌握')
    expect(text).not.toContain('已通过')
    expect(w.html()).not.toMatch(/mastery|passed|through/i)
    expect(w.html()).not.toContain('sess-abc-123')
    expect(w.html()).not.toContain('task-777')
    expect(w.find('.ecp__quote').text()).toContain(BASE.quote as string)
    expect(w.find('.ecp__title').text()).toBe('课堂涌现候选')
  })

  it('section 变体（默认）不渲染触发条和收起按钮，保持原整块面板', () => {
    const w = mountPanel()
    expect(w.find('.ecp__trigger').exists()).toBe(false)
    expect(w.find('.ecp__close').exists()).toBe(false)
    expect(w.find('.ecp').classes()).not.toContain('ecp--popover')
    expect(w.find('.ecp__card').exists()).toBe(true)
  })
})

describe('EmergentCandidatesPanel · teacher 口径（课堂「补充发现」提示）', () => {
  it('audience=teacher：标题「补充发现」+ 课堂口径说明 + 显式「不计入本课目标」；仍隐藏原始 id', () => {
    const w = mountPanel({ audience: 'teacher' })
    expect(w.find('.ecp__title').text()).toBe('补充发现')
    expect(w.find('.ecp__pending').text()).toBe('待验证')
    expect(w.find('.ecp__scope-note').text()).toBe('补充线索 · 待验证 · 不计入本课目标')
    expect(w.find('.ecp__desc').text()).toBe('课堂里出现、尚未纳入本课契约的新理解或问题；可供下节课或后续路径设计参考，不计入本课目标与掌握度')
    expect(w.find('.ecp__prov').exists()).toBe(false)
    expect(w.html()).not.toContain('sess-abc-123')
    expect(w.html()).not.toContain('task-777')
    expect(w.html()).not.toContain('已掌握')
    expect(w.html()).not.toContain('已通过')
    // 候选本身正常可读（学生原话/来源保留）
    expect(w.find('.ecp__label').text()).toBe('条件概率')
    expect(w.find('.ecp__source').text()).toContain('学生原话')
  })

  it('teacher 口径不影响 learner 默认文案与 admin 出处展示', () => {
    expect(mountPanel().find('.ecp__title').text()).toBe('课堂涌现候选')
    expect(mountPanel().find('.ecp__scope-note').exists()).toBe(false)
    const admin = mountPanel({ audience: 'admin' })
    expect(admin.find('.ecp__title').text()).toBe('课堂涌现候选')
    expect(admin.find('.ecp__prov').exists()).toBe(true)
    expect(admin.find('.ecp__scope-note').exists()).toBe(false)
  })
})

/* ===== A11：课堂「本节要点」浮层接入（LearningLessonBar → EmergentCandidatesPanel popover） ===== */
const LESSON_CAND = {
  candidateId: 'cand-lesson-1',
  label: '学习率与步长',
  claim: '学习率决定每次参数更新的步长。',
  kind: 'new_knowledge_point',
  relation: 'extension',
  novelty: 'novel',
  relevance: 'next_lesson',
  confidence: 0.75,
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

function mountBar(overrides: Record<string, unknown> = {}) {
  return mount(LearningLessonBar, { props: lessonBarProps(overrides) as never, global: { stubs: { 'router-link': true } } })
}

function lessonBarProps(overrides: Record<string, unknown> = {}) {
  return {
    lessonPhase: { phase: 'build', gapKcs: [] },
    currentBoard: null,
    sessionMistakes: [],
    knowledgePoints: [{ id: 'k1', name: '条件概率', status: 'learning' }],
    phaseSteps: [],
    currentSegmentTitle: '',
    phaseModeBadge: null,
    completed: false,
    isDialoguePhase: false,
    gapsOpen: false,
    mistakesOpen: false,
    kpOpen: true,
    displayMasteredCount: 0,
    gapKcCount: 0,
    toggleKp: vi.fn(),
    kpLeft: null,
    kpView: 'list',
    lessonAnchor: null,
    weightedProgressPct: 0,
    graphError: '',
    graphLoading: false,
    graphNodes: [],
    graphEdges: [],
    kpGraphTheme: 'light',
    kpHighlightIds: [],
    kpSelected: null,
    graphMeta: null,
    pathId: 'p1',
    kpCls: () => ({}),
    isMastered: () => false,
    kpStatusText: () => '学习中',
    gapKcSet: new Set<string>(),
    onKpViewKeydown: vi.fn(),
    switchKpToGraph: vi.fn(),
    typing: false,
    finalizing: false,
    checkpointPending: false,
    registerKpBtn: vi.fn(),
    registerKpPanel: vi.fn(),
    ...overrides,
  }
}

describe('LearningLessonBar · 本节要点浮层内的补充发现（A11）', () => {
  beforeEach(() => {
    getConceptGraph.mockReset()
  })

  it('kpOpen=true：按 pathId 懒加载 concept-graph 的 emergentCandidates → 浮层内渲染教师口径折叠块；展开可见候选', async () => {
    getConceptGraph.mockResolvedValueOnce({ emergentCandidates: [LESSON_CAND] })
    const w = mountBar()
    await flushPromises()

    expect(getConceptGraph).toHaveBeenCalledTimes(1)
    expect(getConceptGraph).toHaveBeenCalledWith({ pathId: 'p1' })
    // 只在要点浮层内（#learn-kp-panel），不是页头/独立大卡
    expect(w.find('#learn-kp-panel .kp__emergent').exists()).toBe(true)
    const trigger = w.find('.ecp__trigger')
    expect(trigger.exists()).toBe(true)
    expect(trigger.text()).toContain('补充发现')
    expect(trigger.text()).toContain('待验证')
    expect(trigger.text()).toContain('不计入本课目标')
    // 折叠态：没有候选卡；原要点列表仍在
    expect(w.find('.ecp__card').exists()).toBe(false)
    expect(w.find('.kp__list').text()).toContain('条件概率')

    await trigger.trigger('click')
    expect(w.find('.ecp__title').text()).toBe('补充发现')
    expect(w.find('.ecp__scope-note').text()).toBe('补充线索 · 待验证 · 不计入本课目标')
    expect(w.find('.ecp__label').text()).toBe('学习率与步长')
    expect(w.find('.ecp__quote').text()).toContain(LESSON_CAND.quote)
    // 只读：不暴露原始 id / 不出现已掌握/通过
    expect(w.html()).not.toContain('sess-emergent-1')
    expect(w.html()).not.toContain('task-em-1')
    expect(w.find('.ecp__prov').exists()).toBe(false)
    expect(w.find('.kp__emergent').text()).not.toContain('已掌握')
    w.unmount()
  })

  /**
   * 2026-12-23 用户走查：学员连答 6 轮、两个点都到 75–80%，右上角仍显示「0/2」，
   * 像什么都没学会。掌握数口径不动（仍按 mastered 判），旁边补一个加权进度读数。
   */
  it('掌握数之外再给一个进行中的加权进度（0/2 旁边显示 78%，不再像没学到东西）', async () => {
    getConceptGraph.mockResolvedValue({ emergentCandidates: [] })
    const w = mountBar({ displayMasteredCount: 0, weightedProgressPct: 78 })
    await flushPromises()
    const kpBtn = w.find('.lessonbar__kp')
    // fixture 里只有 1 个知识点；这里验的是「读数旁多一个进行中进度」，不是分母
    expect(kpBtn.text()).toContain('0/1')
    expect(kpBtn.find('.lessonbar__kp-progress').text()).toBe('78%')
    expect(kpBtn.attributes('aria-label')).toContain('78%')
    w.unmount()
  })

  it('全部掌握后不再重复报进度（只留 2/2）', async () => {
    getConceptGraph.mockResolvedValue({ emergentCandidates: [] })
    const w = mountBar({ displayMasteredCount: 1, weightedProgressPct: 100 })
    await flushPromises()
    expect(w.find('.lessonbar__kp').find('.lessonbar__kp-progress').exists()).toBe(false)
    w.unmount()
  })

  it('kpOpen=false 时不请求、不渲染补充发现块；要点浮层保持原样', async () => {
    getConceptGraph.mockResolvedValue({ emergentCandidates: [LESSON_CAND] })
    const w = mountBar({ kpOpen: false })
    await flushPromises()
    expect(getConceptGraph).not.toHaveBeenCalled()
    expect(w.find('.kp__emergent').exists()).toBe(false)
    expect(w.find('.ecp__trigger').exists()).toBe(false)
    w.unmount()
  })

  it('响应无 emergentCandidates 字段 → 折叠块不渲染，要点列表照常', async () => {
    getConceptGraph.mockResolvedValueOnce({ nodes: [], edges: [] })
    const w = mountBar()
    await flushPromises()
    expect(getConceptGraph).toHaveBeenCalledTimes(1)
    expect(w.find('.kp__emergent').exists()).toBe(false)
    expect(w.find('.ecp').exists()).toBe(false)
    expect(w.find('.kp__list').text()).toContain('条件概率')
    w.unmount()
  })

  it('候选加载失败 → fail-open：不渲染候选块、不抛错、不打断要点浮层；再次展开可重试', async () => {
    getConceptGraph.mockRejectedValueOnce(new Error('boom'))
    const w = mountBar()
    await flushPromises()
    expect(w.find('.kp__emergent').exists()).toBe(false)
    expect(w.find('.kp__list').text()).toContain('条件概率')
    expect(w.find('.kp__head').text()).toContain('本节要点')

    // 重新展开（kpOpen false → true）重试成功
    getConceptGraph.mockResolvedValueOnce({ emergentCandidates: [LESSON_CAND] })
    await w.setProps({ kpOpen: false })
    await w.setProps({ kpOpen: true })
    await flushPromises()
    expect(getConceptGraph).toHaveBeenCalledTimes(2)
    expect(w.find('.kp__emergent').exists()).toBe(true)
    expect(w.find('.ecp__trigger').exists()).toBe(true)
    w.unmount()
  })

  it('父级已传入 emergentCandidates（可选 prop，默认 []）→ 直接使用，不再请求 concept-graph', async () => {
    const w = mountBar({ emergentCandidates: [LESSON_CAND] })
    await flushPromises()
    expect(getConceptGraph).not.toHaveBeenCalled()
    expect(w.find('.kp__emergent').exists()).toBe(true)
    await w.find('.ecp__trigger').trigger('click')
    expect(w.find('.ecp__label').text()).toBe('学习率与步长')
    w.unmount()
  })

  it('老调用方不传 emergentCandidates：pathId 为空时不发起请求，行为与原组件一致', async () => {
    const w = mountBar({ pathId: '', kpOpen: true })
    await flushPromises()
    expect(getConceptGraph).not.toHaveBeenCalled()
    expect(w.find('.kp__emergent').exists()).toBe(false)
    expect(w.find('.kp__body').exists()).toBe(true)
    w.unmount()
  })

  it('pathId 切换时丢弃过期响应：旧路径候选不会显示到新路径', async () => {
    let resolveOld: ((value: unknown) => void) | null = null
    getConceptGraph.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
    const w = mountBar()
    await flushPromises()
    expect(resolveOld).not.toBeNull()
    // 换路径：新请求直接返回新候选
    getConceptGraph.mockResolvedValueOnce({ emergentCandidates: [{ ...LESSON_CAND, candidateId: 'cand-new', label: '新路径候选', sessionId: 'sess-new' }] })
    await w.setProps({ pathId: 'p2' })
    await flushPromises()
    expect(getConceptGraph).toHaveBeenLastCalledWith({ pathId: 'p2' })
    expect(w.find('.ecp__trigger').exists()).toBe(true)
    // 旧响应此刻才回来：必须被丢弃
    resolveOld!({ emergentCandidates: [LESSON_CAND] })
    await flushPromises()
    await w.find('.ecp__trigger').trigger('click')
    expect(w.find('.ecp__label').text()).toBe('新路径候选')
    expect(w.html()).not.toContain('学习率与步长')
    w.unmount()
  })
})

/* B 端接入回归：面板是独立卡、候选存在不吞掉主图空态；老宿主不传新 prop 不受影响。 */
describe('LearnerGraphTab（B 端）· 候选面板接入', () => {
  const baseProps = {
    graphMeta: null,
    graphCountTitle: '',
    scopeNote: { label: '全部路径', title: '' },
    graphEnteredCount: 0,
    graphOnlyCount: 0,
    graphViewNodes: [],
    graphEdges: [],
    scopePathId: '',
    graphTheme: 'light' as const,
    graphLoading: false,
    graphError: '',
    conceptFacts: {},
  }

  it('graphViewNodes 为空但候选存在：保留图谱空态，同时在图谱卡下方渲染 admin 候选面板', () => {
    const w = mount(LearnerGraphTab, { props: { ...baseProps, graphEmergentCandidates: [candidate()] } })
    expect(w.find('.mk-empty').exists()).toBe(true)
    expect(w.find('.mk-empty strong').text()).toBe('图谱还是空的')
    expect(w.find('.ld-tabpage--emergent').exists()).toBe(true)
    const children = w.findAll('.ld-tabpage > *')
    expect(children).toHaveLength(2)
    expect(children[0].classes()).toContain('mk-card')
    expect(children[children.length - 1].classes()).toContain('ecp')
    expect(w.find('.ecp__label').text()).toBe('条件概率')
    expect(w.find('.ecp__prov').exists()).toBe(true)
    expect(w.text()).toContain('sess-abc-123')
    expect(w.text()).toContain('task-777')
    // 卡头 meta 仍由原图谱卡承载，候选面板不挤进 mk-card__head
    expect(w.find('.mk-card__head .ecp').exists()).toBe(false)
    w.unmount()
  })

  it('不传 graphEmergentCandidates（老宿主 / 存量测试）：不渲染面板、不加 flow 类', () => {
    const w = mount(LearnerGraphTab, { props: baseProps })
    expect(w.find('.ecp').exists()).toBe(false)
    expect(w.find('.ld-tabpage--emergent').exists()).toBe(false)
    w.unmount()
  })
})
