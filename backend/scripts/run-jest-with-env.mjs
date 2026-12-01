#!/usr/bin/env node
/**
 * 带环境变量的 Jest 入口（跨平台，不依赖 cross-env）。
 *
 * 门控测试（DB integration / LLM 契约）默认跳过，避免常规 CI 触碰真实 DB 与模型。
 * 运行它们时需要一个显式、可发现、Windows/Linux 同形的入口：
 *
 * 用法：
 *   node scripts/run-jest-with-env.mjs RUN_DB_INTEGRATION_TESTS=1 --runInBand --testPathPattern=integration
 *   node scripts/run-jest-with-env.mjs PROFILE_GOLDEN_LLM=1 --runInBand --testPathPattern=llm
 *
 * 第一个参数必须是 KEY=VALUE；其余参数原样传给 jest。
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const [assignment, ...jestArgs] = process.argv.slice(2);
if (!assignment || !/^[A-Za-z_][A-Za-z0-9_]*=/.test(assignment)) {
  console.error('[run-jest-with-env] 第一个参数必须是 KEY=VALUE，例如 PROFILE_GOLDEN_LLM=1');
  process.exit(1);
}
const eq = assignment.indexOf('=');
const key = assignment.slice(0, eq);
const value = assignment.slice(eq + 1);

const result = spawnSync(process.execPath, [require.resolve('jest/bin/jest'), ...jestArgs], {
  stdio: 'inherit',
  env: { ...process.env, [key]: value },
});
process.exit(result.status ?? 1);
