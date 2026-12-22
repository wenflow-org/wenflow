/**
 * 顶栏页面搜索 · 关键词落页签（2026-12-12 点击走查）。
 *
 * 实测缺陷：搜「公告」命中的是运营中心 keywords（manifest），但落地只按 scene.id 跳
 * /admin/ops-hub，永远停在默认「反馈」页签——搜到了却看不到搜的那一栏。
 * 现在页签名命中时带 ?tab= 直达：公告 → announce、成就 → achievements、站内通知 → inapp。
 */
import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { ref } from 'vue';
import { createRouter, createMemoryHistory } from 'vue-router';
import Shell from '../Shell.vue';

vi.mock('@/api/adminApi', () => ({
  adminAuthApi: { logout: vi.fn(async () => ({ data: {} })) },
  clearAdminSession: vi.fn()
}));

vi.mock('../live', () => ({
  loadLiveData: vi.fn(async () => undefined),
  liveLoading: ref(false),
  liveNavBadges: ref<Record<string, string>>({}),
  liveNavDots: ref<Record<string, string>>({}),
  liveOpsBadgeBreakdown: ref({ feedback: 0, drafts: 0 }),
  alarmNavBadges: new Set<string>([]),
  exceptionNavBadges: new Set<string>([])
}));

async function mountShell() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/admin/:page?', component: { template: '<div />' } }] });
  await router.push('/admin/overview');
  await router.isReady();
  const wrapper = mount(Shell, { props: { current: 'overview', release: true }, global: { plugins: [router] } });
  return wrapper;
}

async function searchAndClick(wrapper: ReturnType<typeof mount>, query: string, hitLabel = '') {
  await wrapper.find('.mshell__search-input').setValue(query);
  await flushPromises();
  const hits = wrapper.findAll('.mshell__search-hit');
  expect(hits.length, `「${query}」应有页面命中`).toBeGreaterThan(0);
  const hit = hitLabel ? hits.find((h) => h.text().includes(hitLabel)) : hits[0];
  expect(hit, `「${query}」应命中「${hitLabel}」`).toBeTruthy();
  await hit!.trigger('click');
  await flushPromises();
  const events = wrapper.emitted('navigate') || [];
  return events[events.length - 1] as [string, Record<string, string>?];
}

describe('顶栏搜索 · 页签关键词直达', () => {
  it.each([
    ['公告', 'announce'],
    ['成就', 'achievements'],
    ['站内通知', 'inapp'],
    ['反馈', 'feedback'],
    // 2026-12-16 合并后运营中心新增「平台方向」页签：检索词 + 落点必须一起登记。
    ['平台方向', 'topic'],
    ['专题包', 'topic'],
    ['专题', 'topic'],
  ])('搜「%s」→ 运营中心 ?tab=%s', async (query, tab) => {
    const wrapper = await mountShell();
    const last = await searchAndClick(wrapper, query);
    expect(last[0]).toBe('ops-hub');
    expect(last[1]).toEqual({ tab });
    wrapper.unmount();
  });

  it.each([
    ['运维工具', 'tools'],
    ['后台任务', 'tools'],
    ['任务队列', 'tools'],
    ['重排', 'tools'],
    ['结算', 'tools'],
    ['重试', 'tools'],
  ])('搜「%s」→ 系统设置 ?tab=%s（运维工具 2026-12-17 收进系统设置）', async (query, tab) => {
    const wrapper = await mountShell();
    const last = await searchAndClick(wrapper, query, '系统设置');
    expect(last[0]).toBe('system-settings');
    expect(last[1]).toEqual({ tab });
    wrapper.unmount();
  });

  it.each([
    ['答案暴露', 'answer-exposure'],
    ['答案暴露日志', 'answer-exposure'],
    ['暴露日志', 'answer-exposure'],
  ])('搜「%s」→ 执行日志 ?tab=%s（答案暴露日志 2026-12-22 并入）', async (query, tab) => {
    const wrapper = await mountShell();
    const last = await searchAndClick(wrapper, query, '执行日志');
    expect(last[0]).toBe('execution-logs');
    expect(last[1]).toEqual({ tab });
    wrapper.unmount();
  });

  it('只登记了「待办」这类非页签名时仍落默认页签（不乱猜 tab）', async () => {
    const wrapper = await mountShell();
    const last = await searchAndClick(wrapper, '待办', '运营中心');
    expect(last).toEqual(['ops-hub']);
    wrapper.unmount();
  });

  it('键盘 Enter 与鼠标点击同口径：关键词命中也要带 ?tab=（此前 Enter 丢 keyword 落到反馈）', async () => {
    const wrapper = await mountShell();
    await wrapper.find('.mshell__search-input').setValue('平台方向');
    await flushPromises();
    await wrapper.find('.mshell__search-input').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    const events = wrapper.emitted('navigate') || [];
    expect(events[events.length - 1]).toEqual(['ops-hub', { tab: 'topic' }]);
    wrapper.unmount();
  });
});
