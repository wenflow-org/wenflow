/**
 * 类型声明：给 TypeScript 测试/脚本消费 audit-route-matrix.mjs 用（实现见同名 .mjs）。
 * 2026-12-18 B-F2：前端矩阵守门测试直接 import 真实 helper，不复制一份解析逻辑。
 */
export interface AuditRoutePage {
  name: string
  url: string
  tier?: boolean
  frozen?: boolean
}
export interface AuditRouteMatrix {
  admin: AuditRoutePage[]
  user: AuditRoutePage[]
}
/** 兼容既有解构：[name, url, frozen, tier] */
export type AuditPageTuple = [name: string, url: string, frozen: boolean, tier: boolean]
export declare const AUDIT_ROUTE_MATRIX: AuditRouteMatrix
export declare function auditPages(
  side: 'admin' | 'user',
  context?: { learnerId?: string; pathId?: string; taskId?: string; sessionId?: string; [key: string]: unknown }
): AuditPageTuple[]
