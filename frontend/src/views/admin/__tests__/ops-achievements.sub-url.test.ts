/**
 * 成就子页签可寻址（2026-10-24）：宿主占 ?tab=，子视图用 ?sub=defs|records。
 * 覆盖：深链直达解锁记录（含首屏取数）、点击写 URL、defs 删键保持地址干净。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { nextTick } from 'vue';
import OpsAchievements from '../OpsAchievements.vue';

const h = vi.hoisted(() => ({
  getRecords: vi.fn(),
  getDefinitions: vi.fn()
}));

const { apiObject } = vi.hoisted(() => ({
  apiObject: (custom?: Record<string, unknown>): Record<string, unknown> =>
    new Proxy(custom || ({} as Record<string, unknown>), {
      get: (_target, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        if (custom && prop in custom) return (custom as Record<string, unknown>)[prop];
        return vi.fn(async () => ({ data: { data: {} } }));
      }
    })
}));

vi.mock('@/api/adminApi', () => ({
  adminAchievementsApi: apiObject({ getRecords: h.getRecords, getDefinitions: h.getDefinitions }),
  adminUsersApi: apiObject(),
  adminTeachingSessionsApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminSkillsApi: apiObject(),
  adminAuditApi: apiObject(),
  adminAnnouncementsApi: apiObject(),
  adminPlatformSettingsApi: apiObject(),
  adminFeedbackApi: apiObject(),
  adminNotificationsApi: apiObject(),
  adminRuntimeDefinitionsApi: apiObject(),
  adminPromptOpsApi: apiObject()
}));

vi.mock('../useConfirm', () => ({ askConfirm: vi.fn(async () => false), doneConfirm: vi.fn(), failConfirm: vi.fn() }));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const EmptyRoute = { template: '<div />' };

async function mountAt(query: Record<string, string>) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/ops-hub', component: EmptyRoute }]
  });
  await router.push({ path: '/admin/ops-hub', query });
  await router.isReady();
  const w = mount(OpsAchievements, {
    props: { embedded: true },
    global: { plugins: [router] }
  });
  await flushPromises();
  await nextTick();
  await flushPromises();
  return { w, router };
}

function tabEl(w: Awaited<ReturnType<typeof mountAt>>['w'], text: string) {
  const el = w.findAll('button[role="tab"]').find((b) => b.text() === text);
  if (!el) throw new Error(`tab not found: ${text}`);
  return el;
}

describe('OpsAchievements 子页签 URL', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.getDefinitions.mockResolvedValue({
      data: { data: [{ id: 'a1', name: '首次完成', type: 'milestone', description: '', requirement: { type: 'sessions', value: 1 }, xpReward: 10, unlockCount: 3 }] }
    });
    h.getRecords.mockResolvedValue({
      data: { data: { records: [], pagination: { total: 0, page: 1, limit: 20 } } }
    });
  });

  it('?sub=records 直达解锁记录并首屏取数', async () => {
    const { w } = await mountAt({ tab: 'achievements', sub: 'records' });
    expect(tabEl(w, '解锁记录').attributes('aria-selected')).toBe('true');
    expect(tabEl(w, '成就定义').attributes('aria-selected')).toBe('false');
    expect(h.getRecords).toHaveBeenCalledTimes(1);
    expect(h.getDefinitions).toHaveBeenCalledTimes(1);
  });

  it('成就定义是紧凑表格：6 列、中性类型标签、手动发放收进 ⋯', async () => {
    const { w } = await mountAt({ tab: 'achievements' });
    expect(w.find('.ac-grid').exists()).toBe(false);
    const table = w.find('.oa-defs-table');
    expect(table.exists()).toBe(true);
    expect(table.findAll('thead th').map((th) => th.text())).toEqual([
      '成就', '类型', '触发条件', '成长值', '已解锁', '操作',
    ]);
    const row = table.find('tbody tr');
    expect(row.find('.ach-icon--mono').exists()).toBe(true);
    expect(row.find('.mk-badge').classes()).toContain('mk-badge--muted');
    expect(row.find('.oa-xp').exists()).toBe(false);
    expect(row.findAll('.mk-menu__btn').length).toBe(1);
    // 低频动作不在行内平铺；展开 ⋯ 才出现「手动发放」
    expect(row.text()).not.toContain('手动发放');
    await row.find('.mk-menu__btn').trigger('click');
    await nextTick();
    expect(w.find('.mk-menu__pop').text()).toContain('手动发放');
    // 后端没有定义编辑接口（静态常量），不挂假「编辑」入口；页内不再放能力边界说明
    expect(w.find('.mk-menu__pop').text()).not.toContain('编辑');
    expect(w.find('.oa-defs__hint').exists()).toBe(false);
    expect(w.text()).not.toContain('暂不支持在线编辑');
  });

  it('成就定义按「类别 + 门槛数值」升序排列，无门槛规则排本类末尾', async () => {
    h.getDefinitions.mockResolvedValue({
      data: { data: [
        { id: 'm10', name: '渐入佳境', type: 'milestone', requirement: { type: 'task_count', value: 10 }, xpReward: 50, unlockCount: 0 },
        { id: 's7', name: '七日坚持', type: 'streak', requirement: { type: 'streak_days', value: 7 }, xpReward: 100, unlockCount: 0 },
        { id: 'k5', name: '知识大成', type: 'mastery', requirement: { type: 'mastered_concepts', value: 5 }, xpReward: 300, unlockCount: 1 },
        { id: 'm1', name: '初学者', type: 'milestone', requirement: { type: 'task_count', value: 1 }, xpReward: 10, unlockCount: 3 },
        { id: 'kc', name: '速成高手', type: 'efficiency', requirement: { type: 'custom', value: 'speed' }, xpReward: 150, unlockCount: 0 },
        { id: 's3', name: '持之以恒', type: 'streak', requirement: { type: 'streak_days', value: 3 }, xpReward: 30, unlockCount: 0 },
        { id: 'k3', name: '知识小成', type: 'mastery', requirement: { type: 'mastered_concepts', value: 3 }, xpReward: 100, unlockCount: 1 }
      ] }
    });
    const { w } = await mountAt({ tab: 'achievements' });
    const names = w.findAll('.oa-defs-table tbody tr').map((tr) => tr.find('strong').text());
    expect(names).toEqual(['初学者', '渐入佳境', '持之以恒', '七日坚持', '知识小成', '知识大成', '速成高手']);
    // 『速成高手』归「学习效率」而非「知识掌握」（与 C 端共用同一份类型文案）
    const speedRow = w.findAll('.oa-defs-table tbody tr').at(-1)!;
    expect(speedRow.find('.oa-type').text()).toBe('学习效率');
  });

  it('解锁记录列名与定义页一致；旧快照的无空格/序数条件文案统一到当前定义口径', async () => {
    h.getRecords.mockResolvedValue({
      data: { data: { records: [
        { id: 'r1', title: '渐入佳境', description: '完成10个任务', type: 'milestone', xpReward: 50, earnedAt: new Date().toISOString(), userId: 'u1', user: { name: '张三', email: 'z@example.com' } },
        { id: 'r2', title: '持之以恒', description: '连续3天学习', type: 'streak', xpReward: 30, earnedAt: new Date().toISOString(), userId: 'u1', user: { name: '张三', email: 'z@example.com' } },
        { id: 'r3', title: '知识进阶', description: '已掌握知识点5个', type: 'mastery', xpReward: 300, earnedAt: new Date().toISOString(), userId: 'u1', user: { name: '张三', email: 'z@example.com' } },
      ], pagination: { total: 3, page: 1, limit: 20 } } }
    });
    const { w } = await mountAt({ tab: 'achievements', sub: 'records' });
    expect(w.findAll('.ach-table thead th').map((th) => th.text())).toEqual([
      '成就', '学习者', '类型', '成长值', '解锁时间', '操作',
    ]);
    expect(w.findAll('.ach-table .mk-cell-sub').map((n) => n.text())).toEqual([
      '完成 10 个任务', '连续学习 3 天', '掌握 5 个知识点',
    ]);
  });

  it('解锁记录用统一学习者组件；撤回收进 ⋯ 菜单并标红', async () => {
    h.getRecords.mockResolvedValue({
      data: { data: { records: [{
        id: 'r1', title: '首次完成', description: '完成第一个任务', type: 'milestone',
        xpReward: 10, earnedAt: new Date().toISOString(), userId: 'u1',
        user: { name: '张三', email: 'zhangsan@example.com' },
      }], pagination: { total: 1, page: 1, limit: 20 } } }
    });
    const { w } = await mountAt({ tab: 'achievements', sub: 'records' });
    const row = w.find('.ach-table tbody tr');
    expect(row.find('.mk-learner-cell').exists()).toBe(true);
    expect(row.find('.mk-learner-cell').text()).not.toContain('zhangsan@example.com');
    expect(row.find('.mk-badge').classes()).toContain('mk-badge--muted');
    // 记录页图标与定义页同口径：单色线性，不再挂旧版四色实心块
    expect(row.find('.ach-icon--mono').exists()).toBe(true);
    // 副标题数字口径与定义页对齐：中文序数 → 阿拉伯数字
    expect(row.find('.mk-cell-sub').text()).toBe('完成 1 个任务');
    expect(row.text()).not.toContain('撤回');
    await row.find('.mk-menu__btn').trigger('click');
    await nextTick();
    const revoke = w.find('.mk-menu__pop .mk-menu__item--danger');
    expect(revoke.text()).toBe('撤回');
  });

  it('不带 sub 落成就定义，且不请求记录', async () => {
    const { w } = await mountAt({ tab: 'achievements' });
    expect(tabEl(w, '成就定义').attributes('aria-selected')).toBe('true');
    expect(h.getRecords).not.toHaveBeenCalled();
  });

  it('点击页签写 URL；回到定义时删掉 sub 键', async () => {
    const { w, router } = await mountAt({ tab: 'achievements' });
    await tabEl(w, '解锁记录').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query.sub).toBe('records');
    await tabEl(w, '成就定义').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query.sub).toBeUndefined();
    expect(router.currentRoute.value.query.tab).toBe('achievements');
  });
});

/* 2026-12-12 写入走查：在「成就定义」页签发放成功后，切到「解锁记录」应重拉列表。
   此前只在列表为空时拉取——本会话逛过记录页后，发放完切回来仍是旧列表，
   头部「17 次解锁」与 16 行记录同屏。 */
describe('OpsAchievements 发放后的记录新鲜度', () => {
  it('发放时不在记录页 → 切回记录页会重拉（recordsStale 生效）', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/views/admin/OpsAchievements.vue'), 'utf8');
    // 发放成功分支：不在记录页时置过期标记
    expect(src).toMatch(/if \(achTab\.value === 'records'\) void reloadRecords\(\)\s*\n\s*else recordsStale\.value = true/);
    // 切页签：过期或空都重拉
    expect(src).toMatch(/recordsStale\.value \|\| \(!records\.value\.length && !recordsLoading\.value\)/);
    // 重拉成功清标记
    expect(src).toMatch(/totalRecords\.value = body\.pagination\?\.total[\s\S]{0,80}recordsStale\.value = false/);
  });
});
