import { GATE_CATALOG, getGateTelemetryOverview } from '../gate-catalog';

describe('gate-catalog & getGateTelemetryOverview', () => {
  it('decision 未配置时决策门标为 not-configured，代码硬闸仍为 active', () => {
    const overview = getGateTelemetryOverview({
      isDecisionEnabled: () => true,
      isDecisionConfigured: () => false,
      snapshotStats: () => ({}),
    });

    expect(overview.decisionEnabled).toBe(true);
    expect(overview.decisionConfigured).toBe(false);
    expect(overview.gates.length).toBe(GATE_CATALOG.length);

    const codeGate = overview.gates.find((g) => g.id === 'teaching-precheck-arbiter');
    const decisionGate = overview.gates.find((g) => g.id === 'teaching-precheck');
    expect(codeGate?.status).toBe('active');
    expect(decisionGate?.status).toBe('not-configured');
  });

  it('decision 停用时决策门标为 disabled', () => {
    const overview = getGateTelemetryOverview({
      isDecisionEnabled: () => false,
      isDecisionConfigured: () => true,
      snapshotStats: () => ({}),
    });

    const decisionGate = overview.gates.find((g) => g.id === 'goal-triage-decision');
    expect(decisionGate?.status).toBe('disabled');
  });

  it('合并运行态遥测并按阶段聚合 calls / fallbacks', () => {
    const overview = getGateTelemetryOverview({
      isDecisionEnabled: () => true,
      isDecisionConfigured: () => true,
      snapshotStats: () => ({
        'teaching-precheck': {
          calls: 12,
          pass: 12,
          drop: 0,
          cap: 0,
          mask: 0,
          ask: 0,
          escalate: 0,
          fallbacks: 2,
          totalLatencyMs: 9600,
          maxLatencyMs: 1400,
          avgLatencyMs: 800,
        },
      }),
    });

    const precheck = overview.gates.find((g) => g.id === 'teaching-precheck');
    const idleGate = overview.gates.find((g) => g.id === 'goal-triage-decision');
    expect(precheck?.status).toBe('active');
    expect(precheck?.calls).toBe(12);
    expect(precheck?.fallbacks).toBe(2);
    expect(precheck?.avgLatencyMs).toBe(800);
    expect(idleGate?.status).toBe('idle');

    expect(overview.byStage.teaching.calls).toBe(12);
    expect(overview.byStage.teaching.fallbacks).toBe(2);
    expect(overview.byStage.teaching.codeGates).toBeGreaterThanOrEqual(2);
    expect(overview.byStage.teaching.decisionGates).toBeGreaterThanOrEqual(4);
  });
});
