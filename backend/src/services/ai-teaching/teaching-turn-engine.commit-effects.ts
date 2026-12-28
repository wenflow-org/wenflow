/**
 * 教学回合提交后旁路副作用（stage: 'teaching', phase: 'afterCommit', role: 'effect'）。
 *
 * 统一经 `core/lifecycle-hooks.ts` 逐条隔离执行（`failMode: 'open'`）：
 * 1. 假设推演结构变更异步判定入队
 * 2. 结构化误解台账写入（与 ktEstimate 同源概念归属）
 * 3. ktEstimate 跨会话 EMA 回写
 * 4. teaching-observer 旁路观测入队
 */
import { logger } from '../../utils/logger';
import {
  runSideEffectHooks,
  type HookTraceRecord,
  type SideEffectHook,
} from '../../core/lifecycle-hooks';
import { enqueueSchemaHypothesisDetection, shouldDetectSchemaHypothesis } from './teaching-schema-hypothesis';
import { memoryTraceService } from '../memory/memory-trace.service';
import { recordMisconceptions, rerouteMisconceptionConceptKey } from '../learner/misconception-ledger.service';
import { resolveCheckpointConceptAttribution, type CheckpointConceptAttribution } from './checkpoint-shared';
import { enqueueTurnObservation } from './teaching-observer.service';
import type {
  TeachingTurnCommitEffectsBaseResult,
  TeachingTurnCommitEffectsInput,
} from './teaching-turn-engine.types';

export interface TeachingCommitEffectHookContext {
  typedCtx: TeachingTurnCommitEffectsInput;
  baseRevision: number;
  baseAiResponse: string;
  /** 本回合唯一概念归属：误解台账与 ktEstimate 共享此归属源（#109）。 */
  checkpointConceptAttribution: CheckpointConceptAttribution | null;
  justPassedExitTicketKey: string | null;
}

export type TeachingCommitEffectHook = SideEffectHook<TeachingCommitEffectHookContext>;

export const TEACHING_COMMIT_EFFECT_HOOKS: readonly TeachingCommitEffectHook[] = [
  {
    id: 'teaching.commit.schema-hypothesis',
    stage: 'teaching',
    phase: 'afterCommit',
    role: 'effect',
    priority: 10,
    failMode: 'open',
    enabled: ({ typedCtx }) =>
      shouldDetectSchemaHypothesis(typedCtx.schemaHypothesis, Boolean(typedCtx.checkpointCandidate)),
    run: ({ typedCtx }) => {
      enqueueSchemaHypothesisDetection({
        sessionId: typedCtx.sessionId,
        revision: typedCtx.session.revision + 1,
        learnerMessage: String(typedCtx.effectiveLearnerMessage || typedCtx.message || ''),
        teacherReply: String(typedCtx.assistantMessage?.content || ''),
        boardPresent: Boolean(typedCtx.boardForTurn?.figure),
        preTurnPrecheck: typedCtx.precheck ?? null,
      });
    },
  },
  {
    id: 'teaching.commit.misconception-ledger',
    stage: 'teaching',
    phase: 'afterCommit',
    role: 'effect',
    priority: 20,
    failMode: 'open',
    enabled: ({ typedCtx }) =>
      Array.isArray(typedCtx.teachingOutput.analysis?.misconceptions)
      && typedCtx.teachingOutput.analysis.misconceptions.length > 0,
    run: ({ typedCtx, checkpointConceptAttribution, justPassedExitTicketKey }) => {
      const misconceptions = typedCtx.teachingOutput.analysis!.misconceptions!;
      const filteredMisconceptions = misconceptions
        .map((m) => ({
          conceptKey: rerouteMisconceptionConceptKey(m.conceptKey, checkpointConceptAttribution) || '',
          hypothesis: m.hypothesis,
          canonicalLabel: m.canonicalLabel ?? null,
          confidence: m.confidence,
          evidence: m.evidence,
          status: m.status,
        }))
        .filter((m) => m.conceptKey && m.hypothesis && (
          !justPassedExitTicketKey || m.conceptKey.trim().toLowerCase() !== justPassedExitTicketKey
        ));
      if (filteredMisconceptions.length > 0) {
        void recordMisconceptions(typedCtx.session.userId, typedCtx.sessionId, filteredMisconceptions);
      }
    },
  },
  {
    id: 'teaching.commit.kt-estimate-ema',
    stage: 'teaching',
    phase: 'afterCommit',
    role: 'effect',
    priority: 30,
    failMode: 'open',
    enabled: ({ typedCtx }) =>
      Array.isArray(typedCtx.teachingOutput.analysis?.ktEstimate?.conceptMastery)
      && typedCtx.teachingOutput.analysis.ktEstimate.conceptMastery.length > 0,
    run: ({ typedCtx, checkpointConceptAttribution }) => {
      const ktConceptMastery = typedCtx.teachingOutput.analysis!.ktEstimate!.conceptMastery!;
      const ktItems = ktConceptMastery.flatMap((c) => {
        const conceptKey = rerouteMisconceptionConceptKey(c.conceptKey, checkpointConceptAttribution);
        if (!conceptKey) return [];
        return [{
          conceptKey,
          ...(typeof c.kcId === 'string' && c.kcId.trim() ? { kcId: c.kcId.trim() } : {}),
          mastery: c.mastery,
          ...(typeof c.evidence === 'string' && c.evidence.trim() ? { evidence: c.evidence.trim() } : {}),
        }];
      });
      if (ktItems.length > 0) {
        void memoryTraceService
          .applyKtEstimate(typedCtx.session.userId, ktItems, typedCtx.session.learningPathId ?? null)
          .catch((error) => {
            logger.warn('[AITeachingCoordinator] ktEstimate EMA 回写失败', {
              error: error instanceof Error ? error.message : String(error),
            });
          });
      }
    },
  },
  {
    id: 'teaching.commit.turn-observer',
    stage: 'teaching',
    phase: 'afterCommit',
    role: 'effect',
    priority: 40,
    failMode: 'open',
    run: ({ typedCtx, baseRevision, baseAiResponse }) => {
      enqueueTurnObservation({
        sessionId: typedCtx.sessionId,
        revision: baseRevision,
        learnerMessage: typedCtx.message,
        teacherReply: baseAiResponse,
        priorMessages: typedCtx.session.messages,
        taskMode: typedCtx.context.taskMode ?? null,
        isResumeContinue: typedCtx.isResumeContinue,
        isCheckpointSubmit: Boolean(typedCtx.options.checkpointId),
      });
    },
  },
];

function buildCommitEffectHookContext(
  typedCtx: TeachingTurnCommitEffectsInput,
  baseResult: TeachingTurnCommitEffectsBaseResult,
): TeachingCommitEffectHookContext {
  const checkpointConceptAttribution: CheckpointConceptAttribution | null = typedCtx.submittedCheckpoint?.conceptKey
    ? {
        conceptName: typedCtx.submittedCheckpoint.conceptName ?? '',
        conceptKey: typedCtx.submittedCheckpoint.conceptKey,
        conceptSource: typedCtx.submittedCheckpoint.conceptSource ?? ('derived' as const),
      }
    : resolveCheckpointConceptAttribution(typedCtx.effectiveTeachingOutput.knowledge.currentPoint);

  const justPassedExitTicketKey = typedCtx.exitTicketGradedThisTurn
    && typedCtx.exitTicketState?.status === 'passed'
    && typedCtx.exitTicketState?.judgedBy !== 'model-reference'
    && typeof typedCtx.exitTicketState?.conceptName === 'string'
    ? typedCtx.exitTicketState.conceptName.trim().toLowerCase()
    : null;

  return {
    typedCtx,
    baseRevision: baseResult.revision,
    baseAiResponse: baseResult.aiResponse,
    checkpointConceptAttribution,
    justPassedExitTicketKey,
  };
}

export async function runCommitSideEffectsWithHooks(
  ctx: TeachingTurnCommitEffectsInput,
  baseResult: TeachingTurnCommitEffectsBaseResult,
  hooks: readonly TeachingCommitEffectHook[] = TEACHING_COMMIT_EFFECT_HOOKS,
): Promise<{ traces: HookTraceRecord[] }> {
  const hookCtx = buildCommitEffectHookContext(ctx, baseResult);
  return runSideEffectHooks(hooks, hookCtx, {
    onError: (hook, error) => {
      logger.warn('[AITeaching] 提交后旁路 Hook 执行失败（已提交课堂状态不受影响）', {
        hookId: hook.id,
        sessionId: hookCtx.typedCtx.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    },
  });
}

export async function runCommitSideEffects(
  ctx: TeachingTurnCommitEffectsInput,
  baseResult: TeachingTurnCommitEffectsBaseResult,
): Promise<void> {
  await runCommitSideEffectsWithHooks(ctx, baseResult);
}
