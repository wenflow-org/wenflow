/**
 * Users 客户端分页（P2：37 行单页直排 → mk-pagination 统一分页器）测试：
 * 总数/页码展示 / 首屏 15 行 / 翻页整页切片 / 每页条数变更 / 筛选回第 1 页
 * （mock './live' 与 './store'，liveUsers 提供 37 行客户端全量数据）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import Users from '../Users.vue';
import { liveUsers } from '../live';
import { getDeletedUsers } from '@/api/adminApi';
import { chooseFilter, filterOption, filterOptions } from './filter-controls';
import { chooseMkSelect } from '@/components/mk/__tests__/mkSelect';

const { apiObject } = vi.hoisted(() => ({
  apiObject: (): Record<string, unknown> =>
    new Proxy({} as Record<string, unknown>, {
      get: (_t, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return vi.fn(async () => ({ data: {} }));
      }
    })
}));

function makeUser(i: number) {
  return {
    id: `u${i}`,
    name: `用户${i}`,
    email: `user${i}@example.com`,
    isAdmin: i === 1,
    isVirtualLearner: false,
    isTestAccount: false,
    lastLoginAt: '2026-08-13T10:00:00',
    createdAt: '2026-07-01T10:00:00',
    paths: 1,
    sessions: 2,
    xp: 100,
    currentLevel: 'L2'
  };
}

vi.mock('../live', async () => {
  const { ref } = await import('vue');
  return {
    liveUsers: ref([]),
    liveUsersTotal: ref(0),
    liveLoading: ref(false),
    liveFailures: ref<Record<string, string>>({}),
    registrationEnabled: ref<boolean | null>(null),
    liveCreateUser: vi.fn(async () => {}),
    liveDeleteUser: vi.fn(async () => {}),
    liveSetUserRole: vi.fn(async () => {}),
    loadLiveData: vi.fn(async () => {}),
    timeAgo: () => 'x',
    errMsg: (e: unknown) => String(e),
    totalPagesOf: (total: number, pageSize: number) => Math.max(1, Math.ceil(total / Math.max(1, pageSize)))
  };
});

vi.mock('../store', async () => {
  const { ref } = await import('vue');
  return {
    isLive: ref(true),
    intent: { agentFilter: '', statusFilter: '', quickAction: '' },
    openSubPage: vi.fn()
  };
});

vi.mock('@/api/adminApi', () => ({
  adminAuthApi: { getMe: vi.fn(async () => ({ data: { data: { id: '' } } })) },
  adminUsersApi: apiObject(),
  adminAuditApi: apiObject(),
  adminAgentsApi: apiObject(),
  adminDashboardApi: apiObject(),
  adminSkillsApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminVirtualLearnersApi: apiObject(),
  adminApiConfigApi: apiObject(),
  adminPromptOpsApi: apiObject(),
  adminAgentTopologyApi: apiObject(),
  adminPlatformSettingsApi: apiObject(),
  adminAnnouncementsApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminRuntimeDefinitionsApi: apiObject(),
  getDeletedUsers: vi.fn(async () => ({ data: { data: { users: [] } } })),
  restoreUser: vi.fn(async () => ({ data: {} }))
}));

function findBtn(wrapper: ReturnType<typeof mount>, text: string) {
  const b = wrapper.findAll('button').find((x) => x.text() === text);
  if (!b) throw new Error(`button not found: ${text}`);
  return b;
}

async function mountUsers() {
  const w = mount(Users);
  await flushPromises();
  return w;
}

describe('Users 客户端分页（mk-pagination）', () => {
  beforeEach(() => {
    liveUsers.value = Array.from({ length: 37 }, (_, i) => makeUser(i + 1));
    // 每页条数记忆是跨列表的全局偏好（Pagination 读 wf_page_size）：用例之间还原默认，
    // 否则上一用例选过的 50 会被下一用例的「默认 15」断言读到
    localStorage.removeItem('wf_page_size');
  });

  it('37 行 → 总数展示「共 37 个账号」+ 第 1 / 3 页 + 首屏 15 行', async () => {
    const w = await mountUsers();
    await nextTick();
    // 分页器数的是人不是条：unit="个账号"
    expect(w.text()).toContain('共 37 个账号');
    expect(w.text()).toContain('第 1 / 3 页');
    expect(w.findAll('tbody tr')).toHaveLength(15);
    expect(w.text()).toContain('用户1');
    expect(w.text()).not.toContain('用户16');
  });

  /* 2026-12-06 数据复查：本页「共 N 个账号」含测试/审计账号、不含虚拟学习者，
     平台总览「总用户」只算真实账号——两个数同屏看像打架，范围要写在数旁边。
     2026-12-09 文案降噪：这句口径从分页器可见行收进「账号总数」卡的 title
     （悬停 / 读屏可达），屏上不再多一行解释。 */
  it('账号范围口径可达：落在「账号总数」卡 title，分页器不再常驻一句', async () => {
    const w = await mountUsers();
    await nextTick();
    expect(w.find('.pagination-note').exists()).toBe(false);
    const totalKpi = w.findAll('.mk-kpi').find((k) => k.text().includes('账号总数'));
    expect(totalKpi?.attributes('title')).toContain('不含虚拟学习者');
    w.unmount();
  });

  /* 2026-12-07：总览的活跃读数提示语要引用本页「近 7 天活跃」，但它原先只在下拉选项的
     文案里（下拉收起时看不见），当时在卡头补了一枚 meta 读数。
     2026-12-09 用户「上方加一个 KPI 面板」：该读数升为页级 KPI 卡（可点即筛），
     卡头那枚重复的 meta 撤掉——同屏两处同一数字属重复入口。谓词不变：
     recentLogin(lastLoginAt)，与「视图 → 近 7 天活跃（N）」、下拉选项同一分母。 */
  it('近 7 天活跃读数在页级 KPI 卡（与下拉选项同谓词，可点即筛）', async () => {
    liveUsers.value = [
      { ...makeUser(1), lastLoginAt: new Date(Date.now() - 86400000).toISOString() },
      { ...makeUser(2), lastLoginAt: '2026-01-01T10:00:00.000Z' }
    ] as unknown as typeof liveUsers.value;
    const w = await mountUsers();
    await nextTick();
    const card = w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text().trim() === '近 7 天活跃');
    expect(card).toBeTruthy();
    expect(card!.find('.mk-kpi__num').text()).toBe('1 · 按登录');
    expect(card!.attributes('title')).toContain('按最后登录时间');
    // 卡头不再留同数字的 meta（KPI 带已是唯一可见处）
    expect(w.findAll('.mk-card__meta').some((n) => n.text().includes('近 7 天活跃'))).toBe(false);
    // 点卡即筛，再点取消
    await card!.trigger('click');
    await nextTick();
    expect(w.findAll('tbody tr')).toHaveLength(1);
    const activeCard = () => w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text().trim() === '近 7 天活跃')!;
    expect(activeCard().classes()).toContain('ul-kpi--on');
    await activeCard().trigger('click');
    await nextTick();
    expect(w.findAll('tbody tr')).toHaveLength(2);
    w.unmount();
  });

  /** 2026-11-08 用户走查：勾选列 ☐ 默认常驻（取代「默认隐藏 + 卡头批量操作按钮」）。
   *  首访即有全选与行内勾选、无「批量操作」按钮、已选 0 时底栏不挂出。 */
  it('选择框列默认常驻：首访即有全选与行内勾选，卡头不再有「批量操作」按钮', async () => {
    localStorage.removeItem('wf_users_hidden_cols_v6');
    const w = await mountUsers();
    await nextTick();
    expect(w.find('thead input[type="checkbox"][aria-label="全选当前页"]').exists()).toBe(true);
    expect(w.findAll('tbody input[type="checkbox"]')).toHaveLength(15);
    // 已选 0：底栏不挂出
    expect(w.find('.mk-batchbar').exists()).toBe(false);
    // 卡头无「批量操作」模式按钮
    expect(w.findAll('.mk-card__head-right button').some((b) => b.text() === '批量操作')).toBe(false);

    // 勾选一行 → 底部命令栏挂出；取消选择即收起
    await w.findAll<HTMLInputElement>('tbody input[type="checkbox"]')[0].setValue(true);
    await nextTick();
    expect(w.find('.mk-batchbar').exists()).toBe(true);
    expect(w.text()).toContain('已选 1 项');
    const cancel = w.findAll('.mk-batchbar button').find((b) => b.text() === '取消选择')!;
    await cancel.trigger('click');
    await nextTick();
    expect(w.find('.mk-batchbar').exists()).toBe(false);

    // 勾选列仍可在「列」菜单收起
    await w.find('.mk-cols__trigger').trigger('click');
    await nextTick();
    const labels = w.findAll('.mk-cols__item label, .mk-cols__item').map((x) => x.text());
    expect(labels.some((t) => t.includes('选择框'))).toBe(true);
    w.unmount();
  });

  /* 2026-11-30：表头全选不能再把「测试账号 / 自己」当成不存在——
     当前页 6 行只勾 4 行时，全选框必须半选（—），不能继续是 ✓。 */
  it('表头全选按当前页所有可见行判断：有不可勾选行时显示半选', async () => {
    liveUsers.value = [
      { ...makeUser(1), isTestAccount: false },
      { ...makeUser(2), isTestAccount: false },
      { ...makeUser(3), isTestAccount: true, name: 'uitest01', email: 'uitest01@example.com' },
    ];
    const w = await mountUsers();
    await nextTick();
    const header = w.find<HTMLInputElement>('thead input[type="checkbox"][aria-label="全选当前页"]');
    expect(header.element.indeterminate).toBe(false);

    await header.trigger('change');
    await nextTick();
    // 只勾中两条真实账号；测试账号不可勾选，全选框停在半选
    expect(w.text()).toContain('已选 2 项');
    expect(header.element.checked).toBe(false);
    expect(header.element.indeterminate).toBe(true);
    w.unmount();
  });

  /** 2026-10-26：这页唯一的处置动作（改昵称 / 邮箱 / 角色、重置密码）从 ⋯ 菜单提到操作列。
   *  2026-11-10 用户「三个点没必要单独做一个删除」：⋯ 撤除，「删除」与「编辑」并排露在行内。 */
  it('操作列只有「编辑」+「删除」两颗行内动作，不再有 ⋯ 菜单', async () => {
    localStorage.removeItem('wf_users_hidden_cols_v5');
    const w = await mountUsers();
    await nextTick();
    const firstRow = w.findAll('tbody tr')[0];
    const rowBtns = firstRow.findAll('.mk-actions .mk-link');
    expect(rowBtns.map((b) => b.text())).toEqual(['编辑', '删除']);
    expect(rowBtns[1].classes(), '删除按破坏性动作着色').toContain('mk-link--danger');
    // 行点击本来就是详情，操作列不再重复一颗「详情」
    expect(rowBtns.some((b) => b.text() === '详情')).toBe(false);
    // ⋯ 及其浮层整块退役
    expect(firstRow.find('.mk-menu__btn').exists()).toBe(false);
    expect(w.find('.mk-menu__pop').exists()).toBe(false);
    w.unmount();
  });

  it('翻页：第 2 页整页切片（第 16-30 行，无第 1 页残留）', async () => {
    const w = await mountUsers();
    await findBtn(w, '下一页').trigger('click');
    await nextTick();
    expect(w.text()).toContain('第 2 / 3 页');
    expect(w.findAll('tbody tr')).toHaveLength(15);
    const rows = w.findAll('tbody tr');
    expect(rows[0].text()).toContain('用户16');
    // 第 1 页行（用户1-15）不残留：邮箱唯一可精确判定
    expect(w.text()).not.toContain('user1@example.com');
    expect(w.text()).not.toContain('user15@example.com');
    expect(w.text()).not.toContain('用户31');
  });

  it('末页：第 3 页只含剩余 7 行（37 = 15×2 + 7）', async () => {
    const w = await mountUsers();
    await findBtn(w, '下一页').trigger('click');
    await nextTick();
    await findBtn(w, '下一页').trigger('click');
    await nextTick();
    expect(w.text()).toContain('第 3 / 3 页');
    expect(w.findAll('tbody tr')).toHaveLength(7);
    expect(w.text()).toContain('用户31');
  });

  it('每页条数 50 → 单页展示全部 37 行', async () => {
    const w = await mountUsers();
    await chooseMkSelect(w as never, '每页条数', '50');
    await nextTick();
    expect(w.text()).toContain('第 1 / 1 页');
    expect(w.findAll('tbody tr')).toHaveLength(37);
  });

  it('关键词筛选：结果缩到 1 页且页码回 1', async () => {
    const w = await mountUsers();
    await findBtn(w, '下一页').trigger('click');
    await nextTick();
    expect(w.text()).toContain('第 2 / 3 页');
    await w.find<HTMLInputElement>('.mk-filter__input').setValue('用户36');
    await nextTick();
    expect(w.text()).toContain('第 1 / 1 页');
    expect(w.findAll('tbody tr')).toHaveLength(1);
    expect(w.text()).toContain('用户36');
  });

  it('筛选强化：pill 计数 + 搜索清空 ×（卡头不再出「清除筛选」）', async () => {
    const w = await mountUsers();
    // pill 计数（2026-10-11 全站统一判例）：筛选 pill 一律显命中数，唯「全部」不显（总数单源=分页器）；
    // 「30 分钟在线」已随宿主 KPI 换窗为「近 7 天活跃」
    /* 2026-10-27 表头统一：单选维度改为带标签的胶囊下拉，计数进入 option 文案；
       「全部」仍不显计数（总数单源=分页器）。 */
    const opts = filterOptions(w as never, '视图');
    expect(opts.find((t) => t.startsWith('全部'))).toBe('全部用户');
    expect(opts.find((t) => t.startsWith('管理员'))).toMatch(/^管理员（\d+）$/);
    expect(opts.find((t) => t.startsWith('近 7 天活跃'))).toMatch(/^近 7 天活跃（\d+）$/);
    // 计数在用户数据到达后才进入 option（CI 时序下先渲染下拉、count 后至 → 竞态）——waitFor 轮询
    await vi.waitFor(() => expect(filterOption(w as never, '视图', '普通用户').text()).toBe('普通用户（36）'));
    // 2026-10-17 用户拍板：本页只有 pill（单选）与搜索，二者各自有「全部」与搜索框 ✕，
    // 卡头「清除筛选」是第三个重复入口，已退役
    expect(w.find('.mk-search__clear').exists()).toBe(false);
    expect(w.findAll('button').some((b) => b.text() === '清除筛选')).toBe(false);
    // 输入关键词 → 只出现清空 ×，仍不再出「清除筛选」
    const input = w.find<HTMLInputElement>('.mk-filter__input');
    await input.setValue('用户36');
    await nextTick();
    expect(w.find('.mk-search__clear').exists()).toBe(true);
    expect(w.findAll('button').some((b) => b.text() === '清除筛选')).toBe(false);
    // 点清空 × → 关键词清空，× 消失
    await w.find('.mk-search__clear').trigger('click');
    await nextTick();
    expect((input.element as HTMLInputElement).value).toBe('');
    expect(w.find('.mk-search__clear').exists()).toBe(false);
  });
});

describe('Users 角色 / 活跃 pill：计数与筛选同谓词（2026-10-11 走查）', () => {
  /* 走查实测缺陷：计数取真实域（realActive）而筛选取全量行——含测试档下
     「管理员」badge 0 却点出 1 行测试管理员、「近 7 天活跃」badge 0 却点出 3 行。
     本组用例把两套分母钉在同一谓词上：badge 数字必须等于点开后的行数。 */
  const recent = () => new Date(Date.now() - 86400000).toISOString();
  const old = '2026-01-01T10:00:00.000Z';

  function mixedRows() {
    return [
      { ...makeUser(1), isAdmin: true, lastLoginAt: recent() }, // 真实 · 管理员 · 7 天内登录
      { ...makeUser(2), isAdmin: false, lastLoginAt: old }, // 真实 · 普通用户 · 久未登录
      { ...makeUser(3), isTestAccount: true, isAdmin: true, lastLoginAt: recent() } // 测试管理员 · 近 7 天
      /* 虚拟学习者不进账号列表（2026-10-21 拍板：它在自己的域），夹具也不再含虚拟行 */
    ];
  }

  function pillOf(w: ReturnType<typeof mount>, label: string) {
    return filterOption(w as never, '视图', label);
  }

  async function badgeOf(w: ReturnType<typeof mount>, label: string) {
    const opt = pillOf(w, label);
    await vi.waitFor(() => expect(opt.text()).toMatch(/（\d+）$/));
    return opt.text().match(/（(\d+)）$/)?.[1] ?? '';
  }

  beforeEach(() => {
    liveUsers.value = mixedRows();
  });

  it('管理员：badge 与点开行数相等（测试管理员也计入——测试只是备注）', async () => {
    const w = await mountUsers();
    expect(await badgeOf(w, '管理员')).toBe('2');
    await chooseFilter(w as never, '视图', '管理员');
    await nextTick();
    const rows = w.findAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.text()).join(' ')).toContain('用户1');
    expect(rows.map((r) => r.text()).join(' ')).toContain('用户3');
    w.unmount();
  });

  it('近 7 天活跃：badge 与点开行数相等（测试账号照常计入）', async () => {
    const w = await mountUsers();
    expect(await badgeOf(w, '近 7 天活跃')).toBe('2');
    await chooseFilter(w as never, '视图', '近 7 天活跃');
    await nextTick();
    const rows = w.findAll('tbody tr');
    expect(rows).toHaveLength(2);
    w.unmount();
  });

  it('全部：测试账号照常列出并在行内标「测试」备注', async () => {
    const w = await mountUsers();
    await nextTick();
    expect(w.findAll('tbody tr')).toHaveLength(3);
    expect(await badgeOf(w, '管理员')).toBe('2');
    // 测试行带备注徽章（不是视角、不是独立分档）
    const testRow = w.findAll('tbody tr').find((r) => r.text().includes('用户3'));
    expect(testRow!.find('.mk-badge').text()).toContain('测试');
    w.unmount();
  });

  /* 2026-10-21 拍板「没有测试，测试只是备注」：角色/活跃 pill 只看该轴本身，
     计数与筛选同一谓词（测试账号也计入）。 */
  it('角色/活跃 pill 计数与筛选同谓词（不再叠加身份域）', async () => {
    const w = await mountUsers();
    await nextTick();
    const labels = filterOptions(w as never, '视图');
    expect(labels.some((t) => t.includes('全部'))).toBe(true);
    expect(labels.some((t) => t.includes('管理员'))).toBe(true);
    expect(labels.some((t) => t.includes('普通用户'))).toBe(true);
    expect(labels.some((t) => t.includes('近 7 天活跃'))).toBe(true);
    w.unmount();
  });

  /* 2026-10-26：宿主页撤掉 4 张 KPI 卡后，「从未登录」「近 7 日新增」必须能筛——
     看到「从未登录 3」却无处点，是这页原本最大的断点。 */
  it('「从未登录」「近 7 日新增」是 pill 且计数与筛选同谓词', async () => {
    liveUsers.value = [
      { ...makeUser(1), lastLoginAt: null },
      { ...makeUser(2), lastLoginAt: recent() }
    ] as unknown as typeof liveUsers.value;
    const w = await mountUsers();
    expect(await badgeOf(w, '从未登录')).toBe('1'); // 用户1（lastLoginAt 为空）
    await chooseFilter(w as never, '视图', '从未登录');
    await nextTick();
    let rows = w.findAll('tbody tr');
    expect(rows).toHaveLength(1);
    expect(rows[0].text()).toContain('用户1');

    await chooseFilter(w as never, '视图', '全部');
    await nextTick();
    // 夹具的 createdAt 都在 7 天外
    expect(await badgeOf(w, '近 7 日新增')).toBe('0');
    liveUsers.value = [
      { ...makeUser(1), createdAt: new Date(Date.now() - 86400000).toISOString() },
      { ...makeUser(2), createdAt: '2026-01-01T10:00:00.000Z' }
    ] as unknown as typeof liveUsers.value;
    await nextTick();
    await vi.waitFor(() => expect(pillOf(w, '近 7 日新增').text()).toBe('近 7 日新增（1）'));
    await chooseFilter(w as never, '视图', '近 7 日新增');
    await nextTick();
    rows = w.findAll('tbody tr');
    expect(rows).toHaveLength(1);
    expect(rows[0].text()).toContain('用户1');
    w.unmount();
  });
});

describe('Users 已删除视图：后端分页', () => {
  const deleted = (i: number) => ({
    id: `d${i}`, name: `已删${i}`, email: `d${i}@example.com`, isAdmin: false,
    createdAt: '2026-07-01T10:00:00', lastLoginAt: null, deletedAt: '2026-09-01T10:00:00',
    xp: 0, currentLevel: 'L1', _count: { learning_paths: 0, teaching_sessions: 0 }
  });

  beforeEach(() => {
    liveUsers.value = [makeUser(1)];
    localStorage.removeItem('wf_page_size');
    (getDeletedUsers as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { data: { users: Array.from({ length: 15 }, (_, i) => deleted(i + 1)), pagination: { total: 120, page: 1, limit: 15 } } }
    });
  });

  it('计数取后端真总数；翻页带 page/limit 回后端（不再「50+」死窗）', async () => {
    const w = await mountUsers();
    await chooseFilter(w as never, '视图', '已删除');
    await flushPromises();
    // 计数是真总数，不是「50+」
    await vi.waitFor(() => expect(filterOption(w as never, '视图', '已删除').text()).toBe('已删除（120）'));
    expect(w.text()).toContain('共 120 个账号');
    expect(w.text()).toContain('第 1 / 8 页');
    expect(w.findAll('tbody tr')).toHaveLength(15);
    expect(getDeletedUsers).toHaveBeenLastCalledWith({ page: 1, limit: 15, search: undefined });

    await findBtn(w, '下一页').trigger('click');
    await flushPromises();
    expect(getDeletedUsers).toHaveBeenLastCalledWith({ page: 2, limit: 15, search: undefined });
    w.unmount();
  });
});
