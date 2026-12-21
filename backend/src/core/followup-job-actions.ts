/** 课后跟进 jobs 域的依赖反转槽：jobs 只调用动作名，learner/learning 的实现由 bootstrap 注入。
 * 这样 services/jobs 不再直接 import learner/learning 领域服务（domain-coupling 归零回收）。 */
export type FollowupJobAction = (payload: unknown) => Promise<void>;

/** 通用 jobs 依赖槽：给需要多参/返回值的领域函数（路径生成、状态评审刷新等）用。
 * 注册在 bootstrap 组合根，jobs 侧只按名字取；不引入 services 域间 import。 */
export type JobDependencyAction = (...args: never[]) => unknown;

const actions = new Map<string, FollowupJobAction>();
const dependencies = new Map<string, JobDependencyAction>();

export function registerFollowupJobAction(name: string, action: FollowupJobAction): void {
  actions.set(name, action);
}

export function getFollowupJobAction(name: string): FollowupJobAction | undefined {
  return actions.get(name);
}

export function registerJobDependency(name: string, action: JobDependencyAction): void {
  dependencies.set(name, action);
}

export function getJobDependency(name: string): JobDependencyAction | undefined {
  return dependencies.get(name);
}

/** 仅测试用：清空注入，防止跨用例残留。 */
export function resetFollowupJobActions(): void {
  actions.clear();
  dependencies.clear();
}
