/**
 * 模型目录共享加载（File-as-Truth，backend/config/llm-providers.json）。
 *
 * /api/config/available-models 返回带供应商维度的模型清单（providerId/providerName/
 * 供应商端点），各模型选择器用它做 datalist 候选与「供应商 · tier」标注。
 * 模块级缓存：一次加载全应用复用；目录加载失败静默降级为空清单（选择器退化为自由输入，
 * 不阻塞页面）——目录是辅助候选，不该成为路由配置页的单点依赖。
 */
import { computed, ref } from 'vue'
import { adminApiConfigApi } from '@/api/adminApi'

export interface ModelCatalogEntry {
  id: string
  label?: string
  tier?: string
  providerId?: string
  providerName?: string
  /** 该模型所属供应商是否自带端点（llm-providers.json 声明了 baseUrl） */
  hasOwnEndpoint?: boolean
  supportsThinking?: boolean
  /** 这台模型声明的推理强度挡位；空/缺省 = 不支持该字段 */
  reasoningEfforts?: string[]
  vision?: boolean
  /** 输出 token 硬上限（系统设置 → 模型与接入 的 maxOutputTokens；运行时按它封顶） */
  maxOutputTokens?: number
  /** 调用方未声明输出预算时的缺省值 */
  defaultMaxTokens?: number
  pricing?: { inputPer1M?: number; cachedInputPer1M?: number; outputPer1M?: number }
}

export interface ModelCatalogOption {
  value: string
  /** datalist option 的展示标注，如「平台 · chat」 */
  label: string
}

const models = ref<ModelCatalogEntry[]>([])
const loadFailed = ref(false)
let loaded = false
let loading: Promise<void> | null = null

export function useModelCatalog() {
  async function load(): Promise<void> {
    if (loaded || loading) {
      await loading
      return
    }
    loading = adminApiConfigApi
      .getModelCatalog()
      .then((res: { data?: { data?: { models?: ModelCatalogEntry[] } } }) => {
        models.value = res.data?.data?.models ?? []
        loaded = true
      })
      .catch(() => {
        loadFailed.value = true
      })
      .finally(() => {
        loading = null
      })
    await loading
  }

  const options = computed<ModelCatalogOption[]>(() =>
    models.value.map((m) => ({
      value: m.id,
      label: [m.providerName || m.providerId, m.tier].filter(Boolean).join(' · ')
    }))
  )

  /**
   * 模型选择器（MkModelPicker）用的富候选：按供应商分组，带层级 / 能力 / 单价。
   * 与 options 同源；datalist 只剩历史调用点，新页面一律走这里。
   */
  const pickerOptions = computed(() =>
    models.value.map((m) => ({
      value: m.id,
      label: m.label,
      tier: m.tier,
      providerId: m.providerId,
      group: m.providerName || m.providerId,
      providerName: m.providerName || m.providerId,
      thinking: m.supportsThinking === true,
      // 挡位数组（不是布尔）：选择器与配置页都按「这台模型认哪几档」展示与出选项
      efforts: Array.isArray(m.reasoningEfforts) ? m.reasoningEfforts : [],
      vision: m.vision === true,
      /* 输出上限随目录带到选择器（2026-12-14「最大输出区间哪里来的」）：
         此前 Skill 配置弹窗写死 256–131072，Agnes 这类 65536 上限的模型也显示 131072。
         目录值原样来自 /api/config/available-models 的模型定义。 */
      maxOutputTokens: m.maxOutputTokens,
      defaultMaxTokens: m.defaultMaxTokens,
      priceIn: m.pricing?.inputPer1M ?? null,
      priceOut: m.pricing?.outputPer1M ?? null
    }))
  )

  /** 目录中不存在的模型 id（已保存的历史值/通道拉取值），仍需出现在候选里 */
  function extraIds(current: readonly string[]): string[] {
    return current.filter((id) => id && !models.value.some((m) => m.id === id))
  }

  return { models, options, pickerOptions, loadFailed, load, extraIds }
}
