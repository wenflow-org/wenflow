/**
 * 一次性清理脚本：`skill_registrations` 里「无代码实现」的僵尸行。
 *
 * 病根（2026-12-07 排查）：管理端 Skill 目录显示 ~60 个，而代码只注册 35 个。
 * `SkillRegistry.loadFromDatabase()` 把 DB 里每一行都塞进注册表，于是两类历史行
 * 被当成"存在的 Skill"重新显示：
 *  1. **旧 ID 改名残留**——同一个技能在页面出现两份（stage-designer / path-task-design、
 *     kc-mapper / path-kc-mapping、virtual-learner-* / simulation-* 等）；
 *  2. **已退役但没进 PURGED_SKILLS** 的（skill-author / skill-compiler /
 *     learner-progress-report / teaching-opening-generator 等）。
 *
 * 判据不是维护一份新名单（那会与 retired-skills.ts 双名单漂移），而是**运行期事实**：
 * 本次进程真正 import 过、有 handler 的 Skill 才算存在。`allSkillDefinitions` 是代码注册面，
 * DB 行里不在其中的即为僵尸。
 *
 * 注意：这些行只承载历史调用统计（callCount / successRate），不含用户配置，
 * 删除不影响任何运行期行为；`skill_model_configs` 的自愈风险不在本脚本范围
 * （那条路走 cleanup-retired-field-data.ts，会连带清配置，故不要混用）。
 *
 * 用法（默认 dry-run，只统计不删除）：
 *   npx ts-node --transpile-only src/scripts/cleanup-orphan-skill-registrations.ts
 *   npx ts-node --transpile-only src/scripts/cleanup-orphan-skill-registrations.ts --apply
 */
import 'dotenv/config';
import systemPrisma from '../config/system-database';
import { allSkillDefinitions } from '../skills';

async function main() {
  const apply = process.argv.includes('--apply');
  const activeNames = new Set(allSkillDefinitions.map((definition) => definition.name));

  const records = await systemPrisma.skill_registrations.findMany({
    select: { name: true, callCount: true, createdAt: true, updatedAt: true },
  });

  const orphans = records
    .filter((record) => !activeNames.has(record.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  const totalCalls = orphans.reduce((sum, row) => sum + (row.callCount || 0), 0);

  console.log(
    `[cleanup-orphan] mode=${apply ? 'apply' : 'dry-run'}` +
    `${apply ? '' : '（只统计未删除；加 --apply 执行删除）'}`
  );
  console.log(`[cleanup-orphan] 代码注册 ${activeNames.size} 个 · DB 行 ${records.length} 条 · 僵尸 ${orphans.length} 条`);

  if (orphans.length === 0) {
    console.log('[cleanup-orphan] 无僵尸行，无需清理。');
    return;
  }

  for (const row of orphans) {
    const last = row.updatedAt ? row.updatedAt.toISOString().slice(0, 10) : '?';
    console.log(`  - ${row.name.padEnd(38)} 历史调用 ${String(row.callCount ?? 0).padStart(6)} 次 · 最后写入 ${last}`);
  }
  console.log(`[cleanup-orphan] 合计历史调用 ${totalCalls} 次（随行删除）`);

  if (!apply) {
    console.log('[cleanup-orphan] dry-run 结束。确认无误后加 --apply 实际删除。');
    return;
  }

  const deleted = await systemPrisma.skill_registrations.deleteMany({
    where: { name: { in: orphans.map((row) => row.name) } },
  });
  if (deleted.count !== orphans.length) {
    console.warn(`[cleanup-orphan] 预估 ${orphans.length} 行，实际删除 ${deleted.count} 行（并发变化）`);
  }
  console.log(`[cleanup-orphan] 已删除 ${deleted.count} 条僵尸注册。`);
}

main()
  .catch((error) => { console.error(error); process.exit(1); })
  .finally(async () => { await systemPrisma.$disconnect(); });
