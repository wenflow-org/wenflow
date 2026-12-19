/**
 * 2026-12-19 真实数据：页面 /state/current 已判「疲劳过高 / 今天先休息」时，/state/warnings 不能是空的。
 * 绝对安全阀在展示刻度上对应 LF>85（内部 lf>8.5）；当前真实账号展示 LF=100（原始 28.74）。
 */
jest.mock('../../../utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { LearningStateService } from '../learning-state.service';

function trend(day: number, ktl: number, lf: number, lss: number = 25) {
  return { date: new Date(2026, 11, day), lss, ktl, lf, lsb: ktl - lf };
}

function overrideTrends(service: LearningStateService, trends: ReturnType<typeof trend>[]) {
  (service as unknown as { getStateTrends: () => Promise<ReturnType<typeof trend>[]> }).getStateTrends =
    jest.fn().mockResolvedValue(trends);
}

describe('checkWarnings：绝对疲劳安全阀', () => {
  it('展示 LF=100（真实内部 28.74）即使只有 2 天有效趋势，也报 critical 疲劳预警', async () => {
    const service = new LearningStateService();
    overrideTrends(service, [trend(18, 100, 100), trend(19, 100, 100)]);
    const warnings = await service.checkWarnings('u1');
    expect(warnings.some((w) => w.type === 'fatigue')).toBe(true);
    expect(warnings.find((w) => w.type === 'fatigue')?.level).toBe('critical');
  });

  it('只有 1 天有效趋势但当前绝对过高，也报疲劳预警', async () => {
    const service = new LearningStateService();
    overrideTrends(service, [trend(19, 100, 100)]);
    const warnings = await service.checkWarnings('u1');
    expect(warnings.some((w) => w.type === 'fatigue')).toBe(true);
  });

  it('绝对阀未触发时不误报（20/20 展示刻度，对应内部 2/2）', async () => {
    const service = new LearningStateService();
    overrideTrends(service, [trend(1, 20, 20, 5), trend(2, 20, 20, 5), trend(3, 20, 20, 5)]);
    const warnings = await service.checkWarnings('u1');
    expect(warnings.some((w) => w.type === 'fatigue')).toBe(false);
  });

  it('跨日恢复尾 LF=69（raw 6.9，ACWR 已低）→ warning 疲劳提醒，非 critical', async () => {
    const service = new LearningStateService();
    overrideTrends(service, [trend(22, 100, 100), trend(23, 100, 69)]);
    const warnings = await service.checkWarnings('u1');
    const fatigue = warnings.find((w) => w.type === 'fatigue');
    expect(fatigue).toBeDefined();
    expect(fatigue?.level).toBe('warning');
    expect(fatigue?.title).toBe('学习疲劳提醒');
  });

  it('LF=60（刚好出预警带）不报疲劳预警，避免继续误报', async () => {
    const service = new LearningStateService();
    overrideTrends(service, [trend(22, 100, 60), trend(23, 100, 60)]);
    const warnings = await service.checkWarnings('u1');
    expect(warnings.some((w) => w.type === 'fatigue')).toBe(false);
  });
});
