/**
 * KC 映射持久化契约回归（2026-09-22 事故修复）：
 *
 * 事故：stage-enrichment 曾用 `executeSkill`（返回 output 本体）却按
 * `executeSkillWithResult` 的 `{ success, output }` 判空，条件恒 false——
 * KC 图每次路径生成都算完即弃，全库 252 条路径 kcAnnotation 实测全为 null。
 *
 * 本测试锁死三件事：
 * 1. 走 executeSkillWithResult 契约（不是 executeSkill）；
 * 2. 有 success+output 才落库，success:false / 抛错 / 空 output 都不落库且不抛；
 * 3. skill 输入带 cognitiveCore 与 prerequisiteTree（path-kc-mapping 的缺口覆盖校验输入）。
 */
import { mapAndPersistKcAnnotation, bindKcLinksToSubtaskIds } from '../generation/kc-annotation';
import * as skills from '../../../skills';

jest.mock('../../../skills', () => ({
  executeSkillWithResult: jest.fn(),
  executeSkill: jest.fn(),
}));

const template = {
  cognitiveCore: {
    cognitiveDomain: '测试域',
    coreConcepts: [{ id: 'concept-1', name: '识别半联动点', role: 'hub' }],
    prerequisiteTree: {
      rootConcept: '半联动',
      knownConcepts: [],
      unknownConcepts: [{ concept: '半联动', depth: 1 }],
    },
  },
};
const milestones = [
  { stageNumber: 1, title: '阶段一', coreConcept: 'concept-1', description: 'desc', goal: 'goal' },
];
const subtasks = [
  { title: '识别半联动点', type: 'diagnose', linkedConcept: 'concept-1', knowledgeType: 'procedural', cognitiveLevel: 'apply' },
];
const goodOutput = {
  conceptKcs: [{
    conceptId: 'concept-1',
    kcs: [{ kcId: 'kc-1a', name: '识别半联动点', taxonomy: 'procedural', prerequisiteKCs: ['kc-0'] }],
  }],
  taskKcLinks: [{ taskTitle: '识别半联动点', linkedKCs: ['kc-1a'] }],
  kcGraph: {
    nodes: [{ kcId: 'kc-1a', name: '识别半联动点', taxonomy: 'procedural' }],
    edges: [{ from: 'kc-0', to: 'kc-1a', relation: 'prerequisite' }],
  },
};

const withResultMock = () => skills.executeSkillWithResult as jest.Mock;

describe('mapAndPersistKcAnnotation（契约事故回归）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('success+output 时走 WithResult 契约、落库并返回标注', async () => {
    withResultMock().mockResolvedValue({ success: true, output: goodOutput, quality: 'model' });
    const persist = jest.fn();

    const ann = await mapAndPersistKcAnnotation({ pathId: 'lp_1', userId: 'u_1', template, milestones, subtasks, persist });

    expect(withResultMock()).toHaveBeenCalledTimes(1);
    expect(skills.executeSkill).not.toHaveBeenCalled();
    expect(persist).toHaveBeenCalledWith('lp_1', goodOutput);
    expect(ann).toBe(goodOutput);
  });

  it('有 userId 时落库后调用概念图物化（L2 接线），并把标注与 cognitiveCore 透传', async () => {
    withResultMock().mockResolvedValue({ success: true, output: goodOutput, quality: 'model' });
    const persist = jest.fn();
    const materialize = jest.fn().mockResolvedValue({ prerequisite: 1, partOf: 1, skipped: 0 });

    await mapAndPersistKcAnnotation({ pathId: 'lp_1', userId: 'u_1', template, milestones, subtasks, persist, materialize });

    expect(materialize).toHaveBeenCalledTimes(1);
    expect(materialize.mock.calls[0][0]).toMatchObject({ userId: 'u_1', pathId: 'lp_1', kcAnnotation: goodOutput });
    expect(materialize.mock.calls[0][0].cognitiveCore).toBe(template.cognitiveCore);
  });

  it('物化抛错不影响已成功的 JSON 落库（best-effort）', async () => {
    withResultMock().mockResolvedValue({ success: true, output: goodOutput, quality: 'model' });
    const persist = jest.fn();
    const materialize = jest.fn().mockRejectedValue(new Error('edge upsert failed'));

    const ann = await mapAndPersistKcAnnotation({ pathId: 'lp_1', userId: 'u_1', template, milestones, subtasks, persist, materialize });

    expect(persist).toHaveBeenCalledWith('lp_1', goodOutput);
    expect(ann).toBe(goodOutput);
  });

  it('success:false 不落库、返回 null、不抛错', async () => {
    withResultMock().mockResolvedValue({ success: false, quality: 'failed' });
    const persist = jest.fn();

    const ann = await mapAndPersistKcAnnotation({ pathId: 'lp_1', template, milestones, subtasks, persist });

    expect(persist).not.toHaveBeenCalled();
    expect(ann).toBeNull();
  });

  it('skill 抛错只吞不抛（best-effort 不阻断路径生成）', async () => {
    withResultMock().mockRejectedValue(new Error('response does not contain valid JSON object'));
    const persist = jest.fn();

    const ann = await mapAndPersistKcAnnotation({ pathId: 'lp_1', template, milestones, subtasks, persist });

    expect(persist).not.toHaveBeenCalled();
    expect(ann).toBeNull();
  });

  it('成功但 output 为空不落库', async () => {
    withResultMock().mockResolvedValue({ success: true, output: undefined });
    const persist = jest.fn();

    const ann = await mapAndPersistKcAnnotation({ pathId: 'lp_1', template, milestones, subtasks, persist });

    expect(persist).not.toHaveBeenCalled();
    expect(ann).toBeNull();
  });

  it('skill 输入透传 cognitiveCore / prerequisiteTree / milestones / subtasks', async () => {
    withResultMock().mockResolvedValue({ success: true, output: goodOutput });

    await mapAndPersistKcAnnotation({ pathId: 'lp_1', template, milestones, subtasks, persist: jest.fn() });

    const [definition, input] = withResultMock().mock.calls[0];
    expect(definition.name).toBe('path-kc-mapping');
    expect(input.cognitiveCore).toBe(template.cognitiveCore);
    expect(input.prerequisiteTree).toBe(template.cognitiveCore.prerequisiteTree);
    expect(input.milestones).toEqual([
      { stageNumber: 1, title: '阶段一', coreConcept: 'concept-1', description: 'desc', goal: 'goal' },
    ]);
    expect(input.subtasks).toEqual([{
      title: '识别半联动点', type: 'diagnose', linkedConcept: 'concept-1', knowledgeType: 'procedural', cognitiveLevel: 'apply',
    }]);
  });

  it('默认（非渐进）配置也把 taskKey 下发到模型（issue #179 断点①）', async () => {
    // 断点①：mapAndPersistKcAnnotation 重建 subtasks 载荷时曾丢掉 taskKey，默认配置下模型收不到、
    // 无法逐字回显，落库时便绑不到 subtasks.id。
    withResultMock().mockResolvedValue({ success: true, output: goodOutput });

    await mapAndPersistKcAnnotation({
      pathId: 'lp_1',
      template,
      milestones,
      subtasks: [{ ...subtasks[0], taskKey: 'task-1-0' }],
      persist: jest.fn(),
    });

    const [, input] = withResultMock().mock.calls[0];
    expect(input.subtasks[0].taskKey).toBe('task-1-0');
  });

  it('cognitiveCore 缺失时降级为 null（不编造概念）', async () => {
    withResultMock().mockResolvedValue({ success: true, output: goodOutput });

    await mapAndPersistKcAnnotation({ pathId: 'lp_2', template: null, milestones, subtasks, persist: jest.fn() });

    const [, input] = withResultMock().mock.calls[0];
    expect(input.cognitiveCore).toBeNull();
    expect(input.prerequisiteTree).toBeNull();
  });
});

/**
 * 等价变体归一回归（2026-09-22 生产事故）：
 * 模型稳定产出合法 JSON 却因字段名/形态偏离契约被判死或下游读空。
 * coerceKcMapperParsed 把实测变体收敛到契约形态，normalizeOutput 亦复用同一函数。
 */
import { coerceKcMapperParsed } from '../../../skills/path-kc-mapping';

describe('coerceKcMapperParsed（契约等价变体归一）', () => {
  it('gapCoverage 已非契约字段（#193）：模型残留该键一律丢弃', () => {
    expect(coerceKcMapperParsed({ conceptKcs: [], gapCoverage: [] }).gapCoverage).toBeUndefined();
    expect(coerceKcMapperParsed({ conceptKcs: [], gapCoverage: {} }).gapCoverage).toBeUndefined();
    const r = coerceKcMapperParsed({
      conceptKcs: [],
      gapCoverage: [{ conceptId: 'c1', coveredKCs: ['kc-1'], gaps: [] }, { conceptId: 'c2', gaps: ['没覆盖'] }],
    });
    expect(r.gapCoverage).toBeUndefined();
  });

  it('taskKcLinks 的 kcIds 别名补出 linkedKCs（保留原字段）', () => {
    const r = coerceKcMapperParsed({ conceptKcs: [], taskKcLinks: [{ taskTitle: 't', kcIds: ['kc-1'] }] });
    expect(r.taskKcLinks[0].linkedKCs).toEqual(['kc-1']);
  });

  it('kcGraph 由 conceptKcs 派生；旧载荷边归一为 relation=prerequisite', () => {
    const r = coerceKcMapperParsed({
      conceptKcs: [{ conceptId: 'c1', kcs: [
        { kcId: 'a', name: 'A', taxonomy: 'conceptual' },
        { kcId: 'b', name: 'B', taxonomy: 'conceptual' },
        { kcId: 'c', name: 'C', taxonomy: 'conceptual' },
      ] }],
      kcGraph: { nodes: [], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c', type: 'prerequisite' }] },
    });
    expect(r.kcGraph.edges).toEqual([
      { from: 'a', to: 'b', relation: 'prerequisite' },
      { from: 'b', to: 'c', relation: 'prerequisite' },
    ]);
  });

  it('节点为纯字符串或缺少 name/taxonomy 时从 conceptKcs 回填并按 kcId 去重', () => {
    const r = coerceKcMapperParsed({
      conceptKcs: [{ conceptId: 'c1', kcs: [{ kcId: 'kc-1', name: '识别半联动点', taxonomy: 'procedural' }] }],
      kcGraph: { nodes: ['kc-1', { kcId: 'kc-1' }], edges: [] },
    });
    expect(r.kcGraph.nodes).toEqual([
      { kcId: 'kc-1', name: '识别半联动点', taxonomy: 'procedural' },
    ]);
  });

  it('归一后幂等，且悬空端点（a→b 未定义）的旧边会被丢掉', () => {
    const input = {
      conceptKcs: [{ conceptId: 'c1', kcs: [{ kcId: 'kc-1', name: 'n', taxonomy: 'factual' }] }],
      taskKcLinks: [{ taskTitle: 't', linkedKCs: ['kc-1'] }],
      kcGraph: { nodes: [{ kcId: 'kc-1', name: 'n', taxonomy: 'factual' }], edges: [{ from: 'a', to: 'b', relation: 'prerequisite' }] },
    };
    const once = coerceKcMapperParsed(input);
    expect(once.kcGraph).toEqual({ nodes: [{ kcId: 'kc-1', name: 'n', taxonomy: 'factual' }], edges: [] });
    expect(coerceKcMapperParsed(once)).toEqual(once);
  });
});

describe('bindKcLinksToSubtaskIds（issue #179：稳定键 taskKey 绑真实任务 id）', () => {
  it('同名任务各带独立 taskKey：各绑到自己的 subtasks.id，不共享', () => {
    // path-kc-mapping 逐字回显输入 taskKey；同名任务靠 taskKey 区分（标题相同不再造成歧义）。
    const annotation = {
      taskKcLinks: [
        { taskKey: 'task-1-2', taskTitle: '复述清单', linkedKCs: ['kc-a'] },
        { taskKey: 'task-3-0', taskTitle: '复述清单', linkedKCs: ['kc-b'] },
      ],
    };
    const ids = new Map([['task-1-2', 'st_first'], ['task-3-0', 'st_second']]);
    const bound = bindKcLinksToSubtaskIds(annotation, ids)!;
    expect(bound.taskKcLinks).toEqual([
      { taskKey: 'task-1-2', taskTitle: '复述清单', linkedKCs: ['kc-a'], taskId: 'st_first' },
      { taskKey: 'task-3-0', taskTitle: '复述清单', linkedKCs: ['kc-b'], taskId: 'st_second' },
    ]);
  });

  it('模型漏回显 taskKey / 键不在本次运行内：链接原样保留（读侧回退标题并集）', () => {
    const links = [
      { taskTitle: '旧标注无键', linkedKCs: ['kc-x'] },
      { taskKey: 'task-9-9', taskTitle: '键不在本次运行', linkedKCs: ['kc-y'] },
    ];
    const bound = bindKcLinksToSubtaskIds({ taskKcLinks: links }, new Map([['task-1-0', 'st_1']]))!;
    expect(bound.taskKcLinks).toEqual(links);
  });

  it('无 taskKcLinks / 空标注：原样返回（不构造空数组）', () => {
    const annotation = { conceptKcs: [] };
    expect(bindKcLinksToSubtaskIds(annotation, new Map())).toBe(annotation);
    expect(bindKcLinksToSubtaskIds(null, new Map())).toBeNull();
  });
});

describe('跨阶段 existingKcs 语义复用透传（2026-12-11）', () => {
  it('template 含前序阶段 kcAnnotation 时，自动提取并透传 existingKcs 给 skill', async () => {
    let capturedInput: { existingKcs?: unknown } | null = null;
    await mapAndPersistKcAnnotation({
      pathId: 'lp_stage2',
      userId: 'u_1',
      template: {
        cognitiveCore: { coreConcepts: [] },
        kcAnnotation: {
          kcGraph: {
            nodes: [
              { kcId: 'kc-1a', name: '识别RREF主元列位置', taxonomy: 'conceptual' },
              { kcId: 'kc-1b', name: '按列号回原矩阵取极大无关组', taxonomy: 'procedural' },
            ],
            edges: [],
          },
        },
      },
      milestones: [{ stageNumber: 2, title: '基础解系' }],
      subtasks: [{ taskKey: 'task-2-0', title: '闭卷写极大无关组与基础解系' }],
      callSkill: async (_def, input) => {
        capturedInput = input as { existingKcs?: unknown };
        return { success: true, output: { conceptKcs: [], taskKcLinks: [] } };
      },
      persist: async () => {},
      materialize: async () => ({ prerequisite: 0, partOf: 0, prerequisiteConcept: 0, prerequisiteUser: 0, skipped: 0 }),
    });
    expect(capturedInput?.existingKcs).toEqual([
      { kcId: 'kc-1a', name: '识别RREF主元列位置', taxonomy: 'conceptual' },
      { kcId: 'kc-1b', name: '按列号回原矩阵取极大无关组', taxonomy: 'procedural' },
    ]);
  });

  it('coerceKcMapperParsed 放行模型直接复用的 existingKcs，并自动补节点与前置边', () => {
    const coerced = coerceKcMapperParsed(
      {
        conceptKcs: [
          {
            conceptId: 'concept-2',
            kcs: [
              { kcId: 'kc-2a', name: '自由变量赋值回代构造基础解系', taxonomy: 'procedural', prerequisiteKCs: ['kc-1b'] },
            ],
          },
        ],
        taskKcLinks: [
          { taskKey: 'task-2-0', taskTitle: '综合题', linkedKCs: ['kc-1b', 'kc-2a'] },
        ],
      },
      [
        { kcId: 'kc-1a', name: '未被本阶段引用的旧KC', taxonomy: 'conceptual' },
        { kcId: 'kc-1b', name: '按列号回原矩阵取极大无关组', taxonomy: 'procedural' },
      ],
    );
    expect(coerced.taskKcLinks[0].linkedKCs).toEqual(['kc-1b', 'kc-2a']);
    expect(coerced.kcGraph.nodes.map((n) => n.kcId).sort()).toEqual(['kc-1b', 'kc-2a']);
    expect(coerced.kcGraph.edges).toEqual([{ from: 'kc-1b', to: 'kc-2a', relation: 'prerequisite' }]);
  });
});
