/* eslint-disable @typescript-eslint/no-explicit-any -- 探针：读会话 blob / 模型动态输出 */
/**
 * P1-4 / P1-5 定位探针（2026-12-04）：跑多门“表格材料”课，抓三处口径是否互相矛盾。
 *
 * 三处 writer：
 *   ① 教师回复（teaching-turn，每轮重新生成）
 *   ② 板书（teaching-board-design，独立模型调用，从材料重新理解列位）
 *   ③ 课末题（teaching-exit-ticket，独立出题路径，只收 taskMaterial，不收板面）
 *
 * 用法（必须隔离库）：
 *   DATABASE_URL="file:./verify-runtime-20261204.db" \
 *     npx ts-node --transpile-only src/scripts/probe-schema-contradictions-1204.ts
 *
 * 输出：每门课的板书列头、逐轮“X 列是 Y”声明、跨轮重定义、板/材料/课末题表头比对。
 */
import 'dotenv/config';
import prisma from '../config/database';
import { aiTeachingOrchestrator } from '../services/ai-teaching/AITeachingCoordinator';
import { provisionVirtualProfile } from '../virtual-lab/learner-provisioning';
import { generateExitTicketForLesson } from '../services/ai-teaching/teaching-turn-preparation';
import type { LessonContract } from '../services/ai-teaching/lesson-contract';

const STAMP = new Date().toISOString().replace(/[:.]/g, '-');

interface Course {
  key: string;
  title: string;
  topic: string;
  coreConcept: string;
  material: string;
  /** 本课表的列名（用于从自由文本里识别列位声明） */
  columns: string[];
  studentLines: string[];
}

const COURSES: Course[] = [
  {
    key: 'budget',
    title: '核对部门月度预算表的行号与金额列',
    topic: '部门月度预算表',
    coreConcept: '表头行与金额列对齐校验',
    material: [
      '| 序号 | 费用项目 | 明细 | 金额 |',
      '|---|---|---|---|',
      '| 1 | 办公用品 | A4 纸 10 箱 | 1200 |',
      '| 2 | 培训费 | 外部讲师 2 天 | 8000 |',
      '| 3 | 差旅费 | 高铁票 4 张 | 2400 |',
      '| 4 | 设备采购 | 显示器 2 台 | 3200 |',
      '| 5 | 通讯费 | 月度套餐 | 600 |',
      '| 6 | 水电费 | 十月账单 | 1800 |',
      '| 7 | 一次性专项 | 年会场地 | 12000 |',
    ].join('\n'),
    columns: ['序号', '费用项目', '明细', '金额'],
    studentLines: [
      '老师好，我们开始吧。先帮我把这张表的列从头到尾说一遍。',
      '我记一下：序号在第一列，费用项目第二列，明细第三列，金额第四列，对吧？',
      '那序号 3 应该在第几行？我有点拿不准表头算不算一行。',
      '如果我把金额列和明细列调换位置，汇总公式会受什么影响？',
      '第 5 行的金额写成了文字，这种算不算列位错误？',
      '你再用一句话把“哪一列放什么”定死，我照着核对。',
      '那第 7 行的 12000 是不是应该被拦下？为什么？',
      '我总结一下：表头行是第 1 行，序号 n 在物理第 n+1 行，金额在最后一列。对吗？',
      '老师，咱们收个尾吧，出一道课末检查题，换一张表考我列位。',
    ],
  },
  {
    key: 'logs',
    title: '核对服务日志表：字段列位与异常行',
    topic: '服务运行日志表',
    coreConcept: '日志字段列位与异常行判定',
    material: [
      '| 时间 | 级别 | 服务 | 耗时ms | 说明 |',
      '|---|---|---|---|---|',
      '| 09:01 | INFO | gateway | 120 | 请求正常 |',
      '| 09:03 | WARN | auth | 800 | 重试 1 次 |',
      '| 09:05 | ERROR | teaching | 3100 | 上游超时 |',
      '| 09:07 | INFO | gateway | 95 | 缓存命中 |',
      '| 09:09 | ERROR | billing | 未知 | 计费失败 |',
      '| 09:11 | INFO | auth | 140 | 登录成功 |',
    ].join('\n'),
    columns: ['时间', '级别', '服务', '耗时ms', '说明'],
    studentLines: [
      '老师好，先带我认一下这张日志表的列顺序。',
      '所以时间在第一列，级别第二列，服务第三列，耗时第四列，说明第五列？',
      '第 3 行耗时 3100，是不是超标了？',
      '第 5 行的耗时写成“未知”，这算字段类型错误吗？应该拦哪一行？',
      '如果把“服务”和“级别”两列对调，按级别筛选会怎样？',
      '请用一句话定死：哪一列必须是数字？',
      '我总结：耗时在第 4 列，且必须是数字；第 5 行该被拦。对吗？',
      '那第 2 行 WARN 800ms 算不算异常？',
      '老师，出个课末检查题吧，用另一张日志表考我列位。',
    ],
  },
  {
    key: 'scores',
    title: '核对班级成绩表的总分列',
    topic: '班级成绩表',
    coreConcept: '总分列与行列对应校验',
    material: [
      '| 学号 | 姓名 | 语文 | 数学 | 总分 |',
      '|---|---|---|---|---|',
      '| 1001 | 张一 | 88 | 92 | 180 |',
      '| 1002 | 李二 | 76 | 85 | 161 |',
      '| 1003 | 王三 | 91 | 89 | 180 |',
      '| 1004 | 赵四 | 65 | 70 | 135 |',
      '| 1005 | 钱五 | 82 | 78 | 150 |',
      '| 1006 | 孙六 | 95 | 94 | 199 |',
    ].join('\n'),
    columns: ['学号', '姓名', '语文', '数学', '总分'],
    studentLines: [
      '老师好，先说一下这张成绩表每一列是什么。',
      '学号第一列，姓名第二列，语文第三列，数学第四列，总分第五列，对吗？',
      '第 3 行王三的总分 180 是怎么算的？',
      '第 6 行孙六 95+94=189，但表里写 199，这一行该被拦吗？',
      '如果我把数学列和总分列对调，按总分排序会怎样？',
      '请一句话定死：总分必须在哪一列？',
      '我总结：总分 = 语文 + 数学，在最后一列；第 6 行是错的。对吗？',
      '那第 1 行张一 88+92=180，没问题吧？',
      '老师，出个课末检查题吧，换一张成绩表考我列位。',
    ],
  },
];

function normalize(text: string): string {
  return String(text || '').toLowerCase().replace(/\s+/g, '');
}

/** 从自由文本里抽“列 → 语义”的声明（只认本课列名词表，跳过假设/否定/调换句） */
function extractColumnClaims(reply: string, columns: string[]): Array<{ col: string; semantic: string; sentence: string }> {
  const vocab = columns.map((c) => ({ raw: c, key: normalize(c) })).sort((a, b) => b.key.length - a.key.length);
  const claims: Array<{ col: string; semantic: string; sentence: string }> = [];
  const sentences = String(reply || '').split(/(?<=[。！？!?\n])/);
  const skip = /(?:如果|假如|若|要是|不是|排除|调换|对调|互换|换成|换到|移到|移到|错在)/;
  for (const sentence of sentences) {
    if (!sentence.trim() || skip.test(sentence)) continue;
    const hay = sentence.replace(/\s+/g, ' ');
    // A 列 = 语义 / A 列放语义
    for (const match of hay.matchAll(/(?:^|[^A-Za-z])([A-D])\s*列\s*(?:是|放|写|为|对应|装的?是|存的?是)?\s*[「“]?([^，。；、\s」”]{1,10})/g)) {
      const col = match[1].toUpperCase();
      const tail = match[2];
      const hit = vocab.find((v) => normalize(tail).includes(v.key) || v.key.includes(normalize(tail).slice(0, 4)));
      if (hit) claims.push({ col, semantic: hit.raw, sentence: sentence.trim().slice(0, 100) });
    }
    // 语义（列）放/在 A 列
    for (const v of vocab) {
      const pattern = new RegExp(`${v.raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:列)?\\s*(?:放|写|在|进|对应|位于|装|存)\\s*([A-D])\\s*列`);
      const match = hay.match(pattern);
      if (match) claims.push({ col: match[1].toUpperCase(), semantic: v.raw, sentence: sentence.trim().slice(0, 100) });
    }
    // 第 N 列 = 语义 / 语义在 第 N 列
    for (const match of hay.matchAll(/第\s*([一二三四五六1-6])\s*列\s*(?:是|放|写|为|对应)?\s*[「“]?([^，。；、\s」”]{1,10})/g)) {
      const col = `第${match[1]}列`;
      const hit = vocab.find((v) => normalize(match[2]).includes(v.key));
      if (hit) claims.push({ col, semantic: hit.raw, sentence: sentence.trim().slice(0, 100) });
    }
    for (const v of vocab) {
      const match = hay.match(new RegExp(`${v.raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:列)?\\s*(?:放|写|在|进|对应|位于)?\\s*第\\s*([一二三四五六1-6])\\s*列`));
      if (match) claims.push({ col: `第${match[1]}列`, semantic: v.raw, sentence: sentence.trim().slice(0, 100) });
    }
  }
  // 去重
  const seen = new Set<string>();
  return claims.filter((c) => {
    const key = `${c.col}|${c.semantic}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function boardHeaders(figures: any[]): string[] | null {
  for (const figure of Array.isArray(figures) ? figures : []) {
    const labels = figure?.spec?.colLabels;
    if (Array.isArray(labels) && labels.length > 0) return labels.map(String);
  }
  return null;
}

function parseMarkdownHeader(text: string): string[] | null {
  const line = String(text || '').split(/\n/).find((row) => row.trim().startsWith('|'));
  if (!line) return null;
  return line.split('|').map((cell) => cell.trim()).filter(Boolean);
}

function compareMaps(claimsByTurn: Array<{ turn: number; claims: Array<{ col: string; semantic: string; sentence: string }> }>) {
  const colToSemantic = new Map<string, { semantic: string; turn: number; sentence: string }>();
  const semanticToCol = new Map<string, { col: string; turn: number; sentence: string }>();
  const conflicts: string[] = [];
  for (const turn of claimsByTurn) {
    for (const claim of turn.claims) {
      const previousCol = colToSemantic.get(claim.col);
      if (previousCol && previousCol.semantic !== claim.semantic) {
        conflicts.push(`T${previousCol.turn}「${claim.col}=${previousCol.semantic}」→ T${turn.turn}「${claim.col}=${claim.semantic}」｜${claim.sentence}`);
      }
      const previousSemantic = semanticToCol.get(claim.semantic);
      if (previousSemantic && previousSemantic.col !== claim.col) {
        conflicts.push(`T${previousSemantic.turn}「${claim.semantic}在${previousSemantic.col}」→ T${turn.turn}「${claim.semantic}在${claim.col}」｜${claim.sentence}`);
      }
      colToSemantic.set(claim.col, { semantic: claim.semantic, turn: turn.turn, sentence: claim.sentence });
      semanticToCol.set(claim.semantic, { col: claim.col, turn: turn.turn, sentence: claim.sentence });
    }
  }
  return { conflicts, colToSemantic: Object.fromEntries(colToSemantic) };
}

async function createCourse(course: Course): Promise<{ userId: string; taskId: string }> {
  const provisioned = await provisionVirtualProfile({
    name: `[schema-probe:${course.key}] ${STAMP}`,
    learningGoal: course.title,
    tags: ['schema-probe-1204'],
  });
  const pathId = `path_schema_${course.key}_${STAMP}`;
  const milestoneId = `ms_schema_${course.key}_${STAMP}`;
  const taskId = `task_schema_${course.key}_${STAMP}`;
  const now = new Date();
  await prisma.learning_paths.create({
    data: {
      id: pathId,
      userId: provisioned.userId,
      title: course.title,
      description: `${course.topic}：列位、行号与字段类型核对`,
      subject: course.key === 'scores' ? '数学' : '数据处理',
      status: 'active',
      difficulty: 'beginner',
      totalMilestones: 1,
      updatedAt: now,
      // 教学材料入口：resolveTaskMaterialPayloadForTeaching 读 taskMaterials.byTask[taskId]
      aiPromptTemplate: JSON.stringify({
        pathName: course.title,
        taskMaterials: { byTask: { [taskId]: course.material } },
      }),
    },
  });
  await prisma.milestones.create({
    data: {
      id: milestoneId,
      learningPathId: pathId,
      stageNumber: 1,
      title: course.title,
      description: course.topic,
      status: 'active',
      order: 0,
      updatedAt: now,
    },
  });
  await prisma.subtasks.create({
    data: {
      id: taskId,
      milestoneId,
      userId: provisioned.userId,
      title: course.title,
      description: `${course.topic}：能独立说出列位、行号对应关系，并指出该拦下的一行。`,
      acceptanceCriteria: '能独立完成：① 说出每一列是什么；② 序号与物理行号的对应；③ 指出一处列位/字段错误。',
      taskType: 'practice',
      estimatedMinutes: 20,
      status: 'todo',
      coreConcept: course.coreConcept,
      cognitiveLoad: 'low',
      updatedAt: now,
    },
  });
  return { userId: provisioned.userId, taskId };
}

async function answerPendingCheckpoint(sessionId: string): Promise<{ type: string; passed: boolean; question: string } | null> {
  const row = await prisma.teaching_sessions.findUnique({ where: { id: sessionId }, select: { teachingState: true, revision: true } });
  let state: any = {};
  try { state = JSON.parse(String(row?.teachingState ?? '{}')); } catch { return null; }
  const cp = state?.pendingCheckpoint ?? state?.sessionArtifacts?.pendingCheckpoint ?? null;
  if (!cp?.id) return null;
  const payload: any = {};
  if (cp.type === 'short_answer') {
    payload.answerText = (Array.isArray(cp.expectedKeywords) ? cp.expectedKeywords : []).join('，') || '我按表头列位核对';
  } else {
    const ids = (cp.options || []).map((o: any) => o?.id).filter(Boolean);
    const key = Array.isArray(cp.correctOptionIds) ? cp.correctOptionIds : [];
    payload.selectedOptionIds = key.length ? key : ids.slice(0, 1);
    if (!payload.selectedOptionIds?.length) return null;
  }
  try {
    const result = await aiTeachingOrchestrator.submitCheckpoint(sessionId, cp.id, payload, row?.revision ?? 0);
    return { type: String(cp.type), passed: result.passed === true, question: String(cp.question || '').slice(0, 80) };
  } catch {
    return null;
  }
}

async function runCourse(course: Course): Promise<void> {
  console.log(`\n===== ${course.key}：${course.title} =====`);
  const { userId, taskId } = await createCourse(course);
  const session = await aiTeachingOrchestrator.startSession({ userId, taskId });
  const sessionId = session.sessionId;
  const claimsByTurn: Array<{ turn: number; claims: any[] }> = [];
  let latestBoard: string[] | null = null;
  const checkpointLog: any[] = [];

  for (let i = 0; i < course.studentLines.length; i += 1) {
    const revision = (await prisma.teaching_sessions.findUnique({ where: { id: sessionId }, select: { revision: true } }))?.revision ?? 0;
    try {
      await aiTeachingOrchestrator.processStudentMessage(sessionId, course.studentLines[i], { expectedRevision: revision });
    } catch (error: any) {
      console.log(`  T${i + 1} 发送失败：${error?.message || error}`);
      break;
    }
    const answered = await answerPendingCheckpoint(sessionId);
    if (answered) checkpointLog.push({ turn: i + 1, ...answered });

    const row = await prisma.teaching_sessions.findUnique({ where: { id: sessionId }, select: { teachingState: true } });
    let state: any = {};
    try { state = JSON.parse(String(row?.teachingState ?? '{}')); } catch { /* ignore */ }
    const msgs = await prisma.teaching_session_messages.findMany({ where: { sessionId }, select: { payload: true } });
    const parsed = msgs.map((m) => { try { return JSON.parse(String(m.payload)); } catch { return null; } }).filter(Boolean);
    const assistant = [...parsed].reverse().find((m: any) => m.role === 'assistant');
    const reply = String(assistant?.content || '');
    const headers = boardHeaders(assistant?.figures || []);
    if (headers) latestBoard = headers;
    const claims = extractColumnClaims(reply, course.columns);
    claimsByTurn.push({ turn: i + 1, claims });
    console.log(`  T${i + 1} 学员：${course.studentLines[i].slice(0, 40)}`);
    console.log(`      老师：${reply.replace(/\n/g, ' ').slice(0, 90)}`);
    if (headers) console.log(`      板书列头：${headers.join(' / ')}`);
    if (claims.length) console.log(`      列位声明：${claims.map((c) => `${c.col}=${c.semantic}`).join('；')}`);
    if (state?.sessionArtifacts?.exitTicket) break;
  }

  const analysis = compareMaps(claimsByTurn);
  console.log('  --- 跨轮列位声明冲突 ---');
  console.log(analysis.conflicts.length ? analysis.conflicts.map((c) => `  ! ${c}`).join('\n') : '  （无）');
  console.log('  --- 板面 vs 材料表头 ---');
  console.log(`  材料：${course.columns.join(' / ')}`);
  console.log(`  板面：${latestBoard ? latestBoard.join(' / ') : '（未出 matrix 板）'}`);
  if (latestBoard && latestBoard.join('|') !== course.columns.join('|')) {
    console.log('  ! BOARD_SCHEMA_DIVERGED');
  }

  // 课末题：优先取会话里已生成的；否则直接调生成器（只收 taskMaterial，不收板面）
  const finalRow = await prisma.teaching_sessions.findUnique({ where: { id: sessionId }, select: { teachingState: true } });
  let state: any = {};
  try { state = JSON.parse(String(finalRow?.teachingState ?? '{}')); } catch { /* ignore */ }
  let ticket = state?.sessionArtifacts?.exitTicket ?? null;
  if (!ticket) {
    const contract = state?.sessionArtifacts?.lessonContract as LessonContract | undefined;
    if (contract) {
      ticket = await generateExitTicketForLesson({
        subject: course.key === 'scores' ? '数学' : '数据处理',
        topic: course.topic,
        taskTitle: course.title,
        contract,
        evidence: Array.isArray(state?.sessionArtifacts?.lessonReport?.evidence) ? state.sessionArtifacts.lessonReport.evidence : [],
        attempts: 0,
        taskMaterial: course.material,
      }).catch(() => null);
    }
  }
  if (ticket) {
    const header = parseMarkdownHeader(ticket.question);
    console.log('  --- 课末题 ---');
    console.log(`  题面：${String(ticket.question).replace(/\n/g, ' ').slice(0, 120)}`);
    console.log(`  题面表头：${header ? header.join(' / ') : '（无 Markdown 表头）'}`);
    if (header && latestBoard && header.join('|') !== latestBoard.join('|')) {
      console.log('  ! EXIT_TICKET_HEADER_VS_BOARD_MISMATCH');
    }
  } else {
    console.log('  --- 课末题：未生成（本课未走到收束/契约缺证据） ---');
  }
  console.log(`  检查点作答：${checkpointLog.length} 次${checkpointLog.length ? `（通过 ${checkpointLog.filter((c) => c.passed).length}）` : ''}`);
}

async function main(): Promise<void> {
  const dbUrl = String(process.env.DATABASE_URL || '');
  if (!/verify-runtime/.test(dbUrl)) {
    throw new Error('拒绝对非隔离库执行探针（DATABASE_URL 必须包含 verify-runtime）');
  }
  for (const course of COURSES) {
    await runCourse(course);
  }
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error('[probe] 失败：', error?.message || error);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});