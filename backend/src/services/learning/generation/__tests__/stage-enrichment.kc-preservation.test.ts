/**
 * P0-3 / P1-1 回归：渐进/追加载体的 KC 保留、stageDesigns 合并、重试预算重置、existingKcs 透传。
 * 这些纯函数是 persistStageEnrichmentTx / 渐进 KC 映射实际调用的同一实现。
 */
import { buildStageKcMappingInput } from '../stage-enrichment';
import {
  resolveKcAnnotationToPersist,
  resolveBoundKcAnnotationForPersistence,
  mergeStageDesignSnapshots,
  buildStageDesignSuccessGeneration,
} from '../stage-enrichment.persist';

const previousKcAnnotation = {
  version: 2,
  byStage: {
    '1': {
      conceptKcs: [{ conceptId: 'c1', kcs: [{ kcId: 'kc-1', name: '前序能力', taxonomy: 'conceptual' }] }],
      taskKcLinks: [{ taskKey: 'task-1-0', taskId: 'sub-1', linkedKCs: ['kc-1'] }],
      kcGraph: { nodes: [{ kcId: 'kc-1', name: '前序能力', taxonomy: 'conceptual' }], edges: [] },
    },
  },
  conceptKcs: [{ conceptId: 'c1', kcs: [{ kcId: 'kc-1', name: '前序能力', taxonomy: 'conceptual' }] }],
  taskKcLinks: [{ taskKey: 'task-1-0', taskId: 'sub-1', linkedKCs: ['kc-1'] }],
  kcGraph: { nodes: [{ kcId: 'kc-1', name: '前序能力', taxonomy: 'conceptual' }], edges: [] },
};

describe('P0-3：渐进式空 stageKc 不覆盖既有 kcAnnotation', () => {
  it('progressive 下 next=null 回退保留最新既有标注', () => {
    const result = resolveKcAnnotationToPersist({
      progressive: true,
      appendOnly: false,
      nextKcAnnotation: null,
      preservedKcAnnotation: previousKcAnnotation,
      previousKcAnnotation,
    });
    expect(result).toBe(previousKcAnnotation);
  });

  it('appendOnly 下 next=null 同样保留既有标注；preserved 缺省时用 previous 兜底', () => {
    const result = resolveKcAnnotationToPersist({
      progressive: false,
      appendOnly: true,
      nextKcAnnotation: null,
      previousKcAnnotation,
    });
    expect(result).toBe(previousKcAnnotation);
  });

  it('非渐进 eager 语义不变：next=null 写 null（由降级标记暴露失败）', () => {
    expect(resolveKcAnnotationToPersist({
      progressive: false,
      appendOnly: false,
      nextKcAnnotation: null,
      preservedKcAnnotation: previousKcAnnotation,
      previousKcAnnotation,
    })).toBeNull();
  });

  it('本轮有新的 stageKc 时使用合并后的新标注', () => {
    const merged = { version: 2, conceptKcs: [{ conceptId: 'c1', kcs: [{ kcId: 'kc-1' }] }] };
    expect(resolveKcAnnotationToPersist({
      progressive: true,
      appendOnly: false,
      nextKcAnnotation: merged,
      preservedKcAnnotation: previousKcAnnotation,
      previousKcAnnotation,
    })).toBe(merged);
  });
});

describe('P0-3：stageDesigns 渐进合并旧+新', () => {
  it('progressive/appendOnly 保留旧阶段快照并合并本阶段', () => {
    const merged = mergeStageDesignSnapshots({
      progressive: true,
      appendOnly: false,
      previousStageDesigns: { 'stage-1': { tasks: 2 } },
      incomingStageDesigns: { 'stage-2': { tasks: 3 } },
    });
    expect(merged).toEqual({ 'stage-1': { tasks: 2 }, 'stage-2': { tasks: 3 } });
    expect(mergeStageDesignSnapshots({
      progressive: false,
      appendOnly: true,
      previousStageDesigns: { 'stage-1': { tasks: 2 } },
      incomingStageDesigns: { 'stage-2': { tasks: 3 } },
    })).toEqual({ 'stage-1': { tasks: 2 }, 'stage-2': { tasks: 3 } });
  });

  it('eager replace 仍整体替换（旧阶段任务已删除）', () => {
    expect(mergeStageDesignSnapshots({
      progressive: false,
      appendOnly: false,
      previousStageDesigns: { 'stage-1': { tasks: 2 } },
      incomingStageDesigns: { 'stage-1': { tasks: 4 } },
    })).toEqual({ 'stage-1': { tasks: 4 } });
  });
});

describe('P1-3③：阶段设计成功即重置自动重试/追加预算', () => {
  it('旧的累计计数被清零，其它 _generation 字段与 patch 保留', () => {
    const next = buildStageDesignSuccessGeneration(
      { stageDesign: 'processing', stageDesignRetryCount: 3, stageDesignAppendCount: 3, progressive: true, sourceConversationId: 'gc-1' },
      { stageDesign: 'succeeded', kcMapping: 'succeeded', updatedAt: '2026-12-15T00:00:00.000Z' }
    );
    expect(next).toMatchObject({
      stageDesign: 'succeeded',
      kcMapping: 'succeeded',
      progressive: true,
      sourceConversationId: 'gc-1',
      stageDesignRetryCount: 0,
      stageDesignAppendCount: 0,
    });
  });

  it('无历史 _generation 时同样产出合法计数', () => {
    expect(buildStageDesignSuccessGeneration(undefined, { stageDesign: 'succeeded' })).toMatchObject({
      stageDesign: 'succeeded',
      stageDesignRetryCount: 0,
      stageDesignAppendCount: 0,
    });
  });
});

describe('P1-1：渐进 KC 映射入参携带 existingKcs', () => {
  it('模板含前序阶段 kcAnnotation → 入参带 existingKcs（kcId/name/taxonomy）', () => {
    const input = buildStageKcMappingInput({
      cognitiveCore: { coreConcepts: [] },
      milestones: [{ stageNumber: 2 }],
      subtasks: [{ taskKey: 'task-2-0', title: '任务' }],
      prerequisiteTree: null,
      template: { kcAnnotation: previousKcAnnotation },
    });
    expect(input.existingKcs).toEqual([
      { kcId: 'kc-1', name: '前序能力', taxonomy: 'conceptual' },
    ]);
    expect(input.milestones).toEqual([{ stageNumber: 2 }]);
  });

  it('首阶段/无既有标注时不发送空的 existingKcs 键', () => {
    const input = buildStageKcMappingInput({
      cognitiveCore: null,
      milestones: [],
      subtasks: [],
      prerequisiteTree: null,
      template: {},
    });
    expect(input).not.toHaveProperty('existingKcs');
  });
});

/**
 * P0 回归（2026-12-16）：stage-enrichment.persist 曾把 kcAnnotationToWrite 在事务前算好，
 * bindKcLinksToSubtaskIds 的结果只写回 ctxState、没进落盘值 → taskKcLinks.taskId 丢失。
 * 纯函数同源测试：必须先绑定真实 subtaskId，再按渐进/追加语义决定写回值。
 */
describe('P0 回归：KC 标注落盘前先绑定 taskKcLinks.taskId', () => {
  const unbound = {
    version: 2,
    conceptKcs: [{ conceptId: 'c1', kcs: [{ kcId: 'kc-1', name: '前序能力' }] }],
    taskKcLinks: [
      { taskKey: 'task-1-0', linkedKCs: ['kc-1'] },
      { taskKey: 'task-legacy-missing', linkedKCs: ['kc-9'] },
    ],
    kcGraph: { nodes: [{ kcId: 'kc-1', name: '前序能力' }], edges: [] },
  };

  it('绑定后再 resolve：写入值的 taskKcLinks 保留真实 taskId（旧实现只写 taskKey）', () => {
    const { boundKcAnnotation, kcAnnotationToWrite } = resolveBoundKcAnnotationForPersistence({
      progressive: false,
      appendOnly: false,
      nextKcAnnotation: unbound,
      subtaskIdByTaskKey: new Map([['task-1-0', 'st_real_1']]),
    });
    expect(kcAnnotationToWrite?.taskKcLinks?.[0]).toMatchObject({ taskKey: 'task-1-0', taskId: 'st_real_1' });
    expect(boundKcAnnotation?.taskKcLinks?.[0]).toEqual(kcAnnotationToWrite?.taskKcLinks?.[0]);
    // 查不到 taskKey 的链接原样保留（读侧仍走标题兜底）；输入快照不被原地改写
    expect(kcAnnotationToWrite?.taskKcLinks?.[1]).toEqual({ taskKey: 'task-legacy-missing', linkedKCs: ['kc-9'] });
    expect(unbound.taskKcLinks[0]).not.toHaveProperty('taskId');
  });

  it('事务重试换了新 subtaskId：再次绑定以最新一批 id 为准，不残留上一次尝试的 taskId', () => {
    const first = resolveBoundKcAnnotationForPersistence({
      progressive: false, appendOnly: false, nextKcAnnotation: unbound,
      subtaskIdByTaskKey: new Map([['task-1-0', 'st_attempt_1']]),
    });
    const retried = resolveBoundKcAnnotationForPersistence({
      progressive: false, appendOnly: false, nextKcAnnotation: first.boundKcAnnotation,
      subtaskIdByTaskKey: new Map([['task-1-0', 'st_attempt_2']]),
    });
    expect(first.kcAnnotationToWrite?.taskKcLinks?.[0]?.taskId).toBe('st_attempt_1');
    expect(retried.kcAnnotationToWrite?.taskKcLinks?.[0]?.taskId).toBe('st_attempt_2');
  });

  it('本轮无新标注时保持原兜底：progressive 保留既有标注，纯 eager 仍写 null', () => {
    const progressive = resolveBoundKcAnnotationForPersistence({
      progressive: true, appendOnly: false, nextKcAnnotation: null,
      preservedKcAnnotation: previousKcAnnotation as never,
      previousKcAnnotation: previousKcAnnotation as never,
      subtaskIdByTaskKey: new Map([['task-1-0', 'st_real_1']]),
    });
    expect(progressive.boundKcAnnotation).toBeNull();
    expect(progressive.kcAnnotationToWrite).toBe(previousKcAnnotation);
    expect(resolveBoundKcAnnotationForPersistence({
      progressive: false, appendOnly: false, nextKcAnnotation: null,
      preservedKcAnnotation: previousKcAnnotation as never,
      previousKcAnnotation: previousKcAnnotation as never,
      subtaskIdByTaskKey: new Map(),
    }).kcAnnotationToWrite).toBeNull();
  });
});
