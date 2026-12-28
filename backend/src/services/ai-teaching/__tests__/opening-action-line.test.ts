/**
 * 开场「一条行动线」契约（2026-11-02 用户反馈「开场很不舒服 / 快选没什么意义」）
 *
 * 实跑证据：同一账号、同一任务的两次开场生成，一次带 3 个动作选项，一次 quickReplies 为空数组、
 * 却在句尾写着「也可以直接往下走」——页面上没有任何可点控件。全库 610 条开场里 241 条（39.5%）
 * quickReplies 为空。本测试钉住两件事：
 *   1. generateOpening 出参恒有 1-3 个可点动作，且动作承载本课内容（不是「开始吧/继续往下讲」）；
 *   2. question 不配控件，因此出现动作指向词时确定性丢弃（不做残句手术）。
 */
import {
  buildDeterministicOpening,
  buildOpeningActionChips,
  buildRecoveredOpening,
  ensureOpeningActionLine,
} from '../teaching-session-views';
import { resolveOpeningMode } from '../teaching-turn-preparation';
import type { TeachingScenarioContext } from '../TeachingContextBuilder';
import type { TeachingSessionRecord } from '../TeachingSessionRepository';
import type { TeachingOpening } from '../AITeachingCoordinator';

const context = {
  subject: '数据分析',
  topic: '用四列 Excel 跑出月度报告',
  taskTitle: '在 8 行导出样本上认全四列',
  taskType: 'practice',
  taskProfile: { coreConcept: '退款口径', learningObjectives: [] },
} as unknown as TeachingScenarioContext;

const texts = (opening: { quickReplies: Array<{ text: string }> }) => opening.quickReplies.map((q) => q.text);

describe('resolveOpeningMode：lessonPhase 与第 1 屏 orient 对齐', () => {
  const base = {
    taskType: 'tutor',
    confidenceLevel: 'normal',
    recentTrend: 'improving',
    recommendedPacing: 'normal',
  };

  it('lessonPhase 下强制 example-first（不抛带候选的预测题，与 orient 的开放式问题一致）', () => {
    expect(resolveOpeningMode({ ...base, lessonPhasePlanned: true })).toBe('example-first');
  });

  it('非 lessonPhase 时保留 predict 的业务口径', () => {
    expect(resolveOpeningMode({ ...base, lessonPhasePlanned: false })).toBe('predict');
  });

  it('非 lessonPhase 时焦虑/项目/实践仍走 example-first，稳定趋势走 self-assess', () => {
    expect(resolveOpeningMode({ ...base, lessonPhasePlanned: false, confidenceLevel: 'anxious' })).toBe('example-first');
    expect(resolveOpeningMode({ ...base, lessonPhasePlanned: false, taskType: 'practice' })).toBe('example-first');
    expect(resolveOpeningMode({ ...base, lessonPhasePlanned: false, recentTrend: 'stable' })).toBe('self-assess');
  });
});

describe('ensureOpeningActionLine：开场恒有可点动作', () => {
  it('模型省略 quickReplies 时按本课核心概念补齐；非 predict 模式有动作则 question 让位', () => {
    const result = ensureOpeningActionLine({
      message: '你手上那份表就四列。',
      question: '看着这四列，你觉得哪一列最容易被算错？',
      quickReplies: [],
      mode: 'self-assess',
    }, context);

    expect(result.quickReplies.length).toBeGreaterThan(0);
    const coreConcept = (context.taskProfile as { coreConcept?: string }).coreConcept || '';
    expect(texts(result).join('|')).toContain(coreConcept);
    // 一条行动线：动作出口已在，question 不再同屏（两个入口会让学生无从选择）
    expect(result.question).toBe('');
    expect(result.mode).toBe('self-assess');
  });

  it('非 predict 且有动作出口时 question 让位（一条行动线），不再按动作词表丢弃', () => {
    const result = ensureOpeningActionLine({
      message: '开场定位。',
      question: '看着这四列，你觉得哪一列最容易被算错？也可以直接往下走。',
      quickReplies: [],
      mode: 'self-assess',
    }, context);

    expect(result.question).toBe('');
    expect(result.quickReplies.length).toBeGreaterThan(0);
  });

  it('模型给了动作时原样保留，且截断到 3 条、兼容 string[] 与空项', () => {
    const result = ensureOpeningActionLine({
      message: '开场定位。',
      quickReplies: ['  拿 8 行样本试一遍 ', '', '先讲「退款口径」', '看一个渠道汇总的例子', '第 4 条应被丢弃'] as unknown as Array<{ text: string }>,
      mode: 'example-first',
    }, context);

    expect(result.quickReplies).toEqual([
      { text: '拿 8 行样本试一遍' },
      { text: '先讲「退款口径」' },
      { text: '看一个渠道汇总的例子' },
    ]);
    expect(result.mode).toBe('example-first');
  });

  it('mode 非法时回落到 example-first', () => {
    const result = ensureOpeningActionLine(
      { message: 'm', quickReplies: [], mode: 'bogus' as unknown as TeachingOpening['mode'] },
      context,
    );
    expect(result.mode).toBe('example-first');
  });
});

describe('开场割裂：message 已含开放问题时不另起 question（2026-12-07）', () => {
  it('example-first + message 自带问号 + 无快选 → question 清空，只在一条行动线里提问', () => {
    const result = ensureOpeningActionLine({
      message: '你手上那份表就四列：日期、渠道、金额、退款。先看一眼——哪一列最容易在月底算错？',
      question: '哪一列最容易在月底算错？',
      quickReplies: [],
      mode: 'example-first',
    }, context);

    // 后端不再把同一句问题同时放进气泡与面板；前端也就不会推成第二条 AI 气泡。
    expect(result.question).toBe('');
    expect(result.message).toContain('哪一列最容易在月底算错');
  });

  it('message 未含问号时：自动补动作后 question 仍让位（一条行动线，问题由动作承接）', () => {
    const result = ensureOpeningActionLine({
      message: '你手上那份表就四列。',
      question: '你觉得哪一列最容易被算错？',
      quickReplies: [],
      mode: 'example-first',
    }, context);

    // 非 predict 模式只要存在动作出口，question 就让位——否则气泡与面板会出现两个入口。
    expect(result.question).toBe('');
    expect(result.quickReplies.length).toBeGreaterThan(0);
  });
});

describe('ensureOpeningActionLine：predict 的选项是立场，不是流程预告（2026-11-26）', () => {
  const message = '「万物是水」「人不能两次踏入同一条河」「美是美的理念」「未经省察的人生不值得过」四句摆在一起。';
  const question = '这四句里，哪一句的问法可能被换过？';

  it('模型抄了流程词选项 → 不再按词表丢弃，原样保留（2026-12-07 词组表退役）', () => {
    const result = ensureOpeningActionLine({
      message,
      question,
      quickReplies: ['让我先判断一下', '给个提示再判断', '我先猜一个，你验证'] as unknown as Array<{ text: string }>,
      mode: 'predict',
    }, context);

    expect(texts(result)).toEqual([
      '让我先判断一下',
      '给个提示再判断',
      '我先猜一个，你验证',
    ]);
    // predict 下问题是这条行动线的题干，保留
    expect(result.question).toBe(question);
  });

  it('模型给了具体立场时原样保留，降阶项只留一个且排最后', () => {
    const result = ensureOpeningActionLine({
      message,
      question,
      quickReplies: [
        { text: '我猜是赫拉克利特那句' },
        { text: '我猜是柏拉图那句' },
        { text: '拿不准，给点线索' },
        { text: '给点提示再判断' },
      ],
      mode: 'predict',
    }, context);

    expect(texts(result)).toEqual([
      '我猜是赫拉克利特那句',
      '我猜是柏拉图那句',
      '拿不准，给点线索',
    ]);
  });

  it('「第一步先做的是哪件事？」是提问不是动作指令 → question 与立场保留', () => {
    const result = ensureOpeningActionLine({
      message: '这节课把他应答的两步拆出来。',
      question: '按你现在的理解，苏格拉底回应这条指控，第一步先做的是哪件事？',
      quickReplies: [
        { text: '先否认自己研究天上地下之事' },
        { text: '先解释这个名声从哪来' },
        { text: '拿不准，给点线索' },
      ],
      mode: 'predict',
    }, context);

    expect(result.question).toBe('按你现在的理解，苏格拉底回应这条指控，第一步先做的是哪件事？');
    expect(texts(result)).toEqual([
      '先否认自己研究天上地下之事',
      '先解释这个名声从哪来',
      '拿不准，给点线索',
    ]);
  });

  it('模型给的流程词选项也照常上屏（不再抽本屏候选替换）', () => {
    const result = ensureOpeningActionLine({
      message: '这节课我们聊聊什么是好的论证。',
      question: '你觉得一段论证要站得住，最少需要什么？',
      quickReplies: ['我先判断一下'] as unknown as Array<{ text: string }>,
      mode: 'predict',
    }, context);

    const chips = texts(result);
    expect(chips[0]).toBe('我先判断一下');
    expect(chips.length).toBe(2);
    expect(result.question).toBe('你觉得一段论证要站得住，最少需要什么？');
  });
});

describe('确定性开场不再输出万能空话', () => {
  it('buildDeterministicOpening 的动作带本课核心概念', () => {
    const opening = buildDeterministicOpening(context);
    const actionTexts = texts(opening);
    const coreConcept = (context.taskProfile as { coreConcept?: string }).coreConcept || '';
    expect(actionTexts.length).toBeGreaterThan(0);
    expect(actionTexts.join('|')).toContain(coreConcept);
    expect(actionTexts).not.toContain('准备好了，开始');
    expect(actionTexts).not.toContain('继续往下讲');
  });

  it('buildRecoveredOpening 的动作不再引用被截断的主题名', () => {
    const opening = buildRecoveredOpening({ topic: '用四列 Excel 跑出月度报告' } as unknown as TeachingSessionRecord);
    const joined = texts(opening).join('|');
    expect(joined.length).toBeGreaterThan(0);
    expect(joined).not.toMatch(/…|\.{3}/);
    expect(texts(opening)).not.toContain('继续上次进度');
  });

  it('长概念名不截断：改用「这一回合」指代开场，避免引用屏幕外概念', () => {
    const longContext = {
      ...context,
      taskProfile: { coreConcept: '同一问题下两套回答的分歧根源', learningObjectives: [] },
      taskKcs: [{ kcId: 'kc-1', name: '把一段话拆成前提与结论的论证骨架' }],
    } as unknown as TeachingScenarioContext;
    const chips = buildOpeningActionChips(longContext, 'self-assess');
    expect(chips).toHaveLength(3);
    expect(chips.map((c) => c.text).join('|')).not.toMatch(/…|\.{3}/);
    // 长概念名没有被硬塞进 chip：不出现概念原文
    expect(chips.map((c) => c.text).join('|')).not.toContain('同一问题下两套回答的分歧根源');
  });

  it('模型给了带省略号的截断动作时整组丢弃，改用兜底动作', () => {
    const result = ensureOpeningActionLine({
      message: '这节课直接进入苏格拉底受审的那场对话。',
      quickReplies: [
        { text: '先讲「同一问题下两…」' },
        { text: '拿「同一问题下两…」试一小步' },
      ],
      mode: 'self-assess',
    }, context);
    const joined = texts(result).join('|');
    expect(joined).not.toMatch(/…|\.{3}/);
    expect(texts(result)).toContain('先讲「退款口径」');
  });

  it('补齐动作的文案不超过 14 字（按钮可读性）；predict 不凭空补动作', () => {
    for (const mode of ['example-first', 'self-assess'] as const) {
      for (const chip of buildOpeningActionChips(context, mode)) {
        expect(chip.text.length).toBeLessThanOrEqual(14);
      }
    }
    // predict 的选项必须来自本屏候选，没有候选时宁可不出按钮（见上方 predict 用例）
    expect(buildOpeningActionChips(context, 'predict')).toEqual([]);
  });
});
/**
 * 开场 question 的「答不了」两形态（2026-11-02 实测，与 test 1 两条并列）。
 *
 * 实跑原样：开场白「这节课拿六个考试句子，把「时间标志词」和「动作性质」变成你排除选项的依据。」
 * 下一行问「「since 2019」和「last Friday」在你眼里是同一类信号吗？」，页面只有三个动作 chip：
 * 先讲「时间标志词」/拿第1句试标信号/跳过自评，直接练六句。
 * 学生：这两个表达式从哪来？这句话要我怎么答？「自评」哪来的？
 */
describe('ensureOpeningActionLine：question 让位与悬空「自评」清理', () => {
  const realMessage = '你之前说，选项看着都像对的，最后只能凭语感选。这节课拿六个考试句子，把「时间标志词」和「动作性质」变成你排除选项的依据。';

  it('有动作出口时 question 让位；chip 里悬空的「自评」被剥掉（不再按词表判答不了）', () => {
    const result = ensureOpeningActionLine({
      message: realMessage,
      question: '「since 2019」和「last Friday」在你眼里是同一类信号吗？',
      quickReplies: [
        { text: '先讲「时间标志词」' },
        { text: '拿第1句试标信号' },
        { text: '跳过自评，直接练六句' },
      ],
      mode: 'self-assess',
    }, context);

    expect(result.question).toBe('');
    expect(texts(result)).toEqual(['先讲「时间标志词」', '拿第1句试标信号', '直接练六句']);
  });

  it('非 predict 模式有动作出口时 question 让位（一条行动线）', () => {
    const result = ensureOpeningActionLine({
      message: realMessage,
      question: '你平时做题时，是先看时间词还是先凭语感选？',
      quickReplies: [{ text: '先讲「时间标志词」' }],
      mode: 'self-assess',
    }, context);
    expect(result.question).toBe('');
    expect(texts(result)).toEqual(['先讲「时间标志词」']);
  });

  it('没有 question 时，确定性自评 chip 也不留悬空的「自评」', () => {
    const result = ensureOpeningActionLine({
      message: realMessage,
      question: '这两个信号是不是同一类？',
      quickReplies: [],
      mode: 'self-assess',
    }, context);
    expect(result.question).toBe('');
    expect(texts(result).join('|')).not.toContain('自评');
    expect(result.quickReplies.length).toBeGreaterThan(0);
  });
});

/**
 * 开场引导的「两种形态」收敛（2026-11-02 走查：同一节课出现两个一样的问题）。
 * 根因两条：① 落库正文曾把 question 拼进 message（面板一行 + 气泡里又一句）；
 * ② message 与 question 同为空/同时有值时，同一句话占了两个渲染位。
 */
describe('ensureOpeningActionLine：message 与 question 不重复承载同一句', () => {
  it('message 缺失时由 question 顶替，question 位清空（同一句只占一个渲染位）', () => {
    const result = ensureOpeningActionLine({
      message: '',
      question: '你平时做这类题，是先找时间词还是先凭语感？',
      quickReplies: [{ text: '先讲「时间标志词」' }],
      mode: 'self-assess',
    }, context);

    expect(result.message).toBe('你平时做这类题，是先找时间词还是先凭语感？');
    expect(result.question).toBe('');
    // 没有 question 时，chip 里悬空的「自评」也一并剥掉
    expect(texts(result).join('|')).not.toContain('自评');
  });

  it('message 与 question 同时在场但已有动作：message 保留，question 让位（只留一条行动线）', () => {
    const result = ensureOpeningActionLine({
      message: '这节课拿六个句子练一件事。',
      question: '你平时做这类题，是先扫时间词还是先凭语感？',
      quickReplies: [{ text: '先讲「时间标志词」' }],
      mode: 'self-assess',
    }, context);

    expect(result.message).toBe('这节课拿六个句子练一件事。');
    expect(result.question).toBe('');
    expect(result.message).not.toContain('你平时做这类题');
  });

  it('message 与 question 都为空时给出可渲染的空态（不留 undefined 字面量）', () => {
    const result = ensureOpeningActionLine({ message: '', question: '', quickReplies: [], mode: 'self-assess' }, context);
    expect(result.message).toBe('');
    expect(result.question).toBe('');
    expect(result.quickReplies.length).toBeGreaterThan(0);
  });

  it('message 已直出具体问题且 quickReplies 为空时，不强塞无关的兜底动作按钮', () => {
    const result = ensureOpeningActionLine({
      message: '按《乡土本色》口径判一下：牧民随水草一年搬四次家，能不能说他们「土气」？',
      question: '',
      quickReplies: [],
      mode: 'self-assess',
    }, context);
    expect(result.question).toBe('');
    expect(result.quickReplies).toEqual([]);
  });

  it('message 已直入主题并抛出开放问题时，即使模型附带了 quickReplies 也一并清空', () => {
    const result = ensureOpeningActionLine({
      message: '《文字下乡》不是替乡下人辩解，而是拆「不识字 = 愚」这一跳。你觉得从「不识字」跳到「智力低」中间到底漏了什么条件？',
      question: '',
      quickReplies: [{ text: '先拆第一段' }, { text: '看「面对面」那句' }],
      mode: 'example-first',
    }, context);
    expect(result.question).toBe('');
    expect(result.quickReplies).toEqual([]);
  });

  it('message 以自然祈使句式直接邀请开口（句号收尾）时，也不再强塞万能模板兜底按钮', () => {
    const result = ensureOpeningActionLine({
      message: '1938 年抗战刚打快一年，社会上对前途吵成了一锅粥。先挑一段你最有感触的说法，说说它把结局押在了哪些条件上。',
      question: '',
      quickReplies: [],
      mode: 'example-first',
    }, context);
    expect(result.question).toBe('');
    expect(result.quickReplies).toEqual([]);
  });
});
