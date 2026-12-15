import { logger } from '../../utils/logger';
import { teachingSessionRepository } from './TeachingSessionRepository';
import type {
  TeachingKnowledgePointState,
  TeachingSessionMessage,
  TeachingSessionOperationClaim,
  TeachingSessionRecord,
} from './TeachingSessionRepository';
import type { ProcessStudentMessageOptions } from './AITeachingCoordinator';
import type { processStudentMessage } from './teaching-turn-engine';
import { prepareCommitState } from './teaching-turn-engine.commit-state';
import { applyCheckpointLifecycle } from './teaching-turn-engine.commit-checkpoint';
import { finalizeCommitResult } from './teaching-turn-engine.commit-result';
import { runCommitSideEffects } from './teaching-turn-engine.commit-effects';

type ProcessStudentMessageResult = Awaited<ReturnType<typeof processStudentMessage>>;

interface CommitTeachingTurnContext {
  sessionId: string;
  session: TeachingSessionRecord;
  options: ProcessStudentMessageOptions;
  operationClaim: TeachingSessionOperationClaim;
  deferredEvidence: Array<{ kind: string; write: () => Promise<unknown> }>;
  persistedMessages: TeachingSessionMessage[];
  mergedKnowledge: TeachingKnowledgePointState[];
  teachingState: Record<string, unknown>;
  baseResult: ProcessStudentMessageResult;
}

/**
 * 教学回合原子提交（Phase 3.2.2 阶段化）：
 * 准备提交态（报告/指标/温故/turnState）→ 检查点生命周期与阶段结算 → 回合结果组装
 * → `commitTurnState` 同事务落库 → 提交后证据写入 → 提交后旁路副作用入队。
 *
 * 事务边界、日志字段与返回语义与拆分前一致：状态先提交（committed=true），
 * 证据与异步副作用只在提交成功后执行，失败不回头影响已提交状态。
 */
export async function commitTeachingTurn(ctx: Record<string, unknown>): Promise<{ result: ProcessStudentMessageResult; committed: boolean }> {
  await prepareCommitState(ctx);
  applyCheckpointLifecycle(ctx as unknown as Parameters<typeof applyCheckpointLifecycle>[0]);
  finalizeCommitResult(ctx);

  const { sessionId, session, options, operationClaim, deferredEvidence, persistedMessages, mergedKnowledge, teachingState, baseResult } =
    ctx as unknown as CommitTeachingTurnContext;
  let committed = false;

  await teachingSessionRepository.commitTurnState(sessionId, operationClaim.operationId, {
    messages: persistedMessages,
    messagesBaseCount: operationClaim.messagesBaseCount,
    knowledgeState: mergedKnowledge,
    teachingState,
    taskId: session.taskId,
    userId: session.userId,
    markTaskInProgress: true,
    // 幂等结算与业务写入同事务（2026-10-21）：此前账本在路由里二次独立提交，
    // 崩溃窗口内消息已落库而账本仍 processing，同 key 只能拿到 409。
    ...(options.idempotencyKey
      ? {
          settlement: {
            idempotencyKey: options.idempotencyKey,
            attemptToken: options.idempotencyAttemptToken,
            result: options.settlementResult
              ? options.settlementResult(baseResult as unknown as Record<string, unknown>) as Record<string, unknown>
              : baseResult as unknown as Record<string, unknown>,
            revision: baseResult.revision,
          },
        }
      : {}),
  });
  committed = true;

  // #173-1①：状态已提交成功，现在才写回合证据（checkpoint:result / anchor:result / checkpoint:attempt）。
  // 提交前写会留下「证据在、状态不在」的孤儿行；此处写与 `recordMisconceptions` 同口径：
  // 提交后进程崩溃会丢证据，但绝不产生无法对账的孤立证据。证据写入 best-effort（各自内部已吞错），
  // 这里再包一层 catch 确保任一证据写失败都不影响已提交的课堂状态与响应。
  for (const evidence of deferredEvidence) {
    try {
      await evidence.write();
    } catch (error) {
      logger.warn('[AITeaching] 回合证据写入失败（已提交的课堂状态不受影响）', {
        sessionId,
        kind: evidence.kind,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // 提交后旁路：假设推演判定、误解台账、ktEstimate EMA、课堂回合观测，均 best-effort。
  await runCommitSideEffects(ctx, baseResult as unknown as Record<string, unknown>);
  return { result: baseResult, committed };
}
