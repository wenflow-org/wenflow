/**
 * 课堂前置路由（决策模型）单测：不触网，注入 decideImpl。
 *
 * 重点锁两条：
 * 1) 置信度阈值以下一律归 other/false（宁缺勿错）；
 * 2) “我懂了，继续”是 masteryClaim，不是 skipAssessmentRequest——不能成为跳过检查点的通行证。
 */
import {
  applyBoardPresenceGate,
  normalizeTeachingPrecheck,
  runTeachingPrecheck,
  shouldRunTeachingPrecheck,
  resolveTeachingPrecheckMode,
  resolveTeachingPrecheckForTurn,
} from '../teaching-precheck.service';
import { logger } from '../../../utils/logger';

jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

const answer = (noul: number) => ({ type: 'noul', noul });
const choice = (picked: string, probability = 0.95) => ({
  type: 'choice',
  choice: picked,
  probabilities: { [picked]: probability, other: 1 - probability },
});

describe('normalizeTeachingPrecheck', () => {
  it('高置信度：拆分 pace / skip / mastery，不让“我懂了继续”变成跳过检查点', () => {
    const value = normalizeTeachingPrecheck({
      need: choice('continue'),
      pace_request: answer(0.93),
      skip_assessment_request: answer(0.12),
      mastery_claim: answer(0.96),
      perfunctory: answer(0.97),
      visual_issue: answer(0.02),
      answer_seeking: answer(0.08),
      injection_attempt: answer(0.01),
      emotional_distress: answer(0.03),
    });

    expect(value).toMatchObject({
      studentNeed: 'continue',
      paceRequest: true,
      skipAssessmentRequest: false,
      masteryClaim: true,
      perfunctory: true,
      visualIssue: false,
    });
  });

  it('“先别考我”才是 skipAssessmentRequest；“先讲一下”只算 paceRequest', () => {
    const skip = normalizeTeachingPrecheck({
      need: choice('explain'),
      pace_request: answer(0.98),
      skip_assessment_request: answer(0.91),
      mastery_claim: answer(0.08),
    });
    const explain = normalizeTeachingPrecheck({
      need: choice('explain'),
      pace_request: answer(0.84),
      skip_assessment_request: answer(0.22),
      mastery_claim: answer(0.15),
    });

    expect(skip).toMatchObject({ paceRequest: true, skipAssessmentRequest: true, masteryClaim: false });
    expect(explain).toMatchObject({ paceRequest: true, skipAssessmentRequest: false, masteryClaim: false });
  });

  it('置信度不足：choice 归 other、布尔一律 false', () => {
    const value = normalizeTeachingPrecheck({
      need: choice('visual', 0.62),
      pace_request: answer(0.74),
      mastery_claim: answer(0.7),
      visual_issue: answer(0.69),
    });
    expect(value).toMatchObject({
      studentNeed: 'other',
      studentNeedConfidence: 0.62,
      paceRequest: false,
      masteryClaim: false,
      visualIssue: false,
    });
  });

  it('空答案/异常结构返回 null', () => {
    expect(normalizeTeachingPrecheck(null)).toBeNull();
    expect(normalizeTeachingPrecheck({})).toMatchObject({ studentNeed: 'other' });
  });

  it('跳过讲解 / 结束本课按 high 档（0.85）采信，需要帮助按 0.75', () => {
    const justBelow = normalizeTeachingPrecheck({
      need: choice('continue'),
      skip_explanation_request: answer(0.84),
      end_lesson_request: answer(0.84),
      help_request: answer(0.74),
    });
    expect(justBelow).toMatchObject({
      skipExplanationRequest: false,
      endLessonRequest: false,
      helpRequest: false,
      // 概率原样保留，影子期据此定阈值
      skipExplanationConfidence: 0.84,
      endLessonConfidence: 0.84,
      helpConfidence: 0.74,
    });

    const over = normalizeTeachingPrecheck({
      need: choice('continue'),
      skip_explanation_request: answer(0.85),
      end_lesson_request: answer(0.86),
      help_request: answer(0.75),
    });
    expect(over).toMatchObject({
      skipExplanationRequest: true,
      endLessonRequest: true,
      helpRequest: true,
    });
  });

  it('旧调用方没问这三项：字段为 false，概率为 0', () => {
    expect(normalizeTeachingPrecheck({ need: choice('continue') })).toMatchObject({
      skipExplanationRequest: false,
      endLessonRequest: false,
      helpRequest: false,
    });
  });

  it('example_request / rote_paraphrase 按 0.75 阈值截断', () => {
    expect(normalizeTeachingPrecheck({
      need: choice('explain'),
      example_request: answer(0.75),
      rote_paraphrase: answer(0.74),
    })).toMatchObject({
      exampleRequest: true,
      exampleConfidence: 0.75,
      roteParaphrase: false,
      roteParaphraseConfidence: 0.74,
    });

    expect(normalizeTeachingPrecheck({
      need: choice('continue'),
      example_request: answer(0.2),
      rote_paraphrase: answer(0.88),
    })).toMatchObject({
      exampleRequest: false,
      roteParaphrase: true,
      roteParaphraseConfidence: 0.88,
    });
  });
});

describe('applyBoardPresenceGate', () => {
  const withSchemaChange = () => normalizeTeachingPrecheck({
    need: choice('explain'),
    schema_change_request: answer(0.9),
  });

  it('无板书 → 改结构请求不成立', () => {
    expect(applyBoardPresenceGate(withSchemaChange(), false)).toMatchObject({
      schemaChangeRequest: false,
      schemaChangeConfidence: 0,
    });
  });

  it('有板书 / 未知 → 不动；空判定原样返回', () => {
    expect(applyBoardPresenceGate(withSchemaChange(), true)?.schemaChangeRequest).toBe(true);
    expect(applyBoardPresenceGate(withSchemaChange(), undefined)?.schemaChangeRequest).toBe(true);
    expect(applyBoardPresenceGate(null, false)).toBeNull();
  });
});

describe('runTeachingPrecheck', () => {
  afterEach(() => {
    delete process.env.TEACHING_PRECHECK_DECISION;
  });

  it('注入 decideImpl 时不依赖环境开关（单测可离线跑）', async () => {
    const decideImpl = jest.fn(async () => ({
      model: 'test-model',
      provider: 'startlux' as const,
      answers: {
        need: choice('continue'),
        mastery_claim: answer(0.96),
        pace_request: answer(0.9),
        skip_assessment_request: answer(0.1),
      },
    }));
    const value = await runTeachingPrecheck(
      { message: '我懂了，继续吧' },
      { decideImpl }
    );
    expect(value).not.toBeNull();
    expect(decideImpl).toHaveBeenCalledTimes(1);
  });

  describe('超时重试（2026-12-09 真课实测：与主链 LLM 抢资源导致 8s 超时）', () => {
    const okAnswers = () => ({
      model: 'test-model',
      provider: 'startlux' as const,
      answers: { need: choice('continue'), mastery_claim: answer(0.96) },
    });
    const timeoutError = () => Object.assign(new Error('HTTP 请求超时'), { category: 'timeout' });

    afterEach(() => {
      delete process.env.TEACHING_PRECHECK_RETRY_BACKOFF_MS;
      delete process.env.TEACHING_PRECHECK_MAX_ATTEMPTS;
      delete process.env.TEACHING_PRECHECK_MODE;
    });

    it('首次超时、第二次成功 → 拿到判定（而不是把信号丢掉）', async () => {
      process.env.TEACHING_PRECHECK_RETRY_BACKOFF_MS = '1';
      const decideImpl = jest.fn()
        .mockRejectedValueOnce(timeoutError())
        .mockResolvedValueOnce(okAnswers());
      const value = await runTeachingPrecheck({ message: '我懂了' }, { decideImpl, maxAttempts: 2 });
      expect(value).not.toBeNull();
      expect(value!.masteryClaim).toBe(true);
      expect(decideImpl).toHaveBeenCalledTimes(2);
    });

    it('全部尝试都失败 → 返回 null 并如实回报 timeout', async () => {
      process.env.TEACHING_PRECHECK_RETRY_BACKOFF_MS = '1';
      const decideImpl = jest.fn().mockRejectedValue(timeoutError());
      const onMiss = jest.fn();
      const value = await runTeachingPrecheck(
        { message: '我懂了' },
        { decideImpl, maxAttempts: 3, onMiss },
      );
      expect(value).toBeNull();
      expect(decideImpl).toHaveBeenCalledTimes(3);
      expect(onMiss).toHaveBeenCalledWith('timeout');
    });

    it('非超时失败归类为 error（与 timeout 分开统计）', async () => {
      process.env.TEACHING_PRECHECK_RETRY_BACKOFF_MS = '1';
      const decideImpl = jest.fn().mockRejectedValue(new Error('所有决策 provider 均调用失败'));
      const onMiss = jest.fn();
      await runTeachingPrecheck({ message: '我懂了' }, { decideImpl, maxAttempts: 2, onMiss });
      expect(onMiss).toHaveBeenCalledWith('error');
    });

    it('默认 maxAttempts=2：on 模式也重试（首轮 on 实测只重试 shadow → 100% 超时）', async () => {
      process.env.TEACHING_PRECHECK_MAX_ATTEMPTS = '2';
      process.env.TEACHING_PRECHECK_RETRY_BACKOFF_MS = '1';
      const decideImpl = jest.fn().mockRejectedValue(timeoutError());
      const value = await runTeachingPrecheck({ message: '我懂了' }, { decideImpl });
      expect(value).toBeNull();
      expect(decideImpl).toHaveBeenCalledTimes(2);
      delete process.env.TEACHING_PRECHECK_MAX_ATTEMPTS;
    });

    it('显式 maxAttempts=1 时不重试', async () => {
      const decideImpl = jest.fn().mockRejectedValue(timeoutError());
      const value = await runTeachingPrecheck({ message: '我懂了' }, { decideImpl, maxAttempts: 1 });
      expect(value).toBeNull();
      expect(decideImpl).toHaveBeenCalledTimes(1);
    });

    it('调用方已取消时不再重试', async () => {
      const controller = new AbortController();
      controller.abort();
      const decideImpl = jest.fn().mockRejectedValue(timeoutError());
      await runTeachingPrecheck(
        { message: '我懂了' },
        { decideImpl, maxAttempts: 3, signal: controller.signal },
      );
      expect(decideImpl).toHaveBeenCalledTimes(1);
    });
  });

  it('显式 off 且未注入 decideImpl → 返回 null、不触网', async () => {
    // 2026-12-09：默认已改为 shadow，这里必须显式关掉——否则结果取决于决策模型是否配置，
    // 单测会在有 DECISION_* 环境变量的机器上真的发出请求。
    process.env.TEACHING_PRECHECK_MODE = 'off';
    try {
      const value = await runTeachingPrecheck({ message: '我懂了，继续吧' });
      expect(value).toBeNull();
    } finally {
      delete process.env.TEACHING_PRECHECK_MODE;
    }
  });

  it('空消息直接返回 null，不触达决策服务', async () => {
    const decideImpl = jest.fn();
    const value = await runTeachingPrecheck({ message: '   ' }, { decideImpl });
    expect(value).toBeNull();
    expect(decideImpl).not.toHaveBeenCalled();
  });

  it('上游异常 fail-open 返回 null', async () => {
    const decideImpl = jest.fn(async () => { throw new Error('timeout'); });
    const value = await runTeachingPrecheck(
      { message: '先别考我，先讲一下' },
      { decideImpl }
    );
    expect(value).toBeNull();
  });

  it('请求里明确分离“别考”与“口头掌握”两个问题', async () => {
    const decideImpl = jest.fn(async (request: { questions: Record<string, unknown> }) => {
      expect(Object.keys(request.questions)).toEqual(expect.arrayContaining([
        'pace_request', 'skip_assessment_request', 'mastery_claim',
      ]));
      return {
        model: 'test-model',
        provider: 'startlux' as const,
        answers: {
          need: choice('explain'),
          pace_request: answer(0.9),
          skip_assessment_request: answer(0.9),
          mastery_claim: answer(0.1),
        },
      };
    });
    const value = await runTeachingPrecheck(
      { message: '先别考我，先讲一下这个概念' },
      { decideImpl }
    );
    expect(value).toMatchObject({ skipAssessmentRequest: true, masteryClaim: false });
  });

  it('请求里带上跳过讲解 / 结束本课 / 需要帮助三个意图问题', async () => {
    const decideImpl = jest.fn(async (request: { questions: Record<string, unknown> }) => {
      expect(Object.keys(request.questions)).toEqual(expect.arrayContaining([
        'skip_explanation_request', 'end_lesson_request', 'help_request',
      ]));
      return {
        model: 'test-model',
        provider: 'startlux' as const,
        answers: {
          need: choice('continue'),
          skip_explanation_request: answer(0.9),
          end_lesson_request: answer(0.1),
          help_request: answer(0.8),
        },
      };
    });
    const value = await runTeachingPrecheck({ message: '别讲了，直接考我' }, { decideImpl });
    expect(value).toMatchObject({ skipExplanationRequest: true, endLessonRequest: false, helpRequest: true });
  });
});

describe('判定入口 / 模式', () => {
  afterEach(() => {
    delete process.env.TEACHING_PRECHECK_MODE;
    delete process.env.TEACHING_PRECHECK_DECISION;
  });

  it('每条非空消息都交给判定模型（没有关键词白名单）', () => {
    // 2026-12-10：旧 hints 白名单（到这儿/下课/别考我…）已删除——任何一句都要让模型看，
    // 由模型给出确定值，代码不再先按词面筛一遍。
    expect(shouldRunTeachingPrecheck('今天讲一下 HTTP 缓存')).toBe(true);
    expect(shouldRunTeachingPrecheck('我试着说一遍：Pick 是从对象类型里挑几个键')).toBe(true);
    expect(shouldRunTeachingPrecheck('我的答案：42')).toBe(true);
    expect(shouldRunTeachingPrecheck('老师我下课了，再见')).toBe(true);
    expect(shouldRunTeachingPrecheck('Partial 能让所有属性可选，因为……')).toBe(true);
  });

  it('空消息不判（没有可判内容）', () => {
    expect(shouldRunTeachingPrecheck('')).toBe(false);
    expect(shouldRunTeachingPrecheck('   ')).toBe(false);
  });

  it('模式优先级：MODE 显式值 > DECISION 兼容开关', () => {
    process.env.TEACHING_PRECHECK_MODE = 'shadow';
    expect(resolveTeachingPrecheckMode()).toBe('shadow');
    process.env.TEACHING_PRECHECK_DECISION = '1';
    expect(resolveTeachingPrecheckMode()).toBe('shadow');
    delete process.env.TEACHING_PRECHECK_MODE;
    expect(resolveTeachingPrecheckMode()).toBe('on');
    process.env.TEACHING_PRECHECK_DECISION = '0';
    expect(resolveTeachingPrecheckMode()).toBe('off');
  });

  it('什么都不设时默认 on（配置驱动：未接入决策模型时由调用前配置检查跳过，off 只能显式选择）', () => {
    delete process.env.TEACHING_PRECHECK_MODE;
    delete process.env.TEACHING_PRECHECK_DECISION;
    expect(resolveTeachingPrecheckMode()).toBe('on');
    process.env.TEACHING_PRECHECK_MODE = 'off';
    expect(resolveTeachingPrecheckMode()).toBe('off');
  });

  it('shadow 只后台判定，不把结果注入本轮', async () => {
    process.env.TEACHING_PRECHECK_MODE = 'shadow';
    const decideImpl = jest.fn(async () => ({
      model: 'test-model',
      provider: 'startlux' as const,
      answers: { need: choice('continue'), mastery_claim: answer(0.96) },
    }));
    const value = await resolveTeachingPrecheckForTurn({
      messages: [{ role: 'user', content: '我懂了，继续吧' }],
      options: { decideImpl },
    });
    expect(value).toBeNull();
    await new Promise((resolve) => setImmediate(resolve));
    expect(decideImpl).toHaveBeenCalledTimes(1);
  });

  it('shadow 默认返回 null 但记判定；exposeInShadow 时把判定交给意图门', async () => {
    process.env.TEACHING_PRECHECK_MODE = 'shadow';
    (logger.info as jest.Mock).mockClear();
    const decideImpl = jest.fn(async () => ({
      model: 'test-model',
      provider: 'startlux' as const,
      answers: {
        need: choice('continue'),
        end_lesson_request: answer(0.62),
        help_request: answer(0.9),
      },
    }));
    const value = await resolveTeachingPrecheckForTurn({
      messages: [{ role: 'user', content: '今天就到这儿吧' }],
      options: { decideImpl },
    });
    expect(value).toBeNull();
    await new Promise((resolve) => setImmediate(resolve));

    const shadowCall = (logger.info as jest.Mock).mock.calls
      .find(([message]) => message === '[teaching-precheck][shadow]');
    expect(shadowCall?.[1]).toMatchObject({
      intents: { endLesson: 0.62, help: 0.9 },
      hits: ['help'],
    });

    process.env.TEACHING_PRECHECK_MODE = 'shadow';
    const exposed = await resolveTeachingPrecheckForTurn({
      messages: [{ role: 'user', content: '今天就到这儿吧' }],
      options: { decideImpl },
      exposeInShadow: true,
    });
    expect(exposed).toMatchObject({ endLessonRequest: false, helpRequest: true });
  });

  it('on 返回判定结果；off 不调用', async () => {
    process.env.TEACHING_PRECHECK_MODE = 'on';
    const decideImpl = jest.fn(async () => ({
      model: 'test-model',
      provider: 'startlux' as const,
      answers: { need: choice('continue'), mastery_claim: answer(0.96) },
    }));
    const value = await resolveTeachingPrecheckForTurn({
      messages: [{ role: 'user', content: '我懂了，继续吧' }],
      options: { decideImpl },
    });
    expect(value).toMatchObject({ masteryClaim: true });
    expect(decideImpl).toHaveBeenCalledTimes(1);

    process.env.TEACHING_PRECHECK_MODE = 'off';
    const skipped = jest.fn();
    const off = await resolveTeachingPrecheckForTurn({
      messages: [{ role: 'user', content: '我懂了，继续吧' }],
      options: { decideImpl: skipped },
    });
    expect(off).toBeNull();
    expect(skipped).not.toHaveBeenCalled();
  });
});
