/**
 * 课堂只读预览抽屉 · 「后续行动」去重（2026-12-21 用户走查）。
 *
 * 后端 teaching-wrapup 的 normalizeSummaryConstants 会把 actionPlan 确定性合成为
 * practiceAdvice：`1. xxx\n2. yyy`。抽屉同时展示「练习建议」（整段）和「后续行动」
 * （actionPlan 逐条），只做整串 trim 精确比较永远对不上：整段 vs 单条、带编号、多行、
 * 标点/模板差异都会漏。这里按「条目」归一化后比较，只影响展示层取舍，不改 wrapup 事实。
 */

/** 行首编号 / 项目符号：`1.` `1、` `(1)` `（1）` `①` `-` `•`，可叠多级 */
const LIST_MARKER_RE = /^(?:\s*(?:[-*•·–—]|[①-⑳]|\(?\d+\)?[.、:：)）]))+/

/** 先把圈号（①…⑳）换成可识别的编号——NFKC 会把它们折成裸数字，之后就不再像编号了。 */
const normalizeMarkerText = (raw: unknown) => String(raw ?? '').replace(/[①-⑳]/g, '1. ').normalize('NFKC')

/** 比较用 canonical：NFKC → 去 markdown 装饰 → 去行首编号 → 去空白与标点 → 小写。
 *  多行折成一行；「待验证：」是后端状态词而非建议正文，比较时剥掉。 */
export function canonicalAdviceItem(raw: unknown): string {
  let text = normalizeMarkerText(raw).replace(/\s+/g, ' ').trim()
  text = text.replace(/[*_`~>]+/g, '')
  text = text.replace(LIST_MARKER_RE, '')
  text = text.replace(/^\s*待验证\s*[:：]\s*/, '')
  return text.replace(/[\s，。、；：！？,.!?;:'"“”‘’()（）[\]【】《》〈〉「」『』〔〕…—\-\\/|·]+/g, '').toLowerCase()
}

/** practiceAdvice 整段（常是后端合成的多行编号列表）→ 条目数组；去行首编号，保留原文 */
export function splitPracticeAdvice(raw: unknown): string[] {
  return normalizeMarkerText(raw)
    .replace(/\r\n?/g, '\n')
    .split(/\n+/)
    .map((line) => line.replace(LIST_MARKER_RE, '').trim())
    .filter(Boolean)
}

export interface WrapupAdviceFields {
  practiceAdvice?: string[] | string | null
  keyTakeaways?: string[] | null
  actionPlan?: string[] | null
}

/**
 * 「后续行动」= actionPlan 里**没有被其它总结块展示过**的独有条目。
 * 比较口径：每条 actionPlan 都先 canonical，再与 keyTakeaways / practiceAdvice 的
 * 条目（以及 practiceAdvice 整段）比；编号、多行、标点、粗细体、「待验证：」前缀差异
 * 都视为同一条。命中重复的丢弃；actionPlan 自身的重复条目也去重（保留首次顺序）。
 */
export function uniqueExtraActions(input: WrapupAdviceFields): string[] {
  const practiceText = String(input.practiceAdvice ?? '')
  const practiceCanonical = canonicalAdviceItem(practiceText)
  const shown = new Set(
    [...(input.keyTakeaways || []), ...splitPracticeAdvice(practiceText)]
      .map(canonicalAdviceItem)
      .filter(Boolean),
  )
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of input.actionPlan || []) {
    const text = String(raw ?? '').trim()
    const key = canonicalAdviceItem(text)
    if (!text || !key || seen.has(key)) continue
    seen.add(key)
    if (shown.has(key)) continue
    // 模板差异：actionPlan 条目整句被 practiceAdvice 整段包含（≥6 字才启用，避免误吞短词）
    if (key.length >= 6 && practiceCanonical.includes(key)) continue
    out.push(text)
  }
  return out
}
