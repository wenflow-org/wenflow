/* eslint-disable no-console -- 一次性验收 CLI */
/* eslint-disable @typescript-eslint/no-explicit-any -- 验收脚本：LLM 产出与模板 JSON 均为动态形状 */
/**
 * 真实 LLM 跨体量验收（2026-12-05 改造）。
 *
 * 验的是本次改造的**结论**，不是单测能锁的代码路径：
 *   ① 单点概念/一次性操作可以落成 **1 阶段、1–2 节**（此前被目标层与 hints 的 ≥2 下限顶成两站）；
 *   ② 展示学时 = **任务分钟如实累加**（1 位小数），不再被守恒/终局夹/向上取整改写；
 *   ③ 代码覆写留痕 `stageDesigns[*].codeOverrides` 落库（课数裁剪是否跳过、分钟夹、拓扑重排）；
 *   ④ 僵尸字段 `icapLevel` 不再出现（列已删，写出即报错）。
 *
 * 链路与生产同源：goal 产出形状 → `buildGoalPathRequest` → `pathOrchestrator.generateFromGoal`
 * → 等后台 stage 设计 + kcMapping 落库（与 trigger-path-generation 同一等待口径）。
 *
 * 用法：
 *   npx ts-node --transpile-only tools/experiments/probe-refactor-cross-size.ts [--user=<userId>] [--keep] [--only=1,3]
 * 产出：`tmp/probe-refactor-cross-size.json`（逐例明细）+ 控制台表格。
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import prisma from '../../src/config/database';
import { backgroundTaskTracker } from '../../src/services/jobs/background-task-tracker.service';
import goalConversationService from '../../src/services/learning/goal-conversation.service';
import pathOrchestrator from '../../src/coordinators/path.coordinator';
import { normalizePathHoursFromTasks } from '../../src/services/learning/learning.helpers';

const POLL_TIMEOUT_MS = Number(process.env.PROBE_POLL_TIMEOUT_MS || 900_000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function arg(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

interface CaseSpec {
  tag: string;
  /** 预期形态（只作对照，不参与判定） */
  expect: string;
  goal: string;
  realProblem: string;
  scopeSize: string;
  keyStages: string[];
  firstDeliverable: string;
  sessionsLengthMin: number;
  timeHorizon: string;
  timeBudget: string;
}

const CASES: CaseSpec[] = [
  {
    tag: 'single-concept',
    expect: '1 阶段 · 1–2 节',
    goal: '想弄明白 p-π 共轭到底怎么判断，为什么有的基团让苯环活化有的钝化',
    realProblem: '看到取代基只会背活化/钝化两个词，给一个新的取代基就判不出来，也说不清 p-π 共轭从哪一步开始成立',
    scopeSize: '[单点概念] 一个判断口径能独立讲清并练熟，整条路径 1-2 次坐学走完',
    keyStages: ['p-π 共轭的成立条件与活化/钝化判断'],
    firstDeliverable: '给 5 个没见过的取代基，不看笔记逐个判活化或钝化并说出依据',
    sessionsLengthMin: 25,
    timeHorizon: '本周内',
    timeBudget: '每天晚上半小时',
  },
  {
    tag: 'report-qa',
    expect: '2 阶段 · 首课即产出',
    goal: '上周季度评审被打断两次，想把结论式短汇报练成三分钟能讲清、被打断也能接回来的结构',
    realProblem: '每次汇报都是从头讲过程，领导中途打断问「所以呢」，之后我就乱了，接不回原来的顺序',
    scopeSize: '[技能模块] 一组相互依赖的表达技能：结论先行、MECE 支撑、抗打断接回',
    keyStages: ['用金字塔原理压出开场即结论的判断句', '用 MECE 把支撑压成互不重叠的两三条要点', '收束下一步并练打断后接回原顺序'],
    firstDeliverable: '下次季度评审能不看稿讲满三分钟，被打断后按原序号接回',
    sessionsLengthMin: 25,
    timeHorizon: '两周内',
    timeBudget: '每天半小时',
  },
  {
    tag: 'oneoff-operation',
    expect: '1–2 阶段 · 直呼操作',
    goal: '把手机里 12 份 PDF 合并成一份并加上页码，明天开会要用',
    realProblem: '只会一份一份打开看，不知道怎么合成一份连续编号的文件',
    scopeSize: '[单点概念] 一次性操作，做完就结束，不需要跨情境迁移',
    keyStages: ['合并 12 份 PDF 并连续编页码'],
    firstDeliverable: '一份页码连续、顺序正确的合并版 PDF',
    sessionsLengthMin: 20,
    timeHorizon: '明天开会前',
    timeBudget: '今晚 20 分钟',
  },
  {
    tag: 'skill-module-excel',
    expect: '2–3 阶段',
    goal: '每周要把十几个门店的 Excel 周报合并成一张表再做透视，想学会自己搭这套流程',
    realProblem: '表头上方有大标题和空行，直接读会把大标题当列名；合并后列名对不上，每次都要手工改半小时',
    scopeSize: '[技能模块] 读表参数、列名对齐、合并去重、透视汇总四个环节，各需一次以上坐学',
    keyStages: ['定位表头并读成列名正确的干净表', '对齐各店列名并合并去重', '按门店与日期透视汇总并核对合计'],
    firstDeliverable: '一套能每周重复跑的合并+透视流程，本周周报用它一次产出',
    sessionsLengthMin: 40,
    timeHorizon: '一个月',
    timeBudget: '每周三次，每次四十分钟',
  },
  {
    tag: 'skill-module-sql',
    expect: '2–3 阶段',
    goal: '想学会自己定位线上慢查询，别再每次都找 DBA 看',
    realProblem: 'EXPLAIN 出来一堆列看不懂，不知道哪一列说明走了全表扫描，也不知道索引为什么没生效',
    scopeSize: '[技能模块] 执行计划读法、索引选择性、改写验证三个环节',
    keyStages: ['把 EXPLAIN 读成慢因判断', '判断索引为什么没被用上', '改写查询并用对照验证'],
    firstDeliverable: '对 3 条真实慢查询各写一份慢因判断与改写方案',
    sessionsLengthMin: 45,
    timeHorizon: '两个月',
    timeBudget: '每周末两次，每次一小时',
  },
  {
    tag: 'full-subject-grammar',
    expect: '4–6 阶段',
    goal: '想把英语从句与非谓语从头系统学一遍，能自己分析长难句',
    realProblem: '长句里分不清哪个是谓语，从句套从句就看丢主干，写作时也不敢用非谓语',
    scopeSize: '[完整学科] 句子骨架、从句、非谓语、复杂句分析四个模块，各自需要多节',
    keyStages: ['句子骨架与谓语判断', '定语从句与状语从句的边界', '非谓语三种形式的判别', '长难句分层还原'],
    firstDeliverable: '给 10 个长难句，不看解析逐个划出主干并说明每层修饰关系',
    sessionsLengthMin: 35,
    timeHorizon: '三个月',
    timeBudget: '每周四次，每次半小时',
  },
  {
    tag: 'full-subject-econ',
    expect: '4–6 阶段',
    goal: '想系统学宏观经济学，能看懂财经新闻里的政策讨论',
    realProblem: '看到降准降息只会想到放水，说不清它通过什么链条影响产出与通胀，也分不清短期与长期',
    scopeSize: '[完整学科] 国民收入核算、短期波动模型、货币与政策、增长与长期四块',
    keyStages: ['国民收入核算口径', '短期波动与乘数', '货币政策和传导链', '增长与长期供给面'],
    firstDeliverable: '拿一条真实政策新闻，写出它的传导链、影响哪个变量、以及短期与长期的分歧点',
    sessionsLengthMin: 45,
    timeHorizon: '四个月',
    timeBudget: '每周三次，每次一小时',
  },
];

interface CaseOutcome {
  tag: string;
  expect: string;
  ok: boolean;
  pathId: string | null;
  stages: number;
  tasks: number;
  hours: number | null;
  sumMinutesHours: number | null;
  hoursMatch: boolean | null;
  stageHours: Array<{ stage: number; stored: number | null; fromMinutes: number | null; match: boolean }>;
  codeOverrides: Array<Record<string, unknown> | null>;
  stageTaskCounts: number[];
  icapLeak: boolean;
  elapsedSec: number;
  errors: string[];
}

async function pickUserId(): Promise<string> {
  const explicit = arg('user');
  if (explicit) return explicit;
  const row = await prisma.users.findFirst({
    where: { isVirtualLearner: true } as any,
    select: { id: true, name: true },
    orderBy: { createdAt: 'asc' },
  });
  if (!row) throw new Error('库里没有虚拟学习者；请用 --user=<userId> 指定');
  console.log(`[probe] 使用虚拟学习者 ${row.id} (${row.name})`);
  return row.id;
}

function buildConversation(userId: string, spec: CaseSpec) {
  const understanding = {
    surface_goal: spec.goal,
    real_problem: spec.realProblem,
    available_resources: { time_budget: spec.timeBudget, time_horizon: spec.timeHorizon },
    success_criteria: { observable_result: spec.firstDeliverable },
    background_experience: '零散接触过，没有系统学过',
    current_baseline: { level: 'beginner' },
    time_dimensions: {
      timeModelVersion: 2,
      sessionsLengthMin: spec.sessionsLengthMin,
      sessionsLengthSource: 'explicit',
      deadlineDate: null,
    },
  };
  const confirmedProposal = {
    learning_direction: `围绕「${spec.keyStages[0]}」先把判断口径立起来，再逐步覆盖其余部分`,
    first_deliverable: spec.firstDeliverable,
    key_stages: spec.keyStages,
    out_of_scope: [],
    scope_size: spec.scopeSize,
  };
  return {
    id: `probe-refactor-${spec.tag}-${Date.now()}`,
    userId,
    description: spec.goal,
    learningPathId: null,
    materialIds: null,
    collectedData: JSON.stringify({
      messages: [],
      understanding,
      collected: understanding,
      confirmedProposal,
    }),
  };
}

function goalResponseFor(spec: CaseSpec) {
  const conversation = buildConversation('unused', spec);
  const data = JSON.parse(conversation.collectedData);
  return {
    userVisible: '好，那就按这个路子走。',
    internal: {
      core: { stage: 'completed', confidence: 0.92, isCompleted: true },
      ext: {
        goalConversation: {
          understanding: data.understanding,
          confirmedProposal: data.confirmedProposal,
          nextQuestions: [],
          collected: data.collected,
        },
      },
    },
  };
}

async function waitForDesign(pathId: string, errors: string[]): Promise<boolean> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let last = '';
  while (Date.now() < deadline) {
    const row = await prisma.learning_paths.findUnique({
      where: { id: pathId },
      select: { aiPromptTemplate: true, status: true },
    });
    let tpl: any = {};
    try { tpl = JSON.parse(row?.aiPromptTemplate || '{}'); } catch { tpl = {}; }
    const taskCount = await prisma.subtasks.count({ where: { milestones: { learningPathId: pathId } } });
    const state = `status=${row?.status} 子任务=${taskCount} kcMapping=${tpl._generation?.kcMapping ? '有' : '(未到)'}`;
    if (state !== last) {
      console.log(`   [stage] ${state}`);
      last = state;
    }
    if (tpl._generation?.kcMapping) return true;
    if (row?.status === 'failed') {
      errors.push(`路径状态 failed：${tpl._generation?.lastError || '(无 lastError)'}`);
      return false;
    }
    await sleep(6000);
  }
  errors.push(`等待 stage 超时（${POLL_TIMEOUT_MS / 1000}s）：${last}`);
  return false;
}

async function inspect(pathId: string, outcome: CaseOutcome): Promise<void> {
  const row = await prisma.learning_paths.findUnique({
    where: { id: pathId },
    select: {
      estimatedHours: true,
      aiPromptTemplate: true,
      milestones: {
        orderBy: { stageNumber: 'asc' },
        select: {
          stageNumber: true,
          estimatedHours: true,
          subtasks: { select: { estimatedMinutes: true } },
        },
      },
    },
  });
  if (!row) { outcome.errors.push('路径读回为空'); return; }
  const stages = row.milestones;
  outcome.stages = stages.length;
  outcome.stageTaskCounts = stages.map((m) => m.subtasks.length);
  outcome.tasks = stages.reduce((sum, m) => sum + m.subtasks.length, 0);

  // 逐阶段：有任务的阶段，落库学时必须 == 任务分钟如实累加（1 位小数，下限 0.1）；
  // 无任务阶段（渐进式尚未展开）保留骨架期估值，不参与这条断言。
  outcome.stageHours = stages.map((m) => {
    const minutes = m.subtasks.reduce((s, t) => s + (Number(t.estimatedMinutes) || 0), 0);
    if (m.subtasks.length === 0) {
      return { stage: m.stageNumber, stored: m.estimatedHours ?? null, fromMinutes: null, match: true };
    }
    const fromMinutes = Math.max(0.1, Math.round((minutes / 60) * 10) / 10);
    const stored = m.estimatedHours ?? null;
    const match = stored !== null && Math.abs(stored - fromMinutes) < 0.051;
    return { stage: m.stageNumber, stored, fromMinutes, match };
  });

  // 路径级展示口径：与生产同一个纯函数（learning.helpers.normalizePathHoursFromTasks）
  const totalMinutes = stages.reduce(
    (sum, m) => sum + m.subtasks.reduce((s, t) => s + (Number(t.estimatedMinutes) || 0), 0),
    0,
  );
  const displayed = normalizePathHoursFromTasks({
    estimatedHours: row.estimatedHours ?? null,
    milestones: stages.map((m) => ({
      estimatedHours: m.estimatedHours ?? null,
      subtasks: m.subtasks.map((t) => ({ estimatedMinutes: t.estimatedMinutes })),
    })),
  });
  outcome.hours = displayed.estimatedHours ?? null;
  const tasklessHours = stages.reduce(
    (sum, m) => sum + (m.subtasks.length === 0 && typeof m.estimatedHours === 'number' ? m.estimatedHours : 0),
    0,
  );
  outcome.sumMinutesHours = totalMinutes > 0
    ? Math.max(0.1, Math.round(((totalMinutes / 60) + tasklessHours) * 10) / 10)
    : null;
  outcome.hoursMatch = outcome.sumMinutesHours === null
    ? outcome.hours === null
    : outcome.hours !== null && Math.abs(outcome.hours - outcome.sumMinutesHours) < 0.051;

  let tpl: any = {};
  try { tpl = JSON.parse(row.aiPromptTemplate || '{}'); } catch { tpl = {}; }
  const designs = tpl.stageDesigns || tpl._generation?.stageDesigns || {};
  outcome.codeOverrides = stages.map((m) => designs[`stage-${m.stageNumber}`]?.codeOverrides ?? null);
  outcome.icapLeak = JSON.stringify(tpl).includes('icapLevel');
  const stageMismatch = outcome.stageHours.filter((s) => !s.match);
  if (stageMismatch.length) {
    outcome.errors.push(`阶段学时与任务分钟不一致：${stageMismatch.map((s) => `S${s.stage} 存${s.stored}/算${s.fromMinutes}`).join('，')}`);
  }
  if (!outcome.hoursMatch) {
    outcome.errors.push(`路径展示学时与任务分钟不一致：展示 ${outcome.hours} / 应为 ${outcome.sumMinutesHours}`);
  }
  if (outcome.icapLeak) outcome.errors.push('模板里仍出现 icapLevel（字段应已退役）');
}

async function runCase(userId: string, spec: CaseSpec, keep: boolean): Promise<CaseOutcome> {
  const outcome: CaseOutcome = {
    tag: spec.tag, expect: spec.expect, ok: false, pathId: null,
    stages: 0, tasks: 0, hours: null, sumMinutesHours: null, hoursMatch: null,
    stageHours: [], codeOverrides: [], stageTaskCounts: [], icapLeak: false, elapsedSec: 0, errors: [],
  };
  const started = Date.now();
  try {
    const conversation = buildConversation(userId, spec);
    const request: any = await (goalConversationService as any).buildGoalPathRequest(
      conversation,
      goalResponseFor(spec),
    );
    const generated: any = await pathOrchestrator.generateFromGoal(request);
    const pathId: string | null = generated?.id || generated?.path?.id || generated?.learningPath?.id || null;
    outcome.pathId = pathId;
    console.log(`   [core] pathId=${pathId} 阶段=${generated?.milestones?.length ?? 'n/a'}`);
    if (!pathId) {
      outcome.errors.push('核心生成未产出 pathId');
      return outcome;
    }
    const designed = await waitForDesign(pathId, outcome.errors);
    if (designed) await inspect(pathId, outcome);
    outcome.ok = designed && outcome.errors.length === 0 && outcome.hoursMatch === true && !outcome.icapLeak
      && outcome.tasks > 0;
    if (!keep && !hasFlag('keep')) {
      // 验收数据保留在库里供人工翻看；--clean 才删（默认保留，方便复盘）
      if (hasFlag('clean')) {
        await prisma.learning_paths.delete({ where: { id: pathId } }).catch((error) => {
          outcome.errors.push(`清理失败：${(error as Error).message}`);
        });
      }
    }
  } catch (error) {
    outcome.errors.push((error as Error)?.message || String(error));
  } finally {
    outcome.elapsedSec = Math.round((Date.now() - started) / 10) / 100;
  }
  return outcome;
}

async function main() {
  const userId = await pickUserId();
  const only = arg('only');
  const picked = only
    ? CASES.filter((_, index) => only.split(',').map((n) => Number(n.trim()) - 1).includes(index))
    : CASES;
  console.log(`[probe] 计划 ${picked.length} 例：${picked.map((c) => c.tag).join(', ')}`);

  const outcomes: CaseOutcome[] = [];
  for (const spec of picked) {
    console.log(`\n=== [${spec.tag}] 预期 ${spec.expect}`);
    console.log(`    目标：${spec.goal}`);
    const outcome = await runCase(userId, spec, false);
    outcomes.push(outcome);
    console.log(`    → 阶段=${outcome.stages} 节=${outcome.tasks} [${outcome.stageTaskCounts.join('+')}] `
      + `学时=${outcome.hours} 任务分钟合计=${outcome.sumMinutesHours} 一致=${outcome.hoursMatch} `
      + `icap泄漏=${outcome.icapLeak} 用时=${outcome.elapsedSec}s ${outcome.ok ? 'PASS' : 'FAIL'}`);
    if (outcome.errors.length) console.log(`    错误：${outcome.errors.join(' | ')}`);
  }

  await backgroundTaskTracker.drain().catch(() => undefined);

  const outDir = path.resolve(__dirname, '..', '..', 'tmp');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'probe-refactor-cross-size.json');
  fs.writeFileSync(outFile, JSON.stringify({ generatedAt: new Date().toISOString(), userId, outcomes }, null, 2));
  console.log(`\n[probe] 明细已写入 ${outFile}`);

  const failed = outcomes.filter((o) => !o.ok);
  console.log(`\n[probe] ${outcomes.length - failed.length}/${outcomes.length} 通过`);
  for (const o of failed) console.log(`  FAIL ${o.tag}: ${o.errors.join(' | ') || '断言未过'}`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main()
  .catch((error) => { console.error('[probe] ERR', error); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); });
