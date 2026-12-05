// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { FlowChip, StageFlow } from '../dataFlow'
import {
  buildFieldBlastRadius,
  buildGlobalFieldIndex,
  searchGlobalFields,
} from '../orchestratorSearch'

function makeChip(overrides: Partial<FlowChip> & { fieldId: string }): FlowChip {
  return {
    id: `skill:demo\0${overrides.fieldId}`,
    agentId: 'skill:demo',
    short: overrides.fieldId,
    family: overrides.fieldId.split('.')[0],
    hue: '#2f6ae0',
    description: '',
    valueType: 'string',
    role: 'soft-info',
    render: 'visible',
    internal: false,
    accumulate: false,
    locked: false,
    lockLevel: '',
    handoffTargets: [],
    pathInRawOutput: '',
    persistKey: '',
    notes: '',
    toTags: [],
    ...overrides,
  }
}

function makeStageFlow(stageId: string, stageName: string, partial: Partial<StageFlow> = {}): StageFlow {
  return {
    stageId,
    stageName,
    agentId: `${stageId}-agent`,
    fieldCount: 0,
    entry: [],
    entryFrom: null,
    exit: [],
    exitTo: null,
    steps: [],
    edges: [],
    families: [],
    ...partial,
  }
}

describe('orchestratorSearch', () => {
  const understandingChip = makeChip({
    fieldId: 'understanding.realProblem',
    description: '学习者真实问题',
    toTags: [{ label: 'path', target: 'path', kind: 'stage' }],
  })
  const unusedChip = makeChip({
    fieldId: 'legacy.unusedFlag',
    description: '只写不读字段',
    toTags: [],
  })

  const flows: Record<string, StageFlow> = {
    goal: makeStageFlow('goal', '澄清', {
      exitTo: { stageId: 'path', stageName: '规划' },
      exit: [understandingChip],
      steps: [
        {
          index: 1,
          agentId: 'skill:goal-conversation',
          kind: 'skill',
          name: 'goal-conversation',
          unresolved: false,
          inputs: [],
          outputs: [understandingChip, unusedChip],
        },
      ],
    }),
    path: makeStageFlow('path', '规划', {
      entryFrom: { stageId: 'goal', stageName: '澄清' },
      entry: [understandingChip],
      steps: [
        {
          index: 1,
          agentId: 'skill:path-planning',
          kind: 'skill',
          name: 'path-planning',
          unresolved: false,
          inputs: [understandingChip],
          outputs: [],
        },
      ],
    }),
  }

  it('构建跨阶段索引并正确识别 write-only 与 connected 状态', () => {
    const index = buildGlobalFieldIndex(flows, new Set(['field:goal/legacy.unusedFlag']))
    const uGoal = index.find((e) => e.fieldId === 'understanding.realProblem' && e.stageId === 'goal')
    const legacy = index.find((e) => e.fieldId === 'legacy.unusedFlag')

    expect(uGoal?.orphanKind).toBe('connected')
    expect(uGoal?.handoffStages).toEqual(['path'])
    expect(legacy?.orphanKind).toBe('write-only')
    expect(legacy?.isDrift).toBe(true)
  })

  it('按字段前缀与匹配度排序搜索结果', () => {
    const index = buildGlobalFieldIndex(flows)
    const hits = searchGlobalFields(index, 'understanding')
    expect(hits.length).toBeGreaterThanOrEqual(1)
    expect(hits[0].fieldId).toBe('understanding.realProblem')
  })

  it('生成端到端影响面（写入方 → 跨阶段移交 → 消费方）', () => {
    const index = buildGlobalFieldIndex(flows)
    const blast = buildFieldBlastRadius(index, 'understanding.realProblem')

    expect(blast).not.toBeNull()
    expect(blast?.orphanKind).toBe('connected')
    expect(blast?.writers).toContainEqual({ stageId: 'goal', stepName: 'goal-conversation' })
    expect(blast?.handoffs).toContainEqual({ fromStage: 'goal', toStage: 'path' })
    expect(blast?.readers).toContainEqual({ stageId: 'path', stepName: 'path-planning' })
  })
})
