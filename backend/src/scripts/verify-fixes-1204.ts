/* eslint-disable @typescript-eslint/no-explicit-any -- 验证脚本：读会话 blob / 动态载荷形状 */
/**
 * 2026-12-04 外部深测修复的独立复验（隔离库）。
 *
 * 用法（必须指向隔离库，避免写主库）：
 *   DATABASE_URL="file:./verify-runtime-20261204.db" \
 *     npx ts-node --transpile-only src/scripts/verify-fixes-1204.ts
 *
 * 复验项：
 *   0 造人 + 路径/任务（直接建行，跳过 LLM 路径生成，聚焦教学层）
 *   1 真实 LLM 课堂：开课 → 3 轮 → 结算（确认真实链路未被新守卫改坏）
 *   2 P0-1：判错 + 未共享答案键时，「对应的是 C」不得留在反馈里
 *   3 P0-2：存量「下面哪句…」无选项检查点不得再上屏
 *   4 P0-3：先判错后答对 → 掌握度可回升，契约不再被一次误判锁死
 *   5 P1-7：3 小时挂机会话的有效时长按消息间隔封顶
 */
import 'dotenv/config';
import prisma from '../config/database';
import { aiTeachingOrchestrator } from '../services/ai-teaching/AITeachingCoordinator';
import { sessionFinalizationService } from '../services/ai-teaching/SessionFinalizationService';
import { buildCheckpointCodeArbitration, getPendingCheckpoint } from '../services/ai-teaching/teaching-checkpoint';
import { stripUngroundedAnswerClaims } from '../services/ai-teaching/checkpoint-feedback-guard';
import { knowledgeStateService } from '../services/ai-teaching/KnowledgeStateService';
import { computeEffectiveDurationMinutes } from '../services/ai-teaching/teaching-session-views';
import { provisionVirtualProfile } from '../virtual-lab/learner-provisioning';

const ok = (label: string, pass: boolean, detail = '') =>
  console.log(`[verify] ${pass ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);

const STAMP = new Date().toISOString().replace(/[:.]/g, '-');

async function createPathAndTask(userId: string): Promise<{ pathId: string; taskId: string }> {
  const pathId = `path_verify_${STAMP}`;
  const milestoneId = `ms_verify_${STAMP}`;
  const taskId = `task_verify_${STAMP}`;
  const now = new Date();
  await prisma.learning_paths.create({
    data: {
      id: pathId,
      userId,
      title: '用 Excel 部门月度预算表核对行号与金额列',
      description: '看懂一张 8 行预算表：表头定列位、行号 = 序号 + 1、按周期性分大类。',
      subject: 'Excel',
      status: 'active',
      difficulty: 'beginner',
      totalMilestones: 1,
      updatedAt: now,
    },
  });
  await prisma.milestones.create({
    data: {
      id: milestoneId,
      learningPathId: pathId,
      stageNumber: 1,
      title: '读懂预算表结构',
      description: '表头、行号、列位三者对齐',
      status: 'active',
      order: 0,
      updatedAt: now,
    },
  });
  await prisma.subtasks.create({
    data: {
      id: taskId,
      milestoneId,
      userId,
      title: '核对部门月度预算表的行号与金额列',
      description: [
        '材料是一张 8 行部门月度预算表（表头：序号 / 费用项目 / 明细 / 金额）。',
        '目标：能独立说出「第 N 行对应序号几」以及「金额在哪一列」，并能判断哪一行该被拦下。',
      ].join('\n'),
      acceptanceCriteria: '能独立完成：① 序号 3 在哪一行；② 金额列是哪一列；③ 指出一处金额列错填。',
      taskType: 'practice',
      estimatedMinutes: 20,
      status: 'todo',
      coreConcept: '表头行与金额列对齐校验',
      cognitiveLoad: 'low',
      updatedAt: now,
    },
  });
  return { pathId, taskId };
}

async function runRealLesson(userId: string, taskId: string): Promise<string> {
  const session = await aiTeachingOrchestrator.startSession({ userId, taskId });
  const sessionId = session.sessionId;
  const lines = [
    '老师好，我们开始吧。',
    '我先自己看：表头是序号、费用项目、明细、金额，金额在最后一列。',
    '序号 3 对应第 4 行，因为行号 = 序号 + 1。',
  ];
  for (const line of lines) {
    const row = await prisma.teaching_sessions.findUnique({ where: { id: sessionId }, select: { revision: true } });
    await aiTeachingOrchestrator.processStudentMessage(sessionId, line, { expectedRevision: row?.revision ?? 0 });
  }
  const fresh = await prisma.teaching_sessions.findUnique({ where: { id: sessionId }, select: { revision: true } });
  await sessionFinalizationService.finalize({
    sessionId,
    userId,
    action: 'end_only',
    operationId: `verify:${sessionId}:${fresh?.revision ?? 0}`,
    revision: fresh?.revision ?? 0,
    endReason: 'manual-end',
  } as never);
  return sessionId;
}

async function main(): Promise<void> {
  const dbUrl = String(process.env.DATABASE_URL || '');
  console.log(`[verify] DATABASE_URL=${dbUrl}`);
  if (!/verify-runtime/.test(dbUrl)) {
    throw new Error('拒绝对非隔离库执行验证（DATABASE_URL 必须包含 verify-runtime）');
  }

  // 0 造人 + 路径/任务
  const provisioned = await provisionVirtualProfile({
    name: `[fix-verify] ${STAMP}`,
    learningGoal: '能独立核对部门月度预算表的行号与金额列',
    tags: ['fix-verify-1204'],
  });
  const { taskId } = await createPathAndTask(provisioned.userId);
  ok('0 造人 + 路径/任务', true, `user=${provisioned.userId.slice(0, 8)} task=${taskId}`);

  // 1 真实 LLM 课堂（回归：新守卫不得阻断正常教学）
  const sessionId = await runRealLesson(provisioned.userId, taskId);
  const sessionRow = await prisma.teaching_sessions.findUnique({
    where: { id: sessionId },
    select: { status: true, duration: true, wrapup: true, messages: true },
  });
  const evidenceCount = await prisma.learner_evidence.count({ where: { userId: provisioned.userId } });
  ok(
    '1 真实课堂可完成结算',
    sessionRow?.status === 'completed' && !!sessionRow?.wrapup,
    `status=${sessionRow?.status} duration=${sessionRow?.duration} evidence=${evidenceCount}`,
  );

  // 2 P0-1：判错且未共享答案键 → 不得出现「对应的是 C」
  const claim = stripUngroundedAnswerClaims(
    '「1200 写在明细列、金额列放文字」才是该拦的类型错误，对应的是 C。',
    {
      question: '哪一行应被拦下？',
      options: [
        { id: 'A', text: '1200 写在序号列' },
        { id: 'B', text: '1200 写在明细列、金额列放文字' },
        { id: 'C', text: '1200 写在明细列、序号列放文字' },
      ],
      correctOptionIds: ['B'],
    },
    { passed: false, answerKeyShared: false },
  );
  ok(
    '2 P0-1 判错回合不再指认错误答案',
    claim.applied && claim.contradicted && !claim.reply.includes('对应的是 C'),
    claim.reply.slice(0, 80),
  );

  // 3 P0-2：存量「下面哪句…」无选项检查点不得再上屏（读侧）
  const badCheckpoint = {
    id: 'cp_verify_bad',
    type: 'short_answer',
    title: '下面哪句说法有问题？指出错在哪、依据是什…',
    question: '下面哪句说法有问题？指出错在哪、依据是什么。',
    allowSkip: true,
    contextHint: '回想刚才说的：没有大类列时，汇总公式会怎样？',
    expectedKeywords: ['SUMIF', '条件'],
  };
  await prisma.teaching_sessions.update({
    where: { id: sessionId },
    data: {
      teachingState: JSON.stringify({
        pendingCheckpoint: badCheckpoint,
        sessionArtifacts: { pendingCheckpoint: badCheckpoint },
      }),
    },
  });
  const persisted = await prisma.teaching_sessions.findUnique({ where: { id: sessionId }, select: { teachingState: true } });
  const state = JSON.parse(String(persisted?.teachingState ?? '{}'));
  ok('3 P0-2 不可作答检查点读侧作废', getPendingCheckpoint(state) === null);

  // 4 P0-3：先判错后答对 → 掌握度回升
  const arbitration = buildCheckpointCodeArbitration([
    { checkpointId: 'cp-1', passed: false, judgedBy: 'code', conceptName: '表头行与金额列对齐校验' },
    { checkpointId: 'cp-2', passed: true, judgedBy: 'code', conceptName: '表头行与金额列对齐校验' },
  ]);
  const merged = knowledgeStateService.merge(
    [{ name: '表头行与金额列对齐校验', status: 'learning', progress: 79 }],
    [{ name: '表头行与金额列对齐校验', status: 'mastered', progress: 100 }],
    false,
    arbitration,
  );
  ok(
    '4 P0-3 一次误判不再锁死掌握度',
    merged[0]?.status === 'mastered' && arbitration.codeFailedConceptNames.length === 0,
    `status=${merged[0]?.status} failed=${arbitration.codeFailedConceptNames.length}`,
  );

  // 5 P1-7：3 小时挂机 → 有效时长按消息间隔封顶
  const start = new Date('2026-12-04T01:00:00.000Z');
  const durationSession = {
    startTime: start,
    endTime: new Date(start.getTime() + 205 * 60_000),
    teachingState: {},
    messages: [0, 3, 7, 12, 18, 25].map((offset, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: 'x',
      timestamp: new Date(start.getTime() + offset * 60_000).toISOString(),
    })),
  } as any;
  const minutes = computeEffectiveDurationMinutes(durationSession);
  ok('5 P1-7 挂机不计入学习时长', minutes <= 35, `${minutes} 分钟（墙钟 205 分钟）`);

  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error('[verify] 失败：', error?.message || error);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
