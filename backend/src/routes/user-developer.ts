import express, { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  listProjectionAccessGrants,
  findUserProjectionAccessGrant,
  createProjectionAccessGrant,
  revokeProjectionAccessGrant,
} from '../services/learner/projection-access-grant.service';
import { logger } from '../utils/logger';
import { validateBody } from '../core/validation';
import { AppError, BadRequestError, ForbiddenError, NotFoundError, isAppError } from '../core/app-error';

const router = express.Router();
const DEFAULT_GRANT_TTL_MINUTES = 24 * 60;
// S2：自建 access grant 有效期上限（30 天 = 43200 分钟），防止长期有效的过高权限凭据
const MAX_GRANT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// S2：scopeDefinition 序列化后大小上限（2KB）
const MAX_SCOPE_DEFINITION_BYTES = 2048;
// S2：purpose 长度上限（200 字符）
const MAX_PURPOSE_CHARS = 200;

/**
 * POST /access-grants 请求体。
 * - scope 只按字符串读取，合法范围与「full 仅管理员」仍由 handler 判定；
 * - expiresAt 为 ISO 字符串；expiresInMinutes 现有代码用 Number() 转换后要求 > 0，故 coerce + positive；
 * - scopeDefinition 接受任意 JSON 值（序列化后判大小），故 unknown；
 * - purpose 现有代码先 trim 再判 200 字符上限。
 */
const accessGrantBodySchema = z.object({
  scope: z.string().optional(),
  scopeDefinition: z.unknown().optional(),
  purpose: z.string().trim().max(MAX_PURPOSE_CHARS, 'purpose 过长（最多 200 字符）').optional(),
  expiresAt: z.string().optional(),
  expiresInMinutes: z.coerce.number().positive('expiresAt 格式无效').optional(),
}).passthrough().prefault({});

function normalizeProjectionScope(value: unknown): 'dashboard' | 'full' {
  // 安全加固：用户自建 grant 仅允许 dashboard 范围；full 仅管理员可授予
  return value === 'full' ? 'full' : 'dashboard';
}

function rejectFullScope(value: unknown): string | null {
  if (value === 'full') {
    return 'full 范围仅支持管理员授予，请使用仅学习台（dashboard）范围';
  }
  return null;
}

function serializeScopeDefinition(value: unknown): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || null;
  }

  return JSON.stringify(value) ?? null;
}

function parseScopeDefinition(value: string | null | undefined) {
  if (!value) {
    return null;
  }

  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function resolveGrantStatus(grant: { revokedAt?: Date | null; expiresAt: Date }) {
  if (grant.revokedAt) {
    return 'revoked';
  }

  if (grant.expiresAt.getTime() <= Date.now()) {
    return 'expired';
  }

  return 'active';
}

type ProjectionAccessGrant = NonNullable<Awaited<ReturnType<typeof findUserProjectionAccessGrant>>>;

function formatGrant(grant: ProjectionAccessGrant) {
  return {
    id: grant.id,
    userId: grant.userId,
    scope: grant.scope,
    scopeDefinition: parseScopeDefinition(grant.scopeDefinition),
    purpose: grant.purpose || null,
    status: resolveGrantStatus(grant),
    createdAt: grant.createdAt,
    updatedAt: grant.updatedAt,
    expiresAt: grant.expiresAt,
    revokedAt: grant.revokedAt || null,
    lastUsedAt: grant.lastUsedAt || null,
    lastUsedByAdminId: grant.lastUsedByAdminId || null,
    useCount: grant.useCount || 0
  };
}

function parseExpiresAt(body: unknown) {
  const record = body && typeof body === 'object' && !Array.isArray(body)
    ? body as Record<string, unknown>
    : {};
  if (typeof record.expiresAt === 'string' && record.expiresAt.trim()) {
    const parsed = new Date(record.expiresAt);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
    return null;
  }

  if (record.expiresInMinutes !== undefined) {
    const expiresInMinutes = Number(record.expiresInMinutes);
    if (!Number.isFinite(expiresInMinutes) || expiresInMinutes <= 0) {
      return null;
    }

    return new Date(Date.now() + expiresInMinutes * 60 * 1000);
  }

  return new Date(Date.now() + DEFAULT_GRANT_TTL_MINUTES * 60 * 1000);
}

function ensureDirectUserSession(req: Request) {
  if (req.user?.projection?.active) {
    throw new ForbiddenError('投影视角下不允许管理 access grant');
  }
}

router.get('/access-grants', async (req: Request, res: Response, next: NextFunction) => {
  try {
    ensureDirectUserSession(req);

    const userId = req.user?.userId as string;
    const status = typeof req.query?.status === 'string' ? req.query.status.trim() : '';
    const now = new Date();
    const where: Parameters<typeof listProjectionAccessGrants>[0] = { userId };

    if (status === 'active') {
      where.revokedAt = null;
      where.expiresAt = { gt: now };
    } else if (status === 'revoked') {
      where.revokedAt = { not: null };
    } else if (status === 'expired') {
      where.revokedAt = null;
      where.expiresAt = { lte: now };
    }

    const grants = await listProjectionAccessGrants(where);

    res.json({
      success: true,
      data: {
        grants: grants.map(formatGrant)
      }
    });
  } catch (error: unknown) {
    if (isAppError(error)) return next(error);
    logger.error('[user-developer] 查询 access grant 失败:', error);
    next(new AppError('查询 access grant 失败，请稍后重试', { status: 500, expose: true }));
  }
});

router.post('/access-grants', validateBody(accessGrantBodySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    ensureDirectUserSession(req);

    const userId = req.user?.userId as string;
    const expiresAt = parseExpiresAt(req.body);
    if (!expiresAt) {
      throw new BadRequestError('expiresAt 格式无效');
    }

    if (expiresAt.getTime() <= Date.now()) {
      throw new BadRequestError('expiresAt 必须晚于当前时间');
    }

    // S2：TTL 上限——自建 grant 不允许设置超长有效期（expiresInMinutes 或 expiresAt 超出 30 天均拒绝）
    if (expiresAt.getTime() - Date.now() > MAX_GRANT_TTL_MS) {
      throw new BadRequestError('授权有效期不能超过 30 天');
    }

    // S2：scopeDefinition 大小上限（序列化后 ≤2KB）
    let scopeDefinition: string | null;
    try {
      scopeDefinition = serializeScopeDefinition(req.body?.scopeDefinition);
    } catch {
      throw new BadRequestError('scopeDefinition 格式无效');
    }
    if (scopeDefinition && Buffer.byteLength(scopeDefinition, 'utf8') > MAX_SCOPE_DEFINITION_BYTES) {
      throw new BadRequestError('scopeDefinition 过大（序列化后不能超过 2KB）');
    }

    // S2：purpose 长度上限
    const purpose = typeof req.body?.purpose === 'string' && req.body.purpose.trim()
      ? req.body.purpose.trim()
      : null;
    if (purpose && purpose.length > MAX_PURPOSE_CHARS) {
      throw new BadRequestError('purpose 过长（最多 200 字符）');
    }

    // 安全加固：full 范围仅管理员可授予（防止用户自授过高权限投影许可）
    const fullScopeError = rejectFullScope(req.body?.scope);
    if (fullScopeError) {
      throw new BadRequestError(fullScopeError);
    }

    const grant = await createProjectionAccessGrant({
      userId,
      scope: normalizeProjectionScope(req.body?.scope),
      scopeDefinition,
      purpose,
      expiresAt,
    });

    res.status(201).json({
      success: true,
      data: formatGrant(grant)
    });
  } catch (error: unknown) {
    if (isAppError(error)) return next(error);
    logger.error('[user-developer] 创建 access grant 失败:', error);
    next(new AppError('创建 access grant 失败，请稍后重试', { status: 500, expose: true }));
  }
});

router.post('/access-grants/:grantId/revoke', async (req: Request, res: Response, next: NextFunction) => {
  try {
    ensureDirectUserSession(req);

    const userId = req.user?.userId as string;
    const grantId = req.params.grantId;

    const existing = await findUserProjectionAccessGrant(grantId, userId);

    if (!existing) {
      throw new NotFoundError('access grant 不存在');
    }

    const now = new Date();
    // 修复：revoke 只撤销目标 grant（此前缺 id 条件会连带撤销该用户全部活跃 grant）
    await revokeProjectionAccessGrant(grantId, userId, now);

    const grant = existing.revokedAt
      ? existing
      : { ...existing, revokedAt: now, updatedAt: now };

    res.json({
      success: true,
      data: formatGrant(grant)
    });
  } catch (error: unknown) {
    if (isAppError(error)) return next(error);
    logger.error('[user-developer] 撤销 access grant 失败:', error);
    next(new AppError('撤销 access grant 失败，请稍后重试', { status: 500, expose: true }));
  }
});

export default router;
