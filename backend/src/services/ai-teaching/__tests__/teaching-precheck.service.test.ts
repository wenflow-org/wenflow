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
  resolveTeachingPrecheckPrefilterMode,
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

describe('本地预筛 / 模式', () => {
  afterEach(() => {
    delete process.env.TEACHING_PRECHECK_MODE;
    delete process.env.TEACHING_PRECHECK_DECISION;
    delete process.env.TEACHING_PRECHECK_PREFILTER_DISABLED;
    delete process.env.TEACHING_PRECHECK_PREFILTER;
  });

  it('默认每轮都判（含普通答题，白名单实测漏掉 84.7%）', () => {
    // 2026-12-09 反转：原实现只认「求救话术」，953 条真实消息里命中 15.3%，
    // 漏掉的 574 条「陈述/作答」恰是 answerSeeking/perfunctory/masteryClaim 的判据来源。
    expect(resolveTeachingPrecheckPrefilterMode()).toBe('always');
    expect(shouldRunTeachingPrecheck('今天讲一下 HTTP 缓存')).toBe(true);
    expect(shouldRunTeachingPrecheck('我试着说一遍：Pick 是从对象类型里挑几个键')).toBe(true);
    expect(shouldRunTeachingPrecheck('我的答案：42')).toBe(true);
    expect(shouldRunTeachingPrecheck('Partial 能让所有属性可选，因为……')).toBe(true);
  });

  it('空消息仍然不判（没有可判内容）', () => {
    expect(shouldRunTeachingPrecheck('')).toBe(false);
    expect(shouldRunTeachingPrecheck('   ')).toBe(false);
  });

  it('hints 模式可显式恢复旧白名单（成本敏感 / 对照实验）', () => {
    process.env.TEACHING_PRECHECK_PREFILTER = 'hints';
    expect(resolveTeachingPrecheckPrefilterMode()).toBe('hints');
    expect(shouldRunTeachingPrecheck('今天讲一下 HTTP 缓存')).toBe(false);
    expect(shouldRunTeachingPrecheck('我懂了，继续吧')).toBe(true);
    expect(shouldRunTeachingPrecheck('先别考我，先讲一下')).toBe(true);
    expect(shouldRunTeachingPrecheck('我看不到这张图')).toBe(true);
    expect(shouldRunTeachingPrecheck('直接告诉我答案')).toBe(true);
    // 学员交答案不是求答案（旧白名单的既有口径，保留）
    expect(shouldRunTeachingPrecheck('我的答案：42')).toBe(false);
    expect(shouldRunTeachingPrecheck('我觉得答案是 B')).toBe(false);
  });

  it('旧开关 PREFILTER_DISABLED=1 等价于 always', () => {
    process.env.TEACHING_PRECHECK_PREFILTER_DISABLED = '1';
    expect(resolveTeachingPrecheckPrefilterMode()).toBe('always');
    expect(shouldRunTeachingPrecheck('随便一句普通发言')).toBe(true);
  });

  // 下面三组验证的是**正则本身**是否覆盖各类信号；默认 always 下它们恒真，
  // 所以在 hints 模式下跑才有检验力（正则漏词会被这里抓到）。
  describe('旧白名单正则的覆盖（hints 模式）', () => {
    beforeEach(() => { process.env.TEACHING_PRECHECK_PREFILTER = 'hints'; });

    it('认知负荷类说法也进判定（yield_pace 最该看懂的口语信号）', () => {
      expect(shouldRunTeachingPrecheck('脑子跟不上了')).toBe(true);
      expect(shouldRunTeachingPrecheck('这块又糊了')).toBe(true);
      expect(shouldRunTeachingPrecheck('信息太多了，来不及')).toBe(true);
      expect(shouldRunTeachingPrecheck('你慢点')).toBe(true);
    });

    it('「直接告诉我…」不限定接「答案」（回归 2026-12-09）', () => {
      // 去掉裸「答案」时把旧正则的 `直接告诉` 一起丢了：下面几句在重构前都能命中，
      // 重构后全部静默跳过判定。求答案不一定要说出「答案」二字。
      for (const message of [
        '直接告诉我答案',
        '直接告诉我步骤',
        '直接告诉我思路',
        '直接告诉我怎么做',
        '别绕了，直接告诉我',
      ]) {
        expect(shouldRunTeachingPrecheck(message)).toBe(true);
      }
    });

    it('结束语 / 求助 / 跳过讲解的信号也进判定', () => {
      for (const message of [
        '今天就到这儿吧，谢谢老师',
        '老师我下课了，再见',
        '这题我不会，卡住了',
        '能不能给点帮助',
        '别讲了，直接考我',
      ]) {
        expect(shouldRunTeachingPrecheck(message)).toBe(true);
      }
    });
  });

  it('可用环境变量强制关闭预筛', () => {
    process.env.TEACHING_PRECHECK_PREFILTER_DISABLED = '1';
    expect(shouldRunTeachingPrecheck('今天讲一下 HTTP 缓存')).toBe(true);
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

  it('什么都不设时默认 shadow（2026-12-09 起；off 只能显式选择）', () => {
    // 影子判定不注入、不阻塞，是给 TurnMove 定阈值的数据来源；默认 off 等于永远没有数据。
    delete process.env.TEACHING_PRECHECK_MODE;
    delete process.env.TEACHING_PRECHECK_DECISION;
    expect(resolveTeachingPrecheckMode()).toBe('shadow');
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

  it('shadow 把判定概率和词面基线一起记日志（影子期对照两种判法）', async () => {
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
      shadowBaseline: (message) => ({ endLesson: message.includes('下课') }),
    });
    expect(value).toBeNull();
    await new Promise((resolve) => setImmediate(resolve));

    const shadowCall = (logger.info as jest.Mock).mock.calls
      .find(([message]) => message === '[teaching-precheck][shadow]');
    expect(shadowCall?.[1]).toMatchObject({
      intents: { endLesson: 0.62, help: 0.9 },
      baseline: { endLesson: false },
      hits: ['help'],
    });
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
