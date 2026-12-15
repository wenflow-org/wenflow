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
import type { EffectiveSkillRuntimeConfig } from '../../services/skill-registry/skill-runtime-contract.service';
import {
  DEFAULT_PATH_AGENT_INPUT_CONFIG,
  getPathAgentInputConfig,
  savePathAgentInputConfig
} from '../../services/agents/agent-config.service';
import pathCoordinator from '../../coordinators/path.coordinator';
import { logger } from '../../utils/logger';
import { parseExcludeTest, parseUserScope } from '../../utils/test-account';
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
import { collectManifestDiagnostics } from '../../services/admin/platform-manifest-diagnostics.service';
import { fetchAgentLogRows, fetchAgentLogStats, fetchAgentLogWithAttempts, type AgentLogStatsTuple } from '../../services/admin/platform-agent-logs.service';
import { getPlatformActivityFeed } from '../../services/admin/platform-activity.service';
import { listTeachingSessionsDebug } from '../../services/admin/platform-teaching-sessions.service';
import { triageUnclassifiedFailuresAuto } from '../../services/admin/log-triage.service';
import { runBackgroundTask } from '../../services/jobs/background-task-tracker.service';
import { runManualLogTriage } from './platform-log-triage';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, ForbiddenError, isAppError, NotFoundError } from '../../core/app-error';
import type { RegistrationSettings } from '@wenflow/contracts';

// 兼容 re-export：实现已下沉 service 层，单测/既有引用仍从本模块导入。
export { classifyFailureCategory, buildErrorCategoryWhere } from '../../services/admin/failure-classification';
export { buildHourlyTrend } from '../../services/admin/platform-overview.service';
export type { HourlyTrendBucket } from '../../services/admin/platform-overview.service';

const router = express.Router();
router.use(authMiddleware);

/** 注册开关：字段全可选；数值沿用 Number() 口径（字符串数字可接受），范围 0-100。 */
const registrationSettingsBodySchema = z.object({
  registrationEnabled: z.boolean({
    required_error: 'registrationEnabled 必须是布尔值',
    invalid_type_error: 'registrationEnabled 必须是布尔值',
  }).optional(),
  registerIpQuotaEnabled: z.boolean({
    required_error: 'registerIpQuotaEnabled 必须是布尔值',
    invalid_type_error: 'registerIpQuotaEnabled 必须是布尔值',
  }).optional(),
  registerIpDailyQuota: z.coerce.number({
    invalid_type_error: 'registerIpDailyQuota 必须是 0-100 的整数',
  })
    .int('registerIpDailyQuota 必须是 0-100 的整数')
    .min(0, 'registerIpDailyQuota 必须是 0-100 的整数')
    .max(100, 'registerIpDailyQuota 必须是 0-100 的整数')
    .optional(),
}).passthrough().default({});

/** 路径编排器输入配置：各来源数组可缺省（service 会回落默认值），出现时必须是字符串数组。 */
const pathAgentConfigBodySchema = z.object({
  version: z.string().trim().max(32).optional(),
  normalizedInput: z.object({
    descriptionSources: z.array(z.string()).max(100).optional(),
    subjectSources: z.array(z.string()).max(100).optional(),
    skillLevelSources: z.array(z.string()).max(100).optional(),
    timePerDaySources: z.array(z.string()).max(100).optional(),
    deadlineTextSources: z.array(z.string()).max(100).optional(),
    includeConfirmedProposal: z.boolean().optional(),
    includeConversationHistory: z.boolean().optional(),
  }).passthrough().optional(),
}).passthrough().default({});

/** 可靠性设置：所有字段必填；范围（依赖运行时硬上限）仍在 handler 内校验。 */
const reliabilityIntegerField = (field: string) => z
  .number({ invalid_type_error: `${field} 必须是整数` })
  .int(`${field} 必须是整数`);

const reliabilitySettingsBodySchema = z.object({
  maxUpstreamAttempts: reliabilityIntegerField('maxUpstreamAttempts'),
  maxTransportRetries: reliabilityIntegerField('maxTransportRetries'),
  maxLogicalRetries: reliabilityIntegerField('maxLogicalRetries'),
  defaultRequestTimeoutMs: reliabilityIntegerField('defaultRequestTimeoutMs'),
  retryBaseDelayMs: reliabilityIntegerField('retryBaseDelayMs'),
  maxRetryAfterMs: reliabilityIntegerField('maxRetryAfterMs'),
  platformRpmLimit: reliabilityIntegerField('platformRpmLimit'),
  jitterEnabled: z.boolean({
    required_error: 'jitterEnabled 必须是布尔值',
    invalid_type_error: 'jitterEnabled 必须是布尔值',
  }),
}).passthrough();

import {
  OVERVIEW_STATS_TTL_MS,
  ACTIVITY_CACHE_TTL_MS,
  overviewStatsCache,
  overviewStatsInflight,
  TOPOLOGY_CACHE_TTL_MS,
  topologyCache,
  warmOverviewStatsCache,
} from './platform.caches';
export {
  clearOverviewStatsCache,
  warmOverviewStatsCache,
  warmExecLogsStatsCache,
  refreshExecLogsCache,
  __clearExecLogsCachesForTests,
  __expireExecLogsCachesForTests,
} from './platform.caches';
import { registerPlatformLogListRoutes, registerPlatformLogDetailRoutes } from './platform.logs.routes';

const AGENT_NAME_TO_IDS: Record<string, string[]> = getMonitoringGroupMappings();

const MONITORED_AGENT_ORDER = [
  'RequirementCollection',
  'PathPlanning',
  'LearnerOrchestration',
  'Teaching',
  'TeachingOrchestration',
  'LearningCompanion',
  'SessionWrapup'
];

const AGENT_ID_TO_NAME = Object.entries(AGENT_NAME_TO_IDS).reduce((acc, [name, ids]) => {
  for (const id of ids) {
    acc[id] = name;
  }
  return acc;
}, {} as Record<string, string>);

const AGENT_RELATIONS = getAgentRelations();

const inferRuntimeRole = (agentId: string, type?: string | null) => {
  const typeText = String(type || '').toLowerCase();
  if (agentId.startsWith('skill:')) return 'skill';
  if (isManifestAgent(agentId)) return 'agent';
  if (typeText.includes('skill')) return 'skill';
  if (typeText.includes('agent')) return 'agent';
  if (agentId.endsWith('-agent')) return 'agent';
  return 'skill';
};

const ensureAdmin = checkIsAdmin;

const parseLogMetadata = (metadata: string | null): Record<string, unknown> => {
  if (!metadata) return {};
  try {
    const parsed: unknown = JSON.parse(metadata);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
};

function errorMessageOf(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return fallback;
}

interface TopologyNode {
  id: string;
  type: 'agent' | 'skill';
  label: string;
  description?: string | null;
  monitoringGroup?: string | null;
  memberCount?: number;
  category?: string | null;
  parentAgentId?: string;
  ioContractVersion?: string | null;
  noPromptFile?: boolean;
  modelConfig?: Record<string, unknown> | null;
}

interface TopologyEdge {
  id: string;
  source: string;
  target: string;
  type: 'membership';
}

/** attempt.metadata 里的思考 token（2026-12-01）：缺失/非法一律 null，前端显示为「未记录」。 */
function readAttemptReasoningTokens(metadata: string | null): number | null {
  const parsed = parseLogMetadata(metadata);
  const value = parsed?.reasoningTokens;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * 服务端截断日志详情大字段（input/output）。
 * 前端 live.ts fetchLogDetail 已按 4000 字符二次兜底截断；后端先截断避免全量传输。
 * 截断后含标记总长 ≤ 4000，不会触发前端二次截断标记。
 */
const truncateLogPayload = (value: string | null, limit = 4000): { value: string | null; truncated: boolean } => {
  if (!value || value.length <= limit) return { value, truncated: false };
  const marker = `\n…（已截断，共 ${value.length} 字符）`;
  const keep = Math.max(1, limit - marker.length);
  return { value: value.slice(0, keep) + marker, truncated: true };
};

const isPathGenerationFlowEventMetadata = (metadata: string | null): boolean => {
  const parsed = parseLogMetadata(metadata);
  return parsed.eventType === 'path-generation-stage';
};

const platformLogsDeps = { ensureAdmin, parseLogMetadata, readAttemptReasoningTokens, truncateLogPayload, isPathGenerationFlowEventMetadata, inferRuntimeRole, AGENT_ID_TO_NAME, AGENT_NAME_TO_IDS, MONITORED_AGENT_ORDER };

router.get('/settings/registration', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) {
      throw new ForbiddenError('需要管理员权限');
    }

    const settings = await getPlatformSettings();
    res.json({
      success: true,
      data: settings satisfies RegistrationSettings
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessageOf(error, '获取设置失败'), { status: 500, expose: true }));
  }
});

router.put('/settings/registration', validateBody(registrationSettingsBodySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) {
      throw new ForbiddenError('需要管理员权限');
    }

    const { registrationEnabled, registerIpQuotaEnabled, registerIpDailyQuota } = req.body;
    if (registrationEnabled !== undefined && typeof registrationEnabled !== 'boolean') {
      throw new BadRequestError('registrationEnabled 必须是布尔值');
    }
    if (registerIpQuotaEnabled !== undefined && typeof registerIpQuotaEnabled !== 'boolean') {
      throw new BadRequestError('registerIpQuotaEnabled 必须是布尔值');
    }
    if (registerIpDailyQuota !== undefined) {
      const quota = Number(registerIpDailyQuota);
      if (!Number.isInteger(quota) || quota < 0 || quota > 100) {
        throw new BadRequestError('registerIpDailyQuota 必须是 0-100 的整数');
      }
    }

    const settings = await updatePlatformSettings({
      registrationEnabled,
      registerIpQuotaEnabled,
      registerIpDailyQuota
    });
    res.json({
      success: true,
      data: settings satisfies RegistrationSettings
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessageOf(error, '更新设置失败'), { status: 500, expose: true }));
  }
});

/**
 * Agent Manifest 一致性诊断
 * GET /api/admin/manifest/diagnostics
 */
router.get('/manifest/diagnostics', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) {
      throw new ForbiddenError('需要管理员权限');
    }

    const data = await collectManifestDiagnostics();

    res.json({
      success: true,
      data
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-platform] 获取 manifest 诊断失败', { error });
    next(new AppError('获取 manifest 诊断失败', { status: 500, expose: true }));
  }
});

/**
 * 获取平台概览数据
 * GET /api/admin/overview/stats
 */

/**
 * 获取 Agent 注册列表
 * GET /api/admin/agents/registry
 */

/**
 * 获取 Agent 设计详情（输入/输出 Schema + 运行契约）
 * GET /api/admin/agents/design/:agentId
 */

/**
 * 获取编排器与成员 Agent 关系
 * GET /api/admin/agents/relations
 */

/**
 * Agent 拓扑可视化 API
 * GET /api/admin/agents/topology
 *
 * 返回 5 顶层 Agent + 下辖 Skill 的节点图数据（纯定义视图）：
 *   - nodes: 5 Agent + N Skill（含生效模型配置，不带调用统计）
 *   - edges: Agent -> Skill 隶属关系
 *   - summary: { agentCount, skillCount, range }
 *
 * 2026-09-28 拆除调用次数统计层（原 Q9：节点 stats / 隶属边用量 / 字段命中率，
 * 聚合 prompt_call_logs 实测 9s+）：调用量不是编排图的判读对象，用量看执行日志 / 成本分析。
 * 聚合实现保留在 services/topology/*（audit-topology --mode=handoff 等 CLI 仍用），本路由不再调用。
 * ?range= 兼容保留（旧前端仍会带），仅参与缓存 key 与 summary 回显，不再影响返回内容。
 */

/**
 * 获取平台概览数据
 * GET /api/admin/overview/stats
 *
 * 服务端缓存：60s TTL + 在途请求去重。单次全量聚合 20+ 条统计查询，1.7GB 库实测 4-5s，
 * 不缓存时每次进入概览页都要付一次全款；仪表盘统计对 ≤60s 陈旧可接受，故取 60s 换取命中窗口。
 * 去重：缓存失效窗口内的并发请求共享同一次在途计算（同一 Promise），不会叠加 DB 压力。
 * 失效语义：计算失败不写缓存且摘除在途句柄，下一次请求立即重算；无主动失效，
 * 仅等 TTL 自然过期。绕过：?fresh=1 跳过缓存与去重直接重算（结果仍写回缓存）。
 * /overview/stats 无业务查询参数，使用固定 key（fresh 仅作绕过开关，不参与 key）；
 * /activity 的 key 含 excludeTest 与 limit。
 */
/* 2026-10-01 性能批次：stats 缓存 60s→5min。背景：overview/stats 重算实测 21s
   （agent_call_logs 的 8 次独立扫描——trend7d/last24h/topSkills/bySource——全打在
   12 万行的同一张表上；数据增长后从文档口径 4-5s 恶化），60s 边界会让每页的
   boot 都周期性撞上 21s 重算并堵死整条请求队列。admin 统计页 5min 口径延迟
   可接受（与 token-cost 300s 同先例）；8 次扫描合一的根治另行批次。
   activity（动态流，标注「实时」）拆出独立短 TTL，不受本调整影响。 */
router.get('/overview/stats', async (req: Request, res: Response, next: NextFunction) => {
  try {
    /* 业务量口径（2026-12-05）：excludeTest 与五张业务列表页同一个解析入口
       （parseExcludeTest 缺省 true）。缓存键必须带口径——两种口径的数据不能互相顶替。 */
    const excludeTest = parseExcludeTest(req.query?.excludeTest);
    const cacheKey = `overview-stats:${excludeTest ? 'real' : 'nonvirtual'}`;
    const wantsFresh = req.query?.fresh === '1';
    if (!wantsFresh) {
      const cached = overviewStatsCache.get(cacheKey);
      if (cached && Date.now() - cached.cachedAt < OVERVIEW_STATS_TTL_MS) {
        return res.json({ success: true, data: cached.payload });
      }
      // 在途去重：已有同 key 计算未落地时直接共享其结果，不再发起第二次聚合
      const inflight = overviewStatsInflight.get(cacheKey);
      if (inflight) {
        return res.json({ success: true, data: await inflight });
      }
    }
    const computation = computeOverviewStats(wantsFresh, excludeTest)
      .then((data) => {
        overviewStatsCache.set(cacheKey, { payload: data, cachedAt: Date.now() });
        return data;
      })
      .finally(() => {
        // 成败都摘除在途句柄：失败不缓存，下一请求直接重算（identity 比对防误删并发 fresh 计算的句柄）
        if (overviewStatsInflight.get(cacheKey) === computation) {
          overviewStatsInflight.delete(cacheKey);
        }
      });
    overviewStatsInflight.set(cacheKey, computation);
    const data = await computation;
    runBackgroundTask('admin-log-triage', () => triageUnclassifiedFailuresAuto().catch(() => undefined));
    res.json({ success: true, data });
  } catch (error) {
    logger.error('[admin-platform] 获取平台概览失败', { error });
    next(new AppError('获取平台数据失败', { status: 500, expose: true }));
  }
});

/**
 * GET /api/admin/overview/closure
 * 完课量按轨道/通道拆分（#105 读侧接入；2026-11-04 口径对齐 #186）：数据 = learner_evidence
 * 已投影收束事件。total/byTrack/bySource 同源同口径（非虚拟）、三项轨道相加即 total；
 * 虚拟学习者单列 virtualCount（不计入）；path:completed 单列披露；历史无 track 行按 legacy
 * 呈现、不回填不猜测（口径单点在 services/learning/closure-observability.ts）。
 */
router.get('/overview/closure', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await computeClosureCompletionSummary();
    res.json({ success: true, data });
  } catch (error) {
    logger.error('[admin-platform] 获取完课量收束观测失败', { error });
    next(new AppError('获取完课量收束观测失败', { status: 500, expose: true }));
  }
});

router.get('/agents/topology', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) {
      throw new ForbiddenError('需要管理员权限');
    }

    const range = String(req.query.range || 'all');
    const statsRange = range === '24h' || range === '7d' || range === '30d' || range === 'all'
      ? range
      : 'all';

    /* 拓扑聚合是后台最重的接口之一（range=all 全历史 groupBy + 字段命中率计算，
       实测 9s+；编排页还可能短时间重复进入）——按 range 缓存 45s，口径与
       overview/stats 的缓存模式一致。 */
    const topoCacheKey = `topology:${statsRange}`;
    const topoCached = topologyCache.get(topoCacheKey);
    if (topoCached && Date.now() - topoCached.cachedAt < TOPOLOGY_CACHE_TTL_MS) {
      return res.json({ success: true, data: topoCached.payload });
    }

    const { listTopLevelAgents, listAgentManifest, getCanonicalAgentId } = await import('../../services/agents/agent-manifest.service');
    const { resolveEffectiveSkillRuntimeConfig } = await import('../../services/skill-registry/skill-runtime-contract.service');
    const topAgents = listTopLevelAgents();
    const allManifest = listAgentManifest();
    const manifestMap = new Map(allManifest.map(m => [m.id, m]));

    const skillIds: string[] = [];
    for (const agent of topAgents) {
      for (const memberId of agent.agentMembers || []) {
        const canonical = getCanonicalAgentId(memberId);
        if (canonical.startsWith('skill:')) {
          skillIds.push(canonical.replace(/^skill:/, ''));
        }
      }
    }

    const nodes: TopologyNode[] = [];
    const edges: TopologyEdge[] = [];
    const effectiveConfigCache = new Map<string, EffectiveSkillRuntimeConfig>();

    /* 生效运行配置并行预解析（原在成员循环内串行 await，几十个 Skill 串成秒级；
       失败的条目留空 → 循环内回落 manifest 默认，与原行为一致） */
    await Promise.all(
      [...new Set(skillIds)].map(async (shortId) => {
        try {
          effectiveConfigCache.set(shortId, await resolveEffectiveSkillRuntimeConfig(shortId));
        } catch {
          // keep manifest default as last resort
        }
      })
    );

    for (const agent of topAgents) {
      nodes.push({
        id: agent.id,
        type: 'agent',
        label: agent.name,
        description: agent.description,
        monitoringGroup: agent.monitoringGroup,
        memberCount: (agent.agentMembers || []).length
      });

      for (const memberId of agent.agentMembers || []) {
        const canonical = getCanonicalAgentId(memberId);
        const skill = manifestMap.get(canonical);
        if (!skill) continue;

        const shortId = canonical.replace(/^skill:/, '');

        let modelConfig: Record<string, unknown> | null = skill.defaultModelConfig
          ? { ...skill.defaultModelConfig, source: 'manifest-default' }
          : null;
        try {
          let effective = effectiveConfigCache.get(shortId);
          if (!effective) {
            effective = await resolveEffectiveSkillRuntimeConfig(shortId);
            effectiveConfigCache.set(shortId, effective);
          }
          modelConfig = {
            model: effective.llmRequest.model,
            temperature: effective.llmRequest.temperature,
            maxTokens: effective.llmRequest.maxTokens,
            source: effective.llmRequest.source,
            routeSource: effective.route.source,
          };
        } catch {
          // keep manifest default as last resort
        }

        nodes.push({
          id: skill.id,
          type: 'skill',
          label: skill.name,
          description: skill.description,
          category: skill.category,
          parentAgentId: agent.id,
          ioContractVersion: skill.ioContractVersion,
          noPromptFile: !!skill.noPromptFile,
          modelConfig
        });

        edges.push({
          id: `${agent.id}__${skill.id}`,
          source: agent.id,
          target: skill.id,
          type: 'membership'
        });
      }
    }

    /* 2026-09-28：调用次数统计整层拆除（总调用 / 成功率 / agent→skill 边用量 / 字段命中率）。
       依据：range=all 全历史 groupBy + 字段命中率 payload 解析实测 9s+，是编排页最重的一笔；
       而调用量本身不是编排图的判读对象（健康与用量在执行日志 / 成本分析有更对口的口径）。
       拓扑回归纯定义视图：Agent/Skill 清单 + 隶属边 + 生效模型配置。
       聚合实现保留在 services/topology/*（audit-topology --mode=handoff 等 CLI 仍在用），只是本路由不再调。 */

    const summary = {
      agentCount: topAgents.length,
      skillCount: nodes.filter(n => n.type === 'skill').length,
      range
    };

    res.json({
      success: true,
      data: { nodes, edges, summary }
    });
    topologyCache.set(topoCacheKey, { payload: { nodes, edges, summary }, cachedAt: Date.now() });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-topology] 加载拓扑失败', { error });
    next(new AppError(errorMessageOf(error, '加载拓扑失败'), { status: 500, expose: true }));
  }
});



router.put('/agents/:agentId/config', validateBody(pathAgentConfigBodySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) {
      throw new ForbiddenError('需要管理员权限');
    }

    const { agentId } = req.params;
    if (agentId !== 'path-agent') {
      throw new NotFoundError('当前仅支持路径编排器配置');
    }

    const config = await savePathAgentInputConfig(req.body || {});
    res.json({ success: true, data: { agentId, config } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessageOf(error, '保存编排器配置失败'), { status: 500, expose: true }));
  }
});

registerPlatformLogListRoutes(router, platformLogsDeps);
router.get('/settings/reliability', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) {
      throw new ForbiddenError('需要管理员权限');
    }
    const settings = await getPlatformReliabilitySettings();
    // 降级有效性派生值:当前重试配置下 fallback 是否永不触发(executor 降级守卫语义)
    const fallbackDisabled = isFallbackEffectivelyDisabled(settings.maxUpstreamAttempts, settings.maxTransportRetries);
    res.json({
      success: true,
      data: {
        settings,
        hardLimits: getReliabilityHardLimits(),
        // 遥测丢弃计数：prompt_call_logs / agent_call_logs 是后台写（仅 warn 不报错），
        // 缺行此前无法与「调用没发生」区分——此处给出进程内累计，供审计侧证伪。
        telemetry: telemetryWriter.getDropStats(),
        derived: {
          fallbackDisabled,
          ...(fallbackDisabled
            ? { reason: '降级要求「1 + 传输重试 < 上游最大尝试」,当前配置下模型降级永远不会触发' }
            : {})
        }
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessageOf(error, '获取 AI 可靠性设置失败'), { status: 500, expose: true }));
  }
});

router.put('/settings/reliability', validateBody(reliabilitySettingsBodySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) {
      throw new ForbiddenError('需要管理员权限');
    }
    const input = req.body || {};
    const integerFields = [
      'maxUpstreamAttempts',
      'maxTransportRetries',
      'maxLogicalRetries',
      'defaultRequestTimeoutMs',
      'retryBaseDelayMs',
      'maxRetryAfterMs',
      'platformRpmLimit'
    ];
    for (const field of integerFields) {
      if (!Number.isInteger(input[field])) {
        throw new BadRequestError(`${field} 必须是整数`);
      }
    }
    if (typeof input.jitterEnabled !== 'boolean') {
      throw new BadRequestError('jitterEnabled 必须是布尔值');
    }
    const limits = getReliabilityHardLimits();
    const ranges: Record<string, [number, number]> = {
      maxUpstreamAttempts: [1, limits.maxUpstreamAttempts],
      maxTransportRetries: [0, limits.maxTransportRetries],
      maxLogicalRetries: [0, limits.maxLogicalRetries],
      defaultRequestTimeoutMs: [limits.minRequestTimeoutMs, limits.maxRequestTimeoutMs],
      retryBaseDelayMs: [limits.minRetryBaseDelayMs, limits.maxRetryBaseDelayMs],
      maxRetryAfterMs: [0, limits.maxRetryAfterMs],
      platformRpmLimit: [0, 100_000]
    };
    for (const [field, [min, max]] of Object.entries(ranges)) {
      if (input[field] < min || input[field] > max) {
        throw new BadRequestError(`${field} 必须在 ${min} 到 ${max} 之间`);
      }
    }
    const settings = await updatePlatformReliabilitySettings(input);
    await applyRpmLimitsFromSettings().catch(() => undefined);
    // 配置可保存,但若会使降级永不触发,必须显式告警而非静默(前端 reliability PUT 响应展示)
    const fallbackDisabled = isFallbackEffectivelyDisabled(settings.maxUpstreamAttempts, settings.maxTransportRetries);
    const warnings = fallbackDisabled
      ? ['当前「上游最大尝试 / 传输重试」组合下,模型降级永远不会触发(要求 1 + 传输重试 < 上游最大尝试)。如需保留降级能力请调整后重新保存。']
      : [];
    if (fallbackDisabled) {
      logger.warn('[admin-platform] 可靠性配置使模型降级失效', { ...settings });
    }
    res.json({ success: true, data: { settings, hardLimits: getReliabilityHardLimits(), warnings } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessageOf(error, '更新 AI 可靠性设置失败'), { status: 500, expose: true }));
  }
});

registerPlatformLogDetailRoutes(router, platformLogsDeps);
/**
 * GET /api/admin/activity
 * 获取最近活动日志
 * 服务端缓存：60s TTL（ACTIVITY_CACHE_TTL_MS，动态流标注「实时」故独立短窗）；key 含 excludeTest 与 limit。
 */
router.get('/activity', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = parseInt(req.query.limit as string) || 50;
    // excludeTest=1 时过滤虚拟学习者与测试/审计账号（合成流量）
    const excludeTest = String(req.query.excludeTest || '') === '1';
    const cacheKey = `activity:${excludeTest ? 1 : 0}:${limit}`;
    const cached = overviewStatsCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < ACTIVITY_CACHE_TTL_MS) {
      return res.json({ success: true, data: cached.payload });
    }
    const data = await getPlatformActivityFeed({ limit, excludeTest });
    overviewStatsCache.set(cacheKey, { payload: data, cachedAt: Date.now() });
    res.json({ success: true, data });
  } catch (error) {
    logger.error('[admin-platform] 获取活动日志失败', { error });
    next(new AppError('获取活动日志失败', { status: 500, expose: true }));
  }
});

/**
 * GET /api/admin/teaching-sessions
 * 教学会话调试视图：聚焦 wrapup / advisory
 * 列表进度（遗留项「教学会话进度列」）：progress = 任务 x/y + 里程碑 n/m（milestones/subtasks 现表推导）
 */
router.get('/teaching-sessions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.max(1, Math.min(1000, parseInt(req.query.limit as string) || 20));
    const userId = (req.query.userId as string) || undefined;
    // 按路径收窄（学习者详情页的路径作用域选择器）：teaching_sessions.learningPathId 实测 248/248 非空
    const pathId = (req.query.pathId as string) || undefined;
    const status = (req.query.status as string) || undefined;
    // 课堂类型筛选：tutor / review / extension（非法值忽略，不报错——列表筛选按容错处理）
    const modeRaw = String(req.query.mode || '');
    const mode = ['tutor', 'review', 'extension'].includes(modeRaw) ? modeRaw : undefined;
    const onlyWithAdvisory = String(req.query.onlyWithAdvisory || '') === 'true';
    const onlyMissingWrapup = String(req.query.onlyMissingWrapup || '') === 'true';
    // 默认 = 真实账号；2026-12-05 页面改用三档 scope（real|test|all）。
    // includeTest=true 是学习者详情按 id 直查虚拟账号会话的逃生口，不是页面视角。
    const includeTest = String(req.query.includeTest || '') === 'true';
    const excludeTest = parseExcludeTest(req.query.excludeTest);
    const scope = req.query.scope === undefined ? undefined : parseUserScope(req.query.scope);

    const data = await listTeachingSessionsDebug({
      page,
      limit,
      userId,
      pathId,
      status,
      mode,
      onlyWithAdvisory,
      onlyMissingWrapup,
      includeTest,
      scope,
      excludeTest,
    });

    res.json({
      success: true,
      data,
    });
  } catch (error) {
    logger.error('[admin-platform] 获取教学会话调试数据失败', { error });
    next(new AppError('获取教学会话调试数据失败', { status: 500, expose: true }));
  }
});

/**
 * 获取学生状态基线
 * GET /platform/student-state
 */

export default router;

