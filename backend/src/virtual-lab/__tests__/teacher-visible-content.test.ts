import { buildClassroomArtifactsText, buildLearnerVisibleTurnContent, sanitizeVisibleImages } from '../teacher-visible-content'

describe('课堂可见内容序列化（2026-11-30）', () => {
  it('白板 + 配图 + 看板 + 契约 + 终检 + 同伴 + 材料都进入学习者上下文', () => {
    const text = buildLearnerVisibleTurnContent('看白板。', {
      diagrams: [{ engine: 'mermaid', code: 'graph TD; A-->B', caption: '分支图' }],
      images: [{ url: 'https://example.test/a.png', caption: '示意图' }],
      board: { revision: 2, kind: 'matrix', stage: 'awaiting', conceal: 'takeaway', spec: { title: '对比表', rows: [['a', 'b']] } },
      knowledgePoints: [{ name: '条件类型', status: 'learning', progress: 40 }],
      lessonContract: { coreKcs: [{ name: '条件类型' }], minIndependentEvidence: 1, minTurns: 3 },
      lessonReport: { coveredKcs: [], missingKcs: ['条件类型'] },
      exitTicket: { question: '独立写一个条件类型', status: 'pending', options: [{ id: 'a', text: 'A extends B ? X : Y' }] },
      branch: { active: 'deeper' },
      lessonPhase: { label: '引导练习', index: 2, total: 4 },
      peerMessage: '我也刚理解。',
      peerStrategy: 'feynman',
      supplementaryMaterial: { title: 'TS 手册', topic: '条件类型', excerpt: 'extends 分发' },
    })
    expect(text).toContain('看白板。')
    for (const label of ['【课堂白板】', '【当前课堂白板】', '【课堂配图】', '【课堂知识看板】', '【本课必须覆盖】', '【本课进度】', '【课末独立题】', '【课堂分支】', '【课堂进度】', '【同伴发言】', '【补充材料】']) {
      expect(text).toContain(label)
    }
    expect(text).toContain('graph TD; A-->B')
    expect(text).toContain('至少 1 个概念需要无提示独立答对')
  })

  it('答案键不进入文本（即使上游漏剥）', () => {
    const text = buildClassroomArtifactsText({
      exitTicket: {
        question: '选一个',
        status: 'pending',
        correctOptionIds: ['a'],
        expectedKeywords: ['infer'],
      },
      lessonContract: {
        coreKcs: [{ name: '条件类型' }],
        answerKey: 'secret',
      },
    })
    expect(text).toContain('选一个')
    expect(text).not.toContain('correctOptionIds')
    expect(text).not.toContain('expectedKeywords')
    expect(text).not.toContain('secret')
  })

  it('没有可见产物时返回空串（不制造空标签）', () => {
    expect(buildClassroomArtifactsText(null)).toBe('')
    expect(buildClassroomArtifactsText({})).toBe('')
  })
})

describe('视觉附件白名单（2026-11-30 黑盒视觉通道）', () => {
  it('只保留 http(s)，最多最近 2 张，图注截断', () => {
    const images = sanitizeVisibleImages([
      { url: '/uploads/relative.png', caption: '相对路径' },
      { url: 'data:image/png;base64,AAAA', caption: 'base64' },
      { url: 'https://example.test/old.png', caption: '旧图' },
      { url: ' https://example.test/new.png ', caption: '新图'.repeat(100) },
    ])
    expect(images).toEqual([
      { url: 'https://example.test/old.png', caption: '旧图' },
      { url: 'https://example.test/new.png', caption: expect.stringMatching(/^新图/) },
    ])
    expect(images[1].caption!.length).toBeLessThanOrEqual(120)
  })

  it('非数组/空输入返回空数组（调用方照常退回纯文本）', () => {
    expect(sanitizeVisibleImages(null)).toEqual([])
    expect(sanitizeVisibleImages('nope')).toEqual([])
    expect(sanitizeVisibleImages([])).toEqual([])
  })
})
