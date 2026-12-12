/**
 * 证据路径解析（2026-12-12 会话评审走查）：
 * 模型会照公开示例把数组下标写进 path（`publicTrace[3].observation...`），而 root 已经是
 * 那一行 trace；此前只剥掉 source 名、不剥下标，合法引用被误判为「不存在的证据编号」，
 * 报告因此被标「证据不完整」并降级 inconclusive。
 */
import { hasAuditEvidenceValue, normalizeAuditEvidencePath } from '../audit-evidence'

const traceRow = {
  timestamp: '2026-12-12T02:25:15.306Z',
  observation: { stage: 'goal', visibleMessages: [{ role: 'learner', content: '公开行为' }], availableActions: ['chat'] },
  control: { platformStage: 'goal' }
}

describe('hasAuditEvidenceValue', () => {
  it('接受以 source 开头的路径', () => {
    expect(hasAuditEvidenceValue('publicTrace', traceRow, 'observation.visibleMessages[0].content')).toBe(true)
    expect(hasAuditEvidenceValue('publicTrace', traceRow, 'observation.availableActions')).toBe(true)
  })

  it('接受带数组下标的 source 前缀，并按已定位的 trace 行解析', () => {
    expect(hasAuditEvidenceValue('publicTrace', traceRow, 'publicTrace[0].observation.visibleMessages[0].content')).toBe(true)
    expect(hasAuditEvidenceValue('publicTrace', traceRow, 'publicTrace.0.observation.stage')).toBe(true)
  })

  it('拒绝不存在的字段与空值', () => {
    expect(hasAuditEvidenceValue('publicTrace', traceRow, 'publicTrace[0].observation.missing')).toBe(false)
    expect(hasAuditEvidenceValue('publicTrace', { observation: { visibleMessages: [{ content: '' }] } }, 'observation.visibleMessages[0].content')).toBe(false)
  })

  it('非公开轨迹来源同样兼容前缀', () => {
    expect(hasAuditEvidenceValue('story', { disclosurePlan: { timing: 'late' } }, 'story.disclosurePlan')).toBe(true)
    expect(hasAuditEvidenceValue('story', { disclosurePlan: { timing: 'late' } }, 'disclosurePlan.timing')).toBe(true)
  })

  it('落库路径去掉来源与下标前缀，保留数组下标写法', () => {
    expect(normalizeAuditEvidencePath('publicTrace', 'publicTrace[3].observation.visibleMessages[0].content'))
      .toBe('observation.visibleMessages[0].content')
    expect(normalizeAuditEvidencePath('publicTrace', 'publicTrace.3.observation.stage'))
      .toBe('observation.stage')
    expect(normalizeAuditEvidencePath('story', 'story.disclosurePlan.timing'))
      .toBe('disclosurePlan.timing')
    expect(normalizeAuditEvidencePath('story', 'disclosurePlan.timing'))
      .toBe('disclosurePlan.timing')
  })
})
