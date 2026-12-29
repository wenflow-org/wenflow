import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router';
import { SHOW_USER_AGENT_LOGS } from '@/views/user/settings-features';

/**
 * 调用日志路由守卫（挂在 /user/agent-logs 路由记录上）：
 * SHOW_USER_AGENT_LOGS=false（默认）时，即使已登录也不得渲染 AgentLogs，改投个人中心账户页；
 * 旧 /agent-logs 经 legacyRedirects 改投后命中的也是同一条路由记录，因此同样受保护。
 * 开关开启后放行，由全局 beforeEach 的 requiresAuth 守卫照常处理登录态。
 * 独立成文件以守住 router/index.ts 的 500 行 filesize 预算。
 */
export function agentLogsBeforeEnter(to: RouteLocationNormalized): RouteLocationRaw | true {
  if (!SHOW_USER_AGENT_LOGS && (to.path === '/user/agent-logs' || to.name === 'UserAgentLogs')) {
    return { path: '/user/account', replace: true };
  }
  return true;
}
