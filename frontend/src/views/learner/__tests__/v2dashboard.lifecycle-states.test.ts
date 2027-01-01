/**
 * 学习台用户全生命周期状态回归：
 * 1. 刚注册新手态（0 路径、0 会话、连续 0 天、引导文案不出现虚假「10 分钟」门禁）
 * 2. 跨账号 SWR 快照隔离（前账号缓存绝不闪现到切换后的新账号学习台）
 * 3. 路径生成中态（generating 等待卡）
 * 4. 刚建路未开课（active + todo 任务 → 主 CTA「开始学习」、进度条 0%、「这个任务还没开始」）
 * 5. 学了半节课退出（active + in_progress + active 会话 → 主 CTA「继续学习」、进度条 50%、日历格点击跳当天学习历史）
 * 6. 学了 1 节课 / 1 天（active + 1 completed 会话 + 下一节 todo → 「连续 1 天」、今日推进到第 2 节、日历格跳当天历史）
 * 7. 整条路径学完（allPathDone → 主 CTA「查看学习记录」、不再出现「今天休息」）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';

const getMock = vi.hoisted(() => vi.fn());
const getStats = vi.hoisted(() => vi.fn());
const getPaths = vi.hoisted(() => vi.fn());
const getAdaptiveGuidance = vi.hoisted(() => vi.fn());
const getRetentionProbesDue = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
const userState = vi.hoisted(() => ({
  user: { id: 'u-fresh', name: '新同学' } as { id?: string; name?: string } | null,
}));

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
vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: {
    getRetentionProbesDue,
    answerRetentionProbe: vi.fn(),
  },
}));
vi.mock('@/stores/user', () => ({
  useUserStore: () => userState,
}));
vi.mock('vue-router', () => ({
  useRouter: () => ({ push }),
}));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

import V2Dashboard from '../V2Dashboard.vue';

interface MountStateOptions {
  paths?: Array<Record<string, unknown>>;
  sessions?: Array<Record<string, unknown>>;
  guidance?: Record<string, unknown> | null;
  stats?: Record<string, unknown>;
}

async function mountDashboard(options: MountStateOptions = {}) {
  getStats.mockResolvedValue(options.stats ?? {});
  getPaths.mockResolvedValue(options.paths ?? []);
  getAdaptiveGuidance.mockResolvedValue(options.guidance ?? null);
  getRetentionProbesDue.mockResolvedValue([]);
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

function makePath(overrides: Record<string, unknown> = {}) {
  return {
    id: 'lp-1',
    title: '劳动合同条款风险判断',
    status: 'active',
    generationLifecycle: { phase: 'ready', canStartLearning: true },
    milestones: [
      {
        title: '阶段一：核心条款尺子',
        subtasks: [
          { id: 'task-1', title: '第 1 节：竞业限制补偿金下限与违约边界', status: 'todo', estimatedMinutes: 25 },
          { id: 'task-2', title: '第 2 节：试用期期限与工资下限判断', status: 'todo', estimatedMinutes: 25 },
        ],
      },
    ],
    ...overrides,
  };
}

describe('学习台全生命周期状态检查', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    userState.user = { id: 'u-fresh', name: '新同学' };
    localStorage.clear();
    getMock.mockReset();
    getStats.mockReset();
    getPaths.mockReset();
    getAdaptiveGuidance.mockReset();
    getRetentionProbesDue.mockReset();
    push.mockReset();
  });

  it('正面状态不挂牌：只在周节奏底部留一行浅灰「当前状态」链接', async () => {
    const w = await mountDashboard({
      paths: [makePath()],
      stats: { state: { ktl: 26.1 }, suggestion: { level: 'optimal', message: '学习状态极佳', action: '继续当前学习节奏' } },
    });
    expect(w.find('.week__state').text()).toContain('当前状态：精力充沛');
    expect(w.find('.state-tag').exists()).toBe(false);
    expect(w.find('.tip').exists()).toBe(false);
  });

  it('真实告警在场时，不再并列显示 AI 减量依据（2026-12-18 C-01 文案去重）', async () => {
    const w = await mountDashboard({
      paths: [makePath()],
      stats: { state: { ktl: 26.1 }, suggestion: { level: 'warning', message: '疲劳偏高，建议降低难度' } },
      guidance: { summary: { path: { recommendedAction: 'slow-down' } } },
    });
    expect(w.find('.tip').text()).toContain('疲劳偏高');
    expect(w.find('.action__reason').exists()).toBe(false);
  });

  it('真实告警仍走通栏，且不重复正向状态链接', async () => {
    const w = await mountDashboard({
      paths: [makePath()],
      stats: { state: { ktl: 26.1 }, suggestion: { level: 'warning', message: '疲劳偏高，建议降低难度' } },
    });
    expect(w.find('.tip').text()).toContain('疲劳偏高');
    expect(w.find('.tip').classes()).toContain('tip--warn');
    expect(w.find('.week__state').exists()).toBe(false);
  });

  it('1. 刚注册新手态：渲染新手引导卡、不显示 0 天、无占位说明与空路径入口', async () => {
    const w = await mountDashboard({ paths: [], sessions: [] });

    expect(w.find('.dash--empty').exists()).toBe(true);
    expect(w.find('.action--empty').exists()).toBe(true);
    // 0 天不占位：汇总行只在有数据时才出现
    expect(w.find('.week__stats').exists()).toBe(false);
    expect(w.text()).not.toContain('连续 0 天');
    expect(w.text()).not.toContain('规划好第一个目标并开始学习后');
    expect(w.text()).not.toContain('先看看路径长什么样');
    expect(w.text()).not.toContain('学满 10 分钟');
    expect(w.find('.recent').exists()).toBe(false);
    expect(w.find('.cal__grid').exists()).toBe(true);
  });

  it('2. 跨账号切换隔离：前账号缓存不会在刚登录的新账号上短暂闪出', async () => {
    userState.user = { id: 'u-old', name: '老用户' };
    const oldWrapper = await mountDashboard({
      paths: [makePath({ title: '老用户的私密路径' })],
      sessions: [{ id: 's-old', taskId: 'task-0', taskTitle: '旧课', startTime: new Date().toISOString(), durationMinutes: 30, status: 'completed' }],
    });
    expect(oldWrapper.text()).toContain('老用户的私密路径');
    oldWrapper.unmount();

    // 切换为全新注册账号，且 getPaths 故意挂起在首屏刷新阶段：不能露出老用户数据
    userState.user = { id: 'u-brand-new', name: '全新账号' };
    let resolvePaths!: (v: unknown[]) => void;
    getPaths.mockImplementation(() => new Promise((r) => { resolvePaths = r; }));
    getStats.mockResolvedValue({});
    getAdaptiveGuidance.mockResolvedValue(null);
    getRetentionProbesDue.mockResolvedValue([]);
    getMock.mockResolvedValue({ data: [] });

    const newWrapper = mount(V2Dashboard, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();
    expect(newWrapper.find('.dash__loading').exists()).toBe(true);
    expect(newWrapper.text()).not.toContain('老用户的私密路径');

    resolvePaths([]);
    await flushPromises();
    expect(newWrapper.find('.action--empty').exists()).toBe(true);
  });

  it('3. 路径生成中态：显示生成等待卡，且无错误弹窗或重试死循环', async () => {
    const w = await mountDashboard({
      paths: [makePath({ generationLifecycle: { phase: 'core', status: 'processing', canStartLearning: false }, milestones: [] })],
    });
    expect(w.find('.action--gen').exists()).toBe(true);
    expect(w.find('.action--gen').text()).toContain('路径正在生成，稍等一下');
    expect(w.find('.action--empty').exists()).toBe(false);
  });

  it('4. 刚建路未开课：按钮为「开始学习」、今日进度 0%、「这个任务还没开始」', async () => {
    const w = await mountDashboard({
      paths: [makePath()],
      sessions: [],
    });
    expect(w.find('.action__actions .btn-primary').text()).toBe('开始学习');
    expect(w.find('.action__today').text()).toContain('今日已学 0 分钟 · 这个任务还没开始');
    // 2026-12-20 P1：不再画 0/50/100% 的假填充条；今日任务只报离散状态签，路径进度只有底栏一处
    expect(w.find('.action__today-bar').exists()).toBe(false);
    expect(w.find('.action__today-state').text()).toBe('今日任务 · 未开始');
    // 2026-12-05 走查：连续天数断档时不再喊「点亮第 1 天连续记录」（把读数说成任务），
    // 也不带火焰图标；只说「随时可以开始」。
    expect(w.find('.week__note').text()).toBe('还没开始学习，随时可以从第一个任务切入');
  });

  it('5. 学了半节课退出：任务 in_progress 且会话未结课时，按钮为「继续学习」、当日抽屉标明进行中而非已完成', async () => {
    const nowIso = new Date().toISOString();
    const w = await mountDashboard({
      paths: [
        makePath({
          milestones: [
            {
              title: '阶段一：核心条款尺子',
              subtasks: [
                { id: 'task-1', title: '第 1 节：竞业限制补偿金下限与违约边界', status: 'in_progress', estimatedMinutes: 25 },
                { id: 'task-2', title: '第 2 节：试用期期限与工资下限判断', status: 'todo', estimatedMinutes: 25 },
              ],
            },
          ],
        }),
      ],
      sessions: [
        {
          id: 'sess-half',
          taskId: 'task-1',
          taskTitle: '第 1 节：竞业限制补偿金下限与违约边界',
          taskStatus: 'in_progress',
          status: 'active',
          startTime: nowIso,
          endTime: null,
          durationMinutes: 12,
        },
      ],
    });

    expect(w.find('.action__actions .btn-primary').text()).toBe('继续学习');
    expect(w.find('.action__reason').text()).toContain('接着上次的进度继续');
    expect(w.find('.action__today').text()).toContain('今日已学 12 分钟');
    expect(w.find('.action__today').text()).not.toContain('继续上次进度');
    // 2026-12-20 P1：进行中不再冒充 50% 完成度；状态用「今日任务 · 进行中」签，路径进度另标「路径总进度」
    expect(w.find('.action__today-bar').exists()).toBe(false);
    expect(w.find('.action__today-state').text()).toBe('今日任务 · 进行中');
    expect(w.find('.action__today').text()).not.toContain('50%');
    expect(w.find('.action__path-pct').text()).toMatch(/^路径总进度 \d+%$/);
    // 与今日待办是同一节，不重复渲染「最近学习」卡
    expect(w.find('.recent').exists()).toBe(false);

    // 点日历格 → 跳学习历史并按当天筛选（本页不再维护第二套复盘明细）
    await w.find('.cal__cell--today').trigger('click');
    await flushPromises();
    const d = new Date();
    const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    expect(push).toHaveBeenCalledWith({ path: '/user/learning-history', query: { date: dayKey } });
    expect(w.find('.sheet').exists()).toBe(false);
  });

  it('6. 学了 1 节课 / 1 天：连续 1 天点亮、今日推进到第 2 节', async () => {
    const nowIso = new Date().toISOString();
    const w = await mountDashboard({
      paths: [
        makePath({
          milestones: [
            {
              title: '阶段一：核心条款尺子',
              subtasks: [
                { id: 'task-1', title: '第 1 节：竞业限制补偿金下限与违约边界', status: 'completed', estimatedMinutes: 25 },
                { id: 'task-2', title: '第 2 节：试用期期限与工资下限判断', status: 'todo', estimatedMinutes: 25 },
              ],
            },
          ],
        }),
      ],
      sessions: [
        {
          id: 'sess-done',
          taskId: 'task-1',
          taskTitle: '第 1 节：竞业限制补偿金下限与违约边界',
          taskStatus: 'completed',
          status: 'completed',
          startTime: nowIso,
          endTime: nowIso,
          durationMinutes: 22,
        },
      ],
    });

    expect(w.find('.week__stats').text()).toContain('连续 1 天');
    expect(w.find('.action__title').text()).toBe('第 2 节：试用期期限与工资下限判断');
    expect(w.find('.action__actions .btn-primary').text()).toBe('开始学习');
    // 2026-11-29：最近学习卡整块删除（同一节课已在行动卡/路径条出现）
    expect(w.find('.recent').exists()).toBe(false);

    await w.find('.cal__cell--today').trigger('click');
    await flushPromises();
    expect(push).toHaveBeenCalled();
  });

  it('7. 路径全部学完：显示「查看学习记录」，不再出现「今天休息」', async () => {
    const w = await mountDashboard({
      paths: [
        makePath({
          status: 'completed',
          milestones: [
            {
              title: '阶段一：核心条款尺子',
              subtasks: [
                { id: 'task-1', title: '第 1 节', status: 'completed', estimatedMinutes: 25 },
              ],
            },
          ],
        }),
      ],
    });
    expect(w.find('.action__actions .btn-primary').text()).toBe('查看学习记录');
    expect(w.text(), '「今天休息」入口已整条删除').not.toContain('今天休息');
  });
});

describe('学习台路径读取失败不得伪装成空态（2026-12-08 审计）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    userState.user = { id: 'u-fail', name: '老同学' };
    localStorage.clear();
    getMock.mockReset();
    getStats.mockReset();
    getPaths.mockReset();
    getAdaptiveGuidance?.mockReset?.();
  });

  it('paths 接口失败时显示读取失败卡，而不是「还没有路径」新手引导', async () => {
    getStats.mockResolvedValue({});
    getPaths.mockRejectedValue(new Error('500 server error'));
    getAdaptiveGuidance.mockResolvedValue(null);
    getRetentionProbesDue.mockResolvedValue([]);
    getMock.mockImplementation(() => Promise.resolve({ data: [] }));

    const w = mount(V2Dashboard, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();

    expect(w.text()).toContain('学习路径暂时没读到');
    expect(w.find('.action--empty').exists()).toBe(false);
  });
});

describe('学习台会话读取失败（2026-12-19 状态矩阵走查）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    userState.user = { id: 'u-fail-sessions', name: '老同学' };
    localStorage.clear();
    getMock.mockReset();
    getStats.mockReset();
    getPaths.mockReset();
    getAdaptiveGuidance.mockReset();
    getRetentionProbesDue.mockReset();
  });

  it('sessions 失败：不说今日已学 0 分钟 / 还没开始学习；点重试恢复后错误要消失', async () => {
    let sessionsFail = true;
    getStats.mockResolvedValue({});
    getPaths.mockResolvedValue([makePath()]);
    getAdaptiveGuidance.mockResolvedValue(null);
    getRetentionProbesDue.mockResolvedValue([]);
    getMock.mockImplementation((url: string) => {
      const u = String(url);
      if (u.includes('/users/me/sessions')) {
        if (sessionsFail) return Promise.reject(new Error('boom'));
        return Promise.resolve({ data: [{ startTime: new Date().toISOString(), durationMinutes: 30 }] });
      }
      if (u.includes('/ai-teaching/review/plan')) return Promise.resolve({ data: { items: [] } });
      if (u.includes('/ai-teaching/review/due')) return Promise.resolve({ data: { items: [] } });
      if (u.includes('/achievements/all')) return Promise.resolve({ data: [] });
      return Promise.resolve({ data: {} });
    });
    const w = mount(V2Dashboard, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();

    const err = w.find('.dash__source-fail');
    expect(err.exists()).toBe(true);
    expect(err.attributes('role')).toBe('alert');
    expect(err.text()).toContain('学习记录加载失败，节奏暂不可用。');
    // 失败时不能把空数组当成「今天 0 分钟」「还没开始学习」
    expect(w.find('.action__today').text()).toContain('今日学习时长暂时无法读取');
    expect(w.find('.action__today').text()).not.toContain('今日已学 0 分钟');
    expect(w.text()).not.toContain('还没开始学习，随时可以从第一个任务切入');
    expect(w.find('.week__stats').exists()).toBe(false);
    expect(w.find('.week__notes').exists()).toBe(false);

    // 局部失败恢复后点原地重试：sourceFailed.week 必须清掉，否则数据回来了错误条还赖着
    sessionsFail = false;
    await w.find('.dash__source-retry').trigger('click');
    await flushPromises();
    expect(w.find('.dash__source-fail').exists()).toBe(false);
    expect(w.text()).not.toContain('学习记录加载失败');
    expect(w.find('.action__today').text()).toContain('今日已学 30 分钟');
    expect(w.find('.week__stats').exists()).toBe(true);
  });

  it('sessions 失败且今天有进行中任务：时长不冒 0，保留任务进度语义', async () => {
    userState.user = { id: 'u-fail-sessions-2', name: '老同学2' };
    getStats.mockResolvedValue({});
    getPaths.mockResolvedValue([
      makePath({
        milestones: [
          {
            title: '阶段一',
            subtasks: [{ id: 'task-1', title: '第 1 节', status: 'in_progress', estimatedMinutes: 25 }],
          },
        ],
      }),
    ]);
    getAdaptiveGuidance.mockResolvedValue(null);
    getRetentionProbesDue.mockResolvedValue([]);
    getMock.mockImplementation((url: string) => {
      if (String(url).includes('/users/me/sessions')) return Promise.reject(new Error('boom'));
      if (String(url).includes('/achievements/all')) return Promise.resolve({ data: [] });
      return Promise.resolve({ data: { items: [] } });
    });
    const w = mount(V2Dashboard, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();

    const today = w.find('.action__today').text();
    expect(today).toContain('今日学习时长暂时无法读取');
    expect(today).toContain('继续上次进度');
    expect(today).not.toContain('今日已学');
    expect(w.find('.dash__source-fail').exists()).toBe(true);
  });
});

describe('学习台 guidance 读取失败时的主路径回退（2026-12-19 状态矩阵走查）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    localStorage.clear();
    getMock.mockReset();
    getStats.mockReset();
    getPaths.mockReset();
    getAdaptiveGuidance.mockReset();
    getRetentionProbesDue.mockReset();
  });

  it('guidance 不可用：回退到 updatedAt 最近的可学路径，而不是数组第一条', async () => {
    userState.user = { id: 'u-guidance-fallback', name: '多路径同学' };
    const recentlyStudied = makePath({ id: 'lp-recent', title: '最近在学的路径', updatedAt: '2026-12-19T10:10:00.000Z' });
    const newerButStale = makePath({ id: 'lp-stale', title: '新建但很久没动的路径', updatedAt: '2026-12-19T06:05:29.000Z' });
    const w = await mountDashboard({ paths: [newerButStale, recentlyStudied], guidance: null });
    // 正常 guidance 在场时本来会指向最近在学的路径；guidance 失败不能悄悄换成另一条
    expect(w.find('.action__from').text()).toContain('最近在学的路径');
    expect(w.find('.action__from').text()).not.toContain('新建但很久没动的路径');
  });

  it('guidance 可用：仍以 summary.path.pathId 为准，不被 updatedAt 抢走', async () => {
    userState.user = { id: 'u-guidance-guided', name: '多路径同学2' };
    const recentlyUpdated = makePath({ id: 'lp-recent-2', title: '最近更新的路径', updatedAt: '2026-12-19T10:10:00.000Z' });
    const guided = makePath({ id: 'lp-guided-2', title: 'guidance 指定的路径', updatedAt: '2026-12-19T01:00:00.000Z' });
    const w = await mountDashboard({
      paths: [recentlyUpdated, guided],
      guidance: { summary: { path: { pathId: 'lp-guided-2' } } },
    });
    expect(w.find('.action__from').text()).toContain('guidance 指定的路径');
  });
});
