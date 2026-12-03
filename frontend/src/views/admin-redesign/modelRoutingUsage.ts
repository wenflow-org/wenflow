/**
 * 模型路由使用聚合（2026-12-03）。
 *
 * 数据源是 /admin/skill-model-configs/coverage 的 skills[]：
 * `effectiveModel` 是运行时实际调用的模型，`inherited=true` 表示该 Skill
 * 没有单独配模型、跟随平台默认。模型与接入页只展示 platform 通道，
 * 因此这里把 `platform/foo` 这种限定式归一成 `foo`，再按模型分别数
 * 「默认（继承）」与「指定（显式绑定）」两类 Skill。
 *
 * 只做纯聚合，不发请求；覆盖表口径含平台内部 / 工具 Skill，与 Skill 目录
 * 的可见行数可能不同，UI 文案里要说明。
 */

export interface SkillModelUsageInput {
  effectiveModel?: string | null
  inherited?: boolean
}

export interface ModelUsage {
  /** 未单独配置、跟随平台默认而落到这个模型的 Skill 数 */
  inherited: number
  /** 在 skill_model_configs 里显式指定这个模型的 Skill 数 */
  explicit: number
  total: number
}

/** 去掉 `providerId/` 前缀；其他 provider 的限定式原样保留（不会误配到 platform 行）。 */
export function normalizeModelRef(value: string | null | undefined, providerId = 'platform'): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const prefix = `${providerId}/`
  return raw.startsWith(prefix) ? raw.slice(prefix.length) : raw
}

export function aggregateModelUsage(
  rows: ReadonlyArray<SkillModelUsageInput>,
  providerId = 'platform'
): Map<string, ModelUsage> {
  const out = new Map<string, ModelUsage>()
  for (const row of rows) {
    const model = normalizeModelRef(row.effectiveModel, providerId)
    if (!model) continue
    const cur = out.get(model) ?? { inherited: 0, explicit: 0, total: 0 }
    if (row.inherited) cur.inherited += 1
    else cur.explicit += 1
    cur.total += 1
    out.set(model, cur)
  }
  return out
}
