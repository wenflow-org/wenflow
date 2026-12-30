import 'dotenv/config';

const USAGE = [
  '用法: node dist/operations/secrets-migration.cli.js [--mode=db|mcp] [--file=<path>] [--apply] [--help]',
  '  --mode=db   （默认）system/main 库中明文或旧 Key 密文的 apiKey / systemPrompt / MCP 配置树',
  '  --mode=mcp  config/mcp.json（或 MCP_CONFIG_PATH / --file 指定文件）的 providers/servers apiKey',
  '  默认 audit 只统计；--apply 才写库/写文件。执行前需配置 SECRET_ENCRYPTION_KEYS 与 CURRENT_KEY_ID。',
  '  Docker: docker compose run --rm --no-deps --entrypoint node backend dist/operations/secrets-migration.cli.js [--mode=db|mcp] [--file=/app/data/config/mcp.json] [--apply]'
].join('\n');

type SecretMigrationService = typeof import('../services/security/secret-migration.service');

/** 懒加载 service：--help 不加载 Prisma/logger，因此裸镜像里不依赖 /app/data 可写或 LOG_DIR 也能打印用法。 */
async function loadSecretMigrationService(): Promise<SecretMigrationService> {
  return import('../services/security/secret-migration.service');
}

function flagValue(argv: string[], name: string): string | undefined {
  const withEquals = argv.find((item) => item.startsWith(`${name}=`));
  if (withEquals) return withEquals.slice(name.length + 1);
  const index = argv.indexOf(name);
  if (index >= 0 && argv[index + 1] !== undefined && !argv[index + 1].startsWith('--')) {
    return argv[index + 1];
  }
  return undefined;
}

/**
 * 执行一次密钥审计/迁移（可测试入口，不主动 process.exit，也不断开连接）。
 * 与旧 `src/scripts/migrate-database-secrets.ts` 参数/输出/退出码完全兼容。
 */
export async function runSecretsMigrationCli(
  argv: string[] = process.argv.slice(2),
  injectedService?: SecretMigrationService
): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  const apply = argv.includes('--apply');
  const modeArg = flagValue(argv, '--mode');
  const mode = (modeArg ?? 'db').trim();
  if (mode !== 'db' && mode !== 'mcp') {
    console.error(`未知的 --mode=${mode}；可选：db / mcp`);
    return 1;
  }
  const service = injectedService ?? await loadSecretMigrationService();

  if (mode === 'mcp') {
    const fileArg = flagValue(argv, '--file');
    // 显式 --file 仍优先；未提供时由 migrateMcpSecrets 按 MCP_CONFIG_PATH > 默认路径解析
    const stats = service.migrateMcpSecrets(apply, fileArg);
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'audit', file: service.resolveMcpConfigPath(fileArg), ...stats }));
    return stats.failed > 0 ? 1 : 0;
  }

  const stats = await service.migrateDatabaseSecrets(apply);
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'audit', ...stats }));
  return stats.failed > 0 ? 1 : 0;
}

/** 完整入口：执行、捕获致命错误、断开 Prisma 连接并设置退出码。 */
export async function runSecretsMigrationCliMain(argv: string[] = process.argv.slice(2)): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  let exitCode = 0;
  let service: SecretMigrationService | undefined;
  try {
    service = await loadSecretMigrationService();
    exitCode = await runSecretsMigrationCli(argv, service);
  } catch (error) {
    console.error(`[secret-migration] fatal: ${error instanceof Error ? error.message : String(error)}`);
    exitCode = 1;
  } finally {
    if (service) await service.disconnectSecretMigrationDatabases().catch(() => undefined);
  }
  if (exitCode !== 0) process.exitCode = exitCode;
  return exitCode;
}

if (require.main === module) {
  void runSecretsMigrationCliMain();
}
