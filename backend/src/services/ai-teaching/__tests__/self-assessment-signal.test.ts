/**
 * 隐藏自评信号：从学生本轮原话确定性提取（2026-11-30 源头修复）。
 *
 * 契约（口径见 self-assessment-signal.ts 头注）：
 * - high / low 只认第一人称的自评表述；对事情本身的描述、让步式、对过去的回顾不算
 * - high 与 low 同现、打了折扣的掌握、对某一点拿不准、留余地的答案 → medium
 * - 礼貌应答与正常作答不给信号（不落键）
 *
 * 用例全部取自 dev.db 里的真实学生原话（去标识后截短）与回放核对时发现的误判。
 */
import {
  deriveSelfAssessmentSignal,
  selfAssessmentSignalField,
} from '../self-assessment-signal';

type Case = readonly [text: string, expected: 'high' | 'medium' | 'low' | undefined];

const HIGH: Case[] = [
  ['这个简单，我懂了', 'high'],
  ['原来如此', 'high'],
  ['我懂了', 'high'],
  ['看懂了', 'high'],
  ['搞清楚了', 'high'],
  ['这条我确认会了。违约金那段原文我手上有。', 'high'],
  ['这个我有把握', 'high'],
  ['这样心里就有底了', 'high'],
  // 过去框架：「之前没搞懂」是回顾，「现在懂了」才是本轮自评
  ['我之前一直没搞懂，现在懂了', 'high'],
  ['刚才卡住了，现在懂了', 'high'],
  ['明白了，就是看这笔钱现在卡在银行手里没动', 'high'],
];

const LOW: Case[] = [
  ['没懂', 'low'],
  ['不太懂了', 'low'],
  ['没搞懂留存收益和未分配利润的关系', 'low'],
  ['我不懂为什么没写清楚也算写到了', 'low'],
  ['这题我不会做', 'low'],
  ['我不会。', 'low'],
  ['我完全不会', 'low'],
  ['完全不会', 'low'],
  ['根本不会用', 'low'],
  ['好难', 'low'],
  ['我很难反驳', 'low'],
  ['没思路', 'low'],
  ['没把握', 'low'],
  ['我没有把握', 'low'],
  ['心里没底', 'low'],
  ['我卡住了', 'low'],
  ['就卡在怎么判断数据源是否独立', 'low'],
  ['卡住了：我没想明白怎么让请求发得出去', 'low'],
  ['我怕到时候还是会卡住', 'low'],
  ['我有点懵', 'low'],
  ['我还是会懵', 'low'],
  ['只能凭感觉蒙', 'low'],
  ['我有点慌', 'low'],
  ['一遇到生词就慌', 'low'],
  ['我其实心里没底，还是有点虚', 'low'],
  ['我确实不擅长结构化表达', 'low'],
  ['我可能理解错了', 'low'],
  ['没听太懂', 'low'],
  ['我其实没太听懂那个分量折一次是什么意思', 'low'],
  ['我根本没跟上来', 'low'],
  ['我看不懂这个图', 'low'],
  ['老师我没听懂', 'low'],
  ['不太懂，能再讲讲吗', 'low'],
  ['合上原文后脑子一片空白', 'low'],
  ['三个阶段的产物老是记混', 'low'],
  ['35%是我猜的，因为没记清楚去年的基数', 'low'],
  ['怕这次也学不进去', 'low'],
  ['光看着这些数据我脑子还是乱', 'low'],
  ['我心里还是有点打鼓', 'low'],
];

const MEDIUM: Case[] = [
  ['存货减少那应该是加项吧？', 'medium'],
  ['我懂了一点', 'medium'],
  ['有点懂了', 'medium'],
  ['懂了，但我手头合同还没影，心里还是没底', 'medium'],
  ['懂了，剩下的那几笔我拿不准哪笔算钱动了', 'medium'],
  ['我不太确定', 'medium'],
  ['拿不准', 'medium'],
  ['我卡在第一道门：算不算专项培训？第二道门我懂了。', 'medium'],
];

const NONE: Case[] = [
  ['好的', undefined],
  ['嗯', undefined],
  ['记住了', undefined],
  ['明白', undefined],
  ['好的，明天见。', undefined],
  ['A', undefined],
  ['继续', undefined],
  ['', undefined],
  // 对过去的回顾
  ['上次觉得都看懂了，结果一合上文档就忘了', undefined],
  ['懂了吗', undefined],
  // 对事情本身的描述
  ['他们会不会觉得我事多', undefined],
  ['交期还更稳了', undefined],
  ['不会拖到验收', undefined],
  ['我复述时不会改成「不一定」', undefined],
  ['根本不会同意', undefined],
  ['好难缠', undefined],
  ['很难受', undefined],
  ['不然这段很难算数', undefined],
  ['有没有思路', undefined],
  ['没把握住', undefined],
  ['没底线', undefined],
  ['卡在那批客户没成交', undefined],
  ['短信资质审核卡住了', undefined],
  ['直接报出数字，不会卡住', undefined],
  ['会一直卡在这个状态', undefined],
  ['我就想先搞清楚这个价格到底是哪一步被卡住的', undefined],
  ['我觉得最该卡在「到货」这帧', undefined],
  ['领导听得一脸懵', undefined],
  ['我头晕', undefined],
  ['我在内蒙古', undefined],
  ['CI 是它的不确定范围', undefined],
  ['有拿不准的再找您', undefined],
  ['那句太虚了', undefined],
  ['我不慌', undefined],
  ['让我看不懂的符号', undefined],
  ['学生听不懂', undefined],
  ['前端有个副本没跟上', undefined],
  ['好，我把依据换成「交期延迟会卡住下月产线排期」，再回去录', undefined],
  // 让步式：在说它不简单
  ['这题看着简单，其实挺吓人的', undefined],
  ['听起来挺简单的，但我之前试过根本没用', undefined],
  ['简单说，缓存里那份是旧的', undefined],
  ['能先给个简单的填空模板吗', undefined],
];

describe('deriveSelfAssessmentSignal', () => {
  it.each<[string, Case[]]>([['high', HIGH], ['low', LOW], ['medium', MEDIUM], ['none', NONE]])(
    '%s 类用例全部命中',
    (_label, cases) => {
      for (const [text, expected] of cases) {
        expect([text, deriveSelfAssessmentSignal(text)]).toEqual([text, expected]);
      }
    }
  );

  it('非字符串 / 空白输入不落键', () => {
    expect(deriveSelfAssessmentSignal(undefined)).toBeUndefined();
    expect(deriveSelfAssessmentSignal(null)).toBeUndefined();
    expect(deriveSelfAssessmentSignal('   \n ')).toBeUndefined();
  });

  it('同一句话永远给同一个结果（正则不带全局状态泄漏）', () => {
    const text = '我懂了，但没搞懂为什么';
    const first = deriveSelfAssessmentSignal(text);
    for (let index = 0; index < 3; index += 1) {
      expect(deriveSelfAssessmentSignal(text)).toBe(first);
    }
  });
});

describe('selfAssessmentSignalField', () => {
  it('有信号才落键，形状与旧归一化一致', () => {
    expect(selfAssessmentSignalField('我懂了')).toEqual({ selfAssessmentSignal: 'high' });
    expect(selfAssessmentSignalField('好的')).toEqual({});
  });
});
