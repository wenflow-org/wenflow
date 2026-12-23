/**
 * R14：可用时间/时间预算必须保留频次限定词（「每天 20 分钟」「每周三晚 1 小时」「工作日 30 分钟」），
 * 不能被归一化成裸「20分钟」；频次也要能驱动 timeBudgetCadence 供 path-planning 判定紧预算。
 */
import { buildGoalPathVisibleSummary, inferTimeBudgetCadence } from '../goal-path-visible-summary';
import { resolveCapacity } from '../capacity-authority';

describe('R14 时间预算频次限定词', () => {
  it.each([
    ['每天 20 分钟', 'per_day'],
    ['工作日 30 分钟', 'per_day'],
    ['每周三晚 1 小时', 'per_week'],
    ['每次 45 分钟', 'per_session'],
  ] as const)('「%s」→ %s，且 visibleSummary 原样保留文案', (text, cadence) => {
    expect(inferTimeBudgetCadence(text)).toBe(cadence);
    const summary = buildGoalPathVisibleSummary({
      understanding: {
        available_resources: { time_budget: text, time_per_session: text },
        time_dimensions: { sessionsLengthMin: 20, sessionsLengthSource: 'explicit' },
      },
    });
    expect(summary.resources?.timeBudget).toBe(text);
    expect(summary.resources?.timeBudgetCadence).toBe(cadence);
    expect(summary.resources?.timePerSession).toBe(text);
  });

  it('capacity 权威显示文案保留「每天 20 分钟」并解析为 20 分钟单次', () => {
    const capacity = resolveCapacity({
      understanding: { available_resources: { time_budget: '每天 20 分钟', time_per_session: '每天 20 分钟' } },
    });
    expect(capacity.display).toBe('每天 20 分钟');
    expect(capacity.sessionMinutes).toBe(20);
  });
});
