const mockCallPrompt = jest.fn()

jest.mock('../../composers/prompt-composer', () => ({
  callPrompt: mockCallPrompt,
}))

import fs from 'fs'
import path from 'path'
import yaml from 'js-yaml'
import { teachingTurnAgentHandler, teachingTurnPromptSpec, splitConditionalRules, type TeachingTurnInput } from '../teaching-turn'

type DeclaredFieldRole = { direction: string; visibility: string; owner?: string; export?: string }

const stringShape = {
  $$typeof: Symbol.for('jest.asymmetricMatcher'),
  asymmetricMatch: (value: unknown): boolean => typeof value === 'string' || value instanceof String,
  toString: () => 'Any',
  getExpectedType: () => 'string',
  toAsymmetricMatcher: () => 'Any<String>'
}

/**
 * 读取平台层契约的 promptContract.fields，与 runtime 键对账。
 * v4：契约声明上收平台层（prompt-lab manifest），prompt 文件 frontmatter 不再携带 promptContract。
 */
function loadDeclaredFields(fileName: string): Record<string, DeclaredFieldRole> {
  const raw = fs.readFileSync(path.resolve(__dirname, '../../../../prompts/manifests', fileName), 'utf-8')
  const meta = yaml.load(raw) as { promptContract?: { fields?: Record<string, DeclaredFieldRole> } } | null | undefined
  return meta?.promptContract?.fields || {}
}

const MINIMAL_INPUT = {
  messages: [
    { role: 'user' as const, content: '闭包到底是什么？' },
    { role: 'assistant' as const, content: '先看词法作用域。' },
    { role: 'user' as const, content: '那变量为什么不会被回收？' },
  ],
  learner: { stableProfile: {}, learningControlState: {} },
  scenario: {
    subject: 'JavaScript',
    topic: '闭包',
    taskTitle: '理解闭包',
    taskDescription: '解释闭包与变量生命周期',
    taskType: 'concept-explanation',
    taskProfile: { knowledgeType: 'conceptual', cognitiveLevel: 'understand', coreConcept: '闭包' },
  },
  knowledge: {
    points: [{ name: '闭包', status: 'learning' as const, progress: 40 }],
  },
  controls: { mode: 'tutor' as const },
}

const SUCCESS_RESULT = {
  success: true,
  output: {
    reply: '因为闭包引用了它。',
    analysis: {
      cognitiveLevel: 'understand',
      levelScore: 0.6,
      understanding: 0.6,
      confusionPoints: [],
      engagement: 0.8,
      emotionalState: 'neutral',
    },
    knowledge: { currentPoint: '闭包', points: [{ name: '闭包', status: 'learning', progress: 50 }] },
    pedagogy: { strategies: ['analogy'] },
    control: { isCompletionCandidate: false, shouldTriggerPeer: false },
  },
  runtimeEnvelope: { stub: true },
  debug: { attempts: [{ attempt: 1, status: 'success' }], systemPromptVersion: 1 },
}

describe('teaching-turn payload snapshot parity', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCallPrompt.mockResolvedValue(SUCCESS_RESULT)
  })

  it('payload contains exactly the keys the prompt input spec declares', async () => {
    await teachingTurnAgentHandler(MINIMAL_INPUT as unknown as TeachingTurnInput)

    expect(mockCallPrompt).toHaveBeenCalledTimes(1)
    const [spec, input] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(input, {})

    expect(Object.keys(payload).sort()).toEqual([
      'classroomContext',
      'classroomEventContext',
      // 自由流课（没有 lessonPhase）每回合都带：完成判定 / 收尾等条款是模式互斥的（!lessonPhase），2026-11-30
      'conditionalRules',
      'controls',
      'knowledge',
      'latestLearnerMessage',
      'learner',
      'scenario',
    ])
    // promptDirectives 已于 2026-11-08 作为零引用键从载荷删除（见载荷审计注释）
    expect(payload).not.toHaveProperty('promptDirectives')
    // conditionalRules 的正文随 core 条款变，不进快照（逐条注入与否见 teaching-turn/__tests__/conditional-rules.test.ts）
    expect(payload).toMatchSnapshot({
      latestLearnerMessage: stringShape,
      conditionalRules: stringShape,
    })
  })

  it('阶段协议课（lessonPhase）的 conditionalRules 不带自由流的完成/收尾条款', async () => {
    await teachingTurnAgentHandler({
      ...MINIMAL_INPUT,
      lessonPhase: { phase: 'build', label: '建构', segment: 1, segmentCount: 3, emitCheckpoint: false, directive: '讲本段' },
    } as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(input, {})

    expect(payload.conditionalRules).toContain('课堂阶段协议生效')
    expect(payload.conditionalRules).not.toContain('主动提议收尾')
    const { rules } = splitConditionalRules(teachingTurnPromptSpec.defaultSystemPrompt)
    const freeFlowGated = rules.filter((rule) => rule.when === '!lessonPhase')
    expect(freeFlowGated.length).toBeGreaterThan(0)
    for (const rule of freeFlowGated) {
      expect(payload.conditionalRules).not.toContain(rule.text)
    }
    // 阶段协议本人的条款照常注入
    for (const rule of rules.filter((item) => item.when === 'lessonPhase')) {
      expect(payload.conditionalRules).toContain(rule.text)
    }
  })

  it('latestLearnerMessage picks the most recent user message', async () => {
    await teachingTurnAgentHandler(MINIMAL_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(input, {})

    expect(payload.latestLearnerMessage).toBe('那变量为什么不会被回收？')
  })

  it('检查点代码裁决原样进 payload（报告 #14：反馈口径与系统记录对齐的输入通道）', async () => {
    await teachingTurnAgentHandler({
      ...MINIMAL_INPUT,
      controls: {
        mode: 'tutor' as const,
        checkpointVerdict: { passed: false, detail: '缺少要点：再做/手动' },
      },
    } as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(input, {})

    expect(payload.controls.checkpointVerdict).toEqual({ passed: false, detail: '缺少要点：再做/手动' })
  })

  it('fields declaration reconciles with real payload and output keys (File-as-Truth)', async () => {
    await teachingTurnAgentHandler(MINIMAL_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(input, {})
    const fields = loadDeclaredFields('teaching-turn.yaml')

    // 声明的 input 字段全部进入 payload；payload 顶层键都声明为 input 或 state
    const declaredInputs = Object.keys(fields).filter((key) => fields[key].direction === 'input')
    expect(declaredInputs.sort()).toEqual([
      'conditionalRules',
      'controls',
      'latestLearnerMessage',
      'scenario',
    ])
    for (const key of declaredInputs) expect(payload).toHaveProperty(key)
    for (const key of Object.keys(payload)) expect(['input', 'state']).toContain(fields[key]?.direction)

    // normalizeOutput 产出的顶层键都声明为 output 或 state
    const normalized = spec.normalizeOutput({
      reply: '继续。',
      analysis: { cognitiveLevel: 'understand' },
      knowledge: { currentPoint: '闭包', points: [{ name: '闭包', status: 'learning', progress: 50 }] },
      pedagogy: { strategies: ['analogy'] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    }, input)
    for (const key of Object.keys(normalized)) expect(['output', 'state']).toContain(fields[key]?.direction)

    // 阶段流程控制字段交给编排层；reply 面向用户
    expect(fields.control).toMatchObject({ direction: 'output', visibility: 'handoff' })
    expect(fields.reply).toMatchObject({ direction: 'output', visibility: 'user-visible' })
    expect(fields.knowledge).toMatchObject({ direction: 'state', visibility: 'handoff', owner: 'orchestrator' })
  })

  it('载荷缓存重排：scenario/learner 内逐回合变化的子键提取为尾部顶层键（2026-09-25）', async () => {
    const input = {
      ...MINIMAL_INPUT,
      learner: {
        ...MINIMAL_INPUT.learner,
        backgroundKnowledge: { reusableFoundations: ['作用域'] },
        taskDifficulty: { baseline: 'standard', adjusted: 'easier', reasons: ['fragile_concepts'], evidence: '上一节卡在闭包' },
      },
      scenario: {
        ...MINIMAL_INPUT.scenario,
        pathBackgroundContext: '整条路径的背景（整课恒定）',
        checkpointHistory: { total: 3, passed: 2, failed: 1, skipped: 0, recent: [{ title: '排水判断', passed: false }] },
        behavioralProfile: { avgUnderstanding: 0.62, sampleSize: 8 },
        priorMisconceptions: [{ conceptKey: '闭包', hypothesis: '学生可能混淆闭包与拷贝', canonicalLabel: null, confidence: 0.6, status: 'active', occurrenceCount: 1 }],
        supplementaryMaterial: { title: '补的材料', excerpt: '…' },
      },
    }
    await teachingTurnAgentHandler(input as unknown as TeachingTurnInput)

    const [spec, built] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(built, {})
    const keys = Object.keys(payload)

    // 提取后落在尾部：动态键不再出现在稳定区键名之后
    expect(keys.indexOf('behavioralProfile')).toBeGreaterThan(keys.indexOf('learner'))
    expect(keys.indexOf('checkpointHistory')).toBeGreaterThan(keys.indexOf('learner'))
    expect(keys.indexOf('taskDifficulty')).toBeGreaterThan(keys.indexOf('learner'))
    // 2026-12-28 KV 优化：priorMisconceptions 已纳入 frozenTeachingPrefix（课内恒定），
    // 留在 scenario 稳定块内并入 systemContent 可缓存前缀。
    expect(payload.scenario).toHaveProperty('priorMisconceptions')
    expect(payload).not.toHaveProperty('priorMisconceptions')
    // scenario/learner 体内不再携带这些动态子键（消除载荷内发散点）
    expect(payload.scenario).not.toHaveProperty('behavioralProfile')
    expect(payload.scenario).not.toHaveProperty('checkpointHistory')
    expect(payload.scenario).not.toHaveProperty('supplementaryMaterial')
    expect(payload.learner).not.toHaveProperty('taskDifficulty')
    // 稳定子键保留原位
    expect(payload.scenario).toHaveProperty('pathBackgroundContext')
    expect(payload.learner).toHaveProperty('backgroundKnowledge')
    // 提取键的值原样搬运
    expect(payload.taskDifficulty).toEqual({ baseline: 'standard', adjusted: 'easier', reasons: ['fragile_concepts'], evidence: '上一节卡在闭包' })
    expect(payload.behavioralProfile).toEqual({ avgUnderstanding: 0.62, sampleSize: 8 })
    expect(payload.checkpointHistory).toEqual({ total: 3, passed: 2, failed: 1, skipped: 0, recent: [{ title: '排水判断', passed: false }] })
    expect(payload.supplementaryMaterial).toEqual({ title: '补的材料', excerpt: '…' })
    // conditionalRules（低频键）排在每回合必变键之前
    if (keys.includes('conditionalRules')) {
      expect(keys.indexOf('conditionalRules')).toBeLessThan(keys.indexOf('classroomEventContext'))
    }
  })

  it('buildMessages 分流：scenario/learner 并入 system 尾部，user 只留动态块（会话内缓存前缀最大化）', async () => {
    await teachingTurnAgentHandler(MINIMAL_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(input, {})
    const messages = spec.buildMessages({ input, systemPrompt: 'SYSTEM', userPayload: JSON.stringify(payload) })

    expect(messages).toHaveLength(5) // system + 3 条历史 + user
    const [system] = messages
    const user = messages[messages.length - 1]
    // system = 原系统提示 + 稳定上下文后缀（scenario/learner 数据在内）
    expect(system.role).toBe('system')
    expect(system.content.startsWith('SYSTEM')).toBe(true)
    expect(system.content).toContain('【课堂稳定上下文】')
    expect(system.content).toContain('"subject":"JavaScript"')
    // user = 动态块 + 输出契约尾语；不再含 scenario/learner
    expect(user.role).toBe('user')
    const userParsed = JSON.parse(user.content.replace(/【输出契约】[\s\S]*$/, ''))
    expect(userParsed.scenario).toBeUndefined()
    expect(userParsed.learner).toBeUndefined()
    expect(userParsed.controls).toBeDefined()
    expect(userParsed.knowledge).toBeDefined()
    expect(user.content).toContain('【输出契约】')
    // 历史消息夹在中间、角色映射不变
    expect(messages.slice(1, -1).every((m: { role?: string }) => m.role === 'user' || m.role === 'assistant')).toBe(true)
  })

  it('buildMessages 分流深化（2026-12-13）：会话级条件规则进 system，动态条件规则、learner.liveState 与 materialVisibilityIssue 留 user', async () => {
    const richInput = {
      ...MINIMAL_INPUT,
      learner: {
        ...MINIMAL_INPUT.learner,
        liveState: { lss: 0.4, ktl: 0.6, lf: 0.2, lsb: 0.5, recentTrend: 'stable', recommendedPacing: 'moderate', fatigueRisk: 'low' },
      },
      scenario: {
        ...MINIMAL_INPUT.scenario,
        materials: [{ title: '资料.pdf' }],
        materialVisibilityIssue: true,
      },
      controls: {
        mode: 'tutor' as const,
        emitCheckpoint: true,
      },
    }
    await teachingTurnAgentHandler(richInput as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const payload = spec.buildUserPayload(input, {})
    // materialVisibilityIssue 已从 scenario 剥离到动态尾，不污染稳定 scenario
    expect(payload.scenario).not.toHaveProperty('materialVisibilityIssue')
    expect(payload.materialVisibilityIssue).toBe(true)

    const messages = spec.buildMessages({ input, systemPrompt: 'SYSTEM', userPayload: JSON.stringify(payload) })
    const systemContent = String(messages[0].content)
    const userRaw = String(messages[messages.length - 1].content)
    const userParsed = JSON.parse(userRaw.replace(/【输出契约】[\s\S]*$/, ''))

    // 会话级条件规则（scenario.materials / !lessonPhase）进入 system 缓存前缀
    expect(systemContent).toContain('【本课常驻适用规则】')
    expect(systemContent).toContain('scenario.materials')
    // learner.liveState 与 materialVisibilityIssue 不进 system，落在动态 user 尾
    expect(systemContent).not.toContain('"liveState"')
    expect(systemContent).not.toContain('"materialVisibilityIssue"')
    expect(userParsed.learnerLiveState).toEqual(richInput.learner.liveState)
    expect(userParsed.materialVisibilityIssue).toBe(true)
    // 回合级动态条件规则（controls.emitCheckpoint === true）留在 user 载荷
    expect(String(userParsed.conditionalRules || '')).toContain('出题内容与答案键')
    expect(systemContent).not.toContain('出题内容与答案键')
  })

  it('buildMessages 分流可用 PAYLOAD_STABLE_PREFIX=0 关闭（回退整体载荷形态）', async () => {
    const prev = process.env.PAYLOAD_STABLE_PREFIX
    process.env.PAYLOAD_STABLE_PREFIX = '0'
    try {
      await teachingTurnAgentHandler(MINIMAL_INPUT as unknown as TeachingTurnInput)
      const [spec, input] = mockCallPrompt.mock.calls[0]
      const payload = spec.buildUserPayload(input, {})
      const messages = spec.buildMessages({ input, systemPrompt: 'SYSTEM', userPayload: JSON.stringify(payload) })
      const user = messages[messages.length - 1]
      expect(messages[0].content).toBe('SYSTEM')
      expect(JSON.parse(user.content.replace(/【输出契约】[\s\S]*$/, ''))).toHaveProperty('scenario')
    } finally {
      if (prev === undefined) delete process.env.PAYLOAD_STABLE_PREFIX
      else process.env.PAYLOAD_STABLE_PREFIX = prev
    }
  })
})

describe('teaching-turn normalizeOutput（负荷档位与默认值）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCallPrompt.mockResolvedValue(SUCCESS_RESULT)
  })

  it('normalizeOutput defaults loadIndex 0.5 / loadBasis absent when model omits them', async () => {
    await teachingTurnAgentHandler(MINIMAL_INPUT as unknown as TeachingTurnInput)

    const [spec] = mockCallPrompt.mock.calls[0]
    const normalized = spec.normalizeOutput({
      reply: '继续。',
      analysis: { cognitiveLevel: 'understand', understanding: 0.6 },
      knowledge: { currentPoint: '闭包', points: [] },
      pedagogy: { strategies: ['analogy'] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    }, MINIMAL_INPUT)

    expect(normalized.analysis.loadIndex).toBe(0.5)
    expect(normalized.analysis.loadBasis).toBe('absent')
  })

  it('normalizeOutput clamps loadIndex into 0-1 and validates loadBasis enum', async () => {
    await teachingTurnAgentHandler(MINIMAL_INPUT as unknown as TeachingTurnInput)

    const [spec] = mockCallPrompt.mock.calls[0]
    const normalized = spec.normalizeOutput({
      reply: '继续。',
      analysis: { cognitiveLevel: 'understand', understanding: 0.6, loadIndex: 1.7, loadBasis: 'invented' },
      knowledge: { currentPoint: '闭包', points: [] },
      pedagogy: { strategies: ['analogy'] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    }, MINIMAL_INPUT)

    expect(normalized.analysis.loadIndex).toBe(1)
    expect(normalized.analysis.loadBasis).toBe('semantic')
  })

  it('normalizeOutput keeps valid loadIndex and loadBasis from model', async () => {
    await teachingTurnAgentHandler(MINIMAL_INPUT as unknown as TeachingTurnInput)

    const [spec] = mockCallPrompt.mock.calls[0]
    const normalized = spec.normalizeOutput({
      reply: '继续。',
      analysis: { cognitiveLevel: 'understand', understanding: 0.6, loadIndex: 0.78, loadBasis: 'combined' },
      knowledge: { currentPoint: '闭包', points: [] },
      pedagogy: { strategies: ['analogy'] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    }, MINIMAL_INPUT)

    expect(normalized.analysis.loadIndex).toBe(0.78)
    expect(normalized.analysis.loadBasis).toBe('combined')
  })
})

describe('teaching-turn 完成判定（2026-08-30 起 LLM 语义判定，不再关键词硬匹配拦截）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCallPrompt.mockResolvedValue(SUCCESS_RESULT)
  })

  // 剪辑 demo 场景：学生口语表达与验收标准措辞完全不同，但语义已达成。
  // 旧逻辑（关键词子串匹配）会拦截；新逻辑：LLM 说完成即放行（由编排层知识硬门禁兜底）。
  const EDITING_INPUT = {
    ...MINIMAL_INPUT,
    scenario: {
      ...MINIMAL_INPUT.scenario,
      taskTitle: '复盘那次后悔点单并记下第一条线索',
      taskType: 'diagnose',
      currentTaskContext: {
        acceptanceCriteria: '复盘那次后悔点单，并记下第一条线索',
      },
      taskProfile: { knowledgeType: 'metacognitive', cognitiveLevel: 'analyze', coreConcept: '点单筛选标准' },
    },
    messages: [
      { role: 'user' as const, content: '我上次熬夜点炸鸡后悔了，下次先定好筛选标准，绑到周三晚上对账。' },
    ],
    knowledge: {
      points: [{ name: '点单筛选标准', status: 'mastered' as const, progress: 100 }],
    },
  }

  it('LLM 判定完成（isCompletionCandidate=true）即放行，即使学生措辞与验收标准完全不同', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const normalized = spec.normalizeOutput({
      reply: '你这句已经把关键翻过来了——不是一次定完美，而是用下一次的真实感受去校准。这节就收在这里。',
      analysis: { cognitiveLevel: 'analyze', understanding: 0.8 },
      knowledge: {
        currentPoint: '点单筛选标准',
        points: [{ name: '点单筛选标准', status: 'mastered', progress: 100 }],
      },
      pedagogy: { strategies: ['reflect'] },
      control: { isCompletionCandidate: true, shouldTriggerPeer: false },
    }, input)

    // 核心断言：不再被关键词拦截
    expect(normalized.control.isCompletionCandidate).toBe(true)
    // 已退役的 44 条正则评估器默认关闭，不再每轮计算 completionCandidateEvidence
    expect(normalized.control.completionCandidateEvidence).toBeUndefined()
  })

  it('LLM 判定未完成（isCompletionCandidate=false）时保持不完成', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const normalized = spec.normalizeOutput({
      reply: '我们再确认一下：具体哪条线索记下来？',
      analysis: { cognitiveLevel: 'analyze', understanding: 0.4 },
      knowledge: {
        currentPoint: '点单筛选标准',
        points: [{ name: '点单筛选标准', status: 'learning', progress: 50 }],
      },
      pedagogy: { strategies: ['scaffold'] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    }, input)

    expect(normalized.control.isCompletionCandidate).toBe(false)
  })

  it('validateParsedOutput：LLM 完成 + 知识点全 mastered 时允许宣布完成', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const validation = spec.validateParsedOutput({
      reply: '本节已完成，我们进入下一环节。',
      analysis: { cognitiveLevel: 'analyze' },
      knowledge: {
        currentPoint: '点单筛选标准',
        points: [{ name: '点单筛选标准', status: 'mastered', progress: 100 }],
      },
      pedagogy: { strategies: ['reflect'] },
      control: { isCompletionCandidate: true, shouldTriggerPeer: false },
    }, input)

    expect(validation).toEqual({ valid: true })
  })

  it('validateParsedOutput：LLM 未完成但回复宣称完成时降级为观测（不硬拒整轮，交由下游 completionReady 裁决）', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const validation = spec.validateParsedOutput({
      reply: '本节已完成，我们进入下一环节。',
      analysis: { cognitiveLevel: 'analyze' },
      knowledge: {
        currentPoint: '点单筛选标准',
        points: [{ name: '点单筛选标准', status: 'learning', progress: 50 }],
      },
      pedagogy: { strategies: ['reflect'] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    }, input)

    expect(validation).toEqual({ valid: true })
  })

  it('validateParsedOutput：回复含「已完成一半」的进度陈述但非完成候选时不判废（#163）', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const validation = spec.validateParsedOutput({
      reply: '这个练习已完成了一半，我们把剩下的线索再排一排。',
      analysis: { cognitiveLevel: 'analyze' },
      knowledge: {
        currentPoint: '点单筛选标准',
        points: [{ name: '点单筛选标准', status: 'learning', progress: 50 }],
      },
      pedagogy: { strategies: ['scaffold'] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    }, input)

    expect(validation).toEqual({ valid: true })
  })

  it('validateParsedOutput：模型自标完成候选、知识点未全 mastered 时收束语不再判废整轮（#163 拆掉 allKnowledgeMastered 硬门禁）', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    // 复现 issue 点名的「常态误伤」：课中 points 含冻结的 pending/learning 点，旧门禁几乎恒 false，
    // 于是即便模型正确标记了完成候选，任何收束措辞仍把整轮判废。现由引擎的 completionReady 兜底。
    const validation = spec.validateParsedOutput({
      reply: '本节已完成，我们进入下一环节。',
      analysis: { cognitiveLevel: 'analyze' },
      knowledge: {
        currentPoint: '点单筛选标准',
        points: [{ name: '点单筛选标准', status: 'learning', progress: 50 }],
      },
      pedagogy: { strategies: ['reflect'] },
      control: { isCompletionCandidate: true, shouldTriggerPeer: false },
    }, input)

    expect(validation).toEqual({ valid: true })
  })

  it('validateParsedOutput：句中推进语（非句末结论）非完成候选时不判废（#163 推进模式同样收窄）', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const validation = spec.validateParsedOutput({
      reply: '我们先把这三条线索列完，再进入下一环节，好吗？',
      analysis: { cognitiveLevel: 'analyze' },
      knowledge: {
        currentPoint: '点单筛选标准',
        points: [{ name: '点单筛选标准', status: 'learning', progress: 50 }],
      },
      pedagogy: { strategies: ['scaffold'] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    }, input)

    expect(validation).toEqual({ valid: true })
  })

  it('validateParsedOutput：句末「进入下一环节。」推进结论降级为观测，不再硬拒整轮', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const validation = spec.validateParsedOutput({
      reply: '这一节就到这里，我们进入下一环节。',
      analysis: { cognitiveLevel: 'analyze' },
      knowledge: {
        currentPoint: '点单筛选标准',
        points: [{ name: '点单筛选标准', status: 'learning', progress: 50 }],
      },
      pedagogy: { strategies: ['reflect'] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    }, input)

    expect(validation).toEqual({ valid: true })
  })

  it('validateParsedOutput：句末「已经完成。」非完成候选时不新判废（#163 收窄不得新增命中）', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    // 旧裸词 `/已完成/` 本就不命中「已经完成。」（已-经-完-成不连续）；收窄时若扩成 `(?:已|已经)`，
    // 会把「前两步已经完成。」这类合法进度陈述新判废整轮，故此处断言仍有效。
    const validation = spec.validateParsedOutput({
      reply: '前两步已经完成。我们把剩下的线索再排一排。',
      analysis: { cognitiveLevel: 'analyze' },
      knowledge: {
        currentPoint: '点单筛选标准',
        points: [{ name: '点单筛选标准', status: 'learning', progress: 50 }],
      },
      pedagogy: { strategies: ['scaffold'] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    }, input)

    expect(validation).toEqual({ valid: true })
  })

  it('validateParsedOutput：句末「满足要求。」（不含「已」）非完成候选时降级为观测，不再硬拒', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    const validation = spec.validateParsedOutput({
      reply: '这份点单记录满足要求。',
      analysis: { cognitiveLevel: 'analyze' },
      knowledge: {
        currentPoint: '点单筛选标准',
        points: [{ name: '点单筛选标准', status: 'learning', progress: 50 }],
      },
      pedagogy: { strategies: ['scaffold'] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    }, input)

    expect(validation).toEqual({ valid: true })
  })

  it('validateParsedOutput：句末子步进度陈述（「已完成。」）非完成候选时不判废（#163 收窄到范围主语）', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    // 复核实测点名的误伤：句末「已完成。」是对**子步骤**最自然的进度陈述，
    // 旧判据（裸词 + 句末位置）照样整轮判废；现在只有带范围主语的
    // 「本节/本任务…已完成」才算收束结论。
    for (const reply of [
      '第一个小任务已完成。我们继续看下一句。',
      '这一步已完成。我们来看第二问。',
      '这一步已完成。',
    ]) {
      const validation = spec.validateParsedOutput({
        reply,
        analysis: { cognitiveLevel: 'analyze' },
        knowledge: {
          currentPoint: '点单筛选标准',
          points: [{ name: '点单筛选标准', status: 'learning', progress: 50 }],
        },
        pedagogy: { strategies: ['scaffold'] },
        control: { isCompletionCandidate: false, shouldTriggerPeer: false },
      }, input)

      expect({ reply, validation }).toEqual({ reply, validation: { valid: true } })
    }
  })

  it('validateParsedOutput：带范围主语的句末收束结论降级为观测，不再硬拒整轮', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    for (const reply of ['本节已完成。', '好，这节课就到这儿，本任务已完成。', '本次课的教学目标已完成。']) {
      const validation = spec.validateParsedOutput({
        reply,
        analysis: { cognitiveLevel: 'analyze' },
        knowledge: {
          currentPoint: '点单筛选标准',
          points: [{ name: '点单筛选标准', status: 'learning', progress: 50 }],
        },
        pedagogy: { strategies: ['reflect'] },
        control: { isCompletionCandidate: false, shouldTriggerPeer: false },
      }, input)

      expect({ reply, validation }).toEqual({
        reply,
        validation: { valid: true },
      })
    }
  })

  it('validateParsedOutput：课中合法进度陈述不因「完成了」措辞判废（#163 范围主语 + 句末双约束）', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec, input] = mockCallPrompt.mock.calls[0]
    for (const reply of ['本节课我们完成了三件事：先定标准、再筛线索、最后复盘。', '这一节内容完成度大约一半。']) {
      const validation = spec.validateParsedOutput({
        reply,
        analysis: { cognitiveLevel: 'analyze' },
        knowledge: {
          currentPoint: '点单筛选标准',
          points: [{ name: '点单筛选标准', status: 'learning', progress: 50 }],
        },
        pedagogy: { strategies: ['scaffold'] },
        control: { isCompletionCandidate: false, shouldTriggerPeer: false },
      }, input)

      expect({ reply, validation }).toEqual({ reply, validation: { valid: true } })
    }
  })

  it('retryStrategy.onValidationFail：COMPLETION_MISMATCH 时把该约束显式回灌给重试（#163）', async () => {
    await teachingTurnAgentHandler(EDITING_INPUT as unknown as TeachingTurnInput)

    const [spec] = mockCallPrompt.mock.calls[0]
    const notice = spec.retryStrategy.onValidationFail({ failureReason: 'TEACHING_TURN_REPLY_COMPLETION_MISMATCH' })
    expect(notice).toContain('control.isCompletionCandidate=true')
    expect(notice).toContain('进入下一环节')
    // #163：重试文案必须把「子步骤进度陈述是允许的」也写清——否则模型只会把措辞换个说法，
    // 两轮同类失败后整轮仍被丢弃。
    expect(notice).toContain('子步骤')

    const otherNotice = spec.retryStrategy.onValidationFail({ failureReason: 'TEACHING_TURN_REPLY_MISSING' })
    expect(otherNotice).not.toContain('control.isCompletionCandidate=true')
  })
})
