/**
 * VirtualLearners P1 批量管理与生命周期视图（A1/A2）测试：
 * 分区筛选 chips（2026-10-04 自页头状态条迁入卡头）/ 活动会话 hint / 已截断提示 / 复选框批量条 /
 * 批量终止（profileIds → terminate 端点）/ 批量清理无响应与一键回收（reclaim-stale dryRun → 确认落地）/
 * 进行中列直达座舱 / 卡死·失败 bad 色标注 / 批量删除标记待 2B
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import VirtualLearners from '../VirtualLearners.vue';
import Confirm from '../Confirm.vue';
import { liveVirtuals, liveVirtualsTotal, liveVirtualSessionStats, liveVirtualStaleCount, liveVirtualRunStats, liveVirtualStatsLoading, liveVirtualStatsError, retryLiveVirtualStats, liveAutopilotConcurrency, refreshLiveVirtuals } from '../live';
import { settleConfirm, confirmState } from '../useConfirm';
import { filterOption } from './filter-controls';

vi.mock('../live', async () => {
  const { ref } = await import('vue');
  return {
    liveVirtuals: ref([]),
    liveVirtualsTotal: ref(0),
    liveVirtualSessionStats: ref({ created: 0, running: 0, failed: 0, abandoned: 0, completed: 0, total: 0 }),
    liveVirtualStaleCount: ref(0),
    liveVirtualRunStats: ref({
      profileCount: 0,
      totalSessions: 0,
      created: 0,
      running: 0,
      failed: 0,
      abandoned: 0,
      completed: 0,
      completionRate: 0,
      failureRate: 0,
      staleCount: 0,
      maxStaleMins: 0,
      avgDurationMs: 0,
      reclaimThresholdMs: 0
    }),
    /* P1#19 运行统计三态：本页消费 live 层 loading/error/retry 导出 */
    liveVirtualStatsLoading: ref(false),
    liveVirtualStatsError: ref(''),
    retryLiveVirtualStats: vi.fn(async () => {}),
    liveLoading: ref(false),
    liveFailures: ref<Record<string, string>>({}),
    liveCreateVirtual: vi.fn(async () => 'vl-new'),
    liveDeleteVirtual: vi.fn(async () => {}),
    loadLiveData: vi.fn(async () => {}),
    refreshLiveVirtuals: vi.fn(async () => {}),
    // M-6（2026-10-29 夜审）：挂载重入刷新判断（组件 onMounted 消费）
    virtualsStaleAfterMutation: vi.fn(() => false),
    markVirtualsMutated: vi.fn(),
    timeAgo: () => 'x',
    errMsg: (e: unknown) => String(e),
    shortId: (id: string) => id.slice(0, 8),
    liveAutopilotConcurrency: ref({ used: 0, limit: 10, queued: 0 }),
    /* VL 列表页使用共享 <Pagination> 页码器（依赖 live.totalPagesOf） */
    totalPagesOf: (total: number, pageSize: number) => Math.max(1, Math.ceil(total / pageSize))
  };
});

vi.mock('../store', async () => {
  const { ref } = await import('vue');
  return {
    isLive: ref(true),
    intent: { agentFilter: '', statusFilter: '', quickAction: '' },
    openSubPage: openSubPageMock
  };
});

/* 页头「从卡库派生」走 vue-router（本页不再自己建号，见 2026-10-25 口径） */
const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: pushMock }) }));

const { terminateMock, reclaimMock, openSubPageMock, cardsIndexMock, cardsTasksMock, cardsCloneMock } = vi.hoisted(() => ({
  terminateMock: vi.fn(async () => ({ data: { data: { dryRun: false, terminated: 2, skippedTerminal: 1 } } })),
  /* 干跑响应形状用 Record<string, unknown> 放宽：B8-F4-2 后新增 scanned/skippedSessions/batchLimit，
     逐字段标注会让「旧响应缺新字段」的既有用例无法复用同一 mock */
  reclaimMock: vi.fn(async (): Promise<{ data: { data: Record<string, unknown> } }> => ({
    data: { data: { dryRun: true, reclaimed: 0, skippedActiveLease: 0, sessions: [] as Array<Record<string, unknown>> } }
  })),
  openSubPageMock: vi.fn(),
  /* 「从卡库派生」同页弹层：卡墙索引 + 任务 + 创建 */
  cardsIndexMock: vi.fn(async () => ({
    data: { data: { cards: [{ profileId: 'p1', name: '高一学生小陈' }], summary: { total: 1, builtin: 0, custom: 1, derived: 0 } } }
  })),
  cardsTasksMock: vi.fn(async () => ({
    data: { data: { groups: [{ profileId: 'p1', name: '高一学生小陈', tasks: [{ id: 'story-1', title: '函数补差', opening: null }] }] } }
  })),
  cardsCloneMock: vi.fn(async (items: Array<{ profileId: string }>) => ({
    data: { data: { created: items.map((it) => ({ profileId: `new-${it.profileId}`, userId: 'u', name: 'n', cardKey: 'k', taskCount: 1 })), failed: [] } }
  }))
}));

vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: {
    generatePersona: vi.fn(async () => ({ data: {} })),
    getVirtualLearnerStories: vi.fn(async () => ({ data: { data: { stories: [] } } })),
    startVirtualSession: vi.fn(async () => ({ data: { data: { id: 's' } } })),
    startBlackboxVirtualSession: vi.fn(async () => ({ data: { data: { id: 's' } } })),
    /* P1#20 速率卡：上限分母只认已保存值（getVirtualLabSettings 回执） */
    getVirtualLabSettings: vi.fn(async () => ({ data: { data: { settings: { virtualLearnerRpmLimit: 200 }, rpm: { rpm: 120, inFlight: 3, queued: 0 } } } })),
    updateVirtualLabSettings: vi.fn(async () => ({ data: { data: { rpm: { rpm: 200, inFlight: 3, queued: 0 } } } })),
    cardsIndex: cardsIndexMock,
    cardsTasks: cardsTasksMock,
    cardsClone: cardsCloneMock,
    terminateVirtualSessions: terminateMock,
    reclaimStaleVirtualSessions: reclaimMock,
    getVirtualLearnerCleanupCandidates: vi.fn(async () => ({ data: { data: { candidates: [], total: 1, exempt: { running: 0, withinKeepWindow: 1 } } } }))
  }
}));

function makeVirtual(i: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `vl-${i}`,
    name: `虚拟学习者${i}`,
    goal: '目标',
    firstStoryTitle: '',
    level: 'L1',
    story: '背景',
    sessions: 2,
    storyCount: 1,
    pathCount: 1,
    runningCount: 0,
    pausedCount: 0,
    failedCount: 0,
    abandonedCount: 0,
    stalledCount: 0,
    runningSessionIds: [],
    pausedSessionIds: [],
    currentStage: null,
    createdAt: '2026-08-10T10:00:00',
    raw: {},
    ...overrides
  };
}

function findBtn(wrapper: ReturnType<typeof mount>, text: string) {
  const b = wrapper.findAll('button').find((x) => x.text().includes(text));
  if (!b) throw new Error(`button not found: ${text}`);
  return b;
}

async function mountPage() {
  /* 2026-11-08：勾选列改默认常驻（「批量」按钮退役），本文件的批量条用例都依赖行内勾选框，
     先把已存隐藏集置空把所有列打开；默认隐藏本身另有专测。 */
  localStorage.setItem('wf_vl_hidden_cols_v2', JSON.stringify([]));
  localStorage.setItem('wf_vl_hidden_cols_v4', JSON.stringify([]));
  const w = mount(VirtualLearners, { attachTo: document.body });
  await flushPromises();
  await nextTick();
  return w;
}

/** 容量设置抽屉（Teleport 到 body）：从页头「维护」菜单打开，读/关都走 document */
async function openSettingsDrawer(w: ReturnType<typeof mount>) {
  const maint = w.findAll('button').find((b) => b.text() === '维护');
  if (!maint) throw new Error('页头没有「维护」菜单');
  await maint.trigger('click');
  await nextTick();
  const item = [...document.querySelectorAll('.mk-menu__item')].find((el) =>
    el.textContent?.includes('容量与实验环境')
  ) as HTMLElement | undefined;
  if (!item) throw new Error('维护菜单里没有「容量与实验环境」');
  item.click();
  await flushPromises();
  await nextTick();
}

function closeSettingsDrawer() {
  const close = document.querySelector('.mk-drawer__close') as HTMLElement | null;
  close?.click();
}

/** 默认隐藏专测用：清掉本地记录，走 MkCols 首访 defaultHidden 路径 */
async function mountPageFreshCols() {
  localStorage.removeItem('wf_vl_hidden_cols_v2');
  localStorage.removeItem('wf_vl_hidden_cols_v4');
  const w = mount(VirtualLearners);
  await flushPromises();
  await nextTick();
  return w;
}

describe('VirtualLearners 批量管理与生命周期视图', () => {
  beforeEach(() => {
    liveVirtuals.value = [];
    liveVirtualsTotal.value = 0;
    liveVirtualSessionStats.value = { created: 0, running: 0, failed: 0, abandoned: 0, completed: 0, total: 0 };
    liveVirtualStaleCount.value = 0;
    liveVirtualRunStats.value = {
      profileCount: 0,
      totalSessions: 0,
      created: 0,
      running: 0,
      failed: 0,
      abandoned: 0,
      completed: 0,
      completionRate: 0,
      failureRate: 0,
      systemFailureRate: 0,
      humanTerminatedRate: 0,
      staleCount: 0,
      maxStaleMins: 0,
      avgDurationMs: 0,
      reclaimThresholdMs: 0,
      todayCalls: 0
    };
    /* P1#19 三态复位：默认就绪态 */
    liveVirtualStatsLoading.value = false;
    liveVirtualStatsError.value = '';
    vi.mocked(retryLiveVirtualStats).mockClear();
    liveAutopilotConcurrency.value = { used: 0, limit: 10, queued: 0 };
    terminateMock.mockReset();
    terminateMock.mockImplementation(async () => ({ data: { data: { dryRun: false, terminated: 2, skippedTerminal: 1 } } }));
    reclaimMock.mockReset();
    reclaimMock.mockImplementation(async () => ({ data: { data: { dryRun: true, reclaimed: 0, skippedActiveLease: 0, sessions: [] } } }));
    openSubPageMock.mockClear();
    pushMock.mockClear();
    cardsIndexMock.mockClear();
    cardsTasksMock.mockClear();
    cardsCloneMock.mockClear();
  });

  it('状态条已退役：分区筛选计数迁卡头 chips + 活动会话进完成率卡悬停 + 已截断提示保留', async () => {
    liveVirtualSessionStats.value = { created: 3, running: 2, failed: 1, abandoned: 1, completed: 0, total: 7 };
    // 2026-10-15：活动会话改与完成率卡同源（/stats 的 running/created，F20 已扣已暂停），
    // 不再读列表 sessionStats（未扣减，与逐画像「进行中」打架）。数值仍 running 2 + created 3 = 5。
    liveVirtualRunStats.value = { ...liveVirtualRunStats.value, running: 2, created: 3 };
    liveVirtualStaleCount.value = 2;
    liveVirtualsTotal.value = 80;
    liveVirtuals.value = [
      makeVirtual(1, { runningCount: 2 }),
      makeVirtual(2, { pausedCount: 1 }),
      makeVirtual(3, { failedCount: 1, stalledCount: 2 }),
    ];
    const w = await mountPage();
    // 2026-10-04 页头状态条整体退役（教学会话同款判例）：复读的「共 N 人」随条删除
    expect(w.find('.mk-status').exists()).toBe(false);
    /* 会话口径：活动 = running 2 + created 3 → 完成率卡。2026-10-19 用户走查「KPI hint
       在报读数」后读数下沉：副行只留口径短语，活动会话数住 title 长释（同一会话漏斗） */
    const completion = w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text() === '完成率（全部会话）');
    expect(completion!.find('.mk-kpi__hint').exists()).toBe(false);
    expect(completion!.attributes('title')).toContain('活动会话 5');
    // 生命周期是维度下拉（2026-10-27 统一），计数在 option 文案里，与「运行状态」列同源
    const countOf = (label: string) => filterOption(w as never, '状态', label).text()
    expect(countOf('运行中')).toBe('运行中（1）')
    expect(countOf('已暂停')).toBe('已暂停（1）')
    expect(countOf('停滞')).toBe('停滞（1）')
    expect(countOf('未运行')).toBe('未运行（0）')
    expect(w.find('.mk-card--fill .mk-card__head .mk-pills').exists()).toBe(false)
    expect(w.text()).not.toContain('需关注');
    // 截断提示迁卡头 meta（与行数同格）；单位与分页器同词（位学习者），并说明「本次载入」而非再报一个「共」
    expect(w.text()).toContain('共 80 位学习者 · 本次载入');
  });

  it('P1#19 运行统计三态：stats 拉取失败 → KPI「不可用」弱红可点重试（不再 0% 假绿）', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    liveVirtualStatsError.value = 'network down';
    const w = await mountPage();
    const kpiNum = (label: string) =>
      w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text() === label)?.find('.mk-kpi__num').text();
    // 数字不渲染（防 0% 假绿），错误档显「不可用」；动作出口在卡根悬停里
    // （2026-11-01：卡内不再渲染解释文字，hint 文案并入 title）
    expect(kpiNum('完成率（全部会话）')).toBe('不可用');
    expect(kpiNum('系统失败率（全部会话）')).toBe('不可用');
    expect(kpiNum('今日调用')).toBe('不可用');
    expect(w.findAll('.mk-kpi__hint')).toHaveLength(0);
    const completion = w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text() === '完成率（全部会话）');
    expect(completion!.attributes('title')).toContain('统计不可用 · 点击重试');
    expect(w.find('.mk-kpi--bad').exists()).toBe(true);
    // 点击 KPI 卡 → 调 live 层 retry
    await w.findAll('.mk-kpi')[0].trigger('click');
    expect(retryLiveVirtualStats).toHaveBeenCalledTimes(1);
  });

  it('P1#19 运行统计三态：加载中 → KPI「…」，不渲染 0% 假数字', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    liveVirtualStatsLoading.value = true;
    const w = await mountPage();
    const kpiNum = (label: string) =>
      w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text() === label)?.find('.mk-kpi__num').text();
    expect(kpiNum('完成率（全部会话）')).toBe('…');
    expect(kpiNum('系统失败率（全部会话）')).toBe('…');
    const completion = w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text() === '完成率（全部会话）');
    expect(completion!.attributes('title')).toContain('统计加载中');
  });

  it('完成率非整数比取整（2026-10-11 走查：原样插值渲染出 3.8461538461538463%）', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    liveVirtualRunStats.value = {
      ...liveVirtualRunStats.value,
      totalSessions: 26,
      completed: 1,
      failed: 5,
      abandoned: 13,
      systemFailureRate: 19,
      failureRate: 69
    };
    const w = await mountPage();
    const kpiNum = (label: string) =>
      w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text() === label)?.find('.mk-kpi__num').text();
    // 1/26 = 3.846… → 4%；系统失败率 / 合计同为整数百分号
    // 2026-12-08 外部走查 P1-2：数值行追加分母「/ N 场」，0% 与列表「每人 1 场」不再被读成对不上账
    expect(kpiNum('完成率（全部会话）')).toBe('4%/ 26 场');
    expect(kpiNum('系统失败率（全部会话）')).toBe('19%');
    expect(w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text() === '系统失败率（全部会话）')?.attributes('title')).toContain('两类合计占 69%');
    expect(w.text()).not.toMatch(/3\.8461538/);
  });

  it('完成率 0<rate<1 仍显「<1%」（取整不得把 0.44% 压成 0% 假零）', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    liveVirtualRunStats.value = { ...liveVirtualRunStats.value, totalSessions: 685, completed: 3 };
    const w = await mountPage();
    const kpiNum = (label: string) =>
      w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text() === label)?.find('.mk-kpi__num').text();
    expect(kpiNum('完成率（全部会话）')).toBe('<1%/ 685 场');
  });

  it('并发读数并进容量抽屉：KPI 带不再有「并发」卡，读数与上限输入同行', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    liveAutopilotConcurrency.value = { used: 10, limit: 10, queued: 0 };
    const w = await mountPage();
    expect(w.findAll('.mk-kpi').some((c) => c.find('.mk-kpi__label').text() === '并发')).toBe(false);
    // 2026-10-26：容量设置移入页头「维护」菜单 → 右侧抽屉，读数要在抽屉打开后才在 DOM 里
    await openSettingsDrawer(w);
    const readout = document.body.textContent || '';
    expect(readout).toContain('在跑 10 / 上限 10');
    expect(readout).toContain('已满');
    closeSettingsDrawer();
  });

  it('速率读数并进容量抽屉：在途 / 上限（已保存回执值）', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    const w = await mountPage();
    // getVirtualLabSettings 回执：limit=200 / inFlight=3
    expect(w.findAll('.mk-kpi').some((c) => c.find('.mk-kpi__label').text() === '速率')).toBe(false);
    await openSettingsDrawer(w);
    expect(document.body.textContent || '').toContain('在途 3 / 上限 200/分');
    closeSettingsDrawer();
  });

  it('P1#20 创建列：相对时间配绝对时间 title', async () => {
    liveVirtuals.value = [makeVirtual(1, { createdAt: '2026-08-10T10:00:00' })];
    const w = await mountPage();
    // 2026-10-03 方言收敛：title 随 mk-cell-sub 内层 span（时间列词汇），不再挂 td
    const sub = w.findAll('tbody .mk-cell-sub').find((c) => c.attributes('title')?.startsWith('创建于 '));
    expect(sub).toBeTruthy();
    expect(sub!.attributes('title')).toContain('2026-08-10 10:00');
  });

  it('运行统计展示（A5）：今日调用/完成率/系统失败率（状态条）', async () => {
    liveVirtualRunStats.value = {
      profileCount: 3,
      totalSessions: 10,
      created: 0,
      running: 0,
      failed: 3,
      abandoned: 1,
      completed: 6,
      completionRate: 60,
      failureRate: 40,
      systemFailureRate: 30,
      humanTerminatedRate: 10,
      staleCount: 2,
      maxStaleMins: 1450,
      avgDurationMs: 7200000,
      reclaimThresholdMs: 24 * 3600 * 1000,
      todayCalls: 200
    };
    liveVirtualSessionStats.value = { created: 0, running: 0, failed: 3, abandoned: 1, completed: 6, total: 10 };
    liveVirtualStaleCount.value = 2;
    liveVirtuals.value = [makeVirtual(1)];
    const w = await mountPage();
    // KPI 卡为竖排布局：label 与数字分行（共享 MkKpi），文本无空格拼接；详情行保留空格
    expect(w.text()).toContain('今日调用');
    expect(w.text()).toContain('200');
    expect(w.text()).toContain('完成率');
    expect(w.text()).toContain('60%');
    // B8-F4-4：口径正名「系统失败率」（值与 systemFailureRate 一致，与总览页同标）
    expect(w.text()).toContain('系统失败率');
    expect(w.text()).toContain('30%');
    /* 副行必须写明分母与「人为终止另计」，读数（三项分解）与合计失败率（40%）随长释进 title——
       运营不再把 30% 读成全部失败占比。 */
    const failure = w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text() === '系统失败率（全部会话）');
    expect(failure!.find('.mk-kpi__hint').exists()).toBe(false);
    const failureTitle = failure!.attributes('title') || '';
    expect(failureTitle).toContain('系统失败 3');
    expect(failureTitle).toContain('人为终止 1');
    expect(failureTitle).toContain('两类合计占 40%');
    expect(failureTitle).toContain('已完成 6 · 共 10 场');
    // 2026-11-09 审计 C：有行即渲染页码器（单页也显「共 N 条 · 第 1 / 1 页」，总数可见）
    expect(w.find('.mk-pagination').exists()).toBe(true);
    expect(w.text()).not.toContain('行数为虚拟学习者数');
  });

  it('分页器：有行即渲染（单页也显示总数），多页单位是「位学习者」', async () => {
    /* 2026-11-09 审计 C：守卫由 `filtered.length > pageSize` 改为 `filtered.length`——
       5 行数据时「共 N 条 · 第 1 / 1 页」此前整条消失，读者看不到总数也无从判断列表是否完整。 */
    liveVirtuals.value = [makeVirtual(1)];
    const one = await mountPage();
    expect(one.find('.mk-pagination').exists()).toBe(true);
    expect(one.find('.mk-pagination__total').text()).toContain('第 1 / 1 页');
    one.unmount();

    liveVirtuals.value = Array.from({ length: 16 }, (_, i) => makeVirtual(i + 1));
    const many = await mountPage();
    expect(many.find('.mk-pagination__total').text()).toContain('位学习者');
    many.unmount();
  });

  it('没有会话数据时完成率/系统失败率显示「—」（0% 会被读成跑过但全没完成；真用户侧空值统一用静默破折号）', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    const w = await mountPage();
    // 按卡片结构断言而非拼接文本（MkKpi 里 label 与数字是相邻元素，text() 无空格）
    const kpiNum = (label: string) =>
      w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text() === label)?.find('.mk-kpi__num').text();
    expect(kpiNum('完成率（全部会话）')).toBe('—');
    expect(kpiNum('系统失败率（全部会话）')).toBe('—');
    // 防回归：这一页的运行指标必须挂在共享 .mk-kpi-grid 下（2026-09-29 归一，原 MkStatStrip 自由条）
    expect(w.find('.vl-kpi .mk-kpi-grid').exists()).toBe(true);
    expect(w.findAll('.mk-kpi')).toHaveLength(4);
  });

  it('容量与实验环境不再占版面：只在维护菜单里，默认不渲染', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    const w = await mountPage();
    // 2026-10-26 用户「功能看看放在右上角维护？」：低频设置不再占列表下方整行
    expect(w.find('.vl-settings-card').exists()).toBe(false);
    expect(w.text()).not.toContain('容量与实验环境');
    // 维护菜单里有入口
    const maint = w.findAll('button').find((b) => b.text() === '维护');
    expect(maint, '页头应有「维护」菜单').toBeTruthy();
    await maint!.trigger('click');
    const item = [...document.querySelectorAll('.mk-menu__item')].find((el) => el.textContent?.includes('容量与实验环境'));
    expect(item, '维护菜单应有「容量与实验环境」').toBeTruthy();
    closeSettingsDrawer();
  });

  /* 2026-10-16 用户拍板「kpi 面板内部进度条不要出现」：完成率/并发两张卡原先各挂一根
     .mk-minibar 进度槽，读数已在数值位与 hint 说全，卡内再画轨道只是重复表达并撑高卡面。
     这里把方向反过来钉住：KPI 卡内不许出现进度条（表格列内的进度条不受影响）。 */
  it('KPI 卡内不出现进度条（读数类卡只有 label + 数值 + 一句口径）', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    const w = await mountPage();
    expect(w.findAll('.vl-kpi .mk-kpi').length).toBeGreaterThan(0);
    expect(w.findAll('.vl-kpi .mk-kpi .mk-minibar').length).toBe(0);
  });

  it('无卡死时不出现一键回收按钮；未截断时不出现截断提示', async () => {
    liveVirtualSessionStats.value = { created: 0, running: 0, failed: 0, abandoned: 0, completed: 5, total: 5 };
    liveVirtualStaleCount.value = 0;
    liveVirtualsTotal.value = 1;
    liveVirtuals.value = [makeVirtual(1)];
    const w = await mountPage();
    expect(w.text()).not.toContain('回收无响应');
    expect(w.text()).not.toContain('已截断');
  });

  /** 2026-11-08 用户走查（取代 2026-10-17「默认不显示 + 卡头批量按钮」）：
   *  勾选列 ☐ 默认常驻，卡头不再有「批量」模式切换；已选 0 时底部命令栏完全隐藏。 */
  it('选择框列默认常驻：首访即有全选与行内勾选，卡头不再有「批量」按钮', async () => {
    liveVirtuals.value = [makeVirtual(1), makeVirtual(2)];
    const w = await mountPageFreshCols();
    expect(w.find('thead input[type="checkbox"][aria-label="全选当前页"]').exists()).toBe(true);
    expect(w.findAll('tbody input[type="checkbox"]')).toHaveLength(2);
    // 已选 0：命令栏不挂出
    expect(w.text()).not.toContain('已选');
    expect(w.find('.mk-batchbar').exists()).toBe(false);
    // 卡头没有「批量」模式按钮
    const cardHead = w.find('.mk-card--fill .mk-card__head');
    expect(cardHead.findAll('button').some((b) => b.text().trim() === '批量')).toBe(false);

    await w.findAll<HTMLInputElement>('tbody input[type="checkbox"]')[0].setValue(true);
    await nextTick();
    expect(w.text()).toContain('已选 1 项');
  });

  /** R12：选择框列是批量操作的固定常驻列，不属于「可切换列」；列菜单与计数都不含它，旧隐藏记录也藏不掉。 */
  it('选择框列固定常驻：不进「列」菜单、不计入显示列 n / m、旧配置藏不掉、勾选仍正常', async () => {
    liveVirtuals.value = [makeVirtual(1), makeVirtual(2)];
    localStorage.setItem('wf_vl_hidden_cols_v4', JSON.stringify(['check', 'sessions']));
    const w = mount(VirtualLearners, { attachTo: document.body });
    await flushPromises();
    await nextTick();
    expect(w.find('thead input[type="checkbox"][aria-label="全选当前页"]').exists()).toBe(true);
    expect(w.findAll('tbody input[type="checkbox"]')).toHaveLength(2);
    await w.find('.mk-cols__trigger').trigger('click');
    await nextTick();
    const labels = w.findAll('.mk-cols__item span').map((x) => x.text().trim());
    expect(labels).not.toContain('选择框');
    // 可切换列 5 个（tendency/story/sessions/abnormal/created），sessions 隐藏 → 4 / 5；选择框不算分母
    expect(labels).toHaveLength(5);
    expect(w.find('.mk-cols__hint').text()).toBe('4 / 5');
    // 旧隐藏记录里的 check 读取时剔除（其余列偏好保留）
    expect(JSON.parse(localStorage.getItem('wf_vl_hidden_cols_v4') || '[]')).toEqual(['sessions']);
    // 勾选列仍正常：勾一行 → 批量命令栏出现
    await w.findAll<HTMLInputElement>('tbody input[type="checkbox"]')[0].setValue(true);
    await nextTick();
    expect(w.text()).toContain('已选 1 项');
    w.unmount();
  });

  /* R12：维护菜单不再用 fixed inset:0 全屏遮罩接外点——那会挡住页面点击、暗化整页。 */
  it('维护菜单无全屏遮罩：点菜单内部不关闭，点外部 pointerdown 关闭，Esc 关闭', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    const w = await mountPage();
    const maint = findBtn(w, '维护');
    await maint.trigger('click');
    await nextTick();
    expect(w.find('.vl-headmenu__pop').exists()).toBe(true);
    expect(w.find('.vl-headmenu__mask').exists()).toBe(false);
    expect(document.querySelector('.vl-headmenu__mask')).toBeNull();
    // 菜单内部 pointerdown 不关闭
    w.find('.vl-headmenu__pop').element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await nextTick();
    expect(w.find('.vl-headmenu__pop').exists()).toBe(true);
    // 点页面其他位置（KPI 区域）→ 关闭；没有遮罩层拦截页面
    w.find('.vl-kpi').element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await nextTick();
    expect(w.find('.vl-headmenu__pop').exists()).toBe(false);
    // Esc 关闭保留
    await maint.trigger('click');
    await nextTick();
    expect(w.find('.vl-headmenu__pop').exists()).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    expect(w.find('.vl-headmenu__pop').exists()).toBe(false);
    w.unmount();
  });

  /* R12：0 个学习者时清理向导无对象可清；回收无响应仍只按 stale 数量禁用。 */
  it('0 个学习者：清理项 disabled + title 说明、点击不打开向导；回收无响应禁用逻辑不变', async () => {
    liveVirtuals.value = [];
    liveVirtualsTotal.value = 0;
    const w = await mountPage();
    await findBtn(w, '维护').trigger('click');
    await nextTick();
    const cleanup = findBtn(w, '按创建时间清理');
    expect((cleanup.element as HTMLButtonElement).disabled).toBe(true);
    expect(cleanup.attributes('title')).toContain('当前没有虚拟学习者');
    // 即使程序化派发 click 也不得打开向导（handler 内同样守卫）
    cleanup.element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    await nextTick();
    expect(document.querySelector('[role="dialog"][aria-label="按创建时间清理"]')).toBeNull();
    const reclaim = findBtn(w, '回收无响应');
    expect((reclaim.element as HTMLButtonElement).disabled).toBe(true);
    expect(reclaim.attributes('title')).toBe('当前没有超过阈值的无响应会话');
    w.unmount();
  });

  it('有学习者：清理项可点并打开「按创建时间清理」向导', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    liveVirtualsTotal.value = 1;
    const w = await mountPage();
    await findBtn(w, '维护').trigger('click');
    await nextTick();
    const cleanup = findBtn(w, '按创建时间清理');
    expect((cleanup.element as HTMLButtonElement).disabled).toBe(false);
    expect(cleanup.attributes('title')).toContain('先 dry-run 预览');
    await cleanup.trigger('click');
    await flushPromises();
    await nextTick();
    expect(document.querySelector('[role="dialog"][aria-label="按创建时间清理"]')).toBeTruthy();
    (document.querySelector('.mk-modal__close') as HTMLElement | null)?.click();
    await flushPromises();
    w.unmount();
  });

  it('「无响应会话」KPI 常可点：点击打开回收预览（不再只在失败态可点）', async () => {
    liveVirtualStaleCount.value = 2;
    liveVirtuals.value = [makeVirtual(1, { stalledCount: 2 })];
    reclaimMock.mockResolvedValueOnce({
      data: { data: { dryRun: true, reclaimed: 0, skippedActiveLease: 0, sessions: [] } }
    });
    const w = await mountPage();
    const kpi = w.findAll('.mk-kpi').find((k) => k.find('.mk-kpi__label').text() === '无响应会话')!;
    expect(kpi.element.tagName).toBe('BUTTON');
    await kpi.trigger('click');
    await flushPromises();
    expect(reclaimMock).toHaveBeenCalledWith({ dryRun: true });
    w.unmount();
  });

  /** 2026-12-06 列表页走查：命令栏从视口底部上移到卡头筛选栏原位；2026-11-08 的分档与
      危险隔离不变，主动作与列表行统一叫「批量发起实验」。 */
  it('勾选后卡头原地展开命令栏：已选数量 + 统一「批量发起实验」+ 取消选择即收起', async () => {
    liveVirtuals.value = [makeVirtual(1), makeVirtual(2)];
    const w = await mountPage();
    expect(w.text()).not.toContain('已选');
    const boxes = w.findAll<HTMLInputElement>('tbody input[type="checkbox"]');
    expect(boxes).toHaveLength(2);
    await boxes[0].setValue(true);
    await nextTick();
    expect(w.text()).toContain('已选 1 项');
    // 命名统一（2026-12-06）：主动作与列表行/详情页同词，批量前缀只出现一次
    expect(w.text()).toContain('批量发起实验');
    expect(w.text()).toContain('开启自动运行');
    expect(w.text()).toContain('停止自动运行');
    expect(w.text()).toContain('终止');
    expect(w.text()).not.toContain('批量启动');
    const del = findBtn(w, '删除');
    expect((del.element as HTMLButtonElement).disabled).toBe(false);
    // 色彩语义：正向主操作用 primary 档，终止/删除各用危险档，常规动作用中性档
    expect(findBtn(w, '批量发起实验').classes()).toContain('mk-batchbar__primary')
    expect(findBtn(w, '开启自动运行').classes()).toContain('mk-batchbar__btn')
    expect(findBtn(w, '终止').classes()).toContain('mk-batchbar__danger-ghost')
    expect(del.classes()).toContain('mk-batchbar__danger')
    // 命令栏嵌进卡头（inline 档），不再固定悬浮在视口底部
    expect(w.find('.mk-batchbar.mk-batchbar--inline').exists()).toBe(true)
    // 危险区与常规区之间有竖线隔离
    expect(w.findAll('.mk-batchbar__sep').length).toBeGreaterThanOrEqual(2)
    await findBtn(w, '取消选择').trigger('click');
    await nextTick();
    expect(w.text()).not.toContain('已选');
    expect(w.find('.mk-batchbar').exists()).toBe(false);
  });

  it('批量终止：确认后调 terminate 端点（profileIds + dryRun:false），结果 toast', async () => {
    liveVirtuals.value = [makeVirtual(1, { runningCount: 2 }), makeVirtual(2, { runningCount: 1 })];
    const w = await mountPage();
    const boxes = w.findAll<HTMLInputElement>('tbody input[type="checkbox"]');
    await boxes[0].setValue(true);
    await boxes[1].setValue(true);
    await nextTick();
    findBtn(w, '终止').trigger('click');
    await nextTick();
    settleConfirm(true);
    await flushPromises();
    expect(terminateMock).toHaveBeenCalledWith({ profileIds: ['vl-1', 'vl-2'], dryRun: false });
    // 命令栏执行完会收起、toast 几秒后消失：人级结果必须留在卡头下方可回看
    const summary = w.find('.vl-batch-summary');
    expect(summary.exists()).toBe(true);
    expect(summary.text()).toContain('涉及 2 人');
    expect(summary.text()).toContain('终止 2 个会话');
  });

  it('批量终止（busy 端到端）：真点弹窗确认 → 进入「处理中…」防重复提交 → 业务结束后弹窗自动关闭', async () => {
    liveVirtuals.value = [makeVirtual(1, { runningCount: 2 })];
    const w = await mountPage();
    // 真实挂载确认框（页面只负责发起 askConfirm；弹窗由全局单例 Confirm 承载）
    const dialog = mount(Confirm, { attachTo: document.body });

    await w.find<HTMLInputElement>('tbody input[type="checkbox"]').setValue(true);
    await nextTick();
    findBtn(w, '终止').trigger('click');
    await nextTick();

    // 发起后：弹窗打开且处于 busy 模式，但尚未忙碌
    expect(confirmState.open).toBe(true);
    expect(confirmState.busyMode).toBe(true);
    expect(confirmState.busy).toBe(false);

    // 真点「确认」（Confirm Teleport 到 body，故从 document 取）
    const btns = [...document.querySelectorAll<HTMLButtonElement>('.mk-confirm button')];
    expect(btns).toHaveLength(2); // [0] 取消 / [1] 确认
    btns[1].click();
    await nextTick();

    // 关键：已进入 busy（按钮禁用 = 防重复提交），且弹窗**仍开着**由业务收尾
    expect(confirmState.busy).toBe(true);
    expect(confirmState.open).toBe(true);
    expect(document.querySelector('.mk-confirm')?.textContent).toContain('处理中');
    expect(terminateMock).toHaveBeenCalledWith({ profileIds: ['vl-1'], dryRun: false });

    // 业务结束 → 弹窗自动关闭并回到空闲态
    await flushPromises();
    expect(confirmState.open).toBe(false);
    expect(confirmState.busy).toBe(false);

    dialog.unmount();
    w.unmount();
  });

  it('批量终止：确认取消时不调端点', async () => {    liveVirtuals.value = [makeVirtual(1, { runningCount: 1 })];
    const w = await mountPage();
    await w.find<HTMLInputElement>('tbody input[type="checkbox"]').setValue(true);
    await nextTick();
    findBtn(w, '终止').trigger('click');
    await nextTick();
    settleConfirm(false);
    await flushPromises();
    expect(terminateMock).not.toHaveBeenCalled();
  });

  it('批量清理无响应：dryRun 清单 → 确认 → dryRun:false 落地（均带选中 profileIds）', async () => {
    liveVirtuals.value = [makeVirtual(1, { stalledCount: 1 }), makeVirtual(2)];
    reclaimMock.mockResolvedValueOnce({
      data: { data: { dryRun: true, reclaimed: 0, skippedActiveLease: 0, sessions: [{ id: 'stale-1', status: 'running', currentStage: 'goal', staleMs: 3 * 3600 * 1000, updatedAt: 'x' }] } }
    });
    reclaimMock.mockResolvedValueOnce({
      data: { data: { dryRun: false, reclaimed: 1, skippedActiveLease: 0, sessions: [] as Array<Record<string, unknown>> } }
    });
    const w = await mountPage();
    const boxes = w.findAll<HTMLInputElement>('tbody input[type="checkbox"]');
    await boxes[0].setValue(true);
    await nextTick();
    findBtn(w, '清理无响应').trigger('click');
    await flushPromises();
    expect(reclaimMock).toHaveBeenNthCalledWith(1, { dryRun: true, profileIds: ['vl-1'] });
    // Teleport 到 body 后，modal 内容在 document.body 而非 wrapper 内
    expect(document.body.textContent).toContain('批量清理无响应会话');
    expect(document.body.textContent).toContain('stale-1');
    expect(document.body.textContent).toContain('3.0 小时无写入');
    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('确认回收'));
    if (confirmBtn) await confirmBtn.dispatchEvent(new Event('click'));
    await flushPromises();
    expect(reclaimMock).toHaveBeenNthCalledWith(2, { dryRun: false, profileIds: ['vl-1'] });
  });

  it('一键回收（全局）：dryRun 无 profileIds，确认后落地', async () => {
    liveVirtualSessionStats.value = { created: 0, running: 3, failed: 0, abandoned: 0, completed: 0, total: 3 };
    liveVirtualStaleCount.value = 3;
    liveVirtuals.value = [makeVirtual(1, { runningCount: 1, stalledCount: 1 })];
    reclaimMock.mockResolvedValueOnce({ data: { data: { dryRun: true, reclaimed: 0, skippedActiveLease: 0, sessions: [{ id: 'stale-9', status: 'running', currentStage: 'learn', staleMs: 7200000, updatedAt: 'x' }] } } });
    reclaimMock.mockResolvedValueOnce({ data: { data: { dryRun: false, reclaimed: 1, skippedActiveLease: 0, sessions: [] as Array<Record<string, unknown>> } } });
    const w = await mountPage();
    await findBtn(w, '维护').trigger('click');
    await nextTick();
    findBtn(w, '回收无响应（3）').trigger('click');
    await flushPromises();
    expect(reclaimMock).toHaveBeenNthCalledWith(1, { dryRun: true });
    // Teleport 到 body 后，modal 内容在 document.body
    expect(document.body.textContent).toContain('一键回收无响应会话');
    const confirmBtn2 = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('确认回收'));
    if (confirmBtn2) await confirmBtn2.dispatchEvent(new Event('click'));
    await flushPromises();
    expect(reclaimMock).toHaveBeenNthCalledWith(2, { dryRun: false });
  });

  it('B8-F4-2 干跑清单同源同数：候选数=角标口径，豁免项逐条列出（不再「按钮 35 / 弹窗 0」）', async () => {
    // 页头角标读 staleCount（= 超阈值卡死候选，排除暂停）；干跑返回同一批候选：可回收 0 + 豁免 2
    liveVirtualSessionStats.value = { created: 0, running: 2, failed: 0, abandoned: 0, completed: 0, total: 2 };
    liveVirtualStaleCount.value = 2;
    liveVirtuals.value = [makeVirtual(1, { runningCount: 2, stalledCount: 2 })];
    reclaimMock.mockResolvedValueOnce({
      data: {
        data: {
          dryRun: true, scanned: 2, reclaimed: 0, batchLimit: 50,
          sessions: [] as Array<Record<string, unknown>>,
          skippedSessions: [
            { id: 'held-1', status: 'running', currentStage: 'goal', staleMs: 3600000, updatedAt: 'x', skipReason: 'held' },
            { id: 'lease-1', status: 'running', currentStage: 'learn', staleMs: 7200000, updatedAt: 'x', skipReason: 'active-lease' }
          ]
        }
      }
    });
    const w = await mountPage();
    await findBtn(w, '维护').trigger('click');
    await nextTick();
    findBtn(w, '回收无响应（2）').trigger('click');
    await flushPromises();
    const body = document.body.textContent || '';
    // 弹窗候选数与按钮角标同数（2），并给出豁免分项
    expect(body).toContain('扫描到 2 个候选会话');
    expect(body).toContain('可回收 0 个');
    expect(body).toContain('豁免 2 个');
    // 豁免项逐条可见 + 原因标签
    expect(body).toContain('held-1');
    expect(body).toContain('lease-1');
    expect(body).toContain('外部 hold');
    expect(body).toContain('活跃租约');
    // 无可回收项 → 确认按钮禁用且文案为 0（数字与清单一致，不再是「35 暗示 / 0 实际」的错位）
    const confirm = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('确认回收')) as HTMLButtonElement | undefined;
    expect(confirm?.textContent).toContain('确认回收 0 个会话');
    expect(confirm?.disabled).toBe(true);
    // 关闭弹窗，避免污染后续用例的 document.body
    const cancel = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === '取消');
    cancel?.dispatchEvent(new Event('click'));
    await flushPromises();
    w.unmount();
  });

  it('异常列：失败与无响应合并成一格，各自带词、零值不出声', async () => {
    liveVirtuals.value = [makeVirtual(1, { stalledCount: 1, failedCount: 2 })];
    const w = await mountPage();
    // 两类信号在同一格，但各自带词（不再靠列头猜哪个数字是什么）
    const cell = w.find('tbody .vl-abnormal');
    expect(cell.exists()).toBe(true);
    expect(cell.find('.vl-abn--fail').text()).toBe('失败 2');
    expect(cell.find('.vl-abn--stall').text()).toBe('无响应 1');
    // 排序/口径进 title：失败含已终止，无响应按当前阈值
    expect(cell.find('.vl-abn--stall').attributes('title')).toContain('仍没有新写入');
    // 进行中列只表达生命周期/阶段，不混入失败/卡死徽章
    expect(w.find('.vl-state-cell .mk-badge--bad').exists()).toBe(false);

    // 都为零：整格一个「—」，不再是一排 0
    liveVirtuals.value = [makeVirtual(2, { stalledCount: 0, failedCount: 0 })];
    const w2 = await mountPage();
    expect(w2.find('tbody .vl-abnormal .mk-na').text()).toBe('—');
    expect(w2.findAll('tbody .vl-abn')).toHaveLength(0);
  });

  it('页头主操作是「派生学习者」：同页弹层选卡，不再跳卡库', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    const w = await mountPage();
    // 建号只在卡库：列表页没有「新建 / 批量新建」菜单，也没有新建弹窗
    expect(w.findAll('button').map((b) => b.text())).not.toContain('新建');
    expect(w.text()).not.toContain('新建一个人');
    expect(w.text()).not.toContain('批量新建');
    const deriveBtn = w.findAll('button').find((b) => b.text() === '派生学习者')!;
    expect(deriveBtn, '页头缺少派生入口').toBeTruthy();
    await deriveBtn.trigger('click');
    await flushPromises();
    // 2026-10-26：不再跳卡库（创建完人停在卡墙），改在本页弹层里选卡
    expect(pushMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('派生学习者');
    expect(cardsIndexMock).toHaveBeenCalled();
    w.unmount();
  });

  it('派生创建成功：回刷列表并高亮新行（实例落在本页首位）', async () => {
    liveVirtuals.value = [makeVirtual(1)];
    const w = await mountPage();
    cardsIndexMock.mockResolvedValueOnce({
      data: { data: { cards: [{ profileId: 'p1', name: '高一学生小陈' }], summary: { total: 1, builtin: 0, custom: 1, derived: 0 } } }
    });
    await findBtn(w, '派生学习者').trigger('click');
    await flushPromises();
    // 选卡步 → 勾一张 → 下一步
    const cardPick = document.body.querySelector('.cdd-card__check') as HTMLInputElement;
    cardPick.checked = true;
    cardPick.dispatchEvent(new Event('change'));
    await nextTick();
    const next = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('下一步'))!;
    next.dispatchEvent(new Event('click'));
    await flushPromises();
    expect(cardsTasksMock).toHaveBeenCalledWith(['p1']);
    const submit = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('个学习者'))!;
    submit.dispatchEvent(new Event('click'));
    await flushPromises();
    expect(cardsCloneMock).toHaveBeenCalledWith([{ profileId: 'p1', storyIds: ['story-1'] }], undefined);
    // 创建成功后回刷列表（实例不在这面卡墙上，创建完要能在本页看到）
    expect(refreshLiveVirtuals).toHaveBeenCalled();
    // 2026-12-17：4 秒高亮会消失；常驻结果条给出新画像直达入口，不再让运营自己在列表里找
    const result = w.find('.vl-derived-result')
    expect(result.exists()).toBe(true)
    expect(result.text()).toContain('已派生 1 个学习者')
    const openNew = result.findAll('button').find((b) => b.text().includes('打开「n」'))
    expect(openNew, '结果条应提供新画像直达入口').toBeTruthy()
    await openNew!.trigger('click')
    expect(openSubPageMock).toHaveBeenCalledWith('virtual', 'new-p1')
    w.unmount();
  });

  it('空态：没有派生实例时指向卡库（不再说「新建后生成故事」）', async () => {
    liveVirtuals.value = [];
    const w = await mountPage();
    const empty = w.find('.mk-empty');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain('还没有派生过虚拟学习者');
    expect(empty.text()).toContain('卡库');
    expect(empty.text()).not.toContain('新建虚拟学习者');
    // 2026-12-21 R11 + 2026-12-25：空态不重复挂「派生学习者」（页头主按钮是唯一派生入口），改为提供「前往学习者卡库」引导。
    const deriveButtons = w.findAll('button').filter((b) => b.text() === '派生学习者');
    expect(deriveButtons).toHaveLength(1);
    const goCards = empty.find('.mk-empty__action');
    expect(goCards.exists()).toBe(true);
    expect(goCards.text()).toContain('前往学习者卡库');
    w.unmount();
  });

  it('行 ⋯ 菜单按性质分组：调试 / 导航 / 危险（行内只留状态驱动的下一步）', async () => {
    liveVirtuals.value = [makeVirtual(7)];
    const w = await mountPage();
    const row = w.find('.mk-card--fill tbody tr');
    expect(row.exists()).toBe(true);
    // 2026-10-12 外部批评采纳（操作密度）：行内 = 发起实验 / ⋯；测试（低频诊断）与跨页导航都进 ⋯ 菜单
    expect(row.findAll('.mk-actions > .mk-link').map((b) => b.text())).toEqual(['发起实验']);
    await row.find('.mk-menu__btn').trigger('click');
    await nextTick();
    const itemOf = (text: string) => row.findAll('.mk-menu__pop .mk-menu__item').find((b) => b.text() === text);
    // 2026-11-10 用户「在这个地方肯定不合适吧」：试跑测的是提示词，迁到 Skill 详情 → 试跑
    expect(itemOf('提示词试跑'), '提示词试跑已迁到 Skill 详情 → 试跑').toBeFalsy();
    expect(itemOf('查看来源卡'), '列表行缺少进卡库的入口').toBeTruthy();
    expect(itemOf('删除')).toBeTruthy();
    // 主按钮就是「发起实验」时，菜单里不再重复一条「再发起一次」
    expect(itemOf('再发起一次')).toBeFalsy();
    // 查看来源卡仍走原行为（卡库 id 即本表行 id，同一条档案记录；列表是一级页 → 无需 from）
    await itemOf('查看来源卡')!.trigger('click');
    expect(openSubPageMock).toHaveBeenCalledWith('card', 'vl-7');
    w.unmount();
  });

  it('正在跑的行：主按钮是暂停，菜单里保留「再发起一次」的入口', async () => {
    liveVirtuals.value = [makeVirtual(1, { runningCount: 1, runningSessionIds: ['r-1'] })];
    const w = await mountPage();
    const row = w.find('.mk-card--fill tbody tr');
    expect(row.find('.mk-actions > .mk-link').text()).toBe('暂停');
    await row.find('.mk-menu__btn').trigger('click');
    await nextTick();
    const items = row.findAll('.mk-menu__pop .mk-menu__item').map((b) => b.text());
    // 暂停过的学习者如果没有这个入口，就再也开不了新运行
    expect(items).toContain('再发起一次');
    expect(items).not.toContain('提示词试跑');
    expect(items).toContain('删除');
    w.unmount();
  });

  it('故事 / 路径列：两个数并置，状态列只回答在不在跑（明细不进列表）', async () => {
    liveVirtuals.value = [
      makeVirtual(1, {
        storyCount: 2,
        pathCount: 5,
        stageProgress: { goalReady: true, pathReady: true, learnStarted: true, taskDone: 1, taskTotal: 25 }
      })
    ];
    const w = await mountPage();
    expect(w.findAll('thead th').map((th) => th.text())).toContain('故事数 / 路径数');
    const cell = w.find('tbody tr td[title^="故事池"]');
    expect(cell.exists(), '缺少故事 / 路径列').toBe(true);
    expect(cell.text().replace(/\s+/g, '')).toBe('2/5');
    // 两个读数并置；title 只说两个数，不再解释「一个故事可衍生多条路径」这类设计语义
    expect(cell.attributes('title')).toContain('已生成路径 5 条');
    // 2026-10-21 晚：状态列不再逐条展开运行，只出「运行中 / 停滞 / 未运行」
    expect(w.find('.vl-histline').exists()).toBe(false);
    expect(w.find('.vl-state-cell').text()).toBe('未运行');
    w.unmount();
  });
});
