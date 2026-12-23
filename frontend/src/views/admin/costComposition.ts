/**
 * 成本页「已定价调用」卡的口径对账（2026-12-21 R12 用户走查）。
 *
 * 后端 totals.calls / failed 是窗口全量行（skill 层 + 网关层，含失败）；
 * pricedCalls / callsMissingPricing 只来自网关层带 Token 的行（tokenGroups）。
 * 两者差额是「无 Token 用量」的行——不把它说清楚，87 + 42 ≠ 214 会被读成统计错了。
 * 这里用纯函数拆账并生成卡面副行 / title 文案；数字全部来自后端聚合，不写死。
 */
export interface CallCompositionInput {
  calls?: number | null
  failed?: number | null
  pricedCalls?: number | null
  callsMissingPricing?: number | null
  tokenCalls?: number | null
  nonTokenCalls?: number | null
  tokenFailed?: number | null
  nonTokenFailed?: number | null
}

export interface CallComposition {
  calls: number
  failed: number
  pricedCalls: number
  callsMissingPricing: number
  tokenCalls: number
  tokenFailed: number
  nonTokenCalls: number
  /** 旧响应没有 nonTokenFailed 时为 null（无法精确拆分时宁可不写，不编造） */
  nonTokenFailed: number | null
  nonTokenSucceeded: number | null
  hasCostFields: boolean
}

const toCount = (v: number | null | undefined): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0
const fmt = (n: number): string => n.toLocaleString('en-US')

/** 拆出「已定价 / 未定价 / 无 Token」三分账；旧响应回退到 calls - priced - missing。 */
export function resolveCallComposition(totals: CallCompositionInput | null | undefined): CallComposition {
  const t = totals ?? {}
  const hasCostFields = typeof t.pricedCalls === 'number' || typeof t.callsMissingPricing === 'number'
  const calls = toCount(t.calls)
  const failed = toCount(t.failed)
  const pricedCalls = toCount(t.pricedCalls)
  const callsMissingPricing = toCount(t.callsMissingPricing)
  const tokenCalls = typeof t.tokenCalls === 'number' ? toCount(t.tokenCalls) : pricedCalls + callsMissingPricing
  const nonTokenCalls = typeof t.nonTokenCalls === 'number'
    ? toCount(t.nonTokenCalls)
    : hasCostFields ? Math.max(0, calls - pricedCalls - callsMissingPricing) : 0
  const nonTokenFailed = typeof t.nonTokenFailed === 'number'
    ? toCount(t.nonTokenFailed)
    : nonTokenCalls === 0 ? 0 : null
  const tokenFailed = typeof t.tokenFailed === 'number'
    ? toCount(t.tokenFailed)
    : nonTokenFailed !== null ? Math.max(0, failed - nonTokenFailed) : 0
  return {
    calls, failed, pricedCalls, callsMissingPricing, tokenCalls, tokenFailed,
    nonTokenCalls,
    nonTokenFailed,
    nonTokenSucceeded: nonTokenFailed !== null ? Math.max(0, nonTokenCalls - nonTokenFailed) : null,
    hasCostFields,
  }
}

/** 卡面副行：未定价优先；无 Token 缺口常驻说明（全部已定价时也不省略）。 */
export function buildPricedCallsNote(c: CallComposition): string {
  const parts: string[] = []
  parts.push(c.callsMissingPricing > 0 ? `未定价 ${fmt(c.callsMissingPricing)} 次` : '全部已定价')
  if (c.nonTokenCalls > 0) {
    const breakdown = c.nonTokenFailed !== null && c.nonTokenSucceeded !== null
      ? `（成功 ${fmt(c.nonTokenSucceeded)} / 失败 ${fmt(c.nonTokenFailed)}）`
      : ''
    parts.push(`其余 ${fmt(c.nonTokenCalls)} 次无 Token 用量不计价${breakdown}`)
  }
  return parts.join(' · ')
}

/** 卡根 title：把 214 = 87 已定价 + 0 未定价 + 127 无 Token 与失败 42 / 成功 85 的归属当场算清。 */
export function buildPricedCallsHint(c: CallComposition, days: number): string {
  const head = `仅统计网关层带 Token 用量、且模型已配单价的调用（近 ${days} 天）`
  if (!c.hasCostFields) {
    return `${head}。总调用 ${fmt(c.calls)} 次为窗口内全量行（含 skill 层不带 Token 的调用）。只读读数`
  }
  const sentences: string[] = [
    head,
    `总调用 ${fmt(c.calls)} 次 = 已定价 ${fmt(c.pricedCalls)} + 未定价 ${fmt(c.callsMissingPricing)} + 无 Token ${fmt(c.nonTokenCalls)}`,
  ]
  if (c.nonTokenCalls > 0) {
    if (c.nonTokenFailed !== null && c.nonTokenSucceeded !== null) {
      sentences.push(`无 Token ${fmt(c.nonTokenCalls)} 次中成功 ${fmt(c.nonTokenSucceeded)} 次、失败 ${fmt(c.nonTokenFailed)} 次（skill 层行与网关失败无 Token 行不产生 Token，不计价）`)
    } else {
      sentences.push(`无 Token ${fmt(c.nonTokenCalls)} 次不产生 Token，不计价`)
    }
  }
  if (c.nonTokenFailed !== null) {
    if (c.tokenFailed > 0) {
      sentences.push(`失败 ${fmt(c.failed)} 次 = 带 Token ${fmt(c.tokenFailed)} 次 + 无 Token ${fmt(c.nonTokenFailed)} 次；已定价 ${fmt(c.pricedCalls)} 次中含带 Token 的失败 ${fmt(c.tokenFailed)} 次（已定价 ≠ 成功）`)
    } else if (c.failed > 0) {
      sentences.push(`失败 ${fmt(c.failed)} 次均为无 Token 调用`)
    }
    if (c.nonTokenSucceeded !== null && c.nonTokenCalls > 0) {
      const tokenSucceeded = Math.max(0, c.tokenCalls - c.tokenFailed)
      sentences.push(`成功 ${fmt(Math.max(0, c.calls - c.failed))} 次 = 带 Token 成功 ${fmt(tokenSucceeded)} 次 + 无 Token 成功 ${fmt(c.nonTokenSucceeded)} 次`)
    }
  }
  sentences.push('三张排行表只收产生 Token 用量的网关调用，行内调用数之和小于总调用', '只读读数')
  return sentences.join('。')
}
