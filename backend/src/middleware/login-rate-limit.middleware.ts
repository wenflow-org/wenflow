import { Request, Response, NextFunction } from 'express';

// 延迟加载 prisma/logger：config/database 与 utils/logger 在模块求值期会触发 dotenv 加载，
// 若静态导入，dotenv 副作用会先于下方限速配置常量求值，把 .env 中的 LOGIN_* 复活并覆盖
// 测试注入的环境变量（jest.resetModules 后会重新求值）。运行期才加载真实依赖，互不干扰。
// eslint-disable-next-line @typescript-eslint/no-require-imports
const loadPrisma = () => (require('../config/database') as typeof import('../config/database')).default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const loadLogger = () => (require('../utils/logger') as typeof import('../utils/logger')).logger;

interface LoginAttempt {
  timestamp: Date;
}

export type LoginRateLimitScope = 'user' | 'admin';

const parsePositiveInteger = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const MAX_ATTEMPTS = parsePositiveInteger(process.env.LOGIN_MAX_ATTEMPTS, 5);
const configuredLockDurationSeconds = process.env.LOGIN_LOCK_DURATION_SECONDS;
const legacyLockDuration = process.env.LOGIN_LOCK_DURATION;
const parsedLegacyLockDuration = parsePositiveInteger(legacyLockDuration, 0);
const LOCK_DURATION_SECONDS = configuredLockDurationSeconds
  ? parsePositiveInteger(configuredLockDurationSeconds, 900)
  : parsedLegacyLockDuration > 0
    ? (parsedLegacyLockDuration > 86_400 ? Math.ceil(parsedLegacyLockDuration / 1000) : parsedLegacyLockDuration)
    : 900;
const LOCK_DURATION_MS = LOCK_DURATION_SECONDS * 1000;
const MAX_RECORDED_ATTEMPTS = Math.max(20, MAX_ATTEMPTS);

// 全局每 IP 限速：同一来源 IP 在锁定窗口内的累计失败次数上限（独立于账号维度）
const IP_MAX_ATTEMPTS = parsePositiveInteger(process.env.LOGIN_IP_MAX_ATTEMPTS, 30);
// 账号级累计限速：同一账号跨 IP 在锁定窗口内的累计失败次数上限（独立于来源维度）
const ACCOUNT_MAX_ATTEMPTS = parsePositiveInteger(process.env.LOGIN_ACCOUNT_MAX_ATTEMPTS, 10);
const MAX_RECORDED_IP_ATTEMPTS = Math.max(20, IP_MAX_ATTEMPTS + 10);
const MAX_RECORDED_ACCOUNT_ATTEMPTS = Math.max(20, ACCOUNT_MAX_ATTEMPTS + 10);

const loginAttempts: Map<string, LoginAttempt[]> = new Map();
const ipLoginAttempts: Map<string, LoginAttempt[]> = new Map();
const accountLoginAttempts: Map<string, LoginAttempt[]> = new Map();

let mutationCount = 0;
const SWEEP_INTERVAL = 512;

// 惰性清理：过期条目在读取时过滤，Map 增长到一定规模后整体清扫一次
const sweepExpiredAttempts = () => {
  const now = Date.now();
  for (const map of [loginAttempts, ipLoginAttempts, accountLoginAttempts]) {
    for (const [key, attempts] of map) {
      const active = attempts.filter(attempt => now - attempt.timestamp.getTime() < LOCK_DURATION_MS);
      if (active.length === 0) {
        map.delete(key);
      } else if (active.length !== attempts.length) {
        map.set(key, active);
      }
    }
  }
};

const recordFailure = (map: Map<string, LoginAttempt[]>, key: string, maxRecorded: number) => {
  const attempts = map.get(key) || [];

  attempts.push({
    timestamp: new Date()
  });

  if (attempts.length > maxRecorded) {
    attempts.splice(0, attempts.length - maxRecorded);
  }

  map.set(key, attempts);

  mutationCount += 1;
  if (mutationCount >= SWEEP_INTERVAL) {
    mutationCount = 0;
    sweepExpiredAttempts();
  }
};

const buildLoginAttemptKey = (scope: LoginRateLimitScope, username: string, ip: string): string =>
  `${scope}:${username}:${ip}`;

interface BlockCheck {
  blocked: boolean;
  remainingTime: number;
}

const checkBlock = (attempts: LoginAttempt[], maxAttempts: number): BlockCheck => {
  const recentFailures = attempts.filter(
    attempt => Date.now() - attempt.timestamp.getTime() < LOCK_DURATION_MS
  );

  if (recentFailures.length < maxAttempts) {
    return { blocked: false, remainingTime: 0 };
  }

  const lastAttempt = recentFailures[recentFailures.length - 1];
  const remainingTime = Math.ceil(
    (LOCK_DURATION_MS - (Date.now() - lastAttempt.timestamp.getTime())) / 1000
  );

  return { blocked: true, remainingTime };
};

/**
 * 落库复核（安全审计 M6）：内存限流态重启即清零、多实例各自为政——
 * 内存无拦截时以 login_attempts 表近窗口失败记录再核一次（该表在每次失败/锁定拒绝时均已落库）。
 * 命中后把锁定态写回内存（后续请求走内存快路径，每个锁定窗口每 key 至多一次 DB 查询）；
 * 查询失败 fail-open 退回纯内存判定，绝不因审计库抖动阻断登录。
 */
const checkDbLockout = async (
  scope: LoginRateLimitScope,
  name: string,
  clientIP: string
): Promise<{
  remainingTime: number;
  nameIpBlocked: boolean;
  ipBlocked: boolean;
  accountBlocked: boolean;
} | null> => {
  const prisma = loadPrisma();
  const since = new Date(Date.now() - LOCK_DURATION_MS);
  // 管理员解锁/正常登录成功会写一条 success 记录；只统计它之后的失败，
  // 这样「解锁」不必删除审计历史，也不会被解锁前的失败再次锁回去。
  const lastSuccess = await prisma.login_attempts.findFirst({
    where: { scope, username: name, success: true, createdAt: { gte: since } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true }
  });
  const failureSince = lastSuccess
    ? new Date(Math.max(since.getTime(), lastSuccess.createdAt.getTime()))
    : since;
  const baseWhere = { scope, success: false, createdAt: { gte: failureSince } };
  const [nameIpCount, ipCount, accountCount] = await Promise.all([
    prisma.login_attempts.count({ where: { ...baseWhere, username: name, ip: clientIP } }),
    prisma.login_attempts.count({ where: { ...baseWhere, ip: clientIP } }),
    prisma.login_attempts.count({ where: { ...baseWhere, username: name } }),
  ]);
  const nameIpBlocked = nameIpCount >= MAX_ATTEMPTS;
  const ipBlocked = ipCount >= IP_MAX_ATTEMPTS;
  const accountBlocked = accountCount >= ACCOUNT_MAX_ATTEMPTS;
  if (!nameIpBlocked && !ipBlocked && !accountBlocked) return null;
  return {
    remainingTime: LOCK_DURATION_SECONDS,
    nameIpBlocked,
    ipBlocked,
    accountBlocked,
  };
};

/** DB 命中锁定后仅按实际超限维度写回对应内存 Map，避免单账号超限误伤共享 IP */
const seedMemoryLockout = (
  mKey: string,
  mIpKey: string,
  mAccountKey: string,
  flags: { nameIpBlocked: boolean; ipBlocked: boolean; accountBlocked: boolean }
) => {
  const now = new Date();
  if (flags.nameIpBlocked) {
    loginAttempts.set(mKey, Array.from({ length: MAX_ATTEMPTS }, () => ({ timestamp: now })));
  }
  if (flags.ipBlocked) {
    ipLoginAttempts.set(mIpKey, Array.from({ length: IP_MAX_ATTEMPTS }, () => ({ timestamp: now })));
  }
  if (flags.accountBlocked) {
    accountLoginAttempts.set(mAccountKey, Array.from({ length: ACCOUNT_MAX_ATTEMPTS }, () => ({ timestamp: now })));
  }
};

const createLoginRateLimitMiddleware = (scope: LoginRateLimitScope) => async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    // G3：用户名会作为内存 Map 的 key，截断超长输入防止内存滥用（schema 层另有 max(64) 校验）
    const name = (typeof req.body?.name === 'string' ? req.body.name : '').slice(0, 64);
    const clientIP = (req.ip || 'unknown').toString();
    const key = buildLoginAttemptKey(scope, name, clientIP);
    const ipKey = `${scope}:ip:${clientIP}`;
    const accountKey = `${scope}:account:${name}`;

    const blocking = [
      checkBlock(loginAttempts.get(key) || [], MAX_ATTEMPTS),
      checkBlock(ipLoginAttempts.get(ipKey) || [], IP_MAX_ATTEMPTS),
      checkBlock(accountLoginAttempts.get(accountKey) || [], ACCOUNT_MAX_ATTEMPTS),
    ].filter(check => check.blocked);

    if (blocking.length === 0) {
      try {
        const dbLock = await checkDbLockout(scope, name, clientIP);
        if (dbLock !== null) {
          seedMemoryLockout(key, ipKey, accountKey, dbLock);
          persistLoginAttempt(name, clientIP, false, scope, 'ACCOUNT_LOCKED');
          return res.status(429).json({
            success: false,
            error: {
              message: `登录失败次数过多，请 ${dbLock.remainingTime} 秒后重试`,
              code: 'ACCOUNT_LOCKED',
              remainingTime: dbLock.remainingTime
            }
          });
        }
      } catch (dbError) {
        loadLogger().warn('[login-rate-limit] 落库复核查询失败（fail-open 退回内存判定）', {
          error: dbError instanceof Error ? dbError.message : String(dbError)
        });
      }
    }

    if (blocking.length > 0) {
      const remainingTime = Math.max(...blocking.map(check => check.remainingTime));

      // 登录审计：锁定拒绝同样落库（success=false, reason=ACCOUNT_LOCKED）
      persistLoginAttempt(name, clientIP, false, scope, 'ACCOUNT_LOCKED');

      return res.status(429).json({
        success: false,
        error: {
          message: `登录失败次数过多，请 ${remainingTime} 秒后重试`,
          code: 'ACCOUNT_LOCKED',
          remainingTime
        }
      });
    }

    next();
  } catch (error) {
    next(error);
  }
};

export const loginRateLimitMiddleware = createLoginRateLimitMiddleware('user');
export const adminLoginRateLimitMiddleware = createLoginRateLimitMiddleware('admin');

/**
 * 登录审计落库（fire-and-forget）：user/admin 双 scope 全覆盖，调用点零改动。
 * 写库失败仅告警，绝不影响登录主流程与内存限速逻辑。
 */
const persistLoginAttempt = (
  username: string,
  ip: string,
  success: boolean,
  scope: LoginRateLimitScope,
  reason?: string
) => {
  const prisma = loadPrisma();
  const logger = loadLogger();
  // 兼容 mock/无返回值调用场景：确保 .catch 链始终可用
  Promise.resolve(prisma.login_attempts.create({
    data: {
      scope,
      username,
      ip: ip || null,
      success,
      reason: reason ?? null,
      userId: null
    }
  })).catch((error) => {
    logger.warn('[login-audit] 登录审计写入失败', {
      error: error instanceof Error ? error.message : String(error),
      scope,
      username
    });
  });
};

export const recordLoginAttempt = (
  username: string,
  ip: string,
  success: boolean,
  scope: LoginRateLimitScope = 'user',
  reason: string | null = null
) => {
  // G3：用户名作为 Map key 使用，截断超长输入防止内存滥用
  const safeUsername = username.slice(0, 64);

  // 登录审计：成功与失败均落库（schema 层用户名上限 64，与 Map key 截断一致）
  persistLoginAttempt(safeUsername, ip, success, scope, reason ?? undefined);

  const key = buildLoginAttemptKey(scope, safeUsername, ip);
  const ipKey = `${scope}:ip:${ip}`;
  const accountKey = `${scope}:account:${safeUsername}`;

  if (success) {
    loginAttempts.delete(key);
    accountLoginAttempts.delete(accountKey);
    return;
  }

  recordFailure(loginAttempts, key, MAX_RECORDED_ATTEMPTS);
  recordFailure(ipLoginAttempts, ipKey, MAX_RECORDED_IP_ATTEMPTS);
  recordFailure(accountLoginAttempts, accountKey, MAX_RECORDED_ACCOUNT_ATTEMPTS);
};

/**
 * 管理员解除登录锁定（2026-12-01 / 2026-12-02 审计加固）：
 * - 内存：清掉该账号在 user/admin 两个 scope 下的 key/account 失败桶，并同步清理关联的 IP 桶；
 * - DB：保留失败审计记录不删除，仅写入一条 success + reason=ADMIN_UNLOCK 的解锁水位线记录；
 *   checkDbLockout 只看「最近一次成功之后」的失败，因此解锁立即生效且审计完整可追溯。
 */
export async function clearLoginLockout(username: string): Promise<void> {
  const safeUsername = String(username || '').slice(0, 64).trim();
  if (!safeUsername) throw new Error('缺少用户名');
  for (const scope of ['user', 'admin'] as const) {
    const prefix = `${scope}:${safeUsername}:`;
    for (const key of [...loginAttempts.keys()]) {
      if (key.startsWith(prefix)) {
        const ip = key.slice(prefix.length);
        if (ip) ipLoginAttempts.delete(`${scope}:ip:${ip}`);
        loginAttempts.delete(key);
      }
    }
    accountLoginAttempts.delete(`${scope}:account:${safeUsername}`);
  }

  const prisma = loadPrisma();
  await Promise.all((['user', 'admin'] as const).map((scope) => prisma.login_attempts.create({
    data: {
      scope,
      username: safeUsername,
      ip: null,
      success: true,
      reason: 'ADMIN_UNLOCK',
      userId: null
    }
  })));
}

/** 管理端只读查看：当前这个登录名还有没有生效的登录限速。 */
export interface LoginLockoutStatus {
  /** 账号级锁定（换 IP 也登不上）；单个来源 IP 的组合桶不算账号已锁 */
  locked: boolean;
  accountLocked: boolean;
  /** 有「同一登录名 + 某来源 IP」桶达到上限：只拦该来源，不等于整个账号锁死 */
  nameIpLocked: boolean;
  /** 当前仍生效的锁定中最长的剩余秒数；UI 仅用于提示“约多久自动解除” */
  remainingSeconds: number;
  scopes: LoginRateLimitScope[];
  checkedAt: string;
}

const emptyLockoutStatus = (): LoginLockoutStatus => ({
  locked: false,
  accountLocked: false,
  nameIpLocked: false,
  remainingSeconds: 0,
  scopes: [],
  checkedAt: new Date().toISOString(),
});

const remainingFromLastFailure = (lastAt: Date | string, now: number): number => {
  const at = new Date(lastAt).getTime();
  if (!Number.isFinite(at)) return 0;
  return Math.max(0, Math.ceil((LOCK_DURATION_MS - (now - at)) / 1000));
};

/**
 * 读取某个登录名（name 或 email 由调用方分别查后 merge）的真实锁定状态。
 * - 先看内存桶（快路径）：账号级与 name+IP；
 * - 再用与登录复核同口径的 DB 窗口兜底（重启/多实例后内存为空）；
 * - 不用当前管理员 IP 去查询，所以不会把管理员的来源误报成用户被锁。
 * DB 查询失败直接抛出，由 UI 显示「读取失败」，不能静默说未锁定。
 */
export async function getLoginLockoutStatus(username: string): Promise<LoginLockoutStatus> {
  const safeUsername = String(username || '').slice(0, 64).trim();
  if (!safeUsername) return emptyLockoutStatus();

  const prisma = loadPrisma();
  const now = Date.now();
  const since = new Date(now - LOCK_DURATION_MS);
  const status = emptyLockoutStatus();

  for (const scope of ['user', 'admin'] as const) {
    const accountRemaining = checkBlock(
      accountLoginAttempts.get(`${scope}:account:${safeUsername}`) || [],
      ACCOUNT_MAX_ATTEMPTS
    ).remainingTime;
    let nameIpRemaining = 0;
    const nameIpPrefix = `${scope}:${safeUsername}:`;
    for (const [key, attempts] of loginAttempts) {
      if (!key.startsWith(nameIpPrefix)) continue;
      const check = checkBlock(attempts, MAX_ATTEMPTS);
      if (check.blocked) nameIpRemaining = Math.max(nameIpRemaining, check.remainingTime);
    }

    /* DB 兜底与 checkDbLockout 同窗口：只统计最后一次成功之后的失败。 */
    const lastSuccess = await prisma.login_attempts.findFirst({
      where: { scope, username: safeUsername, success: true, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true }
    });
    const failureSince = lastSuccess
      ? new Date(Math.max(since.getTime(), lastSuccess.createdAt.getTime()))
      : since;
    const failures = await prisma.login_attempts.findMany({
      where: { scope, username: safeUsername, success: false, createdAt: { gte: failureSince } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true, ip: true }
    });
    const recent = failures.filter((row: { createdAt: Date }) => now - new Date(row.createdAt).getTime() < LOCK_DURATION_MS);

    let accountLocked = accountRemaining > 0;
    let nameIpLocked = nameIpRemaining > 0;
    let dbAccountRemaining = 0;
    let dbNameIpRemaining = 0;

    if (recent.length >= ACCOUNT_MAX_ATTEMPTS) {
      accountLocked = true;
      dbAccountRemaining = remainingFromLastFailure(recent[0].createdAt, now);
    }
    const ipCounts = new Map<string, { count: number; lastAt: Date }>();
    for (const row of recent) {
      const ip = String(row.ip || '');
      if (!ip) continue;
      const previous = ipCounts.get(ip);
      ipCounts.set(ip, previous
        ? { count: previous.count + 1, lastAt: previous.lastAt }
        : { count: 1, lastAt: new Date(row.createdAt) });
    }
    for (const entry of ipCounts.values()) {
      if (entry.count < MAX_ATTEMPTS) continue;
      nameIpLocked = true;
      dbNameIpRemaining = Math.max(dbNameIpRemaining, remainingFromLastFailure(entry.lastAt, now));
    }

    if (!accountLocked && !nameIpLocked) continue;
    status.scopes.push(scope);
    status.accountLocked = status.accountLocked || accountLocked;
    status.nameIpLocked = status.nameIpLocked || nameIpLocked;
    status.remainingSeconds = Math.max(
      status.remainingSeconds,
      accountRemaining,
      nameIpRemaining,
      dbAccountRemaining,
      dbNameIpRemaining
    );
  }

  status.locked = status.accountLocked;
  return status;
}

/** name 与 email 是两套登录 key；合并后只要任一账号级锁定就算 locked。 */
export function mergeLoginLockoutStatuses(statuses: LoginLockoutStatus[]): LoginLockoutStatus {
  const merged = emptyLockoutStatus();
  for (const status of statuses) {
    merged.accountLocked = merged.accountLocked || status.accountLocked;
    merged.nameIpLocked = merged.nameIpLocked || status.nameIpLocked;
    merged.remainingSeconds = Math.max(merged.remainingSeconds, status.remainingSeconds);
    for (const scope of status.scopes) {
      if (!merged.scopes.includes(scope)) merged.scopes.push(scope);
    }
  }
  merged.locked = merged.accountLocked;
  merged.checkedAt = new Date().toISOString();
  return merged;
}

export const resetLoginAttemptsForTests = () => {
  loginAttempts.clear();
  ipLoginAttempts.clear();
  accountLoginAttempts.clear();
};
