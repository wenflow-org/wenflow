/**
 * 开放专题包只读路由。
 *
 * 挂载: /api/topic-packs（挂载处使用 `authWithProjectionGrant()` 生成的 fullProjectionAuth，与 /api/materials 同档；允许受 scope 约束的 access-grant 投影）
 *
 * 学习者对专题无感（2026-12-13）：会话归属由 /api/goal-conversation/start 在服务端解析，
 * C 端不再调用这两个接口；保留给入口链接核验与验收脚本（topic-pack-source-e2e）。
 *
 * 只暴露安全子集：专题名/简介/受众/边界/资料 chips。
 * 不返回 accessCodeHash、createdBy、内部审计字段。
 * 404 条件：不存在 / 非 active / 入口未开；口令开启时缺省或错误 → 403。
 *
 * 错误一律 `next(error)` 交给全局错误处理输出统一信封，路由内不手写 4xx/5xx。
 */
import express, { NextFunction, Request, Response } from 'express';
import { AppError } from '../core/app-error';
import { logger } from '../utils/logger';
import { getPublicTopicPack, getPublicTopicPackMaterials } from '../services/topic-pack/topic-pack.service';

const router = express.Router();

/**
 * 带数字 `status` 的业务错误原样交给全局错误处理，按该状态码返回；
 * 其余记日志后包成 500。不依赖 `instanceof`——状态码本身就是契约。
 */
function sendError(next: NextFunction, error: unknown) {
  const status = (error as { status?: unknown })?.status;
  if (typeof status === 'number' && status >= 400 && status < 600) {
    next(error);
    return;
  }
  logger.error('专题入口加载失败:', error);
  next(new AppError('方向加载失败', { status: 500, expose: true }));
}

/** 专题入口元信息（安全子集）。 */
router.get('/:slug', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    res.json({ success: true, data: await getPublicTopicPack(req.params.slug, code) });
  } catch (error) {
    sendError(next, error);
  }
});

/** 专题资料 chips（安全子集）。 */
router.get('/:slug/materials', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    res.json({ success: true, data: await getPublicTopicPackMaterials(req.params.slug, code) });
  } catch (error) {
    sendError(next, error);
  }
});

export default router;
