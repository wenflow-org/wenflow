/**
 * 模型只读预设（2026-11-29）。
 *
 * 上游 `/v1/models` 只回模型 ID，不告诉我们「这台模型能不能思考 / 读图、输出上限多少」。
 * 引入时若全部留空，运营得逐个点开「配置」补限额；批量接四五个模型时尤其累。
 *
 * 这里只解决「已知模型族的保守默认值」，定位是 **Seed / Preset**：
 * - 只在**新增**模型时填默认值；显式入参永远优先，已有模型改配置不会回头套预设；
 * - 未命中的模型保持空白（不猜）；
 * - 价格只收录已在 `llm-providers.json` 里核对过的条目。外部模型的公开价随时会变，
 *   不在这里凭印象填，避免成本分析拿到一份看似权威的假数。
 *
 * 预设不进运行时注册表，也不写回仓库文件；它只是 `buildModelEntry` 创建条目的起点。
 */
import type { ModelPricing } from './models.config'

export interface ModelPreset {
  supportsThinking?: boolean
  reasoningEfforts?: string[]
  vision?: boolean
  maxOutputTokens?: number
  defaultMaxTokens?: number
  reasoningReserveTokens?: number
  /** false = 上游忽略 thinking:{type:disabled} 仍会推理（见 models.config.ts ModelDefinition） */
  canDisableThinking?: boolean
  maxParallelRequests?: number
  pricing?: ModelPricing
}

interface PresetEntry extends ModelPreset {
  /** 只匹配模型 id，不含 provider 前缀（上游可能返回 vendor/model 形式） */
  match: RegExp
}

/**
 * 顺序即优先级：精确条目在前，通用族在后。
 * 新增条目时只写有把握的字段——不确定的字段留空，比猜错后被运行时 clamp 更安全。
 */
const PRESETS: readonly PresetEntry[] = [
  {
    // 平台自有模型：数值来自 backend/config/llm-providers.json，属于已核对条目
    match: /^deepseek-v4\.1-flash$/i,
    supportsThinking: true,
    reasoningEfforts: ['low', 'high', 'max'],
    vision: true,
    maxOutputTokens: 131072,
    defaultMaxTokens: 32768,
    reasoningReserveTokens: 8192,
    maxParallelRequests: 30,
    pricing: { inputPer1M: 0.3, cachedInputPer1M: 0.006, outputPer1M: 1.2 },
  },
  {
    match: /^agnes-3\.0-flash$/i,
    supportsThinking: false,
    vision: true,
    maxOutputTokens: 65536,
    defaultMaxTokens: 32768,
    maxParallelRequests: 14,
    pricing: { inputPer1M: 0.03, outputPer1M: 0.15 },
  },
  {
    // 2026-12-15 实测修订：agnes-2.5-flash 默认就思考（返回 reasoning_content），
    // 不能再按「不思考」预设；推理预留/上限与 llm-providers.json 保持同一口径。
    match: /^agnes-2\.5-flash$/i,
    supportsThinking: true,
    reasoningEfforts: ['low', 'medium', 'high'],
    maxOutputTokens: 65536,
    defaultMaxTokens: 32768,
    reasoningReserveTokens: 8192,
    canDisableThinking: false,
    pricing: { inputPer1M: 0.03, outputPer1M: 0.15 },
  },
  {
    // 公开默认目录的 DeepSeek 官方现行模型（2026-12 官方文档；价格取峰时价）
    match: /^deepseek-flash$/i,
    supportsThinking: true,
    reasoningEfforts: ['low', 'high', 'max'],
    vision: true,
    maxOutputTokens: 393216,
    defaultMaxTokens: 32768,
    reasoningReserveTokens: 8192,
    pricing: { inputPer1M: 0.3, cachedInputPer1M: 0.006, outputPer1M: 1.2 },
  },
  {
    // 可选模型，非默认；官方公告称 2026-09-14 后逐步路由至 V4.1 Flash
    match: /^deepseek-v4-pro$/i,
    supportsThinking: true,
    reasoningEfforts: ['low', 'high', 'max'],
    vision: false,
    maxOutputTokens: 393216,
    defaultMaxTokens: 32768,
    reasoningReserveTokens: 8192,
    pricing: { inputPer1M: 1.32, cachedInputPer1M: 0.044, outputPer1M: 3.96 },
  },
  {
    // GPT-4o 系列不吃 reasoning_effort，但能读图；输出上限按 OpenAI 文档的 16K
    match: /^gpt-4o(?:-mini)?(?:$|[-.])/i,
    supportsThinking: false,
    vision: true,
    maxOutputTokens: 16384,
  },
  {
    match: /^gpt-4\.1(?:-mini|-nano)?(?:$|[-.])/i,
    supportsThinking: false,
    vision: true,
    maxOutputTokens: 32768,
  },
  {
    // o 系列是推理模型：三档是 OpenAI 的 low / medium / high，不是平台历史三档
    match: /^(?:o1|o3|o4)(?:-|$)/i,
    supportsThinking: true,
    reasoningEfforts: ['low', 'medium', 'high'],
  },
  {
    /* R1 的 reasoning 由上游固定开启，不走 reasoning_effort 字段；
       只声明「会思考」，挡位留给运营按实际上游能力填。 */
    match: /^deepseek-r1/i,
    supportsThinking: true,
  },
  {
    // Claude 3.5 / 3.7 / 4 都能读图；输出上限随小版本变化大，不在此写死
    match: /^claude-(?:3[.-]5|3[.-]7|4)/i,
    vision: true,
  },
  {
    match: /^gemini-(?:1\.5|2\.0|2\.5)/i,
    vision: true,
  },
]

/** 按模型 id 取预设；先全名匹配，未命中且含 provider/ 前缀时再按裸名匹配；未命中返回 null。 */
export function resolveModelPreset(modelId: string): ModelPreset | null {
  const id = String(modelId || '').trim()
  if (!id) return null
  let hit = PRESETS.find((entry) => entry.match.test(id))
  if (!hit && id.includes('/')) {
    const bareId = id.slice(id.lastIndexOf('/') + 1).trim()
    if (bareId) {
      hit = PRESETS.find((entry) => entry.match.test(bareId))
    }
  }
  if (!hit) return null
  const { match: _match, ...preset } = hit
  return preset
}
