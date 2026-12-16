import { randomUUID } from 'node:crypto';
import jwt, { JwtPayload, SignOptions } from 'jsonwebtoken';

export type SessionTokenType = 'user' | 'admin';
export type UserTokenType = 'access' | 'refresh';

export const SESSION_TOKEN_ISSUER = 'wenflow';
export const USER_TOKEN_AUDIENCE = 'wenflow:user';
export const ADMIN_TOKEN_AUDIENCE = 'wenflow:admin';

export const ACCESS_TOKEN_EXPIRES_IN = '30m' as const;
export const REFRESH_TOKEN_EXPIRES_IN = '30d' as const;

export interface SessionTokenPayload extends JwtPayload {
  userId: string;
  name?: string;
  email?: string;
  isAdmin?: boolean;
  type?: SessionTokenType;
  // Dual-token purpose: distinguishes access vs refresh tokens within the 'user' domain
  purpose?: UserTokenType;
  // P2 会话管理：签发时由调用方传入随机 UUID，用于 admin_sessions 表关联与吊销
  jti?: string;
  // 用户域令牌吊销版本：改密/管理员重置密码时递增，旧 token 校验不通过
  tokenVersion?: number;
  // F-03：用户域会话 ID（对应 user_sessions.id）。access token 带 sid 时，认证链会校验
  // 该会话未被登出/吊销；缺省为兼容修复前已签发的旧 token（无 sid 走旧路径）。
  sid?: string;
}

const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET 环境变量未配置');
  }
  return secret;
};

const getAudience = (type: SessionTokenType) => (
  type === 'admin' ? ADMIN_TOKEN_AUDIENCE : USER_TOKEN_AUDIENCE
);

export const signSessionToken = (
  payload: Omit<SessionTokenPayload, 'type'>,
  type: SessionTokenType,
  expiresIn: SignOptions['expiresIn']
): string => jwt.sign(
  { ...payload, type },
  getJwtSecret(),
  {
    algorithm: 'HS256',
    expiresIn,
    issuer: SESSION_TOKEN_ISSUER,
    audience: getAudience(type)
  }
);

const validateTokenDomain = (
  payload: SessionTokenPayload,
  expectedType: SessionTokenType,
  legacy: boolean
): SessionTokenPayload => {
  if (!payload.userId) {
    throw new jwt.JsonWebTokenError('JWT 缺少用户身份');
  }

  if (legacy) {
    const isLegacyAdmin = payload.isAdmin === true;
    if ((expectedType === 'admin') !== isLegacyAdmin) {
      throw new jwt.JsonWebTokenError('JWT 会话域不匹配');
    }
    return payload;
  }

  if (payload.type !== expectedType) {
    throw new jwt.JsonWebTokenError('JWT 会话域不匹配');
  }
  if (expectedType === 'admin' && payload.isAdmin !== true) {
    throw new jwt.JsonWebTokenError('JWT 管理员声明无效');
  }
  if (expectedType === 'user' && payload.isAdmin === true) {
    throw new jwt.JsonWebTokenError('JWT 用户声明无效');
  }

  return payload;
};

// legacy 兼容路径命中提示（每进程一次）：legacy Token 属迁移残留，提请重新登录换发新格式
let legacyTokenWarned = false;
const warnLegacyTokenUse = (): void => {
  if (legacyTokenWarned) return;
  legacyTokenWarned = true;
  console.warn('[session-token] 命中 legacy Token 兼容路径（无 iss/aud/type 的旧格式令牌）；请重新登录换发新格式 Token，legacy 支持后续将移除');
};

/**
 * Token 校验失败的分类（2026-12-09 修「过期会话打成 500」）。
 *
 * jsonwebtoken 的三个错误类都继承 JsonWebTokenError，但**只有** `name` 分别是
 * TokenExpiredError / NotBeforeError / JsonWebTokenError。此前各处写
 * `error.name === 'JsonWebTokenError'`，于是：
 *   - `nbf` 位于未来的 Token（NotBeforeError）不匹配，落到 catch 末尾的 500「认证失败」；
 *   - 调用方据此把「令牌还没生效」当成服务故障，重试也不会好。
 * 统一用 `instanceof` 判定，新增错误类不会再漏。
 *
 * 返回 'expired' | 'not_before' | 'invalid' | 'other'。
 * 'other' 才是不该被当成客户端凭据问题的异常（配置缺失等），仍应报 500。
 */
export type TokenFailureKind = 'expired' | 'not_before' | 'invalid' | 'other';

export const classifyTokenError = (error: unknown): TokenFailureKind => {
  if (error instanceof jwt.TokenExpiredError) return 'expired';
  if (error instanceof jwt.NotBeforeError) return 'not_before';
  // JsonWebTokenError 是上面两个的基类，必须最后判
  if (error instanceof jwt.JsonWebTokenError) return 'invalid';
  return 'other';
};

export const verifySessionToken = (
  token: string,
  expectedType: SessionTokenType
): SessionTokenPayload => {
  try {
    const payload = jwt.verify(token, getJwtSecret(), {
      algorithms: ['HS256'],
      issuer: SESSION_TOKEN_ISSUER,
      audience: getAudience(expectedType)
    }) as SessionTokenPayload;
    return validateTokenDomain(payload, expectedType, false);
  } catch (strictError) {
    const payload = jwt.verify(token, getJwtSecret(), {
      algorithms: ['HS256']
    }) as SessionTokenPayload;

    // 新格式 Token 不能通过旧格式兼容路径绕过 issuer/audience/type 校验。
    if (payload.type !== undefined || payload.iss !== undefined || payload.aud !== undefined) {
      throw strictError;
    }

    // 兼容路径收紧（安全审计 M4）：legacy Token 必须自带 exp。无过期声明的令牌会
    // "永不过期 + 无 jti 绕过 admin_sessions 吊销"地长期存活，一律拒绝。
    if (!payload.exp) {
      throw new jwt.TokenExpiredError('legacy Token 缺少 exp 声明，已拒绝', new Date(0));
    }
    warnLegacyTokenUse();

    return validateTokenDomain(payload, expectedType, true);
  }
};

// ──── Dual-token (Access + Refresh) helpers ────
// Uses `purpose` field to distinguish token purpose within the 'user' domain,
// so `type: 'user'` is preserved for domain validation.

/** Sign a short-lived access token (30 minutes). */
export const signAccessToken = (
  userId: string,
  name: string,
  tokenVersion: number,
  sessionId?: string
): string =>
  signSessionToken(
    { userId, name, tokenVersion, purpose: 'access', ...(sessionId ? { sid: sessionId } : {}) },
    'user',
    ACCESS_TOKEN_EXPIRES_IN
  );

/** Sign a long-lived refresh token (30 days).
 *  jti 每次签发必带随机值：payload 若只有 userId/tokenVersion/purpose，iat 以秒计，
 *  同用户同秒双签发（注册后立即登录、双设备同秒登录）会产出逐字节相同的 token，
 *  sha256 后撞 user_sessions.tokenHash 唯一约束（P2002 被登记侧吞掉 → 后签设备共享
 *  前一设备的会话行，登出/吊销互相影响）。部署从零验收 2026-10-09 P1 实证。 */
export const signRefreshToken = (
  userId: string,
  tokenVersion: number,
  sessionId?: string
): string =>
  signSessionToken(
    { userId, tokenVersion, purpose: 'refresh', jti: randomUUID(), ...(sessionId ? { sid: sessionId } : {}) },
    'user',
    REFRESH_TOKEN_EXPIRES_IN
  );

/** Verify an access token (purpose must be 'access'). */
export const verifyAccessToken = (token: string): SessionTokenPayload => {
  const payload = verifySessionToken(token, 'user');
  if (payload.purpose !== 'access') {
    // Allow legacy tokens without purpose field (backward compat during migration)
    if (payload.purpose !== undefined) {
      throw new jwt.JsonWebTokenError('Token 类型不匹配：需要 access token');
    }
  }
  return payload;
};

/** Verify a refresh token (purpose must be 'refresh'). */
export const verifyRefreshToken = (token: string): SessionTokenPayload => {
  const payload = verifySessionToken(token, 'user');
  if (payload.purpose !== 'refresh') {
    throw new jwt.JsonWebTokenError('Token 类型不匹配：需要 refresh token');
  }
  return payload;
};
