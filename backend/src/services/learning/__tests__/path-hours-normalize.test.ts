import { normalizePathHoursFromTasks } from '../learning.service';

/**
 * 「预计投入」归一试：展示时长必须以任务分钟汇总为准（1 位小数，不向上取整），
 * 骨架期 path-planning 的 LLM 粗估只保留在 estimatedHoursRaw 供内部参考。
 */
describe('normalizePathHoursFromTasks', () => {
  it('路径小时 = 全部任务分钟合计（1 位小数），不 Σ 阶段取整值；LLM 粗估保留在 raw', () => {
    const path = {
      estimatedHours: 40,
      milestones: [
        {
          id: 'm1',
          stageNumber: 1,
          estimatedHours: 24,
          subtasks: [
            { id: 't1', estimatedMinutes: 60 },
            { id: 't2', estimatedMinutes: 90 },
            { id: 't3', estimatedMinutes: 45 },
          ],
        },
        {
          id: 'm2',
          stageNumber: 2,
          estimatedHours: 16,
          subtasks: [
            { id: 't4', estimatedMinutes: 120 },
            { id: 't5', estimatedMinutes: 90 },
          ],
        },
      ],
    };

    const result = normalizePathHoursFromTasks(path as any);

    // 阶段1: (60+90+45)=195min = 3.25h → 3.3；阶段2: (120+90)=210min = 3.5h（阶段不再向上取整到 4h）
    expect(result.milestones[0].estimatedHours).toBe(3.3);
    expect(result.milestones[1].estimatedHours).toBe(3.5);
    // 路径 = 全部任务合计 405min = 6.75h → 6.8
    expect(result.estimatedHours).toBe(6.8);
    // LLM 粗估保留供内部参考
    expect(result.estimatedHoursRaw).toBe(40);
    expect(result.milestones[0].estimatedHoursRaw).toBe(24);
    expect(result.milestones[1].estimatedHoursRaw).toBe(16);
  });

  it('走查 P8 回归：375 分钟 → 6.3 小时（不再因逐阶段进位算成 7）', () => {
    const path = {
      estimatedHours: 8,
      milestones: [
        { id: 'm1', subtasks: [{ id: 't1', estimatedMinutes: 45 }, { id: 't2', estimatedMinutes: 60 }] },
        { id: 'm2', subtasks: [{ id: 't3', estimatedMinutes: 45 }, { id: 't4', estimatedMinutes: 75 }] },
        { id: 'm3', subtasks: [{ id: 't5', estimatedMinutes: 60 }, { id: 't6', estimatedMinutes: 90 }] },
      ],
    };
    const result = normalizePathHoursFromTasks(path as any);
    // 45+60+45+75+60+90 = 375min = 6.25h → 6.3（旧实现 2+2+3 = 7）
    expect(result.estimatedHours).toBe(6.3);
  });

  it('阶段小时如实等于任务分钟之和（一位小数），不向上取整：一节 25 分钟的课就是 0.4h', () => {
    const path = {
      estimatedHours: 3,
      milestones: [
        {
          id: 'm1',
          estimatedHours: 2,
          subtasks: [
            { id: 't1', estimatedMinutes: 30 },
            { id: 't2', estimatedMinutes: 25 },
          ],
        },
        { id: 'm2', estimatedHours: 1, subtasks: [{ id: 't3', estimatedMinutes: 25 }] },
      ],
    };
    const result = normalizePathHoursFromTasks(path as any);
    // m1: 55min = 0.92h → 0.9；m2: 25min = 0.42h → 0.4（旧口径各自进位成 1h + 1h）
    expect(result.milestones[0].estimatedHours).toBe(0.9);
    expect(result.milestones[1].estimatedHours).toBe(0.4);
    // 路径 = 80min = 1.33h → 1.3（旧口径 2h）
    expect(result.estimatedHours).toBe(1.3);
  });

  it('无任务（骨架期/生成中）时保留 LLM 原值', () => {
    const path = {
      estimatedHours: 12,
      milestones: [
        { id: 'm1', estimatedHours: 6, subtasks: [] },
        { id: 'm2', estimatedHours: 6, subtasks: [] },
      ],
    };
    const result = normalizePathHoursFromTasks(path as any);
    expect(result.estimatedHours).toBe(12);
    expect(result.milestones[0].estimatedHours).toBe(6);
    expect(result.estimatedHoursRaw).toBe(12);
  });

  it('部分阶段有任务时只归一有任务的阶段，路径按已归一阶段求和', () => {
    const path = {
      estimatedHours: 30,
      milestones: [
        {
          id: 'm1',
          estimatedHours: 10,
          subtasks: [
            { id: 't1', estimatedMinutes: 30 },
            { id: 't2', estimatedMinutes: 30 },
          ],
        },
        { id: 'm2', estimatedHours: 20, subtasks: [] },
      ],
    };
    const result = normalizePathHoursFromTasks(path as any);
    // m1: 60min → 1h；m2 无任务保留 20h；路径 = 1 + 20 = 21h
    expect(result.milestones[0].estimatedHours).toBe(1);
    expect(result.milestones[1].estimatedHours).toBe(20);
    expect(result.estimatedHours).toBe(21);
  });

  it('任务缺省分钟按 0 处理，全 0 时按下限 0.1h 展示', () => {
    const path = {
      estimatedHours: 5,
      milestones: [
        {
          id: 'm1',
          estimatedHours: 5,
          subtasks: [{ id: 't1' }, { id: 't2', estimatedMinutes: 0 }],
        },
      ],
    };
    const result = normalizePathHoursFromTasks(path as any);
    expect(result.milestones[0].estimatedHours).toBe(0.1);
    expect(result.estimatedHours).toBe(0.1);
  });
});
