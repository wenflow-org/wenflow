/** 疲劳安全导航守卫：状态 critical（绝对/相对高疲劳）时，任何入口都不再把用户直接送进课堂。
 * 课堂前的可见 CTA 已在 dashboard / learning-state / path-detail 收口；本守卫兜住历史、知识图谱、
 * 通知、旧书签等所有 /learn/:taskId 入口（评估页不拦）。读取失败 fail-open，不阻断正常导航。 */
import type { Router } from 'vue-router';
import { metricsAPI } from '@/api/metrics';

interface FatigueStateLike {
  suggestion?: { level?: string } | null;
  verdict?: { fatigueRisk?: string } | null;
}

export function isCriticalFatigueState(state: FatigueStateLike | null | undefined): boolean {
  return state?.suggestion?.level === 'critical' || state?.verdict?.fatigueRisk === 'high';
}

export function createFatigueNavigationGuard(getState: () => Promise<FatigueStateLike | null | undefined>) {
  return async (to: { name?: string | symbol | null }) => {
    if (to.name !== 'V2LearningPage') return true;
    try {
      if (isCriticalFatigueState(await getState())) return { path: '/learning-state', query: { from: 'fatigue' } };
    } catch { /* 状态读不到时放行，由课堂自身安全信号兜底 */ }
    return true;
  };
}

export function installFatigueNavigationGuard(router: Router): void {
  router.beforeEach(createFatigueNavigationGuard(async () => (await metricsAPI.getCurrentState()) as FatigueStateLike | null));
}