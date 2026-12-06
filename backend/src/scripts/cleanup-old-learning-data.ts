/**
 * 旧学习数据清理（2026-12-05 路径/课堂解耦改造收尾）。
 *
 * 背景：本轮改造换掉了路径排程、学时口径与课堂推进留痕；改造前生成的路径、课次与
 * 派生学习者状态不再代表当前管线，保留只会让「库里数据 vs 新生成」两套口径混用。
 * 用户明确「旧的数据可以清理不保留」，因此按时间线整体清掉改造前的学习产物。
 *
 * 清理范围（只动学习产物，**不动**账号 / 配置 / 提示词 / 资料文件）：
 *   - learning_paths（级联 milestones / subtasks / path_generation_runs / stage_items）
 *   - teaching_sessions（级联 messages / events / operations / finalization / observations）
 *   - 由旧管线派生的学习者状态：learner_evidence、memory_traces、misconception_ledger、
 *     learner_projections、prediction_records、learning_metrics
 *   - goal_conversations（旧目标对话）
 *   - virtual_sessions（级联日志；虚拟学习者档案保留）
 *   - concept_edges.scope='path' 中指向被删路径的边
 *
 * 不改的概念层：concepts / concept_aliases / scope='user' 的概念边——它们是用户级
 * 身份与先修图，跨路径复用，删了会让新路径的 KC 解析断链。
 *
 * 安全阀：
 *   - 默认 dry-run，只有 `--apply` 才写；
 *   - `CLEANUP_CUTOFF` 可覆盖默认截止时间（ISO；默认 2026-12-05T00:00:00Z，即改造当日零点）；
 *   - 删除前打印各表命中行数，删除后复核「保留集」仍在（截止时间后的路径/课次）。
 *
 * 用法：
 *   npx ts-node --transpile-only src/scripts/cleanup-old-learning-data.ts            # 预演
 *   npx ts-node --transpile-only src/scripts/cleanup-old-learning-data.ts --apply    # 执行
 */
import 'dotenv/config';
import prisma from '../config/database';

const CUTOFF = new Date(process.env.CLEANUP_CUTOFF || '2026-12-05T00:00:00Z');
const APPLY = process.argv.includes('--apply');
const BATCH = 500;

function chunk<T>(rows: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

async function deleteByIds<T extends { id: string }>(
  label: string,
  rows: T[],
  del: (ids: string[]) => Promise<{ count: number }>,
): Promise<number> {
  let deleted = 0;
  for (const batch of chunk(rows.map((r) => r.id), BATCH)) {
    const res = await del(batch);
    deleted += res.count;
  }
  console.log(`  ${label}: 待删 ${rows.length} 行，已删 ${deleted} 行`);
  return deleted;
}

async function main() {
  console.log(`=== 旧学习数据清理 ${APPLY ? '（APPLY）' : '（dry-run）'} ===`);
  console.log(`截止时间：${CUTOFF.toISOString()} 之前的行视为旧数据\n`);

  const oldPaths = await prisma.learning_paths.findMany({
    where: { createdAt: { lt: CUTOFF } },
    select: { id: true },
  });
  const oldSessions = await prisma.teaching_sessions.findMany({
    where: { startTime: { lt: CUTOFF } },
    select: { id: true },
  });
  const oldVirtualSessions = await prisma.virtual_sessions.findMany({
    where: { createdAt: { lt: CUTOFF } },
    select: { id: true },
  });
  const oldConversations = await prisma.goal_conversations.findMany({
    where: { createdAt: { lt: CUTOFF } },
    select: { id: true },
  });
  const oldEvidence = await prisma.learner_evidence.findMany({
    where: { occurredAt: { lt: CUTOFF } },
    select: { id: true },
  });
  const oldTraces = await prisma.memory_traces.findMany({
    where: { OR: [{ lastSeenAt: { lt: CUTOFF } }, { lastSeenAt: null }] },
    select: { id: true },
  });
  const oldMisconceptions = await prisma.misconception_ledger.findMany({
    where: { lastSeenAt: { lt: CUTOFF } },
    select: { id: true },
  });
  const oldProjections = await prisma.learner_projections.findMany({
    where: { generatedAt: { lt: CUTOFF } },
    select: { id: true },
  });
  const oldPredictions = await prisma.prediction_records.findMany({
    where: { createdAt: { lt: CUTOFF } },
    select: { id: true },
  });
  const oldMetrics = await prisma.learning_metrics.findMany({
    where: { recordedAt: { lt: CUTOFF } },
    select: { id: true },
  });
  const pathIds = oldPaths.map((p) => p.id);
  const oldPathEdges = pathIds.length
    ? await prisma.concept_edges.findMany({
        where: { scope: 'path', pathId: { in: pathIds } },
        select: { id: true },
      })
    : [];

  console.log('命中行数：');
  console.log(`  learning_paths=${oldPaths.length} teaching_sessions=${oldSessions.length} ` +
    `virtual_sessions=${oldVirtualSessions.length} goal_conversations=${oldConversations.length}`);
  console.log(`  learner_evidence=${oldEvidence.length} memory_traces=${oldTraces.length} ` +
    `misconception_ledger=${oldMisconceptions.length} learner_projections=${oldProjections.length}`);
  console.log(`  prediction_records=${oldPredictions.length} learning_metrics=${oldMetrics.length} ` +
    `concept_edges(path)=${oldPathEdges.length}`);
  console.log(`  保留：learning_paths=${await prisma.learning_paths.count({ where: { createdAt: { gte: CUTOFF } } })} ` +
    `teaching_sessions=${await prisma.teaching_sessions.count({ where: { startTime: { gte: CUTOFF } } })} ` +
    `virtual_learner_profiles=${await prisma.virtual_learner_profiles.count()}\n`);

  if (!APPLY) {
    console.log('dry-run 结束。确认无误后加 --apply 执行（备份：prisma/dev.db.backup-20261205-before-refactor.bak）。');
    return;
  }

  // 先清派生状态，再清会话/路径（避免长事务里互相等待）。
  await deleteByIds('learner_evidence', oldEvidence, (ids) =>
    prisma.learner_evidence.deleteMany({ where: { id: { in: ids } } }));
  await deleteByIds('memory_traces', oldTraces, (ids) =>
    prisma.memory_traces.deleteMany({ where: { id: { in: ids } } }));
  await deleteByIds('misconception_ledger', oldMisconceptions, (ids) =>
    prisma.misconception_ledger.deleteMany({ where: { id: { in: ids } } }));
  await deleteByIds('learner_projections', oldProjections, (ids) =>
    prisma.learner_projections.deleteMany({ where: { id: { in: ids } } }));
  await deleteByIds('prediction_records', oldPredictions, (ids) =>
    prisma.prediction_records.deleteMany({ where: { id: { in: ids } } }));
  await deleteByIds('learning_metrics', oldMetrics, (ids) =>
    prisma.learning_metrics.deleteMany({ where: { id: { in: ids } } }));
  await deleteByIds('concept_edges(path)', oldPathEdges, (ids) =>
    prisma.concept_edges.deleteMany({ where: { id: { in: ids } } }));
  await deleteByIds('goal_conversations', oldConversations, (ids) =>
    prisma.goal_conversations.deleteMany({ where: { id: { in: ids } } }));
  await deleteByIds('virtual_sessions', oldVirtualSessions, (ids) =>
    prisma.virtual_sessions.deleteMany({ where: { id: { in: ids } } }));
  await deleteByIds('teaching_sessions', oldSessions, (ids) =>
    prisma.teaching_sessions.deleteMany({ where: { id: { in: ids } } }));
  await deleteByIds('learning_paths', oldPaths, (ids) =>
    prisma.learning_paths.deleteMany({ where: { id: { in: ids } } }));

  // 孤儿清扫：SQLite 侧历史遗留过外键未强制的行（父路径已不存在），随本次一并收敛。
  const sweptProjections = await prisma.$executeRawUnsafe(
    `DELETE FROM learner_projections WHERE pathId IS NOT NULL AND pathId NOT IN (SELECT id FROM learning_paths)`,
  );
  const sweptMilestones = await prisma.$executeRawUnsafe(
    `DELETE FROM milestones WHERE learningPathId NOT IN (SELECT id FROM learning_paths)`,
  );
  const sweptEdges = await prisma.$executeRawUnsafe(
    `DELETE FROM concept_edges WHERE scope='path' AND pathId IS NOT NULL AND pathId NOT IN (SELECT id FROM learning_paths)`,
  );
  console.log(`  孤儿清扫：projections=${sweptProjections} milestones=${sweptMilestones} concept_edges(path)=${sweptEdges}`);

  // 快照投影里仍写着已不存在路径的「当前路径」段（payload 内嵌 pathId，列上 pathId 为 null）：
  // 这类行不会随列级孤儿清扫命中，但按新路径重建前读出来就是错位数据，一并删掉（读取侧
  // 未命中会走 refresh 重建，见 LearnerSnapshotRefreshService.getLatest）。
  // 判据用「现存路径全集」而非本次删除集，脚本可重复执行。
  const livePathIds = new Set(
    (await prisma.learning_paths.findMany({ select: { id: true } })).map((row) => row.id),
  );
  const staleProjections = (await prisma.learner_projections.findMany({
    select: { id: true, payload: true },
  })).filter((row) => {
    const hits = String(row.payload || '').match(/lp_\d+_[a-z0-9]+/g) || [];
    return hits.some((id) => !livePathIds.has(id));
  });
  const sweptStaleProjections = await deleteByIds('learner_projections(引用已删路径)', staleProjections, (ids) =>
    prisma.learner_projections.deleteMany({ where: { id: { in: ids } } }));
  console.log(`  引用已删路径的投影：${sweptStaleProjections} 行`);

  console.log('\n=== 清理后复核 ===');
  const remain = {
    paths: await prisma.learning_paths.count(),
    milestones: await prisma.milestones.count(),
    subtasks: await prisma.subtasks.count(),
    sessions: await prisma.teaching_sessions.count(),
    sessionMessages: await prisma.teaching_session_messages.count(),
    sessionEvents: await prisma.session_events.count(),
    generationRuns: await prisma.path_generation_runs.count(),
    stageItems: await prisma.path_generation_stage_items.count(),
    evidence: await prisma.learner_evidence.count(),
    traces: await prisma.memory_traces.count(),
    misconceptions: await prisma.misconception_ledger.count(),
    projections: await prisma.learner_projections.count(),
    predictions: await prisma.prediction_records.count(),
    metrics: await prisma.learning_metrics.count(),
    conversations: await prisma.goal_conversations.count(),
    virtualSessions: await prisma.virtual_sessions.count(),
    concepts: await prisma.concepts.count(),
    conceptEdges: await prisma.concept_edges.count(),
    users: await prisma.users.count(),
  };
  console.log(JSON.stringify(remain, null, 2));

  const keepPaths = await prisma.learning_paths.count({ where: { createdAt: { gte: CUTOFF } } });
  const keepSessions = await prisma.teaching_sessions.count({ where: { startTime: { gte: CUTOFF } } });
  const errors: string[] = [];
  if (remain.paths !== keepPaths) errors.push(`路径保留数不符（${remain.paths} != ${keepPaths}）`);
  if (remain.sessions !== keepSessions) errors.push(`课次保留数不符（${remain.sessions} != ${keepSessions}）`);
  if (remain.users === 0) errors.push('用户表为空——异常，立即用备份恢复');
  if (remain.concepts === 0) errors.push('概念表为空——异常，立即用备份恢复');
  if (errors.length) {
    console.error(`\n复核失败：${errors.join(' | ')}`);
    process.exitCode = 1;
    return;
  }
  console.log('\n复核通过：旧学习数据已清，账号/配置/概念层仍在。');
}

main()
  .catch((error) => {
    console.error('清理失败：', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
