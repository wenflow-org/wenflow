/**
 * Gate 契约/遥测单测：三段式阈值与计数快照。
 */
import { fallbackOf, gateBand, gateVerdict, recordGateTelemetry, resetGateStatsForTests, snapshotGateStats } from '..';

describe('fallbackOf', () => {
  it('从 DecisionError.cause 里识别 provider 超时（顶层 message 只有「全部失败」）', () => {
    const error = Object.assign(new Error('所有决策 provider 均调用失败（尝试：startlux）'), {
      code: 'DECISION_ALL_PROVIDERS_FAILED',
      cause: new Error('HTTP 请求超时'),
    });
    expect(fallbackOf(error)).toBe('timeout');
  });

  it('未配置 / 停用 / 普通错误按 message 分类', () => {
    expect(fallbackOf(new Error('没有可用的决策 provider'))).toBe('not-configured');
    expect(fallbackOf(new Error('决策能力已停用'))).toBe('disabled');
    expect(fallbackOf(new Error('boom'))).toBe('error');
  });
});

describe('gateBand', () => {
  it('按 0.85 / 0.45 分三段', () => {
    expect(gateBand(0.85)).toBe('high');
    expect(gateBand(0.84)).toBe('mid');
    expect(gateBand(0.45)).toBe('mid');
    expect(gateBand(0.44)).toBe('low');
    expect(gateBand(Number.NaN)).toBe('low');
  });

  it('gateVerdict 自动填 band，允许自定义阈值', () => {
    expect(gateVerdict({ gate: 'g', action: 'pass', confidence: 0.7, reason: 'ok' }).band).toBe('mid');
    expect(gateVerdict({
      gate: 'g', action: 'pass', confidence: 0.7, reason: 'ok',
      thresholds: { high: 0.6, low: 0.3 },
    }).band).toBe('high');
  });
});

describe('recordGateTelemetry', () => {
  beforeEach(() => resetGateStatsForTests());

  it('累计动作、fallback 与耗时', () => {
    recordGateTelemetry(gateVerdict({
      gate: 'board-spoiler', action: 'mask', confidence: 1,
      reason: 'masked', latencyMs: 2,
    }), { log: 'never' });
    recordGateTelemetry(gateVerdict({
      gate: 'board-spoiler', action: 'pass', confidence: 1,
      reason: 'clean', latencyMs: 4,
    }), { log: 'never' });

    expect(snapshotGateStats()['board-spoiler']).toMatchObject({
      calls: 2,
      mask: 1,
      pass: 1,
      avgLatencyMs: 3,
      maxLatencyMs: 4,
    });
  });
});
