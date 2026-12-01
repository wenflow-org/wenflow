/**
 * 课堂前置路由（决策模型）单测：不触网，注入 decideImpl。
 *
 * 重点锁两条：
 * 1) 置信度阈值以下一律归 other/false（宁缺勿错）；
 * 2) “我懂了，继续”是 masteryClaim，不是 skipAssessmentRequest——不能成为跳过检查点的通行证。
 */
import {
  normalizeTeachingPrecheck,
  runTeachingPrecheck,
  shouldRunTeachingPrecheck,
  resolveTeachingPrecheckMode,
  resolveTeachingPrecheckForTurn,
} from '../teaching-precheck.service';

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

  it('未注入 decideImpl 且功能开关关闭 → 返回 null、不触网', async () => {
    const value = await runTeachingPrecheck({ message: '我懂了，继续吧' });
    expect(value).toBeNull();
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
});

describe('本地预筛 / 模式', () => {
  afterEach(() => {
    delete process.env.TEACHING_PRECHECK_MODE;
    delete process.env.TEACHING_PRECHECK_DECISION;
    delete process.env.TEACHING_PRECHECK_PREFILTER_DISABLED;
  });

  it('普通教学回合不触发；关键信号才触发', () => {
    expect(shouldRunTeachingPrecheck('今天讲一下 HTTP 缓存')).toBe(false);
    expect(shouldRunTeachingPrecheck('我懂了，继续吧')).toBe(true);
    expect(shouldRunTeachingPrecheck('先别考我，先讲一下')).toBe(true);
    expect(shouldRunTeachingPrecheck('我看不到这张图')).toBe(true);
    expect(shouldRunTeachingPrecheck('直接告诉我答案')).toBe(true);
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
