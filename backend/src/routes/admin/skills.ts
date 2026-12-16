/**
 * 管理端 Skills API
 * 
 * 提供 Skill 管理、监控、测试等功能
 */

import { Router, Request, Response, NextFunction } from 'express';
import { getGateway } from '../../gateway';
import { getRequestContext, runWithContext } from '../../gateway/api-gateway/context';
import { APIRouter } from '../../gateway/api-gateway/router';
import { resolveChatCompletionsUrl } from '../../gateway/api-gateway/chat-protocol-adapter';
import { AgentConfigService } from '../../services/agents/agent-config.service';
import { getAgentManifest, getAgentOfSkill, getCanonicalAgentId } from '../../services/agents/agent-manifest.service';
import {
  getUnifiedSkillStats,
  getSkillSampleInput,
  resolveEffectiveSkillRuntimeConfig,
  toLegacySkillRuntimeStats,
  type SkillStatsRange,
} from '../../services/skill-registry/skill-runtime-contract.service';
import { STAGE_DESIGNER_PROMPT } from '../../skills/path-task-design';
import { buildThinkingPolicy, type ReasoningEffort, type ThinkingMode } from '../../gateway/api-gateway/thinking-policy';
import { validateExternalUrl } from '../../utils/safe-http';
import { GLOBAL_DEFAULT_MAX_TOKENS } from '../../services/agents/resolve-llm-call-params';
import { ADAPTIVE_GUIDANCE_COPY_PROMPT } from '../../skills/profile-adaptive-copy';
import { VIRTUAL_LEARNER_PERSONA_DESIGNER_PROMPT } from '../../skills/simulation-persona-designer';
import { VIRTUAL_LEARNER_SCENARIO_DESIGNER_PROMPT } from '../../skills/simulation-scenario-designer';
import { VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_PROMPT } from '../../skills/simulation-goal-dialogue';
import { VIRTUAL_LEARNER_PATH_EVALUATOR_PROMPT } from '../../skills/simulation-path-evaluate';
import { VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_PROMPT } from '../../skills/simulation-learn-turn';
import { VIRTUAL_LEARNER_REFEREE_PROMPT } from '../../skills/simulation-referee';
import { VIRTUAL_LEARNER_ACTOR_AUDITOR_PROMPT } from '../../skills/simulation-actor-audit';
import { GOAL_UNDERSTANDING_COMPOSER_PROMPT } from '../../skills/goal-understanding-composer';
import { ACCEPTANCE_EVIDENCE_EVALUATOR_PROMPT } from '../../skills/acceptance-evidence-evaluator';
import { checkSkillsReadinessFromSystemDb } from '../../services/skill-registry/skills-readiness.service';
import { analyzeW2, isRetiredSkill } from '../../services/skill-registry/skills-readiness.service';
import { getSkillAliasMap, loadSkillsBookRaw } from '../../services/skill-registry/skills-file';
import { getSkillCompletion } from '../../services/skill-registry/skill-completion.service';
import { listSkillRegistrationNames } from '../../services/skill-registry/skill-registration.service';
import {
  listAgentPromptVersions,
  findAgentContract,
  listActiveAgentPromptAgentIds,
  listActiveAgentPrompts,
  pickActivePromptPerAgent,
} from '../../services/agents/agent-prompt.service';
import {
  scaffoldSkill,
  getScaffoldMeta,
  ScaffoldInputError,
  ScaffoldConflictError,
} from '../../services/skill-registry/skill-scaffold.service';
import { listRawManifestEntries } from '../../services/agents/agent-manifest.service';
import { loadOrchestrationFiles } from '../../services/field-routing/orchestration-file';
import { writeNodeConfigChangeToSystemDb } from '../../services/platform/node-config-change-audit';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, ConflictError, isAppError, NotFoundError, ServiceUnavailableError } from '../../core/app-error';

const router = Router();

/**
 * scaffold 请求体：入口只校验注册必需字段与受控词表；跨文件一致性/幂等冲突仍由
 * skill-scaffold.service 负责（并映射成各自的 400/409 文案）。
 */
const scaffoldSkillBodySchema = z.object({
  skillId: z.string().trim().min(1, 'skillId 必填').max(120),
  kind: z.enum(['mainline', 'aux', 'handler-only']),
  stage: z.enum(['goal', 'path', 'teaching', 'profile', 'simulation']).optional(),
  parentAgent: z.string().trim().min(1).max(120).optional(),
  displayName: z.string().trim().max(200).optional(),
  description: z.string().max(2000).optional(),
  aliases: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
}).passthrough();

/**
 * 试跑请求体就是该 Skill 的输入契约（`{ skill, sandbox, ... }` 因 skill 而异）。
 * 这里只声明平台注入的两个信封字段，其余字段透传；形状不匹配时 handler 仍映射 422。
 */
const skillTestBodySchema = z.object({
  skill: z.unknown().optional(),
  sandbox: z.unknown().optional(),
}).passthrough().prefault({});
const skillTrialBodySchema = z.object({
  input: z.unknown().optional(),
  overrides: z.unknown().optional(),
}).passthrough().prefault({});

import {
  SKILL_FALLBACK_PROMPTS,
  getSkillRuntimeStats,
  getSkillRuntimeStatsCached,
  registrySkillDescription,
  warmSkillListStatsCache,
  getCategoryLabel,
} from './skills.helpers';
export { warmSkillListStatsCache } from './skills.helpers';
import { registerSkillDiagnosticRoutes } from './skills.diagnostics.routes';

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const gateway = getGateway();
    const skills = gateway.matchSkills({});
    // 时间窗口：all/24h/7d/30d（默认 all 保持兼容；前端目录页默认传 7d）
    const statsRange = (String(req.query.range || 'all')) as SkillStatsRange;
    const runtimeStats = await getSkillRuntimeStatsCached(skills.map(s => s.definition.name), statsRange);
    // 显示名以**声明源** prompts/skills.yaml 为准。此前用代码注册表 SkillDefinition.displayName，
    // 实测与声明源 17/34 不同名（如 path-planning：代码「学习路径规划 Skill」vs 声明「路径规划 Skill」），
    // 于是 Skills 页/技能详情 与 编排图（读声明源）对同一技能显示两个中文名。
    const declaredNames = new Map(loadSkillsBookRaw().skills.map((entry) => [entry.skillId, entry.displayName]));
    /* 「版本」列 = 线上生效的 Prompt 版本（2026-10-24 用户「什么是版本，单一源头」）：
       与详情 hero / 运行时定义读同一条规则（ACTIVE 基线最高版本），
       不再拿 definition.version（代码里的语义版本）冒充运营看到的「版本」。
       definition.version 仍保留在响应里供工程侧使用。 */
    const activePromptRows = await listActiveAgentPrompts(skills.map((s) => `skill:${s.definition.name}`));
    const promptByAgent = pickActivePromptPerAgent(activePromptRows);
    
    const skillList = skills.map(s => {
      const stats = runtimeStats.get(s.definition.name) || s.definition.stats;
      const agentOf = getAgentOfSkill(s.definition.name);
      const activePrompt = promptByAgent.get(`skill:${s.definition.name}`) || null;
      return {
        name: s.definition.name,
        version: s.definition.version,
        promptVersion: activePrompt?.version ?? null,
        promptName: activePrompt?.name ?? null,
        promptPublishedAt: activePrompt?.publishedAt ?? null,
        category: s.definition.category,
        description: s.definition.description,
        capabilities: s.definition.capabilities,
        dependencies: s.definition.dependencies,
        stats,
        lastCalledAt: runtimeStats.get(s.definition.name)?.lastCalledAt || s.lastCalledAt,
        registeredAt: s.registeredAt,
        displayName: declaredNames.get(s.definition.name) || s.definition.displayName || s.definition.name,
        agentId: agentOf?.id ?? null,
        agentName: agentOf?.name ?? null
      };
    });
    
    res.json({
      success: true,
      data: skillList
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : 'Unknown error', { status: 500, expose: true }));
  }
});

/**
 * GET /api/admin/skills/scaffold/meta
 * scaffold 表单元数据：kind/stage 枚举 + manifest kind=agent 条目（parentAgent 下拉数据源）。
 */
router.get('/scaffold/meta', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const meta = getScaffoldMeta();
    res.json({ success: true, data: meta });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : 'scaffold meta 加载失败', { status: 500, expose: true }));
  }
});

/**
 * POST /api/admin/skills/scaffold
 * 新建 Skill 一条龙：
 * 确定性生成 core.yaml 骨架 + skills.yaml 条目 + 编排 contracts 追加（mainline）+ handler 占位，
 * 每个生成物写盘前后过对应校验器；注册/接线片段仅返回文本不落盘。
 *
 * 幂等（以 skills.yaml 为唯一状态事实）：
 *   条目与生成物齐备 → 409 already-exists；条目在但缺生成物 → 200 completed（补齐缺失）。
 * 响应：{ success, data: { skillId, kind, status, generated, completion, snippets, note } }
 */
router.post('/scaffold', validateBody(scaffoldSkillBodySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (process.env.SKILLS_FILE_DISABLED === '1') {
      throw new ServiceUnavailableError('SKILLS_FILE_DISABLED=1 过渡开关打开，户口簿未加载，拒绝写盘（无人校验）');
    }
    const outcome = await scaffoldSkill(req.body || {});
    if (outcome.status === 'already-exists') {
      throw new ConflictError(
        `skillId "${outcome.skillId}" 已存在（skills.yaml 有条目且生成物齐备）；如需补齐缺失生成物请直接重放本请求`,
        { skillId: outcome.skillId, completion: outcome.completion }
      );
    }
    // P2 审计补强：scaffold 写 node_config_changes（changeType='skill-scaffold'，targetId=skillId，
    // before=null，after=生成物清单摘要）——审计失败不阻断写盘结果
    try {
      const actorId = (req as Request & { user?: { userId?: string } }).user?.userId || 'admin';
      const body = (req.body || {}) as { stage?: string; parentAgent?: string };
      await writeNodeConfigChangeToSystemDb({
        changeType: 'skill-scaffold',
        targetTable: 'skills',
        targetId: outcome.skillId,
        before: null,
        after: {
          status: outcome.status,
          kind: outcome.kind,
          stage: body.stage ?? null,
          parentAgent: body.parentAgent ?? null,
          generated: outcome.generated,
          snippetCount: outcome.snippets?.length ?? 0,
        },
        actorId,
        reason: `skill scaffold 生成（status=${outcome.status}）`,
      });
    } catch (auditError) {
      console.error(`[skills:scaffold] 审计写入失败（不阻断响应）:`, auditError);
    }
    res.json({ success: true, data: outcome });
  } catch (error) {
    if (error instanceof ScaffoldInputError) {
      next(new BadRequestError(error.message));
      return;
    }
    if (error instanceof ScaffoldConflictError) {
      next(new ConflictError(error.message));
      return;
    }
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : 'scaffold 执行失败', { status: 500, expose: true }));
  }
});

/**
 * 按分类统计
 */


/**
 * 获取 Skill-Agent 关联关系
 * 
 * 扫描所有 agent 和 orchestrator 源文件，找出每个 skill 被哪些 agent/orchestrator 引用。
 * 使用静态分析：baseDir 下的 .ts 文件是否 import 或引用该 skill。
 * 
 * 注意：此函数路由必须在 /:name 通配路由之前注册，避免 Express 把 "agent-relations" 当作 skill name 匹配。
 */

/**
 * 批量获取 Skill Prompt 摘要
 *
 * 供 Skill 目录页使用：一次请求返回每个 Skill 的 Prompt 状态摘要，
 * 避免前端对每个 Skill 分别请求版本列表和 effective-prompt（N+1 请求风暴）。
 * 单点语义与 GET /api/admin/agent-prompts?agentId=skill:x + GET /:name/effective-prompt 对齐：
 * 有任意版本时取 ACTIVE（无 ACTIVE 取最新版本），否则依次判定 code-fallback / generated-default / missing。
 *
 * 注意：此路由必须在 /:name 通配路由之前注册，避免 Express 把 "prompt-summaries" 当作 skill name 匹配。
 */

/**
 * 获取 Skill 详情
 */

/**
 * 获取 Skill 数据库统计
 */

/**
 * 测试执行 Skill
 */
/**
 * GET /:name/sample-input — 试跑页「填入示例输入」的取数（2026-11-08）
 *
 * 取该 Skill 最近一次**成功真实调用**吃过的载荷（跳过遥测瘦身的 __slim 摘要），
 * 让运营不必手写 JSON。找不到时返回 { json: null }，前端用输入契约骨架兜底。
 */
router.get('/:name/sample-input', async (req: Request, res: Response) => {
  try {
    const sample = await getSkillSampleInput(String(req.params.name || ''));
    res.json({ success: true, data: sample });
  } catch {
    // 便利功能：任何失败都按「无示例」返回，不新增错误面
    res.json({ success: true, data: null });
  }
});

router.post('/:name/test', validateBody(skillTestBodySchema), async (req: Request, res: Response, next) => {
  try {
    const { name } = req.params;
    const input = req.body;
    
    const gateway = getGateway();
    const skill = gateway.getSkill(name);
    
    if (!skill) {
      throw new NotFoundError('Skill not found');
    }
    
    const startTime = Date.now();
    const result = await gateway.executeSkill(name, input);
    const duration = Date.now() - startTime;
    
    res.json({
      success: true,
      data: {
        output: result.output,
        success: result.success,
        duration,
        cached: result.cached
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    // 停用插件是策略拒绝，不是服务故障：409 + 可读文案，避免试跑页显示成「服务异常」。
    if ((error as { code?: string } | null)?.code === 'PLUGIN_DISABLED') {
      next(new AppError(message, { status: 409, code: 'PLUGIN_DISABLED' }));
      return;
    }
    // 试跑输入与 Skill 输入契约不匹配（缺 skill:/sandbox: 注入字段）时，
    // handler 常抛 TypeError（读取 undefined 属性）。给出结构化提示而非裸异常（QA ISSUE-005）。
    const looksLikeInputShapeError =
      error instanceof TypeError
      || /cannot read propert|is not a function|of undefined|of null/i.test(message);
    if (looksLikeInputShapeError) {
      const stack = process.env.NODE_ENV === 'development' && error instanceof Error ? error.stack : undefined;
      next(new AppError(
        `输入可能缺少该 Skill 运行所需字段（如 skill:/sandbox: 注入字段）。请对照「协议」页的输入声明补全后重试。原始错误：${message}`,
        {
          status: 422,
          code: 'SKILL_TRIAL_INPUT_SHAPE',
          ...(stack !== undefined ? { details: { stack } } : {})
        }
      ));
      return;
    }
    const stack = process.env.NODE_ENV === 'development' && error instanceof Error ? error.stack : undefined;
    next(new AppError(message, {
      status: 500,
      expose: true,
      ...(stack !== undefined ? { details: { stack } } : {})
    }));
  }
});

/**
 * POST /:name/trial — 在线试跑的「临时参数覆盖」通道（2026-12-03）
 *
 * 与 /test 的区别只在请求信封：`{ input, overrides }`。overrides 通过请求级
 * `promptRuntimeOverride` 注入本次执行（AsyncLocalStorage），只影响这一跑，
 * 不读写 skill_model_configs，也不改任何线上配置。
 * 支持 model / temperature / maxTokens；未给的字段继续继承线上生效值。
 */
router.post('/:name/trial', validateBody(skillTrialBodySchema), async (req: Request, res: Response, next) => {
  try {
    const { name } = req.params;
    const body = (req.body || {}) as { input?: unknown; overrides?: Record<string, unknown> };
    const input = body.input ?? {};
    const raw = body.overrides || {};

    const override: {
      modelOverride?: string;
      temperatureOverride?: number;
      maxTokensOverride?: number;
    } = {};
    if (typeof raw.model === 'string' && raw.model.trim()) override.modelOverride = raw.model.trim().slice(0, 200);
    if (typeof raw.temperature === 'number' && Number.isFinite(raw.temperature) && raw.temperature >= 0 && raw.temperature <= 2) {
      override.temperatureOverride = raw.temperature;
    }
    if (typeof raw.maxTokens === 'number' && Number.isFinite(raw.maxTokens) && raw.maxTokens >= 256 && raw.maxTokens <= 131072) {
      override.maxTokensOverride = Math.trunc(raw.maxTokens);
    }

    const gateway = getGateway();
    const skill = gateway.getSkill(name);
    if (!skill) {
      throw new NotFoundError('Skill not found');
    }

    const startTime = Date.now();
    const run = () => gateway.executeSkill(name, input);
    const result = Object.keys(override).length
      ? await runWithContext(
          {
            ...getRequestContext(),
            promptRuntimeOverride: {
              ...(getRequestContext().promptRuntimeOverride || {}),
              ...override
            }
          },
          run
        )
      : await run();
    const duration = Date.now() - startTime;

    res.json({
      success: true,
      data: {
        output: result.output,
        success: result.success,
        duration,
        cached: result.cached,
        appliedOverrides: override
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    if ((error as { code?: string } | null)?.code === 'PLUGIN_DISABLED') {
      next(new AppError(message, { status: 409, code: 'PLUGIN_DISABLED' }));
      return;
    }
    const looksLikeInputShapeError =
      error instanceof TypeError
      || /cannot read propert|is not a function|of undefined|of null/i.test(message);
    if (looksLikeInputShapeError) {
      next(new AppError(
        `输入可能缺少该 Skill 运行所需字段（如 skill:/sandbox: 注入字段）。请对照「协议」页的输入声明补全后重试。原始错误：${message}`,
        { status: 422, code: 'SKILL_TRIAL_INPUT_SHAPE' }
      ));
      return;
    }
    next(new AppError(message, { status: 500, expose: true }));
  }
});

registerSkillDiagnosticRoutes(router);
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
    const activePrompt = promptVersions.find(p => p.status === 'ACTIVE' || p.status === 'published') || null;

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
          maxTokens: effective.llmRequest.maxTokens,
          timeoutMs: effective.route.timeoutMs,
          source: effective.route.source,
          inheritedFromAgent: !!parentAgent && !effective.route.hasSkillOverride,
          hasSkillOverride: effective.route.hasSkillOverride,
          manifestDefault: manifest.defaultModelConfig || null,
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
 * 另附注册表幽灵残留（户口簿无登记）清单。前端 Skills.vue 对账面板唯一数据源。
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

export default router;

