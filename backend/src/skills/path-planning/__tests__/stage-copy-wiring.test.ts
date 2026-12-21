const mockCallPrompt = jest.fn();
const mockGatewayExecute = jest.fn();

jest.mock('../../../composers/prompt-composer', () => ({
  callPrompt: mockCallPrompt,
}));
jest.mock('../../../gateway/api-gateway', () => ({
  getAPIGateway: () => ({ execute: mockGatewayExecute }),
}));

import { pathAgentHandler } from '../index';

const BASE_INPUT = {
  goal: '想系统读懂西方哲学史的问题转向与分期',
  structuredData: {
    learner: { skill_level: 'beginner' },
    end_user: { pain_points: ['哲学史只会背人名'] },
    learning_context: {},
  },
  confirmedProposal: {
    learningDirection: '用问题转向理解西方哲学史分期',
    firstDeliverable: '一份哲学史问题转向的分期脉络图',
    keyStages: ['古代本体论', '近代认识论', '德国观念论'],
    outOfScope: ['哲学原著翻译'],
  },
  conversationHistory: [{ role: 'user', content: '我想读懂西方哲学史' }],
  metadata: {},
};

const COGNITIVE_CORE = {
  cognitiveDomain: '用问题转向解释哲学史分期',
  bigQuestion: '哲学史的分期为什么由核心问题转向推动？',
  skeleton: ['古代哲学追问存在本原。', '近代哲学转向认识边界。'],
  coreConcepts: [
    { id: 'concept-1', name: '问题转向与哲学史分期机制', role: 'hub', description: '核心问题变化推动分期' },
    { id: 'concept-2', name: '认识论边界与主体转向', role: 'supporting', description: '近代哲学转向认识边界' },
    { id: 'concept-3', name: '历史理性与自由问题', role: 'supporting', description: '德国观念论的历史与自由' },
  ],
  domainAnchors: { canonicalModels: ['柏拉图理念论', '康德先验哲学'], canonicalArtifacts: ['哲学史分期表'], commonMisconceptions: ['哲学史只是人名编年'] },
};

function parsedWith(descriptions: string[]) {
  return {
    topology: 'exploratory',
    name: '哲学史问题转向与分期判断',
    totalMilestones: descriptions.length,
    cognitiveCore: COGNITIVE_CORE,
    milestones: descriptions.map((description, index) => ({
      stageNumber: index + 1,
      title: `阶段 ${index + 1} 的哲学史判断`,
      coreConcept: index === 0 ? 'concept-1' : index === 1 ? 'concept-2' : 'concept-3',
      description,
      goal: `阶段 ${index + 1} 验收目标`,
      estimatedHours: 4,
    })),
  };
}

async function captureSpec() {
  mockCallPrompt.mockResolvedValue({
    success: true,
    output: { id: 'path_1', name: '哲学史问题转向与分期判断', milestones: [], totalMilestones: 0 },
    runtimeEnvelope: { stub: true },
    debug: { attempts: [{ attempt: 1, status: 'success' }], rawModelOutput: '', extractedJson: null },
  });
  await pathAgentHandler(
    BASE_INPUT as unknown as Parameters<typeof pathAgentHandler>[0],
    { userId: 'user-r15' } as unknown as Parameters<typeof pathAgentHandler>[1],
  );
  return mockCallPrompt.mock.calls[0][0] as {
    softValidateParsedOutput: (parsed: unknown, input?: unknown) => { valid: boolean; failureReason?: string; violations?: string[] };
    retryStrategy: { onValidationFail: (params: Record<string, unknown>) => string | null };
  };
}

describe('R15 阶段简介模板检测接入 path-planning 生成链', () => {
  beforeEach(() => jest.clearAllMocks());

  it('同构模板输出被 softValidate 识别 → 返回失败原因与 violations，触发一次带反馈重写', async () => {
    const spec = await captureSpec();
    const parsed = parsedWith([
      '从泰勒斯到亚里士多德的本原追问入手，看清早期希腊哲学如何用自然与目的解释世界。',
      '沿问题转向串联哲学史分期的脉络主线，理清从本体论转向认识论的关键节点。',
      '用问题转向串联哲学史分期的脉络主线，看清康德如何把认识论边界推到主体一侧。',
      '继续沿问题转向串联哲学史分期的脉络主线，比较黑格尔与马克思如何处理历史与自由。',
    ]);

    const result = spec.softValidateParsedOutput(parsed);
    expect(result.valid).toBe(false);
    expect(result.failureReason).toContain('PATH_PLANNING_STAGE_COPY_TEMPLATE');
    expect(result.failureReason).toContain('stages=2,3,4');
    expect(result.violations?.join(' ')).toContain('MAINLINE_TEMPLATE_REPEATED');

    const feedback = spec.retryStrategy.onValidationFail({
      input: BASE_INPUT,
      attempt: 2,
      rawOutput: '',
      extractedJson: null,
      failureReason: result.failureReason,
      violations: result.violations,
    });
    expect(feedback).toContain('只重写这些重复阶段');
    expect(feedback).toContain('不要为了差异化删掉阶段递进逻辑');
  });

  it('每阶段独有对象/动作/产出的正常输出放行（不触发重试）', async () => {
    const spec = await captureSpec();
    const parsed = parsedWith([
      '从泰勒斯到亚里士多德的本原追问入手，看清早期希腊哲学如何用自然与目的解释世界。',
      '围绕康德《纯粹理性批判》的先验感性论，辨清空间时间为何是主体的直观形式。',
      '拿黑格尔《精神现象学》的承认关系做案例，说明自我意识如何在他人中才成为自我。',
    ]);
    const result = spec.softValidateParsedOutput(parsed);
    expect(result.valid).toBe(true);
  });
});
