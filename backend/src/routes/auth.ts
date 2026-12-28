// 认证路由
import express from 'express';
import { z } from 'zod';
import { loginRequestSchema, registerRequestSchema } from '@wenflow/contracts/schemas';
import { validateBody } from '../core/validation';
import { AppError, BadRequestError, UnauthorizedError, ValidationError } from '../core/app-error';
import authService, { InvalidCredentialsError, ResetTokenInvalidError, UsernameTakenError } from '../services/auth/auth.service';
import { getPlatformSettings } from '../services/platform/platform-settings.service';
import { loginRateLimitMiddleware, recordLoginAttempt } from '../middleware/login-rate-limit.middleware';
import { authMiddleware } from '../middleware/auth.middleware';
import {
  setAuthCookie,
  clearAuthCookie,
  setRefreshCookie,
  clearRefreshCookie,
  resolveRefreshToken,
  resolveAuthToken,
  THIRTY_DAYS_MS,
} from '../utils/auth-cookie';
import { verifyRefreshToken, verifyAccessToken, classifyTokenError } from '../utils/session-token';
import { rotateUserSession, revokeUserSessionByToken, revokeUserSessionById } from '../services/auth/user-session.service';
import { logger } from '../utils/logger';
import {
  registerQuotaService,
  resolveIpDailyQuota,
  IpRegisterQuotaExceededError,
  DEFAULT_IP_DAILY_QUOTA,
} from '../services/auth/register-quota.service';
import { isPasswordResetMailDeliveryAvailable } from '../services/auth/password-reset-mailer';

const router = express.Router();

interface ZodValidationErrorLike {
  name: 'ZodError';
  issues?: Array<{ message?: string }>;
}

function isZodValidationError(error: unknown): error is ZodValidationErrorLike {
  return Boolean(error && typeof error === 'object' && (error as { name?: unknown }).name === 'ZodError');
}

// ---- 注册治理（R6）：每日注册数量上限（Admin 后台热控开关，默认关；后台开关关闭时旧 env 仍作为兜底） ----
const IP_DAILY_QUOTA_FROM_ENV = resolveIpDailyQuota(process.env.REGISTER_IP_DAILY_QUOTA);

// ---- 注册限速（G1）：注册为公开端点，按 IP 维度限速，缓解用户名枚举扫描与批量注册 ----
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const REGISTER_MAX_ATTEMPTS = 10;
const registerAttemptsByIp: Map<string, Date[]> = new Map();

// 惰性清理：过期条目读取时过滤，另加周期性整体清扫，防止 Map 只增不减导致缓慢内存膨胀
const sweepTimestampMap = (map: Map<string, Date[]>, windowMs: number, now: number) => {
  for (const [key, timestamps] of map) {
    const active = timestamps.filter((timestamp) => now - timestamp.getTime() < windowMs);
    if (active.length === 0) map.delete(key);
    else if (active.length !== timestamps.length) map.set(key, active);
  }
};
let registerSweepAt = 0;

const isRegisterRateLimited = (ip: string): number => {
  const now = Date.now();
  if (now - registerSweepAt > 5 * 60 * 1000) {
    registerSweepAt = now;
    sweepTimestampMap(registerAttemptsByIp, REGISTER_WINDOW_MS, now);
  }
  const attempts = (registerAttemptsByIp.get(ip) || []).filter(
    (timestamp) => now - timestamp.getTime() < REGISTER_WINDOW_MS
  );
  registerAttemptsByIp.set(ip, attempts);

  if (attempts.length >= REGISTER_MAX_ATTEMPTS) {
    const last = attempts[attempts.length - 1];
    return Math.max(1, Math.ceil((REGISTER_WINDOW_MS - (now - last.getTime())) / 1000));
  }

  return 0;
};

const recordRegisterAttempt = (ip: string, success: boolean) => {
  if (success) {
    registerAttemptsByIp.delete(ip);
    return;
  }

  const attempts = registerAttemptsByIp.get(ip) || [];
  attempts.push(new Date());
  registerAttemptsByIp.set(ip, attempts);
};

// ---- 通用端点限速（按 IP）：change-password / verify 等敏感端点防暴力与滥用 ----
function createIpLimiter(maxAttempts: number, windowMs: number) {
  const attemptsByIp = new Map<string, Date[]>();
  let lastSweepAt = 0;

  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    // 仅信任 req.ip（trust proxy 已按部署配置），不回退可被伪造的 x-forwarded-for
    const ip = (req.ip || 'unknown').toString();
    const now = Date.now();
    if (now - lastSweepAt > 5 * 60 * 1000) {
      lastSweepAt = now;
      sweepTimestampMap(attemptsByIp, windowMs, now);
    }
    const attempts = (attemptsByIp.get(ip) || []).filter(
      (timestamp) => now - timestamp.getTime() < windowMs
    );
    attemptsByIp.set(ip, attempts);

    if (attempts.length >= maxAttempts) {
      const last = attempts[attempts.length - 1];
      const remainingSeconds = Math.max(1, Math.ceil((windowMs - (now - last.getTime())) / 1000));
      return res.status(429).json({
        success: false,
        error: {
          message: `操作过于频繁，请 ${remainingSeconds} 秒后重试`,
          code: 'RATE_LIMITED',
          status: 429
        }
      });
    }

    attempts.push(new Date());
    attemptsByIp.set(ip, attempts);
    next();
  };
}

// 改密 30 次/小时/IP；verify 120 次/小时/IP
const changePasswordLimiter = createIpLimiter(30, 60 * 60 * 1000);
const verifyLimiter = createIpLimiter(120, 60 * 60 * 1000);
// 忘记密码 10 次/小时/IP（防枚举扫描）；重置 20 次/小时/IP
const forgotPasswordLimiter = createIpLimiter(10, 60 * 60 * 1000);
const resetPasswordLimiter = createIpLimiter(20, 60 * 60 * 1000);

// 注册状态（公开）
router.get('/registration-status', async (req, res, next) => {
  try {
    const settings = await getPlatformSettings();
    // 配额在平台开关启用时用后台配置；开关关闭时若启动 env>0 仍按 env 兜底，否则 0=不限制；注册页仅在 >0 时展示提示
    const quotaEnabled = settings.registerIpQuotaEnabled === true;
    const effectiveQuota = quotaEnabled
      ? (settings.registerIpDailyQuota ?? DEFAULT_IP_DAILY_QUOTA)
      : (IP_DAILY_QUOTA_FROM_ENV > 0 ? IP_DAILY_QUOTA_FROM_ENV : 0);
    /* 2026-10-27 能力探针退役：原先「核心学习能力不可用 → 注册临时关闭」那道闸门
       由探针快照驱动，探针删掉后没有可信来源，闸门一并撤除。注册只受管理员开关与
       IP 配额约束。temporaryUnavailable 字段保留恒 false：注册页与访问控制页都在读它，
       直接删字段会让「暂时不可用」的旧缓存文案失去判别依据。 */
    res.status(200).json({
      success: true,
      data: {
        registrationEnabled: settings.registrationEnabled,
        configuredRegistrationEnabled: settings.registrationEnabled,
        temporaryUnavailable: false,
        maxAccountsPerIpPerDay: effectiveQuota
      }
    });
  } catch (error) {
    next(error);
  }
});

// 验证 schema：认证域契约统一由 @wenflow/contracts 提供（前端同步引用同一份字段定义）
const registerSchema = registerRequestSchema;
const loginSchema = loginRequestSchema;

// 注册
router.post('/register', validateBody(registerSchema), async (req, res, next) => {
  let clientIP = 'unknown';

  try {
    const settings = await getPlatformSettings();
    if (!settings.registrationEnabled) {
      return next(new AppError('平台注册已关闭，请联系管理员', { status: 403, code: 'REGISTRATION_DISABLED' }));
    }

    // 注册限速：防止用户名枚举与批量注册（G1）
    clientIP = (req.ip || 'unknown').toString();
    const remainingSeconds = isRegisterRateLimited(clientIP);
    if (remainingSeconds > 0) {
      return res.status(429).json({
        success: false,
        error: {
          message: `注册尝试过于频繁，请 ${remainingSeconds} 秒后重试`,
          code: 'REGISTER_RATE_LIMITED',
          status: 429
        }
      });
    }

    // 注册治理（R6）：单 IP 每日注册数量上限（Admin 后台开关，默认关；
    // 开关开启时用后台配置，关闭时若启动 env REGISTER_IP_DAILY_QUOTA > 0 仍按 env 兜底，否则不限制）
    // 与 /registration-status 同口径：平台未显式配置 = 默认关；后台显式关闭时 env 仍会兜底。
    // 旧实现用 `!== false`，未配置时反而默认开启，和状态页/注释自相矛盾。
    const registerQuotaEnabled = settings.registerIpQuotaEnabled === true;
    const dailyQuota = settings.registerIpDailyQuota ?? DEFAULT_IP_DAILY_QUOTA;
    const effectiveQuota = registerQuotaEnabled ? dailyQuota : (IP_DAILY_QUOTA_FROM_ENV > 0 ? IP_DAILY_QUOTA_FROM_ENV : 0);
    try {
      await registerQuotaService.assertWithinDailyQuota(clientIP, effectiveQuota);
    } catch (error) {
      if (error instanceof IpRegisterQuotaExceededError) {
        return res.status(429).json({
          success: false,
          error: {
            message: error.message,
            code: error.code,
            status: error.status,
            retryAfterHours: error.retryAfterHours
          }
        });
      }
      throw error;
    }

    // 验证请求数据
    const data = req.body as { name: string; password: string; remember?: boolean };

    // 调用服务
    const result = await authService.register(data);

    recordRegisterAttempt(clientIP, true);

    // 落库本次成功注册（配额累计；失败仅告警不阻断）
    await registerQuotaService.recordSuccessfulRegistration(clientIP, data.name);

    // 同步写入 HttpOnly Cookie（双 token：accessToken + refreshToken）
    const { accessToken, refreshToken, ...safeResult } = result;
    const remember = data.remember === true;
    setAuthCookie(res, accessToken, 'user');
    setRefreshCookie(res, refreshToken, remember ? THIRTY_DAYS_MS : null);

    res.status(201).json({
      success: true,
      data: safeResult
    });
  } catch (error) {
    if (isZodValidationError(error)) {
      return next(new ValidationError(error.issues?.[0]?.message || '数据验证失败', error.issues));
    }

    // 用户名冲突以 409 返回（统一业务错误码，消除 500/201 的枚举差异）
    if (error instanceof UsernameTakenError) {
      return next(new AppError(error.message, { status: 409, code: error.code }));
    }

    recordRegisterAttempt(clientIP, false);
    next(error);
  }
});

// 登录
router.post('/login', loginRateLimitMiddleware, validateBody(loginSchema), async (req, res, next) => {
  let loginName: string | undefined;

  try {
    // 验证请求数据
    const data = req.body as { name: string; password: string; remember?: boolean };
    loginName = data.name;
    const clientIP = req.ip || 'unknown';

    // 调用服务
    const result = await authService.login(data);

    recordLoginAttempt(data.name, clientIP.toString(), true, 'user', 'ok');

    // 同步写入 HttpOnly Cookie（双 token：accessToken + refreshToken）
    const { accessToken, refreshToken, ...safeResult } = result;
    const remember = data.remember === true;
    setAuthCookie(res, accessToken, 'user');
    setRefreshCookie(res, refreshToken, remember ? THIRTY_DAYS_MS : null);

    res.status(200).json({
      success: true,
      data: safeResult
    });
  } catch (error) {
    if (isZodValidationError(error)) {
      return next(new ValidationError(error.issues?.[0]?.message || '数据验证失败', error.issues));
    }

    if (error instanceof InvalidCredentialsError && loginName) {
      const clientIP = req.ip || 'unknown';
      recordLoginAttempt(loginName, clientIP.toString(), false, 'user', 'invalid_credentials');
      return next(new AppError('用户名或密码错误', { status: error.status, code: error.code }));
    }

    next(error);
  }
});

// 登出：服务端吊销会话（安全审计 M2）+ 清除 HttpOnly 认证 Cookie + Refresh Token Cookie
router.post('/logout', async (req, res) => {
  // 吊销当前设备的会话登记：被盗 refresh token 在登出后即刻失效（此前仅清 Cookie，token 最长 30 天仍可用）
  const refreshTokenCookie = resolveRefreshToken(req);
  if (refreshTokenCookie) {
    await revokeUserSessionByToken(refreshTokenCookie);
  }
  // F-03：登出请求也携带 access 时按 sid 一并吊销当前会话（覆盖只带 access、refresh 已过期的客户端）。
  // 只吊销该 access 绑定的单设备会话，不影响同用户其它设备；无效/过期 access 静默忽略。
  const accessTokenForLogout = resolveAuthToken(req, 'user');
  if (accessTokenForLogout) {
    try {
      const accessPayload = verifyAccessToken(accessTokenForLogout);
      if (typeof accessPayload.sid === 'string' && accessPayload.sid) {
        await revokeUserSessionById(accessPayload.sid, accessPayload.userId);
      }
    } catch {
      /* 过期/无效 access 不影响登出；refresh 吊销与清 Cookie 照常 */
    }
  }
  clearAuthCookie(res, 'user');
  clearRefreshCookie(res);
  res.status(200).json({
    success: true,
    data: { message: '已退出登录' }
  });
});

// 刷新令牌：验证 refresh token，签发新的 access + refresh token pair（rotation）
/**
 * #116 掉登录排查埋点：刷新失败时记录**可定位信息**，不记录任何令牌值。
 * - hasRefreshCookie：请求里到底有没有 refresh cookie（区分「没带」与「带了但无效」）；
 * - cookieNames：只记名字，便于发现代理/域名把 cookie 吃掉或改名；
 * - origin / forwardedProto / ua / ip：区分跨域、HTTPS 终止与多实例来源。
 */
function refreshDiagnostics(req: express.Request): Record<string, unknown> {
  const raw = String(req?.headers?.cookie || '');
  const names = raw.split(';').map((part: string) => part.split('=')[0].trim()).filter(Boolean);
  return {
    hasRefreshCookie: Boolean(resolveRefreshToken(req)),
    cookieNames: names,
    origin: req?.headers?.origin || null,
    forwardedProto: req?.headers?.['x-forwarded-proto'] || null,
    userAgent: String(req?.headers?.['user-agent'] || '').slice(0, 120) || null,
    ip: req?.ip || null,
  };
}

function logRefreshFailure(req: express.Request, reason: string, extra: Record<string, unknown> = {}): void {
  logger.warn('[auth.refresh] 刷新失败', { reason, ...refreshDiagnostics(req), ...extra });
}

router.post('/refresh', async (req, res, next) => {
  try {
    const refreshTokenCookie = resolveRefreshToken(req);
    if (!refreshTokenCookie) {
      logRefreshFailure(req, 'cookie_missing');
      return next(new AppError('未提供刷新令牌', { status: 401, code: 'REFRESH_COOKIE_MISSING' }));
    }

    // 验证 refresh token
    const payload = verifyRefreshToken(refreshTokenCookie);

    // 查找用户，校验 tokenVersion 与未被软删
    const userRecord = await authService.findRefreshSessionUser(payload.userId);

    if (!userRecord || userRecord.deletedAt) {
      logRefreshFailure(req, 'user_invalid', { userId: payload.userId });
      return next(new AppError('会话已失效，请重新登录', { status: 401, code: 'REFRESH_USER_INVALID' }));
    }

    if (typeof payload.tokenVersion !== 'number'
      || (userRecord.tokenVersion ?? 0) !== payload.tokenVersion) {
      logRefreshFailure(req, 'token_version_mismatch', {
        userId: userRecord.id,
        tokenVersion: payload.tokenVersion,
        currentVersion: userRecord.tokenVersion ?? 0,
      });
      return next(new AppError('会话已失效，请重新登录', { status: 401, code: 'REFRESH_TOKEN_VERSION_MISMATCH' }));
    }

    // 签发新的 token pair（rotation）
    // F-03：轮换沿用原会话 sid（refresh payload 携带；修复前旧 refresh 无 sid 时保持无 sid 兼容路径）
    const { accessToken, refreshToken: newRefreshToken } = authService.generateTokenPair(
      userRecord.id,
      userRecord.name,
      userRecord.tokenVersion ?? 0,
      payload.sid
    );

    // 会话轮换（安全审计 M2）：旧令牌登记换新 + 重用检测。
    // #116 方案 A：'concurrent'（容忍窗内的上一代令牌 = 并发双刷新落败方）按成功语义返回，
    // 但本响应既不设置也不清除任何 Cookie——本请求签发的 token 对未登记（若写入，下次刷新
    // 会按 unknown-token fail-closed），清除则会把并发赢家刚写入的新 Cookie 抹掉。
    const rotation = await rotateUserSession(refreshTokenCookie, newRefreshToken, {
      userId: userRecord.id,
      tokenVersion: userRecord.tokenVersion ?? 0
    });
    if (rotation === 'concurrent') {
      logger.info('[auth.refresh] 并发轮换落败方按成功返回（不写 Cookie）', {
        userId: userRecord.id,
        ...refreshDiagnostics(req),
      });
      return res.status(200).json({
        success: true,
        data: { message: '令牌已刷新' }
      });
    }
    // 其余非 rotated 一律拒绝并清 Cookie，
    // 不给「已轮换/未登记的旧令牌」继续换新的机会
    if (rotation !== 'rotated') {
      logRefreshFailure(req, `rotation_${rotation}`, { userId: userRecord.id });
      clearAuthCookie(res, 'user');
      clearRefreshCookie(res);
      return next(new AppError(
        rotation === 'reuse-detected'
          ? '检测到会话异常，请重新登录'
          : '会话已失效，请重新登录',
        {
          status: 401,
          code: rotation === 'reuse-detected' ? 'REFRESH_REUSE_DETECTED' : 'REFRESH_ROTATION_REJECTED',
          details: { rotation }
        }
      ));
    }

    // 设置新 cookies
    setAuthCookie(res, accessToken, 'user');
    setRefreshCookie(res, newRefreshToken);

    res.status(200).json({
      success: true,
      data: { message: '令牌已刷新' }
    });
  } catch (error) {
    /* 按错误类分类，不只认 TokenExpiredError / JsonWebTokenError 两个 name
       （2026-12-09：`nbf` 在未来的 NotBeforeError 会被漏成 500）。 */
    const kind = classifyTokenError(error);
    if (kind === 'expired') {
      logRefreshFailure(req, 'token_expired', { expiredAt: (error as { expiredAt?: unknown } | null)?.expiredAt || null });
      return next(new AppError('刷新令牌已过期，请重新登录', { status: 401, code: 'REFRESH_TOKEN_EXPIRED' }));
    }
    if (kind === 'not_before' || kind === 'invalid') {
      logRefreshFailure(req, 'token_invalid', { error: String(error instanceof Error ? error.message : '').slice(0, 120) });
      return next(new AppError('无效的刷新令牌', { status: 401, code: 'REFRESH_TOKEN_INVALID' }));
    }
    logger.error('刷新令牌失败:', error);
    next(error);
  }
});

// 修改密码（登录态，需验证当前密码）
const changePasswordSchema = z.object({
  oldPassword: z.string().min(1, '当前密码不能为空'),
  newPassword: z.string()
    .min(8, '新密码至少 8 位')
    .regex(/[a-zA-Z]/, '新密码必须包含字母')
    .regex(/[0-9]/, '新密码必须包含数字'),
});

/** 验证 token：空令牌在入口就 400，不再把任意 body 带进 service。 */
const verifyBodySchema = z.object({
  token: z.string().trim().min(1, 'Token 不能为空').max(4096, 'Token 过长'),
});

/** 忘记密码：用户名必填、去空白、限长（防枚举扫描与超长输入）。 */
const forgotPasswordBodySchema = z.object({
  name: z.string().trim().min(1, '请输入正确的用户名').max(64, '请输入正确的用户名'),
});

/** 重置密码：一次性令牌 + 与改密同口径的新密码规则。 */
const resetPasswordBodySchema = z.object({
  token: z.string().trim().min(1, '重置令牌不能为空').max(4096, '重置令牌过长'),
  newPassword: changePasswordSchema.shape.newPassword,
});

router.post('/change-password', authMiddleware, changePasswordLimiter, async (req: express.Request, res, next) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      throw new UnauthorizedError('未登录');
    }

    const data = changePasswordSchema.parse(req.body);
    await authService.changePassword(userId, data.oldPassword, data.newPassword);

    res.status(200).json({
      success: true,
      data: { message: '密码已更新' }
    });
  } catch (error) {
    if (isZodValidationError(error)) {
      return next(new ValidationError(error.issues?.[0]?.message || '数据验证失败', error.issues));
    }
    if (error instanceof InvalidCredentialsError) {
      // 注意：这里不能返回 401——前端拦截器会把任何 401 当作会话失效强制登出。
      // 当前密码错误是业务校验失败，用 400 表达。
      return next(new AppError('当前密码不正确', { status: 400, code: 'PASSWORD_MISMATCH' }));
    }
    next(error);
  }
});

// 验证 Token (protected endpoint)
router.post('/verify', verifyLimiter, validateBody(verifyBodySchema), async (req, res, next) => {
  try {
    const { token } = req.body;

    if (!token) {
      throw new BadRequestError('Token 不能为空');
    }

    const user = await authService.verifyToken(token);

    res.status(200).json({
      success: true,
      data: { user }
    });
  } catch (error) {
    next(error);
  }
});

// 忘记密码：提交用户名，若存在则生成重置令牌并发送（统一响应防枚举）
router.post('/forgot-password', forgotPasswordLimiter, validateBody(forgotPasswordBodySchema), async (req, res, next) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 64) {
      throw new BadRequestError('请输入正确的用户名');
    }

    await authService.requestPasswordReset(name);

    res.status(200).json({
      success: true,
      data: {
        message: '如果该用户名存在，重置链接已发送（当前开发环境请在后端日志中查看）',
        // 让前端区分“真的发了邮件”与“只生成了链接”；console provider 下不能承诺收信。
        mailDeliveryAvailable: isPasswordResetMailDeliveryAvailable(),
      }
    });
  } catch (error) {
    // 本 handler 自带兜底 500：业务错误必须原样交给全局处理器，不能被兜底改写成 500。
    if (error instanceof AppError) return next(error);
    logger.error('申请密码重置失败:', error);
    next(new AppError('申请密码重置失败，请稍后重试', { status: 500, expose: true }));
  }
});

// 重置密码：携带一次性令牌 + 新密码
router.post('/reset-password', resetPasswordLimiter, validateBody(resetPasswordBodySchema), async (req, res, next) => {
  try {
    const { token, newPassword } = req.body as z.infer<typeof resetPasswordBodySchema>;
    await authService.resetPassword(token, newPassword);

    res.status(200).json({
      success: true,
      data: { message: '密码已重置，请使用新密码登录' }
    });
  } catch (error) {
    // 本 handler 自带兜底 500：业务错误必须原样交给全局处理器，不能被兜底改写成 500。
    if (error instanceof AppError) return next(error);
    if (isZodValidationError(error)) {
      return next(new ValidationError('数据验证失败', error.issues));
    }
    if (error instanceof ResetTokenInvalidError) {
      return next(new AppError(error.message, { status: 400, code: error.code }));
    }
    logger.error('重置密码失败:', error);
    next(new AppError('重置密码失败，请稍后重试', { status: 500, expose: true }));
  }
});

export default router;
