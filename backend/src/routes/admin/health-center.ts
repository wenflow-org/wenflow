/**
 * 健康中心（基准体系版，DRIFT_BASELINE_SURVEY.md §4/§5）
 *
 * GET  /api/admin/health-center         统一状态清单（三分语义 + 基准元数据；60s 缓存；?refresh=1 强制重算）
 * GET  /api/admin/health-center/summary 巡检聚合（G1：健康 14 项 + 2 项运行时观测 + 漂移摘要 + 对账摘要 + 完成度分布 + 全局统计；60s 缓存）
 * POST /api/admin/health-center/fix     一键修复（body: { id }；仅 semantics='baseline-drift' 且 action='fixable'）
 *
 * 实现全部在 services/health-center.service.ts 与 services/health-center-summary.service.ts
 * （复用既有纯函数，禁止复制逻辑；两聚合端点共用同一单次扫描层）。
 */

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError } from '../../core/app-error';
import {
  buildHealthCenterFixDeps,
  createHealthCenterDbAdapter,
  getHealthCenterReport,
  runHealthCenterFix,
} from '../../services/platform/health-center.service';
import { getHealthCenterSummaryReport } from '../../services/platform/health-center-summary.service';
import type {
  HealthCenterItem,
  HealthCenterReport,
  HealthCenterSummaryReport,
  HealthCenterFixResult,
} from '@wenflow/contracts';

/*
 * 后端检查项 id 在类型上是普通 string（新增检查项不改契约），
 * 契约用已知 id 联合收窄前端渲染；这里仅放宽 id，其余字段继续受契约约束。
 */
type HealthCenterItemWire = Omit<HealthCenterItem, 'id'> & { id: string };
type HealthCenterReportWire = Omit<HealthCenterReport, 'items'> & { items: HealthCenterItemWire[] };
type HealthCenterSummaryReportWire = Omit<HealthCenterSummaryReport, 'health'> & {
  health: Omit<HealthCenterSummaryReport['health'], 'items'> & { items: HealthCenterItemWire[] };
};
type HealthCenterFixSuccessWire = Omit<Extract<HealthCenterFixResult, { fixed: boolean }>, 'id' | 'before' | 'after'> & {
  id: string;
  before: HealthCenterItemWire;
  after: HealthCenterItemWire;
};

function resolveErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return fallback;
}

const router = Router();

/* 一键修复：id（检查项）必填，沿用 String().trim() 口径。 */
const healthCenterFixBodySchema = z.object({
  id: z.preprocess((value) => String(value || '').trim(), z.string().min(1)),
}).passthrough();

// 系统库三表 + 主库 prompt_call_logs（运行时 promptDrift 遥测）；适配器由 service 层组装
const db = createHealthCenterDbAdapter();

// ============================================================
// GET /api/admin/health-center
// 统一状态清单：{ success, data: { generatedAt, summary, items[] } }
// 60s 内存缓存（服务内），?refresh=1 时总是重算（按需正确性优先）。
// ============================================================
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const report = await getHealthCenterReport(db, { skipCache: refresh });
    res.json({ success: true, data: report satisfies HealthCenterReportWire });
  } catch (error: unknown) {
    next(new AppError(resolveErrorMessage(error, 'health center check failed'), { status: 500, expose: true }));
  }
});

// ============================================================
// GET /api/admin/health-center/summary
// 巡检聚合（G1 一页式工作台）：一次请求返回健康 14 项 + 2 项运行时观测 + 漂移摘要 + 对账摘要 +
// 完成度分布 + 全局统计。与 /health-center 共用同一单次扫描与 60s 缓存策略。
// ============================================================
router.get('/summary', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const report = await getHealthCenterSummaryReport(db, { skipCache: refresh });
    res.json({ success: true, data: report satisfies HealthCenterSummaryReportWire });
  } catch (error: unknown) {
    next(new AppError(resolveErrorMessage(error, 'health center summary failed'), { status: 500, expose: true }));
  }
});

// ============================================================
// POST /api/admin/health-center/fix
// body: { id: 'w4-corehash' | 'field-routing' | 'field-routing-contract' | 'snapshots' }
// - fixable 类：备份 → 执行 → 复检 → 审计（node_config_changes, changeType='health-fix'）
// - manual/readonly 类：409 + 指引（consistency 项一律 409 + 人工指引）
// ============================================================
router.post('/fix', validateBody(healthCenterFixBodySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String((req.body || {}).id || '').trim();
    if (!id) {
      return next(new BadRequestError('id（检查项）必填'));
    }

    const actorId = (req as Request & { user?: { userId?: string } }).user?.userId || 'admin';
    const result = await runHealthCenterFix({ db, id, deps: buildHealthCenterFixDeps(), actorId });

    if (result.ok === false) {
      return res.status(result.status).json({
        success: false,
        error: { message: result.error, fixHint: result.fixHint },
      });
    }

    res.json({ success: true, data: result satisfies HealthCenterFixSuccessWire });
  } catch (error: unknown) {
    next(new AppError(resolveErrorMessage(error, 'health fix failed'), { status: 500, expose: true }));
  }
});

export default router;
