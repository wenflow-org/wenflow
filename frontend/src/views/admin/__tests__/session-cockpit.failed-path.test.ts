/**
 * 回归（task-5 · 生成失败路径）：真实会话（session-real）里，路径生成失败必须：
 *  - 阶段条 Path 格不得是绿勾 done，并挂「生成失败」标记；
 *  - Path 页签正文给出失败原因/时间与页内「重试生成」（真实会话 readonly 也保留恢复动作）。
 * 背景：pathGenerationFailed 此前只读 virtual 专用的 pathStatus；真实会话 loadPathStatus 直接置 null，
 * 因而真实失败路径仍被 stageDone 判完成。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import SessionCockpit from '../SessionCockpit.vue';
import { subPage } from '../store';

const { stableVirtualApi, stableContentApi, apiObject } = vi.hoisted(() => ({
  apiObject: () => new Proxy({} as Record<string, unknown>, {
    get: (_t, prop) => {
      if (typeof prop !== 'string' || prop === 'then') return undefined
      return vi.fn(async () => ({ data: {} }))
    }
  }),
  stableVirtualApi: {
    getVirtualSession: vi.fn(),
    getVirtualSessionLogs: vi.fn(),
    getVirtualSessionPathStatus: vi.fn(),
    getVirtualSessionTeachingDetail: vi.fn(),
    getRealSessionConsole: vi.fn(),
    getRealSessionMaterial: vi.fn(),
    updateSessionSimulationConfig: vi.fn(),
    deleteVirtualSession: vi.fn(),
    virtualSessionStep: vi.fn(),
    virtualSessionAuto: vi.fn(),
    virtualSessionRunFull: vi.fn(),
    virtualSessionAdvancePath: vi.fn(),
    reviewVirtualSessionPath: vi.fn(),
    acceptVirtualSessionPath: vi.fn(),
    replanVirtualSessionPath: vi.fn(),
    startVirtualLearning: vi.fn(),
    virtualSessionLearningStep: vi.fn(),
    virtualSessionAutoLearning: vi.fn(),
    virtualSessionWrapup: vi.fn(),
    stopVirtualLearning: vi.fn(),
    restartVirtualSessionPath: vi.fn(),
    restartVirtualLearning: vi.fn(),
    executeBlackboxVirtualAction: vi.fn(),
    rerunBlackboxVirtualSession: vi.fn()
  },
  stableContentApi: { getPathDetail: vi.fn(), retryGeneration: vi.fn(), archivePath: vi.fn(), restorePath: vi.fn() }
}))

vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: stableVirtualApi,
  adminLearningContentApi: stableContentApi,
  adminAuthApi: apiObject(),
  adminTeachingSessionsApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminSessionsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminApi: apiObject(),
  clearAdminSession: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => true)
}))

const getRealSessionConsole = stableVirtualApi.getRealSessionConsole as ReturnType<typeof vi.fn>
const getPathDetailMock = stableContentApi.getPathDetail as ReturnType<typeof vi.fn>

async function settle() {
  await flushPromises()
  await nextTick()
  await flushPromises()
  await nextTick()
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function realGoalFailedPathPayload(): any {
  const goal = { conversationId: 'gc_failed_1', description: '想学 Python', stage: 'completed', status: 'completed', ready: true, confidence: 0.85, messageCount: 2 }
  const path = { id: 'lp_failed', title: 'Python 入门学习路径', description: '从基础到自动化', difficulty: 'beginner', estimatedHours: 12, totalMilestones: 0, completedMilestones: 0, totalTasks: 0, completedTasks: 0, status: 'failed', milestones: [] }
  return {
    data: {
      kind: 'goal',
      sessionId: 'gc_failed_1',
      learner: { id: 'user_failed_1', name: '失败路径学习者', email: 'failed@wenflow.local' },
      goal,
      path,
      materials: [],
      teaching: null,
      evaluation: { total: 0, types: [], avgConfidence: null },
      timeline: [],
      runtime: {
        status: 'completed',
        currentStage: 'path',
        stageStatus: {
          goal,
          path: { learningPathId: 'lp_failed', generated: true, totalMilestones: 0, completedMilestones: 0 },
          learning: { teachingSessionId: null, currentTaskId: null, wrapup: null, status: null, manualStop: false }
        },
        bindings: { goalConversationId: 'gc_failed_1', learningPathId: 'lp_failed', teachingSessionId: null, currentTaskId: null }
      },
      conversations: {
        goal: { messages: [{ role: 'user', content: '我想学 Python', time: '2026-08-11T10:00:00.000Z' }] },
        learning: { messages: [] }
      },
      stageResults: { goal, path, teaching: { teachingSessionId: null, currentTaskId: null, wrapup: null }, blackbox: null }
    }
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  subPage.value = null
  await nextTick()
})

describe('真实会话 · 生成失败路径', () => {
  it('Path 格不得打绿勾，要显示「生成失败」；正文给原因与页内重试', async () => {
    getRealSessionConsole.mockResolvedValue(realGoalFailedPathPayload())
    getPathDetailMock.mockResolvedValue({
      data: { data: {
        id: 'lp_failed', title: 'Python 入门学习路径', status: 'failed',
        milestones: [],
        generationRuns: [{ id: 'pgr_failed_1', phase: 'core', status: 'failed', errorCode: 'PATH_GENERATION_CORE_FAILED', errorMessage: 'PATH_GENERATION_FAILED: PATH_PLANNING_SCOPE_UNBOUND', finishedAt: '2026-12-20T10:19:01.893Z' }]
      } }
    })
    subPage.value = { view: 'session-real', id: 'gc_failed_1' }
    const wrapper = mount(SessionCockpit, { attachTo: document.body })
    await settle()

    const pathTab = wrapper.find('#cp-tab-path')
    expect(pathTab.classes()).not.toContain('cp-steptab--done')
    expect(pathTab.find('.cp-steptab__flag').text()).toBe('生成失败')

    await pathTab.trigger('click')
    await settle()
    expect(getPathDetailMock).toHaveBeenCalledWith('lp_failed')
    const pane = wrapper.find('#cp-tabpanel-path')
    const text = pane.text()
    expect(text).toContain('路径生成失败')
    expect(text).toContain('PATH_GENERATION_FAILED: PATH_PLANNING_SCOPE_UNBOUND')
    expect(text).toContain('PATH_GENERATION_CORE_FAILED')
    expect(text).toContain('重试生成')
    expect(pane.find('.mk-empty__action').exists()).toBe(true)
    wrapper.unmount()
  })

  it('stageDesign 失败（path.status 仍 active、有阶段骨架）：同样标生成失败并给原因/页内重试（readonly 不隐藏）', async () => {
    const payload = realGoalFailedPathPayload()
    payload.data.path = {
      ...payload.data.path, status: 'active',
      totalMilestones: 1, completedMilestones: 0,
      milestones: [{ id: 'm1', stageNumber: 1, title: '函数基础', status: 'active', subtasks: [] }],
      generationStatus: { core: 'succeeded', stageDesign: 'failed', lastError: '阶段任务设计超时', updatedAt: '2026-12-20T11:00:00.000Z' }
    }
    payload.data.stageResults.path = payload.data.path
    payload.data.runtime.stageStatus.path = { learningPathId: 'lp_failed', generated: true, totalMilestones: 1, completedMilestones: 0 }
    getRealSessionConsole.mockResolvedValue(payload)
    getPathDetailMock.mockResolvedValue({
      data: { data: {
        id: 'lp_failed', title: 'Python 入门学习路径', status: 'active',
        generationStatus: { core: 'succeeded', stageDesign: 'failed', lastError: '阶段任务设计超时', updatedAt: '2026-12-20T11:00:00.000Z' },
        generationRuns: [{ id: 'pgr_stage_failed', phase: 'stageDesign', status: 'failed', retryAllowed: true, errorCode: 'PATH_ENRICHMENT_FAILED', errorMessage: '阶段任务设计超时', finishedAt: '2026-12-20T11:00:00.000Z' }],
        milestones: [{ id: 'm1', stageNumber: 1, title: '函数基础', status: 'active', subtasks: [] }]
      } }
    })
    subPage.value = { view: 'session-real', id: 'gc_failed_1' }
    const wrapper = mount(SessionCockpit, { attachTo: document.body })
    await settle()

    const pathTab = wrapper.find('#cp-tab-path')
    expect(pathTab.classes()).not.toContain('cp-steptab--done')
    expect(pathTab.find('.cp-steptab__flag').text()).toBe('生成失败')

    await pathTab.trigger('click')
    await settle()
    const pane = wrapper.find('#cp-tabpanel-path')
    // 有阶段骨架时也必须出现失败原因条与页内重试（readonly 真正会话同样可见）
    const alert = pane.find('.mk-alert--row.pjp-failed')
    expect(alert.exists()).toBe(true)
    expect(alert.text()).toContain('路径生成失败')
    expect(alert.text()).toContain('阶段任务设计超时')
    expect(alert.find('button').text()).toBe('重试生成')
    expect(alert.find('button').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })
})