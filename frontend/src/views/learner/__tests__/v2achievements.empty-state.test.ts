/**
 * R13 成就页空态与筛选 URL 回归（2026-12-22）：
 * ① 空态文案按当前「状态 / 类型」筛选动态解释为什么为空，不再一律说「这个分类下还没有成就」；
 * ② 空态只保留一个出口（筛选栏的「清除筛选」），不再同时出现「清除筛选」+「查看全部」两个同义按钮；
 * ③ 状态筛选与类型筛选一起入 URL（?status=unlocked&type=efficiency）：深链 / 刷新 / 后退可还原；
 * ④ 『速成高手』（efficiency）用速度语义的 Gauge 图标；知识掌握（mastery）仍用 Brain，互不影响。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { Brain, Gauge } from 'lucide-vue-next';
import AchIcon from '@/views/admin/AchIcon.vue';
import { ACH_TYPE_ICON } from '@/views/admin/achievementIcons';

const getMock = vi.hoisted(() => vi.fn());
const h = vi.hoisted(() => ({
  route: { query: {} as Record<string, unknown> },
  replace: null as null | ReturnType<typeof vi.fn>
}));

vi.mock('@/utils/api', () => ({
  default: { get: getMock },
  USER_SESSION_KEY: 'wenflow_session',
  hasUserSession: () => false
}));
vi.mock('@/components/user/CapabilityShell.vue', () => ({ default: { template: '<div><slot /></div>' } }));
vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  h.route = reactive({ query: {} as Record<string, unknown> });
  h.replace = vi.fn(async (opts: { query?: Record<string, unknown> }) => {
    h.route.query = { ...(opts.query ?? {}) };
  });
  return { useRoute: () => h.route, useRouter: () => ({ replace: h.replace }) };
});

import V2Achievements from '../V2Achievements.vue';

function item(id: string, name: string, type: string, unlocked: boolean) {
  return {
    id, name, description: `${name}的条件`, type, unlocked,
    ...(unlocked ? { earnedAt: '2026-12-18T04:56:00' } : { progress: { current: 0, total: 1, percentage: 0 } })
  };
}

const ALL_LOCKED = [
  item('l1', '里程碑成就', 'milestone', false),
  item('l2', '完成度成就', 'completion', false)
];
const ALL_UNLOCKED = [
  item('u1', '里程碑成就', 'milestone', true),
  item('u2', '完成度成就', 'completion', true)
];
const MIXED = [
  item('u1', '里程碑成就', 'milestone', true),
  item('l1', '完成度成就', 'completion', false)
];

type Wrapper = Awaited<ReturnType<typeof mountAch>>;

async function mountAch(items: unknown[] = MIXED, query: Record<string, unknown> = {}) {
  h.route.query = { ...query };
  getMock.mockResolvedValue({ success: true, data: items });
  const w = mount(V2Achievements, {
    global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } }
  });
  await flushPromises();
  await nextTick();
  return w;
}

function chip(w: Wrapper, label: string) {
  const found = w.findAll('.filter').find((b) => b.text() === label);
  expect(found, `缺筛选 chip：${label}`).toBeTruthy();
  return found!;
}
function emptyMsg(w: Wrapper) {
  return w.find('.empty p').text();
}
function exitButtons(w: Wrapper) {
  return w.findAll('button').filter((b) => ['清除筛选', '查看全部', '查看全部成就'].includes(b.text()));
}

beforeEach(() => {
  h.route.query = {};
  h.replace?.mockClear();
  getMock.mockReset();
});

describe('R13 成就页：空态文案按当前筛选动态解释', () => {
  it('没有任何成就：说「还没有成就」，不出现「分类」措辞、不摆无意义按钮', async () => {
    const w = await mountAch([]);
    expect(emptyMsg(w)).toBe('还没有成就');
    expect(w.text()).not.toContain('分类');
    expect(w.find('.empty button').exists()).toBe(false);
    expect(w.find('.filters__clear').exists()).toBe(false);
    w.unmount();
  });

  it('已解锁筛选无结果 → 「还没有已解锁的成就」，唯一出口是「清除筛选」', async () => {
    const w = await mountAch(ALL_LOCKED);
    await chip(w, '已解锁').trigger('click');
    await nextTick();
    expect(emptyMsg(w)).toBe('还没有已解锁的成就');
    expect(w.find('.empty__hint').text()).toContain('完成任意一节学习课');
    expect(w.find('.empty__go').attributes('href')).toBe('/learning-paths');
    expect(w.text()).not.toContain('这个分类下还没有成就');
    // 空态不再自带「查看全部」按钮；整页只有一个清空状态+类型的出口
    expect(w.find('.empty button').exists()).toBe(false);
    expect(exitButtons(w).map((b) => b.text())).toEqual(['清除筛选']);
    await w.find('.filters__clear').trigger('click');
    await nextTick();
    expect(w.findAll('.ach-card').length).toBe(2);
    expect(w.find('.filters__clear').exists()).toBe(false);
    w.unmount();
  });

  it('未解锁筛选无结果（全部已解锁）→ 「全部成就都已解锁」', async () => {
    const w = await mountAch(ALL_UNLOCKED);
    await chip(w, '未解锁').trigger('click');
    await nextTick();
    expect(emptyMsg(w)).toBe('全部成就都已解锁');
    expect(w.find('.filters__clear').exists()).toBe(true);
    w.unmount();
  });

  it('仅类型筛选无结果 → 「这个类型下还没有成就」', async () => {
    const w = await mountAch(MIXED, { type: 'social' });
    expect(emptyMsg(w)).toBe('这个类型下还没有成就');
    expect(w.find('.filters__clear').exists()).toBe(true);
    w.unmount();
  });

  it('类型 + 已解锁组合无结果 → 「这个类型下还没有已解锁的成就」', async () => {
    const w = await mountAch(MIXED, { status: 'unlocked', type: 'completion' });
    expect(emptyMsg(w)).toBe('这个类型下还没有已解锁的成就');
    w.unmount();
  });

  it('类型 + 未解锁组合无结果 → 「这个类型下的成就都已解锁」', async () => {
    const w = await mountAch(MIXED, { status: 'locked', type: 'milestone' });
    expect(emptyMsg(w)).toBe('这个类型下的成就都已解锁');
    w.unmount();
  });

  it('空态唯一出口同时清空状态与类型，并回到全部成就', async () => {
    const w = await mountAch(MIXED, { status: 'unlocked', type: 'completion' });
    expect(exitButtons(w).map((b) => b.text())).toEqual(['清除筛选']);
    await w.find('.filters__clear').trigger('click');
    await nextTick();
    expect(w.findAll('.ach-card').length).toBe(2);
    expect(w.find('.filters__clear').exists()).toBe(false);
    expect(w.findAll('.filter--active').map((b) => b.text())).toEqual(['全部']);
    expect(h.route.query).toEqual({});
    w.unmount();
  });
});

describe('R13 成就页：状态/类型筛选入 URL', () => {
  it('深链 ?status=unlocked&type=milestone 直接还原筛选与选中态', async () => {
    const w = await mountAch(MIXED, { status: 'unlocked', type: 'milestone' });
    expect(w.findAll('.ach-card').length).toBe(1);
    expect(w.find('.ach-card__name').text()).toBe('里程碑成就');
    expect(chip(w, '已解锁').attributes('aria-pressed')).toBe('true');
    expect(chip(w, '里程碑').attributes('aria-pressed')).toBe('true');
    w.unmount();
  });

  it('无效 status 回落「全部」', async () => {
    const w = await mountAch(MIXED, { status: 'bogus' });
    expect(w.findAll('.ach-card').length).toBe(2);
    expect(chip(w, '全部').attributes('aria-pressed')).toBe('true');
    w.unmount();
  });

  it('点状态/类型 chip 写 URL：保留无关 query，all/空类型删键', async () => {
    const w = await mountAch(MIXED, { from: 'dashboard' });
    await chip(w, '已解锁').trigger('click');
    await nextTick();
    expect(h.replace).toHaveBeenLastCalledWith({ query: { from: 'dashboard', status: 'unlocked' } });
    await chip(w, '里程碑').trigger('click');
    await nextTick();
    expect(h.replace).toHaveBeenLastCalledWith({ query: { from: 'dashboard', status: 'unlocked', type: 'milestone' } });
    await chip(w, '全部').trigger('click');
    await nextTick();
    expect(h.replace).toHaveBeenLastCalledWith({ query: { from: 'dashboard', type: 'milestone' } });
    await w.find('.filters__clear').trigger('click');
    await nextTick();
    expect(h.replace).toHaveBeenLastCalledWith({ query: { from: 'dashboard' } });
    w.unmount();
  });

  it('浏览器后退/前进（route.query 外部变化）会还原状态与类型', async () => {
    const w = await mountAch(MIXED);
    expect(w.findAll('.ach-card').length).toBe(2);
    h.route.query = { status: 'unlocked' };
    await nextTick();
    expect(w.findAll('.ach-card').length).toBe(1);
    expect(chip(w, '已解锁').attributes('aria-pressed')).toBe('true');
    h.route.query = { status: 'locked', type: 'milestone' };
    await nextTick();
    expect(emptyMsg(w)).toBe('这个类型下的成就都已解锁');
    h.route.query = {};
    await nextTick();
    expect(w.findAll('.ach-card').length).toBe(2);
    expect(chip(w, '全部').attributes('aria-pressed')).toBe('true');
    w.unmount();
  });
});

describe('R13 速成高手：速度/效率语义图标（不影响其它 mastery 图标）', () => {
  it('类型映射：efficiency → Gauge，mastery 仍 → Brain', () => {
    expect(ACH_TYPE_ICON.efficiency.icon).toBe(Gauge);
    expect(ACH_TYPE_ICON.mastery.icon).toBe(Brain);
  });

  it('C 端卡片：速成高手渲染 gauge，知识积累仍渲染 brain', async () => {
    const w = await mountAch([
      item('speed_learner', '速成高手', 'efficiency', false),
      item('ktl_5', '知识积累', 'mastery', true)
    ]);
    const cards = w.findAll('.ach-card');
    const speed = cards.find((c) => c.text().includes('速成高手'))!;
    const mastery = cards.find((c) => c.text().includes('知识积累'))!;
    expect(speed.find('.ach-card__icon svg').classes()).toContain('lucide-gauge');
    expect(speed.find('.ach-card__icon svg').classes()).not.toContain('lucide-brain');
    expect(mastery.find('.ach-card__icon svg').classes()).toContain('lucide-brain');
    w.unmount();
  });

  it('管理端 AchIcon：efficiency 渲染 gauge，mastery 渲染 brain', () => {
    const eff = mount(AchIcon, { props: { type: 'efficiency' } });
    const mas = mount(AchIcon, { props: { type: 'mastery' } });
    expect(eff.find('svg').classes()).toContain('lucide-gauge');
    expect(eff.attributes('aria-label')).toBe('学习效率');
    expect(mas.find('svg').classes()).toContain('lucide-brain');
    expect(mas.attributes('aria-label')).toBe('知识掌握');
    eff.unmount();
    mas.unmount();
  });
});
