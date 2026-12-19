/**
 * 虚拟实验室（virtual-lab）模块唯一公开入口（Phase 4.2）。
 *
 * 目标：bootstrap 只依赖本入口，`ENABLE_VIRTUAL_LAB` 是唯一的可选挂载开关。
 * - 关闭时：不挂载 `/api/admin/virtual-learners`、不启动回收/日期模拟调度器、
 *   不执行启动恢复（不清理租约/收据、不注册 autopilot 周期对账）、不注册后台队列 handler。
 * - 内部实现集中在 `src/modules/virtual-lab/**`；仍与既有域耦合的部分位于
 *   `src/modules/virtual-lab/services`、`src/modules/virtual-lab/routes/virtual-learners*`。本入口用惰性
 *   require 聚合，避免关闭时因 import 触发这些模块的顶层副作用。
 *
 * 事件消费者：当前该域没有独立的 durable consumer（虚拟课堂产生的 learner 事件走通用
 * learner 事件线）。若未来新增 VL 专属消费者，必须在本入口内按开关注册，禁止在
 * bootstrap 里直接注册。
 */
import type express from 'express';
import type { RequestHandler, Router } from 'express';
import type { ApplicationLifecycle } from '../../services/platform/application-lifecycle.service';
import { logger } from '../../utils/logger';
import { isVirtualLabEnabled } from '../../config/virtual-lab';

export { isVirtualLabEnabled, parseVirtualLabEnabled } from '../../config/virtual-lab';

type LifecycleSlice = Pick<ApplicationLifecycle, 'isDraining'>;

/** 虚拟会话回收器的最小契约（生产实现见 virtual-lab/session-reclaim.service）。 */
export interface VirtualLabReclaimServiceLike {
  start(lifecycle?: LifecycleSlice): void;
  stop(): Promise<void>;
}

/** 自动驾驶服务中启动恢复/周期对账所需的最小契约。 */
export interface VirtualLabAutopilotLike {
  clearOrphanedLeases(): Promise<unknown>;
  reconcileStaleRuns(options?: { startup?: boolean }): Promise<unknown>;
  startReconcileScheduler(): void;
  stopReconcileScheduler(): void;
}

export interface VirtualLabRouteMountOptions {
  /** 测试注入；生产省略时按开关惰性加载真实路由模块。 */
  router?: Router;
}

export interface VirtualLabSchedulerDeps {
  reclaimService?: VirtualLabReclaimServiceLike;
  startSimulatedDay?: () => void;
}

export interface VirtualLabRecoveryDeps {
  autopilot?: VirtualLabAutopilotLike;
  failOrphanedProcessingReceipts?: () => Promise<unknown>;
  runFastReclaimOnce?: () => Promise<unknown>;
}

/* eslint-disable @typescript-eslint/no-require-imports -- 入口必须按开关惰性加载真实实现：
 * 关闭 ENABLE_VIRTUAL_LAB 时不得因静态 import 触发路由/服务模块的顶层求值。 */
function loadVirtualLearnersRouter(): Router {
  return (require('./routes/virtual-learners') as typeof import('./routes/virtual-learners')).default;
}

function loadReclaimService(): VirtualLabReclaimServiceLike {
  return (require('./session-reclaim.service') as typeof import('./session-reclaim.service')).virtualSessionReclaimService;
}

function loadAutopilot(): VirtualLabAutopilotLike {
  return (require('./autopilot.service') as typeof import('./autopilot.service')).autopilotService;
}

function loadStartSimulatedDay(): () => void {
  return (require('./services/simulated-day-scheduler') as typeof import('./services/simulated-day-scheduler')).startSimulatedDayScheduler;
}

function loadFailOrphanedProcessingReceipts(): () => Promise<unknown> {
  return (require('./services/operation-receipt.service') as typeof import('./services/operation-receipt.service')).failOrphanedProcessingReceipts;
}

function loadRunFastReclaimOnce(): () => Promise<unknown> {
  const reclaim = loadReclaimService() as VirtualLabReclaimServiceLike & {
    runFastReclaimOnce(options?: unknown): Promise<unknown>;
  };
  return () => reclaim.runFastReclaimOnce();
}

function loadRegisterStoryDraftBackgroundJobHandlers(): () => void {
  return (require('./routes/virtual-learners.story-drafts') as typeof import('./routes/virtual-learners.story-drafts')).registerStoryDraftBackgroundJobHandlers;
}

/** 当前周期调度器是否由本入口启动（用于关闭时只停自己启动的部分）。 */
let activeReclaim: VirtualLabReclaimServiceLike | null = null;
/** 当前 autopilot 周期对账是否由本入口启动。 */
let activeAutopilot: VirtualLabAutopilotLike | null = null;

/**
 * 挂载管理端虚拟学习者路由。返回是否实际挂载。
 * 关闭开关时不加载路由模块、不调用 app.use。
 */
export function mountVirtualLabRoutes(
  app: express.Express,
  middleware: RequestHandler[],
  options: VirtualLabRouteMountOptions = {},
): boolean {
  if (!isVirtualLabEnabled()) return false;
  const router = options.router ?? loadVirtualLearnersRouter();
  app.use('/api/admin/virtual-learners', ...middleware, router);
  return true;
}

/**
 * 注册虚拟实验室域的后台队列 handler（durable followup 泳道）。
 * 关闭开关时不加载路由模块、不注册；返回是否注册。
 */
export function registerVirtualLabBackgroundJobHandlers(): boolean {
  if (!isVirtualLabEnabled()) return false;
  loadRegisterStoryDraftBackgroundJobHandlers()();
  return true;
}

/**
 * 启动虚拟实验室周期调度器（虚拟会话僵尸回收 + 日期模拟自动推进）。返回是否启动。
 * 关闭开关时不加载、不启动任何定时器。
 */
export function startVirtualLabSchedulers(
  lifecycle: LifecycleSlice,
  deps: VirtualLabSchedulerDeps = {},
): boolean {
  if (!isVirtualLabEnabled()) return false;
  const reclaim = deps.reclaimService ?? loadReclaimService();
  const startSimulatedDay = deps.startSimulatedDay ?? loadStartSimulatedDay();
  reclaim.start(lifecycle);
  startSimulatedDay();
  activeReclaim = reclaim;
  return true;
}

/**
 * 进程重启后的虚拟实验室启动恢复。返回是否执行。
 * - 清理残留会话租约与在途收据，避免重启后 409 卡死；
 * - 对账僵尸 autopilot 状态并启动周期对账；
 * - 重启后立即做一次短周期收敛（仅虚拟会话）。
 * 关闭开关时整体跳过（零数据库写入）。
 */
export async function runVirtualLabStartupRecovery(
  deps: VirtualLabRecoveryDeps = {},
): Promise<boolean> {
  if (!isVirtualLabEnabled()) return false;

  const autopilot = deps.autopilot ?? loadAutopilot();
  const failOrphanedReceipts = deps.failOrphanedProcessingReceipts ?? loadFailOrphanedProcessingReceipts();
  const runFastReclaimOnce = deps.runFastReclaimOnce ?? loadRunFastReclaimOnce();

  await autopilot.clearOrphanedLeases().catch((err) => {
    logger.warn('[startup] 清理残留虚拟会话租约失败（不阻断启动）', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
  await failOrphanedReceipts().catch((err) => {
    logger.warn('[startup] 释放重启遗留的在途收据失败（不阻断启动）', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
  // startup=true：已持单实例锁、本进程 runningSessions 为空，DB 里残留的 running/queued 只可能是
  // 上一进程的僵尸——立即收敛为「已暂停/可继续」，不等 10 分钟心跳阈值（VLAB-01）。
  await autopilot.reconcileStaleRuns({ startup: true }).catch((err) => {
    logger.warn('[startup] 自动驾驶僵尸状态对账失败（不阻断启动）', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
  autopilot.startReconcileScheduler();
  activeAutopilot = autopilot;
  await runFastReclaimOnce().catch((err) => {
    logger.warn('[startup] 虚拟会话短周期收敛失败（不阻断启动）', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
  return true;
}

/**
 * 停止本入口启动的虚拟实验室调度器。幂等；关闭开关后仍可安全调用（只停已启动的实例）。
 */
export async function stopVirtualLab(): Promise<void> {
  const reclaim = activeReclaim;
  activeReclaim = null;
  if (reclaim) await reclaim.stop();

  const autopilot = activeAutopilot;
  activeAutopilot = null;
  if (autopilot) autopilot.stopReconcileScheduler();
}
