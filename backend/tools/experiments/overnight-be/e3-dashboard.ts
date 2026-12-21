/**
 * E3 CLI：生成离线指标看板（dashboard.html + dashboard.md）。只读 DB/JSON，不写 DB。
 * 用法：npx ts-node --transpile-only tools/experiments/overnight-be/e3-dashboard.ts [--data-dir=DIR] [--quiet]
 */
import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import prisma from '../../../src/config/database';
import { buildDashboardModel, renderDashboardHtml, renderDashboardMarkdown, type E1Status, type RetentionProbeSummary } from './dashboard';
import { E1_MIN_PAIRS } from './pressure-schema';
import type { PressureEvaluationResult } from './pressure-calibration';
import type { DelayedVerificationQueue } from './delayed-verification';
import { normalizeReformComparison, summarizeLessonSessions } from './replay';

interface Args { dataDir: string; quiet: boolean }
function parseArgs(argv: string[]): Args {
  const args: Args = { dataDir: resolve(__dirname, 'data'), quiet: false };
  for (const raw of argv) {
    if (raw === '--quiet') { args.quiet = true; continue; }
    const eq = raw.indexOf('=');
    if (eq < 0 || !raw.startsWith('--')) throw new Error(`未知参数：${raw}`);
    const key = raw.slice(2, eq);
    const value = raw.slice(eq + 1);
    if (key === 'data-dir') args.dataDir = resolve(process.cwd(), value);
    else throw new Error(`未知参数：${raw}`);
  }
  return args;
}

function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const generatedAt = new Date().toISOString();
  const dataDir = args.dataDir;
  const calibration = readJson<PressureEvaluationResult>(resolve(dataDir, 'pressure-calibration.json'));
  const calibration24 = readJson<PressureEvaluationResult>(resolve(dataDir, 'pressure-calibration-24h.json'));
  const delayedQueue = readJson<DelayedVerificationQueue>(resolve(dataDir, 'e2-queue.json'));
  const reformPath = resolve(__dirname, '../../../../audit-reports/learning-real-and-visual-20261217/implementation-20261217/p1-human-browser/course-reform-comparison.json');
  const replay = normalizeReformComparison(readJson<unknown>(reformPath));

  const sessionRows = await prisma.teaching_sessions.findMany({
    select: { id: true, userId: true, status: true, startTime: true, teachingState: true, wrapup: true },
    orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
  });
  const lessonSummary = summarizeLessonSessions(sessionRows);

  let retentionProbe: RetentionProbeSummary | null = null;
  try {
    const rows = (await prisma.$queryRawUnsafe(
      "select json_extract(payload,'$.status') as status, count(*) as c from learner_projections where scope='retention-probe' group by 1",
    )) as Array<{ status: string | null; c: number | bigint }>;
    const out: RetentionProbeSummary = { pending: 0, expired: 0, answered: 0, other: 0, total: 0 };
    for (const r of rows) {
      const c = Number(r.c);
      out.total += c;
      if (r.status === 'pending') out.pending += c;
      else if (r.status === 'expired') out.expired += c;
      else if (r.status === 'answered' || r.status === 'completed') out.answered += c;
      else out.other += c;
    }
    retentionProbe = out;
  } catch { retentionProbe = null; }

  let e1Status: E1Status = { enrolledPairs: 0, requiredPairs: E1_MIN_PAIRS, topics: 0, executed: false };
  const enrollment = readJson<{ pairs?: unknown[]; topics?: unknown[] }>(resolve(dataDir, 'e1-enrollment.json'));
  if (enrollment && Array.isArray(enrollment.pairs) && Array.isArray(enrollment.topics)) {
    e1Status = { enrolledPairs: enrollment.pairs.length, requiredPairs: E1_MIN_PAIRS, topics: enrollment.topics.length, executed: enrollment.pairs.length >= E1_MIN_PAIRS };
  }

  const model = buildDashboardModel({
    generatedAt,
    calibration,
    calibration24,
    calibrationDataset: calibration ? 'REAL dev.db（默认排除 virtual/admin；合成夹具另存 selftest/，不进此数字）' : 'dev.db',
    replay,
    lessonSummary,
    delayedQueue,
    retentionProbe,
    e1Status,
    selftestAvailable: existsSync(resolve(dataDir, 'selftest', 'pressure-calibration.selftest.json')),
  });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(resolve(dataDir, 'dashboard.html'), renderDashboardHtml(model) + '\n', 'utf8');
  writeFileSync(resolve(dataDir, 'dashboard.md'), renderDashboardMarkdown(model) + '\n', 'utf8');
  if (!args.quiet) {
    console.log(JSON.stringify({
      out: dataDir,
      calibration: calibration ? { status: calibration.gate.status, primaryN: calibration.gate.primaryN, horizon: calibration.horizonHours } : null,
      replaySessions: replay ? replay.sessions.length : 0,
      lessonSummary: lessonSummary ? { total: lessonSummary.total, byEvidenceMode: lessonSummary.byEvidenceMode } : null,
      delayedCandidates: delayedQueue ? delayedQueue.counts.candidates : null,
      retentionProbe,
    }, null, 2));
  }
  await prisma.$disconnect();
}

main().catch(async (err) => { console.error(err); try { await prisma.$disconnect(); } catch { /* ignore */ } process.exit(1); });
