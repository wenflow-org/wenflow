/**
 * V2LearningHistory 回归（状态语义 + 入口动作 + 内部会话过滤）：
 * - 状态三态：completed=已完成 / active·paused=进行中·已暂停 / timeout 等=已超时·已结束；
 * - 「继续」只给可继续会话（active/paused），不再给已结束会话假入口；
 * - 有当堂小结（wrapup）的会话给「查看反馈」入口；
 * - 请求带 excludeInternal=1（过滤 discarded/superseded 内部会话）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const getMock = vi.hoisted(() => vi.fn());
const routeQuery = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const routerReplace = vi.hoisted(() => vi.fn());
const routerPush = vi.hoisted(() => vi.fn());

vi.mock('@/utils/api', () => ({ default: { get: getMock } }));
// 页面已收进个人中心壳：壳负责导航/页头/页脚，测试只关心页面内容，用透传 slot 的桩替掉
vi.mock('@/components/user/CapabilityShell.vue', () => ({ default: { template: '<div><slot /></div>' } }));
// 空态主行动走 useRouter().push('/dashboard')（2026-11-11）：裸驱动需给 router 桩，
// 否则每次 mount 都会打印 injection "Symbol(router)" not found
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerPush, replace: routerReplace }),
  useRoute: () => ({ query: routeQuery.value }),
}));

import V2LearningHistory from '../V2LearningHistory.vue';

/* 下面这组是样式侧断言（摘要与动作链的可见性/热区），直接读 SFC 文本 */
const sfcSource = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../V2LearningHistory.vue'), 'utf8');
const stripCssComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** 取选择器后的声明块。不匹配「选择器 + 空格 + {」：分组选择器会跨行、工作区是 CRLF，
    换行符写死在断言里会假失败。 */
function styleRule(selector: string): string {
  const css = stripCssComments(sfcSource);
  const start = css.indexOf(selector);
  expect(start, `样式里没有 ${selector}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  throw new Error(`${selector} 声明块不配平`);
}
function styleDecl(rule: string, prop: string): string | null {
  const m = new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`).exec(rule);
  return m ? m[1].trim() : null;
}

const SESSIONS = [
  { id: 's1', taskId: 't1', taskTitle: '任务一', status: 'completed', startTime: '2026-09-14T09:00:00Z', durationMinutes: 20, wrapup: '{"summary":{}}' },
  { id: 's2', taskId: 't2', taskTitle: '任务二', status: 'timeout', startTime: '2026-09-14T10:00:00Z', durationMinutes: 10, wrapup: '{"summary":{}}' },
  { id: 's3', taskId: 't3', taskTitle: '任务三', status: 'active', startTime: '2026-09-14T11:00:00Z', durationMinutes: 5 },
  { id: 's4', taskId: 't4', taskTitle: '任务四', status: 'paused', startTime: '2026-09-14T12:00:00Z', durationMinutes: 2 },
  { id: 's5', taskId: 't5', taskTitle: '任务五', status: 'discarded', startTime: '2026-09-14T08:00:00Z', durationMinutes: 93 },
];

async function mountHistory(sessions: unknown[] = SESSIONS, paths: unknown[] = [], monthFailure?: { fail: boolean }) {
  getMock.mockImplementation((url: string, config?: { params?: { limit?: number } }) => {
    if (String(url).includes('/learning/paths/overview')) {
      return Promise.resolve({ data: paths });
    }
    if (String(url).includes('/learning/stats')) {
      return Promise.resolve({ data: { time: { totalMinutes: 120, activeLearningDays: 3 } } });
    }
    if (String(url).includes('/users/me/sessions')) {
      if (config?.params?.limit === 1) return Promise.resolve({ data: [], total: sessions.length });
      if (monthFailure?.fail && config?.params?.limit === 500) return Promise.reject(new Error('boom'));
      return Promise.resolve({ data: sessions, total: sessions.length });
    }
    return Promise.resolve({ data: {} });
  });
  const w = mount(V2LearningHistory, {
    global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } },
  });
  await flushPromises();
  return w;
}

describe('V2LearningHistory', () => {
  beforeEach(() => {
    getMock.mockReset();
    routerReplace.mockReset();
    routerPush.mockReset();
    routeQuery.value = {};
  });

  it('支持学习台日历带 ?date= 进来直接筛选当天', async () => {
    const d = new Date();
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    routeQuery.value = { date: key };
    const w = await mountHistory([
      { id: 's-today', taskId: 't-today', taskTitle: '今天的任务', status: 'completed', startTime: d.toISOString(), durationMinutes: 10 },
    ]);
    expect(w.find('.month__filter').text()).toContain('只看');
    expect(w.text()).toContain('今天的任务');
  });

  /**
   * 2026-12-01 全链走查 P1-2：跨月深链 ?date=2026-10-24 必须把月历、月份统计词、
   * 整月请求一起带到 10 月；此前右侧筛 10 月、左侧月历还停在 11 月、统计还写「本月」。
   */
  it('跨月深链同步月历游标、统计词与整月请求区间', async () => {
    routeQuery.value = { date: '2026-10-24' };
    const w = await mountHistory([
      { id: 'oct', taskId: 't-oct', taskTitle: '十月任务', status: 'completed', startTime: '2026-10-24T02:00:00Z', durationMinutes: 30 },
      { id: 'nov', taskId: 't-nov', taskTitle: '十一月任务', status: 'completed', startTime: '2026-11-02T02:00:00Z', durationMinutes: 20 },
    ]);

    expect(w.find('.month__label').text()).toBe('2026年10月');
    expect(w.find('.month__meta').text()).toContain('10月');
    expect(w.find('.month__meta').text()).not.toContain('本月');
    expect(w.text()).toContain('十月任务');
    expect(w.text()).not.toContain('十一月任务');

    const monthCall = getMock.mock.calls.find(([url, config]) =>
      String(url).includes('/users/me/sessions') && config?.params?.limit === 500
    );
    expect(monthCall?.[1]?.params).toMatchObject({ startDate: '2026-10-01', endDate: '2026-10-31' });
  });

  it('「查看全部」清掉 URL 上的 date，但保留当前月份（刷新不会跳回默认筛选）', async () => {
    routeQuery.value = { date: '2026-10-24' };
    const w = await mountHistory();
    await w.find('.month__filter-clear').trigger('click');

    const last = routerReplace.mock.calls.at(-1)?.[0] as { query: Record<string, unknown> } | undefined;
    expect(last?.query.date).toBeUndefined();
    expect(last?.query.month).toBe('2026-10');
    expect(w.find('.month__clear').exists()).toBe(false);
  });

  it('带 ?date= 深链进入后直接翻月，清掉旧 date 且不被拉回原月', async () => {
    routeQuery.value = { date: '2026-10-24' };
    const w = await mountHistory();
    expect(w.find('.month__label').text()).toBe('2026年10月');

    await w.find('button[aria-label="上一月"]').trigger('click');
    await Promise.resolve();
    const last = routerReplace.mock.calls.at(-1)?.[0] as { query: Record<string, unknown> } | undefined;
    expect(last?.query.month).toBe('2026-09');
    expect(last?.query.date).toBeUndefined();
    expect(w.find('.month__label').text()).toBe('2026年9月');
  });

  it('翻月把月份写进 URL，统计词不再把历史月叫「本月」', async () => {
    // 放一条本月记录：月历默认定位最近有记录的月份，这样起点是当月，翻一页才是上月
    const w = await mountHistory([
      { id: 'now', taskId: 't-now', taskTitle: '本月任务', status: 'completed', startTime: new Date().toISOString(), durationMinutes: 10 },
    ]);
    await w.findAll('.month__arrow')[0].trigger('click');

    const prev = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1);
    const ym = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
    const last = routerReplace.mock.calls.at(-1)?.[0] as { query: Record<string, unknown> } | undefined;
    expect(last?.query.month).toBe(ym);
    expect(w.find('.month__label').text()).toContain(`${prev.getMonth() + 1}月`);
    expect(w.find('.month__meta').text()).not.toContain('本月');
  });

  it('状态词与通知铃铛/后台教学会话同源（R11：paused=已暂停、timeout=已超时、discarded=已废弃）', async () => {
    const w = await mountHistory();
    const labels = w.findAll('.history__item .uc-badge').map((n) => n.text());
    expect(labels).toEqual(['已完成', '已超时', '进行中', '已暂停', '已废弃']);
  });

  it('动作与状态匹配：可继续→继续、中断→重新开始、完成且有小结→查看反馈', async () => {
    const w = await mountHistory();
    // s3(active) + s4(paused) 可继续
    expect(w.findAll('.history__resume').length).toBe(2);
    // s2(timeout) + s5(discarded) 中断未完成 → 重新开始（不再给无内容的「查看反馈」）
    expect(w.findAll('.history__restart').length).toBe(2);
    // 只有 s1(completed 且有 wrapup) 给「查看反馈」
    expect(w.findAll('.history__feedback').length).toBe(1);
  });

  it('时长口径与学习状态页一致：≥120 分钟切小时（本月/分组/单行）', async () => {
    const w = await mountHistory([
      { id: 'long', taskId: 'tl', taskTitle: '长任务', status: 'completed', startTime: new Date().toISOString(), durationMinutes: 245 },
    ]);
    expect(w.find('.month__meta').text()).toContain('本月 4.1 小时');
    expect(w.find('.history__day-head').text()).toContain('4.1 小时');
    expect(w.find('.history__item-meta').text()).toBe('4.1 小时');
    // 不足 2 小时仍按分钟，和学习台/学习状态的门槛一致
    const short = await mountHistory([
      { id: 'short', taskId: 'ts', taskTitle: '短任务', status: 'completed', startTime: new Date().toISOString(), durationMinutes: 45 },
    ]);
    expect(short.find('.month__meta').text()).toContain('本月 45 分钟');
    expect(short.find('.history__item-meta').text()).toBe('45 分钟');
  });

  it('未命名任务不给「继续/重新开始」：没有可识别的学习目标', async () => {
    const w = await mountHistory([
      { id: 'u1', taskId: 'tu1', taskTitle: '', status: 'active', startTime: new Date().toISOString(), durationMinutes: 3 },
      { id: 'u2', taskId: 'tu2', taskTitle: null, status: 'timeout', startTime: new Date().toISOString(), durationMinutes: 10 },
    ]);
    expect(w.text()).toContain('未命名任务');
    expect(w.findAll('.history__resume').length).toBe(0);
    expect(w.findAll('.history__restart').length).toBe(0);
  });

  it('任务行已删除（路径下线）时用会话主题兜底标题，仍不给继续入口', async () => {
    const w = await mountHistory([
      {
        id: 'orphan', taskId: 'gone', taskTitle: null, topic: '供应商两年的利润表与现金流量表',
        status: 'completed', startTime: new Date().toISOString(), durationMinutes: 4,
      },
    ]);
    expect(w.text()).toContain('供应商两年的利润表与现金流量表');
    expect(w.text()).not.toContain('未命名任务');
    expect(w.findAll('.history__resume').length).toBe(0);
    expect(w.findAll('.history__restart').length).toBe(0);
  });

  it('同日同任务的多条会话聚合成一行（带 N 次会话与明细）', async () => {
    const sameTask = [
      { id: 'a1', taskId: 't9', taskTitle: '同一个任务', status: 'paused', startTime: '2026-09-14T09:00:00Z', durationMinutes: 5 },
      { id: 'a2', taskId: 't9', taskTitle: '同一个任务', status: 'completed', startTime: '2026-09-14T10:00:00Z', durationMinutes: 20, wrapup: '{"summary":{}}' },
    ];
    const w = await mountHistory(sameTask);
    expect(w.findAll('.history__item').length).toBe(1);
    expect(w.find('.history__item-meta').text()).toContain('2 次会话');
    expect(w.find('.history__subs').exists()).toBe(true);
    expect(w.findAll('.history__sublist li').length).toBe(2);
    // 聚合态：有可继续会话 → 行给「继续」
    expect(w.findAll('.history__resume').length).toBe(1);
  });

  it('列表请求带分页参数（page/limit），配合后端 skip 支持「加载更多」', async () => {
    await mountHistory();
    const listCalls = getMock.mock.calls.filter(([url, config]) =>
      String(url).includes('/users/me/sessions') && config?.params?.limit !== 1
    );
    expect(listCalls.length).toBeGreaterThan(0);
    expect(listCalls[0][1]?.params).toMatchObject({ page: 1, limit: 30 });
  });

  /**
   * 日期归组口径（2026-09-18 走查）：刚上完的课必须归到「今天」。
   * 旧实现用 `String(iso).slice(0,10)`（UTC 切日），UTC+8 用户在 00:00–08:00
   * 学完的课会落到「昨天」——这条断言用「现在」来锁住该行为。
   */
  it('按本地日期归组：时间戳为「现在」的会话必须归到「今天」', async () => {
    const w = await mountHistory([
      { id: 's-now', taskId: 't-now', taskTitle: '刚上完的课', status: 'paused', startTime: new Date().toISOString(), durationMinutes: 5 },
    ]);
    const labels = w.findAll('.history__day-head strong').map((n) => n.text());
    expect(labels).toEqual(['今天']);
  });

  /* 2026-12-22 R13：0 记录时学习台同样空态，主 CTA 不能再回 /dashboard（形成循环）；
     改为直达 /goal-conversation 开始规划目标，次级出口互补（无路径 → 知识图谱）。 */
  it('0 记录空态给出起步出口：主按钮去规划目标，次级去知识图谱（不再回空学习台）', async () => {
    const w = await mountHistory([]);
    expect(w.find('.v2result__action').text()).toBe('开始规划');
    expect(w.text()).not.toContain('去学习台');
    expect(w.find('.history__empty-goal').text()).toContain('先看知识图谱');
    expect(w.find('.history__empty-goal').attributes('href')).toBe('/knowledge-map');
    await w.find('.v2result__action').trigger('click');
    expect(routerPush).toHaveBeenCalledWith('/goal-conversation');
  });

  it('整月接口失败：不把清空当本月 0 分钟，显示错误与重新读取，重试成功后才恢复月卡', async () => {
    const monthFailure = { fail: true };
    const w = await mountHistory(SESSIONS, [], monthFailure);
    const failLine = w.find('.month__fail');
    expect(failLine.exists()).toBe(true);
    expect(failLine.attributes('role')).toBe('alert');
    expect(failLine.text()).toContain('学习节奏暂时无法读取');
    expect(failLine.text()).toContain('重新读取');
    // 失败不得显示「本月 0 分钟 / 0 天有学习 / 0 次会话」和空白格子
    const monthCard = w.find('.history__month');
    expect(monthCard.text()).not.toContain('0 分钟');
    expect(monthCard.text()).not.toContain('0 天有学习');
    expect(monthCard.text()).not.toContain('0 次会话');
    expect(w.find('.month__grid').exists()).toBe(false);

    monthFailure.fail = false;
    await failLine.find('button').trigger('click');
    await flushPromises();
    expect(w.find('.month__fail').exists()).toBe(false);
    expect(w.find('.month__grid').exists()).toBe(true);
    expect(w.find('.month__meta').text()).toContain('9月');
  });

  it('首屏列表与整月都失败：点一次「重新加载」同时恢复列表和月卡（不留二级错误）', async () => {
    let fail = true;
    getMock.mockImplementation((url: string, config?: { params?: { limit?: number } }) => {
      if (String(url).includes('/learning/paths/overview')) return Promise.resolve({ data: [] });
      if (String(url).includes('/users/me/sessions')) {
        if (fail) return Promise.reject(new Error('boom'));
        if (config?.params?.limit === 500) return Promise.resolve({ data: SESSIONS, total: SESSIONS.length });
        return Promise.resolve({ data: SESSIONS, total: SESSIONS.length });
      }
      return Promise.resolve({ data: {} });
    });
    const w = mount(V2LearningHistory, { global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } });
    await flushPromises();
    expect(w.find('.errorbar').exists()).toBe(true);
    expect(w.find('.history__month').exists()).toBe(false);

    fail = false;
    await w.find('.errorbar__retry').trigger('click');
    await flushPromises();
    expect(w.find('.errorbar').exists()).toBe(false);
    expect(w.find('.history__month').exists()).toBe(true);
    expect(w.find('.month__fail').exists()).toBe(false);
    expect(w.find('.month__grid').exists()).toBe(true);
  });

  it('已有学习路径但没有会话：不再误报「还没有目标？」，改给查看学习路径入口', async () => {
    const w = await mountHistory([], [{ id: 'lp-active', title: '路径', status: 'active' }]);
    expect(w.find('.history__empty-alt').text()).toContain('已有学习路径');
    expect(w.text()).not.toContain('还没有目标');
    expect(w.text()).not.toContain('去规划一个目标');
    expect(w.find('.history__empty-goal').text()).toContain('查看学习路径');
  });

  it('整月请求在途（列表先到）不显示假 0 或全灰格子，返回后才出月统计', async () => {
    const now = new Date();
    const today = { id: 'today-live', taskId: 't-live', taskTitle: '进行中的任务', status: 'active', startTime: now.toISOString(), endTime: null, durationMinutes: 30 };
    let resolveMonth: ((value: unknown) => void) | undefined;
    getMock.mockImplementation((url: string, config?: { params?: { limit?: number } }) => {
      if (String(url).includes('/learning/paths/overview')) return Promise.resolve({ data: [] });
      if (String(url).includes('/users/me/sessions')) {
        if (config?.params?.limit === 1) return Promise.resolve({ data: [], total: 1 });
        if (config?.params?.limit === 500) return new Promise((resolve) => { resolveMonth = resolve; });
        return Promise.resolve({ data: [today], total: 1 });
      }
      return Promise.resolve({ data: {} });
    });
    const w = mount(V2LearningHistory, { global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } });
    await flushPromises();
    // 右侧列表已到（今天 1 项 30 分钟 进行中），整月请求仍在途
    expect(w.find('.history__day').text()).toContain('30 分钟');
    expect(w.find('.history__day').text()).toContain('进行中');
    expect(w.find('.month__loading').exists()).toBe(true);
    expect(w.find('.month__loading').attributes('role')).toBe('status');
    const card = w.find('.history__month');
    expect(card.text()).not.toContain('0 分钟');
    expect(card.text()).not.toContain('0 天有学习');
    expect(card.text()).not.toContain('0 次会话');
    expect(w.find('.month__grid').exists()).toBe(false);
    expect(w.find('.month__meta').exists()).toBe(false);
    resolveMonth?.({ data: [today], total: 1 });
    await flushPromises();
    expect(w.find('.month__loading').exists()).toBe(false);
    const meta = w.find('.month__meta').text();
    expect(meta).toContain('本月 30 分钟');
    expect(meta).toContain('1 天有学习');
    expect(meta).toContain('1 次会话');
  });

  it('整月请求带浏览器 tz；翻月先进入读取中，不拿上月数据冒充新月份', async () => {
    /* 2027-01-01：原用例把 2026-12 写死成「本月」，跨年后 isCurrentMonth=false 导致「本月」文案断言失败；
       改成以运行时的当前月为「本月」，翻到上月，测试意图（本月 → 翻月读取中）不变。 */
    const now = new Date();
    const curY = now.getFullYear();
    const curM = now.getMonth();
    const curKey = `${curY}-${String(curM + 1).padStart(2, '0')}`;
    const prevD = new Date(curY, curM - 1, 1);
    const prevY = prevD.getFullYear();
    const prevM = prevD.getMonth();
    const prevKey = `${prevY}-${String(prevM + 1).padStart(2, '0')}`;
    const thisMonth = { id: 'dec', taskId: 't-dec', taskTitle: '本月任务', status: 'completed', startTime: `${curKey}-18T03:00:00Z`, durationMinutes: 20 };
    const prevMonth = { id: 'nov', taskId: 't-nov', taskTitle: '上月任务', status: 'completed', startTime: `${prevKey}-18T03:00:00Z`, durationMinutes: 45 };
    routeQuery.value = { month: curKey };
    let resolvePrev: ((value: unknown) => void) | undefined;
    getMock.mockImplementation((url: string, config?: { params?: { limit?: number; startDate?: string } }) => {
      if (String(url).includes('/learning/paths/overview')) return Promise.resolve({ data: [] });
      if (String(url).includes('/users/me/sessions')) {
        if (config?.params?.limit === 1) return Promise.resolve({ data: [], total: 1 });
        if (config?.params?.limit === 500) {
          if (config.params.startDate === `${prevKey}-01`) return new Promise((resolve) => { resolvePrev = resolve; });
          return Promise.resolve({ data: [thisMonth], total: 1 });
        }
        return Promise.resolve({ data: [thisMonth], total: 1 });
      }
      return Promise.resolve({ data: {} });
    });
    const w = mount(V2LearningHistory, { global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } });
    await flushPromises();
    const decCall = getMock.mock.calls.find(([url, config]) => String(url).includes('/users/me/sessions') && config?.params?.limit === 500);
    expect(decCall?.[1]?.params).toMatchObject({ startDate: `${curKey}-01`, tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
    expect(w.find('.month__meta').text()).toContain('本月 20 分钟');

    await w.findAll('.month__arrow')[0].trigger('click');
    await flushPromises();
    expect(w.find('.month__label').text()).toBe(`${prevY}年${prevM + 1}月`);
    // 11 月尚未返回：不能显示 12 月的 20 分钟 / 1 天 / 1 次，也不能显示假 0
    expect(w.find('.month__loading').exists()).toBe(true);
    expect(w.find('.month__meta').exists()).toBe(false);
    expect(w.find('.month__grid').exists()).toBe(false);
    expect(w.find('.history__month').text()).not.toContain('20 分钟');
    expect(w.find('.history__month').text()).not.toContain('0 分钟');
    resolvePrev?.({ data: [prevMonth], total: 1 });
    await flushPromises();
    expect(w.find('.month__loading').exists()).toBe(false);
    expect(w.find('.month__meta').text()).toContain(`${prevM + 1}月 45 分钟`);
    expect(w.find('.month__meta').text()).toContain('1 天有学习');
  });

  /** 2026-12-21 R10：切月/深链只重拉月卡、右侧仍是全量列表 → 「11 月 0 分钟」旁列着 12 月会话 */
  const decSessions = [
    { id: 'd1', taskId: 'td1', taskTitle: '十二月任务一', status: 'completed', startTime: '2026-12-20T03:00:00Z', durationMinutes: 12 },
    { id: 'd2', taskId: 'td2', taskTitle: '十二月任务二', status: 'active', startTime: '2026-12-20T04:00:00Z', durationMinutes: 4 },
  ];
  function monthAwareMock() {
    getMock.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (String(url).includes('/learning/paths/overview')) return Promise.resolve({ data: [] });
      if (String(url).includes('/users/me/sessions')) {
        const p = config?.params || {};
        if (p.limit === 1) return Promise.resolve({ data: [], total: 0 });
        if (p.startDate === '2026-11-01') return Promise.resolve({ data: [], total: 0 });
        return Promise.resolve({ data: decSessions, total: decSessions.length });
      }
      return Promise.resolve({ data: {} });
    });
  }

  it('深链 ?month=2026-11：右侧列表按月重拉，空月不显示 12 月记录，并可回到最近有记录月份', async () => {
    routeQuery.value = { month: '2026-11' };
    monthAwareMock();
    const w = mount(V2LearningHistory, { global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } });
    await flushPromises();

    // 列表请求带上了 11 月的日期窗与浏览器时区（不是不带日期窗的全量第一页）
    const novList = getMock.mock.calls.filter(([url, config]) => {
      const p = (config as { params?: Record<string, unknown> } | undefined)?.params || {};
      return String(url).includes('/users/me/sessions') && p.limit === 30 && p.startDate === '2026-11-01';
    });
    expect(novList.length).toBe(1);
    expect((novList[0][1] as { params: Record<string, unknown> }).params).toMatchObject({ endDate: '2026-11-30' });

    expect(w.text()).not.toContain('十二月任务');
    expect(w.findAll('.history__item').length).toBe(0);
    expect(w.text()).not.toContain('还没有学习记录');
    expect(w.find('.history__empty-month').text()).toContain('2026年11月没有学习记录');
    const back = w.find('.history__empty-month-go');
    expect(back.text()).toContain('2026年12月');

    await back.trigger('click');
    await flushPromises();
    expect(routerReplace.mock.calls.at(-1)?.[0]?.query?.month).toBe('2026-12');
    expect(w.text()).toContain('十二月任务一');
    expect(w.find('.history__empty-month').exists()).toBe(false);
  });

  it('点击切月与深链一致：翻到 11 月先清掉 12 月行并按月重拉右侧列表，空月不误导成有记录', async () => {
    routeQuery.value = {};
    monthAwareMock();
    const w = mount(V2LearningHistory, { global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } });
    await flushPromises();
    // 默认定位到最近有记录的 12 月，右侧列 12 月两条
    expect(w.find('.month__label').text()).toBe('2026年12月');
    expect(w.findAll('.history__item').length).toBe(2);

    await w.findAll('.month__arrow')[0].trigger('click');
    await flushPromises();

    expect(w.find('.month__label').text()).toBe('2026年11月');
    expect(routerReplace.mock.calls.at(-1)?.[0]?.query?.month).toBe('2026-11');
    expect(w.text()).not.toContain('十二月任务');
    expect(w.findAll('.history__item').length).toBe(0);
    expect(w.find('.history__empty-month').text()).toContain('2026年11月没有学习记录');
    const novList = getMock.mock.calls.filter(([url, config]) => {
      const p = (config as { params?: Record<string, unknown> } | undefined)?.params || {};
      return String(url).includes('/users/me/sessions') && p.limit === 30 && p.startDate === '2026-11-01';
    });
    expect(novList.length).toBe(1);
  });

  /* 2026-12-22 R13：0 记录时不再把日历/切月控件藏起来；CTA 直达目标规划，不回空学习台。 */
  it('0 记录仍展示月历与上下月控件，主 CTA 直达 /goal-conversation', async () => {
    const now = new Date();
    const w = await mountHistory([]);
    expect(w.find('.history__month').exists()).toBe(true);
    expect(w.find('.month__grid').exists()).toBe(true);
    expect(w.find('.month__label').text()).toBe(`${now.getFullYear()}年${now.getMonth() + 1}月`);
    expect(w.find('button[aria-label="上一月"]').exists()).toBe(true);
    expect(w.find('button[aria-label="下一月"]').exists()).toBe(true);
    expect(w.find('button[aria-label="下一月"]').attributes('disabled')).toBeDefined();
    expect(w.find('.month__empty').exists()).toBe(false);
    expect(w.find('.v2result__action').text()).toBe('开始规划');
    expect(w.text()).not.toContain('去学习台');
    await w.find('.v2result__action').trigger('click');
    expect(routerPush).toHaveBeenCalledWith('/goal-conversation');
  });

  it('0 记录也可切月：上/下月控件可用，月历与 ?month= 同步', async () => {
    const now = new Date();
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const prevYm = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
    const w = await mountHistory([]);
    await w.find('button[aria-label="上一月"]').trigger('click');
    await flushPromises();
    expect(w.find('.month__label').text()).toBe(`${prev.getFullYear()}年${prev.getMonth() + 1}月`);
    expect(routerReplace.mock.calls.at(-1)?.[0]?.query?.month).toBe(prevYm);
    expect(w.find('.history__month').exists()).toBe(true);
    expect(w.find('.month__grid').exists()).toBe(true);
    // 翻到历史月后「下一月」可用，能切回当前月
    const next = w.find('button[aria-label="下一月"]');
    expect(next.attributes('disabled')).toBeUndefined();
    await next.trigger('click');
    await flushPromises();
    expect(w.find('.month__label').text()).toBe(`${now.getFullYear()}年${now.getMonth() + 1}月`);
  });

  it('0 记录深链 ?month=2025-11：月历仍按深链月份展示，可继续翻月', async () => {
    routeQuery.value = { month: '2025-11' };
    const w = await mountHistory([]);
    expect(w.find('.history__month').exists()).toBe(true);
    expect(w.find('.month__label').text()).toBe('2025年11月');
    expect(w.find('.month__empty').exists()).toBe(false);
    expect(w.find('button[aria-label="下一月"]').attributes('disabled')).toBeUndefined();
    expect(w.find('.v2result__action').text()).toBe('开始规划');
  });

  /* 2026-12-22 用户新报：从学习台点「21 今天」带 ?date=2026-12-21 进来，该日 0 记录时
     不能落成通用空态——必须仍选中该日并显示日期筛选 chip、清除/取消筛选入口。 */
  it('?date= 深链在该日 0 记录时仍生效：选中日期、日期筛选 chip 与清除入口都在，不落通用空态', async () => {
    routeQuery.value = { date: '2026-12-21' };
    const w = await mountHistory([]);
    expect(w.find('.month__label').text()).toBe('2026年12月');
    expect(w.find('.mday--selected').text()).toBe('21');
    expect(w.find('.month__filter').text()).toContain('只看');
    expect(w.find('.month__filter').text()).toContain('12月21日');
    expect(w.find('.month__filter-clear').exists()).toBe(true);
    // 右侧给「该日无记录」专属态，不是通用「还没有学习记录」，也不是空月
    expect(w.find('.history__emptyday').exists()).toBe(true);
    expect(w.find('.history__emptyday').text()).toContain('12月21日');
    expect(w.find('.history__emptyday').text()).toContain('没有学习记录');
    expect(w.text()).not.toContain('还没有学习记录');
    expect(w.find('.history__empty-month').exists()).toBe(false);
    expect(w.find('.v2result__action').exists()).toBe(false);

    // 清除日期筛选：URL 去掉 date、保留 month；页面回到 0 记录空态（月历与 CTA 仍在）
    await w.find('.history__emptyday-clear').trigger('click');
    await flushPromises();
    const last = routerReplace.mock.calls.at(-1)?.[0] as { query: Record<string, unknown> } | undefined;
    expect(last?.query.date).toBeUndefined();
    expect(last?.query.month).toBe('2026-12');
    expect(w.find('.history__emptyday').exists()).toBe(false);
    expect(w.find('.v2result__action').text()).toBe('开始规划');
    expect(w.find('.history__month').exists()).toBe(true);
  });

  it('?date= 落在有记录的月份但当天 0 条：给该日无记录态与清除入口，清除后回到当月列表', async () => {
    routeQuery.value = { date: '2026-12-21' };
    monthAwareMock();
    const w = mount(V2LearningHistory, { global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } });
    await flushPromises();
    expect(w.find('.mday--selected').text()).toBe('21');
    expect(w.find('.history__emptyday').text()).toContain('12月21日');
    expect(w.find('.history__emptyday').text()).toContain('没有学习记录');
    expect(w.text()).not.toContain('十二月任务一');
    await w.find('.history__emptyday-clear').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('十二月任务一');
    expect(w.find('.history__emptyday').exists()).toBe(false);
  });

  /* 2026-12-22 R15：只打开开场未学（durationMinutes=0）不再计「1 次会话」。 */
  it('只有 0 分钟仅打开会话：月统计 0/0/0，落整页空态而不是「1 次会话」', async () => {
    const w = await mountHistory([
      {
        id: 'open-only', taskId: 't-open', taskTitle: '只打开未学的课', status: 'timeout',
        startTime: new Date().toISOString(), durationMinutes: 0,
        teachingState: JSON.stringify({ topicSummary: '- A. 泰勒斯' }),
      },
    ]);
    expect(w.findAll('.history__item').length).toBe(0);
    const meta = w.find('.month__meta').text();
    expect(meta).toContain('0 分钟');
    expect(meta).toContain('0 天有学习');
    expect(meta).toContain('0 次会话');
    expect(meta).not.toContain('1 次会话');
    expect(w.text()).not.toContain('只打开未学的课');
    expect(w.find('.v2result__action').text()).toBe('开始规划');
  });

  it('0 分钟仅打开行不计入月统计、日/任务聚合与明细', async () => {
    const day = new Date();
    day.setHours(12, 0, 0, 0);
    const w = await mountHistory([
      { id: 'open-a', taskId: 't-real', taskTitle: '真实学习任务', status: 'timeout', startTime: day.toISOString(), durationMinutes: 0, teachingState: JSON.stringify({ topicSummary: '- A. 泰勒斯' }) },
      { id: 'open-b', taskId: 't-only', taskTitle: '只打开未学的课', status: 'active', startTime: day.toISOString(), durationMinutes: 0 },
      { id: 'real-a', taskId: 't-real', taskTitle: '真实学习任务', status: 'completed', startTime: new Date(day.getTime() - 600000).toISOString(), durationMinutes: 12 },
    ]);
    const meta = w.find('.month__meta').text();
    expect(meta).toContain('12 分钟');
    expect(meta).toContain('1 天有学习');
    expect(meta).toContain('1 次会话');
    expect(w.findAll('.history__item')).toHaveLength(1);
    expect(w.find('.history__item-meta').text()).toBe('12 分钟');
    expect(w.find('.history__item-meta').text()).not.toContain('次会话');
    expect(w.find('.history__subs').exists()).toBe(false);
    expect(w.find('.history__day-head').text()).toContain('1 项');
    expect(w.text()).not.toContain('只打开未学的课');
  });

  it('摘要清洗：topicSummary（wrapup 真实来源）与消息 fallback 都不漏 Markdown 列表符', async () => {
    const day = new Date();
    day.setHours(12, 0, 0, 0);
    const w = await mountHistory([
      {
        id: 'sum-topic', taskId: 't-sum-1', taskTitle: '哲学家列表', status: 'completed',
        startTime: day.toISOString(), durationMinutes: 12,
        wrapup: JSON.stringify({ status: 'complete', summary: { topicSummary: '- **A.** 泰勒斯\n- B. 赫拉克利特' } }),
      },
      {
        id: 'sum-msg', taskId: 't-sum-2', taskTitle: '判断练习', status: 'completed',
        startTime: new Date(day.getTime() - 600000).toISOString(), durationMinutes: 8,
        messages: JSON.stringify([{ role: 'assistant', content: '1. 先看现象\n2. 再下判断' }]),
      },
    ]);
    expect(w.findAll('.history__item-sub').map((n) => n.text())).toEqual(['泰勒斯 赫拉克利特', '先看现象 再下判断']);
    expect(w.text()).not.toContain('- **A.**');
    expect(w.text()).not.toContain('1. 先看现象');
  });

  it('第一页全是 0 分钟仅打开行时自动继续翻页，不漏掉后面的真实学习记录', async () => {
    const day = new Date();
    day.setHours(12, 0, 0, 0);
    const openRows = Array.from({ length: 30 }, (_, i) => ({
      id: `open-${i}`, taskId: `to-${i}`, taskTitle: `只打开-${i}`, status: 'timeout',
      startTime: day.toISOString(), durationMinutes: 0,
    }));
    const real = { id: 'real-p2', taskId: 'tr', taskTitle: '第二页的真实学习', status: 'completed', startTime: day.toISOString(), durationMinutes: 14 };
    getMock.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (String(url).includes('/users/me/sessions')) {
        const p = config?.params || {};
        if (p.limit === 500) return Promise.resolve({ data: [real], total: 1 });
        if (p.page === 2) return Promise.resolve({ data: [real], total: 31 });
        return Promise.resolve({ data: openRows, total: 31 });
      }
      return Promise.resolve({ data: {} });
    });
    const w = mount(V2LearningHistory, { global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } });
    await flushPromises();
    await flushPromises();
    const listCalls = getMock.mock.calls.filter(([url, config]) =>
      String(url).includes('/users/me/sessions') && (config as { params?: Record<string, unknown> })?.params?.limit === 30
    );
    expect(listCalls.some(([, config]) => (config as { params?: Record<string, unknown> })?.params?.page === 2)).toBe(true);
    expect(w.findAll('.history__item')).toHaveLength(1);
    expect(w.text()).toContain('第二页的真实学习');
    expect(w.find('.month__meta').text()).toContain('1 次会话');
  });

  it('空月提示的「上月 N 项」不计 0 分钟仅打开行', async () => {
    routeQuery.value = { month: '2026-11' };
    const decReal = { id: 'dec-real', taskId: 'td', taskTitle: '十二月任务', status: 'completed', startTime: '2026-12-18T03:00:00Z', durationMinutes: 20 };
    const octReal = { id: 'oct-real', taskId: 'to', taskTitle: '十月任务', status: 'completed', startTime: '2026-10-18T03:00:00Z', durationMinutes: 20 };
    const octOpen = { id: 'oct-open', taskId: 'too', taskTitle: '十月仅打开', status: 'timeout', startTime: '2026-10-19T03:00:00Z', durationMinutes: 0 };
    getMock.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      if (String(url).includes('/users/me/sessions')) {
        const p = config?.params || {};
        if (p.startDate === '2026-11-01') return Promise.resolve({ data: [], total: 0 });
        if (p.startDate === '2026-10-01') return Promise.resolve({ data: [octReal, octOpen], total: 2 });
        return Promise.resolve({ data: [decReal], total: 1 });
      }
      return Promise.resolve({ data: {} });
    });
    const w = mount(V2LearningHistory, { global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } });
    await flushPromises();
    expect(w.find('.history__empty-month').text()).toContain('2026年11月没有学习记录');
    expect(w.find('.month__empty').text()).toContain('上月 1 项');
    expect(w.find('.month__empty').text()).not.toContain('上月 2 项');
  });

  it('GL-08：按日期筛选渲染整月 500 条口径的当天全部记录，且不残留「加载更多」', async () => {
    routeQuery.value = { date: '2026-12-18' };
    const day18 = Array.from({ length: 14 }, (_, i) => ({
      id: `d18-${i}`, taskId: `td18-${i}`, taskTitle: `当天任务 ${i + 1}`,
      status: 'completed', startTime: `2026-12-18T03:${String(i).padStart(2, '0')}:00Z`, durationMinutes: 10
    }));
    const other = Array.from({ length: 29 }, (_, i) => ({
      id: `d19-${i}`, taskId: `td19-${i}`, taskTitle: `其它日任务 ${i + 1}`,
      status: 'completed', startTime: `2026-12-19T03:${String(i).padStart(2, '0')}:00Z`, durationMinutes: 5
    }));
    getMock.mockImplementation((url: string, config?: { params?: { limit?: number; page?: number; startDate?: string } }) => {
      if (String(url).includes('/users/me/sessions')) {
        const p = config?.params || {};
        if (p.limit === 500) return Promise.resolve({ data: day18, total: day18.length });
        if (p.limit === 30) return Promise.resolve({ data: [day18[0], ...other], total: 30 });
      }
      return Promise.resolve({ data: {} });
    });
    const w = mount(V2LearningHistory, { global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } });
    await flushPromises();
    expect(w.findAll('.history__item')).toHaveLength(14);
    expect(w.find('.history__day-head').text()).toContain('14 项');
    expect(w.find('.history__more').exists(), '日期筛选走整月数据后不应再出现「加载更多」').toBe(false);
    expect(w.find('.history__end').text()).toContain('已显示该日全部记录');
    const page2Calls = getMock.mock.calls.filter(([, config]) => (config as { params?: { page?: number } })?.params?.page === 2);
    expect(page2Calls).toHaveLength(0);
    w.unmount();
  });
});

/**
 * 样式护栏（2026-10-08 用户侧视觉检查）：两条都是「内容在页面上够不够得着」的问题，
 * 组件测试看不见，只能读样式锁住。
 */
describe('V2LearningHistory 样式护栏', () => {
  it('摘要两行封顶、不再是单行 nowrap（实测内容 651–713px 挤在 210–236px 栏里）', () => {
    const sub = styleRule('.history__item-sub');
    expect(styleDecl(sub, '-webkit-line-clamp'), '改成单行就等于把摘要藏掉').toBe('2');
    expect(styleDecl(sub, 'overflow')).toBe('hidden');
    expect(styleDecl(sub, 'white-space'), 'nowrap 会让第二行永远不出现').toBeNull();
    expect(styleDecl(sub, 'text-overflow')).toBeNull();
  });

  it('动作文字链横向热区只向左外扩（「继续」实测宽仅 35px，够高不够宽）', () => {
    const rule = styleRule('.history__resume');
    // 2026-11-04：右向 6px 外扩会越过卡片内容右缘、把 .history__aside 撑出 6px 横向溢出，
    // 热区改只向左扩（12px 内边距 + -12px 左边距），总宽与文字位置不变。
    expect(styleDecl(rule, 'padding')).toBe('0 0 0 12px');
    expect(styleDecl(rule, 'margin')).toBe('0 0 0 -12px');
    expect(styleDecl(rule, 'min-height'), '44px 高度地板不能被这次改动带走').toBe('44px');
  });

  /**
   * 热力 >60 分档（class 尾缀 h3）：2026-10-09 用户侧走查实测暗色下
   * 探针 `.mday--h3` 的 background 是 rgb(107,107,107)——`color-mix(var(--blue) 85%, transparent)`
   * 配 `--mk-on-fill` 白字，在暗色里既与同行的灰日期文字撞色，白字压 --blue 暗色档
   * (#5b8def) 也只有 3.2:1。改走 --mk-blue-fill（明暗同值的实心蓝 #2f6ae0，白字 5.75:1）。
   */
  it('热力 >60 分档底色走明暗同值的实心蓝 token，不用 --blue 派生', () => {
    const rule = styleRule('.lg--3, .mday--h3');
    expect(styleDecl(rule, 'background')).toBe('var(--mk-blue-fill)');
    expect(styleDecl(rule, 'color')).toBe('var(--mk-on-fill)');
    expect(rule, '--blue 暗色档是亮蓝，配白字对比不足且被透明混合中和成灰').not.toContain('var(--blue)');
  });

  /* 2026-11-11 走查 P1：图例四枚 12px 色块在明暗两档都读成空白，色阶分不出。
     修法是把图例做成带描边胶囊、色块 14px，并单独加深 .lg 档（不动 .mday 日期格）。 */
  it('图例色块可见：14px + 独立加深的四档，不与日期格共用浅透明档', () => {
    const lg = styleRule('.lg');
    expect(styleDecl(lg, 'width')).toBe('14px');
    expect(styleDecl(lg, 'height')).toBe('14px');
    expect(styleDecl(lg, 'border'), '浅档需要描边才能在明暗两档都有边界').not.toBeNull();
    const l1 = styleRule('.lg.lg--1');
    expect(styleDecl(l1, 'background'), '第一档仍是 14% 透明蓝，14px 方块里读成空白').toContain('color-mix(');
    expect(styleDecl(l1, 'background')).toContain('var(--surface)');
    const legend = styleRule('.month__legend');
    expect(styleDecl(legend, 'border'), '图例整组需要可见边界').not.toBeNull();
  });

  /* 2026-12-21 R11：暗色下 --faint × .22 合成约 1.4:1，未来日 22~31 与邻月日几乎消失；
     暗色单独用 --mk-muted × .68（≈4.9:1）且仍弱于当月可点日，亮色不动。 */
  it('暗色未来/邻月日期提高对比：dark 覆写用 --mk-muted + .68，亮色维持 .22', () => {
    const base = styleRule('.mday--outside, .mday--future');
    expect(styleDecl(base, 'opacity')).toBe('0.22');
    const dark = styleRule("html[data-theme='dark'] .mday--outside");
    expect(styleDecl(dark, 'color')).toBe('var(--mk-muted)');
    expect(styleDecl(dark, 'opacity')).toBe('0.68');
  });
});
