/**
 * 路径主结构重生成（学员端「重新生成」与后台「重试生成」共用）。
 *
 * 质量口径（2026-09-26 实锤）：重建必须回灌目标对话的结构化画像——只带 description
 * 时规划器只看得到被污染的单行，产出全是认知脚手架、没有学科内容。所以优先用
 * path.aiPromptTemplate.goalFinalPayload，其次回查来源目标对话的 collectedData；
 * 两者都取不到才退回裸 description（旧行为，仅兜底）。
 */
import pathOrchestrator from '../../coordinators/path.coordinator'
import { findGoalConversationForPathSummary } from './learning-routes.repo'
import { buildGoalPathVisibleSummary } from './goal-path-visible-summary'
import { normalizeLearnerLoadProfile, resolveLearnerLoadProfileFromCollectedData } from './learner-load-profile'
import { deriveTriageHint, type TriageHint } from './path-planning-hints'
import { resolveResponseTriageFromCollectedData, triageGoalResponse, type ResponseTriage } from './response-triage'
import { assertExistingPathGoalTriageAllowed } from './goal-triage-evidence'
import learningService from './learning.service'
import type { GoalFinalPayload, GoalPathRequest } from '../../coordinators/path.coordinator'

interface StoredGoalFinalPayload extends Partial<GoalFinalPayload> {
  [key: string]: unknown
  materialIds?: unknown
}

export interface ParsedPromptTemplate extends Record<string, unknown> {
  goalFinalPayload?: StoredGoalFinalPayload | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readClarification(value: unknown): unknown {
  const record = asRecord(value)
  return record ? record.clarification : undefined
}

function readMaterials(value: unknown): unknown {
  const record = asRecord(value)
  const resources = record ? asRecord(record.resources) : null
  return resources ? resources.materials : undefined
}

/**
 * 重试 / 重建 / 补充说明重新生成时回传专题绑定（2026-12-16 post-merge）。
 *
 * 这些入口走 stored goal 请求（不经过 buildGoalPathRequest），此前只回传 materialIds：
 * 缺 topicPackId 时 path.coordinator 只按 userId 目录读资料，专题包 ID 全部 missing；
 * 缺 topicScope 时 path-planning 的 exclude 硬边界不生效。会话创建时两者总是同时落库，
 * 因此优先取显式 topicPackId，缺失时用 topicScope.id 兜底；普通路径两个键都不出现。
 */
function readStoredTopicBinding(...sources: unknown[]): Pick<GoalPathRequest, 'topicPackId' | 'topicScope'> {
  let topicPackId = ''
  let topicScope: GoalPathRequest['topicScope'] | undefined
  for (const source of sources) {
    const record = asRecord(source)
    if (!record) continue
    if (!topicPackId && typeof record.topicPackId === 'string' && record.topicPackId.trim()) {
      topicPackId = record.topicPackId.trim()
    }
    if (!topicScope) {
      const scope = asRecord(record.topicScope)
      if (scope) topicScope = scope as unknown as GoalPathRequest['topicScope']
    }
  }
  if (!topicPackId && topicScope) {
    const scopeId = (topicScope as { id?: unknown }).id
    if (typeof scopeId === 'string' && scopeId.trim()) topicPackId = scopeId.trim()
  }
  return {
    ...(topicPackId ? { topicPackId } : {}),
    ...(topicScope ? { topicScope } : {}),
  }
}

export interface RegenerablePath {
  id: string
  userId: string
  title?: string | null
  name?: string | null
  description?: string | null
  subject?: string | null
  aiPromptTemplate?: string | null
  /** 服务端生成管线建的路径标记（#227：存量失败占位救援档需要，用户建的空壳为 false） */
  aiGenerated?: boolean | null
  activeGenerationRunId?: string | null
  deadline?: Date | null
  deadlineText?: string | null
}

export function parsePromptTemplate(aiPromptTemplate?: string | null): ParsedPromptTemplate | null {
  if (!aiPromptTemplate) return null
  try {
    const parsed: unknown = JSON.parse(aiPromptTemplate)
    return parsed && typeof parsed === 'object' ? parsed as ParsedPromptTemplate : null
  } catch {
    return null
  }
}

export function extractStoredSourceConversationId(aiPromptTemplate?: string | null): string | undefined {
  if (!aiPromptTemplate) return undefined

  try {
    const parsed: unknown = JSON.parse(aiPromptTemplate)
    const root = asRecord(parsed)
    const goalFinalPayload = root ? asRecord(root.goalFinalPayload) : null
    const handoffInputId = typeof goalFinalPayload?.sourceConversationId === 'string'
      ? goalFinalPayload.sourceConversationId
      : null
    if (handoffInputId) return handoffInputId

    const normalizedInput = root ? asRecord(root.normalizedInput) : null
    const normalizedInputId = typeof normalizedInput?.sourceConversationId === 'string'
      ? normalizedInput.sourceConversationId
      : null
    if (normalizedInputId) return normalizedInputId

    const generationStatus = root ? asRecord(root.generationStatus) : null
    const generationStatusId = typeof generationStatus?.sourceConversationId === 'string'
      ? generationStatus.sourceConversationId
      : null
    if (generationStatusId) return generationStatusId

    const directId = typeof root?.sourceConversationId === 'string'
      ? root.sourceConversationId
      : null
    if (directId) return directId
  } catch {
    // Ignore malformed historical prompt templates.
  }

  return undefined
}

/**
 * 重生成锁快照（资料跟路径生成走）：从原路径模板的资料 pack 快照提取 materialId 集合，
 * 作为显式挂载列表回传给 path.coordinator——重试/重生成/重建不再重新扫库，
 * 同一条路径的资料集在其生命周期内保持稳定（重扫会因资料库变化悄悄换掉路径资料）。
 * 模板没有资料 pack（或全无 materialId）时返回 undefined：不携带字段 = 沿用存量自动语义。
 */
export function extractPathMaterialIds(parsed: ParsedPromptTemplate | null | undefined): string[] | undefined {
  if (!parsed) return undefined
  const candidates = [
    readMaterials(asRecord(parsed.sceneFraming)?.normalizedInput),
    readMaterials(parsed.normalizedInput),
    readMaterials(parsed.normalizedInputSnapshot),
  ]
  for (const list of candidates) {
    if (!Array.isArray(list)) continue
    const ids: string[] = []
    for (const entry of list) {
      const entryRecord = asRecord(entry)
      const pack = entryRecord ? asRecord(entryRecord.pack) : null
      const materialId = typeof pack?.materialId === 'string'
        ? pack.materialId
        : (typeof entryRecord?.materialId === 'string' ? entryRecord.materialId : null)
      if (materialId && !ids.includes(materialId)) ids.push(materialId)
    }
    if (ids.length > 0) return ids
  }
  return undefined
}

export function buildStoredGoalPathRequest(path: RegenerablePath, adjustments?: string | null) {
  const parsed = parsePromptTemplate(path.aiPromptTemplate)
  const goalFinalPayload = parsed?.goalFinalPayload && typeof parsed.goalFinalPayload === 'object'
    ? parsed.goalFinalPayload
    : null

  if (!goalFinalPayload) {
    return null
  }

  // 澄清契约（2026-11-24）：重试/重生成沿用原契约。此前只带 visibleSummary + 旧身份标签，
  // 契约在重生成时被丢掉 ⇒ rationale 闸门失效、路径退回无契约旧轨。
  const normalizedInput = asRecord(parsed?.normalizedInput)
  const clarification = (
    goalFinalPayload.clarification
    ?? readClarification(asRecord(parsed?.sceneFraming)?.normalizedInput)
    ?? readClarification(parsed?.normalizedInput)
    ?? readClarification(normalizedInput?.normalizedInput)
    ?? null
  ) as GoalPathRequest['clarification']
  // 专题绑定随原模板回传（post-merge 修复）：仅当原模板确为专题路径时才出现这两个键。
  const topicBinding = readStoredTopicBinding(
    goalFinalPayload,
    asRecord(parsed?.sceneFraming)?.normalizedInput,
    normalizedInput?.normalizedInput,
    parsed?.normalizedInput,
    parsed?.normalizedInputSnapshot,
  )
  const sceneFraming = asRecord(parsed?.sceneFraming)
  const sceneNormalized = asRecord(sceneFraming?.normalizedInput)
  const normalizedSnapshot = asRecord(parsed?.normalizedInputSnapshot)
  // 2026-12-28（A2-02）：四项 Goal 交接输入随快照回传；旧模板缺 triageHint 时按
  // visibleSummary / normalizedInput 用 deriveTriageHint 复算兜底。
  const storedStructuredData = asRecord(goalFinalPayload.structuredData)
  const storedLearnerLoadProfile = normalizeLearnerLoadProfile(goalFinalPayload.learnerLoadProfile)
    ?? normalizeLearnerLoadProfile(sceneNormalized?.learnerLoadProfile)
    ?? normalizeLearnerLoadProfile(normalizedInput?.learnerLoadProfile)
    ?? normalizeLearnerLoadProfile(normalizedSnapshot?.learnerLoadProfile)
  const storedTriageHint = (asRecord(goalFinalPayload.triageHint) as TriageHint | null)
    ?? deriveTriageHint(goalFinalPayload.visibleSummary)
    ?? deriveTriageHint(goalFinalPayload)
    ?? deriveTriageHint(sceneNormalized)
    ?? deriveTriageHint(normalizedInput)
  const storedResponseTriage = asRecord(goalFinalPayload.responseTriage) as unknown as ResponseTriage | null

  return {
    userId: path.userId,
    source: 'goal' as const,
    mode: 'generate' as const,
    sourceConversationId: typeof goalFinalPayload.sourceConversationId === 'string' ? goalFinalPayload.sourceConversationId : undefined,
    existingPathId: path.id,
    rawGoal: typeof goalFinalPayload.rawGoal === 'string' && goalFinalPayload.rawGoal.trim()
      ? goalFinalPayload.rawGoal
      : (path.description || ''),
    adjustments: typeof adjustments === 'string' && adjustments.trim() ? adjustments.trim() : null,
    visibleSummary: goalFinalPayload.visibleSummary || null,
    conversationHistory: Array.isArray(goalFinalPayload.conversationHistory) ? goalFinalPayload.conversationHistory : [],
    finalUserVisible: typeof goalFinalPayload.finalUserVisible === 'string' ? goalFinalPayload.finalUserVisible : undefined,
    prerequisiteCheckResults: Array.isArray(goalFinalPayload.prerequisiteCheckResults)
      ? goalFinalPayload.prerequisiteCheckResults
      : null,
    goalHandoffFields: goalFinalPayload.goalHandoffFields && typeof goalFinalPayload.goalHandoffFields === 'object'
      ? goalFinalPayload.goalHandoffFields
      : undefined,
    structuredData: storedStructuredData,
    learnerLoadProfile: storedLearnerLoadProfile,
    triageHint: storedTriageHint,
    responseTriage: storedResponseTriage,
    ...(clarification ? { clarification } : {}),
    // 专题归属 + 边界快照（与 materialIds 锁快照同生命周期；普通路径不出现）。
    ...topicBinding,
    // 重生成锁快照（资料跟路径生成走）：优先读 goalFinalPayload.materialIds（显式挂载随
    // GoalPathRequest 持久化，失败占位路径重试时 packs 尚未写入），回落到资料 pack 快照。
    // 显式空数组必须原样保留（[] = 显式不挂载，重生成零注入，不得回退扫库）；
    // 两者皆无（老模板且零资料注入）=不携带字段，保持存量自动语义。
    ...(() => {
      const storedIds = Array.isArray(goalFinalPayload.materialIds)
        ? goalFinalPayload.materialIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
        : extractPathMaterialIds(parsed);
      return storedIds !== undefined ? { materialIds: storedIds } : {};
    })(),
  }
}

export async function buildGoalPathRequestFromConversation(path: RegenerablePath) {
  const sourceConversationId = extractStoredSourceConversationId(path.aiPromptTemplate)
  const conversation = await findGoalConversationForPathSummary(sourceConversationId ?? null, path.id, path.userId)

  if (!conversation) {
    return null
  }

  let collectedData: Record<string, unknown> = {}
  try {
    collectedData = asRecord(JSON.parse(conversation.collectedData || '{}')) ?? {}
  } catch {
    collectedData = {}
  }

  const messages = Array.isArray(collectedData.messages) ? collectedData.messages : []
  const understanding = asRecord(collectedData.understanding)
  // 专题绑定：会话列 + collectedData.topicScope 快照（两处任一处可读即可；普通会话不出现）。
  const topicBinding = readStoredTopicBinding(conversation, collectedData)

  return {
    userId: conversation.userId,
    source: 'goal' as const,
    mode: 'generate' as const,
    sourceConversationId: conversation.id,
    existingPathId: path.id,
    rawGoal: conversation.description || path.description || '',
    visibleSummary: buildGoalPathVisibleSummary({
      understanding: collectedData.understanding || {},
      confirmedProposal: collectedData.confirmedProposal || null,
      collected: collectedData.collected || {},
    }),
    conversationHistory: messages
      .map((message: unknown) => {
        const entry = asRecord(message)
        return {
          role: entry?.role === 'user' ? 'user' : 'assistant',
          content: typeof entry?.content === 'string' ? entry.content : ''
        }
      })
      .filter((message: { role: string; content: string }) => message.content),
    finalUserVisible: typeof collectedData.finalUserVisible === 'string' ? collectedData.finalUserVisible : undefined,
    structuredData: (collectedData.structuredData || null) as GoalPathRequest['structuredData'],
    learnerLoadProfile: resolveLearnerLoadProfileFromCollectedData(collectedData),
    triageHint: deriveTriageHint(collectedData.understanding || null),
    responseTriage: resolveResponseTriageFromCollectedData(collectedData)
      || triageGoalResponse({
        ...(understanding || {}),
        clarification: collectedData.clarification,
      }),
    // 澄清契约（2026-11-24）：会话存档里有就沿用，重生成不得退回无契约旧轨。
    ...(collectedData.clarification
      ? { clarification: collectedData.clarification as GoalPathRequest['clarification'] }
      : {}),
    prerequisiteCheckResults: Array.isArray(understanding?.prerequisiteCheckResults)
      ? understanding.prerequisiteCheckResults as GoalPathRequest['prerequisiteCheckResults']
      : null,
    // 重生成锁快照：沿用原路径注入的资料集（显式口径），不再重新扫库
    ...(extractPathMaterialIds(parsePromptTemplate(path.aiPromptTemplate))
      ? { materialIds: extractPathMaterialIds(parsePromptTemplate(path.aiPromptTemplate)) }
      : {}),
    // 专题归属 + 边界快照（post-merge 修复）：缺它时重生成会丢掉包内资料与 exclude 硬边界。
    ...topicBinding,
  }
}

/**
 * 认领一次 core 生成并按「目标画像优先」的链路重跑主结构。
 * 调用方负责前置状态校验（失败态/无进度）与审计；这里只做认领 + 触发。
 *
 * #227：认领前先过既有路径的 goal 闸门（豁免前提是「这条路径自身携带服务端产出
 * 的 goal 判定」，或它自己存的来源会话凭证）——与 `pathOrchestrator.generate`
 * 里那道唯一闸门同口径，前置只是为了让调用方拿到明确错误，而不是
 * 「返回成功、路径却在后台被闸门拦下并记成失败」。
 */
export async function regeneratePathCoreFromStoredGoal(
  path: RegenerablePath,
  options: { adjustments?: string | null } = {}
): Promise<{ runId: string; mode: 'goal' | 'fallback' }> {
  const adjustments = options.adjustments ?? null
  await assertExistingPathGoalTriageAllowed(
    path,
    extractStoredSourceConversationId(path.aiPromptTemplate) ?? null,
  )

  const runId = await learningService.claimPathCoreGeneration(path.id, path.activeGenerationRunId ?? null)

  const failureAction = {
    type: 'markActiveGenerationFailed' as const,
    pathId: path.id,
    runId,
  }

  const storedGoalRequest = buildStoredGoalPathRequest(path, adjustments)
    || await buildGoalPathRequestFromConversation(path)

  if (storedGoalRequest) {
    pathOrchestrator.runGoalAsync({ ...storedGoalRequest, generationRunId: runId }, { failureAction })
    return { runId, mode: 'goal' }
  }

  const sourceConversationId = extractStoredSourceConversationId(path.aiPromptTemplate)
  pathOrchestrator.runAsync({
    userId: path.userId,
    description: path.description || path.title || path.name || '个性化学习路径',
    subject: path.subject || undefined,
    deadline: path.deadline || undefined,
    deadlineText: path.deadlineText || undefined,
    sourceConversationId,
    existingPathId: path.id,
    generationRunId: runId,
    userProfile: (adjustments
      ? { replan: { mode: 'regenerate-user', reason: adjustments, sourcePathId: path.id } }
      : {}) as unknown as Parameters<typeof pathOrchestrator.runAsync>[0]['userProfile']
  }, { failureAction })

  return { runId, mode: 'fallback' }
}
