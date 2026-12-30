#!/usr/bin/env node
/**
 * 独立遥测库迁移（TELEMETRY_DATABASE_URL）部署与校验。
 *
 * 纯 JS 版本：生产 migrate 容器以 `npm ci --omit=dev` 构建，不含 ts-node 也不拷贝
 * `src/`；此前脚本是 `ts-node src/scripts/deploy-telemetry-schema.ts`，会让
 * `prisma:migrate:deploy:all` 在 Docker 启动阶段直接失败。
 *
 * 相对 SQLite 路径的解析必须与运行时遥测客户端（src/config/telemetry-database.ts）同口径：
 * - 裸机/开发（未设置 WENFLOW_DATA_DIR）：锚在 `backend/prisma`；
 * - Docker 镜像（ENV `WENFLOW_DATA_DIR=/app/data`）：锚在数据卷根，`file:./telemetry.db`
 *   落到 `/app/data/telemetry.db`，不会写进镜像层 `/app/prisma`。
 * 本脚本保持单文件纯 JS（runtime 镜像不含 ts-node/src），算法与
 * src/utils/runtime-paths.ts#resolveTelemetrySqlitePath 保持一致；契约测试锁定两边一致。
 */
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { isAbsolute, join, relative, resolve, sep } = require('node:path');

require('dotenv/config');

const workspace = resolve(__dirname, '..');
const prismaCli = join(workspace, 'node_modules', 'prisma', 'build', 'index.js');
const schemaPath = 'prisma/telemetry/schema.prisma';
const PLACEHOLDER_URL = 'file:./.telemetry-validate-only.db';

/**
 * `file:relative.db?params` → `file:/abs/.../relative.db?params`。
 * 传 env 便于测试；默认读取 process.env。
 */
function absoluteTelemetryUrl(value, env = process.env) {
  const trimmed = String(value || '').trim();
  if (!trimmed.startsWith('file:')) return trimmed;
  const queryIndex = trimmed.indexOf('?');
  const withoutQuery = queryIndex === -1 ? trimmed : trimmed.slice(0, queryIndex);
  const query = queryIndex === -1 ? '' : trimmed.slice(queryIndex);
  let filePath = withoutQuery.slice(5).split('#', 1)[0];
  if (!filePath || filePath === ':memory:') return trimmed;
  filePath = decodeURIComponent(filePath);
  const isAbsolutePath = isAbsolute(filePath) || /^[A-Za-z]:[\\/]/.test(filePath);
  if (isAbsolutePath) return `file:${resolve(filePath)}${query}`;
  const dataDirectory = String((env && env.WENFLOW_DATA_DIR) || '').trim();
  if (dataDirectory) {
    const dataRoot = resolve(dataDirectory);
    const resolvedPath = resolve(dataRoot, filePath);
    const normalize = (candidate) => process.platform === 'win32' ? candidate.toLowerCase() : candidate;
    const relativePath = relative(normalize(dataRoot), normalize(resolvedPath));
    if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
      throw new Error(
        'TELEMETRY_DATABASE_URL 相对路径不能离开数据目录；Docker 数据卷内请使用 file:./telemetry.db 或 file:/app/data/telemetry.db'
      );
    }
    return `file:${resolvedPath}${query}`;
  }
  return `file:${resolve(join(workspace, 'prisma'), filePath)}${query}`;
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
  const target = absoluteTelemetryUrl(configured, process.env);
  runPrisma(['migrate', 'deploy', '--schema', schemaPath], configured);
  console.log(`[telemetry-migrate] 遥测库迁移已应用（${target.split('?')[0]}）。`);
}

module.exports = { absoluteTelemetryUrl, runPrisma, main };

if (require.main === module) {
  main();
}
