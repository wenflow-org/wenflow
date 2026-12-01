import { resolvePathKcStatus } from '../path-kc-status';

describe('resolvePathKcStatus', () => {
  it('生成侧显式 degraded → degraded，即使已有部分标注', () => {
    const view = resolvePathKcStatus({
      _generation: { kcMapping: 'degraded', kcMappingError: 'ATTEMPT_TIMEOUT' },
      kcAnnotation: { byStage: { 1: {} }, taskKcLinks: [] },
    }, 6);
    expect(view.status).toBe('degraded');
    expect(view.declared).toBe('degraded');
    expect(view.annotatedStages).toBe(1);
  });

  it('succeeded → complete；历史有标注但无声明也按 complete', () => {
    expect(resolvePathKcStatus({ _generation: { kcMapping: 'succeeded' } }, 3).status).toBe('complete');
    expect(resolvePathKcStatus({ kcAnnotation: { byStage: { 1: {}, 2: {} } } }, 3).status).toBe('complete');
  });

  it('skipped 但有任务 = 静默缺口 → degraded；没任务则不报故障', () => {
    expect(resolvePathKcStatus({ _generation: { kcMapping: 'skipped' } }, 4).status).toBe('degraded');
    expect(resolvePathKcStatus({ _generation: { kcMapping: 'skipped' } }, 0).status).toBe('skipped');
  });

  it('无声明无标注的历史路径返回 null，不臆造状态', () => {
    expect(resolvePathKcStatus({}, 4).status).toBeNull();
    expect(resolvePathKcStatus(null, 4).status).toBeNull();
  });
});
