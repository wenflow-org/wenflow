// 认证中间件
import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';
import prisma from '../config/database';
import { ProjectionGrantSource, SyntheticCapability, verifyProjectionToken } from '../utils/projection-token';
import { enforceSyntheticProjectionAccess } from './synthetic-projection.middleware';
import { projectionAccessPolicy } from './projection-access.middleware';
import {
  SessionTokenType,
  verifySessionToken,
  verifyAccessToken,
  verifyRefreshToken,
  signAccessToken,
  signRefreshToken,
  classifyTokenError,
} from '../utils/session-token';
import {
  resolveAuthToken,
  resolveRefreshToken,
  setAuthCookie,
  setRefreshCookie,
} from '../utils/auth-cookie';
import { isUserSessionActive, rotateUserSession, type RotateUserSessionResult } from '../services/auth/user-session.service';

interface JwtPayload {
  userId: string;
  email: string;
  tokenVersion?: number;
  sid?: string;
}

// 扩展Request类型
declare global {
  namespace Express {
    interface Request {
      user?: {
        userId: string;
        email: string;
        isAdmin?: boolean;
        sessionType?: SessionTokenType;
        projection?: {
          active: boolean;
          targetUserId: string;
          sourceProfileId?: string | null;
          issuedByAdminId: string;
          grantSource?: ProjectionGrantSource;
          grantId?: string | null;
          storyId?: string | null;
          virtualSessionId?: string | null;
          scope?: string;
          scopeDefinition?: string | null;
          capabilities?: SyntheticCapability[];
          experimentId?: string | null;
          runId?: string | null;
        };
      };
    }
  }
}

/**
 * Validate user record (exists, not deleted, tokenVersion match).
 * Returns the user record or null if invalid (res already sent).
 */
const validateUserRecord = async (
  userId: string,
  tokenVersion?: number
): Promise<{ deletedAt: Date | null; tokenVersion: number | null } | null> => {
  const userRecord = await prisma.users.findUnique({
    where: { id: userId },
    select: { deletedAt: true, tokenVersion: true }
  });

  if (!userRecord || userRecord.deletedAt) {
    return null;
  }

  // 强制要求 tokenVersion，禁止无 tokenVersion 的 legacy Token 绕过密码修改/吊销失效
  if (typeof tokenVersion !== 'number'
    || (userRecord.tokenVersion ?? 0) !== tokenVersion) {
    return null;
  }

  return userRecord;
};

/**
 * Silent refresh：签发新 token 对并做会话轮换（安全审计 M2）。
 * 返回轮换判定：
 * - 'rotated'：轮换完成并已写入新 Cookie，调用方可继续；
 * - 'concurrent'（#116 方案 A）：出示的是容忍窗内的上一代令牌（并发双刷新落败方）——
 *   另一方已完成轮换，本请求不清、不覆盖 Cookie，直接以现有有效会话继续；
 * - 'reuse-detected' / 'unknown-token'：轮换失败，调用方必须 401 拒绝，不得放行请求。
 */
const issueAndSetTokens = async (
  res: Response,
  oldRefreshToken: string,
  userId: string,
  name: string,
  tokenVersion: number,
  sessionId?: string
): Promise<RotateUserSessionResult> => {
  const accessToken = signAccessToken(userId, name, tokenVersion, sessionId);
  const refreshToken = signRefreshToken(userId, tokenVersion, sessionId);
  const rotation = await rotateUserSession(oldRefreshToken, refreshToken, { userId, tokenVersion });
  if (rotation === 'rotated') {
    setAuthCookie(res, accessToken, 'user');
    setRefreshCookie(res, refreshToken);
  }
  return rotation;
};

const defaultGrantPolicy = projectionAccessPolicy({ denyAccessGrant: true });
const approvedGrantRequests = new WeakSet<Request>();

function authorizeProjectionGrant(
  req: Request,
  res: Response,
  next: NextFunction,
  policy: ReturnType<typeof projectionAccessPolicy>,
) {
  if (req.user?.projection?.grantSource !== 'access-grant'
    || (policy === defaultGrantPolicy && approvedGrantRequests.has(req))) {
    next();
    return;
  }
  policy(req, res, () => {
    approvedGrantRequests.add(req);
    next();
  });
}

const authenticate = async (
  req: Request,
  res: Response,
  next: NextFunction,
  expectedType: SessionTokenType,
  allowProjection: boolean,
  grantPolicy = defaultGrantPolicy
) => {
  try {
    if (req.user) {
      const alreadyAuthenticated = expectedType === 'admin'
        ? req.user.sessionType === 'admin'
        : req.user.sessionType === 'user'
          || req.user.sessionType === 'admin'
          || (allowProjection && req.user.projection?.active);
      if (alreadyAuthenticated) {
        authorizeProjectionGrant(req, res, next, grantPolicy);
        return;
      }
      return res.status(403).json({
        success: false,
        error: { message: '认证会话类型不匹配' }
      });
    }

    const projectionToken = typeof req.headers['x-projection-token'] === 'string'
      ? req.headers['x-projection-token']
      : undefined;

    if (projectionToken && allowProjection) {
      const projection = verifyProjectionToken(projectionToken);

      let accessGrantScope: string | undefined;
      let accessGrantDefinition: string | null = null;
      if (projection.grantSource === 'access-grant') {
        if (!projection.grantId) {
          return res.status(401).json({
            success: false,
            error: { message: '投影授权已失效' }
          });
        }

        const grant = await prisma.projection_access_grants.findUnique({
          where: { id: projection.grantId }
        });

        if (!grant || grant.userId !== projection.targetUserId || grant.revokedAt || grant.expiresAt.getTime() <= Date.now()) {
          return res.status(401).json({
            success: false,
            error: { message: '投影授权已失效' }
          });
        }

        accessGrantScope = grant.scope === 'full' ? 'full' : 'dashboard';
        accessGrantDefinition = grant.scopeDefinition;
        await prisma.projection_access_grants.update({
          where: { id: grant.id },
          data: {
            lastUsedAt: new Date(),
            lastUsedByAdminId: projection.issuedByAdminId,
            useCount: { increment: 1 }
          }
        });
      }

      req.user = {
        userId: projection.targetUserId,
        email: `${projection.targetUserId}@projection.local`,
        projection: {
          active: true,
          targetUserId: projection.targetUserId,
          sourceProfileId: projection.sourceProfileId || null,
          issuedByAdminId: projection.issuedByAdminId,
          grantSource: projection.grantSource || 'virtual-learner',
          grantId: projection.grantId || null,
          storyId: projection.storyId || null,
          virtualSessionId: projection.virtualSessionId || null,
          scope: accessGrantScope ?? projection.scope,
          scopeDefinition: projection.grantSource === 'access-grant'
            ? accessGrantDefinition
            : projection.scopeDefinition || null,
          capabilities: projection.capabilities || [],
          experimentId: projection.experimentId || null,
          runId: projection.runId || null,
        }
      };
      enforceSyntheticProjectionAccess(req, res, () => authorizeProjectionGrant(req, res, next, grantPolicy));
      return;
    }

    // ──── Admin path: single-token, no refresh needed ────
    if (expectedType === 'admin') {
      const token = resolveAuthToken(req, expectedType);
      if (!token) {
        return res.status(401).json({
          success: false,
          error: { message: '未提供认证Token', code: 'UNAUTHORIZED' }
        });
      }

      const decoded = verifySessionToken(token, expectedType) as JwtPayload;
      req.user = {
        userId: decoded.userId,
        email: decoded.email || '',
        isAdmin: true,
        sessionType: 'admin'
      };
      next();
      return;
    }

    // ──── User path: dual-token with silent refresh ────

    // 1. Try access token first
    const accessToken = resolveAuthToken(req, 'user');
    if (accessToken) {
      try {
        const decoded = verifyAccessToken(accessToken) as JwtPayload;
        const userRecord = await validateUserRecord(decoded.userId, decoded.tokenVersion);
        if (!userRecord) {
          return res.status(401).json({
            success: false,
            error: { message: '会话已失效，请重新登录', code: 'SESSION_INVALID' }
          });
        }

        // F-03：新签发的 access token 携带 sid（对应 user_sessions.id）。登出/管理员吊销该会话后
        // revokedAt 置位，这里 fail-closed 拒绝；其它设备各自会话行不受影响。旧 token 无 sid 时
        // 保持原有行为（兼容迁移期已签发凭证）。
        if (typeof decoded.sid === 'string' && decoded.sid) {
          const sessionActive = await isUserSessionActive(decoded.userId, decoded.sid, decoded.tokenVersion);
          if (!sessionActive) {
            return res.status(401).json({
              success: false,
              error: { message: '会话已失效，请重新登录', code: 'SESSION_INVALID' }
            });
          }
        }

        req.user = {
          userId: decoded.userId,
          email: decoded.email || '',
          isAdmin: false,
          sessionType: 'user'
        };
        next();
        return;
      } catch (atError: unknown) {
        const errorName = atError && typeof atError === 'object' && 'name' in atError
          ? (atError as { name?: unknown }).name
          : undefined;
        // Access token invalid/expired — fall through to try refresh token
        if (errorName !== 'TokenExpiredError' && errorName !== 'JsonWebTokenError') {
          throw atError;
        }
        // If access token expired, try silent refresh
        if (errorName !== 'TokenExpiredError') {
          return res.status(401).json({
            success: false,
            error: { message: '无效的Token', code: 'INVALID_TOKEN' }
          });
        }
      }
    }

    // 2. Access token missing/expired — try refresh token from cookie
    const refreshTokenCookie = resolveRefreshToken(req);
    if (!refreshTokenCookie) {
      return res.status(401).json({
        success: false,
        error: { message: '未提供认证Token', code: 'UNAUTHORIZED' }
      });
    }

    try {
      const refreshPayload = verifyRefreshToken(refreshTokenCookie);
      const userRecord = await validateUserRecord(
        refreshPayload.userId,
        refreshPayload.tokenVersion
      );

      if (!userRecord) {
        return res.status(401).json({
          success: false,
          error: { message: '会话已失效，请重新登录', code: 'SESSION_INVALID' }
        });
      }

      // Silent refresh: issue new access + refresh token pair with session rotation
      const rotation = await issueAndSetTokens(
        res,
        refreshTokenCookie,
        refreshPayload.userId,
        refreshPayload.name || '',
        refreshPayload.tokenVersion ?? 0,
        refreshPayload.sid
      );
      // #116 方案 A：'concurrent'（容忍窗内的上一代令牌 = 并发双刷新的落败方）不算失败——
      // 另一方已完成轮换，本响应不清也不覆盖 Cookie，请求按现有有效会话继续（下一步置 req.user）。
      if (rotation !== 'rotated' && rotation !== 'concurrent') {
        return res.status(401).json({
          success: false,
          error: { message: '会话已失效，请重新登录', code: 'SESSION_INVALID' }
        });
      }
      if (rotation === 'concurrent') {
        logger.warn('[auth] 并发双刷新落败（上一代令牌命中容忍窗）：不覆盖 Cookie，以现有会话继续请求', {
          userId: refreshPayload.userId,
        });
      }

      // Attach user to request
      req.user = {
        userId: refreshPayload.userId,
        email: refreshPayload.email || '',
        isAdmin: false,
        sessionType: 'user'
      };

      next();
      return;
    } catch {
      return res.status(401).json({
        success: false,
        error: { message: '会话已过期，请重新登录' }
      });
    }
  } catch (error: unknown) {
    /* 令牌类失败一律 401（2026-12-09 修）：原来只按 name 认 TokenExpiredError /
       JsonWebTokenError，`nbf` 在未来的 NotBeforeError 不匹配，落到末尾 500「认证失败」。
       2026-12-28：投影/合成 token 的 claim 校验也改用 JsonWebTokenError（classifyTokenError 归为 invalid），
       不再落到 500；capability 文案兜底保留兼容旧调用方。 */
    const kind = classifyTokenError(error);
    const errorMessage = error instanceof Error
      ? error.message
      : error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : String(error ?? '');
    if (kind === 'expired') {
      return res.status(401).json({
        success: false,
        error: { message: 'Token已过期' }
      });
    }

    if (kind === 'not_before') {
      return res.status(401).json({
        success: false,
        error: { message: 'Token尚未生效' }
      });
    }

    if (kind === 'invalid' || errorMessage.includes('capability')) {
      return res.status(401).json({
        success: false,
        error: { message: '无效的Token', code: 'INVALID_TOKEN' }
      });
    }

    logger.error('认证中间件错误:', error);
    return res.status(500).json({
      success: false,
      error: { message: '认证失败' }
    });
  }
};

/** 普通用户认证，同时允许显式的 Projection Header。 */
export const authMiddleware = async (req: Request, res: Response, next: NextFunction) => {
  return authenticate(req, res, next, 'user', true);
};

/** 显式授权 access-grant 的挂载点；子路由重复鉴权沿用该请求已通过的策略。 */
export const authWithProjectionGrant = (options: Parameters<typeof projectionAccessPolicy>[0] = {}) => {
  const policy = projectionAccessPolicy(options);
  return (req: Request, res: Response, next: NextFunction) =>
    authenticate(req, res, next, 'user', true, policy);
};

/** Admin Bearer Token 认证，不接受普通用户或 Projection Token。 */
export const adminAuthMiddleware = async (req: Request, res: Response, next: NextFunction) => {
  return authenticate(req, res, next, 'admin', false);
};
