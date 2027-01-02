/**
 * OpsContent「学习路径」重设计回归（2026-09-05）：
 * 与教学会话/目标对话 tab 同族——状态条为路径自身统计、状态筛选唯一入口 = 表格卡内贴表分布条
 * （2026-10-04 晚：pills 与构成带退役，分段/图例可点下钻）、无独立场景 KPI 大卡、
 * 无学科列（subject 实为长目标文本，改目标摘要单行省略）。
 * 断言 = 视觉骨架（结构类），浏览器人工复核负责像素级细节。
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import OpsContent from '../OpsContent.vue';
import Confirm from '../Confirm.vue';
import { intent, subPage, closeSubPage } from '../store';
import { toast } from '@/utils/toast';
import { chooseFilter, filterOption, filterOptions } from './filter-controls';

const mkPath = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: `路径${id}`,
  subject: '这是一段很长的学习目标描述，用来验证单行省略的显示效果是否正常 work',
  status: 'active',
  difficulty: 'beginner',
  estimatedHours: 6,
  totalMilestones: 4,
  completedMilestones: 1,
  aiGenerated: true,
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: new Date().toISOString(),
  deadline: null,
  user: { id: 'u1', name: '张三', email: 'zs@wenflow.local', isVirtualLearner: false },
  milestoneStatuses: ['completed', 'in_progress', 'todo', 'todo'],
  milestoneCount: 4,
  ...over,
});

const listMock = vi.hoisted(() => vi.fn());
const statsMock = vi.hoisted(() => vi.fn());
const retryMock = vi.hoisted(() =>
  vi.fn(async (): Promise<{ data: { success: boolean; data?: { success: boolean; retryType?: string; runId?: string; error?: string }; error?: string } }> => ({
    data: { success: true, data: { success: true, retryType: 'core', runId: 'pgr_1' } },
  }))
);

vi.mock('@/api/adminApi', () => ({
  adminLearningContentApi: {
    listPaths: listMock,
    getStats: statsMock,
    getPathDetail: vi.fn(async () => ({ data: { data: { title: 'x', subject: '另一主题', milestones: [] } } })),
    archivePath: vi.fn(async () => ({ data: {} })),
    restorePath: vi.fn(async () => ({ data: {} })),
    deletePath: vi.fn(async () => ({ data: {} })),
    retryGeneration: retryMock,
  },
  adminTeachingSessionsApi: { list: vi.fn(async () => ({ data: {} })) },
  adminGoalConversationsApi: { list: vi.fn(async () => ({ data: {} })), getStats: vi.fn(async () => ({ data: {} })) },
  adminAnnouncementsApi: { list: vi.fn(async () => ({ data: {} })) },
  clearAdminSession: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => true),
}));

vi.mock('../live', async () => {
  const { ref } = await import('vue');
  return {
    isLive: { value: true },
    // 2026-10-04 整组统一口径：includeTest 升为共享 ref（须真 ref 才能驱动 computed/watch）
    liveIncludeVirtual: ref(false),
    liveSetIncludeVirtual: vi.fn(),
    // 顶栏刷新广播（页面 watch 它重拉列表与统计）
    liveRefreshSeq: ref(0),
    timeAgo: (v: string) => v,
    errMsg: (e: unknown) => (e instanceof Error ? e.message : String(e)),
    shortId: (id: string, h: number, t: number) => (id ? `${id.slice(0, h)}…${id.slice(-t)}` : id),
    isPageCacheFresh: () => false,
    markPageFetched: () => {},
    // Pagination.vue 从 ../live 导入 totalPagesOf；翻页器改为常驻后本 mock 首次被真实消费
    totalPagesOf: (total: number, pageSize: number) => Math.max(1, Math.ceil(total / Math.max(1, pageSize))),
  };
});

const rows = [
  mkPath('lp_a', { lastActivityAt: '2026-09-03T00:00:00Z', user: { id: 'u2', name: '虚拟生', email: 'v@wenflow.local', isVirtualLearner: true } }),
  mkPath('lp_b', { lastActivityAt: '2026-09-02T00:00:00Z', status: 'completed', subject: '完成的目标摘要' }),
  mkPath('lp_c', { lastActivityAt: '2026-09-01T00:00:00Z', status: 'failed', subject: '失败路径摘要' }),
];

function mockOk() {
  listMock.mockResolvedValue({ data: { data: { paths: rows, pagination: { total: rows.length, page: 1, limit: 100 } } } });
  statsMock.mockResolvedValue({ data: { data: { total: rows.length, byStatus: { active: 1, completed: 1, failed: 1 }, bySubject: [], totalMilestones: 9, totalTasks: 24 } } });
}

beforeEach(() => {
  intent.scene = 'overview';
  intent.statusFilter = '';
  intent.tab = '';
  localStorage.removeItem('wf_ops_content_sort');
  mockOk();
});
afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
  closeSubPage();
  localStorage.removeItem('wf_ops_content_sort');
});

describe('OpsContent 学习路径 tab 重设计骨架', () => {
  it('embedded：无状态条（宿主承载）；上报链已退役不发射；卡头含状态 pills + 复合快筛 + 搜索 + 列显隐；表头无学科列', async () => {
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();

    // embedded 不渲染自己的状态条（合并宿主「学习会话」状态条承载域计数）
    expect(w.find('.mk-status').exists()).toBe(false);
    // count/stats 上报链已随合并宿主退役（2026-10-02 撤 KPI 栅格时一并清除），不再发射
    expect(w.emitted('count')).toBeUndefined();
    expect(w.emitted('stats')).toBeUndefined();

    // 独立页同样无 KPI 卡（2026-10-02 用户拍板：状态条已单源承载 总数/里程碑/任务/已下线）
    expect(w.find('.mk-kpi').exists()).toBe(false);

    // 状态筛选 = 卡头胶囊下拉（2026-10-17 分布带退役后迁回；2026-10-27 单选维度
    // 统一为 MkPillSelect，档位在 listbox 里而不是一排 pill）；
    // 「停滞」快筛 2026-10-22 退役（判据是活跃时钟不是生成状态，真实路径的救援动作无效）
    const statusOptions = filterOptions(w as never, '状态');
    expect(statusOptions.some((t) => t.includes('停滞'))).toBe(false);
    for (const statusWord of ['全部', '学习中', '已完成', '生成失败', '已下线']) {
      expect(statusOptions.some((t) => t.includes(statusWord))).toBe(true);
    }
    expect(w.find('.mk-distband').exists()).toBe(false);

    // 右侧组件（2026-10-04 整组统一：口径开关上收页头，embedded 页头隐藏 → 卡头无 ds-toggle）
    expect(w.find('.mk-card__head input.mk-filter__input').exists()).toBe(true);
    expect(w.find('.ds-toggle').exists()).toBe(false);
    expect(w.find('.mk-cols').exists()).toBe(true);
    // 卡头 meta 只留分页器没有的事实（截断窗口）；口径不再复读（2026-10-19 用户走查
    // 「这个小文案不要」：真实/测试由页头开关自明，embedded 态宿主页头承载）
    expect(w.text()).not.toContain('（真实）');
    expect(w.find('.mk-card--fill .mk-card__meta').exists()).toBe(false);

    // 表头：路径/用户/状态/进度/更新/操作——「主题」独立列已退役（P2-6 2026-10-04 全站评审：
    // 91% 行与路径列同文），subject≠title 时作路径列副行
    const ths = w.findAll('thead th').map((t) => t.text());
    expect(ths).toContain('路径');
    expect(ths).not.toContain('主题');
    expect(ths).toContain('学习者');
    expect(ths).toContain('状态');
    expect(ths).toContain('进度');
    expect(ths).toContain('操作');
    // fixture 的 subject 与 title 不同 → 路径列出现主题副行（首行 = lp_a 的长目标文本）
    const pathCell = w.findAll('tbody td')[0];
    expect(pathCell.text()).toContain('这是一段很长的学习目标描述');

    // 虚拟行不再挂逐行徽章（右上角视角开关已表达身份域）；头像 tone 仍按身份着色
    expect(w.find('.oc-tags').exists()).toBe(false);
    expect(w.find('.mk-badge--virtual').exists()).toBe(false);

    w.unmount();
  });

  it('卡头状态下拉 = 状态筛选；选回「全部」恢复；目标摘要列单行省略类存在', async () => {
    const w = mount(OpsContent);
    await flushPromises();
    await nextTick();
    expect(w.findAll('tbody tr').length).toBe(3);

    // 选「已完成」→ 1 行；选回「全部」恢复 3 行
    await chooseFilter(w as never, '状态', '已完成');
    await nextTick();
    expect(w.findAll('tbody tr').length).toBe(1);
    expect(w.find('tbody').text()).toContain('完成的目标摘要');
    await chooseFilter(w as never, '状态', '全部');
    await nextTick();
    expect(w.findAll('tbody tr').length).toBe(3);

    // 摘要列带省略样式（2026-10-03 方言收敛：oc-subject 私有类退役 → 共享 mk-cell-text）
    expect(w.find('.mk-cell-text').exists()).toBe(true);

    w.unmount();
  });

  it('初始预筛：failed（工作台深链）状态下 failed 行可见', async () => {
    const w = mount(OpsContent, { props: { embedded: true, initialStatus: 'failed' } });
    await flushPromises();
    await nextTick();
    expect(w.findAll('tbody tr').length).toBe(1);
    expect(w.find('tbody').text()).toContain('失败路径摘要');
    w.unmount();
  });

  /** 2026-11-30：难度列整体撤除（存量多为未知、不改变运营动作）；
   *  时长仍保留在列菜单里，默认收起。 */
  it('难度不再成列；时长默认收起、从列菜单可打开；列表副行不夹带属性', async () => {
    listMock.mockResolvedValue({
      data: {
        data: {
          paths: [
            mkPath('lp_d1', { difficulty: 'intermediate', estimatedHours: 21, lastActivityAt: '2026-09-03T00:00:00Z' }),
            mkPath('lp_d2', { difficulty: 'unknown', estimatedHours: null, lastActivityAt: '2026-09-02T00:00:00Z' }),
            mkPath('lp_d3', { difficulty: '能把 pandas 跑起来但缺失值处理不熟', estimatedHours: 9, lastActivityAt: '2026-09-01T00:00:00Z' }),
          ],
          pagination: { total: 3, page: 1, limit: 100 },
        },
      },
    });
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();

    const ths = w.findAll('thead th').map((t) => t.text());
    expect(ths).not.toContain('难度');
    expect(ths).not.toContain('预计时长');
    expect(ths).not.toContain('主题');
    /* 教学组列序统一（2026-10-16）：主体列（路径）→ 用户 → 状态 → 过程（时长、进度）→ 时间（更新）→ 操作。 */
    expect(ths.slice(0, 5)).toEqual(['路径', '学习者', '状态', '进度', '最近活动']);
    expect(ths.at(-1)).toBe('操作');

    // 路径列副行 = 主题（仅 subject≠title 时；P2-6），不夹带难度/时长；
    // 2026-10-23 走查后内部短 ID 也撤了（截断后不可读、也不可复制）
    const subs = w.findAll('tbody tr td:first-child .mk-cell-sub').map((s) => s.text());
    expect(subs.every((s) => !/入门|进阶|高阶|~?\d+h/.test(s))).toBe(true);
    expect(subs[0]).toContain('这是一段很长的学习目标描述');
    expect(subs.join(' ')).not.toContain('lp_');

    // 难度不只在表头消失，也不再出现在「列」菜单里（避免死开关）
    const colsBtn = w.find('.mk-cols__trigger');
    if (!w.find('.mk-cols__menu').exists()) await colsBtn.trigger('click');
    expect(w.findAll('.mk-cols__item').map((l) => l.text())).not.toContain('难度');
    const hoursItem = w.findAll('.mk-cols__item').find((l) => l.text().includes('预计时长'))!;
    await hoursItem.find('input').setValue(true);
    await nextTick();

    // 时长：有值带 ~，无值给 —
    expect(w.findAll('tbody tr').map((tr) => tr.findAll('td')[3].text())).toEqual(['~21h', '—', '~9h']);
    /* 2026-11-09 用户走查（图 2）：短指标列改左对齐——表头与数据同一条垂直基准线，
       原先表头在最左、数字在最右，中间一整列空白，数字又紧贴右邻「进度」。 */
    const hoursTh = w.findAll('thead th').find((t) => t.text() === '预计时长')!;
    expect(hoursTh.classes()).not.toContain('mk-th--right');
    expect(hoursTh.classes()).not.toContain('mk-num');
    expect(w.findAll('tbody tr')[0].findAll('td')[3].classes()).not.toContain('mk-num');

    w.unmount();
  });

  /* 2026-11-29 五张列表统一：首列主体标识（路径）锁定，用户列等其余维度自由勾选。 */
  it('列设置：路径列锁定，学习者列可自由勾选', async () => {
    localStorage.removeItem('wf_paths_hidden_cols_v2');
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();
    await w.find('.mk-cols__trigger').trigger('click');

    const path = w.findAll('.mk-cols__item').find((l) => l.text().includes('路径'))!;
    expect(path.classes()).toContain('mk-cols__item--locked');
    expect((path.find('input').element as HTMLInputElement).checked).toBe(true);
    expect(path.find('input').attributes('disabled')).toBeDefined();

    const user = w.findAll('.mk-cols__item').find((l) => l.text().includes('学习者'))!;
    expect(user.classes()).not.toContain('mk-cols__item--locked');
    await user.find('input').setValue(false);
    await nextTick();
    expect(w.findAll('thead th').map((t) => t.text())).not.toContain('学习者');
    w.unmount();
    localStorage.removeItem('wf_paths_hidden_cols_v2');
  });

  /** 原型对齐（2026-10-01）：行点击 open-path 进 PathDetail 二级页（抽屉退役，
   *  与教学会话行点击进座舱 / UserDetail/LearnerDetail 同一交互习惯）。
   *  2026-10-27 操作列统一：非失败行一级动作=详情（与行点击同一落点），
   *  失败行一级动作=重试生成、详情收进 ⋯。 */
  it('行点击 / Enter → 路径详情二级页（subPage=path）；操作列一级动作按行状态统一', async () => {
    closeSubPage();
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();

    // 行点击（原型 tr data-action="open-path" → renderPathDetail）
    await w.find('tbody tr').trigger('click');
    await nextTick();
    expect(subPage.value).toMatchObject({ view: 'path', id: 'lp_a' });
    // 不再渲染抽屉（结构详情整体退役）
    expect(document.body.querySelector('.mk-drawer')).toBeNull();
    // 非失败行一级动作 = 详情（文字链，全站统一控制档）
    expect(w.find('tbody tr .mk-actions > .mk-link').text()).toBe('详情');
    expect(w.find('tbody tr .mk-actions .mk-btn').exists()).toBe(false);

    // Enter 键盘可达（同 gc-row/ts-row 判例）
    closeSubPage();
    await w.find('tbody tr').trigger('keydown.enter');
    await nextTick();
    expect(subPage.value).toMatchObject({ view: 'path', id: 'lp_a' });

    closeSubPage();
    w.unmount();
  });

  it('用户格姓名 → 学习者详情（subPage=learner）；不触发整行进路径详情', async () => {
    closeSubPage();
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();

    // 行序随状态/时间排序变，按姓名定位「张三」那一行（user u1）
    const row = w.findAll('tbody tr').find((tr) => tr.find('.mk-learner-cell__name--link').exists() && tr.find('.mk-learner-cell__name--link').text() === '张三');
    expect(row).toBeTruthy();
    const nameBtn = row!.find('.mk-learner-cell__name--link');
    await nameBtn.trigger('click');
    await nextTick();
    expect(subPage.value).toMatchObject({ view: 'learner', id: 'u1' });

    closeSubPage();
    w.unmount();
  });

  /** P1#9 + P2 顺手（2026-10-02）：口径标注 / 进度条三态 / 失败行入口 / 失败严重度对齐 OpsHub */
  it('口径标注 + 三态 + 失败行入口：状态 pills 带全平台计数；进度条仅 completed 绿、进行中 100% 也不绿；失败行「去详情」；状态条已退役', async () => {
    listMock.mockResolvedValue({
      data: {
        data: {
          paths: [
            mkPath('lp_ok', { status: 'completed', completedMilestones: 4, lastActivityAt: '2026-09-03T00:00:00Z' }),
            mkPath('lp_run', { status: 'active', totalTasks: 11, completedTasks: 11, completedMilestones: 4, lastActivityAt: '2026-09-02T00:00:00Z' }),
            mkPath('lp_fail', { status: 'failed', lastActivityAt: '2026-09-01T00:00:00Z' }),
          ],
          pagination: { total: 3, page: 1, limit: 100 },
        },
      },
    });
    const w = mount(OpsContent);
    await flushPromises();
    await nextTick();

    // 分布带已退役（2026-10-17）：状态筛选回到卡头 pills，计数取 stats 全平台 byStatus
    expect(w.find('.oc-distband').exists()).toBe(false);
    expect(w.find('.mk-distband').exists()).toBe(false);
    const opt = (label: string) => filterOption(w as never, '状态', label).text();
    expect(opt('学习中')).toBe('学习中（1）');
    expect(opt('已完成')).toBe('已完成（1）');
    expect(opt('生成失败')).toBe('生成失败（1）');
    expect(opt('全部')).toBe('全部');

    // 进度条三态：completed = 绿（ok）/ 进行中（即便 100%）= 默认中性 / 失败 = 红（bad）
    const tones = w.findAll('tbody .mk-minibar__fill').map((el) => el.attributes('data-tone') || '');
    expect(tones).toEqual(['ok', '', 'bad']);
    // 两行进度：上行条+百分比，下行「N/M 课 · 阶段 X/Y」；
    // lp_run 已 11/11 课但状态仍是学习中 → 条满但不绿，读数写清课与阶段
    const runRow = w.findAll('tbody tr').find((r) => r.text().includes('路径lp_run'))!;
    const progressCell = runRow.find('.oc-c-progress');
    expect(progressCell.find('.oc-progress__num').text()).toBe('100%');
    expect(progressCell.find('.oc-progress__count').text()).toBe('11/11 课 · 阶段 4/4');
    expect(progressCell.find('.mk-minibar__fill').attributes('data-tone')).toBe('');

    // 操作列（2026-10-27 统一）：一级动作是文字链（失败行=重试生成，其它行=详情）；
    // 下线/恢复/删除仍在 ⋯ 菜单；失败行的「详情」也收进菜单，一级位只留最该做的动作。
    const failRow = w.findAll('tbody tr').find((r) => r.text().includes('路径lp_fail'))!;
    const failPrimary = failRow.find('.mk-actions > .mk-link');
    expect(failPrimary.text()).toBe('重试生成');
    expect(failRow.find('.mk-actions .mk-btn').exists()).toBe(false);
    await failRow.find('.mk-menu__btn').trigger('click');
    await nextTick();
    const menuItems = failRow.findAll('.mk-menu__pop .mk-menu__item').map((b) => b.text());
    expect(menuItems).toContain('详情');
    expect(menuItems).not.toContain('重试生成');
    expect(menuItems).toContain('下线');
    // 非失败行的一级动作是「详情」，没有重试
    const okRow = w.findAll('tbody tr').find((r) => r.text().includes('路径lp_ok'))!;
    expect(okRow.find('.mk-actions > .mk-link').text()).toBe('详情');
    expect(okRow.findAll('.mk-actions > .mk-link').map((b) => b.text())).not.toContain('重试生成');

    // 状态条已退役（2026-10-04）：总量读数迁 MkKpi 卡带
    expect(w.find('.mk-status').exists()).toBe(false);
    expect(w.find('.mk-kpi-grid').exists()).toBe(true);
    // 2026-10-26 用户走查「kpi 就一个，不太好看」：单卡扩为五张真实读数
    // （学习中的 / 生成失败 / 已完成 三卡可点 = 筛选快捷入口；筛选正式入口仍是卡头胶囊）
    // 2026-12-05：「累计子任务」换成「已完成」——静态大盘总数既不指路也不可操作，
    // 「已完成 / 学习中」是一对可对照的分母。
    expect(w.findAll('.mk-kpi__label').map((n) => n.text().trim())).toEqual([
      '路径总数', '学习中', '生成失败', '已完成', '累计里程碑'
    ]);

    w.unmount();
  });

  /** 停滞信号 2026-10-22 退役（用户「停滞有必要放在这吗」）：判据是活跃时钟不是生成状态，
   *  真实用户数日不学即命中，且其「重试生成」只对虚拟会话可用。救援入口只留给真正的 failed 行。 */
  it('停滞信号退役：active 超 24h 不再标记、也无一级「重试生成」；failed 行才有', async () => {
    listMock.mockResolvedValue({
      data: {
        data: {
          paths: [
            mkPath('lp_fresh', { lastActivityAt: '2026-09-03T00:00:00Z' }),
            mkPath('lp_stall', { updatedAt: '2026-09-01T00:00:00Z', lastActivityAt: '2026-09-02T00:00:00Z' }),
            mkPath('lp_failed', { status: 'failed', updatedAt: '2026-09-01T00:00:00Z', lastActivityAt: '2026-09-01T00:00:00Z' }),
          ],
          pagination: { total: 3, page: 1, limit: 100 },
        },
      },
    });
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();
    const trs = w.findAll('tbody tr');
    expect(trs[1].find('.mk-badge--warn').exists()).toBe(false);
    expect(w.text()).not.toContain('停滞');
    // 陈旧 active 行的一级动作是「详情」而不是重试；failed 行才是救援对象
    expect(trs[1].findAll('.mk-actions > .mk-link').map((b) => b.text())).not.toContain('重试生成');
    expect(trs[2].findAll('.mk-actions > .mk-link').map((b) => b.text())).toContain('重试生成');
    w.unmount();
  });

  it('failed 行「重试生成」：busy 确认 → 调用成功 → toast + 列表刷新', async () => {
    // 真实挂载确认框（页面只负责 askConfirm；弹窗由全局单例 Confirm 承载，Teleport 到 body）
    const dialog = mount(Confirm, { attachTo: document.body });
    listMock.mockResolvedValue({
      data: { data: { paths: [mkPath('lp_fail2', { status: 'failed' })], pagination: { total: 1, page: 1, limit: 100 } } },
    });
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();
    const callsBefore = listMock.mock.calls.length;

    // 一级动作（2026-10-27 统一为文字链）
    const row = w.findAll('tbody tr')[0];
    const btn = row.find('.mk-actions > .mk-link');
    expect(btn.text()).toBe('重试生成');
    await btn.trigger('click');
    await nextTick();
    const btns = [...document.querySelectorAll<HTMLButtonElement>('.mk-confirm button')];
    expect(btns.length).toBe(2); // [0] 取消 / [1] 确认
    btns[1].click();
    await flushPromises();
    await nextTick();

    expect(retryMock).toHaveBeenCalledWith('lp_fail2');
    const last = toast.toasts[toast.toasts.length - 1];
    expect(last?.type).toBe('success');
    expect(last?.message).toContain('已提交重试');
    // 成功后列表刷新 + 弹窗关闭（busy 模式 doneConfirm 收尾）
    expect(listMock.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(document.querySelector('.mk-confirm')).toBeNull();
    dialog.unmount();
    w.unmount();
  });

  it('守卫拒绝：HTTP 200 + success:false → 中文原因透传 toast.error（假按钮禁令的对偶：拒因如实上报）', async () => {
    retryMock.mockResolvedValue({ data: { success: false, error: '当前生成任务未失败或未过期，不能重试' } });
    const dialog = mount(Confirm, { attachTo: document.body });
    listMock.mockResolvedValue({
      data: { data: { paths: [mkPath('lp_fail3', { status: 'failed' })], pagination: { total: 1, page: 1, limit: 100 } } },
    });
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();

    const row = w.findAll('tbody tr')[0];
    const btn = row.find('.mk-actions > .mk-link');
    await btn.trigger('click');
    await nextTick();
    const btns = [...document.querySelectorAll<HTMLButtonElement>('.mk-confirm button')];
    btns[1].click();
    await flushPromises();
    await nextTick();

    const last = toast.toasts[toast.toasts.length - 1];
    expect(last?.type).toBe('error');
    expect(last?.message).toContain('未失败或未过期');
    dialog.unmount();
    w.unmount();
  });

  it('统计拉取失败：KPI 带换成「统计加载失败 + 重试」，重试成功后恢复读数', async () => {
    statsMock.mockRejectedValueOnce(new Error('stats boom'));
    const w = mount(OpsContent);
    await flushPromises();
    await nextTick();
    const err = w.find('.oc-stats-error');
    expect(err.exists()).toBe(true);
    expect(err.text()).toContain('统计加载失败');
    // 不把「—」画成正常读数
    expect(w.find('.mk-kpi').exists()).toBe(false);
    const retry = err.findAll('button').find((b) => b.text() === '重试')!;
    await retry.trigger('click');
    await flushPromises();
    await nextTick();
    expect(w.find('.oc-stats-error').exists()).toBe(false);
    expect(w.find('.mk-kpi__label').text().trim()).toBe('路径总数');
    w.unmount();
  });

  it('列表 + 统计同时失败：主错误态一次重试同时重拉两组，全部恢复', async () => {
    listMock.mockRejectedValueOnce(new Error('list down'));
    statsMock.mockRejectedValueOnce(new Error('stats down'));
    const w = mount(OpsContent);
    await flushPromises();
    await nextTick();
    expect(w.find('.mk-empty--error').exists()).toBe(true);
    expect(w.find('.oc-stats-error').exists()).toBe(false);
    await w.find('.mk-empty__action').trigger('click');
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(listMock).toHaveBeenCalledTimes(2);
    expect(statsMock).toHaveBeenCalledTimes(2);
    expect(w.find('.mk-empty--error').exists()).toBe(false);
    expect(w.find('.oc-stats-error').exists()).toBe(false);
    expect(w.find('.mk-kpi__label').text().trim()).toBe('路径总数');
    w.unmount();
  });

  it('搜索框只承诺标题与学习者（placeholder 不再含 ID）', async () => {
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();
    const input = w.find('input.mk-filter__input');
    expect(input.attributes('placeholder')).toBe('搜索标题或学习者');
    w.unmount();
  });

  it('空态：没路径时走统一 min 空态并给「去目标对话」出口（去掉冗余副标题）', async () => {
    listMock.mockResolvedValue({ data: { data: { paths: [], pagination: { total: 0, page: 1, limit: 100 } } } });
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();
    const empty = w.find('.mk-empty');
    expect(empty.classes()).toContain('mk-empty--min');
    expect(empty.classes()).not.toContain('mk-empty--compact');
    expect(empty.text()).toContain('暂无学习路径');
    expect(empty.find('.mk-empty__desc').exists()).toBe(false);
    expect(w.find('.oc-table').exists()).toBe(false);
    expect(empty.findAll('button').some((b) => b.text() === '去目标对话')).toBe(true);
    // 分页器自隐（2026-10-31 三轮评审）：0 行不再挂「共 0 条 · 第 1 / 1 页」
    expect(w.find('.mk-pagination').exists()).toBe(false);
    w.unmount();
  });

  it('「其它」档可筛（枚举外取值的聚合），不再只是展示', async () => {
    statsMock.mockResolvedValue({ data: { data: { byStatus: { active: 0, completed: 0, failed: 0, archived: 0, weird: 2 } } } });
    listMock.mockResolvedValue({
      data: { data: { paths: [mkPath('lp_weird', { status: 'weird' })], pagination: { total: 1, page: 1, limit: 100 } } },
    });
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();
    expect(filterOption(w as never, '状态', '其它').text()).toBe('其它（2）');
    await chooseFilter(w as never, '状态', '其它');
    await nextTick();
    expect(w.findAll('tbody tr')).toHaveLength(1);
    w.unmount();
  });

  /* 2026-12-12 走查：列表行写着「已放弃」，筛选里只有一个「其它」——运营只能靠猜。
     本地化字典里已有的枚举外状态，把名字带进聚合档；裸英文状态名不外漏。 */
  it('枚举外状态有中文名时，「其它」档标出名字', async () => {
    statsMock.mockResolvedValue({ data: { data: { byStatus: { active: 1, completed: 0, failed: 0, archived: 0, abandoned: 1 } } } });
    listMock.mockResolvedValue({
      data: { data: { paths: [mkPath('lp_abandoned', { status: 'abandoned' })], pagination: { total: 1, page: 1, limit: 100 } } },
    });
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();
    expect(filterOption(w as never, '状态', '其它（已放弃）').text()).toBe('其它（已放弃）（1）');
    w.unmount();
  });

  /* ===== R11（2026-12-21）学习路径「最近活动」排序 / 真实筛选 / 操作列表头 ===== */

  it('R11：默认按「最近活动」真墙钟倒序（不再跟随 createdAt 服务端序）；文案纯时长且与排序单调', async () => {
    const now = Date.now();
    const ago = (ms: number) => new Date(now - ms).toISOString();
    listMock.mockResolvedValue({
      data: {
        data: {
          paths: [
            // 服务端按 createdAt desc：新建但最近活动是 30h 前 —— 旧逻辑首行，修复后应排最后
            mkPath('lp_created_new_stale', { title: '新建但旧活动', createdAt: ago(2 * 3600e3), updatedAt: ago(30 * 3600e3), lastActivityAt: ago(30 * 3600e3) }),
            // 无 lastActivityAt：回落 updatedAt（旧响应 / 单测 fixture 口径）→ 6 小时前
            mkPath('lp_fallback', { title: '回落更新时间', createdAt: ago(20 * 24 * 3600e3), updatedAt: ago(6 * 3600e3) }),
            // createdAt 最早但 lastActivityAt 最新（2 小时前）——旧逻辑排在最后，修复后应第一
            mkPath('lp_created_old_fresh', { title: '旧建新活动', createdAt: ago(20 * 24 * 3600e3), updatedAt: ago(10 * 24 * 3600e3), lastActivityAt: ago(2 * 3600e3) }),
          ],
          pagination: { total: 3, page: 1, limit: 1000 },
        },
      },
    });
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();

    expect(w.findAll('tbody tr strong').map((n) => n.text())).toEqual(['旧建新活动', '回落更新时间', '新建但旧活动']);
    const activityTh = w.findAll('thead th').find((t) => t.text() === '最近活动')!;
    expect(activityTh.attributes('aria-sort')).toBe('descending');
    const cells = w.findAll('tbody tr').map((tr) => tr.findAll('td').at(-2)!);
    // 2h / 6h / 30h：24h 内用小时档，>=24h 写「1 天前」——不再出现「昨天」
    expect(cells.map((c) => c.text())).toEqual(['2 小时前', '6 小时前', '1 天前']);
    expect(cells.map((c) => c.text()).join(' ')).not.toContain('昨天');
    for (const c of cells) expect(c.attributes('title')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    w.unmount();
  });

  it('R11：scope=real 同时传给列表与统计（KPI 与列表同源），切「测试/全部」两侧一起重拉', async () => {
    const w = mount(OpsContent);
    await flushPromises();
    await nextTick();
    expect(listMock.mock.calls.at(-1)![0]).toMatchObject({ page: 1, limit: 1000, scope: 'real' });
    // getStats(includeTest, testOnly, qaOnly, excludeTest, scope)：第五位才是三档 scope
    expect(statsMock.mock.calls.at(-1)).toEqual([undefined, undefined, undefined, undefined, 'real']);

    const clickScope = async (label: string) => {
      const btn = w.findAll('.mk-scope__item').find((b) => b.text() === label)!;
      await btn.trigger('click');
      await flushPromises();
      await nextTick();
      await flushPromises();
    };
    await clickScope('测试');
    expect(listMock.mock.calls.at(-1)![0]).toMatchObject({ scope: 'test' });
    expect(statsMock.mock.calls.at(-1)).toEqual([undefined, undefined, undefined, undefined, 'test']);
    await clickScope('全部');
    expect(listMock.mock.calls.at(-1)![0]).toMatchObject({ scope: 'all' });
    expect(statsMock.mock.calls.at(-1)).toEqual([undefined, undefined, undefined, undefined, 'all']);
    await clickScope('真实');
    expect(listMock.mock.calls.at(-1)![0]).toMatchObject({ scope: 'real' });
    expect(statsMock.mock.calls.at(-1)).toEqual([undefined, undefined, undefined, undefined, 'real']);
    w.unmount();
  });

  it('R11：表头结构护栏——6 个非空 th 与列定义/每行 td 一一对应，无空 th / colspan / 多余操作列', async () => {
    const w = mount(OpsContent, { props: { embedded: true } });
    await flushPromises();
    await nextTick();
    const ths = w.findAll('thead th');
    expect(ths.map((t) => t.text())).toEqual(['路径', '学习者', '状态', '进度', '最近活动', '操作']);
    expect(ths.filter((t) => !t.text().trim())).toHaveLength(0);
    expect(w.findAll('thead th[colspan]')).toHaveLength(0);
    expect(w.findAll('thead tr')).toHaveLength(1);
    // 默认藏「预计时长」：路径 + 学习者 + 状态 + 进度 + 最近活动 + 操作 = 6（骨架屏列数也改为同源 6，原写死 7）
    expect(w.findAll('thead th').length).toBe(6);
    for (const tr of w.findAll('tbody tr')) expect(tr.findAll('td')).toHaveLength(ths.length);
    // 操作列对齐/宽度走平台规范（th.mk-th--right.mk-c-act + .mk-actions 右对齐，140px），
    // 不再保留只在本页生效的 oc-c-act 左对齐/124px 特例
    const actTh = ths.at(-1)!;
    expect(actTh.classes()).toContain('mk-th--right');
    expect(actTh.classes()).toContain('mk-c-act');
    expect(actTh.classes()).not.toContain('oc-c-act');
    expect(w.findAll('tbody tr')[0].findAll('td').at(-1)!.classes()).toContain('mk-c-act');
    // 打开「预计时长」后：表头 7 列，每行也是 7 格（无空白表头格/错位）
    await w.find('.mk-cols__trigger').trigger('click');
    const hoursItem = w.findAll('.mk-cols__item').find((l) => l.text().includes('预计时长'))!;
    await hoursItem.find('input').setValue(true);
    await nextTick();
    expect(w.findAll('thead th').map((t) => t.text())).toEqual(['路径', '学习者', '状态', '预计时长', '进度', '最近活动', '操作']);
    for (const tr of w.findAll('tbody tr')) expect(tr.findAll('td')).toHaveLength(7);
    w.unmount();
    localStorage.removeItem('wf_paths_hidden_cols_v2');
  });
});
