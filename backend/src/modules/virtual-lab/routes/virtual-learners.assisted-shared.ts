/**
 * 虚拟学习者运行面 · 共享 helper（单轨 blackbox-api 收口后）。
 *
 * 租约互斥 / 黑盒动作解析 / 批量终止 / 原子 stageResults 合并 / 当天黑盒学习执行。
 */
import express from 'express';
import { z } from 'zod';
import type { LearnerAction } from '../../../modules/virtual-lab/contracts';
import { logger } from '../../../utils/logger';
import { BadRequestError, NotFoundError } from '../../../core/app-error';
import { withTransaction } from '../../../utils/with-transaction';
import { runWithSimulatedClock } from '../../../core/clock';
import blackboxVirtualLearnerRunner from '../blackbox-runner';
import { runWithSessionLease } from '../services/session-lease.service';
import {
  findSessionById,
  deleteSessionLeases,
  markSessionAbandoned,
  createAdminAuditLog,
  findLiveSessionsByProfiles,
} from '../services/virtual-session.repo';
import { autopilotService } from '../../../modules/virtual-lab/autopilot.service';
import { appendSessionLogs as appendVirtualSessionLogs } from '../../../services/platform/virtual-session-log-store';
import { assertBlackboxSessionMode } from '../../../modules/virtual-lab/session-mode';
import { parseJson } from '../../../modules/virtual-lab/session-factory';
import { asErrorLike } from '../../../modules/virtual-lab/vlab-types';
import type { LeaseClientLike, StageResults, VirtualSessionRow } from '../../../modules/virtual-lab/vlab-types';

/**
 * 黑盒动作请求体（parseBlackboxAction 的输入）：type 决定动作，其余字段按动作选择性消费。
 * type 缺省/未知仍交给 parseBlackboxAction 抛既有错误，schema 只做类型声明不提前收紧。
 */
export const blackboxActionBodySchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
  reason: z.string().optional(),
  answer: z.string().optional(),
  code: z.string().optional(),
  taskId: z.string().optional(),
}).passthrough();

/** 黑盒命令体：commandId + expectedTraceCount（getBlackboxCommandId / getExpectedBlackboxTraceCount 读取）。 */
export const blackboxCommandBodySchema = z.object({
  commandId: z.string().optional(),
  expectedTraceCount: z.coerce.number().optional(),
}).passthrough();

/** 命令幂等键体：commandId（Idempotency-Key 头优先）。 */
export const assistedCommandBodySchema = z.object({
  commandId: z.string().optional(),
}).passthrough();

export function parseBlackboxAction(body: Record<string, unknown>): LearnerAction {
  const type = typeof body?.type === 'string' ? body.type : '';
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  const answer = typeof body?.answer === 'string' ? body.answer : '';
  const code = typeof body?.code === 'string' ? body.code : '';

  if (type === 'chat' || type === 'request_hint' || type === 'request_example' || type === 'confirm_proposal') {
    if (!text) throw new BadRequestError(`${type} 动作缺少 text`);
    return { type, text } as LearnerAction;
  }
  if (type === 'submit_answer') {
    const checkpointId = typeof body?.checkpointId === 'string' && body.checkpointId.trim()
      ? body.checkpointId.trim()
      : undefined;
    const selectedOptionIds = Array.isArray(body?.selectedOptionIds)
      ? body.selectedOptionIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];
    const skip = body?.skip === true ? true : undefined;
    if (!answer.trim() && selectedOptionIds.length === 0 && skip !== true) {
      throw new BadRequestError('submit_answer 动作缺少 answer（或 selectedOptionIds / skip）');
    }
    return {
      type,
      answer,
      ...(checkpointId ? { checkpointId } : {}),
      ...(selectedOptionIds.length ? { selectedOptionIds } : {}),
      ...(skip ? { skip } : {}),
    };
  }
  if (type === 'submit_code') {
    if (!code.trim()) throw new BadRequestError('submit_code 动作缺少 code');
    return { type, code };
  }
  if (type === 'abandon' || type === 'skip') {
    if (!reason) throw new BadRequestError(`${type} 动作缺少 reason`);
    return { type, reason } as LearnerAction;
  }
  if (type === 'start_learning') {
    return { type, taskId: typeof body.taskId === 'string' && body.taskId.trim() ? body.taskId.trim() : undefined };
  }
  if (type === 'confirm_complete') return { type };
  throw new BadRequestError('不支持的黑盒学习者动作');
}

export async function requireBlackboxSession(sessionId: string) {
  const session = await findSessionById(sessionId);
  if (!session) throw new NotFoundError('模拟会话不存在');
  assertBlackboxSessionMode(parseJson<StageResults>(session.stageResults, {}));
  return session;
}

/**
 * 在会话独占租约内执行黑盒会话元数据修改（simulation-config / simulation-clock/reset 等）。
 * 注意：绝不要在 work 内调用 blackboxVirtualLearnerRunner.runCommand（会自死锁）。
 */
export async function runBlackboxSessionMutation<T>(
  sessionId: string,
  work: (session: VirtualSessionRow, assertLeaseOwned: (leaseClient?: LeaseClientLike) => Promise<void>) => Promise<T>,
) {
  await requireBlackboxSession(sessionId);
  return runWithSessionLease(sessionId, async (assertLeaseOwned) => {
    const session = await requireBlackboxSession(sessionId);
    await assertLeaseOwned();
    const result = await work(session, assertLeaseOwned);
    await assertLeaseOwned();
    return result;
  });
}

export function getBlackboxCommandId(req: express.Request) {
  const header = req.get('Idempotency-Key');
  const bodyValue = typeof req.body?.commandId === 'string' ? req.body.commandId : '';
  return String(header || bodyValue || '').trim();
}

export function getExpectedBlackboxTraceCount(req: express.Request) {
  const header = req.get('X-Expected-Trace-Count');
  const bodyValue = req.body?.expectedTraceCount;
  const value = header ?? bodyValue;
  const parsed = typeof value === 'number' ? value : Number(value);
  return parsed;
}

/**
 * 删除虚拟学习者前叫停其活跃运行。
 */
export async function stopLiveRunsForProfile(profileId: string): Promise<number> {
  const live = await findLiveSessionsByProfiles([profileId]);
  for (const session of live) {
    await deleteSessionLeases(session.id).catch((error) => {
      logger.warn('[virtual-learners] 删除前撤租约失败', {
        sessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    await autopilotService.stop(session.id).catch((error) => {
      logger.warn('[virtual-learners] 删除前停自动驾驶失败', {
        sessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return live.length;
}

/** 单个会话终态化（operator 批量终止）：只标记 abandoned，不删除任何数据 */
export async function terminateSession(
  session: Pick<VirtualSessionRow, 'id' | 'status' | 'currentStage' | 'stageResults' | 'updatedAt'>,
  operator: { userId?: string | null; name?: string | null },
) {
  const terminatedAt = new Date();
  const reason = 'operator_batch_terminate';
  const stageResults = parseJson<StageResults>(session.stageResults, {});
  stageResults.termination = {
    reason,
    terminatedAt: terminatedAt.toISOString(),
    previousStatus: session.status,
    previousStage: session.currentStage,
    operatorId: operator?.userId ?? null,
  };
  if (stageResults.autopilot && typeof stageResults.autopilot === 'object') {
    (stageResults.autopilot as Record<string, unknown>).status = 'stopped';
    (stageResults.autopilot as Record<string, unknown>).completedAt = terminatedAt.toISOString();
    (stageResults.autopilot as Record<string, unknown>).lastError = '管理员批量终止';
  }
  const before = { status: session.status, currentStage: session.currentStage, updatedAt: session.updatedAt?.toISOString?.() ?? null };
  await deleteSessionLeases(session.id).catch(() => {});
  await markSessionAbandoned(session.id, terminatedAt, JSON.stringify(stageResults));
  await appendVirtualSessionLogs(session.id, [{
    timestamp: terminatedAt.toISOString(),
    phase: 'error',
    details: { error: `管理员批量终止会话（${session.status} → abandoned）`, output: { action: 'batch-terminate', previousStatus: session.status } },
  }]);
  await createAdminAuditLog({
    data: {
      adminId: operator?.userId ?? null,
      adminName: operator?.name ?? (operator?.userId ? 'admin' : 'system'),
      action: 'virtual-session-batch-terminate',
      targetType: 'virtual-session',
      targetId: session.id,
      beforeJson: JSON.stringify(before),
      afterJson: JSON.stringify({ status: 'abandoned', reason, terminatedAt: terminatedAt.toISOString() }),
      method: 'POST',
      path: '/admin/virtual-learners/sessions/terminate',
      statusCode: 200,
      success: true,
      durationMs: 0,
    },
  });
  logger.warn('[virtual-learners] 批量终止虚拟会话', {
    sessionId: session.id,
    previousStatus: session.status,
    operatorId: operator?.userId ?? null,
  });
}

/** 原子合并 stageResults 顶层键（读-改-写同一事务）。 */
export async function mergeSessionStageResults(sessionId: string, patch: Record<string, unknown>): Promise<void> {
  await withTransaction(async (tx) => {
    const current = await tx.virtual_sessions.findUnique({
      where: { id: sessionId },
      select: { stageResults: true },
    });
    const stageResults = parseJson<Record<string, unknown>>(current?.stageResults, {});
    await tx.virtual_sessions.update({
      where: { id: sessionId },
      data: { stageResults: JSON.stringify({ ...stageResults, ...patch }), updatedAt: new Date() },
    });
  }, { label: 'virtual-learners.mergeSessionStageResults' });
}

/** 原子删除 stageResults 顶层键。 */
export async function clearSessionStageResultsKey(sessionId: string, key: string): Promise<void> {
  await withTransaction(async (tx) => {
    const current = await tx.virtual_sessions.findUnique({
      where: { id: sessionId },
      select: { stageResults: true },
    });
    const stageResults = parseJson<Record<string, unknown>>(current?.stageResults, {});
    delete stageResults[key];
    await tx.virtual_sessions.update({
      where: { id: sessionId },
      data: { stageResults: JSON.stringify(stageResults), updatedAt: new Date() },
    });
  }, { label: 'virtual-learners.clearSessionStageResultsKey' });
}

/**
 * 在模拟时钟上下文里以 blackbox-api 单轨驱动「当天」的学习：
 * 按课表每天最多完成 lessonsPerDay 节任务。
 *
 * 必须**在 runWithSessionLease 之外**调用——`blackboxVirtualLearnerRunner.runCommand`
 * 内部会自行获取 `virtual_experiment_leases` 租约，外层再持租约会自死锁。
 */
export async function runBlackboxDayLearning(
  sessionId: string,
  input: {
    lessonsPerDay: number;
    operatorId: string;
    asOf: Date;
    simulatedDay: string;
    pathWaitPollMs?: number;
    pathWaitMaxPolls?: number;
  },
): Promise<{ started: boolean; chunks: number; error?: string; executedSteps?: number }> {
  const lessons = Math.max(1, Math.min(10, Math.round(input.lessonsPerDay) || 1));
  const maxSteps = Math.max(25, lessons * 25);
  const pathWaitPollMs = input.pathWaitPollMs ?? 2000;
  const pathWaitMaxPolls = input.pathWaitMaxPolls ?? 30;
  const runStartedAt = Date.now();

  // D1-P2-01：提升到 runWithSimulatedClock 之外。中途异常/超时时，已完成的课时数
  // （completedDelta）与已执行步数（executedSteps）不能随 Promise reject 一起丢掉——
  // 当天已按 asOf 落库的 goal/教学/任务/记忆/outbox 不会回滚，调用方需要据此决定是否推进时钟。
  let completedDelta = 0;
  let executedSteps = 0;

  try {
    return await runWithSimulatedClock(input.asOf, async () => {
      const initial = await findSessionById(sessionId);
      if (!initial) return { started: false, chunks: 0, error: '会话不存在' };
      const initialStageResults = parseJson<StageResults>(initial.stageResults, {});
      const initialControl = (initialStageResults.blackbox?.control || {}) as Record<string, unknown>;
      const initialCompletedTasks = Number(initialControl.completedTasks ?? 0) || 0;
      let pathPolls = 0;
      let lastError: string | undefined;

      for (let step = 0; step < maxSteps; step += 1) {
        const current = await findSessionById(sessionId);
        if (!current) {
          lastError = '会话不存在';
          break;
        }
        if (['completed', 'failed', 'abandoned'].includes(current.status)) {
          if (current.status === 'completed') {
            // D1-P2-04：started 只由 completedDelta>0 决定；已终局的会话不再产生新课时。
            return {
              started: completedDelta > 0,
              chunks: completedDelta,
              ...(completedDelta > 0 ? {} : { error: '会话已完成，当天未完成任何课程' }),
            };
          }
          lastError = `会话进入终态：${current.status}`;
          break;
        }
        const state = parseJson<StageResults>(current.stageResults, {});
        const trace = Array.isArray(state.blackbox?.publicTrace) ? state.blackbox.publicTrace : [];
        const latestObs = trace[trace.length - 1]?.observation as { stage?: string; availableActions?: string[] } | undefined;
        const expectedTraceCount = trace.length;

        if (latestObs?.stage === 'path' && !latestObs.availableActions?.includes('start_learning')) {
          if (pathPolls >= pathWaitMaxPolls) {
            lastError = 'Path 生成等待超时';
            break;
          }
          pathPolls += 1;
          await blackboxVirtualLearnerRunner.runCommand(
            {
              sessionId,
              operatorId: input.operatorId,
              commandId: `advance-day-obs-${input.simulatedDay}-${runStartedAt}-${step}`,
              kind: 'observe',
              request: {},
              expectedTraceCount,
            },
            () => blackboxVirtualLearnerRunner.observe(sessionId, input.operatorId),
          );
          await new Promise((resolve) => setTimeout(resolve, pathWaitPollMs));
          continue;
        }
        pathPolls = 0;

        const command = await blackboxVirtualLearnerRunner.runCommand(
          {
            sessionId,
            operatorId: input.operatorId,
            commandId: `advance-day-${input.simulatedDay}-${runStartedAt}-${step}`,
            kind: 'step',
            request: {},
            expectedTraceCount,
          },
          () => blackboxVirtualLearnerRunner.autoStep(sessionId, input.operatorId),
        );
        executedSteps += 1;

        // 平台回执的 taskCompleted 作为 completedTasks 计数缺失时的兜底；
        // 放在读 after 之前，保证「课时已完成但 after 读库失败」时 catch 仍能带出 completedDelta。
        const stepResult = command.result as { result?: { control?: { taskCompleted?: boolean } } } | undefined;
        if (stepResult?.result?.control?.taskCompleted === true && completedDelta === 0) {
          completedDelta = 1;
        }
        const after = await findSessionById(sessionId);
        const afterState = parseJson<StageResults>(after?.stageResults, {});
        const afterControl = (afterState.blackbox?.control || {}) as Record<string, unknown>;
        const afterCompletedTasks = Number(afterControl.completedTasks ?? initialCompletedTasks) || initialCompletedTasks;
        completedDelta = Math.max(completedDelta, afterCompletedTasks - initialCompletedTasks);

        if (completedDelta >= lessons) {
          return { started: true, chunks: completedDelta };
        }
        if (after && ['completed', 'failed', 'abandoned'].includes(after.status)) {
          if (after.status === 'completed') {
            return {
              started: completedDelta > 0,
              chunks: completedDelta,
              ...(completedDelta > 0 ? {} : { error: '会话已完成，当天未完成任何课程' }),
            };
          }
          lastError = `会话进入终态：${after.status}`;
          break;
        }
      }

      if (completedDelta > 0) {
        return { started: true, chunks: completedDelta };
      }
      // D1-P2-04：executedSteps>0 只说明 goal/path 走了几步，不代表当天上过课。
      // 未完成任何课时（completedDelta===0）不得返回 started:true，否则会白烧一个模拟日。
      return {
        started: false,
        chunks: 0,
        error: lastError || (executedSteps > 0 ? '当天未完成任何课程' : '当天未推进任务'),
      };
    });
  } catch (error) {
    // D1-P2-01：runWithSimulatedClock 内的写入不会因异常回滚。如实返回已完成课时数：
    // chunks>0 时路由会推进时钟（不再返回 reverted:true 后从旧 dayIndex 重跑同一天），
    // 避免「模拟日—数据」口径错位与重复计课/记忆双算。
    return {
      started: completedDelta > 0,
      chunks: completedDelta,
      error: asErrorLike(error).message,
      executedSteps,
    };
  }
}
