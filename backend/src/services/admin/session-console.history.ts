/**
 * 同路径课堂清单 → 前端 teachingSessionHistory 契约（课程树把每节课映射到课堂会话 id）。
 *
 * 原位于 routes/admin/session-console.ts，2026-12-16 结构治理迁到 services/admin：
 * 真实会话控制台路由与 modules/virtual-lab 虚拟会话路由共用同一映射，避免模块反向依赖路由。
 * 只取定位所需字段，单课正文不进清单；advisory/wrapup 仅投影极小摘要。
 */

export interface TeachingSessionHistoryRow {
  id: string;
  taskId?: string | null;
  status?: string | null;
  startTime?: Date | string | null;
  endTime?: Date | string | null;
  updatedAt?: Date | string | null;
  createdAt?: Date | string | null;
  wrapup?: string | null;
  advisory?: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 同路径课堂清单投影。2026-12-05（教学建议归位）补 advisory 摘要；2026-12-12 补 hasWrapup / startTime：
 * `status === completed` 不等于有总结，是否真有总结只由 wrapup 列决定。
 */
export function teachingSessionHistoryOf(sessions: TeachingSessionHistoryRow[], pathHasReplan = false) {
  return (sessions || []).map((s) => {
    const advisory = asRecord(parseJsonSafe<unknown>(s.advisory, null))
    const hasAdvisory = !!(advisory && advisory.shouldSuggest === true)
    const wrapup = asRecord(parseJsonSafe<unknown>(s.wrapup, null))
    return {
      teachingSessionId: s.id,
      taskId: s.taskId,
      taskTitle: null,
      status: s.status,
      hasWrapup: !!wrapup && Object.keys(wrapup).length > 0,
      startTime: s.startTime || null,
      hasAdvisory,
      ...(hasAdvisory
        ? {
            advisoryAt: s.endTime || s.updatedAt || s.createdAt || null,
            advisoryStatus: advisoryStatusOf(advisory, pathHasReplan),
          }
        : {}),
    }
  });
}

/**
 * 建议处理状态（2026-12-05）：adopt 且路径有 replanReason → adopted；adopt 但未重排 → adopt_pending；
 * keep → dismissed；其余（later/preview/无记录）→ pending。绝不把「无记录」当成已忽略。
 */
export function advisoryStatusOf(
  advisory: Record<string, unknown> | null | undefined,
  pathHasReplan: boolean,
): 'pending' | 'adopted' | 'adopt_pending' | 'dismissed' {
  const action = String(asRecord(advisory?.learnerResponse)?.action || '')
  if (action === 'adopt') return pathHasReplan ? 'adopted' : 'adopt_pending'
  if (action === 'keep') return 'dismissed'
  return 'pending'
}
