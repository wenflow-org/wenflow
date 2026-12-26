import {
  validateOutputAgainstFields,
  validateCoreFieldDeclarations,
  validateSkillOutputFields,
  isFieldValidatedSkill,
  type CoreFieldDeclaration,
} from '../skill-registry/skill-output-validator'

const FIELDS: CoreFieldDeclaration[] = [
  { name: 'reply', type: 'string', desc: '回复正文', turn: true },
  { name: 'confidence', type: 'number' },
  { name: 'isCompleted', type: 'boolean' },
  { name: 'stage', type: 'enum', desc: 'understanding | proposing | ready' },
  { name: 'points', type: 'object[]' },
  { name: 'tags', type: 'string[]' },
  { name: 'optionalPayload', type: 'object?' },
  { name: 'optionalNote', type: 'string?' },
]

describe('validateOutputAgainstFields', () => {
  it('合法输出通过', () => {
    const result = validateOutputAgainstFields({
      reply: '好的',
      confidence: 0.8,
      isCompleted: false,
      stage: 'proposing',
      points: [{ name: 'x', status: 'learning' }],
      tags: ['a', 'b'],
    }, FIELDS)
    expect(result.valid).toBe(true)
    expect(result.issues).toEqual([])
  })

  it('必填字段缺失报 missing-required', () => {
    const result = validateOutputAgainstFields({ reply: '好的' }, FIELDS)
    expect(result.valid).toBe(false)
    expect(result.issues.some((i) => i.field === 'confidence' && i.code === 'missing-required')).toBe(true)
    expect(result.issues.some((i) => i.field === 'stage' && i.code === 'missing-required')).toBe(true)
  })

  it('类型不匹配报 type-mismatch', () => {
    const result = validateOutputAgainstFields({
      reply: 123,
      confidence: '0.8',
      isCompleted: 'yes',
      stage: 'proposing',
      points: 'not-array',
      tags: [1, 2],
    }, FIELDS)
    expect(result.valid).toBe(false)
    expect(result.issues.some((i) => i.field === 'reply' && i.code === 'type-mismatch')).toBe(true)
    expect(result.issues.some((i) => i.field === 'confidence' && i.code === 'type-mismatch')).toBe(true)
    expect(result.issues.some((i) => i.field === 'points' && i.code === 'type-mismatch')).toBe(true)
    expect(result.issues.some((i) => i.field === 'tags' && i.code === 'type-mismatch')).toBe(true)
  })

  it('enum 越界报 enum-out-of-range', () => {
    const result = validateOutputAgainstFields({
      reply: 'x',
      confidence: 0.5,
      isCompleted: false,
      stage: 'finished',
    }, FIELDS)
    expect(result.valid).toBe(false)
    expect(result.issues.some((i) => i.field === 'stage' && i.code === 'enum-out-of-range')).toBe(true)
  })

  it('带中文前缀的 enum desc 不再吞掉首个枚举值（teaching-observer high / path-material ok）', () => {
    const observerFields: CoreFieldDeclaration[] = [
      { name: 'selfAssessmentSignal', type: 'enum?', desc: '学生本轮原话里的隐藏自评信号，可选值 high | medium | low；没有明确信号时不输出' },
    ]
    expect(validateOutputAgainstFields({ selfAssessmentSignal: 'high' }, observerFields).valid).toBe(true)
    expect(validateOutputAgainstFields({ selfAssessmentSignal: 'medium' }, observerFields).valid).toBe(true)
    expect(validateOutputAgainstFields({ selfAssessmentSignal: 'low' }, observerFields).valid).toBe(true)
    expect(validateOutputAgainstFields({ selfAssessmentSignal: 'invalid' }, observerFields).valid).toBe(false)

    const materialFields: CoreFieldDeclaration[] = [
      { name: 'status', type: 'enum', desc: '理解结果状态：ok（正文可读且已形成结构化理解）| not_found（正文为空）。' },
    ]
    expect(validateOutputAgainstFields({ status: 'ok' }, materialFields).valid).toBe(true)
    expect(validateOutputAgainstFields({ status: 'not_found' }, materialFields).valid).toBe(true)
    expect(validateOutputAgainstFields({ status: 'partial' }, materialFields).valid).toBe(false)
  })

  it('可选字段（?）缺失合法', () => {
    const result = validateOutputAgainstFields({
      reply: 'x',
      confidence: 0.5,
      isCompleted: false,
      stage: 'ready',
      points: [],
      tags: [],
    }, FIELDS)
    expect(result.valid).toBe(true)
  })

  it('object[]? 字段（opening quickReplies 场景）：缺失/空数组合法，非数组仍拦', () => {
    const OPENING_FIELDS: CoreFieldDeclaration[] = [
      { name: 'message', type: 'string' },
      { name: 'question', type: 'string?' },
      { name: 'quickReplies', type: 'object[]?' },
      { name: 'mode', type: 'enum?', desc: 'example-first|predict|self-assess' },
    ]
    // 模型合理省略动作与引导（重学/收束场景）：缺失合法
    expect(validateOutputAgainstFields({ message: '继续上次内容' }, OPENING_FIELDS).valid).toBe(true)
    // 空数组动作也合法
    expect(validateOutputAgainstFields({ message: 'x', question: 'q', quickReplies: [], mode: 'predict' }, OPENING_FIELDS).valid).toBe(true)
    // 存在但类型错（输出成对象/字符串）仍拦截，契约不放松畸形结构
    const bad = validateOutputAgainstFields({ message: 'x', quickReplies: { text: '开始' } }, OPENING_FIELDS)
    expect(bad.valid).toBe(false)
    expect(bad.issues.some((i) => i.field === 'quickReplies' && i.code === 'type-mismatch')).toBe(true)
  })

  it('根对象非对象报失败', () => {
    expect(validateOutputAgainstFields('not-object', FIELDS).valid).toBe(false)
    expect(validateOutputAgainstFields(null, FIELDS).valid).toBe(false)
  })
})

/**
 * 2026-12-07 用户校正：字段约束与「多余键惩罚」必须解耦。
 * 合法性（缺失/类型/enum 越界）照旧阻断；表外键既不判失败、也不删键，只记路径。
 */
describe('严格路径：表外键只记录、不删除、不判失败', () => {
  const STRICT_FIELDS: CoreFieldDeclaration[] = [
    { name: 'reply', type: 'string', turn: true },
    {
      name: 'stage',
      type: 'enum',
      enumValues: ['understanding', 'proposing', 'completed'],
    },
    {
      name: 'understanding',
      type: 'object?',
      properties: [
        { name: 'primary_block_type', type: 'enum?', enumValues: ['capability', 'oneoff_operation'] },
      ],
    },
  ]

  it('顶层多吐无害键：通过校验，键仍在原对象上，路径被记录', () => {
    const payload: Record<string, unknown> = {
      reply: '好',
      stage: 'understanding',
      totallyBogusKey: 123,
    }
    const result = validateOutputAgainstFields(payload, STRICT_FIELDS)
    expect(result.valid).toBe(true)
    expect(result.issues).toEqual([])
    expect(result.unknownKeys).toEqual(['totallyBogusKey'])
    // 关键：不删键（删掉会连带丢失下游仍在读的透传字段）
    expect(payload.totallyBogusKey).toBe(123)
  })

  it('嵌套对象里的未声明子键同样保留（time_dimensions 这类下游透传键）', () => {
    const payload: Record<string, unknown> = {
      reply: '好',
      stage: 'understanding',
      understanding: {
        primary_block_type: 'capability',
        time_dimensions: { sessionsLengthMin: 45, sessionsLengthSource: 'explicit' },
      },
    }
    const result = validateOutputAgainstFields(payload, STRICT_FIELDS)
    expect(result.valid).toBe(true)
    expect(result.unknownKeys).toEqual(['understanding.time_dimensions'])
    expect((payload.understanding as Record<string, unknown>).time_dimensions).toEqual({
      sessionsLengthMin: 45,
      sessionsLengthSource: 'explicit',
    })
  })

  it('顶层透传键不被删（needsMaterial / motivation_signal 由解析器直接消费）', () => {
    const payload: Record<string, unknown> = {
      reply: '好',
      stage: 'understanding',
      needsMaterial: { kind: 'doc', title: 't' },
      motivation_signal: { intrinsic: 0.8 },
    }
    const result = validateOutputAgainstFields(payload, STRICT_FIELDS)
    expect(result.valid).toBe(true)
    expect(result.unknownKeys).toEqual(expect.arrayContaining(['needsMaterial', 'motivation_signal']))
    expect(payload.needsMaterial).toEqual({ kind: 'doc', title: 't' })
    expect(payload.motivation_signal).toEqual({ intrinsic: 0.8 })
  })

  it('合法性仍阻断：enum 越界 / 类型不符 / 必填缺失', () => {
    const badEnum = validateOutputAgainstFields({ reply: 'x', stage: 'ready' }, STRICT_FIELDS)
    expect(badEnum.valid).toBe(false)
    expect(badEnum.issues.some((i) => i.code === 'enum-out-of-range' && i.path === 'stage')).toBe(true)

    const badType = validateOutputAgainstFields(
      { reply: 'x', stage: 'understanding', understanding: { primary_block_type: 42 } },
      STRICT_FIELDS,
    )
    expect(badType.valid).toBe(false)
    expect(badType.issues.some((i) => i.code === 'nested-type-mismatch')).toBe(true)

    const missing = validateOutputAgainstFields({ stage: 'understanding' }, STRICT_FIELDS)
    expect(missing.valid).toBe(false)
    expect(missing.issues.some((i) => i.field === 'reply' && i.code === 'missing-required')).toBe(true)
  })

  it('没有任何表外键时 unknownKeys 字段不出现（不制造空数组噪音）', () => {
    const result = validateOutputAgainstFields({ reply: '好', stage: 'understanding' }, STRICT_FIELDS)
    expect(result.valid).toBe(true)
    expect('unknownKeys' in result).toBe(false)
  })
})

describe('validateCoreFieldDeclarations', () => {
  it('重复声明与非法类型报错', () => {
    const errors = validateCoreFieldDeclarations([
      { name: 'a', type: 'string' },
      { name: 'a', type: 'string' },
      { name: 'b', type: 'weird-type' },
    ])
    expect(errors.some((e) => e.includes('重复'))).toBe(true)
    expect(errors.some((e) => e.includes('weird-type'))).toBe(true)
  })

  it('受控词表全部合法', () => {
    const errors = validateCoreFieldDeclarations([
      { name: 's', type: 'string' },
      { name: 'n', type: 'number' },
      { name: 'b', type: 'boolean' },
      { name: 'e', type: 'enum' },
      { name: 'o', type: 'object' },
      { name: 'oa', type: 'object[]' },
      { name: 'sa', type: 'string[]' },
      { name: 'o?', type: 'object?' },
    ])
    expect(errors).toEqual([])
  })
})

describe('validateSkillOutputFields（P3 运行时入口）', () => {
  it('默认启用的 skill 从 core 文件加载 fields 并校验', async () => {
    expect(isFieldValidatedSkill('skill:teaching-turn')).toBe(true)
    // 2026-11-22 元技能清理：skill-author 已退役，排除夹具换 simulation-goal-dialogue
    expect(isFieldValidatedSkill('skill:simulation-goal-dialogue')).toBe(false)
    expect(isFieldValidatedSkill('skill:semantic-freeze-judge')).toBe(false)
    const result = await validateSkillOutputFields('skill:teaching-turn', {
      reply: '讲解一下',
      analysis: { understanding: 0.6 },
      knowledge: { currentPoint: '闭包', points: [] },
      pedagogy: { strategies: ['explain'] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    })
    // teaching-turn 的 fields 含必填 reply/analysis/knowledge/control
    expect(result).not.toBeNull()
    expect(result!.valid).toBe(true)
  })

  /**
   * 2026-12-08 真课回归（shadow-1208 第 6 回合）：模型省掉 pedagogy 时整轮 422、
   * `simulation-coordinator` 直接「停止当前学习步骤」——而 normalizer 本来就会用
   * `deriveFallbackStrategies` 补默认值。契约比实现严，杀死了本可继续的课堂。
   */
  it('teaching-turn 省略 pedagogy 时仍合法（平台有默认策略）', async () => {
    const result = await validateSkillOutputFields('skill:teaching-turn', {
      reply: '这一步我直接示范给你看',
      analysis: { understanding: 0.5, emotionalState: 'confused' },
      knowledge: { currentPoint: '限定谓语', points: [] },
      control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    })
    expect(result).not.toBeNull()
    expect(result!.valid).toBe(true)
  })

  it('排除名单内的 skill 返回 null（跳过）', async () => {
    expect(await validateSkillOutputFields('skill:simulation-goal-dialogue', {})).toBeNull()
    expect(await validateSkillOutputFields('skill:simulation-referee', {})).toBeNull()
  })

  it('全量输出模式：必填字段缺席判 invalid（goal-conversation 已改为全量状态输出）', async () => {
    const result = await validateSkillOutputFields('skill:goal-conversation', {
      reply: '再问一个问题',
    })
    expect(result).not.toBeNull()
    expect(result!.valid).toBe(false)
    expect(result!.issues.map((issue) => issue.field)).toEqual(
      expect.arrayContaining(['nextAction']),
    )
  })
})
