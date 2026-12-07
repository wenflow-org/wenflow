const mockRecordDegradation = jest.fn();

jest.mock('../../../../skills/degradation-telemetry', () => ({
  recordDegradation: (...args: unknown[]) => mockRecordDegradation(...args),
}));

jest.mock('../../../../utils/logger', () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { applyCrossStageDedup } from '../stage-cross-stage-dedup';

describe('stage-cross-stage-dedup · 只观测不删课', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.CROSS_STAGE_DEDUP_MODE;
  });

  it('检出近似复读但保留全部任务（0 删除）并记观测台账', () => {
    const stageOutputs = [
      { stageNumber: 1, subtasks: [{ title: '用实验对照分析期望收益与风险偏好' }, { title: '计算保险期望赔付' }] },
      { stageNumber: 2, subtasks: [{ title: '用实验对照分析期望收益与风险偏好！' }, { title: '识别生活中的锚定效应' }] },
    ];

    const droppedCount = applyCrossStageDedup({
      pathId: 'path-1',
      existingStageTitles: new Map(),
      stageDesignOutputs: stageOutputs,
    });

    expect(droppedCount).toBe(0);
    expect(stageOutputs[1].subtasks).toHaveLength(2);
    expect(mockRecordDegradation).toHaveBeenCalledWith(
      expect.objectContaining({
        mitigationApplied: 'observe-cross-stage-duplicate-titles',
      }),
    );
  });

  it('环境变量 CROSS_STAGE_DEDUP_MODE=drop 也不再删除（删除路径已退役）', () => {
    process.env.CROSS_STAGE_DEDUP_MODE = 'drop';
    const stageOutputs = [
      { stageNumber: 1, subtasks: [{ title: '用实验对照分析期望收益与风险偏好' }] },
      { stageNumber: 2, subtasks: [{ title: '用实验对照分析期望收益与风险偏好！' }, { title: '识别生活中的锚定效应' }] },
    ];

    expect(applyCrossStageDedup({
      pathId: 'path-1',
      existingStageTitles: new Map(),
      stageDesignOutputs: stageOutputs,
    })).toBe(0);
    expect(stageOutputs[1].subtasks).toHaveLength(2);
  });
});
