/**
 * 知识图谱画布标签的字号口径。
 *
 * ECharts 的 label.fontSize 只吃 px 数值，不能写 CSS calc；这里读全站字号阶梯
 * --mk-fs-scale（1 / 12.5/12 / 13/12 / 14/12 / 17/12），把画布内 12px 标签
 * 按同一档位放大：12 / 12.5 / 13 / 14 / 17。1440/1920 只微调，3400/3840 不再 12px。
 */
export function parseFsScale(raw: string | null | undefined): number {
  const value = (raw ?? '').trim()
  const calc = value.match(/^calc\(\s*([\d.]+)\s*\/\s*([\d.]+)\s*\)$/)
  if (calc) {
    const numerator = Number(calc[1])
    const denominator = Number(calc[2])
    if (Number.isFinite(numerator) && numerator > 0 && Number.isFinite(denominator) && denominator > 0) return numerator / denominator
  }
  const plain = Number(value)
  return Number.isFinite(plain) && plain > 0 ? plain : 1
}

export function graphLabelFontSize(raw?: string | null): number {
  const source = raw === undefined
    ? (typeof document === 'undefined' ? '' : getComputedStyle(document.documentElement).getPropertyValue('--mk-fs-scale'))
    : raw
  return Math.round(12 * parseFsScale(source) * 10) / 10
}
