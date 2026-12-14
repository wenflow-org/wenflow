import express, { Request, Response } from 'express';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import learningStateService from '../../services/learning/learning-state.service';
import { learnerSnapshotService } from '../../services/learner/LearnerSnapshotService';
import { requeueDeadOutboxEvents, getDeadOutboxSummary } from '../../events/outbox.worker';
import { checkIsAdmin } from '../../services/admin-access.service';

const router = express.Router();

async function ensureAdmin(userId?: string) {
  return checkIsAdmin(userId);
}

/** 可选字符串：与 handler 一致，仅接受非空字符串并 trim；其他类型回落 undefined。 */
const optionalTrimmedString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined),
  z.string().optional()
);

/* 自然天推进：days 非有限数回落 1，再 round + clamp 到 1–365（既有语义）。 */
const devtoolsAdvanceTimeBodySchema = z.object({
  userId: optionalTrimmedString,
  days: z.coerce.number().catch(1).transform((value) => Math.max(1, Math.min(365, Math.round(value)))),
  pathId: optionalTrimmedString,
}).passthrough().default({});

/* 死信重放：eventType 可选非空字符串；force 只有显式 true 才生效（其余一律 false）。 */
const devtoolsOutboxRequeueBodySchema = z.object({
  eventType: optionalTrimmedString,
  force: z.preprocess((value) => value === true, z.boolean()),
}).passthrough().default({});

router.post('/devtools/advance-time', validateBody(devtoolsAdvanceTimeBodySchema), async (req: Request, res: Response) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) {
      return res.status(403).json({
        success: false,
        error: { message: '需要管理员权限' }
      });
    }

    const body = (req.body || {}) as { userId?: string; days?: number; pathId?: string };
    const targetUserId = typeof body.userId === 'string' && body.userId.trim() ? body.userId.trim() : req.user?.userId;
    const days = Number.isFinite(Number(body.days)) ? Math.max(1, Math.min(365, Math.round(Number(body.days)))) : 1;
    const pathId = typeof body.pathId === 'string' && body.pathId.trim() ? body.pathId.trim() : undefined;

    if (!targetUserId) {
      return res.status(400).json({
        success: false,
        error: { message: '缺少 userId' }
      });
    }

    const latestMetric = await learningStateService.getLatestMetricRecord(targetUserId);

    const before = await learnerSnapshotService.getSnapshot({
      userId: targetUserId,
      learningPathId: pathId,
      mode: pathId ? 'path' : 'global',
    });

    const simulatedAsOf = new Date();
    simulatedAsOf.setDate(simulatedAsOf.getDate() + days);

    if (!latestMetric) {
      return res.json({
        success: true,
        data: {
          dayDiff: days,
          simulatedAsOf: simulatedAsOf.toISOString(),
          hasMetricRecord: false,
          before,
          after: null,
        }
      });
    }

    const restoredMetrics = learningStateService.restoreMetrics({
      lss: latestMetric.lss,
      ktl: latestMetric.ktl,
      lf: latestMetric.lf,
      lsb: latestMetric.lsb,
      timestamp: latestMetric.calculatedAt,
    }, simulatedAsOf);

    const after = await learnerSnapshotService.previewSnapshotFromMetrics({
      userId: targetUserId,
      learningPathId: pathId,
      mode: pathId ? 'path' : 'global',
      metrics: restoredMetrics,
      generatedAt: simulatedAsOf,
    });

    return res.json({
      success: true,
      data: {
        dayDiff: days,
        simulatedAsOf: simulatedAsOf.toISOString(),
        latestMetricAt: latestMetric.calculatedAt.toISOString(),
        hasMetricRecord: true,
        before,
        after,
      }
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { message: error.message || '模拟自然天推进失败' }
    });
  }
});

// ===== 持久事件 outbox 死信运维 =====
// dead 是无出口终态：worker 不再拾取，此前没有任何管理手段。运维修复根因后
// 先 GET 查看死信清单，确认后 POST 重置回 pending 由 worker 重放。

router.get('/devtools/outbox/dead', async (req: Request, res: Response) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) {
      return res.status(403).json({ success: false, error: { message: '需要管理员权限' } });
    }

    const { deadCount, items } = await getDeadOutboxSummary();

    return res.json({
      success: true,
      data: { deadCount, items }
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { message: error.message || '查询死信失败' }
    });
  }
});

router.post('/devtools/outbox/requeue-dead', validateBody(devtoolsOutboxRequeueBodySchema), async (req: Request, res: Response) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) {
      return res.status(403).json({ success: false, error: { message: '需要管理员权限' } });
    }

    const body = (req.body || {}) as { eventType?: string; force?: boolean };
    const eventType = typeof body.eventType === 'string' && body.eventType.trim() ? body.eventType.trim() : undefined;
    const force = body.force === true;

    const requeued = await requeueDeadOutboxEvents(eventType, { force });
    return res.json({
      success: true,
      data: { requeued, eventType: eventType || 'all', force }
    });
  } catch (error: any) {
    const status = error?.code === 'OUTBOX_DEAD_LETTER_ROOT_CAUSE' ? 409 : 500;
    return res.status(status).json({
      success: false,
      error: {
        message: error.message || '死信重置失败',
        ...(error?.code ? { code: error.code } : {}),
      }
    });
  }
});

export default router;
