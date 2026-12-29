import { Request, Response, NextFunction } from 'express'
import { logger } from '../utils/logger'
import type { SyntheticCapability } from '../utils/projection-token'
import prisma from '../config/database'
import { runWithSimulatedClock } from '../core/clock'
import { resolveSessionSimulatedNow } from '../core/simulation-clock-resolver'

export interface SyntheticAugmentedRequest extends Request {
  /** 从 DB virtual_sessions.stageResults.simulationConfig.topicPackId 校验透传的可信专题包 ID */
  syntheticTopicPackId?: string
}

function parseSimulationClockHeader(raw: unknown): Date | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || !/(Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) return null
  const parsed = new Date(trimmed)
  return Number.isFinite(parsed.getTime()) ? parsed : null
}

type RouteRule = {
  method: string
  pattern: RegExp
  capability: SyntheticCapability
}

const ROUTE_RULES: RouteRule[] = [
  { method: 'POST', pattern: /^\/api\/goal-conversation\/start\/?$/, capability: 'goal:write' },
  { method: 'POST', pattern: /^\/api\/goal-conversation\/[^/]+\/(reply|regenerate)\/?$/, capability: 'goal:write' },
  { method: 'GET', pattern: /^\/api\/goal-conversation\/[^/]+\/?$/, capability: 'goal:read' },
  { method: 'GET', pattern: /^\/api\/learning\/paths\/[^/]+\/?$/, capability: 'path:read' },
  // 路径生成状态：真人页面轮询它决定「生成中 / 失败可重试」，VL 需要同一口径。
  { method: 'GET', pattern: /^\/api\/learning\/paths\/[^/]+\/generation-status\/?$/, capability: 'path:read' },
  // 失败恢复：与真人页面的「重试 / 补跑阶段设计」按钮同端点。
  { method: 'PATCH', pattern: /^\/api\/learning\/paths\/[^/]+\/retry\/?$/, capability: 'path:write' },
  { method: 'POST', pattern: /^\/api\/learning\/paths\/[^/]+\/retry-stage-design\/?$/, capability: 'path:write' },
  // 全流程 VL（2026-11-30）：每课结算后按真实用户路径回学习台——
  // 读今日统计 / 路径列表 / 学习状态 / 到期复习，再决定下一节。
  { method: 'GET', pattern: /^\/api\/learning\/paths\/?$/, capability: 'dashboard:read' },
  { method: 'GET', pattern: /^\/api\/learning\/(stats|schedule\/today)\/?$/, capability: 'dashboard:read' },
  { method: 'GET', pattern: /^\/api\/users\/me\/sessions\/?$/, capability: 'dashboard:read' },
  { method: 'GET', pattern: /^\/api\/state\/(current|trends|warnings)\/?$/, capability: 'dashboard:read' },
  { method: 'GET', pattern: /^\/api\/adaptive-guidance\/copy\/?$/, capability: 'dashboard:read' },
  { method: 'GET', pattern: /^\/api\/achievements\/all\/?$/, capability: 'dashboard:read' },
  { method: 'GET', pattern: /^\/api\/ai-teaching\/(review\/(plan|due)|retention\/probes\/due)\/?$/, capability: 'dashboard:read' },
  // 课后评价页（学生结算后会进入）
  { method: 'GET', pattern: /^\/api\/ai-teaching\/tasks\/[^/]+\/evaluation\/latest\/?$/, capability: 'dashboard:read' },
  { method: 'POST', pattern: /^\/api\/learning\/tasks\/[^/]+\/complete\/?$/, capability: 'task:write' },
  { method: 'POST', pattern: /^\/api\/ai-teaching\/tasks\/[^/]+\/session\/?$/, capability: 'teaching:write' },
  // 延伸课（#124）：2026-11-13 u13 实证——本课收束后合成用户开延伸课被
  // route_unregistered 403 顶成 BLACKBOX_STEP_FAILED，整场实验硬终止。
  { method: 'POST', pattern: /^\/api\/ai-teaching\/tasks\/[^/]+\/extension-session\/?$/, capability: 'teaching:write' },
  { method: 'POST', pattern: /^\/api\/ai-teaching\/sessions\/[^/]+\/(messages|end|finalize)\/?$/, capability: 'teaching:write' },
  { method: 'GET', pattern: /^\/api\/ai-teaching\/sessions\/[^/]+\/finalization\/?$/, capability: 'teaching:write' },
  // 结算门禁后对齐课堂 revision（finalizeTask）
  { method: 'GET', pattern: /^\/api\/ai-teaching\/sessions\/[^/]+\/detail\/?$/, capability: 'teaching:write' },
  { method: 'POST', pattern: /^\/api\/ai-teaching\/sessions\/[^/]+\/checkpoints\/[^/]+\/submit\/?$/, capability: 'teaching:write' },
]

export function getRequiredSyntheticCapability(method: string, originalUrl: string): SyntheticCapability | null {
  const path = originalUrl.split('?')[0]
  return ROUTE_RULES.find(rule => rule.method === method.toUpperCase() && rule.pattern.test(path))?.capability || null
}

function parseJson(value?: string | null) {
  try { return JSON.parse(value || '{}') || {} } catch { return {} }
}

function resourceId(path: string, pattern: RegExp) {
  return path.match(pattern)?.[1] || null
}

export async function enforceSyntheticProjectionAccess(req: Request, res: Response, next: NextFunction) {
  try {
    const projection = req.user?.projection
    if (projection?.grantSource !== 'synthetic') {
      next()
      return
    }

    const required = getRequiredSyntheticCapability(req.method, req.originalUrl)
    if (!required || !projection.capabilities?.includes(required)) {
      // 2026-10-22（机械过滤审计 A 类）：ROUTE_RULES 漏登记新端点时这里只会静默 403，
      // 黑盒仿真链路表现为「不允许访问该接口」无从排查——补原因日志（route_unregistered=漏登记信号）。
      logger.warn('[synthetic-projection] 合成用户访问被拒', {
        reason: required ? 'capability_missing' : 'route_unregistered',
        method: req.method,
        path: req.originalUrl.split('?')[0],
        capabilities: projection.capabilities,
      })
      res.status(403).json({
        success: false,
        error: { message: required ? `合成用户缺少 capability: ${required}` : '合成用户不允许访问该接口' }
      })
      return
    }

    const virtualSessionId = projection.virtualSessionId
    if (!virtualSessionId) {
      res.status(403).json({ success: false, error: { message: '合成用户 token 未绑定实验会话' } })
      return
    }

    const session = await prisma.virtual_sessions.findUnique({ where: { id: virtualSessionId } })
    const state = parseJson(session?.stageResults)
    if (
      !session
      || session.userId !== projection.targetUserId
      || session.virtualProfileId !== projection.sourceProfileId
      || state.experiment?.mode !== 'blackbox-api'
      || state.experiment?.experimentId !== projection.experimentId
      || state.experiment?.runId !== projection.runId
    ) {
      res.status(403).json({ success: false, error: { message: '合成用户实验绑定已失效' } })
      return
    }

    const path = req.originalUrl.split('?')[0]
    const control = state.blackbox?.control || {}
    const parsedGoalId = resourceId(path, /^\/api\/goal-conversation\/([^/]+)/)
    const goalId = parsedGoalId === 'start' ? null : parsedGoalId
    const learningPathId = resourceId(path, /^\/api\/learning\/paths\/([^/]+)/)
    const taskId = resourceId(path, /^\/api\/(?:learning|ai-teaching)\/tasks\/([^/]+)/)
    const teachingSessionId = resourceId(path, /^\/api\/ai-teaching\/sessions\/([^/]+)/)
    /**
     * 全流程 VL（2026-11-30）：当前路径学完后要回学习台切到另一条路径。
     * 切换前先 `GET /learning/paths/<下一条>` 读就绪状态时，control 还停在旧路径，
     * 严格相等会把合法切换 403 掉。只对**同目标用户自己的路径详情只读**放行，
     * 写接口仍要求 control 精确匹配（任务/课堂切换发生在观测落库之后）。
     */
    let crossPathReadAllowed = false
    if (req.method === 'GET' && learningPathId && learningPathId !== control.learningPathId) {
      const ownedPath = await prisma.learning_paths.findUnique({
        where: { id: learningPathId },
        select: { userId: true }
      })
      crossPathReadAllowed = ownedPath?.userId === projection.targetUserId
    }
    const mismatched = (goalId && goalId !== control.conversationId)
      || (learningPathId && !crossPathReadAllowed && learningPathId !== control.learningPathId)
      || (taskId && taskId !== control.taskId)
      || (teachingSessionId && teachingSessionId !== control.teachingSessionId)

    if (mismatched) {
      res.status(403).json({ success: false, error: { message: '合成用户不能访问当前实验之外的资源' } })
      return
    }

    const topicPackId = typeof state.simulationConfig?.topicPackId === 'string' && state.simulationConfig.topicPackId.trim()
      ? state.simulationConfig.topicPackId.trim()
      : undefined
    if (topicPackId) {
      (req as SyntheticAugmentedRequest).syntheticTopicPackId = topicPackId
    }

    const rawClockHeader = req.headers?.['x-simulation-clock-asof']
    const headerAsOf = parseSimulationClockHeader(Array.isArray(rawClockHeader) ? rawClockHeader[0] : rawClockHeader)
    const sessionClockEnabled = state.simulationClock?.enabled === true
    let effectiveAsOf: Date | null = null
    if (sessionClockEnabled || headerAsOf) {
      const profile = await prisma.virtual_learner_profiles
        .findUnique({ where: { id: session.virtualProfileId }, select: { profile: true } })
        .catch(() => null)
      const resolvedAsOf = await resolveSessionSimulatedNow(session, profile)
      if (headerAsOf && (resolvedAsOf !== null || sessionClockEnabled)) {
        effectiveAsOf = headerAsOf
      } else {
        effectiveAsOf = resolvedAsOf
      }
    }

    if (effectiveAsOf) {
      runWithSimulatedClock(effectiveAsOf, () => next())
      return
    }

    next()
  } catch (error) {
    next(error)
  }
}
