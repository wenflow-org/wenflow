jest.mock('../../../../config/database', () => ({
  __esModule: true,
  default: {
    learning_paths: { findUnique: jest.fn(), update: jest.fn() },
  },
}));

jest.mock('../../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('../../../learner/concept-graph.service', () => ({
  conceptGraphService: { materializePathGraph: jest.fn() },
}));

import { mapAndPersistKcAnnotation } from '../kc-annotation';

describe('mapAndPersistKcAnnotation 持久化失败语义', () => {
  it('persist 抛出异常时返回 null，不误报成功', async () => {
    const callSkill = jest.fn().mockResolvedValue({
      success: true,
      output: {
        conceptKcs: [
          {
            conceptName: '向量空间',
            kcs: [{ kcId: 'kc-1a', name: '线性无关判定', bloomLevel: 'apply' }],
          },
        ],
        taskKcLinks: [{ taskKey: 't1', kcIds: ['kc-1a'], isPrimary: true }],
        kcGraph: { edges: [] },
      },
    });

    const persist = jest.fn().mockRejectedValue(new Error('DB_WRITE_FAILED'));
    const materialize = jest.fn();

    const result = await mapAndPersistKcAnnotation({
      pathId: 'path-1',
      userId: 'user-1',
      template: {},
      milestones: [{ stageNumber: 1, title: '阶段1', coreConcept: '向量空间' }],
      subtasks: [{ taskKey: 't1', title: '任务1', type: 'concept' }],
      callSkill,
      persist,
      materialize,
    });

    expect(callSkill).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(materialize).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });
});
