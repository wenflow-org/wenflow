/**
 * 渐进式 stage 设计单测（活的 path 批次 D）：
 * mergeKcStageAnnotation（v1→v2 升级 / 追加幂等 / 不丢他阶段 / 读侧并集兼容）。
 */
import { mergeKcStageAnnotation, type KcAnnotation } from '../kc-annotation';

const stage1Output: KcAnnotation = {
  conceptKcs: [{ conceptId: 'c-1', name: '领域框架' }],
  taskKcLinks: [{ taskTitle: '从目录重建骨架', linkedKCs: ['kc-1a'] }],
  kcGraph: {
    nodes: [{ kcId: 'kc-1a', name: '五领域边界', taxonomy: 'concept' }],
    edges: [{ from: 'kc-1a', to: 'kc-1b', type: 'prerequisite' }],
  },
};

const stage2Output: KcAnnotation = {
  conceptKcs: [{ conceptId: 'c-2', name: '可观察表现' }],
  taskKcLinks: [{ taskTitle: '把目标读成行为', linkedKCs: ['kc-2a'] }],
  kcGraph: {
    nodes: [{ kcId: 'kc-2a', name: '行为转写', taxonomy: 'procedure' }],
    edges: [{ from: 'kc-1a', to: 'kc-2a', type: 'prerequisite' }],
  },
};

describe('mergeKcStageAnnotation 增量合并契约（批次 D3）', () => {
  const nodesOf = (annotation: KcAnnotation) =>
    (((annotation.kcGraph as Record<string, unknown>)?.nodes) as unknown[] | undefined) ?? [];
  const edgesOf = (annotation: KcAnnotation) =>
    (((annotation.kcGraph as Record<string, unknown>)?.edges) as unknown[] | undefined) ?? [];

  it('首合并：v2 结构 + byStage 快照', () => {
    const merged = mergeKcStageAnnotation(null, 1, stage1Output);
    expect(merged.version).toBe(2);
    expect(merged.byStage?.['1']).toEqual(stage1Output);
    expect(merged.conceptKcs).toHaveLength(1);
    expect(merged.taskKcLinks).toHaveLength(1);
  });

  it('追加 stage 2：不丢 stage 1 条目，并集含两段', () => {
    const stage1 = mergeKcStageAnnotation(null, 1, stage1Output);
    const merged = mergeKcStageAnnotation(stage1, 2, stage2Output);
    expect(Object.keys(merged.byStage || {}).sort()).toEqual(['1', '2']);
    expect(merged.conceptKcs).toHaveLength(2);
    expect(merged.taskKcLinks).toHaveLength(2);
    expect(nodesOf(merged)).toHaveLength(2);
    expect(edgesOf(merged)).toHaveLength(2);
  });

  it('幂等：同阶段同输出重复合并，结果不变', () => {
    const once = mergeKcStageAnnotation(null, 1, stage1Output);
    const twice = mergeKcStageAnnotation(once, 1, stage1Output);
    expect(twice.conceptKcs).toHaveLength(1);
    expect(twice.taskKcLinks).toHaveLength(1);
    expect(nodesOf(twice)).toHaveLength(1);
    expect(edgesOf(twice)).toHaveLength(1);
  });

  it('v1 旧标注升级：旧条目进并集 + 整包快照为 legacy（读侧不丢）', () => {
    const legacy: KcAnnotation = {
      conceptKcs: [{ conceptId: 'c-old', name: '旧概念' }],
      taskKcLinks: [{ taskTitle: '旧任务', linkedKCs: ['kc-old'] }],
      kcGraph: { nodes: [{ kcId: 'kc-old', name: '旧KC', taxonomy: 'fact' }], edges: [] },
    };
    const merged = mergeKcStageAnnotation(legacy, 1, stage1Output);
    expect(merged.version).toBe(2);
    expect((merged.byStage as Record<string, unknown>)?.legacy).toEqual(legacy);
    // 读侧（并集匹配 taskTitle）仍能读到旧任务与旧 KC
    const titles = (merged.taskKcLinks || []).map((link) => link.taskTitle);
    expect(titles).toContain('旧任务');
    const nodeIds = nodesOf(merged).map((node) => String((node as Record<string, unknown>).kcId ?? ''));
    expect(nodeIds).toContain('kc-old');
  });

  it('taskKcLinks 同名任务不同 KC：两条都保留（跨阶段同名任务的既有语义）', () => {
    const a = mergeKcStageAnnotation(null, 1, {
      taskKcLinks: [{ taskTitle: '复述清单', linkedKCs: ['kc-a'] }],
    });
    const b = mergeKcStageAnnotation(a, 2, {
      taskKcLinks: [{ taskTitle: '复述清单', linkedKCs: ['kc-b'] }],
    });
    expect(b.taskKcLinks).toHaveLength(2);
  });

  it('同一 conceptId 跨阶段再次映射：KC 按 kcId 并集，不整条覆盖', () => {
    // 2026-11-19 审计：渐进式每阶段都会重新输出同一 coreConcept 的 KC 列表，
    // 旧实现按 conceptId 覆盖 ⇒ 前面阶段的 KC 定义在顶层消失。
    const a = mergeKcStageAnnotation(null, 1, {
      conceptKcs: [{
        conceptId: 'concept-1',
        kcs: [{ kcId: 'kc-1a', name: '识别信息源', taxonomy: 'conceptual' }],
      }],
    });
    const b = mergeKcStageAnnotation(a, 2, {
      conceptKcs: [{
        conceptId: 'concept-1',
        kcs: [
          { kcId: 'kc-1a', name: '识别信息源（阶段 2 修订）', taxonomy: 'conceptual' },
          { kcId: 'kc-1b', name: '区分工具返回', taxonomy: 'procedural' },
        ],
      }],
    });
    expect(b.conceptKcs).toHaveLength(1);
    const kcs = (b.conceptKcs as any[])[0].kcs as Array<{ kcId: string; name: string }>;
    expect(kcs.map((kc) => kc.kcId)).toEqual(['kc-1a', 'kc-1b']);
    expect(kcs.find((kc) => kc.kcId === 'kc-1a')?.name).toContain('阶段 2');
  });

  it('跨阶段 kcId 碰撞但名字完全不同：自动重命名为 sN-kcId，互不覆盖', () => {
    const a = mergeKcStageAnnotation(null, 1, {
      conceptKcs: [{
        conceptId: 'c-1',
        kcs: [{ kcId: 'kc-1a', name: '经典条件化（巴甫洛夫）反驳本能假设', taxonomy: 'conceptual' }],
      }],
      taskKcLinks: [{ taskKey: 'task-1-0', taskTitle: '读巴甫洛夫的狗', linkedKCs: ['kc-1a'] }],
      kcGraph: {
        nodes: [{ kcId: 'kc-1a', name: '经典条件化（巴甫洛夫）反驳本能假设', taxonomy: 'conceptual' }],
        edges: [],
      },
    });
    const b = mergeKcStageAnnotation(a, 2, {
      conceptKcs: [{
        conceptId: 'c-2',
        kcs: [{ kcId: 'kc-1a', name: '行为主义将内省逐出实验边界', taxonomy: 'conceptual' }],
      }],
      taskKcLinks: [{ taskKey: 'task-2-0', taskTitle: '站在行为主义门口', linkedKCs: ['kc-1a'] }],
      kcGraph: {
        nodes: [{ kcId: 'kc-1a', name: '行为主义将内省逐出实验边界', taxonomy: 'conceptual' }],
        edges: [],
      },
    });
    const nodeIds = nodesOf(b).map((n) => String((n as Record<string, unknown>).kcId ?? ''));
    expect(nodeIds).toEqual(['kc-1a', 's2-kc-1a']);
    const stage2Link = (b.taskKcLinks || []).find((l) => l.taskKey === 'task-2-0');
    expect(stage2Link?.linkedKCs).toEqual(['s2-kc-1a']);
  });

  it('跨阶段不同 kcId 但语义高度同义：自动复用既有 kcId 并去重/去自环', () => {
    const a = mergeKcStageAnnotation(null, 1, {
      conceptKcs: [{
        conceptId: 'c-1',
        kcs: [{ kcId: 'kc-1a', name: '行变换保持列向量线性关系', taxonomy: 'conceptual', prerequisiteKCs: [] }],
      }],
      taskKcLinks: [{ taskKey: 'task-1-0', taskTitle: '对照行最简形', linkedKCs: ['kc-1a'] }],
      kcGraph: {
        nodes: [{ kcId: 'kc-1a', name: '行变换保持列向量线性关系', taxonomy: 'conceptual' }],
        edges: [],
      },
    });
    const b = mergeKcStageAnnotation(a, 2, {
      conceptKcs: [{
        conceptId: 'c-2',
        kcs: [
          { kcId: 'kc-2a', name: '行变换保持列间线性关系', taxonomy: 'conceptual', prerequisiteKCs: [] },
          { kcId: 'kc-2b', name: '由自由变量回代构造基础解系', taxonomy: 'procedural', prerequisiteKCs: ['kc-2a'] },
        ],
      }],
      taskKcLinks: [{ taskKey: 'task-2-0', taskTitle: '核对剩余列可表出', linkedKCs: ['kc-2a', 'kc-2b'] }],
      kcGraph: {
        nodes: [
          { kcId: 'kc-2a', name: '行变换保持列间线性关系', taxonomy: 'conceptual' },
          { kcId: 'kc-2b', name: '由自由变量回代构造基础解系', taxonomy: 'procedural' },
        ],
        edges: [{ from: 'kc-2a', to: 'kc-2b', type: 'prerequisite' }],
      },
    });
    const nodeIds = nodesOf(b).map((n) => String((n as Record<string, unknown>).kcId ?? ''));
    expect(nodeIds).toEqual(['kc-1a', 'kc-2b']);
    const stage2Link = (b.taskKcLinks || []).find((l) => l.taskKey === 'task-2-0');
    expect(stage2Link?.linkedKCs).toEqual(['kc-1a', 'kc-2b']);
    expect(edgesOf(b)).toEqual([{ from: 'kc-1a', to: 'kc-2b', type: 'prerequisite' }]);
  });
});
