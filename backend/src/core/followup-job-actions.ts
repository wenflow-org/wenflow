/** 课后跟进 jobs 域的依赖反转槽：jobs 只调用动作名，learner/learning 的实现由 bootstrap 注入。
 * 这样 services/jobs 不再直接 import learner/learning 领域服务（domain-coupling 归零回收）。 */
export type FollowupJobAction = (payload: unknown) => Promise<void>;

const actions = new Map<string, FollowupJobAction>();

export function registerFollowupJobAction(name: string, action: FollowupJobAction): void {
  actions.set(name, action);
}

export function getFollowupJobAction(name: string): FollowupJobAction | undefined {
  return actions.get(name);
}

/** 仅测试用：清空注入，防止跨用例残留。 */
export function resetFollowupJobActions(): void {
  actions.clear();
}