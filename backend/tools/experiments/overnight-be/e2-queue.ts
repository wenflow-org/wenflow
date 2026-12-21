/**
 * E2 CLI：从 dev DB 的 transfer:evidence 显式字段构建 7 天延迟迁移验证队列（只读）。
 * 用法：npx ts-node --transpile-only tools/experiments/overnight-be/e2-queue.ts [--out=DIR] [--now=ISO] [--salt=...] [--exclude-user-ids=a,b]
 * 输出：data/e2-queue.json + data/e2-queue-manifest.json（不含原始 userId）。
 */
import 'dotenv/config';
import { createHmac } from 'crypto';
import { mkdirSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import prisma from '../../../src/config/database';
import { buildSevenDayDelayedQueue, type RawVerificationEvidenceRow } from './delayed-verification';
import { DEFAULT_COLLECT_SALT } from './pressure-collect';
import { saltFingerprint } from './pressure-schema';

interface Args { out: string; now: string | null; salt: string; excludeUserIds: string[]; quiet: boolean }

function parseArgs(argv: string[]): Args {
  const args: Args = { out: resolve(__dirname, 'data'), now: null, salt: process.env.OVERNIGHT_BE_SALT || DEFAULT_COLLECT_SALT, excludeUserIds: [], quiet: false };
  for (const raw of argv) {
    if (raw === '--quiet') { args.quiet = true; continue; }
    const eq = raw.indexOf('=');
    if (eq < 0 || !raw.startsWith('--')) throw new Error(`未知参数：${raw}`);
    const key = raw.slice(2, eq);
    const value = raw.slice(eq + 1);
    if (key === 'out') args.out = resolve(process.cwd(), value);
    else if (key === 'now') args.now = value;
    else if (key === 'salt') args.salt = value;
    else if (key === 'exclude-user-ids') args.excludeUserIds = value.split(',').map((v) => v.trim()).filter(Boolean);
    else throw new Error(`未知参数：${raw}`);
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const now = args.now ? new Date(args.now) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error('--now 非法');
  const excluded = new Set(args.excludeUserIds);
  const users = await prisma.users.findMany({ select: { id: true, isAdmin: true, isVirtualLearner: true, deletedAt: true } });
  const eligible = new Set(users.filter((u) => !u.isAdmin && !u.isVirtualLearner && u.deletedAt === null && !excluded.has(u.id)).map((u) => u.id));
  const rows = await prisma.learner_evidence.findMany({
    where: { evidenceType: 'transfer:evidence' },
    select: { id: true, userId: true, pathId: true, evidenceType: true, occurredAt: true, payload: true },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
  });
  const scoped: RawVerificationEvidenceRow[] = rows.filter((r) => eligible.has(r.userId));
  const queue = buildSevenDayDelayedQueue(scoped, { now, salt: args.salt });
  mkdirSync(args.out, { recursive: true });
  writeFileSync(resolve(args.out, 'e2-queue.json'), JSON.stringify(queue, null, 2) + '\n', 'utf8');
  const manifest = {
    generatedAt: now.toISOString(),
    script: 'tools/experiments/overnight-be/e2-queue.ts',
    saltFingerprint: saltFingerprint(args.salt),
    source: 'learner_evidence where evidenceType=transfer:evidence',
    transferEvidenceRowsTotal: rows.length,
    transferEvidenceRowsScoped: scoped.length,
    excludedUserCount: users.length - eligible.size,
    skippedVirtualOrAdminOrDeleted: rows.length - rows.filter((r) => eligible.has(r.userId)).length,
    excludedUserKeys: args.excludeUserIds.map((id) => createHmac('sha256', args.salt).update(`learner|${id}`).digest('hex').slice(0, 16)),
    criteria: queue.criteria,
    caveats: [
      '队列仅依据显式字段（independent/correct/status/truthCardSourceStatus），不做文本语义判断。',
      '仅生成 pending 队列，不写库、不写回掌握；回写口径见 C6/C3。',
      '当前 dev DB 中的 transfer:evidence 可能仅来自受控演示账号：不要当作真人验证证据。',
    ],
  };
  writeFileSync(resolve(args.out, 'e2-queue-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  if (!args.quiet) console.log(JSON.stringify({ out: args.out, counts: queue.counts, buckets: queue.candidates.map((c) => ({ candidateId: c.candidateId, conceptKey: c.conceptKey, bucket: c.bucket, dueAt: c.dueAt })) }, null, 2));
  await prisma.$disconnect();
}

main().catch(async (err) => { console.error(err); try { await prisma.$disconnect(); } catch { /* ignore */ } process.exit(1); });
