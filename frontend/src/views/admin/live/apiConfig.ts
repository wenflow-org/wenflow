/**
 * live 数据层 · API 配置
 * 上游接入配置读取/保存、模型清单、默认模型与网络策略。
 * 拆分自 views/admin/live.ts（Phase 3.1.2），仅做物理迁移，行为不变。
 */
import { ref } from 'vue'
import { adminApiConfigApi } from '@/api/adminApi'

/* ================= API 配置 ================= */
export interface LiveApiConfig {
  apiUrl: string
  apiKeyConfigured: boolean
  availableModels: string[]
  /** 平台默认模型：没单独指定模型的 Skill 都走它（平台只有这一个默认——推理与否由
      该 Skill 的思考模式 / 推理强度决定，不是换一个模型）。2026-11-04 起不再有「默认推理模型」。 */
  defaultModel: string
  defaultEvaluationModel: string
  defaultThinkingMode: 'default' | 'enabled' | 'disabled'
  defaultReasoningEffort: 'default' | 'low' | 'high' | 'max'
  /** 输出格式默认（2026-10-22 走查：模型详情页按模型下沉；平台级保留缺省 none） */
  defaultResponseFormat?: 'none' | 'json_object'
  connectionStatus: string
  lastCheckedAt: string
  networkPolicy: {
    adminAccessMode: 'loopback' | 'private' | 'any'
    adminAllowedIps: string[]
    allowPrivateNetwork: boolean
    privateNetworkHosts: string[]
    /** 当前管理端请求来源（后端按 req.ip 归一；老后端没有该字段时为空） */
    clientIp?: string
  }
}

export const liveApiConfig = ref<LiveApiConfig | null>(null)

async function fetchLiveApiConfig(): Promise<void> {
  const res = await adminApiConfigApi.getConfig()
  const d = res.data?.data ?? res.data ?? {}
  liveApiConfig.value = {
    apiUrl: String(d.apiUrl || ''),
    apiKeyConfigured: !!d.apiKeyConfigured,
    availableModels: d.availableModels || [],
    defaultModel: d.defaultModel || '',
    defaultEvaluationModel: d.defaultEvaluationModel || '',
    defaultThinkingMode: d.defaultThinkingMode || 'default',
    defaultReasoningEffort: d.defaultReasoningEffort || 'default',
    defaultResponseFormat: d.defaultResponseFormat === 'json_object' ? 'json_object' : 'none',
    connectionStatus: d.connectionStatus || 'unknown',
    lastCheckedAt: d.lastCheckedAt || '',
    networkPolicy: {
      adminAccessMode: d.networkPolicy?.adminAccessMode || 'private',
      adminAllowedIps: d.networkPolicy?.adminAllowedIps || [],
      allowPrivateNetwork: d.networkPolicy?.allowPrivateNetwork !== false,
      privateNetworkHosts: d.networkPolicy?.privateNetworkHosts || [],
      clientIp: d.networkPolicy?.clientIp || ''
    }
  }
}

/** 拉上游模型清单。返回值带软分类（后端 inferModelType）：前端筛「推荐对话」不自己维护字典。
    旧后端没有 modelOptions 时 types 为空，调用方的推荐视图会退化为「全部」而不是筛空。 */
export async function liveFetchModels(
  apiUrl: string,
  apiKey: string,
): Promise<{ models: string[]; types: Record<string, string> }> {
  const res = await adminApiConfigApi.testConnection({ apiUrl, apiKey })
  const d = res.data?.data ?? res.data ?? {}
  const models = d.models || d.availableModels || []
  const types: Record<string, string> = {}
  if (Array.isArray(d.modelOptions)) {
    for (const o of d.modelOptions) {
      if (o && o.id) types[String(o.id)] = String(o.inferredType || 'unknown')
    }
  }
  return { models: Array.isArray(models) ? models.map(String) : [], types }
}

export async function liveSaveApiConfig(data: {
  apiUrl: string
  apiKey: string
  availableModels: string[]
  defaultModel: string
  defaultEvaluationModel: string
  defaultThinkingMode?: 'default' | 'enabled' | 'disabled'
  defaultReasoningEffort?: 'default' | 'low' | 'high' | 'max'
  defaultResponseFormat?: 'none' | 'json_object'
  /** 连接域随保存一起落盘：拉取/测试的成功或失败结果，避免刷新后回退到旧徽章 */
  connectionStatus?: string
  lastCheckedAt?: string
}): Promise<void> {
  await adminApiConfigApi.updateConfig(data)
  await fetchLiveApiConfig()
}

/**
 * 设置平台默认模型。
 *
 * 默认模型是**运行面选择**，落在 DB `platform_api_configs.defaultModel`——与模型清单
 * （`llm-providers.json`）不同源：清单回答「有哪些模型」，默认回答「没单独指定的 Skill 走哪个」。
 * 两者都缺时，运行时直接抛 `AI model is not configured`（`router.resolveModel`），
 * 所以「填地址 → 拉清单 → 挂模型」之后必须补上这一步，否则平台跑不起来。
 * 平台只有一个默认（2026-11-04 用户「为什么还在区分默认推理和对话，没有这个了」）。
 */
export async function liveSetDefaultModel(patch: {
  /** 省略 = 保持现值（PUT 是字段级合并，不传的字段不会被改写） */
  defaultModel?: string
}): Promise<void> {
  const c = liveApiConfig.value
  if (!c) throw new Error('接入配置尚未载入')
  await adminApiConfigApi.updateConfig({
    apiUrl: c.apiUrl,
    // 空串 = 地址没变，后端沿用已保存的密钥（不会把密钥清掉）
    apiKey: '',
    availableModels: c.availableModels,
    defaultModel: patch.defaultModel ?? c.defaultModel,
    defaultEvaluationModel: c.defaultEvaluationModel
  })
  await fetchLiveApiConfig()
}

export async function liveSaveNetworkPolicy(p: LiveApiConfig['networkPolicy']): Promise<void> {
  await adminApiConfigApi.updateNetworkPolicy(p)
  await fetchLiveApiConfig()
}

/* 模块内部共享（供 loader 等兄弟模块 import；不属于拆分前 live.ts 的公开导出面） */
export { fetchLiveApiConfig }
