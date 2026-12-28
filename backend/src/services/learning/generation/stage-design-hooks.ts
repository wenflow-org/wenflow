/**
 * Path 阶段任务设计的统一 afterModel Hook 管线（stage: 'path', phase: 'afterModel'）。
 *
 * 将阶段设计产出后的 3 道只读语义观察（动作族复读 / 验收越界 / 文书生产课）与
 * 2 道确定性结构改写（认知动作拓扑重排 + 编号重映射 / 前向引用修复）统一收口到
 * `core/lifecycle-hooks.ts`，保持既有遥测、日志与行为逐字等价。
 */
import { logger } from '../../../utils/logger';
import {
  runTransformHooksSync,
  type HookTraceRecord,
  type SyncTransformHook,
} from '../../../core/lifecycle-hooks';
import { recordDegradation } from '../../../skills/degradation-telemetry';
import {
  orderStageTasksByTopology,
  remapStageTaskReferences,
  repairForwardReferences,
} from '../path-planning-hints';
import { detectCrossStageActionRepeat, type ActionTaskLike } from './stage-cross-stage-action';
import { detectUnjudgeableAcceptance } from './stage-acceptance-guard';
import { detectArtifactProductionTasks, looksLikeCraftSubject } from './stage-artifact-guard';

export interface PathStageTaskLike {
  title?: string;
  type?: string;
  taskType?: unknown;
  description?: string | null;
  [key: string]: unknown;
}

export interface PathStageTopologyOverride {
  before: string[];
  after: string[];
  moved: number;
}

export interface PathStageDesignHookContext {
  pathId: string;
  stageNumber: number;
  globalStageIndex: number;
  priorTasks: ReadonlyArray<Record<string, unknown>>;
  stagePlatformJudgment?: unknown;
  artifactCraftText: string;
}

export interface PathStageDesignHookValue<TTask extends PathStageTaskLike = PathStageTaskLike> {
  tasks: TTask[];
  topologyOverride?: PathStageTopologyOverride;
}

export type PathStageDesignHook<TTask extends PathStageTaskLike = PathStageTaskLike> =
  SyncTransformHook<PathStageDesignHookContext, PathStageDesignHookValue<TTask>>;

const typeSequence = (tasks: unknown[]): string[] =>
  tasks.map((task) => String((task as { type?: unknown } | null)?.type || '?'));

export const PATH_STAGE_DESIGN_HOOKS: readonly PathStageDesignHook[] = [
  {
    id: 'path.stage.action-family-repeat',
    stage: 'path',
    phase: 'afterModel',
    role: 'observe',
    priority: 10,
    failMode: 'open',
    enabled: (ctx) => ctx.globalStageIndex > 0,
    run: (ctx, value) => {
      const actionRepeat = detectCrossStageActionRepeat(
        value.tasks as unknown as readonly ActionTaskLike[],
        ctx.priorTasks as unknown as readonly ActionTaskLike[],
      );
      if (!actionRepeat?.repeated) return { action: 'pass' };
      logger.warn('[stage-action-diversity] 检出跨阶段动作族重复（flagged-only，不重调）', {
        pathId: ctx.pathId,
        stageNumber: ctx.stageNumber,
        repeatedFamilies: actionRepeat.repeatedFamilies,
        previousExamples: actionRepeat.previousExamples,
      });
      recordDegradation({
        source: 'learning/stage-enrichment',
        faultCategory: 'PATH_SEMANTIC_GUARD_OBSERVED',
        severity: 'P3_NOTICE',
        impactedDimensions: ['stage.actionFamilies'],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: `repeatedFamilies=${actionRepeat.repeatedFamilies.join(',')}`.slice(0, 300),
      });
      return { action: 'flag', reason: `repeatedFamilies=${actionRepeat.repeatedFamilies.join(',')}` };
    },
  },
  {
    id: 'path.stage.acceptance-judgeability',
    stage: 'path',
    phase: 'afterModel',
    role: 'observe',
    priority: 20,
    failMode: 'open',
    run: (ctx, value) => {
      const violations = detectUnjudgeableAcceptance(value.tasks as unknown as Array<Record<string, unknown>>);
      if (violations.length === 0) return { action: 'pass' };
      logger.warn('[stage-judgeability] 验收越界（音视频/身体动作类，flagged-only，不重调）', {
        pathId: ctx.pathId,
        stageNumber: ctx.stageNumber,
        platformJudgment: ctx.stagePlatformJudgment ?? null,
        violations: violations.map((v) => v.taskTitle),
      });
      recordDegradation({
        source: 'learning/stage-enrichment',
        faultCategory: 'PATH_SEMANTIC_GUARD_OBSERVED',
        severity: 'P3_NOTICE',
        impactedDimensions: ['stage.judgeability'],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: violations.map((v) => `${v.taskTitle}:${v.matchedTerms.join('/')}`).join(' | ').slice(0, 300),
      });
      return { action: 'flag', reason: `violations=${violations.length}` };
    },
  },
  {
    id: 'path.stage.artifact-production',
    stage: 'path',
    phase: 'afterModel',
    role: 'observe',
    priority: 30,
    failMode: 'open',
    enabled: (ctx) => !looksLikeCraftSubject(ctx.artifactCraftText),
    run: (ctx, value) => {
      const violations = detectArtifactProductionTasks(value.tasks as unknown as Array<Record<string, unknown>>);
      if (violations.length === 0) return { action: 'pass' };
      logger.warn('[stage-artifact] 非创作类路径检出文书生产课（flagged-only，不重调）', {
        pathId: ctx.pathId,
        stageNumber: ctx.stageNumber,
        violations: violations.map((v) => v.taskTitle),
      });
      recordDegradation({
        source: 'learning/stage-enrichment',
        faultCategory: 'PATH_SEMANTIC_GUARD_OBSERVED',
        severity: 'P3_NOTICE',
        impactedDimensions: ['stage.artifactProduction'],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: violations.map((v) => `${v.taskTitle}:${v.matchedSnippet}`).join(' | ').slice(0, 300),
      });
      return { action: 'flag', reason: `violations=${violations.length}` };
    },
  },
  {
    id: 'path.stage.topology-order',
    stage: 'path',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 110,
    failMode: 'open',
    run: (ctx, value) => {
      const orderedTasks = orderStageTasksByTopology(value.tasks);
      const movedCount = orderedTasks.filter((task, index) => task !== value.tasks[index]).length;
      if (movedCount <= 0) return { action: 'pass' };
      const typesBefore = typeSequence(value.tasks);
      const typesAfter = typeSequence(orderedTasks);
      logger.warn('[stage-topology] 阶段内认知动作顺序倒挂，已确定性重排', {
        pathId: ctx.pathId,
        stageNumber: ctx.stageNumber,
        before: typesBefore,
        after: typesAfter,
      });
      const remapped = remapStageTaskReferences(value.tasks, orderedTasks);
      return {
        action: 'rewrite',
        reason: `moved=${movedCount}`,
        value: {
          tasks: remapped,
          topologyOverride: { before: typesBefore, after: typesAfter, moved: movedCount },
        },
      };
    },
  },
  {
    id: 'path.stage.forward-ref-repair',
    stage: 'path',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 120,
    failMode: 'open',
    run: (ctx, value) => {
      const forwardRepair = repairForwardReferences(value.tasks);
      if (forwardRepair.repaired.length === 0) return { action: 'pass' };
      logger.warn('[stage-topology] 前向任务引用已修复', {
        pathId: ctx.pathId,
        stageNumber: ctx.stageNumber,
        repaired: forwardRepair.repaired,
      });
      return {
        action: 'rewrite',
        reason: `repaired=${forwardRepair.repaired.length}`,
        value: {
          ...value,
          tasks: forwardRepair.tasks,
        },
      };
    },
  },
];

export function runPathStageDesignHooks<TTask extends PathStageTaskLike>(
  ctx: PathStageDesignHookContext,
  stageTasks: TTask[],
  hooks: readonly PathStageDesignHook<PathStageTaskLike>[] = PATH_STAGE_DESIGN_HOOKS,
): {
  tasks: TTask[];
  topologyOverride?: PathStageTopologyOverride;
  traces: HookTraceRecord[];
} {
  const { value, traces } = runTransformHooksSync(
    hooks,
    ctx,
    { tasks: stageTasks as PathStageTaskLike[] },
    {
      onError: (hook, error) => {
        logger.warn('[stage-design-hooks] Hook 执行失败（按放行处理）', {
          hookId: hook.id,
          pathId: ctx.pathId,
          stageNumber: ctx.stageNumber,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    },
  );
  return {
    tasks: value.tasks as TTask[],
    topologyOverride: value.topologyOverride,
    traces,
  };
}
