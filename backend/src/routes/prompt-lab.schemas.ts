/**
 * Prompt Lab 路由请求校验 schema（P2 #8 路由减薄：从 prompt-lab.ts 拆出）。
 * 仅声明请求体形状，不注册路由；handler 与中间件挂载仍在 prompt-lab.ts 完成。
 */
import { z } from 'zod';

/* manifest 保存：兼容 { manifest } 包裹与直接提交 manifest 两种形态；逐层合并仍由 handler 完成。 */
export const promptLabManifestBodySchema = z.object({
  manifest: z.unknown().optional(),
}).passthrough().prefault({});

/* 编译预览：skillId 必填，合法性仍由 assertValidSkillId；两个开关沿用 === false / === true。 */
export const promptLabCompileCoreBodySchema = z.object({
  skillId: z.string().min(1),
  semanticJudge: z.boolean().optional(),
  confirmUncertain: z.boolean().optional(),
}).passthrough();

/* 发布：asVariant 的 variant 格式/weight 区间与 developerApproval 引用格式仍由 handler 校验。 */
export const promptLabPublishCoreBodySchema = z.object({
  skillId: z.string().min(1),
  asVariant: z.object({
    variant: z.string(),
    weight: z.coerce.number(),
  }).passthrough().nullish(),
  confirmUncertain: z.boolean().optional(),
  developerApproval: z.unknown().optional(),
}).passthrough();

/* 核心文件保存：raw 模式读 content，form 模式读 core；模式判定与形状/分级校验在 handler。 */
export const promptLabCoreSaveBodySchema = z.object({
  content: z.unknown().optional(),
  mode: z.unknown().optional(),
  core: z.unknown().optional(),
}).passthrough().prefault({});

/* 字段原子新增：name/type 必填；role/render/visibilityPreset 走受控词表。
   交叉规则（如 enum 需 options、handoff 语义）仍由 service 校验并映射 400/422。 */
export const promptLabFieldAddBodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  type: z.string().trim().min(1).max(32)
    .regex(/^(string|number|boolean|enum|object|object\[\]|string\[\]|number\[\])\??$/, 'type 不在受控词表中'),
  role: z.enum([
    'hard-required', 'soft-info', 'hidden-inference', 'public-reply',
    'proposal-output', 'derived-presentation', 'control-signal'
  ]).optional(),
  render: z.enum(['visible', 'hidden']).optional(),
  handoff: z.array(z.string().max(200)).max(50).optional(),
  internal: z.boolean().optional(),
  accumulate: z.boolean().optional(),
  visibilityPreset: z.enum(['user-clarification', 'agent-internal']).nullish(),
  locked: z.enum(['system', 'structure']).nullish(),
  desc: z.string().max(2000).optional(),
  persistKey: z.string().max(200).nullish(),
  pathInRawOutput: z.string().max(500).nullish(),
  turn: z.boolean().optional(),
}).passthrough();

/* 字段原子编辑：全部可选（按提交字段增量更新），出现时约束类型/词表。 */
export const promptLabFieldEditBodySchema = z.object({
  type: z.string().trim().min(1).max(32)
    .regex(/^(string|number|boolean|enum|object|object\[\]|string\[\]|number\[\])\??$/, 'type 不在受控词表中')
    .optional(),
  role: z.enum([
    'hard-required', 'soft-info', 'hidden-inference', 'public-reply',
    'proposal-output', 'derived-presentation', 'control-signal'
  ]).optional(),
  render: z.enum(['visible', 'hidden']).optional(),
  handoff: z.array(z.string().max(200)).max(50).optional(),
  internal: z.boolean().optional(),
  accumulate: z.boolean().optional(),
  visibilityPreset: z.enum(['user-clarification', 'agent-internal']).nullish(),
  locked: z.enum(['system', 'structure']).nullish(),
  desc: z.string().max(2000).optional(),
  persistKey: z.string().max(200).nullish(),
  pathInRawOutput: z.string().max(500).nullish(),
  turn: z.boolean().optional(),
}).passthrough().prefault({});

/* 回滚：version 沿用 Number() + 正整数校验。 */
export const promptLabRollbackBodySchema = z.object({
  version: z.coerce.number().int().min(1),
}).passthrough();
