/**
 * 学习台状态一致性回归（2026-11-11 用户侧走查 #1 / #2 / #3 + 实机 headline 证据）
 *
 * ① 已完成路径上「今天没有待办任务」与「继续」并存：CTA 实际落到路径详情，
 *    读作「还有事可继续」。现在标题/标签/CTA 同说「学完了」，CTA 去学习记录。
 * ② 卡头「阶段 1 / 2 · 任务」缺数量：改报本阶段任务数；整条完成后报「已完成 · 共 N 个任务」。
 * ③ 「今日已学 64 / 25 分钟」把任务估算当成今日硬目标：2026-11-25 去时间化后只报真实已学分钟。
 * ④ 服务端 headline 曾把「欢迎回来，X」与路径说明拼成 28 字长句：2026-11-29 起页头
 *    固定为「学习台」，不再把单门课的阶段名当整页主标题。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';

const getMock = vi.hoisted(() => vi.fn());
const getStats = vi.hoisted(() => vi.fn());
const getPaths = vi.hoisted(() => vi.fn());
const getAdaptiveGuidance = vi.hoisted(() => vi.fn());
const userState = vi.hoisted(() => ({ user: { name: '奶茶店店长' } as { name?: string } | null }));

vi.mock('@/utils/api', () => ({
  default: { get: getMock },
}));
vi.mock('@/api/learning', () => ({
  learningAPI: {
    getStats,
    getPaths,
    getAdaptiveGuidance,
    retryPathEnrichment: vi.fn(),
    retryPathGeneration: vi.fn(),
  },
}));
vi.mock('@/stores/user', () => ({
  useUserStore: () => userState,
}));
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

import V2Dashboard from '../V2Dashboard.vue';

const COMPLETED_PATH = {
  id: 'lp1',
  title: '奶茶店店长用客流排下周班',
  status: 'completed',
  generationLifecycle: { phase: 'ready' },
  milestones: [
    {
      title: '阶段一',
      subtasks: [
        { id: 't1', title: '第一步', status: 'completed', estimatedMinutes: 25, completedAt: '2026-11-09T02:00:00.000Z' },
        { id: 't2', title: '第二步', status: 'completed', estimatedMinutes: 25, completedAt: '2026-11-10T02:00:00.000Z' },
      ],
    },
    {
      title: '阶段二',
      subtasks: [
        { id: 't3', title: '第三步', status: 'completed', estimatedMinutes: 25, completedAt: '2026-11-10T03:00:00.000Z' },
      ],
    },
  ],
};

const LONG_HEADLINE =
  '欢迎回来，奶茶店店长用客流排下周班这条路径正等着你开头';

function guidanceCopy(overrides: Record<string, unknown> = {}) {
  return {
    headline: LONG_HEADLINE,
    subtitle: '',
    todayActions: [{ title: '继续上次学习', desc: '', action: '继续', to: 'continue-learning' }],
    ...overrides,
  };
}

interface MountOptions {
  copy?: Record<string, unknown> | null;
  sessions?: Array<Record<string, unknown>>;
  paths?: Array<Record<string, unknown>>;
  stats?: Record<string, unknown>;
}

async function mountDashboard(options: MountOptions = {}) {
  getStats.mockResolvedValue(options.stats ?? {});
  getPaths.mockResolvedValue(options.paths ?? [COMPLETED_PATH]);
  getAdaptiveGuidance.mockResolvedValue(options.copy ? { copy: options.copy } : null);
  getMock.mockImplementation((url: string) => {
    if (String(url).includes('/users/me/sessions')) {
      return Promise.resolve({ data: options.sessions ?? [] });
    }
    if (String(url).includes('/ai-teaching/review/plan')) return Promise.resolve({ data: { items: [] } });
    if (String(url).includes('/ai-teaching/review/due')) return Promise.resolve({ data: { items: [] } });
    if (String(url).includes('/achievements/all')) return Promise.resolve({ data: [] });
    if (String(url).includes('/learning/schedule/today')) return Promise.resolve({ data: {} });
    return Promise.resolve({ data: {} });
  });
  const w = mount(V2Dashboard, {
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
  });
  await flushPromises();
  return w;
}

const todaySession = (overrides: Record<string, unknown> = {}) => ({
  id: 's1',
  taskId: 't3',
  taskTitle: '上一节课',
  startTime: new Date().toISOString(),
  durationMinutes: 64,
  ...overrides,
});

describe('学习台已完成态：标题 / 标签 / CTA 不再自相矛盾（走查 #1）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    userState.user = { name: '奶茶店店长' };
    getMock.mockReset();
    getStats.mockReset();
    getPaths.mockReset();
    getAdaptiveGuidance.mockReset();
  });

  it('已完成路径：说明「都已完成」，CTA 改去学习记录', async () => {
    const w = await mountDashboard({ copy: guidanceCopy() });
    expect(w.find('.action__title').text()).toBe('这条路径的 3 个任务都已完成');
    const cta = w.find('.action__actions .btn-primary');
    expect(cta.text()).toContain('查看学习记录');
    expect(cta.text()).not.toContain('继续');
  });

  it('卡头标签报出任务数（不再是「阶段 1 / 2 · 任务」半句）', async () => {
    const w = await mountDashboard({ copy: guidanceCopy() });
    expect(w.find('.action__tag').text()).toBe('已完成 · 共 3 个任务');
  });

  it('有进行中任务时：标签报本阶段任务数', async () => {
    const active = {
      ...COMPLETED_PATH,
      status: 'active',
      milestones: [
        {
          title: '阶段一',
          subtasks: [
            { id: 't1', title: '第一步', status: 'completed', estimatedMinutes: 25 },
            { id: 't2', title: '第二步', status: 'todo', estimatedMinutes: 25 },
          ],
        },
      ],
    };
    const w = await mountDashboard({ copy: guidanceCopy(), paths: [active] });
    expect(w.find('.action__tag').text()).toBe('阶段 1 / 1 · 本阶段 2 个任务');
  });
});

describe('学习台今日进度：只报真实已学分钟，不造今日目标（2026-11-25 去时间化）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    userState.user = { name: '奶茶店店长' };
    getMock.mockReset();
    getStats.mockReset();
    getPaths.mockReset();
    getAdaptiveGuidance.mockReset();
  });

  it('64 分钟只报 64 分钟，不再出现「今日目标 25 分钟」或超额说明', async () => {
    const w = await mountDashboard({ copy: guidanceCopy(), sessions: [todaySession()] });
    const today = w.find('.action__today');
    expect(today.text()).toContain('今日已学 64 分钟');
    expect(today.text()).not.toContain('今日目标');
    expect(today.text()).not.toContain('25 分钟');
    expect(today.classes()).not.toContain('action__today--over');
    // 路径已全部完成时没有「当前任务」，进度条不再硬凑一个 100%
    expect(w.find('.action__today-bar').exists()).toBe(false);
  });

  it('10 分钟只报 10 分钟，不再出现 x / 25 的分母', async () => {
    const w = await mountDashboard({
      copy: guidanceCopy(),
      sessions: [todaySession({ durationMinutes: 10 })],
    });
    expect(w.find('.action__today').text()).toContain('今日已学 10 分钟');
    expect(w.find('.action__today').text()).not.toContain('25 分钟');
    expect(w.find('.action__today').classes()).not.toContain('action__today--over');
  });

  it('进行中不画 0/50/100 假填充条：今日任务用带标状态签，路径进度单独标「路径总进度」（2026-12-20 P1）', async () => {
    const active = {
      ...COMPLETED_PATH,
      status: 'active',
      learningProgress: { percent: 0 },
      milestones: [
        {
          title: '阶段一',
          subtasks: [
            { id: 't1', title: '第一步', status: 'in_progress', estimatedMinutes: 25 },
            { id: 't2', title: '第二步', status: 'todo', estimatedMinutes: 25 },
          ],
        },
      ],
    };
    const w = await mountDashboard({ copy: guidanceCopy(), paths: [active], sessions: [todaySession()] });
    // 那条无分母的 50% 蓝条已撤：不再与底栏「整体 0%」并排误导
    expect(w.find('.action__today-bar').exists()).toBe(false);
    expect(w.find('.action__today').text()).not.toContain('50%');
    expect(w.find('.action__today-state').text()).toBe('今日任务 · 进行中');
    expect(w.find('.action__today-state').attributes('aria-label')).toBe('今日任务状态：进行中');
    // 路径完成度只有一处、且明确标成路径总进度
    expect(w.find('.action__path-pct').text()).toBe('路径总进度 0%');
    expect(w.find('.action__path').text()).not.toContain('今日已学');
  });
});

describe('学习台页头（2026-11-29 定稿）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    userState.user = { name: '奶茶店店长' };
    getMock.mockReset();
    getStats.mockReset();
    getPaths.mockReset();
    getAdaptiveGuidance.mockReset();
  });

  it('页头固定「学习台」，不再把服务端 headline 当整页主标题', async () => {
    const w = await mountDashboard({ copy: guidanceCopy() });
    expect(w.find('h1.greet__headline').text()).toBe('学习台');
    expect(w.text()).not.toContain('欢迎回来，奶茶店店长用客流排下周班');
  });
});

describe('学习台状态互斥（2026-11-24 走查：行动卡与新手卡同屏）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    userState.user = { name: '奶茶店店长' };
    getMock.mockReset();
    getStats.mockReset();
    getPaths.mockReset();
    getAdaptiveGuidance.mockReset();
  });

  it('已有进行中路径时，不渲染「先说说想解决的事」新手卡', async () => {
    const w = await mountDashboard({ copy: guidanceCopy() });
    expect(w.find('.action').exists()).toBe(true);
    expect(w.find('.action--empty').exists()).toBe(false);
    expect(w.text()).not.toContain('先说说想解决的事');
  });

  it('没有路径时才只渲染新手卡', async () => {
    const w = await mountDashboard({ copy: null, paths: [] });
    expect(w.find('.action--empty').exists()).toBe(true);
    expect(w.find('.action__title').text()).toBe('先说说想解决的事，一起确认怎么学');
  });
});

describe('主 CTA 动词跟任务状态走（2026-11-29 用户走查）', () => {
  const activePath = (status: string) => ({
    id: 'lp2',
    title: '物理',
    status: 'active',
    generationLifecycle: { phase: 'ready' },
    milestones: [{ title: '阶段一', subtasks: [{ id: 't1', title: '第一节', status, estimatedMinutes: 25 }] }],
  });

  beforeEach(() => {
    setActivePinia(createPinia());
    userState.user = { name: '奶茶店店长' };
    getMock.mockReset();
    getStats.mockReset();
    getPaths.mockReset();
    getAdaptiveGuidance.mockReset();
  });

  it('未开始的任务：即使服务端动作写「继续」，按钮也显示「开始学习」', async () => {
    const w = await mountDashboard({ copy: guidanceCopy(), paths: [activePath('todo')] });
    expect(w.find('.action__actions .btn-primary').text()).toBe('开始学习');
  });

  it('进行中的任务：显示「继续学习」', async () => {
    const w = await mountDashboard({ copy: guidanceCopy(), paths: [activePath('in_progress')] });
    expect(w.find('.action__actions .btn-primary').text()).toBe('继续学习');
  });
});

describe('学习台「最近学习」整块删除（2026-11-29 定稿）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    userState.user = { name: '奶茶店店长' };
    getMock.mockReset();
    getStats.mockReset();
    getPaths.mockReset();
    getAdaptiveGuidance.mockReset();
  });

  it('同一节课已在行动卡/路径条出现，历史归个人中心，页面不再有收尾卡', async () => {
    const w = await mountDashboard({ copy: guidanceCopy(), sessions: [todaySession()] });
    expect(w.find('.recent').exists()).toBe(false);
    expect(w.text()).not.toContain('最近学习');
  });
});
