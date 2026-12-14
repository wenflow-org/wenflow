/**
 * 独立遥测库迁移（TELEMETRY_DATABASE_URL）部署与校验。
 *
 * 背景：遥测三张表（agent_call_logs / prompt_call_logs / llm_execution_attempts）此前
 * 由 `migrate-telemetry-db.ts` 从主库 sqlite_master 复制 DDL 建立，既依赖「主库有数据」，
 * 也没有版本化。现在 `prisma/telemetry/schema.prisma` 是这三张表的事实源：
 *   - 部署：npm run telemetry:migrate:deploy（未配置 URL 时跳过）
 *   - 校验：npm run telemetry:validate（占位 URL，只校验 schema 可编译）
 *
 * 主库这三张表的结构变更，必须同步 prisma/telemetry/schema.prisma 并新增一条 telemetry 迁移。
 */
import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const workspace = resolve(__dirname, '..', '..');
const prismaCli = join(workspace, 'node_modules', 'prisma', 'build', 'index.js');
const schemaPath = 'prisma/telemetry/schema.prisma';
const PLACEHOLDER_URL = 'file:./.telemetry-validate-only.db';

function runPrisma(args: string[], url: string): void {
  execFileSync(process.execPath, [prismaCli, ...args], {
    cwd: workspace,
    env: { ...process.env, TELEMETRY_DATABASE_URL: url },
    stdio: 'inherit',
  });
}

function main(): void {
  const validateOnly = process.argv.includes('--validate');
  const configured = (process.env.TELEMETRY_DATABASE_URL || '').trim();

  if (validateOnly) {
    // 只校验 schema 可编译：不要求真实 URL，也不落库
    runPrisma(['validate', '--schema', schemaPath], configured || PLACEHOLDER_URL);
    return;
  }

  if (!configured) {
    console.log('[telemetry-migrate] 未配置 TELEMETRY_DATABASE_URL，运行时回退主库，跳过遥测库迁移。');
    return;
  }
  if (!existsSync(prismaCli)) {
    throw new Error(`找不到 prisma CLI：${prismaCli}（先在仓库根执行 npm ci）`);
  }
  runPrisma(['migrate', 'deploy', '--schema', schemaPath], configured);
  console.log('[telemetry-migrate] 遥测库迁移已应用。');
}

main();
