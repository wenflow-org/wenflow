/**
 * 检查点**代码裁决**（独立传感器）与答案键剥离。
 *
 * 背景（审计 §7 P1-1 / §5.3）：此前 `passed` 由 `completionReady || 当前点已判 mastered` 反推——
 * 答案是模型自己的判断，于是"检查点通过率"与"模型认为学习者懂不懂"是同一条序列（自证回路）。
 * 有了答案键，对错由代码判定，才是可用于闭环控制的独立观测量。
 */
import { judgeCheckpointAnswer, stripCheckpointAnswerKeys, checkpointForMessageResult, inheritTeachingState } from '../AITeachingCoordinator';
import { getPendingCheckpoint, normalizeCheckpointShape } from '../teaching-checkpoint';

describe('normalizeCheckpointShape：简答带选项的混合形状', () => {
  const options = [
    { id: 'A', text: 'I am waiting for the server specs' },
    { id: 'B', text: 'I am waiting on the server specs' },
  ];

  it('short_answer + 选项 + 单答案键 → single_choice', () => {
    expect(normalizeCheckpointShape({
      type: 'short_answer',
      options,
      correctOptionIds: ['B'],
      expectedKeywords: ['resolve', 'request'],
    }).type).toBe('single_choice');
  });

  it('short_answer + 选项 + 多答案键 → multi_choice', () => {
    expect(normalizeCheckpointShape({
      type: 'short_answer',
      options,
      correctOptionIds: ['A', 'B'],
    }).type).toBe('multi_choice');
  });

  it('归一后的混合题按选项答案键判分（不再走空 answerText 的简答分支）', () => {
    const mixed = {
      type: 'short_answer' as const,
      question: 'I am ______ on the server specs',
      options,
      correctOptionIds: ['B'],
      expectedKeywords: ['resolve', 'request'],
    };
    expect(judgeCheckpointAnswer(mixed, { selectedOptionIds: ['B'] }))
      .toMatchObject({ judgedBy: 'code', passed: true });
    expect(judgeCheckpointAnswer(mixed, { selectedOptionIds: ['A'] }))
      .toMatchObject({ judgedBy: 'code', passed: false });
  });

  it('无选项的简答保持原样', () => {
    const short = { type: 'short_answer' as const, expectedKeywords: ['事实'] };
    expect(normalizeCheckpointShape(short)).toBe(short);
  });

  it('读取待答检查点时同样归一，旧会话里的混合形状也能恢复', () => {
    const pending = getPendingCheckpoint({
      pendingCheckpoint: {
        id: 'cp-old',
        type: 'short_answer',
        title: '旧题',
        question: '旧题',
        options,
        correctOptionIds: ['B'],
      },
    });
    expect(pending?.type).toBe('single_choice');
  });
});

describe('judgeCheckpointAnswer：选择题按答案键做集合比对', () => {
  const single = { type: 'single_choice' as const, correctOptionIds: ['B'] };

  it('单选：恰好选中正确项 → 通过', () => {
    expect(judgeCheckpointAnswer(single, { selectedOptionIds: ['B'] })).toMatchObject({ judgedBy: 'code', passed: true });
  });

  it('单选：选错 → 不通过（并给出可复核的 detail）', () => {
    const judgement = judgeCheckpointAnswer(single, { selectedOptionIds: ['A'] });
    expect(judgement).toMatchObject({ judgedBy: 'code', passed: false });
    expect(judgement!.detail).toContain('B');
  });

  it('多选：集合相等才通过（多选/少选/错选都不通过）', () => {
    const multi = { type: 'multi_choice' as const, correctOptionIds: ['A', 'C'] };
    expect(judgeCheckpointAnswer(multi, { selectedOptionIds: ['C', 'A'] })).toMatchObject({ passed: true });
    expect(judgeCheckpointAnswer(multi, { selectedOptionIds: ['A'] })).toMatchObject({ passed: false });
    expect(judgeCheckpointAnswer(multi, { selectedOptionIds: ['A', 'B', 'C'] })).toMatchObject({ passed: false });
  });

  it('大小写/空白容错（id 归一化）', () => {
    expect(judgeCheckpointAnswer(single, { selectedOptionIds: [' b '] })).toMatchObject({ passed: true });
  });

  it('选择题没有答案键 → 返回 null（不假装独立，交由调用方标 judgedBy=model-reference）', () => {
    expect(judgeCheckpointAnswer({ type: 'single_choice' }, { selectedOptionIds: ['B'] })).toBeNull();
  });

  it('简答没有答案键 → 仍返回结构占位（2026-12-07 起由语义复核按题干判，不再落成 null）', () => {
    expect(judgeCheckpointAnswer({ type: 'short_answer' }, { answerText: '随便' }))
      .toMatchObject({ judgedBy: 'code', keywordMatchDisabled: true });
  });
});

describe('judgeCheckpointAnswer：简答字面匹配已停用（2026-12-07）', () => {
  const short = { type: 'short_answer' as const, expectedKeywords: ['事实', '数据', '类比'] };

  /**
   * 字面要点匹配是「用代码关键词判简答」的历史遗产，两轮真人测试的病根都在它：
   * 焦点词出现在 reply 里 → 照抄即可送分；要点多塞延伸结论 → 答全所问也判负。
   * 现在 expectedKeywords 收窄为「考察焦点」，只喂给主模型 rubric，这里只返回结构占位。
   */
  it('不再按词面判通过：即使要点全中，也只返回「待语义复核」占位', () => {
    const judgement = judgeCheckpointAnswer(short, { answerText: '论据分三类：事实、数据，还有类比。' });
    expect(judgement).toMatchObject({ judgedBy: 'code', keywordMatchDisabled: true });
    // 关键：不能因为「词面全命中了」就给出 passed=true 的假独立证据
    expect(judgement!.detail).toContain('语义复核');
  });

  it('不再按词面判负：要点没出现也不构成答错', () => {
    const judgement = judgeCheckpointAnswer(short, { answerText: '有事实和数据。' });
    expect(judgement).toMatchObject({ judgedBy: 'code', keywordMatchDisabled: true });
    expect(judgement!.detail).not.toContain('缺少要点');
  });

  it('无要点同样返回占位（交给语义复核按题干判，不再落成 null → model-reference）', () => {
    expect(judgeCheckpointAnswer({ type: 'short_answer' }, { answerText: '我觉得是这样' }))
      .toMatchObject({ judgedBy: 'code', keywordMatchDisabled: true });
  });

  it('选择题不受影响：仍是确定性集合比对', () => {
    const choice = {
      type: 'single_choice' as const,
      options: [{ id: 'A', text: '甲' }, { id: 'B', text: '乙' }],
      correctOptionIds: ['B'],
    };
    expect(judgeCheckpointAnswer(choice, { selectedOptionIds: ['B'] }))
      .toMatchObject({ judgedBy: 'code', passed: true });
    expect(judgeCheckpointAnswer(choice, { selectedOptionIds: ['A'] }))
      .toMatchObject({ judgedBy: 'code', passed: false });
  });
});

describe('stripCheckpointAnswerKeys：答案键绝不下发', () => {
  const state = {
    pendingCheckpoint: { id: 'cp1', question: 'Q', correctOptionIds: ['B'], expectedKeywords: ['事实'] },
    sessionArtifacts: { pendingCheckpoint: { id: 'cp1', correctOptionIds: ['B'] }, other: 1 },
    checkpointHistory: [
      {
        checkpointId: 'cp0',
        question: '历史题',
        options: [{ id: 'A', text: '选项 A' }, { id: 'B', text: '选项 B' }],
        selectedOptionIds: ['B'],
        correctOptionIds: ['B'],
        passed: true,
      },
    ],
    other: 'kept',
  };

  it('剥离 pendingCheckpoint（含 sessionArtifacts 里的一份），其余字段不动', () => {
    const safe = stripCheckpointAnswerKeys(state)!;
    expect(safe.pendingCheckpoint).toEqual({ id: 'cp1', question: 'Q' });
    expect(safe.sessionArtifacts.pendingCheckpoint).toEqual({ id: 'cp1' });
    expect(safe.sessionArtifacts.other).toBe(1);
    expect(safe.other).toBe('kept');
  });

  it('checkpointHistory 也剥离答案键，但保留选项与学员选择（课后报告需要）', () => {
    const safe = stripCheckpointAnswerKeys(state)!;
    expect(safe.checkpointHistory[0]).toEqual({
      checkpointId: 'cp0',
      question: '历史题',
      options: [{ id: 'A', text: '选项 A' }, { id: 'B', text: '选项 B' }],
      selectedOptionIds: ['B'],
      passed: true,
    });
    expect(safe.checkpointHistory[0].correctOptionIds).toBeUndefined();
  });

  it('不修改原对象（纯函数）', () => {
    stripCheckpointAnswerKeys(state);
    expect(state.pendingCheckpoint.correctOptionIds).toEqual(['B']);
    expect(state.checkpointHistory[0].correctOptionIds).toEqual(['B']);
  });

  it('空/非对象输入原样返回', () => {
    expect(stripCheckpointAnswerKeys(null)).toBeNull();
    expect(stripCheckpointAnswerKeys(undefined)).toBeUndefined();
  });
});

/**
 * #240：`/detail` 的 `state.lastRuntimeEnvelope.artifact.control.checkpoint` 整份未剥。
 * 写侧把**模型原始输出**存进 `teachingState.lastRuntimeEnvelope`（teaching-turn-engine.ts:1316），
 * 而答案键白名单只覆盖了 pendingCheckpoint / checkpointHistory / sessionArtifacts 三处。
 * 下面的 fixture 就是真实行的形状（dev.db 三会话实测：pending 已剥、env 仍为 ["B"]）。
 */
describe('stripCheckpointAnswerKeys：结构无关剥离（#240 泄漏回归）', () => {
  interface OptionShape { id: string; text: string }
  /** 检查点（含答案键）在状态树里出现处的通用形状。 */
  type CheckpointShape = Record<string, unknown> & {
    id?: string;
    question?: string;
    options?: OptionShape[];
    hint?: string;
    correctOptionIds?: string[];
    expectedKeywords?: string[];
  };
  interface HistoryShape extends CheckpointShape {
    checkpointId?: string;
    selectedOptionIds?: string[];
    submittedOptionIds?: string[];
    passed?: boolean;
    skipped?: boolean;
  }
  interface EnvelopeShape {
    businessState: { phase: string; isTerminal: boolean };
    artifact: { control: { checkpoint: CheckpointShape } & CheckpointShape; reply: string };
  }
  interface LeakedStateShape extends Record<string, unknown> {
    pendingCheckpoint: CheckpointShape;
    checkpointHistory: HistoryShape[];
    sessionArtifacts: { pendingCheckpoint: CheckpointShape; other: number };
    lastRuntimeEnvelope: EnvelopeShape;
    lastPeerRuntimeEnvelope: { artifact: { control: { checkpoint: CheckpointShape } } };
    lastBusinessPhase: string;
  }

  const checkpoint: CheckpointShape = {
    id: 'cp1',
    question: '执行 a = 5、b = 2.5、c = "3" 后…',
    options: [{ id: 'A', text: '选项 A' }, { id: 'B', text: '选项 B' }],
    correctOptionIds: ['B'],
    expectedKeywords: ['值本身的写法'],
    hint: '看值本身的写法…',
  };

  const runtimeEnvelope: EnvelopeShape = {
    businessState: { phase: 'in-progress', isTerminal: false },
    artifact: { control: { checkpoint }, reply: '老师回复' },
  };

  const leakedState: LeakedStateShape = {
    pendingCheckpoint: { ...checkpoint },
    checkpointHistory: [
      {
        checkpointId: 'cp0',
        question: '历史题',
        options: [{ id: 'A', text: '选项 A' }, { id: 'B', text: '选项 B' }],
        selectedOptionIds: ['B'],
        submittedOptionIds: ['B'],
        correctOptionIds: ['B'],
        expectedKeywords: ['旧要点'],
        passed: true,
        skipped: false,
      },
    ],
    sessionArtifacts: { pendingCheckpoint: { ...checkpoint }, other: 1 },
    lastRuntimeEnvelope: runtimeEnvelope,
    lastPeerRuntimeEnvelope: { artifact: { control: { checkpoint: { ...checkpoint } } } },
    lastBusinessPhase: 'in-progress',
  };

  /** 穷举式断言：整棵 JSON 里不得残留答案键名（不受路径白名单影响）。 */
  const countAnswerKeys = (value: unknown): number => {
    const text = JSON.stringify(value);
    return (text.match(/correctOptionIds|expectedKeywords/g) || []).length;
  };

  it('lastRuntimeEnvelope.artifact.control.checkpoint 也剥离（#240 主路径）', () => {
    const safe = stripCheckpointAnswerKeys(leakedState);
    const envCheckpoint = safe.lastRuntimeEnvelope.artifact.control.checkpoint;
    expect(envCheckpoint.question).toBe(checkpoint.question);
    expect(envCheckpoint.options).toEqual(checkpoint.options);
    expect(envCheckpoint).not.toHaveProperty('correctOptionIds');
    expect(envCheckpoint).not.toHaveProperty('expectedKeywords');
  });

  it('穷举式：剥离后整棵树里 correctOptionIds / expectedKeywords 出现次数为 0', () => {
    expect(countAnswerKeys(leakedState)).toBeGreaterThan(0);
    expect(countAnswerKeys(stripCheckpointAnswerKeys(leakedState))).toBe(0);
  });

  it('json 序列化后全量 grep 也为 0（含嵌套 envelope、历史、消息）', () => {
    const detailPayload = stripCheckpointAnswerKeys({
      state: leakedState,
      messages: [
        {
          role: 'assistant',
          content: '作答吧',
          // 存量行：promptDebug 停写前的历史调试信封（dev.db 84 条 payload / 10 会话实测）
          promptDebug: { normalizedOutput: { control: { checkpoint: { ...checkpoint } } } },
        },
      ],
    });
    const text = JSON.stringify(detailPayload);
    expect(text).not.toMatch(/correctOptionIds/);
    expect(text).not.toMatch(/expectedKeywords/);
  });

  it('只删答案键：学员作答、对错、选项、题面全部保留（评估页回放依赖）', () => {
    const safe = stripCheckpointAnswerKeys(leakedState);
    expect(safe.checkpointHistory[0]).toEqual({
      checkpointId: 'cp0',
      question: '历史题',
      options: [{ id: 'A', text: '选项 A' }, { id: 'B', text: '选项 B' }],
      selectedOptionIds: ['B'],
      submittedOptionIds: ['B'],
      passed: true,
      skipped: false,
    });
    expect(safe.pendingCheckpoint).toEqual({
      id: 'cp1',
      question: checkpoint.question,
      options: checkpoint.options,
      hint: checkpoint.hint,
    });
    // envelope 里与答案无关的字段原样保留
    expect(safe.lastRuntimeEnvelope.businessState).toEqual(runtimeEnvelope.businessState);
    expect(safe.lastRuntimeEnvelope.artifact.reply).toBe('老师回复');
  });

  it('纯函数：入参不被修改', () => {
    stripCheckpointAnswerKeys(leakedState);
    expect(leakedState.pendingCheckpoint.correctOptionIds).toEqual(['B']);
    expect(leakedState.lastRuntimeEnvelope.artifact.control.checkpoint.correctOptionIds).toEqual(['B']);
  });

  /**
   * 真实库里还有两种形状，递归实现天然覆盖、白名单不覆盖——锁住它们，
   * 防止将来有人把递归改回路径白名单而这条用例抓不住：
   *  - `sessionArtifacts.pendingCheckpoint` 独立存在（顶层 pending 已消费，简答题带 expectedKeywords）；
   *  - 历史行的 `attempts` 里嵌着当时出题用的检查点快照。
   */
  it('独立存在的 sessionArtifacts.pendingCheckpoint（顶层已消费）也剥离', () => {
    const shortAnswer = {
      id: 'cp-short',
      type: 'short_answer',
      question: '说说你判断的依据',
      expectedKeywords: ['\\d{1,2}', '因为'],
    };
    const safe: Record<string, any> = stripCheckpointAnswerKeys({
      // 顶层 pending 已被消费 → 不存在
      sessionArtifacts: { pendingCheckpoint: shortAnswer },
    });
    expect(safe.sessionArtifacts.pendingCheckpoint).toEqual({
      id: 'cp-short',
      type: 'short_answer',
      question: '说说你判断的依据',
    });
  });

  it('历史行 attempts 里嵌的检查点快照也剥离', () => {
    const safe: Record<string, any> = stripCheckpointAnswerKeys({
      checkpointHistory: [
        {
          checkpointId: 'cp-0',
          question: '历史题',
          selectedOptionIds: ['B'],
          passed: false,
          attempts: [{ at: '2026-10-01T10:00:00.000Z', checkpoint: { ...checkpoint } }],
        },
      ],
    });
    expect(safe.checkpointHistory[0].attempts[0].checkpoint).not.toHaveProperty('correctOptionIds');
    // attempts 本身（作答次数与时间）保留
    expect(safe.checkpointHistory[0].attempts[0].at).toBe('2026-10-01T10:00:00.000Z');
  });
});

describe('checkpointForMessageResult：消息响应出口也剥离答案键（18 号报告 N1）', () => {
  it('顶层 pendingCheckpoint 带答案键时，下发版本不含 correctOptionIds/expectedKeywords', () => {
    const out = checkpointForMessageResult({
      pendingCheckpoint: { id: 'cp1', question: 'Q', type: 'single_choice', correctOptionIds: ['B'], expectedKeywords: ['事实'] },
    });
    expect(out).toEqual({ id: 'cp1', question: 'Q', type: 'single_choice' });
    expect(out).not.toHaveProperty('correctOptionIds');
    expect(out).not.toHaveProperty('expectedKeywords');
  });

  it('只在 sessionArtifacts 里存了一份时同样剥离', () => {
    const out = checkpointForMessageResult({
      sessionArtifacts: { pendingCheckpoint: { id: 'cp2', correctOptionIds: ['A'] } },
    });
    expect(out).toEqual({ id: 'cp2' });
  });

  it('无检查点 → null', () => {
    expect(checkpointForMessageResult(null)).toBeNull();
    expect(checkpointForMessageResult({})).toBeNull();
  });
});

describe('inheritTeachingState：跨回合继承顶层状态（18 号报告 N2）', () => {
  it('继承上一回合的 pendingCheckpoint / lastCheckpointTurn / checkpointHistory', () => {
    const prev = {
      pendingCheckpoint: { id: 'cp1', correctOptionIds: ['B'] },
      lastCheckpointTurn: 5,
      checkpointHistory: [{ checkpointId: 'cp0', passed: true }],
      lss: 3,
    };
    const next = inheritTeachingState(prev, { lss: 4, analysis: { understanding: 0.7 } });

    expect(next.pendingCheckpoint).toEqual({ id: 'cp1', correctOptionIds: ['B'] });
    expect(next.lastCheckpointTurn).toBe(5);
    expect(next.checkpointHistory).toHaveLength(1);
    // 本回合字段覆盖旧值
    expect(next.lss).toBe(4);
    expect(next.analysis).toEqual({ understanding: 0.7 });
  });

  it('无上一回合状态时等价于本回合字段', () => {
    expect(inheritTeachingState(null, { a: 1 })).toEqual({ a: 1 });
    expect(inheritTeachingState(undefined, { a: 1 })).toEqual({ a: 1 });
  });
});
/* ───────────── 简答分级判分（2026-11-08）───────────── */

import {
  resolveCheckpointJudgement,
  judgeShortAnswerByDecisionModel,
  buildCheckpointCodeArbitration,
} from '../teaching-checkpoint';
import { recordDegradation } from '../../../skills/degradation-telemetry';

jest.mock('../../../skills/degradation-telemetry', () => ({
  __esModule: true,
  recordDegradation: jest.fn(),
  degradationCause: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

const shortAnswerCheckpoint = {
  type: 'short_answer' as const,
  question: '为什么「手动」这个词不适合当判分要点？',
  expectedKeywords: ['重新|再来一次', '手动|人工'],
};

describe('resolveCheckpointJudgement：简答分级判分', () => {
  /**
   * 2026-12-07 真人测试定案：简答判分撤出 27B 决策模型，默认入口只走主对话模型单任务 rubric。
   * 起因：决策模型把「答全了因果、只是没顺带说延伸结论」判成 missing_points（p=68.6%），
   * 与老师当场给的肯定直接打架。撤出后判分不再受 DECISION_* 配置影响。
   */
  it('默认入口不走决策模型：只调用 rubric 复核，且调用 legacy 判分器时不抛错', async () => {
    const judgeCall = jest.fn().mockResolvedValue('{"passed": true, "reason": "覆盖要点"}');
    const base = { judgedBy: 'code' as const, passed: false, detail: '缺少要点' };
    const result = await resolveCheckpointJudgement(
      shortAnswerCheckpoint,
      { answerText: '得重新做一遍，别手动复制' },
      base,
      judgeCall,
    );
    expect(judgeCall).toHaveBeenCalledTimes(1);
    expect(result?.judgedBy).toBe('model-rubric');
    expect(result?.passed).toBe(true);
    // 决策模型判分的 detail 带模型名（startlux-decision-…）；默认入口不该出现
    expect(String(result?.detail)).not.toContain('startlux-decision');
  });

  it('code 词面全命中 + 语义/事实复核通过 → 保留 code 正证据', async () => {
    const judgeCall = jest.fn().mockResolvedValue('{"passed": true, "reason": "覆盖全部要点且无事实错误"}');
    const base = {
      judgedBy: 'code' as const,
      passed: true,
      detail: '作答包含全部要点',
    };
    const result = await resolveCheckpointJudgement(
      shortAnswerCheckpoint,
      { answerText: '我觉得应该重新跑一遍，而且手动核对结果' },
      base,
      judgeCall,
    );
    expect(result).toBe(base);
    expect(judgeCall).toHaveBeenCalledTimes(1);
  });

  it('code 词面全命中但结论写反（事实反证）→ 模型复核一票否决（passed=false）', async () => {
    const judgeCall = jest.fn().mockResolvedValue('{"passed": false, "reason": "边界条件写反会导致无法正确终止与错误复用"}');
    const base = {
      judgedBy: 'code' as const,
      passed: true,
      detail: '作答包含全部要点',
    };
    const result = await resolveCheckpointJudgement(
      {
        type: 'short_answer',
        question: '为什么记忆化优化斐波那契递归时边界条件不能写反？',
        expectedKeywords: ['缓存|存表', '结果|复用', '边界条件'],
      },
      { answerText: '缓存会自动保存所有结果，所以边界条件写反也没有影响。' },
      base,
      judgeCall,
    );
    expect(result?.judgedBy).toBe('model-rubric');
    expect(result?.passed).toBe(false);
    // 2026-12-08：detail 只留裁判那句缺口诊断（喂给老师看的内部病历单），不再挂着
    // 「语义与事实复核未通过（…）」这类系统前缀——老师会把系统腔复读进正文。
    expect(result?.detail).toBe('边界条件写反会导致无法正确终止与错误复用');
    expect(String(result?.detail)).not.toContain('语义与事实复核');
  });

  it('code 判负 + 模型复核 pass → judgedBy=model-rubric、passed=true（同义改写不再误杀）', async () => {
    const judgeCall = jest.fn().mockResolvedValue('{"passed": true, "reason": "重跑一遍与再核对都覆盖了"}');
    const base = { judgedBy: 'code' as const, passed: false, detail: '缺少要点：手动/人工' };
    const result = await resolveCheckpointJudgement(
      shortAnswerCheckpoint,
      { answerText: '答案就是你得自己再复制一份重填一遍，别指望自动同步' },
      base,
      judgeCall,
    );
    expect(result?.judgedBy).toBe('model-rubric');
    expect(result?.passed).toBe(true);
    expect(judgeCall).toHaveBeenCalledTimes(1);
  });

  it('模型复核也判负 → model-rubric、passed=false', async () => {
    const judgeCall = jest.fn().mockResolvedValue('{"passed": false, "reason": "没提到任何一个要点"}');
    const base = { judgedBy: 'code' as const, passed: false, detail: '缺少要点：重新/再来一次' };
    const result = await resolveCheckpointJudgement(
      shortAnswerCheckpoint,
      { answerText: '不知道，可能就是多看看吧' },
      base,
      judgeCall,
    );
    expect(result?.judgedBy).toBe('model-rubric');
    expect(result?.passed).toBe(false);
  });

  it('模型复核失败 → fail-open 保守回退 code 负裁决 + P3 降级留痕，并标注「未经语义复核」', async () => {
    const judgeCall = jest.fn().mockRejectedValue(new Error('RUBRIC_JUDGE_OUTPUT_NOT_JSON'));
    const base = { judgedBy: 'code' as const, passed: false, detail: '缺少要点：手动/人工' };
    const result = await resolveCheckpointJudgement(
      shortAnswerCheckpoint,
      { answerText: '随便写两句' },
      base,
      judgeCall,
    );
    // 裁决本身照常生效（passed=false 不变），只是多一个如实标注
    expect(result).toEqual({ ...base, reviewedByModel: false });
    expect(recordDegradation).toHaveBeenCalledTimes(1);
  });

  it('词面全命中但复核缺席 → 正裁决同样标注「未经语义复核」', async () => {
    const judgeCall = jest.fn().mockRejectedValue(new Error('RUBRIC_JUDGE_TIMEOUT'));
    const base = { judgedBy: 'code' as const, passed: true, detail: '作答包含全部要点' };
    const result = await resolveCheckpointJudgement(
      shortAnswerCheckpoint,
      { answerText: '我觉得应该重新跑一遍，而且手动核对结果' },
      base,
      judgeCall,
    );
    expect(result).toEqual({ ...base, reviewedByModel: false });
  });

  it('选择题 code 判负 → 不升级（确定性比对保留）', async () => {
    const judgeCall = jest.fn();
    const base = { judgedBy: 'code' as const, passed: false, detail: '选项集合不一致' };
    const result = await resolveCheckpointJudgement(
      { type: 'single_choice' as const, question: 'q', expectedKeywords: [] },
      { selectedOptionIds: ['A'] },
      base,
      judgeCall,
    );
    expect(result).toBe(base);
    expect(judgeCall).not.toHaveBeenCalled();
  });
});

describe('judgeShortAnswerByDecisionModel：异构决策模型简答复核', () => {
  it('factual_error → 一票否决关键词误命中（passed=false, judgedBy=model-rubric）', async () => {
    const decideImpl = jest.fn().mockResolvedValue({
      model: 'startlux-decision-27b-autothink',
      provider: 'startlux',
      answers: {
        verdict: {
          type: 'choice',
          choice: 'factual_error',
          probabilities: { pass: 0.001, factual_error: 0.995, missing_points: 0.004 },
        },
      },
    });
    const base = { judgedBy: 'code' as const, passed: true, detail: '作答包含全部要点' };
    const result = await judgeShortAnswerByDecisionModel(
      shortAnswerCheckpoint,
      { answerText: '缓存会自动保存所有结果，所以边界条件写反也没有影响。' },
      base,
      decideImpl,
    );
    expect(result?.judgedBy).toBe('model-rubric');
    expect(result?.passed).toBe(false);
    expect(result?.detail).toContain('startlux-decision-27b-autothink');
    expect(result?.detail).toContain('事实复核未通过');
  });

  it('pass → 捞回无字面关键词的同义改写（passed=true）', async () => {
    const decideImpl = jest.fn().mockResolvedValue({
      model: 'startlux-decision-27b-autothink',
      provider: 'startlux',
      answers: {
        verdict: {
          type: 'choice',
          choice: 'pass',
          probabilities: { pass: 0.92, factual_error: 0.01, missing_points: 0.07 },
        },
      },
    });
    const base = { judgedBy: 'code' as const, passed: false, detail: '缺少要点' };
    const result = await judgeShortAnswerByDecisionModel(
      shortAnswerCheckpoint,
      { answerText: '自己再核对并重跑一遍' },
      base,
      decideImpl,
    );
    expect(result?.judgedBy).toBe('model-rubric');
    expect(result?.passed).toBe(true);
  });

  it('missing_points → 返回 passed=false', async () => {
    const decideImpl = jest.fn().mockResolvedValue({
      model: 'startlux-decision-27b-autothink',
      provider: 'startlux',
      answers: {
        verdict: { type: 'choice', choice: 'missing_points', probabilities: { missing_points: 0.88 } },
      },
    });
    const base = { judgedBy: 'code' as const, passed: false, detail: '缺少要点' };
    const result = await judgeShortAnswerByDecisionModel(shortAnswerCheckpoint, { answerText: '多看看' }, base, decideImpl);
    expect(result?.passed).toBe(false);
  });

  it('决策模型异常 → 记录 P3 降级并返回 null 交由上层回退', async () => {
    (recordDegradation as jest.Mock).mockClear();
    const decideImpl = jest.fn().mockRejectedValue(new Error('TIMEOUT'));
    const base = { judgedBy: 'code' as const, passed: false, detail: '缺少要点' };
    const result = await judgeShortAnswerByDecisionModel(shortAnswerCheckpoint, { answerText: '随便写' }, base, decideImpl);
    expect(result).toBeNull();
    expect(recordDegradation).toHaveBeenCalledTimes(1);
  });
});

describe('buildCheckpointCodeArbitration：model-rubric 行计入独立裁决证据', () => {
  it('model-rubric 负证据与 code 同权（简答升级后它是唯一裁决来源）', () => {
    const arbitration = buildCheckpointCodeArbitration(
      [
        { judgedBy: 'model-rubric', passed: false, conceptName: '自动对数' },
        { judgedBy: 'model-reference', passed: false, conceptName: '不应计入' },
      ],
      { judgedBy: 'model-rubric', passed: true },
      { conceptName: '模板固化' },
    );
    expect(arbitration.codeFailedConceptNames).toEqual(['自动对数']);
    expect(arbitration.codeJudgedConceptNames).toEqual(['自动对数', '模板固化']);
  });
});
