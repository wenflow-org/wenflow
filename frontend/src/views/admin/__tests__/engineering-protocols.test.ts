/**
 * 工程页签 · 上下游调用协议按当前 Skill 过滤（2026-12-02）
 *
 * 两条协议是跨服务的全局协议；旧实现无条件把 Goal→Path / Path→Learn 都挂在
 * 每个 Skill 的工程页签下，连 profile-learning-predict 这种只读路径投影的 Skill
 * 也会看到与自己无关的 Goal→Path。锁住：只展示 relatedSkillIds 命中当前 Skill 的协议。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import EngineeringTab from '../skill-design/engineering-tab.vue'

const { api } = vi.hoisted(() => ({
  api: {
    getProtocolView: vi.fn(),
    getSkillRulesOverview: vi.fn(),
    getCore: vi.fn()
  }
}))

vi.mock('@/api/adminApi', () => ({
  adminPromptOpsApi: {
    getProtocolView: api.getProtocolView,
    getSkillRulesOverview: api.getSkillRulesOverview
  },
  adminPromptWorkbenchApi: { getCore: api.getCore }
}))

const overview = {
  kind: 'mainline',
  agentId: 'skill:profile-learning-predict',
  drift: 'in-sync' as const,
  runtimeContract: { version: '1', contextMode: 'stateless' }
}

function mountTab(skillId = 'profile-learning-predict') {
  return mount(EngineeringTab, {
    props: { skillId, overview }
  })
}

describe('工程页签 · 上下游调用协议过滤', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getProtocolView.mockResolvedValue({
      data: {
        data: {
          protocols: [
            {
              id: 'goal-to-path',
              title: 'Goal → Path 协议',
              statusLabel: '直接方法调用',
              summary: 'goal 到 path',
              callSites: 'goal.service.ts:1',
              relatedSkillIds: ['goal-conversation', 'path-planning']
            },
            {
              id: 'path-to-learn',
              title: 'Path → Learn 协议',
              statusLabel: 'JSON blob 列存储',
              summary: 'path 到 learn',
              callSites: 'LearnerSnapshotService.ts:396',
              relatedSkillIds: ['teaching-turn', 'profile-learning-predict']
            }
          ]
        }
      }
    })
    api.getSkillRulesOverview.mockResolvedValue({ data: { data: { summary: {}, byPrefix: {} } } })
    api.getCore.mockResolvedValue({ data: { core: { inputs: [], rules: [] } } })
  })

  it('只渲染与当前 Skill 直接相关的协议', async () => {
    const w = mountTab()
    await flushPromises()

    const titles = w.findAll('.sdp-protocol strong').map((n) => n.text())
    expect(titles).toEqual(['Path → Learn 协议'])
    expect(w.text()).not.toContain('Goal → Path 协议')
    const protoCard = w.findAll('.mk-card').find((c) => c.text().includes('上下游调用协议'))!
    expect(protoCard.find('.mk-card__meta').text()).toBe('1 组与当前 Skill 相关')
    // 2026-12-20：运营主视图不再铺源码 file:line，调用位置收进默认折叠的开发者元数据
    expect(protoCard.text()).not.toContain('LearnerSnapshotService.ts:396')
    expect(protoCard.find('.sdp-protocol__sites').exists()).toBe(false)
    expect(w.find('.sdp-adv > summary').exists()).toBe(true)
    expect(w.find('.sdp-adv__site').text()).toContain('LearnerSnapshotService.ts:396')
    w.unmount()
  })

  it('无关 Skill 不再复读全局协议，给出可理解的空态', async () => {
    const w = mountTab('mcp-tool')
    await flushPromises()

    expect(w.findAll('.sdp-protocol')).toHaveLength(0)
    expect(w.text()).toContain('不在目标 → 路径 / 路径 → 学习两条跨服务协议的直接调用链路上')
    w.unmount()
  })
})
