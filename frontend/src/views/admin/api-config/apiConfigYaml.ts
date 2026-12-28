import { dump as dumpYaml, load as loadYaml } from 'js-yaml'

export interface YamlModel extends Record<string, unknown> {
  id: string
}

export interface YamlInfra {
  mode: 'inherit' | 'own'
  endpoint?: string
  model: string
  models: string[]
  labels?: Record<string, string>
  timeoutMs?: number
  batchSize?: number | null
  dimensions?: number | null
}

export interface ProviderModelView extends Record<string, unknown> {
  id: string
  label?: string
  tier?: string
  supportsThinking?: boolean
  vision?: boolean
  reasoningEfforts?: string[]
  description?: string | null
}

export interface ProviderView extends Record<string, unknown> {
  id: string
  models?: ProviderModelView[]
}

export interface InfraEntryView extends Record<string, unknown> {
  provider?: string
  connectionMode?: 'inherit' | 'own'
  endpoint?: string
  model?: string
  models?: string[]
  labels?: Record<string, string>
  timeoutMs?: number
  batchSize?: number | null
  dimensions?: number | null
  authStyle?: string
}

export interface YamlReliabilitySnapshot {
  maxUpstreamAttempts: number
  retryBaseDelayMs: number
  platformRpmLimit?: number
}

export interface YamlSnapshot {
  text: string
  apiUrl: string
  maxUpstreamAttempts: number | null
  retryBaseDelayMs: number | null
  platformRpmLimit: number | null
  defaultModel: string
  defaultEvaluationModel: string
  platformModels: ProviderModelView[]
  infra: { embedding?: InfraEntryView; rerank?: InfraEntryView; decision?: InfraEntryView }
}

export interface ParsedYamlDoc {
  connection?: {
    baseUrl?: string
    apiKey?: string
    maxUpstreamAttempts?: number
    retryBaseDelayMs?: number
    platformRpmLimit?: number
  }
  defaultModel?: string
  defaultEvaluationModel?: string
  models?: YamlModel[]
  embedding?: Record<string, unknown>
  rerank?: Record<string, unknown>
  decision?: Record<string, unknown>
}

export function responseBody(res: { data?: unknown }): Record<string, unknown> {
  const outer = (res.data ?? {}) as Record<string, unknown>
  const inner = (outer.data ?? outer) as Record<string, unknown>
  return inner ?? {}
}

export function parseProviderRows(res: { data?: unknown }): ProviderView[] {
  const body = responseBody(res)
  return Array.isArray(body.providers) ? body.providers as ProviderView[] : []
}

export function parseInfraView(res: { data?: unknown }): { embedding?: InfraEntryView; rerank?: InfraEntryView; decision?: InfraEntryView } {
  return responseBody(res) as { embedding?: InfraEntryView; rerank?: InfraEntryView; decision?: InfraEntryView }
}

export function yamlModelFromView(m: ProviderModelView): YamlModel {
  const out: YamlModel = {
    id: m.id,
    tier: m.tier ?? 'chat',
    supportsThinking: Boolean(m.supportsThinking),
    vision: Boolean(m.vision),
  }
  if (Array.isArray(m.reasoningEfforts) && m.reasoningEfforts.length) {
    out.reasoningEfforts = [...m.reasoningEfforts]
  }
  if (m.label && m.label !== m.id) out.label = m.label
  for (const key of ['defaultThinkingMode', 'defaultReasoningEffort', 'defaultResponseFormat', 'maxOutputTokens', 'defaultMaxTokens', 'reasoningReserveTokens', 'maxParallelRequests'] as const) {
    const value = m[key]
    if (value !== null && value !== undefined) out[key] = value
  }
  if (m.pricing && typeof m.pricing === 'object') out.pricing = { ...(m.pricing as Record<string, unknown>) }
  return out
}

export function yamlInfraFromView(e: InfraEntryView | undefined): YamlInfra {
  const mode = e?.connectionMode === 'own' ? 'own' : 'inherit'
  const out: YamlInfra = {
    mode,
    model: e?.model ?? '',
    models: Array.isArray(e?.models) ? [...e.models] : [],
  }
  if (e?.labels && Object.keys(e.labels).length) out.labels = { ...e.labels }
  if (mode === 'own') out.endpoint = e?.endpoint ?? ''
  if (e?.timeoutMs != null) out.timeoutMs = e.timeoutMs
  if (e?.batchSize != null) out.batchSize = e.batchSize
  if (e?.dimensions != null) out.dimensions = e.dimensions
  return out
}

export function yamlDecisionFromView(e: InfraEntryView | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {
    provider: e?.provider ?? 'startlux',
    endpoint: e?.endpoint ?? '',
    model: e?.model ?? '',
  }
  if (e?.authStyle) out.authStyle = e.authStyle
  if (e?.timeoutMs != null) out.timeoutMs = e.timeoutMs
  return out
}

export function serializeConfigText(
  platform: ProviderView | undefined,
  infra: { embedding?: InfraEntryView; rerank?: InfraEntryView; decision?: InfraEntryView },
  current: { apiUrl?: string; defaultModel?: string; defaultEvaluationModel?: string } | null | undefined,
  formApiUrl: string,
  rel: YamlReliabilitySnapshot | null,
): string {
  const connDoc: Record<string, unknown> = {
    baseUrl: current?.apiUrl ?? formApiUrl ?? '',
  }
  if (rel) {
    connDoc.maxUpstreamAttempts = rel.maxUpstreamAttempts
    connDoc.retryBaseDelayMs = rel.retryBaseDelayMs
    connDoc.platformRpmLimit = rel.platformRpmLimit
  }
  const doc: Record<string, unknown> = {
    connection: connDoc,
    defaultModel: current?.defaultModel ?? '',
    ...(current?.defaultEvaluationModel && current.defaultEvaluationModel !== current.defaultModel
      ? { defaultEvaluationModel: current.defaultEvaluationModel }
      : {}),
    models: (platform?.models ?? []).map(yamlModelFromView),
    embedding: yamlInfraFromView(infra.embedding),
    rerank: yamlInfraFromView(infra.rerank),
    decision: yamlDecisionFromView(infra.decision),
  }
  const body = dumpYaml(doc, { lineWidth: 88, noRefs: true })
  return `# 纯文本快速配置：修改后点击「应用配置」即时生效。\n# 回显默认不含密钥；如需更新密钥，可在对应段内补充 apiKey 字段（留空沿用原密钥）。\n${body}`
}

export function validateYamlText(text: string): { ok: true; doc: ParsedYamlDoc } | { ok: false; error: string } {
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, error: '配置内容不能为空' }
  let parsed: unknown
  try {
    parsed = loadYaml(trimmed)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, error: `YAML 语法错误：${msg.split('\n')[0]}` }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '根节点必须是 YAML 对象（键值对）' }
  }
  const doc = parsed as ParsedYamlDoc
  if (doc.connection !== undefined && (!doc.connection || typeof doc.connection !== 'object' || Array.isArray(doc.connection))) {
    return { ok: false, error: 'connection 必须是对象' }
  }
  if (doc.models !== undefined) {
    if (!Array.isArray(doc.models) || !doc.models.length) {
      return { ok: false, error: 'models 必须是非空数组' }
    }
    const seen = new Set<string>()
    for (let i = 0; i < doc.models.length; i++) {
      const m = doc.models[i]
      if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.id !== 'string' || !m.id.trim()) {
        return { ok: false, error: `models[${i}] 必须包含非空字符串 id` }
      }
      const id = m.id.trim()
      if (seen.has(id)) return { ok: false, error: `models 中存在重复模型 ID：${id}` }
      seen.add(id)
      const pricing = m.pricing
      if (pricing !== undefined && pricing !== null) {
        if (typeof pricing !== 'object' || Array.isArray(pricing)) {
          return { ok: false, error: `模型 ${id} 的 pricing 必须是对象` }
        }
        for (const k of ['inputPer1M', 'cachedInputPer1M', 'outputPer1M'] as const) {
          const v = (pricing as Record<string, unknown>)[k]
          if (v !== undefined && v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v <= 0)) {
            return { ok: false, error: `模型 ${id} 的 pricing.${k} 必须是正数` }
          }
        }
      }
    }
    if (typeof doc.defaultModel === 'string' && doc.defaultModel.trim() && !seen.has(doc.defaultModel.trim())) {
      return { ok: false, error: `defaultModel「${doc.defaultModel}」不在 models 清单内` }
    }
  }
  for (const k of ['embedding', 'rerank', 'decision'] as const) {
    const sec = doc[k]
    if (sec !== undefined && (!sec || typeof sec !== 'object' || Array.isArray(sec))) {
      return { ok: false, error: `${k} 必须是对象` }
    }
  }
  return { ok: true, doc }
}

export function normalizeModelPayload(m: YamlModel, existing?: ProviderModelView): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: String(m.id).trim(),
    label: typeof m.label === 'string' && m.label.trim() ? m.label.trim() : String(m.id).trim(),
    tier: m.tier === 'reasoning' ? 'reasoning' : 'chat',
    supportsThinking: Boolean(m.supportsThinking),
    vision: Boolean(m.vision),
    reasoningEfforts: Array.isArray(m.reasoningEfforts) ? m.reasoningEfforts.map(String) : [],
  }
  for (const key of ['defaultThinkingMode', 'defaultReasoningEffort', 'defaultResponseFormat', 'maxOutputTokens', 'defaultMaxTokens', 'reasoningReserveTokens', 'maxParallelRequests'] as const) {
    if (m[key] !== undefined) payload[key] = m[key]
  }
  if (m.pricing && typeof m.pricing === 'object') payload.pricing = m.pricing
  if (typeof m.description === 'string') payload.description = m.description
  else if (existing?.description) payload.description = existing.description
  return payload
}

export function normalizeInfraPatch(kind: 'embedding' | 'rerank' | 'decision', raw: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  if (kind === 'decision') {
    if (typeof raw.provider === 'string') patch.provider = raw.provider
    patch.connectionMode = 'own'
    if (typeof raw.endpoint === 'string') patch.endpoint = raw.endpoint.trim()
    if (typeof raw.model === 'string') {
      const model = raw.model.trim()
      patch.model = model
      patch.models = model ? [model] : []
    }
    if (typeof raw.authStyle === 'string') patch.authStyle = raw.authStyle
    if (typeof raw.timeoutMs === 'number') patch.timeoutMs = raw.timeoutMs
  } else {
    const mode = raw.mode === 'own' ? 'own' : 'inherit'
    patch.connectionMode = mode
    if (mode === 'own' && typeof raw.endpoint === 'string') patch.endpoint = raw.endpoint.trim()
    if (typeof raw.model === 'string') patch.model = raw.model.trim()
    if (Array.isArray(raw.models)) patch.models = raw.models.map((x) => String(x).trim()).filter(Boolean)
    if (raw.labels && typeof raw.labels === 'object' && !Array.isArray(raw.labels)) patch.labels = raw.labels
    if (typeof raw.timeoutMs === 'number') patch.timeoutMs = raw.timeoutMs
    if (raw.batchSize !== undefined) patch.batchSize = raw.batchSize
    if (raw.dimensions !== undefined) patch.dimensions = raw.dimensions
  }
  if (typeof raw.apiKey === 'string' && raw.apiKey.trim()) patch.apiKey = raw.apiKey.trim()
  return patch
}
