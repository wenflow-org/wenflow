jest.mock('../../config/database', () => ({
  __esModule: true,
  default: { $disconnect: jest.fn() },
}));
jest.mock('../../config/telemetry-database', () => ({
  __esModule: true,
  default: { $disconnect: jest.fn() },
}));

import {
  classifyLegacyRole,
  classifyLegacyStage,
  clusterLegacyDegradations,
  listUnifiedHookInventory,
} from '../diagnose-hook-trajectories';

describe('diagnose-hook-trajectories 离线分层诊断', () => {
  it('能把历史混杂的 degradation_events 拆分为 observe / rewrite / gate / system_fault 四个独立层', () => {
    expect(classifyLegacyRole('DB_READ_FAILED', 'return-empty-snapshot')).toBe('system_fault');
    expect(classifyLegacyRole('PATH_SEMANTIC_GUARD_OBSERVED', 'flagged-only')).toBe('observe');
    expect(classifyLegacyRole('MODEL_OUTPUT_REWRITTEN', 'prepend-deterministic-verdict-opening')).toBe('rewrite');
    expect(classifyLegacyRole('MODEL_AFFIRMATION_MISMATCH', 'strip-affirmation-sentences')).toBe('rewrite');
    expect(classifyLegacyRole('CHECKPOINT_SUPPRESSED', 'suppress')).toBe('gate');

    expect(classifyLegacyStage('ai-teaching/teaching-turn-engine', 'MODEL_ARITHMETIC_MISMATCH')).toBe('teaching');
    expect(classifyLegacyStage('ai-teaching/teaching-wrapup', 'MODEL_ARITHMETIC_MISMATCH')).toBe('wrapup');
    expect(classifyLegacyStage('learning/stage-enrichment', 'PATH_SEMANTIC_GUARD_OBSERVED')).toBe('path');
    expect(classifyLegacyStage('virtual-lab/learner-memory', 'DB_READ_FAILED')).toBe('virtual-lab');
  });

  it('clusterLegacyDegradations 正确按 stage × role 聚合计数并输出 Top 线索', () => {
    const summary = clusterLegacyDegradations([
      { source: 'ai-teaching/teaching-turn-engine', faultCategory: 'MODEL_ARITHMETIC_MISMATCH', severity: 'P2_DEGRADED', mitigationApplied: 'flagged-only', rootCauseMessage: '2+2=5' },
      { source: 'ai-teaching/teaching-turn-engine', faultCategory: 'MODEL_ARITHMETIC_MISMATCH', severity: 'P2_DEGRADED', mitigationApplied: 'flagged-only', rootCauseMessage: '3+3=7' },
      { source: 'ai-teaching/teaching-turn-engine', faultCategory: 'MODEL_OUTPUT_REWRITTEN', severity: 'P2_DEGRADED', mitigationApplied: 'prepend-deterministic-verdict-opening', rootCauseMessage: 'missing verdict' },
      { source: 'learning/stage-enrichment', faultCategory: 'PATH_SEMANTIC_GUARD_OBSERVED', severity: 'P3_NOTICE', mitigationApplied: 'flagged-only', rootCauseMessage: 'repeated' },
      { source: 'virtual-lab/learner-memory', faultCategory: 'DB_READ_FAILED', severity: 'P1_CRITICAL', mitigationApplied: 'return-empty', rootCauseMessage: 'timeout' },
    ], 3);

    expect(summary.totalRows).toBe(5);
    expect(summary.byStage.teaching).toEqual({ observe: 2, rewrite: 1, gate: 0, system_fault: 0 });
    expect(summary.byStage.path).toEqual({ observe: 1, rewrite: 0, gate: 0, system_fault: 0 });
    expect(summary.byStage['virtual-lab']).toEqual({ observe: 0, rewrite: 0, gate: 0, system_fault: 1 });
    expect(summary.topClusters[0]).toMatchObject({
      stage: 'teaching',
      role: 'observe',
      faultCategory: 'MODEL_ARITHMETIC_MISMATCH',
      count: 2,
    });
  });

  it('listUnifiedHookInventory 完整盘点 Goal / Path / Teaching / Wrapup / Profile 全 5 业务阶段静态 Hook', () => {
    const inventory = listUnifiedHookInventory();
    const stages = new Set(inventory.map((h) => h.stage));
    expect(stages).toEqual(new Set(['goal', 'path', 'teaching', 'wrapup', 'profile']));
    expect(inventory.length).toBe(32); // 4 goal + 5 path + 12 teaching afterModel + 4 teaching afterCommit + 3 wrapup + 4 profile
  });
});
