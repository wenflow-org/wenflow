import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { RouterLinkStub } from '@vue/test-utils'

const runPreflightMock = vi.fn()

vi.mock('@/api/adminApi', () => ({
  adminApiConfigApi: {
    runModelRegistryPreflight: () => runPreflightMock(),
  },
}))

import ModelChainHealthCard from '../health/ModelChainHealthCard.vue'

describe('ModelChainHealthCard（健康中心 · 模型与路由全链路自检）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('初始态显示引导与开始自检按钮', () => {
    const w = mount(ModelChainHealthCard, {
      global: { stubs: { RouterLink: RouterLinkStub } },
    })
    expect(w.text()).toContain('模型与路由全链路自检')
    expect(w.text()).toContain('开始自检')
    expect(w.text()).toContain('点击「开始自检」')
    w.unmount()
  })

  it('按上游目标分组：正常组默认折叠，异常组默认展开并展示错误码与消息', async () => {
    runPreflightMock.mockResolvedValueOnce({
      success: true,
      data: {
        checkedAt: '2026-12-31T08:00:00.000Z',
        summary: {
          totalSkills: 3,
          okSkills: 1,
          failedSkills: 2,
          uniqueTargets: 2,
          totalDurationMs: 1200,
        },
        targets: [
          {
            targetKey: 'ok1',
            endpoint: 'https://api.example.com/v1/chat/completions',
            model: 'agnes-3.0-flash',
            providerId: 'platform',
            ok: true,
            statusCode: 200,
            errorCode: null,
            errorMessage: null,
            latencyMs: 650,
            skillCount: 1,
          },
          {
            targetKey: 'bad1',
            endpoint: 'https://api.example.com/v1/chat/completions',
            model: 'broken-model',
            providerId: 'platform',
            ok: false,
            statusCode: 503,
            errorCode: 'MODEL_NOT_FOUND',
            errorMessage: 'no available channel for broken-model',
            latencyMs: 320,
            skillCount: 1,
          },
        ],
        skills: [
          {
            skillId: 'sim-skill',
            agentId: null,
            model: 'agnes-3.0-flash',
            endpoint: 'https://api.example.com/v1/chat/completions',
            providerId: 'platform',
            modelExplicit: true,
            ok: true,
            status: 'ok',
            errorCode: null,
            errorMessage: null,
            latencyMs: 650,
          },
          {
            skillId: 'teaching-turn',
            agentId: 'teaching-agent',
            model: 'broken-model',
            endpoint: 'https://api.example.com/v1/chat/completions',
            providerId: 'platform',
            modelExplicit: false,
            ok: false,
            status: 'probe_failed',
            errorCode: 'MODEL_NOT_FOUND',
            errorMessage: 'no available channel for broken-model',
            latencyMs: 320,
          },
          {
            skillId: 'missing-cfg',
            agentId: null,
            model: null,
            endpoint: null,
            providerId: null,
            modelExplicit: false,
            ok: false,
            status: 'config_error',
            errorCode: 'ROUTE_CONFIG_ERROR',
            errorMessage: '缺少必要路由配置：apiKey',
            latencyMs: null,
          },
        ],
      },
    })

    const w = mount(ModelChainHealthCard, {
      global: { stubs: { RouterLink: RouterLinkStub } },
    })

    await w.find('button').trigger('click')
    await flushPromises()

    expect(runPreflightMock).toHaveBeenCalledTimes(1)
    expect(w.text()).toContain('异常 2 / 3 个 Skill')

    const groups = w.findAll('details.mch-group')
    expect(groups).toHaveLength(3)
    // 异常组排在最前且默认展开
    expect(groups[0].attributes('open')).toBeDefined()
    expect(groups[0].text()).toContain('broken-model')
    expect(groups[0].text()).toContain('MODEL_NOT_FOUND')
    expect(groups[0].text()).toContain('no available channel for broken-model')
    expect(groups[0].text()).toContain('teaching-turn')
    // 正常组默认折叠
    expect(groups[1].attributes('open')).toBeUndefined()
    expect(groups[1].text()).toContain('agnes-3.0-flash')
    expect(groups[1].text()).toContain('650ms')
    // 路由配置缺失组默认展开
    expect(groups[2].attributes('open')).toBeDefined()
    expect(groups[2].text()).toContain('missing-cfg')
    expect(groups[2].text()).toContain('缺少必要路由配置：apiKey')
    w.unmount()
  })
})
