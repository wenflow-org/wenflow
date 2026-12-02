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

  it('succeeded + 可用标注 → complete；历史有标注但无声明也按 complete', () => {
    const usableAnnotation = {
      kcGraph: { nodes: [{ kcId: 'kc-1' }] },
      taskKcLinks: [{ taskId: 't1', kcId: 'kc-1' }],
      byStage: { 1: {}, 2: {} },
    };
    expect(resolvePathKcStatus({
      _generation: { kcMapping: 'succeeded' },
      kcAnnotation: usableAnnotation,
    }, 3).status).toBe('complete');
    expect(resolvePathKcStatus({ kcAnnotation: usableAnnotation }, 3).status).toBe('complete');
    const view = resolvePathKcStatus({ kcAnnotation: usableAnnotation }, 3);
    expect(view.kcNodeCount).toBe(1);
    expect(view.boundLinkCount).toBe(1);
  });

  it('标注非空但未绑定（悬空链接/无节点）→ degraded，不再冒充完整', () => {
    // 只有声明、没有标注
    expect(resolvePathKcStatus({ _generation: { kcMapping: 'succeeded' } }, 3).status).toBe('degraded');
    // 有节点，但链接没有 taskId（写侧 taskKey 未匹配，原样保留）
    expect(resolvePathKcStatus({
      _generation: { kcMapping: 'succeeded' },
      kcAnnotation: { kcGraph: { nodes: [{ kcId: 'kc-1' }] }, taskKcLinks: [{ kcId: 'kc-1' }] },
    }, 3).status).toBe('degraded');
    // 有绑定链接，但没有 KC 节点
    expect(resolvePathKcStatus({
      kcAnnotation: { taskKcLinks: [{ taskId: 't1', kcId: 'kc-1' }], byStage: { 1: {} } },
    }, 3).status).toBe('degraded');
    // 旧标注：conceptKcs 内嵌 kcs + 已绑定链接 → 仍按 complete（不误伤 v1）
    expect(resolvePathKcStatus({
      kcAnnotation: { conceptKcs: [{ kcs: [{ kcId: 'kc-1' }] }], taskKcLinks: [{ taskId: 't1', kcId: 'kc-1' }] },
    }, 3).status).toBe('complete');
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
