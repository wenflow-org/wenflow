/**
 * 运营可观测读侧（2026-10-21）：把两个原本只在 CLI/日志里的指标接到管理端。
 *
 * - GET /api/admin/ops/throughput?window=60&minRpm=20
 *   批量吞吐 rpm 与「连续低于下限」告警（口径与 `services/ops/throughput` 的 `summarizeThroughput` 同一纯函数）。
 * - GET /api/admin/ops/insight-reliability?userId=...&pathId=...
 *   建议归因/状态评审的可证伪断言命中率（insight-calibration 单源，n<5 时 hitRate=null）。
 * - GET /api/admin/ops/answer-exposure-logs?userId=&pathId=&sessionId=&limit=
 *   C7 答案暴露日志只读查询（跨用户；仅元数据/hash/诊断，不含学习者原文）。
 */
import express from 'express';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, isAppError } from '../../core/app-error';
import { summarizeThroughput, applyThroughputActivity, BATCH_HEARTBEAT_STALE_MINUTES } from '../../services/ops/throughput';
import {
  loadThroughputSnapshot,
  markBatchHeartbeat,
  stopBatchHeartbeat,
} from '../../services/ops/ops-observability.repo';
import { insightCalibrationService } from '../../services/learner/insight-calibration.service';
import { listAnswerExposureLogsForAdmin } from '../../services/ai-teaching/transfer-evidence';

const router = express.Router();

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/* 跑批心跳 / 停止：runId 沿用 String().trim() 口径，必填且不超过 120 字符。 */
const batchHeartbeatBodySchema = z.object({
  runId: z.preprocess(
    (value) => String(value || '').trim(),
    z.string().min(1).max(120)
  ),
}).passthrough();

router.get('/throughput', async (req, res, next) => {
  try {
    const windowMinutes = clampInt(req.query.window, 60, 5, 1440);
    const minRpm = clampInt(req.query.minRpm, 20, 1, 10000);
    const since = new Date(Date.now() - windowMinutes * 60 * 1000);
    const now = new Date();
    const [rows, activeSessions, activeBatches, activeLeases] = await loadThroughputSnapshot(since, now);
    const report = applyThroughputActivity(
      summarizeThroughput(rows, { windowMinutes, minRpm }),
      { activeSessions, activeBatches, activeLeases },
    );
    res.json({ success: true, data: report });
  } catch (error: unknown) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : '吞吐审计失败', { status: 500, expose: true }));
  }
});

/* 跑批心跳：脚本在跑批期间每 30s 调用一次；没有心跳的 running 批次不再算活动信号。
   real-account learn-drive 等不创建 virtual_sessions 的批次也靠这条进入吞吐监控。 */
router.post('/batch-heartbeat', validateBody(batchHeartbeatBodySchema), async (req, res, next) => {
  try {
    const runId = String(req.body?.runId || '').trim();
    if (!runId || runId.length > 120) {
      throw new BadRequestError('runId 必填且不超过 120 字符');
    }
    const id = `hb:${runId}`;
    await markBatchHeartbeat(id);
    res.json({
      success: true,
      data: { id, runId, staleAfterMinutes: BATCH_HEARTBEAT_STALE_MINUTES },
    });
  } catch (error: unknown) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : '心跳写入失败', { status: 500, expose: true }));
  }
});

router.post('/batch-heartbeat/stop', validateBody(batchHeartbeatBodySchema), async (req, res, next) => {
  try {
    const runId = String(req.body?.runId || '').trim();
    if (!runId || runId.length > 120) {
      throw new BadRequestError('runId 必填且不超过 120 字符');
    }
    const stopped = await stopBatchHeartbeat(`hb:${runId}`);
    res.json({ success: true, data: { runId, stopped } });
  } catch (error: unknown) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : '心跳停止失败', { status: 500, expose: true }));
  }
});

router.get('/insight-reliability', async (req, res, next) => {
  try {
    const userId = String(req.query.userId || '');
    if (!userId) {
      throw new BadRequestError('缺少 userId');
    }
    const pathId = typeof req.query.pathId === 'string' && req.query.pathId ? req.query.pathId : null;
    // 本端点只服务管理端「建议归因命中率」卡片（replan_attribution）。
    // 不传 onlyInsightTypes 会把状态评审的 insights / falsifiable_claim 一起算进来，
    // 指标口径与卡片标题不一致——这里显式只取 replan_attribution。
    const reliability = await insightCalibrationService.getReliability(userId, pathId, {
      onlyInsightTypes: ['replan_attribution'],
    });
    res.json({ success: true, data: reliability });
  } catch (error: unknown) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : '读取洞察可靠性失败', { status: 500, expose: true }));
  }
});

/* C7 答案暴露日志（管理端只读）：读取独立 answer_exposure_log 元数据（不含学习者原文）。
   userId/pathId/sessionId 均可选（空串视为不过滤）；limit 默认 50，夹在 1..200。 */
router.get('/answer-exposure-logs', async (req, res, next) => {
  try {
    const text = (value: unknown): string => {
      if (typeof value === 'string') return value.trim();
      if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim();
      return '';
    };
    const userId = text(req.query.userId);
    const pathId = text(req.query.pathId);
    const sessionId = text(req.query.sessionId);
    const rawLimit = req.query.limit;
    const limit = rawLimit === undefined || rawLimit === '' ? 50 : clampInt(rawLimit, 50, 1, 200);
    const items = await listAnswerExposureLogsForAdmin({
      userId: userId || null,
      pathId: pathId || null,
      sessionId: sessionId || null,
      limit,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: { items, count: items.length } });
  } catch (error: unknown) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError('读取答案暴露日志失败', { status: 500, expose: true }));
  }
});

export default router;
