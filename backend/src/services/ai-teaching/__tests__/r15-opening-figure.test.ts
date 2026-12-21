/**
 * R15 第1课开场：A/B/C 型材料必须有一个低成本可视化抓手（state-strip/matrix），
 * 且 prompt 契约要求 figure（按需）并在开场内联挂到首条消息；同时投影真实预计学习时长。
 */
const mockExecuteSkillWithResult = jest.fn();

jest.mock('../../../skills', () => ({
  executeSkill: jest.fn(),
  executeSkillWithResult: (...args: unknown[]) => mockExecuteSkillWithResult(...args),
  auxSkillDefinitionMap: { 'teaching-opening': { name: 'teaching-opening' } },
}));
jest.mock('../../../skills/degradation-telemetry', () => ({ recordDegradation: jest.fn() }));
jest.mock('../teaching-classroom-flow', () => {
  const actual = jest.requireActual('../teaching-classroom-flow');
  return {
    ...actual,
    deriveTeachingRuntimeSignals: () => ({ confidenceLevel: 'neutral', recentTrend: 'stable', recommendedPacing: 'moderate' }),
  };
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { generateOpening } from '../teaching-turn-preparation';
import { buildOpeningMaterialFigure, ensureOpeningFigure } from '../teaching-opening-figure';
import type { TeachingScenarioContext } from '../teaching-context-types';

const MATERIAL = [
  '片段A：',
  '甲：我昨天去试了那家新开的面馆。',
  '乙：哦，好吃吗？',
  '甲：汤底挺浓的，就是面有点硬。',
  '片段B：',
  '甲：我昨天去试了那家新开的面馆。',
  '乙：我最近在减肥，都不敢吃面。',
  '甲：哦。',
  '片段C：',
  '甲：我昨天去试了那家新开的面馆。',
  '乙：真的？我路过好几次都没进去。',
  '甲：里面挺小的，就六张桌子。',
].join('\n');

function makeContext(overrides: Partial<TeachingScenarioContext> = {}): TeachingScenarioContext {
  return {
    userId: 'u1', taskId: 'task-1', learningPathId: 'lp1', milestoneId: 'ms1',
    subject: '人际沟通', topic: '从三段闲聊片段里辨出谁在给、谁在接',
    taskTitle: '从三段闲聊片段里辨出谁在给、谁在接',
    taskDescription: '对照三段朋友闲聊片段。', taskType: 'deconstruct',
    taskKnowledgeScope: { primaryConcepts: [], prerequisiteConcepts: [], supportingConcepts: [] },
    taskKcs: [], taskKnowledgeSeeds: [],
    taskProfile: { knowledgeType: null, cognitiveLevel: null, displayLabel: null, learningObjectives: [], coreConcept: null, linkedConceptId: null, linkedConceptName: null },
    currentTaskContext: { description: null, acceptanceCriteria: null },
    taskMaterialPayload: MATERIAL, taskEstimatedMinutes: 25,
    teachingStrategyGuidance: { knowledgeType: null, cognitiveLevel: null, objectiveFocus: [], coreConcept: null, explanationStyle: '', interactionPattern: '', targetDepth: '', preferredStrategies: [], responseConstraints: [] },
    cognitiveFrame: { currentCoreConcept: { id: null, name: null, description: null }, prerequisiteConcepts: [], neighboringConcepts: [], targetRelation: null, milestoneIntent: null, transferGoal: null },
    canStartLearning: true, learningBlockedReason: null,
    pathProgress: { pathTitle: 'p', pathSummary: null, currentMilestoneTitle: 'm', currentStageNumber: 1, currentTaskOrder: 1, totalTasksInMilestone: 1 },
    schoolAnchor: { background: null, baselineEvidence: null },
    learningState: null, learnerProjection: {} as never, anchorMasteredLastSeenAt: {}, pathContext: {}, materials: null, temporalGap: null,
    lastLessonRecap: null, priorLearningContext: null, learningSignal: null,
    ...overrides,
  } as unknown as TeachingScenarioContext;
}

describe('R15 开场可视化抓手 · teaching-opening', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockExecuteSkillWithResult.mockResolvedValue({
      success: true,
      output: { message: '先看这三段闲聊，哪一段接不下去了？', question: '', quickReplies: [], mode: 'example-first' },
    });
  });

  it('模型漏给 figure 时，A/B/C 材料确定性补 state-strip（只摆原话、不剧透）', async () => {
    const opening = await generateOpening(makeContext());
    expect(opening.figure?.kind).toBe('state-strip');
    const spec = opening.figure?.spec as { title: string; frames: Array<{ label: string; items: string[] }>; note: string };
    expect(spec.frames.map((f) => f.label)).toEqual(['片段A', '片段B', '片段C']);
    // 三段共同的开场句不重复占帧；差异原话入帧且不写结论
    expect(spec.frames[0].items).toContain('乙：哦，好吃吗？');
    expect(spec.frames[1].items).toContain('乙：我最近在减肥，都不敢吃面。');
    expect(JSON.stringify(spec)).not.toContain('我昨天去试了那家新开的面馆');
    expect(spec.note).toContain('结论留给你判断');
    expect(spec.frames.every((f) => f.items.every((item) => item.length <= 18))).toBe(true);
  });

  it('模型给出合法 figure 时保留，不被兜底覆盖', async () => {
    const given = { engine: 'svg', kind: 'matrix', caption: null, spec: { rowLabels: ['片段A', '片段B'], colLabels: ['乙怎么接', '话链'], cells: [{ r: 0, c: 0, t: '好吃吗？' }] } };
    mockExecuteSkillWithResult.mockResolvedValue({
      success: true,
      output: { message: '先看材料。', question: '', quickReplies: [], mode: 'example-first', figure: given },
    });
    const opening = await generateOpening(makeContext());
    expect(opening.figure?.kind).toBe('matrix');
    expect(JSON.stringify(opening.figure?.spec)).toContain('好吃吗？');
  });

  it('escort: opening input 带真实 estimatedMinutes；无 A/B/C 段时不强造图', async () => {
    await generateOpening(makeContext());
    const payload = mockExecuteSkillWithResult.mock.calls[0][1] as Record<string, unknown>;
    expect(payload.estimatedMinutes).toBe(25);
    expect(buildOpeningMaterialFigure('没有分段的两句话。')).toBeNull();
    const plain = ensureOpeningFigure({ message: '看这里。', quickReplies: [], mode: 'example-first' }, makeContext({ taskMaterialPayload: '没有分段的两句话。' }));
    expect(plain.figure).toBeUndefined();
  });
});

describe('R15 teaching-opening prompt 契约', () => {
  const yaml = readFileSync(resolve(__dirname, '../../../../../prompts/core/teaching-opening.yaml'), 'utf8');
  it('声明 figure 字段、A/B/C 对比材料规则，并明确 singleBoardPlanned 不互斥', () => {
    expect(yaml).toMatch(/- name: figure\r?\n\s+type: object\?/);
    expect(yaml).toMatch(/- name: estimatedMinutes\r?\n\s+type: number\?/);
    expect(yaml).toContain('A/B/C 型对比材料');
    expect(yaml).toContain('matrix');
    expect(yaml).toContain('state-strip');
    expect(yaml).toContain('不剧透');
    expect(yaml).toContain('即使 `singleBoardPlanned=true`，这张图也只是开场内联的材料抓手');
  });
});
