/**
 * 虚拟学习者 · **日期模拟验证**（把路径隔离 / 总负担 / 信号区分固化成可回归断言）
 *
 * 原理：不需要 mock 时间。`learning_metrics.calculatedAt` 取自写入时传入的 `timestamp`
 * （`SessionMetricsInput.timestamp → asOf → metrics.timestamp → calculatedAt`），
 * 读取侧又都按 `asOf` 过滤 —— 所以把"第 N 天的第 K 节课"用**过去的日期**写进去，
 * 再以那一天的 `asOf` 去读，就能在真实代码路径上重放历史。
 *
 * 为了让模拟是**封闭的**（不受学习者真实历史干扰）：
 * - 用独立的模拟路径 `lp_sim_<run>_A/B`（不碰真实路径）；
 * - 模拟日期选在过去，聚合的读取窗口（`calculatedAt <= asOf`）天然排除真实行；
 * - 当日课量（subtasks.completedAt / teaching_sessions.startTime）也只建模拟行的。
 *
 * 三条断言（对应"一天多课、多路径"）：
 *  1. 路径隔离：路径 A 的难课**不改变**路径 B 的演变（B 的第 2 节课接在 B 的第 1 节，而不是 A）；
 *  2. 总负担：一天 3 节课 → 全局疲劳按当日课量上升，而各节课自己的 LSS 互不污染；
 *  3. 信号区分：「这门课难」→ 课内降档但全局节奏不变；「最近太累」→ 全局节奏转 slow + fatigue_high。
 *
 * 用法：
 *   npx ts-node --transpile-only tools/experiments/simulate-learner-days.ts --user=<虚拟学习者ID> --dry-run
 *   npx ts-node --transpile-only tools/experiments/simulate-learner-days.ts --user=<虚拟学习者ID> --apply
 *   （加 --keep 保留模拟数据；默认跑完清理，不留痕迹）
 */
import 'dotenv/config';
import prisma from '../../src/config/database';
import learningStateService from '../../src/services/learning/learning-state.service';
import { updateLearningMetrics } from '../../src/services/metrics/LearningMetricService';
import {
  deriveLearningControlState,
  derivePacing,
  deriveReplanSignal,
} from '../../src/services/learner/LearnerSnapshotService';
import { decideTaskDifficulty, resolveBaselineLevel } from '../../src/services/learner/TaskDifficultyAdjustmentService';
import {
  measureTaskDifficultyEffects,
  recordTaskDifficultyAdjustment,
  summarizeAdjustmentEffects,
} from '../../src/services/learner/TaskDifficultyAdjustmentLedger';
// PMC 负荷模型（2026-10-15）：读侧权威 = 日负荷求和 + 按天 EWMA。断言用它算期望值。
import { replayDailySeries, PMC_KTL_LAMBDA, PMC_LF_LAMBDA } from '../../src/services/learning/learning-load.pmc';
// 日期模拟的"第 dayIndex 天"用平台规范助手（virtual-lab/simulated-day.service）：
// 不 mock 时钟，而是把第 N 天映射为 baseDate + N，日界与 getAggregatedState.dayLoad / ReviewQuotaService 同口径。
import { resolveDayWindow, toDateOnly } from '../../src/modules/virtual-lab/services/simulated-day.service';
import type {
  LearnerDynamicState,
  LearnerKnowledgeMemory,
  LearnerLearningControlState,
} from '../../src/agents/profile-learner-model-agent/types';

/** 完成态单节 LSS（difficulty → lss）：calculateLSS(completed) = difficulty×10×0.8 → 归一到 0-10 → difficulty×0.8 */
const lessonLss = (difficulty: number) => difficulty * 0.8;

export interface SimLesson {
  /** 相对起始日的天数（0 = 起始日） */
  dayOffset: number;
  pathKey: 'A' | 'B' | 'C';
  /** 1-10 主观难度（作为任务基线） */
  difficulty: number;
  durationMinutes: number;
  /** 是否记录难度调整锚点（留痕，供效果度量对账） */
  recordAdjustment?: boolean;
  /** 是否**真的按调整后的难度执行**本节（false = 对照） */
  applyAdjustment?: boolean;
}

export interface SimPlan {
  days: number;
  lessons: SimLesson[];
}

/**
 * 默认剧本：
 * - 第 1 天：路径 A 连上两节难课（difficulty 9，**只判定不执行** = 对照）
 *            路径 C 连上两节难课（difficulty 9，**按调整执行** = 实验组）
 *   → 断言"路径隔离"与"难度调整的效果度量"（同类降档理由是否缓解）
 * - 第 2 天：路径 B 两节常规课（difficulty 5）→ B 应只接自己的第 1 节
 * - 第 3 天：一天三节、跨两条路径 → 用于断言"当日课量 → 全局疲劳"
 */
export function buildDefaultPlan(): SimPlan {
  return {
    days: 3,
    lessons: [
      { dayOffset: 0, pathKey: 'A', difficulty: 10, durationMinutes: 45, recordAdjustment: true },
      { dayOffset: 0, pathKey: 'A', difficulty: 10, durationMinutes: 45, recordAdjustment: true },
      { dayOffset: 0, pathKey: 'C', difficulty: 10, durationMinutes: 45, recordAdjustment: true },
      { dayOffset: 0, pathKey: 'C', difficulty: 10, durationMinutes: 45, recordAdjustment: true, applyAdjustment: true },
      { dayOffset: 1, pathKey: 'B', difficulty: 5, durationMinutes: 30 },
      { dayOffset: 1, pathKey: 'B', difficulty: 5, durationMinutes: 30 },
      { dayOffset: 2, pathKey: 'A', difficulty: 5, durationMinutes: 30 },
      { dayOffset: 2, pathKey: 'B', difficulty: 5, durationMinutes: 30 },
      { dayOffset: 2, pathKey: 'A', difficulty: 6, durationMinutes: 30 },
    ],
  };
}

export function lessonsForDay(plan: SimPlan, dayOffset: number): SimLesson[] {
  return plan.lessons.filter((lesson) => lesson.dayOffset === dayOffset);
}

export function parseArgs(argv: string[]): { apply: boolean; keep: boolean; user: string | null } {
  const args = { apply: false, keep: false, user: null as string | null };
  for (const arg of argv) {
    if (arg === '--dry-run') args.apply = false;
    else if (arg === '--apply') args.apply = true;
    else if (arg === '--keep') args.keep = true;
    else if (arg.startsWith('--user=')) args.user = arg.slice('--user='.length).trim() || null;
    else if (arg) throw new Error(`未知参数：${arg}`);
  }
  return args;
}

interface Assertion {
  name: string;
  pass: boolean;
  detail: string;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.user) {
    throw new Error('必须显式指定 --user=<虚拟学习者ID>（避免误污染真实账号）');
  }
  const userId = args.user;
  const user = await prisma.users.findUnique({ where: { id: userId }, select: { id: true, name: true } });
  if (!user) throw new Error(`用户不存在：${userId}`);

  const runId = `sim${Date.now().toString(36)}`;
  // 起始日：30 天前的 UTC 日（过去 → 聚合读取天然排除学习者真实行）
  const baseDate = toDateOnly(new Date(Date.now() - 30 * 24 * 3600_000));
  const dayStart = (offset: number) => resolveDayWindow(baseDate, offset).dayStart;
  const simulatedDay = (offset: number) => resolveDayWindow(baseDate, offset).simulatedDay;
  // 课放在当天上午：UTC 09:00 起，一天多节按小时排
  const lessonTime = (offset: number, indexInDay: number) =>
    new Date(dayStart(offset).getTime() + (9 + indexInDay) * 3600_000);
  /**
   * 观察时刻 = 规范助手的 `asOf`（当天 23:59:59.999，UTC 日末）。
   * 之所以能直接用：自然衰减已统一到 **UTC 日界**（与日模拟/每日配额/当日课量同口径），
   * 当天写完的课在当天日末读到的日差是 0，不会再出现"白多衰减一天"。
   */
  const dayAsOf = (offset: number) => resolveDayWindow(baseDate, offset).asOf;

  const plan = buildDefaultPlan();
  const pathIds: Record<'A' | 'B' | 'C', string> = { A: `lp_${runId}_a`, B: `lp_${runId}_b`, C: `lp_${runId}_c` };

  console.log(`[sim] 学习者 ${user.name || userId}｜run=${runId}｜模拟天数 ${plan.days}｜起始日 ${baseDate}（第 1 天 = ${simulatedDay(0)}）`);
  console.log(`[sim] 模拟路径 A=${pathIds.A}(对照)  B=${pathIds.B}  C=${pathIds.C}(实验:按调整执行)`);
  for (let day = 0; day < plan.days; day += 1) {
    const dayLessons = lessonsForDay(plan, day);
    console.log(`  day${day} (${dayStart(day).toISOString().slice(0, 10)}) : ${dayLessons.map((l) => `${l.pathKey} d${l.difficulty}/${l.durationMinutes}min`).join('  ')}`);
  }
  const day3Lessons = lessonsForDay(plan, 2);
  console.log(`[sim] 第 3 天课量= ${day3Lessons.length} 节（PMC 口径：当日负荷求和 = ${day3Lessons.reduce((s, l) => s + lessonLss(l.difficulty), 0).toFixed(2)}）`);

  if (!args.apply) {
    console.log('\n[sim] dry-run 结束（未写库）。确认剧本后跑 --apply');
    return;
  }

  const baseKnowledge = {
    globalSignals: { fragileConcepts: [], strugglingConcepts: [], masteredConcepts: [] },
    globalBackground: { blockedFoundations: [] },
  } as unknown as LearnerKnowledgeMemory;

  /** 与课堂接线同口径：用"本节开始前"的路径级状态 + 全局聚合 → 难度决策 */
  const decideForLesson = async (input: { userId: string; pathId: string; at: Date; baselineLevel: number }) => {
    const [pathState, globalAggregate] = await Promise.all([
      learningStateService.getCurrentState(input.userId, { pathId: input.pathId, asOf: input.at }),
      learningStateService.getAggregatedState(input.userId, { asOf: input.at }),
    ]);
    const globalMetrics = globalAggregate?.metrics ?? { lss: 0, ktl: 0, lf: 0, lsb: 0, timestamp: input.at };
    const control = deriveLearningControlState({
      dynamicState: {
        metrics: globalMetrics, recentTrend: 'stable',
        fatigueRisk: globalMetrics.lf >= 6 ? 'high' : 'low',
        confidenceTrend: 'stable', recentSessionQuality: 'mixed',
        recommendedPacing: derivePacing(globalMetrics.lf, globalMetrics.ktl),
        recommendedInteraction: { hintTiming: 'delayed', encouragement: 'medium', challenge: 'medium' },
      } as unknown as LearnerDynamicState,
      knowledgeMemory: baseKnowledge,
      ...(pathState ? { lessonMetrics: { lss: pathState.lss, ktl: pathState.ktl, lf: pathState.lf, lsb: pathState.lsb } } : {}),
    });
    const decision = decideTaskDifficulty({
      baselineLevel: input.baselineLevel,
      globalMetrics,
      lessonMetrics: pathState ? { lss: pathState.lss, ktl: pathState.ktl, lf: pathState.lf, lsb: pathState.lsb } : null,
      learningControlState: control,
      fatigueRisk: globalMetrics.lf >= 6 ? 'high' : 'low',
      recommendedPacing: derivePacing(globalMetrics.lf, globalMetrics.ktl),
      knowledgeSignals: { fragileCount: 0, strugglingCount: 0, prerequisiteGapCount: 0 },
    });
    return { decision, pathState, globalMetrics };
  };

  const createdSubtasks: string[] = [];
  const createdSessions: string[] = [];
  const assertions: Assertion[] = [];

  try {
    // 1) 建两条模拟路径（+里程碑，subtasks 需要 FK）
    for (const key of ['A', 'B', 'C'] as const) {
      await prisma.learning_paths.create({
        data: {
          id: pathIds[key], userId, title: `[sim ${runId}] 路径${key}`, status: 'active',
          createdAt: dayStart(0), updatedAt: dayStart(0),
        },
      });
      await prisma.milestones.create({
        data: {
          id: `ms_${runId}_${key}`, learningPathId: pathIds[key], stageNumber: 1,
          title: `[sim ${runId}] 阶段1`, status: 'in_progress', order: 1,
          createdAt: dayStart(0), updatedAt: dayStart(0),
        },
      });
    }

    // 2) 按天重放（真实写入路径：updateLearningMetrics + 回填日期）
    const rowByLesson = new Map<string, { lss: number; ktl: number; lf: number; lsb: number }>();
    // 逐日负荷（按路径 + 全局）：PMC 读侧权威 = 这些日负荷之和的按天重放
    const loadsByPath = new Map<string, Map<number, number>>();
    const loadsByDay = new Map<number, number>();
    const recordLoad = (pathKey: string, day: number, lss: number) => {
      if (!loadsByPath.has(pathKey)) loadsByPath.set(pathKey, new Map());
      const m = loadsByPath.get(pathKey)!;
      m.set(day, (m.get(day) ?? 0) + lss);
      loadsByDay.set(day, (loadsByDay.get(day) ?? 0) + lss);
    };
    for (let day = 0; day < plan.days; day += 1) {
      const dayLessons = lessonsForDay(plan, day);
      for (let index = 0; index < dayLessons.length; index += 1) {
        const lesson = dayLessons[index];
        const at = lessonTime(day, index);
        const taskId = `sim-${runId}-d${day}-${index}`;
        await prisma.subtasks.create({
          data: {
            id: taskId, milestoneId: `ms_${runId}_${lesson.pathKey}`, userId,
            title: `[sim] day${day}#${index}`, status: 'completed', completedAt: at,
            estimatedMinutes: lesson.durationMinutes, createdAt: at, updatedAt: at,
          },
        });
        createdSubtasks.push(taskId);
        const sessionId = `ts_${runId}_d${day}_${index}`;
        await prisma.teaching_sessions.create({
          data: {
            id: sessionId, userId, taskId, learningPathId: pathIds[lesson.pathKey],
            milestoneId: `ms_${runId}_${lesson.pathKey}`, subject: 'sim', topic: `[sim] day${day}#${index}`,
            status: 'completed', startTime: at, endTime: new Date(at.getTime() + lesson.durationMinutes * 60_000),
            duration: lesson.durationMinutes, createdAt: at, updatedAt: at,
          },
        });
        createdSessions.push(sessionId);

        // 难度调整：先按"本节开始前"的状态判定（与课堂接线同口径），再决定本节实际难度
        let effectiveDifficulty = lesson.difficulty;
        if (lesson.recordAdjustment || lesson.applyAdjustment) {
          const decided = await decideForLesson({
            userId, pathId: pathIds[lesson.pathKey], at, baselineLevel: lesson.difficulty,
          });
          if (decided.decision.reasons.length > 0) {
            await recordTaskDifficultyAdjustment({
              userId,
              taskId,
              pathId: pathIds[lesson.pathKey],
              sessionId,
              occurredAt: at,
              baseline: decided.decision.baseline,
              adjusted: decided.decision.adjusted,
              direction: decided.decision.direction,
              reasons: decided.decision.reasons,
              applied: lesson.applyAdjustment === true,
              evidence: decided.decision.evidence as unknown as Record<string, unknown>,
            });
          }
          if (lesson.applyAdjustment) effectiveDifficulty = decided.decision.adjusted;
        }

        await updateLearningMetrics({
          userId,
          taskId,
          pathId: pathIds[lesson.pathKey],
          durationMinutes: lesson.durationMinutes,
          subjectiveDifficulty: effectiveDifficulty,
          completed: true,
          timestamp: at,
        });
        const row = await prisma.learning_metrics.findFirst({
          where: { userId, taskId },
          select: { lss: true, ktl: true, lf: true, lsb: true },
        });
        if (row) {
          const lssRow = Number(row.lss);
          rowByLesson.set(`${day}-${index}`, {
            lss: lssRow, ktl: Number(row.ktl), lf: Number(row.lf), lsb: Number(row.lsb),
          });
          recordLoad(lesson.pathKey, day, lssRow);
        }
      }
    }

    /** 逐日负荷 → PMC 末值（按天推进，缺日以 0 参与自然回落） */
    const pmcFromLoads = (byDay: Map<number, number>, upToDayInclusive: number) => {
      const seq: number[] = [];
      for (let d = 0; d <= upToDayInclusive; d += 1) seq.push(byDay.get(d) ?? 0);
      const points = replayDailySeries(seq);
      return points.length ? points[points.length - 1] : { ktl: 0, lf: 0, lsb: 0, dayLoad: 0 };
    };

    const stateAt = async (pathKey: 'A' | 'B', day: number) =>
      learningStateService.getCurrentState(userId, { pathId: pathIds[pathKey], asOf: dayAsOf(day) });

    // ── 断言 1：路径隔离（路径 B 的 PMC 只吃 B 自己的日负荷，不吃路径 A 的难课）
    const pathBStateDay1 = await stateAt('B', 1);
    const pathBExpected = pmcFromLoads(loadsByPath.get('B') ?? new Map(), 1);
    const globalExpectedDay1 = pmcFromLoads(loadsByDay, 1);
    const pathBIsIsolated = pathBStateDay1 != null
      && Math.abs(pathBStateDay1.ktl - pathBExpected.ktl) < 1e-3
      && Math.abs(pathBStateDay1.lf - pathBExpected.lf) < 1e-3;
    const pathBDiffersFromGlobal = pathBStateDay1 != null
      && Math.abs(pathBStateDay1.ktl - globalExpectedDay1.ktl) > 0.2; // 全局含路径 A 的难课，路径 B 不含
    assertions.push({
      name: '路径隔离：路径 B 的负荷只由 B 自己的日负荷重放（不接路径 A 的难课）',
      pass: pathBIsIsolated && pathBDiffersFromGlobal,
      detail: `路径B(day1) ktl ${pathBStateDay1?.ktl} lf ${pathBStateDay1?.lf}`
        + `｜期望(仅B) ktl ${pathBExpected.ktl.toFixed(4)} lf ${pathBExpected.lf.toFixed(4)}`
        + `｜全局含A ktl ${globalExpectedDay1.ktl.toFixed(4)} lf ${globalExpectedDay1.lf.toFixed(4)}`
        + `｜隔离=${pathBIsIsolated} 异于全局=${pathBDiffersFromGlobal}`,
    });

    // ── 断言 2：一天 3 节课 → 日负荷求和进 PMC；各节课 LSS 各自独立
    const day3 = lessonsForDay(plan, 2);
    const day3Minutes = day3.reduce((sum, lesson) => sum + lesson.durationMinutes, 0);
    const aggregateDay3 = await learningStateService.getAggregatedState(userId, { asOf: dayAsOf(2) });
    const perLessonLssOk = day3.every((lesson, index) => {
      const row = rowByLesson.get(`2-${index}`);
      return row != null && Math.abs(row.lss - lesson.difficulty * 0.8) < 1e-6;
    });
    const globalExpectedDay3 = pmcFromLoads(loadsByDay, 2);
    // 第 3 天当日负荷 = 三节之和
    const day3Load = loadsByDay.get(2) ?? 0;
    const day3LoadSum = day3.reduce((s, l) => s + lessonLss(l.difficulty), 0);
    assertions.push({
      name: '总负担：同一日的多节课 → 日负荷求和进 PMC（KTL/LF 反映当日总量）',
      pass: Boolean(aggregateDay3)
        && aggregateDay3!.dayLoad.lessons === day3.length
        && aggregateDay3!.dayLoad.fatigueBonus === 0   // PMC 已把课量求和进 KTL/LF，不再外挂加成
        && Math.abs(day3Load - day3LoadSum) < 1e-6
        && Math.abs(aggregateDay3!.metrics.ktl - globalExpectedDay3.ktl) < 1e-3
        && Math.abs(aggregateDay3!.metrics.lf - globalExpectedDay3.lf) < 1e-3
        && perLessonLssOk,
      detail: `课量 ${aggregateDay3?.dayLoad.lessons}/${aggregateDay3?.dayLoad.minutes}min 加成 ${aggregateDay3?.dayLoad.fatigueBonus}（期望 0）`
        + `｜day3 负荷 ${day3Load.toFixed(3)}（=三节之和 ${day3LoadSum.toFixed(3)}）`
        + `｜全局 ktl ${aggregateDay3?.metrics.ktl}（期望 ${globalExpectedDay3.ktl.toFixed(4)}）`
        + ` lf ${aggregateDay3?.metrics.lf}（期望 ${globalExpectedDay3.lf.toFixed(4)}）`
        + `｜各课 LSS 独立 ${perLessonLssOk}`,
    });

    // ── 断言 3：信号区分「这门课难」vs「最近太累」
    const aggregateDay1 = await learningStateService.getAggregatedState(userId, { asOf: dayAsOf(0) });
    const pathAState = await stateAt('A', 0);
    const hardLessonControl = aggregateDay1 && pathAState
      ? deriveLearningControlState({
          dynamicState: {
            metrics: aggregateDay1.metrics, recentTrend: 'stable', fatigueRisk: aggregateDay1.metrics.lf >= 6 ? 'high' : 'low',
            confidenceTrend: 'stable', recentSessionQuality: 'mixed', recommendedPacing: 'moderate',
            recommendedInteraction: { hintTiming: 'delayed', encouragement: 'medium', challenge: 'medium' },
          } as unknown as LearnerDynamicState,
          knowledgeMemory: baseKnowledge,
          lessonMetrics: { lss: pathAState.lss, ktl: pathAState.ktl, lf: pathAState.lf, lsb: pathAState.lsb },
        })
      : null;
    const hardLessonReplan = aggregateDay1 && hardLessonControl
      ? deriveReplanSignal({
          dynamicState: { metrics: aggregateDay1.metrics, recentTrend: 'stable', fatigueRisk: aggregateDay1.metrics.lf >= 6 ? 'high' : 'low' } as unknown as LearnerDynamicState,
          learningControlState: hardLessonControl,
          knowledgeMemory: baseKnowledge,
        })
      : null;

    // "最近太累"：急性/慢性比明显超载（acwr = lf/ktl ≥ 1.5）+ 趋势下滑
    const tiredMetrics = { lss: 3, ktl: 5, lf: 8.5, lsb: -3.5 }; // acwr=1.7
    const tiredPacing = derivePacing(tiredMetrics.lf, tiredMetrics.ktl);
    const tiredReplan = deriveReplanSignal({
      dynamicState: { metrics: tiredMetrics, recentTrend: 'declining', fatigueRisk: 'high' } as unknown as LearnerDynamicState,
      learningControlState: { reviewPriority: 'medium' } as unknown as LearnerLearningControlState,
      knowledgeMemory: baseKnowledge,
    });

    // ── 断言 4：任务级难度由学习者模型驱动，且路径之间隔离
    const baselineOfMediumTask = resolveBaselineLevel({ cognitiveLoad: 'medium' });
    const globalOnlyControl = deriveLearningControlState({
      dynamicState: {
        metrics: aggregateDay1?.metrics ?? tiredMetrics, recentTrend: 'stable', fatigueRisk: 'low',
        confidenceTrend: 'stable', recentSessionQuality: 'mixed', recommendedPacing: 'moderate',
        recommendedInteraction: { hintTiming: 'delayed', encouragement: 'medium', challenge: 'medium' },
      } as unknown as LearnerDynamicState,
      knowledgeMemory: baseKnowledge,
    });
    const decisionForPathA = aggregateDay1 && pathAState && hardLessonControl
      ? decideTaskDifficulty({
          baselineLevel: baselineOfMediumTask,
          globalMetrics: aggregateDay1.metrics,
          lessonMetrics: { lss: pathAState.lss, ktl: pathAState.ktl, lf: pathAState.lf, lsb: pathAState.lsb },
          learningControlState: hardLessonControl,
          fatigueRisk: aggregateDay1.metrics.lf >= 6 ? 'high' : 'low',
          recommendedPacing: derivePacing(aggregateDay1.metrics.lf, aggregateDay1.metrics.ktl),
          knowledgeSignals: { fragileCount: 0, strugglingCount: 0, prerequisiteGapCount: 0 },
        })
      : null;
    const decisionForPathB = aggregateDay1
      ? decideTaskDifficulty({
          baselineLevel: baselineOfMediumTask,
          globalMetrics: aggregateDay1.metrics,
          lessonMetrics: null,                       // 路径 B 此刻还没有历史
          learningControlState: globalOnlyControl,
          fatigueRisk: aggregateDay1.metrics.lf >= 6 ? 'high' : 'low',
          recommendedPacing: derivePacing(aggregateDay1.metrics.lf, aggregateDay1.metrics.ktl),
          knowledgeSignals: { fragileCount: 0, strugglingCount: 0, prerequisiteGapCount: 0 },
        })
      : null;

    const pathLevelReasons = ['lesson_stress_high', 'path_load_unbalanced'];
    assertions.push({
      name: '任务级难度：路径级证据只作用于本路径（A 因本路径压力降档，B 不借用任何路径级证据）',
      pass: Boolean(decisionForPathA && decisionForPathB)
        && decisionForPathA!.direction === 'decrease'
        && decisionForPathA!.adjusted === baselineOfMediumTask - 1
        && decisionForPathA!.reasons.includes('lesson_stress_high')
        && decisionForPathB!.reasons.every((reason) => !pathLevelReasons.includes(reason)),
      detail: `基线 ${baselineOfMediumTask}（medium 任务）`
        + `｜路径A(有历史, lss ${pathAState?.lss}) → ${decisionForPathA?.direction} ${decisionForPathA?.adjusted}`
        + ` reasons=${JSON.stringify(decisionForPathA?.reasons ?? [])}`
        + `｜路径B(无历史) → ${decisionForPathB?.direction} ${decisionForPathB?.adjusted}`
        + ` reasons=${JSON.stringify(decisionForPathB?.reasons ?? [])}（不得含路径级理由）`,
    });

    // ── 断言 5：难度调整的效果度量（同类降档理由是否缓解；对照 vs 执行）
    // 只取**本次模拟**的锚点（该账号可能有真实历史锚点，混入会污染对照/执行分组）
    const { effects, groups: rawGroups } = await measureTaskDifficultyEffects({
      userId,
      since: new Date(dayStart(0).getTime() - 3600_000),
    });
    const simEffects = effects.filter((effect) => effect.taskId.startsWith(`sim-${runId}-`));
    const groups = summarizeAdjustmentEffects(simEffects);
    const appliedGroup = groups.find((group) => group.reason === 'lesson_stress_high' && group.applied);
    const controlGroup = groups.find((group) => group.reason === 'lesson_stress_high' && !group.applied);
    assertions.push({
      name: '效果度量：按调整执行 → 同类降档理由缓解；只判定不执行（对照）→ 仍触发',
      pass: Boolean(appliedGroup && controlGroup)
        && appliedGroup!.relieved === appliedGroup!.total
        && controlGroup!.relieved === 0,
      detail: `模拟锚点 ${simEffects.length}/${effects.length} 条（已排除该账号真实历史 ${rawGroups ? effects.length - simEffects.length : 0} 条）`
        + `｜lesson_stress_high：执行组 缓解 ${appliedGroup?.relieved}/${appliedGroup?.total}`
        + `（Δlsb ${appliedGroup?.avgLsbDelta}）｜对照组 缓解 ${controlGroup?.relieved}/${controlGroup?.total}`
        + `（Δlsb ${controlGroup?.avgLsbDelta}）`,
    });

    // ── 断言 6：跨天恢复 —— PMC 空闲日以 0 参与（KTL/LF 按 λ^d 降）；超窗口路径不再参与全局分解
    const decayDayMs = 24 * 3600_000;
    const pathAAtDay2 = await learningStateService.getCurrentState(userId, { pathId: pathIds.A, asOf: dayAsOf(2) });
    const pathAAtPlus3 = await learningStateService.getCurrentState(userId, {
      pathId: pathIds.A,
      asOf: new Date(dayAsOf(2).getTime() + 3 * decayDayMs),
    });
    const pathAAtPlus20Agg = await learningStateService.getAggregatedState(userId, {
      asOf: new Date(dayAsOf(2).getTime() + 20 * decayDayMs),
    });
    const simPaths = [pathIds.A, pathIds.B, pathIds.C];
    // activePathIds = 活跃窗口内仍算"当前总负担"的路径；超窗路径不再出现（perPath 仍完整返回供审计）
    const stillVotingAt20 = (pathAAtPlus20Agg?.activePathIds ?? []).filter((id) => simPaths.includes(id));

    const decayDays = 3;
    // LSS 仍按日因子回落（单节瞬时压力）；KTL/LF 走 PMC 空闲日（0 负荷）推进 = λ^d
    const decayExpectedLss = Number(pathAAtDay2?.lss) * 0.82 ** decayDays;
    const decayExpectedKtl = Number(pathAAtDay2?.ktl) * PMC_KTL_LAMBDA ** decayDays;
    const decayExpectedLf = Number(pathAAtDay2?.lf) * PMC_LF_LAMBDA ** decayDays;
    const decayOk = Boolean(pathAAtDay2 && pathAAtPlus3)
      && Math.abs(Number(pathAAtPlus3!.lss) - decayExpectedLss) < 1e-2
      && Math.abs(Number(pathAAtPlus3!.ktl) - decayExpectedKtl) < 1e-2
      && Math.abs(Number(pathAAtPlus3!.lf) - decayExpectedLf) < 1e-2;

    assertions.push({
      name: '跨天恢复：PMC 空闲日以 0 参与（KTL×λk^d / LF×λl^d），LSS 按 0.82^d 回落；超窗口路径不再出现在全局分解',
      pass: decayOk && stillVotingAt20.length === 0,
      detail: `+3 天：lss ${pathAAtPlus3?.lss}（期望 ${decayExpectedLss.toFixed(4)}）`
        + ` ktl ${pathAAtPlus3?.ktl}（期望 ${decayExpectedKtl.toFixed(4)}）`
        + ` lf ${pathAAtPlus3?.lf}（期望 ${decayExpectedLf.toFixed(4)}）→ ${decayOk ? '吻合' : '不符'}`
        + `｜+20 天仍在全局分解的模拟路径：${stillVotingAt20.length} 条（期望 0）`,
    });

    assertions.push({
      name: '信号区分：单课难 → 课内降档、全局节奏不变；最近太累 → 全局 slow + fatigue_high',
      pass: Boolean(aggregateDay1 && pathAState && hardLessonControl && hardLessonReplan)
        && hardLessonControl!.paceMode === 'recover'                       // 课内：这门课难 → 降档
        && hardLessonControl!.challengeLevelCap === 'low'
        && derivePacing(aggregateDay1!.metrics.lf, aggregateDay1!.metrics.ktl) === 'moderate'  // 全局：仍不减速
        && !hardLessonReplan!.reasonCodes.includes('fatigue_high')
        && tiredPacing === 'slow'
        && tiredReplan.reasonCodes.includes('fatigue_high'),
      detail: `课内状态(路径A) lss ${pathAState?.lss} ktl ${pathAState?.ktl} lf ${pathAState?.lf}`
        + `｜课内 ${hardLessonControl?.paceMode}/${hardLessonControl?.challengeLevelCap}`
        + ` 全局 pacing=${aggregateDay1 ? derivePacing(aggregateDay1.metrics.lf, aggregateDay1.metrics.ktl) : '-'}`
        + `（全局 lss ${aggregateDay1?.metrics.lss} lf ${aggregateDay1?.metrics.lf}）`
        + ` reasonCodes=${JSON.stringify(hardLessonReplan?.reasonCodes ?? [])}`
        + `｜疲劳态：pacing=${tiredPacing} reasonCodes=${JSON.stringify(tiredReplan.reasonCodes)}`,
    });

    console.log('\n[sim] 断言结果：');
    for (const assertion of assertions) {
      console.log(`  ${assertion.pass ? 'PASS' : 'FAIL'}  ${assertion.name}`);
      console.log(`        ${assertion.detail}`);
    }
    const failed = assertions.filter((assertion) => !assertion.pass).length;
    console.log(`[sim] ${assertions.length - failed}/${assertions.length} 通过`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    if (args.keep) {
      console.log(`[sim] --keep：保留模拟数据（run=${runId}，路径前缀 lp_${runId}）`);
    } else {
      await prisma.learning_metrics.deleteMany({ where: { userId, taskId: { startsWith: `sim-${runId}` } } });
      await prisma.learner_evidence.deleteMany({ where: { userId, taskId: { startsWith: `sim-${runId}` } } });
      await prisma.teaching_sessions.deleteMany({ where: { id: { in: createdSessions } } });
      await prisma.subtasks.deleteMany({ where: { id: { in: createdSubtasks } } });
      await prisma.milestones.deleteMany({ where: { id: { startsWith: `ms_${runId}` } } });
      // 按 run 前缀清理（曾用显式路径列表 → 漏掉后来新增的路径 C，留下残渣）
      await prisma.learning_paths.deleteMany({ where: { id: { startsWith: `lp_${runId}` } } });
      console.log(`[sim] 已清理模拟数据（run=${runId}）`);
    }
  }
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error(error);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
