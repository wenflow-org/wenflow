// @vitest-environment node
/**
 * 长期状态分档：绝对疲劳安全阀优先于「疲劳÷负荷」比值。
 *
 * 2026-12-10 C 端走查：学习负荷/疲劳都是 100 时，学习状态页图表按纯比值给出
 * 「最优训练区」，与同屏「疲劳过高、今天优先休息」矛盾。本文件锁定共享判据：
 * lf>85 先判疲劳过高、lf>60 先判疲劳累积，再退回 acwr 分档。
 */
import { describe, expect, it } from 'vitest';
import { longTermStateBandOf } from '../learnerMetrics';

describe('longTermStateBandOf', () => {
  it('负荷与疲劳都拉满时判「疲劳过高」，不能被 1.0 比值洗成最优训练区', () => {
    expect(longTermStateBandOf(100, 100, true)).toMatchObject({
      key: 'overloaded',
      level: '疲劳过高',
      tone: 'warn',
    });
  });

  it('疲劳 >60 但未到 85 时先判「疲劳累积」，即使比值仍偏低', () => {
    expect(longTermStateBandOf(100, 70, true)).toMatchObject({
      key: 'draining',
      level: '疲劳累积',
    });
  });

  it('没有绝对疲劳时仍按 acwr 比值分档', () => {
    expect(longTermStateBandOf(45, 30, true)).toMatchObject({ key: 'fresh', level: '精力充沛' });
    expect(longTermStateBandOf(50, 50, true)).toMatchObject({ key: 'optimal', level: '最优训练区' });
  });

  it('基座未成熟时保持「积累中」，不拿冷启动比值定档', () => {
    expect(longTermStateBandOf(0, 0, false)).toMatchObject({ key: 'pending', level: '积累中' });
  });
});
