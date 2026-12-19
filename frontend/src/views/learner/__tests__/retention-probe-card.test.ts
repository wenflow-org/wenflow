import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const getRetentionProbesDue = vi.hoisted(() => vi.fn());
const answerRetentionProbe = vi.hoisted(() => vi.fn());

vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: { getRetentionProbesDue, answerRetentionProbe },
}));
vi.mock('@/utils/toast', () => ({ toast: { error: vi.fn(), info: vi.fn() } }));

import RetentionProbeCard from '../learning/RetentionProbeCard.vue';

const dueItem = (overrides: Record<string, unknown> = {}) => ({
  id: 'rp-1',
  conceptKey: '动量定理把气流下偏转为升力',
  label: '动量定理把气流下偏转为升力',
  subject: '空气动力学中的升力产生机制',
  scheduledAt: '2026-12-19T03:26:19.753Z',
  windowEndsAt: '2026-12-21T03:26:19.753Z',
  attempts: 0,
  question: {
    question: '下列哪种说法正确？',
    type: 'single_choice',
    options: [{ id: 'A', text: '记得住的说法' }, { id: 'B', text: '干扰项' }],
  },
  ...overrides,
});

const buttonByText = (w: ReturnType<typeof mount>, text: string) =>
  w.findAll('button').find((b) => b.text().includes(text));

describe('RetentionProbeCard：隔日小测折叠入口 / 一次一题 / 来源', () => {
  beforeEach(() => {
    getRetentionProbesDue.mockReset();
    answerRetentionProbe.mockReset();
    getRetentionProbesDue.mockResolvedValue([dueItem(), dueItem({ id: 'rp-2', label: '环量同时给出上下表面速度差', question: { question: '第二题？', type: 'single_choice', options: [{ id: 'A', text: '对' }] } })]);
    answerRetentionProbe.mockImplementation(async (id: string) => ({ passed: id === 'rp-1', detail: id === 'rp-1' ? '这就是动量定理。' : '再回看环量。' }));
  });

  it('默认为折叠入口：不铺开题面，显示待答数与来源', async () => {
    const w = mount(RetentionProbeCard);
    await flushPromises();
    expect(w.find('.probe').exists()).toBe(true);
    expect(w.find('.probe__q').exists()).toBe(false);
    expect(w.find('.probe__count').text()).toContain('2 题待答');
    expect(w.find('.probe__source').text()).toContain('空气动力学中的升力产生机制');
    expect(buttonByText(w, '开始小测')).toBeTruthy();
  });

  it('展开后一次一题；作答就地反馈；下一题后完成收起', async () => {
    const w = mount(RetentionProbeCard);
    await flushPromises();
    await buttonByText(w, '开始小测')!.trigger('click');
    expect(w.find('.probe__q').text()).toContain('下列哪种说法正确');
    expect(w.find('.probe__progress').text()).toContain('第 1 / 2 题');
    await buttonByText(w, '记得住的说法')!.trigger('click');
    await flushPromises();
    expect(answerRetentionProbe).toHaveBeenCalledWith('rp-1', 'A');
    expect(w.find('.probe__verdict').text()).toContain('还记得');
    expect(w.find('.probe__q').text()).toContain('下列哪种说法正确');
    await buttonByText(w, '下一题')!.trigger('click');
    expect(w.find('.probe__progress').text()).toContain('第 2 / 2 题');
    expect(w.find('.probe__q').text()).toContain('第二题');
    await buttonByText(w, '对')!.trigger('click');
    await flushPromises();
    expect(w.find('.probe__verdict').text()).toContain('这次没答对');
    await buttonByText(w, '完成')!.trigger('click');
    expect(w.find('.probe__q').exists()).toBe(false);
    expect(w.find('.probe__count').text()).toContain('已完成');
    expect(w.find('.probe__source').exists()).toBe(true);
  });

  it('多来源时折叠态只报主题数，题面下标具体来源', async () => {
    getRetentionProbesDue.mockResolvedValue([
      dueItem(),
      dueItem({ id: 'rp-3', subject: '大语言模型下一词训练、幻觉与能力边界', label: '交叉熵' }),
    ]);
    const w = mount(RetentionProbeCard);
    await flushPromises();
    expect(w.find('.probe__source').text()).toContain('2 个学习主题');
    await buttonByText(w, '开始小测')!.trigger('click');
    expect(w.find('.probe__qsource').text()).toContain('空气动力学中的升力产生机制');
  });

  it('读取失败显示重试，不伪装成无到期', async () => {
    getRetentionProbesDue.mockRejectedValueOnce(new Error('boom'));
    const w = mount(RetentionProbeCard);
    await flushPromises();
    expect(w.find('.probe__error').text()).toContain('暂时取不到');
    await buttonByText(w, '重试')!.trigger('click');
    await flushPromises();
    expect(w.find('.probe__error').exists()).toBe(false);
    expect(w.find('.probe__count').text()).toContain('2 题待答');
  });
});
