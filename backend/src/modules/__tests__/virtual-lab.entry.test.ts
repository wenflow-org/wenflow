import type express from 'express';
import type { Router } from 'express';
import {
  isVirtualLabEnabled,
  mountVirtualLabRoutes,
  registerVirtualLabBackgroundJobHandlers,
  runVirtualLabStartupRecovery,
  startVirtualLabSchedulers,
  stopVirtualLab,
  type VirtualLabAutopilotLike,
  type VirtualLabReclaimServiceLike,
} from '../virtual-lab';

jest.mock('../virtual-lab/routes/virtual-learners.story-drafts', () => ({
  registerStoryDraftBackgroundJobHandlers: jest.fn(),
}));

function fakeApp(): { use: jest.Mock; app: express.Express } {
  const use = jest.fn();
  return { use, app: { use } as unknown as express.Express };
}

function reclaimSpy(): jest.Mocked<VirtualLabReclaimServiceLike> {
  return {
    start: jest.fn(),
    stop: jest.fn().mockResolvedValue(undefined),
  };
}

function autopilotSpy(): jest.Mocked<VirtualLabAutopilotLike> {
  return {
    clearOrphanedLeases: jest.fn().mockResolvedValue(undefined),
    reconcileStaleRuns: jest.fn().mockResolvedValue(undefined),
    startReconcileScheduler: jest.fn(),
    stopReconcileScheduler: jest.fn(),
  };
}

describe('modules/virtual-lab 公开入口', () => {
  const original = process.env.ENABLE_VIRTUAL_LAB;
  const lifecycle = { isDraining: () => false };

  beforeEach(() => {
    delete process.env.ENABLE_VIRTUAL_LAB;
  });

  afterEach(async () => {
    await stopVirtualLab();
    if (original === undefined) delete process.env.ENABLE_VIRTUAL_LAB;
    else process.env.ENABLE_VIRTUAL_LAB = original;
  });

  it('导出开关与生命周期函数（bootstrap 只依赖该入口）', () => {
    expect(typeof isVirtualLabEnabled).toBe('function');
    expect(typeof mountVirtualLabRoutes).toBe('function');
    expect(typeof startVirtualLabSchedulers).toBe('function');
    expect(typeof runVirtualLabStartupRecovery).toBe('function');
    expect(typeof stopVirtualLab).toBe('function');
    expect(typeof registerVirtualLabBackgroundJobHandlers).toBe('function');
  });

  describe('ENABLE_VIRTUAL_LAB=false', () => {
    beforeEach(() => {
      process.env.ENABLE_VIRTUAL_LAB = 'false';
    });

    it('不挂载 virtual-learners 路由', () => {
      const { use, app } = fakeApp();
      const router = {} as Router;
      const mounted = mountVirtualLabRoutes(app, [], { router });
      expect(mounted).toBe(false);
      expect(use).not.toHaveBeenCalled();
    });

    it('不启动虚拟会话回收/日期模拟调度器', () => {
      const reclaim = reclaimSpy();
      const startSimulatedDay = jest.fn();
      const started = startVirtualLabSchedulers(lifecycle, {
        reclaimService: reclaim,
        startSimulatedDay,
      });
      expect(started).toBe(false);
      expect(reclaim.start).not.toHaveBeenCalled();
      expect(startSimulatedDay).not.toHaveBeenCalled();
    });

    it('不注册虚拟实验室后台队列 handler', () => {
      const { registerStoryDraftBackgroundJobHandlers } = jest.requireMock(
        '../virtual-lab/routes/virtual-learners.story-drafts',
      ) as { registerStoryDraftBackgroundJobHandlers: jest.Mock };
      registerStoryDraftBackgroundJobHandlers.mockClear();
      expect(registerVirtualLabBackgroundJobHandlers()).toBe(false);
      expect(registerStoryDraftBackgroundJobHandlers).not.toHaveBeenCalled();
    });

    it('不执行启动恢复（不清理租约/收据、不对账 autopilot）', async () => {
      const autopilot = autopilotSpy();
      const failOrphanedProcessingReceipts = jest.fn().mockResolvedValue(0);
      const runFastReclaimOnce = jest.fn().mockResolvedValue(undefined);
      const ran = await runVirtualLabStartupRecovery({
        autopilot,
        failOrphanedProcessingReceipts,
        runFastReclaimOnce,
      });
      expect(ran).toBe(false);
      expect(autopilot.clearOrphanedLeases).not.toHaveBeenCalled();
      expect(failOrphanedProcessingReceipts).not.toHaveBeenCalled();
      expect(autopilot.reconcileStaleRuns).not.toHaveBeenCalled();
      expect(autopilot.startReconcileScheduler).not.toHaveBeenCalled();
      expect(runFastReclaimOnce).not.toHaveBeenCalled();
    });
  });

  describe('ENABLE_VIRTUAL_LAB 开启（缺省）', () => {
    it('挂载 virtual-learners 路由到 /api/admin/virtual-learners', () => {
      const { use, app } = fakeApp();
      const router = {} as Router;
      const mounted = mountVirtualLabRoutes(app, [], { router });
      expect(mounted).toBe(true);
      expect(use).toHaveBeenCalledTimes(1);
      expect(use).toHaveBeenCalledWith('/api/admin/virtual-learners', router);
    });

    it('注册虚拟实验室后台队列 handler', () => {
      const { registerStoryDraftBackgroundJobHandlers } = jest.requireMock(
        '../virtual-lab/routes/virtual-learners.story-drafts',
      ) as { registerStoryDraftBackgroundJobHandlers: jest.Mock };
      registerStoryDraftBackgroundJobHandlers.mockClear();
      expect(registerVirtualLabBackgroundJobHandlers()).toBe(true);
      expect(registerStoryDraftBackgroundJobHandlers).toHaveBeenCalledTimes(1);
    });

    it('启动回收调度器与日期模拟调度器，stop 时停止回收器', async () => {
      const reclaim = reclaimSpy();
      const startSimulatedDay = jest.fn();
      const started = startVirtualLabSchedulers(lifecycle, {
        reclaimService: reclaim,
        startSimulatedDay,
      });
      expect(started).toBe(true);
      expect(reclaim.start).toHaveBeenCalledWith(lifecycle);
      expect(startSimulatedDay).toHaveBeenCalledTimes(1);

      await stopVirtualLab();
      expect(reclaim.stop).toHaveBeenCalledTimes(1);
    });

    it('执行启动恢复并在关闭时停止 autopilot 对账', async () => {
      const autopilot = autopilotSpy();
      const failOrphanedProcessingReceipts = jest.fn().mockResolvedValue(0);
      const runFastReclaimOnce = jest.fn().mockResolvedValue(undefined);
      const ran = await runVirtualLabStartupRecovery({
        autopilot,
        failOrphanedProcessingReceipts,
        runFastReclaimOnce,
      });
      expect(ran).toBe(true);
      expect(autopilot.clearOrphanedLeases).toHaveBeenCalledTimes(1);
      expect(failOrphanedProcessingReceipts).toHaveBeenCalledTimes(1);
      // VLAB-01：启动恢复必须标记 startup=true，立即收敛上一进程遗留的 running（不等 10 分钟心跳）
      expect(autopilot.reconcileStaleRuns).toHaveBeenCalledTimes(1);
      expect(autopilot.reconcileStaleRuns).toHaveBeenCalledWith({ startup: true });
      expect(autopilot.startReconcileScheduler).toHaveBeenCalledTimes(1);
      expect(runFastReclaimOnce).toHaveBeenCalledTimes(1);

      await stopVirtualLab();
      expect(autopilot.stopReconcileScheduler).toHaveBeenCalledTimes(1);
    });
  });
});
