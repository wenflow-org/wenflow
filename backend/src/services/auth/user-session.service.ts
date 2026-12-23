// 用户会话（user_sessions）：refresh token 服务端登记 + 原地轮换 + 重用检测（安全审计 M2）
//
// 与 admin_sessions 的 jti 模式对齐，但按「每活跃设备一行、原地轮换」建模：
// - 登录/注册：登记新行（只存 sha256 摘要，拖库不可直接冒用）
// - 刷新轮换：tokenHash 换新、旧哈希挪入 previousTokenHash（乐观锁防并发双刷新互杀）
// - 重用检测：命中 previousTokenHash = 旧代令牌在轮换后被重放 → 吊销该会话；
//   查不到 = 未登记令牌（部署前签发/已清理/伪造）→ 刷新一律拒绝（fail-closed）
// - 登出：按令牌吊销当前会话；改密/重置：吊销该用户全部会话
import crypto from 'crypto';
import prisma from '../../config/database';
import { logger } from '../../utils/logger';

export type RotateUserSessionResult = 'rotated' | 'concurrent' | 'reuse-detected' | 'unknown-token';

// 与 session-token.ts 的 REFRESH_TOKEN_EXPIRES_IN ('30d') 对齐
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 并发轮换容忍窗（#116 方案 A，毫秒）：同浏览器并发请求同时触发静默刷新时，落败方
 * 出示的恰是刚被轮换掉的「上一代」令牌——此窗内判为并发双刷新（'concurrent'），不吊销会话。
 * 库内证据：真实账号 b88f4354 的 3 行会话恰在轮换后 94/197/827ms 被误吊销；60s 为跨请求
 * 重试与轻微时钟差留余量，同时把「上一代令牌可被继续接受」的放过面压到 1 分钟。
 * 窗内放过仅限「恰为上一代 + 该代 revokedAt 为空 + 归属一致 + 轮换时间可证明在窗内」；
 * 更旧代（无登记）/已吊销/超窗/时间缺失一律维持严格吊销（重放路径）。
 */
export const REFRESH_ROTATION_CONCURRENCY_WINDOW_MS = 60_000;

const hashRefreshToken = (token: string): string =>
  crypto.createHash('sha256').update(token).digest('hex');

export const refreshTokenExpiry = (): Date => new Date(Date.now() + REFRESH_TOKEN_TTL_MS);

/**
 * 登录/注册时登记新会话。失败仅告警不阻断登录——后续刷新会对未登记令牌
 * fail-closed 拒绝，宁可让用户重新登录，不给未登记凭证开门。
 */
export const registerUserSession = async (
  userId: string,
  refreshToken: string,
  tokenVersion: number,
  sessionId?: string
): Promise<void> => {
  try {
    await prisma.user_sessions.create({
      data: {
        // F-03：登录/注册时由 auth.service 预生成会话 id，并写入 access/refresh 的 sid 声明；
        // 未传时沿用数据库默认 uuid（兼容旧调用与测试）。
        ...(sessionId ? { id: sessionId } : {}),
        userId,
        tokenHash: hashRefreshToken(refreshToken),
        tokenVersion,
        expiresAt: refreshTokenExpiry(),
      }
    });
  } catch (error) {
    logger.error('[user-session] 会话登记失败（登录继续；该凭证后续刷新将被拒绝）:', error);
  }
};

/**
 * 刷新轮换：校验旧令牌的会话登记并原子换新。
 * - 'rotated'：正常轮换完成，调用方可以下发新 token 对
 * - 'concurrent'：出示的恰是刚被轮换掉的上一代令牌，且命中容忍窗（#116 方案 A）
 *   ——并发双刷新落败方（含乐观锁竞争落败：读到时仍是当前代、写入时已被赢家换走），
 *   会话未被吊销也未再轮换；调用方不得覆盖/清除 Cookie，以现有有效会话继续本次请求
 * - 'reuse-detected'：已轮换/已吊销令牌被重放（可能的盗用），会话已吊销，必须 401
 * - 'unknown-token'：无会话登记（部署前签发/伪造/更旧代已被覆盖），必须 401
 */
export const rotateUserSession = async (
  oldRefreshToken: string,
  newRefreshToken: string,
  opts: { userId: string; tokenVersion: number }
): Promise<RotateUserSessionResult> => {
  const oldHash = hashRefreshToken(oldRefreshToken);
  const newHash = hashRefreshToken(newRefreshToken);
  const now = new Date();

  // 1) 命中当前代 → 原地轮换。乐观锁（tokenHash=oldHash）保证并发双刷新只有一个赢家；
  //    落败方不在这里直接判 unknown-token——那会让它 401 + 清 Cookie 被踢回登录页（#116）。
  //    落败意味着赢家刚把旧哈希挪进 previousTokenHash，故继续走下面「上一代」判定：
  //    该行可证明在容忍窗内 → 'concurrent'，否则仍按严格路径吊销/拒绝。
  const current = await prisma.user_sessions.findUnique({ where: { tokenHash: oldHash } });
  if (current) {
    if (current.revokedAt) {
      return 'reuse-detected';
    }
    if (current.userId !== opts.userId) {
      await prisma.user_sessions.updateMany({
        where: { id: current.id },
        data: { revokedAt: now }
      });
      logger.warn('[user-session] 会话归属校验失败，已吊销', { rowUserId: current.userId, optsUserId: opts.userId });
      return 'reuse-detected';
    }
    const updated = await prisma.user_sessions.updateMany({
      where: { id: current.id, tokenHash: oldHash },
      data: {
        tokenHash: newHash,
        previousTokenHash: oldHash,
        rotatedAt: now,
        lastUsedAt: now,
        tokenVersion: opts.tokenVersion,
        expiresAt: refreshTokenExpiry(),
      }
    });
    if (updated.count === 1) {
      return 'rotated';
    }
    // 乐观锁落败：赢家已在本次读取与写入之间完成轮换，旧哈希此刻是它的 previousTokenHash。
    // 不返回，继续走步骤 2 的「上一代」判定（容忍窗内 → concurrent；无法证明 → reuse-detected）。
    logger.info('[user-session] 乐观锁竞争落败，按上一代令牌复核是否在并发容忍窗内', {
      userId: opts.userId,
      sessionId: current.id,
    });
  }

  // 2) 命中上一代 → 正常轮换后旧令牌又被出示：
  //    - 恰是上一代（该行 revokedAt 为空、归属一致、可证明轮换发生在容忍窗内）→ 'concurrent'
  //      （#116 方案 A）：同浏览器并发双刷新的落败方，不吊销会话，调用方保持现有 Cookie。
  //    - 更旧代（摘要已被后续轮换覆盖，不匹配任何行）在下一步按 unknown-token 拒绝；
  //      其余已吊销 / 超窗 / 轮换时间缺失 → 重放（典型盗用信号），吊销该会话。
  const predecessor = await prisma.user_sessions.findFirst({
    where: { previousTokenHash: oldHash }
  });
  if (predecessor) {
    const rotatedAt = predecessor.rotatedAt;
    const withinConcurrencyWindow = predecessor.revokedAt === null
      && predecessor.userId === opts.userId
      && rotatedAt !== null
      && rotatedAt !== undefined
      && Math.abs(now.getTime() - rotatedAt.getTime()) <= REFRESH_ROTATION_CONCURRENCY_WINDOW_MS;
    if (withinConcurrencyWindow) {
      logger.warn('[user-session] 上一代令牌在并发容忍窗内被出示（并发双刷新落败方），不吊销会话', {
        userId: predecessor.userId,
        rotatedAt,
      });
      return 'concurrent';
    }
    await prisma.user_sessions.updateMany({
      where: { id: predecessor.id, revokedAt: null },
      data: { revokedAt: now }
    });
    logger.warn('[user-session] 检测到已轮换 refresh token 被重放，已吊销该会话', { userId: predecessor.userId });
    return 'reuse-detected';
  }

  // 3) 未登记令牌：拒绝，维持「每个可用的 refresh token 都有会话行」不变量
  return 'unknown-token';
};

/**
 * F-03：access token 的会话有效性校验（仅对带 sid 的 access token 调用）。
 * 要求会话行存在、归属一致、未登出/未吊销、未过期，且 tokenVersion 与令牌一致。
 * 任何一项不满足都 fail-closed 返回 false。
 */
export const isUserSessionActive = async (
  userId: string,
  sessionId: string,
  tokenVersion?: number
): Promise<boolean> => {
  try {
    const session = await prisma.user_sessions.findUnique({
      where: { id: sessionId },
      select: { userId: true, revokedAt: true, expiresAt: true, tokenVersion: true },
    });
    if (!session) return false;
    if (session.userId !== userId || session.revokedAt !== null) return false;
    if (session.expiresAt.getTime() <= Date.now()) return false;
    if (typeof tokenVersion === 'number' && session.tokenVersion !== tokenVersion) return false;
    return true;
  } catch (error) {
    // 查询失败不放行：带 sid 的令牌在无法确认会话状态时按失效处理（调用方仍记录错误）。
    logger.error('[user-session] 校验会话有效性失败（按失效处理）:', error);
    return false;
  }
};

/** 登出：按 access sid 吊销当前会话（用于登出请求只带 access、无 refresh Cookie 时的兜底） */
export const revokeUserSessionById = async (sessionId: string, userId: string): Promise<void> => {
  try {
    await prisma.user_sessions.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() }
    });
  } catch (error) {
    logger.error('[user-session] 按会话 id 吊销失败:', error);
  }
};

/** 登出：按令牌吊销当前会话（未登记令牌静默跳过；失败不阻断登出） */
export const revokeUserSessionByToken = async (refreshToken: string): Promise<void> => {
  try {
    await prisma.user_sessions.updateMany({
      where: { tokenHash: hashRefreshToken(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() }
    });
  } catch (error) {
    logger.error('[user-session] 登出吊销会话失败:', error);
  }
};

/**
 * 改密/重置/管理员重置后吊销该用户全部会话。失败仅告警：tokenVersion 递增
 * 仍是主吊销手段（旧 JWT 在认证链即被拒），会话吊销是针对无 tokenVersion
 * 存量令牌的兜底与将来「会话管理」能力的地基。
 */
export const revokeAllUserSessions = async (userId: string): Promise<void> => {
  try {
    await prisma.user_sessions.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() }
    });
  } catch (error) {
    logger.error('[user-session] 吊销用户全部会话失败（tokenVersion 兜底仍生效）:', error);
  }
};

/** 惰性清理：过期/吊销满一周的行不再参与任何判定，登录时顺带清掉防膨胀 */
export const pruneUserSessions = async (): Promise<void> => {
  try {
    const now = Date.now();
    await prisma.user_sessions.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: new Date(now - 24 * 60 * 60 * 1000) } },
          { revokedAt: { lt: new Date(now - 7 * 24 * 60 * 60 * 1000) } },
        ]
      }
    });
  } catch (error) {
    logger.warn('[user-session] 过期会话清理失败（不影响主流程）:', error);
  }
};
