// 认证服务
import bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'crypto';
import type { SignOptions } from 'jsonwebtoken';
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import {
  signSessionToken,
  verifySessionToken,
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
} from '../../utils/session-token';
import { getPasswordResetMailProvider } from './password-reset-mailer';
import { isLoginBlockedSyntheticUser } from '../../utils/test-account';
import { withTransaction } from '../../utils/with-transaction';
import { registerUserSession, revokeAllUserSessions, pruneUserSessions } from './user-session.service';

interface RegisterData {
  name: string;
  password: string;
}

interface LoginData {
  name: string;
  password: string;
}

interface JWTPayload {
  userId: string;
  name: string;
  tokenVersion?: number;
}

const INVALID_LOGIN_PASSWORD_HASH = '$2b$10$OAioDMuBkv4OiDj1OPaJse/r3xbZoGaxLWtBNBD6VSlBa5T4nwkdG';

export class InvalidCredentialsError extends Error {
  readonly status = 401;
  readonly code = 'INVALID_CREDENTIALS';

  constructor() {
    super('用户名或密码错误');
    this.name = 'InvalidCredentialsError';
  }
}

/** 注册时用户名已被占用：业务冲突，应以 409 返回（此前裸 Error 导致 500，与成功 201 形成枚举差异） */
export class UsernameTakenError extends Error {
  readonly status = 409;
  readonly code = 'USERNAME_TAKEN';

  constructor() {
    super('用户名已被使用');
    this.name = 'UsernameTakenError';
  }
}

/** 重置令牌无效/已过期 */
export class ResetTokenInvalidError extends Error {
  readonly status = 400;
  readonly code = 'RESET_TOKEN_INVALID';

  constructor() {
    super('重置链接无效或已过期');
    this.name = 'ResetTokenInvalidError';
  }
}

class AuthService {
  private JWT_EXPIRES_IN: SignOptions['expiresIn'] = (process.env.JWT_EXPIRES_IN || '7d') as SignOptions['expiresIn'];

  constructor() {
    if (!process.env.JWT_SECRET) {
      throw new Error('JWT_SECRET 未配置，请检查环境变量');
    }
  }

  // ──── Dual-token pair generation ────

  /** Issue a fresh access + refresh token pair for a user. */
  generateTokenPair(
    userId: string,
    name: string,
    tokenVersion: number,
    sessionId?: string
  ): { accessToken: string; refreshToken: string } {
    const accessToken = signAccessToken(userId, name, tokenVersion, sessionId);
    const refreshToken = signRefreshToken(userId, tokenVersion, sessionId);
    return { accessToken, refreshToken };
  }

  // 注册
  async register(data: RegisterData) {
    try {
      // 检查用户名是否已存在（使用 findFirst，因为 name 不是唯一字段）；软删账号不占用用户名
      const existingUser = await prisma.users.findFirst({
        where: { name: data.name, deletedAt: null }
      });

      if (existingUser) {
        throw new UsernameTakenError();
      }

      // 加密密码
      const hashedPassword = await bcrypt.hash(data.password, 10);

      // 创建用户（自动生成 email）；ID 用密码学随机 UUID，避免可预测/碰撞
      const userId = `user_${randomUUID()}`;
      // 软删账号不占用用户名（上方查重跳过 deletedAt），但其 email 仍占唯一索引——
      // 同名重注册会在 create 撞 P2002。被占用时用 UUID 片段做后缀，仍可读且唯一。
      const baseEmail = `${data.name}@wenflow.local`;
      const emailTaken = await prisma.users.findFirst({
        where: { email: baseEmail },
        select: { id: true },
      });
      const email = emailTaken
        ? `${data.name}.${userId.slice(5, 13)}@wenflow.local`
        : baseEmail;
      const user = await prisma.users.create({
        data: {
          id: userId,
          name: data.name,
          email,
          password: hashedPassword,
          // 注册即登录：与 login 一致记录最后登录时间，避免「注册后走完整流程」的用户页仍显示「从未」
          lastLoginAt: new Date(),
          updatedAt: new Date(),
        }
      });

      // 生成 JWT（F-03：预生成会话 id 并写入令牌 sid / user_sessions.id，登出可即时吊销 access）
      const sessionId = randomUUID();
      const { accessToken, refreshToken } = this.generateTokenPair(
        user.id,
        user.name,
        user.tokenVersion || 0,
        sessionId
      );
      await registerUserSession(user.id, refreshToken, user.tokenVersion || 0, sessionId);
      // 登录时机顺带惰性清理过期会话（不等待、失败内部自吞）
      void pruneUserSessions();

      logger.info(`新用户注册：${user.name}`);

      return {
        user: {
          id: user.id,
          name: user.name,
        },
        accessToken,
        refreshToken,
      };
    } catch (error) {
      logger.error('注册失败:', error);
      throw error;
    }
  }

  // 登录
  async login(data: LoginData) {
    try {
      // 查找用户（支持用户名或邮箱登录）；软删账号视为不存在，按普通凭据错误处理
      const user = await prisma.users.findFirst({
        where: {
          OR: [
            { name: data.name },
            { email: data.name }
          ],
          isAdmin: false,
          deletedAt: null
        }
      });

      // 未命中时也执行同等成本的密码校验，避免通过响应时序探测账号。
      const isTestAccount = user ? isLoginBlockedSyntheticUser(user) : false;
      const isValidPassword = await bcrypt.compare(
        data.password,
        user?.password || INVALID_LOGIN_PASSWORD_HASH
      );

      // 测试/审计账号（qa_audit_/e2e_/@test.local 等命名约定）不允许登录用户侧：
      // 与 admin 侧真实账号口径同源识别（utils/test-account.ts），返回与凭据错误一致的 401，防枚举。
      if (!user || !isValidPassword || isTestAccount) {
        // 2026-10-22（机械过滤审计 P2）：名单拒绝与密码错误对外同码（防枚举），但服务端
        // 日志必须区分——否则「管理员重置了测试账号密码、登录仍 401」会被当密码错排查
        // （#117 两例 + 2026-10-22 t8ux 实测）。不落密码。
        if (user && isTestAccount && isValidPassword) {
          logger.warn('[auth] 登录被测试账号名单拒绝（非密码错误）', {
            userId: user.id,
            email: user.email,
            name: String(user.name || '').slice(0, 64),
          });
        }
        throw new InvalidCredentialsError();
      }

      // 更新最后登录时间
      await prisma.users.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() }
      });

      // 生成 JWT（携带 tokenVersion 供改密/重置吊销；F-03：同带 sid 绑定当前 user_sessions 行，登出可吊销 access）
      const sessionId = randomUUID();
      const { accessToken, refreshToken } = this.generateTokenPair(
        user.id,
        user.name,
        user.tokenVersion || 0,
        sessionId
      );
      await registerUserSession(user.id, refreshToken, user.tokenVersion || 0, sessionId);
      // 登录时机顺带惰性清理过期会话（不等待、失败内部自吞）
      void pruneUserSessions();

      logger.info(`用户登录：${user.name}`);

      return {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
        },
        accessToken,
        refreshToken,
      };
    } catch (error) {
      logger.error('登录失败:', error);
      throw error;
    }
  }

  // 修改密码（需验证当前密码）
  async changePassword(userId: string, oldPassword: string, newPassword: string) {
    // 软删账号不允许修改密码，按凭据错误处理
    const user = await prisma.users.findFirst({
      where: { id: userId, deletedAt: null }
    });

    // 与登录同等的常量时间比较，避免通过响应时序探测
    const isValidPassword = await bcrypt.compare(
      oldPassword,
      user?.password || INVALID_LOGIN_PASSWORD_HASH
    );
    if (!user || !isValidPassword) {
      throw new InvalidCredentialsError();
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    // 改密即递增 tokenVersion：此前签发的所有旧 JWT 立即失效（吊销机制）
    await prisma.users.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        tokenVersion: { increment: 1 },
        updatedAt: new Date()
      }
    });
    // 同步吊销该用户全部会话（安全审计 M2：tokenVersion 之外对无版本存量令牌的兜底）
    await revokeAllUserSessions(user.id);

    logger.info(`用户修改密码：${user.name}`);
  }

  // 验证 Token
  async verifyToken(token: string) {
    try {
      // 显式指定允许的算法，防止算法混淆攻击
      const decoded = verifySessionToken(token, 'user') as JWTPayload;

      // 查找用户；软删账号视为不存在，令牌立即失效
      const user = await prisma.users.findFirst({
        where: { id: decoded.userId, deletedAt: null }
      });

      // 测试/审计账号的存量会话一并失效（与登录拒绝同源识别），用户侧不再展示测试账号
      if (!user || isLoginBlockedSyntheticUser(user)) {
        throw new Error('用户不存在');
      }

      // 与 authMiddleware 同口径：tokenVersion 是改密/重置后的主吊销手段。
      // 旧实现只验签名与 deletedAt，改密后的旧 JWT 仍会被 /verify 判为有效。
      // 同时拒绝无 tokenVersion 的 legacy 令牌（否则可绕过密码修改失效）。
      if (typeof decoded.tokenVersion !== 'number'
        || (user.tokenVersion ?? 0) !== decoded.tokenVersion) {
        throw new Error('Token 版本已失效');
      }

      return {
        id: user.id,
        email: user.email,
        name: user.name,
      };
    } catch (error) {
      logger.error('Token 验证失败:', error);
      throw new Error('无效的 Token');
    }
  }

  /**
   * 刷新会话用：按 id 读取用户的 tokenVersion 与软删标记。
   * 只负责取数，401 判定由调用方（路由）保持。
   */
  async findRefreshSessionUser(userId: string) {
    return prisma.users.findUnique({
      where: { id: userId },
      select: { id: true, name: true, deletedAt: true, tokenVersion: true }
    });
  }

  /**
   * 查询用户是否为管理员（仅服务端身份的调试可见性判定等场景）。
   * 查询失败返回 null，与既有 `.catch(() => null)` 语义一致。
   */
  async isUserAdmin(userId: string): Promise<boolean | null> {
    try {
      const operator = await prisma.users.findUnique({
        where: { id: userId },
        select: { isAdmin: true }
      });
      return operator ? operator.isAdmin === true : false;
    } catch {
      return null;
    }
  }

  // 生成旧版单 token（保留供 verifyToken 等场景使用）
  private generateToken(payload: JWTPayload): string {
    return signSessionToken(payload, 'user', this.JWT_EXPIRES_IN);
  }

  // 忘记密码：生成一次性重置令牌（tokenHash 落库，明文仅经 provider 发送）
  // 统一响应防枚举：无论用户名是否存在均返回成功
  async requestPasswordReset(name: string): Promise<void> {
    const user = await prisma.users.findFirst({
      where: { name, deletedAt: null }
    });
    if (!user) {
      return;
    }

    const configuredOrigin = process.env.FRONTEND_URL?.trim() || process.env.FRONTEND_BASE_URL?.trim();
    const resetUrl = new URL('/reset-password', configuredOrigin || 'http://localhost:5173');
    if (!['http:', 'https:'].includes(resetUrl.protocol) || resetUrl.username || resetUrl.password) {
      throw new Error('FRONTEND_URL 必须为有效的 HTTP(S) 地址');
    }

    // 使该用户既有未使用重置令牌全部失效
    await prisma.password_reset_tokens.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() }
    });

    const token = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

    await prisma.password_reset_tokens.create({
      data: { userId: user.id, tokenHash, expiresAt }
    });

    resetUrl.searchParams.set('token', token);
    await getPasswordResetMailProvider().sendPasswordReset({
      toName: user.name,
      resetUrl: resetUrl.href,
      expiresInMinutes: Math.round(RESET_TOKEN_TTL_MS / 60000)
    });

    logger.info(`用户申请密码重置：${user.name}`);
  }

  // 重置密码：校验令牌有效后更新密码并递增 tokenVersion（吊销全部旧 JWT）
  async resetPassword(token: string, newPassword: string): Promise<void> {
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const record = await prisma.password_reset_tokens.findFirst({
      where: { tokenHash, usedAt: null, expiresAt: { gt: new Date() } }
    });
    if (!record) {
      throw new ResetTokenInvalidError();
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await withTransaction(async (tx) => {
      // 一次性令牌必须原子占用：先按 usedAt IS NULL 条件更新，抢占失败就整笔回滚。
      // 旧实现先 findFirst 再按 id 无条件写 usedAt，两个并发请求可同时通过校验
      // （后写覆盖密码，同一链接实际被复用）。
      const claimed = await tx.password_reset_tokens.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: new Date() }
      });
      if (claimed.count !== 1) {
        throw new ResetTokenInvalidError();
      }
      await tx.users.update({
        where: { id: record.userId },
        data: {
          password: hashedPassword,
          tokenVersion: { increment: 1 },
          updatedAt: new Date()
        }
      });
    }, { label: 'auth.resetPassword' });
    // 同步吊销该用户全部会话（安全审计 M2，与 changePassword 同策略）
    await revokeAllUserSessions(record.userId);

    logger.info(`用户通过重置链接修改密码：${record.userId}`);
  }
}

// 重置令牌有效期：30 分钟
const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;

export default new AuthService();
