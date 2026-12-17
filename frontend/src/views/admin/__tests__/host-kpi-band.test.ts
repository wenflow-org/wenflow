/**
 * 页头 KPI 区形态契约（2026-09-28 立，2026-10-01/02 收紧，2026-10-05 放宽教学会话）
 *
 * 契约：**页面统计带服从原型该页自己的形态，数字不重复**——
 * - People：2026-12-09 用户点名「用户账户上方加一个 KPI 面板，按 admin 标准设计」——
 *   补 AdminKpiStrip 四卡（账号总数 / 管理员 / 近 7 天活跃 / 从未登录，可点即筛），
 *   卡头那枚重复的「近 7 天活跃」meta 随之撤掉（同屏不重复同一读数）
 * - 教学会话：2026-10-05 用户拍板「像学习路径页面 kpi 面板，统一面板设计」——
 *   补 MkKpi 卡带（需关注 / 缺总结 / 有建议，v-if 有行才渲染），同源 chips 去计数；
 *   状态比例归分布卡（两维度不重叠）
 * - 目标对话：状态分布 = 分布卡（旧 buckets 四桶 / kpi 栅格双带已撤）
 * - 记忆与复习 / 学习路径：保留 .mk-kpi-grid（页级绝对值只住 KPI 卡）
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import { nextTick } from 'vue';
import People from '../People.vue';
import GoalConversations from '../GoalConversations.vue';

import TeachingSessions from '../TeachingSessions.vue';

const overview = vi.hoisted(() => vi.fn());
const detail = vi.hoisted(() => vi.fn());
const recompute = vi.hoisted(() => vi.fn());
const applyMerge = vi.hoisted(() => vi.fn());
const rollback = vi.hoisted(() => vi.fn());

const { apiObject } = vi.hoisted(() => ({
  apiObject: (): Record<string, unknown> =>
    new Proxy({} as Record<string, unknown>, {
      get: (_t, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return vi.fn(async () => ({ data: {} }));
      }
    })
}));

vi.mock('@/api/adminApi', () => ({
  adminUsersApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminNotificationsApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminTeachingSessionsApi: apiObject(),
  adminLearningContentApi: apiObject(),
  clearAdminSession: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => true),
  getUserIncludingDeleted: vi.fn(async () => ({ data: {} })),
  getDeletedUsers: vi.fn(async () => ({ data: {} })),
  restoreUser: vi.fn(async () => ({ data: {} })),
  adminMemoryReviewApi: { overview, detail, recompute, apply: applyMerge, rollback }
}));
vi.mock('../useConfirm', () => ({ askConfirm: vi.fn() }));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function mockRouter(initialPath: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/:page?', component: { template: '<div />' } }]
  });
  const ready = router.push(initialPath).then(() => router.isReady());
  return { router, ready };
}

async function settle() {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

/** KPI 卡标签（顺序即视觉顺序） */
function kpiLabels(w: ReturnType<typeof mount>): string[] {
  return w.findAll('.mk-kpi-grid .mk-kpi__label').map((el) => el.text().trim());
}

describe('页头 KPI 区（教学三页统一形态）', () => {
  beforeEach(() => {
    overview.mockResolvedValue({ data: { data: {} } });
    detail.mockResolvedValue({ data: { data: {} } });
  });

  it('People：页头=单视图「用户账号」，页级 KPI 带四卡（2026-12-09 用户「上方加一个 KPI 面板」）', async () => {
    const { router, ready } = mockRouter('/admin/people');
    await ready;
    const w = mount(People, { global: { plugins: [router] } });
    await settle();
    /* 2026-10-01 曾按原型撤掉页头 KPI；2026-12-09 用户点名要「按 admin 标准设计」的 KPI 面板，
       以 AdminKpiStrip 四卡回归（与执行日志 / 审计日志 / 健康中心同构）。
       读数带不随行数隐藏：0 行显 0，加载失败显「—」（学习状态页同一判例）。 */
    expect(kpiLabels(w)).toEqual(['账号总数', '管理员', '近 7 天活跃', '从未登录']);
    // 页头 = 页名 + 主操作（副题已删：复述页名属注释型文案）
    expect(w.find('.mk-pagehead').exists()).toBe(true);
    expect(w.find('.mk-pagehead').text()).toContain('用户账号');
    expect(w.find('.mk-pagehead').text()).not.toContain('学习状态分布');
    w.unmount();
  });

  it('目标对话独立页：KPI 面板 = 总数/完结率/停滞/未生成路径（2026-10-27 筛选入口归 KPI）', async () => {
    const { router, ready } = mockRouter('/admin/goal-conversations');
    await ready;
    const w = mount(GoalConversations, { global: { plugins: [router] } });
    await settle();
    // 2026-10-17：分布带退役，完结率从带副文升独立 KPI 卡（两位小数 → 四舍五入）
    // 2026-10-26：「参与用户」「近 7 天新增」两张增长读数卡删除，近 7 天新增改挂总数卡数值行注记
    // 2026-10-27：未生成路径升 KPI（读数 + 一键筛选入口），卡头常驻 chip 组退役
    expect(kpiLabels(w)).toEqual(['目标对话数', '完结率', '停滞目标对话', '未生成路径']);
    expect(w.find('.mk-kpi-grid').exists()).toBe(true);
    // 构成卡旧形态不复辟：状态计数只活在卡头下拉（10-02 撤双带判例不回退）
    expect(w.find('.mk-card .buckets').exists()).toBe(false);
    expect(w.find('.buckets').exists()).toBe(false);
    expect(w.find('.gc-distband').exists()).toBe(false);
    // 2026-09-29 拆回独立页：学习会话合并宿主的视图切换 pills 不应再出现
    expect(w.find('.gc-tabs').exists()).toBe(false);
    w.unmount();
  });

  it('教学会话独立页：KPI 面板 = 需关注/异常/缺总结/有建议/完结率（空态也保留同一排 KPI）', async () => {
    const { router, ready } = mockRouter('/admin/teaching-sessions');
    await ready;
    const w = mount(TeachingSessions, { global: { plugins: [router] } });
    await settle();
    // 2026-12-17 空态统一：教学会话与学习业务其余四页同口径，0 行也保留同一排 KPI；有行时的值见 progress 测试
    expect(kpiLabels(w)).toEqual(['需关注', '异常', '缺总结', '有建议', '完结率']);
    expect(w.find('.mk-status').exists(), '本页状态条已退役').toBe(false);
    // 口径开关已退役（2026-10-21「没有测试，测试只是备注」）：页头不再有视角控件
    expect(w.find('.ds-toggle').exists()).toBe(false);
    // 本用例 0 行未触上限：连截断 meta 都不渲染（触限时才有「共 N 条 · 当前显示最近 1000 条」，
    // 那是分页器没有的事实；未触限时窗口=全量，无需再报一遍）
    expect(w.find('.mk-card--fill .mk-card__meta').exists()).toBe(false);
    /* 2026-10-27 用户「去掉这个 pill，综合设计 KPI 面板和筛选」：卡头不再有常驻 chip 组
       （有建议 / 异常都已并入 KPI 卡与维度下拉）；筛选生效时才出现「已应用」胶囊。 */
    expect(w.find('.mk-card__head .mk-pills').exists()).toBe(false);
    expect(w.find('.mk-card__head .ts-view-chip').exists()).toBe(false);
    w.unmount();
  });

  // 「MemoryReview：页级 KPI 卡」用例随独立页退役（2026-10-12 并入学习者详情页签；
  // 页签内面板无页级 KPI 栅格，面板契约见 memory-review.redesign/outlet/apply 三件套）
});
