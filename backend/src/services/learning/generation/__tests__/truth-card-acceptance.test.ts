/* eslint-disable @typescript-eslint/no-explicit-any */
import { applyTruthCardAcceptanceToStageOutputs, truthCardsByKcId } from '../truth-card-acceptance';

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

test('truthCard criteria are appended to the task acceptanceHint by stable taskKey (task hint preserved)', () => {
  const outputs = [{ subtasks: [{ taskKey: 'task-1-0', title: '判断四个教育边界案例', acceptanceHint: '旧验收：指出三处不符合' }] }];
  const result = applyTruthCardAcceptanceToStageOutputs(outputs as any, annotation(card()));
  expect(result).toEqual({ tasksUpdated: 1, criteriaUsed: 2 });
  expect(outputs[0].subtasks[0].acceptanceHint).toBe('旧验收：指出三处不符合；能在新案例中指出社会活动排除的是动物本能；能用属加种差解释为何家庭教育算教育、海豚顶球不算');
});

test('falls back to taskTitle for legacy annotations without taskKey', () => {
  const outputs = [{ subtasks: [{ title: '判断四个教育边界案例', acceptanceHint: '旧验收' }] }];
  const ann = annotation(card());
  ann.taskKcLinks = [{ taskTitle: '判断四个教育边界案例', linkedKCs: ['kc-1a'] }];
  const result = applyTruthCardAcceptanceToStageOutputs(outputs as any, ann);
  expect(result.tasksUpdated).toBe(1);
  expect(outputs[0].subtasks[0].acceptanceHint).toContain('旧验收；能在新案例中');
});

test('leaves legacy tasks and invalid truthCards untouched', () => {
  const outputs = [{ subtasks: [{ taskKey: 'task-1-0', title: '判断四个教育边界案例', acceptanceHint: '保留旧验收' }] }];
  expect(applyTruthCardAcceptanceToStageOutputs(outputs as any, annotation(card({ criteria: [] })))).toEqual({ tasksUpdated: 0, criteriaUsed: 0 });
  expect(outputs[0].subtasks[0].acceptanceHint).toBe('保留旧验收');
  expect(applyTruthCardAcceptanceToStageOutputs(outputs as any, annotation(undefined))).toEqual({ tasksUpdated: 0, criteriaUsed: 0 });
});

test('truthCardsByKcId indexes only structurally valid cards', () => {
  const good = card();
  const ann = annotation(good);
  ann.conceptKcs[0].kcs.push({ kcId: 'kc-1b', name: '不存在', truthCard: { schema: 'truthCard/v1' } });
  const map = truthCardsByKcId(ann);
  expect([...map.keys()]).toEqual(['kc-1a']);
  expect(map.get('kc-1a')?.criteria[0].id).toBe('kc-1a.c1');
});

test('GOAL-03: tasks sharing KC criteria keep their distinct task-specific acceptance', () => {
  const outputs = [{ subtasks: [
    { taskKey: 'task-1-0', title: '对照 Timing 分段判断耗时落在哪一段', acceptanceHint: '能对着一条请求的 Timing 分段，判断耗时主要落在哪一段' },
    { taskKey: 'task-2-0', title: '在自己博客的 Network 面板里定位一张慢图并归段', acceptanceHint: '能对着自己抓到的这条请求，指出耗时主要落在哪一段' },
  ] }];
  const ann = annotation(card());
  ann.taskKcLinks = [
    { taskKey: 'task-1-0', linkedKCs: ['kc-1a'] },
    { taskKey: 'task-2-0', linkedKCs: ['kc-1a'] },
  ];
  const result = applyTruthCardAcceptanceToStageOutputs(outputs as any, ann);
  const [a, b] = outputs[0].subtasks.map((t) => t.acceptanceHint);
  expect(result).toEqual({ tasksUpdated: 2, criteriaUsed: 4 });
  expect(a).toBe('能对着一条请求的 Timing 分段，判断耗时主要落在哪一段；能在新案例中指出社会活动排除的是动物本能；能用属加种差解释为何家庭教育算教育、海豚顶球不算');
  expect(b).toBe('能对着自己抓到的这条请求，指出耗时主要落在哪一段；能在新案例中指出社会活动排除的是动物本能；能用属加种差解释为何家庭教育算教育、海豚顶球不算');
  expect(a).not.toBe(b);
  expect(a).toContain('能在新案例中指出社会活动排除的是动物本能');
  expect(b).toContain('能用属加种差解释为何家庭教育算教育、海豚顶球不算');
});

test('GOAL-03: criteria already present in the hint are not duplicated; empty hint keeps old criteria-only behavior', () => {
  const hintWithCriterion = '已写清的判据：能在新案例中指出社会活动排除的是动物本能';
  const outputs = [{ subtasks: [
    { taskKey: 'task-1-0', title: '判断四个教育边界案例', acceptanceHint: hintWithCriterion },
    { taskKey: 'task-2-0', title: '空 hint 任务', acceptanceHint: '' },
  ] }];
  const ann = annotation(card());
  ann.taskKcLinks = [{ taskKey: 'task-1-0', linkedKCs: ['kc-1a'] }, { taskKey: 'task-2-0', linkedKCs: ['kc-1a'] }];
  const result = applyTruthCardAcceptanceToStageOutputs(outputs as any, ann);
  expect(result).toEqual({ tasksUpdated: 2, criteriaUsed: 4 });
  expect(outputs[0].subtasks[0].acceptanceHint).toBe('已写清的判据：能在新案例中指出社会活动排除的是动物本能；能用属加种差解释为何家庭教育算教育、海豚顶球不算');
  expect(outputs[0].subtasks[1].acceptanceHint).toBe('能在新案例中指出社会活动排除的是动物本能；能用属加种差解释为何家庭教育算教育、海豚顶球不算');
  // Idempotent: a second pass must not append the same criteria again.
  const again = applyTruthCardAcceptanceToStageOutputs(outputs as any, ann);
  expect(again).toEqual({ tasksUpdated: 0, criteriaUsed: 0 });
});

test('GOAL-03: a hint ending with a full stop joins cleanly (no 「。；」)', () => {
  const outputs = [{ subtasks: [{ taskKey: 'task-1-0', title: '判断四个教育边界案例', acceptanceHint: '能对着自己抓到的这条请求指出瓶颈。' }] }];
  applyTruthCardAcceptanceToStageOutputs(outputs as any, annotation(card()));
  expect(outputs[0].subtasks[0].acceptanceHint).toBe('能对着自己抓到的这条请求指出瓶颈；能在新案例中指出社会活动排除的是动物本能；能用属加种差解释为何家庭教育算教育、海豚顶球不算');
  expect(outputs[0].subtasks[0].acceptanceHint).not.toContain('。；');
});
