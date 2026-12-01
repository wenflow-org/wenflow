/* eslint-disable @typescript-eslint/no-explicit-any -- 探针/测试：LLM I/O 与 JSON 载荷形状内在动态 */
/**
 * 隐藏自评信号不再采信模型的自填值（2026-11-30 源头修复）。
 *
 * 实测事故（全库 7,165 回合）：模型在同一轮里先判 understanding / emotionalState 再填
 * selfAssessmentSignal，后者被前者带着走——understanding ≥0.8 时 37% 给 high；学生说
 * 「不懂 / 不会」的回合里 20% 被标成 high；「好，明天见」「A」也被标成 high。
 * 规格改措辞、挪给旁路 observer 都对不上（精确一致 28% / 67.5%）。
 *
 * 契约：analysis.selfAssessmentSignal 只由学生本轮原话确定性提取；模型输出的同名字段一律忽略。
 */
const mockCallPrompt = jest.fn();

jest.mock('../../../composers/prompt-composer', () => ({ callPrompt: mockCallPrompt }));

import { teachingTurnAgentHandler, type TeachingTurnInput } from '../index';

function buildInput(learnerUtterance: string): TeachingTurnInput {
  return {
    messages: [{ role: 'user', content: learnerUtterance }],
    learner: {} as TeachingTurnInput['learner'],
    scenario: { subject: '财报', topic: '现金流', taskTitle: '调节利润', taskDescription: '把利润调节成经营现金流', taskType: 'practice' },
    knowledge: { points: [] },
  };
}

const basePayload = {
  reply: '先把折旧加回来，再看存货和应收各占了多少现金。',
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
  knowledge: { currentPoint: '经营现金流', points: [{ name: '经营现金流', status: 'learning', progress: 40 }] },
  pedagogy: { strategies: ['explain'] },
  control: { isCompletionCandidate: false, shouldTriggerPeer: false },
};

async function runTurn(learnerUtterance: string, modelAnalysis: Record<string, any>): Promise<any> {
  const input = buildInput(learnerUtterance);
  mockCallPrompt.mockReset();
  mockCallPrompt.mockImplementation(async (spec: any) => ({
    success: true,
    output: spec.normalizeOutput({ ...basePayload, analysis: { ...basePayload.analysis, ...modelAnalysis } }, input),
    runtimeEnvelope: null,
    debug: {},
  }));
  const output = await teachingTurnAgentHandler(input);
  return (output.internal?.ext as any)?.teaching?.analysis;
}

describe('selfAssessmentSignal 只从学生本轮原话派生', () => {
  it('模型自填 high、但学生只是在正常作答 → 不落键', async () => {
    const analysis = await runTurn('利润是 150，现金是 -210，中间差的就是存货和应收占掉的钱。', { selfAssessmentSignal: 'high', understanding: 0.9 });
    expect(analysis).toBeDefined();
    expect('selfAssessmentSignal' in analysis).toBe(false);
  });

  it('模型被情绪判断带着走给了 low、学生原话是明确的掌握表述 → high', async () => {
    const analysis = await runTurn('哦，我懂了，原来如此。', { selfAssessmentSignal: 'low', emotionalState: 'frustrated', understanding: 0.3 });
    expect(analysis.selfAssessmentSignal).toBe('high');
  });

  it('模型没给、学生原话是明确的吃力表述 → low', async () => {
    const analysis = await runTurn('我还是没搞懂留存收益和未分配利润的关系。', { understanding: 0.8 });
    expect(analysis.selfAssessmentSignal).toBe('low');
  });

  it('礼貌应答：模型给了信号也不算', async () => {
    const analysis = await runTurn('好的，记住了。', { selfAssessmentSignal: 'high' });
    expect('selfAssessmentSignal' in analysis).toBe(false);
  });
});
