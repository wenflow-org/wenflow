/**
 * 受控批量重跑 path-kc-mapping（仅用于样本评测）。
 *
 * 安全边界：
 * - 只处理 --ids 文件里列出的 pathId（硬上限 100 条），不扫描全库；
 * - 默认只允许虚拟学习者且 memory_traces=0 的路径（--allow-real 可放开虚拟限制）；
 * - 每个 path 只跑一次；--log 中已记录 succeeded 的 path 自动跳过（可断点续跑）；
 * - 单条 10 分钟超时（超时只记日志，不阻塞队列）。
 *
 * 用法：
 *   npx ts-node --transpile-only src/scripts/run-kc-retry-sample.ts \
 *     --ids D:/.../sample-50-ids.txt --log D:/.../kc-retry-run.jsonl --concurrency 3
 */
import 'dotenv/config';
import fs from 'node:fs';
import prisma from '../config/database';
import { retryPathKcMapping } from '../services/learning/generation/kc-retry';

interface Args {
  ids: string;
  log: string;
  concurrency: number;
  only?: string;
  allowReal: boolean;
  dry: boolean;
}

function parseArgs(argv: string[]): Args {
  const out: Args = { ids: '', log: '', concurrency: 2, allowReal: false, dry: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--ids') out.ids = argv[++i] ?? '';
    else if (a === '--log') out.log = argv[++i] ?? '';
    else if (a === '--concurrency') out.concurrency = Math.max(1, Math.min(6, Number(argv[++i]) || 2));
    else if (a === '--only') out.only = argv[++i];
    else if (a === '--allow-real') out.allowReal = true;
    else if (a === '--dry') out.dry = true;
  }
  if (!out.ids || !out.log) throw new Error('需要 --ids <file> 与 --log <jsonl>');
  if (out.concurrency > 4) throw new Error('并发上限 4（避免上游限流与 SQLite 写竞争）');
  return out;
}

function readDone(logFile: string): Set<string> {
  const done = new Set<string>();
  if (!fs.existsSync(logFile)) return done;
  for (const line of fs.readFileSync(logFile, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row.status === 'ok' || row.status === 'degraded') done.add(row.pathId);
    } catch {
      /* 忽略半行 */
    }
  }
  return done;
}

function appendLog(logFile: string, row: Record<string, unknown>): void {
  fs.appendFileSync(logFile, `${JSON.stringify(row)}\n`, 'utf8');
}

const TIMEOUT_MS = 10 * 60 * 1000;

async function runOne(pathId: string): Promise<void> {
  const path = await prisma.learning_paths.findUnique({
    where: { id: pathId },
    select: {
      id: true,
      userId: true,
      title: true,
      updatedAt: true,
      users: { select: { isVirtualLearner: true } },
    },
  });
  if (!path) {
    appendLog(args.log, { pathId, status: 'missing', at: new Date().toISOString() });
    return;
  }
  const traces = await prisma.memory_traces.count({ where: { pathId } });
  if (!args.allowReal && !path.users?.isVirtualLearner) {
    appendLog(args.log, { pathId, status: 'skipped', reason: 'real-learner', at: new Date().toISOString() });
    return;
  }
  if (traces > 0) {
    appendLog(args.log, { pathId, status: 'skipped', reason: `traces=${traces}`, at: new Date().toISOString() });
    return;
  }

  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      retryPathKcMapping({ pathId, userId: path.userId }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timeout after ${TIMEOUT_MS / 60000}min`)), TIMEOUT_MS);
      }),
    ]);
    appendLog(args.log, {
      pathId, status: 'ok', title: path.title, ms: Date.now() - started,
      kcCount: result.kcCount, taskLinkCount: result.taskLinkCount, kcStatus: result.status,
      at: new Date().toISOString(),
    });
    console.log(`[ok] ${pathId} ${Date.now() - started}ms kc=${result.kcCount} links=${result.taskLinkCount}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    appendLog(args.log, {
      pathId, status: message.startsWith('timeout') ? 'timeout' : 'error', reason: message.slice(0, 500),
      ms: Date.now() - started, title: path.title, at: new Date().toISOString(),
    });
    console.warn(`[${message.startsWith('timeout') ? 'timeout' : 'error'}] ${pathId} ${message.slice(0, 200)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function main(): Promise<void> {
  const all = fs.readFileSync(args.ids, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (all.length > 100) throw new Error(`ids 文件超过 100 条上限（${all.length}）`);
  const done = readDone(args.log);
  let queue = all.filter((id) => !done.has(id));
  if (args.only) queue = queue.filter((id) => id === args.only);
  console.log(`[kc-retry-sample] total=${all.length} done=${done.size} queue=${queue.length} concurrency=${args.concurrency} dry=${args.dry}`);
  if (args.dry) {
    for (const id of queue) console.log(`  would run ${id}`);
    return;
  }
  let cursor = 0;
  let finished = 0;
  const total = queue.length;
  const worker = async () => {
    while (cursor < queue.length) {
      const idx = cursor;
      cursor += 1;
      const id = queue[idx];
      finished += 1;
      console.log(`[${finished}/${total}] start ${id}`);
      await runOne(id);
    }
  };
  await Promise.all(Array.from({ length: Math.min(args.concurrency, total) }, () => worker()));
  const ok = readDone(args.log);
  console.log(`[kc-retry-sample] finished. ok/degraded=${ok.size}/${all.length}`);
}

const args = parseArgs(process.argv.slice(2));
main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
