/**
 * Field Routings 路由请求校验 schema（P2 #8 路由减薄：从 admin/field-routings.ts 拆出）。
 * 仅声明请求体形状，不注册路由；handler 与中间件挂载仍在 admin/field-routings.ts。
 */
import { z } from 'zod';

/* 行级 PATCH：只声明可编辑键；值的归一化与语义校验（render/handoff 等）仍由 handler 负责。 */
export const fieldRoutingPatchBodySchema = z.object({
  render: z.unknown().optional(),
  handoff: z.unknown().optional(),
  internal: z.unknown().optional(),
  accumulate: z.unknown().optional(),
  visibilityPreset: z.unknown().optional(),
  notes: z.unknown().optional(),
}).passthrough().prefault({});

/* 编排文件整文件保存：content 必须是字符串（空白串仍由 handler 报「必填」）。 */
export const orchestrationSaveBodySchema = z.object({
  content: z.string(),
}).passthrough();

/* 孤儿行清理：只有显式 dryRun=false 才真正删除，其余（含缺省/字符串）一律演练。 */
export const orchestrationPruneBodySchema = z.object({
  dryRun: z.preprocess((value) => value !== false, z.boolean()),
}).passthrough().prefault({});
