/**
 * Admin Memory Review 路由请求体校验 schema（P2 #8 路由减薄：从 admin/memory-review.ts 拆出）。
 * 仅声明请求体形状，不注册路由；handler 与中间件挂载仍在 admin/memory-review.ts。
 */
import { z } from 'zod';

/* apply / reject 共用：三组确认名单均可选；逐项归一化（trim / {a,b}）与「全空则 400」仍由 handler 负责。 */
export const memoryReviewSelectionBodySchema = z.object({
  canonicals: z.array(z.unknown()).optional(),
  ambiguous: z.array(z.unknown()).optional(),
  drops: z.array(z.unknown()).optional(),
}).passthrough().prefault({});

/* rollback：只消费 canonicals。 */
export const memoryReviewRollbackBodySchema = z.object({
  canonicals: z.array(z.unknown()).optional(),
}).passthrough().prefault({});
