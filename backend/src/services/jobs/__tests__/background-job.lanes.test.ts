/**
 * P1-9：ENABLE_VIRTUAL_LAB=false 时 followup 泳道不得领取 virtual-lab.* 存量任务。
 * 行保持 pending（attempts 不变），避免 worker 以 NO_HANDLER 永久标 failed；重新开启后可继续消费。
 */
import { BACKGROUND_JOB_FOLLOWUP_TYPES } from '../background-job.constants';
import {
  VIRTUAL_LAB_BACKGROUND_JOB_PREFIX,
  resolveFollowupJobTypes,
} from '../background-job.lanes';

describe('followup 泳道 virtual-lab 隔离（P1-9）', () => {
  it('开关缺省 / true：全部 followup 类型可领取', () => {
    expect(resolveFollowupJobTypes({})).toEqual(BACKGROUND_JOB_FOLLOWUP_TYPES);
    expect(resolveFollowupJobTypes({ ENABLE_VIRTUAL_LAB: 'true' })).toEqual(BACKGROUND_JOB_FOLLOWUP_TYPES);
  });

  it('开关=false：排除 virtual-lab.*（story-chapter / admin-generate-story），保留其他 followup 类型', () => {
    const types = resolveFollowupJobTypes({ ENABLE_VIRTUAL_LAB: 'false' });

    expect(types).toContain('retention-probe.schedule');
    expect(types).toContain('dashboard-guidance.refresh');
    expect(types).not.toContain('virtual-lab.story-chapter');
    expect(types).not.toContain('virtual-lab.admin-generate-story');
    expect(types.every((jobType) => !jobType.startsWith(VIRTUAL_LAB_BACKGROUND_JOB_PREFIX))).toBe(true);
  });

  it('开关拼写错误按缺省开启处理（只认显式关闭值）', () => {
    expect(resolveFollowupJobTypes({ ENABLE_VIRTUAL_LAB: 'flase' })).toEqual(BACKGROUND_JOB_FOLLOWUP_TYPES);
  });
});
