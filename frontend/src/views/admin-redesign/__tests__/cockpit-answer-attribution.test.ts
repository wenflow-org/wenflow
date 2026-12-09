// @vitest-environment node
/**
 * 检查点作答归属（2026-12-08 外部走查 P0-2）。
 *
 * 真实事故：学员先答了原题（01:24:02），答错后系统换表征重问（题面改了），学员再答
 * （01:48:15）。checkpointHistory 按题追加，读侧此前按「提交时间前最近一条学员消息」回捞
 * 作答，于是重问那次（passed:false）被配上了**原题**的答案——评估页/座舱显示一对
 * 「学员没见过的题面 + 他对另一道题的回答」，比空白占位更糟。
 *
 * 修法：写入侧给作答消息带上 checkpointId（不带作答原文，隐私取舍不变），读侧优先按
 * id 精确配对，存量消息无 id 时才回退按时间邻近（并在评估页标注「从课堂对话推断」）。
 */
import { describe, expect, it } from 'vitest';
import { mergeLearnTimeline, transcriptMessages } from '../cockpitFormat';

const msg = (role: string, content: string, timestamp: string, extra: Record<string, unknown> = {}) => ({
  role,
  content,
  timestamp,
  ...extra,
});

describe('cockpitFormat · 检查点作答归属（P0-2）', () => {
  it('重问后：两个检查点各配自己的答案，不再串到原题', () => {
    const messages = transcriptMessages([
      msg('assistant', '原题：第②帧的结论为什么立不住？', '2026-12-08T01:20:00.000Z'),
      msg('user', '我的答案：缺了排除其他原因这一环', '2026-12-08T01:24:02.000Z', { checkpointId: 'cp_old' }),
      msg('assistant', '换个问法：对照板上全图，第⑤帧缺「补上对照」会导致什么？', '2026-12-08T01:40:00.000Z'),
      msg('user', '我的答案：结论没有证据支撑', '2026-12-08T01:48:15.000Z', { checkpointId: 'cp_new' }),
    ]);

    const checkpoints = [
      // 原题：通过了
      { checkpointId: 'cp_old', question: '第②帧的结论为什么立不住？', passed: true, submittedAt: '2026-12-08T01:24:05.000Z' },
      // 重问：未通过（submittedAt 晚于作答本身，真实样本里也是这样）
      { checkpointId: 'cp_new', question: '对照板上全图，第⑤帧缺「补上对照」会导致什么？', passed: false, submittedAt: '2026-12-08T01:48:20.000Z' },
    ];

    const entries = mergeLearnTimeline(messages, checkpoints as never);
    const cards = entries.filter((e) => e.kind === 'checkpoint') as Array<{ checkpoint: { checkpointId?: string; answerText?: string } }>;
    expect(cards).toHaveLength(2);

    const byId = (id: string) => cards.find((c) => c.checkpoint.checkpointId === id)!.checkpoint;
    // 关键断言：各自配自己的答案
    expect(byId('cp_old').answerText).toContain('排除其他原因');
    expect(byId('cp_new').answerText).toContain('没有证据支撑');
    // 反例守卫：重问那张绝不能出现原题的答案
    expect(byId('cp_new').answerText).not.toContain('排除其他原因');
  });

  it('存量消息没有 checkpointId：回退按时间邻近，仍然能取到答案', () => {
    const messages = transcriptMessages([
      msg('assistant', '题目', '2026-12-08T01:20:00.000Z'),
      msg('user', '我的答案：旧会话的作答', '2026-12-08T01:24:02.000Z'),
    ]);
    const checkpoints = [
      { checkpointId: 'cp_legacy', question: '题目', passed: false, submittedAt: '2026-12-08T01:24:05.000Z' },
    ];
    const cards = mergeLearnTimeline(messages, checkpoints as never)
      .filter((e) => e.kind === 'checkpoint') as Array<{ checkpoint: { answerText?: string } }>;
    expect(cards[0].checkpoint.answerText).toContain('旧会话的作答');
  });

  it('transcriptMessages 透传 checkpointId（否则读侧无从精确配对）', () => {
    const out = transcriptMessages([
      msg('user', '我的答案：A', '2026-12-08T01:24:02.000Z', { checkpoint: true, checkpointId: 'cp_x' }),
    ]);
    expect(out[0].checkpointId).toBe('cp_x');
  });
});
