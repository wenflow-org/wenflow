/**
 * 求助行为分档归一（2026-12-09 由自由文本收紧为三档强枚举）。
 *
 * 背景：现代版本 359 轮里只有 19 轮（5.3%）带这个字段，写法五花八门（"执行性求助：…"、
 * "…（avoidant/avoidi…"），统计与软拦截都用不上。提示词已改成三档枚举，存量自由文本
 * 仍需能归进档位（历史消息、夹具、旧库）。
 */
import { normalizeHelpSeekingType } from '../teaching-turn.normalizers';

describe('normalizeHelpSeekingType：枚举直传', () => {
  it.each(['instrumental', 'executive', 'avoidant'])('%s 原样通过', (value) => {
    expect(normalizeHelpSeekingType(value)).toEqual({ helpSeekingType: value });
  });

  it('大小写/空白归一', () => {
    expect(normalizeHelpSeekingType('  Executive ')).toEqual({ helpSeekingType: 'executive' });
  });
});

describe('normalizeHelpSeekingType：存量自由文本归类', () => {
  it.each([
    ['执行性求助：直接索要下一步指令，回避实际任务产出', 'executive'],
    ['直接要答案，希望跳过思考过程', 'executive'],
    ['工具性求助：主动要下一步，倾向自己继续尝试', 'instrumental'],
    ['要最小提示，想自己再试一下', 'instrumental'],
    ['回避性求助：转移话题拖延', 'avoidant'],
  ])('%s → %s', (raw, expected) => {
    expect(normalizeHelpSeekingType(raw)).toEqual({ helpSeekingType: expected });
  });

  it('中英矛盾时按中文标签归类（「执行性求助（avoidant…）」→ executive）', () => {
    expect(normalizeHelpSeekingType('执行性求助：连续多轮索要指令（avoidant/avoidi'))
      .toEqual({ helpSeekingType: 'executive' });
  });

  it('只有英文参考词时按英文归类', () => {
    expect(normalizeHelpSeekingType('student keeps asking for steps (executive)'))
      .toEqual({ helpSeekingType: 'executive' });
  });
});

describe('normalizeHelpSeekingType：丢弃不可归类值', () => {
  it.each([undefined, null, 42, '', '   ', '学生想要更多例子'])('非三档输入不落键：%p', (value) => {
    expect(normalizeHelpSeekingType(value)).toEqual({});
  });
});
