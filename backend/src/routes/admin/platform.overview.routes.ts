import express, { Request, Response, NextFunction } from 'express';
import { logger } from '../../utils/logger';
import { parseExcludeTest } from '../../utils/test-account';
import { computeOverviewStats, computeClosureCompletionSummary } from '../../services/admin/platform-overview.service';
import { collectManifestDiagnostics } from '../../services/admin/platform-manifest-diagnostics.service';
import { triageUnclassifiedFailuresAuto } from '../../services/admin/log-triage.service';
import { runBackgroundTask } from '../../services/jobs/background-task-tracker.service';
import { savePathAgentInputConfig } from '../../services/agents/agent-config.service';
import type { EffectiveSkillRuntimeConfig } from '../../services/skill-registry/skill-runtime-contract.service';
import { validateBody } from '../../core/validation';
import { AppError, ForbiddenError, isAppError, NotFoundError } from '../../core/app-error';
import {
  OVERVIEW_STATS_TTL_MS,
  overviewStatsCache,
  overviewStatsCacheKey,
  overviewStatsInflight,
  TOPOLOGY_CACHE_TTL_MS,
  topologyCache,
} from './platform.caches';
import { ensureAdmin, errorMessageOf, type TopologyNode, type TopologyEdge } from './platform.helpers';
import { pathAgentConfigBodySchema } from './platform.schemas';

/**
 * Agent Manifest 一致性诊断
 * GET /api/admin/manifest/diagnostics
 */
export function registerPlatformOverviewRoutes(router: express.Router): void {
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
      const cacheKey = overviewStatsCacheKey(excludeTest);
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
         聚合实现保留在 services/topology/*（纯计算函数与单测保留；原 audit-topology CLI 已不在当前代码树），只是本路由不再调。 */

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
}
