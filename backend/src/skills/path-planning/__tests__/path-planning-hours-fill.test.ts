import { fillMissingMilestoneEstimatedHours } from '../path-planning.helpers';

const hoursOf = (items: unknown[]) => items.map((item) => (item as { estimatedHours?: number }).estimatedHours);

describe('fillMissingMilestoneEstimatedHours', () => {
  it('顶层 estimatedHours 存在但各阶段漏写时，按缺失阶段分摊', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ stageNumber: i + 1, title: `S${i + 1}` }));
    const filled = fillMissingMilestoneEstimatedHours(items, 18);
    expect(hoursOf(filled)).toEqual([3, 3, 3, 3, 3, 3]);
  });

  it('已有阶段学时则只分摊剩余粗估', () => {
    const items = [{ estimatedHours: 4 }, {}, {}];
    expect(hoursOf(fillMissingMilestoneEstimatedHours(items, 10))).toEqual([4, 3, 3]);
  });

  it('没有顶层粗估时不伪造学时', () => {
    const items = [{}, {}];
    expect(hoursOf(fillMissingMilestoneEstimatedHours(items, undefined))).toEqual([undefined, undefined]);
  });
});
