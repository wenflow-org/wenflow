/**
 * AI Teaching 路由请求体校验 schema（P2 #8 路由减薄：从 ai-teaching.routes.ts 拆出）。
 * 仅声明请求体形状，不注册路由；handler 与中间件挂载仍在 ai-teaching.routes.ts。
 */
import { z } from 'zod';

/**
 * 课堂写入请求体 schema（与 handler 内校验同语义同文案）：
 * - revision 恒为 Number.isInteger && >= 0（requireExpectedRevision 口径），除开课外必填；
 * - reason/message/selectedOptionIds 等只声明类型，业务判定（缺内容、skip 放行、action 白名单、
 *   actualMinutes 范围）仍留在 handler，避免改变既有错误码/文案。
 */
const teachingRevisionSchema = z.number({
  error: (iss) => (iss.input === undefined ? '缺少有效的课堂 revision' : '缺少有效的课堂 revision')
}).int('缺少有效的课堂 revision').min(0, '缺少有效的课堂 revision');

export const startTeachingSessionBodySchema = z.object({
  // 闭卷模式开关：仅显式 false 生效；缺省/其它值沿用「允许联网补充」
  allowWebSupplement: z.boolean().optional()
}).passthrough().prefault({});

export const pauseTeachingSessionBodySchema = z.object({
  // 非 'pagehide' / 'hidden' 一律回落 'manual'
  reason: z.string().optional(),
  revision: teachingRevisionSchema
}).passthrough();

export const resumeTeachingSessionBodySchema = z.object({
  revision: teachingRevisionSchema
}).passthrough();

export const advisoryResponseBodySchema = z.object({
  // 白名单仍由 handler 用 ADVISORY_RESPONSE_ACTIONS 判定（INVALID_ADVISORY_ACTION）
  action: z.string({
    error: (iss) => (iss.input === undefined ? '无效的建议处置动作' : '无效的建议处置动作')
  })
}).passthrough();

export const resetTeachingSessionBodySchema = z.object({
  revision: teachingRevisionSchema
}).passthrough();

export const teachingMessageBodySchema = z.object({
  // message 与 images 至少一项非空：联合判定与 400 文案仍由 handler 产出
  message: z.string({ error: '缺少消息内容' }).optional(),
  meta: z.unknown().optional(),
  images: z.array(z.unknown()).optional(),
  revision: teachingRevisionSchema
}).passthrough();

export const continueTeachingSessionBodySchema = z.object({
  revision: teachingRevisionSchema
}).passthrough();

export const checkpointSubmitBodySchema = z.object({
  skip: z.boolean().optional(),
  selectedOptionIds: z.array(z.unknown()).optional(),
  answerText: z.string().optional(),
  revision: teachingRevisionSchema
}).passthrough();

export const checkpointSubmitStreamBodySchema = z.object({
  selectedOptionIds: z.array(z.unknown()).optional(),
  answerText: z.string().optional(),
  revision: teachingRevisionSchema
}).passthrough();

export const endTeachingSessionBodySchema = z.object({
  reason: z.string().optional(),
  revision: teachingRevisionSchema
}).passthrough();

export const finalizeTeachingSessionBodySchema = z.object({
  action: z.enum(['end_only', 'complete_task', 'complete_review'], {
    error: '缺少有效的 Finalization action'
  }),
  actualMinutes: z.number({ error: 'actualMinutes 无效' })
    .finite('actualMinutes 无效').min(0, 'actualMinutes 无效').optional(),
  subjectiveDifficulty: z.number({ error: 'subjectiveDifficulty 无效' })
    .finite('subjectiveDifficulty 无效').min(1, 'subjectiveDifficulty 无效')
    .max(10, 'subjectiveDifficulty 无效').optional(),
  reason: z.string().optional(),
  revision: teachingRevisionSchema,
  confirmOpenQuestion: z.boolean().optional()
}).passthrough();
