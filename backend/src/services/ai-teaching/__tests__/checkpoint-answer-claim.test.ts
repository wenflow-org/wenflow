/**
 * 判错回合的「答案指认」硬门（2026-12-04 外部深测 P0-1）。
 *
 * 病历单：第 2 课课末题，代码判错（答案键不是 C），老师回复原文
 * 「…才是该拦的类型错误，对应的是 C。」——反馈明确说正确答案是 C，同时判定学员选 C 错。
 * 根因：`controls.checkpointVerdict.correctAnswer` 只在答对/重答次数用完时注入；
 * 学员还能重答的回合里模型没有答案键，它对「正确答案」的任何指认都是猜测。
 */
import {
  buildGroundedFailedCheckpointReply,
  stripUngroundedAnswerClaims,
} from '../checkpoint-feedback-guard';

const checkpoint = {
  question: '哪一行应被拦下？',
  options: [
    { id: 'A', text: '1200 写在序号列、金额列放文字' },
    { id: 'B', text: '1200 写在明细列、金额列放文字' },
    { id: 'C', text: '1200 写在明细列、序号列放文字' },
    { id: 'D', text: '1200 写在金额列、明细列放文字' },
  ],
  correctOptionIds: ['B'],
};

const guard = (reply: string, params: { passed?: boolean; answerKeyShared?: boolean } = {}) =>
  stripUngroundedAnswerClaims(reply, checkpoint, {
    passed: params.passed ?? false,
    answerKeyShared: params.answerKeyShared ?? false,
  });

describe('stripUngroundedAnswerClaims：判错且未共享答案键', () => {
  it('实录 P0-1：「对应的是 C」与答案键 B 冲突 → 不再出现错误指认', () => {
    const reply = '「1200 写在明细列、金额列放文字」才是该拦的类型错误，对应的是 C。';
    const out = guard(reply);
    expect(out.applied).toBe(true);
    expect(out.contradicted).toBe(true);
    expect(out.claimedOptionId).toBe('C');
    // 整句都是错误指认 → 换成确定性失败反馈（只复述题面，不给答案）
    expect(out.reply).toBe(buildGroundedFailedCheckpointReply(checkpoint));
    expect(out.reply).not.toContain('对应的是 C');
    expect(out.reply).toContain('这题还没对');
    expect(out.reply).not.toContain('正确答案');
  });

  it('「这题不对，正确的是 B」：即使猜中了答案键也不能提前泄题', () => {
    const out = guard('这题不对，正确的是 B。再看一眼金额列放的是什么。');
    expect(out.applied).toBe(true);
    expect(out.contradicted).toBe(false);
    expect(out.reply).not.toContain('正确的是 B');
    expect(out.reply).toContain('再看一眼金额列放的是什么');
  });

  it('选项原文 + 肯定措辞的指认也剥离', () => {
    const out = guard('应该是「1200 写在明细列、金额列放文字」这一行。先回到表头，看看金额列放的是什么。');
    expect(out.applied).toBe(true);
    expect(out.reply).not.toContain('1200 写在明细列、金额列放文字');
    expect(out.reply).toContain('先回到表头');
  });

  it('假设句 / 学员选择描述 / 排除句都不是「指认正确答案」', () => {
    const hypothetical = '如果选 C 就错了，因为金额列是文本。';
    expect(guard(hypothetical).applied).toBe(false);
    const studentChoice = '你选的是 C，我们再看看金额列放的是什么。';
    expect(guard(studentChoice).applied).toBe(false);
    const excluded = '先排除 C，因为它把文字放进了金额列。';
    expect(guard(excluded).applied).toBe(false);
  });

  it('答对 / 已共享答案键（重答次数用完）时不启用', () => {
    expect(guard('正确的是 B。', { passed: true }).applied).toBe(false);
    expect(guard('正确的是 B。', { answerKeyShared: true }).applied).toBe(false);
  });

  it('没有答案键的检查点无从判定，不改写', () => {
    const out = stripUngroundedAnswerClaims('对应的是 C。', { ...checkpoint, correctOptionIds: [] }, {
      passed: false,
      answerKeyShared: false,
    });
    expect(out.applied).toBe(true);
    expect(out.contradicted).toBe(false);
  });
});
