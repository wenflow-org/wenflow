/**
 * 兼容入口（ts-node）：保持 `npm run secrets:audit` / `npm run secrets:migrate` 行为不变。
 *
 * 真正的迁移逻辑在可编译进 runtime 镜像的 `src/services/security/secret-migration.service.ts`，
 * Docker 内请直接执行 `node dist/operations/secrets-migration.cli.js [--mode=db|mcp] [--apply]`。
 *
 * 用法：
 *   npm run secrets:audit                # = --mode=db（只统计）
 *   npm run secrets:migrate              # = --mode=db --apply
 *   npx ts-node --transpile-only src/scripts/migrate-database-secrets.ts --mode=mcp [--file=...] [--apply]
 */
import { runSecretsMigrationCliMain } from '../operations/secrets-migration.cli';

export {
  migrateDatabaseSecrets,
  migrateMcpSecrets,
  resolveMcpConfigPath
} from '../services/security/secret-migration.service';
export type {
  McpSecretMigrationStats,
  MigrationStats
} from '../services/security/secret-migration.service';

if (require.main === module) {
  void runSecretsMigrationCliMain();
}
