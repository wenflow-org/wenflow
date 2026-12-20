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
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

vi.mock('@/composables/useIsDark', () => ({ useIsDark: () => ({ value: false }) }))

import EmergentCandidatesPanel, {
  EMERGENT_UNANCHORED_LABEL,
  formatEmergentConfidence,
  groupEmergentCandidates,
  type EmergentCandidate,
} from '../EmergentCandidatesPanel.vue'
import LearnerGraphTab from '@/views/admin/learner-detail/LearnerGraphTab.vue'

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
