/* eslint-disable @typescript-eslint/no-explicit-any */
import fs from 'node:fs';
import path from 'node:path';
import { buildLessonAnchor } from '../lesson-anchor';
import { resolvePathAnchorFromPath, resolveTaskKcsFromPath } from '../teaching-context-knowledge';

const educationCard = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../core/__fixtures__/truth-cards/education.json'), 'utf8'));

function pathWithKcAnnotation(card: unknown = educationCard) {
  return {
    aiPromptTemplate: JSON.stringify({
      cognitiveCore: { bigQuestion: '教育是什么，为什么它不等于一切有影响的活动？', skeleton: ['教育是有目的地培养人的社会活动', '重点在目的与培养，不在谁在教'] },
      kcAnnotation: {
        conceptKcs: [{
          conceptId: educationCard.conceptId,
          kcs: [{ kcId: 'kc-1a', name: educationCard.name, shortLabel: educationCard.shortLabel, claim: educationCard.claim, taxonomy: 'conceptual', truthCard: card }],
        }],
        taskKcLinks: [{ taskId: 'st_1', taskKey: 'task-1-0', taskTitle: '判断四个教育边界案例', linkedKCs: ['kc-1a'] }],
        kcGraph: { nodes: [{ kcId: 'kc-1a', name: educationCard.name, taxonomy: 'conceptual' }], edges: [] },
      },
    }),
  };
}

test('resolveTaskKcsFromPath attaches truthCard, shortLabel and claim for classroom use', () => {
  const kcs = resolveTaskKcsFromPath({ id: 'st_1', title: '判断四个教育边界案例' }, pathWithKcAnnotation());
  expect(kcs).toHaveLength(1);
  expect(kcs[0].kcId).toBe('kc-1a');
  expect(kcs[0].shortLabel).toBe('属加种差');
  expect(kcs[0].claim).toContain('有目的地培养人');
  expect(kcs[0].truthCard?.criteria.map((c: { id: string }) => c.id)).toEqual(['kc-1a.c1', 'kc-1a.c2']);
});

test('resolveTaskKcsFromPath keeps old paths without truthCard working', () => {
  const old = {
    aiPromptTemplate: JSON.stringify({
      kcAnnotation: {
        conceptKcs: [{ conceptId: 'c-old', kcs: [{ kcId: 'kc-1a', name: '旧式动作型 KC', taxonomy: 'conceptual' }] }],
        taskKcLinks: [{ taskKey: 'task-1-0', taskTitle: '旧任务', linkedKCs: ['kc-1a'] }],
        kcGraph: { nodes: [{ kcId: 'kc-1a', name: '旧式动作型 KC', taxonomy: 'conceptual' }], edges: [] },
      },
    }),
  };
  const kcs = resolveTaskKcsFromPath({ id: 'st_old', title: '旧任务' }, old);
  expect(kcs).toHaveLength(1);
  expect(kcs[0].kcId).toBe('kc-1a');
  expect(kcs[0].truthCard).toBeUndefined();
});

test('buildLessonAnchor uses path bigQuestion and truthCard criteria ids for P1 paths', () => {
  const taskKcs = resolveTaskKcsFromPath({ id: 'st_1', title: '判断四个教育边界案例' }, pathWithKcAnnotation());
  const anchor = buildLessonAnchor({
    taskTitle: '判断四个教育边界案例',
    topic: '教育本质',
    taskDescription: '判断四个边界案例。',
    taskKcs,
    pathAnchor: { bigQuestion: '教育是什么，为什么它不等于一切有影响的活动？', skeleton: ['教育是有目的地培养人的社会活动'] },
    currentTaskContext: { description: null, acceptanceCriteria: '旧验收：指出三处不符合' },
    taskProfile: { learningObjectives: [] },
    taskKnowledgeSeeds: [],
    schoolAnchor: { background: null, baselineEvidence: null },
  } as any);
  expect(anchor.mainQuestion).toBe('教育是什么，为什么它不等于一切有影响的活动？');
  expect(anchor.criteria.map((c) => c.id)).toEqual(['kc-1a.c1', 'kc-1a.c2']);
  expect(anchor.criteria[0].text).toContain('动物本能');
  expect(anchor.criteria.some((c) => c.text.includes('旧验收'))).toBe(false);
});

test('buildLessonAnchor falls back to old taskTitle/acceptance when no truthCard/pathAnchor', () => {
  const anchor = buildLessonAnchor({
    taskTitle: '旧任务标题',
    topic: '旧主题',
    taskDescription: '',
    taskKcs: [{ kcId: 'kc-1a', name: '旧 KC', taxonomy: 'conceptual' }],
    pathAnchor: { bigQuestion: null, skeleton: [] },
    currentTaskContext: { description: null, acceptanceCriteria: '旧验收一；旧验收二' },
    taskProfile: { learningObjectives: [] },
    taskKnowledgeSeeds: [],
    schoolAnchor: { background: null, baselineEvidence: null },
  } as any);
  expect(anchor.mainQuestion).toBe('旧任务标题');
  expect(anchor.criteria.map((c) => c.text)).toEqual(['旧验收一', '旧验收二']);
});

test('resolvePathAnchorFromPath reads pathAnchor and tolerates old paths', () => {
  expect(resolvePathAnchorFromPath(pathWithKcAnnotation()).bigQuestion).toContain('教育是什么');
  expect(resolvePathAnchorFromPath({ aiPromptTemplate: JSON.stringify({}) })).toEqual({ bigQuestion: null, skeleton: [] });
});
