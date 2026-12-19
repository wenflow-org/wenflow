/**
 * #41（2026-10-20）：stateLevel 的 recover 判定必须经过 classifyLoad.imbalanced 门。
 *
 * 旧实现是裸 `metrics.lsb < 0 ? 'recover'`：PMC 冷启动（ktl 未成熟）时 lf 天然略高于 ktl，
 * 新学习者第一节课就会被判 recover，下游 LearningDecisionFeedService 固定产出
 * 「近 7 天疲劳度持续高于健康度」的伪疲劳断言。
 */
import { learnerStateSummaryService } from '../LearnerStateSummaryService'

function snapshotOf(metrics: { ktl: number; lf: number; lsb: number }) {
  return {
    dynamicState: {
      metrics,
      fatigueRisk: 'low' as const,
      recentTrend: 'stable' as const,
      recommendedPacing: 'moderate' as const
    },
    knowledgeMemory: {
      globalSignals: { fragileConcepts: [], strugglingConcepts: [] },
      currentPath: null
    }
  } as unknown as Parameters<typeof learnerStateSummaryService.build>[0]['learnerSnapshot']
}

describe('LearnerStateSummaryService（#41 冷启动门）', () => {
  it('冷启动 lsb<0 但基座未成熟：不判 recover', () => {
    // 实测 RVTEST-1016-1：ktl=0.1 / lf=0.326 / lsb=-0.226
    const out = learnerStateSummaryService.build({
      learnerSnapshot: snapshotOf({ ktl: 0.1, lf: 0.326, lsb: -0.226 })
    })
    expect(out.global.stateLevel).toBe('caution')
    expect(out.global.primaryAction).toBe('create-goal')
  })

  it('基座成熟且 form<0：仍判 recover', () => {
    const out = learnerStateSummaryService.build({
      learnerSnapshot: snapshotOf({ ktl: 5, lf: 7, lsb: -2 })
    })
    expect(out.global.stateLevel).toBe('recover')
    expect(out.global.primaryAction).toBe('learning-state')
  })

  it('健康/强势分带保持既有口径', () => {
    expect(learnerStateSummaryService.build({ learnerSnapshot: snapshotOf({ ktl: 5, lf: 4, lsb: 1 }) }).global.stateLevel).toBe('caution')
    expect(learnerStateSummaryService.build({ learnerSnapshot: snapshotOf({ ktl: 6, lf: 4, lsb: 2 }) }).global.stateLevel).toBe('balanced')
    expect(learnerStateSummaryService.build({ learnerSnapshot: snapshotOf({ ktl: 6, lf: 1, lsb: 5 }) }).global.stateLevel).toBe('strong')
  })

  it('绝对疲劳安全阀：ktl=lf=10.7（ACWR=1.0）→ recover + 高疲劳 + 慢节奏，不再说“负荷不高”', () => {
    const out = learnerStateSummaryService.build({
      learnerSnapshot: snapshotOf({ ktl: 10.7, lf: 10.7, lsb: 0 })
    })
    expect(out.global.fatigueLevel).toBe('high')
    expect(out.global.pacingLevel).toBe('slow')
    expect(out.global.stateLevel).toBe('recover')
    expect(out.global.primaryAction).toBe('learning-state')
  })

  /* #205（复核第二轮）：'continue-learning' 不得对「已下线/已完成」路径广告。
     画像回退把 archived/completed 路径当 primaryPath 传进来时，primaryAction 必须回落 create-goal。 */
  it('传入非 active（archived）路径：不再给 continue-learning', () => {
    const out = learnerStateSummaryService.build({
      learnerSnapshot: snapshotOf({ ktl: 6, lf: 4, lsb: 2 }),
      path: { id: 'p-arch', status: 'archived' },
    })
    expect(out.global.primaryAction).toBe('create-goal')
    expect(out.path).toBeNull()
  })

  it('传入 completed 路径：同样不再给 continue-learning', () => {
    const out = learnerStateSummaryService.build({
      learnerSnapshot: snapshotOf({ ktl: 6, lf: 4, lsb: 2 }),
      path: { id: 'p-done', status: 'completed' },
    })
    expect(out.global.primaryAction).toBe('create-goal')
  })

  it('completed 路径的完成态 review 即使快照 currentPath 合成到该路径（8/8），也不广告 continue-learning', () => {
    const snapshot = snapshotOf({ ktl: 6, lf: 4, lsb: 2 });
    (snapshot as unknown as { knowledgeMemory: { currentPath: unknown } }).knowledgeMemory.currentPath = {
      learningPathId: 'p-done',
      pathTitle: '已完成路径',
      progress: { totalTasks: 8, completedTasks: 8 },
      currentPosition: { milestoneTitle: '阶段 3', taskTitle: '最后任务' },
      prerequisiteGaps: [],
    };
    const out = learnerStateSummaryService.build({
      learnerSnapshot: snapshot,
      path: { id: 'p-done', status: 'completed' },
    });
    expect(out.global.primaryAction).toBe('create-goal');
    expect(out.path?.progressPercent).toBe(100);
    expect(out.path?.pathId).toBe('p-done');
  })

  it('传入 active 路径：仍给 continue-learning（行为不变）', () => {
    const out = learnerStateSummaryService.build({
      learnerSnapshot: snapshotOf({ ktl: 6, lf: 4, lsb: 2 }),
      path: { id: 'p-act', status: 'active' },
    })
    expect(out.global.primaryAction).toBe('continue-learning')
  })

  it('路径未带 status（既有调用口径）：按可继续处理（行为不变）', () => {
    const out = learnerStateSummaryService.build({
      learnerSnapshot: snapshotOf({ ktl: 6, lf: 4, lsb: 2 }),
      path: { id: 'p-legacy' },
    })
    expect(out.global.primaryAction).toBe('continue-learning')
  })
})
