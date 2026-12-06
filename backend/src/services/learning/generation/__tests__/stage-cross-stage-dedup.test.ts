const mockRecordDegradation = jest.fn();

jest.mock('../../../../skills/degradation-telemetry', () => ({
  recordDegradation: (...args: unknown[]) => mockRecordDegradation(...args),
}));

jest.mock('../../../../utils/logger', () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { applyCrossStageDedup, resolveCrossStageDedupMode } from '../stage-cross-stage-dedup';

describe('stage-cross-stage-dedup · 非破坏性默认模式', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.CROSS_STAGE_DEDUP_MODE;
  });

  it('默认 mode=observe：检出近似复读但保留全部任务（0 删除）并记观测台账', () => {
    expect(resolveCrossStageDedupMode()).toBe('observe');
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

  it('显式 mode=drop 时仍按原口径删除跨阶段复读任务', () => {
    const stageOutputs = [
      { stageNumber: 1, subtasks: [{ title: '用实验对照分析期望收益与风险偏好' }, { title: '计算保险期望赔付' }] },
      { stageNumber: 2, subtasks: [{ title: '用实验对照分析期望收益与风险偏好！' }, { title: '识别生活中的锚定效应' }] },
    ];

    const droppedCount = applyCrossStageDedup({
      pathId: 'path-1',
      existingStageTitles: new Map(),
      stageDesignOutputs: stageOutputs,
      mode: 'drop',
    });

    expect(droppedCount).toBe(1);
    expect(stageOutputs[1].subtasks).toHaveLength(1);
    expect(mockRecordDegradation).toHaveBeenCalledWith(
      expect.objectContaining({
        mitigationApplied: 'drop-cross-stage-duplicate-titles',
      }),
    );
  });
});
