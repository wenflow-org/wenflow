/**
 * Skill 模型配置 Seed（代码 truth → DB，只补行为差异）
 *
 * 代码内只固化「思考 = disabled」这类行为差异，**不再写模型**。
 * 2026-10-24 用户拍板：默认不物化成覆盖——模型留空 = 继承平台默认，平台默认换了全体跟随；
 * 此前写死的 model 让 18 个技能看起来像被手工配置过（实际是 seed/脚本钉住的），
 * 覆盖矩阵也无法区分「继承」与「有人选的」。
 * 策略：seed-if-empty —— 每个 skillId 若 DB 无对应行才插入，已有行不动（admin 可手动调整）。
 * 运行时机：purgeRetiredSkills() 之后、initializeGateway() 之前（2026-09-05 纳入启动流）。
 *
 * 维护规则：新增/删除 mainline skill 或调整 thinking 档时修改本表，不需要改逻辑。
 * skillId 必须与 prompts/skills.yaml 对齐。
 *
 * 2026-11-02（#177）新增：平台默认模型目录归一化。平台 defaultModel 若指向 llm-providers.json
 * 注册目录外的模型（如历史遗留的评测专用 id），运行时无可用渠道、请求直接 transport 失败，
 * 且未配模型的 skill 会静默继承它（六个 skill 曾长期只产出规则兜底）。启动期按 File-as-Truth
 * 归一化回目录声明默认并告警——消除故障本身，而不只是留痕。只在值确实解析不到目录时改写。
 */

import { logger } from '../../utils/logger';
import { getModelDefaults, getProviderCatalog, isModelAlias, resolvesToRegisteredModel } from '../../config/models.config';


interface PlatformApiConfigSeedRow {
  defaultModel: string | null;
  defaultThinkingMode?: string | null;
}

export interface SkillModelSeedPrisma {
  skill_model_configs: {
    findUnique(args: {
      where: { skillId: string };
      select: { skillId: true };
    }): Promise<{ skillId: string } | null>;
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
  };
  platform_api_configs: {
    findUnique(args: {
      where: { id: string };
      select: {
        defaultModel?: true;
        defaultThinkingMode?: true;
      };
    }): Promise<PlatformApiConfigSeedRow | null>;
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
  };
}

interface SkillModelSeedEntry {
  skillId: string;
  /** 空串 = 继承平台默认模型；2026-12-31 起不再写入遗留别名（chat / reasoning / light） */
  model: string;
  thinkingMode: 'disabled' | 'default'; // disabled: 思考档关；default: 跟随上游
}

/**
 * 「行为差异」定稿（2026-09-05 双模型×流式实测结论）
 *
 * thinkingMode 全 disabled：实测思考档是纯负担（TTFT 30-120s / 524 限流 / 输出更短）。
 * 模型一律留空（继承平台单一默认模型）：要换模型应在「Skill 运行时」里显式选择具体模型 ID。
 *
 * - aux/handler-only skill 不在此表（未在此配置即沿用平台默认）
 */
export const SKILL_MODEL_SEED: SkillModelSeedEntry[] = [
  { skillId: 'path-planning',                    model: '', thinkingMode: 'disabled' },
  { skillId: 'path-kc-mapping',                        model: '', thinkingMode: 'disabled' },
  { skillId: 'path-reviewer',                    model: '', thinkingMode: 'disabled' },
  { skillId: 'path-task-design',                   model: '', thinkingMode: 'disabled' },
  { skillId: 'path-material-brief',              model: '', thinkingMode: 'disabled' },
  { skillId: 'path-material-collect',            model: '', thinkingMode: 'disabled' },
  { skillId: 'profile-lesson-enrich',            model: '', thinkingMode: 'disabled' },
  { skillId: 'simulation-persona-designer', model: '', thinkingMode: 'disabled' },
  { skillId: 'teaching-turn',                    model: '', thinkingMode: 'disabled' },
  { skillId: 'teaching-board-design',            model: '', thinkingMode: 'disabled' },
  { skillId: 'goal-conversation',                model: '', thinkingMode: 'disabled' },
  { skillId: 'teaching-opening',       model: '', thinkingMode: 'disabled' },
  { skillId: 'teaching-peer-reinforcement',               model: '', thinkingMode: 'disabled' },
  { skillId: 'profile-adaptive-copy',           model: '', thinkingMode: 'disabled' },
  { skillId: 'teaching-wrapup',                   model: '', thinkingMode: 'disabled' },
  { skillId: 'profile-learning-predict',               model: '', thinkingMode: 'disabled' },
  { skillId: 'simulation-goal-dialogue',    model: '', thinkingMode: 'disabled' },
  { skillId: 'simulation-learn-turn',       model: '', thinkingMode: 'disabled' },
  { skillId: 'simulation-memory-curate',             model: '', thinkingMode: 'disabled' },
  { skillId: 'simulation-scenario-designer',          model: '', thinkingMode: 'disabled' },

  // semantic-freeze-judge（守门 skill，必须关闭思考，实测中强制 disabled）
  { skillId: 'semantic-freeze-judge',            model: '', thinkingMode: 'disabled' },
];

/**
 * 平台级默认思考配置（平台 defaultThinkingMode 为 'default' 时，未显式配置的 skill 会走上游预思考——
 * 已在 2026-09-05 实测证明为纯负担。改为 'disabled' 作为平台代码 truth。）
 */
export const PLATFORM_DEFAULT_THINKING: { thinkingMode: string; reasoningEffort: string } = {
  thinkingMode: 'disabled',
  reasoningEffort: 'default',
};

/**
 * 启动时 seed-if-empty：DB 无该 skillId 行才插入，已有行跳过（admin 可手动调整）。
 * 平台 level 也只在值仍为 'default' 时才升级为 'disabled'（不覆盖 admin 已改的值）。
 */
export async function seedSkillModelConfigsIfEmpty(
  systemPrisma: SkillModelSeedPrisma,
): Promise<{ seeded: number; platformUpdated: boolean }> {
  let seeded = 0;

  for (const entry of SKILL_MODEL_SEED) {
    const existing = await systemPrisma.skill_model_configs.findUnique({
      where: { skillId: entry.skillId },
      select: { skillId: true },
    }).catch(() => null);

    if (existing) continue; // 已有行 → 跳过（admin 手动配置优先）

    try {
      const id = `seed_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await systemPrisma.skill_model_configs.create({
        data: {
          id,
          skillId: entry.skillId,
          enabled: true,
          tier: 'chat',
          model: entry.model || null,
          thinkingMode: entry.thinkingMode,
          reasoningEffort: 'default',
          // 2026-12-08：temperature / maxTokens 两列已从 schema 删除，这里再写会让整条
          // seed 在 Prisma 校验阶段失败（被下方 catch 吞成 warn），新库因此一直播不进模型配置。
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      seeded++;
    } catch (err) {
      logger.warn('[seed-skill-model] insert failed', {
        skillId: entry.skillId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 平台级 defaultThinkingMode：从 'default' 升级为 'disabled'（不覆盖 admin 已改的值）
  let platformUpdated = false;
  try {
    const platform = await systemPrisma.platform_api_configs.findUnique({
      where: { id: 'platform' },
      select: { defaultThinkingMode: true },
    });
    if (platform && platform.defaultThinkingMode === 'default') {
      await systemPrisma.platform_api_configs.update({
        where: { id: 'platform' },
        data: {
          defaultThinkingMode: PLATFORM_DEFAULT_THINKING.thinkingMode,
          defaultReasoningEffort: PLATFORM_DEFAULT_THINKING.reasoningEffort,
          updatedAt: new Date(),
        },
      });
      platformUpdated = true;
      seeded += 1; // 归入"seeded"统计
    }
  } catch (err) {
    logger.warn('[seed-skill-model] platform update failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // #177：平台默认模型目录归一化（消除 transport 失败通路，见文件头注释）
  await normalizePlatformModelDefaults(systemPrisma);

  if (seeded > 0) {
    logger.info('✅ Skill 模型配置 seed 完成（代码 truth → DB，已有行跳过）', {
      skillSeeded: seeded - (platformUpdated ? 1 : 0),
      platformThinkingDisabled: platformUpdated,
    });
  }

  return { seeded, platformUpdated };
}

/**
 * 平台默认模型只读启动检查（BYOK 优先）：
 * 不再自动改写 DB 中的 defaultModel / defaultReasoningModel；
 * 若指向公开 llm-providers.json 目录之外，仅记录 info 日志，运行期按用户/部署配置原样生效。
 * 2026-12-30（D-06）：defaultEvaluationModel 已退出生效面，不再读取或回写。
 */
export async function normalizePlatformModelDefaults(systemPrisma: SkillModelSeedPrisma): Promise<number> {
  try {
    const platform = await systemPrisma.platform_api_configs.findUnique({
      where: { id: 'platform' },
      select: {
        defaultModel: true,
      },
    });
    if (!platform) return 0;

    const envModel = String(process.env.AI_MODEL || '').trim();
    if (envModel && isModelAlias(envModel)) {
      logger.warn('[seed-skill-model] AI_MODEL 仍使用已废弃的逻辑别名，建议改为上游实际支持的具体模型 ID', {
        envKey: 'AI_MODEL',
        value: envModel,
      });
    } else if (envModel && !resolvesToRegisteredModel(envModel)) {
      logger.info('[seed-skill-model] env 默认模型不在公开目录内，按自定义 BYOK 配置原样生效', {
        envKey: 'AI_MODEL',
        value: envModel,
      });
    }

    const dbDefault = String(platform.defaultModel || '').trim();
    if (dbDefault && isModelAlias(dbDefault)) {
      logger.warn('[seed-skill-model] 平台 defaultModel 仍使用已废弃的逻辑别名，建议改为上游实际支持的具体模型 ID', {
        field: 'defaultModel',
        value: dbDefault,
      });
    } else if (dbDefault && !resolvesToRegisteredModel(dbDefault)) {
      logger.info('[seed-skill-model] 平台默认模型不在公开目录内，按 BYOK 配置原样保留（不覆写 DB）', {
        kept: { defaultModel: dbDefault },
      });
    }
    return 0;
  } catch (err) {
    logger.warn('[seed-skill-model] 平台默认模型只读检查失败（不阻断启动）', {
      error: err instanceof Error ? err.message : String(err),
    });
    return 0;
  }
}
