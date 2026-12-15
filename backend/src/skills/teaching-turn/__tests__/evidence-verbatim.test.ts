/**
 * 误解台账 `evidence` 的**逐字核对**（2026-09-23 采纳外部评审建议）。
 *
 * 契约：`evidence` 必须是**学生本轮原话的逐字片段**（空白归一后包含即可）；
 * 定位不到 → **整条丢弃**（宁缺勿编：没有可定位证据就不该断言学生有这个误解）。
 * 对照本仓既有做法：`material-refs.ts#isQuoteVerbatim`。
 */
const mockCallPrompt = jest.fn();

jest.mock('../../../composers/prompt-composer', () => ({ callPrompt: mockCallPrompt }));

import {
  teachingTurnAgentHandler,
  isVerbatimEvidence,
  type TeachingTurnInput,
  type TeachingTurnOutput,
} from '../index';

type TeachingTestOutput = Omit<TeachingTurnOutput, 'analysis'> & {
  analysis: Omit<TeachingTurnOutput['analysis'], 'misconceptions'> & {
    misconceptions?: Array<
      NonNullable<TeachingTurnOutput['analysis']['misconceptions']>[number] & {
        evidenceParaphrased?: boolean;
      }
    >;
  };
};

const STUDENT = '我觉得「绝对值」就是把负号去掉，所以 |-3| 和 -3 是一回事';

const input: TeachingTurnInput = {
  messages: [{ role: 'user', content: STUDENT }],
  learner: {} as TeachingTurnInput['learner'],
  scenario: { subject: '数学', topic: '绝对值', taskTitle: '理解绝对值', taskDescription: '解释绝对值', taskType: 'practice' },
  knowledge: { points: [] },
};

function basePayload(evidence: string) {
  return {
    reply: '先别急着下结论，我们把 -3 放到数轴上看看。',
    analysis: {
      cognitiveLevel: 'understand',
      levelScore: 2,
      understanding: 0.4,
      confusionPoints: [],
      engagement: 0.6,
      emotionalState: 'neutral',
      loadIndex: 0.4,
      loadBasis: 'semantic',
      misconceptions: [{
        conceptKey: '绝对值与相反数混淆',
        hypothesis: '学生误以为绝对值等于去负号，因此 |-3| 与 -3 相同',
        confidence: 75,
        evidence,
        status: 'suspected',
      }],
    },
    knowledge: { currentPoint: '绝对值', points: [{ name: '绝对值', status: 'learning', progress: 40 }] },
    pedagogy: { strategies: ['explain'] },
    control: { isCompletionCandidate: false, shouldTriggerPeer: false },
  };
}

type MockPromptSpec = {
  normalizeOutput: (parsed: unknown, input: TeachingTurnInput) => TeachingTurnOutput;
};

async function runWith(evidence: string): Promise<TeachingTestOutput> {
  mockCallPrompt.mockReset();
  mockCallPrompt.mockImplementation(async (spec: MockPromptSpec) => ({
    success: true,
    output: spec.normalizeOutput(basePayload(evidence), input),
    runtimeEnvelope: null,
    debug: {},
  }));
  const output = await teachingTurnAgentHandler(input);
  return output.internal?.ext?.teaching as TeachingTestOutput;
}

/** 指定学生本轮原话的变体（转述容忍测试用：haystack 不同，证据判定结果不同） */
async function runWithLearner(evidence: string, learnerMessage: string): Promise<TeachingTestOutput> {
  const customInput: TeachingTurnInput = {
    ...input,
    messages: learnerMessage ? [{ role: 'user', content: learnerMessage }] : [],
  };
  mockCallPrompt.mockReset();
  mockCallPrompt.mockImplementation(async (spec: MockPromptSpec) => ({
    success: true,
    output: spec.normalizeOutput(basePayload(evidence), customInput),
    runtimeEnvelope: null,
    debug: {},
  }));
  const output = await teachingTurnAgentHandler(customInput);
  return output.internal?.ext?.teaching as TeachingTestOutput;
}

describe('misconceptions.evidence 逐字核对', () => {
  beforeEach(() => mockCallPrompt.mockReset());

  it('逐字引用学生原话 → 保留', async () => {
    const teaching = await runWith('|-3| 和 -3 是一回事');
    expect(teaching.analysis.misconceptions).toHaveLength(1);
    expect(teaching.analysis.misconceptions[0].evidence).toBe('|-3| 和 -3 是一回事');
  });

  it('模型"修饰过"的引文（不在原话里）→ 整条丢弃', async () => {
    const teaching = await runWith('学生认为绝对值就是把负号去掉');
    expect(teaching.analysis.misconceptions ?? []).toHaveLength(0);
  });

  it('空白/换行差异不影响判定（空白归一后比对）', async () => {
    const teaching = await runWith('我觉得「绝对值」就是把负号去掉');
    expect(teaching.analysis.misconceptions).toHaveLength(1);
  });

  it('evidence 为空 → 丢弃', async () => {
    const teaching = await runWith('');
    expect(teaching.analysis.misconceptions ?? []).toHaveLength(0);
  });
});

describe('isVerbatimEvidence（纯函数）', () => {
  it('逐字片段为真；修饰/改写为假', () => {
    expect(isVerbatimEvidence('|-3| 和 -3 是一回事', STUDENT)).toBe(true);
    expect(isVerbatimEvidence('学生认为绝对值就是去负号', STUDENT)).toBe(false);
    expect(isVerbatimEvidence('', STUDENT)).toBe(false);
    expect(isVerbatimEvidence('原话', '')).toBe(false);
    expect(isVerbatimEvidence('a', STUDENT)).toBe(false);
  });
});

/**
 * 2026-12-05：转述但可定位的证据。
 *
 * 实录形态（台账 455 次「逐字核对未通过」里 449 次全丢的原因之一）：
 *   LM: 客户数从400涨到1000，这假设「获客渠道稳定且转化率高」成立；客单价翻倍，得先证明…
 *   EV: 这假设「获客渠道稳定且转化率高」成立；客单价翻倍，得先证明…
 * 模型掐掉了句首，但引号内那段是逐字原话——这条证据是真的，只是不完整。
 * 旧判据整条丢弃，等于把真证据当编造；新判据保留并标记 paraphrased，台账可查。
 */
describe('转述容忍（≥8 字窗口命中学生原话）', () => {
  const LONG_STUDENT = '客户数从400涨到1000，这假设「获客渠道稳定且转化率高」成立；客单价翻倍，得先证明产品迭代或高价版本被接受。';

  it('掐头的转述 → 可定位，保留并标 evidenceParaphrased', async () => {
    // 模型在真原话前加了自己的概括（「学生误以为」），整段不再逐字包含，但后半段是逐字原话
    const teaching = await runWithLearner(
      '学生误以为：这假设「获客渠道稳定且转化率高」成立；客单价翻倍，得先证明产品迭代或高价版本被接受。',
      LONG_STUDENT,
    );
    const items = teaching.analysis.misconceptions ?? [];
    expect(items).toHaveLength(1);
    expect(items[0].evidenceParaphrased).toBe(true);
  });

  it('整段就是学生原话的后半句 → 逐字命中，不标 paraphrased', async () => {
    const teaching = await runWithLearner(
      '这假设「获客渠道稳定且转化率高」成立；客单价翻倍，得先证明产品迭代或高价版本被接受。',
      LONG_STUDENT,
    );
    const items = teaching.analysis.misconceptions ?? [];
    expect(items).toHaveLength(1);
    expect(items[0].evidenceParaphrased).toBeUndefined();
  });

  it('完全编造的 evidence（无任何 8 字窗口命中）→ 仍然丢弃', async () => {
    const teaching = await runWithLearner('学生把绝对值当成相反数所以总是搞错', LONG_STUDENT);
    expect(teaching.analysis.misconceptions ?? []).toHaveLength(0);
  });

  it('本轮没有学生输入（续讲轮）→ 丢弃（无从核对），不当成编造', async () => {
    const teaching = await runWithLearner('随便编的一段学生原话内容', '');
    expect(teaching.analysis.misconceptions ?? []).toHaveLength(0);
  });
});
