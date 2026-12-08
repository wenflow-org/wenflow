/**
 * Skill 数据维护（单入口，默认 dry-run）：僵尸注册行 / 退役 skill 残留数据。
 *
 * 两条路都以**运行期事实**为准，不各自维护名单：
 * - `--mode=orphans`：`skill_registrations` 里「无代码实现」的僵尸行——本次进程真正 import 过、
 *   有 handler 的 Skill（`allSkillDefinitions`）才算存在。这些行只承载历史调用统计，不含用户配置。
 * - `--mode=retired`：`ALL_RETIRED_SKILLS`（`backend/src/skills/retired-skills.ts`，名单单源）的残留：
 *   system 库 agent_field_routings / agent_contracts / agent_prompts / skill_registrations /
 *   skill_model_configs，与 main 库 user_skill_configs，含 agent-snapshots 误入行。启动时
 *   `purgeRetiredSkills` 也会跑，本模式用于立即可见/停机运维。
 *
 * 注意：`orphans` 只删注册统计行；`skill_model_configs` 不可自愈，只由 `retired` 清（两条路不要混用）。
 *
 * 用法（默认 dry-run，只统计不删除）：
 *   npx ts-node --transpile-only src/scripts/skills-maintenance.ts --mode=orphans [--apply]
 *   npx ts-node --transpile-only src/scripts/skills-maintenance.ts --mode=retired [--apply]
 * 注意：`--mode=retired --apply` 须在服务停机时执行（避免运行期窗口故障）。
 */
import 'dotenv/config';
import systemPrisma from '../config/system-database';
import prisma from '../config/database';
import { allSkillDefinitions } from '../skills';
import { ALL_RETIRED_SKILLS } from '../skills/retired-skills';

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

const MODES = ['orphans', 'retired'] as const;
type Mode = (typeof MODES)[number];

// ── orphans ─────────────────────────────────────────────────────────────

async function runOrphans(): Promise<void> {
  const apply = hasFlag('apply');
  const activeNames = new Set(allSkillDefinitions.map((definition) => definition.name));

  const records = await systemPrisma.skill_registrations.findMany({
    select: { name: true, callCount: true, createdAt: true, updatedAt: true },
  });

  const orphans = records
    .filter((record) => !activeNames.has(record.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  const totalCalls = orphans.reduce((sum, row) => sum + (row.callCount || 0), 0);

  console.log(
    `[skills-maintenance:orphans] mode=${apply ? 'apply' : 'dry-run'}` +
    `${apply ? '' : '（只统计未删除；加 --apply 执行删除）'}`
  );
  console.log(`[skills-maintenance:orphans] 代码注册 ${activeNames.size} 个 · DB 行 ${records.length} 条 · 僵尸 ${orphans.length} 条`);

  if (orphans.length === 0) {
    console.log('[skills-maintenance:orphans] 无僵尸行，无需清理。');
    return;
  }

  for (const row of orphans) {
    const last = row.updatedAt ? row.updatedAt.toISOString().slice(0, 10) : '?';
    console.log(`  - ${row.name.padEnd(38)} 历史调用 ${String(row.callCount ?? 0).padStart(6)} 次 · 最后写入 ${last}`);
  }
  console.log(`[skills-maintenance:orphans] 合计历史调用 ${totalCalls} 次（随行删除）`);

  if (!apply) {
    console.log('[skills-maintenance:orphans] dry-run 结束。确认无误后加 --apply 实际删除。');
    return;
  }

  const deleted = await systemPrisma.skill_registrations.deleteMany({
    where: { name: { in: orphans.map((row) => row.name) } },
  });
  if (deleted.count !== orphans.length) {
    console.warn(`[skills-maintenance:orphans] 预估 ${orphans.length} 行，实际删除 ${deleted.count} 行（并发变化）`);
  }
  console.log(`[skills-maintenance:orphans] 已删除 ${deleted.count} 条僵尸注册。`);
}

// ── retired ─────────────────────────────────────────────────────────────

async function runRetired(): Promise<void> {
  const apply = hasFlag('apply');
  const retiredSkillNames = [...ALL_RETIRED_SKILLS];
  const retiredAgentIds = retiredSkillNames.map((name) => `skill:${name}`);

  // 活跃保护：退役名单与注册集必须无交集（僵尸项守卫，同 retired:check 门禁）
  const activeNames = new Set(allSkillDefinitions.map((definition) => definition.name));
  const conflicts = retiredSkillNames.filter((name) => activeNames.has(name));
  if (conflicts.length > 0) {
    console.error(`[skills-maintenance:retired] 拒绝执行：以下 skill 仍处于注册中，疑似僵尸项误入退役名单: ${conflicts.join(', ')}`);
    console.error('[skills-maintenance:retired] 请先从 ALL_RETIRED_SKILLS 移除（或确认已正式注销注册），再重试');
    process.exitCode = 1;
    return;
  }

  const steps: Array<{
    label: string;
    count: () => Promise<number>;
    del: () => Promise<{ count: number }>;
  }> = [
    {
      label: 'agent_field_routings',
      count: () => systemPrisma.agent_field_routings.count({ where: { agentId: { in: retiredAgentIds } } }),
      del: () => systemPrisma.agent_field_routings.deleteMany({ where: { agentId: { in: retiredAgentIds } } }),
    },
    {
      label: 'agent_contracts',
      count: () => systemPrisma.agent_contracts.count({ where: { agentId: { in: retiredAgentIds } } }),
      del: () => systemPrisma.agent_contracts.deleteMany({ where: { agentId: { in: retiredAgentIds } } }),
    },
    {
      label: 'agent_prompts',
      count: () => systemPrisma.agent_prompts.count({ where: { agentId: { in: [...retiredAgentIds, 'agent-snapshots'] } } }),
      del: () => systemPrisma.agent_prompts.deleteMany({ where: { agentId: { in: [...retiredAgentIds, 'agent-snapshots'] } } }),
    },
    {
      label: 'skill_registrations',
      count: () => systemPrisma.skill_registrations.count({ where: { name: { in: retiredSkillNames } } }),
      del: () => systemPrisma.skill_registrations.deleteMany({ where: { name: { in: retiredSkillNames } } }),
    },
    {
      label: 'skill_model_configs',
      count: () => systemPrisma.skill_model_configs.count({ where: { skillId: { in: retiredSkillNames } } }),
      del: () => systemPrisma.skill_model_configs.deleteMany({ where: { skillId: { in: retiredSkillNames } } }),
    },
    {
      label: 'user_skill_configs',
      count: () => prisma.user_skill_configs.count({ where: { skillName: { in: retiredSkillNames } } }),
      del: () => prisma.user_skill_configs.deleteMany({ where: { skillName: { in: retiredSkillNames } } }),
    },
  ];

  const report: Record<string, number> = {};
  for (const step of steps) {
    const found = await step.count();
    report[`${step.label}Deleted`] = found;
    if (apply && found > 0) {
      const deleted = await step.del();
      if (deleted.count !== found) {
        console.warn(`[skills-maintenance:retired] ${step.label}：预估 ${found} 行，实际删除 ${deleted.count} 行（并发变化）`);
      }
      report[`${step.label}Deleted`] = deleted.count;
    }
  }

  console.log(`[skills-maintenance:retired] mode=${apply ? 'apply' : 'dry-run'}${apply ? '' : '（只统计未删除；加 --apply 执行删除）'} retired=${retiredSkillNames.length} 项`);
  console.log(JSON.stringify(report, null, 2));
}

// ── dispatch ────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const mode = arg('mode') as Mode | null;
  if (!mode || !MODES.includes(mode)) {
    console.error(`用法：npx ts-node --transpile-only src/scripts/skills-maintenance.ts --mode=${MODES.join('|')} [--apply]`);
    console.error('  orphans 清理无代码实现的僵尸注册行（默认 dry-run）');
    console.error('  retired 清理退役 skill 的残留数据（默认 dry-run；--apply 需停机）');
    process.exitCode = 1;
    return;
  }
  if (mode === 'orphans') {
    await runOrphans();
    await systemPrisma.$disconnect();
    return;
  }
  await runRetired();
  await Promise.all([systemPrisma.$disconnect(), prisma.$disconnect()]);
}

main().catch(async (error) => {
  console.error(error);
  process.exitCode = 1;
  await Promise.allSettled([systemPrisma.$disconnect(), prisma.$disconnect()]);
});