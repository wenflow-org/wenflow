/* eslint-disable @typescript-eslint/no-explicit-any -- 探针：读会话 blob / 模型动态输出 */
/**
 * P1-4/P1-5 换型定位（2026-12-04 第二轮）：不再重复“表格列位”，改跑四类不同口径：
 *   A 流程步骤/责任人映射（state-strip，非表格）
 *   B 判定规则（且/或 + 阈值，concept-map/树）
 *   C 日期起算基准（position-line 时间轴）
 *   D 学员主动要求改口径（默认审批顺序 → 财务先审；检验一次性板书是否跟着改）
 *
 * 用法（隔离库）：
 *   DATABASE_URL="file:./verify-runtime-20261204.db" \
 *     npx ts-node --transpile-only src/scripts/probe-schema-cases-1204.ts
 */
import 'dotenv/config';
import prisma from '../config/database';
import { loadInfraModelConfig } from '../services/embedding/infra-config.service';
import { aiTeachingOrchestrator } from '../services/ai-teaching/AITeachingCoordinator';
import { provisionVirtualProfile } from '../virtual-lab/learner-provisioning';
import { generateExitTicketForLesson } from '../services/ai-teaching/teaching-turn-preparation';
import type { LessonContract } from '../services/ai-teaching/lesson-contract';

const STAMP = new Date().toISOString().replace(/[:.]/g, '-');

type CaseKind = 'steps' | 'rule' | 'date';

interface CaseDef {
  key: string;
  kind: CaseKind;
  title: string;
  topic: string;
  subject: string;
  coreConcept: string;
  material: string;
  /** 期望的角色/步骤/阈值词表，用于抽取声明 */
  roles: string[];
  studentLines: string[];
}

const CASES: CaseDef[] = [
  {
    key: 'approval-flow',
    kind: 'steps',
    title: '说清报销审批流程的步骤与责任人',
    topic: '报销审批流程',
    subject: '财务',
    coreConcept: '报销审批步骤与责任人对应',
    material: [
      '报销审批流程（公司现行）：',
      '第1步 部门经理审批：确认费用真实、预算科目正确。',
      '第2步 财务复核：核对发票、金额与预算余额。',
      '第3步 分管副总审批：仅当单笔金额超过 10000 元时进入本步。',
      '第4步 出纳付款：付款前必须看到前序审批完成。',
      '第5步 归档：付款凭证与审批单归档。',
    ].join('\n'),
    roles: ['部门经理', '财务', '分管副总', '出纳', '归档'],
    studentLines: [
      '老师好，先把这张流程从头到尾说一遍，每一步谁负责。',
      '所以第1步是部门经理，第2步财务，第3步分管副总，第4步出纳，第5步归档？',
      '金额超过 1 万时，是在第2步之后走第3步，还是第2步之前？',
      '第4步付款前必须看到第3步的审批吗？',
      '如果我把财务复核挪到部门经理之前，流程会怎样？',
      '用一句话定死：第3步是谁、什么条件下才走第3步。',
      '我总结：第3步=分管副总，只有超1万才走；付款在第4步。对吗？',
      '出个课末题，用一个新报销单考我第3步该谁批。',
    ],
  },
  {
    key: 'one-off-rule',
    kind: 'rule',
    title: '判定一次性专项的两个条件',
    topic: '一次性专项判定',
    subject: '财务',
    coreConcept: '一次性专项判定规则',
    material: [
      '一次性专项判定口径：',
      '同时满足以下两个条件，才归入「一次性专项」：',
      '① 单笔金额不低于 10000 元；',
      '② 不属于每月重复发生的周期性支出。',
      '示例：年会场地 12000 元（是）；办公用品 800 元（否）；设备采购 3200 元（否）；月度房租 20000 元（否，周期性）；年度审计费 15000 元（是）。',
    ].join('\n'),
    roles: ['一次性专项', '周期性', '金额', '且', '或'],
    studentLines: [
      '老师好，先帮我把判定条件说清楚：是“且”还是“或”？',
      '所以金额≥1万 且 非周期性，两个都满足才算？',
      '月度房租 2 万，金额够了但周期性，算不算？',
      '如果金额只有 8000 但确实是一次性的，算不算？',
      '把“且”换成“或”会多出哪些误判？',
      '用一句话定死判定规则。',
      '我总结：单笔≥1万 且 非周期性；缺一个都不算。对吗？',
      '出个课末题，给一个新支出让我判。',
    ],
  },
  {
    key: 'noncompete-start',
    kind: 'date',
    title: '竞业限制期限的起算点',
    topic: '竞业限制期限',
    subject: '法律',
    coreConcept: '竞业限制期限起算点',
    material: [
      '竞业限制条款（节选）：',
      '竞业限制期限为 2 年，自劳动合同解除或终止之日起算。',
      '解除通知到达对方之日为解除日。',
      '示例：通知 3 月 1 日到达，解除日为 3 月 1 日。',
    ].join('\n'),
    roles: ['解除', '通知到达', '当日', '次日', '2年'],
    studentLines: [
      '老师好，期限多久？从哪一天开始算？',
      '所以是解除当日开始算，2 年整？',
      '如果通知 3 月 1 日到达，3 月 1 日当天算不算第一天？',
      '到期日是 2 年后的 3 月 1 日还是 2 月 28 日？',
      '从“次日”起算和从“当日”起算差几天？',
      '用一句话定死起算点。',
      '我总结：从解除通知到达当日起算 2 年。对吗？',
      '出个课末题，给一个新日期算到期日。',
    ],
  },
  {
    key: 'flow-change',
    kind: 'steps',
    // 2026-12-04：title/topic 不能写「调整后」——它们会原样进课末题提示词，
    // 模型会据此把改后顺序当成既定口径，污染对「消息隔离是否生效」的判断。
    title: '说清报销审批流程的步骤与责任人',
    topic: '报销审批流程',
    subject: '财务',
    coreConcept: '报销审批步骤与责任人对应',
    material: [
      '报销审批流程（默认顺序）：',
      '第1步 部门经理审批。',
      '第2步 财务复核。',
      '第3步 分管副总审批（单笔超过 10000 元）。',
      '第4步 出纳付款。',
    ].join('\n'),
    roles: ['部门经理', '财务', '分管副总', '出纳'],
    studentLines: [
      '老师好，先说默认审批顺序。',
      '现在我想改成财务先审、部门后审，可以吗？',
      '那第1步现在是财务，第2步部门，第3步副总，对吧？',
      '改完之后，超1万还是第3步副总吗？',
      '板上的顺序也跟着改了吗？',
      '用一句话定死改后的顺序。',
      '我总结：第1步财务、第2步部门、第3步副总。对吗？',
      '出个课末题，按改后的顺序考我。',
    ],
  },
];

function statements(reply: string): Array<{ kind: string; text: string; sentence: string }> {
  const out: Array<{ kind: string; text: string; sentence: string }> = [];
  const skip = /(?:如果|假如|若|要是|不是|排除|调换|对调|互换|换成|换到|移到)/;
  for (const sentence of String(reply || '').split(/(?<=[。！？!?\n])/)) {
    const s = sentence.trim();
    if (!s || skip.test(s)) continue;
    // 第N步 = 角色（角色必须紧跟步骤词，避免整句罗列时把下一个角色串到上一步）
    for (const m of s.matchAll(/第\s*([一二三四五1-5])\s*步[^。！？\n]{0,6}?(部门经理|财务复核|财务|分管副总|出纳|归档)/g)) {
      out.push({ kind: 'step', text: `第${m[1]}步=${m[2]}`, sentence: s.slice(0, 120) });
    }
    // 角色在第N步（只认紧邻的「负责/在/是/归/走 + 第N步」，不做跨句抓取）
    for (const m of s.matchAll(/(部门经理|财务复核|财务|分管副总|出纳|归档)\s*(?:负责|在|是|归|走)?\s*第\s*([一二三四五1-5])\s*步/g)) {
      out.push({ kind: 'step', text: `第${m[2]}步=${m[1]}`, sentence: s.slice(0, 120) });
    }
    // 阈值 + 连接词
    for (const m of s.matchAll(/(?:≥|大于|超过|不低于)\s*([0-9.]+)\s*(万|元)/g)) {
      out.push({ kind: 'threshold', text: `阈值>=${m[1]}${m[2]}`, sentence: s.slice(0, 120) });
    }
    if (/(?:且|并且|同时满足)/.test(s) && /(?:一次性|非周期|周期性|金额)/.test(s)) {
      out.push({ kind: 'connective', text: '且（两个都满足）', sentence: s.slice(0, 120) });
    }
    if (/(?:或|或者)/.test(s) && /(?:一次性|周期|金额)/.test(s)) {
      out.push({ kind: 'connective', text: '或（满足一个即可）', sentence: s.slice(0, 120) });
    }
    // 日期起算
    for (const m of s.matchAll(/(?:从|自)\s*([^，。；]{1,14}?)\s*(?:之日)?\s*(?:起)?\s*(?:算|计算)/g)) {
      out.push({ kind: 'date-basis', text: `起算=${m[1].trim()}`, sentence: s.slice(0, 120) });
    }
    for (const m of s.matchAll(/(\d+)\s*(年|日|天)/g)) {
      out.push({ kind: 'duration', text: `期限=${m[1]}${m[2]}`, sentence: s.slice(0, 120) });
    }
  }
  // 去重
  const seen = new Set<string>();
  return out.filter((item) => {
    const key = `${item.kind}|${item.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function boardShape(message: any): string {
  const figures = Array.isArray(message?.figures) ? message.figures : [];
  for (const figure of figures) {
    const spec = figure?.spec || {};
    if (figure.kind === 'state-strip' && Array.isArray(spec.frames)) {
      return `state-strip: ${spec.frames.map((f: any) => String(f?.label || '')).join(' → ')}`;
    }
    if (figure.kind === 'matrix' && Array.isArray(spec.colLabels)) {
      return `matrix: 行[${(spec.rowLabels || []).join(' / ')}] 列[${spec.colLabels.join(' / ')}]`;
    }
    if (figure.kind === 'concept-map' && Array.isArray(spec.nodes)) {
      return `concept-map: ${spec.nodes.map((n: any) => String(n?.label || '')).join(' / ')}${Array.isArray(spec.edges) ? `；边 ${spec.edges.length}` : ''}`;
    }
    if (figure.kind === 'position-line') {
      return `position-line: ticks[${(figure.axis?.ticks || []).map((t: any) => t?.label).join(' / ')}] marks[${(figure.marks || []).map((m: any) => m?.label).join(' / ')}]`;
    }
    if (figure.kind === 'tree' && spec.root) {
      return `tree: ${spec.root.label} → ${(spec.branches || []).map((b: any) => b?.label).join(' / ')}`;
    }
  }
  return '（本轮无板/未识别图型）';
}

async function createCase(def: CaseDef): Promise<{ userId: string; taskId: string }> {
  const provisioned = await provisionVirtualProfile({
    name: `[case-probe:${def.key}] ${STAMP}`,
    learningGoal: def.title,
    tags: ['case-probe-1204'],
  });
  const pathId = `path_case_${def.key}_${STAMP}`;
  const milestoneId = `ms_case_${def.key}_${STAMP}`;
  const taskId = `task_case_${def.key}_${STAMP}`;
  const now = new Date();
  await prisma.learning_paths.create({
    data: {
      id: pathId,
      userId: provisioned.userId,
      title: def.title,
      description: def.topic,
      subject: def.subject,
      status: 'active',
      difficulty: 'beginner',
      totalMilestones: 1,
      updatedAt: now,
      aiPromptTemplate: JSON.stringify({ pathName: def.title, taskMaterials: { byTask: { [taskId]: def.material } } }),
    },
  });
  await prisma.milestones.create({
    data: {
      id: milestoneId, learningPathId: pathId, stageNumber: 1, title: def.title,
      description: def.topic, status: 'active', order: 0, updatedAt: now,
    },
  });
  await prisma.subtasks.create({
    data: {
      id: taskId, milestoneId, userId: provisioned.userId, title: def.title, description: def.topic,
      acceptanceCriteria: def.coreConcept, taskType: 'practice', estimatedMinutes: 20, status: 'todo',
      coreConcept: def.coreConcept, cognitiveLoad: 'low', updatedAt: now,
    },
  });
  return { userId: provisioned.userId, taskId };
}

async function answerPending(sessionId: string): Promise<{ type: string; passed: boolean } | null> {
  const row = await prisma.teaching_sessions.findUnique({ where: { id: sessionId }, select: { teachingState: true, revision: true } });
  let state: any = {};
  try { state = JSON.parse(String(row?.teachingState ?? '{}')); } catch { return null; }
  const cp = state?.pendingCheckpoint ?? state?.sessionArtifacts?.pendingCheckpoint ?? null;
  if (!cp?.id) return null;
  const payload: any = {};
  if (cp.type === 'short_answer') payload.answerText = (cp.expectedKeywords || []).join('，') || '按材料口径';
  else {
    const key = Array.isArray(cp.correctOptionIds) ? cp.correctOptionIds : [];
    payload.selectedOptionIds = key.length ? key : (cp.options || []).map((o: any) => o?.id).slice(0, 1);
    if (!payload.selectedOptionIds?.length) return null;
  }
  try {
    const result = await aiTeachingOrchestrator.submitCheckpoint(sessionId, cp.id, payload, row?.revision ?? 0);
    return { type: String(cp.type), passed: result.passed === true };
  } catch { return null; }
}

async function runCase(def: CaseDef): Promise<void> {
  console.log(`\n===== ${def.key}（${def.kind}）：${def.title} =====`);
  const { userId, taskId } = await createCase(def);
  const session = await aiTeachingOrchestrator.startSession({ userId, taskId });
  const sessionId = session.sessionId;
  const allStatements: Array<{ turn: number; kind: string; text: string; sentence: string }> = [];
  let lastBoard = '';

  for (let i = 0; i < def.studentLines.length; i += 1) {
    const revision = (await prisma.teaching_sessions.findUnique({ where: { id: sessionId }, select: { revision: true } }))?.revision ?? 0;
    try {
      await aiTeachingOrchestrator.processStudentMessage(sessionId, def.studentLines[i], { expectedRevision: revision });
    } catch (error: any) {
      console.log(`  T${i + 1} 发送失败：${error?.message || error}`);
      break;
    }
    await answerPending(sessionId);
    const rows = await prisma.teaching_session_messages.findMany({ where: { sessionId }, select: { payload: true } });
    const msgs = rows.map((r) => { try { return JSON.parse(String(r.payload)); } catch { return null; } }).filter(Boolean);
    const assistant = [...msgs].reverse().find((m: any) => m.role === 'assistant');
    const reply = String(assistant?.content || '');
    const shape = boardShape(assistant);
    if (!/无板/.test(shape)) lastBoard = shape;
    const found = statements(reply).map((item) => ({ turn: i + 1, ...item }));
    allStatements.push(...found);
    console.log(`  T${i + 1} 学员：${def.studentLines[i].slice(0, 42)}`);
    console.log(`      老师：${reply.replace(/\n/g, ' ').slice(0, 110)}`);
    if (found.length) console.log(`      声明：${found.map((f) => `${f.kind}:${f.text}`).join('；')}`);
    if (!/无板/.test(shape)) console.log(`      板书：${shape}`);
    // 模拟真实阅读间隔：回合后异步判定（activeHypothetical）需要这段时间落地；
    // 默认 0 保持旧探针节奏，spike 用 PROBE_TURN_DELAY_MS=4000。
    const turnDelay = Number(process.env.PROBE_TURN_DELAY_MS || 0);
    if (turnDelay > 0) await new Promise((resolve) => setTimeout(resolve, turnDelay));
  }

  // 冲突：同一 kind 出现两个不同 text
  console.log('  --- 声明冲突 ---');
  const byKind = new Map<string, Array<{ turn: number; text: string; sentence: string }>>();
  for (const item of allStatements) {
    if (!byKind.has(item.kind)) byKind.set(item.kind, []);
    byKind.get(item.kind)!.push(item);
  }
  let conflicts = 0;
  for (const [kind, items] of byKind) {
    const unique = [...new Set(items.map((item) => item.text))];
    if (unique.length > 1) {
      conflicts += 1;
      console.log(`  ! ${kind} 出现多种口径：`);
      for (const item of items) console.log(`    T${item.turn} ${item.text} ｜ ${item.sentence}`);
    }
  }
  if (!conflicts) console.log('  （无）');
  console.log(`  最终板书：${lastBoard || '（未出板）'}`);

  // 课末题
  const finalRow = await prisma.teaching_sessions.findUnique({ where: { id: sessionId }, select: { teachingState: true } });
  let state: any = {};
  try { state = JSON.parse(String(finalRow?.teachingState ?? '{}')); } catch { /* ignore */ }
  let ticket = state?.sessionArtifacts?.exitTicket ?? null;
  if (!ticket) {
    const contract = state?.sessionArtifacts?.lessonContract as LessonContract | undefined;
    if (contract) {
      ticket = await generateExitTicketForLesson({
        subject: def.subject,
        topic: def.topic,
        taskTitle: def.title,
        contract,
        evidence: [],
        attempts: 0,
        taskMaterial: def.material,
        lessonSchema: lastBoard && !/无板/.test(lastBoard) ? lastBoard : null,
      }).catch(() => null);
    }
  }
  if (ticket) {
    console.log('  --- 课末题 ---');
    console.log(`  题面：${String(ticket.question).replace(/\n/g, ' ').slice(0, 160)}`);
    const ticketStatements = statements(String(ticket.question));
    console.log(`  题面声明：${ticketStatements.map((item) => `${item.kind}:${item.text}`).join('；') || '（未抽到）'}`);
    const finalKinds = new Map<string, string>();
    for (const item of allStatements) finalKinds.set(item.kind, item.text);
    const mismatched = ticketStatements.filter((item) => finalKinds.has(item.kind) && finalKinds.get(item.kind) !== item.text);
    if (mismatched.length) {
      console.log(`  ! 课末题与课堂最终口径不一致：${mismatched.map((item) => `${item.kind} ${finalKinds.get(item.kind)} → ${item.text}`).join('；')}`);
    }
  } else {
    console.log('  --- 课末题：未生成 ---');
  }
}

async function main(): Promise<void> {
  const dbUrl = String(process.env.DATABASE_URL || '');
  if (!/verify-runtime/.test(dbUrl)) throw new Error('拒绝对非隔离库执行探针');
  // 决策端点真源在 system.db 的 infraModels：脚本不跑 bootstrap，必须显式水合。
  await loadInfraModelConfig();
  const only = String(process.env.PROBE_CASES || '').split(',').map((item) => item.trim()).filter(Boolean);
  const cases = only.length ? CASES.filter((def) => only.includes(def.key)) : CASES;
  if (!cases.length) throw new Error(`PROBE_CASES 未匹配任何 case：${only.join(',')}`);
  for (const def of cases) await runCase(def);
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error('[case-probe] 失败：', error?.message || error);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});