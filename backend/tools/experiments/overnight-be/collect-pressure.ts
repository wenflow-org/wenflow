/**
 * 压力校准数据采集 CLI（B1）——只读 dev DB，写 JSONL 到 data/。
 *
 * 用法（在 backend/ 下）：
 *   npx ts-node --transpile-only tools/experiments/overnight-be/collect-pressure.ts
 *   npx ts-node --transpile-only tools/experiments/overnight-be/collect-pressure.ts --exclude-user-ids=id1,id2 --out=data/hygiene
 * 参数：
 *   --out=DIR                 输出目录（默认 ./data，相对脚本目录）
 *   --salt=STR                伪名化 salt（默认 env OVERNIGHT_BE_SALT 或本地常量；非密钥）
 *   --now=ISO                 采集时点（默认当前时间；可复现）
 *   --horizons=24,72          结局窗口（默认 24,72）
 *   --sources=a,b             允许的 learning_state metadata.source（默认 teaching-wrapup）
 *   --include-virtual         纳入虚拟学习者（默认排除）
 *   --exclude-user-ids=a,b    运维显式排除的账号（不写死；只影响本次运行）
 *   --self-reports=PATH       可选自评 JSONL（pressure-self-report/v1）
 *   --quiet
 *
 * 只读：不写数据库、不发 LLM、不改状态。
 */
import 'dotenv/config';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import prisma from '../../../src/config/database';
import { collectPressureDataset, normalizeSelfReportRow, DEFAULT_COLLECT_SALT, type RawPressureSelfReportRow } from './pressure-collect';
import { DEFAULT_HORIZONS_HOURS, saltFingerprint } from './pressure-schema';

interface Args {
  out: string;
  salt: string;
  now: string | null;
  horizons: number[];
  sources: string[];
  includeVirtual: boolean;
  excludeUserIds: string[];
  selfReports: string | null;
  quiet: boolean;
}

function parseArgs(argv: string[]): Args {
  const scriptDir = __dirname;
  const args: Args = {
    out: resolve(scriptDir, 'data'),
    salt: process.env.OVERNIGHT_BE_SALT || DEFAULT_COLLECT_SALT,
    now: null,
    horizons: [...DEFAULT_HORIZONS_HOURS],
    sources: ['teaching-wrapup'],
    includeVirtual: false,
    excludeUserIds: [],
    selfReports: null,
    quiet: false,
  };
  for (const raw of argv) {
    if (raw === '--include-virtual') { args.includeVirtual = true; continue; }
    if (raw === '--quiet') { args.quiet = true; continue; }
    const eq = raw.indexOf('=');
    if (eq < 0 || !raw.startsWith('--')) throw new Error(`未知参数：${raw}`);
    const key = raw.slice(2, eq);
    const value = raw.slice(eq + 1);
    if (key === 'out') args.out = resolve(process.cwd(), value);
    else if (key === 'salt') args.salt = value;
    else if (key === 'now') args.now = value;
    else if (key === 'horizons') args.horizons = value.split(',').map((v) => Number(v.trim())).filter((n) => Number.isFinite(n) && n > 0);
    else if (key === 'sources') args.sources = value.split(',').map((v) => v.trim()).filter(Boolean);
    else if (key === 'exclude-user-ids') args.excludeUserIds = value.split(',').map((v) => v.trim()).filter(Boolean);
    else if (key === 'self-reports') args.selfReports = resolve(process.cwd(), value);
    else throw new Error(`未知参数：${raw}`);
  }
  if (args.horizons.length === 0) throw new Error('--horizons 不能为空');
  if (args.sources.length === 0) throw new Error('--sources 不能为空');
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const now = args.now ? new Date(args.now) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error('--now 不是合法 ISO 时间');

  const [users, metrics, sessions] = await Promise.all([
    prisma.users.findMany({
      select: { id: true, isVirtualLearner: true, isAdmin: true, deletedAt: true },
      orderBy: { id: 'asc' },
    }),
    prisma.learning_metrics.findMany({
      where: { metricType: 'learning_state' },
      select: {
        id: true, userId: true, pathId: true, metricType: true, lss: true, ktl: true, lf: true, lsb: true,
        committed: true, synthetic: true, metricVersion: true, sourceKey: true, metadata: true, calculatedAt: true,
      },
      orderBy: [{ calculatedAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.teaching_sessions.findMany({
      select: { id: true, userId: true, learningPathId: true, taskId: true, status: true, startTime: true, endTime: true, wrapup: true },
      orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
    }),
  ]);

  let selfReports: RawPressureSelfReportRow[] = [];
  let selfReportErrors: number = 0;
  if (args.selfReports) {
    if (!existsSync(args.selfReports)) throw new Error(`自评文件不存在：${args.selfReports}`);
    const lines = readFileSync(args.selfReports, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      try {
        const normalized = normalizeSelfReportRow(JSON.parse(line));
        if (normalized.report) selfReports.push(normalized.report);
        else selfReportErrors += 1;
      } catch {
        selfReportErrors += 1;
      }
    }
  }

  const dataset = collectPressureDataset(
    { users, metrics, sessions, selfReports },
    { salt: args.salt, now, horizons: args.horizons, sources: args.sources, includeVirtual: args.includeVirtual, excludeUserIds: args.excludeUserIds },
  );

  mkdirSync(args.out, { recursive: true });
  const jsonl = (rows: unknown[]): string => rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
  writeFileSync(resolve(args.out, 'pressure-snapshots.jsonl'), jsonl(dataset.snapshots), 'utf8');
  writeFileSync(resolve(args.out, 'pressure-outcomes.jsonl'), jsonl(dataset.outcomes), 'utf8');
  const manifest = {
    generatedAt: now.toISOString(),
    script: 'tools/experiments/overnight-be/collect-pressure.ts',
    schema: { snapshot: 'pressure-snapshot/v1', outcome: 'pressure-outcome/v1' },
    privacy: 'learner/path/session/evidence ids are HMAC-pseudonymized; no raw ids, e-mails, or free text stored.',
    saltFingerprint: saltFingerprint(args.salt),
    options: {
      horizons: args.horizons,
      sources: args.sources,
      includeVirtual: args.includeVirtual,
      excludedUserCount: args.excludeUserIds.length,
      excludedUserKeys: dataset.stats.excludedUserKeys,
      selfReportsProvided: Boolean(args.selfReports),
      selfReportErrors,
    },
    stats: dataset.stats,
    caveats: [
      '只读采集：未写数据库；未发 LLM；未改变任何公式/阈值。',
      'trajectory 是行为代理：noFollowupSession = 窗口内未新开 teaching_session；不等于「放弃」的语义结论。',
      '卡顿/求助 无可靠结构化字段：不自动派生（避免用文本/关键词猜语义）；仅可选自评。',
      '窗口未闭合的结局 quality.usable=false，评估时不计入（不作删失偏倚的阴性）。',
      args.includeVirtual ? '本次包含虚拟学习者（不能作为人类校准证据）。' : '默认排除虚拟学习者。',
    ],
  };
  writeFileSync(resolve(args.out, 'pressure-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  if (!args.quiet) {
    console.log(JSON.stringify({ out: args.out, stats: dataset.stats, manifest: 'pressure-manifest.json' }, null, 2));
  }
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  try { await prisma.$disconnect(); } catch { /* ignore */ }
  process.exit(1);
});
