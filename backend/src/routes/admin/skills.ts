/**
 * 管理端 Skills API
 *
 * 提供 Skill 管理、监控、测试等功能
 */

import { Router } from 'express';
import { registerSkillCatalogRoutes } from './skills.catalog.routes';
import { registerSkillTrialRoutes } from './skills.trial.routes';
import { registerSkillDiagnosticRoutes } from './skills.diagnostics.routes';
import { registerSkillWorkbenchRoutes } from './skills.workbench.routes';
export { warmSkillListStatsCache } from './skills.helpers';

const router = Router();

// 路由注册顺序保持与拆分前一致：诊断路由位于试跑与工作台路由之间。
registerSkillCatalogRoutes(router);
registerSkillTrialRoutes(router);
registerSkillDiagnosticRoutes(router);
registerSkillWorkbenchRoutes(router);

export default router;
