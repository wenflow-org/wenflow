/**
 * A10 课后采纳卡：pending / 空 / 接受成功 / 失败 / 缺接口 / 已 accepted / 跳转 / 无 pathId。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import EmergentAdoptionCard from '../EmergentAdoptionCard.vue';

const pushMock = vi.hoisted(() => vi.fn());
vi.mock('vue-router', () => ({ useRouter: () => ({ push: pushMock, back: vi.fn() }) }));

const aiMock = vi.hoisted(() => ({ list: vi.fn(), accept: vi.fn() }));
vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: { listAdoptableEmergentCandidates: aiMock.list, acceptEmergentCandidates: aiMock.accept },
}));

const toastMock = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('@/utils/toast', () => ({ toast: toastMock }));

import { aiTeachingAPI, type AdoptableEmergentCandidate } from '@/api/aiTeaching';

function candidate(candidateId: string, state: 'pending' | 'accepted' = 'pending', sessionId = 'sess-1'): AdoptableEmergentCandidate {
  return {
    candidateId, label: `发现 ${candidateId}`, claim: `主张 ${candidateId}`,
    kind: 'new_knowledge_point', quote: `学生原话 ${candidateId}`, sessionId, taskId: 'task-1',
    anchorKc: '成本曲线', anchorNodeId: 'node-cost', anchorNodeLabel: '成本曲线', state,
  };
}

async function mountCard(pathId = 'path-1', sessionId?: string) {
  const w = mount(EmergentAdoptionCard, { props: { pathId, ...(sessionId ? { sessionId } : {}) } });
  await flushPromises();
  return w;
}

describe('EmergentAdoptionCard（A10 课后采纳卡）', () => {
  beforeEach(() => {
    aiMock.list.mockReset();
    aiMock.accept.mockReset();
    toastMock.success.mockReset();
    toastMock.error.mockReset();
    pushMock.mockReset();
  });

  it('pending：展示 label / claim / quote / 锚点 / 待验证；未勾选禁点，勾选后可提交', async () => {
    aiMock.list.mockResolvedValue([candidate('c1')]);
    const w = await mountCard();

    expect(aiMock.list).toHaveBeenCalledWith('path-1');
    const card = w.find('.ea-card');
    expect(card.exists()).toBe(true);
    expect(card.text()).toContain('发现 c1');
    expect(card.text()).toContain('主张 c1');
    expect(card.text()).toContain('学生原话 c1');
    expect(card.text()).toContain('锚点：成本曲线');
    expect(card.text()).toContain('待验证');
    expect(card.find('.ea-card__accept').attributes('disabled')).toBeDefined();

    await w.find('.eac-item__checkbox').setValue(true);
    expect(w.find('.ea-card__accept').attributes('disabled')).toBeUndefined();
    expect(w.find('.ea-card__picked').text()).toContain('已选 1 条');
  });

  /**
   * 2026-12-24 真人走查：课后「课堂补充发现」的引用块把老师原话里的 **加粗** 原样露出，
   * 学员看到「**快系统**」「**慢系统**」这种星号。引用是证据原文——只收标记，不改词。
   */
  it('引用里的 markdown 强调标记不上屏，正文一个字不改', async () => {
    aiMock.list.mockResolvedValue([{
      ...candidate('c-quote'),
      quote: '被问「为什么」时，慢系统手里只有能说出口的材料——**快系统**的加工没进报告通道。',
    }]);
    const w = await mountCard();
    const quote = w.find('.eac-item__quote').text();
    expect(quote).not.toContain('**');
    expect(quote).toContain('快系统的加工没进报告通道');
    expect(quote).toContain('慢系统手里只有能说出口的材料');
  });

  it('空列表：整卡不渲染', async () => {
    aiMock.list.mockResolvedValue([]);
    const w = await mountCard();
    expect(w.find('.ea-card').exists()).toBe(false);
  });

  it('拉取失败 fail-open：整卡不渲染、不抛错', async () => {
    aiMock.list.mockRejectedValue(new Error('network down'));
    const w = await mountCard();
    expect(w.find('.ea-card').exists()).toBe(false);
    expect(w.html()).toContain('<!--');
  });

  it('缺 API 成员 fail-open：整卡不渲染（老后端 / 旧 mock 不炸页面）', async () => {
    const api = aiTeachingAPI as unknown as Record<string, unknown>;
    const original = api.listAdoptableEmergentCandidates;
    delete api.listAdoptableEmergentCandidates;
    try {
      const w = await mountCard();
      expect(w.find('.ea-card').exists()).toBe(false);
    } finally {
      api.listAdoptableEmergentCandidates = original;
    }
  });

  it('接受成功：learner-accept(pathId, ids) → 标 accepted、不可重复点、提示下次调整生效', async () => {
    aiMock.list.mockResolvedValue([candidate('c1'), candidate('c2'), candidate('c3', 'accepted')]);
    aiMock.accept.mockResolvedValue({ accepted: ['c1'] });
    const w = await mountCard();

    expect(w.findAll('.eac-item--pending .eac-item__checkbox')).toHaveLength(2);
    await w.findAll('.eac-item--pending .eac-item__checkbox')[0].setValue(true);
    await w.find('.ea-card__accept').trigger('click');
    await flushPromises();

    expect(aiMock.accept).toHaveBeenCalledWith('path-1', ['c1']);
    expect(w.findAll('.eac-item[data-state="accepted"]')).toHaveLength(2);
    expect(w.findAll('.eac-item--pending .eac-item__checkbox')).toHaveLength(1);
    expect(w.find('.ea-card__notice--ok').text()).toBe('已纳入待采用；下次调整学习路径时生效');
    expect(w.text()).toContain('✓ 已纳入待采用');
    expect(toastMock.success).toHaveBeenCalledWith('已纳入待采用；下次调整学习路径时生效');
    // c1 已 accepted → 不存在可重复点的勾选框；剩余 c2 未勾选，提交键禁用
    expect(w.find('.ea-card__accept').attributes('disabled')).toBeDefined();
  });

  it('接受失败：提示错误、不标 accepted、保留勾选可重试', async () => {
    aiMock.list.mockResolvedValue([candidate('c1')]);
    aiMock.accept.mockRejectedValue(new Error('boom'));
    const w = await mountCard();
    await w.find('.eac-item__checkbox').setValue(true);
    await w.find('.ea-card__accept').trigger('click');
    await flushPromises();

    expect(aiMock.accept).toHaveBeenCalledWith('path-1', ['c1']);
    expect(w.find('.ea-card__notice--error').text()).toContain('暂时没能纳入');
    expect(w.findAll('.eac-item[data-state="pending"]')).toHaveLength(1);
    expect(w.findAll('.eac-item[data-state="accepted"]')).toHaveLength(0);
    expect((w.find('.eac-item__checkbox').element as HTMLInputElement).checked).toBe(true);
    expect(toastMock.error).toHaveBeenCalled();
    expect(w.find('.ea-card__accept').attributes('disabled')).toBeUndefined();
  });

  it('部分成功：只标 accepted 的，剩余勾选保留并提示可重试', async () => {
    aiMock.list.mockResolvedValue([candidate('c1'), candidate('c2')]);
    aiMock.accept.mockResolvedValue({ accepted: ['c1'] });
    const w = await mountCard();
    const boxes = w.findAll('.eac-item__checkbox');
    await boxes[0].setValue(true);
    await boxes[1].setValue(true);
    await w.find('.ea-card__accept').trigger('click');
    await flushPromises();

    expect(aiMock.accept).toHaveBeenCalledWith('path-1', ['c1', 'c2']);
    expect(w.findAll('.eac-item[data-state="accepted"]')).toHaveLength(1);
    expect(w.findAll('.eac-item[data-state="pending"]')).toHaveLength(1);
    expect(w.find('.ea-card__notice--error').exists()).toBe(true);
    expect((w.find('.eac-item--pending .eac-item__checkbox').element as HTMLInputElement).checked).toBe(true);
  });

  it('已 accepted：只读展示不可重复点，无勾选框/提交键，可跳到路径页', async () => {
    aiMock.list.mockResolvedValue([candidate('c1', 'accepted'), candidate('c2', 'accepted')]);
    const w = await mountCard();

    expect(w.findAll('.eac-item[data-state="accepted"]')).toHaveLength(2);
    expect(w.findAll('input[type="checkbox"]')).toHaveLength(0);
    expect(w.find('.ea-card__accept').exists()).toBe(false);
    expect(w.text()).toContain('✓ 已纳入待采用');
    expect(w.find('.ea-card__notice--muted').text()).toContain('下次调整学习路径时生效');

    await w.find('.ea-card__path').trigger('click');
    expect(pushMock).toHaveBeenCalledWith({ path: '/learning-path/path-1', query: { adjust: 'ai' } });
  });

  it('无 pathId：不请求、不渲染', async () => {
    const w = await mountCard('');
    expect(aiMock.list).not.toHaveBeenCalled();
    expect(w.find('.ea-card').exists()).toBe(false);
  });


  it('传 sessionId：本次课堂的发现置顶，历史候选收进折叠区，不再被“11 条”淹没', async () => {
    aiMock.list.mockResolvedValue([
      candidate('h1', 'pending', 'sess-old'),
      candidate('c1', 'pending', 'sess-current'),
      candidate('c2', 'pending', 'sess-current'),
      candidate('h2', 'accepted', 'sess-old'),
    ]);
    const w = await mountCard('path-1', 'sess-current');
    expect(w.find('.ea-card__scope').text()).toBe('本次课堂的发现');
    expect(w.find('.ea-card__primary').text()).toContain('发现 c1');
    expect(w.find('.ea-card__primary').text()).not.toContain('发现 h1');
    expect(w.find('.ea-card__count').text()).toContain('本次 2 条待决定');
    const history = w.find('.ea-card__history');
    expect(history.exists()).toBe(true);
    expect(history.find('summary').text()).toContain('另有 2 条以往课堂的补充发现');
    expect(history.text()).toContain('发现 h1');
    expect(history.text()).toContain('✓ 已纳入待采用');
    await w.find('.ea-card__primary .eac-item__checkbox').setValue(true);
    expect(w.find('.ea-card__accept').attributes('disabled')).toBeUndefined();
    w.unmount();
  });
});
