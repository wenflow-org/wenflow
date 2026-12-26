import { downgradeMasteredOnNegativeEvidence, capMasteredOnInsufficientEvidence, verifyKnowledgeEvidence, stripUnfoundedProblemAdvice } from '../index'
import type { SessionWrapupSummary } from '../index'

type KnowledgeItemWithFlags = SessionWrapupSummary['knowledgeItems'][number] & {
  negativeEvidenceDowngraded?: boolean
  recallEvidenceDowngraded?: boolean
  lessonEvidenceMissing?: boolean
  singlePassEvidenceCapped?: boolean
}

/**
 * 修复批 6（WRAPUP_MASTERY_OVERCLAIM 课堂聚类 major×8）：收束标 mastered 的点必须核对
 * 课内客观反面记录——检查点未通过/跳过（其后无更晚通过）或误解记录命中 → 降档封顶 79。
 * 证据回链闸（#52 ④）拦不住「学员说过但被纠过错」；本闸按 checkpointHistory/误解名单收口。
 */
function summaryWith(items: Array<{ name: string; status: 'mastered' | 'learning'; progress: number; evidence: string }>): SessionWrapupSummary {
  return {
    topicSummary: '本节围绕合同条款核对。',
    knowledgeSummary: '讲了两个口径。',
    learningEvaluation: '完成度良好。',
    knowledgeItems: items,
    keyTakeaways: [],
    practiceAdvice: '继续复习。',
    actionPlan: [],
    evaluationHighlights: { strengths: [], improvements: [] },
    metricInterpretation: { session: '', longTerm: '' },
  } as unknown as SessionWrapupSummary
}

describe('downgradeMasteredOnNegativeEvidence', () => {
  const HISTORY = [
    { conceptName: '核对基本条款一致性', passed: false, submittedAt: '2026-11-13T10:00:00Z' },
    { conceptName: '试用期上限口径', passed: true, submittedAt: '2026-11-13T10:05:00Z' },
  ]

  it('概念有未通过行且其后无通过 → mastered 降 learning、封顶 79、打标记', () => {
    const result = downgradeMasteredOnNegativeEvidence(
      summaryWith([{ name: '核对基本条款一致性', status: 'mastered', progress: 100, evidence: '学员复述过口径' }]),
      { checkpointHistory: HISTORY },
    )
    expect(result.downgraded).toEqual(['核对基本条款一致性'])
    const item = result.summary.knowledgeItems[0] as KnowledgeItemWithFlags
    expect(item.status).toBe('learning')
    expect(item.progress).toBeLessThanOrEqual(79)
    expect(item.negativeEvidenceDowngraded).toBe(true)
  })

  /**
   * 2026-12-05：降档必须可追溯。
   *
   * 此前台账只记概念名（`mastered claims contradicted by …: 判断期限起算点`），
   * 复盘时看不出是哪一次判错造成的，也无法核对是不是误降——而这是不可逆的状态改写。
   */
  it('降档带出来源行（概念名/时间/判定），台账可追溯到具体哪一行', () => {
    const result = downgradeMasteredOnNegativeEvidence(
      summaryWith([{ name: '核对基本条款一致性', status: 'mastered', progress: 100, evidence: '学员复述过口径' }]),
      {
        checkpointHistory: [
          { conceptName: '核对基本条款一致性', passed: false, submittedAt: '2026-11-13T10:00:00Z', checkpointId: 'cp-7' },
        ],
      },
    )
    expect(result.traces).toHaveLength(1)
    expect(result.traces[0]).toMatchObject({
      name: '核对基本条款一致性',
      cause: 'negative-checkpoint',
      lastPositiveAt: null,
    })
    expect(result.traces[0].evidence[0]).toMatchObject({
      conceptName: '核对基本条款一致性',
      submittedAt: '2026-11-13T10:00:00Z',
      passed: false,
      skipped: false,
      checkpointId: 'cp-7',
    })
  })

  it('误解台账命中（无检查点行）→ cause 标 misconception-hit，可区分于判错', () => {
    const result = downgradeMasteredOnNegativeEvidence(
      summaryWith([{ name: '成果归属口径', status: 'mastered', progress: 100, evidence: '学员说清了' }]),
      { checkpointHistory: [], misconceptionConceptNames: ['成果归属口径'] },
    )
    expect(result.traces[0]).toMatchObject({ name: '成果归属口径', cause: 'misconception-hit', evidence: [] })
  })

  it('先失败后通过（更晚 passed=true）→ 掌握成立，不降档', () => {
    const result = downgradeMasteredOnNegativeEvidence(
      summaryWith([{ name: '试用期上限口径', status: 'mastered', progress: 90, evidence: '学员说对了' }]),
      {
        checkpointHistory: [
          { conceptName: '试用期上限口径', passed: false, submittedAt: '2026-11-13T10:00:00Z' },
          { conceptName: '试用期上限口径', passed: true, submittedAt: '2026-11-13T10:05:00Z' },
        ],
      },
    )
    expect(result.downgraded).toEqual([])
    expect(result.summary.knowledgeItems[0].status).toBe('mastered')
  })

  it('失败在通过之后（通过后又答错）→ 反面成立，降档', () => {
    const result = downgradeMasteredOnNegativeEvidence(
      summaryWith([{ name: '试用期上限口径', status: 'mastered', progress: 95, evidence: '早先答对过' }]),
      {
        checkpointHistory: [
          { conceptName: '试用期上限口径', passed: true, submittedAt: '2026-11-13T10:00:00Z' },
          { conceptName: '试用期上限口径', passed: false, submittedAt: '2026-11-13T10:08:00Z' },
        ],
      },
    )
    expect(result.downgraded).toEqual(['试用期上限口径'])
    expect(result.summary.knowledgeItems[0].status).toBe('learning')
  })

  it('voided 行不算反面；概念无任何匹配行 → 判不了，不动（证据不足不惩罚）', () => {
    const result = downgradeMasteredOnNegativeEvidence(
      summaryWith([
        { name: '竞业限制口径', status: 'mastered', progress: 100, evidence: '学员说清了' },
        { name: '成果归属口径', status: 'mastered', progress: 88, evidence: '学员说清了' },
      ]),
      {
        checkpointHistory: [
          { conceptName: '竞业限制口径', passed: false, voided: true, submittedAt: '2026-11-13T10:00:00Z' },
        ],
      },
    )
    expect(result.downgraded).toEqual([])
    expect(result.summary.knowledgeItems.every((item) => item.status === 'mastered')).toBe(true)
  })

  it('误解概念名单命中 → 降档（不依赖 checkpointHistory）', () => {
    const result = downgradeMasteredOnNegativeEvidence(
      summaryWith([{ name: '工时混档判断', status: 'mastered', progress: 100, evidence: '学员复述过' }]),
      { misconceptionConceptNames: ['工时混档判断'] },
    )
    expect(result.downgraded).toEqual(['工时混档判断'])
    expect(result.summary.knowledgeItems[0].status).toBe('learning')
  })

  it('learning 点不参与核对；无 checkpointHistory 输入 → 全部原样', () => {
    const result = downgradeMasteredOnNegativeEvidence(
      summaryWith([
        { name: '核对基本条款一致性', status: 'learning', progress: 40, evidence: '还在学' },
        { name: '试用期上限口径', status: 'mastered', progress: 90, evidence: '说对了' },
      ]),
      {},
    )
    expect(result.downgraded).toEqual([])
    expect(result.summary.knowledgeItems[1].status).toBe('mastered')
  })

  it('2026-12-26 实测复现：早期检查点失败+误解入账，后续终检独立通过且晚于误解时间 → 不再误降', () => {
    const result = downgradeMasteredOnNegativeEvidence(
      summaryWith([{ name: '加权平均与算术平均区分', status: 'mastered', progress: 100, evidence: '终检新情境独立选对' }]),
      {
        checkpointHistory: [
          { conceptName: '加权平均与算术平均区分', passed: false, attempts: 1, judgedBy: 'code', submittedAt: '2026-12-26T09:49:32Z' },
          { conceptName: '加权平均与算术平均区分', passed: true, attempts: 2, judgedBy: 'code', submittedAt: '2026-12-26T09:50:46Z' },
        ],
        exitTickets: [
          { id: 'et-1', conceptName: '加权平均与算术平均区分', status: 'failed', passed: false, attempts: 1, judgedBy: 'model-rubric', answeredAt: '2026-12-26T09:52:00Z' },
          { id: 'et-2', conceptName: '加权平均与算术平均区分', status: 'passed', passed: true, attempts: 1, judgedBy: 'code', answeredAt: '2026-12-26T09:53:30Z' },
        ],
        misconceptions: [
          { conceptKey: '加权平均与算术平均区分', lastSeenAt: new Date('2026-12-26T09:52:05Z') },
        ],
      },
    )
    expect(result.downgraded).toEqual([])
    expect(result.summary.knowledgeItems[0].status).toBe('mastered')
    expect(result.summary.knowledgeItems[0].progress).toBe(100)
  })

  it('2026-12-26：仅有重答通过（attempts=2 非独立）且命中误解台账 → 仍降档，且 cause 如实标 misconception-hit', () => {
    const result = downgradeMasteredOnNegativeEvidence(
      summaryWith([{ name: '加权平均与算术平均区分', status: 'mastered', progress: 100, evidence: '重答选对了' }]),
      {
        checkpointHistory: [
          { conceptName: '加权平均与算术平均区分', passed: false, attempts: 1, judgedBy: 'code', submittedAt: '2026-12-26T09:49:32Z' },
          { conceptName: '加权平均与算术平均区分', passed: true, attempts: 2, judgedBy: 'code', submittedAt: '2026-12-26T09:50:46Z' },
        ],
        misconceptions: [
          { conceptKey: '加权平均与算术平均区分', lastSeenAt: new Date('2026-12-26T09:49:35Z') },
        ],
      },
    )
    expect(result.downgraded).toEqual(['加权平均与算术平均区分'])
    expect(result.traces[0]).toMatchObject({
      name: '加权平均与算术平均区分',
      cause: 'misconception-hit',
      lastPositiveAt: '2026-12-26T09:50:46Z',
    })
  })

  it('2026-12-26：终检独立通过纳入正面证据门，不再因无检查点行被 Gate B 误降', () => {
    const result = capMasteredOnInsufficientEvidence(
      summaryWith([{ name: '加权平均与算术平均区分', status: 'mastered', progress: 95, evidence: '选A' }]),
      {
        checkpointHistory: [],
        exitTickets: [
          { id: 'et-1', conceptName: '加权平均与算术平均区分', status: 'failed', passed: false, attempts: 1, judgedBy: 'model-rubric', answeredAt: '2026-12-26T09:52:00Z' },
          { id: 'et-2', conceptName: '加权平均与算术平均区分', status: 'passed', passed: true, attempts: 1, judgedBy: 'code', answeredAt: '2026-12-26T09:53:30Z' },
        ],
      },
    )
    expect(result.unverifiedDowngraded).toEqual([])
    expect(result.recallDowngraded).toEqual([])
    expect(result.summary.knowledgeItems[0].status).toBe('mastered')
  })
})

/* ────────────── 掌握证据强度门（修复批 10-D2，交流体验评审 §19.2#2 证据通胀） ────────────── */

describe('capMasteredOnInsufficientEvidence', () => {
  it('Gate A 全复述：概念通过行全部带 answerAlreadyGiven → 降档封顶 79', () => {
    const result = capMasteredOnInsufficientEvidence(
      summaryWith([{ name: '期限起算口径', status: 'mastered', progress: 88, evidence: '学员复述过' }]),
      {
        checkpointHistory: [
          { conceptName: '期限起算口径', passed: true, answerAlreadyGiven: true, submittedAt: '2026-11-14T10:00:00Z' },
          { conceptName: '期限起算口径', passed: true, answerAlreadyGiven: true, submittedAt: '2026-11-14T10:06:00Z' },
        ],
      },
    )
    expect(result.recallDowngraded).toEqual(['期限起算口径'])
    const item = result.summary.knowledgeItems[0] as KnowledgeItemWithFlags
    expect(item.status).toBe('learning')
    expect(item.progress).toBeLessThanOrEqual(79)
    expect(item.recallEvidenceDowngraded).toBe(true)
  })

  it('Gate A 不误伤：存在独立通过行（无复述标记）→ 原样', () => {
    const result = capMasteredOnInsufficientEvidence(
      summaryWith([{ name: '期限起算口径', status: 'mastered', progress: 88, evidence: '学员自己判了新条款' }]),
      {
        checkpointHistory: [
          { conceptName: '期限起算口径', passed: true, answerAlreadyGiven: true, submittedAt: '2026-11-14T10:00:00Z' },
          { conceptName: '期限起算口径', passed: true, submittedAt: '2026-11-14T10:06:00Z' },
        ],
      },
    )
    expect(result.recallDowngraded).toEqual([])
    expect(result.summary.knowledgeItems[0].status).toBe('mastered')
  })

  it('Gate B 零行零证据：无检查点行且 evidence 归一 <6 字 → 降档', () => {
    const result = capMasteredOnInsufficientEvidence(
      summaryWith([{ name: '合成净额', status: 'mastered', progress: 90, evidence: '扫一眼' }]),
      { checkpointHistory: [{ conceptName: '应收账款方向', passed: true, submittedAt: '2026-11-14T10:00:00Z' }] },
    )
    expect(result.unverifiedDowngraded).toEqual(['合成净额'])
    expect((result.summary.knowledgeItems[0] as KnowledgeItemWithFlags).status).toBe('learning')
    expect((result.summary.knowledgeItems[0] as KnowledgeItemWithFlags).lessonEvidenceMissing).toBe(true)
  })

  it('Gate B 不误伤：零行但 evidence 有实质产出句 → 原样', () => {
    const result = capMasteredOnInsufficientEvidence(
      summaryWith([{ name: '合成净额', status: 'mastered', progress: 90, evidence: '学员自己报出净额负400并解释了方向' }]),
      {},
    )
    expect(result.unverifiedDowngraded).toEqual([])
    expect(result.summary.knowledgeItems[0].status).toBe('mastered')
  })

  it('Gate C 单例通过：1 行独立通过且 progress > 89 → 封顶 89、状态保留', () => {
    const result = capMasteredOnInsufficientEvidence(
      summaryWith([{ name: '识别多副本', status: 'mastered', progress: 90, evidence: '学员首答判对' }]),
      { checkpointHistory: [{ conceptName: '识别多副本', passed: true, submittedAt: '2026-11-14T10:00:00Z' }] },
    )
    expect(result.singlePassCapped).toEqual(['识别多副本'])
    const item = result.summary.knowledgeItems[0] as KnowledgeItemWithFlags
    expect(item.status).toBe('mastered')
    expect(item.progress).toBe(89)
    expect(item.singlePassEvidenceCapped).toBe(true)
  })

  it('learning 点与空 summary 原样返回', () => {
    const result = capMasteredOnInsufficientEvidence(
      summaryWith([{ name: '还在学', status: 'learning', progress: 40, evidence: '' }]),
      {},
    )
    expect(result.recallDowngraded).toEqual([])
    expect(result.unverifiedDowngraded).toEqual([])
    expect(result.singlePassCapped).toEqual([])
    expect(capMasteredOnInsufficientEvidence(undefined as unknown as SessionWrapupSummary, {})).toEqual({
      summary: undefined,
      recallDowngraded: [],
      unverifiedDowngraded: [],
      singlePassCapped: [],
      traces: [],
    })
  })
})

/* ────────────── 回链闸复述降权（修复批 11-③，教师口径记成学员自查） ────────────── */

describe('verifyKnowledgeEvidence teacher-supplied（批 11-③）', () => {
  const MESSAGES = [
    { role: 'assistant', content: '合同里凡是能解释出两种意思的词，解释权都不在你手里，签约前必须逐条写死。' },
    { role: 'user', content: '明白了，就是说合同里凡是能解释出两种意思的词，解释权都不在我手里。' },
    { role: 'assistant', content: '对。接下来我们看补偿那一格。' },
    { role: 'user', content: '我用「离职后两年内不能去竞品」这条自己判了：起算点含糊，属于要写死的。' },
  ]

  it('evidence 整句逐字命中教师消息（≥12 字）→ teacherSupplied 降级，复述回声不救', () => {
    const result = verifyKnowledgeEvidence(
      summaryWith([{ name: '同行业模糊表述', status: 'mastered', progress: 95, evidence: '合同里凡是能解释出两种意思的词，解释权都不在你手里' }]),
      MESSAGES,
    )
    expect(result.teacherSupplied).toEqual(['同行业模糊表述'])
    const item = result.summary.knowledgeItems[0] as KnowledgeItemWithFlags
    expect(item.status).toBe('learning')
    expect(item.teacherSuppliedEvidence).toBe(true)
  })

  it('不误伤：学员自己的产出句（非教师逐字）照常回链', () => {
    const result = verifyKnowledgeEvidence(
      summaryWith([{ name: '起算点判断', status: 'mastered', progress: 88, evidence: '学员自己判了：起算点含糊，属于要写死的' }]),
      MESSAGES,
    )
    expect(result.teacherSupplied).toEqual([])
    expect(result.unverified).toBe(0)
  })

  it('短 evidence（<12 字归一）不做教师逐字判定，走原窗口逻辑', () => {
    const result = verifyKnowledgeEvidence(
      summaryWith([{ name: '口径复述', status: 'learning', progress: 60, evidence: '解释权' }]),
      MESSAGES,
    )
    expect(result.teacherSupplied).toEqual([])
  })
})

/* ────────────── 无据问题指控剥离（修复批 15-①，wrapup 归因偏差 agnes 形态） ────────────── */

describe('stripUnfoundedProblemAdvice', () => {
  it('病历单形态：零负证据课 + 改进建议带问题指控 → 剥离', () => {
    const summary = summaryWith([{ name: '试用期上限口径', status: 'mastered', progress: 88, evidence: '学员当场答对' }]);
    summary.evaluationHighlights.improvements = ['在无历史合同的情境下，需更主动地确认「唯一性约束」的适用边界'];
    summary.actionPlan = ['下一课用新情形独立验证本节口径'];
    const result = stripUnfoundedProblemAdvice(summary, { checkpointHistory: [] });
    expect(result.stripped.length).toBe(1);
    expect(result.summary.evaluationHighlights.improvements).toEqual([]);
  });

  it('有课内负证据（检查点未过/误解命中）→ 问题指控合法，不剥离', () => {
    const summary = summaryWith([{ name: '试用期上限口径', status: 'mastered', progress: 88, evidence: '后来答对了' }]);
    summary.evaluationHighlights.improvements = ['「混淆了档位与上限」这一点需要注意'];
    const result = stripUnfoundedProblemAdvice(summary, {
      checkpointHistory: [{ conceptName: '试用期上限口径', passed: false, submittedAt: '2026-11-14T10:00:00Z' }],
    });
    expect(result.stripped).toEqual([]);
    expect(result.summary.evaluationHighlights.improvements).toHaveLength(1);
  });

  it('误解命中也算负证据 → 不剥离；零负证据课 actionPlan 剥指控条且保底留 1 条', () => {
    const summary = summaryWith([{ name: 'X', status: 'learning', progress: 50, evidence: '在学' }]);
    summary.actionPlan = ['需要注意容易混淆的档位', '下一课做间隔迁移微挑战'];
    const result1 = stripUnfoundedProblemAdvice(summary, { misconceptionConceptNames: ['档位判断'] });
    expect(result1.stripped).toEqual([]);
    expect(result1.summary.actionPlan).toHaveLength(2);
    const z = summaryWith([{ name: 'Y', status: 'learning', progress: 50, evidence: '在学' }]);
    z.actionPlan = ['需要注意容易混淆的档位', '下一课做间隔迁移微挑战'];
    const result3 = stripUnfoundedProblemAdvice(z, { checkpointHistory: [] });
    expect(result3.stripped.length).toBe(1);
    expect(result3.summary.actionPlan).toEqual(['下一课做间隔迁移微挑战']);
  })

});
