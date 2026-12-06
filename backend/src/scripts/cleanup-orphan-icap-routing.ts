/**
 * 孤儿字段路由一次性清理（2026-12-05 僵尸字段退役：subtasks.icapLevel）。
 *
 * 背景：`icapLevel`（ICAP 参与度标签）自基线起只有写入方没有运行时读者，本次随提示词、
 * 编排声明（prompts/orchestration/path.yaml 的 field 与 routing 两行）与库表列一并退役。
 * 字段路由表的 seed 是「只建不删」的 upsert（与启动期 bootstrapFieldRoutings 同语义），
 * 声明删掉后 DB 里会留下两条孤儿行，`prompts:drift-check` 的 orphans 门禁会一直红：
 *   - field_definitions      stage=path, fieldId=subtasks.icapLevel
 *   - agent_field_routings   agentId=skill:path-task-design, fieldId=subtasks.icapLevel
 * 两行都是 managedByCode=true 的 seed 行，不含 admin 编辑，直接删除、不补声明。
 *
 * 幂等：已是 0 行时直接结束，可重复执行、可在其它环境复跑。
 * 备份：执行前请先复制 prisma/system.db（本次为 system.db.backup-20261205-icap-retire.bak）。
 *
 * 用法：npx ts-node --transpile-only src/scripts/cleanup-orphan-icap-routing.ts
 */

import systemPrisma from '../config/system-database';

const FIELD_ID = 'subtasks.icapLevel';
const STAGE = 'path';
const AGENT_ID = 'skill:path-task-design';

async function main() {
  console.log('=== 清理孤儿字段路由：subtasks.icapLevel（2026-12-05 退役）===\n');

  const fieldsBefore = await systemPrisma.field_definitions.findMany({
    where: { fieldId: FIELD_ID },
    select: { id: true, stage: true, fieldId: true, managedByCode: true },
  });
  const routingsBefore = await systemPrisma.agent_field_routings.findMany({
    where: { fieldId: FIELD_ID },
    select: { id: true, agentId: true, fieldId: true, managedByCode: true },
  });

  console.log(`待删 field_definitions: ${fieldsBefore.length} 条`);
  console.log(`待删 agent_field_routings: ${routingsBefore.length} 条`);
  if (fieldsBefore.length === 0 && routingsBefore.length === 0) {
    console.log('已是清理后状态，无需操作。');
    return;
  }

  // 只删本次退役的那两行：stage / agentId 必须与声明一致，且不得带 admin 编辑（防误删同名人工行）。
  const foreignField = fieldsBefore.find((row) => row.stage !== STAGE || row.managedByCode !== true);
  const foreignRouting = routingsBefore.find((row) => row.agentId !== AGENT_ID || row.managedByCode !== true);
  if (foreignField || foreignRouting || fieldsBefore.length > 1 || routingsBefore.length > 1) {
    throw new Error(
      `孤儿行与预期不符（fields=${JSON.stringify(fieldsBefore)} / routings=${JSON.stringify(routingsBefore)}），中止`,
    );
  }

  const routingDelete = await systemPrisma.agent_field_routings.deleteMany({ where: { fieldId: FIELD_ID } });
  console.log(`  agent_field_routings: 已删除 ${routingDelete.count} 行`);

  const fieldDelete = await systemPrisma.field_definitions.deleteMany({ where: { fieldId: FIELD_ID } });
  console.log(`  field_definitions: 已删除 ${fieldDelete.count} 行`);

  const [fieldsLeft, routingsLeft] = await Promise.all([
    systemPrisma.field_definitions.count(),
    systemPrisma.agent_field_routings.count(),
  ]);
  console.log(`\n清理后：field_definitions=${fieldsLeft} 条, agent_field_routings=${routingsLeft} 条`);
  console.log('=== 清理完成 ===');
}

main()
  .catch((e) => {
    console.error('清理失败:', e);
    process.exit(1);
  })
  .finally(async () => await systemPrisma.$disconnect());
