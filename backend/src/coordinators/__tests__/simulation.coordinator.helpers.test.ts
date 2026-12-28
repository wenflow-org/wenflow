/**
 * SimulationOrchestrator 纯工具函数特征化测试（抽离后直接覆盖 simulation.helpers.ts）。
 *
 * 这些函数不依赖 this / prisma / LLM，是模拟协调器抽离线的行为契约。
 */
import {
  sanitizeVisibleDialogue,
  inferLearningPhase,
  getRunnableTasks,
  countTaskProgress,
  findTaskInPath,
  resolveStaleTaskRecovery,
  resolveTaskConceptName,
  findNextPendingMilestone,
  buildProgressAfterTaskCompletion,
  buildDefaultLearnerState,
  buildStoryBehaviorBias,
  mergeLearnerState,
  hasExplicitGoalRefusal,
  finalizeGoalLearnerState,
  shouldAutoConfirmGoalProposal,
  buildGoalConcernPool,
  flattenGoalConcernPool,
  resolveLearnTurnBudget,
  isGoalConverged,
  mapGoalStageToLearnerPhase,
  parseStageResultsPayload,
  parseStoryContextFromStageResults,
  resolveSimLearnerState,
  isRetryableLearnUpstreamError,
  boundTaskCompletionError,
  isAbortLikeLearnError,
  isTransientUpstreamLearnError,
  isTeachingSessionStaleError,
  isResumableTeachingSessionConflictError,
  isPathReviewAlreadyAcceptedForCurrentPath,
  parseProfileData,
  resolveLearnerLoadProfile,
  buildLessonOpeningHistory
} from '../../modules/virtual-lab/coordinators/simulation.helpers'
import type { VirtualLearnerProfile } from '../../modules/virtual-lab/coordinators/simulation.types'
import type { VirtualLearnerProfileRow } from '../../modules/virtual-lab/vlab-types'

type Milestone = { title?: string; subtasks: Array<{ id: string; title?: string; status?: string }> }

const baseProfile = (over: Partial<VirtualLearnerProfile> = {}): VirtualLearnerProfile => ({
  id: 'p1',
  userId: 'u1',
  learningGoal: 'learn',
  profile: {},
  knowledgeLevel: 'beginner',
  knownConcepts: [],
  struggleConcepts: [],
  personalityTraits: {},
  ...over
})

const milestones: Milestone[] = [
  {
    title: 'M1',
    subtasks: [
      { id: 't1', title: 'T1', status: 'completed' },
      { id: 't2', title: 'T2', status: 'pending' }
    ]
  },
  {
    title: 'M2',
    subtasks: [
      { id: 't3', title: 'T3', status: 'pending' },
      { id: 't4', title: 'T4', status: 'completed' }
    ]
  }
]

describe('inferLearningPhase thresholds', () => {
  it('defaults to trying', () => {
    expect(inferLearningPhase(undefined)).toBe('trying')
    expect(inferLearningPhase({})).toBe('trying')
  })

  it('readyForNextTask wins over every blocker', () => {
    expect(inferLearningPhase({ readyForNextTask: true })).toBe('ready_to_close')
    expect(inferLearningPhase({ readyForNextTask: true, remainingBlockers: ['x'], cognitiveLoad: 0.9 })).toBe('ready_to_close')
  })

  it('blocked on blocker count / cognitiveLoad >= 0.72 / misconceptionRisk >= 0.7', () => {
    expect(inferLearningPhase({ remainingBlockers: ['x'] })).toBe('blocked')
    expect(inferLearningPhase({ cognitiveLoad: 0.72 })).toBe('blocked')
    expect(inferLearningPhase({ cognitiveLoad: 0.719 })).toBe('trying')
    expect(inferLearningPhase({ misconceptionRisk: 0.7 })).toBe('blocked')
    expect(inferLearningPhase({ misconceptionRisk: 0.699 })).toBe('trying')
    expect(inferLearningPhase({ remainingBlockers: ['x'], taskUnderstanding: 0.95 })).toBe('blocked')
  })

  it('verifying at taskUnderstanding >= 0.7', () => {
    expect(inferLearningPhase({ taskUnderstanding: 0.7 })).toBe('verifying')
    expect(inferLearningPhase({ taskUnderstanding: 0.699 })).toBe('trying')
  })
})

describe('sanitizeVisibleDialogue', () => {
  it('strips tags, normalizes newlines/spaces and trims', () => {
    expect(sanitizeVisibleDialogue('')).toBe('')
    expect(sanitizeVisibleDialogue('a <b>c</b> d')).toBe('a c d')
    expect(sanitizeVisibleDialogue('hello\r\nworld')).toBe('hello\nworld')
    expect(sanitizeVisibleDialogue('a\n\n\n\nb')).toBe('a\n\nb')
    expect(sanitizeVisibleDialogue('a    b')).toBe('a b')
    expect(sanitizeVisibleDialogue('  hi  ')).toBe('hi')
  })
})

describe('getRunnableTasks / countTaskProgress', () => {
  it('getRunnableTasks keeps every non-completed task (missing status is runnable)', () => {
    const tasks = [
      { id: 'a', status: 'completed' },
      { id: 'b', status: 'pending' },
      { id: 'c' }
    ]
    expect(getRunnableTasks(tasks).map((t: { id: string }) => t.id)).toEqual(['b', 'c'])
    expect(getRunnableTasks()).toEqual([])
  })

  it('counts flattened tasks and treats completedTaskId as completed', () => {
    expect(countTaskProgress(milestones)).toEqual({ totalTasks: 4, completedTasks: 2 })
    expect(countTaskProgress(milestones, 't2')).toEqual({ totalTasks: 4, completedTasks: 3 })
    expect(countTaskProgress(milestones, 't1')).toEqual({ totalTasks: 4, completedTasks: 2 })
    expect(countTaskProgress(milestones, null)).toEqual({ totalTasks: 4, completedTasks: 2 })
  })
})

describe('findTaskInPath', () => {
  it('returns milestone/task coordinates or null', () => {
    const found = findTaskInPath(milestones, 't3')
    expect(found).toEqual({
      milestone: milestones[1],
      milestoneIdx: 1,
      task: milestones[1].subtasks[0],
      taskIdx: 0
    })
    expect(findTaskInPath(milestones, 'nope')).toBeNull()
    expect(findTaskInPath(milestones, null)).toBeNull()
    expect(findTaskInPath(milestones, undefined)).toBeNull()
  })
})

describe('resolveStaleTaskRecovery', () => {
  it('保留仍存在于当前路径的任务指针', () => {
    expect(resolveStaleTaskRecovery(milestones, 't2')).toEqual({ stale: false, taskId: 't2' })
  })

  it('重排后旧任务已不存在 → 报告 stale，并给出新路径第一个未完成任务', () => {
    expect(resolveStaleTaskRecovery(milestones, 'st_removed_by_replan')).toEqual({ stale: true, taskId: 't2' })
  })

  it('没有指针或路径已无未完成任务时安全返回', () => {
    expect(resolveStaleTaskRecovery(milestones, null)).toEqual({ stale: false, taskId: null })
    const allDone = milestones.map((m) => ({
      ...m,
      subtasks: m.subtasks.map((t) => ({ ...t, status: 'completed' })),
    }))
    expect(resolveStaleTaskRecovery(allDone, 'st_removed_by_replan')).toEqual({ stale: true, taskId: null })
  })

  it('第一个待办里程碑仍在等待后台设计时返回无任务，不跳过它去启动后续任务（A3-02）', () => {
    const pendingDesign = [
      { title: 'M1', stageNumber: 1, subtasks: [{ id: 't1', status: 'completed' }] },
      { title: 'M2', stageNumber: 2, subtasks: [] },
      { title: 'M3', stageNumber: 3, subtasks: [{ id: 't3', status: 'pending' }] },
    ]
    expect(resolveStaleTaskRecovery(pendingDesign as never, 'st_removed_by_replan')).toEqual({ stale: true, taskId: null })
  })
})

describe('resolveTaskConceptName（任务概念列统一口径）', () => {
  it('优先 linkedConceptName，其次 coreConcept，最后兼容旧 linkedConcept', () => {
    expect(resolveTaskConceptName({ linkedConceptName: ' 真实概念 ', coreConcept: '核心概念', linkedConcept: '旧字段' })).toBe('真实概念')
    expect(resolveTaskConceptName({ linkedConceptName: null, coreConcept: '核心概念', linkedConcept: '旧字段' })).toBe('核心概念')
    expect(resolveTaskConceptName({ linkedConcept: '旧字段' })).toBe('旧字段')
    expect(resolveTaskConceptName({ linkedConceptName: '   ', coreConcept: null })).toBeNull()
  })
})

describe('buildProgressAfterTaskCompletion', () => {
  it('advances to the next runnable task', () => {
    expect(buildProgressAfterTaskCompletion(milestones, 't1')).toEqual({
      isPathCompleted: false,
      currentTask: milestones[0].subtasks[1],
      progress: {
        currentMilestone: 0,
        currentMilestoneTitle: 'M1',
        currentTaskIdx: 0,
        currentTaskId: 't2',
        currentTaskTitle: 'T2',
        totalMilestones: 2
      }
    })
  })

  it('crosses into the next milestone', () => {
    expect(buildProgressAfterTaskCompletion(milestones, 't2')).toEqual({
      isPathCompleted: false,
      currentTask: milestones[1].subtasks[0],
      progress: {
        currentMilestone: 1,
        currentMilestoneTitle: 'M2',
        currentTaskIdx: 0,
        currentTaskId: 't3',
        currentTaskTitle: 'T3',
        totalMilestones: 2
      }
    })
  })

  it('falls back to the first remaining runnable task when completing a later milestone', () => {
    const result = buildProgressAfterTaskCompletion(milestones, 't4')
    expect(result.isPathCompleted).toBe(false)
    expect(result.currentTask!.id).toBe('t2')
  })

  it('reports path completion when nothing runnable remains', () => {
    const done: Milestone[] = [{ title: 'M', subtasks: [{ id: 'a', title: 'A', status: 'completed' }] }]
    expect(buildProgressAfterTaskCompletion(done, 'a')).toEqual({
      isPathCompleted: true,
      currentTask: null,
      progress: {
        currentMilestone: 1,
        currentMilestoneTitle: null,
        currentTaskIdx: 0,
        currentTaskId: null,
        currentTaskTitle: null,
        totalMilestones: 1
      }
    })
  })
})

describe('findNextPendingMilestone（渐进式阶段设计的完成判定）', () => {
  const stage = (stageNumber: number, status: string, subtasks: Array<{ id: string; status: string }>) =>
    ({ id: `m${stageNumber}`, stageNumber, status, title: `S${stageNumber}`, subtasks })

  it('任务已全部完成、且无空阶段时返回 null（可判路径完成）', () => {
    expect(findNextPendingMilestone([
      stage(1, 'completed', [{ id: 'a', status: 'completed' }])
    ] as never)).toBeNull()
  })

  it('下一阶段只有骨架（0 任务）→ reason=design，不得据此判完成', () => {
    const pending = findNextPendingMilestone([
      stage(1, 'completed', [{ id: 'a', status: 'completed' }]),
      stage(2, 'active', [])
    ] as never)
    expect(pending?.reason).toBe('design')
    expect(pending?.milestone.stageNumber).toBe(2)
  })

  it('阶段状态尚未回写（仍是 active）但任务全完成 + 后续空阶段 → 仍识别为 design', () => {
    const pending = findNextPendingMilestone([
      stage(1, 'active', [{ id: 'a', status: 'completed' }]),
      stage(2, 'locked', [])
    ] as never)
    expect(pending?.reason).toBe('design')
    expect(pending?.milestone.stageNumber).toBe(2)
  })

  it('下一阶段已有待上任务 → reason=tasks', () => {
    const pending = findNextPendingMilestone([
      stage(1, 'completed', [{ id: 'a', status: 'completed' }]),
      stage(2, 'active', [{ id: 'b', status: 'todo' }])
    ] as never)
    expect(pending?.reason).toBe('tasks')
    expect(pending?.milestone.stageNumber).toBe(2)
  })

  it('按 stageNumber 排序，乱序输入不影响判定', () => {
    const pending = findNextPendingMilestone([
      stage(2, 'active', [{ id: 'b', status: 'todo' }]),
      stage(1, 'completed', [{ id: 'a', status: 'completed' }])
    ] as never)
    expect(pending?.reason).toBe('tasks')
    expect(pending?.milestone.stageNumber).toBe(2)
  })
})

describe('buildDefaultLearnerState', () => {
  it('derives goal-stage defaults from an empty beginner profile', () => {
    const state = buildDefaultLearnerState(baseProfile(), 'goal')
    expect(state).toEqual({
      motivationLevel: 0.58,
      attentionLevel: 0.58,
      persistenceLevel: 0.58,
      confusionLevel: 0.48,
      frustrationLevel: 0.18,
      goalReadiness: 0.28,
      wantsClarification: false,
      readyToAdvance: false,
      selfPerceivedMastery: 0.24,
      actualMastery: 0.2,
      memoryStrength: 0.5,
      remainingUnknowns: ['真实问题还没有完全说清', '还不确定哪种方式真正适合自己'],
      stableErrorStyle: undefined
    })
  })

  it('shifts defaults per stage and knowledge level', () => {
    const pathState = buildDefaultLearnerState(baseProfile(), 'path')
    expect(pathState.confusionLevel).toBe(0.32)
    expect(pathState.goalReadiness).toBe(0.6)
    expect(pathState.readyToAdvance).toBeUndefined()

    const advanced = buildDefaultLearnerState(baseProfile({ knowledgeLevel: 'advanced' }), 'teaching')
    expect(advanced.selfPerceivedMastery).toBe(0.72)
    expect(advanced.actualMastery).toBe(0.75)
    expect(advanced.goalReadiness).toBeUndefined()
    expect(advanced.remainingUnknowns).toBeUndefined()
  })

  it('applies personality traits and emotional background', () => {
    const state = buildDefaultLearnerState(baseProfile({
      profile: { emotionalBaseline: '容易焦虑' },
      personalityTraits: { patience: 'low', enthusiasm: 'high', questionStyle: 'clarifying' }
    }), 'goal')
    expect(state.motivationLevel).toBe(0.76)
    expect(state.persistenceLevel).toBe(0.35)
    expect(state.attentionLevel).toBe(0.35)
    expect(state.frustrationLevel).toBe(0.26)
    expect(state.wantsClarification).toBe(true)
  })
})

describe('buildStoryBehaviorBias', () => {
  it('returns nothing without a story context', () => {
    expect(buildStoryBehaviorBias(undefined)).toEqual({})
  })

  it('maps pressure/behavior signals', () => {
    expect(buildStoryBehaviorBias({ pressurePoints: ['有点焦虑'], behaviorHooks: [] }))
      .toEqual({ frustrationLevel: 0.34, confusionLevel: 0.54 })
    expect(buildStoryBehaviorBias({ behaviorHooks: ['我会追问细节'] }))
      .toEqual({ wantsClarification: true })
    expect(buildStoryBehaviorBias({ behaviorHooks: ['先保留意见'] }))
      .toEqual({ readyToAdvance: false })
    expect(buildStoryBehaviorBias({ behaviorHooks: ['装懂'] }))
      .toEqual({ selfPerceivedMastery: 0.58, actualMastery: 0.38 })
  })

  it('merges every matched signal', () => {
    expect(buildStoryBehaviorBias({
      pressurePoints: ['紧张', '追问', '质疑', '先猜'],
      behaviorHooks: []
    })).toEqual({
      frustrationLevel: 0.34,
      confusionLevel: 0.54,
      wantsClarification: true,
      readyToAdvance: false,
      selfPerceivedMastery: 0.58,
      actualMastery: 0.38
    })
  })
})

describe('mergeLearnerState goal clamps', () => {
  it('keeps readyToAdvance once goalReadiness >= 0.78 and no clarification need', () => {
    const state = mergeLearnerState(
      baseProfile(),
      { goalReadiness: 0.9, wantsClarification: false, readyToAdvance: true },
      'goal'
    )
    expect(state.goalReadiness).toBe(0.9)
    expect(state.readyToAdvance).toBe(true)
  })

  it('forces readyToAdvance=false when goalReadiness < 0.55', () => {
    const state = mergeLearnerState(
      baseProfile(),
      { goalReadiness: 0.4, readyToAdvance: true },
      'goal'
    )
    expect(state.readyToAdvance).toBe(false)
  })

  it('does not force readyToAdvance=true when clarification is still wanted', () => {
    const state = mergeLearnerState(
      baseProfile(),
      { goalReadiness: 0.9, wantsClarification: true, readyToAdvance: true },
      'goal'
    )
    expect(state.readyToAdvance).toBe(true)
  })

  it('restores a non-finite goalReadiness to the stage default', () => {
    const state = mergeLearnerState(baseProfile(), { goalReadiness: NaN }, 'goal')
    expect(state.goalReadiness).toBe(0.28)
  })
})

/**
 * P1-12 / GD-1 回归：27 轮矛盾组合（LLM readyToProceed=false 但 goalReadiness≥0.78
 * 且 wantsClarification=false）不得产出确认。DB 实证样例 pcl_1a58b16c（learner 明说
 * 「时间不好说…每周三四个小时」而 goalReadiness=0.8/readyToProceed=false）。
 */
describe('P1-12 GD-1：显式不同意不得被钳制/收敛翻转为同意', () => {
  const contradictionState = {
    goalReadiness: 0.8,
    readyToProceed: false,
    wantsClarification: false,
    readyToAdvance: true, // 模型自评矛盾：同一行把 readyToAdvance 报成 true
    willingToTry: true,
    proposalFit: 0.75,
    taskRelevance: 0.8,
    executionConcern: 0.6,
  }

  it('mergeLearnerState：readyToProceed=false 时数值钳制不得升 readyToAdvance 为 true', () => {
    // 隔离钳制：readyToAdvance 未给（undefined），旧实现在 goalReadiness≥0.78 且
    // wantsClarification=false 时会把它升为 true，与明示 readyToProceed=false 矛盾。
    const refused = mergeLearnerState(
      baseProfile(),
      { goalReadiness: 0.8, wantsClarification: false, readyToProceed: false, readyToAdvance: undefined },
      'goal'
    )
    expect(refused.goalReadiness).toBeGreaterThanOrEqual(0.78)
    expect(refused.readyToAdvance).not.toBe(true)

    // 对照：无显式拒绝时，数值达标仍可合流 readyToAdvance=true（不破坏原行为）
    const agreed = mergeLearnerState(
      baseProfile(),
      { goalReadiness: 0.8, wantsClarification: false, readyToProceed: true, readyToAdvance: undefined },
      'goal'
    )
    expect(agreed.readyToAdvance).toBe(true)
  })

  it('finalizeGoalLearnerState：finalStage=ready 且有显式拒绝时保留自评、不清空 remainingUnknowns', () => {
    const state = finalizeGoalLearnerState(
      baseProfile(),
      { ...contradictionState, readyToAdvance: false, remainingUnknowns: ['每周三四个小时零碎时间够不够'] },
      undefined,
      'ready'
    )
    expect(state.readyToAdvance).toBe(false)
    expect(state.remainingUnknowns).toEqual(['每周三四个小时零碎时间够不够'])
    // 不得把 goalReadiness 抬到 0.86 的「已同意」档
    expect(state.goalReadiness).toBeLessThan(0.86)
  })

  it('finalizeGoalLearnerState：无显式拒绝时仍按 final 阶段收敛（不破坏正常流程）', () => {
    const state = finalizeGoalLearnerState(
      baseProfile(),
      { goalReadiness: 0.9, readyToAdvance: true, wantsClarification: false, remainingUnknowns: ['x'] },
      undefined,
      'ready'
    )
    expect(state.readyToAdvance).toBe(true)
    expect(state.remainingUnknowns).toEqual([])
    expect(state.goalReadiness).toBeGreaterThanOrEqual(0.86)
  })

  it('shouldAutoConfirmGoalProposal：矛盾组合一律不代发确认', () => {
    expect(shouldAutoConfirmGoalProposal(contradictionState)).toBe(false)
    // 缺省（非显式 true）不代发
    expect(shouldAutoConfirmGoalProposal({ readyToAdvance: undefined })).toBe(false)
    expect(shouldAutoConfirmGoalProposal(null)).toBe(false)
    // 显式拒绝旁证
    expect(shouldAutoConfirmGoalProposal({ readyToAdvance: true, readyToProceed: false })).toBe(false)
    expect(shouldAutoConfirmGoalProposal({ readyToAdvance: true, wantsClarification: true })).toBe(false)
    // 唯一放行：显式同意且无拒绝信号
    expect(shouldAutoConfirmGoalProposal({ readyToAdvance: true, readyToProceed: true, wantsClarification: false })).toBe(true)
  })

  it('hasExplicitGoalRefusal：只认显式位，缺省不算拒绝', () => {
    expect(hasExplicitGoalRefusal({ readyToProceed: false })).toBe(true)
    expect(hasExplicitGoalRefusal({ willingToTry: false })).toBe(true)
    expect(hasExplicitGoalRefusal({ wantsClarification: true })).toBe(true)
    expect(hasExplicitGoalRefusal({ goalReadiness: 0.9 })).toBe(false)
    expect(hasExplicitGoalRefusal(undefined)).toBe(false)
  })
})

describe('mergeLearnerState teaching clamps', () => {
  it('derives readyForNextTask from taskUnderstanding and misconceptionRisk', () => {
    const ready = mergeLearnerState(
      baseProfile(),
      { taskUnderstanding: 0.8, misconceptionRisk: 0.3 },
      'teaching'
    )
    expect(ready.readyForNextTask).toBe(true)

    const risky = mergeLearnerState(
      baseProfile(),
      { taskUnderstanding: 0.8, misconceptionRisk: 0.5 },
      'teaching'
    )
    expect(risky.readyForNextTask).toBe(false)

    const unknownRisk = mergeLearnerState(baseProfile(), { taskUnderstanding: 0.8 }, 'teaching')
    expect(unknownRisk.readyForNextTask).toBe(false)
  })

  it('derives helpSeekingReadiness from wantsClarification', () => {
    const seeks = mergeLearnerState(baseProfile(), { wantsClarification: true }, 'teaching')
    expect(seeks.helpSeekingReadiness).toBe(0.7)
    const quiet = mergeLearnerState(baseProfile(), {}, 'teaching')
    expect(quiet.helpSeekingReadiness).toBe(0.35)
  })

  it('falls back taskUnderstanding to understandingLevel', () => {
    const state = mergeLearnerState(baseProfile(), { understandingLevel: 0.65 }, 'teaching')
    expect(state.taskUnderstanding).toBe(0.65)
  })
})

describe('buildGoalConcernPool / flattenGoalConcernPool', () => {
  it('always seeds one primary concern and adds baseline concerns by profile', () => {
    const pool = buildGoalConcernPool(baseProfile(), undefined)
    expect(pool.primary).toEqual(['我真正想解决的问题可能和表面目标不完全一样'])
    expect(pool.secondary).toEqual(['我担心自己基础不够，容易跟不上'])
    expect(pool.hidden).toEqual([])
    expect(flattenGoalConcernPool(pool)).toHaveLength(2)
  })

  it('routes every profile signal into primary/secondary/hidden', () => {
    const profile = baseProfile({
      profile: {
        priorAttempts: '试过',
        availableTime: 'minimal',
        motivationType: 'career',
        emotionalBaseline: '焦虑',
        emotionalTriggers: ['a', 'b', 'c'],
        helpSeekingPattern: '习惯',
        adversarialPattern: '质疑',
        // 2026-09-21 字段分工：等级枚举给机器、行为散文给模拟器表现层（这里两者都测）
        cognitiveLoadTolerance: '低',
        overloadReaction: '信息一多就容易乱，需要把任务拆小',
        metacognitiveProfile: '弱',
        memoryRepairPattern: '遗忘'
      },
      struggleConcepts: ['A', 'B', 'C'],
      personalityTraits: { questionStyle: 'none', patience: 'low' }
    })
    const pool = buildGoalConcernPool(profile, undefined)
    expect(pool.primary).toHaveLength(3)
    expect(pool.secondary).toHaveLength(5)
    expect(pool.hidden).toHaveLength(7)
    expect(pool.primary).toContain('我对某些关键点长期卡住，比如：A、B')
    expect(pool.secondary).toContain('我的时间可能不稳定，担心学不完或者坚持不下去')
    // 行为描述来自 overloadReaction（散文），不是 cognitiveLoadTolerance（枚举）
    expect(pool.secondary).toContain('我的信息承载方式有边界：信息一多就容易乱，需要把任务拆小')
    expect(pool.hidden).toContain('这件事会牵动我的情绪底色：焦虑')
    expect(pool.hidden).toContain('有些情境会明显放大我的压力，比如：a、b')
    expect(pool.hidden).toContain('即使我忘了或没真懂，也可能先按自己的习惯处理：遗忘')
    expect(flattenGoalConcernPool(pool)).toHaveLength(15)
  })

  it('认知负荷等级枚举不进入行为描述（只吃 overloadReaction 散文）', () => {
    const profile = baseProfile({
      profile: { cognitiveLoadTolerance: 'low' },
      struggleConcepts: [],
      personalityTraits: { questionStyle: 'none', patience: 'low' }
    })
    const pool = buildGoalConcernPool(profile, undefined)
    expect(pool.secondary.some((line) => line.includes('我的信息承载方式有边界'))).toBe(false)
    // 老数据兼容：散文写在 cognitiveLoadTolerance 里时仍然当行为描述用
    const legacy = buildGoalConcernPool(
      baseProfile({ profile: { cognitiveLoadTolerance: '信息一多就乱，需要把任务拆小' }, struggleConcepts: [], personalityTraits: { questionStyle: 'none', patience: 'low' } }),
      undefined
    )
    expect(legacy.secondary.some((line) => line.includes('我的信息承载方式有边界'))).toBe(true)
  })
})

describe('resolveLearnTurnBudget', () => {
  it('falls back to the default budget', () => {
    expect(resolveLearnTurnBudget({})).toBe(40)
  })

  it('takes the max of default / authorized / session cap', () => {
    expect(resolveLearnTurnBudget({}, 70)).toBe(70)
    expect(resolveLearnTurnBudget({ simulationConfig: { turnCapPerLesson: 60 } })).toBe(60)
    expect(resolveLearnTurnBudget({ autopilot: { maxTurns: 55 } })).toBe(55)
    expect(resolveLearnTurnBudget({ simulationConfig: { turnCapPerLesson: 50 } }, 30)).toBe(50)
  })

  it('ignores non-positive / non-finite sources', () => {
    expect(resolveLearnTurnBudget({}, 0)).toBe(40)
    expect(resolveLearnTurnBudget({ simulationConfig: { turnCapPerLesson: -5 } }, -1)).toBe(40)
    expect(resolveLearnTurnBudget({}, NaN)).toBe(40)
  })

  it('caps each authorized/session source at 100', () => {
    expect(resolveLearnTurnBudget({}, 150)).toBe(100)
    expect(resolveLearnTurnBudget({ simulationConfig: { turnCapPerLesson: 150 } })).toBe(100)
    expect(resolveLearnTurnBudget(
      { simulationConfig: { turnCapPerLesson: 120 }, autopilot: { maxTurns: 90 } },
      95
    )).toBe(95)
  })
})

describe('misc pure helpers', () => {
  it('isGoalConverged', () => {
    expect(isGoalConverged('ready')).toBe(true)
    expect(isGoalConverged('completed')).toBe(true)
    expect(isGoalConverged('active')).toBe(false)
    expect(isGoalConverged(null)).toBe(false)
    expect(isGoalConverged(undefined)).toBe(false)
  })

  it('mapGoalStageToLearnerPhase', () => {
    expect(mapGoalStageToLearnerPhase('proposing')).toBe('proposal_evaluation')
    expect(mapGoalStageToLearnerPhase('ready')).toBe('proposal_evaluation')
    expect(mapGoalStageToLearnerPhase('completed')).toBe('proposal_evaluation')
    expect(mapGoalStageToLearnerPhase('READY')).toBe('proposal_evaluation')
    expect(mapGoalStageToLearnerPhase('clarifying')).toBe('understanding')
    expect(mapGoalStageToLearnerPhase(null)).toBe('understanding')
  })

  it('parseStageResultsPayload', () => {
    expect(parseStageResultsPayload('{"goal":{"stage":"ready"}}')).toEqual({ goal: { stage: 'ready' } })
    expect(parseStageResultsPayload('not-json')).toEqual({})
    expect(parseStageResultsPayload(null)).toEqual({})
    expect(parseStageResultsPayload('')).toEqual({})
  })

  it('parseStoryContextFromStageResults', () => {
    expect(parseStoryContextFromStageResults({ story: { title: 'S' } })).toEqual({ title: 'S' })
    expect(parseStoryContextFromStageResults({})).toBeNull()
  })

  it('resolveSimLearnerState prefers envelope nextState, then learnerState, then fallback', () => {
    const fromEnvelope = { taskUnderstanding: 0.9 }
    expect(resolveSimLearnerState({ runtimeEnvelope: { contextUpdate: { nextState: fromEnvelope } } }, {}))
      .toBe(fromEnvelope)
    const direct = { taskUnderstanding: 0.5 }
    expect(resolveSimLearnerState({ learnerState: direct }, {})).toBe(direct)
    const fallback = { taskUnderstanding: 0.1 }
    expect(resolveSimLearnerState({}, fallback)).toBe(fallback)
    expect(resolveSimLearnerState({})).toEqual({})
  })

  it('isRetryableLearnUpstreamError', () => {
    expect(isRetryableLearnUpstreamError(new Error('connection timeout'))).toBe(true)
    expect(isRetryableLearnUpstreamError('rate limit exceeded')).toBe(true)
    expect(isRetryableLearnUpstreamError('HTTP 503')).toBe(true)
    expect(isRetryableLearnUpstreamError('structured_output_invalid: bad payload')).toBe(true)
    expect(isRetryableLearnUpstreamError('response does not contain valid json')).toBe(false)
    expect(isRetryableLearnUpstreamError('retry_budget_exhausted')).toBe(false)
    expect(isRetryableLearnUpstreamError('random domain failure')).toBe(false)
  })

  it('isAbortLikeLearnError：中止类（客户端断开/进程重启取消）非终局，可续跑', () => {
    // 中止类（跑数观察 #3 的三种实况）
    expect(isAbortLikeLearnError(new Error('API request canceled'))).toBe(true)
    expect(isAbortLikeLearnError(new Error('request_aborted：请求已取消，停止 Learn 上游调用'))).toBe(true)
    const econnreset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    expect(isAbortLikeLearnError(econnreset)).toBe(true)
    // 真正的中止 ≠ 上游重试耗尽：可重试（isRetryable）但语义是"中止"
    expect(isRetryableLearnUpstreamError(new Error('API request canceled'))).toBe(true)
    // 非中止：应走终局 failed
    expect(isAbortLikeLearnError(new Error('Learn 上游调用重试耗尽：timeout'))).toBe(false)
    expect(isAbortLikeLearnError(new Error('structured_output_invalid'))).toBe(false)
    expect(isAbortLikeLearnError(null)).toBe(false)
  })

  it('isTransientUpstreamLearnError：上游突发（会话级）非终局；硬失败仍终局（I-1）', () => {
    // 网关预算耗尽会继承最后一次真实失败的 category
    expect(isTransientUpstreamLearnError(Object.assign(new Error('Provider request retry budget exhausted'), { code: 'RETRY_BUDGET_EXHAUSTED', category: 'provider_timeout' }))).toBe(true)
    expect(isTransientUpstreamLearnError(Object.assign(new Error('Provider request retry budget exhausted'), { code: 'RETRY_BUDGET_EXHAUSTED', category: 'provider_http', statusCode: 502 }))).toBe(true)
    // category=internal（平台自身问题）不当成上游突发
    expect(isTransientUpstreamLearnError(Object.assign(new Error('Provider request retry budget exhausted'), { code: 'RETRY_BUDGET_EXHAUSTED', category: 'internal' }))).toBe(false)
    // 包装丢了 category：靠 statusCode / 文案兜底
    expect(isTransientUpstreamLearnError(Object.assign(new Error('boom'), { statusCode: 503 }))).toBe(true)
    expect(isTransientUpstreamLearnError(new Error('Provider request retry budget exhausted'))).toBe(true)
    expect(isTransientUpstreamLearnError(new Error('connection timeout'))).toBe(true)
    // 池轮换 404（2026-10-13 夜跑实况）：语义=账号池暂无可用账号，文案裸奔也必须判成上游突发
    expect(isTransientUpstreamLearnError(new Error('API request failed with status 404: {"error":{"message":"Model \\"deepseek-v4.1-flash\\" is not supported by any configured account in this group","type":"model_not_found"}}'))).toBe(true)
    expect(isTransientUpstreamLearnError(Object.assign(new Error('not supported by any configured account'), { category: 'provider_http', statusCode: 404 }))).toBe(true)
    // 硬失败：业务/契约类不该被当成"再跑一次就好"
    expect(isTransientUpstreamLearnError(new Error('业务校验失败：缺少必填字段'))).toBe(false)
    expect(isTransientUpstreamLearnError(new Error('当前 Learn 没有绑定教学会话'))).toBe(false)
  })

  it('#153：中断窗口类课堂冲突（STALE / BUSY）非终局——一次重启不再让整节课不可续', () => {
    const stale = Object.assign(new Error('课堂已在其他页面更新，请刷新后继续'), {
      code: 'TEACHING_SESSION_STALE',
      category: 'conflict',
      status: 409
    })
    const busy = Object.assign(new Error('课堂正在处理另一项操作，请稍后重试'), {
      code: 'TEACHING_SESSION_BUSY',
      category: 'conflict',
      status: 409
    })
    // category='conflict' 本身不在上游突发白名单，必须由 #153 的短路识别为非终局
    expect(isTeachingSessionStaleError(stale)).toBe(true)
    expect(isResumableTeachingSessionConflictError(stale)).toBe(true)
    expect(isTransientUpstreamLearnError(stale)).toBe(true)
    // BUSY：崩溃进程遗留的操作租约未到期（≤2 分钟自愈），同属中断窗口
    expect(isResumableTeachingSessionConflictError(busy)).toBe(true)
    expect(isTransientUpstreamLearnError(busy)).toBe(true)
    // 但 BUSY 不能靠"现读 revision 重试"恢复（revision 未变、租约仍被占），故不算 STALE
    expect(isTeachingSessionStaleError(busy)).toBe(false)
    // 非中断窗口的冲突（课堂状态本身变了）仍按原语义终局
    const stateChanged = Object.assign(new Error('x'), { code: 'TEACHING_SESSION_STATE_CHANGED', category: 'conflict' })
    expect(isResumableTeachingSessionConflictError(stateChanged)).toBe(false)
    expect(isTransientUpstreamLearnError(stateChanged)).toBe(false)
    expect(isTeachingSessionStaleError(null)).toBe(false)
    expect(isResumableTeachingSessionConflictError(null)).toBe(false)
  })

  it('isPathReviewAlreadyAcceptedForCurrentPath：已接受的当前 Path 才短路（换版需重评）', () => {
    const accepted = { path_review: { status: 'accepted', reviewedPathId: 'lp_1' } }
    expect(isPathReviewAlreadyAcceptedForCurrentPath(accepted, 'lp_1')).toBe(true)
    // Path 换版（评审针对旧版）→ 不短路
    expect(isPathReviewAlreadyAcceptedForCurrentPath(accepted, 'lp_2')).toBe(false)
    // 未接受 / 缺字段
    expect(isPathReviewAlreadyAcceptedForCurrentPath({ path_review: { status: 'pending', reviewedPathId: 'lp_1' } }, 'lp_1')).toBe(false)
    expect(isPathReviewAlreadyAcceptedForCurrentPath({ path_review: { status: 'accepted' } }, 'lp_1')).toBe(false)
    expect(isPathReviewAlreadyAcceptedForCurrentPath({}, 'lp_1')).toBe(false)
    expect(isPathReviewAlreadyAcceptedForCurrentPath(accepted, null)).toBe(false)
    expect(isPathReviewAlreadyAcceptedForCurrentPath(null, 'lp_1')).toBe(false)
  })

  it('boundTaskCompletionError truncates over 1000 chars', () => {
    expect(boundTaskCompletionError(new Error('boom'))).toBe('boom')
    expect(boundTaskCompletionError('plain')).toBe('plain')
    expect(boundTaskCompletionError(null)).toBe('任务完成失败')
    const long = 'x'.repeat(1001)
    const bounded = boundTaskCompletionError(new Error(long))
    expect(bounded).toHaveLength(1000)
    expect(bounded.endsWith('...')).toBe(true)
  })

  it('parseProfileData parses JSON columns with defaults', () => {
    const row = {
      id: 'p1',
      userId: 'u1',
      profile: '{"age":30}',
      learningGoal: 'learn',
      knowledgeLevel: 'intermediate',
      knownConcepts: '["a"]',
      struggleConcepts: '["b"]',
      personalityTraits: '{"patience":"high"}',
      simulationPrompt: 'sp',
      simulationModel: 'm',
      simulationTemperature: 0.5
    } as unknown as VirtualLearnerProfileRow
    expect(parseProfileData(row)).toEqual({
      id: 'p1',
      userId: 'u1',
      profile: { age: 30 },
      learningGoal: 'learn',
      knowledgeLevel: 'intermediate',
      knownConcepts: ['a'],
      struggleConcepts: ['b'],
      personalityTraits: { patience: 'high' },
      simulationPrompt: 'sp',
      simulationModel: 'm',
      simulationTemperature: 0.5
    })

    const defaults = parseProfileData({
      id: 'p2',
      userId: 'u2',
      profile: 'bad-json',
      learningGoal: 'learn'
    } as unknown as VirtualLearnerProfileRow)
    expect(defaults).toMatchObject({
      profile: {},
      knownConcepts: [],
      struggleConcepts: [],
      personalityTraits: {},
      knowledgeLevel: 'beginner'
    })

    // A1（2026-11-21）：列空时回退 profile JSON 内的 traits（老数据/创建链路常见形状）
    const nested = parseProfileData({
      id: 'p3',
      userId: 'u3',
      profile: '{"personalityTraits":{"verbosity":"terse","questionStyle":"none"}}',
      learningGoal: 'learn'
    } as unknown as VirtualLearnerProfileRow)
    expect(nested.personalityTraits).toEqual({ verbosity: 'terse', questionStyle: 'none' })
  })
})

describe('resolveLearnerLoadProfile（I-13：负荷画像字段层级容错）', () => {
  it('字段在 profile 顶层（内置 preset 形状）→ 直接取到', () => {
    expect(resolveLearnerLoadProfile({ availableTime: 'minimal', cognitiveLoadTolerance: 'low' }))
      .toEqual({ availableTime: 'minimal', loadTolerance: 'low' })
  })

  it('字段在 personaSeed 内（创建 VL 常见形状）→ 提升到顶层，不再静默失效', () => {
    expect(resolveLearnerLoadProfile({
      personaSeed: { availableTime: 'minimal', cognitiveLoadTolerance: '低——一次只能接收一小步' }
    })).toEqual({ availableTime: 'minimal', loadTolerance: '低——一次只能接收一小步' })
  })

  it('两处都有 → 顶层优先', () => {
    expect(resolveLearnerLoadProfile({
      availableTime: 'abundant', cognitiveLoadTolerance: 'high',
      personaSeed: { availableTime: 'minimal', cognitiveLoadTolerance: 'low' }
    })).toEqual({ availableTime: 'abundant', loadTolerance: 'high' })
  })

  it('两处都没有 / 入参非法 → 返回空画像（保持原行为）', () => {
    expect(resolveLearnerLoadProfile({})).toEqual({ availableTime: null, loadTolerance: null })
    expect(resolveLearnerLoadProfile(null)).toEqual({ availableTime: null, loadTolerance: null })
    expect(resolveLearnerLoadProfile({ personaSeed: 'not-an-object' } as unknown as Record<string, unknown>))
      .toEqual({ availableTime: null, loadTolerance: null })
  })
})

describe('buildLessonOpeningHistory（P0-1 切课开场白进入可见历史）', () => {
  it('有开场白 → 只含一条 teacher 消息（不带上一课历史）', () => {
    expect(buildLessonOpeningHistory('这节课我们学一页宽缩放。')).toEqual([
      { role: 'assistant', content: '这节课我们学一页宽缩放。' },
    ]);
  })

  it('无开场白/空白 → 空数组', () => {
    expect(buildLessonOpeningHistory('')).toEqual([]);
    expect(buildLessonOpeningHistory('   ')).toEqual([]);
    expect(buildLessonOpeningHistory(null)).toEqual([]);
  });
});
