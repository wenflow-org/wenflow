import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIRS = [
  path.resolve(__dirname, '..', 'src', 'services'),
  path.resolve(__dirname, '..', 'src', 'modules', 'virtual-lab', 'services'),
];

const MAIN_PRISMA_TELEMETRY_PATTERN = /\bprisma\.(agent_call_logs|prompt_call_logs|llm_execution_attempts)\b/g;

function collectServiceTsFiles(dirPath) {
  const files = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      files.push(...collectServiceTsFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      files.push(fullPath);
    }
  }
  return files;
}

const files = SERVICE_DIRS.flatMap((dirPath) => collectServiceTsFiles(dirPath));
const violations = [];

for (const filePath of files) {
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (MAIN_PRISMA_TELEMETRY_PATTERN.test(line)) {
      violations.push({
        file: path.relative(path.resolve(__dirname, '..'), filePath),
        line: i + 1,
        text: line.trim(),
      });
    }
    MAIN_PRISMA_TELEMETRY_PATTERN.lastIndex = 0;
  }
}

if (violations.length > 0) {
  console.error(`✖ 发现 ${violations.length} 处 services / virtual-lab services 层通过主库 prisma 直连遥测表（请改用 telemetryPrisma）：`);
  for (const item of violations) {
    console.error(`  - ${item.file}:${item.line}  ${item.text}`);
  }
  process.exit(1);
}

console.log(`✓ 遥测分库边界守卫通过（已扫描 ${files.length} 个服务文件（含 modules/virtual-lab/services），0 处主库直连遥测表）`);
