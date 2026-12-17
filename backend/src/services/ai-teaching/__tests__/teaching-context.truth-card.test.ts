import { resolvePathAnchorFromPath, resolveTaskKcsFromPath } from '../teaching-context-knowledge';

function truthCard(overrides: Record<string, unknown> = {}) {
  return {
    schema: 'truthCard/v1',
    truthCardVersion: 'truthCard/v1@2026-12-17.1',
    conceptId: 'concept-1',
    kcId: 'kc-1a',
    name: '教育本质的属加种差界定',
    shortLabel: '属加种差',
    claim: '教育是有目的地培养人的社会活动。',
    criteria: [
      { id: 'kc-1a.c1', text: '能指出社会活动排除的是动物本能' },
      { id: 'kc-1a.c2', text: '能用属加种差解释边界案例' },
    ],
    mechanism: '先归入社会活动，再以有目的地培养人区分。',
    coreContrasts: ['社会活动 vs 动物本能'],
    boundaryCases: [
      { caseId: 'b1', text: '家长教孩子别玩手机', kind: 'in', why: '目的性+培养人' },
      { caseId: 'b2', text: '用零食教海豚顶球', kind: 'out', why: '动物训练' },
    ],
    commonMisconceptions: [{ label: '社会活动=多人', claim: '家庭教育不算社会活动', correction: '社会活动是相对动物本能而言' }],
    caseBank: [{ caseId: 'c1', text: '爷爷讲家史', role: 'near' }],
    masteryAction: '对未见案例写出算/不算教育并说明依据',
    transferProbeSeeds: ['社区志愿者教老人用手机算不算教育？', '无人讲解的展项算不算？'],
    authorityRefs: [],
    sourceStatus: 'draft',
    reviewedBy: null,
    halfLifeTier: 'core',
    ...overrides,
  };
}

function buildPath(annotation: Record<string, unknown>, cognitiveCore?: Record<string, unknown>) {
  return {
    aiPromptTemplate: JSON.stringify({
      ...(cognitiveCore ? { cognitiveCore } : {}),
      kcAnnotation: annotation,
    }),
  };
}

describe('resolveTaskKcsFromPath · truthCard P1', () => {
  it('从 conceptKcs[].kcs[].truthCard 取回已验证 truthCard / shortLabel / claim，并收口 conceptId/kcId 身份', () => {
    const path = buildPath({
      conceptKcs: [{
        conceptId: 'concept-edu',
        kcs: [{
          kcId: 'kc-1a',
          shortLabel: '属加种差',
          taxonomy: 'conceptual',
          // KC 自身缺 name；truthCard 的 conceptId/kcId 是旧值 → 由父组/KC 收口
          truthCard: truthCard({ conceptId: 'stale-concept', kcId: 'stale-kc', name: '教育本质的属加种差界定' }),
        }],
      }],
      taskKcLinks: [{ taskId: 'task-1', taskTitle: '判断教育边界案例', linkedKCs: ['kc-1a'] }],
      // kcGraph 节点缺 name → fallback 到 truthCard.name
      kcGraph: { nodes: [{ kcId: 'kc-1a', taxonomy: 'conceptual' }], edges: [] },
    });

    const kcs = resolveTaskKcsFromPath({ id: 'task-1', title: '判断教育边界案例' }, path);
    expect(kcs).toHaveLength(1);
    expect(kcs[0]).toMatchObject({
      kcId: 'kc-1a',
      conceptId: 'concept-edu',
      name: '教育本质的属加种差界定',
      shortLabel: '属加种差',
      claim: '教育是有目的地培养人的社会活动。',
      taxonomy: 'conceptual',
    });
    expect(kcs[0].truthCard).toBeDefined();
    expect(kcs[0].truthCard?.conceptId).toBe('concept-edu');
    expect(kcs[0].truthCard?.kcId).toBe('kc-1a');
    expect(kcs[0].truthCard?.sourceStatus).toBe('draft');
    expect(kcs[0].truthCard?.criteria.map((criterion) => criterion.id)).toEqual(['kc-1a.c1', 'kc-1a.c2']);
  });

  it('兼容旧扁平 conceptKcs 与缺失 kcGraph：仍能从 truthCard 取 name 与身份', () => {
    const path = buildPath({
      conceptKcs: [{
        kcId: 'kc-flat',
        taxonomy: 'conceptual',
        truthCard: truthCard({ kcId: 'kc-flat', conceptId: 'concept-flat', name: '扁平路径的主张' }),
      }],
      taskKcLinks: [{ taskId: 'task-flat', linkedKCs: ['kc-flat'] }],
    });
    const kcs = resolveTaskKcsFromPath({ id: 'task-flat', title: '扁平' }, path);
    expect(kcs).toHaveLength(1);
    expect(kcs[0]).toMatchObject({
      kcId: 'kc-flat',
      conceptId: 'concept-flat',
      name: '扁平路径的主张',
      shortLabel: '属加种差',
      claim: '教育是有目的地培养人的社会活动。',
      taxonomy: 'conceptual',
    });
    expect(kcs[0].truthCard?.kcId).toBe('kc-flat');
  });

  it('identity 缺失时由父组 conceptId 与 KC kcId 补齐', () => {
    const path = buildPath({
      conceptKcs: [{
        conceptId: 'concept-parent',
        kcs: [{
          kcId: 'kc-1a',
          name: '教育本质的属加种差界定',
          taxonomy: 'conceptual',
          truthCard: truthCard({ conceptId: '', kcId: '' }),
        }],
      }],
      taskKcLinks: [{ taskId: 'task-1', linkedKCs: ['kc-1a'] }],
      kcGraph: { nodes: [{ kcId: 'kc-1a', name: '教育本质的属加种差界定', taxonomy: 'conceptual' }], edges: [] },
    });
    const kcs = resolveTaskKcsFromPath({ id: 'task-1', title: 't' }, path);
    expect(kcs[0].truthCard?.conceptId).toBe('concept-parent');
    expect(kcs[0].truthCard?.kcId).toBe('kc-1a');
  });

  it('损坏的 truthCard 不冒充有效卡；旧字段按原样返回（无额外字段）', () => {
    const path = buildPath({
      conceptKcs: [{
        conceptId: 'concept-old',
        kcs: [{ kcId: 'kc-old', name: '旧概念', taxonomy: 'conceptual', truthCard: { schema: 'truthCard/v1' } }],
      }],
      taskKcLinks: [{ taskId: 'task-old', linkedKCs: ['kc-old'] }],
      kcGraph: { nodes: [{ kcId: 'kc-old', name: '旧概念', taxonomy: 'conceptual' }], edges: [] },
    });
    const kcs = resolveTaskKcsFromPath({ id: 'task-old', title: '旧任务' }, path);
    expect(kcs).toEqual([{ kcId: 'kc-old', name: '旧概念', taxonomy: 'conceptual' }]);
    expect(kcs[0]).not.toHaveProperty('truthCard');
    expect(kcs[0]).not.toHaveProperty('shortLabel');
    expect(kcs[0]).not.toHaveProperty('claim');
    expect(kcs[0]).not.toHaveProperty('conceptId');
  });

  it('unverifiable verified truthCard 归一化为 draft（不把 draft 当权威）', () => {
    const path = buildPath({
      conceptKcs: [{
        conceptId: 'concept-edu',
        kcs: [{
          kcId: 'kc-1a', name: '教育本质的属加种差界定', taxonomy: 'conceptual',
          truthCard: truthCard({ sourceStatus: 'verified', reviewedBy: null, authorityRefs: [] }),
        }],
      }],
      taskKcLinks: [{ taskId: 'task-1', linkedKCs: ['kc-1a'] }],
    });
    const kcs = resolveTaskKcsFromPath({ id: 'task-1', title: 't' }, path);
    expect(kcs[0].truthCard?.sourceStatus).toBe('draft');
    expect(kcs[0].truthCard?.reviewedBy).toBeNull();
  });

  it('无 truthCard 的旧路径回归：按 kcGraph 原样解析，不新增字段', () => {
    const path = buildPath({
      conceptKcs: [{ conceptId: 'concept-old', kcs: [{ kcId: 'kc-old', name: '旧概念', taxonomy: 'conceptual' }] }],
      taskKcLinks: [{ taskId: 'task-old', linkedKCs: ['kc-old'] }],
      kcGraph: { nodes: [{ kcId: 'kc-old', name: '旧概念', taxonomy: 'conceptual' }], edges: [] },
    });
    const kcs = resolveTaskKcsFromPath({ id: 'task-old', title: '旧任务' }, path);
    expect(kcs).toEqual([{ kcId: 'kc-old', name: '旧概念', taxonomy: 'conceptual' }]);
  });
});

describe('resolvePathAnchorFromPath · P1', () => {
  it('读取 cognitiveCore.bigQuestion/skeleton（trim 并保持顺序）', () => {
    const path = buildPath({}, {
      bigQuestion: '  教育是什么，怎样判断一个活动是不是教育？  ',
      skeleton: ['  属加种差  ', '社会活动 vs 动物本能', '  有目的地培养人 '],
    });
    expect(resolvePathAnchorFromPath(path)).toEqual({
      bigQuestion: '教育是什么，怎样判断一个活动是不是教育？',
      skeleton: ['属加种差', '社会活动 vs 动物本能', '有目的地培养人'],
    });
  });

  it('旧路径 / 脏数据安全回落：bigQuestion=null、skeleton=[]，不抛错', () => {
    expect(resolvePathAnchorFromPath(null)).toEqual({ bigQuestion: null, skeleton: [] });
    expect(resolvePathAnchorFromPath({ aiPromptTemplate: 'not-json' })).toEqual({ bigQuestion: null, skeleton: [] });
    expect(resolvePathAnchorFromPath(buildPath({}))).toEqual({ bigQuestion: null, skeleton: [] });
    expect(resolvePathAnchorFromPath(buildPath({}, { bigQuestion: '   ', skeleton: ['', '  ', 3, null, '有效'] }))).toEqual({
      bigQuestion: null,
      skeleton: ['有效'],
    });
  });

  it('skeleton 最多保留 5 条（防止脏数据放大载荷）', () => {
    const path = buildPath({}, { skeleton: ['1', '2', '3', '4', '5', '6', '7'] });
    expect(resolvePathAnchorFromPath(path).skeleton).toEqual(['1', '2', '3', '4', '5']);
  });
});
