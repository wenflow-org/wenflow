#!/usr/bin/env node
/**
 * 三库 schema 一致性门禁（只读，不连数据库、不写文件）。
 *
 * 背景：遥测三张表（agent_call_logs / prompt_call_logs / llm_execution_attempts）同时定义在
 * 主库 `backend/prisma/schema.prisma` 与独立遥测库 `backend/prisma/telemetry/schema.prisma`。
 * 单库回退依赖两处定义完全一致，但此前没有跨 schema 漂移校验；只改一边会让单库回退/分库
 * 迁移后的表结构分裂。
 *
 * 校验方式：抽取两边的同名 model block，做规范化比较：
 *   - 忽略空行、`///` 文档注释、行内 `//` 注释、结尾空白；
 *   - 折叠字段对齐用的连续空白（属于合理格式差异）；
 *   - 字段名、类型、属性、默认值、@@index/@@unique 等语义内容必须一致。
 *
 * 用法：
 *   node scripts/check-schema-sync.mjs            # 校验（CI / npm run schema:sync:check）
 *   node scripts/check-schema-sync.mjs --selftest # 纯函数自测，不读仓库
 *
 * 退出码：0 = 一致；1 = 存在漂移/缺模型（打印 diff 摘要）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_ROOT = path.resolve(__dirname, '..');
export const MAIN_SCHEMA_PATH = path.resolve(BACKEND_ROOT, 'prisma', 'schema.prisma');
export const TELEMETRY_SCHEMA_PATH = path.resolve(BACKEND_ROOT, 'prisma', 'telemetry', 'schema.prisma');
export const SYNCED_MODELS = ['agent_call_logs', 'prompt_call_logs', 'llm_execution_attempts'];

/** 去掉不在字符串字面量内的行内 `//` 注释。Prisma schema 里 `///` 文档注释也会被当行注释。 */
function stripLineComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quote) {
      if (char === '\\') {
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '/' && line[i + 1] === '/') {
      return line.slice(0, i);
    }
  }
  return line;
}

/** 提取 schema 中所有 `model Name { ... }` 的原始行（含首尾大括号行）。 */
export function parseModels(source) {
  const lines = source.split(/\r?\n/);
  const models = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^\s*model\s+(\w+)\s*\{/.exec(lines[i]);
    if (!match) continue;
    const name = match[1];
    let end = i;
    while (end < lines.length && lines[end].trim() !== '}') end += 1;
    if (end >= lines.length) {
      throw new Error(`model ${name} 缺少闭合大括号`);
    }
    models.set(name, lines.slice(i, end + 1));
    i = end;
  }
  return models;
}

/**
 * 规范化 model block：去空行/注释/结尾空白，折叠对齐空白，并去掉首尾的 model 声明与大括号行。
 * 返回用于逐行比较的语义行数组。
 */
export function normalizeModelBlock(blockLines) {
  const normalized = [];
  for (const rawLine of blockLines) {
    const withoutComment = stripLineComment(rawLine);
    const trimmed = withoutComment.trim().replace(/\s+/g, ' ');
    if (!trimmed) continue;
    normalized.push(trimmed);
  }
  // 首行以 `model X {` 开头、末行为 `}`；模型名由外层按同名比较，这里剥离纯语法外壳。
  if (normalized.length > 0 && /^model\s+\w+\s*\{$/.test(normalized[0])) {
    normalized.shift();
  }
  if (normalized.length > 0 && normalized[normalized.length - 1] === '}') {
    normalized.pop();
  }
  return normalized;
}

/** 生成两个规范化行数组的差异摘要（只列前 limit 条差异 + 缺失/多余行）。 */
export function diffNormalizedLines(mainLines, telemetryLines, limit = 12) {
  const firstPass = [];
  const maxLength = Math.max(mainLines.length, telemetryLines.length);
  for (let i = 0; i < maxLength && firstPass.length < limit; i += 1) {
    if (mainLines[i] !== telemetryLines[i]) {
      firstPass.push({
        index: i + 1,
        main: mainLines[i] ?? '<缺失>',
        telemetry: telemetryLines[i] ?? '<缺失>',
      });
    }
  }

  const counts = (lines) => {
    const map = new Map();
    for (const line of lines) map.set(line, (map.get(line) || 0) + 1);
    return map;
  };
  const mainCounts = counts(mainLines);
  const telemetryCounts = counts(telemetryLines);
  const onlyInMain = [];
  const onlyInTelemetry = [];
  for (const [line, count] of mainCounts) {
    const other = telemetryCounts.get(line) || 0;
    if (count > other) onlyInMain.push({ line, count: count - other });
  }
  for (const [line, count] of telemetryCounts) {
    const other = mainCounts.get(line) || 0;
    if (count > other) onlyInTelemetry.push({ line, count: count - other });
  }
  return { firstPass, onlyInMain, onlyInTelemetry };
}

/** 比较两张 schema 的同步模型；返回漂移列表（空数组 = 一致）。 */
export function compareSchemas(mainSource, telemetrySource, models = SYNCED_MODELS) {
  const mainModels = parseModels(mainSource);
  const telemetryModels = parseModels(telemetrySource);
  const drifts = [];

  for (const modelName of models) {
    const mainBlock = mainModels.get(modelName);
    const telemetryBlock = telemetryModels.get(modelName);
    if (!mainBlock && !telemetryBlock) {
      drifts.push({ model: modelName, kind: 'missing-both', message: `两侧 schema 均缺少 model ${modelName}` });
      continue;
    }
    if (!mainBlock) {
      drifts.push({ model: modelName, kind: 'missing-main', message: `主库 schema.prisma 缺少 model ${modelName}` });
      continue;
    }
    if (!telemetryBlock) {
      drifts.push({ model: modelName, kind: 'missing-telemetry', message: `遥测库 telemetry/schema.prisma 缺少 model ${modelName}` });
      continue;
    }
    const mainLines = normalizeModelBlock(mainBlock);
    const telemetryLines = normalizeModelBlock(telemetryBlock);
    if (mainLines.length === telemetryLines.length && mainLines.every((line, index) => line === telemetryLines[index])) {
      continue;
    }
    drifts.push({
      model: modelName,
      kind: 'drift',
      message: `model ${modelName} 定义不一致`,
      diff: diffNormalizedLines(mainLines, telemetryLines),
    });
  }

  return drifts;
}

function formatDrift(drift) {
  const lines = [`  ✖ ${drift.message}`];
  if (drift.kind !== 'drift' || !drift.diff) return lines;
  const { firstPass, onlyInMain, onlyInTelemetry } = drift.diff;
  for (const item of firstPass) {
    lines.push(`    L${item.index}: 主库: ${item.main}`);
    lines.push(`    L${item.index}: 遥测: ${item.telemetry}`);
  }
  for (const item of onlyInMain.slice(0, 8)) {
    lines.push(`    仅主库存在${item.count > 1 ? ` ×${item.count}` : ''}: ${item.line}`);
  }
  for (const item of onlyInTelemetry.slice(0, 8)) {
    lines.push(`    仅遥测存在${item.count > 1 ? ` ×${item.count}` : ''}: ${item.line}`);
  }
  return lines;
}

function selftest() {
  const base = `
model agent_call_logs {
  id        String @id
  sessionId String?
  @@index([sessionId])
}
`;
  const formattingOnly = `
// 对齐方式与文档注释不同，但语义一致
model agent_call_logs {
  id String @id // 主键
  /// 所属会话
  sessionId   String?

  @@index([sessionId])
}
`;
  const changedField = base.replace('sessionId String?', 'sessionId String');
  const changedIndex = base.replace('@@index([sessionId])', '@@unique([sessionId])');
  const missingModel = 'model prompt_call_logs {\n id String @id\n}\n';

  const cases = [
    { name: '格式/注释差异应通过', args: [base, formattingOnly, ['agent_call_logs']], expected: 0 },
    { name: '字段类型变化应失败', args: [base, changedField, ['agent_call_logs']], expected: 1 },
    { name: '索引变化应失败', args: [base, changedIndex, ['agent_call_logs']], expected: 1 },
    { name: '遥测侧缺少模型应失败', args: [base, missingModel, ['agent_call_logs']], expected: 1 },
  ];
  for (const testCase of cases) {
    const drifts = compareSchemas(...testCase.args);
    if (drifts.length !== testCase.expected) {
      console.error(`✖ selftest 失败：${testCase.name}（期望 ${testCase.expected} 个漂移，实际 ${drifts.length}）`);
      process.exit(1);
    }
  }
  console.log(`✓ schema 一致性校验 selftest 通过（${cases.length} 个用例）`);
}

function main() {
  const mainSource = fs.readFileSync(MAIN_SCHEMA_PATH, 'utf8');
  const telemetrySource = fs.readFileSync(TELEMETRY_SCHEMA_PATH, 'utf8');
  const drifts = compareSchemas(mainSource, telemetrySource);
  if (drifts.length > 0) {
    console.error(`✖ 三库 schema 一致性校验失败（主库 schema.prisma vs 遥测 schema.prisma，共 ${drifts.length} 个模型不一致）：`);
    for (const drift of drifts) {
      for (const line of formatDrift(drift)) console.error(line);
    }
    console.error('  提示：修改主库遥测表时请同步 prisma/telemetry/schema.prisma 并补 telemetry 迁移。');
    process.exit(1);
  }
  console.log(
    `✓ 三库 schema 一致性校验通过（${SYNCED_MODELS.join(' / ')} 在主库与遥测库定义一致）`
  );
}

if (process.argv.includes('--selftest')) {
  selftest();
} else {
  main();
}
