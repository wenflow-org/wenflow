/** 反馈域共享类型与详情字段归一化（R10：列表页与详情弹窗共用，避免两份口径漂移） */
export type FeedbackStatus = 'new' | 'triaged' | 'resolved' | 'dismissed'

/** 详情专属字段：列表接口（GET /admin/feedback）返回的就是完整记录，一并带回供弹窗直接渲染 */
export interface FeedbackDetailFields {
  helpfulness: number | null
  clarity: number | null
  difficulty: number | null
  difficultyFit: string
  roundNumber: number | null
  suggestions: string
  confusionPoint: string
  reasonCodes: string[]
  internalNote: string
  /** 列表响应是否带齐详情字段：带齐→弹窗打开即完整；未带→骨架占位 + 调详情接口一次补齐 */
  detailReady: boolean
}

export interface FeedbackRow extends FeedbackDetailFields {
  id: string
  userName: string
  userEmail: string
  rating: number
  comment: string
  agentId: string
  strategy: string
  uiType: string
  taskId: string
  sessionId: string
  status: FeedbackStatus
  createdAt: string
  /** 原始 ISO（mapRow 里被覆写成相对时间文案前先留底）：行 title / 弹窗事实格里给绝对值（审核 #169） */
  createdAtRaw: string
}

export type FeedbackDetailFieldPatch = Omit<FeedbackDetailFields, 'detailReady'>

const DETAIL_FIELD_KEYS = ['helpfulness', 'clarity', 'difficulty', 'difficultyFit', 'roundNumber', 'suggestions', 'confusionPoint', 'reasonCodes', 'internalNote'] as const

/** 列表接口（GET /admin/feedback）与详情接口同源返回完整反馈记录：字段齐全即可直接渲染弹窗 */
export function hasDetailFields(f: Record<string, unknown>): boolean {
  return DETAIL_FIELD_KEYS.every((k) => Object.prototype.hasOwnProperty.call(f, k))
}

function numOrNull(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** 详情字段归一化：mapRow（列表直出）与 getDetail（后台刷新）共用同一份口径 */
export function detailFieldsOf(f: Record<string, unknown>): FeedbackDetailFieldPatch {
  return {
    helpfulness: numOrNull(f.helpfulness),
    clarity: numOrNull(f.clarity),
    difficulty: numOrNull(f.difficulty),
    difficultyFit: String(f.difficultyFit || ''),
    roundNumber: numOrNull(f.roundNumber),
    suggestions: String(f.suggestions || ''),
    confusionPoint: String(f.confusionPoint || ''),
    reasonCodes: Array.isArray(f.reasonCodes) ? (f.reasonCodes as string[]) : [],
    internalNote: String(f.internalNote || '')
  }
}
