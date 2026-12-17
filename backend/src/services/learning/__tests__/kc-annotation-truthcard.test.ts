/* eslint-disable @typescript-eslint/no-explicit-any */
import { extractExistingKcsFromTemplate, mergeKcStageAnnotation } from '../generation/kc-annotation';

const card = { kcId: 'kc-1a', conceptId: 'concept-1', name: '教育本质的属加种差界定', criteria: [{ id: 'kc-1a.c1', text: '边界判断' }] };

test('mergeKcStageAnnotation keeps previous truthCard when later same-id KC definition omits it', () => {
  const previous: any = {
    conceptKcs: [{ conceptId: 'concept-1', kcs: [{ kcId: 'kc-1a', name: '教育本质的属加种差界定', truthCard: card }] }],
    taskKcLinks: [],
    kcGraph: { nodes: [{ kcId: 'kc-1a', name: '教育本质的属加种差界定' }], edges: [] },
  };
  const incoming: any = {
    conceptKcs: [{ conceptId: 'concept-1', kcs: [{ kcId: 'kc-1a', name: '教育本质的属加种差界定', taxonomy: 'conceptual' }] }],
    taskKcLinks: [],
  };
  const merged = mergeKcStageAnnotation(previous, 2, incoming);
  const kc = merged.conceptKcs?.[0]?.kcs?.[0] as any;
  expect(kc.truthCard).toEqual(card);
});

test('extractExistingKcsFromTemplate carries truthCard/claim/shortLabel for cross-stage reuse', () => {
  const template: any = {
    kcAnnotation: {
      conceptKcs: [{ conceptId: 'concept-1', kcs: [{ kcId: 'kc-1a', name: '教育本质的属加种差界定', taxonomy: 'conceptual', truthCard: { ...card, shortLabel: '属加种差', claim: '教育是有目的地培养人的社会活动' } }] }],
    },
  };
  const list = extractExistingKcsFromTemplate(template);
  expect(list).toHaveLength(1);
  expect(list[0].truthCard).toMatchObject(card);
  expect(list[0].shortLabel).toBe('属加种差');
  expect(list[0].claim).toContain('有目的地培养人');
});

test('collision remap updates truthCard kcId and criteria id prefixes', () => {
  const previous: any = {
    conceptKcs: [{ conceptId: 'concept-1', kcs: [{ kcId: 'kc-1a', name: '完全不同的旧主张', truthCard: { kcId: 'kc-1a', criteria: [{ id: 'kc-1a.c0', text: '旧判据' }] } }] }],
    taskKcLinks: [],
    kcGraph: { nodes: [{ kcId: 'kc-1a', name: '完全不同的旧主张' }], edges: [] },
  };
  const incoming: any = {
    conceptKcs: [{ conceptId: 'concept-1', kcs: [{ kcId: 'kc-1a', name: '教育本质的属加种差界定', truthCard: { kcId: 'kc-1a', criteria: [{ id: 'kc-1a.c1', text: '边界判断' }] } }] }],
    taskKcLinks: [{ taskKey: 'task-1-0', linkedKCs: ['kc-1a'] }],
  };
  const merged = mergeKcStageAnnotation(previous, 2, incoming);
  const kcs = merged.conceptKcs?.[0]?.kcs as any[];
  const kc = kcs.find((item) => item.kcId === 's2-kc-1a');
  expect(kc).toBeTruthy();
  expect(kc.truthCard.kcId).toBe('s2-kc-1a');
  expect(kc.truthCard.criteria[0].id).toBe('s2-kc-1a.c1');
  // 旧 KC 仍保留（同 concept 的并集），不是被新 KC 覆盖。
  expect(kcs.some((item) => item.kcId === 'kc-1a')).toBe(true);
});
