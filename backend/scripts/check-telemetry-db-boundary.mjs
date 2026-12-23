import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BACKEND_ROOT = path.resolve(__dirname, '..');

/**
 * 遥测分库边界守卫扫描范围（相对 backend/）：
 * - 业务服务层（原有）
 * - 脚本 / 实验 tools / 运维 tools
 * - 路由 / agents / coordinators（避免从这些入口绕过服务层直连主库遥测表）
 *
 * 约定：命中 `prisma.agent_call_logs / prompt_call_logs / llm_execution_attempts`
 * 即违规；`telemetryPrisma.*` 是唯一允许的遥测表访问入口（未配置独立遥测库时
 * telemetry-database.ts 内部会复用主库，调用方无需区分）。
 */
export const TELEMETRY_MODELS = ['agent_call_logs', 'prompt_call_logs', 'llm_execution_attempts'];
export const SCAN_DIRS = [
  { label: 'src/services', dir: path.resolve(BACKEND_ROOT, 'src', 'services') },
  { label: 'src/modules/virtual-lab/services', dir: path.resolve(BACKEND_ROOT, 'src', 'modules', 'virtual-lab', 'services') },
  { label: 'src/scripts', dir: path.resolve(BACKEND_ROOT, 'src', 'scripts') },
  { label: 'tools/experiments', dir: path.resolve(BACKEND_ROOT, 'tools', 'experiments') },
  { label: 'tools/ops', dir: path.resolve(BACKEND_ROOT, 'tools', 'ops') },
  { label: 'src/routes', dir: path.resolve(BACKEND_ROOT, 'src', 'routes') },
  { label: 'src/agents', dir: path.resolve(BACKEND_ROOT, 'src', 'agents') },
  { label: 'src/coordinators', dir: path.resolve(BACKEND_ROOT, 'src', 'coordinators') },
];

const TELEMETRY_MODEL_PATTERN = TELEMETRY_MODELS.join('|');
export const MAIN_PRISMA_TELEMETRY_PATTERN = new RegExp(
  `\\bprisma\\.(${TELEMETRY_MODEL_PATTERN})\\b`
);
const SOURCE_FILE_PATTERN = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const SKIP_DIR_NAMES = new Set(['__tests__', 'node_modules', 'dist', 'generated']);

export function isSourceFile(fileName) {
  return SOURCE_FILE_PATTERN.test(fileName) && !TEST_FILE_PATTERN.test(fileName);
}

export function collectTelemetryBoundaryFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIR_NAMES.has(entry.name)) continue;
      files.push(...collectTelemetryBoundaryFiles(fullPath));
    } else if (entry.isFile() && isSourceFile(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

export function findBoundaryViolations(content, filePath = '<memory>') {
  const violations = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (MAIN_PRISMA_TELEMETRY_PATTERN.test(line)) {
      violations.push({
        file: filePath,
        line: i + 1,
        text: line.trim(),
      });
    }
  }
  return violations;
}

function selftest() {
  const cases = [
    {
      name: '主库 prisma 直连遥测表应命中',
      content: 'const rows = await prisma.agent_call_logs.findMany({});',
      expected: 1,
    },
    {
      name: 'telemetryPrisma 访问遥测表应放行',
      content: 'const rows = await telemetryPrisma.prompt_call_logs.findMany({});',
      expected: 0,
    },
    {
      name: 'systemPrisma 访问遥测表应放行（非主库 prisma 模式）',
      content: 'const rows = await systemPrisma.llm_execution_attempts.findMany({});',
      expected: 0,
    },
    {
      name: '主库 prisma 访问非遥测表应放行',
      content: 'const rows = await prisma.users.findMany({});',
      expected: 0,
    },
    {
      name: '同一行多处命中应至少报告一行一次',
      content: 'await Promise.all([prisma.prompt_call_logs.count(), prisma.llm_execution_attempts.count()]);',
      expected: 1,
    },
  ];
  for (const testCase of cases) {
    const actual = findBoundaryViolations(testCase.content).length;
    if (actual !== testCase.expected) {
      console.error(`✖ selftest 失败：${testCase.name}（期望 ${testCase.expected}，实际 ${actual}）`);
      process.exit(1);
    }
  }
  console.log(`✓ 遥测分库边界守卫 selftest 通过（${cases.length} 个用例）`);
}

function main() {
  const files = [];
  const emptyDirs = [];
  for (const scope of SCAN_DIRS) {
    const scopeFiles = collectTelemetryBoundaryFiles(scope.dir);
    if (!fs.existsSync(scope.dir)) emptyDirs.push(scope.label);
    files.push(...scopeFiles);
  }

  const violations = [];
  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    violations.push(...findBoundaryViolations(content, path.relative(BACKEND_ROOT, filePath)));
  }

  if (violations.length > 0) {
    console.error(`✖ 发现 ${violations.length} 处通过主库 prisma 直连遥测表（请改用 telemetryPrisma）：`);
    for (const item of violations) {
      console.error(`  - ${item.file}:${item.line}  ${item.text}`);
    }
    process.exit(1);
  }

  const scopeList = SCAN_DIRS.map((scope) => scope.label).join('、');
  const missingNote = emptyDirs.length > 0 ? `；缺失目录已跳过：${emptyDirs.join('、')}` : '';
  console.log(
    `✓ 遥测分库边界守卫通过（已扫描 ${files.length} 个源码文件，范围：${scopeList}${missingNote}，0 处主库直连遥测表）`
  );
}

if (process.argv.includes('--selftest')) {
  selftest();
} else {
  main();
}
