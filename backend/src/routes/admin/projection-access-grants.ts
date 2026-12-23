import express from 'express';
import { checkIsAdmin } from '../../services/admin/admin-access.service';
import {
  listProjectionAccessGrantsWithUser,
  findProjectionAccessGrantWithUser,
} from '../../services/learner/projection-access-grant.service';
import { authMiddleware } from '../../middleware/auth.middleware';
import { signProjectionToken } from '../../utils/projection-token';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../core/app-error';

const router = express.Router();

router.use(authMiddleware);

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

type ProjectionAccessGrantWithUser = Awaited<ReturnType<typeof listProjectionAccessGrantsWithUser>>[number];
type ProjectionAccessGrantsWhereInput = Parameters<typeof listProjectionAccessGrantsWithUser>[0];

function formatGrant(grant: ProjectionAccessGrantWithUser) {
  return {
    id: grant.id,
    userId: grant.userId,
    userName: grant.users?.name || null,
    userEmail: grant.users?.email || null,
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

router.get('/', async (req, res, next) => {
  try {
    const allowed = await checkIsAdmin(req.user?.userId);
    if (!allowed) {
      throw new ForbiddenError('需要管理员权限');
    }

    const status = typeof req.query?.status === 'string' ? req.query.status.trim() : '';
    const search = typeof req.query?.search === 'string' ? req.query.search.trim() : '';
    const userId = typeof req.query?.userId === 'string' ? req.query.userId.trim() : '';
    const now = new Date();
    const where: ProjectionAccessGrantsWhereInput = {};

    if (userId) {
      where.userId = userId;
    }

    if (status === 'active') {
      where.revokedAt = null;
      where.expiresAt = { gt: now };
    } else if (status === 'revoked') {
      where.revokedAt = { not: null };
    } else if (status === 'expired') {
      where.revokedAt = null;
      where.expiresAt = { lte: now };
    }

    if (search) {
      where.OR = [
        { purpose: { contains: search } },
        { users: { is: { name: { contains: search } } } },
        { users: { is: { email: { contains: search } } } }
      ];
    }

    const grants = await listProjectionAccessGrantsWithUser(where);

    res.json({
      success: true,
      data: {
        grants: grants.map(formatGrant)
      }
    });
  } catch (error) {
    next(error);
  }
});

router.post('/:grantId/projection-token', async (req, res, next) => {
  try {
    const operatorId = req.user?.userId;
    const allowed = await checkIsAdmin(operatorId);
    if (!allowed) {
      throw new ForbiddenError('需要管理员权限');
    }

    const grant = await findProjectionAccessGrantWithUser(req.params.grantId);

    if (!grant) {
      throw new NotFoundError('access grant 不存在');
    }

    if (grant.revokedAt) {
      throw new BadRequestError('access grant 已撤销，无法生成投影 token');
    }

    if (grant.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestError('access grant 已过期，无法生成投影 token');
    }

    const token = signProjectionToken({
      targetUserId: grant.userId,
      issuedByAdminId: operatorId,
      sourceProfileId: null,
      grantSource: 'access-grant',
      grantId: grant.id,
      scope: grant.scope === 'full' ? 'full' : 'dashboard',
      scopeDefinition: grant.scopeDefinition || null,
      type: 'projection'
    });

    res.json({
      success: true,
      data: {
        token,
        grantId: grant.id,
        grantSource: 'access-grant',
        targetUserId: grant.userId,
        userName: grant.users.name,
        email: grant.users.email,
        scope: grant.scope,
        scopeDefinition: parseScopeDefinition(grant.scopeDefinition),
        grantExpiresAt: grant.expiresAt,
        tokenExpiresIn: '30m'
      }
    });
  } catch (error) {
    next(error);
  }
});

export default router;
