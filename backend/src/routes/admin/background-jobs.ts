/**
 * 后台任务队列运维（审计 B-07）。
 *
 * 背景：durable 队列（background_jobs）此前没有任何管理端读/重排入口——failed 是终态，
 * 不走 enqueue 的话 failed 行再不会被 worker 拾取，运营只能直接改库。这里补最小集合：
 * - GET  /api/admin/background-jobs?status=&jobType=&limit=  查看队列与各状态计数（含 lastError）
 * - POST /api/admin/background-jobs/:id/requeue            重排 failed / cancelled 行（attempts 归零）
 * - POST /api/admin/background-jobs/:id/cancel             取消 pending 行（running 交给租约过期回收）
 * 挂载在 adminRouteMiddleware 链内（管理权限 + 审计）。
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { validateQuery } from '../../core/validation';
import { BadRequestError, ConflictError, NotFoundError } from '../../core/app-error';
import {
  listBackgroundJobs,
  requeueBackgroundJob,
  getBackgroundJob,
  cancelBackgroundJob,
} from '../../services/jobs/background-job.service';

const router = express.Router();

const jobId = (raw: unknown): string => String(raw ?? '').trim();

const listQuerySchema = z.object({
  status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']).optional(),
  jobType: z.string().trim().min(1).max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

router.get('/', validateQuery(listQuerySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const query = req.query as unknown as z.infer<typeof listQuerySchema>;
    const data = await listBackgroundJobs({ status: query.status, jobType: query.jobType, limit: query.limit });
    return res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
});

router.post('/:id/requeue', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = jobId(req.params.id);
    if (!id) throw new BadRequestError('缺少任务 id');
    const result = await requeueBackgroundJob(id);
    if (result.ok) {
      return res.json({ success: true, data: { id, status: result.job.status, job: result.job } });
    }
    // 显式按 reason/status 读取失败分支（非严格判别收窄下也稳定）
    const failure = result as { reason?: string; status?: string };
    if (failure.reason === 'not_found') throw new NotFoundError('后台任务不存在');
    throw new ConflictError(`当前状态（${failure.status ?? 'unknown'}）不能重新排队；仅 failed / cancelled 任务可重排`);
  } catch (error) {
    return next(error);
  }
});

router.post('/:id/cancel', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = jobId(req.params.id);
    if (!id) throw new BadRequestError('缺少任务 id');
    const job = await getBackgroundJob(id);
    if (!job) throw new NotFoundError('后台任务不存在');
    const cancelled = await cancelBackgroundJob(id);
    if (!cancelled) {
      throw new ConflictError(`当前状态（${job.status}）不能取消；仅 pending 任务可取消，running 任务需等待租约过期回收`);
    }
    return res.json({ success: true, data: { id, status: 'cancelled' } });
  } catch (error) {
    return next(error);
  }
});

export default router;
