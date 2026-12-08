/**
 * 检查点审计（只读 CLI 单入口）：成功率带回看 / 阈值校准表。
 *
 * 两个视角都读 `learner_evidence(type='checkpoint:result')`，不调 LLM、不写库：
 * - `--mode=band`：代码裁决样本的成功率落在带内还是带外、带给出的动作、最近难度锚点里是否出现带理由；
 * - `--mode=calibration`：预测掌握度分桶 × 实际通过率的校准表（gap>0 低估，gap<0 高估）。
 *
 * 口径：
 * - 带只在 ≥6 个代码裁决样本时才动作，样本按用户累积（一次从零验证只有 1 条）；
 * - 校准只用代码裁决、非简答题样本：model-reference 是模型自评，简答关键词判定会系统性低估；
 * - `predictedMastery / predictionSource / understanding` 自 2026-10-20 起落库，更早的样本没有预测值。
 *
 * 用法（backend 目录）：
 *   npx ts-node --transpile-only src/scripts/audit-checkpoint.ts --mode=band --user=<id> [--path=<pathId>] [--limit=10]
 *   npx ts-node --transpile-only src/scripts/audit-checkpoint.ts --mode=calibration [--days=30] [--user=<id>] [--json]
 */
import 'dotenv/config';
import prisma from '../config/database';
import {
  loadCodeJudgedSuccess,
  resolveSuccessBandVerdict,
  SUCCESS_BAND_HIGH,
  SUCCESS_BAND_LOW,
  SUCCESS_BAND_MIN_SAMPLE,
} from '../services/learner/independent-success-band.service';
import { summarizeCalibration } from '../services/ai-teaching/checkpoint-prediction';

type Mode = 'band' | 'calibration';

const MODES: Mode[] = ['band', 'calibration'];

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

// ── band ────────────────────────────────────────────────────────────────

async function runBand(): Promise<void> {
  const userId = arg('user');
  const pathId = arg('path');
  const limit = Math.max(1, Number(arg('limit') ?? 10));
  if (!userId) {
    console.log('[band] 用法：--mode=band --user=<id> [--path=<pathId>] [--limit=10]');
    return;
  }

  const raw = await loadCodeJudgedSuccess(userId, { pathId });
  const verdict = await resolveSuccessBandVerdict(userId, { pathId });
  console.log(
    `[band] 用户 ${userId}${pathId ? `｜路径 ${pathId}` : ''}\n` +
      `[band] 代码裁决样本 ${raw.sample}（通过 ${raw.passed}）｜成功率 ${raw.rate === null ? 'null' : raw.rate.toFixed(2)}` +
      `｜带 ${SUCCESS_BAND_LOW}–${SUCCESS_BAND_HIGH}｜样本下限 ${SUCCESS_BAND_MIN_SAMPLE}`,
  );
  console.log(`[band] 带判定 = ${verdict.action}（${verdict.reason}）`);

  // 按题型分解：选择题是可靠通道；简答要点判定保守（会低估），只看趋势
  const rows = await prisma.learner_evidence.findMany({
    where: {
      userId,
      evidenceType: 'checkpoint:result',
      ...(pathId ? { pathId } : {}),
    },
    orderBy: { occurredAt: 'desc' },
    take: 60,
    select: { payload: true, occurredAt: true },
  });
  const byType = new Map<string, { total: number; passed: number; code: number }>();
  for (const row of rows) {
    let parsed: { type?: unknown; passed?: unknown; judgedBy?: unknown } | null = null;
    try {
      parsed = JSON.parse(String(row.payload || '{}')) as { type?: unknown; passed?: unknown; judgedBy?: unknown };
    } catch {
      continue;
    }
    const type = typeof parsed?.type === 'string' ? parsed.type : 'unknown';
    const bucket = byType.get(type) ?? { total: 0, passed: 0, code: 0 };
    bucket.total += 1;
    if (parsed?.passed === true) bucket.passed += 1;
    if (parsed?.judgedBy === 'code') bucket.code += 1;
    byType.set(type, bucket);
  }
  console.log('[band] 按题型（最近 60 条检查点结果）：');
  for (const [type, bucket] of [...byType.entries()].sort((a, b) => b[1].total - a[1].total)) {
    console.log(`    · ${type.padEnd(14)} 共 ${String(bucket.total).padStart(3)}｜通过 ${String(bucket.passed).padStart(3)}｜其中代码裁决 ${bucket.code}`);
  }

  const anchors = await prisma.learner_evidence.findMany({
    where: { userId, evidenceType: 'task:difficulty:adjustment' },
    orderBy: { occurredAt: 'desc' },
    take: limit,
    select: { payload: true, occurredAt: true },
  });
  console.log(`[band] 最近 ${anchors.length} 次难度锚点：`);
  for (const anchor of anchors) {
    let parsed: { baseline?: unknown; adjusted?: unknown; direction?: unknown; reasons?: unknown } | null = null;
    try {
      parsed = JSON.parse(String(anchor.payload || '{}')) as { baseline?: unknown; adjusted?: unknown; direction?: unknown; reasons?: unknown };
    } catch {
      continue;
    }
    const reasons: string[] = Array.isArray(parsed?.reasons)
      ? parsed.reasons.filter((reason): reason is string => typeof reason === 'string')
      : [];
    const bandReason = reasons.find((reason) => reason.startsWith('success_rate_'));
    const baseline = `baseline=${Number(parsed?.baseline)}`;
    const adjusted = `adjusted=${Number(parsed?.adjusted)}`;
    const direction = String(parsed?.direction ?? '');
    console.log(
      `    · ${anchor.occurredAt.toISOString().slice(0, 16)} ${baseline} ${adjusted}` +
        ` ${direction}${bandReason ? `  ← ${bandReason}` : ''}`,
    );
  }
  console.log(
    '\n[band] 注：带理由出现 = 这条链真的动了档位；只有知识类理由 = 带还没到样本下限（或落在带内，按设计不动）。',
  );
}

// ── calibration ─────────────────────────────────────────────────────────

async function runCalibration(): Promise<void> {
  const days = Math.max(1, Number(arg('days') ?? 90));
  const limit = Math.max(1, Number(arg('limit') ?? 5000));
  const userId = arg('user');
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const rows = await prisma.learner_evidence.findMany({
    where: {
      evidenceType: 'checkpoint:result',
      occurredAt: { gte: since },
      ...(userId ? { userId } : {}),
    },
    orderBy: { occurredAt: 'desc' },
    take: limit,
    select: { payload: true },
  });
  const summary = summarizeCalibration(rows);

  if (hasFlag('json')) {
    console.log(JSON.stringify({ windowDays: days, since: since.toISOString(), ...summary }, null, 2));
    return;
  }

  const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
  const num = (value: number | null) => (value === null ? '—' : value.toFixed(2));
  console.log(
    `[calibration] 窗口 ${days} 天（since ${since.toISOString()}）｜样本 ${summary.totalRows} 行` +
      `｜代码裁决 ${summary.codeJudged}｜可进校准表 ${summary.usable}（覆盖率 ${pct(summary.predictionCoverage)}）`,
  );
  console.log(`[calibration] 预测来源：${JSON.stringify(summary.bySource)}`);
  console.log('[calibration] 按题型：');
  for (const item of summary.byType) {
    console.log(
      `    · ${item.type.padEnd(14)} 共 ${String(item.total).padStart(4)}｜代码裁决 ${String(item.code).padStart(4)}` +
        `｜有预测 ${String(item.usable).padStart(4)}｜通过率 ${item.passRate === null ? '—' : pct(item.passRate)}`,
    );
  }
  console.log('[calibration] 校准表（预测掌握度 → 实际通过率；gap>0 低估，gap<0 高估）：');
  for (const bucket of summary.buckets) {
    console.log(
      `    · ${bucket.label}  n=${String(bucket.sample).padStart(4)}` +
        `｜预测均值 ${num(bucket.predictedMean)}｜实际 ${num(bucket.observedRate)}｜gap ${num(bucket.gap)}`,
    );
  }
  console.log('[calibration] 对照：模型自述 understanding → 实际通过率：');
  for (const bucket of summary.understandingBuckets) {
    console.log(
      `    · ${bucket.label}  n=${String(bucket.sample).padStart(4)}` +
        `｜understanding 均值 ${num(bucket.predictedMean)}｜实际 ${num(bucket.observedRate)}｜gap ${num(bucket.gap)}`,
    );
  }
  if (summary.usable === 0) {
    console.log(
      '[calibration] 无可校准样本：2026-10-20 前落库的 checkpoint:result 没有 predictedMastery；' +
        '需要跑一批新课堂（代码裁决检查点）后再看。',
    );
  }
}

// ── dispatch ────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const mode = arg('mode') as Mode | null;
  if (!mode || !MODES.includes(mode)) {
    console.error(`用法：npx ts-node --transpile-only src/scripts/audit-checkpoint.ts --mode=${MODES.join('|')}`);
    console.error('  band        成功率带回看（需 --user）');
    console.error('  calibration 阈值校准表（预测掌握度 → 实际通过率）');
    process.exitCode = 1;
    return;
  }
  if (mode === 'band') {
    try {
      await runBand();
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
    return;
  }
  try {
    await runCalibration();
  } catch (error) {
    console.error('[calibration] 失败：', error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect().catch(() => undefined));