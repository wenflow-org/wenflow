import { Router, type Request } from 'express';
import { authMiddleware } from '../middleware/auth.middleware';
import { dashboardGuidanceSnapshotService } from '../services/learner/DashboardGuidanceSnapshotService';
import { learningStateGuidanceService } from '../services/learner/LearningStateGuidanceService';
import { GUIDANCE_VIEWS, isGuidanceView } from '../skills/profile-adaptive-copy/views';
import authService from '../services/auth/auth.service';
import { logger } from '../utils/logger';
import { AppError, BadRequestError, UnauthorizedError } from '../core/app-error';

const router = Router();

router.use(authMiddleware);

router.get('/copy', async (req: Request, res, next) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return next(new UnauthorizedError('未登录'));
    }

    const requested = typeof req.query.view === 'string' ? req.query.view : 'dashboard';
    // 安全加固：不再信任客户端 X-Source-Entry 头，debug 决策仅基于服务端会话身份
    const debugOperatorId = req.user?.projection?.issuedByAdminId || userId;
    // req.user.isAdmin 为真时短路，避免多余查询
    const canIncludeDebug = req.user?.isAdmin === true
      || (debugOperatorId ? (await authService.isUserAdmin(debugOperatorId)) === true : false);

    // 视图白名单与 skill 声明同源（skills/profile-adaptive-copy/views.ts）：声明几个视图就受理几个，
    // 不再出现「声明 4 个 / 实际 1 个可达」或反向的假声明。
    if (!isGuidanceView(requested)) {
      return next(new BadRequestError(`adaptive-guidance/copy 仅支持 ${GUIDANCE_VIEWS.join(' / ')} 视图`));
    }

    if (requested === 'learning-state') {
      const forceRefresh = req.query.refresh === '1';
      // 本视图的 copy 由 LearningStateGuidanceService 自己生成（view='learning-state'），
      // 不是 dashboard 快照借来的——两页口径不同，载荷里也不再需要「来源视图」这类说明字段。
      const payload = await learningStateGuidanceService.get(userId, { forceRefresh });
      return res.json({
        success: true,
        data: payload
          ? {
              view: payload.view,
              copy: payload.copy,
              summary: payload.summary,
              decisions: payload.decisions || [],
              review: payload.review ?? null,
              source: payload.source,
              generatedAt: payload.generatedAt,
              ...(canIncludeDebug && payload.debug ? { debug: payload.debug } : {}),
            }
          : null,
      });
    }

    const snapshot = await dashboardGuidanceSnapshotService.get(userId);
    return res.json({
      success: true,
      data: snapshot
        ? {
            view: snapshot.view,
            copy: snapshot.copy,
            summary: snapshot.summary,
            review: snapshot.review ?? null,
            decisions: snapshot.decisions ?? [],
            ...(canIncludeDebug && snapshot.debug ? { debug: snapshot.debug } : {}),
          }
        : null,
    });
  } catch (error) {
    const message = error instanceof Error && error.message
      ? error.message
      : error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' && error.message
        ? error.message
        : String(error);
    logger.error('[adaptive-guidance] copy failed', { error: message });
    return next(new AppError(message || '生成引导文案失败', { status: 500, expose: true }));
  }
});

export default router;
