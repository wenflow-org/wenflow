/**
 * 答案暴露日志 · 枚举/布尔中文化（OPS-08，2027-01-01 B 端审查）。
 *
 * 后端字段口径见 backend/src/services/ai-teaching/transfer-evidence/exposure.ts：
 *   mode            off 关闭 / shadow 影子（只记录语义裁判结果、不改写）/ on 开启（语义裁判可实际拦截）
 *   decisionSource  lexical-guard 词法护栏 / semantic-llm 语义裁判 / unavailable 语义裁判不可用
 *   cap / lexicalCap / semanticCap  none 未触发 / cued 提示 / told 告知（最终 cap 取词法与语义更严一档）
 *   semanticOk      true 语义裁判正常给出判定 / false 语义裁判失败或无有效判决 / null 未运行语义裁判
 *   exposureUnavailable  true 表示语义裁判不可用、按 fail-open 未拦截（此时 cap=none）；
 *                        mode 为 off 或 shadow 时 decisionSource 固定为 lexical-guard。
 *
 * 界面中文化输出，原始枚举码保留在单元格 title（如 `mode=off`）便于按日志排查；
 * 未知取值回落原串，不吞掉新枚举。
 */

export const EXPOSURE_MODE_LABELS: Record<string, string> = {
  off: '关闭',
  shadow: '影子（仅记录）',
  on: '开启',
}

export const EXPOSURE_SOURCE_LABELS: Record<string, string> = {
  'lexical-guard': '词法护栏',
  'semantic-llm': '语义裁判',
  't2-observer': 'T2 独立裁判',
  unavailable: '不可用',
}

export const EXPOSURE_CAP_LABELS: Record<string, string> = {
  none: '未触发',
  cued: '提示',
  told: '告知',
}

export function exposureModeLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return EXPOSURE_MODE_LABELS[value] || value
}

export function exposureSourceLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return EXPOSURE_SOURCE_LABELS[value] || value
}

export function exposureCapLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return EXPOSURE_CAP_LABELS[value] || value
}

/** 布尔列中文化：true/false → 是/否；null/undefined（未运行）→ —。 */
export function exposureBoolLabel(value: boolean | null | undefined): string {
  if (value === true) return '是'
  if (value === false) return '否'
  return '—'
}

/** 原始码 title：`字段=原值`（如 `decisionSource=lexical-guard`），供排查对照日志。 */
export function exposureRawTitle(field: string, value: string | number | boolean | null | undefined): string {
  return value === null || value === undefined || value === '' ? `${field}（空）` : `${field}=${String(value)}`
}
