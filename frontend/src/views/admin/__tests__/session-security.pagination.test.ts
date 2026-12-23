/**
 * SessionSecurity 扁平表回归测试（2026-11-30 重构）：
 * - 页面口径是「管理员会话」（后端 admin_sessions），不再按管理员分组、不再折叠历史；
 * - 默认只看活跃，可切「已结束 / 全部」，支持账号 / IP 搜索；
 * - 当前标签页会话固定置顶；
 * - 卡头批量动作拆清作用域：清理全部历史（全站）/ 下线我的其他设备（仅当前管理员）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import SessionSecurity from '../SessionSecurity.vue';
import { chooseFilter, filterOption, filterValue } from './filter-controls';
import { chooseMkSelect } from '@/components/mk/__tests__/mkSelect';
import { resetServerTimeZoneForTest, setServerTimeZone } from '@/utils/serverClock';
import { formatAppDateTime } from '../appClock';

const h = vi.hoisted(() => ({
  getMe: vi.fn(),
  getSessions: vi.fn(),
  revoke: vi.fn(),
  revokeAll: vi.fn(),
  cleanup: vi.fn()
}));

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
  adminAuthApi: { getMe: h.getMe },
  adminSessionsApi: {
    getAdminSessions: h.getSessions,
    revokeAdminSession: h.revoke,
    revokeAllAdminSessions: h.revokeAll,
    cleanupAdminSessions: h.cleanup
  },
  adminAgentsApi: apiObject(),
  adminDashboardApi: apiObject(),
  adminSkillsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminVirtualLearnersApi: apiObject(),
  adminApiConfigApi: apiObject(),
  adminPromptOpsApi: apiObject(),
  adminAgentTopologyApi: apiObject(),
  adminPlatformSettingsApi: apiObject(),
  adminAnnouncementsApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminRuntimeDefinitionsApi: apiObject(),
  adminAuditApi: apiObject()
}));

vi.mock('../useConfirm', () => ({
  askConfirm: vi.fn(async () => true),
  doneConfirm: vi.fn(),
  failConfirm: vi.fn()
}));

function fakeSession(
  i: number,
  opts: { revoked?: boolean; expired?: boolean; adminId?: string; ip?: string; lastSeenAt?: string | null } = {}
) {
  const now = Date.now();
  return {
    id: `sess-${i}`,
    adminId: opts.adminId || 'admin-1',
    jti: `jti-${i}`,
    ip: opts.ip || '::1',
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) #${i}`,
    remember: true,
    issuedAt: new Date(now - 3600_000).toISOString(),
    expiresAt: new Date(opts.expired ? now - 60_000 : now + 86_400_000).toISOString(),
    lastSeenAt:
      opts.lastSeenAt === null ? null : opts.lastSeenAt || new Date(now - 60_000).toISOString(),
    revokedAt: opts.revoked ? new Date(now - 60_000).toISOString() : null,
    createdAt: new Date(now - 3600_000).toISOString(),
    // 后端按请求者 jti 打的「当前标签页」标记：造 #1 为当前会话
    isCurrent: i === 1,
    adminName: opts.adminId === 'admin-2' ? 'auditor' : 'admin',
    adminEmail: opts.adminId === 'admin-2' ? 'auditor@wenflow.local' : 'admin@wenflow.local'
  };
}

const countsOf = (active: number, expired = 0, revoked = 0) => ({
  total: active + expired + revoked,
  active,
  expired,
  revoked
});

async function mountSS(sessions: unknown[], extra: Record<string, unknown> = {}, path = '/admin/session-security') {
  h.getSessions.mockResolvedValue({ data: { data: { sessions, ...extra } } });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/:page?', component: { template: '<div />' } }]
  });
  await router.push(path);
  await router.isReady();
  const w = mount(SessionSecurity, { global: { plugins: [router] } });
  await flushPromises();
  await flushPromises();
  return w;
}

/** 页码器读数（「共 N 条 · 第 P / T 页」） */
function pagerText(w: Awaited<ReturnType<typeof mountSS>>) {
  return w.find('.mk-pagination').text();
}

/** 状态下拉某档的计数（全量口径） */
function pillCount(w: Awaited<ReturnType<typeof mountSS>>, label: string) {
  return filterOption(w as never, '状态', label).text().match(/（(\d+)）$/)?.[1] ?? '';
}

describe('SessionSecurity 管理员会话扁平表', () => {
  beforeEach(() => {
    h.getMe.mockReset();
    h.getSessions.mockReset();
    h.revoke.mockReset();
    h.revoke.mockResolvedValue({ data: {} });
    h.revokeAll.mockReset();
    h.revokeAll.mockResolvedValue({ data: { data: { count: 1 } } });
    h.cleanup.mockReset();
    h.cleanup.mockResolvedValue({ data: { data: { count: 6 } } });
    h.getMe.mockResolvedValue({ data: { data: { id: 'admin-1' } } });
    localStorage.removeItem('wf_page_size');
  });

  it('页面口径标为管理员会话，表头为 8 列标准表', async () => {
    const w = await mountSS([fakeSession(1)]);
    expect(w.find('.mk-status__title').text()).toBe('管理员会话');
    const heads = w.findAll('.ss-table thead th').map((th) => th.text());
    expect(heads).toEqual(['账号', '设备 / 客户端', 'IP', '登录时间', '最后活跃', '过期时间', '状态', '操作']);
    expect(w.find('.ss-table tbody .ss-tr td').text()).toContain('admin');
    // 2026-12-09 文案降噪：搜索框后那枚「仅管理员后台登录」常驻提示已撤——页名 title
    // 已写「管理员后台登录凭证，不含学习者账号」，同一句不重复上屏。
    expect(w.find('.ss-scope-hint').exists()).toBe(false);
  });

  it('默认只看活跃；「已结束 / 全部」可切换，历史行不再折叠', async () => {
    const sessions = [
      fakeSession(1),
      fakeSession(2, { revoked: true }),
      fakeSession(3, { expired: true })
    ];
    const w = await mountSS(sessions, { counts: countsOf(1, 1, 1) });
    expect(filterValue(w as never, '状态')).toBe('active');
    expect(w.findAll('.ss-tr').length).toBe(1);
    expect(w.find('.ss-hist').exists()).toBe(false);
    expect(w.text()).not.toContain('已结束会话');

    expect(pillCount(w, '活跃')).toBe('1');
    expect(pillCount(w, '已结束')).toBe('2');
    expect(pillCount(w, '全部')).toBe('3');

    await chooseFilter(w as never, '状态', '已结束');
    await flushPromises();
    expect(w.findAll('.ss-tr').length).toBe(2);
    expect(w.text()).toContain('已撤销');
    expect(w.text()).toContain('已过期');

    await chooseFilter(w as never, '状态', '全部');
    await flushPromises();
    expect(w.findAll('.ss-tr').length).toBe(3);
  });

  it('当前标签页会话固定置顶，当前标记在设备列，操作列不再给下线按钮', async () => {
    const w = await mountSS([fakeSession(2), fakeSession(1), fakeSession(3)]);
    const rows = w.findAll('.ss-tr');
    expect(rows.length).toBe(3);
    expect(rows[0].text()).toContain('#1');
    expect(rows[0].findAll('td')[1].find('.mk-badge--self').exists()).toBe(true);
    expect(rows[0].findAll('td')[1].text()).toContain('当前');
    expect(rows[0].findAll('td').at(-1)!.find('button').exists()).toBe(false);
    expect(rows[1].findAll('td').at(-1)!.find('button').text()).toBe('强制下线');
  });

  it('账号 / IP 搜索在当前状态下过滤，清空后恢复', async () => {
    const sessions = [
      fakeSession(1, { ip: '127.0.0.1' }),
      fakeSession(2, { adminId: 'admin-2', ip: '10.0.0.9' })
    ];
    const w = await mountSS(sessions, { counts: countsOf(2) });
    const input = w.find('.ss-search input');
    await input.setValue('auditor');
    await flushPromises();
    expect(w.findAll('.ss-tr').length).toBe(1);
    expect(w.find('.ss-tr').text()).toContain('auditor@wenflow.local');

    await input.setValue('10.0.0.9');
    await flushPromises();
    expect(w.findAll('.ss-tr').length).toBe(1);
    expect(w.find('.ss-tr').text()).toContain('10.0.0.9');

    await input.setValue('no-such-account');
    await flushPromises();
    expect(w.findAll('.ss-tr').length).toBe(0);
    expect(w.text()).toContain('当前筛选无会话');
  });

  it('按屏幕显示的 IP 搜索：::1 与 127.0.0.1 两行都命中（2026-12-12）', async () => {
    const sessions = [
      fakeSession(1, { ip: '::1' }),
      fakeSession(2, { adminId: 'admin-2', ip: '127.0.0.1' })
    ];
    const w = await mountSS(sessions, { counts: countsOf(2) });
    const input = w.find('.ss-search input');
    await input.setValue('127.0.0.1');
    await flushPromises();
    expect(w.findAll('.ss-tr').length).toBe(2);
    // 中文注记也能搜
    await input.setValue('本机');
    await flushPromises();
    expect(w.findAll('.ss-tr').length).toBe(2);
  });

  it('首屏按每页 15 行分页，当前会话置顶后仍覆盖全部行', async () => {
    const sessions = Array.from({ length: 30 }, (_, i) => fakeSession(i + 1));
    const w = await mountSS(sessions, { counts: countsOf(30) });
    expect(w.findAll('.ss-tr').length).toBe(15);
    expect(pagerText(w)).toContain('共 30 条');
    expect(pagerText(w)).toContain('第 1 / 2 页');

    const next = w.findAll('.mk-pagination__btn').find((b) => b.text() === '下一页')!;
    await next.trigger('click');
    await flushPromises();
    expect(w.findAll('.ss-tr').length).toBe(15);
    expect(pagerText(w)).toContain('第 2 / 2 页');
    expect(w.find('.mk-pagination__num--active').text()).toBe('2');
  });

  it('切换每页条数 → 行数同步；单页时页码器隐藏', async () => {
    const sessions = Array.from({ length: 30 }, (_, i) => fakeSession(i + 1));
    const w = await mountSS(sessions, { counts: countsOf(30) });
    await chooseMkSelect(w as never, '每页条数', '30');
    await flushPromises();
    expect(w.findAll('.ss-tr').length).toBe(30);
    expect(w.find('.mk-pagination').exists()).toBe(false);
  });

  it('筛选 / 搜索变化 → 回到第 1 页', async () => {
    const sessions = Array.from({ length: 30 }, (_, i) => fakeSession(i + 1));
    const w = await mountSS(sessions, { counts: countsOf(30) });
    const next = w.findAll('.mk-pagination__btn').find((b) => b.text() === '下一页')!;
    await next.trigger('click');
    await flushPromises();
    expect(pagerText(w)).toContain('第 2 / 2 页');
    await chooseFilter(w as never, '状态', '全部');
    await flushPromises();
    expect(pagerText(w)).toContain('第 1 / 2 页');
  });

  it('批量动作拆清作用域：清理全站历史、只下线当前管理员的其他设备', async () => {
    const sessions = Array.from({ length: 12 }, (_, i) => fakeSession(i + 1));
    const w = await mountSS(sessions, {
      counts: { total: 510, active: 470, expired: 34, revoked: 6 },
      adminCounts: [
        { adminId: 'admin-1', ...countsOf(467, 33, 5) },
        { adminId: 'admin-2', ...countsOf(3, 1, 1) }
      ],
      window: { limit: 100, returned: 12 }
    });
    const acts = w.find('.ss-head-acts').text();
    // 全站历史 = 34 + 6；我的其他设备 = admin-1 的 467 活跃 - 当前 1（不把 admin-2 算进来）
    expect(acts).toContain('清理全部历史（40）');
    expect(acts).toContain('下线我的其他设备（466）');
    expect(acts).not.toContain('下线其他会话');
  });

  it('「清理全部历史」不带 adminId，完成后重取列表', async () => {
    const w = await mountSS([fakeSession(1)], {
      counts: countsOf(3, 4, 2),
      adminCounts: [{ adminId: 'admin-1', ...countsOf(3, 4, 2) }]
    });
    const cleanupBtn = w.findAll('button').find((b) => b.text().includes('清理全部历史'))!;
    await cleanupBtn.trigger('click');
    await flushPromises();
    expect(h.cleanup).toHaveBeenCalledWith({});
    expect(h.getSessions).toHaveBeenCalledTimes(2);
  });

  it('「下线我的其他设备」只传当前 adminId + excludeCurrent', async () => {
    const w = await mountSS([fakeSession(1), fakeSession(2)], {
      counts: countsOf(9),
      adminCounts: [
        { adminId: 'admin-1', ...countsOf(5) },
        { adminId: 'admin-2', ...countsOf(9) }
      ]
    });
    const revokeBtn = w.findAll('button').find((b) => b.text().includes('下线我的其他设备'))!;
    expect(revokeBtn.text()).toContain('4');
    await revokeBtn.trigger('click');
    await flushPromises();
    expect(h.revokeAll).toHaveBeenCalledWith({ adminId: 'admin-1', excludeCurrent: true });
  });

  it('行窗口截断时页码器披露全站 / 已加载两个口径', async () => {
    const sessions = Array.from({ length: 30 }, (_, i) => fakeSession(i + 1));
    const w = await mountSS(sessions, {
      counts: countsOf(93, 7),
      adminCounts: [{ adminId: 'admin-1', ...countsOf(93, 7) }],
      window: { limit: 100, returned: 30 }
    });
    expect(pagerText(w)).toContain('共 30 条');
    expect(w.find('.pagination-note').text()).toContain('全站活跃 93 条（已加载 30 条）');
    expect(w.find('.ss-head-acts').text()).toContain('清理全部历史（7）');
  });

  it('未截断时不出现口径 note', async () => {
    const w = await mountSS(Array.from({ length: 30 }, (_, i) => fakeSession(i + 1)), {
      counts: countsOf(30),
      adminCounts: [{ adminId: 'admin-1', ...countsOf(30) }]
    });
    expect(w.find('.pagination-note').exists()).toBe(false);
  });

  it('2h 内过期的活跃行给出剩余时长；20h 的不标黄', async () => {
    const soon = fakeSession(1);
    soon.expiresAt = new Date(Date.now() + 50 * 60_000).toISOString();
    const w = await mountSS([soon]);
    expect(w.find('.ss-expiry-soon').text()).toContain('剩 50 分钟');
    w.unmount();

    const later = fakeSession(1);
    later.expiresAt = new Date(Date.now() + 20 * 3600_000).toISOString();
    const w2 = await mountSS([later]);
    expect(w2.find('.ss-expiry-soon').exists()).toBe(false);
    expect(w2.find('.ss-time--soon').exists()).toBe(false);
    w2.unmount();
  });

  it('没有最后活跃记录时显示「—」，不再挂一颗空圆点', async () => {
    const w = await mountSS([fakeSession(1, { lastSeenAt: null })]);
    expect(w.find('.ss-tr .mk-fresh').exists()).toBe(false);
    expect(w.find('.ss-tr').text()).toContain('—');
  });

  /* #8 回归：强制下线单个会话后，计数必须重取（不能只改本地行）。 */
  it('强制下线单个会话后计数立即重取', async () => {
    const base = Array.from({ length: 4 }, (_, i) => fakeSession(i + 1));
    const after = base.map((s) => (s.id === 'sess-2' ? { ...s, revokedAt: new Date().toISOString() } : s));
    h.getSessions
      .mockResolvedValueOnce({
        data: { data: { sessions: base, counts: countsOf(4), adminCounts: [{ adminId: 'admin-1', ...countsOf(4) }] } }
      })
      .mockResolvedValueOnce({
        data: { data: { sessions: after, counts: countsOf(3, 0, 1), adminCounts: [{ adminId: 'admin-1', ...countsOf(3, 0, 1) }] } }
      });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }]
    });
    await router.push('/admin/session-security');
    await router.isReady();
    const w = mount(SessionSecurity, { global: { plugins: [router] } });
    await flushPromises();
    await flushPromises();
    expect(pillCount(w, '活跃')).toBe('4');
    const revokeBtn = w.findAll('button').find((b) => b.text().trim() === '强制下线')!;
    await revokeBtn.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(pillCount(w, '活跃')).toBe('3');
    expect(pillCount(w, '已结束')).toBe('1');
    const acts = w.find('.ss-head-acts').text();
    expect(acts).toContain('清理全部历史（1）');
    expect(acts).toContain('下线我的其他设备（2）');
  });

  it('审计深链横幅保留，且默认展开该管理员的全部状态', async () => {
    const w = await mountSS(
      [
        fakeSession(1),
        fakeSession(2, { adminId: 'admin-2', revoked: true })
      ],
      { counts: countsOf(1, 0, 1) },
      '/admin/session-security?user=auditor'
    );
    const banner = w.find('.ss-deeplink');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain('清除筛选');
    expect(filterValue(w as never, '状态')).toBe('');
    expect(w.findAll('.ss-tr').length).toBe(1);
    expect(w.find('.ss-tr').text()).toContain('auditor');
    w.unmount();
  });
});

/* 2026-12-22 R16：安全设置三列时间走应用时区（x-server-timezone），不再用浏览器本地 getters。
   用户现场：总览/成本 UTC+8 是 08:41/08:43，安全设置 PST 浏览器却显示 16:42 且无标注。
   HEAD 已由 2f86f8d4c 修复；此回归锁死「PST 浏览器 + 应用时区 Asia/Shanghai」显示北京时刻并可见标注。 */
describe('SessionSecurity · 应用时区（R16 回归）', () => {
  it('PST 浏览器下仍按 Asia/Shanghai 显示登录/活跃/过期，并带可见时区标注', async () => {
    setServerTimeZone('Asia/Shanghai');
    try {
      // 相对 now 构造活跃会话，避免固定日期过期后把用例变成时间炸弹
      const now = Date.now();
      const issuedAt = new Date(now - 2 * 3600_000).toISOString();
      const lastSeenAt = new Date(now - 3600_000).toISOString();
      const expiresAt = new Date(now + 24 * 3600_000).toISOString();
      const s = { ...fakeSession(1), issuedAt, lastSeenAt, expiresAt };
      const w = await mountSS([s], { counts: countsOf(1) });
      const times = w.findAll('.ss-time').map((c) => c.text());
      expect(times[0]).toBe(formatAppDateTime(issuedAt));
      expect(times[1]).toBe(formatAppDateTime(lastSeenAt));
      expect(times[2]).toContain(formatAppDateTime(expiresAt));
      expect(w.find('.ss-time').attributes('title')).toBe(formatAppDateTime(issuedAt, { seconds: true }));
      expect(w.find('.ss-head-acts').text()).toContain('时间口径：北京时间（UTC+8）');
      // 关键回归：不能出现浏览器本地 PST 时刻
      const pstTime = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(new Date(issuedAt));
      expect(w.find('.ss-tr').text()).not.toContain(pstTime);
      w.unmount();
    } finally {
      resetServerTimeZoneForTest();
    }
  });
});
