// 审计日志查询路由（P3）：操作审计（admin_audit_logs）+ 登录审计（login_attempts）
// 挂载在 admin 路由链内（adminAccessRestrict + adminAuth + admin 鉴权 + ACP 上下文），
// 本路由仅含 GET 只读端点，故挂载时不经过 adminAuditMiddleware——审计查询本身不入审计。
// 与 platform.ts agents/logs 同款筛选风格：精确时间优先、快捷 timeRange 兜底、非法参数 400。
import { Router } from 'express';
import { Request, Response, NextFunction } from 'express';
import {
  countAuditLogs,
  findAuditLogs,
  type AuditLogScope,
} from '../../services/audit-log.service';
import { startOfDay } from '../../services/time/day-boundary';

const router = Router();

const VALID_TIME_RANGES = ['today', 'yesterday', 'week', 'month', 'all'] as const;
type TimeRange = (typeof VALID_TIME_RANGES)[number];

/** 操作审计 keyword 搜索列（不入 JSON 快照列） */
const OPERATION_KEYWORD_FIELDS = ['adminName', 'action', 'path', 'targetId', 'ip'] as const;
/** 登录审计 keyword 搜索列 */
const LOGIN_KEYWORD_FIELDS = ['username', 'ip'] as const;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** 参数校验错误 → 400（区别于系统错误 → next(error)） */
class FilterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FilterError';
  }
}

/** 可空字符串参数：undefined/空串/数组取首元素；其余原样字符串化 */
function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = Array.isArray(value) ? value[0] : value;
  const text = String(raw).trim();
  return text ? text : undefined;
}

/** success 参数：'true'/'false' → 布尔；其余 400 */
function parseSuccess(value: unknown): boolean {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === 'true' || raw === true) return true;
  if (raw === 'false' || raw === false) return false;
  throw new FilterError(`非法 success 参数: ${String(raw)}（可选值: true/false）`);
}

/** 正整数解析：缺省取 defaultValue；非正整数 → 400 */
function parsePositiveInt(value: unknown, defaultValue: number, name: string): number {
  if (value === undefined || value === null) return defaultValue;
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new FilterError(`非法 ${name} 参数: ${String(raw)}（需为正整数）`);
  }
  return parsed;
}

/** 快捷 timeRange（**应用时区本地日** 00:00 起点，day-boundary 单一真理源） */
function timeRangeBounds(range: TimeRange): { gte?: Date; lt?: Date } {
  const today = startOfDay(new Date());
  switch (range) {
    case 'today':
      return { gte: today };
    case 'yesterday': {
      const yesterday = new Date(today.getTime() - 86400000);
      return { gte: yesterday, lt: today };
    }
    case 'week': {
      const weekAgo = new Date(today.getTime() - 7 * 86400000);
      return { gte: weekAgo };
    }
    case 'month': {
      const monthAgo = new Date(today.getTime() - 30 * 86400000);
      return { gte: monthAgo };
    }
    case 'all':
      return {};
  }
}

/** 时间筛选：startTime/endTime 精确优先；否则 timeRange 快捷范围（省略/all = 全部） */
function buildTimeWhere(query: Record<string, unknown>): Record<string, Date> | undefined {
  const startTime = optionalString(query.startTime);
  const endTime = optionalString(query.endTime);
  if (startTime || endTime) {
    const bounds: Record<string, Date> = {};
    if (startTime) {
      const date = new Date(startTime);
      if (Number.isNaN(date.getTime())) throw new FilterError(`非法 startTime 参数: ${startTime}（需为 ISO 时间字符串）`);
      bounds.gte = date;
    }
    if (endTime) {
      const date = new Date(endTime);
      if (Number.isNaN(date.getTime())) throw new FilterError(`非法 endTime 参数: ${endTime}（需为 ISO 时间字符串）`);
      bounds.lte = date;
    }
    return bounds;
  }
  const rangeValue = optionalString(query.timeRange);
  if (!rangeValue || rangeValue === 'all') return undefined;
  if (!(VALID_TIME_RANGES as readonly string[]).includes(rangeValue)) {
    throw new FilterError(
      `非法 timeRange 参数: ${rangeValue}（可选值: ${VALID_TIME_RANGES.join('/')}）`
    );
  }
  const bounds = timeRangeBounds(rangeValue as TimeRange);
  return Object.keys(bounds).length > 0 ? bounds : undefined;
}

/** 失败聚合的动作归一化（P2-16）：老审计行 action 为 `METHOD /path` 且 path 含动态 id，
 *  归并时把 uuid / 带前缀 id 段折叠为 `:id`，避免同一动作被拆成多组。语义键原样返回。 */
function canonicalizeAuditAction(action: string): string {
  const raw = String(action || '').trim();
  if (!/^(GET|POST|PUT|PATCH|DELETE)\s/.test(raw)) return raw;
  return raw
    .replace(/\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g, '/:id')
    .replace(/\/(gc|user|vs|virt|session)_[A-Za-z0-9]+/g, '/:id');
}

interface AuditFilter {
  scope: AuditLogScope;
  where: Record<string, unknown>;
}

/** 组装筛选：scope=operation → admin_audit_logs；scope=login → login_attempts */
function buildFilter(query: Record<string, unknown>): AuditFilter {
  const scope: AuditLogScope = query.scope === 'login' ? 'login' : 'operation';
  const where: Record<string, unknown> = {};

  const timeWhere = buildTimeWhere(query);
  if (timeWhere) where.createdAt = timeWhere;

  if (scope === 'login') {
    const loginScope = query.loginScope === 'user' ? 'user' : 'admin';
    where.scope = loginScope;
    if (query.success !== undefined && query.success !== null) {
      where.success = parseSuccess(query.success);
    }
    const keyword = optionalString(query.keyword);
    if (keyword) {
      where.OR = LOGIN_KEYWORD_FIELDS.map((field) => ({ [field]: { contains: keyword } }));
    }
    return { scope, where };
  }

  const adminId = optionalString(query.adminId);
  if (adminId) where.adminId = adminId;
  const adminName = optionalString(query.adminName);
  if (adminName) where.adminName = adminName;
  const action = optionalString(query.action);
  if (action) {
    /* 失败动作下钻传的是 /stats 归一化后的动作（动态 id 已折叠成 :id），
       而库里老行仍带真实 id。纯等值匹配会 0 命中，按「:id 前后缀」匹配原始行。
       2026-12-12 走查：此前前端只塞 keyword=/api，选「恢复虚拟会话 4」却列出 30 行。 */
    const parts = action.split('/:id');
    if (parts.length > 1) {
      const prefix = parts[0];
      const suffix = parts[parts.length - 1];
      const and = (Array.isArray((where as any).AND) ? (where as any).AND : []) as unknown[];
      and.push({ action: { startsWith: prefix, endsWith: suffix } });
      (where as any).AND = and;
    } else {
      where.action = action;
    }
  }
  const targetType = optionalString(query.targetType);
  if (targetType) where.targetType = targetType;
  if (query.success !== undefined && query.success !== null) {
    where.success = parseSuccess(query.success);
  }
  /* 动作大类（2026-12-02）：高频仿真操控会把系统/安全变更冲出首页。
     category=simulation → /virtual-learners 与 /simulation 路径；category=system → 其余。 */
  const category = optionalString(query.category);
  const keyword = optionalString(query.keyword);
  const keywordWhere = keyword
    ? { OR: OPERATION_KEYWORD_FIELDS.map((field) => ({ [field]: { contains: keyword } })) }
    : null;
  if (category) {
    if (category !== 'system' && category !== 'simulation') {
      throw new FilterError(`非法 category 参数: ${category}（可选值: system/simulation）`);
    }
    const simulationPaths = [
      { path: { contains: '/virtual-learners' } },
      { path: { contains: '/simulation' } },
    ];
    where.AND = [
      category === 'simulation' ? { OR: simulationPaths } : { NOT: { OR: simulationPaths } },
      ...(keywordWhere ? [keywordWhere] : []),
    ];
  } else if (keywordWhere) {
    where.OR = keywordWhere.OR;
  }
  return { scope, where };
}

function handleError(error: unknown, res: Response, next: NextFunction) {
  if (error instanceof FilterError) {
    return res.status(400).json({
      success: false,
      error: { message: error.message, status: 400 },
    });
  }
  next(error);
}

// 统计：同筛选参数（无分页）；failed = success=false 数
// 注意：/stats 必须先于 / 注册（Express 匹配顺序）
router.get('/stats', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { scope, where } = buildFilter(req.query as Record<string, unknown>);
    const [total, failed] = await Promise.all([
      countAuditLogs(scope, where),
      countAuditLogs(scope, { ...where, success: false }),
    ]);
    // P2-16：失败按动作聚合（TOP 5），给「失败 N」一个可下钻的入口。
    // 用 findMany + 归一化归并（而非 groupBy action）：老数据 action 含动态 id，直接 groupBy 会被拆散。
    let failureByAction: Array<{ action: string; count: number }> = [];
    if (scope === 'operation' && failed > 0) {
      const failedRows = await findAuditLogs(scope, {
        where: { ...where, success: false },
        select: { action: true },
        orderBy: { createdAt: 'desc' },
        take: 2000,
      });
      const counts = new Map<string, number>();
      for (const row of failedRows) {
        const key = canonicalizeAuditAction(String(row.action || ''));
        if (!key) continue;
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      failureByAction = [...counts.entries()]
        .map(([action, count]) => ({ action, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 5);
    }
    res.json({ success: true, data: { stats: { total, failed }, failureByAction } });
  } catch (error) {
    handleError(error, res, next);
  }
});

// 分页查询：scope=operation → data.logs；scope=login → data.attempts；均带 pagination
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { scope, where } = buildFilter(req.query as Record<string, unknown>);
    const page = parsePositiveInt(req.query.page, 1, 'page');
    const limit = parsePositiveInt(req.query.limit, DEFAULT_LIMIT, 'limit');
    if (limit > MAX_LIMIT) {
      throw new FilterError(`limit 最大 ${MAX_LIMIT}`);
    }

    /* 服务端排序：白名单取两个 scope 模型的共有列（createdAt / success），非法 400。
       并列时以「createdAt 倒序 + id」为稳定次级键，保证翻页不重不漏。 */
    const AUDIT_SORT_FIELDS = ['createdAt', 'success'] as const;
    const sortRaw = optionalString(req.query.sort) || 'createdAt';
    if (!(AUDIT_SORT_FIELDS as readonly string[]).includes(sortRaw)) {
      throw new FilterError(`非法 sort 参数: ${sortRaw}（可选值: ${AUDIT_SORT_FIELDS.join('/')}）`);
    }
    const orderRaw = optionalString(req.query.order) || 'desc';
    if (orderRaw !== 'asc' && orderRaw !== 'desc') {
      throw new FilterError(`非法 order 参数: ${orderRaw}（可选值: asc/desc）`);
    }
    const orderBy = sortRaw === 'success'
      ? [{ success: orderRaw }, { createdAt: 'desc' }, { id: 'desc' }]
      : [{ createdAt: orderRaw }, { id: 'desc' }];

    const [total, rows] = await Promise.all([
      countAuditLogs(scope, where),
      findAuditLogs(scope, {
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    const pagination = { total, page, limit };
    res.json({
      success: true,
      data: scope === 'login'
        ? { attempts: rows, pagination }
        : { logs: rows, pagination },
    });
  } catch (error) {
    handleError(error, res, next);
  }
});

export default router;
