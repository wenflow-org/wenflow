#!/usr/bin/env node
/**
 * 本地分片覆盖率入口（与 CI 的 3 分片矩阵同口径）。
 *
 * 背景：单进程 `jest --runInBand --coverage` 会把全部套件塞进一个进程，插桩内存随套件
 * 线性累积，默认 4GB 堆会 OOM（exit 134）。CI 已拆成 3 个并行 job；本地此前只有
 * `test:coverage`（单进程），`npm run check:test` 因此可能直接崩掉。
 *
 * 用法：
 *   node scripts/test-coverage-sharded.mjs            # 默认 3 分片
 *   node scripts/test-coverage-sharded.mjs --shards=2 # 自定义分片数
 *   node scripts/test-coverage-sharded.mjs --jest-arg=--testPathPattern=foo
 *
 * 语义：逐分片串行跑（SQLite 单写者约束不变），每个分片只验自身套件；分片产出的
 * coverage-final.json 逐份留存，最后用 merge-coverage.mjs 求和并统一验全局阈值。
 * 阈值仍只来自 jest.config.js，不在本脚本复制一份。
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, '..');
const coverageDir = join(backendDir, 'coverage');
const shardDir = join(backendDir, '.coverage-shards');

const rawArgs = process.argv.slice(2);
const shardsArg = rawArgs.find((arg) => arg.startsWith('--shards='));
const shardCount = Math.max(1, Number(shardsArg?.split('=')[1] || 3));
if (!Number.isInteger(shardCount)) {
  console.error('[coverage-sharded] --shards 必须是正整数');
  process.exit(1);
}
const extraJestArgs = rawArgs
  .filter((arg) => arg.startsWith('--jest-arg='))
  .map((arg) => arg.slice('--jest-arg='.length));
const passthrough = rawArgs.filter((arg) => !arg.startsWith('--shards=') && !arg.startsWith('--jest-arg='));

const jestBin = require.resolve('jest/bin/jest');

rmSync(shardDir, { recursive: true, force: true });
mkdirSync(shardDir, { recursive: true });

const shardFiles = [];
for (let shard = 1; shard <= shardCount; shard += 1) {
  console.log(`\n[coverage-sharded] shard ${shard}/${shardCount}`);
  const result = spawnSync(
    process.execPath,
    [jestBin, '--runInBand', '--coverage', `--shard=${shard}/${shardCount}`, ...extraJestArgs, ...passthrough],
    {
      cwd: backendDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        // 分片覆盖率天然低于全局阈值；阈值由最后 merge 统一验收。
        COVERAGE_THRESHOLDS_OFF: '1',
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--max-old-space-size=4096'].filter(Boolean).join(' '),
      },
    },
  );
  if (result.status !== 0) {
    console.error(`[coverage-sharded] shard ${shard} 失败（exit ${result.status ?? result.signal}）`);
    process.exit(result.status || 1);
  }
  const produced = join(coverageDir, 'coverage-final.json');
  if (!existsSync(produced)) {
    console.error(`[coverage-sharded] shard ${shard} 未产出 ${produced}`);
    process.exit(1);
  }
  const saved = join(shardDir, `shard-${shard}.json`);
  cpSync(produced, saved);
  shardFiles.push(saved);
}

console.log(`\n[coverage-sharded] 合并 ${shardFiles.length} 个分片并验阈值`);
const mergeEnv = { ...process.env };
delete mergeEnv.COVERAGE_THRESHOLDS_OFF;
const merged = spawnSync(process.execPath, [join(here, 'merge-coverage.mjs'), ...shardFiles], {
  cwd: backendDir,
  stdio: 'inherit',
  env: mergeEnv,
});
process.exit(merged.status ?? 1);
