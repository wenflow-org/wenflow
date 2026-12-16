import express from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { registerPlatformLogListRoutes, registerPlatformLogDetailRoutes } from './platform.logs.routes';
import { platformLogsDeps } from './platform.helpers';
import { registerPlatformRegistrationRoutes, registerPlatformReliabilityRoutes } from './platform.settings.routes';
import { registerPlatformOverviewRoutes } from './platform.overview.routes';
import { registerPlatformActivityRoutes } from './platform.activity.routes';

// 兼容 re-export：实现已下沉 service 层，单测/既有引用仍从本模块导入。
export { classifyFailureCategory, buildErrorCategoryWhere } from '../../services/admin/failure-classification';
export { buildHourlyTrend } from '../../services/admin/platform-overview.service';
export type { HourlyTrendBucket } from '../../services/admin/platform-overview.service';
export {
  clearOverviewStatsCache,
  warmOverviewStatsCache,
  warmExecLogsStatsCache,
  refreshExecLogsCache,
  __clearExecLogsCachesForTests,
  __expireExecLogsCachesForTests,
} from './platform.caches';

const router = express.Router();
router.use(authMiddleware);

// 路由注册顺序保持与拆分前一致（日志列表/详情夹在设置路由之间）。
registerPlatformRegistrationRoutes(router);
registerPlatformOverviewRoutes(router);
registerPlatformLogListRoutes(router, platformLogsDeps);
registerPlatformReliabilityRoutes(router);
registerPlatformLogDetailRoutes(router, platformLogsDeps);
registerPlatformActivityRoutes(router);

export default router;
