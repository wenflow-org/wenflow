/**
 * 开放专题包只读路由。
 *
 * 挂载: /api/topic-packs（用户态鉴权 authMiddleware，与 /api/materials 同档）
 *
 * 学习者对专题无感（2026-12-13）：会话归属由 /api/goal-conversation/start 在服务端解析，
 * C 端不再调用这两个接口；保留给入口链接核验与验收脚本（topic-pack-source-e2e）。
 *
 * 只暴露安全子集：专题名/简介/受众/边界/资料 chips。
 * 不返回 accessCodeHash、createdBy、内部审计字段。
 * 404 条件：不存在 / 非 active / 入口未开；口令开启时缺省或错误 → 403。
 */
import express, { Request, Response } from 'express';
import { logger } from '../utils/logger';
import { getPublicTopicPack, getPublicTopicPackMaterials } from '../services/topic-pack/topic-pack.service';

const router = express.Router();

function sendError(res: Response, error: unknown) {
  const status = (error as { status?: unknown })?.status;
  const message = (error as { message?: unknown })?.message;
  if (typeof status === 'number' && status >= 400 && status < 600) {
    return res.status(status).json({ success: false, error: typeof message === 'string' ? message : '方向加载失败' });
  }
  logger.error('专题入口加载失败:', error);
  return res.status(500).json({ success: false, error: '方向加载失败' });
}

/** 专题入口元信息（安全子集）。 */
router.get('/:slug', async (req: Request, res: Response) => {
  try {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    res.json({ success: true, data: await getPublicTopicPack(req.params.slug, code) });
  } catch (error) {
    sendError(res, error);
  }
});

/** 专题资料 chips（安全子集）。 */
router.get('/:slug/materials', async (req: Request, res: Response) => {
  try {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    res.json({ success: true, data: await getPublicTopicPackMaterials(req.params.slug, code) });
  } catch (error) {
    sendError(res, error);
  }
});

export default router;
