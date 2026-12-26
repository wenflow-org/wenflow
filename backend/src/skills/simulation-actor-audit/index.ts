import { callPrompt } from '../../composers/prompt-composer'
import { mapSkillOutputEnvelope } from '../../services/prompt-lab/envelope-adapter'
import { loadPromptFile } from '../../composers/prompt-files/loader'
import type { SkillDefinition, SkillExecutionResult } from '../protocol'
import {
  describeAvailableKeys,
  extractIndexedSourceFromPath,
  hasAuditEvidenceValue,
  normalizeAuditEvidencePath,
} from '../virtual-learner-shared/audit-evidence'
import type {
  ActorAuditEvidenceSource,
  VirtualLearnerActorAuditInput,
  VirtualLearnerActorAuditOutput
} from '../../modules/virtual-lab/contracts'

export const VIRTUAL_LEARNER_ACTOR_AUDITOR_MAX_TOKENS = 5000
export const VIRTUAL_LEARNER_ACTOR_AUDITOR_TEMPERATURE = 0.2
export const VIRTUAL_LEARNER_ACTOR_AUDITOR_PROMPT = loadPromptFile('skill:simulation-actor-audit')?.systemPrompt || ''

const EVIDENCE_SOURCES: ActorAuditEvidenceSource[] = [
  'actorProfile',
  'story',
  'learnerPrivateState',
  'publicTrace',
  'experimentSummary'
]

/** 严格读分：缺字段/非数字/越界 => 无效，integrity 留痕并强制 inconclusive。 */
function readScore(value: unknown): { value: number | null; valid: boolean } {
  const score = typeof value === 'number' ? value : Number.NaN
  if (!Number.isFinite(score) || score < 0 || score > 100) return { value: null, valid: false }
  return { value: Math.round(score), valid: true }
}

function text(value: unknown, limit = 1200) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

function stringList(value: unknown, limit = 12) {
  return Array.isArray(value) ? value.map(item => text(item, 160)).filter(Boolean).slice(0, limit) : []
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function unknownArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback
}

function normalizeEvidenceWithDiagnostics(
  value: unknown,
  input: VirtualLearnerActorAuditInput
): { evidence: VirtualLearnerActorAuditOutput['evidence']; rejected: string[] } {
  if (!Array.isArray(value)) return { evidence: [], rejected: [] }
  const seen = new Set<string>()
  const rejected: string[] = []
  const evidence = value.flatMap((item: unknown, position: number) => {
    const record = asRecord(item)
    const id = text(record.id, 40) || `AE${position + 1}`
    const rawSource = record.source
    const source = typeof rawSource === 'string' && (EVIDENCE_SOURCES as readonly string[]).includes(rawSource)
      ? rawSource as ActorAuditEvidenceSource
      : null
    if (!source) {
      rejected.push(`${id}:无效source(${String(rawSource ?? '')})`)
      return []
    }
    const rawPath = text(record.path, 180)
    const rawIndex = record.index
    if (rawIndex != null && typeof rawIndex !== 'number') {
      rejected.push(`${id}:index必须为数字或null`)
      return []
    }
    let index: number | null = typeof rawIndex === 'number' ? rawIndex : null
    if (source === 'publicTrace' && index === null) {
      index = extractIndexedSourceFromPath(source, rawPath)
    }
    if (source === 'publicTrace' && (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= input.publicTrace.length)) {
      rejected.push(`${id}:publicTrace缺少合法零基index(范围0-${Math.max(0, input.publicTrace.length - 1)})`)
      return []
    }
    if (source !== 'publicTrace' && index !== null) {
      rejected.push(`${id}:${source}非轨迹数组，index须为null`)
      return []
    }
    const path = normalizeAuditEvidencePath(source, rawPath)
    const root = source === 'publicTrace' ? input.publicTrace[index as number] : input[source]
    if (!path || !hasAuditEvidenceValue(source, root, path)) {
      const obsKeys = source === 'publicTrace' && root && typeof root === 'object'
        ? describeAvailableKeys((root as Record<string, unknown>).observation)
        : describeAvailableKeys(root)
      const hint = obsKeys ? `（可用键: ${obsKeys}）` : ''
      rejected.push(`${id}:路径${source}.${path || '(空)'}不存在或为空${hint}`)
      return []
    }
    if (seen.has(id)) return []
    seen.add(id)
    return [{
      id,
      source,
      index,
      path,
      timestamp: text(record.timestamp, 64) || null,
      excerpt: text(record.excerpt, 500),
      interpretation: text(record.interpretation, 600)
    }]
  }).slice(0, 40)
  return { evidence, rejected }
}

function normalizeEvidence(value: unknown, input: VirtualLearnerActorAuditInput): VirtualLearnerActorAuditOutput['evidence'] {
  return normalizeEvidenceWithDiagnostics(value, input).evidence
}

export function normalizeActorAuditOutput(parsed: unknown, input: VirtualLearnerActorAuditInput): VirtualLearnerActorAuditOutput {
  const parsedRecord = asRecord(parsed)
  const evidence = normalizeEvidence(parsedRecord.evidence, input)
  const evidenceIds = new Set(evidence.map(item => item.id))
  const danglingEvidenceRefs: string[] = []
  const findings = unknownArray(parsedRecord.findings).flatMap((item: unknown, index: number) => {
    const record = asRecord(item)
    const rawRefs = stringList(record.evidenceIds)
    const refs = rawRefs.filter(id => evidenceIds.has(id))
    for (const id of rawRefs) {
      if (!evidenceIds.has(id)) danglingEvidenceRefs.push(id)
    }
    if (!refs.length) {
      if (!rawRefs.length) danglingEvidenceRefs.push(`finding:${index + 1}:missing-reference`)
      return []
    }
    return [{
      code: text(record.code, 80) || `ACTOR_FINDING_${index + 1}`,
      severity: pickEnum(record.severity, ['critical', 'major', 'minor', 'info'] as const, 'minor'),
      category: pickEnum(record.category, ['persona', 'story', 'disclosure', 'friction', 'state', 'behavior', 'trace'] as const, 'trace'),
      title: text(record.title, 180) || '未命名发现',
      detail: text(record.detail, 1000),
      evidenceIds: refs
    }]
  }).slice(0, 24) as VirtualLearnerActorAuditOutput['findings']
  const findingCodes = new Set(findings.map(item => item.code))
  const danglingFindingCodes: string[] = []
  const recommendations = unknownArray(parsedRecord.recommendations).flatMap((item: unknown) => {
    const record = asRecord(item)
    const action = text(record.action, 500)
    if (!action) return []
    const rawCodes = stringList(record.findingCodes)
    const validCodes = rawCodes.filter(code => findingCodes.has(code))
    for (const code of rawCodes) {
      if (!findingCodes.has(code)) danglingFindingCodes.push(code)
    }
    return [{
      priority: pickEnum(record.priority, ['P0', 'P1', 'P2', 'P3'] as const, 'P2'),
      action,
      rationale: text(record.rationale, 700),
      findingCodes: validCodes
    }]
  }).slice(0, 16) as VirtualLearnerActorAuditOutput['recommendations']

  const hasStory = !!input.story && Object.keys(input.story).length > 0
  const rawScores = asRecord(parsedRecord.scores)
  const required = new Set([
    'personaConsistency',
    'frictionCalibration',
    'stateContinuity',
    'behaviorPlausibility',
    'evidenceSufficiency',
    ...(hasStory ? ['storyConsistency', 'disclosureDiscipline'] : []),
  ])
  const missingScores: string[] = []
  const readRequired = (key: string, fallback: number): number => {
    const parsedScore = readScore(rawScores[key])
    if (!parsedScore.valid) {
      if (required.has(key)) missingScores.push(key)
      return fallback
    }
    return parsedScore.value as number
  }
  const scores: VirtualLearnerActorAuditOutput['scores'] = {
    overall: 0,
    personaConsistency: readRequired('personaConsistency', 50),
    storyConsistency: hasStory ? readRequired('storyConsistency', 50) : null,
    disclosureDiscipline: hasStory ? readRequired('disclosureDiscipline', 50) : null,
    frictionCalibration: readRequired('frictionCalibration', 50),
    stateContinuity: readRequired('stateContinuity', 50),
    behaviorPlausibility: readRequired('behaviorPlausibility', 50),
    evidenceSufficiency: readRequired('evidenceSufficiency', evidence.length ? 60 : 20)
  }
  const integrity = {
    valid: evidence.length > 0 && missingScores.length === 0 && danglingEvidenceRefs.length === 0,
    missingEvidence: evidence.length === 0,
    missingScores,
    danglingEvidenceRefs: [...new Set(danglingEvidenceRefs)],
    danglingFindingCodes: [...new Set(danglingFindingCodes)],
  }
  if (!integrity.valid) {
    scores.evidenceSufficiency = Math.min(scores.evidenceSufficiency, 45)
  }
  const weighted = [
    [scores.personaConsistency, 20],
    [scores.storyConsistency, 15],
    [scores.disclosureDiscipline, 15],
    [scores.frictionCalibration, 15],
    [scores.stateContinuity, 15],
    [scores.behaviorPlausibility, 10],
    [scores.evidenceSufficiency, 10]
  ].filter(([score]) => score !== null) as Array<[number, number]>
  const weightTotal = weighted.reduce((sum, [, weight]) => sum + weight, 0)
  scores.overall = weightTotal
    ? Math.round(weighted.reduce((sum, [score, weight]) => sum + score * weight, 0) / weightTotal)
    : 0

  const hasCritical = findings.some(item => item.severity === 'critical')
  const hasMajor = findings.some(item => item.severity === 'major')
  const verdict: VirtualLearnerActorAuditOutput['verdict'] = !integrity.valid || scores.evidenceSufficiency < 50
    ? 'inconclusive'
    : hasCritical || scores.overall < 60
      ? 'invalid'
      : hasMajor || scores.overall < 80
        ? 'credible_with_concerns'
        : 'credible'

  return { verdict, scores, findings, recommendations, evidence, integrity }
}

export const virtualLearnerActorAuditorDefinition: SkillDefinition = {
  name: 'simulation-actor-audit',
  displayName: '虚拟学习者角色保真审计',
  version: '1.0.0',
  category: 'analysis',
  description: '基于画像、故事、摩擦预算、私有状态和公开行为评估合成学习者的角色保真度。',
  inputSchema: {
    type: 'object',
    properties: {
      actorProfile: { type: 'object', description: '合成学习者画像', required: true },
      story: { type: 'object', description: '本次运行的故事设定', required: false },
      frictionBudget: { type: 'string', description: '行为摩擦预算', required: true },
      learnerPrivateState: { type: 'object', description: '模拟器私有状态轨迹', required: true },
      publicTrace: { type: 'array', description: '学习者实际公开行为轨迹', required: true },
      experimentSummary: { type: 'object', description: '实验覆盖与终态摘要', required: true }
    }
  },
  outputSchema: {
    type: 'object',
    properties: {
      verdict: { type: 'string', description: 'credible|credible_with_concerns|invalid|inconclusive' },
      scores: { type: 'object', description: '角色保真度各维度 0-100 分' },
      findings: { type: 'array', description: '带证据引用的保真度问题' },
      recommendations: { type: 'array', description: '面向模拟器维护者的改进建议' },
      evidence: { type: 'array', description: '可定位到角色设定和行为轨迹的证据' }
    }
  },
  capabilities: ['virtual-learner-actor-audit', 'persona-fidelity-evaluation', 'synthetic-user-validity-check'],
  stats: { callCount: 0, successRate: 0, avgLatency: 0 }
}

export async function virtualLearnerActorAuditor(input: VirtualLearnerActorAuditInput): Promise<SkillExecutionResult<VirtualLearnerActorAuditOutput>> {
  const startedAt = Date.now()
  if (!input?.actorProfile || !Array.isArray(input.publicTrace) || !input.experimentSummary || !input.learnerPrivateState) {
    return {
      success: false,
      error: { code: 'INVALID_ACTOR_AUDIT_INPUT', message: 'Actor Auditor 输入不完整' },
      duration: Date.now() - startedAt
    }
  }

  const result = await callPrompt<VirtualLearnerActorAuditInput, VirtualLearnerActorAuditOutput>({
    agentId: 'skill:simulation-actor-audit',
    defaultSystemPrompt: VIRTUAL_LEARNER_ACTOR_AUDITOR_PROMPT,
    requireActivePrompt: true,
    caller: { skillId: 'simulation-actor-audit' },
        buildUserPayload: value => value,
    validateParsedOutput: parsed => {
      const record = asRecord(parsed)
      return {
        valid: !!record.scores && Array.isArray(record.findings) && Array.isArray(record.evidence),
        failureReason: 'missing scores/findings/evidence'
      }
    },
    softValidateParsedOutput: (parsed) => {
      const normalized = normalizeActorAuditOutput(parsed, input)
      const integrity = normalized.integrity
      if (integrity?.valid) return { valid: true }
      const parsedRecord = asRecord(parsed)
      const { rejected } = normalizeEvidenceWithDiagnostics(parsedRecord.evidence, input)
      const reasons = [
        integrity?.missingEvidence ? '没有任何可定位的有效证据' : null,
        integrity?.missingScores.length ? `缺少合法分数: ${integrity.missingScores.join('、')}` : null,
        integrity?.danglingEvidenceRefs.length ? `发现引用了无效或被丢弃的证据 id: ${integrity.danglingEvidenceRefs.slice(0, 5).join('、')}` : null,
        rejected.length ? `无效证据明细: ${rejected.slice(0, 4).join('；')}` : null,
      ].filter(Boolean).join('；')
      return {
        valid: false,
        failureReason: reasons || '角色审计分数或证据无效。至少引用一项输入中的实际字段，且每条发现都须引用有效证据。',
      }
    },
    normalizeOutput: normalizeActorAuditOutput,
    mapEnvelope: (output, _input, runtimeContract) => mapSkillOutputEnvelope(runtimeContract, output, {
      phase: 'completed',
      isTerminal: true,
    }),
    retryStrategy: {
      maxAttempts: 2,
      onValidationFail: ({ failureReason }) => `请只输出合法 JSON，并完整包含 scores、findings、recommendations、evidence。上一轮问题：${failureReason}`
    }
  }, input)

  if (!result.success || !result.output) {
    return {
      success: false,
      error: result.error || { code: 'ACTOR_AUDIT_FAILED', message: '角色保真审计失败' },
      duration: Date.now() - startedAt
    }
  }
  return {
    success: true,
    output: { ...result.output, runtimeEnvelope: result.runtimeEnvelope } as VirtualLearnerActorAuditOutput,
    duration: result.debug.durationMs,
  }
}

export default virtualLearnerActorAuditor
