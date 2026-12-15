/**
 * P2-2 回归：多阶段下游重排（fromStageNumber → executeDownstreamReplan）在后台作业里
 * 异步改写各阶段任务。请求入口在**入队前**已调过一次 refreshInBackground，但那时任务还没
 * 真正重排；成功收尾后不补刷新，Dashboard 引导快照会一直停在重排前的旧路径上。
 *
 * 这里直接驱动导出给测试的 executeDownstreamReplan（与 durable job handler 共用同一实现），
 * 锁两件事：① 成功收尾后调用 refreshInBackground(userId, 'path-replanned')；② 失败路径不误报。
 */
const mockTx = {
  learning_paths: { findUnique: jest.fn(), update: jest.fn() },
  path_generation_runs: { update: jest.fn() },
};

jest.mock('../../../../config/database', () => ({
  __esModule: true,
  default: {
    learning_paths: { findUnique: jest.fn() },
    milestones: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  },
}));
jest.mock('../../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../../utils/with-transaction', () => ({
  __esModule: true,
  withTransaction: jest.fn(),
}));
jest.mock('../../../learner/LearnerSnapshotRefreshService', () => ({
  learnerSnapshotRefreshService: { refresh: jest.fn(async () => ({ replanSignal: { shouldSuggest: false } })) },
}));
jest.mock('../../../learner/LearnerProjectionService', () => ({
  learnerProjectionService: { toReplanProjection: jest.fn(() => null) },
}));
jest.mock('../../../learner/DashboardGuidanceSnapshotService', () => ({
  dashboardGuidanceSnapshotService: { refreshInBackground: jest.fn() },
}));
jest.mock('../../path-generation-status', () => {
  const actual = jest.requireActual('../../path-generation-status');
  return { ...actual, assertGenerationRunFence: jest.fn(), assertStageTasksPresent: jest.fn() };
});
jest.mock('../../path-mutation-safety', () => {
  const actual = jest.requireActual('../../path-mutation-safety');
  return { ...actual, assertPathMutationSafe: jest.fn() };
});
jest.mock('../path-replan.redesign', () => {
  const actual = jest.requireActual('../path-replan.redesign');
  return { ...actual, redesignMilestoneTasks: jest.fn() };
});
jest.mock('../../generation/run-lifecycle', () => {
  const actual = jest.requireActual('../../generation/run-lifecycle');
  return {
    ...actual,
    startGenerationHeartbeat: jest.fn(),
    heartbeatGenerationRun: jest.fn(),
    restorePathStatusAfterRunSettled: jest.fn(),
    restorePathAfterMutationConflict: jest.fn(),
    updatePathGenerationStatus: jest.fn(),
    failGenerationRun: jest.fn(),
  };
});
jest.mock('../path-replan-snapshot', () => {
  const actual = jest.requireActual('../path-replan-snapshot');
  return {
    ...actual,
    buildReplanContentSnapshot: jest.fn(),
    readReplanSnapshots: jest.fn(),
    appendReplanSnapshot: jest.fn(),
  };
});

import prisma from '../../../../config/database';
import { withTransaction } from '../../../../utils/with-transaction';
import { executeDownstreamReplan } from '../path-replan.service';
import { dashboardGuidanceSnapshotService } from '../../../learner/DashboardGuidanceSnapshotService';
import { redesignMilestoneTasks } from '../path-replan.redesign';
import {
  startGenerationHeartbeat,
  heartbeatGenerationRun,
  restorePathStatusAfterRunSettled,
  updatePathGenerationStatus,
  failGenerationRun,
} from '../../generation/run-lifecycle';
import { assertGenerationRunFence } from '../../path-generation-status';
import {
  buildReplanContentSnapshot,
  readReplanSnapshots,
  appendReplanSnapshot,
} from '../path-replan-snapshot';

const prismaMock = prisma as unknown as {
  learning_paths: { findUnique: jest.Mock };
  milestones: { findUnique: jest.Mock };
  $transaction: jest.Mock;
};
const refreshInBackground = dashboardGuidanceSnapshotService.refreshInBackground as jest.Mock;
const redesign = redesignMilestoneTasks as jest.Mock;

const freshPath = {
  id: 'lp-1',
  estimatedHours: 10,
  milestones: [
    { id: 'ms-2', stageNumber: 2, status: 'unlocked', title: 'M2', updatedAt: new Date(), subtasks: [{ id: 't-2', status: 'todo', updatedAt: new Date() }] },
    { id: 'ms-3', stageNumber: 3, status: 'unlocked', title: 'M3', updatedAt: new Date(), subtasks: [{ id: 't-3', status: 'todo', updatedAt: new Date() }] },
  ],
};

const rangeContext = () => ({
  pathId: 'lp-1',
  userId: 'u-1',
  fromStageNumber: 2,
  stageCount: 2,
  data: { pathId: 'lp-1', userId: 'u-1', fromStageNumber: 2, reason: '调整', mode: 'overwrite', triggerSource: 'api' },
  learnerReplanProjection: null,
  runId: 'run-1',
}) as unknown as Parameters<typeof executeDownstreamReplan>[0];

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.learning_paths.findUnique.mockResolvedValue(freshPath);
  prismaMock.milestones.findUnique.mockImplementation(async (args: { where: { id: string } }) => ({
    id: args.where.id, stageNumber: 2, status: 'unlocked', title: 'M2', subtasks: [],
  }));
  prismaMock.$transaction.mockImplementation(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx));
  (withTransaction as jest.Mock).mockImplementation(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx));
  mockTx.learning_paths.findUnique.mockResolvedValue({ aiPromptTemplate: null });
  mockTx.learning_paths.update.mockResolvedValue({});
  mockTx.path_generation_runs.update.mockResolvedValue({});
  (startGenerationHeartbeat as jest.Mock).mockReturnValue(jest.fn());
  (heartbeatGenerationRun as jest.Mock).mockResolvedValue(undefined);
  (restorePathStatusAfterRunSettled as jest.Mock).mockResolvedValue(undefined);
  (updatePathGenerationStatus as jest.Mock).mockResolvedValue(undefined);
  (failGenerationRun as jest.Mock).mockResolvedValue(undefined);
  (assertGenerationRunFence as jest.Mock).mockResolvedValue(undefined);
  (buildReplanContentSnapshot as jest.Mock).mockReturnValue({ priorTaskIds: ['old-1'], milestones: [{ id: 'old-m' }] });
  (readReplanSnapshots as jest.Mock).mockReturnValue([]);
  (appendReplanSnapshot as jest.Mock).mockReturnValue('{}');
  redesign.mockResolvedValue({ redesignedTaskCount: 1, preservedCompletedTaskCount: 0 });
});

describe('executeDownstreamReplan：成功收尾后刷新 Dashboard 引导快照（P2-2）', () => {
  it('两阶段重排成功 → 收尾后以 runId 唯一键调用 refreshInBackground(userId, path-replanned)', async () => {
    await executeDownstreamReplan(rangeContext());

    expect(redesign).toHaveBeenCalledTimes(2);
    expect(refreshInBackground).toHaveBeenCalledTimes(1);
    // P2-2：完成态刷新必须避开请求期同一分钟桶的去重键，否则同分钟完成会被复用成旧行。
    expect(refreshInBackground).toHaveBeenCalledWith('u-1', 'path-replanned', {
      dedupeId: 'replan-complete:run-1',
    });
    // 收尾 run 成功落库（不是只在入队前刷新）
    expect(mockTx.path_generation_runs.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'run-1' },
      data: expect.objectContaining({ status: 'succeeded' }),
    }));
  });

  it('重排失败 → 不调用 refreshInBackground（不把失败误报为已重排）', async () => {
    redesign.mockRejectedValueOnce(new Error('design boom'));

    await expect(executeDownstreamReplan(rangeContext())).rejects.toThrow('design boom');

    expect(refreshInBackground).not.toHaveBeenCalled();
    expect(updatePathGenerationStatus).toHaveBeenCalled();
    expect(failGenerationRun).toHaveBeenCalled();
  });
});
