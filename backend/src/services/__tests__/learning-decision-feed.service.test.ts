import { LearningDecisionFeedService } from '../learner/LearningDecisionFeedService'

const service = new LearningDecisionFeedService()

type DecisionFeedInput = Parameters<LearningDecisionFeedService['build']>[0]

const baseInput = () => ({
  paths: [] as DecisionFeedInput['paths'],
  sessions: [] as DecisionFeedInput['sessions'],
  learnerSnapshot: null as DecisionFeedInput['learnerSnapshot'],
  summary: null as DecisionFeedInput['summary']
})

describe('LearningDecisionFeedService', () => {
  it('advisory.shouldSuggest 时产出 path-adjust 卡，捕获点来自 wrapup.progress', () => {
    const input = baseInput()
    input.sessions = [{
      endTime: new Date('2026-07-26T09:00:00Z'),
      advisory: JSON.stringify({
        shouldSuggest: true,
        priority: 'high',
        rationale: '当前阶段仍有关键知识点不够稳定。',
        ui: { title: '建议先调整下一阶段安排' }
      }),
      wrapup: JSON.stringify({
        progress: { stillLearning: ['变量赋值'], movedToReview: ['for循环'] }
      })
    }]

    const cards = service.build(input)
    expect(cards).toHaveLength(1)
    expect(cards[0].kind).toBe('path-adjust')
    expect(cards[0].priority).toBe('high')
    expect(cards[0].captured).toContain('变量赋值')
    expect(cards[0].captured).toContain('for循环')
    expect(cards[0].judgment).toContain('不够稳定')
    expect(cards[0].action).toBe('建议先调整下一阶段安排')
    expect(cards[0].at).toBe('2026-07-26T09:00:00.000Z')
  })

  it('超过 3 个知识点时「等 N 个」带单位，不留下「等 7 个」这种没有指代对象的断句', () => {
    const input = baseInput()
    input.sessions = [{
      endTime: new Date('2026-07-26T09:00:00Z'),
      advisory: JSON.stringify({
        shouldSuggest: true,
        priority: 'high',
        rationale: '当前阶段仍有关键知识点不够稳定。'
      }),
      wrapup: JSON.stringify({
        progress: {
          stillLearning: ['广播下逐轴比较长度', '列表索引', '循环边界', '字典遍历'],
          movedToReview: ['切片步长', '异常捕获', '文件读写']
        }
      })
    }]

    const cards = service.build(input)
    const card = cards.find((c) => c.kind === 'path-adjust')
    expect(card).toBeDefined()
    // 前 3 个名字 + 总数 7：只说「等 7 个」读者不知道在数什么（2026-10-08 用户侧视觉检查报出）
    expect(card!.captured).toContain('等 7 个知识点')
    expect(card!.captured).toContain('广播下逐轴比较长度、列表索引、循环边界')
  })

  it('路径有真重排三件套（reason+mode/trigger）时产出 path-replanned 卡', () => {
    const input = baseInput()
    input.paths = [{
      id: 'p1',
      title: 'Excel 自动化',
      replanReason: '掌握证据显示前置缺口',
      replanMode: 'overwrite',
      replanTriggerSource: 'profile-learner-model-agent',
      updatedAt: new Date('2026-07-25T10:00:00Z')
    }]

    const cards = service.build(input)
    const card = cards.find((c) => c.kind === 'path-replanned')
    expect(card).toBeDefined()
    expect(card!.judgment).toBe('掌握证据显示前置缺口')
    expect(card!.action).toContain('调整后续阶段安排')
  })

  // 2026-10-10 走查 W8：路径生成曾无条件把 description 写进 replanReason，
  // 只看 replanReason 的旧判据让每条新路径凭空多一条「已执行的调整」。
  it('只有 replanReason（无 mode/trigger）不产出 path-replanned 卡：生成污染形态', () => {
    const input = baseInput()
    input.paths = [{
      id: 'p1',
      title: '幼儿园数学观察',
      replanReason: '做括号前是减号的递等式，孩子去括号时没变号……（路径描述文本）',
      updatedAt: new Date('2026-07-25T10:00:00Z')
    }]

    const cards = service.build(input)
    expect(cards.find((c) => c.kind === 'path-replanned')).toBeUndefined()
  })

  it('学习者快照有脆弱概念时产出 concept-watch 卡', () => {
    const input = baseInput()
    input.learnerSnapshot = {
      knowledgeMemory: {
        globalSignals: { fragileConcepts: ['列表索引'], strugglingConcepts: ['循环边界'] }
      }
    } as unknown as DecisionFeedInput['learnerSnapshot']

    const cards = service.build(input)
    const card = cards.find((c) => c.kind === 'concept-watch')
    expect(card).toBeDefined()
    expect(card!.captured).toContain('列表索引')
    expect(card!.captured).toContain('循环边界')
    expect(card!.priority).toBe('info')
  })

  it('无 advisory 但最近课程有未掌握点时产出 kp-carryover 卡', () => {
    const input = baseInput()
    input.sessions = [{
      endTime: new Date('2026-07-26T08:00:00Z'),
      advisory: null,
      wrapup: JSON.stringify({ progress: { stillLearning: ['函数定义'] } })
    }]

    const cards = service.build(input)
    const card = cards.find((c) => c.kind === 'kp-carryover')
    expect(card).toBeDefined()
    expect(card!.captured).toContain('函数定义')
    expect(card!.action).toContain('优先巩固')
  })

  it('有 path-adjust 时不再重复产出 kp-carryover', () => {
    const input = baseInput()
    input.sessions = [{
      endTime: new Date('2026-07-26T09:00:00Z'),
      advisory: JSON.stringify({
        shouldSuggest: true, priority: 'low', rationale: 'r', ui: { title: 't' }
      }),
      wrapup: JSON.stringify({ progress: { stillLearning: ['函数定义'] } })
    }]

    const cards = service.build(input)
    expect(cards.some((c) => c.kind === 'path-adjust')).toBe(true)
    expect(cards.some((c) => c.kind === 'kp-carryover')).toBe(false)
  })

  it('状态需要恢复且疲劳确实偏高时产出 pace 卡', () => {
    const input = baseInput()
    input.summary = {
      global: { stateLevel: 'recover', fatigueLevel: 'high', warningLevel: 'warning', hasWarnings: true }
    } as unknown as DecisionFeedInput['summary']

    const cards = service.build(input)
    const card = cards.find((c) => c.kind === 'pace')
    expect(card).toBeDefined()
    // #41：文案必须与真正验证过的判据一致，不再声称未经核对的「近 7 天」
    expect(card!.captured).toBe('当前疲劳度高于知识积累')
    expect(card!.captured).not.toContain('7 天')
  })

  it('冷启动（stateLevel=recover 但 fatigueLevel=low）不产出 pace 卡', () => {
    // 冷启动用户 ktl 未成熟、lsb 天然为负，旧判据会误产出伪疲劳断言（#41）
    const input = baseInput()
    input.summary = {
      global: { stateLevel: 'recover', fatigueLevel: 'low', warningLevel: 'warning', hasWarnings: true }
    } as unknown as DecisionFeedInput['summary']

    const cards = service.build(input)
    expect(cards.some((c) => c.kind === 'pace')).toBe(false)
  })

  it('critical 预警仍产出 pace 卡（与疲劳档无关）', () => {
    const input = baseInput()
    input.summary = {
      global: { stateLevel: 'balanced', fatigueLevel: 'low', warningLevel: 'critical', hasWarnings: true }
    } as unknown as DecisionFeedInput['summary']

    const cards = service.build(input)
    expect(cards.some((c) => c.kind === 'pace')).toBe(true)
  })

  it('无信号时返回空数组', () => {
    expect(service.build(baseInput())).toEqual([])
  })
})
