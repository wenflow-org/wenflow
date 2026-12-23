import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getGateway } from '../../gateway';
import { getAgentOfSkill } from '../../services/agents/agent-manifest.service';
import {
  getSkillSampleInput,
  type SkillStatsRange,
} from '../../services/skill-registry/skill-runtime-contract.service';
import { scaffoldSkill, getScaffoldMeta, ScaffoldInputError, ScaffoldConflictError } from '../../services/skill-registry/skill-scaffold.service';
import { loadSkillsBookRaw } from '../../services/skill-registry/skills-file';
import { listActiveAgentPrompts, pickActivePromptPerAgent } from '../../services/agents/agent-prompt.service';
import { writeNodeConfigChangeToSystemDb } from '../../services/platform/node-config-change-audit';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, ConflictError, isAppError, ServiceUnavailableError } from '../../core/app-error';
import { getSkillRuntimeStatsCached } from './skills.helpers';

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

export function registerSkillCatalogRoutes(router: Router): void {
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
}
