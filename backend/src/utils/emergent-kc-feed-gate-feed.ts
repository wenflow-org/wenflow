/**
 * feed-level LLM semantic gate 的运输/应用层（2026-12-20 调研 P0-3；夜间 A2/A7/A8/A12 加固）。
 * - 语义由 LLM（emergent-kc-feed-gate）做：keep / relevance / novelty / duplicateOf / anchorNodeId；
 * - 代码只做：给模型候选池/目标/节点清单，按 candidateId 精确映射回原文，按决策 keep 顺序取候选；
 * - KC_EMERGENT_FEED_GATE 默认 shadow：调 gate、写 gate run ledger、但主 feed 仍用现有模型字段运输结果；
 *   =on 才用 gate 的 keep 集合；gate 失败/skip/超时/异常回退现有字段运输（不是规则语义）；
 * - A2 稳定性保护：deadline（默认 25s，env KC_EMERGENT_FEED_GATE_DEADLINE_MS，<=0 关闭）+ 决策缓存
 *   （key = pathId + target + 排序后的 candidateId/内容集 + anchorNodes + maxKeep；env TTL 默认 10min / 容量 50；TTL<=0 关闭）
 *   + 进程内 p50/p95 指标；超时/失败都 fail-open 回退 fieldFeed，并写 run.timedOut/error。
 * - A7 anchor 节点清单：按 path/stage 收窄（stage 核心 KC → 路径边邻接 → 其它 stage → 本路径概念；无 path 时用用户级图边），
 *   上限 30（原全用户 concepts 最多 120）；只用 id/图拓扑/用户归属，不做任何 label 相似或语义匹配。
 * - A8 gate 决策读投影：loadLatestEmergentFeedGateDecisions 从既有 gate-run 账本按 candidateId 读最新决策
 *   （keep / duplicateOf / anchorNodeId），供 graph/feed 只读消费；不新增写入、不改原文、不改旧字段语义。
 * - A12：detached-capture 竞态观察指标（observe/logEmergentCaptureRaceMetric，只读 best-effort）。
 * - gate 不调用/不修改候选 label/claim/quote；不写课堂契约/掌握度。
 *
 * 模块拆分（2026-12-21，utils 600 行预算）：本文件保留 run/apply + 类型 + **全部原导出 re-export**（保持导入路径兼容）；
 * 具体实现拆到：`emergent-kc-feed-gate-shared.ts`（常量/模式）、`emergent-kc-feed-gate-cache.ts`（缓存/指标）、
 * `emergent-kc-feed-gate-anchors.ts`（A7 anchor 检索）、`emergent-kc-feed-gate-projection.ts`（A8 读投影）、
 * `emergent-kc-capture-race.ts`（A12 竞态指标）。
 */
import { createHash, randomUUID } from 'node:crypto';
import prisma from '../config/database';
import { logger } from './logger';
import type { EmergentKcCandidateFeedItem } from './emergent-kc-candidate-feed';
import {
  evaluateEmergentFeedGate,
  resolveEmergentFeedGateDeadlineMs,
  type EmergentFeedGateAnchorNode,
  type EmergentFeedGateCandidate,
  type EmergentFeedGateDecision,
  type EmergentFeedGateEvaluator,
  type EmergentFeedGateResult,
  type EmergentFeedGateTarget,
} from './emergent-kc-feed-gate';
import {
  EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY,
  EMERGENT_KC_FEED_GATE_RUN_SCHEMA,
  resolveEmergentFeedGateMode,
  type EmergentFeedGateMode,
} from './emergent-kc-feed-gate-shared';
import {
  buildEmergentFeedGateCacheKey,
  cacheNamespaceFor,
  readGateCache,
  writeGateCache,
  recordGateCacheHit,
  recordGateCacheMiss,
  recordGateSkipped,
  recordGateEvaluationOutcome,
  resolveEmergentFeedGateCacheTtlMs,
  resolveEmergentFeedGateCacheMaxEntries,
} from './emergent-kc-feed-gate-cache';
import { loadEmergentFeedGateAnchorNodes } from './emergent-kc-feed-gate-anchors';

/* 导出兼容：拆分前从本文件导出的全部名字继续从这里可导入（调用方/测试无需改 import）。 */
export {
  EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY,
  EMERGENT_KC_FEED_GATE_RUN_SCHEMA,
  EMERGENT_FEED_GATE_PROJECTION_SCHEMA,
  resolveEmergentFeedGateMode,
} from './emergent-kc-feed-gate-shared';
export type { EmergentFeedGateMode } from './emergent-kc-feed-gate-shared';
export {
  DEFAULT_EMERGENT_FEED_GATE_CACHE_TTL_MS,
  DEFAULT_EMERGENT_FEED_GATE_CACHE_MAX_ENTRIES,
  resolveEmergentFeedGateCacheTtlMs,
  resolveEmergentFeedGateCacheMaxEntries,
  buildEmergentFeedGateCacheKey,
  getEmergentFeedGateMetrics,
  resetEmergentFeedGateRuntimeForTests,
} from './emergent-kc-feed-gate-cache';
export type { EmergentFeedGateMetrics } from './emergent-kc-feed-gate-cache';
export {
  EMERGENT_FEED_GATE_ANCHOR_NODE_LIMIT,
  EMERGENT_FEED_GATE_ANCHOR_QUERY_LIMIT,
  loadEmergentFeedGateAnchorNodes,
} from './emergent-kc-feed-gate-anchors';
export type { LoadEmergentFeedGateAnchorNodesOptions } from './emergent-kc-feed-gate-anchors';
export { loadLatestEmergentFeedGateDecisions } from './emergent-kc-feed-gate-projection';
export type { EmergentFeedGateCandidateProjection } from './emergent-kc-feed-gate-projection';
export {
  EMERGENT_CAPTURE_RACE_SCHEMA,
  DEFAULT_EMERGENT_CAPTURE_RACE_LOOKBACK_MS,
  DEFAULT_EMERGENT_CAPTURE_RACE_PENDING_AFTER_MS,
  observeEmergentCaptureRaceMetric,
  logEmergentCaptureRaceMetric,
} from './emergent-kc-capture-race';
export type { EmergentCaptureRaceMetric } from './emergent-kc-capture-race';

export interface EmergentFeedGateRunRecord {
  schema: typeof EMERGENT_KC_FEED_GATE_RUN_SCHEMA;
  gateRunId: string;
  mode: EmergentFeedGateMode;
  targetKind: EmergentFeedGateTarget['kind'];
  pathId: string | null;
  stageNumber: number | null;
  ok: boolean;
  applied: boolean;
  error: string | null;
  model: string | null;
  promptCallId: string | null;
  candidatePoolCount: number;
  anchorNodeCount: number;
  fieldFeedCandidateIds: string[];
  gateKeptCandidateIds: string[];
  appliedCandidateIds: string[];
  droppedDecisionCount: number;
  decisions: EmergentFeedGateDecision[];
  occurredAt: string;
  /** A2（additive）：本次生效的 deadline（ms；0=关闭）、从开始到 gate 返回的墙钟耗时、是否超时。 */
  deadlineMs: number;
  durationMs: number;
  timedOut: boolean;
  /** A2（additive）：是否命中决策缓存、缓存年龄、缓存 key（不含 evaluator 命名空间）与产生该决策的原始 gateRunId。 */
  cacheHit: boolean;
  cacheAgeMs: number | null;
  cacheKey: string | null;
  cacheSourceGateRunId: string | null;
}

export interface ApplyEmergentFeedGateOptions {
  target: EmergentFeedGateTarget;
  /** 当前字段运输得到的 feed（shadow 时原样使用；on 失败/超时/异常时回退）。 */
  fieldFeed: EmergentKcCandidateFeedItem[];
  /** 供 gate 评审的候选池（通常是 buildEmergentCandidateFeed(rows, 200)，不先按 relevance 截断）。 */
  pool: EmergentKcCandidateFeedItem[];
  maxKeep: number;
  anchorNodes?: EmergentFeedGateAnchorNode[];
  userId?: string | null;
  /** 测试注入；默认走 evaluateEmergentFeedGate 的真实 callPrompt。 */
  evaluator?: EmergentFeedGateEvaluator;
  /** 测试注入；缺省且有 userId 时写 learner_evidence（kc:emergent-feed-gate-run）。 */
  recordRun?: (run: EmergentFeedGateRecordForPersist) => Promise<void> | void;
  mode?: EmergentFeedGateMode;
  /** A2：本次 deadline（ms）；缺省 env（默认 25000）；<=0 关闭。 */
  deadlineMs?: number;
  /** A2：本次缓存 TTL（ms）；缺省 env（默认 10min）；<=0 关闭缓存。 */
  cacheTtlMs?: number;
  /** A2：本次缓存容量上限；缺省 env（默认 50）；<=0 关闭缓存。 */
  cacheMaxEntries?: number;
  /** 测试注入时钟（TTL/缓存年龄/耗时）；默认 Date.now。 */
  now?: () => number;
}

export interface EmergentFeedGateRecordForPersist {
  run: EmergentFeedGateRunRecord;
  userId: string;
  pathId: string | null;
  taskId: string | null;
}

export interface ApplyEmergentFeedGateResult {
  candidates: EmergentKcCandidateFeedItem[];
  mode: EmergentFeedGateMode;
  applied: boolean;
  run: EmergentFeedGateRunRecord | null;
}


function toGateCandidate(item: EmergentKcCandidateFeedItem): EmergentFeedGateCandidate {
  return {
    candidateId: item.candidateId,
    label: item.label,
    claim: item.claim,
    anchorKc: item.anchorKc ?? null,
    relation: item.relation ?? null,
    novelty: item.novelty ?? null,
    relevance: item.relevance ?? null,
    confidence: item.confidence ?? null,
    rationale: item.rationale ?? null,
    quote: item.quote,
    sessionId: item.sessionId,
    taskId: item.taskId,
  };
}

async function persistGateRun(record: EmergentFeedGateRecordForPersist): Promise<void> {
  const { run, userId, pathId, taskId } = record;
  const eventId = `kcfgate:${run.targetKind}:${pathId ?? 'none'}:${run.stageNumber ?? 0}:${run.gateRunId}`;
  const rowId = 'lev_kcfgate_' + createHash('sha1').update(eventId, 'utf8').digest('hex').slice(0, 24);
  await prisma.learner_evidence.create({
    data: {
      id: rowId, eventId, evidenceKey: EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY,
      userId, pathId, taskId, sessionId: null,
      evidenceType: EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY, actorType: 'system', sourceType: 'dialogue',
      scorerType: 'llm-feed-gate', measurementType: 'kc-feed-gate',
      payload: JSON.stringify(run), confidence: 1, occurredAt: new Date(run.occurredAt),
    },
  });
}

/**
 * 应用 feed-level 语义 gate。绝不抛错：gate/evaluator/记录失败/超时都回退 fieldFeed（shadow 永远不改变 fieldFeed）。
 * 候选池 < 2 时不调用（单候选没有取舍/判重语义，也省 tokens）。
 * A2：缓存命中时不调模型（仍走同一套 keep 应用 / run 账本，run.cacheHit=true）；超时/失败不写缓存。
 */
export async function applyEmergentFeedGate(options: ApplyEmergentFeedGateOptions): Promise<ApplyEmergentFeedGateResult> {
  const mode = options.mode ?? resolveEmergentFeedGateMode();
  const fieldFeed = Array.isArray(options.fieldFeed) ? options.fieldFeed : [];
  const pool = Array.isArray(options.pool) ? options.pool : [];
  if (mode === 'off' || pool.length < 2) {
    return { candidates: fieldFeed, mode, applied: false, run: null };
  }
  const target = options.target;
  const pathId = target?.pathId ?? null;
  const occurredAt = new Date().toISOString();
  const gateRunId = randomUUID();
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const startedAt = now();
  const deadlineMs = options.deadlineMs !== undefined
    ? resolveEmergentFeedGateDeadlineMs(options.deadlineMs)
    : resolveEmergentFeedGateDeadlineMs();
  const cacheTtlMs = options.cacheTtlMs !== undefined
    ? resolveEmergentFeedGateCacheTtlMs(options.cacheTtlMs)
    : resolveEmergentFeedGateCacheTtlMs();
  const cacheMaxEntries = options.cacheMaxEntries !== undefined
    ? resolveEmergentFeedGateCacheMaxEntries(options.cacheMaxEntries)
    : resolveEmergentFeedGateCacheMaxEntries();
  const baseRun: EmergentFeedGateRunRecord = {
    schema: EMERGENT_KC_FEED_GATE_RUN_SCHEMA, gateRunId, mode, targetKind: target.kind, pathId, stageNumber: target.stageNumber ?? null,
    ok: false, applied: false, error: null, model: null, promptCallId: null, candidatePoolCount: pool.length,
    anchorNodeCount: 0,
    fieldFeedCandidateIds: fieldFeed.map((c) => c.candidateId), gateKeptCandidateIds: [], appliedCandidateIds: [],
    droppedDecisionCount: 0, decisions: [], occurredAt,
    deadlineMs, durationMs: 0, timedOut: false,
    cacheHit: false, cacheAgeMs: null, cacheKey: null, cacheSourceGateRunId: null,
  };
  let run = baseRun;
  let candidates = fieldFeed;
  let applied = false;
  try {
    // 调用方没显式给 anchorNodes 时，按 path/stage 收窄读取该用户的 concept 节点（测试环境只有注入 evaluator/显式锚点才读，避免 mock DB）。
    let anchorNodes = options.anchorNodes;
    if (!anchorNodes && options.userId && !options.evaluator) {
      anchorNodes = await loadEmergentFeedGateAnchorNodes(options.userId, {
        pathId,
        stageNumber: target.stageNumber ?? null,
      });
    }
    const resolvedAnchorNodes = Array.isArray(anchorNodes) ? anchorNodes : [];
    const gateCandidates = pool.map(toGateCandidate);
    const cacheKey = cacheTtlMs > 0 && cacheMaxEntries > 0
      ? `${cacheNamespaceFor(options.evaluator)}|${buildEmergentFeedGateCacheKey({ target, candidates: gateCandidates, anchorNodes: resolvedAnchorNodes, maxKeep: options.maxKeep })}`
      : null;
    const cached = cacheKey ? readGateCache(cacheKey, now()) : null;
    let result: EmergentFeedGateResult;
    let durationMs = 0;
    let cacheHit = false;
    let cacheAgeMs: number | null = null;
    let cacheSourceGateRunId: string | null = null;
    if (cached) {
      cacheHit = true;
      cacheAgeMs = Math.max(0, now() - cached.storedAt);
      cacheSourceGateRunId = cached.originGateRunId;
      recordGateCacheHit();
      result = {
        ok: true,
        decisions: cached.decisions,
        droppedDecisionCount: cached.droppedDecisionCount,
        ...(cached.model ? { model: cached.model } : {}),
        ...(cached.promptCallId ? { promptCallId: cached.promptCallId } : {}),
      };
    } else {
      if (cacheKey) recordGateCacheMiss();
      const evaluateStartedAt = now();
      result = await evaluateEmergentFeedGate({
        target,
        candidates: gateCandidates,
        anchorNodes: resolvedAnchorNodes,
        maxKeep: options.maxKeep,
        // telemetry 走顶层：gate 无 session，但 userId/pathId 必须写进 prompt_call_logs（否则归因又为空）。
        userId: options.userId ?? target.userId ?? null,
        pathId,
        sessionId: target.sessionId ?? null,
        taskId: target.taskId ?? null,
      }, { evaluator: options.evaluator, deadlineMs });
      durationMs = Math.max(0, now() - evaluateStartedAt);
      // 显式 skip / 测试环境未注入 evaluator：不调真实 LLM，也不写 run（避免测试/关闭态污染账本）。
      if (result.skipped) {
        recordGateSkipped();
        return { candidates: fieldFeed, mode, applied: false, run: null };
      }
      recordGateEvaluationOutcome(durationMs, { ok: result.ok, timedOut: result.timedOut === true });
      if (result.timedOut) {
        logger.warn('[emergent-feed-gate] gate 超过 deadline，回退字段运输（fail-open）', {
          pathId, targetKind: target.kind, stageNumber: target.stageNumber ?? null,
          deadlineMs, durationMs, candidatePoolCount: pool.length,
        });
      }
      if (result.ok && cacheKey) {
        const storedAt = now();
        writeGateCache(cacheKey, {
          decisions: result.decisions,
          droppedDecisionCount: result.droppedDecisionCount,
          model: result.model ?? null,
          promptCallId: result.promptCallId ?? null,
          originGateRunId: gateRunId,
          storedAt,
          expiresAt: storedAt + cacheTtlMs,
        }, storedAt, cacheMaxEntries);
      }
    }
    const gateKept = result.decisions.filter((decision) => decision.keep && decision.duplicateOf === null).map((decision) => decision.candidateId);
    if (mode === 'on' && result.ok) {
      const byId = new Map(pool.map((candidate) => [candidate.candidateId, candidate]));
      const kept: EmergentKcCandidateFeedItem[] = [];
      const seen = new Set<string>();
      for (const decision of result.decisions) {
        if (!decision.keep || decision.duplicateOf !== null) continue;
        const original = byId.get(decision.candidateId);
        if (!original || seen.has(decision.candidateId)) continue;
        seen.add(decision.candidateId);
        kept.push(original);
        if (kept.length >= options.maxKeep) break;
      }
      candidates = kept;
      applied = true;
    }
    run = {
      ...baseRun,
      ok: result.ok,
      applied,
      error: result.error ?? null,
      model: result.model ?? null,
      promptCallId: result.promptCallId ?? null,
      anchorNodeCount: resolvedAnchorNodes.length,
      gateKeptCandidateIds: gateKept,
      appliedCandidateIds: applied ? candidates.map((candidate) => candidate.candidateId) : [],
      droppedDecisionCount: result.droppedDecisionCount,
      decisions: result.decisions,
      durationMs,
      timedOut: result.timedOut === true,
      cacheHit,
      cacheAgeMs,
      cacheKey: cacheKey ? cacheKey.split('|').slice(1).join('|') : null,
      cacheSourceGateRunId,
    };
  } catch (error) {
    const failedDurationMs = Math.max(0, now() - startedAt);
    recordGateEvaluationOutcome(failedDurationMs, { ok: false });
    run = { ...baseRun, error: error instanceof Error ? error.message : String(error), durationMs: failedDurationMs };
  }
  try {
    if (options.recordRun) {
      await options.recordRun({ run, userId: options.userId ?? '', pathId, taskId: target.taskId ?? null });
    } else if (options.userId) {
      await persistGateRun({ run, userId: options.userId, pathId, taskId: target.taskId ?? null });
    }
  } catch (error) {
    logger.warn('[emergent-feed-gate] 记录 gate 运行失败（不影响 feed）', { error: error instanceof Error ? error.message : String(error) });
  }
  return { candidates, mode, applied, run };
}
