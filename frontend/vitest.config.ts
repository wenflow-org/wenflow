import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'path';

// element-plus 已整体移除：测试配置不再需要组件自动引入插件

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src')
    }
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.ts'],
    testTimeout: 20000,
    coverage: {
      provider: 'v8',
      // 即使有测试失败也产出覆盖率报告：否则「测试红 → 看不到覆盖率」会让门槛形同虚设
      reportOnFailure: true,
      // 纳入 include 范围内未被测试触达的文件（按 0% 计入），阈值才有防劣化意义
      all: true,
      include: [
        // 2026-12-28：原先只纳入 admin/learner 子目录，漏掉 views 顶层（HomeNext/VisionNext/Profile/
        // LearningEvaluationPage/NotFound）、views/user/**、views/learningEvaluation/**（约 7,633 行），
        // 导致这些页面即使无测试也显示达标；改为纳入整个 views。
        'src/views/**/*.{ts,vue}',
        'src/components/**/*.{ts,vue}',
        'src/stores/**/*.ts',
        'src/api/**/*.ts',
        // 2026-12-15：巨石页拆分后逻辑迁入 composables，若继续排除会形成覆盖率盲区
        'src/composables/**/*.ts',
        'src/router/index.ts',
        // 安全核心（sanitize/projection/sse/toast）必须纳入覆盖率度量，
        // 防止「零测试」被报告口径系统性掩盖
        'src/utils/**/*.ts'
      ],
      // 测试辅助文件不是生产代码，不计入覆盖率分母（2026-12-28 口径修复）。
      exclude: ['**/__tests__/**', '**/*.test.ts', '**/*.spec.ts'],
      reporter: ['text', 'html'],
      reportsDirectory: 'coverage',
      // 防劣化门槛（2026-09 审计接入）：按当时实测 60.85/65.5/43.53/60.85 略降设置，
      // 目标是「不允许继续变差」，后续随补测逐步上调。
      // 2026-10-17：vitest 3→4 / @vitest/coverage-v8 同步升级后，v8 的分支计数口径变了
      // （同一套测试实测 branches 65.5 → 48.1，statements/lines 基本不动），旧 55 已不可能达到。
      // 2026-12-14：把 views/learner、components、stores、api 纳入度量后全量实测
      // 65.39/57.52/61.17/68.46；按实测值留 ~1.5pp 余量作为初始下限。
      // 2026-12-15：composables/** 纳入后实测 65.66/57.96/61.02/68.61（页面测试已覆盖
      // 拆出的组合式），阈值保持不变，继续锁防劣化。
      // 2026-12-28：views/** 全量纳入后，再排除 __tests__ 辅助文件（coverage.exclude）。
      // 纯生产代码全量实测 71.26/63.60/67.18/74.37；阈值留约 9–10pp 开发缓冲，
      // 只做防劣化底线，不再用贴脸阈值卡死正常功能迭代。
      thresholds: {
        statements: 62,
        branches: 54,
        functions: 58,
        lines: 64
      }
    }
  }
});
