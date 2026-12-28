/**
 * Express 应用骨架装配（架构审计 §5 行动 #3：index.ts 拆分）
 *
 * 职责：创建 app、安全中间件（helmet CSP / 自定义安全头 / CORS / CSRF / 双通道限流）、
 * 请求解析与日志、健康检查端点（/health /livez /readyz）。
 * 路由与错误处理分别由 routers.ts / registerErrorHandlers 注册。
 */
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { logger } from '../utils/logger';
import { parseAllowedOrigins, isSameOriginRequest } from '../config/allowed-origins';
import { resolveTrustProxySetting, assessAdminAllowlistRisk } from '../utils/trust-proxy';
import { adminApiLimiter, globalApiLimiter, writeApiLimiter } from '../middleware/api-rate-limit.middleware';
import { csrfMiddleware } from '../middleware/csrf.middleware';
import { httpCompressionMiddleware } from '../middleware/http-compression.middleware';
import type { ApplicationLifecycle } from '../services/platform/application-lifecycle.service';
import type { ReadinessService } from '../services/platform/readiness.service';
import { toErrorPayload } from '../core/app-error';
import { isTopicPackImportRequest } from '../services/topic-pack/topic-pack.contract';
import {
  createVirtualDayMiddleware,
  VIRTUAL_DAY_REQUEST_HEADERS,
  VIRTUAL_DAY_RESPONSE_HEADERS,
} from './virtual-day';

export interface HttpAppDeps {
  lifecycle: ApplicationLifecycle;
  readinessService: ReadinessService;
}

export function createHttpApp({ lifecycle, readinessService }: HttpAppDeps): express.Express {
  const app = express();

  const trustProxySetting = resolveTrustProxySetting(process.env.TRUST_PROXY, process.env.NODE_ENV);
  app.set('trust proxy', trustProxySetting);
  // 管理端 IP 白名单可被 X-Forwarded-For 伪造的组合（TRUST_PROXY=true/跳数 + 按 IP 放行）：
  // 生产拒绝启动，非生产高声告警（本地开发可继续，但不静默）。见 trust-proxy.assessAdminAllowlistRisk。
  const adminAllowlistRisk = assessAdminAllowlistRisk({
    trustProxy: trustProxySetting,
    adminAccessMode: process.env.ADMIN_ACCESS_MODE,
    nodeEnvironment: process.env.NODE_ENV,
  });
  if (adminAllowlistRisk.spoofable && adminAllowlistRisk.reason) {
    if (process.env.NODE_ENV === 'production') throw new Error(`[安全] ${adminAllowlistRisk.reason}`);
    logger.warn(`[安全] ${adminAllowlistRisk.reason}`, { context: 'boot:admin-allowlist-risk' });
  }

  // 中间件
  app.use(helmet.contentSecurityPolicy({
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'https:'],
      // 安全审计批次6：AI_API_URL 是后端服务端调用的上游地址，浏览器从不直连——
      // 写进 connect-src 既无作用又向浏览器侧泄漏上游端点，移除
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameSrc: ["'none'"],
    },
  }));

  // 额外安全头
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // CORS 安全配置
  if (!process.env.CORS_ORIGIN && process.env.NODE_ENV === 'production') {
    // 生产漏配 CORS_ORIGIN 时静默回退 localhost 开发白名单：浏览器端跨源请求会被全部拒绝，
    // 属配置漂移信号——显式告警提醒补配，而不是默默用开发值
    logger.warn('[http-app] 生产环境未配置 CORS_ORIGIN，CORS/CSRF 白名单回退到 localhost 开发值，请尽快补配');
  }
  app.use(cors((req, callback) => {
    const origin = req.headers.origin;
    /* 白名单之外再放行「同源的本机/私网请求」（2026-11-07：局域网换设备访问时
       Origin 是 http://192.168.x.x:5183，而白名单只枚举了 localhost 的几个端口，
       预检直接失败）。判定与 CSRF 同一份实现，边界见 config/allowed-origins.ts。
       用 delegate 形式而不是固定 origin 数组：只有它能同时看到 Origin 与本次请求的
       Host，才做得出「同源」这个判断。 */
    const allowed = !origin
      || parseAllowedOrigins(process.env.CORS_ORIGIN).includes(origin.replace(/\/$/, ''))
      || isSameOriginRequest(origin, req.headers.host);
    callback(null, allowed
      ? {
          origin,
          credentials: true,
          optionsSuccessStatus: 200,
          methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
          allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Idempotency-Key', 'X-Projection-Token', 'X-Expected-Trace-Count', ...VIRTUAL_DAY_REQUEST_HEADERS],
          // E4 虚拟日：客户端需读 x-server-now/date 与 x-virtual-day 才能和服务端同频（默认关闭，仅本地/测试）。
          exposedHeaders: [...VIRTUAL_DAY_RESPONSE_HEADERS],
        }
      : { origin: false });
  }));

  // 请求体上限:默认 100kb 会把长文本导入/批量接口/大 prompt 编辑等正常 JSON 拒之门外(413);
  // 与 nginx 层 client_max_body_size 2m 对齐
  // E4 虚拟日（默认关闭，NODE_ENV!=production 且 ENABLE_VIRTUAL_DAY=true 才生效）：仅在当前请求调用链内
  // 注入模拟时钟；未启用/无头/非法头 fail-open 真实时钟。必须早于限流/路由挂载，且只作用于 /api 路径。
  app.use(createVirtualDayMiddleware());

  const defaultJsonParser = express.json({ limit: '2mb' });
  const defaultUrlencodedParser = express.urlencoded({ extended: true, limit: '2mb' });
  // 专题包导入：整包 JSON（至多 100 份资料）可大于 2MB。这里只跳过通用解析器，由 admin 路由在
  // 鉴权链（adminAccessRestrict → adminAuth → adminMiddleware → CSRF）之后按 TOPIC_PACK_IMPORT_BODY_LIMIT
  // （当前 50mb）单独解析，避免未认证请求就把大 body 读进内存；其余路径仍保持 2mb。
  const skipForTopicPackImport = (req: express.Request) => isTopicPackImportRequest(req.method, req.path);
  app.use((req, res, next) => (skipForTopicPackImport(req) ? next() : defaultJsonParser(req, res, next)));
  app.use((req, res, next) => (skipForTopicPackImport(req) ? next() : defaultUrlencodedParser(req, res, next)));
  app.use(cookieParser());

  // HTTP 请求日志（dev 调试用，debug 级别；不记录 body，仅 method/path/status/耗时）
  if (process.env.NODE_ENV !== 'production') {
    app.use('/api/', (req, res, next) => {
      if (req.path === '/health' || req.path === '/livez' || req.path === '/readyz') return next();
      const startedAt = Date.now();
      res.on('finish', () => {
        logger.debug(`[http] ${req.method} ${req.originalUrl} → ${res.statusCode} ${Date.now() - startedAt}ms`, {
          method: req.method,
          path: req.originalUrl,
          status: res.statusCode,
          durationMs: Date.now() - startedAt
        });
      });
      next();
    });
  }

  // 应用全局限流到 API 路由（admin 路径由 globalApiLimiter 跳过，走 adminApiLimiter 专属额度）
  app.use('/api/', globalApiLimiter);
  // 写额度独立：读接口打满不会连带锁死发言/提交；admin 与健康检查不占用户写额度
  app.use('/api/', writeApiLimiter);
  app.use('/api/admin/', adminApiLimiter);

  // 应用 CSRF 保护
  app.use('/api/', csrfMiddleware);

  // 确保 API 响应使用 UTF-8 编码
  app.use((req, res, next) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    next();
  });

  // 大 JSON/文本响应启用 gzip（管理端记录流/概览等载荷可达数百 KB；SSE 自动跳过）
  app.use(httpCompressionMiddleware);

  // /health 保留兼容并明确作为 liveness。
  const livezHandler = (req: express.Request, res: express.Response) => {
    res.json({
      status: 'alive',
      timestamp: new Date().toISOString(),
      uptime: process.uptime()
    });
  };
  app.get('/health', livezHandler);
  app.get('/livez', livezHandler);
  app.get('/readyz', async (req, res) => {
    if (lifecycle.isDraining()) {
      return res.status(503).json({
        status: 'not_ready',
        reason: 'draining',
        timestamp: new Date().toISOString()
      });
    }
    // #143：端口先于 seeds/初始化绑定，启动中就可达——在 markReady 之前一律报未就绪。
    // 只靠 DB 巡检不够：重启场景下旧数据已就位，DB 检查可能全绿但初始化（seed/网关/outbox）
    // 尚未完成，此时对外宣称 ready 会让流量打到半初始化实例上。
    if (lifecycle.getState() !== 'ready') {
      return res.status(503).json({
        status: 'not_ready',
        reason: 'starting',
        timestamp: new Date().toISOString()
      });
    }
    const result = await readinessService.check();
    res.status(result.ready ? 200 : 503).json({
      status: result.ready ? 'ready' : 'not_ready',
      checks: result.checks,
      timestamp: new Date().toISOString()
    });
  });

  return app;
}

/**
 * 错误处理与 404 兜底。
 * Express 语义要求：必须在所有路由之后注册，否则会抢先拦截请求。
 */
export function registerErrorHandlers(app: express.Express): void {
  // 错误处理中间件（next 仅用于声明 4 参错误处理器签名，不显式调用）
  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    // 响应已开始写出时交给 Express 默认处理（关闭连接），避免二次写头。
    if (res.headersSent) {
      next(err);
      return;
    }

    const isProduction = process.env.NODE_ENV === 'production';
    const { status, body } = toErrorPayload(err, isProduction);
    const errorLike = err as { message?: unknown; stack?: unknown } | null;

    // 完整堆栈只进服务端日志；4xx 是可预期的客户端错误，降为 warn 且不记 stack，
    // 避免正常校验失败把日志刷成「看起来像故障」的堆栈。
    const logPayload = {
      message: errorLike?.message,
      status,
      path: req.path,
      method: req.method
    };
    if (status >= 500) logger.error('Request error:', { ...logPayload, stack: errorLike?.stack });
    else logger.warn('Request rejected:', logPayload);

    // #215：错误响应永不回吐 stack（含服务器绝对路径与依赖版本路径）。
    res.status(status).json(body);
  });

  // 404处理：与错误响应同形，前端只需判断 success=false。
  app.use((req, res) => {
    res.status(404).json({
      success: false,
      error: {
        message: 'Not Found',
        code: 'NOT_FOUND',
        status: 404
      }
    });
  });
}
