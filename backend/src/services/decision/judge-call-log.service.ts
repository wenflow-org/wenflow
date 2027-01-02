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
    findMany?: (args: {
      where: { createdAt: { gte: Date } };
      orderBy: { createdAt: 'desc' };
      take: number;
      select: {
        judgeId: true;
        ok: true;
        model: true;
        latencyMs: true;
        errorMessage: true;
        createdAt: true;
      };
    }) => Promise<Array<{
      judgeId: string;
      ok: boolean;
      model: string | null;
      latencyMs: number;
      errorMessage: string | null;
      createdAt: Date;
    }>>;
  };
}

export interface JudgeCallTelemetryItem {
  judgeId: string;
  calls: number;
  okCalls: number;
  failedCalls: number;
  successRate: number | null;
  avgLatencyMs: number;
  p95LatencyMs: number;
  models: string[];
  lastCalledAt: string | null;
  lastError: string | null;
}

export interface JudgeCallTelemetrySummary {
  days: number;
  totalCalls: number;
  okCalls: number;
  failedCalls: number;
  successRate: number | null;
  avgLatencyMs: number;
  p95LatencyMs: number;
  byJudge: JudgeCallTelemetryItem[];
}

function calcLatencyStats(latencies: number[]): { avg: number; p95: number } {
  if (!latencies.length) return { avg: 0, p95: 0 };
  const sorted = [...latencies].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p95Idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return {
    avg: Math.round(sum / sorted.length),
    p95: Math.round(sorted[p95Idx]),
  };
}

/** 聚合近 N 天 `judge_call_logs`（只读、fail-open），供 B 端基础设施模型观测面板使用。 */
export async function summarizeJudgeCallLogs(
  rawDays = 7,
  deps: { prismaClient?: JudgeCallLogAdapter; now?: Date } = {}
): Promise<JudgeCallTelemetrySummary> {
  const days = Number.isFinite(rawDays) && rawDays > 0 ? Math.min(90, Math.floor(rawDays)) : 7;
  const empty: JudgeCallTelemetrySummary = {
    days,
    totalCalls: 0,
    okCalls: 0,
    failedCalls: 0,
    successRate: null,
    avgLatencyMs: 0,
    p95LatencyMs: 0,
    byJudge: [],
  };
  const client = (deps.prismaClient ?? prisma) as unknown as JudgeCallLogAdapter;
  if (!client?.judge_call_logs?.findMany) return empty;
  const nowMs = (deps.now ?? new Date()).getTime();
  const since = new Date(nowMs - days * 24 * 60 * 60 * 1000);
  let rows: Array<{
    judgeId: string;
    ok: boolean;
    model: string | null;
    latencyMs: number;
    errorMessage: string | null;
    createdAt: Date;
  }>;
  try {
    rows = await client.judge_call_logs.findMany({
      where: { createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      take: 5000,
      select: {
        judgeId: true,
        ok: true,
        model: true,
        latencyMs: true,
        errorMessage: true,
        createdAt: true,
      },
    });
  } catch (error) {
    logger.debug('[judge] summarizeJudgeCallLogs 查询失败（fail-open 返回空摘要）', {
      error: error instanceof Error ? error.message : String(error),
    });
    return empty;
  }
  if (!rows.length) return empty;

  const allLatencies: number[] = [];
  let totalOk = 0;
  let totalFailed = 0;
  const groups = new Map<string, {
    okCalls: number;
    failedCalls: number;
    latencies: number[];
    models: Set<string>;
    lastCalledAt: string | null;
    lastError: string | null;
  }>();

  for (const row of rows) {
    const id = String(row.judgeId || 'unknown');
    let g = groups.get(id);
    if (!g) {
      g = { okCalls: 0, failedCalls: 0, latencies: [], models: new Set(), lastCalledAt: null, lastError: null };
      groups.set(id, g);
    }
    const latency = Math.max(0, Number(row.latencyMs) || 0);
    allLatencies.push(latency);
    g.latencies.push(latency);
    if (row.ok) {
      totalOk += 1;
      g.okCalls += 1;
    } else {
      totalFailed += 1;
      g.failedCalls += 1;
      if (!g.lastError && row.errorMessage) g.lastError = row.errorMessage;
    }
    if (row.model) g.models.add(row.model);
    if (!g.lastCalledAt && row.createdAt) {
      g.lastCalledAt = row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt);
    }
  }

  const totalCalls = rows.length;
  const totalStats = calcLatencyStats(allLatencies);
  const byJudge: JudgeCallTelemetryItem[] = [...groups.entries()]
    .map(([judgeId, g]) => {
      const calls = g.okCalls + g.failedCalls;
      const stats = calcLatencyStats(g.latencies);
      return {
        judgeId,
        calls,
        okCalls: g.okCalls,
        failedCalls: g.failedCalls,
        successRate: calls > 0 ? g.okCalls / calls : null,
        avgLatencyMs: stats.avg,
        p95LatencyMs: stats.p95,
        models: [...g.models],
        lastCalledAt: g.lastCalledAt,
        lastError: g.lastError,
      };
    })
    .sort((a, b) => b.calls - a.calls || a.judgeId.localeCompare(b.judgeId));

  return {
    days,
    totalCalls,
    okCalls: totalOk,
    failedCalls: totalFailed,
    successRate: totalCalls > 0 ? totalOk / totalCalls : null,
    avgLatencyMs: totalStats.avg,
    p95LatencyMs: totalStats.p95,
    byJudge,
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
