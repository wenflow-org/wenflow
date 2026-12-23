export {}

const executeSkillHandler = jest.fn()
const getPluginStates = jest.fn()

jest.mock('../../skills/executor', () => ({ executeSkillHandler }))
jest.mock('../../services/plugins/plugin-states.service', () => ({ getPluginStates: () => getPluginStates() }))
jest.mock('../../config/system-database', () => ({ __esModule: true, default: {} }))
jest.mock('../../utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn() } }))

import { EduClawGateway } from '../index'
import type { SkillDefinition } from '../../skills/protocol'

type GatewayRegistryAccess = {
  skillRegistry: {
    get: jest.Mock
    recordExecution: jest.Mock
  }
}

describe('EduClawGateway Skill 执行', () => {
  beforeEach(() => {
    executeSkillHandler.mockReset()
    getPluginStates.mockReset()
    getPluginStates.mockResolvedValue({ web: true })
  })

  it('委托统一 Skill Executor，并只更新内存运行时视图', async () => {
    const gateway = new EduClawGateway({} as unknown as ConstructorParameters<typeof EduClawGateway>[0])
    const definition: SkillDefinition = {
      name: 'test-skill',
      version: '1.0.0',
      category: 'analysis',
      description: 'test',
      capabilities: [],
      inputSchema: { type: 'object', properties: {} },
      outputSchema: { type: 'object', properties: {} },
      stats: { callCount: 0, successRate: 1, avgLatency: 0 }
    }
    const handler = jest.fn()
    const registry = (gateway as unknown as GatewayRegistryAccess).skillRegistry
    registry.get = jest.fn(() => ({ definition, handler }))
    registry.recordExecution = jest.fn()
    executeSkillHandler.mockResolvedValue({ success: true, output: { ok: true }, duration: 12 })

    const result = await gateway.executeSkill('test-skill', { input: true })

    expect(executeSkillHandler).toHaveBeenCalledWith(definition, { input: true }, handler)
    expect(registry.recordExecution).toHaveBeenCalledWith('test-skill', true, 12)
    expect(result).toEqual({ success: true, output: { ok: true }, duration: 12 })
  })

  it('统一执行失败时同步更新内存失败统计', async () => {
    const gateway = new EduClawGateway({} as unknown as ConstructorParameters<typeof EduClawGateway>[0])
    const definition: SkillDefinition = {
      name: 'test-skill',
      version: '1.0.0',
      category: 'analysis',
      description: 'test',
      capabilities: [],
      inputSchema: { type: 'object', properties: {} },
      outputSchema: { type: 'object', properties: {} },
      stats: { callCount: 0, successRate: 1, avgLatency: 0 }
    }
    const handler = jest.fn()
    const registry = (gateway as unknown as GatewayRegistryAccess).skillRegistry
    registry.get = jest.fn(() => ({ definition, handler }))
    registry.recordExecution = jest.fn()
    executeSkillHandler.mockRejectedValue(Object.assign(new Error('failed'), { skillDurationMs: 9 }))

    await expect(gateway.executeSkill('test-skill', {})).rejects.toThrow('failed')

    expect(registry.recordExecution).toHaveBeenCalledWith('test-skill', false, 9)
  })

  // 2026-12-08：管理端 test/trial 与 user-mcp 直调 Gateway.executeSkill，
  // 此前不查插件启停 → 停用「联网」后仍可手跑 web-search。门禁收敛后必须同判。
  it('插件停用 → 成员 Skill 不进入 handler，抛 PLUGIN_DISABLED', async () => {
    getPluginStates.mockResolvedValue({ web: false })
    const gateway = new EduClawGateway({} as unknown as ConstructorParameters<typeof EduClawGateway>[0])
    const registry = (gateway as unknown as GatewayRegistryAccess).skillRegistry
    registry.get = jest.fn(() => ({ definition: { name: 'web-search' }, handler: jest.fn() }))
    registry.recordExecution = jest.fn()

    const err = await gateway.executeSkill('web-search', {}).catch(e => e)

    expect(err.message).toBe('插件「联网」已停用，Skill「web-search」未执行')
    expect(err.code).toBe('PLUGIN_DISABLED')
    expect(executeSkillHandler).not.toHaveBeenCalled()
  })

  it('非插件成员不查启停状态（避免每次执行都读配置）', async () => {
    const gateway = new EduClawGateway({} as unknown as ConstructorParameters<typeof EduClawGateway>[0])
    const registry = (gateway as unknown as GatewayRegistryAccess).skillRegistry
    registry.get = jest.fn(() => ({ definition: { name: 'test-skill' }, handler: jest.fn() }))
    registry.recordExecution = jest.fn()
    executeSkillHandler.mockResolvedValue({ success: true, output: {}, duration: 1 })

    await gateway.executeSkill('test-skill', {})

    expect(getPluginStates).not.toHaveBeenCalled()
  })
})
