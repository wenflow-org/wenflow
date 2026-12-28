// 产品日边界口径 = 应用时区本地日（中文产品，Asia/Shanghai）。CI runner 默认 UTC，
// 不钉时区则 day-boundary 类断言（audit-logs timeRange、platform-overview 24h 桶等）
// 在 CI 必挂而本地（UTC+8）全绿。此处赋值在 worker 派生前生效，CI 与本地同口径。
process.env.TZ = 'Asia/Shanghai';

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  // tools/ 收纳迁出 src 的实验与运维脚本（Phase 1.1）；其测试随之迁移，这里必须一并纳入
  // 否则「移出去」会静默变成「不再跑」。
  roots: ['<rootDir>/src', '<rootDir>/tools'],
  testMatch: ['**/__tests__/**/*.test.ts'],
  // 默认走快速 transform（isolatedModules，只转译、不做类型诊断）。ts-jest 的完整模式会在转译时
  // 逐文件做语义检查——冷缓存下实测 48 个 service 套件 1m55s → 37s（2026-12-05）。
  // 类型信号不丢：源码的类型检查由 npm run typecheck（tsconfig.typecheck.json）承担，测试文件的
  // 类型检查由 npm run typecheck:tests（tsconfig.tests.json，strictNullChecks）承担，两者都挂在
  // check:quality。JEST_FAST_TRANSFORM=0 仍可退回完整 transform 做逐文件诊断。
  transform: {
    '^.+\\.tsx?$': process.env.JEST_FAST_TRANSFORM === '0'
      ? 'ts-jest'
      : ['ts-jest', { isolatedModules: true, diagnostics: false }]
  },
  // tools/ 的测试由 roots 正常执行，但覆盖率统计显式排除：tools 多为实验/运维 CLI 与一次性
  // 评估脚本，纳入会把全局阈值稀释到产品代码覆盖率之外；如未来决定纳入需单独评审并调整阈值。
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/**/*.test.ts',
    '!tools/**'
  ],
  // 防劣化门槛（2026-09 审计接入；2026-12-28 起按“留开发缓冲”原则校准）：
  // 本次全量分片实测 76.80/63.33/74.50/78.47（statements/branches/functions/lines）；
  // 阈值留出约 8–9pp 缓冲，避免新增数十行未覆盖代码即卡死正常功能迭代；
  // 阈值仍来自全量分片合并读数，后续应按实测逐步回收，而不是长期贴脸。
  // COVERAGE_THRESHOLDS_OFF=1：CI 矩阵分片跑（quality-check.yml test-backend）时置位——
  // 分片只含 1/3 套件，自身覆盖率天然低于全局阈值，
  // jest 的分片末自验必须关闭；阈值由 coverage-merge 合并三分片后统一验收
  // （scripts/merge-coverage.mjs require 本配置同一份阈值，单一真相源不变）。
  coverageThreshold: process.env.COVERAGE_THRESHOLDS_OFF === '1'
    ? { global: { statements: 0, branches: 0, functions: 0, lines: 0 } }
    : {
        global: {
          statements: 68,
          branches: 55,
          functions: 66,
          lines: 69
        }
      },
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html', 'json'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1'
  },
  // 早于任何业务模块导入执行：调用方未显式指定库地址时改指进程专用的临时库，
  // 否则 utils/logger 等模块顶层的 dotenv/config 会把 .env 的 dev.db 带进单测。
  setupFiles: ['<rootDir>/scripts/jest-isolate-db.js'],
  // 每个 worker 认领的临时库目录要等整个 run 结束才能安全删（worker 自己删不掉，原因见 setupFiles 的注释）。
  // 少了这一条，每跑一次全量就在 %TEMP% 留下 maxWorkers 个目录（2026-12-05 实测 16 个 / 25MB）。
  globalTeardown: '<rootDir>/scripts/jest-sweep-db-tmp.js',
  setupFilesAfterEnv: [],
  verbose: true,
  testTimeout: 10000
}
