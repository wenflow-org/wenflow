/**
 * 压力校准评估 CLI（B1）：读 data/ 下 JSONL → 计算校准/区分度/提前量/朴素基线 → 写 JSON+Markdown。
 *
 * 用法（在 backend/ 下）：
 *   npx ts-node --transpile-only tools/experiments/overnight-be/evaluate-pressure.ts
 *   npx ts-node --transpile-only tools/experiments/overnight-be/evaluate-pressure.ts --dir=data --horizon=72 --min-sample=30
 *   npx ts-node --transpile-only tools/experiments/overnight-be/evaluate-pressure.ts --selftest  (合成夹具自检，明确非真实证据)
 *
 * 只读输入、不改 DB、不改公式/阈值。
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import {
  BOOTSTRAP_SEED,
  MIN_SAMPLE_FOR_INFERENCE,
  MIN_STRATUM_SAMPLE,
  PRIMARY_HORIZON_HOURS,
} from './pressure-schema';
import { evaluatePressureCalibration, renderPressureEvaluationMarkdown, type PressureEvaluationResult } from './pressure-calibration';
import { buildSyntheticPressureFixture } from './pressure-fixture';
import { validatePressureOutcome, validatePressureSnapshot, type PressureOutcome, type PressureSnapshot } from './pressure-schema';

interface Args {
  dir: string;
  horizon: number;
  minSample: number;
  minStratum: number;
  selftest: boolean;
  quiet: boolean;
  label: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    dir: resolve(__dirname, 'data'),
    horizon: PRIMARY_HORIZON_HOURS,
    minSample: MIN_SAMPLE_FOR_INFERENCE,
    minStratum: MIN_STRATUM_SAMPLE,
    selftest: false,
    quiet: false,
    label: '',
  };
  for (const raw of argv) {
    if (raw === '--selftest') { args.selftest = true; continue; }
    if (raw === '--quiet') { args.quiet = true; continue; }
    const eq = raw.indexOf('=');
    if (eq < 0 || !raw.startsWith('--')) throw new Error(`未知参数：${raw}`);
    const key = raw.slice(2, eq);
    const value = raw.slice(eq + 1);
    if (key === 'dir') args.dir = resolve(process.cwd(), value);
    else if (key === 'horizon') args.horizon = Number(value);
    else if (key === 'min-sample') args.minSample = Number(value);
    else if (key === 'min-stratum') args.minStratum = Number(value);
    else if (key === 'label') args.label = value;
    else throw new Error(`未知参数：${raw}`);
  }
  if (!Number.isFinite(args.horizon) || args.horizon <= 0) throw new Error('--horizon 非法');
  if (!Number.isFinite(args.minSample) || args.minSample <= 0) throw new Error('--min-sample 非法');
  return args;
}

function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) throw new Error(`缺少输入文件：${path}（先运行 collect-pressure.ts）`);
  const rows: T[] = [];
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try { rows.push(JSON.parse(trimmed) as T); } catch (err) { throw new Error(`${path}:${idx + 1} JSON 解析失败：${(err as Error).message}`); }
  });
  return rows;
}

function validateDataset(snapshots: PressureSnapshot[], outcomes: PressureOutcome[]): void {
  const problems: string[] = [];
  snapshots.forEach((s, i) => { for (const e of validatePressureSnapshot(s)) problems.push(`snapshots[${i}]: ${e}`); });
  outcomes.forEach((o, i) => { for (const e of validatePressureOutcome(o)) problems.push(`outcomes[${i}]: ${e}`); });
  if (problems.length > 0) {
    throw new Error(`数据契约校验失败（前 10 条）：\n${problems.slice(0, 10).join('\n')}`);
  }
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();
  let outDir = args.dir;
  let snapshots: PressureSnapshot[];
  let outcomes: PressureOutcome[];
  let datasetLabel = 'real-dev-db';
  if (args.selftest) {
    const fixture = buildSyntheticPressureFixture();
    snapshots = fixture.snapshots;
    outcomes = fixture.outcomes;
    outDir = resolve(__dirname, 'data', 'selftest');
    datasetLabel = 'SYNTHETIC-FIXTURE-NOT-EVIDENCE';
  } else {
    snapshots = readJsonl<PressureSnapshot>(resolve(args.dir, 'pressure-snapshots.jsonl'));
    outcomes = readJsonl<PressureOutcome>(resolve(args.dir, 'pressure-outcomes.jsonl'));
  }
  validateDataset(snapshots, outcomes);
  const result: PressureEvaluationResult = evaluatePressureCalibration(
    { snapshots, outcomes },
    { horizonHours: args.horizon, minSample: args.minSample, minStratum: args.minStratum, seed: BOOTSTRAP_SEED, generatedAt: startedAt },
  );
  mkdirSync(outDir, { recursive: true });
  const cleanLabel = args.label.replace(/[^A-Za-z0-9._-]/g, '');
  const baselineName = args.selftest ? 'pressure-calibration.selftest' : cleanLabel.length > 0 ? cleanLabel : 'pressure-calibration';
  writeFileSync(resolve(outDir, `${baselineName}.json`), JSON.stringify({ dataset: datasetLabel, ...result }, null, 2) + '\n', 'utf8');
  writeFileSync(resolve(outDir, `${baselineName}.md`), renderPressureEvaluationMarkdown(result), 'utf8');
  if (!args.quiet) {
    console.log(JSON.stringify({
      dataset: datasetLabel,
      out: outDir,
      gate: result.gate,
      coverage: {
        snapshotsTotal: result.coverage.snapshotsTotal,
        snapshotsEligible: result.coverage.snapshotsEligible,
        outcomesForHorizon: result.coverage.outcomesForHorizon,
        outcomesClosed: result.coverage.outcomesClosed,
        eligibleClosedPairs: result.coverage.eligibleClosedPairs,
        learnersPrimary: result.coverage.learnersPrimary,
      },
    }, null, 2));
  }
}

try {
  main();
} catch (err) {
  console.error(err);
  process.exit(1);
}
