/* eslint-disable no-console -- 一次性验收 CLI */
/* eslint-disable @typescript-eslint/no-explicit-any -- 验收脚本：会话状态与 LLM 产出均为动态形状 */
/**
 * 课堂冒烟（2026-12-05 改造）：验证课堂阶段推进原因码真的落库。
 *
 * 走生产同款入口（`aiTeachingCoordinator.startSession` → `processStudentMessage`），
 * 用真实 LLM 跑一节课（默认 6 个回合），然后读回 `teaching_sessions.teachingState.lessonPhase`：
 *   - `advanceCounts` 有内容（各推进原因的累计次数）；
 *   - `lastAdvance` 带合法 reason；
 *   - `advances` 时间线非空，且每条都能对上「from → to」。
 * 另外确认推动来源可辨：`*_cap`（代码推的）与 `segment_done` / `orient_done`（状态判定）
 * 各自计数，复盘时不必再读日志倒推。
 *
 * 用法：
 *   npx ts-node --transpile-only tools/experiments/probe-classroom-advance-trace.ts [--task=<taskId>] [--turns=6]
 * 不传 --task 时，自动选一条「单阶段 1–2 节」的最新任务（本改造新产出的形态优先）。
 */
import 'dotenv/config';
import prisma from '../../src/config/database';
import aiTeachingCoordinator from '../../src/services/ai-teaching/AITeachingCoordinator';

function arg(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

const REASONS = new Set([
  'orient_done', 'orient_cap', 'learner_skip', 'segment_done', 'segment_cap',
  'check_passed', 'check_attempted', 'turn_cap', 'end_intent', 'forced_close',
  'overload_downgrade', 'scaffold_faded', 'scaffold_reclaimed',
]);

const LEARNER_LINES = [
  '我先自己想想……是不是先看有没有孤对电子或者 π 键挨着？',
  '那我试着说：有孤对电子、又直接连在苯环上，才算 p-π 共轭成立。',
  '等一下，这步我没跟上，能再说一下为什么这个电子会往环里走吗？',
  '明白了，那 -CH2OH 这种中间隔了一个碳的是不是就不算共轭？',
  '好，我拿 -NH3+ 试一次：它没有孤对电子，所以应该是钝化。',
  '这节课先到这，我回去把剩下几个取代基自己判一遍。',
];

async function pickTask(): Promise<{ taskId: string; userId: string; label: string }> {
  const explicit = arg('task');
  if (explicit) {
    const row = await prisma.subtasks.findUnique({
      where: { id: explicit },
      select: { id: true, userId: true, title: true, status: true },
    });
    if (!row) throw new Error(`任务不存在：${explicit}`);
    return { taskId: row.id, userId: row.userId, label: row.title };
  }
  // 优先：单阶段 1–2 节的最新路径（本改造新产出的形态），且任务尚未开始
  const milestoneRows = await prisma.milestones.findMany({
    where: { subtasks: { some: { status: 'todo' } } },
    orderBy: { createdAt: 'desc' },
    take: 40,
    select: {
      learningPathId: true,
      stageNumber: true,
      subtasks: { select: { id: true, userId: true, title: true, status: true, order: true } },
      learning_paths: { select: { totalMilestones: true } },
    },
  });
  const singleStage = milestoneRows.find(
    (m) => m.learning_paths?.totalMilestones === 1 && m.subtasks.some((t) => t.status === 'todo'),
  );
  const fallback = milestoneRows.find((m) => m.subtasks.some((t) => t.status === 'todo'));
  const hit = singleStage || fallback;
  const task = hit?.subtasks.find((t) => t.status === 'todo');
  if (!hit || !task) throw new Error('库里没有可开课的待学任务；请用 --task=<taskId> 指定');
  return {
    taskId: task.id,
    userId: task.userId,
    label: `${task.title}（阶段 ${hit.stageNumber} / 共 ${hit.learning_paths?.totalMilestones ?? '?'} 阶段）`,
  };
}

async function main() {
  const { taskId, userId, label } = await pickTask();
  const turns = Math.max(1, Number(arg('turns') || 6));
  console.log(`[smoke] 任务：${label}`);
  console.log(`[smoke] taskId=${taskId} userId=${userId} 计划回合=${turns}`);

  const session = await aiTeachingCoordinator.startSession({ userId, taskId });
  console.log(`[smoke] sessionId=${session.sessionId} 开场长度=${String(session.welcomeMessage || '').length}`);

  let revision = (session as any).revision ?? 0;
  let sent = 0;
  for (let i = 0; i < turns; i += 1) {
    const line = LEARNER_LINES[i % LEARNER_LINES.length];
    try {
      const result: any = await aiTeachingCoordinator.processStudentMessage(session.sessionId, line, {
        expectedRevision: revision,
      } as any);
      revision = typeof result?.revision === 'number' ? result.revision : revision + 1;
      sent += 1;
      const phase = result?.lessonPhase?.phase ?? result?.teachingState?.lessonPhase?.phase ?? '?';
      const turnText = String(result?.message?.content ?? result?.assistantMessage?.content ?? '').slice(0, 40);
      console.log(`[smoke] 回合 ${i + 1}（phase=${phase}）学生：${line.slice(0, 24)} | 老师：${turnText}`);
    } catch (error) {
      console.log(`[smoke] 回合 ${i + 1} 失败：${(error as Error)?.message || String(error)}`);
      break;
    }
  }

  const row = await prisma.teaching_sessions.findUnique({
    where: { id: session.sessionId },
    select: { teachingState: true, revision: true, messages: true },
  });
  let state: any = {};
  try { state = JSON.parse(row?.teachingState || '{}'); } catch { state = {}; }
  const phase = state.lessonPhase || null;
  const advances = Array.isArray(phase?.advances) ? phase.advances : [];
  const counts = phase?.advanceCounts || {};
  const badReason = advances.filter((a: any) => !REASONS.has(String(a?.reason)));
  const badShape = advances.filter((a: any) => !a?.from || !a?.to || typeof a?.totalTurns !== 'number');
  const messageCount = (() => {
    try { const m = JSON.parse(row?.messages || '[]'); return Array.isArray(m) ? m.length : 0; } catch { return 0; }
  })();

  console.log('\n[smoke] —— 落库结果 ——');
  console.log(`  消息条数=${messageCount} revision=${row?.revision}`);
  console.log(`  phase=${phase?.phase ?? '(无)'} segment=${phase?.segment ?? '-'} totalTurns=${phase?.totalTurns ?? '-'}`);
  console.log(`  advanceCounts=${JSON.stringify(counts)}`);
  console.log(`  lastAdvance=${JSON.stringify(phase?.lastAdvance ?? null)}`);
  console.log(`  advances=${advances.length} 条：${advances.map((a: any) => `${a.from}${a.fromSegment}>${a.to}${a.toSegment}:${a.reason}@${a.totalTurns}`).join(' → ') || '(空)'}`);

  const errors: string[] = [];
  if (!phase) errors.push('teachingState.lessonPhase 缺失（课堂协议未激活或未落库）');
  if (Object.keys(counts).length === 0) errors.push('advanceCounts 为空（推进未留痕）');
  if (advances.length === 0) errors.push('advances 时间线为空');
  if (badReason.length) errors.push(`存在非法 reason：${badReason.map((a: any) => a.reason).join(',')}`);
  if (badShape.length) errors.push(`存在字段缺失的推进记录：${badShape.length} 条`);
  if (sent === 0) errors.push('没有任何回合成功跑完');
  if (phase && phase.lastAdvance && JSON.stringify(phase.lastAdvance) !== JSON.stringify(advances[advances.length - 1])) {
    errors.push('lastAdvance 与 advances 末条不一致');
  }

  if (errors.length === 0) {
    console.log(`\n[smoke] PASS：${sent} 个回合，${Object.keys(counts).length} 种推进原因已落库`);
    process.exit(0);
  }
  console.log(`\n[smoke] FAIL：${errors.join(' | ')}`);
  process.exit(1);
}

main()
  .catch((error) => { console.error('[smoke] ERR', error); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); });
