#!/usr/bin/env node
/**
 * 测试提示词字面量门禁（2026-12-08）。
 *
 * 规则：单元测试只锁状态机/结构，不锁给模型看的中文原文。测试断言里的中文字面量
 * （≥10 个汉字）如果逐字出现在生产代码（backend/src 下非测试 .ts）或提示词源
 * （prompts 目录下的 yaml）里，视为“锁提示词文案”。
 *
 * baseline 只降不升：
 *   - 出现 baseline 之外的新违规 → 退出码 1；
 *   - baseline 里已消失的条目 → 只告警，提示运行 --update 收缩（防止基线腐化）。
 *
 * 用法：
 *   node scripts/check-test-prompt-literals.mjs
 *   node scripts/check-test-prompt-literals.mjs --update            # 只许收缩
 *   node scripts/check-test-prompt-literals.mjs --update --force    # 显式放宽棘轮
 *   node scripts/check-test-prompt-literals.mjs --warn              # PR 模式：只警告、不阻断
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(HERE, '..');
const REPO = path.resolve(BACKEND, '..');
const TEST_ROOT = path.join(BACKEND, 'src');
const PROMPT_ROOT = path.join(REPO, 'prompts');
const BASELINE = path.join(HERE, 'prompt-literal-baseline.json');
const MIN_CJK = 10;

const CJK = /[\u4e00-\u9fff]/;
const ASSERT_LITERAL = /(?:toContain|toBe|toEqual|toMatch)\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g;

function* walk(dir, predicate) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'coverage') continue;
      yield* walk(full, predicate);
    } else if (predicate(full)) {
      yield full;
    }
  }
}

function corpus() {
  const texts = [];
  for (const file of walk(BACKEND + path.sep + 'src', (p) => p.endsWith('.ts') && !p.endsWith('.test.ts'))) {
    texts.push(fs.readFileSync(file, 'utf8'));
  }
  for (const file of walk(PROMPT_ROOT, (p) => p.endsWith('.yaml') || p.endsWith('.yml'))) {
    texts.push(fs.readFileSync(file, 'utf8'));
  }
  return texts;
}

function testFiles() {
  return [...walk(TEST_ROOT, (p) => p.endsWith('.test.ts'))];
}

function scan(texts) {
  const found = [];
  for (const file of testFiles()) {
    const source = fs.readFileSync(file, 'utf8');
    let match;
    ASSERT_LITERAL.lastIndex = 0;
    while ((match = ASSERT_LITERAL.exec(source))) {
      const literal = match[2].replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/\\\\/g, '\\');
      const cjkCount = [...literal].filter((ch) => CJK.test(ch)).length;
      if (cjkCount < MIN_CJK) continue;
      if (!texts.some((text) => text.includes(literal))) continue;
      const line = source.slice(0, match.index).split('\n').length;
      found.push({
        file: path.relative(BACKEND, file).split(path.sep).join('/'),
        line,
        cjk: cjkCount,
        literal,
        key: `${path.relative(BACKEND, file).split(path.sep).join('/')}::${crypto.createHash('sha1').update(literal).digest('hex')}`,
      });
    }
  }
  found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return found;
}

function readBaseline() {
  if (!fs.existsSync(BASELINE)) return { version: 1, entries: [] };
  return JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
}

const update = process.argv.includes('--update');
// PR 阶段测试口径可能还在调整：只警告不阻断；合并到主线必须严格
const warnOnly = process.argv.includes('--warn') || process.env.PROMPT_LITERALS_MODE === 'warn';
const texts = corpus();
const violations = scan(texts);

if (update) {
  const seen = new Set();
  const entries = violations
    .filter((entry) => (seen.has(entry.key) ? false : (seen.add(entry.key), true)))
    .map(({ key, file, literal }) => ({ key, file, literal }));
  // 棘轮：--update 只能收缩，不能把新违规洗白。
  // 2026-12-08 审计：旧实现无条件用当前扫描结果重写基线，跑一次 --update 即可让
  // 新增的「锁提示词文案」断言变成合法存量，diff 里只看得到数字变大。
  const previous = new Set((readBaseline().entries || []).map((entry) => entry.key));
  const force = process.argv.includes('--force');
  const grown = entries.filter((entry) => !previous.has(entry.key));
  if (grown.length > 0 && !force) {
    console.error(`[test-prompt-literals] 基线棘轮只降不升：本次 --update 会新增 ${grown.length} 条，已拒绝写盘。`);
    for (const entry of grown.slice(0, 20)) {
      console.error(`  ${entry.file} ${JSON.stringify(String(entry.literal).slice(0, 60))}`);
    }
    console.error('先改这些断言（断言状态机字段而非提示词原文）；确需保留请显式加 --force。');
    process.exit(1);
  }
  if (grown.length > 0) {
    console.warn(`[test-prompt-literals] ⚠ --force：基线将上调 ${grown.length} 条（棘轮被显式放宽）`);
  }
  fs.writeFileSync(BASELINE, JSON.stringify({ version: 1, entries }, null, 2) + '\n');
  console.log(`[test-prompt-literals] baseline 已更新：${entries.length} 条`);
  process.exit(0);
}

const baseline = readBaseline();
const allowed = new Set((baseline.entries || []).map((entry) => entry.key));
const current = new Set(violations.map((entry) => entry.key));
const added = violations.filter((entry) => !allowed.has(entry.key));
const stale = (baseline.entries || []).filter((entry) => !current.has(entry.key));

if (added.length > 0) {
  console.error(`[test-prompt-literals] 新增 ${added.length} 条“按原文锁提示词”的测试断言：`);
  for (const entry of added) {
    console.error(`  ${entry.file}:${entry.line} (${entry.cjk} 汉字) ${JSON.stringify(entry.literal.slice(0, 80))}`);
  }
  console.error('改为断言状态机字段（status/phase/emitCheckpoint/枚举/数组长度），或把措辞交给离线 Judge。');
  if (warnOnly) {
    console.warn('[test-prompt-literals] PR 模式：以上新增不阻断合并（主线会严格校验）。');
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(`::warning title=test-prompt-literals::新增 ${added.length} 条锁提示词原句的断言`);
    }
  }
}
if (stale.length > 0) {
  console.warn(`[test-prompt-literals] baseline 有 ${stale.length} 条已消失，建议运行 --update 收缩基线（只降不升）：`);
  for (const entry of stale.slice(0, 20)) console.warn(`  ${entry.file} ${JSON.stringify(String(entry.literal).slice(0, 60))}`);
}
if (added.length > 0 && !warnOnly) process.exit(1);
if (added.length === 0) console.log(`[test-prompt-literals] OK：${violations.length} 条 baseline 内，无新增。`);