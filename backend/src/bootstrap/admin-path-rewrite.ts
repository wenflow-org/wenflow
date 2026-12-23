/**
 * 临时兼容层：Admin 子资源旧前缀 → 规范前缀（Phase 2.2）
 *
 * 背景：模型配置与 Prompt-Skill 治理域的子资源曾平铺在 `/api/admin/<resource>`，
 * 现收敛到 `/api/admin/models/**` 与 `/api/admin/prompts/**`。为让旧 URL（历史前端、
 * 外部脚本、书签）继续透明可用，服务端在进入鉴权链之前就地改写 `req.url`，
 * 不返回 301/308，因此 method / body / query 全部保持原样。
 *
 * 删除条件：前端与外部调用方全部迁到 canonical 后，移除本文件及
 * `routers.ts` 中 `rewriteLegacyAdminPaths` 的挂载。
 */
import type { Request, Response, NextFunction } from 'express';

export interface AdminPathRewrite {
  /** 旧前缀（精确匹配，仅允许后接 `/`、`?` 或字符串结束） */
  legacy: string;
  /** 规范前缀 */
  canonical: string;
}

/**
 * 旧 → 新前缀映射表（集中定义，测试与将来删除都只看这一处）。
 *
 * 注意：只声明前缀，不包含子路径；改写时保留 legacy 之后的剩余部分（含 query）。
 */
export const LEGACY_ADMIN_PATH_REWRITES: readonly AdminPathRewrite[] = Object.freeze([
  { legacy: '/api/admin/model-registry', canonical: '/api/admin/models/registry' },
  { legacy: '/api/admin/model-providers', canonical: '/api/admin/models/providers' },
  { legacy: '/api/admin/infra-models', canonical: '/api/admin/models/infra' },
  { legacy: '/api/admin/skill-model-configs', canonical: '/api/admin/models/skill-configs' },
  { legacy: '/api/admin/api-config', canonical: '/api/admin/models/api-config' },
  { legacy: '/api/admin/skills', canonical: '/api/admin/prompts/skills' },
  { legacy: '/api/admin/agent-prompts', canonical: '/api/admin/prompts/agent-prompts' },
  { legacy: '/api/admin/prompt-ops', canonical: '/api/admin/prompts/ops' },
  { legacy: '/api/admin/prompt-lab', canonical: '/api/admin/prompts/lab' },
  { legacy: '/api/admin/field-routings', canonical: '/api/admin/prompts/field-routings' }
]);

/**
 * 最长前缀优先：当前 10 条映射互不为前缀（`/api/admin/skills` 与
 * `/api/admin/skill-model-configs` 在 `-` 处分界，不算前缀关系），排序是防御性约束，
 * 避免将来新增更短前缀时被抢先匹配。
 */
const REWRITES_BY_SPECIFICITY: readonly AdminPathRewrite[] = [...LEGACY_ADMIN_PATH_REWRITES]
  .sort((a, b) => b.legacy.length - a.legacy.length)
  .map(({ legacy, canonical }) => ({ legacy, canonical }));

/** 精确前缀匹配：`/api/admin/skills-extra` 不匹配 `/api/admin/skills`。 */
function matchesLegacyPrefix(url: string, legacy: string): boolean {
  if (!url.startsWith(legacy)) return false;
  if (url === legacy) return true;
  const boundary = url.charAt(legacy.length);
  return boundary === '/' || boundary === '?';
}

/**
 * 纯函数：把旧 admin URL 改写到 canonical；不匹配则原样返回。
 *
 * 入参是 Express 的 `req.url`（path + query），因此 query 天然随之保留：
 * `/api/admin/model-providers/foo?x=1` → `/api/admin/models/providers/foo?x=1`
 */
export function rewriteLegacyAdminPath(url: string): string {
  for (const { legacy, canonical } of REWRITES_BY_SPECIFICITY) {
    if (matchesLegacyPrefix(url, legacy)) {
      return canonical + url.slice(legacy.length);
    }
  }
  return url;
}

/**
 * Express 中间件：必须在 admin 鉴权/审计中间件之前挂载，只改 `req.url`。
 * `req.originalUrl` 保持旧值，审计仍能记录调用方实际使用的 URL。
 */
export function rewriteLegacyAdminPaths(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  req.url = rewriteLegacyAdminPath(req.url);
  next();
}
