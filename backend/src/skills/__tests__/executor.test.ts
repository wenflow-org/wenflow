export {}

const skillFindUnique = jest.fn()
const skillUpdate = jest.fn()
const logCreate = jest.fn()
const userSkillFindUnique = jest.fn()

jest.mock('../../config/system-database', () => ({
  __esModule: true,
  default: {
    skill_registrations: {
      findUnique: skillFindUnique,
      update: skillUpdate
    }
  }
}))

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    agent_call_logs: { create: logCreate },
    user_skill_configs: { findUnique: userSkillFindUnique }
  }
}))

jest.mock('../../utils/logger', () => ({
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    error: jest.fn(),
    warn: jest.fn()
  }
}))

import { getRequestContext, runInAgentScope, runWithContext } from '../../gateway/api-gateway/context'
import { consumeUpstreamAttempt } from '../../gateway/api-gateway/retry-budget'
import { getAgentOfSkill } from '../../services/agent-manifest.service'
import { executeSkillHandler } from '../executor'

describe('统一 Skill Executor', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    skillFindUnique.mockResolvedValue({ callCount: 2, successRate: 0.5 })
    skillUpdate.mockResolvedValue({})
    logCreate.mockResolvedValue({})
    userSkillFindUnique.mockResolvedValue(null)
  })

  it('为业务与 Gateway handler 提供相同的 Agent/Skill 上下文和结果包装', async () => {
    const handler = jest.fn(async (_input: any) => ({ success: true, output: 0, duration: 999 }))

    const result = await runWithContext({
      userId: 'user-1',
      traceId: 'trace-1',
      sourceEntry: 'user'
    }, () => executeSkillHandler({ id: 'skill:path-planning' }, { goal: 'test' }, async (input) => {
      expect(getRequestContext()).toEqual(expect.objectContaining({
        userId: 'user-1',
        agentId: 'path-agent',
        callerAgent: 'path-agent',
        skillId: 'path-planning',
        traceId: 'trace-1'
      }))
      return handler(input)
    }))

    expect(result.success).toBe(true)
    expect(result.output).toBe(0)
    expect(handler).toHaveBeenCalledWith({ goal: 'test' })
    expect(skillUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { name: 'path-planning' },
      data: expect.objectContaining({ callCount: 3, successRate: expect.closeTo(2 / 3) })
    }))
  })

  it('#185：skill span 的 callerAgent 取所属 agent 边界，不继承上层运行来源标记', async () => {
    const result = await runWithContext({
      userId: 'user-1',
      sourceEntry: 'simulation',
      callerAgent: 'simulation-agent'
    }, () => executeSkillHandler({ id: 'skill:teaching-wrapup' }, {}, async () => ({
      success: true,
      output: 'ok',
      duration: 1
    })))

    expect(result.success).toBe(true)
    const data = logCreate.mock.calls.at(-1)[0].data
    expect(data.agentId).toBe('skill:teaching-wrapup')
    expect(data.callerAgent).toBe('teaching-agent')
  })

  it('#185：跨阶段调用的 callerAgent 取真实执行边界，不是 skill 的静态 owner（归属扁平化）', async () => {
    // 病灶复现：profile-learning-predict 静态归属 profile-agent，但在教学链（teaching-agent 作用域）
    // 内被调用。旧实现（继承 simulation-agent 或直接写静态 owner）会写出
    // simulation-agent / profile-agent -> skill:profile-learning-predict 的假边。
    expect(getAgentOfSkill('skill:profile-learning-predict')?.id).toBe('profile-agent')
    const result = await runWithContext({
      userId: 'user-1',
      sourceEntry: 'simulation',
      callerAgent: 'simulation-agent' // 自动驾驶的运行来源
    }, () => runInAgentScope('teaching-agent', () => executeSkillHandler(
      { id: 'skill:profile-learning-predict' },
      {},
      async () => ({ success: true, output: 'ok', duration: 1 })
    )))

    expect(result.success).toBe(true)
    const data = logCreate.mock.calls.at(-1)[0].data
    expect(data.callerAgent).toBe('teaching-agent')
    // 运行来源不被丢弃，落到 rootCallerAgent 供追溯
    expect(JSON.parse(data.metadata).rootCallerAgent).toBe('simulation-agent')
  })

  it('#185：嵌套 skill 调用沿用所在 agent 边界，不被内层 skill 的静态 owner 改写', async () => {
    const result = await runWithContext({
      userId: 'user-1',
      sourceEntry: 'simulation'
    }, () => runInAgentScope('teaching-agent', () => executeSkillHandler(
      { id: 'skill:profile-learning-predict' },
      {},
      async () => {
        // 真实执行中的下一个调用：边界仍是 teaching-agent
        expect(getRequestContext().agentScope).toBe('teaching-agent')
        return { success: true, output: 'ok', duration: 1 }
      }
    )))

    expect(result.success).toBe(true)
  })

  it('#185：无归属的 handler-only skill 不再借用上层 callerAgent（记为调用方未知）', async () => {
    const result = await runWithContext({
      userId: 'user-1',
      sourceEntry: 'simulation',
      callerAgent: 'simulation-agent'
    }, () => executeSkillHandler({ id: 'skill:web-search' }, {}, async () => ({
      success: true,
      output: 'ok',
      duration: 1
    })))

    expect(result.success).toBe(true)
    // 前提：该 skill 是外挂能力（skills.yaml 无 parentAgent），故没有可用的调用方。
    // 2026-12-07：原先用 teaching-replan-attribution 当例子，它补齐归属后前提不再成立。
    expect(getAgentOfSkill('skill:web-search')).toBeUndefined()
    const data = logCreate.mock.calls.at(-1)[0].data
    expect(data.agentId).toBe('skill:web-search')
    expect(data.callerAgent).toBeNull()
  })

  it('把 SkillExecutionResult 失败统一转换为异常并记录失败统计', async () => {
    await expect(executeSkillHandler(
      { name: 'text-structure-analyzer' },
      {},
      async () => ({
        success: false,
        error: { code: 'INVALID_INPUT', message: 'bad input' },
        duration: 1
      })
    )).rejects.toMatchObject({ message: 'bad input', code: 'INVALID_INPUT' })

    expect(skillUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { name: 'text-structure-analyzer' },
      data: expect.objectContaining({ callCount: 3, successRate: expect.closeTo(1 / 3) })
    }))
  })

  it('上游/基础设施失败（provider_http 等）不计入技能成功率（#177 健康度口径）', async () => {
    await expect(executeSkillHandler(
      { name: 'profile-concept-consolidate' },
      {},
      async () => {
        throw Object.assign(new Error('Provider request retry budget exhausted'), { category: 'provider_http' })
      }
    )).rejects.toMatchObject({ message: 'Provider request retry budget exhausted' })

    // span 照记（观测不丢），但成功率不被上游故障拉低
    expect(logCreate).toHaveBeenCalled()
    expect(skillUpdate).not.toHaveBeenCalled()
    // #177：skill 层 span 也带上真实失败类别（供成功率口径按 category 判，而非猜 errorCode）
    expect(logCreate.mock.calls.at(-1)[0].data.errorCategory).toBe('provider_http')
  })

  it('quality 与 cached 双向桥接：legacy cached 派生 quality', async () => {
    const result = await executeSkillHandler(
      { name: 'text-structure-analyzer' },
      {},
      async () => ({ success: true, output: 'ok', duration: 1, cached: true })
    )

    expect(result.quality).toBe('fallback')
    expect(result.cached).toBe(true)
  })

  it('quality 与 cached 双向桥接：canonical quality 派生 cached', async () => {
    const fallbackResult = await executeSkillHandler(
      { name: 'text-structure-analyzer' },
      {},
      async () => ({ success: true, output: 'ok', duration: 1, quality: 'fallback' as const })
    )
    const modelResult = await executeSkillHandler(
      { name: 'text-structure-analyzer' },
      {},
      async () => ({ success: true, output: 'ok', duration: 1, quality: 'model' as const })
    )

    expect(fallbackResult.cached).toBe(true)
    expect(fallbackResult.quality).toBe('fallback')
    expect(modelResult.cached).toBeUndefined()
    expect(modelResult.quality).toBe('model')
  })

  it('在 Skill 边界创建并共享一份 Provider 请求预算', async () => {
    let firstBudget: ReturnType<typeof getRequestContext>['retryBudget']

    await executeSkillHandler({ name: 'text-structure-analyzer' }, {}, async () => {
      firstBudget = getRequestContext().retryBudget
      expect(firstBudget).toBeDefined()
      expect(consumeUpstreamAttempt(firstBudget!, false)).toBe(true)

      const nestedBudget = getRequestContext().retryBudget
      expect(nestedBudget).toBe(firstBudget)
      expect(consumeUpstreamAttempt(nestedBudget!, false)).toBe(true)
      return { success: true, output: 'ok' }
    })

    expect(firstBudget!.used.upstreamAttempts).toBe(2)
  })

  it('构建 Context Envelope sidecar 且不改写业务 input', async () => {
    const input = { goal: 'test', metadata: { sessionId: 'legacy-session' } }

    await runWithContext({
      userId: 'trusted-user',
      traceId: 'trace-ctx',
      sourceEntry: 'user'
    }, () => executeSkillHandler(
      { name: 'text-structure-analyzer' },
      input,
      async (received) => {
        expect(received).toBe(input)
        expect(getRequestContext().contextEnvelope).toEqual(expect.objectContaining({
          schemaVersion: 'context-envelope/v1',
          principal: { userId: 'trusted-user' },
          session: expect.objectContaining({ sessionId: 'explicit-session' }),
          trace: expect.objectContaining({ traceId: 'trace-ctx' }),
          execution: expect.objectContaining({
            skillId: 'text-structure-analyzer',
            retry: expect.objectContaining({ budgetId: expect.stringMatching(/^rb_/) })
          })
        }))
        return { success: true, output: 'ok' }
      },
      {
        contextEnvelope: {
          schemaVersion: 'context-envelope/v1',
          principal: { userId: 'untrusted-override' },
          session: { sessionId: 'explicit-session' },
          locale: { language: 'zh-CN', timeZone: 'Asia/Shanghai' }
        }
      }
    ))
  })

  it('envelope 的 session.conversationId 透传为执行上下文会话标识（缓存亲和键依赖，2026-10-08）', async () => {
    await runWithContext({ userId: 'user-1', sourceEntry: 'user' }, () => executeSkillHandler(
      { name: 'text-structure-analyzer' },
      {},
      async () => {
        expect(getRequestContext()).toEqual(expect.objectContaining({
          sessionId: 'tsess-1',
          conversationId: 'tsess-1',
          taskId: 'task-1'
        }))
        return { success: true, output: 'ok' }
      },
      {
        contextEnvelope: {
          schemaVersion: 'context-envelope/v1',
          principal: { userId: 'user-1' },
          session: { sessionId: 'tsess-1', conversationId: 'tsess-1', taskId: 'task-1' }
        }
      }
    ))
  })

  it('envelope 缺省 conversationId 时执行上下文保持为空（向后兼容：缓存键退化为 agentId）', async () => {
    await runWithContext({ userId: 'user-1', sourceEntry: 'user', agentId: 'agent:teaching-turn' }, () => executeSkillHandler(
      { name: 'text-structure-analyzer' },
      {},
      async () => {
        const ctx = getRequestContext()
        expect(ctx.conversationId).toBeUndefined()
        expect(ctx.sessionId).toBe('tsess-legacy')
        return { success: true, output: 'ok' }
      },
      {
        contextEnvelope: {
          schemaVersion: 'context-envelope/v1',
          principal: { userId: 'user-1' },
          session: { sessionId: 'tsess-legacy' }
        }
      }
    ))
  })

  it('用户显式禁用 Skill 后在统一执行边界拒绝调用', async () => {
    userSkillFindUnique.mockResolvedValue({ enabled: false })
    const handler = jest.fn()

    await expect(runWithContext({ userId: 'user-1' }, () => executeSkillHandler(
      { name: 'text-structure-analyzer' },
      {},
      handler
    ))).rejects.toMatchObject({ code: 'SKILL_DISABLED' })

    expect(userSkillFindUnique).toHaveBeenCalledWith({
      where: {
        userId_skillName: {
          userId: 'user-1',
          skillName: 'text-structure-analyzer'
        }
      },
      select: { enabled: true }
    })
    expect(handler).not.toHaveBeenCalled()
  })

  it('MCP Skill 日志不持久化调用参数和远程结果正文', async () => {
    await runWithContext({ userId: 'user-1' }, () => executeSkillHandler(
      { name: 'mcp-tool' },
      { toolId: 'echo', params: { credential: 'secret', content: 'private input' } },
      async () => ({
        success: true,
        output: {
          toolId: 'echo',
          source: 'user',
          result: { credential: 'secret', content: 'private output' }
        }
      })
    ))
    await new Promise(resolve => setImmediate(resolve))

    const data = logCreate.mock.calls.at(-1)[0].data
    expect(JSON.parse(data.input)).toEqual({ toolId: 'echo', params: '[REDACTED]' })
    expect(JSON.parse(data.output)).toEqual({
      toolId: 'echo',
      source: 'user',
      resultType: 'object'
    })
    expect(data.input).not.toContain('private input')
    expect(data.output).not.toContain('private output')
  })

  it('调用方已取消时短路：不执行 handler、不写失败统计（P3）', async () => {
    const controller = new AbortController()
    controller.abort()
    const handler = jest.fn()

    await expect(runWithContext(
      { userId: 'user-1', abortSignal: controller.signal },
      () => executeSkillHandler({ name: 'text-structure-analyzer' }, {}, handler)
    )).rejects.toMatchObject({ code: 'CALLER_ABORTED' })

    expect(handler).not.toHaveBeenCalled()
    expect(skillUpdate).not.toHaveBeenCalled()
  })

  it('handler 中途被取消：不计入失败成功率，但仍写观测 span（P3）', async () => {
    const handler = jest.fn(async () => {
      throw Object.assign(new Error('Skill aborted by caller'), { code: 'CALLER_ABORTED' })
    })

    await expect(executeSkillHandler(
      { name: 'text-structure-analyzer' },
      {},
      handler
    )).rejects.toMatchObject({ code: 'CALLER_ABORTED' })

    // 取消不计入失败统计，避免拉低技能成功率
    expect(skillUpdate).not.toHaveBeenCalled()

    // 但仍写一条观测 span，便于排查
    await new Promise(resolve => setImmediate(resolve))
    const data = logCreate.mock.calls.at(-1)[0].data
    expect(data.success).toBe(false)
    expect(data.errorCode).toBe('CALLER_ABORTED')
  })
})
