import * as fs from 'node:fs';
import * as path from 'node:path';
import prisma from '../config/database';
import systemPrisma from '../config/system-database';
import {
  isEncryptedSecret,
  isSecretFieldName,
  needsSecretMigration,
  reencryptSecret,
  reencryptSecretTree,
  validateSecretEncryptionConfig
} from '../utils/secret-crypto';
import { USER_MCP_SECRET_CONTEXTS } from '../services/mcp/user-mcp-config.service';
import { PROVIDER_SECRET_AAD } from '../services/security/provider-secrets.service';

export interface MigrationStats {
  scanned: number;
  pending: number;
  migrated: number;
  failed: number;
}

export interface McpSecretMigrationStats {
  scanned: number;
  pending: number;
  migrated: number;
  failed: number;
}

const OPAQUE_SECRET_CONTAINERS = new Set(['headers', 'env']);

const MCP_CONFIG_PATH = path.join(__dirname, '../../config/mcp.json');
const MCP_SECRET_CONTEXT = 'system.mcp_config.apiKey';
const ENV_TEMPLATE_PATTERN = /^\$\{[\s\S]*\}$/;

/** `--mode=mcp`：迁移 `config/mcp.json` 里的明文 apiKey（JSON 文件，非数据库）。 */
export function migrateMcpSecrets(apply: boolean, configPath = MCP_CONFIG_PATH): McpSecretMigrationStats {
  const stats: McpSecretMigrationStats = { scanned: 0, pending: 0, migrated: 0, failed: 0 };
  validateSecretEncryptionConfig(true);

  const content = fs.readFileSync(configPath, 'utf-8').replace(/^\uFEFF/, '');
  const config = JSON.parse(content) as {
    providers?: Array<{ id: string; apiKey?: string }>;
    /** 旧字段名（历史配置） */
    servers?: Array<{ id: string; apiKey?: string }>;
    tools?: Array<{ id: string; apiKey?: string }>;
  };
  // 兼容旧字段名：历史配置用 servers 表示外挂服务/供应商
  const providers = Array.isArray(config.providers)
    ? config.providers
    : (Array.isArray(config.servers) ? config.servers : []);
  const tools = Array.isArray(config.tools) ? config.tools : [];

  let changed = false;
  for (const [kind, list] of [['provider', providers], ['tool', tools]] as const) {
    for (const entry of list) {
      const apiKey = entry.apiKey;
      if (!apiKey || ENV_TEMPLATE_PATTERN.test(apiKey)) continue;
      stats.scanned++;
      // 明文 → 首次加密；旧 key 密文 → 轮换到 current key（与 DB 标量列同语义）。
      if (!needsSecretMigration(apiKey, MCP_SECRET_CONTEXT)) continue;
      stats.pending++;
      if (apply) {
        try {
          entry.apiKey = reencryptSecret(apiKey, MCP_SECRET_CONTEXT) ?? apiKey;
          changed = true;
          stats.migrated++;
        } catch (error) {
          stats.failed++;
          console.error(`[secret-migration:mcp] ${kind} id=${entry.id} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }

  if (apply && changed) {
    const tmpPath = `${configPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2), 'utf-8');
    fs.renameSync(tmpPath, configPath);
  }

  return stats;
}

async function migrateScalarRows(
  label: string,
  context: string,
  rows: Array<{ id: string; apiKey: string | null }>,
  update: (id: string, apiKey: string) => Promise<unknown>,
  apply: boolean,
  stats: MigrationStats
) {
  for (const row of rows) {
    if (!row.apiKey) continue;
    stats.scanned++;
    try {
      if (!needsSecretMigration(row.apiKey, context)) continue;
      stats.pending++;
      if (apply) {
        await update(row.id, reencryptSecret(row.apiKey, context)!);
        stats.migrated++;
      }
    } catch (error) {
      stats.failed++;
      console.error(`[secret-migration] ${label} id=${row.id} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function hasPendingSecretTree(value: unknown, context: string, forceSecretStrings = false): boolean {
  if (typeof value === 'string') {
    return forceSecretStrings
      && Boolean(value.trim())
      && (!isEncryptedSecret(value) || needsSecretMigration(value, context));
  }
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(item => hasPendingSecretTree(item, context, forceSecretStrings));
  return Object.entries(value as Record<string, unknown>).some(([key, item]) => {
    if (typeof item === 'string' && (forceSecretStrings || isSecretFieldName(key))) {
      return Boolean(item) && (!isEncryptedSecret(item) || needsSecretMigration(item, context));
    }
    return hasPendingSecretTree(
      item,
      context,
      forceSecretStrings || OPAQUE_SECRET_CONTAINERS.has(key.toLowerCase())
    );
  });
}

async function migrateJsonColumn(
  label: string,
  context: string,
  rows: Array<{ id: string; value: string | null }>,
  update: (id: string, value: string) => Promise<unknown>,
  forceRootSecret: boolean,
  apply: boolean,
  stats: MigrationStats
) {
  for (const row of rows) {
    if (!row.value) continue;
    stats.scanned++;
    try {
      const parsed = JSON.parse(row.value);
      const forceRootString = forceRootSecret && typeof parsed === 'string';
      if (!hasPendingSecretTree(parsed, context, forceRootString)) continue;
      stats.pending++;
      if (apply) {
        await update(row.id, JSON.stringify(reencryptSecretTree(parsed, context, forceRootString)));
        stats.migrated++;
      }
    } catch (error) {
      stats.failed++;
      console.error(`[secret-migration] ${label} id=${row.id} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export async function migrateDatabaseSecrets(apply: boolean): Promise<MigrationStats> {
  const stats: MigrationStats = { scanned: 0, pending: 0, migrated: 0, failed: 0 };
  validateSecretEncryptionConfig(true);

  const [platform, skills, providerSecrets, userApis, userAgents, userAgentConfigs, userMcp] = await Promise.all([
    systemPrisma.platform_api_configs.findMany({ select: { id: true, apiKey: true } }),
    systemPrisma.skill_model_configs.findMany({ select: { id: true, apiKey: true } }),
    // agent_lab_configs.apiKey 已在 20261214130000_drop_agent_lab_api_key 删除；
    // 模型密钥统一走 provider_secrets（下表），这里不能再 select 已删列。
    systemPrisma.provider_secrets.findMany({ select: { id: true, apiKey: true } }),
    prisma.user_api_configs.findMany({ select: { id: true, apiKey: true } }),
    prisma.user_agent_model_configs.findMany({ select: { id: true, apiKey: true } }),
    prisma.user_agent_configs.findMany({ select: { id: true, systemPrompt: true } }),
    prisma.user_mcp_configs.findMany({ select: { id: true, providers: true, tools: true, healthCheck: true } })
  ]);

  await migrateScalarRows('platform_api_configs.apiKey', 'system.platform_api_configs.apiKey', platform,
    (id, apiKey) => systemPrisma.platform_api_configs.update({ where: { id }, data: { apiKey } }), apply, stats);
  await migrateScalarRows('skill_model_configs.apiKey', 'system.skill_model_configs.apiKey', skills,
    (id, apiKey) => systemPrisma.skill_model_configs.update({ where: { id }, data: { apiKey } }), apply, stats);
  // BYOK 供应商密钥：AAD 必须与 provider-secrets.service 的冻结值一致
  await migrateScalarRows('provider_secrets.apiKey', PROVIDER_SECRET_AAD, providerSecrets,
    (id, apiKey) => systemPrisma.provider_secrets.update({ where: { id }, data: { apiKey } }), apply, stats);
  await migrateScalarRows('user_api_configs.apiKey', 'main.user_api_configs.apiKey', userApis,
    (id, apiKey) => prisma.user_api_configs.update({ where: { id }, data: { apiKey } }), apply, stats);
  await migrateScalarRows('user_agent_model_configs.apiKey', 'main.user_agent_model_configs.apiKey', userAgents,
    (id, apiKey) => prisma.user_agent_model_configs.update({ where: { id }, data: { apiKey } }), apply, stats);
  // user_agent_configs.systemPrompt：可能内嵌凭据，存量明文需加密（增量迁移支持重加密）
  await migrateScalarRows(
    'user_agent_configs.systemPrompt',
    'main.user_agent_configs.systemPrompt',
    userAgentConfigs.map(row => ({ id: row.id, apiKey: row.systemPrompt })),
    (id, value) => prisma.user_agent_configs.update({ where: { id }, data: { systemPrompt: value } }),
    apply,
    stats
  );

  for (const column of ['providers', 'tools', 'healthCheck'] as const) {
    await migrateJsonColumn(
      `user_mcp_configs.${column}`,
      // 必须用运行时冻结的 AAD（providers 的列名历史上叫 servers），不能按当前列名拼
      USER_MCP_SECRET_CONTEXTS[column],
      userMcp.map(row => ({ id: row.id, value: row[column] })),
      (id, value) => prisma.user_mcp_configs.update({ where: { id }, data: { [column]: value } }),
      column === 'healthCheck',
      apply,
      stats
    );
  }

  return stats;
}

/**
 * 密钥迁移（单入口）：数据库内明文 → 密文 / `config/mcp.json` 内明文 → 密文。
 *
 * - `--mode=db`（默认）：system 库与 main 库所有含 apiKey / systemPrompt / MCP 配置树的行；
 * - `--mode=mcp`：`config/mcp.json`（可 `--file=<path>` 覆盖）的 providers/servers apiKey。
 *
 * 默认 audit（只统计），`--apply` 才写。两步都先 `validateSecretEncryptionConfig(true)`，
 * 未配置好加密密钥时直接拒绝执行。
 *
 * 用法：
 *   npm run secrets:audit                # = --mode=db（只统计）
 *   npm run secrets:migrate              # = --mode=db --apply
 *   npx ts-node --transpile-only src/scripts/migrate-database-secrets.ts --mode=mcp [--file=...] [--apply]
 */
async function main() {
  const apply = process.argv.includes('--apply');
  const modeArg = process.argv.find((item) => item.startsWith('--mode='))?.slice('--mode='.length);
  const mode = modeArg ?? 'db';

  if (mode === 'mcp') {
    const fileEq = process.argv.find((item) => item.startsWith('--file='))?.slice('--file='.length);
    const fileArgIndex = process.argv.indexOf('--file');
    const configPath = fileEq || (fileArgIndex >= 0 ? process.argv[fileArgIndex + 1] : MCP_CONFIG_PATH);
    const stats = migrateMcpSecrets(apply, configPath);
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'audit', file: configPath, ...stats }));
    if (stats.failed > 0) process.exitCode = 1;
    return;
  }
  if (mode !== 'db') {
    console.error(`未知的 --mode=${mode}；可选：db / mcp`);
    process.exitCode = 1;
    return;
  }

  const stats = await migrateDatabaseSecrets(apply);
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'audit', ...stats }));
  if (stats.failed > 0) process.exitCode = 1;
}

if (require.main === module) {
  main()
    .catch(error => {
      console.error(`[secret-migration] fatal: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await Promise.all([prisma.$disconnect(), systemPrisma.$disconnect()]);
    });
}
