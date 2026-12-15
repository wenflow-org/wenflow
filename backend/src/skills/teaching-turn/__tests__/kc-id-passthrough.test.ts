/**
 * teaching-turn 输出归一化：kcId 透传（#94 写入侧稳定键，2026-10-19）。
 *
 * 契约（prompts/core/teaching-turn.yaml）：kcId 是**可选**稳定键，模型从 scenario.taskKcs 原样回填，
 * 与 knowledge.points / analysis.ktEstimate.conceptMastery 两处同概念保持一致。
 * 归一化只做**透传**（去空白/限长/丢弃非法值），绝不按名字推断补写——模型没给就没有，
 * 写入侧据此回落自由文本名（宁缺勿错：编一个 kcId 会把两个概念并成一个身份）。
 */
const mockCallPrompt = jest.fn();

jest.mock('../../../composers/prompt-composer', () => ({ callPrompt: mockCallPrompt }));

import { teachingTurnAgentHandler, type TeachingTurnInput } from '../index';

const input: TeachingTurnInput = {
  messages: [{ role: 'user', content: '光合作用分几步？' }],
  learner: {} as TeachingTurnInput['learner'],
  scenario: {
    subject: '生物',
    topic: '光合作用',
    taskTitle: '拆解光反应',
    taskDescription: '说出光反应的产物',
    taskType: 'practice',
    taskKcs: [
      { kcId: 'kc-1a', name: '光反应' },
      { kcId: 'kc-2b', name: '暗反应' },
    ],
  },
  knowledge: { points: [] },
};

const basePayload = {
  reply: '我们先把光反应这一步拆开看。',
  analysis: {
    cognitiveLevel: 'understand',
    levelScore: 2,
    understanding: 0.6,
    confusionPoints: [],
    engagement: 0.8,
    emotionalState: 'neutral',
    loadIndex: 0.4,
    loadBasis: 'semantic',
  },
  knowledge: { currentPoint: '光反应', points: [] as Record<string, unknown>[] },
  pedagogy: { strategies: ['explain'] },
  control: { isCompletionCandidate: false, shouldTriggerPeer: false },
};

interface TeachingTurnTestOutput {
  knowledge: { points: Array<Record<string, unknown> & { kcId?: string }> };
  analysis: { ktEstimate: { conceptMastery: Array<Record<string, unknown> & { kcId?: string }>; recommendation?: unknown } };
}

async function runWithKnowledge(raw: unknown, rawAnalysis?: unknown): Promise<TeachingTurnTestOutput> {
  mockCallPrompt.mockReset();
  mockCallPrompt.mockImplementation(async (spec: unknown) => {
    const promptSpec = spec as { normalizeOutput: (payload: unknown, input: TeachingTurnInput) => unknown };
    const analysisOverrides = rawAnalysis && typeof rawAnalysis === 'object'
      ? rawAnalysis as Record<string, unknown>
      : {};
    return {
      success: true,
      output: promptSpec.normalizeOutput({
        ...basePayload,
        knowledge: raw,
        analysis: { ...basePayload.analysis, ...analysisOverrides },
      }, input),
      runtimeEnvelope: null,
      debug: {},
    };
  });
  const output = await teachingTurnAgentHandler(input);
  return ((output.internal?.ext as { teaching?: TeachingTurnTestOutput } | undefined)?.teaching) as TeachingTurnTestOutput;
}

describe('teaching-turn 归一化 · kcId 透传（#94 写入侧稳定键）', () => {
  beforeEach(() => mockCallPrompt.mockReset());

  it('knowledge.points 的 kcId 原样保留；未给的项不带该字段（回落文本名）', async () => {
    const teaching = await runWithKnowledge({
      currentPoint: '光反应',
      points: [
        { name: '光反应', kcId: 'kc-1a', status: 'learning', progress: 60 },
        { name: '暗反应', status: 'pending', progress: 0 },
      ],
    });

    const points = teaching.knowledge.points;
    expect(points[0]).toEqual(expect.objectContaining({ name: '光反应', kcId: 'kc-1a' }));
    // 没给 kcId 的点不得被推断补写（任务里有同名 KC 也不认——只认模型回填）
    expect(points[1]).not.toHaveProperty('kcId');
  });

  it('ktEstimate.conceptMastery 的 kcId 原样保留（与 points 同一稳定键），未给则不带', async () => {
    const teaching = await runWithKnowledge(
      { currentPoint: '光反应', points: [{ name: '光反应', kcId: ' kc-1a ', status: 'learning', progress: 60 }] },
      {
        ktEstimate: {
          conceptMastery: [
            { conceptKey: '光反应', kcId: ' kc-1a ', mastery: 0.4, evidence: '学生说"要光"' },
            { conceptKey: '暗反应', mastery: 0.5 },
          ],
          currentTaskDifficulty: 0.6,
          recommendation: 'scaffold',
        },
      },
    );

    expect(teaching.knowledge.points[0].kcId).toBe('kc-1a');
    const kt = teaching.analysis.ktEstimate.conceptMastery;
    expect(kt[0].kcId).toBe('kc-1a');
    expect(kt[1]).not.toHaveProperty('kcId');
    expect(teaching.analysis.ktEstimate.recommendation).toBe('scaffold');
  });

  it('非法 kcId（非字符串/空白/超长）与不在 taskKcs 的伪造 kcId 一律丢弃，不污染稳定键（T7-02）', async () => {
    const teaching = await runWithKnowledge({
      currentPoint: '光反应',
      points: [
        { name: '光反应', kcId: 123, status: 'learning', progress: 60 },
        { name: '暗反应', kcId: '   ', status: 'learning', progress: 20 },
        { name: '卡尔文循环', kcId: 'x'.repeat(300), status: 'learning', progress: 10 },
        { name: '暗反应', kcId: 'kc-9z', status: 'learning', progress: 30 },
      ],
    });

    const points = teaching.knowledge.points;
    expect(points[0]).not.toHaveProperty('kcId');
    expect(points[1]).not.toHaveProperty('kcId');
    expect(points[2]).not.toHaveProperty('kcId');
    // kc-9z 不在本课 scenario.taskKcs（kc-1a / kc-2b）里：是伪造/串台键，必须丢弃（按名字回落）
    expect(points[3]).not.toHaveProperty('kcId');
  });

  it('ktEstimate 的 kcId 同样要求属于 taskKcs；串台的 kcId 被丢弃', async () => {
    const teaching = await runWithKnowledge(
      { currentPoint: '光反应', points: [] },
      {
        ktEstimate: {
          conceptMastery: [
            { conceptKey: '暗反应', kcId: 'kc-1a', mastery: 0.4, evidence: '学生把暗反应说成光反应' },
            { conceptKey: '光反应', kcId: 'kc-2b', mastery: 0.5, evidence: '串台键' },
            { conceptKey: '光反应', kcId: 'kc-1a', mastery: 0.6, evidence: '合法键' },
          ],
        },
      },
    );
    const kt = teaching.analysis.ktEstimate.conceptMastery;
    expect(kt[0]).not.toHaveProperty('kcId');
    expect(kt[1]).not.toHaveProperty('kcId');
    expect(kt[2].kcId).toBe('kc-1a');
  });
});
