/**
 * 记忆数据维护（单入口，默认 dry-run）：误解台账归并 / 痕迹去重 / KT 幽灵痕清理。
 *
 * 三条维护动作都只动 `memory_traces` 与 `misconception_ledger`，不跑 prompts、不发 LLM：
 * - `--mode=misconceptions`：按 (conceptKey, 归一 canonicalLabel) 归并误解台账重复行；
 * - `--mode=dedupe`：按 normalizeConceptKey(conceptKey) 合并「同一概念、不同名字」的痕迹；
 * - `--mode=kt-ghost`：删除 source='kt-estimate' 且 extractionCount=0 的占位痕迹。
 *
 * 安全边界：默认只统计、不写库；`--apply` 才动数据。kt-ghost 在删除前把待删行整行备份到
 * `outputs/kt-ghost-traces-<date>.json`（gitignored）。无标签且文本不同的误解行**不猜**。
 *
 * 用法：
 *   npx ts-node --transpile-only tools/ops/memory-maintenance.ts --mode=misconceptions [--name="[case] 3-6岁"] [--scope=virtual|all|user] [--limit=N] [--verbose] [--apply]
 *   npx ts-node --transpile-only tools/ops/memory-maintenance.ts --mode=dedupe [--apply]
 *   npx ts-node --transpile-only tools/ops/memory-maintenance.ts --mode=kt-ghost [--apply]
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import prisma from '../../src/config/database';
import { logger } from '../../src/utils/logger';
import {
  consolidateMisconceptions,
  type MisconceptionConsolidationPlan,
} from '../../src/services/learner/misconception-ledger.service';
import { normalizeConceptKey } from '../../src/services/memory/memory-trace.service';
import { KT_GHOST_TRACE_WHERE } from '../../src/services/memory/kt-ghost';

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

const MODES = ['misconceptions', 'dedupe', 'kt-ghost'] as const;
type Mode = (typeof MODES)[number];

// ── misconceptions ──────────────────────────────────────────────────────

interface MisconceptionArgs {
  scope: 'virtual' | 'all' | 'user';
  userId: string | null;
  name: string | null;
  apply: boolean;
  limit: number | null;
  verbose: boolean;
}

function parseMisconceptionArgs(): MisconceptionArgs {
  const out: MisconceptionArgs = { scope: 'virtual', userId: null, name: null, apply: false, limit: null, verbose: false };
  for (const raw of process.argv.slice(2)) {
    const [k, v] = raw.replace(/^--/, '').split('=');
    if (k === 'scope' && (v === 'virtual' || v === 'all' || v === 'user')) out.scope = v;
    if (k === 'user' && v) { out.userId = v.trim(); out.scope = 'user'; }
    if (k === 'name' && v) { out.name = v.trim(); out.scope = 'user'; }
    if (k === 'apply') out.apply = true;
    if (k === 'verbose') out.verbose = true;
    if (k === 'limit' && v && Number.isFinite(Number(v))) out.limit = Number(v);
  }
  return out;
}

async function resolveUserIds(args: MisconceptionArgs): Promise<string[]> {
  if (args.userId) return [args.userId];
  if (args.name) {
    const users = await prisma.users.findMany({ where: { name: { contains: args.name } }, select: { id: true, name: true } });
    for (const u of users) console.log(`  · ${u.name} (${u.id})`);
    if (users.length === 0) throw new Error(`找不到匹配 --name=${args.name} 的用户`);
    return users.map((u) => u.id);
  }
  // 按台账里实际有行的用户取（无行的用户不必进）
  const grouped = await prisma.misconception_ledger.groupBy({ by: ['userId'], _count: { _all: true } });
  const ids = grouped
    .filter((row) => (row._count?._all ?? 0) > 1)
    .map((row) => row.userId);
  if (args.scope === 'virtual') {
    const virtual = await prisma.users.findMany({
      where: { id: { in: ids }, isVirtualLearner: true },
      select: { id: true },
    });
    return virtual.map((u) => u.id);
  }
  return args.limit ? ids.slice(0, args.limit) : ids;
}

function printPlan(plan: MisconceptionConsolidationPlan, verbose: boolean): void {
  console.log(`  扫过 ${plan.scannedRows} 行 → 归并 ${plan.groups.length} 组，删除 ${plan.deletedCount} 行，`
    + `残留待语义判定 ${plan.ungroupedRows} 行`);
  for (const g of plan.groups) {
    const label = g.canonicalLabel ?? '（无标签，按归一文本）';
    console.log(`    [${g.byLabel ? '标签' : '文本'}] x${g.deletedRows.length + 1} → 「${label}」`
      + ` occurrence=${g.mergedFields.occurrenceCount} status=${g.mergedFields.status} concept=${g.conceptKey.slice(0, 24)}`);
    if (verbose) {
      for (const d of g.deletedRows) console.log(`        - 并入：${String(d.hypothesis).slice(0, 60)}`);
    }
  }
}

async function runMisconceptions(): Promise<void> {
  const args = parseMisconceptionArgs();
  const userIds = await resolveUserIds(args);
  console.log(`\n目标用户 ${userIds.length} 个｜模式=${args.apply ? 'APPLY（会改数据）' : 'DRY-RUN（只读）'}`);

  let totalDeleted = 0;
  let totalGroups = 0;
  for (const userId of userIds) {
    const user = await prisma.users.findUnique({ where: { id: userId }, select: { name: true } });
    console.log(`\n── ${user?.name ?? '?'} (${userId}) ──`);
    const plan = await consolidateMisconceptions(userId, { mode: args.apply ? 'apply' : 'observe' });
    if (!plan) { console.log('  （无台账行）'); continue; }
    printPlan(plan, args.verbose);
    totalDeleted += plan.deletedCount;
    totalGroups += plan.groups.length;
  }

  console.log(`\n合计：归并 ${totalGroups} 组，${args.apply ? '已删除' : '将删除'} ${totalDeleted} 行。`);
  if (!args.apply && totalDeleted > 0) console.log('这是 dry-run —— 加 --apply 才真正执行。');
}

// ── dedupe ──────────────────────────────────────────────────────────────

interface TraceRow {
  id: string;
  conceptKey: string;
  label: string | null;
  extractionCount: number;
  masteryScore: number;
  lastSeenAt: Date | null;
}

const lastSeenMs = (row: TraceRow) => (row.lastSeenAt ? new Date(row.lastSeenAt).getTime() : 0);

async function runDedupe(): Promise<void> {
  const dryRun = !hasFlag('apply');

  const rows = await prisma.memory_traces.findMany({
    select: { id: true, userId: true, conceptKey: true, label: true, extractionCount: true, masteryScore: true, lastSeenAt: true },
  });

  const byUser = new Map<string, TraceRow[]>();
  for (const row of rows as Array<TraceRow & { userId: string }>) {
    const list = byUser.get(row.userId) ?? [];
    list.push(row);
    byUser.set(row.userId, list);
  }

  let groups = 0;
  let deleted = 0;
  let renamed = 0;
  const samples: string[] = [];

  for (const [userId, list] of byUser) {
    const grouped = new Map<string, TraceRow[]>();
    for (const row of list) {
      const key = normalizeConceptKey(row.conceptKey);
      const bucket = grouped.get(key) ?? [];
      bucket.push(row);
      grouped.set(key, bucket);
    }

    for (const [key, bucket] of grouped) {
      const exact = bucket.find((row) => row.conceptKey === key);
      const winner = exact ?? bucket.slice().sort((a, b) =>
        (b.extractionCount - a.extractionCount)
        || (b.masteryScore - a.masteryScore)
        || (lastSeenMs(b) - lastSeenMs(a)))[0];
      const losers = bucket.filter((row) => row.id !== winner.id);
      if (losers.length === 0 && winner.conceptKey === key) continue;

      groups += 1;
      deleted += losers.length;
      if (winner.conceptKey !== key) renamed += 1;
      if (samples.length < 8) {
        samples.push(`${userId.slice(0, 8)} | ${bucket.length} 条 → 1 条「${key}」`);
      }
      if (dryRun) continue;

      if (winner.conceptKey !== key) {
        await prisma.memory_traces.update({
          where: { id: winner.id },
          data: { conceptKey: key, ...(winner.label ? {} : { label: winner.conceptKey }) },
        });
      } else if (!winner.label) {
        await prisma.memory_traces.update({
          where: { id: winner.id },
          data: { label: winner.conceptKey },
        });
      }
      if (losers.length > 0) {
        await prisma.memory_traces.deleteMany({ where: { id: { in: losers.map((row) => row.id) } } });
      }
    }
  }

  console.log(
    `[dedupe] mode=${dryRun ? 'dry-run（只统计，未写库）' : 'apply'}` +
    ` traces=${rows.length} 合并组=${groups} 删除重复=${deleted} 改键=${renamed}`
  );
  if (samples.length > 0) {
    console.log('[dedupe] 样例：');
    for (const line of samples) console.log(`  ${line}`);
  }
}

// ── kt-ghost ────────────────────────────────────────────────────────────

async function runKtGhost(): Promise<void> {
  const apply = hasFlag('apply');
  const rows = await prisma.memory_traces.findMany({
    where: KT_GHOST_TRACE_WHERE,
    select: {
      id: true,
      userId: true,
      conceptKey: true,
      masteryScore: true,
      stability: true,
      dueAt: true,
      createdAt: true,
    },
  });
  const byUser: Record<string, number> = {};
  for (const row of rows) byUser[row.userId] = (byUser[row.userId] || 0) + 1;

  console.log(JSON.stringify({
    mode: apply ? 'apply' : 'dry-run',
    ghosts: rows.length,
    byUser,
  }, null, 2));

  if (!apply || rows.length === 0) {
    console.log('[kt-ghost] dry-run 结束（加 --apply 删除）');
    return;
  }

  // 备份固定落到仓库根 outputs/（gitignored）；不随运行目录漂到 backend/outputs。
  const outDir = path.resolve(__dirname, '../../../outputs');
  fs.mkdirSync(outDir, { recursive: true });
  const backupFile = path.join(outDir, `kt-ghost-traces-${new Date().toISOString().slice(0, 10)}.json`);
  fs.writeFileSync(backupFile, JSON.stringify(rows, null, 2), 'utf8');

  const result = await prisma.memory_traces.deleteMany({
    where: KT_GHOST_TRACE_WHERE,
  });
  console.log(JSON.stringify({ deleted: result.count, attempted: rows.length, backupFile }, null, 2));
}

// ── dispatch ────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const mode = arg('mode') as Mode | null;
  if (!mode || !MODES.includes(mode)) {
    console.error(`用法：npx ts-node --transpile-only tools/ops/memory-maintenance.ts --mode=${MODES.join('|')} [--apply]`);
    console.error('  misconceptions 误解台账归并（默认 dry-run）');
    console.error('  dedupe         记忆痕迹去重（默认 dry-run）');
    console.error('  kt-ghost       清理 KT 占位痕迹（默认 dry-run）');
    process.exitCode = 1;
    return;
  }
  if (mode === 'misconceptions') return runMisconceptions();
  if (mode === 'dedupe') return runDedupe();
  return runKtGhost();
}

main()
  .catch((error) => {
    logger.error('记忆维护失败', { error: error instanceof Error ? error.message : String(error) });
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());