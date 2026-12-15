/**
 * ESLint 9 flat config（2026-12-14 从 .eslintrc.json 迁移）。
 *
 * 迁移只换配置形态，不改变既有规则口径：
 * - 基础：eslint:recommended + @typescript-eslint/recommended
 * - no-explicit-any 全量 error；存量冻结清单已于 2026-12-15 清零
 * - no-unused-vars 仅 warn（`_` 前缀参数忽略）
 * - no-console 关闭（后端日志/脚本大量使用）
 */
const js = require('@eslint/js');
const tseslint = require('@typescript-eslint/eslint-plugin');
const tsparser = require('@typescript-eslint/parser');
const globals = require('globals');
const ANY_FROZEN = require('./eslint-any-frozen.json');
const BOUNDARY_EXEMPT = require('./eslint-boundary-exempt.json');

const TEST_GLOBS = [
  'src/**/__tests__/**/*.ts',
  'src/**/*.test.ts',
  'src/**/*.spec.ts',
];

module.exports = [
  {
    // 生成代码不参与 lint（Prisma system client 的 .d.ts 含大量 any/空对象类型）
    ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'src/.zcode/**', 'src/generated/**', '**/*.d.ts'],
  },

  js.configs.recommended,
  ...tseslint.configs['flat/recommended'],

  {
    files: ['**/*.ts'],
    languageOptions: {
      parser: tsparser,
      ecmaVersion: 2021,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.es2021 },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-namespace': ['error', { allowDeclarations: true }],
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      'no-console': 'off',
    },
  },

  {
    // scripts 下的 .mjs 运行在 Node ESM（npm run lint 只扫 src/**/*.ts，此块用于直接 lint 脚本时提供 Node globals）。
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2021,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },

  {
    files: ['**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2021,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  {
    files: TEST_GLOBS,
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  // routes 层数据库边界：禁止直接 import 数据库客户端；豁免清单由 boundaries:update 维护
  {
    files: ['src/routes/**/*.ts', 'src/modules/virtual-lab/routes/**/*.ts'],
    ignores: [
      'src/routes/**/__tests__/**',
      'src/routes/**/*.test.ts',
      'src/routes/**/*.spec.ts',
      'src/modules/virtual-lab/routes/**/__tests__/**',
      'src/modules/virtual-lab/routes/**/*.test.ts',
      'src/modules/virtual-lab/routes/**/*.spec.ts',
    ],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: [
            '**/config/database',
            '**/config/database/**',
            '**/config/system-database',
            '**/config/system-database/**',
            '**/generated/system-client',
            '**/generated/system-client/**',
            '@prisma/client',
            '@prisma/client/**',
          ],
          message: 'routes 层禁止直接 import 数据库客户端（config/database、config/system-database、@prisma/client、generated/system-client）：请下沉到 service/repository 层。存量豁免见 eslint-boundary-baseline.json（棘轮：只降不升）。',
        }],
      }],
      'no-restricted-syntax': ['error', {
        selector: "ImportExpression > Literal[value=/(?:^|\\/)(?:config\\/(?:database|system-database)|generated\\/system-client)$|^@prisma\\/client(?:\\/|$)/]",
        message: 'routes 层禁止动态 import 数据库客户端（config/database、config/system-database、@prisma/client、generated/system-client）：请下沉到 service/repository 层。',
      }, {
        selector: "CallExpression[callee.name='require'] > Literal[value=/(?:^|\\/)(?:config\\/(?:database|system-database)|generated\\/system-client)$|^@prisma\\/client(?:\\/|$)/]",
        message: 'routes 层禁止 require 数据库客户端（config/database、config/system-database、@prisma/client、generated/system-client）：请下沉到 service/repository 层。',
      }],
    },
  },
  {
    files: BOUNDARY_EXEMPT,
    rules: { 'no-restricted-imports': 'off', 'no-restricted-syntax': 'off' },
  },

  // 存量 any 冻结（棘轮：只减不增）。2026-12-15 已全部清零，保留空清单兼容旧流程；
  // 若未来恢复冻结需非空 files，避免 ESLint flat config 拒绝空数组。
  ...(ANY_FROZEN.length > 0
    ? [{ files: ANY_FROZEN, rules: { '@typescript-eslint/no-explicit-any': 'off' } }]
    : []),
];
