/**
 * GoalConversations 状态列 + 阶段时间线冒烟：
 * 1. 状态列只回答完成没有（进行中 / 已完成 / 已取消 / 失败 / 已放弃）——
 *    2026-10-22 用户「目标对话怎么会有阶段这一说？不应是完成未完成吗」，
 *    四步过程点条退役，阶段动作词只进悬停说明；
 * 2. 轻量时间线文本「创建 08-12 → 澄清中 08-13」（goal_conversations 现表字段推导，无后端改动）；
 *    日期拆「阶段日期」独立列且写成「M月D日」（裸 'MM-DD' 单看像数字区间，2026-10-13 走查 F2；
 *    2026-10-15 用户拍板自阶段格副行拆列）
 * 3. 已完成会话：创建 → 完成（completedAt）；取消：终态标签
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createRouter, createMemoryHistory } from 'vue-router';
import GoalConversations from '../GoalConversations.vue';

const mockRouter = () => createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] });
import { dataSource } from '../store';

const { listMock, statsMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  statsMock: vi.fn()
}));

function apiObject(custom?: Record<string, unknown>): Record<string, unknown> {
  return new Proxy(custom || ({} as Record<string, unknown>), {
    get: (_t, prop) => {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      if (custom && prop in custom) return (custom as Record<string, unknown>)[prop];
      return vi.fn(async () => ({ data: {} }));
    }
  });
}

vi.mock('@/api/adminApi', () => ({
  adminGoalConversationsApi: apiObject({ list: listMock, getStats: statsMock })
}));

function makeConv(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    userId: 'u-' + id,
    description: '目标 ' + id,
    stage: 'understanding',
    status: 'active',
    createdAt: '2026-08-12T02:00:00.000Z',
    updatedAt: '2026-08-13T04:00:00.000Z',
    completedAt: null,
    learningPathId: null,
    collectedData: '{}',
    ...overrides
  };
}

async function mountLive() {
  dataSource.value = 'live';
  const wrapper = mount(GoalConversations, { global: { plugins: [mockRouter()] } });
  await flushPromises();
  await nextTick();
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  listMock.mockReset();
  statsMock.mockReset();
  statsMock.mockResolvedValue({
    data: { success: true, data: { total: 2, active: 1, completed: 1, completionRate: '50' } }
  });
  dataSource.value = 'live';
});

afterEach(() => {
  dataSource.value = 'live';
});

describe('GoalConversations 阶段时间线（遗留项：目标对话阶段进度）', () => {
  /** 2026-10-15 起日期拆「阶段日期」独立列：日期格 = title 以「阶段时间线」开头的 span */
  function stageDateEl(wrapper: ReturnType<typeof mount>) {
    return wrapper.find('span[title^="阶段时间线"]');
  }

  it('live：进行中只出「进行中」徽章，阶段动作进 title；时间线仍「创建 08-12 → 澄清中 08-13」', async () => {
    listMock.mockResolvedValue({
      data: { success: true, data: { conversations: [makeConv('a')] } }
    });
    const wrapper = await mountLive();
    const cell = wrapper.findAll('tbody tr')[0].findAll('td')[2];
    const badge = cell.find('.mk-badge');
    expect(badge.text()).toBe('进行中');
    expect(badge.classes()).toContain('mk-badge--info');
    expect(badge.attributes('title')).toContain('正在了解你的情况');
    expect(badge.attributes('title')).toContain('第 2/4 步');
    // 阶段词不再作为徽章文本上屏
    expect(cell.text()).not.toContain('澄清中');
    const dateEl = stageDateEl(wrapper);
    /* 2026-11-01 外部评审 P2：本列由绝对日期（8月13日）改为相对时间，与同页创建时间列
       及同事其它列表页统一；绝对时间退到悬停（不断言具体相对词，避免测试随当前日期漂移）。 */
    expect(dateEl.text()).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(dateEl.attributes('title')).toContain('2026-08-13');
    expect(dateEl.attributes('title')).toContain('创建 08-12 → 澄清中 08-13');
    // 2026-11-11 全站打磨：悬停的绝对时间统一 YYYY-MM-DD HH:mm，不再直出 UTC ISO
    expect(dateEl.attributes('title')).toMatch(/最近活动 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(dateEl.attributes('title')).not.toContain('T04:00:00.000Z');
    /* 教学组列序统一（2026-10-16）：身份 → 用户 → 状态 → 过程 → 时间 → 操作。
       2026-11-30：学习路径列整体撤除——正常态「已生成」逐行复读没有信息量；
       异常（已完成却缺路径）改为状态格内的琥珀徽章。 */
    const ths = wrapper.findAll('thead th').map((t) => t.text());
    expect(ths.slice(0, 6)).toEqual(['目标摘要', '学习者', '状态', '澄清轮次', '最近活动', '操作']);
    expect(ths.at(-1)).toBe('操作');
    expect(ths).not.toContain('学习路径');
    expect(ths).not.toContain('创建时间');
    const colsBtn = wrapper.find('.mk-cols__trigger');
    await colsBtn.trigger('click');
    const menu = wrapper.findAll('.mk-cols__item').map((x) => x.text());
    expect(menu).toContain('创建时间');
    expect(menu).toContain('约束条件');
    expect(menu).not.toContain('学习路径');
    // 四步过程点条退役（2026-10-22）
    expect(wrapper.find('.gc-stage-cell__dot').exists()).toBe(false);
    wrapper.unmount();
  });

  /* 2026-11-29 五张列表统一：首列主体标识固定、末列操作固定，其余维度自由勾选。
     目标对话此前恰好相反（摘要可藏、用户锁死）。 */
  it('列设置：首列目标摘要锁定，学习者列可自由勾选', async () => {
    localStorage.removeItem('wf_goal_hidden_cols_v3');
    const wrapper = await mountLive();
    await wrapper.find('.mk-cols__trigger').trigger('click');
    const summary = wrapper.findAll('.mk-cols__item').find((x) => x.text().includes('目标摘要'))!;
    expect(summary.classes()).toContain('mk-cols__item--locked');
    expect((summary.find('input').element as HTMLInputElement).checked).toBe(true);
    expect(summary.find('input').attributes('disabled')).toBeDefined();

    const user = wrapper.findAll('.mk-cols__item').find((x) => x.text().includes('学习者'))!;
    expect(user.classes()).not.toContain('mk-cols__item--locked');
    await user.find('input').setValue(false);
    await nextTick();
    expect(wrapper.findAll('thead th').map((t) => t.text())).not.toContain('学习者');
    wrapper.unmount();
    localStorage.removeItem('wf_goal_hidden_cols_v3');
  });

  it('live：已完成会话 → 时间线用 completedAt（创建 → 已完成），点条 4 步全亮', async () => {
    listMock.mockResolvedValue({
      data: {
        success: true,
        data: {
          conversations: [
            makeConv('a', {
              stage: 'completed',
              status: 'completed',
              completedAt: '2026-08-14T06:00:00.000Z'
            })
          ]
        }
      }
    });
    const wrapper = await mountLive();
    const cell = wrapper.findAll('tbody tr')[0].findAll('td')[2];
    expect(cell.find('.mk-badge').text()).toBe('已完成');
    // 该 fixture 没有 learningPathId：已完成却缺路径，才在状态旁补异常徽章
    expect(cell.text()).toContain('未生成路径');
    const dateEl = stageDateEl(wrapper);
    expect(dateEl.text()).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(dateEl.attributes('title')).toContain('2026-08-14');
    expect(dateEl.attributes('title')).toContain('创建 08-12 → 已完成 08-14');
    expect(wrapper.find('.gc-stage-cell__dot').exists()).toBe(false);
    wrapper.unmount();
  });

  it('live：已完成且已生成路径 → 状态格只有「已完成」，异常徽章不出现', async () => {
    listMock.mockResolvedValue({
      data: {
        success: true,
        data: {
          conversations: [
            makeConv('a', {
              stage: 'completed',
              status: 'completed',
              completedAt: '2026-08-14T06:00:00.000Z',
              learningPathId: 'path-a',
              learningPathTitle: '周报自动化路径'
            })
          ]
        }
      }
    });
    const wrapper = await mountLive();
    const cell = wrapper.findAll('tbody tr')[0].findAll('td')[2];
    expect(cell.findAll('.mk-badge')).toHaveLength(1);
    expect(cell.find('.mk-badge').text()).toBe('已完成');
    expect(cell.text()).not.toContain('未生成路径');
    wrapper.unmount();
  });

  it('live：进行中尚未生成路径是正常流程，不出「未生成路径」徽章', async () => {
    listMock.mockResolvedValue({
      data: { success: true, data: { conversations: [makeConv('a', { status: 'active' })] } }
    });
    const wrapper = await mountLive();
    const cell = wrapper.findAll('tbody tr')[0].findAll('td')[2];
    expect(cell.findAll('.mk-badge')).toHaveLength(1);
    expect(cell.text()).not.toContain('未生成路径');
    wrapper.unmount();
  });

  it('live：取消会话 → 终态「已取消」（用最近更新时间）', async () => {
    listMock.mockResolvedValue({
      data: {
        success: true,
        data: {
          conversations: [
            makeConv('a', {
              stage: 'proposal',
              status: 'cancelled',
              completedAt: null
            })
          ]
        }
      }
    });
    const wrapper = await mountLive();
    // 阶段格通道：阶段词=徽章、进度=点条；日期在独立列（2026-10-15 拆列）；
    // 「已取消」语义由独立的「状态」列徽章承载（旧实现时间线复读，同词出现两遍）
    const row = wrapper.find('tbody tr');
    expect(row.find('td .mk-badge').text()).toBe('已取消');
    const dateEl = stageDateEl(wrapper);
    expect(dateEl.text()).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(dateEl.attributes('title')).toContain('2026-08-13');
    expect(dateEl.attributes('title')).toContain('创建 08-12 → 已取消 08-13');
    wrapper.unmount();
  });

  it('live：无时间戳老数据 → 时间线显示 —（徽章保留）', async () => {
    listMock.mockResolvedValue({
      data: {
        success: true,
        data: {
          conversations: [
            makeConv('a', { createdAt: null, updatedAt: null, completedAt: null })
          ]
        }
      }
    });
    const wrapper = await mountLive();
    const cell = wrapper.findAll('tbody tr')[0].findAll('td')[2];
    expect(cell.find('.mk-badge').exists()).toBe(true);
    // 日期列无时间线可显 → —（且没有可悬停的时间线标题）
    expect(stageDateEl(wrapper).exists()).toBe(false);
    expect(wrapper.find('.mk-na').exists()).toBe(true);
    wrapper.unmount();
  });

  it('live：任意状态都只出一枚状态徽章（进行中/已完成/失败/已取消），不再渲染过程点条', async () => {
    listMock.mockResolvedValue({
      data: {
        success: true,
        data: {
          conversations: [
            makeConv('init', { stage: 'initial', status: 'active' }),
            makeConv('und', { stage: 'understanding', status: 'active' }),
            makeConv('prop', { stage: 'proposal', status: 'active' }),
            makeConv('done', { stage: 'completed', status: 'completed', completedAt: '2026-08-14T06:00:00.000Z' }),
            makeConv('fail', { stage: 'proposal', status: 'failed', completedAt: null }),
            makeConv('cancel', { stage: 'understanding', status: 'cancelled', completedAt: null })
          ]
        }
      }
    });
    const wrapper = await mountLive();
    const cells = wrapper.findAll('tbody tr').map((tr) => tr.findAll('td')[2]);
    expect(cells).toHaveLength(6);
    const texts = cells.map((c) => c.find('.mk-badge').text());
    expect(texts).toEqual(['进行中', '进行中', '进行中', '已完成', '失败', '已取消']);
    expect(wrapper.find('.gc-stage-cell__dot').exists()).toBe(false);
    wrapper.unmount();
  });

  it('live：进行中一律「进行中」，终态/异常出结果词（2026-10-22 简化）', async () => {
    listMock.mockResolvedValue({
      data: {
        success: true,
        data: {
          conversations: [
            makeConv('act', { stage: 'understanding', status: 'active' }),
            makeConv('done', { stage: 'completed', status: 'completed', completedAt: '2026-08-14T06:00:00.000Z' }),
            makeConv('fail', { stage: 'proposal', status: 'failed', completedAt: null }),
            makeConv('cancel', { stage: 'understanding', status: 'cancelled', completedAt: null })
          ]
        }
      }
    });
    const wrapper = await mountLive();
    const cells = wrapper.findAll('tbody tr').map((tr) => tr.findAll('td')[2]);
    // 进行中行：只出「进行中」，阶段词（澄清中）退到 title
    expect(cells[0].text()).toBe('进行中');
    expect(cells[0].text()).not.toContain('澄清中');
    expect(cells[0].find('.mk-badge').attributes('title')).toContain('正在了解你的情况');
    // 终态/异常行：结果词（已完成缺路径时旁边另有异常徽章，状态词仍取第一枚）
    expect(cells[1].find('.mk-badge').text()).toBe('已完成');
    expect(cells[2].text()).toBe('失败');
    expect(cells[3].text()).toBe('已取消');
    wrapper.unmount();
  });
});
