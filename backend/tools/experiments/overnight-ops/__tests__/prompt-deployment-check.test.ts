/**
 * F1 prompt 部署体检纯函数测试（不连 DB）：prompt_call_logs 聚合 + 体检项判定。
 * 覆盖：同版通过；文件/manifest/户口/DB/seed/健康中心各维度不一致 → fail；
 * 运行遥测 drift/版本 → warn；归因按 extract（会话级）与 feed-gate（stage 级，sessionId 可空）区分，
 * 且只看最近 10 次（历史缺失不永久告警）。
 */
import {
  evaluatePromptDeployment,
  summarizePromptCalls,
  type PromptCallLogRowLike,
  type PromptCallStats,
  type PromptDeploymentTargetSnapshot,
} from '../prompt-deployment-check';

const HASH = 'e8638c8a64eec09b8a0f239c9f42073186049ff0acf0779b078b8cf5351e6b8f';
const SKILL = 'emergent-kc-extract';
const AGENT = 'skill:' + SKILL;

function callRow(overrides: Partial<PromptCallLogRowLike> = {}): PromptCallLogRowLike {
  return {
    agentId: AGENT,
    success: true,
    durationMs: 1000,
    promptDrift: false,
    systemPromptVersion: 3,
    userId: 'u1',
    pathId: 'p1',
    sessionId: 's1',
    errorCode: null,
    createdAt: '2026-12-19T10:00:00.000Z',
    ...overrides,
  };
}

function healthyCalls(): PromptCallStats {
  return summarizePromptCalls(AGENT, [
    callRow({ durationMs: 1000 }),
    callRow({ durationMs: 3000, sessionId: 's2' }),
  ]);
}

function healthySnapshot(): PromptDeploymentTargetSnapshot {
  return {
    skillId: SKILL,
    agentId: AGENT,
    core: { loaded: true, valid: true, computedHash: HASH, compiledLength: 5339, temperature: 0.2, maxTokens: 64000 },
    promptFile: { loaded: true, coreHash: HASH, systemPromptLength: 5339, matchesCompiled: true },
    seed: { present: true, coreHash: HASH, promptLength: 5339 },
    manifest: {
      present: true,
      skillId: SKILL,
      agentId: AGENT,
      name: 'default-skill-emergent-kc-extract',
      publishEnabled: true,
      hasPromptContract: true,
      hasRuntimeContract: true,
      resolvedPromptContractSource: 'manifest',
      resolvedRuntimeContractSource: 'manifest',
    },
    skillsEntry: {
      present: true,
      kind: 'handler-only',
      coreFile: 'prompts/core/emergent-kc-extract.yaml',
      expectedCoreFile: 'prompts/core/emergent-kc-extract.yaml',
      coreFileExists: true,
      handlerRef: 'backend/src/services/ai-teaching/emergent-kc-semantic.ts',
      handlerRefExists: true,
      noPromptFile: true,
      promptArtifact: null,
      registrationPoint: 'none',
    },
    db: {
      activeRowCount: 1,
      activeVersion: 3,
      activeCoreHash: HASH,
      activePromptLength: 5339,
      metadataCoreHash: HASH,
      matchesSeed: true,
      healthCoreHashStatus: 'in-sync',
      totalVersions: 3,
    },
    calls: healthyCalls(),
  };
}

function levels(snapshot: PromptDeploymentTargetSnapshot): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of evaluatePromptDeployment(snapshot)) out[item.id] = item.level;
  return out;
}

function item(snapshot: PromptDeploymentTargetSnapshot, id: string) {
  return evaluatePromptDeployment(snapshot).find((check) => check.id === id);
}

describe('evaluatePromptDeployment：健康基线', () => {
  it('全部维度同版 → 无 fail / 无 warn', () => {
    const snapshot = healthySnapshot();
    const checks = evaluatePromptDeployment(snapshot);
    expect(checks.filter((check) => check.level !== 'pass')).toEqual([]);
    expect(checks.map((check) => check.id)).toEqual([
      'core_file', 'prompt_file', 'seed', 'manifest', 'skills_entry',
      'db_active_prompt', 'db_core_hash', 'db_seed_match', 'health_corehash',
      'runtime_calls', 'prompt_attribution',
    ]);
  });
});

describe('evaluatePromptDeployment：文件/manifest/户口不一致 → fail', () => {
  it('core 缺失/编译失败', () => {
    const snapshot = healthySnapshot();
    snapshot.core = { loaded: false, valid: false, computedHash: null, compiledLength: null, temperature: null, maxTokens: null };
    snapshot.promptFile = { loaded: false, coreHash: null, systemPromptLength: null, matchesCompiled: false };
    expect(levels(snapshot).core_file).toBe('fail');
    expect(levels(snapshot).prompt_file).toBe('fail');
  });

  it('loadPromptFile 与编译结果不一致', () => {
    const snapshot = healthySnapshot();
    snapshot.promptFile.matchesCompiled = false;
    expect(levels(snapshot).prompt_file).toBe('fail');
  });

  it('seed 缺失/coreHash 不同', () => {
    const snapshot = healthySnapshot();
    snapshot.seed = { present: false, coreHash: null, promptLength: null };
    expect(levels(snapshot).seed).toBe('fail');
    const snapshot2 = healthySnapshot();
    snapshot2.seed.coreHash = 'other';
    expect(levels(snapshot2).seed).toBe('fail');
  });

  it('manifest 缺失或契约解析退回 default', () => {
    const missing = healthySnapshot();
    missing.manifest.present = false;
    expect(levels(missing).manifest).toBe('fail');

    const fallback = healthySnapshot();
    fallback.manifest.resolvedRuntimeContractSource = 'default';
    expect(levels(fallback).manifest).toBe('fail');

    const identity = healthySnapshot();
    identity.manifest.agentId = 'skill:other';
    expect(levels(identity).manifest).toBe('fail');
  });

  it('skills.yaml 条目：kind/coreFile/文件存在/handlerRef/registrationPoint', () => {
    const cases: Array<(s: PromptDeploymentTargetSnapshot) => void> = [
      (s) => { s.skillsEntry.present = false; },
      (s) => { s.skillsEntry.kind = 'aux'; },
      (s) => { s.skillsEntry.coreFile = 'prompts/core/other.yaml'; },
      (s) => { s.skillsEntry.coreFileExists = false; },
      (s) => { s.skillsEntry.handlerRefExists = false; },
      (s) => { s.skillsEntry.registrationPoint = 'skillHandlers'; },
      (s) => { s.skillsEntry.promptArtifact = 'prompts/skill.x.md'; },
    ];
    for (const mutate of cases) {
      const snapshot = healthySnapshot();
      mutate(snapshot);
      expect(levels(snapshot).skills_entry).toBe('fail');
    }
  });
});

describe('evaluatePromptDeployment：DB ACTIVE / 健康中心', () => {
  it('无 ACTIVE 行 → db_active_prompt fail，且不继续判断 hash/seed/健康', () => {
    const snapshot = healthySnapshot();
    snapshot.db.activeRowCount = 0;
    snapshot.db.activeVersion = null;
    const map = levels(snapshot);
    expect(map.db_active_prompt).toBe('fail');
    expect(map.db_core_hash).toBeUndefined();
    expect(map.health_corehash).toBeUndefined();
  });

  it('多条 ACTIVE 基线行 → fail', () => {
    const snapshot = healthySnapshot();
    snapshot.db.activeRowCount = 2;
    expect(levels(snapshot).db_active_prompt).toBe('fail');
  });

  it('DB coreHash / metadata coreHash 与文件不同版 → fail', () => {
    const a = healthySnapshot();
    a.db.activeCoreHash = 'old-hash';
    expect(levels(a).db_core_hash).toBe('fail');
    const b = healthySnapshot();
    b.db.metadataCoreHash = 'old-hash';
    expect(levels(b).db_core_hash).toBe('fail');
  });

  it('ACTIVE 与 seed 不一致（启动 sync 会改写）→ db_seed_match fail', () => {
    const snapshot = healthySnapshot();
    snapshot.db.matchesSeed = false;
    expect(levels(snapshot).db_seed_match).toBe('fail');
  });

  it('健康中心 w4-corehash 非 in-sync → fail；未覆盖 → warn', () => {
    const mismatch = healthySnapshot();
    mismatch.db.healthCoreHashStatus = 'db-mismatch';
    expect(levels(mismatch).health_corehash).toBe('fail');
    const missing = healthySnapshot();
    missing.db.healthCoreHashStatus = null;
    expect(levels(missing).health_corehash).toBe('warn');
  });
});

describe('evaluatePromptDeployment：运行遥测', () => {
  it('窗口无调用 → warn；有 drift / 未命中当前 ACTIVE 版本 → warn', () => {
    const empty = healthySnapshot();
    empty.calls = summarizePromptCalls(AGENT, []);
    expect(levels(empty).runtime_calls).toBe('warn');

    const drifted = healthySnapshot();
    drifted.calls = summarizePromptCalls(AGENT, [callRow({ promptDrift: true })]);
    expect(levels(drifted).runtime_calls).toBe('warn');

    const oldVersionOnly = healthySnapshot();
    oldVersionOnly.calls = summarizePromptCalls(AGENT, [callRow({ systemPromptVersion: 2 })]);
    expect(levels(oldVersionOnly).runtime_calls).toBe('warn');
  });

  it('extract 会话级：最近调用缺 sessionId → warn；仅历史缺失 → pass', () => {
    const rows = [
      callRow({ sessionId: null, createdAt: '2026-12-18T01:00:00.000Z' }),
      ...Array.from({ length: 10 }, (_, i) => callRow({ durationMs: 100 + i, createdAt: '2026-12-19T0' + (i % 9) + ':00:00.000Z' })),
    ];
    const recentOk = healthySnapshot();
    recentOk.calls = summarizePromptCalls(AGENT, rows);
    const checks = evaluatePromptDeployment(recentOk);
    expect(checks.find((c) => c.id === 'prompt_attribution')!.level).toBe('pass');
    expect(checks.find((c) => c.id === 'prompt_attribution')!.detail).toContain('窗口内历史缺失');

    const withRecentGap = healthySnapshot();
    withRecentGap.calls = summarizePromptCalls(AGENT, [...rows, callRow({ sessionId: null, createdAt: '2026-12-20T01:00:00.000Z' })]);
    expect(levels(withRecentGap).prompt_attribution).toBe('warn');
  });

  it('feed-gate 为 stage 级：sessionId 缺失不算缺口，userId/pathId 缺失才算', () => {
    const gate = healthySnapshot();
    gate.skillId = 'emergent-kc-feed-gate';
    gate.agentId = 'skill:emergent-kc-feed-gate';
    gate.calls = summarizePromptCalls(gate.agentId, [
      callRow({ agentId: gate.agentId, sessionId: null }),
    ]);
    expect(levels(gate).prompt_attribution).toBe('pass');

    gate.calls = summarizePromptCalls(gate.agentId, [
      callRow({ agentId: gate.agentId, sessionId: null, userId: null }),
    ]);
    expect(levels(gate).prompt_attribution).toBe('warn');
  });

  it('未读取遥测（calls=null）→ runtime_calls warn', () => {
    const snapshot = healthySnapshot();
    snapshot.calls = null;
    expect(levels(snapshot).runtime_calls).toBe('warn');
    expect(levels(snapshot).prompt_attribution).toBeUndefined();
  });
});

describe('summarizePromptCalls', () => {
  it('聚合 success/duration/版本/drift/归因，recent 只看最后 10 条', () => {
    const rows: PromptCallLogRowLike[] = Array.from({ length: 12 }, (_, i) => callRow({
      success: i !== 11,
      durationMs: (i + 1) * 100,
      systemPromptVersion: i < 6 ? 2 : 3,
      promptDrift: i === 0,
      errorCode: i === 11 ? 'LLM_TIMEOUT' : null,
      userId: i === 0 ? null : 'u1',
      sessionId: i === 0 ? null : 's1',
      pathId: i === 0 ? null : 'p1',
      createdAt: '2026-12-19T' + String(i).padStart(2, '0') + ':00:00.000Z',
    }));
    const stats = summarizePromptCalls(AGENT, rows);
    expect(stats.total).toBe(12);
    expect(stats.success).toBe(11);
    expect(stats.successRate).toBeCloseTo(11 / 12);
    expect(stats.avgDurationMs).toBe(650);
    expect(stats.p50DurationMs).toBe(600);
    expect(stats.p95DurationMs).toBe(1200);
    expect(stats.driftCount).toBe(1);
    expect(stats.byVersion).toEqual({ '2': 6, '3': 6 });
    expect(stats.unattributedVersionCount).toBe(0);
    expect(stats.errorCodes).toEqual({ LLM_TIMEOUT: 1 });
    expect(stats.attribution).toEqual({ missingUserId: 1, missingSessionId: 1, missingPathId: 1 });
    // 最近 10 条是 i=2..11：归因都完整
    expect(stats.recent).toEqual({ sampled: 10, missingUserId: 0, missingSessionId: 0, missingPathId: 0 });
    expect(stats.firstAt).toBe('2026-12-19T00:00:00.000Z');
    expect(stats.lastAt).toBe('2026-12-19T11:00:00.000Z');
  });

  it('空窗口 → 比率/时长 null', () => {
    const stats = summarizePromptCalls(AGENT, []);
    expect(stats.total).toBe(0);
    expect(stats.successRate).toBeNull();
    expect(stats.avgDurationMs).toBeNull();
    expect(stats.p50DurationMs).toBeNull();
    expect(stats.recent).toEqual({ sampled: 0, missingUserId: 0, missingSessionId: 0, missingPathId: 0 });
  });
});
