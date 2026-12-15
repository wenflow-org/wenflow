/**
 * 编排声明外孤儿行清理 CLI（字段路由 seed 的对账入口）。
 *
 * 默认 dry-run，只打印候选；`--apply` 才删除，并由 pruneStageFieldRoutings 逐行写
 * `node_config_changes` 审计（changeType='orchestration-prune'）。
 * 只删 managedByCode=true 的行；admin 覆盖行（managedByCode=false）永远保留。
 *
 * 用法：
 *   npx ts-node --transpile-only src/scripts/prune-field-routings.ts
 *   npx ts-node --transpile-only src/scripts/prune-field-routings.ts --apply
 *   npx ts-node --transpile-only src/scripts/prune-field-routings.ts --stage=goal [--apply]
 */
import 'dotenv/config';
import systemPrisma from '../config/system-database';
import { pruneStageFieldRoutings } from '../services/field-routing/field-routing-bootstrap.service';
import { loadOrchestrationFiles } from '../services/field-routing/orchestration-file';

async function main() {
  const apply = process.argv.includes('--apply');
  const stageArg = process.argv.find((arg) => arg.startsWith('--stage='))?.slice('--stage='.length);
  const stages = loadOrchestrationFiles().filter((stage) => !stageArg || stage.stage === stageArg);
  if (stageArg && stages.length === 0) {
    console.error(JSON.stringify({ success: false, error: `未知 stage：${stageArg}` }));
    process.exitCode = 1;
    return;
  }

  const reports = [];
  for (const stage of stages) {
    reports.push(await pruneStageFieldRoutings(systemPrisma, stage, {
      dryRun: !apply,
      actorId: 'cli:prune-field-routings',
    }));
  }

  const candidateCount = reports.reduce((sum, report) => sum + report.candidates.length, 0);
  const deletedCount = reports.reduce((sum, report) => sum + report.deletedCount, 0);
  console.log(JSON.stringify({
    success: true,
    mode: apply ? 'apply' : 'dry-run',
    stageFilter: stageArg || null,
    candidateCount,
    deletedCount,
    reports: reports.map((report) => ({
      stage: report.stage,
      dryRun: report.dryRun,
      candidates: report.candidates.map((candidate) => ({
        table: candidate.table,
        key: candidate.key.replace('\0', '/'),
      })),
      protectedRows: report.protectedRows,
      auditIds: report.auditIds,
    })),
  }, null, 2));
}

main()
  .catch((error) => {
    console.error(JSON.stringify({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }));
    process.exitCode = 1;
  })
  .finally(async () => {
    await systemPrisma.$disconnect();
  });
