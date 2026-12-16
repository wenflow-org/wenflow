/**
 * 统一判定层调用留痕（2026-12-16）：把 JudgeOutcome 落 `judge_call_logs`。
 *
 * 与 `recordGateTelemetry`（进程内计数 + 结构化日志）互补：
 * - 只记判定元信息，不存输入原文/模型全文；
 * - 只在实际尝试（attempts 非空）时落库，off/disabled/not-configured 不污染表；
 * - 默认后台写、失败仅 debug；测试环境（NODE_ENV=test / JEST_WORKER_ID）默认关闭，
 *   可用 JUDGE_CALL_LOG_DISABLED=1 在运行环境显式关闭。
 */

import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import type { JudgeOutcome, JudgeTraceContext } from './judge.types';

const MAX_ERROR_CHARS = 500;

export interface JudgeCallLogRow {
  judgeId: string;
  mode: string;
  ok: boolean;
  reason: string | null;
  provider: string | null;
  model: string | null;
  latencyMs: number;
  attempts: string | null;
  errorMessage: string | null;
  sessionId: string | null;
  userId: string | null;
  pathId: string | null;
}

export interface JudgeCallLogAdapter {
  judge_call_logs?: {
    create: (args: { data: JudgeCallLogRow }) => Promise<unknown>;
  };
}

function errorMessageOf(error: unknown): string | null {
  if (error === undefined || error === null) return null;
  const raw = error instanceof Error
    ? error.message
    : typeof error === 'object' && 'message' in error
      ? String((error as { message?: unknown }).message ?? '')
      : String(error);
  const text = raw.trim();
  return text ? text.slice(0, MAX_ERROR_CHARS) : null;
}

export function buildJudgeCallLogRow(
  outcome: JudgeOutcome,
  trace?: JudgeTraceContext
): JudgeCallLogRow {
  return {
    judgeId: outcome.judgeId,
    mode: outcome.mode,
    ok: outcome.ok,
    reason: outcome.reason ?? null,
    provider: outcome.provider ?? null,
    model: outcome.model ?? null,
    latencyMs: Math.max(0, Math.floor(Number(outcome.latencyMs) || 0)),
    attempts: outcome.attempts.length > 0 ? JSON.stringify(outcome.attempts) : null,
    errorMessage: errorMessageOf(outcome.error),
    sessionId: trace?.sessionId ?? null,
    userId: trace?.userId ?? null,
    pathId: trace?.pathId ?? null,
  };
}

export function shouldPersistJudgeCall(
  outcome: JudgeOutcome,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.JUDGE_CALL_LOG_DISABLED === '1') return false;
  if ((env.NODE_ENV || '').toLowerCase() === 'test' || env.JEST_WORKER_ID) return false;
  return outcome.attempts.length > 0;
}

/** 旁路落库；任何失败只 debug，绝不影响判定主链。 */
export async function persistJudgeCall(
  outcome: JudgeOutcome,
  trace?: JudgeTraceContext,
  deps: { prismaClient?: JudgeCallLogAdapter; env?: NodeJS.ProcessEnv } = {}
): Promise<'created' | 'skipped' | 'dropped'> {
  if (!shouldPersistJudgeCall(outcome, deps.env)) return 'skipped';
  const client = (deps.prismaClient ?? prisma) as unknown as JudgeCallLogAdapter;
  if (!client?.judge_call_logs?.create) return 'dropped';
  try {
    await client.judge_call_logs.create({ data: buildJudgeCallLogRow(outcome, trace) });
    return 'created';
  } catch (error) {
    logger.debug('[judge] 调用留痕写入失败（旁路数据，不影响判定结果）', {
      judgeId: outcome.judgeId,
      error: error instanceof Error ? error.message : String(error),
    });
    return 'dropped';
  }
}

/** 后台写入口（不 await）；由 executeJudge 调用。 */
export function recordJudgeCall(outcome: JudgeOutcome, trace?: JudgeTraceContext): void {
  if (!shouldPersistJudgeCall(outcome)) return;
  void persistJudgeCall(outcome, trace).catch(() => { /* persistJudgeCall 已吞错 */ });
}
