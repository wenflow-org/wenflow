import {
  buildRetentionCurve,
  buildRetentionCurvesBySource,
  isRetrievalSuccess,
  isRetrievalSuccessLenient,
  retentionBucketOf,
} from '../retention-curve';

describe('保持率 × 间隔：分桶与曲线（P0-3）', () => {
  it('retentionBucketOf：按调度量级切桶，负值/缺失归 unknown', () => {
    expect(retentionBucketOf(0.3)).toBe('0-0.5d');
    expect(retentionBucketOf(0.5)).toBe('0-0.5d');
    expect(retentionBucketOf(0.51)).toBe('0.5-1d');
    expect(retentionBucketOf(1)).toBe('0.5-1d');
    expect(retentionBucketOf(2.9)).toBe('1-3d');
    expect(retentionBucketOf(7)).toBe('3-7d');
    expect(retentionBucketOf(14)).toBe('7-14d');
    expect(retentionBucketOf(30)).toBe('14-30d');
    expect(retentionBucketOf(31)).toBe('>30d');
    expect(retentionBucketOf(null)).toBe('unknown');
    expect(retentionBucketOf(undefined)).toBe('unknown');
    expect(retentionBucketOf(-1)).toBe('unknown');
    expect(retentionBucketOf(Number.NaN)).toBe('unknown');
  });

  it('检索成功口径与动态预算一致（good/easy 成功，hard/again 失败）', () => {
    expect(isRetrievalSuccess('good')).toBe(true);
    expect(isRetrievalSuccess('easy')).toBe(true);
    expect(isRetrievalSuccess('hard')).toBe(false);
    expect(isRetrievalSuccess('again')).toBe(false);
  });

  it('buildRetentionCurve：分桶统计成功率与平均掌握度，空桶给 null', () => {
    const curve = buildRetentionCurve([
      { elapsedDays: 0.2, rating: 'good', masteryScore: 0.85 },
      { elapsedDays: 0.3, rating: 'again', masteryScore: 0.5 },
      { elapsedDays: 2, rating: 'easy', masteryScore: 0.9 },
      { elapsedDays: 5, rating: 'hard', masteryScore: 0.5 },
      { elapsedDays: 40, rating: 'good', masteryScore: 0.8 },
      { elapsedDays: null, rating: 'good', masteryScore: 0.85 },
    ]);

    const byBucket = Object.fromEntries(curve.map((stat) => [stat.bucket, stat]));
    expect(byBucket['0-0.5d']).toMatchObject({ total: 2, success: 1, successRate: 0.5 });
    expect(byBucket['0-0.5d'].avgMastery).toBe(0.675);
    expect(byBucket['1-3d']).toMatchObject({ total: 1, success: 1, successRate: 1 });
    expect(byBucket['3-7d']).toMatchObject({ total: 1, success: 0, successRate: 0 });
    expect(byBucket['>30d']).toMatchObject({ total: 1, success: 1, successRate: 1 });
    expect(byBucket['unknown']).toMatchObject({ total: 1, success: 1 });
    // 空桶不给假数据
    expect(byBucket['7-14d']).toMatchObject({ total: 0, success: 0, successRate: null, avgMastery: null });
  });

  it('两个口径同时给：strict（仅 good/easy）与 lenient（仅 again 是失败）', () => {
    const curve = buildRetentionCurve([
      { elapsedDays: 5, rating: 'hard', masteryScore: 0.5 },   // 有进展的复习
      { elapsedDays: 5, rating: 'again', masteryScore: 0.5 },  // 真没答出
    ]);
    const stat = curve.find((entry) => entry.bucket === '3-7d')!;
    expect(stat).toMatchObject({
      total: 2,
      success: 0,
      successRate: 0,            // 严口径：hard 不算"干净答出"（动态预算用的就是这个）
      successLenient: 1,
      successRateLenient: 0.5,   // 宽口径：hard 也是回忆出来了
    });
    expect(isRetrievalSuccess('hard')).toBe(false);
    expect(isRetrievalSuccessLenient('hard')).toBe(true);
    expect(isRetrievalSuccessLenient('again')).toBe(false);
  });

  it('buildRetentionCurve：无样本时全为 0，不抛错', () => {
    for (const stat of buildRetentionCurve([])) {
      expect(stat.total).toBe(0);
      expect(stat.successRate).toBeNull();
    }
  });

  it('buildRetentionCurvesBySource：按 sourceType 硬分源统计，不混算', () => {
    const grouped = buildRetentionCurvesBySource([
      { elapsedDays: 2, rating: 'good', masteryScore: 0.85, sourceType: 'review' },
      { elapsedDays: 2, rating: 'again', masteryScore: 0.35, sourceType: 'retention-probe' },
      { elapsedDays: 5, rating: 'good', masteryScore: 0.8, sourceType: 'warmup' },
    ]);
    expect(Object.keys(grouped).sort()).toEqual(['retention-probe', 'review', 'warmup']);
    expect(grouped.review.count).toBe(1);
    expect(grouped.review.curve.find((b) => b.bucket === '1-3d')?.successRate).toBe(1);
    expect(grouped['retention-probe'].count).toBe(1);
    expect(grouped['retention-probe'].curve.find((b) => b.bucket === '1-3d')?.successRate).toBe(0);
  });
});
