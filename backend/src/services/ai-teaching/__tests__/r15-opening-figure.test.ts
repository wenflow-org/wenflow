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

  it('无独立材料卡且模型漏给 figure 时，A/B/C 材料确定性补 state-strip；已有独立材料卡时不重复强画 state-strip', async () => {
    // 1) 无独立材料卡时（如模型未挂载 material）仍由 ensureOpeningFigure 兜底
    const withoutCard = ensureOpeningFigure(
      { message: '先看这三段闲聊，哪一段接不下去了？', question: '', quickReplies: [], mode: 'example-first' },
      makeContext(),
    );
    expect(withoutCard.figure?.kind).toBe('state-strip');
    const spec = withoutCard.figure?.spec as { title: string; frames: Array<{ label: string; items: string[] }>; note: string };
    expect(spec.frames.map((f) => f.label)).toEqual(['片段A', '片段B', '片段C']);
    expect(spec.frames[0].items).toContain('乙：哦，好吃吗？');
    expect(spec.frames[1].items).toContain('乙：我最近在减肥，都不敢吃面。');
    expect(JSON.stringify(spec)).not.toContain('我昨天去试了那家新开的面馆');
    expect(spec.note).toBeUndefined();
    expect(withoutCard.figure?.caption).toBeNull();
    expect(spec.frames.every((f) => f.items.every((item) => item.length <= 18))).toBe(true);

    // 2) generateOpening 已挂载左栏「本课材料」卡且模型未主动给 figure → 不再把同段文字强画成带箭头 state-strip
    const opening = await generateOpening(makeContext());
    expect(opening.material?.text).toContain('片段A');
    expect(opening.figure).toBeUndefined();
  });

  it('D 段后的【教材界定】等独立小节标题不会被吞进最后一个卡片', () => {
    const mat = [
      'A：「这孩子真没教育。」',
      'B：「现在的教育太卷了。」',
      'C：「我昨天在教育我儿子。」',
      'D：「动物园的科普展板也是一种教育。」',
      '【教材界定】',
      '教育是有目的地培养人的社会活动。',
    ].join('\n');
    const fig = buildOpeningMaterialFigure(mat);
    const spec = fig?.spec as { frames: Array<{ label: string; items: string[] }> };
    expect(spec.frames.map((f) => f.label)).toEqual(['A', 'B', 'C', 'D']);
    const dItems = spec.frames[3].items.join('|');
    expect(dItems).not.toContain('教材界定');
    expect(dItems).not.toContain('社会活动');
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

  it('2026-12-24：超长材料行（25–60 字）不再被丢成空卡——截断到 ≤18 字并保留省略号，不丢帧内容', () => {
    const longA = '记录A：甲说自己昨天去试了那家新开的面馆，觉得汤底挺浓但面条有点偏硬。';
    const longB = '记录B：乙回应说自己最近正在控制饮食，所以不太敢吃面，只点了两份小菜。';
    const longC = '记录C：丙提到自己路过那家店好几次，从外观看里面空间不大，只有几张桌子。';
    const fig = buildOpeningMaterialFigure([longA, longB, longC].join('\n'));
    expect(fig?.kind).toBe('state-strip');
    const frames = (fig?.spec as { frames: Array<{ label: string; items: string[] }> }).frames;
    expect(frames.map((f) => f.label)).toEqual(['记录A', '记录B', '记录C']);
    for (const frame of frames) {
      expect(frame.items.length).toBeGreaterThan(0);
      for (const item of frame.items) {
        expect(Array.from(item).length).toBeLessThanOrEqual(18);
        expect(item.endsWith('…')).toBe(true);
      }
    }
    // 优先短句保原话：混合长短行时，≤18 字的完整短句先入帧
    const mixed = buildOpeningMaterialFigure(['片段A：', '甲：先看这句短的。', '甲：这一句特别长而且具体解释了材料中的全部背景信息，超过十八个字。', '片段B：', '乙：我这句也短。', '乙：我恰好也有很长的一句完整描述，需要被截断才能塞进帧里。'].join('\n'));
    const mixedFrames = (mixed?.spec as { frames: Array<{ items: string[] }> }).frames;
    expect(mixedFrames[0].items[0]).toBe('甲：先看这句短的。');
    expect(mixedFrames[1].items[0]).toBe('乙：我这句也短。');
    expect(mixedFrames[0].items.some((s) => s.endsWith('…'))).toBe(true);
  });

  it('2026-12-24：全段只有共同开场句或空行时返回 null，不渲染空 state-strip', () => {
    const common = ['片段A：', '甲：我昨天去试了那家新开的面馆。', '片段B：', '甲：我昨天去试了那家新开的面馆。', '片段C：', '甲：我昨天去试了那家新开的面馆。'].join('\n');
    expect(buildOpeningMaterialFigure(common)).toBeNull();
    expect(buildOpeningMaterialFigure(['片段A：', '   ', '片段B：', ''].join('\n'))).toBeNull();
  });
});

describe('R15 teaching-opening prompt 契约', () => {
  const yaml = readFileSync(resolve(__dirname, '../../../../../prompts/core/teaching-opening.yaml'), 'utf8');
  it('声明 figure 字段、结构增值开场图规则，并明确 singleBoardPlanned 不互斥', () => {
    expect(yaml).toMatch(/- name: figure\r?\n\s+type: object\?/);
    expect(yaml).toMatch(/- name: estimatedMinutes\r?\n\s+type: number\?/);
    expect(yaml).toContain('A/B/C 型对比或时间线材料');
    expect(yaml).toContain('matrix');
    expect(yaml).toContain('state-strip');
    expect(yaml).toContain('不剧透');
    expect(yaml).toContain('即使 `singleBoardPlanned=true`，这张图也只是开场内联的结构抓手');
  });
});
