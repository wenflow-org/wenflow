/**
 * 虚拟学习者运行面路由装配（单轨 blackbox-api）：
 * - virtual-learners.assisted-blackbox.ts    黑盒实验 / autopilot / hold / 僵尸回收 / 批量终止
 * - virtual-learners.assisted-path.ts        path-status 只读查询
 * - virtual-learners.assisted-simulation.ts  模拟配置 / 时钟重置 / advance-day
 * - virtual-learners.assisted-ops.ts         日志 / 删除 / 对比 / 批量 / 卡库
 */
import type { Router } from 'express';
import { registerAssistedBlackboxRoutes } from './virtual-learners.assisted-blackbox';
import { registerAssistedPathRoutes } from './virtual-learners.assisted-path';
import { registerAssistedSimulationRoutes } from './virtual-learners.assisted-simulation';
import { registerAssistedOpsRoutes } from './virtual-learners.assisted-ops';

export function registerAssistedRuntimeRoutes(router: Router): void {
  registerAssistedBlackboxRoutes(router);
  registerAssistedPathRoutes(router);
  registerAssistedSimulationRoutes(router);
  registerAssistedOpsRoutes(router);
}
