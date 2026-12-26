/* eslint-disable @typescript-eslint/no-explicit-any */
import { applyTruthCardCriteriaToStageOutputs, truthCardsByKcId } from '../truth-card-acceptance';

function card(overrides: Record<string, unknown> = {}) {
  return {
    schema: 'truthCard/v1',
    truthCardVersion: 'truthCard/v1@2026-12-17.1',
    conceptId: 'concept-1',
    kcId: 'kc-1a',
    name: '教育本质的属加种差界定',
    shortLabel: '属加种差',
    claim: '教育是有目的地培养人的社会活动。',
    criteria: [
      { id: 'kc-1a.c1', text: '能在新案例中指出社会活动排除的是动物本能' },
      { id: 'kc-1a.c2', text: '能用属加种差解释为何家庭教育算教育、海豚顶球不算' },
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

function annotation(truthCard: unknown) {
  return {
    conceptKcs: [{ conceptId: 'concept-1', kcs: [{ kcId: 'kc-1a', name: '教育本质的属加种差界定', taxonomy: 'conceptual', truthCard }] }],
    taskKcLinks: [{ taskKey: 'task-1-0', taskTitle: '判断四个教育边界案例', linkedKCs: ['kc-1a'] }],
  } as any;
}

/*
 * 2026-12-23 用户走查（真课实测）：truthCard.criteria 是**判分细则**，句子本身就是答案。
 * 旧实现把它们并进 acceptanceHint → subtasks.acceptanceCriteria → 路径页「学完本节」，
 * 等于课前把答案给学员看，同阶段两个任务还逐字重复。
 * 现在只写任务内部字段 kcCriteria（落 aiPromptTemplate.kcCriteria.byTask），
 * acceptanceHint 一个字都不动。
 */
type StageOutputFixture = {
  subtasks: Array<{ taskKey?: string; title: string; acceptanceHint: string; kcCriteria?: unknown }>;
};

test('criteria 只写内部判分字段，学员可见的 acceptanceHint 原样不动', () => {
  const outputs: StageOutputFixture[] = [{ subtasks: [{ taskKey: 'task-1-0', title: '判断四个教育边界案例', acceptanceHint: '旧验收：指出三处不符合' }] }];
  const result = applyTruthCardCriteriaToStageOutputs(outputs as any, annotation(card()));
  expect(result).toEqual({ tasksUpdated: 1, criteriaUsed: 2 });
  expect(outputs[0].subtasks[0].acceptanceHint).toBe('旧验收：指出三处不符合');
  expect(outputs[0].subtasks[0].kcCriteria).toEqual([
    { id: 'kc-1a.c1', text: '能在新案例中指出社会活动排除的是动物本能' },
    { id: 'kc-1a.c2', text: '能用属加种差解释为何家庭教育算教育、海豚顶球不算' },
  ]);
});

test('旧标注没有 taskKey 时回退 taskTitle 匹配', () => {
  const outputs: StageOutputFixture[] = [{ subtasks: [{ title: '判断四个教育边界案例', acceptanceHint: '旧验收' }] }];
  const ann = annotation(card());
  ann.taskKcLinks = [{ taskTitle: '判断四个教育边界案例', linkedKCs: ['kc-1a'] }];
  const result = applyTruthCardCriteriaToStageOutputs(outputs as any, ann);
  expect(result.tasksUpdated).toBe(1);
  expect(outputs[0].subtasks[0].kcCriteria).toHaveLength(2);
  expect(outputs[0].subtasks[0].acceptanceHint).toBe('旧验收');
});

test('无 truthCard / 结构不合法时不改任务', () => {
  const outputs: StageOutputFixture[] = [{ subtasks: [{ taskKey: 'task-1-0', title: '判断四个教育边界案例', acceptanceHint: '保留旧验收' }] }];
  expect(applyTruthCardCriteriaToStageOutputs(outputs as any, annotation(card({ criteria: [] })))).toEqual({ tasksUpdated: 0, criteriaUsed: 0 });
  expect(outputs[0].subtasks[0].acceptanceHint).toBe('保留旧验收');
  expect(outputs[0].subtasks[0].kcCriteria).toBeUndefined();
  expect(applyTruthCardCriteriaToStageOutputs(outputs as any, annotation(undefined))).toEqual({ tasksUpdated: 0, criteriaUsed: 0 });
});

test('truthCardsByKcId 只索引结构合法的卡', () => {
  const good = card();
  const ann = annotation(good);
  ann.conceptKcs[0].kcs.push({ kcId: 'kc-1b', name: '不存在', truthCard: { schema: 'truthCard/v1' } });
  const map = truthCardsByKcId(ann);
  expect([...map.keys()]).toEqual(['kc-1a']);
  expect(map.get('kc-1a')?.criteria[0].id).toBe('kc-1a.c1');
});

test('共用 KC 的两个任务拿到同一组判据，但各自的可验收文本保持不同', () => {
  const outputs: StageOutputFixture[] = [{ subtasks: [
    { taskKey: 'task-1-0', title: '对照 Timing 分段判断耗时落在哪一段', acceptanceHint: '能对着一条请求的 Timing 分段，判断耗时主要落在哪一段' },
    { taskKey: 'task-2-0', title: '在自己博客的 Network 面板里定位一张慢图并归段', acceptanceHint: '能对着自己抓到的这条请求，指出耗时主要落在哪一段' },
  ] }];
  const ann = annotation(card());
  ann.taskKcLinks = [
    { taskKey: 'task-1-0', linkedKCs: ['kc-1a'] },
    { taskKey: 'task-2-0', linkedKCs: ['kc-1a'] },
  ];
  const result = applyTruthCardCriteriaToStageOutputs(outputs as any, ann);
  const [a, b] = outputs[0].subtasks;
  expect(result).toEqual({ tasksUpdated: 2, criteriaUsed: 4 });
  expect(a.acceptanceHint).not.toBe(b.acceptanceHint);
  expect(a.acceptanceHint).toBe('能对着一条请求的 Timing 分段，判断耗时主要落在哪一段');
  expect(b.acceptanceHint).toBe('能对着自己抓到的这条请求，指出耗时主要落在哪一段');
  expect(a.kcCriteria).toEqual(b.kcCriteria);
});

test('二次调用幂等（事务重试不会重复追加/改写）', () => {
  const outputs = [{ subtasks: [{ taskKey: 'task-1-0', title: '判断四个教育边界案例', acceptanceHint: '旧验收' }] }];
  const ann = annotation(card());
  applyTruthCardCriteriaToStageOutputs(outputs as any, ann);
  const snapshot = JSON.stringify(outputs);
  const again = applyTruthCardCriteriaToStageOutputs(outputs as any, ann);
  expect(again).toEqual({ tasksUpdated: 0, criteriaUsed: 0 });
  expect(JSON.stringify(outputs)).toBe(snapshot);
});
