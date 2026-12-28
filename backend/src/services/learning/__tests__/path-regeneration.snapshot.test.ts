/**
 * 重生成锁快照（资料跟路径生成走，2026-11-21）：
 * extractPathMaterialIds 从路径模板的资料 pack 快照提取 materialId 集合，
 * buildStoredGoalPathRequest / buildGoalPathRequestFromConversation 把它作为显式挂载
 * 列表回传 path.coordinator——重试/重生成/重建不再重新扫库。
 */
import {
  buildStoredGoalPathRequest,
  buildGoalPathRequestFromConversation,
  extractPathMaterialIds,
  type RegenerablePath,
} from '../path-regeneration.service'

jest.mock('../../../coordinators/path.coordinator', () => ({ __esModule: true, default: {} }))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))
jest.mock('../learning-routes.repo', () => ({
  findGoalConversationForPathSummary: jest.fn(),
}))
jest.mock('../learning.service', () => ({ __esModule: true, default: {} }))
jest.mock('../goal-triage-evidence', () => ({
  assertExistingPathGoalTriageAllowed: jest.fn(async () => undefined),
}))

const UUID_A = '11111111-2222-3333-4444-555555555001'
const UUID_B = '11111111-2222-3333-4444-555555555002'

function packEntry(materialId: string) {
  return { pack: { materialId, name: '资料' }, status: 'ok' }
}

describe('extractPathMaterialIds', () => {
  it('从 sceneFraming.normalizedInput.resources.materials 提取（按出现顺序去重）', () => {
    const parsed = {
      sceneFraming: { normalizedInput: { resources: { materials: [packEntry(UUID_A), packEntry(UUID_B), packEntry(UUID_A)] } } },
    }
    expect(extractPathMaterialIds(parsed)).toEqual([UUID_A, UUID_B])
  })

  it('回落 normalizedInput / normalizedInputSnapshot', () => {
    expect(extractPathMaterialIds({ normalizedInput: { resources: { materials: [packEntry(UUID_A)] } } })).toEqual([UUID_A])
    expect(extractPathMaterialIds({ normalizedInputSnapshot: { resources: { materials: [packEntry(UUID_B)] } } })).toEqual([UUID_B])
  })

  it('无 pack / 空 / 损坏模板 → undefined（不携带字段，保持存量语义）', () => {
    expect(extractPathMaterialIds(null)).toBeUndefined()
    expect(extractPathMaterialIds({})).toBeUndefined()
    expect(extractPathMaterialIds({ sceneFraming: { normalizedInput: { resources: { materials: [] } } } })).toBeUndefined()
    expect(extractPathMaterialIds({ normalizedInput: { resources: { materials: [{ pack: {} }] } } })).toBeUndefined()
  })
})

const BASE_PATH: RegenerablePath = {
  id: 'lp_1',
  userId: 'u1',
  description: '目标',
  activeGenerationRunId: null,
}

describe('buildStoredGoalPathRequest 锁快照', () => {
  it('goalFinalPayload.materialIds（显式挂载随 GoalPathRequest 持久化）优先', () => {
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({
        goalFinalPayload: { rawGoal: '目标', materialIds: [UUID_A] },
        sceneFraming: { normalizedInput: { resources: { materials: [packEntry(UUID_B)] } } },
      }),
    }
    const request = buildStoredGoalPathRequest(path)
    expect(request?.materialIds).toEqual([UUID_A])
  })

  it('goalFinalPayload 无 materialIds → 回落到 pack 快照（老路径重生成不再重扫库）', () => {
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({
        goalFinalPayload: { rawGoal: '目标' },
        sceneFraming: { normalizedInput: { resources: { materials: [packEntry(UUID_B)] } } },
      }),
    }
    expect(buildStoredGoalPathRequest(path)?.materialIds).toEqual([UUID_B])
  })

  it('显式空数组必须原样保留（[] = 显式不挂载，重生成零注入，不得回退扫库）', () => {
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({
        goalFinalPayload: { rawGoal: '目标', materialIds: [] },
      }),
    }
    expect(buildStoredGoalPathRequest(path)?.materialIds).toEqual([])
  })

  it('老模板零资料注入 → 不携带字段（存量自动语义）', () => {
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({ goalFinalPayload: { rawGoal: '目标' } }),
    }
    expect(buildStoredGoalPathRequest(path)?.materialIds).toBeUndefined()
  })

  it('clarification 随重生成回传（goalFinalPayload 优先，sceneFraming 兜底）', () => {
    const clarification = {
      core: { question: '诊断与讲解调节怎么串起来', evidence: ['想把诊断弄懂'] },
      stopping: { kind: 'do', scope: 'instance', evidence: 'platform', statement: '能说出卡点并给改法' },
    }
    const fromPayload: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({
        goalFinalPayload: { rawGoal: '目标', clarification },
        sceneFraming: { normalizedInput: { clarification: { core: { question: '旧值' } } } },
      }),
    }
    expect(buildStoredGoalPathRequest(fromPayload)?.clarification).toEqual(clarification)

    const fromFraming: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({
        goalFinalPayload: { rawGoal: '目标' },
        sceneFraming: { normalizedInput: { clarification } },
      }),
    }
    expect(buildStoredGoalPathRequest(fromFraming)?.clarification).toEqual(clarification)

    const none: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({ goalFinalPayload: { rawGoal: '目标' } }),
    }
    expect(buildStoredGoalPathRequest(none)?.clarification).toBeUndefined()
  })

  it('四项 Goal 交接输入（structuredData/learnerLoadProfile/triageHint/responseTriage）原样回传', () => {
    const structuredData = { learner: { identity: '职场人' }, learning_context: { scene: 'office' } }
    const learnerLoadProfile = { availableTime: '每天 30 分钟', loadTolerance: 'low' }
    const triageHint = { transferable: false, recurrence: 'once' as const, evidence: '一次性操作' }
    const responseTriage = { mode: 'answer_then_hook' as const, reasons: ['一次性'], confidence: 'high' as const }
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({
        goalFinalPayload: { rawGoal: '目标', structuredData, learnerLoadProfile, triageHint, responseTriage },
      }),
    }
    const request = buildStoredGoalPathRequest(path)
    expect(request?.structuredData).toEqual(structuredData)
    expect(request?.learnerLoadProfile).toEqual(learnerLoadProfile)
    expect(request?.triageHint).toEqual(triageHint)
    expect(request?.responseTriage).toEqual(responseTriage)
  })

  it('旧模板缺 triageHint 时从 normalizedInput 用 deriveTriageHint 兜底', () => {
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({
        goalFinalPayload: { rawGoal: '目标' },
        sceneFraming: { normalizedInput: { primary_block_type: 'capability', recurrence: 'recurring' } },
      }),
    }
    const request = buildStoredGoalPathRequest(path)
    expect(request?.triageHint).toEqual({ transferable: true, recurrence: 'recurring' })
  })
})

describe('buildStoredGoalPathRequest 专题绑定回传（post-merge）', () => {
  const topicScope = {
    id: 'pack-1',
    slug: 'quadratic-functions',
    title: '二次函数',
    audience: '初三学生',
    include: ['二次函数图像与性质'],
    exclude: ['竞赛题'],
  }

  it('专题路径：回传 topicPackId 与 topicScope，保留包内资料快照', () => {
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({
        goalFinalPayload: { rawGoal: '目标' },
        sceneFraming: {
          normalizedInput: {
            topicPackId: 'pack-1',
            topicScope,
            resources: { materials: [packEntry(UUID_A)] },
          },
        },
      }),
    }
    const request = buildStoredGoalPathRequest(path)
    expect(request?.topicPackId).toBe('pack-1')
    expect(request?.topicScope).toEqual(topicScope)
    expect(request?.materialIds).toEqual([UUID_A])
  })

  it('只有 topicScope.id（缺显式 topicPackId）时也能推导出归属', () => {
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({
        goalFinalPayload: { rawGoal: '目标' },
        sceneFraming: { normalizedInput: { topicScope } },
      }),
    }
    const request = buildStoredGoalPathRequest(path)
    expect(request?.topicPackId).toBe('pack-1')
    expect(request?.topicScope).toEqual(topicScope)
  })

  it('普通路径不带 topicPackId / topicScope（载荷与改动前逐键一致）', () => {
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({
        goalFinalPayload: { rawGoal: '目标' },
        sceneFraming: { normalizedInput: { resources: { materials: [packEntry(UUID_A)] } } },
      }),
    }
    const request = buildStoredGoalPathRequest(path)
    expect(request).not.toHaveProperty('topicPackId')
    expect(request).not.toHaveProperty('topicScope')
  })
})

describe('buildGoalPathRequestFromConversation 锁快照', () => {
  it('从路径模板 pack 快照提取资料集', async () => {
    const { findGoalConversationForPathSummary } = await import('../learning-routes.repo')
    ;(findGoalConversationForPathSummary as jest.Mock).mockResolvedValue({
      id: 'gc_1',
      userId: 'u1',
      description: '目标',
      collectedData: JSON.stringify({ messages: [], understanding: {} }),
    })
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({
        sourceConversationId: 'gc_1',
        sceneFraming: { normalizedInput: { resources: { materials: [packEntry(UUID_A), packEntry(UUID_B)] } } },
      }),
    }
    const request = await buildGoalPathRequestFromConversation(path)
    expect(request?.materialIds).toEqual([UUID_A, UUID_B])
  })

  it('clarification 从会话存档回传（重生成不退回无契约旧轨）', async () => {
    const { findGoalConversationForPathSummary } = await import('../learning-routes.repo')
    const clarification = {
      core: { question: '诊断与讲解调节怎么串起来', evidence: ['想把诊断弄懂'] },
      stopping: { kind: 'do', scope: 'instance', evidence: 'platform', statement: '能说出卡点并给改法' },
    }
    ;(findGoalConversationForPathSummary as jest.Mock).mockResolvedValue({
      id: 'gc_2',
      userId: 'u1',
      description: '目标',
      collectedData: JSON.stringify({ messages: [], understanding: {}, clarification }),
    })
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({ sourceConversationId: 'gc_2' }),
    }
    const request = await buildGoalPathRequestFromConversation(path)
    expect(request?.clarification).toEqual(clarification)
  })

  it('专题会话：回传 topicPackId 与 collectedData.topicScope（重生成不丢包内资料与 exclude 边界）', async () => {
    const { findGoalConversationForPathSummary } = await import('../learning-routes.repo')
    const topicScope = {
      id: 'pack-1',
      slug: 'quadratic-functions',
      title: '二次函数',
      audience: '初三学生',
      include: ['二次函数图像与性质'],
      exclude: ['竞赛题'],
    }
    ;(findGoalConversationForPathSummary as jest.Mock).mockResolvedValue({
      id: 'gc_topic',
      userId: 'u1',
      description: '目标',
      topicPackId: 'pack-1',
      collectedData: JSON.stringify({
        messages: [],
        understanding: {},
        topicScope,
      }),
    })
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({
        sourceConversationId: 'gc_topic',
        sceneFraming: { normalizedInput: { resources: { materials: [packEntry(UUID_A)] } } },
      }),
    }
    const request = await buildGoalPathRequestFromConversation(path)
    expect(request?.topicPackId).toBe('pack-1')
    expect(request?.topicScope).toEqual(topicScope)
    expect(request?.materialIds).toEqual([UUID_A])
  })

  it('会话快照只有 collectedData.topicScope（查询未 select 会话列）仍能还原专题归属', async () => {
    const { findGoalConversationForPathSummary } = await import('../learning-routes.repo')
    const topicScope = {
      id: 'pack-2',
      slug: 'pbl-teacher',
      title: 'PBL 教师培训',
      audience: null,
      include: [],
      exclude: ['竞赛题'],
    }
    ;(findGoalConversationForPathSummary as jest.Mock).mockResolvedValue({
      id: 'gc_topic_legacy',
      userId: 'u1',
      description: '目标',
      collectedData: JSON.stringify({ messages: [], understanding: {}, topicScope }),
    })
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({ sourceConversationId: 'gc_topic_legacy' }),
    }
    const request = await buildGoalPathRequestFromConversation(path)
    expect(request?.topicPackId).toBe('pack-2')
    expect(request?.topicScope).toEqual(topicScope)
  })

  it('普通会话不带 topicPackId / topicScope', async () => {
    const { findGoalConversationForPathSummary } = await import('../learning-routes.repo')
    ;(findGoalConversationForPathSummary as jest.Mock).mockResolvedValue({
      id: 'gc_plain',
      userId: 'u1',
      description: '目标',
      collectedData: JSON.stringify({ messages: [], understanding: {} }),
    })
    const path: RegenerablePath = {
      ...BASE_PATH,
      aiPromptTemplate: JSON.stringify({ sourceConversationId: 'gc_plain' }),
    }
    const request = await buildGoalPathRequestFromConversation(path)
    expect(request).not.toHaveProperty('topicPackId')
    expect(request).not.toHaveProperty('topicScope')
  })

  it('从会话存档回传四项 Goal 交接输入（含 triageHint / responseTriage 兜底）', async () => {
    const { findGoalConversationForPathSummary } = await import('../learning-routes.repo')
    const responseTriage = { mode: 'answer_only', reasons: ['理解型'], confidence: 'high' }
    ;(findGoalConversationForPathSummary as jest.Mock).mockResolvedValue({
      id: 'gc_four',
      userId: 'u1',
      description: '目标',
      collectedData: JSON.stringify({
        messages: [],
        understanding: { primary_block_type: 'capability', recurrence: 'recurring' },
        structuredData: { learner: { identity: '学生' } },
        learnerLoadProfile: { availableTime: '每天 1 小时' },
        responseTriage,
      }),
    })
    const request = await buildGoalPathRequestFromConversation({ ...BASE_PATH, aiPromptTemplate: JSON.stringify({ sourceConversationId: 'gc_four' }) })
    expect(request?.structuredData).toEqual({ learner: { identity: '学生' } })
    expect(request?.learnerLoadProfile).toEqual({ availableTime: '每天 1 小时', loadTolerance: null })
    expect(request?.triageHint).toEqual({ transferable: true, recurrence: 'recurring' })
    expect(request?.responseTriage).toEqual(responseTriage)
  })
})
