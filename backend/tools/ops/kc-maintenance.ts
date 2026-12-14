/* eslint-disable @typescript-eslint/no-explicit-any -- KC 标注载荷形状内在动态（对齐 kc-annotation-refresh 先例） */
/* eslint-disable no-console -- 运维 CLI：进度与统计走 stdout */
/**
 * KC 数据维护（单入口）：重标注既有路径 / 受控批量重跑 path-kc-mapping。
 *
 * - `--mode=annotation`：用**当前已发布**的 path-kc-mapping 契约重跑既有路径的 `kcAnnotation`。
 *   ⚠️ 身份断裂风险：新旧 KC 名同名交集可能为 0，物化会生成新 conceptId，而旧 `memory_traces`
 *   仍指向旧 id → 默认拒绝重跑有痕迹的路径（要跑得显式给 `--allow-orphan-traces`），且默认 dry-run。
 * - `--mode=retry-sample`：受控批量重跑（仅样本评测）。只处理 `--ids` 文件里的 pathId（上限 100），
 *   默认只允许虚拟学习者且 `memory_traces=0` 的路径；`--log` 里已 succeeded 的自动跳过（可断点续跑）；
 *   单条 10 分钟超时。
 *
 * 用法：
 *   npx ts-node --transpile-only tools/ops/kc-maintenance.ts --mode=annotation --scope=safe [--apply]
 *   npx ts-node --transpile-only tools/ops/kc-maintenance.ts --mode=annotation --path=lp_xxx --apply
 *   npx ts-node --transpile-only tools/ops/kc-maintenance.ts --mode=retry-sample \
 *     --ids sample-50-ids.txt --log kc-retry-run.jsonl --concurrency 3
 */
import 'dotenv/config';
import fs from 'node:fs';
import prisma from '../../src/config/database';
import { mapAndPersistKcAnnotation, type KcAnnotation } from '../../src/services/learning/generation/kc-annotation';
import { retryPathKcMapping } from '../../src/services/learning/generation/kc-retry';

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

const MODES = ['annotation', 'retry-sample'] as const;
type Mode = (typeof MODES)[number];

// ── annotation ──────────────────────────────────────────────────────────

interface AnnotationArgs { path: string | null; scope: 'safe' | 'all'; apply: boolean; allowOrphan: boolean; limit: number | null }

function parseAnnotationArgs(): AnnotationArgs {
  const out: AnnotationArgs = { path: null, scope: 'safe', apply: false, allowOrphan: false, limit: null };
  for (const raw of process.argv.slice(2)) {
    const [k, v] = raw.replace(/^--/, '').split('=');
    if (k === 'path' && v) out.path = v.trim();
    if (k === 'scope' && (v === 'safe' || v === 'all')) out.scope = v;
    if (k === 'apply') out.apply = true;
    if (k === 'allow-orphan-traces') out.allowOrphan = true;
    if (k === 'limit' && v && Number.isFinite(Number(v))) out.limit = Number(v);
  }
  return out;
}

const KC_JOIN = /(并|且|和|还|同时)(?!.*区分)/;
const kcNamesOf = (ann: any): string[] => {
  const nameOf = new Map<string, string>();
  for (const n of ann?.kcGraph?.nodes || []) nameOf.set(String(n.kcId), String(n.name ?? ''));
  const out: string[] = [];
  for (const g of Array.isArray(ann?.conceptKcs) ? ann.conceptKcs : []) {
    for (const k of g?.kcs || []) out.push(String(k?.name ?? nameOf.get(String(k?.kcId)) ?? '?'));
  }
  return out.filter((n) => n && n !== '?');
};
const stat = (names: string[]) => {
  const lens = names.map((n) => n.length).sort((a, b) => a - b);
  return {
    n: names.length,
    median: lens.length ? lens[Math.floor(lens.length / 2)] : 0,
    max: lens.length ? lens[lens.length - 1] : 0,
    over12: names.filter((n) => n.length > 12).length,
    joined: names.filter((n) => KC_JOIN.test(n)).length,
  };
};

async function refreshOne(path: { id: string; userId: string; title: string | null; aiPromptTemplate: string | null }, args: AnnotationArgs) {
  const template = JSON.parse(path.aiPromptTemplate || '{}');
  const oldNames = kcNamesOf(template?.kcAnnotation);

  const milestones = await prisma.milestones.findMany({
    where: { learningPathId: path.id }, orderBy: { order: 'asc' },
    select: { stageNumber: true, title: true, coreConceptName: true, description: true, goal: true },
  });
  const subtasks = await prisma.subtasks.findMany({
    where: { milestones: { learningPathId: path.id } }, orderBy: { order: 'asc' },
    select: { title: true, taskType: true, linkedConceptName: true, knowledgeType: true, cognitiveLevel: true },
  });

  let captured: KcAnnotation | null = null;
  // 物化只 upsert、不清旧边（concept-graph.service 无 delete 步骤）：同一路径重跑会与新标注
  // **叠加**，留下指向旧 KCs 的孤儿边。故刷新前先做**路径内**清边，再重物化。
  const staleEdges = await prisma.concept_edges.count({ where: { userId: path.userId, pathId: path.id } });
  let cleared = 0;
  if (args.apply && staleEdges > 0) {
    const del = await prisma.concept_edges.deleteMany({ where: { userId: path.userId, pathId: path.id } });
    cleared = del.count;
  }
  const result = await mapAndPersistKcAnnotation({
    pathId: path.id,
    userId: path.userId,
    template,
    milestones: milestones.map((m) => ({
      stageNumber: m.stageNumber ?? 0, title: m.title,
      coreConcept: m.coreConceptName, description: m.description, goal: m.goal,
    })),
    subtasks: subtasks.map((t) => ({
      title: t.title, type: t.taskType ?? undefined,
      linkedConcept: t.linkedConceptName, knowledgeType: t.knowledgeType, cognitiveLevel: t.cognitiveLevel,
    })),
    // dry-run：拦住落库与物化，只取模型输出
    ...(args.apply ? {} : {
      persist: async (_id: string, ann: KcAnnotation) => { captured = ann; },
      materialize: async () => ({ prerequisite: 0, partOf: 0, prerequisiteConcept: 0, nodes: 0, skipped: true } as never),
    }),
  });
  const newNames = kcNamesOf(args.apply ? (result ?? null) : captured);
  const a = stat(oldNames); const b = stat(newNames);
  const overlap = oldNames.filter((n) => newNames.includes(n)).length;
  console.log(`\n${path.id}  ${String(path.title ?? '').slice(0, 24)}`);
  console.log(`  旧: KC=${a.n} 中位=${a.median} 最长=${a.max} >12字=${a.over12} 含并列=${a.joined}`);
  console.log(`  新: KC=${b.n} 中位=${b.median} 最长=${b.max} >12字=${b.over12} 含并列=${b.joined}  | 与旧同名交集=${overlap}`);
  console.log(`  ${args.apply ? '已落库+物化' : 'DRY-RUN（未写）'}｜路径内旧边 ${staleEdges} 条，本次清掉 ${cleared} 条`);
}

async function runAnnotation(): Promise<void> {
  const args = parseAnnotationArgs();
  console.log(`模式=${args.apply ? 'APPLY（写库+物化）' : 'DRY-RUN（只调模型）'}`);

  let paths = await prisma.learning_paths.findMany({
    where: { aiPromptTemplate: { contains: 'kcAnnotation' }, ...(args.path ? { id: args.path } : {}) },
    select: { id: true, userId: true, title: true, aiPromptTemplate: true },
    orderBy: { updatedAt: 'desc' },
  });
  paths = paths.filter((p) => {
    try { return !!JSON.parse(p.aiPromptTemplate || '{}')?.kcAnnotation; } catch { return false; }
  });

  // 痕迹闸门：有痕迹的路径默认不重跑（会孤儿化 master 展示）
  const withTraces: typeof paths = [];
  const target: typeof paths = [];
  for (const p of paths) {
    const t = await prisma.memory_traces.count({ where: { userId: p.userId, pathId: p.id } });
    if (t > 0) withTraces.push(p); else target.push(p);
  }
  console.log(`候选 ${paths.length} 条：无痕迹 ${target.length}，有痕迹 ${withTraces.length}`);
  if (withTraces.length) {
    console.log(`  ${args.allowOrphan ? '⚠️ 已允许' : '⏭ 跳过'}有痕迹的 ${withTraces.length} 条（重跑会打断「痕迹→图节点」join）`);
  }
  let runList = args.scope === 'all' && args.allowOrphan ? [...target, ...withTraces] : target;
  if (args.limit) runList = runList.slice(0, args.limit);
  if (runList.length === 0) { console.log('没有可跑的路径。'); return; }

  for (const p of runList) await refreshOne(p, args);
  console.log(`\n合计处理 ${runList.length} 条。${args.apply ? '' : ' 加 --apply 才落库。'}`);
}

// ── retry-sample ────────────────────────────────────────────────────────

interface RetryArgs {
  ids: string;
  log: string;
  concurrency: number;
  only?: string;
  allowReal: boolean;
  dry: boolean;
}

function parseRetryArgs(argv: string[]): RetryArgs {
  const out: RetryArgs = { ids: '', log: '', concurrency: 2, allowReal: false, dry: false };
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

async function runOne(args: RetryArgs, pathId: string): Promise<void> {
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

async function runRetrySample(): Promise<void> {
  const args = parseRetryArgs(process.argv.slice(2));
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
      await runOne(args, id);
    }
  };
  await Promise.all(Array.from({ length: Math.min(args.concurrency, total) }, () => worker()));
  const ok = readDone(args.log);
  console.log(`[kc-retry-sample] finished. ok/degraded=${ok.size}/${all.length}`);
}

// ── dispatch ────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const mode = arg('mode') as Mode | null;
  if (!mode || !MODES.includes(mode)) {
    console.error(`用法：npx ts-node --transpile-only tools/ops/kc-maintenance.ts --mode=${MODES.join('|')}`);
    console.error('  annotation   用当前契约重标注既有路径（默认 dry-run，默认跳过有痕迹路径）');
    console.error('  retry-sample 受控批量重跑 path-kc-mapping（需 --ids 与 --log）');
    process.exitCode = 1;
    return;
  }
  if (mode === 'annotation') return runAnnotation();
  return runRetrySample();
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());