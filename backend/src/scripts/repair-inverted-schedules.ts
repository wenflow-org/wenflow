/* eslint-disable no-console -- 一次性数据修复 CLI（默认 dry-run） */
/**
 * 修复 `memory_traces` 里「排期早于上次回顾」的倒挂行（2026-12-05）。
 *
 * 背景（学习状态 → 记忆与调度 走查 P0-1）：
 *   写入侧 preserveDueAt（18 号报告 N5）在「普通课不传 fsrsGrade」时把旧 dueAt 原样保留，
 *   但 update 分支**无条件**推进 lastSeenAt。于是只要某次回顾发生在旧排期之后，
 *   库里就会留下 `dueAt < lastSeenAt`，界面读成
 *   「2 次 · 最近 5 天前」+「已逾期 8 天」+「记忆强度 88%」三条互相打架。
 *
 *   写入侧已由 `recordExtraction` 的 staleSchedule 不变量堵住（新写入不再产生）；
 *   本脚本只处理**历史遗留**：把这些行的 dueAt 按当前稳定性重排（interval = I(R,S)），
 *   锚点取该行的 lastSeenAt，保证 `dueAt >= lastSeenAt + 1 天`。
 *
 * 纪律：
 * - **默认 dry-run**，只打印将改动的行与新旧值；必须显式 `--apply` 才写库。
 * - 只动 `dueAt` 一列，不碰 FSRS 状态四元组、不碰掌握度、不碰 lastSeenAt。
 * - 与 fsrsSchedule 同一条间隔公式（复用 fsrsIntervalDaysForStability），
 *   绝不退回 legacy 的 ~1 天（N5 禁止把 FSRS 长间隔压回 1 天）。
 *
 * 用法：
 *   npx ts-node src/scripts/repair-inverted-schedules.ts              # 只看
 *   npx ts-node src/scripts/repair-inverted-schedules.ts --apply      # 真写
 *   npx ts-node src/scripts/repair-inverted-schedules.ts --user <id>  # 只修某个学习者
 */
import prisma from '../config/database';
import { fsrsIntervalDaysForStability } from '../services/memory/fsrs';

const DAY_MS = 24 * 60 * 60 * 1000;

interface InvertedRow {
  id: string;
  userId: string;
  label: string | null;
  conceptKey: string;
  dueAt: Date | number | null;
  lastSeenAt: Date | number | null;
  fsrsStability: number | null;
  source: string | null;
}

function toMs(value: Date | number | null | undefined): number | null {
  if (value == null) return null;
  const ms = value instanceof Date ? value.getTime() : Number(value);
  return Number.isFinite(ms) ? ms : null;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const userIdx = argv.indexOf('--user');
  const userIdFilter = userIdx >= 0 ? argv[userIdx + 1] : undefined;

  const rows = (await prisma.memory_traces.findMany({
    where: {
      dueAt: { not: null },
      lastSeenAt: { not: null },
      ...(userIdFilter ? { userId: userIdFilter } : {}),
    },
    select: {
      id: true, userId: true, label: true, conceptKey: true,
      dueAt: true, lastSeenAt: true, fsrsStability: true, source: true,
    },
  })) as InvertedRow[];

  const inverted = rows
    .map((row) => {
      const dueMs = toMs(row.dueAt);
      const seenMs = toMs(row.lastSeenAt);
      if (dueMs == null || seenMs == null || dueMs >= seenMs) return null;
      return { row, dueMs, seenMs };
    })
    .filter((x): x is { row: InvertedRow; dueMs: number; seenMs: number } => x !== null);

  console.log(`[repair-inverted] 扫描 ${rows.length} 条痕迹，倒挂（dueAt < lastSeenAt）${inverted.length} 条`);
  if (inverted.length === 0) return;

  let applied = 0;
  let skipped = 0;
  for (const { row, dueMs, seenMs } of inverted) {
    // 没有 FSRS 稳定性的行不猜排期：它们由 legacy 间隔管，留给下一次真实复习覆盖。
    if (row.fsrsStability == null) {
      console.log(`  SKIP  「${(row.label || row.conceptKey).slice(0, 24)}」 无 fsrsStability，不重排`);
      skipped += 1;
      continue;
    }
    const intervalDays = fsrsIntervalDaysForStability(row.fsrsStability);
    const nextDue = new Date(seenMs + intervalDays * DAY_MS);
    console.log(
      `  ${apply ? 'FIX ' : 'DRY '} 「${(row.label || row.conceptKey).slice(0, 24)}」 ` +
      `due ${new Date(dueMs).toISOString().slice(0, 10)} → ${nextDue.toISOString().slice(0, 10)} ` +
      `（滞后 ${((seenMs - dueMs) / DAY_MS).toFixed(1)} 天，stability=${row.fsrsStability}）`
    );
    if (!apply) continue;
    await prisma.memory_traces.update({ where: { id: row.id }, data: { dueAt: nextDue } });
    applied += 1;
  }

  if (!apply) {
    console.log('\nDRY-RUN：未写库。确认无误后加 --apply 执行。');
    return;
  }
  console.log(`\n[repair-inverted] 已修复 ${applied} 条，跳过 ${skipped} 条`);
}

main()
  .catch((error) => {
    console.error('[repair-inverted] 失败：', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
