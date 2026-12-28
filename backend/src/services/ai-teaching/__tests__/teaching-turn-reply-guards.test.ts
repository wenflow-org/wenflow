/**
 * 教学回合回复守卫（runTeachingReplyGuards）：钉死 2026-12-06 留存语料回放定下来的口径。
 *
 * 回放范围：prompt_call_logs 里 10-09～12-05 的 27,357 条教学回合产出。每一道语义检测器的
 * 旧实现都在这份语料上误报过（算式 76 次里 75 次、裸选择题 147 次里 146 次、已答不推进
 * 20 次里绝大多数、板面指认 8 次里 7 次）。2026-12-07 起这四类**只打遥测、不再触发重调**；
 * 回复改写硬门（裁决一致性）仍保留。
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

import {
  TEACHING_REPLY_GUARD_HOOKS,
  runTeachingReplyGuards,
  runTeachingReplyGuardsWithTrace,
  type TeachingReplyGuardParams,
} from '../teaching-turn-reply-guards';
import { isCheckpointVerdictTrustedForReplyGate, type CheckpointCodeJudgement, type TeachingCheckpoint } from '../teaching-checkpoint';
import type { TeachingTurnOutput } from '../../../skills/teaching-turn/types';
import { recordDegradation } from '../../../skills/degradation-telemetry';

const affirmingReply = '对，这道答对了——你把基数、比例、天数三项都列进式子了。再看下一题：如果比例改成千分之三，金额怎么变？';

/** 守卫只读 reply；其余字段是 skill 产出的结构化分析，单测不构造 */
function turnOutput(reply: string): TeachingTurnOutput {
  return { reply } as unknown as TeachingTurnOutput;
}

/** 裁决完整形状（passed 不参与硬门判定，保留以锁「判错也照样可信」语义） */
function codeJudgement(passed: boolean, extra: Partial<CheckpointCodeJudgement> = {}): CheckpointCodeJudgement {
  return { judgedBy: 'code', passed, detail: '', ...extra };
}

function buildParams(overrides: Partial<TeachingReplyGuardParams> = {}): TeachingReplyGuardParams {
  return {
    rawTeachingOutput: turnOutput(affirmingReply),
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
    ...overrides,
  } as TeachingReplyGuardParams;
}

const recordedFaults = () =>
  (recordDegradation as jest.Mock).mock.calls.map((call) => String((call[0] as { faultCategory?: unknown }).faultCategory));

const shortAnswer: TeachingCheckpoint = {
  id: 'cp-short',
  type: 'short_answer',
  title: '违约金计算式',
  question: '违约金的计算式由哪三项构成？',
  expectedKeywords: ['基数|合同价', '比例', '天数'],
  conceptName: '写出违约金计算式',
};
const choiceQuestion: TeachingCheckpoint = {
  id: 'cp-choice',
  type: 'single_choice',
  title: '有氧呼吸场所',
  question: '同位素标记的 O₂ 在有氧呼吸哪一步被用掉？',
  options: [{ id: 'A', text: '第二阶段' }, { id: 'B', text: '第三阶段' }],
  correctOptionIds: ['B'],
  conceptName: '由产物反推场所',
};

describe('回复改写硬门只在可信裁决上生效', () => {
  beforeEach(() => { mockExecuteSkill.mockReset(); (recordDegradation as jest.Mock).mockClear(); });

  it('isCheckpointVerdictTrustedForReplyGate：选择题的确定性裁决可信；简答未经模型复核的词面裁决不可信', () => {
    expect(isCheckpointVerdictTrustedForReplyGate(choiceQuestion, codeJudgement(false))).toBe(true);
    expect(isCheckpointVerdictTrustedForReplyGate(shortAnswer, codeJudgement(false))).toBe(true);
    expect(isCheckpointVerdictTrustedForReplyGate(shortAnswer, codeJudgement(false, { reviewedByModel: false }))).toBe(false);
    expect(isCheckpointVerdictTrustedForReplyGate(shortAnswer, codeJudgement(false, { judgedBy: 'model-rubric' }))).toBe(false);
    expect(isCheckpointVerdictTrustedForReplyGate(null, codeJudgement(false))).toBe(false);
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
      rawTeachingOutput: turnOutput(neutralReply),
      submittedCheckpoint: choiceQuestion,
      checkpointJudgement: { judgedBy: 'code', passed: false, detail: '选项集合不一致' },
    }));
    expect(trusted?.reply).not.toBe(neutralReply);
    const untrusted = await runTeachingReplyGuards(buildParams({
      rawTeachingOutput: turnOutput(neutralReply),
      submittedCheckpoint: shortAnswer,
      checkpointJudgement: { judgedBy: 'code', passed: false, detail: '缺少要点：基数/合同价', reviewedByModel: false },
    }));
    expect(untrusted?.reply).toBe(neutralReply);
  });
});

describe('语义检测器只打遥测，不再触发修复重调', () => {
  beforeEach(() => { mockExecuteSkill.mockReset(); (recordDegradation as jest.Mock).mockClear(); });

  it('检测器全部通过 → 无遥测、无重调，原产出原样返回', async () => {
    const raw = turnOutput('你把三项都列进式子了。再往下走一步：比例换成千分之三，金额怎么变？');
    const result = await runTeachingReplyGuards(buildParams({ rawTeachingOutput: raw }));
    expect(mockExecuteSkill).not.toHaveBeenCalled();
    expect(recordedFaults()).toEqual([]);
    expect(result).toBe(raw);
  });

  it('算式：真的算错 → 记 MODEL_ARITHMETIC_MISMATCH，回复不改写', async () => {
    const reply = '配平这一步你自己补回来了。300 + 1800 + 600 = 3000，总量没动。';
    const result = await runTeachingReplyGuards(buildParams({ rawTeachingOutput: turnOutput(reply) }));
    expect(recordedFaults()).toContain('MODEL_ARITHMETIC_MISMATCH');
    expect(result?.reply).toBe(reply);
    expect(mockExecuteSkill).not.toHaveBeenCalled();
  });

  it('算式：连加整条求值等历史误报样本 → 不记账', async () => {
    for (const reply of [
      '对一下数：逐笔七笔加起来 1200+860+1550+980+1240+640+1580=8050，正好等于合计那格。',
      '对，这道答对了。20万×0.05%×5天 = 20万×0.0005×5 = 500元。',
      '63 对了——420 × 0.45 = 189，189 ÷ 3 = 63，两步你都独立走通了。',
    ]) {
      (recordDegradation as jest.Mock).mockClear();
      await runTeachingReplyGuards(buildParams({ rawTeachingOutput: turnOutput(reply) }));
      expect(recordedFaults()).not.toContain('MODEL_ARITHMETIC_MISMATCH');
      expect(mockExecuteSkill).not.toHaveBeenCalled();
    }
  });

  it('裸选择题：正文问「下列哪个」但没随文给选项 → 记 MODEL_QUESTION_UNFURNISHED，回复不改写', async () => {
    const reply = '下列哪一个是正确的判断？';
    const result = await runTeachingReplyGuards(buildParams({ rawTeachingOutput: turnOutput(reply) }));
    expect(recordedFaults()).toContain('MODEL_QUESTION_UNFURNISHED');
    expect(result?.reply).toBe(reply);
    expect(mockExecuteSkill).not.toHaveBeenCalled();
  });

  it('已答不推进：学员答完后原样重复同一问句 → 记 MODEL_QUESTION_REPEATED，回复不改写', async () => {
    const question = '某细胞的有氧呼吸过程中检测到了 CO₂ 释放，但检测不到水生成。它至少进行到了哪个阶段、在哪个场所？';
    const reply = `${question}`;
    const result = await runTeachingReplyGuards(buildParams({
      updatedMessages: [
        { role: 'assistant', content: question, timestamp: '2026-12-06T00:00:00.000Z' },
        { role: 'user', content: '至少进行到第二阶段，场所是线粒体基质。', timestamp: '2026-12-06T00:00:05.000Z' },
      ],
      message: '至少进行到第二阶段，场所是线粒体基质。',
      rawTeachingOutput: turnOutput(reply),
    }));
    expect(recordedFaults()).toContain('MODEL_QUESTION_REPEATED');
    expect(result?.reply).toBe(reply);
    expect(mockExecuteSkill).not.toHaveBeenCalled();
  });

  it('无板面却指认板面/图示 → 记 MODEL_BOARD_REFERENCE_MISMATCH，回复不改写', async () => {
    const reply = '看板上这张图，左右两栏并排摆着了，你自己对一眼。';
    const result = await runTeachingReplyGuards(buildParams({
      board: null,
      rawTeachingOutput: turnOutput(reply),
    }));
    expect(recordedFaults()).toContain('MODEL_BOARD_REFERENCE_MISMATCH');
    expect(result?.reply).toBe(reply);
    expect(mockExecuteSkill).not.toHaveBeenCalled();
  });
});

describe('Teaching 回复守卫统一 Hook 契约与故障隔离', () => {
  it('TEACHING_REPLY_GUARD_HOOKS ID 唯一、全部归属 teaching/afterModel，且观察组全部先于改写组', () => {
    const ids = TEACHING_REPLY_GUARD_HOOKS.map((h) => h.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(TEACHING_REPLY_GUARD_HOOKS.every((h) => h.stage === 'teaching' && h.phase === 'afterModel')).toBe(true);
    const maxObserve = Math.max(...TEACHING_REPLY_GUARD_HOOKS.filter((h) => h.role === 'observe').map((h) => h.priority));
    const minRewrite = Math.min(...TEACHING_REPLY_GUARD_HOOKS.filter((h) => h.role === 'rewrite').map((h) => h.priority));
    expect(maxObserve).toBeLessThan(minRewrite);
  });

  it('单条 Hook 抛错被 failMode=open 隔离，不影响后续守卫执行', async () => {
    const hooks = [
      {
        id: 'teaching.reply.broken-observer',
        stage: 'teaching' as const,
        phase: 'afterModel' as const,
        role: 'observe' as const,
        priority: 1,
        failMode: 'open' as const,
        run: () => {
          throw new Error('unexpected guard error');
        },
      },
      ...TEACHING_REPLY_GUARD_HOOKS,
    ];
    const { output, traces } = await runTeachingReplyGuardsWithTrace(
      buildParams({
        submittedCheckpoint: choiceQuestion,
        checkpointJudgement: { judgedBy: 'code', passed: false, detail: '选项集合不一致' },
      }),
      hooks,
    );
    expect(traces[0]).toMatchObject({ id: 'teaching.reply.broken-observer', action: 'error' });
    expect(output?.reply).not.toContain('答对了');
  });
});