/**
 * 观测 read helper 纯函数测试（不连 DB）：账本 payload 容错解析 + 聚合口径 + prompt 归因 join。
 */
import {
  buildEmergentObservabilityReport,
  latencyStats,
  parseExtractionRunPayload,
  parseGateRunPayload,
  renderHumanObservability,
  summarizeExtractionRuns,
  summarizeGateRuns,
  summarizePromptAttribution,
  type ExtractionRunRecord,
  type GateRunRecord,
  type PromptCallJoinRow,
} from '../emergent-observability';

const WINDOW = { days: 7, since: '2026-12-13T00:00:00.000Z', until: '2026-12-20T16:00:00.000Z' };

function extractionRun(overrides: Partial<ExtractionRunRecord> = {}): ExtractionRunRecord {
  return {
    runId: 'run-1',
    sessionId: 'sess-1',
    userId: 'user-1',
    pathId: 'path-1',
    taskId: 'task-1',
    extractionMethod: 'llm',
    extractionStatus: 'accepted',
    model: 'deepseek-v4.1-flash',
    rawCandidateCount: 2,
    acceptedCandidateCount: 2,
    droppedCandidateCount: 0,
    dropReasons: {},
    promptCallId: 'pcl-1',
    promptTokens: 100,
    completionTokens: 20,
    totalTokens: 120,
    durationMs: 1000,
    occurredAt: '2026-12-19T10:00:00.000Z',
    cacheHit: null,
    deadlineExceeded: null,
    ...overrides,
  };
}

function gateRun(overrides: Partial<GateRunRecord> = {}): GateRunRecord {
  return {
    gateRunId: 'gate-1',
    mode: 'shadow',
    targetKind: 'stage',
    pathId: 'path-1',
    stageNumber: 2,
    ok: true,
    applied: false,
    error: null,
    model: 'deepseek-v4.1-flash',
    promptCallId: 'pcl-gate-1',
    candidatePoolCount: 4,
    anchorNodeCount: 3,
    fieldFeedCandidateIds: ['c1', 'c2'],
    gateKeptCandidateIds: ['c1', 'c3'],
    appliedCandidateIds: [],
    droppedDecisionCount: 0,
    decisions: [
      { candidateId: 'c1', keep: true, relevance: 'next_stage', novelty: 'novel', duplicateOf: null, anchorNodeId: 'a1', confidence: 0.9 },
      { candidateId: 'c2', keep: false, relevance: 'next_lesson', novelty: 'partial', duplicateOf: 'c1', anchorNodeId: null, confidence: 0.6 },
    ],
    occurredAt: '2026-12-19T10:00:00.000Z',
    durationMs: null,
    cacheHit: null,
    deadlineExceeded: null,
    ...overrides,
  };
}

function promptCall(id: string, overrides: Partial<PromptCallJoinRow> = {}): PromptCallJoinRow {
  return {
    id,
    agentId: 'skill:emergent-kc-extract',
    systemPromptVersion: 3,
    success: true,
    durationMs: 800,
    promptDrift: false,
    errorCode: null,
    model: 'deepseek-v4.1-flash',
    sessionId: 'sess-1',
    pathId: 'path-1',
    userId: 'user-1',
    createdAt: '2026-12-19T10:00:00.000Z',
    ...overrides,
  };
}

describe('parseExtractionRunPayload', () => {
  it('合法 JSON 全字段解析', () => {
    const parsed = parseExtractionRunPayload(JSON.stringify({
      runId: 'r1', sessionId: 's1', extractionStatus: 'accepted', rawCandidateCount: 2,
      acceptedCandidateCount: 1, droppedCandidateCount: 1, dropReasons: { quote_not_found: 1 },
      promptCallId: 'pcl-1', durationMs: 1200, occurredAt: '2026-12-19T10:00:00.000Z',
      cacheHit: true, deadlineExceeded: false, unknownFutureField: { x: 1 },
    }));
    expect(parsed).not.toBeNull();
    expect(parsed!.extractionStatus).toBe('accepted');
    expect(parsed!.dropReasons).toEqual({ quote_not_found: 1 });
    expect(parsed!.cacheHit).toBe(true);
    expect(parsed!.deadlineExceeded).toBe(false);
  });

  it('缺字段按 null/空处理（不臆造默认语义）', () => {
    const parsed = parseExtractionRunPayload('{"runId":"r1"}');
    expect(parsed!.extractionStatus).toBeNull();
    expect(parsed!.rawCandidateCount).toBeNull();
    expect(parsed!.dropReasons).toEqual({});
    expect(parsed!.promptCallId).toBeNull();
    expect(parsed!.cacheHit).toBeNull();
  });

  it('非法 JSON / 非对象 → null', () => {
    expect(parseExtractionRunPayload('{not-json')).toBeNull();
    expect(parseExtractionRunPayload('[]')).toBeNull();
    expect(parseExtractionRunPayload(null)).toBeNull();
  });
});

describe('parseGateRunPayload', () => {
  it('解析 decisions 并容忍未知字段/坏 decision', () => {
    const parsed = parseGateRunPayload(JSON.stringify({
      gateRunId: 'g1', mode: 'shadow', targetKind: 'stage', ok: true,
      candidatePoolCount: 2, gateKeptCandidateIds: ['c1'],
      decisions: [
        { candidateId: 'c1', keep: true, relevance: 'next_stage', novelty: 'novel', duplicateOf: null, anchorNodeId: 'a1', confidence: 0.8 },
        { candidateId: 'c1', keep: false },
        { keep: true },
        null,
      ],
      futureLatencyField: 10,
    }));
    expect(parsed).not.toBeNull();
    expect(parsed!.decisions).toHaveLength(2);
    expect(parsed!.decisions[1]).toMatchObject({ candidateId: 'c1', keep: false, relevance: null });
    expect(parsed!.ok).toBe(true);
  });

  it('非法 JSON → null', () => {
    expect(parseGateRunPayload('oops')).toBeNull();
  });
});

describe('latencyStats', () => {
  it('空 → 全 null；值取 p50/p95/max/avg（忽略非法/负值）', () => {
    expect(latencyStats([])).toEqual({ n: 0, avgMs: null, p50Ms: null, p95Ms: null, maxMs: null });
    const stats = latencyStats([100, 200, 300, 400, null, undefined, -5, Number.NaN]);
    expect(stats.n).toBe(4);
    expect(stats.p50Ms).toBe(200);
    expect(stats.p95Ms).toBe(400);
    expect(stats.maxMs).toBe(400);
    expect(stats.avgMs).toBe(250);
  });
});

describe('summarizePromptAttribution', () => {
  it('统计 promptCallId 存在率、join 率、版本、drift、归因缺口', () => {
    const calls: Record<string, PromptCallJoinRow> = {
      'p1': promptCall('p1'),
      'p2': promptCall('p2', { systemPromptVersion: null, promptDrift: true, success: false, sessionId: null, pathId: null }),
    };
    const stats = summarizePromptAttribution(['p1', 'p2', 'missing', null, undefined], calls);
    expect(stats.totalRuns).toBe(5);
    expect(stats.withPromptCallId).toBe(3);
    expect(stats.joinedPromptCall).toBe(2);
    expect(stats.promptCallNotFound).toBe(1);
    expect(stats.promptLogVersion).toEqual({ '3': 1 });
    expect(stats.promptLogVersionUnattributed).toBe(1);
    expect(stats.promptDriftCount).toBe(1);
    expect(stats.promptLogSuccess).toBe(1);
    expect(stats.promptLogFailure).toBe(1);
    expect(stats.promptLogMissingSessionId).toBe(1);
    expect(stats.promptLogMissingPathId).toBe(1);
  });
});

describe('summarizeExtractionRuns', () => {
  const promptCalls: Record<string, PromptCallJoinRow> = {
    'pcl-1': promptCall('pcl-1', { durationMs: 800 }),
    'pcl-2': promptCall('pcl-2', { durationMs: 5000, systemPromptVersion: 2 }),
    'pcl-3': promptCall('pcl-3', { durationMs: 300, success: false }),
  };
  const runs: ExtractionRunRecord[] = [
    extractionRun({ runId: 'r1', sessionId: 'sess-1', promptCallId: 'pcl-1', durationMs: 1000, rawCandidateCount: 2, acceptedCandidateCount: 2, dropReasons: {} }),
    extractionRun({ runId: 'r2', sessionId: 'sess-2', promptCallId: 'pcl-2', durationMs: 5000, extractionStatus: 'empty', rawCandidateCount: 0, acceptedCandidateCount: 0, promptTokens: null, completionTokens: null, totalTokens: null }),
    extractionRun({ runId: 'r3', sessionId: 'sess-3', promptCallId: 'pcl-3', durationMs: 300, extractionStatus: 'all_dropped', rawCandidateCount: 2, acceptedCandidateCount: 0, droppedCandidateCount: 2, dropReasons: { quote_not_found: 1, invalid_enum: 1 } }),
    extractionRun({ runId: 'r4', sessionId: 'sess-4', promptCallId: null, durationMs: null, extractionStatus: 'unavailable', rawCandidateCount: 0, acceptedCandidateCount: 0, promptTokens: null, completionTokens: null, totalTokens: null }),
    extractionRun({ runId: 'r5', sessionId: 'sess-1', promptCallId: 'pcl-1', durationMs: 1000, extractionStatus: 'empty', occurredAt: '2026-12-19T11:00:00.000Z', rawCandidateCount: 0, acceptedCandidateCount: 0 }),
  ];

  it('状态计数/占比、dropReasons、latency、tokens、session 最新判决', () => {
    const summary = summarizeExtractionRuns({ runs, promptCallsById: promptCalls, promptCallsInWindow: 9, window: WINDOW });
    expect(summary.totalRuns).toBe(5);
    expect(summary.byStatus).toMatchObject({ accepted: 1, empty: 2, all_dropped: 1, unavailable: 1 });
    expect(summary.rates.accepted).toBeCloseTo(0.2);
    expect(summary.rates.empty).toBeCloseTo(0.4);
    expect(summary.rates.all_dropped).toBeCloseTo(0.2);
    expect(summary.rates.unavailable).toBeCloseTo(0.2);
    // r1=2, r2=0, r3=2, r4=0, r5=0
    expect(summary.rawCandidates).toBe(4);
    expect(summary.acceptedCandidates).toBe(2);
    expect(summary.droppedCandidates).toBe(2);
    expect(summary.dropReasons).toEqual({ quote_not_found: 1, invalid_enum: 1 });
    expect(summary.dropReasonShares).toEqual({ quote_not_found: 0.5, invalid_enum: 0.5 });
    // durationMs 缺失的 r4 用 promptCall 也缺失 → latency n=4
    expect(summary.latency.n).toBe(4);
    expect(summary.latency.p50Ms).toBe(1000);
    expect(summary.latency.maxMs).toBe(5000);
    // r1/r3/r5 带用量（各 100/20/120）；r2/r4 为 null
    expect(summary.tokens).toEqual({ prompt: 300, completion: 60, total: 360, runsWithUsage: 3 });
    // sess-1 两条记录：后一条 empty 覆盖 accepted
    expect(summary.sessions.distinct).toBe(4);
    expect(summary.sessions.multiRunSessions).toBe(1);
    expect(summary.sessions.latestStatusBySession).toEqual({ empty: 2, all_dropped: 1, unavailable: 1 });
    expect(summary.orphanPromptCalls).toBe(9 - 3); // 去重后 pcl-1/pcl-2/pcl-3 共 3 个
  });

  it('ledger 无 durationMs 时回落到 prompt_call_logs 的 durationMs 并记录来源', () => {
    const runsNoDuration = [extractionRun({ durationMs: null, promptCallId: 'pcl-2' })];
    const summary = summarizeExtractionRuns({ runs: runsNoDuration, promptCallsById: promptCalls, window: WINDOW });
    expect(summary.latency.n).toBe(1);
    expect(summary.latency.maxMs).toBe(5000);
    expect(summary.latencySources).toEqual({ ledgerDurationMs: 0, promptCallDurationMs: 1 });
    expect(summary.attribution.joinedPromptCall).toBe(1);
    expect(summary.attribution.promptLogVersion).toEqual({ '2': 1 });
  });

  it('按产品时区（UTC+8）分日：UTC 16:30 归入次日', () => {
    const runsAtBoundary = [
      extractionRun({ occurredAt: '2026-12-19T15:59:59.000Z' }),
      extractionRun({ occurredAt: '2026-12-19T16:00:00.000Z' }),
    ];
    const summary = summarizeExtractionRuns({ runs: runsAtBoundary, window: WINDOW });
    expect(summary.byDay.map((d) => [d.date, d.runs])).toEqual([['2026-12-19', 1], ['2026-12-20', 1]]);
  });

  it('A2 可选字段向后兼容：有 cacheHit 才计；未知状态归入 unknown', () => {
    const runsOptional = [
      extractionRun({ extractionStatus: 'cache_hit', cacheHit: true, deadlineExceeded: false }),
      extractionRun({ extractionStatus: 'accepted', cacheHit: false, deadlineExceeded: true }),
      extractionRun({ extractionStatus: 'accepted' }),
    ];
    const summary = summarizeExtractionRuns({ runs: runsOptional, window: WINDOW });
    expect(summary.byStatus).toMatchObject({ accepted: 2, cache_hit: 1 });
    expect(summary.optional).toEqual({ cacheHitCount: 1, cacheHitKnown: 2, deadlineExceededCount: 1 });
  });
});

describe('summarizeGateRuns', () => {
  const promptCalls: Record<string, PromptCallJoinRow> = {
    'pcl-gate-1': promptCall('pcl-gate-1', { agentId: 'skill:emergent-kc-feed-gate', durationMs: 2000, sessionId: null }),
  };
  const runs: GateRunRecord[] = [
    gateRun(),
    gateRun({
      gateRunId: 'gate-2',
      mode: 'on',
      applied: true,
      appliedCandidateIds: ['c1', 'c3'],
      candidatePoolCount: 6,
      fieldFeedCandidateIds: ['c1', 'c2', 'c4'],
      gateKeptCandidateIds: ['c1'],
      droppedDecisionCount: 1,
      promptCallId: 'pcl-gate-missing',
      decisions: [
        { candidateId: 'c1', keep: true, relevance: 'next_stage', novelty: 'partial', duplicateOf: null, anchorNodeId: 'a1', confidence: 0.7 },
        { candidateId: 'c4', keep: false, relevance: 'low', novelty: 'already_covered', duplicateOf: null, anchorNodeId: null, confidence: 0.4 },
      ],
      occurredAt: '2026-12-20T02:00:00.000Z',
    }),
    gateRun({
      gateRunId: 'gate-3',
      mode: 'shadow',
      ok: false,
      error: 'deadline_exceeded',
      promptCallId: null,
      candidatePoolCount: 5,
      fieldFeedCandidateIds: [],
      gateKeptCandidateIds: [],
      decisions: [],
      occurredAt: '2026-12-20T03:00:00.000Z',
    }),
  ];

  it('ok 率、keepRate 对照、decisions 语义分布、错误、归因与 orphan', () => {
    const summary = summarizeGateRuns({ runs, promptCallsById: promptCalls, promptCallsInWindow: 10, window: WINDOW });
    expect(summary.totalRuns).toBe(3);
    expect(summary.ok).toBe(2);
    expect(summary.okRate).toBeCloseTo(2 / 3);
    expect(summary.appliedRuns).toBe(1);
    expect(summary.byMode).toEqual({ shadow: 2, on: 1 });
    expect(summary.candidatePool).toMatchObject({ total: 15, avg: 5, p50: 5, max: 6 });
    expect(summary.fieldFeedTotal).toBe(5); // ok runs only: gate1 2 + gate2 3
    expect(summary.gateKeptTotal).toBe(3); // 2 + 1
    expect(summary.keepRate).toBeCloseTo(3 / 15);
    expect(summary.fieldKeepRate).toBeCloseTo(5 / 15);
    expect(summary.appliedCandidateTotal).toBe(2);
    expect(summary.decisions.total).toBe(4);
    expect(summary.decisions.keepTrue).toBe(2);
    expect(summary.decisions.duplicateFlagged).toBe(1);
    expect(summary.decisions.anchorAssigned).toBe(2);
    expect(summary.decisions.droppedDecisionCount).toBe(1);
    expect(summary.decisions.relevance).toEqual({ next_stage: 2, next_lesson: 1, low: 1 });
    expect(summary.decisions.keptNovelty).toEqual({ novel: 1, partial: 1 });
    expect(summary.errors).toEqual({ deadline_exceeded: 1 });
    expect(summary.attribution.withPromptCallId).toBe(2);
    expect(summary.attribution.joinedPromptCall).toBe(1);
    expect(summary.attribution.promptCallNotFound).toBe(1);
    expect(summary.attribution.promptLogMissingSessionId).toBe(1);
    expect(summary.orphanPromptCalls).toBe(10 - 2);
    // 只有 gate-1 有可 join 的 prompt log duration 2000ms
    expect(summary.latency).toMatchObject({ n: 1, p50Ms: 2000, p95Ms: 2000 });
    expect(summary.latencySources).toEqual({ ledgerDurationMs: 0, promptCallDurationMs: 1 });
    expect(summary.byDay.map((d) => [d.date, d.runs, d.ok])).toEqual([['2026-12-19', 1, 1], ['2026-12-20', 2, 1]]);
  });

  it('零 run：比率 null、不除零', () => {
    const summary = summarizeGateRuns({ runs: [], promptCallsInWindow: 0, window: WINDOW });
    expect(summary.totalRuns).toBe(0);
    expect(summary.okRate).toBeNull();
    expect(summary.keepRate).toBeNull();
    expect(summary.decisions.keepTrueRate).toBeNull();
    expect(summary.latency.n).toBe(0);
  });
});

describe('buildEmergentObservabilityReport', () => {
  it('坏 payload 计入 malformed 而非崩溃；可渲染人类可读摘要', () => {
    const report = buildEmergentObservabilityReport({
      extractionLedgerRows: [
        { payload: JSON.stringify({ runId: 'r1', extractionStatus: 'accepted', rawCandidateCount: 1, acceptedCandidateCount: 1, promptCallId: 'pcl-1', durationMs: 100, occurredAt: '2026-12-19T10:00:00.000Z' }) },
        { payload: '{broken' },
      ],
      gateLedgerRows: [{ payload: JSON.stringify({ gateRunId: 'g1', mode: 'shadow', targetKind: 'stage', ok: true, candidatePoolCount: 2, gateKeptCandidateIds: ['c1'], fieldFeedCandidateIds: ['c1'], decisions: [{ candidateId: 'c1', keep: true }], occurredAt: '2026-12-19T10:00:00.000Z' }) }],
      promptCallsById: { 'pcl-1': promptCall('pcl-1') },
      promptCallsInWindow: { extraction: 3, gate: 1 },
      window: WINDOW,
    });
    expect(report.inputs.extractionLedgerRows).toBe(2);
    expect(report.inputs.malformedExtractionRows).toBe(1);
    expect(report.extraction.totalRuns).toBe(1);
    expect(report.gate.totalRuns).toBe(1);
    const text = renderHumanObservability(report);
    expect(text).toContain('accepted=1');
    expect(text).toContain('keepRate=');
    expect(text).toContain('orphan');
  });
});
