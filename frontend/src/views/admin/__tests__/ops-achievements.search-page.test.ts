/**
 * 成就记录页「搜索提交」语义（2026-11-30）：与其余页签统一为纯输入框搜索，
 * 不再有「查询」按钮或「（回车查询）」提示；服务端查询做 250ms 防抖并回第 1 页，
 * 翻页沿用输入框当前词。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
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

function recordsPage(total = 100, page = 1) {
  return {
    data: {
      data: {
        records: Array.from({ length: 20 }, (_, i) => ({
          id: `r-${page}-${i}`,
          userId: 'user_1',
          achievementId: 'a1',
          achievementName: '首次完成',
          xpReward: 10,
          earnedAt: '2026-10-01T00:00:00Z'
        })),
        pagination: { total, page, limit: 20 }
      }
    }
  };
}

async function mountPane() {
  const w = mount(OpsAchievements, { props: { embedded: true } });
  await flushPromises();
  await nextTick();
  await flushPromises();
  return w;
}

/** 切到「记录」页签 */
async function gotoTab(w: Awaited<ReturnType<typeof mountPane>>) {
  const tab = w.findAll('button').find((b) => b.text().includes('记录'))!;
  await tab.trigger('click');
  await flushPromises();
  await nextTick();
}

describe('成就记录页：搜索提交与翻页语义', () => {
  beforeEach(() => {
    h.getRecords.mockReset();
    h.getDefinitions.mockReset();
    // 组件按 `res.data?.data ?? res.data` 直接当数组用（:281），故这里给数组而非包装对象
    h.getDefinitions.mockResolvedValue({ data: { data: [] } });
    h.getRecords.mockResolvedValue(recordsPage());
  });

  it('输入即查：没有「查询」按钮/回车提示，防抖后按新词回第 1 页', async () => {
    const w = await mountPane();
    await gotoTab(w);
    h.getRecords.mockClear();
    const input = w.find('input[placeholder^="搜索姓名 / 邮箱"]');
    expect(input.attributes('placeholder')).not.toContain('回车');
    expect(w.findAll('button').some((b) => b.text().trim() === '查询')).toBe(false);

    await input.setValue('张三');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await flushPromises();

    const lastParams = h.getRecords.mock.calls[h.getRecords.mock.calls.length - 1][0] as Record<string, unknown>;
    expect(lastParams.q).toBe('张三');
    expect(lastParams.page).toBe(1);
    w.unmount();
  });

  it('翻页沿用输入框当前搜索词，不再分「草稿词 / 已提交词」', async () => {
    const w = await mountPane();
    await gotoTab(w);
    const input = w.find('input[placeholder^="搜索姓名 / 邮箱"]');
    await input.setValue('张三');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await flushPromises();
    h.getRecords.mockClear();
    // 翻到第 2 页
    const next = w.findAll('.mk-pagination__btn').find((b) => b.text() === '下一页')!;
    await next.trigger('click');
    await flushPromises();
    expect(h.getRecords).toHaveBeenCalled();
    const lastParams = h.getRecords.mock.calls[h.getRecords.mock.calls.length - 1][0] as Record<string, unknown>;
    expect(lastParams.q).toBe('张三');
    expect(lastParams.page).toBe(2);
    w.unmount();
  });

  it('旧解锁快照里的 KTL 文案按当前「掌握知识点」口径展示', async () => {
    h.getRecords.mockResolvedValue({
      data: {
        data: {
          records: [
            { id: 'r-ktl-7', userId: 'u1', title: '知识进阶', type: 'mastery', description: 'KTL达到7.0', xpReward: 300, earnedAt: '2026-09-01T00:00:00Z', user: { name: '张三', email: 'a@b.c' } },
            { id: 'r-ktl-slash', userId: 'u2', title: '知识积累', type: 'mastery', description: 'KTL达到5.0/7.0', xpReward: 100, earnedAt: '2026-09-02T00:00:00Z', user: { name: '李四', email: 'l@b.c' } },
          ],
          pagination: { total: 2, page: 1, limit: 20 },
        },
      },
    });
    const w = await mountPane();
    await gotoTab(w);
    const text = w.text();
    expect(text).toContain('掌握 5 个知识点');
    expect(text).toContain('掌握 3 个知识点 / 掌握 5 个知识点');
    expect(text).not.toContain('KTL达到');
    w.unmount();
  });

  it('旧 iconUrl 加载失败时回退 AchIcon，不留空图标位', async () => {
    h.getRecords.mockResolvedValue({
      data: {
        data: {
          records: [
            { id: 'r-broken-icon', userId: 'u1', title: '知识进阶', type: 'mastery', iconUrl: '/legacy/missing.png', description: '掌握 5 个知识点', xpReward: 300, earnedAt: '2026-09-01T00:00:00Z', user: { name: '张三', email: 'a@b.c' } },
          ],
          pagination: { total: 1, page: 1, limit: 20 },
        },
      },
    });
    const w = await mountPane();
    await gotoTab(w);
    expect(w.find('.ac-icon-img').exists()).toBe(true);
    await w.find('.ac-icon-img').trigger('error');
    await nextTick();
    expect(w.find('.ac-icon-img').exists()).toBe(false);
    expect(w.find('.ac-icon .ach-icon').exists()).toBe(true);
    w.unmount();
  });

});
