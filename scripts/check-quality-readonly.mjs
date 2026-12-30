#!/usr/bin/env node
/**
 * 真只读质量门禁：`npm run check:quality:readonly` 的跨平台入口。
 *
 * 用途：按 `check:static` → `check:contracts:readonly` → `check:arch` → `check:runtime-guards`
 * 顺序执行四组检查，并在整个子进程链上强制只读：
 * - 契约段走 `check:contracts:readonly`（prompt 对账使用 `--readonly`，绝不 seed）；
 * - 设置 `WENFLOW_DB_READONLY=1`，让主库/系统库客户端跳过连接级 PRAGMA 初始化
 *   （`journal_mode=WAL` 等会改写 SQLite 文件头，即使只执行 SELECT 也会产生文件级写副作用）；
 * - 空库 / 未迁移 / 缺 ACTIVE prompt 行时检查会失败并提示先 `prisma:migrate:deploy:all` +
 *   `prompts:sync`（或完整 `npm run check:quality`），不会自动写库。
 *
 * 用法：`npm run check:quality:readonly`
 * 参数：无（透传每一步的退出码；任一步失败即停）。
 * 纪律：严格只读；不要在本脚本里加入会写业务库的步骤。
 */
import { spawnSync } from 'node:child_process';

const READONLY_ENV = 'WENFLOW_DB_READONLY';
const STEPS = ['check:static', 'check:contracts:readonly', 'check:arch', 'check:runtime-guards'];
const env = { ...process.env, [READONLY_ENV]: '1' };
const isWin = process.platform === 'win32';

for (const step of STEPS) {
  console.log(`\n[check:quality:readonly] -> npm run ${step} (${READONLY_ENV}=1)`);
  const result = isWin
    ? spawnSync(`npm run ${step}`, { stdio: 'inherit', env, shell: true })
    : spawnSync('npm', ['run', step], { stdio: 'inherit', env });
  if (result.error) {
    console.error(`[check:quality:readonly] 无法启动 npm run ${step}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    const code = typeof result.status === 'number' && result.status > 0 ? result.status : 1;
    console.error(
      `[check:quality:readonly] ${step} 失败（exit ${code}${result.signal ? `, signal ${result.signal}` : ''}）`
    );
    process.exit(code);
  }
}

console.log('\n[check:quality:readonly] 全部通过（只读模式：未 seed、未写业务库）。');
