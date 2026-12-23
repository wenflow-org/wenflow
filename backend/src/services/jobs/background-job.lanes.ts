/**
 * 后台任务队列的泳道策略（P1-9）：ENABLE_VIRTUAL_LAB=false 时 followup 泳道不得领取
 * `virtual-lab.*`（story-chapter / admin-generate-story）的存量 pending 行。
 *
 * 为什么不是「让 handler 空跑」：worker 只在 handler 正常返回后 complete，空跑会把任务
 * 永久消费掉（丢数据）；抛错则会按 attempts 退避并把存量行打成 failed。把 jobType 从
 * 领取范围排除后，行保持 pending、attempts 不变；配合 worker 与「已注册 handler」求交集，
 * 运行期开启但 handler 尚未注册（启动于关闭态）时也继续保留 pending，待重启并以开启态启动
 * （handler 注册完成）后再消费，不会被领成 NO_HANDLER 永久失败。
 */
import { isVirtualLabEnabled } from '../../config/virtual-lab';
import { BACKGROUND_JOB_FOLLOWUP_TYPES } from './background-job.constants';

/** virtual-lab 域后台任务的 jobType 前缀（当前覆盖 story-chapter 与 admin-generate-story）。 */
export const VIRTUAL_LAB_BACKGROUND_JOB_PREFIX = 'virtual-lab.';

export function resolveFollowupJobTypes(env: NodeJS.ProcessEnv = process.env): readonly string[] {
  if (isVirtualLabEnabled(env)) return BACKGROUND_JOB_FOLLOWUP_TYPES;
  return BACKGROUND_JOB_FOLLOWUP_TYPES.filter(
    (jobType) => !jobType.startsWith(VIRTUAL_LAB_BACKGROUND_JOB_PREFIX),
  );
}
