import { verifyKnowledgeEvidence } from '../index'
import type { SessionWrapupSummary } from '../index'

/**
 * #52 第④例：knowledgeItems.evidence 必须能回链到学员原话。
 * 找不到 → 标 evidenceUnverified，mastered 降为 learning、进度封顶 79。
 */
function summaryWith(items: Array<{ name: string; status: 'mastered' | 'learning'; progress: number; evidence: string }>): SessionWrapupSummary {
  return {
    topicSummary: '本节围绕蒸发与凝结。',
    knowledgeSummary: '讲了两个概念。',
    learningEvaluation: '完成度良好。',
    knowledgeItems: items,
    keyTakeaways: [],
    practiceAdvice: '继续复习。',
    actionPlan: [],
    evaluationHighlights: { strengths: [], improvements: [] },
    metricInterpretation: { session: '', longTerm: '' },
  } as unknown as SessionWrapupSummary
}

const messages = [
  { role: 'user', content: '蒸发是水变成水蒸气的过程' },
  { role: 'user', content: '凝结就是水蒸气变回水滴' },
]

describe('verifyKnowledgeEvidence', () => {
  it('证据能在学员原话里找到 → 原样保留', () => {
    const summary = summaryWith([
      { name: '蒸发', status: 'mastered', progress: 100, evidence: '蒸发是水变成水蒸气的过程' },
    ])
    const result = verifyKnowledgeEvidence(summary, messages)
    expect(result.unverified).toBe(0)
    expect(result.summary.knowledgeItems[0]).toMatchObject({ status: 'mastered', progress: 100 })
  })

  it('证据编造（学员没说过）→ 标记并降级', () => {
    const summary = summaryWith([
      { name: '蒸发', status: 'mastered', progress: 100, evidence: '学生完整复述了热力学第一定律' },
    ])
    const result = verifyKnowledgeEvidence(summary, messages)
    expect(result.unverified).toBe(1)
    expect(result.summary.knowledgeItems[0]).toMatchObject({
      status: 'learning', progress: 79, evidenceUnverified: true,
    })
  })

  it('学员消息少于 2 条时不判（证据不足不反过来惩罚学生）', () => {
    const summary = summaryWith([
      { name: '蒸发', status: 'mastered', progress: 100, evidence: '学生完整复述了热力学第一定律' },
    ])
    const result = verifyKnowledgeEvidence(summary, [messages[0]])
    expect(result.unverified).toBe(0)
    expect(result.summary).toBe(summary)
  })

  it('短证据（<6 字）不参与回链，避免误杀', () => {
    const summary = summaryWith([
      { name: '蒸发', status: 'mastered', progress: 100, evidence: '答对' },
    ])
    expect(verifyKnowledgeEvidence(summary, messages).unverified).toBe(0)
  })

  /**
   * 2026-12-07 真人测试（校内学业 场景二终检题）：学员键盘打 `y=2x^2-2x-4`，模型在证据里
   * 写成 `y=2x²-2x-4`。`²` 属 `\p{N}`，归一后是 `x²2x4` 对 `x22x4`——一条已由 decision 模型
   * 判通过（p=98.4%）的作答被回链判死，KC 从 mastered 掉到 learning/79。
   */
  it('上标数字与键盘写法视为同一文本（x² 与 x^2）', () => {
    const mathMessages = [
      { role: 'user', content: '代 (0,-4) 得 c=-4；代 (-1,0) 得 a-b=4；代 (2,0) 得 2a+b=2。所以 y=2x^2-2x-4。' },
      { role: 'user', content: '再一题：代 (0,-1) 得 c=-1，联立解得 a=1、b=0，所以 y=x^2-1。' },
    ]
    const summary = summaryWith([
      {
        name: '三个一般点条件匹配一般式',
        status: 'mastered',
        progress: 95,
        evidence: '你独立完成两题一般式：先代 x=0 的点读出 c，再联立消元得 y=2x²-2x-4 与 y=x²-1。',
      },
    ])
    const result = verifyKnowledgeEvidence(summary, mathMessages)
    expect(result.unverified).toBe(0)
    expect(result.summary.knowledgeItems[0]).toMatchObject({ status: 'mastered', progress: 95 })
    expect(result.summary.knowledgeItems[0].evidenceUnverified).toBeUndefined()
  })
})
