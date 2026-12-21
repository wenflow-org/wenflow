/**
 * 目标规划页「恢复已有会话」首屏判定（R13-C）。
 *
 * 路由已有 conversationId（深链 / 刷新）或正在 resume（「继续规划」/ 最近会话）时，
 * 在会话快照回来前先渲染骨架——不能先渲染入口态（空白起始页 + 禁用的停止方块 +
 * 指向自身的「上次规划」横幅）再切换到会话态。
 */
export interface GoalHydrationState {
  loggedIn: boolean;
  started: boolean;
  sending: boolean;
  failed: string;
  routeConversationId: string;
  currentConversationId: string;
}

export function isGoalHydrating(state: GoalHydrationState): boolean {
  // 未登录走登录门；恢复明确失败（404/网络错误）后回到入口态展示失败入口。
  if (!state.loggedIn || state.failed === 'resume') return false;
  // 路由指向另一条会话（含首次进入深链、SPA 内切会话）：即使内存里还留着旧会话，也不展示旧内容。
  if (state.routeConversationId && state.routeConversationId !== state.currentConversationId) return true;
  if (state.started) return false;
  // 尚无路由 id 的恢复入口（「继续规划」/ 最近会话）：resume 期间 sending=true 且 started 仍为 false。
  return state.sending || !!state.routeConversationId;
}
