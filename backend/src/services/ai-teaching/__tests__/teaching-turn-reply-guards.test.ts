/**
 * 教学回合回复守卫（runTeachingReplyGuards）：钉死 2026-12-06 用留存语料回放定下来的几条口径。
 *
 * 回放范围：prompt_call_logs 里 10-09～12-05 的 27,357 条教学回合产出。每一道检测器的旧实现都在这份语料上
 * 误报过（算式复算 76 次里 75 次、裸选择题 147 次里 146 次），误报的代价是白花一轮重调、回复被「修」坏。
 * 下面用例的样本都取自这份语料。
 */
const mockExecuteSkill = jest.fn();

jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../skills', () => ({ executeSkill: (...args: unknown[]) => mockExecuteSkill(...args) }));
jest.mock('../../../skills/teaching-turn', () => ({ teachingTurnAgentDefinition: { id: 'skill:teaching-turn' } }));
jest.mock('../../../skills/degradation-telemetry', () => ({
  recordDegradation: jest.fn(),
  degradationCause: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));
jest.mock('../teaching-turn-shared', () => ({ extractTeachingOutput: (result: any) => result?.output }));
jest.mock('../teaching-classroom-flow', () => ({
  withTimeoutSignal: (run: (signal: AbortSignal) => Promise<unknown>) => run(new AbortController().signal),
}));
jest.mock('../teaching-turn-preparation', () => ({
  ARITHMETIC_REPAIR_BUDGET_MS: 120_000,
  ARITHMETIC_REPAIR_TIMEOUT_MS: 30_000,
}));

import { runTeachingReplyGuards, type TeachingReplyGuardParams } from '../teaching-turn-reply-guards';
import { isCheckpointVerdictTrustedForReplyGate } from '../teaching-checkpoint';
import { recordDegradation } from '../../../skills/degradation-telemetry';

const affirmingReply = '对，这道答对了——你把基数、比例、天数三项都列进式子了。再看下一题：如果比例改成千分之三，金额怎么变？';

function buildParams(overrides: Partial<TeachingReplyGuardParams> = {}): TeachingReplyGuardParams {
  return {
    rawTeachingOutput: { reply: affirmingReply },
    turnInput: { scenario: {} },
    turnStartedAt: Date.now(),
    session: { id: 'session-1', userId: 'user-1', taskId: 'task-1', teachingState: '{}' },
    context: { userId: 'user-1', taskId: 'task-1' },
    board: null,
    boardForTurn: null,
    updatedMessages: [],
    message: '我的答案：20万×0.05%×5天 = 500元',
    submittedCheckpoint: null,
    checkpointJudgement: undefined,
    exitTicketTurn: { graded: false },
    exitTicketVerdict: null,
    previousTeachingState: {},
    ...overrides,
  } as unknown as TeachingReplyGuardParams;
}

const recordedFaults = () =>
  (recordDegradation as jest.Mock).mock.calls.map((call) => String((call[0] as { faultCategory?: unknown }).faultCategory));

const shortAnswer = {
  id: 'cp-short',
  type: 'short_answer',
  question: '违约金的计算式由哪三项构成？',
  expectedKeywords: ['基数|合同价', '比例', '天数'],
  conceptName: '写出违约金计算式',
};
const choiceQuestion = {
  id: 'cp-choice',
  type: 'single_choice',
  question: '同位素标记的 O₂ 在有氧呼吸哪一步被用掉？',
  options: [{ id: 'A', text: '第二阶段' }, { id: 'B', text: '第三阶段' }],
  correctOptionIds: ['B'],
  conceptName: '由产物反推场所',
};

describe('回复改写硬门只在可信裁决上生效', () => {
  beforeEach(() => { mockExecuteSkill.mockReset(); (recordDegradation as jest.Mock).mockClear(); });

  it('isCheckpointVerdictTrustedForReplyGate：选择题的确定性裁决可信；简答未经模型复核的词面裁决不可信', () => {
    expect(isCheckpointVerdictTrustedForReplyGate(choiceQuestion, { judgedBy: 'code', passed: false })).toBe(true);
    expect(isCheckpointVerdictTrustedForReplyGate(shortAnswer, { judgedBy: 'code', passed: false })).toBe(true);
    expect(isCheckpointVerdictTrustedForReplyGate(shortAnswer, { judgedBy: 'code', passed: false, reviewedByModel: false })).toBe(false);
    expect(isCheckpointVerdictTrustedForReplyGate(shortAnswer, { judgedBy: 'model-rubric', passed: false })).toBe(false);
    expect(isCheckpointVerdictTrustedForReplyGate(null, { judgedBy: 'code', passed: false })).toBe(false);
    expect(isCheckpointVerdictTrustedForReplyGate(shortAnswer, null)).toBe(false);
  });

  it('简答裁决未经模型复核（复核缺席，只剩关键词词面）→ 不拿它改写老师的口吻', async () => {
    const result = await runTeachingReplyGuards(buildParams({
      submittedCheckpoint: shortAnswer,
      checkpointJudgement: { judgedBy: 'code', passed: false, detail: '缺少要点：基数/合同价', reviewedByModel: false },
    }));
    expect(result?.reply).toBe(affirmingReply);
    expect(recordedFaults()).not.toContain('MODEL_AFFIRMATION_MISMATCH');
    expect(recordedFaults()).not.toContain('MODEL_OUTPUT_REWRITTEN');
    expect(mockExecuteSkill).not.toHaveBeenCalled();
  });

  it('选择题的确定性裁决判错 → 肯定语照旧剥离（护栏本身保留）', async () => {
    const result = await runTeachingReplyGuards(buildParams({
      submittedCheckpoint: choiceQuestion,
      checkpointJudgement: { judgedBy: 'code', passed: false, detail: '选项集合不一致' },
    }));
    expect(result?.reply).not.toBe(affirmingReply);
    expect(result?.reply).not.toContain('答对了');
    expect(recordedFaults()).toContain('MODEL_AFFIRMATION_MISMATCH');
  });

  it('反馈首句没给裁决：可信裁决补一句，不可信裁决不补', async () => {
    const neutralReply = '你选的是第二阶段。我们来看看 [H] 是在哪一步被用掉的。';
    const trusted = await runTeachingReplyGuards(buildParams({
      rawTeachingOutput: { reply: neutralReply },
      submittedCheckpoint: choiceQuestion,
      checkpointJudgement: { judgedBy: 'code', passed: false, detail: '选项集合不一致' },
    }));
    expect(trusted?.reply).not.toBe(neutralReply);
    const untrusted = await runTeachingReplyGuards(buildParams({
      rawTeachingOutput: { reply: neutralReply },
      submittedCheckpoint: shortAnswer,
      checkpointJudgement: { judgedBy: 'code', passed: false, detail: '缺少要点：基数/合同价', reviewedByModel: false },
    }));
    expect(untrusted?.reply).toBe(neutralReply);
  });
});

describe('#84 后续回合肯定语护栏默认关闭', () => {
  const followupReply = '对，这道答对了——CO₂ 在第二阶段从线粒体基质出来了。再看第三阶段：[H] 和 O₂ 在哪里结合？';
  const failedOnce = { checkpointHistory: [{ conceptName: '由产物反推场所', judgedBy: 'code', passed: false }] };

  beforeEach(() => { mockExecuteSkill.mockReset(); (recordDegradation as jest.Mock).mockClear(); });

  it('缺省不启用：后续回合的肯定语原样保留（17 天 45 次命中无一真命中）', async () => {
    const result = await runTeachingReplyGuards(buildParams({
      rawTeachingOutput: { reply: followupReply, knowledge: { currentPoint: '由产物反推场所' } },
      previousTeachingState: failedOnce,
    }));
    expect(result?.reply).toBe(followupReply);
    expect(recordedFaults()).not.toContain('MODEL_AFFIRMATION_AFTER_FAILED_CHECKPOINT');
  });

  it('显式开启（#85 双臂 B 臂）→ 命中失败概念时照旧剥离', async () => {
    const result = await runTeachingReplyGuards(buildParams({
      rawTeachingOutput: { reply: followupReply, knowledge: { currentPoint: '由产物反推场所' } },
      previousTeachingState: failedOnce,
      failedConceptFollowupGuard: true,
    }));
    expect(result?.reply).not.toContain('答对了');
    expect(recordedFaults()).toContain('MODEL_AFFIRMATION_AFTER_FAILED_CHECKPOINT');
  });

  it('显式开启时也不碰带本回合裁决的回合（答对答错都由提交轮硬门负责）', async () => {
    // 实录：09:59:22 判错「A. 丙酮酸」→ 09:59:32 学生改答「C. 水」判对，肯定语却被这道护栏剥掉
    const result = await runTeachingReplyGuards(buildParams({
      rawTeachingOutput: { reply: followupReply, knowledge: { currentPoint: '由产物反推场所' } },
      previousTeachingState: failedOnce,
      submittedCheckpoint: choiceQuestion,
      checkpointJudgement: { judgedBy: 'code', passed: true, detail: '选项集合一致' },
      failedConceptFollowupGuard: true,
    }));
    expect(result?.reply).toBe(followupReply);
    expect(recordedFaults()).not.toContain('MODEL_AFFIRMATION_AFTER_FAILED_CHECKPOINT');
  });
});

describe('各检测器的真实误报样本不再触发修复重调', () => {
  beforeEach(() => { mockExecuteSkill.mockReset(); (recordDegradation as jest.Mock).mockClear(); });

  it('检测器全部通过 → 不重调，原产出原样返回', async () => {
    const raw = { reply: '你把三项都列进式子了。再往下走一步：比例换成千分之三，金额怎么变？' };
    const result = await runTeachingReplyGuards(buildParams({ rawTeachingOutput: raw }));
    expect(mockExecuteSkill).not.toHaveBeenCalled();
    expect(result).toBe(raw);
  });

  it('算式：连加整条求值（11-30 11:14:45 被截成「640+1580=8050」）、带单位式子的尾巴（11-20 02:16:25）', async () => {
    for (const reply of [
      '对一下数：逐笔七笔加起来 1200+860+1550+980+1240+640+1580=8050，正好等于合计那格。',
      '对，这道答对了。20万×0.05%×5天 = 20万×0.0005×5 = 500元。',
      '63 对了——420 × 0.45 = 189，189 ÷ 3 = 63，两步你都独立走通了。',
    ]) {
      mockExecuteSkill.mockClear();
      await runTeachingReplyGuards(buildParams({ rawTeachingOutput: { reply } }));
      expect(mockExecuteSkill).not.toHaveBeenCalled();
    }
  });

  it('算式：真的算错（全语料里唯一的一次）仍然重调并采纳修正', async () => {
    mockExecuteSkill.mockResolvedValue({ success: true, output: { reply: '配平这一步你自己补回来了。300 + 1800 + 600 = 2700，总量没动。' } });
    const params = buildParams({ rawTeachingOutput: { reply: '配平这一步你自己补回来了。300 + 1800 + 600 = 3000，总量没动。' } });
    const result = await runTeachingReplyGuards(params);
    expect(mockExecuteSkill).toHaveBeenCalledTimes(1);
    expect((params.turnInput.scenario as Record<string, unknown>).repairInstruction).toContain('算式有误');
    expect(result?.reply).toContain('2700');
  });

  it('裸选择题：选项已随文给出（10-11 02:27:35）、A./B. 分行（10-21 00:24:04）、清单（11-26 09:36:51）', async () => {
    for (const reply of [
      '咱们换个更松的问法：当时你手里拿着乐高，心里最强烈的感受是「忘了时间在流逝」，还是「只想再拼一块」？选一个你更有感觉的。',
      'A. 留着，先戒酒观察一到两个月再复查\nB. 不留，尽快安排复查\n\n选一个，并说一句你凭什么这么定。',
      '先猜一个：CO₂ 是这三行里哪一行放出来的？\n- 第二阶段 丙酮酸分解\n- 第三阶段 氧化磷酸化\n猜错没关系，凭直觉先选一个。',
      '这几个方案里，从中选一个你认为最稳的。',
    ]) {
      mockExecuteSkill.mockClear();
      await runTeachingReplyGuards(buildParams({ rawTeachingOutput: { reply } }));
      expect(mockExecuteSkill).not.toHaveBeenCalled();
    }
  });

  it('已答不推进：接住作答后再出同型新题（11-26 00:01:44）不算重复问句', async () => {
    await runTeachingReplyGuards(buildParams({
      updatedMessages: [
        { role: 'assistant', content: '来一道新的，用这个判据自己走一遍：某细胞的有氧呼吸过程中检测到了 CO₂ 释放，但检测不到水生成。它至少进行到了哪个阶段、在哪个场所？' },
        { role: 'user', content: '检测到 CO2 说明第二阶段发生了；检测不到水说明第三阶段没发生。所以至少进行到了第二阶段，场所是线粒体基质。' },
      ],
      message: '检测到 CO2 说明第二阶段发生了；检测不到水说明第三阶段没发生。',
      rawTeachingOutput: {
        reply: '对，这道答对了——CO₂ 释放把第二阶段钉在线粒体基质。再验一次，换个对象：某细胞的有氧呼吸过程中检测到了 [H]，但检测不到 CO₂ 释放。它至少进行到了哪个阶段、在哪个场所？',
        control: { checkpoint: { id: 'cp-next', type: 'single_choice', question: '某细胞的有氧呼吸过程中检测到了 [H]，但检测不到 CO₂ 释放。据此判断…', options: [{ id: 'A', text: '只进行到第一阶段' }, { id: 'B', text: '至少进行到第二阶段' }] } },
      },
    }));
    expect(mockExecuteSkill).not.toHaveBeenCalled();
  });

  it('「简答缺 expectedKeywords」不再补键重调、不再丢题（阶段协议后 4 次全是白花一轮）', async () => {
    const raw = {
      reply: '那就换个新场景验一下这个口径：如果合同没写逾期比例，拖了十天后你该按哪条主张？',
      control: { checkpoint: { id: 'cp-nokey', type: 'short_answer', question: '如果合同没写逾期比例，拖了十天后你该按哪条主张？', expectedKeywords: [] } },
    };
    const result = await runTeachingReplyGuards(buildParams({ rawTeachingOutput: raw }));
    expect(mockExecuteSkill).not.toHaveBeenCalled();
    expect((result as { control?: { checkpoint?: { id?: string } } }).control?.checkpoint?.id).toBe('cp-nokey');
  });

  it('板面指认：矩阵格内的原文是板面文本（11-26 11:45:44 被判「板面上找不到」）', async () => {
    const spec = {
      rowLabels: ['家长原话', '① 写作业慢'],
      colLabels: ['可控—不可控'],
      cells: [{ r: 0, c: 0, t: '不肯用力', tone: 'key' }, { r: 1, c: 0, t: '卡在哪一步未查明', tone: 'hit' }],
    };
    await runTeachingReplyGuards(buildParams({
      board: { figure: { kind: 'matrix', maskedSpec: spec, fullSpec: spec } },
      rawTeachingOutput: {
        reply: '再看「可控—不可控」：家长原话那格写「不肯用力」，等于说孩子随时能拧过来；可①那格是「卡在哪一步未查明」。',
      },
    }));
    expect(mockExecuteSkill).not.toHaveBeenCalled();
  });
});
