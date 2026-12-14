#!/usr/bin/env node
/**
 * 独立遥测库迁移（TELEMETRY_DATABASE_URL）部署与校验。
 *
 * 纯 JS 版本：生产 migrate 容器以 `npm ci --omit=dev` 构建，不含 ts-node 也不拷贝
 * `src/`；此前脚本是 `ts-node src/scripts/deploy-telemetry-schema.ts`，会让
 * `prisma:migrate:deploy:all` 在 Docker 启动阶段直接失败。
 *
 * 相对 SQLite 路径按 `backend/prisma` 解析——运行时遥测客户端复用主库
 * PrismaClient（schema 在 backend/prisma），此处必须同一锚点，否则迁移写的是
 * `prisma/telemetry/telemetry.db`，运行时读的却是 `prisma/telemetry.db`。
 */
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { isAbsolute, join, resolve } = require('node:path');

require('dotenv/config');

const workspace = resolve(__dirname, '..');
const prismaCli = join(workspace, 'node_modules', 'prisma', 'build', 'index.js');
const schemaPath = 'prisma/telemetry/schema.prisma';
const PLACEHOLDER_URL = 'file:./.telemetry-validate-only.db';

/** `file:relative.db?params` → `file:/abs/backend/prisma/relative.db?params`。 */
function absoluteTelemetryUrl(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed.startsWith('file:')) return trimmed;
  const queryIndex = trimmed.indexOf('?');
  const withoutQuery = queryIndex === -1 ? trimmed : trimmed.slice(0, queryIndex);
  const query = queryIndex === -1 ? '' : trimmed.slice(queryIndex);
  let filePath = withoutQuery.slice(5).split('#', 1)[0];
  if (!filePath || filePath === ':memory:') return trimmed;
  filePath = decodeURIComponent(filePath);
  if (!isAbsolute(filePath) && !/^[A-Za-z]:[\\/]/.test(filePath)) {
    filePath = resolve(join(workspace, 'prisma'), filePath);
  }
  return `file:${filePath}${query}`;
}

function runPrisma(args, url) {
  execFileSync(process.execPath, [prismaCli, ...args], {
    cwd: workspace,
    env: { ...process.env, TELEMETRY_DATABASE_URL: absoluteTelemetryUrl(url) },
    stdio: 'inherit',
  });
}

function main() {
  const validateOnly = process.argv.includes('--validate');
  const configured = (process.env.TELEMETRY_DATABASE_URL || '').trim();

  if (validateOnly) {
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
