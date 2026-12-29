const findUnique = jest.fn()
const upsert = jest.fn()
const learnerEvidenceFindMany = jest.fn()
const applyActiveTransferEvidenceToBeliefs = jest.fn()

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { learner_projections: { findUnique, upsert }, learner_evidence: { findMany: learnerEvidenceFindMany } },
}))
jest.mock('../../jobs/background-task-tracker.service', () => ({ runBackgroundTask: jest.fn() }))
jest.mock('../assemble-learning-state', () => ({ assembleLearningState: jest.fn() }))
jest.mock('../LearnerStateSummaryService', () => ({
  learnerStateSummaryService: { build: jest.fn(() => ({ global: { stateLevel: 'balanced' } })) },
}))
jest.mock('../LearningDecisionFeedService', () => ({
  learningDecisionFeedService: { build: jest.fn(() => [{ id: 'concept-watch', kind: 'concept-watch' }]) },
}))
jest.mock('../../../skills', () => ({
  executeSkillWithResult: jest.fn(),
  auxSkillDefinitionMap: { 'profile-state-review': { name: 'profile-state-review' } },
}))
jest.mock('../../../utils/logger', () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))
jest.mock('../transfer-evidence-bkt', () => ({
  applyActiveTransferEvidenceToBeliefs: (...args: unknown[]) => applyActiveTransferEvidenceToBeliefs(...args),
}))

import { executeSkillWithResult } from '../../../skills'
import { assembleLearningState } from '../assemble-learning-state'
import { learnerStateReviewService, reviewProjectionKey } from '../LearnerStateReviewService'
import { insightCalibrationService } from '../insight-calibration.service'
import { conceptBeliefService } from '../concept-belief.service'
import { runWithContext } from '../../../core/request-context'

describe('LearnerStateReviewService (Slice 2a)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    applyActiveTransferEvidenceToBeliefs.mockResolvedValue({
      rowsScanned: 0, eligible: 0, alreadyApplied: 0, newlyApplied: 0, skippedReasons: {}, beliefsCreatedOrUpdated: false,
    })
    ;(assembleLearningState as jest.Mock).mockResolvedValue({
      primaryPath: { id: 'lp1', title: 'T' },
      paths: [{ id: 'lp1' }],
      sessions: [],
      learnerSnapshot: {
        dynamicState: { metrics: { lss: 4, ktl: 5, lf: 3, lsb: 1 }, recentTrend: 'stable', fatigueRisk: 'low', recommendedPacing: 'moderate' },
        knowledgeMemory: {
          globalSignals: { masteredConcepts: ['a'], fragileConcepts: ['b'], strugglingConcepts: [] },
          currentPath: { learningPathId: 'lp1', pathTitle: 'T', progress: {}, currentPosition: {}, prerequisiteGaps: [] },
        },
      },
      learningState: {},
      warnings: [],
    })
    upsert.mockResolvedValue({})
    learnerEvidenceFindMany.mockResolvedValue([])
    ;(executeSkillWithResult as jest.Mock).mockResolvedValue({ success: true, output: { insights: [], conceptAssessments: [], falsifiableClaims: [], narrative: '' } })
  })

  it('refresh 生成评审载荷（含投影/摘要/洞察）并落库', async () => {
    const payload = await learnerStateReviewService.refresh('u1', 'lp1')

    expect(payload?.schemaVersion).toBe('profile-state-review-v1')
    expect(payload?.source).toBe('rules')
    expect(payload?.pathId).toBe('lp1')
    expect(payload?.insights).toEqual([{ id: 'concept-watch', kind: 'concept-watch' }])
    // 投影携带状态摘要与知识线索
    expect(payload?.projection.learnerDigest.metrics.ktl).toBe(5)
    expect(payload?.projection.knowledgeDigest.fragile).toEqual(['b'])

    const call = upsert.mock.calls.at(-1)![0]
    expect(call.where.projectionKey).toBe(reviewProjectionKey('u1', 'lp1'))
    expect(call.create.scope).toBe('review')
    const saved = JSON.parse(call.create.payload)
    expect(saved.insights).toHaveLength(1)
  })

  it('LLM 产出诊断时 source=model 并写 diagnosis', async () => {
    (executeSkillWithResult as jest.Mock).mockResolvedValue({
      success: true,
      output: { insights: [{ type: 'prerequisite_gap', claim: 'c', evidenceRefs: ['ev1'], confidence: 0.6, action: 'a' }], conceptAssessments: [{ conceptKey: 'c1', observed: 'mastered', masteryBand: 'high', rationale: '', evidenceRefs: [] }], falsifiableClaims: [], narrative: 'n' },
    })
    findUnique.mockResolvedValue(null)
    const payload = await learnerStateReviewService.refresh('u1', 'lp1')
    expect(payload?.source).toBe('model')
    expect(payload?.diagnosis?.insights).toHaveLength(1)
    expect(payload?.diagnosis?.narrative).toBe('n')
    // 3a：诊断观测驱动 BKT 信念
    expect(payload?.beliefs?.c1).toBeGreaterThan(0.3)
  })

  it('LLM 失败时回退 source=rules 且 diagnosis=null', async () => {
    (executeSkillWithResult as jest.Mock).mockRejectedValue(new Error('boom'))
    const payload = await learnerStateReviewService.refresh('u1', 'lp1')
    expect(payload?.source).toBe('rules')
    expect(payload?.diagnosis).toBeNull()
  })

  it('同输入指纹复用诊断时不重复应用 BKT 观测，只读取既有信念', async () => {
    (executeSkillWithResult as jest.Mock).mockResolvedValue({
      success: true,
      output: {
        insights: [],
        conceptAssessments: [{ conceptKey: 'c1', observed: 'mastered', masteryBand: 'high', rationale: '', evidenceRefs: [] }],
        falsifiableClaims: [],
        narrative: 'n',
      },
    })
    findUnique.mockResolvedValue(null)
    const first = await learnerStateReviewService.refresh('u1', 'lp1')
    const saved = upsert.mock.calls.at(-1)![0].create.payload as string

    findUnique.mockResolvedValue({ payload: saved })
    const applySpy = jest.spyOn(conceptBeliefService, 'applyObservations')
    const getSpy = jest.spyOn(conceptBeliefService, 'getBeliefs').mockResolvedValue({
      schemaVersion: 'learner-concept-beliefs-v1', generatedAt: new Date().toISOString(), pathId: 'lp1',
      params: { pL0: 0.3, pT: 0.2, pS: 0.1, pG: 0.2 },
      beliefs: { c1: { pKnowL: 0.77, observations: 3, lastObservedAt: new Date().toISOString() } },
    } as never)
    try {
      const second = await learnerStateReviewService.refresh('u1', 'lp1')
      expect(executeSkillWithResult).toHaveBeenCalledTimes(1)
      expect(applySpy).not.toHaveBeenCalled()
      expect(getSpy).toHaveBeenCalledWith('u1', 'lp1')
      expect(second?.source).toBe('model')
      expect(second?.diagnosis?.conceptAssessments).toHaveLength(1)
      expect(second?.beliefs).toEqual({ c1: 0.77 })
    } finally {
      applySpy.mockRestore()
      getSpy.mockRestore()
    }
  })

  it('校准口径：洞察命中率排除 claims/replan，claims 单独统计', async () => {
    const spy = jest
      .spyOn(insightCalibrationService, 'getReliability')
      .mockResolvedValue({ n: 0, hits: 0, misses: 0, hitRate: null })
    try {
      await learnerStateReviewService.refresh('u1', 'lp1')
      // 洞察命中率不得混入可证伪断言或重排归因
      expect(spy).toHaveBeenCalledWith('u1', 'lp1', {
        excludeInsightTypes: ['replan_attribution', 'falsifiable_claim'],
      })
      // 可证伪断言自己的命中率单独成列
      expect(spy).toHaveBeenCalledWith('u1', 'lp1', {
        onlyInsightTypes: ['falsifiable_claim'],
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('上一轮洞察回注 priorInsights（回归 §3.19 P0④：此前硬编码 []）', async () => {
    // 上一次评审的载荷（含 2 条洞察，按 confidence 降序应保留顺序）
    findUnique.mockResolvedValue({
      payload: JSON.stringify({
        diagnosis: {
          insights: [
            { type: 'prerequisite_gap', claim: 'old-claim-low', action: 'a1', confidence: 0.4 },
            { type: 'strategy_fit', claim: 'old-claim-high', action: 'a2', confidence: 0.9 },
          ],
        },
      }),
    })
    await learnerStateReviewService.refresh('u1', 'lp1')

    const input = (executeSkillWithResult as jest.Mock).mock.calls.at(-1)![1] as {
      priorInsights: Array<{ type: string; claim: string; action: string }>
    }
    expect(input.priorInsights.map((item) => item.claim)).toEqual(['old-claim-high', 'old-claim-low'])
    // 只出 type/claim/action（不外泄 confidence/evidenceRefs 等内部字段）
    expect(Object.keys(input.priorInsights[0]).sort()).toEqual(['action', 'claim', 'type'])
  })

  it('getLatest 解析已存储载荷', async () => {
    findUnique.mockResolvedValue({ payload: JSON.stringify({ schemaVersion: 'profile-state-review-v1', insights: [] }) })
    const latest = await learnerStateReviewService.getLatest('u1', 'lp1')
    expect(latest?.schemaVersion).toBe('profile-state-review-v1')
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { projectionKey: reviewProjectionKey('u1', 'lp1') },
    }))
  })

  it('无 active 路径时不产出', async () => {
    (assembleLearningState as jest.Mock).mockResolvedValue({ primaryPath: null })
    const payload = await learnerStateReviewService.refresh('u1')
    expect(payload).toBeNull()
    expect(upsert).not.toHaveBeenCalled()
  })

  describe('Q7 真值发现接线', () => {
    function mockDiagnosis() {
      (executeSkillWithResult as jest.Mock).mockResolvedValue({
        success: true,
        output: {
          insights: [],
          conceptAssessments: [{ conceptKey: 'c1', observed: 'mastered', masteryBand: 'high', rationale: '', evidenceRefs: [] }],
          falsifiableClaims: [],
          narrative: 'n',
        },
      })
    }

    it('代码裁决锚题与 LLM 冲突时以代码为准，并把来源拆解落进评审载荷', async () => {
      mockDiagnosis()
      findUnique.mockResolvedValue(null)
      learnerEvidenceFindMany.mockResolvedValue([
        { payload: JSON.stringify({ conceptKey: 'c1', passed: false }), confidence: 0.95 },
      ])
      const payload = await learnerStateReviewService.refresh('u1', 'lp1')

      expect(learnerEvidenceFindMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ userId: 'u1', pathId: 'lp1', evidenceType: 'anchor:result' }),
      }))
      const audit = payload?.truthDiscovery?.[0]
      expect(audit?.observed).toBe(false)
      expect(audit?.dominantSource).toBe('code_judged')
      expect(audit?.sourceStatus.code_judged).toBe('ok')
      // 落库载荷带留痕（可审计）
      const saved = JSON.parse(upsert.mock.calls.at(-1)![0].create.payload)
      expect(saved.truthDiscovery[0].dominantSource).toBe('code_judged')
      expect(saved.truthDiscovery[0].contributions).toHaveLength(2)
    })

    it('单一来源（仅 LLM）行为不变：判掌握，代码源标 missing', async () => {
      mockDiagnosis()
      findUnique.mockResolvedValue(null)
      learnerEvidenceFindMany.mockResolvedValue([])
      const payload = await learnerStateReviewService.refresh('u1', 'lp1')

      const audit = payload?.truthDiscovery?.[0]
      expect(audit?.value).toBe(1)
      expect(audit?.observed).toBe(true)
      expect(audit?.sourceStatus.code_judged).toBe('missing')
      expect(payload?.beliefs?.c1).toBeGreaterThan(0.3)
    })

    it('代码证据读取失败：结构化打标 read_failed，不静默降级', async () => {
      mockDiagnosis()
      findUnique.mockResolvedValue(null)
      learnerEvidenceFindMany.mockRejectedValue(new Error('db down'))
      const payload = await learnerStateReviewService.refresh('u1', 'lp1')

      const audit = payload?.truthDiscovery?.[0]
      expect(audit?.sourceStatus.code_judged).toBe('read_failed')
      // 读取失败不阻断 LLM 单源观测
      expect(audit?.observed).toBe(true)
    })
  })

  describe('评审针对的路径（2026-12-06：课末评审带上课的 pathId）', () => {
    /** 聚合层在本套件里是 mock：这里给一条指定路径的聚合结果，锁定评审如何使用它 */
    function assembledFor(pathId: string) {
      return {
        primaryPath: { id: pathId, title: pathId },
        paths: [{ id: pathId }],
        sessions: [],
        learnerSnapshot: {
          dynamicState: { metrics: { lss: 4, ktl: 5, lf: 3, lsb: 1 }, recentTrend: 'stable', fatigueRisk: 'low', recommendedPacing: 'moderate' },
          knowledgeMemory: {
            globalSignals: { masteredConcepts: [], fragileConcepts: [], strugglingConcepts: [] },
            currentPath: { learningPathId: pathId, pathTitle: pathId, progress: {}, currentPosition: {}, prerequisiteGaps: [] },
          },
        },
        learningState: {},
        warnings: [],
      }
    }

    it('带 pathId：交给聚合层按该路径选主路径（不再只当快照锚点），评审与落库键都在这条路径上', async () => {
      (assembleLearningState as jest.Mock).mockResolvedValue(assembledFor('lp-lesson'))

      const payload = await learnerStateReviewService.refresh('u1', 'lp-lesson')

      expect(assembleLearningState).toHaveBeenCalledWith('u1', { snapshotScope: 'path', primaryPathId: 'lp-lesson', allowCompletedPrimaryPath: true })
      expect(payload?.pathId).toBe('lp-lesson')
      const call = upsert.mock.calls.at(-1)![0]
      expect(call.where.projectionKey).toBe(reviewProjectionKey('u1', 'lp-lesson'))
      expect(call.create.pathId).toBe('lp-lesson')
    })

    it('不带 pathId：与旧行为一致（聚合层不指定主路径，落默认主路径的键）', async () => {
      await learnerStateReviewService.refresh('u1')

      expect(assembleLearningState).toHaveBeenCalledWith('u1', { snapshotScope: 'path', primaryPathId: null, allowCompletedPrimaryPath: true })
      expect(upsert.mock.calls.at(-1)![0].where.projectionKey).toBe(reviewProjectionKey('u1', 'lp1'))
    })

    it('指定的路径是刚好走完的 completed 路径：允许它做 review 主路径，落库键也留在它身上（完成态 100%）', async () => {
      (assembleLearningState as jest.Mock).mockResolvedValue(assembledFor('lp-just-completed'))

      const payload = await learnerStateReviewService.refresh('u1', 'lp-just-completed')

      expect(assembleLearningState).toHaveBeenCalledWith('u1', { snapshotScope: 'path', primaryPathId: 'lp-just-completed', allowCompletedPrimaryPath: true })
      expect(payload?.pathId).toBe('lp-just-completed')
      expect(upsert.mock.calls.at(-1)![0].where.projectionKey).toBe(reviewProjectionKey('u1', 'lp-just-completed'))
      expect(upsert.mock.calls.at(-1)![0].create.pathId).toBe('lp-just-completed')
    })

    it('不同路径的评审不再互相去重（旧实现两条路径共用 :global 一个在途键，第二条直接拿第一条的结果）', async () => {
      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      ;(assembleLearningState as jest.Mock).mockImplementation(async (_userId: string, options: { primaryPathId?: string | null }) => {
        await gate
        return assembledFor(options.primaryPathId ?? 'lp-default')
      })

      const first = learnerStateReviewService.refresh('u1', 'lp-a')
      const second = learnerStateReviewService.refresh('u1', 'lp-b')
      release()
      const [a, b] = await Promise.all([first, second])

      expect(assembleLearningState).toHaveBeenCalledTimes(2)
      expect([a?.pathId, b?.pathId]).toEqual(['lp-a', 'lp-b'])
      const keys = upsert.mock.calls.map((call) => call[0].where.projectionKey)
      expect(keys).toEqual(expect.arrayContaining([reviewProjectionKey('u1', 'lp-a'), reviewProjectionKey('u1', 'lp-b')]))
    })
  })
  describe('evidence-v2 隔离试点（review 不再用 LLM/recentEvidence 投票）', () => {
    const ENV_KEYS = ['EVIDENCE_V2_DISABLED', 'EVIDENCE_V2_PATH_IDS', 'EVIDENCE_V2_USER_IDS', 'EVIDENCE_V2_PERCENT', 'EVIDENCE_V2_SALT'];
    const savedEnv: Record<string, string | undefined> = {};
    beforeEach(() => {
      for (const k of ENV_KEYS) {
        savedEnv[k] = process.env[k];
        delete process.env[k];
      }
      process.env.EVIDENCE_V2_PATH_IDS = 'lp1';
      findUnique.mockResolvedValue(null);
    });
    afterEach(() => {
      for (const k of ENV_KEYS) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
      }
    });

    function masteredDiagnosis() {
      (executeSkillWithResult as jest.Mock).mockResolvedValue({
        success: true,
        output: {
          insights: [],
          conceptAssessments: [{ conceptKey: 'c1', observed: 'mastered', masteryBand: 'high', rationale: '', evidenceRefs: [] }],
          falsifiableClaims: [],
          narrative: 'n',
        },
      });
    }

    it('v2 忽略 review LLM 的 conceptAssessments 对 BKT 的写入，并改读 transfer evidence digest', async () => {
      masteredDiagnosis();
      learnerEvidenceFindMany.mockResolvedValue([]);

      const payload = await learnerStateReviewService.refresh('u1', 'lp1');

      expect(payload?.evidenceMode).toBe('v2');
      // LLM 仍可给洞察，但不允许把它的 mastered/not 当 observation 写 BKT。
      expect(payload?.beliefs?.c1).toBeUndefined();
      expect(payload?.truthDiscovery).toBeNull();
      expect(learnerEvidenceFindMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ userId: 'u1', pathId: 'lp1', evidenceType: 'transfer:evidence' }),
      }));
      const input = (executeSkillWithResult as jest.Mock).mock.calls.at(-1)![1] as { recentEvidence: unknown[] };
      expect(input.recentEvidence).toEqual([]);
    });

    it('v2 的 review 输入只映射 transfer:evidence 行（带 evidence id / 枚举信号），不带旧 signal 列表', async () => {
      masteredDiagnosis();
      learnerEvidenceFindMany.mockResolvedValue([
        {
          id: 'lev1',
          payload: JSON.stringify({ kcName: 'c1', level: 'far', independence: 'spontaneous', status: 'active' }),
          occurredAt: new Date('2026-12-17T01:00:00.000Z'),
        },
        {
          id: 'lev-old',
          payload: JSON.stringify({ kcName: 'c1', level: 'near', independence: 'told', status: 'superseded' }),
          occurredAt: new Date('2026-12-16T01:00:00.000Z'),
        },
        {
          id: 'lev-draft',
          payload: JSON.stringify({ kcName: 'c1', level: 'far', independence: 'spontaneous', status: 'needs_review' }),
          occurredAt: new Date('2026-12-17T02:00:00.000Z'),
        },
      ]);

      const payload = await learnerStateReviewService.refresh('u1', 'lp1');

      expect(payload?.evidenceMode).toBe('v2');
      const input = (executeSkillWithResult as jest.Mock).mock.calls.at(-1)![1] as {
        recentEvidence: Array<{ id: string; signal: string; concepts: string[]; at: string }>;
      };
      expect(input.recentEvidence).toEqual([
        { id: 'lev1', signal: 'far/spontaneous', concepts: ['c1'], at: '2026-12-17T01:00:00.000Z' },
      ]);
    });

    it('baseline（未配置 v2）仍走旧路径并保留 evidenceMode 缺省', async () => {
      delete process.env.EVIDENCE_V2_PATH_IDS;
      masteredDiagnosis();
      const payload = await learnerStateReviewService.refresh('u1', 'lp1');
      expect(payload?.evidenceMode).toBeUndefined();
      expect(payload?.beliefs?.c1).toBeGreaterThan(0.3);
    });

    it('v2 会调用 evidence→BKT reducer；reducer 抛错时 fail-open 不阻断 review', async () => {
      masteredDiagnosis();
      learnerEvidenceFindMany.mockResolvedValue([]);
      const ok = await learnerStateReviewService.refresh('u1', 'lp1');
      expect(ok?.evidenceMode).toBe('v2');
      expect(applyActiveTransferEvidenceToBeliefs).toHaveBeenCalledWith('u1', 'lp1');

      applyActiveTransferEvidenceToBeliefs.mockRejectedValueOnce(new Error('bkt down'));
      const failed = await learnerStateReviewService.refresh('u1', 'lp1');
      expect(failed?.evidenceMode).toBe('v2');
      expect(failed?.source).toBe('model');
      expect(failed?.beliefs?.c1).toBeUndefined();
      expect(failed?.truthDiscovery).toBeNull();
      expect(applyActiveTransferEvidenceToBeliefs).toHaveBeenCalledTimes(2);
    });
  });

  describe('D4-05 租约信号：写评审投影前中止', () => {
    it('signal 已 aborted → 不聚合/不调 LLM/不写评审投影，抛 AbortError', async () => {
      const controller = new AbortController()
      controller.abort(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'))

      await expect(
        runWithContext({ abortSignal: controller.signal }, () =>
          learnerStateReviewService.refresh('u1', 'lp1'))
      ).rejects.toMatchObject({ name: 'AbortError' })

      expect(assembleLearningState).not.toHaveBeenCalled()
      expect(executeSkillWithResult).not.toHaveBeenCalled()
      expect(upsert).not.toHaveBeenCalled()
    })

    it('LLM 诊断期间租约丢失 → 不降级成规则评审写库，AbortError 透传且不 upsert', async () => {
      const controller = new AbortController()
      ;(executeSkillWithResult as jest.Mock).mockImplementationOnce(async () => {
        controller.abort(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'))
        throw Object.assign(new Error('Skill execution aborted by caller'), { code: 'CALLER_ABORTED' })
      })

      await expect(
        runWithContext({ abortSignal: controller.signal }, () =>
          learnerStateReviewService.refresh('u1', 'lp1'))
      ).rejects.toBeInstanceOf(Error)
      expect(upsert).not.toHaveBeenCalled()
    })
  })

})
