import express, { Request, Response, NextFunction } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { getPlatformSettings, updatePlatformSettings } from '../../services/platform/platform-settings.service';
import { startOfDay } from '../../services/time/day-boundary';
import {
  getAgentManifest,
  getCanonicalAgentId,
  getMonitoringGroupMappings,
  getAgentRelations,
  isManifestAgent
} from '../../services/agents/agent-manifest.service';
import { getGateway } from '../../gateway';
import {
  DEFAULT_PATH_AGENT_INPUT_CONFIG,
  getPathAgentInputConfig,
  savePathAgentInputConfig
} from '../../services/agents/agent-config.service';
import pathCoordinator from '../../coordinators/path.coordinator';
import { logger } from '../../utils/logger';
import {
  getPlatformReliabilitySettings,
  getReliabilityHardLimits,
  updatePlatformReliabilitySettings
, isFallbackEffectivelyDisabled } from '../../services/agents/reliability-settings.service';
import { applyRpmLimitsFromSettings } from '../../services/agents/rpm-limit-config.service';
import { telemetryWriter } from '../../services/metrics/telemetry-writer.service';
import { checkIsAdmin } from '../../services/admin/admin-access.service';
import {
  timeoutErrorSignals,
  buildErrorCategoryWhere,
  buildTimeoutCondition,
  classifyFailureCategory
} from '../../services/admin/failure-classification';
import { computeOverviewStats, clearOverviewAllTimeCache, computeClosureCompletionSummary } from '../../services/admin/platform-overview.service';
import { fetchAgentLogRows, fetchAgentLogStats, fetchAgentLogWithAttempts, type AgentLogStatsTuple } from '../../services/admin/platform-agent-logs.service';
import { getPlatformActivityFeed } from '../../services/admin/platform-activity.service';
import { listTeachingSessionsDebug } from '../../services/admin/platform-teaching-sessions.service';
import { triageUnclassifiedFailuresAuto } from '../../services/admin/log-triage.service';
import { runBackgroundTask } from '../../services/jobs/background-task-tracker.service';
import { runManualLogTriage } from './platform-log-triage';
import { AppError, BadRequestError, NotFoundError, isAppError } from '../../core/app-error';

import {
  execLogsStatsKey,
  execLogsRowsKey,
  execLogsWeekStart,
  getExecLogsStatsCached,
  getExecLogsRowsCached,
} from './platform.caches';

type AgentLogWhereInput = Parameters<typeof fetchAgentLogRows>[0]['where'];
type AgentLogOrderByInput = Parameters<typeof fetchAgentLogRows>[0]['logOrderBy'][number];

export interface PlatformLogsRouteDeps {
  ensureAdmin: typeof checkIsAdmin;
  parseLogMetadata: (metadata: string | null) => Record<string, unknown>;
  readAttemptReasoningTokens: (metadata: string | null) => number | null;
  truncateLogPayload: (value: string | null, limit?: number) => { value: string | null; truncated: boolean };
  isPathGenerationFlowEventMetadata: (metadata: string | null) => boolean;
  inferRuntimeRole: (agentId: string, type?: string | null) => string;
  AGENT_ID_TO_NAME: Record<string, string>;
  AGENT_NAME_TO_IDS: Record<string, string[]>;
  MONITORED_AGENT_ORDER: string[];
}

export function registerPlatformLogListRoutes(router: express.Router, deps: PlatformLogsRouteDeps): void {
  const { ensureAdmin, parseLogMetadata, readAttemptReasoningTokens, truncateLogPayload, isPathGenerationFlowEventMetadata, inferRuntimeRole, AGENT_ID_TO_NAME, AGENT_NAME_TO_IDS, MONITORED_AGENT_ORDER } = deps;
/**
 * 获取 Agent 执行日志列表
 * GET /api/admin/agents/logs
 */
router.get('/agents/logs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      page = 1,
      limit = 20,
      agentName,
      agentId,
      traceId,
      sessionId,
      status,
      sourceEntry,
      keyword,
      timeRange,
      startTime,
      endTime,
      errorCategory
    } = req.query;
    /* 分页参数校验（UI 复查实测：page=abc / limit=abc / page=-1 会让 Prisma 收到 NaN/-1 直接 500）。
       与 learning-content 路由同一范式：夹到合法范围，绝不把 NaN 传进 Prisma。 */
    const pageNum = Math.max(1, Math.floor(Number(page)) || 1);
    const limitNum = Math.min(200, Math.max(1, Math.floor(Number(limit)) || 20));
    const skip = (pageNum - 1) * limitNum;

    /* 服务端排序：白名单 + 方向校验（非法 400，与 timeRange 一致）。
       只暴露 agent_call_logs 自身列——token 列不参与：前端「输入 / 输出」是同 trace
       网关行合并后的口径，与本表单行不一致，服务端排序会误导。
       并列时以「时间倒序 + id」为稳定次级键，保证翻页不重不漏。 */
    const LOG_SORT_FIELDS = ['calledAt', 'durationMs'] as const;
    const sortRaw = req.query.sort === undefined ? 'calledAt' : String(req.query.sort);
    if (!(LOG_SORT_FIELDS as readonly string[]).includes(sortRaw)) {
      throw new BadRequestError(`非法 sort 参数: ${sortRaw}（可选值: ${LOG_SORT_FIELDS.join('/')}）`);
    }
    const orderRaw = req.query.order === undefined ? 'desc' : String(req.query.order);
    if (orderRaw !== 'asc' && orderRaw !== 'desc') {
      throw new BadRequestError(`非法 order 参数: ${orderRaw}（可选值: asc/desc）`);
    }
    const logOrderBy: AgentLogOrderByInput[] = sortRaw === 'calledAt'
      ? [{ calledAt: orderRaw }, { id: 'desc' }]
      : [{ [sortRaw]: orderRaw }, { calledAt: 'desc' }, { id: 'desc' }];

    const andClauses: AgentLogWhereInput[] = [];
    const where: AgentLogWhereInput = {
      AND: andClauses
    };

    /* stage 事件排除（2026-10-04 性能）：原用 metadata NOT LIKE '%"eventType":"path-generation-stage"%'
       过滤，需对窗口内全行读大文本列（冷缓存 27s/24 万行级）。实测双向等价（当天全库：
       agentId='path-agent' 的 4952 行 100% 是 stage 事件；非 path-agent 行 0 行带该元数据）→
       改写为列过滤走 agentId 索引，不再触碰 metadata。
       维护注意：若未来新增阶段事件的发射者/复用方，需同步本判据（stage 事件的写入方=path-agent）。 */
    andClauses.push({ NOT: { agentId: 'path-agent' } });

    if (agentName) {
      const agentIds = AGENT_NAME_TO_IDS[agentName as string];
      if (agentIds) {
        where.agentId = { in: agentIds };
      } else {
        where.agentId = agentName as string;
      }
    }

    if (agentId) {
      const requestedAgentId = String(agentId);
      const canonicalAgentId = getCanonicalAgentId(requestedAgentId);
      const manifestEntry = getAgentManifest(canonicalAgentId);
      const candidateIds = Array.from(new Set([
        canonicalAgentId,
        ...(manifestEntry?.aliases || [])
      ]));

      where.agentId = candidateIds.length === 1
        ? candidateIds[0]
        : { in: candidateIds };
    }

    if (traceId) {
      const traceNeedle = String(traceId);
      /* 前端对「没有链路 ID 的记录」显示合成值 `log:<记录 id>`（live.ts mapLogsToSpans 的兜底：
         网关行有 traceId，skill 行常常没有）。运维从表格里复制到的是这个值，直接按 traceId 列查
         必然 0 行（实测），所以带 log: 前缀时按主键查。 */
      andClauses.push(
        traceNeedle.startsWith('log:')
          ? { id: { contains: traceNeedle.slice(4) } }
          : { traceId: { contains: traceNeedle } }
      );
    }

    if (sessionId) {
      andClauses.push({ metadata: { contains: String(sessionId) } });
    }

    /* providerId 精确过滤（2026-12-05 走查）：
       Skill 详情「最近调用」要补模型名与 Token，而这两项只落在网关行上——网关行的
       agentId 恒为 'api-gateway'，但 providerId 记着真正的上游（如 'skill:teaching-turn'）。
       按 agentId 查 skill 拿不到网关行，于是模型 / Token 两列整排是「—」。
       这里给一条只按 providerId 取的通道（可叠加 executionLayer），前端一次就能取回
       该 Skill 的网关行来完成配对。 */
    const providerId = req.query.providerId ? String(req.query.providerId) : '';
    const executionLayer = req.query.executionLayer ? String(req.query.executionLayer) : '';
    if (providerId) where.providerId = providerId;
    if (executionLayer) where.executionLayer = executionLayer;

    if (sourceEntry) {
      where.sourceEntry = String(sourceEntry);
    } else {
      // 默认排除系统金丝雀探针流量（自检超时/中断会污染待办与失败列表）；
      // 显式按 sourceEntry 筛选时保留，便于排查探针本身。
      // 注意：sourceEntry 非空（String @default("platform")），不能用 { sourceEntry: null } 过滤（Prisma 校验会报错）。
      andClauses.push({ sourceEntry: { not: 'system-canary' } });
    }

    /* 延迟分位的「已结束调用」口径（2026-12-02）：状态筛选只收窄列表，不参与耗时统计。
       失败/超时调用的耗时正是排查上游卡顿的依据；筛成「仅失败」时 P50/P99 仍按同窗口
       全部已结束调用计算，不能因为 where 里带了 success:false 就变成空集。 */
    const statusWhereClauses: AgentLogWhereInput[] = [];

    if (status) {
      if (status === 'success') {
        const clause = { success: true };
        statusWhereClauses.push(clause);
        andClauses.push(clause);
      } else if (status === 'failed') {
        /* 未成功（含超时）：平台口径里「失败」= 没成功，超时是它的一个**原因分类**
           （失败归因的 provider_timeout 桶），不是并列的第三档——总览 usage.failed7d
           与归因之和恒等这条不变式就建立在此（platform-overview-stats.test.ts）。
           执行日志的「仅失败」档必须用它：总览「今日/近 7 天失败 N 次」下钻过来时，
           旧写法（status=error 排除超时）会少掉超时那几行（2026-11-08 审计）。 */
        const clause = { success: false };
        statusWhereClauses.push(clause);
        andClauses.push(clause);
      } else if (status === 'error') {
        const successClause = { success: false };
        const timeoutClause = { NOT: buildTimeoutCondition() };
        statusWhereClauses.push(successClause, timeoutClause);
        andClauses.push(successClause, timeoutClause);
      } else if (status === 'timeout') {
        const successClause = { success: false };
        const timeoutClause = buildTimeoutCondition();
        statusWhereClauses.push(successClause, timeoutClause);
        andClauses.push(successClause, timeoutClause);
      }
    }

    // 失败归因/异常流跳转：错误类别筛选（列值精确匹配 + 空类别行的启发式归并，
    // 与总览失败归因 classifyFailureCategory 同口径，保证计数 ↔ 列表一致）
    if (errorCategory) {
      const categoryWhere = buildErrorCategoryWhere(String(errorCategory));
      if (categoryWhere) andClauses.push(categoryWhere);
    }

    // 时间范围筛选。精确时间优先，快捷范围作为默认筛选。
    if (startTime || endTime) {
      const calledAt: { gte?: Date; lte?: Date } = {};
      if (startTime) calledAt.gte = new Date(String(startTime));
      if (endTime) calledAt.lte = new Date(String(endTime));
      where.calledAt = calledAt;
    } else if (timeRange && timeRange !== 'all') {
      const rangeValue = String(timeRange);
      const validTimeRanges = ['today', 'yesterday', 'week', 'month'];
      if (!validTimeRanges.includes(rangeValue)) {
        throw new BadRequestError(`非法 timeRange 参数: ${rangeValue}（可选值: ${validTimeRanges.join('/')}/all）`);
      }
      const today = startOfDay(new Date());

      switch (rangeValue) {
        case 'today':
          where.calledAt = { gte: today };
          break;
        case 'yesterday': {
          const yesterday = new Date(today.getTime() - 86400000);
          where.calledAt = { gte: yesterday, lt: today };
          break;
        }
        case 'week': {
          /* 2026-12-03 口径对齐：近 7 天 = 今天 + 前 6 个本地日（7 个日桶）。
             原 −7 天实际含 8 个日桶，与成本分析 / 侧栏同名的「近 7 天」对不上账；
             失败口径统一为 success=false（含超时），与成本 summary、执行日志列表同判据。
             2026-12-06：起点改调 execLogsWeekStart（与默认视图预热同源）——
             此前这里改了 −6，预热仍写 −7；统计缓存键不含 limit，默认视图命中预热的
             8 日桶、「仅失败」走实时 7 日桶，同一页 368/137 与 162/93 并存。 */
          where.calledAt = { gte: execLogsWeekStart() };
          break;
        }
        case 'month': {
          const monthAgo = new Date(today.getTime() - 30 * 86400000);
          where.calledAt = { gte: monthAgo };
          break;
        }
      }
    }

    // 关键词搜索（搜索 input, output, error 字段）
    if (keyword) {
      const searchTerm = String(keyword);
      andClauses.push({
        OR: [
          { input: { contains: searchTerm } },
          { output: { contains: searchTerm } },
          { error: { contains: searchTerm } },
        ]
      });
    }

    if (!andClauses.length) {
      delete where.AND;
    }

    /* 耗时统计口径：从最终 where 中剔除状态筛选子句（成功/失败/超时），
       保留时间窗、节点、来源、关键词、错误类别等其他收窄条件。 */
    const latencyWhere: AgentLogWhereInput = {
      ...where,
      AND: Array.isArray(where.AND)
        ? andClauses.filter((clause) => !statusWhereClauses.includes(clause))
        : where.AND,
    };
    if (Array.isArray(latencyWhere.AND) && !latencyWhere.AND.length) {
      delete latencyWhere.AND;
    }

    /* 测试（金丝雀）日志计数：默认视图已排除 canary 行，前端「测试 N」入口从结果里
       数不到——用「同筛选、仅 system-canary」的 statsWhere + canarySourceEntry 交服务层
       在同一次 groupBy 扫描里派生（省一趟全窗索引走查，2026-10-04 性能批二段）。
       浅拷贝保留 where 里 Date 引用。 */
    let canaryWhere: AgentLogWhereInput | null = null;
    let statsWhere: AgentLogWhereInput | null = null;
    let canarySourceEntry: string | null = null;
    if (!sourceEntry && andClauses.length > 0) {
      const sourceNot = (clause: AgentLogWhereInput) =>
        (clause as { sourceEntry?: { not?: unknown } }).sourceEntry?.not;
      canaryWhere = {
        ...where,
        AND: andClauses.map((clause) =>
          sourceNot(clause) === 'system-canary' ? { sourceEntry: 'system-canary' } : clause
        ),
      };
      statsWhere = {
        ...where,
        AND: andClauses.filter((clause) => sourceNot(clause) !== 'system-canary'),
      };
      canarySourceEntry = 'system-canary';
    }

    const buildStatusLabel = (log: { success: boolean; errorCode: string | null; error: string | null }) => {
      if (log.success) return 'success';

      const errorCode = String(log.errorCode || '').toLowerCase();
      const errorMessage = String(log.error || '').toLowerCase();
      const isTimeout = timeoutErrorSignals.some(signal =>
        errorCode.includes(signal) || errorMessage.includes(signal)
      );

      return isTimeout ? 'timeout' : 'error';
    };

    const extractSessionIdFromMetadata = (metadata: string | null) => {
      if (!metadata) return null;
      try {
        const parsed = JSON.parse(metadata);
        return parsed?.requestContext?.sessionId || parsed?.sessionId || null;
      } catch {
        return null;
      }
    };

    const extractPathPhaseInfo = (metadata: string | null) => {
      if (!metadata) {
        return {
          phase: null,
          phaseStatus: null,
          pathId: null,
          sourceConversationId: null,
          triggerSource: null
        };
      }

      try {
        const parsed = JSON.parse(metadata);
        return {
          phase: parsed?.phase || null,
          phaseStatus: parsed?.status || null,
          pathId: parsed?.pathId || null,
          sourceConversationId: parsed?.sourceConversationId || null,
          triggerSource: parsed?.triggerSource || null
        };
      } catch {
        return {
          phase: null,
          phaseStatus: null,
          pathId: null,
          sourceConversationId: null,
          triggerSource: null
        };
      }
    };

    const inferExecutionIdentity = (log: {
      agentId: string;
      callerAgent: string | null;
      metadata: string | null;
      executionLayer?: string | null;
      actorType?: string | null;
      actorId?: string | null;
      providerId?: string | null;
      providerType?: string | null;
      routeSource?: string | null;
      model?: string | null;
      statusCode?: number | null;
      attemptCount?: number | null;
      maxAttempts?: number | null;
      finishReason?: string | null;
    }) => {
      const parsed = parseLogMetadata(log.metadata);
      const providerId = log.providerId || (typeof parsed.providerId === 'string' ? parsed.providerId : null);
      const metadataActorType = log.actorType || (typeof parsed.actorType === 'string' ? parsed.actorType : null);
      const metadataActorId = log.actorId || (typeof parsed.actorId === 'string' ? parsed.actorId : null);
      const skillId = typeof parsed.skillId === 'string' ? parsed.skillId : null;
      const agentId = typeof parsed.agentId === 'string' ? parsed.agentId : null;
      const layer = log.executionLayer || (typeof parsed.executionLayer === 'string'
        ? parsed.executionLayer
        : (typeof parsed.layer === 'string' ? parsed.layer : null));

      const providerActorType = providerId?.startsWith('skill:')
        ? 'skill'
        : providerId?.startsWith('agent:')
          ? 'agent'
          : null;
      const providerActorId = providerId?.includes(':') ? providerId.split(':').slice(1).join(':') : null;

      const actorType = metadataActorType
        || (skillId ? 'skill' : null)
        || providerActorType
        || (agentId && agentId !== 'api-gateway' ? 'agent' : null)
        || (log.agentId !== 'api-gateway' ? 'agent' : 'system');

      const actorId = metadataActorId
        || skillId
        || providerActorId
        || agentId
        || log.agentId;

      const executionLayer = layer === 'api-gateway-v2'
        ? 'api-gateway'
        : (layer || (actorType === 'skill' ? 'skill' : actorType === 'agent' ? 'agent' : 'system'));

      const invokerId = typeof parsed.invokerId === 'string'
        ? parsed.invokerId
        : (log.callerAgent || null);
      const invokerType = typeof parsed.invokerType === 'string'
        ? parsed.invokerType
        : (log.callerAgent ? 'agent' : null);

      return {
        parsed,
        executionLayer,
        actorType,
        actorId,
        invokerId,
        invokerType,
        providerId,
        providerType: log.providerType || (typeof parsed.providerType === 'string' ? parsed.providerType : null),
        routeSource: log.routeSource || (typeof parsed.routeSource === 'string' ? parsed.routeSource : null),
        model: log.model || (typeof parsed.model === 'string' ? parsed.model : null),
        statusCode: log.statusCode ?? (typeof parsed.statusCode === 'number' ? parsed.statusCode : null),
        attempts: log.attemptCount ?? (typeof parsed.attempts === 'number' ? parsed.attempts : null),
        maxAttempts: log.maxAttempts ?? (typeof parsed.maxAttempts === 'number'
          ? parsed.maxAttempts
          : (typeof parsed.maxRetries === 'number' ? parsed.maxRetries + 1 : null)),
        messageCount: typeof parsed.messageCount === 'number' ? parsed.messageCount : null,
        finishReason: log.finishReason || (typeof parsed.finishReason === 'string' ? parsed.finishReason : null),
      };
    };

    /* 行与统计都走进程内缓存（2026-10-04 性能批三段/四段）：失败行拉取读 7k+ 行 error 文本、
       200 行样本读 metadata 大列，夜批冲刷页缓存使「页热」不可靠；键覆盖全部筛选参数（行键含 page/limit/sort），读路径 SWR。 */
    const [logs, [total, successCount, timeoutCount, errorCount, bySourceRows, canaryCount, byAgentErrors, latencyPercentiles]] = await Promise.all([
      getExecLogsRowsCached(execLogsRowsKey(req.query as Record<string, unknown>), () =>
        fetchAgentLogRows({ where, skip, limitNum, logOrderBy })
      ),
      getExecLogsStatsCached(execLogsStatsKey(req.query as Record<string, unknown>), () =>
        fetchAgentLogStats({
          where,
          canaryWhere: canaryWhere ?? undefined,
          statsWhere: statsWhere ?? undefined,
          canarySourceEntry,
          latencyWhere,
        })
      ),
    ]);

    const bySource = bySourceRows.reduce((acc, row) => {
      acc[row.sourceEntry || 'platform'] = row._count._all;
      return acc;
    }, {} as Record<string, number>);

    // 转换日志格式以兼容前端
    const formattedLogs = logs.map(log => {
      const phaseInfo = extractPathPhaseInfo(log.metadata);
      const identity = inferExecutionIdentity(log);
      return {
        id: log.id,
        agentName: identity.executionLayer === 'api-gateway'
          ? `API 网关 · ${identity.actorId}`
          : (AGENT_ID_TO_NAME[log.agentId] || log.agentId),
        agentId: log.agentId,
        sourceEntry: log.sourceEntry || 'platform',
        callerAgent: log.callerAgent,
        action: 'invoke',
        status: buildStatusLabel(log),
        // input/output 不再随列表传输（详情接口 /agents/logs/:id 按需拉取）
        error: log.error,
        errorCode: log.errorCode,
        /* 派生错误类别（2026-10-05）：现代 gateway 行直接采用 errorCategory 列，老/skill 行
           由 errorCode/error 文本启发式归并（与 /agents/logs 的 errorCategory 筛选
           buildErrorCategoryWhere 同源），使「错误摘要条类别 chip 聚合 ↔ 下钻查询 ↔
           总览失败归因」三处闭环一致。缺此字段时前端把整列兜底成「其他」，下钻必空。
           成功行不带失败类别（否则启发式兜底会把成功行也标成 internal）。
           2026-10-21：启发式落 internal 的行采用决策模型分诊 triageCategory（T5 补测 PASS）。 */
        errorCategory: log.success
          ? null
          : classifyFailureCategory({
              errorCategory: log.errorCategory ?? null,
              errorCode: log.errorCode ?? null,
              error: log.error ?? null,
              triageCategory: log.triageCategory ?? null,
            }),
        traceId: log.traceId,
        sessionId: extractSessionIdFromMetadata(log.metadata),
        durationMs: log.durationMs,
        createdAt: log.calledAt,
        metadata: log.metadata,
        executionLayer: identity.executionLayer,
        actorType: identity.actorType,
        actorId: identity.actorId,
        invokerId: identity.invokerId,
        invokerType: identity.invokerType,
        providerId: identity.providerId,
        providerType: identity.providerType,
        routeSource: identity.routeSource,
        model: identity.model,
        statusCode: identity.statusCode,
        attempts: identity.attempts,
        maxAttempts: identity.maxAttempts,
        recoveredByRetry: Boolean(log.success && (identity.attempts || 0) > 1),
        messageCount: identity.messageCount,
        finishReason: identity.finishReason,
        promptTokens: log.promptTokens,
        completionTokens: log.completionTokens,
        phase: phaseInfo.phase,
        phaseStatus: phaseInfo.phaseStatus,
        pathId: phaseInfo.pathId,
        sourceConversationId: phaseInfo.sourceConversationId,
        triggerSource: phaseInfo.triggerSource,
      };
    });

    runBackgroundTask('admin-log-triage', () => triageUnclassifiedFailuresAuto().catch(() => undefined));

    res.json({
      success: true,
      data: {
        logs: formattedLogs,
        stats: {
          total,
          success: successCount,
          timeout: timeoutCount,
          error: errorCount,
          bySource,
          canary: canaryCount,
          // 全量 by-agent 失败 Top5（error 口径，2026-10-28 审计 P1）；全窗延迟分位（2026-10-29 审计 M-3，与成功率同窗同源）
          byAgentErrors, latencyPercentiles,
        },
        pagination: {
          total,
          page: pageNum,
          limit: limitNum,
        },
      },
    });
  } catch (error: unknown) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-platform] 获取 Agent 日志失败', { error });
    next(new AppError('获取 Agent 日志失败', { status: 500, expose: true }));
  }
});

// 手动补跑决策分诊：实现下沉到 platform-log-triage，避免主路由继续增长。
router.post('/agents/logs/triage', runManualLogTriage);

}

export function registerPlatformLogDetailRoutes(router: express.Router, deps: PlatformLogsRouteDeps): void {
  const { ensureAdmin, parseLogMetadata, readAttemptReasoningTokens, truncateLogPayload, inferRuntimeRole, AGENT_ID_TO_NAME } = deps;
/**
 * 获取单条执行日志及 Provider Attempt 时间线
 * GET /api/admin/agents/logs/:id
 */
router.get('/agents/logs/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id || '').trim();
    const detail = await fetchAgentLogWithAttempts(id);
    if (!detail) {
      throw new NotFoundError('执行日志不存在');
    }
    const { log, attempts } = detail;
    const logMetadata = parseLogMetadata(log.metadata);
    const attemptTelemetryComplete = logMetadata.attemptTelemetryComplete !== false;
    // 服务端截断 input/output（各 ≤4KB + truncated 标记），避免全量传输；前端 live.ts 已有 4000 字符兜底截断
    const inputInfo = truncateLogPayload(log.input);
    const outputInfo = truncateLogPayload(log.output);

    res.json({
      success: true,
      data: {
        log: {
          ...log,
          // 降级来源透出(fallbackFrom 此前只写不读):主模型重试耗尽后实际切换到的来源模型
          fallbackFrom: typeof logMetadata.fallbackFrom === 'string' ? logMetadata.fallbackFrom : null,
          input: inputInfo.value,
          output: outputInfo.value,
          inputTruncated: inputInfo.truncated,
          outputTruncated: outputInfo.truncated,
          dataCompleteness: attempts.length > 0
            ? 'full'
            : log.executionLayer === 'api-gateway' && log.attemptCount === 0
              ? 'preflight'
              : log.executionLayer === 'api-gateway' && !attemptTelemetryComplete
                ? 'telemetry_failed'
                : log.executionLayer === 'skill'
                  ? 'none'
              : 'legacy'
        },
        attempts: attempts.map((attempt) => ({
          id: attempt.id,
          llmRequestId: attempt.llmRequestId,
          promptCallId: attempt.promptCallId,
          promptAttemptNo: attempt.promptAttemptNo,
          transportAttemptNo: attempt.transportAttemptNo,
          maxAttempts: attempt.maxAttempts,
          providerId: attempt.providerId,
          providerType: attempt.providerType,
          routeSource: attempt.routeSource,
          requestedModel: attempt.requestedModel,
          resolvedModel: attempt.resolvedModel,
          responseModel: attempt.responseModel,
          endpointHost: attempt.endpointHost,
          success: attempt.success,
          retryable: attempt.retryable,
          willRetry: attempt.willRetry,
          statusCode: attempt.statusCode,
          errorCategory: attempt.errorCategory,
          errorCode: attempt.errorCode,
          errorMessage: attempt.errorMessage,
          startedAt: attempt.startedAt,
          completedAt: attempt.completedAt,
          durationMs: attempt.durationMs,
          backoffMs: attempt.backoffMs,
          retryAfterMs: attempt.retryAfterMs,
          configuredTimeoutMs: attempt.configuredTimeoutMs,
          effectiveTimeoutMs: attempt.effectiveTimeoutMs,
          promptTokens: attempt.promptTokens,
          completionTokens: attempt.completionTokens,
          /** 思考 token（metadata 冗余落库；见 gateway executor 2026-12-01） */
          reasoningTokens: readAttemptReasoningTokens(attempt.metadata),
          totalTokens: attempt.totalTokens,
          finishReason: attempt.finishReason,
          completionId: attempt.completionId,
          providerRequestId: attempt.providerRequestId,
          // KV 前缀缓存可观测（2026-08）：TTFT 与缓存命中透出
          ttftMs: attempt.ttftMs ?? null,
          promptCacheHitTokens: attempt.promptCacheHitTokens ?? null,
          promptCacheMissTokens: attempt.promptCacheMissTokens ?? null
        }))
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-platform] 获取执行日志详情失败', { error });
    next(new AppError('获取执行日志详情失败', { status: 500, expose: true }));
  }
});


}
