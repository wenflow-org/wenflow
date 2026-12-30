import { Router, Request, Response, NextFunction } from 'express';
import {
  getUnifiedSkillStats,
  resolveEffectiveSkillRuntimeConfig,
  type SkillStatsRange,
} from '../../services/skill-registry/skill-runtime-contract.service';
import { checkSkillsReadinessFromSystemDb, analyzeW2, isRetiredSkill } from '../../services/skill-registry/skills-readiness.service';
import { getSkillAliasMap, loadSkillsBookRaw } from '../../services/skill-registry/skills-file';
import { getSkillCompletion } from '../../services/skill-registry/skill-completion.service';
import { listSkillRegistrationNames } from '../../services/skill-registry/skill-registration.service';
import {
  listAgentPromptVersions,
  findAgentContract,
  listActiveAgentPromptAgentIds,
} from '../../services/agents/agent-prompt.service';
import { listRawManifestEntries } from '../../services/agents/agent-manifest.service';
import { loadOrchestrationFiles } from '../../services/field-routing/orchestration-file';
import { AppError, BadRequestError, isAppError, NotFoundError } from '../../core/app-error';
import { registrySkillDescription } from './skills.helpers';

export function registerSkillWorkbenchRoutes(router: Router): void {
  /**
   * Skill 工作台综合元数据 API
   * GET /api/admin/skills/:skillId/workbench-meta
   *
   * 一次性返回 Skill 工作台所需的全部信息：
   *   - manifest 信息（name / description / category / aliases）
   *   - 隶属 Agent（agentId / name）
   *   - 模型配置（temperature / maxTokens / model）
   *   - prompt 版本列表（agent_prompts 表）
   *   - 字段契约（agent_contracts 表，按 stage）
   *   - 调用统计（agent_call_logs 聚合）
   *
   * 同时接受老 id（如 'teaching-turn-agent'）通过 alias 解析。
   */
  router.get('/:skillId/workbench-meta', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawSkillId = req.params.skillId;
      const { getAgentManifest, getAgentOfSkill, getCanonicalAgentId } = await import('../../services/agents/agent-manifest.service');

      const canonicalId = getCanonicalAgentId(rawSkillId);
      const manifest = getAgentManifest(canonicalId);

      if (!manifest) {
        // 404 降级：不在 manifest 但户口簿有登记的 skill
        // （scaffold 后、manifest 代码未合并前）→ 200 + draft 态 completion，否则才 404。
        const shortSkillId = canonicalId.replace(/^skill:/, '');
        const bookEntry = loadSkillsBookRaw().skills.find((entry) => entry.skillId === shortSkillId);
        if (bookEntry) {
          const completion = await getSkillCompletion(bookEntry.skillId);
          return res.json({
            success: true,
            data: {
              draft: true,
              completion,
              displayName: bookEntry.displayName || shortSkillId,
              description: bookEntry.description || null,
            },
          });
        }
        throw new NotFoundError(`Skill "${rawSkillId}" 不在 manifest 中`);
      }

      if (manifest.kind === 'agent') {
        throw new BadRequestError(`"${canonicalId}" 是 Agent（编排器），不应使用 Skill 工作台。请前往 Agent 拓扑视图。`);
      }

      const parentAgent = getAgentOfSkill(canonicalId);
      const shortSkillId = canonicalId.replace(/^skill:/, '');
      const statsRange = String(req.query.range || 'all') as SkillStatsRange;
      const normalizedRange: SkillStatsRange =
        statsRange === '24h' || statsRange === '7d' || statsRange === '30d' || statsRange === 'all'
          ? statsRange
          : 'all';

      const [promptVersions, contract, effective, unifiedStats] = await Promise.all([
        listAgentPromptVersions(canonicalId),
        findAgentContract(canonicalId),
        resolveEffectiveSkillRuntimeConfig(shortSkillId),
        getUnifiedSkillStats([shortSkillId], normalizedRange),
      ]);

      const stats = unifiedStats.get(shortSkillId);
      /* 生效版本只认 ACTIVE 基线（variant 为空/null；variant 缺省的历史行按基线处理）——
         schema 里没有 published 状态，旧 published 行不是生效版本；A/B 实验臂即使 ACTIVE
         也不是「线上生效版本」，只有实验臂、没有基线时 activePrompt 为 null（口径同
         pickActivePromptPerAgent 的基线优先规则）。 */
      const activePrompt = promptVersions.find(p => p.status === 'ACTIVE' && !p.variant) || null;

      // 完成度状态机：派生投影，复用本次查询的 promptVersions/stats
      const completion = await getSkillCompletion(shortSkillId, {
        activePromptIds: new Set(
          promptVersions.some((p) => p.status === 'ACTIVE') ? [canonicalId] : [],
        ),
        lastCalledAt: stats?.lastCalledAt ? new Date(stats.lastCalledAt).toISOString() : null,
      });

      res.json({
        success: true,
        data: {
          skill: {
            id: canonicalId,
            name: manifest.name,
            description: registrySkillDescription(shortSkillId) || manifest.description,
            category: manifest.category,
            aliases: manifest.aliases || [],
            ioContractVersion: manifest.ioContractVersion,
            noPromptFile: !!manifest.noPromptFile
          },
          completion,
          parentAgent: parentAgent ? {
            id: parentAgent.id,
            name: parentAgent.name,
            monitoringGroup: parentAgent.monitoringGroup
          } : null,
          modelConfig: {
            enabled: effective.route.hasSkillOverride,
            tier: effective.route.thinkingMode === 'enabled'
              || effective.route.reasoningEffort === 'high'
              || effective.route.reasoningEffort === 'max'
              ? 'reasoning'
              : 'chat',
            // 头部展示真实 LLM 生效模型（prompt 优先）
            model: effective.llmRequest.model,
            thinkingMode: effective.route.thinkingMode || 'default',
            reasoningEffort: effective.route.reasoningEffort || 'default',
            temperature: effective.llmRequest.temperature,
            topP: effective.llmRequest.topP,
            maxTokens: effective.llmRequest.maxTokens,
            responseFormat: effective.llmRequest.responseFormat,
            timeoutMs: effective.route.timeoutMs,
            source: effective.route.source,
            inheritedFromAgent: !!parentAgent && !effective.route.hasSkillOverride,
            hasSkillOverride: effective.route.hasSkillOverride,
            route: effective.route,
            llmRequest: effective.llmRequest,
            override: effective.override,
            reliability: {
              maxUpstreamAttempts: effective.reliability.maxUpstreamAttempts,
              maxTransportRetries: effective.reliability.maxTransportRetries,
              maxLogicalRetries: effective.reliability.maxLogicalRetries,
              logicalRetrySource: effective.reliability.logicalRetrySource,
              platformMaxLogicalRetries: effective.reliability.platformMaxLogicalRetries,
              businessFallback: 'code-defined'
            }
          },
          contract: contract ? {
            stage: contract.stage,
            displayName: contract.displayName,
            description: contract.description,
            schemaVersion: contract.schemaVersion,
            source: contract.source,
            managedByCode: contract.managedByCode
          } : null,
          promptVersions: promptVersions.map(p => ({
            id: p.id,
            version: p.version,
            name: p.name,
            description: p.description,
            status: p.status,
            temperature: p.temperature,
            maxTokens: p.maxTokens,
            model: p.model,
            createdAt: p.createdAt,
            updatedAt: p.updatedAt,
            publishedAt: p.publishedAt,
            isActive: activePrompt?.id === p.id
          })),
          activePromptId: activePrompt?.id || null,
          stats: {
            totalCalls: stats?.callCount || 0,
            successCalls: stats?.successCount || 0,
            /* 单位写进字段名（2026-11-08 审计）：这里是**百分数**（75.6 = 75.6%），
               而技能列表 /admin/skills 的 stats.successRate 是**比值**（0..1，空窗 1）——
               同名两单位曾让「按比值反推失败数」的消费方算出负数。新名 successRatePct
               与比值断开关联；需要比值时用 successCalls / totalCalls 自己算。 */
            successRatePct: stats?.successRate ?? null,
            avgDuration: stats?.avgDurationMs || 0,
            lastCalledAt: stats?.lastCalledAt || null,
            source: stats?.source || 'none',
            /** 被成功率口径剔除的调用数（同源同窗；原始 = totalCalls + 这两项） */
            excludedCallerAbort: stats?.excludedCallerAbort || 0,
            excludedUpstream: stats?.excludedUpstream || 0,
            range: normalizedRange,
          }
        }
      });
    } catch (error) {
      if (isAppError(error)) {
        next(error);
        return;
      }
      console.error('[skill-workbench-meta] failed:', error);
      const message = error instanceof Error && error.message ? error.message : 'workbench meta load failed';
      next(new AppError(message, { status: 500, expose: true }));
    }
  });

  /**
   * GET /api/admin/skills/reconciliation
   *
   * 技能四向对账：户口簿 / manifest / gateway 注册 / ACTIVE prompt
   * 全量逐 skill 状态 + 完成度状态机投影 + 差集标记（unregistered / active-missing），
 * 另附注册表幽灵残留（户口簿无登记）清单。Skills.vue「已上线」KPI / 批量模型配置唯一数据源（健康中心 2026-12-18 起不再内嵌对账面板）。
   */
  router.get('/reconciliation', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const book = loadSkillsBookRaw();
      const manifestSkillIds = new Set(
        listRawManifestEntries()
          .filter((item) => item.kind === 'skill' && item.id.startsWith('skill:'))
          .map((item) => item.id.slice('skill:'.length)),
      );
      const [activeRows, registrations] = await Promise.all([
        listActiveAgentPromptAgentIds(),
        listSkillRegistrationNames(),
      ]);
      const activeIds = new Set(activeRows.map((row) => row.agentId));
      const registeredNames = new Set(registrations.map((row) => row.name));

      // 注册豁免点（agents/platform-direct/none 不落 skill_registrations 是预期，W2 语义）
      // 2026-11-11 困惑测试 #108：none（teaching-board-design 这类不进派发表、平台守门直调）此前漏在集合外，
      // 造成同一行「完成度=已上线」与「运行注册 ✗ 未注册」自相矛盾；与 skill-completion.service
      // (:286) 及 check-skills-file.ts 的「无注册语义=豁免」口径对齐。
      const w2 = analyzeW2(book, registrations);
      const exemptRegistrationPoints = new Set(['agents', 'platform-direct', 'none']);
      const unregisteredSet = new Set(w2.missingRegistration);
      // 退役名单内的注册行按「不动历史数据」保留：与健康中心 zombieRegistration（readiness 侧
      // retiredExempt 拆分）同一口径，单列审计、不计异常——两数同屏曾互相矛盾（2026-10-09 F2）
      const orphanAll = registrations
        .map((row) => row.name)
        .filter((name) => !book.skills.some((entry) => entry.skillId === name))
        .sort();
      // 2026-12-09：新增「旧名延续」档，与 readiness 的 aliasExempt 同口径。alias 目标必须仍活跃，
      // 否则退役能力的旧名（learner-progress-report → profile-progress-report）会被洗白。
      const aliasMap = getSkillAliasMap(book);
      const bookSkillIdSet = new Set(book.skills.map((entry) => entry.skillId));
      const isActiveAliasOrphan = (name: string): boolean => {
        const canonical = aliasMap.get(name);
        return canonical !== undefined && bookSkillIdSet.has(canonical);
      };
      const orphanRetiredExempt = orphanAll.filter((name) => isRetiredSkill(name));
      const orphanAliasExempt = orphanAll
        .filter((name) => !isRetiredSkill(name) && isActiveAliasOrphan(name));
      const orphanRegistrations = orphanAll
        .filter((name) => !isRetiredSkill(name) && !isActiveAliasOrphan(name));

      const orchestrationStages = loadOrchestrationFiles();
      const items: Array<Record<string, unknown>> = [];
      const byStatus: Record<string, number> = {};
      let activeCount = 0;
      let registeredCount = 0;

      for (const entry of book.skills) {
        const completion = await getSkillCompletion(entry.skillId, {
          book,
          orchestrationStages,
          activePromptIds: activeIds,
        });
        const registered = registeredNames.has(entry.skillId);
        const registrationExempt = exemptRegistrationPoints.has(entry.registrationPoint || 'skillHandlers');
        // #235：handler-only 不需要 DB ACTIVE prompt 即算「活跃」（逻辑在代码 handler）。
        // 判据用 kind，不用 noPromptFile——后者现在只指「没有提示词文件」。
        const active = entry.kind === 'handler-only' ? true : activeIds.has(`skill:${entry.skillId}`);
        if (registered) registeredCount += 1;
        if (active) activeCount += 1;
        byStatus[completion.status] = (byStatus[completion.status] || 0) + 1;

        let diff: 'unregistered' | 'active-missing' | null = null;
        if (!registered && !registrationExempt) diff = 'unregistered';
        else if (!active && entry.kind !== 'handler-only') diff = 'active-missing';

        items.push({
          skillId: entry.skillId,
          kind: entry.kind,
          displayName: entry.displayName || null,
          stage: entry.stage || null,
          parentAgent: entry.parentAgent || null,
          book: true,
          manifest: manifestSkillIds.has(entry.skillId),
          registered,
          active,
          noPromptFile: entry.noPromptFile === true,
          registrationExempt,
          // 2026-11-11 #108：面页的「豁免」徽章要说清是哪个注册点（agents / platform-direct / none）
          registrationPoint: entry.registrationPoint || null,
          diff,
          completion,
        });
      }

      res.json({
        success: true,
        data: {
          generatedAt: new Date().toISOString(),
          summary: {
            total: book.skills.length,
            registered: registeredCount,
            active: activeCount,
            byStatus,
            unregistered: unregisteredSet.size,
            activeMissing: items.filter((item) => item.diff === 'active-missing').length,
            orphanRegistrations: orphanRegistrations.length,
            orphanRetiredExempt: orphanRetiredExempt.length,
            // 旧名延续（2026-12-09）：改名遗留的注册行，单列审计、不计异常
            orphanAliasExempt: orphanAliasExempt.length,
          },
          items,
          orphanRegistrations: orphanRegistrations.map((name) => ({ name })),
          orphanRetiredExempt: orphanRetiredExempt.map((name) => ({ name })),
          orphanAliasExempt: orphanAliasExempt.map((name) => ({ name })),
        },
      });
    } catch (error) {
      if (isAppError(error)) {
        next(error);
        return;
      }
      const message = error instanceof Error && error.message ? error.message : 'skills reconciliation failed';
      next(new AppError(message, { status: 500, expose: true }));
    }
  });

  /**
   * GET /api/admin/skills/readiness
   *
   * W1-W5 技能完成度诊断（全 warn 不阻断 ready）：
   * 默认返回 60s 缓存；?refresh=1 时总是重算（按需正确性优先）。
   * 结构：{ checks: { W1..W5 }, generatedAt }，与 readiness.service 启动异步通道同一份报告。
   */
  router.get('/readiness', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const report = await checkSkillsReadinessFromSystemDb({ skipCache: refresh });
      res.json({ success: true, data: report });
    } catch (error) {
      if (isAppError(error)) {
        next(error);
        return;
      }
      const message = error instanceof Error && error.message ? error.message : 'skills readiness check failed';
      next(new AppError(message, { status: 500, expose: true }));
    }
  });
}
