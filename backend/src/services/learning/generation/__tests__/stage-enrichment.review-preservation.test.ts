import { buildStageDesignSuccessGeneration, mergeLatestReviewGeneration } from '../stage-enrichment.persist';

describe('stageDesign 不覆盖并发的 pathReview 结果', () => {
  it('写前重读的最新 pathReview 会覆盖 parsedTemplate 里的旧 pending 版本', () => {
    const parsed = { pathVersion: 'run-1', pathReview: { status: 'pending' }, stageDesign: 'running', kcMapping: 'succeeded' };
    const latest = { pathVersion: 'run-1', pathReview: { status: 'passed', score: 0.97 }, pathReviewHistory: [{ status: 'passed' }], pathReviewExperiment: { replanned: false }, stageDesign: 'running' };
    const merged = mergeLatestReviewGeneration(parsed, latest);
    expect(merged.pathReview).toEqual({ status: 'passed', score: 0.97 });
    expect(merged.pathReviewHistory).toEqual([{ status: 'passed' }]);
    expect(merged.pathReviewExperiment).toEqual({ replanned: false });
    expect(merged.kcMapping).toBe('succeeded');
  });

  it('最新模板没有评审字段时，保留 parsedTemplate 原值；不拷贝无关新字段', () => {
    const parsed = { pathReview: { status: 'pending' }, stageDesign: 'running' };
    const merged = mergeLatestReviewGeneration(parsed, { unrelated: true });
    expect(merged.pathReview).toEqual({ status: 'pending' });
    expect((merged as Record<string, unknown>).unrelated).toBeUndefined();
  });

  it('合并后的 generation 经 buildStageDesignSuccessGeneration 仍保留 passed review', () => {
    const merged = mergeLatestReviewGeneration({ pathReview: { status: 'pending' } }, { pathReview: { status: 'passed', score: 0.97 } });
    const next = buildStageDesignSuccessGeneration(merged, { stageDesign: 'succeeded' });
    expect((next.pathReview as { status: string }).status).toBe('passed');
    expect(next.stageDesign).toBe('succeeded');
  });
});
