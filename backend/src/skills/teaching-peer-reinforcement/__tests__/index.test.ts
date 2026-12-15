const mockCallPrompt = jest.fn()

jest.mock('../../../composers/prompt-composer', () => ({ callPrompt: mockCallPrompt }))

import {
  normalizePeerParsedOutput,
  executePeerDiscussion,
  peerAgentHandler,
  toPeerSkillOutcome,
  coercePeerParsedForContract,
  type PeerDiscussionInput,
  type PeerModelArtifact,
  validatePeerParsedOutput,
} from '../index'
import { validateSkillOutputFields } from '../../../services/skill-registry/skill-output-validator'
import { buildDefaultRuntimeContract, type RuntimeContract } from '../../../services/prompt-lab/runtime-contract'

const SUCCESS_RESULT_LIKE = {
  success: true,
  output: { message: '那你能给我讲讲它为什么这样？', followUpQuestions: [] },
  runtimeEnvelope: {},
  debug: {},
}

const input: PeerDiscussionInput = {
  topic: '牛顿第一定律',
  strategy: 'feynman',
  tutorContext: [],
}

interface PeerPromptSpec {
  retryStrategy?: { maxAttempts: number; onValidationFail?: (params: { failureReason: string }) => string | null }
  coerceParsedForContract?: (parsed: unknown) => unknown
  validateParsedOutput: (parsed: unknown, input: PeerDiscussionInput) => {
    valid: boolean
    failureReason?: string
  }
  normalizeOutput: (parsed: unknown, input: PeerDiscussionInput) => PeerModelArtifact
  mapEnvelope: (output: PeerModelArtifact, input: PeerDiscussionInput, runtimeContract: RuntimeContract) => unknown
}

describe('teaching-peer-reinforcement model artifact', () => {
  beforeEach(() => {
    mockCallPrompt.mockReset()
  })

  it('允许省略可选 followUpQuestions，并归一化为空数组', () => {
    const parsed = { message: '  你会怎么向同学解释它？  ' }

    expect(validatePeerParsedOutput(parsed)).toEqual({ valid: true })
    expect(normalizePeerParsedOutput(parsed)).toEqual({
      message: '你会怎么向同学解释它？',
      followUpQuestions: [],
    })
  })

  it('拒绝非数组或包含空字符串的 followUpQuestions', () => {
    expect(validatePeerParsedOutput({ message: '我们换个角度想想。', followUpQuestions: '为什么？' }))
      .toEqual({ valid: false, failureReason: 'PEER_FOLLOW_UP_QUESTIONS_NOT_ARRAY' })
    expect(validatePeerParsedOutput({ message: '我们换个角度想想。', followUpQuestions: ['  '] }))
      .toEqual({ valid: false, failureReason: 'PEER_FOLLOW_UP_QUESTION_INVALID' })
  })

  it('清理并限制后续问题的数量（最多 1 条）和长度（≤100 字），encourage 时强制清空', () => {
    const capped = normalizePeerParsedOutput({
      message: '  我们换个角度想想。  ',
      followUpQuestions: [
        '  第一个问题？  ',
        '第二个问题？',
      ],
    })
    expect(capped.message).toBe('我们换个角度想想。')
    expect(capped.followUpQuestions).toEqual(['第一个问题？'])

    const truncated = normalizePeerParsedOutput({
      message: '我们换个角度想想。',
      followUpQuestions: [`  ${'x'.repeat(101)}  `],
    })
    expect(truncated.followUpQuestions).toEqual(['x'.repeat(100)])

    const encouraged = normalizePeerParsedOutput({
      message: '你先写写看。',
      followUpQuestions: ['这里要不要追问？'],
    }, 'encourage')
    expect(encouraged.followUpQuestions).toEqual([])
  })

  it('保留模型提供的后续问题并写入 runtime envelope', async () => {
    const parsed = {
      message: '先说说你觉得惯性在这里起了什么作用？',
      followUpQuestions: ['如果没有外力，速度会怎样变化？'],
    }
    mockCallPrompt.mockImplementation(async (spec: PeerPromptSpec, callInput: PeerDiscussionInput) => {
      expect(spec.validateParsedOutput(parsed, callInput)).toEqual({ valid: true })
      const output = spec.normalizeOutput(parsed, callInput)
      return {
        success: true,
        output,
        runtimeEnvelope: spec.mapEnvelope(output, callInput, buildDefaultRuntimeContract('teaching-peer-reinforcement')),
        debug: {},
      }
    })

    const result = await executePeerDiscussion(input)

    expect(result.followUpQuestions).toEqual(parsed.followUpQuestions)
    expect(result.source).toBe('model')
    expect(result.runtimeEnvelope?.artifact).toEqual({
      message: parsed.message,
      strategy: input.strategy,
      followUpQuestions: parsed.followUpQuestions,
    })

    const outcome = toPeerSkillOutcome(result)
    expect(outcome.schemaVersion).toBe('skill-outcome/v1')
    expect(outcome.meta.skillId).toBe('skill:teaching-peer-reinforcement')
    expect(outcome.transition?.kind).toBe('none')
    expect(outcome.transition?.durable).toBe(false)
    expect(outcome.artifact).toEqual({
      message: parsed.message,
      strategy: input.strategy,
      followUpQuestions: parsed.followUpQuestions,
    })
  })

  it('从结果来源推导 fallback outcome，避免调用方遗漏 quality 参数', () => {
    const outcome = toPeerSkillOutcome({
      message: '你能换一个例子解释吗？',
      strategy: 'feynman',
      followUpQuestions: [],
      source: 'fallback',
    })

    expect(outcome.meta.quality).toBe('fallback')
    expect(outcome.transition).toEqual(expect.objectContaining({
      kind: 'none',
      durable: false,
    }))
  })

  it('prompt 失败时抛错冒泡，不再产出模板话术降级', async () => {
    mockCallPrompt.mockResolvedValue({
      success: false,
      error: { message: 'PEER_PROMPT_FAILED' },
    })

    await expect(executePeerDiscussion(input)).rejects.toThrow('PEER_PROMPT_FAILED')
  })

  it('模型消息为空时抛错冒泡，不再产出策略模板话术', async () => {
    mockCallPrompt.mockResolvedValue({
      success: true,
      output: { message: '', followUpQuestions: [] },
      runtimeEnvelope: null,
      debug: {},
    })

    await expect(executePeerDiscussion(input)).rejects.toThrow('PEER_RESPONSE_EMPTY')
  })

  it('handler 层失败返回 success:false，调用方 try/catch 可见', async () => {
    mockCallPrompt.mockResolvedValue({
      success: false,
      error: { message: 'PEER_PROMPT_FAILED' },
    })

    const output = await peerAgentHandler(input, {})
    expect(output.success).toBe(false)
    expect(output.error.code).toBe('PEER_AGENT_FAILED')
    expect(output.userVisible).toBe('同伴回复生成失败，请稍后重试。')
  })

  it('仅在 legacy internal sidecar 附加 canonical outcome，不改变 agent-output-v1 展示字段', async () => {
    mockCallPrompt.mockResolvedValue({
      success: true,
      output: {
        message: '先说说你对惯性的理解。',
        followUpQuestions: ['没有外力时会怎样？'],
      },
      runtimeEnvelope: null,
      debug: {},
    })

    const output = await peerAgentHandler(input, {})

    expect(output).toMatchObject({
      success: true,
      userVisible: '先说说你对惯性的理解。',
      schemaVersion: 'agent-output-v1',
      renderHints: { followUpQuestions: ['没有外力时会怎样？'] },
    })
    expect(output.internal.ext.peer.skillOutcome).toMatchObject({
      schemaVersion: 'skill-outcome/v1',
      artifact: {
        message: '先说说你对惯性的理解。',
        strategy: 'feynman',
        followUpQuestions: ['没有外力时会怎样？'],
      },
      transition: { kind: 'none', durable: false },
    })
    expect(output.internal.ext.peer).not.toHaveProperty('artifact')
  })
})

/**
 * 审计 P0 §1.5：core fields 曾把 followUpQuestions 声明为必填（"string[]"），而提示词写"可选"、
 * handler 也按可选处理 ⇒ 模型省略该字段时整轮 missing-required 失败（peer 无 retryStrategy，
 * maxAttempts=1 不重试），伴学消息整条丢失（现网实测 2 次）。
 * 两层一起修：真源类型改 "string[]?" + 契约校验前 coerce 收敛为 []。
 */
describe('peer 字段契约（审计 P0 §1.5）', () => {
  it('coerce：缺失 / 非数组 followUpQuestions 一律收敛为 []', () => {
    expect(coercePeerParsedForContract({ message: 'x' })).toEqual({ message: 'x', followUpQuestions: [] })
    expect(coercePeerParsedForContract({ message: 'x', followUpQuestions: 'nope' })).toEqual({ message: 'x', followUpQuestions: [] })
    expect(coercePeerParsedForContract({ message: 'x', followUpQuestions: ['a'] })).toEqual({ message: 'x', followUpQuestions: ['a'] })
    // 非对象原样返回（不构造）
    expect(coercePeerParsedForContract(null)).toBeNull()
    expect(coercePeerParsedForContract('x')).toBe('x')
  })

  it('集成：只给 message 的模型输出通过 core 字段契约（不再整轮失败）', async () => {
    const parsed = { message: '你会怎么向同学解释它？' }

    const raw = await validateSkillOutputFields('skill:teaching-peer-reinforcement', parsed)
    expect(raw?.valid).toBe(true)

    const coerced = await validateSkillOutputFields('skill:teaching-peer-reinforcement', coercePeerParsedForContract(parsed))
    expect(coerced?.valid).toBe(true)
  })
})

/**
 * 审计 P1 §2.4e：现网 35 次 `response does not contain valid JSON object` 是 peer 的头号失败源，
 * 而 peer 此前没有 retryStrategy（maxAttempts=1，一次不合规即整条丢）。
 */
describe('peer 重试策略（审计 P1 §2.4e）', () => {
  it('spec 声明了一次纠偏重试，且纠偏话术要求只输出 JSON 对象', async () => {
    mockCallPrompt.mockResolvedValue(SUCCESS_RESULT_LIKE)
    await executePeerDiscussion(input)

    const [spec] = mockCallPrompt.mock.calls[0] as [PeerPromptSpec]
    expect(spec.retryStrategy?.maxAttempts).toBe(2)
    const nudge = spec.retryStrategy?.onValidationFail?.({ failureReason: 'response does not contain valid JSON object' })
    expect(nudge).toContain('只输出一个 JSON 对象')
    expect(nudge).toContain('response does not contain valid JSON object')
  })
})
