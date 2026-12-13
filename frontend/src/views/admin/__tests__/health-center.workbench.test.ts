/**
 * 健康中心（巡检工作台 G1）冒烟测试：
 * 1. 组件挂载（live 模式）：不请求真实后端（2026-10-04 状态条退役，页头仅剩轮询注记）
 * 2. live 模式 + summary mock：概要卡四张 / 四域页签 / 健康检查高亮分组 + 正常折叠组 / 行内明细展开 / 漂移 / 对账 / 完成度
 * 3. 计数口径：漂移卡只计「需处理」（契约 + W4），运行时遥测为只读观测不计入
 * 4. 网络失败降级：wb-failed + 重试可恢复
 * 5. ?refresh=1 深链强制刷新；?tab= 深链直达对应域页签
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import { nextTick } from 'vue';
import HealthCenter from '../HealthCenter.vue';
import HealthCenterSource from '../HealthCenter.vue?raw';
import { filterValue } from './filter-controls';
import { dataSource } from '../store';
import type {
  HealthCenterItem,
  HealthCenterSummaryReport,
} from '@/api/adminApi';

const { getSummaryMock, getReconciliationMock } = vi.hoisted(() => ({
  getSummaryMock: vi.fn(),
  getReconciliationMock: vi.fn(),
}));

vi.mock('@/api/adminApi', () => ({
  adminHealthCenterApi: {
    get: vi.fn(),
    getSummary: getSummaryMock,
    fix: vi.fn(),
  },
  // 健康中心内嵌「技能核查」子组件自取对账报告
  adminSkillsApi: {
    getReconciliation: getReconciliationMock,
  },
  // 2026-11-11 事件投递处置并入本页：内嵌面板自取死信清单
  adminDevtoolsApi: {
    getOutboxDead: vi.fn(async () => ({ data: { data: { deadCount: 0, items: [] } } })),
    requeueOutboxDead: vi.fn(async () => ({ data: { data: { requeued: 0 } } })),
  },
}));

function makeReconReport() {
  const row = (skillId: string, status: string, diff: 'unregistered' | 'active-missing' | null) => ({
    skillId, kind: 'mainline' as const, displayName: null, stage: null, parentAgent: 'goal-agent',
    book: true, manifest: diff !== 'unregistered', registered: true, active: status === 'live',
    noPromptFile: false, registrationExempt: false, diff,
    completion: { status, gates: { draft: { ok: true }, handlerReady: { ok: true }, coreReady: { ok: true }, fieldsSynced: { ok: true }, live: { ok: status === 'live' } } },
  });
  return {
    generatedAt: '2026-08-13T08:00:00.000Z',
    summary: { total: 3, registered: 3, active: 1, byStatus: { live: 1 }, unregistered: 1, activeMissing: 0, orphanRegistrations: 0 },
    items: [row('live-a', 'live', null), row('draft-b', 'draft', null), row('ghost-c', 'draft', 'unregistered')],
    orphanRegistrations: [],
  };
}

function makeItem(
  id: HealthCenterItem['id'],
  severity: HealthCenterItem['severity'],
  count = 0,
  detail: string[] = [],
): HealthCenterItem {
  return {
    id, label: `检查项 ${id}`, base: 'bidirectional', semantics: 'consistency',
    severity, status: severity === 'ok' ? 'clean' : severity === 'warn' ? 'drifted' : 'drifted',
    count, detail, cause: `cause ${id}`, okNote: `ok ${id}`, action: 'none', fixHint: '', source: 'test',
  };
}

function makeReport(overrides: Partial<HealthCenterSummaryReport> = {}): HealthCenterSummaryReport {
  const base: HealthCenterSummaryReport = {
    generatedAt: '2026-08-13T08:00:00.000Z',
    health: {
      summary: { total: 13, baselineDrift: 2, consistency: 1, overrideRecord: 0, fixable: 1 },
      items: [
        makeItem('w4-corehash', 'error', 2, ['core.yaml → products 哈希不一致', 'products → DB 哈希不一致']),
        makeItem('field-routing-contract', 'error', 1),
        makeItem('contract-parity', 'warn', 1),
        makeItem('field-routing', 'ok'),
        makeItem('snapshots', 'ok'),
        makeItem('yaml-crosscheck', 'ok'),
        makeItem('params-consistency', 'ok'),
        makeItem('fields-sync', 'ok'),
        makeItem('w1-active', 'ok'),
        makeItem('w2-registration', 'ok'),
        makeItem('w3-wiring', 'ok'),
        makeItem('override-record', 'info'),
        makeItem('runtime-prompt', 'warn', 50, Array.from({ length: 25 }, (_, i) => i === 0
          ? 'skill:teaching-opening ×12 @ 2026-09-06T02:14:04.671Z'
          : `drift ${i + 1}`)),
      ],
      abnormal: 4,
    },
    drift: { contract: 1, hash: 2, runtime: 50 },
    reconciliation: {
      total: 8, missingRegistration: 1, zombieRegistration: 0,
      missingActive: 2, zombieActive: 1, zombieSkillActive: 3, unwired: 1,
    },
    completion: {
      distribution: { draft: 2, 'handler-ready': 1, 'core-ready': 1, 'fields-synced': 2, live: 2 },
      live: 2,
    },
    global: { total: 8, aux: 3, mainline: 5, handlerOnly: 0, abnormalSkills: 2 },
  };
  // P1#28/#30 夹具：不同 base（观察服务卡按 tone 排序）+ fixHint（常驻展示在检查行动作区）。
  // base 分配 = manifest(error items0/1) → core.yaml(warn item2) → 双向 ok（items3 起）→
  // runtime(warn item12 runtime-prompt)：ok 卡插入序先于 warn 卡，排序后必须反超。
  base.health.items[0].base = 'file:manifest';
  base.health.items[0].fixHint = '点此一键修复：自动重新编译产物并同步数据库；若产物是代码库跟踪文件，完成后需提交代码';
  base.health.items[1].base = 'file:manifest';
  base.health.items[2].base = 'file:core.yaml';
  base.health.items[2].fixHint = '需开发处理：定位差异后执行契约同步';
  base.health.items[12].base = 'runtime';
  // 覆盖行的 semantics 与后端一致（buildItem('override-record')）：它是「记录数」不是检查项，
  // 组头状态计数与行内语义词都按这个字段分流（2026-11-02 评审）
  base.health.items[11].semantics = 'override-record';
  return { ...base, ...overrides };
}

async function mountWorkbench() {
  dataSource.value = 'live';
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
  });
  await router.push('/admin/health-center');
  await router.isReady();
  const wrapper = mount(HealthCenter, { global: { plugins: [router] } });
  await flushPromises();
  await nextTick();
  await flushPromises();
  return wrapper;
}

describe('健康中心（G1）', () => {
  beforeEach(() => {
    getSummaryMock.mockReset();
    getReconciliationMock.mockReset();
    getReconciliationMock.mockResolvedValue({ data: { data: makeReconReport() } });
    dataSource.value = 'live';
  });

  /* 2026-11-08 审计：读不到（status=unavailable）被判成 info 不进异常组，会掉进「正常」分支
     把 okNote 原样印出来——同一条明细里却写着「读取失败…不能据此判定」，上下自相矛盾。 */
  it('读取失败的观测项不印正常话术：行内写「未判定」，okNote 一个字都不出现', async () => {
    const report = makeReport();
    report.health.items.push({
      ...makeItem('runtime-degradation', 'info', 0, ['degradation_events 读取失败或表尚未创建；不能据此判定「没有降级」']),
      status: 'unavailable',
      okNote: '近 7 天没有降级事件',
    });
    getSummaryMock.mockResolvedValue({ data: { success: true, data: report } });
    const wrapper = await mountWorkbench();
    const text = wrapper.text();
    expect(text).toContain('本次读取失败，未判定');
    expect(text).not.toContain('近 7 天没有降级事件');
    wrapper.unmount();
  });

  it('读取失败的项在组头单列「未判定」，不再计进「正常」（2026-12-08）', async () => {
    /* 走查实测：行内已写「未判定」，组头却因 severity=info && count=0 计进「正常」，
       页首 KPI 又按 abnormal 把它算进「异常」——同一项三处三种档位。
       组头现在单列一档，从 ok 里剔除：读不到 ≠ 查过且通过。 */
    const report = makeReport();
    report.health.items.push({
      ...makeItem('runtime-degradation', 'info', 0, ['degradation_events 读取失败或表尚未创建']),
      base: 'runtime',
      status: 'unavailable',
    });
    getSummaryMock.mockResolvedValue({ data: { success: true, data: report } });
    const wrapper = await mountWorkbench();
    const stats = wrapper.find('#hc-group-runtime .hc-group__stats');
    expect(stats.exists()).toBe(true);
    expect(stats.text()).toContain('未判定 1');
    // 未判定不进「正常」档：本域没有真正查过且通过的项
    expect(stats.text()).not.toMatch(/正常 [1-9]/);
    // 组头口径写在 title：互斥分桶，加总为本域总项数
    expect(stats.attributes('title')).toContain('每一项只计一次');
    wrapper.unmount();
  });

  it('正常项的 okNote 照常渲染（这条新分支不能吃掉正常态说明）', async () => {
    const report = makeReport();
    report.health.items.push({
      ...makeItem('runtime-degradation', 'info', 0, []),
      status: 'recorded',
      okNote: '近 7 天没有降级事件',
    });
    getSummaryMock.mockResolvedValue({ data: { success: true, data: report } });
    const wrapper = await mountWorkbench();
    expect(wrapper.text()).toContain('近 7 天没有降级事件');
    wrapper.unmount();
  });

  it('live + summary mock：概要卡四张 + 计数口径 + 健康检查分组', async () => {
    getSummaryMock.mockResolvedValue({ data: { success: true, data: makeReport() } });
    const wrapper = await mountWorkbench();
    expect(getSummaryMock).toHaveBeenCalledTimes(1);
    expect(getSummaryMock).toHaveBeenCalledWith(false);

    // 2026-10-04 状态条退役（原断言读全局条「技能 8 / 异常 6」）：条下线后技能总数并入完成度卡
    // hint、异常计数由概要 KPI 承载（检查异常 4 + 完成度未达标 2 = 原徽章「异常 6」同源拆解）、
    // 「更新于」并入页头注记；「上线」旧用词不回归（统一「已上线」，见下方 cards[3] 断言）
    expect(wrapper.find('.mk-status').exists(), '本页状态条已退役').toBe(false);
    /* 2026-12-05 页头统一：「更新于 刚刚」= 数据新鲜度事实，从页头动作区挪到副文
       （动作区只放能点的东西；总览的「数据截至」、成本页的「统计截至」同判例）。 */
    expect(wrapper.find('.mk-pagehead__sub').text()).toContain('更新于');

    /* 概要 KPI 四张（P1#30 语义统一：value = 需处理数（0=好），
       tone 只挂真正异常卡——修复「登记总数 8 被着成警示琥珀」）。
       2026-10-19 用户走查「KPI hint 在报读数」：总数/达成数这一步再往下沉一级——
       副行只留口径短语，数字进各卡 title 长释（仍在，只是不进卡面副行）。 */
    const cards = wrapper.findAll('.mk-kpi');
    expect(cards.length).toBe(4);
    const title = (i: number) => cards[i].attributes('title') || '';
    /* 2026-10-21 用户「除了 kpi 面板，其他地方也有这种文案」：方法说明型副行
       （按健康检查清单逐项判定 / 按登记册逐项比对）已撤，卡面只留 label + 读数 */
    expect(cards[0].text()).toContain('4');                              // 检查异常（value=异常数）
    expect(cards[0].find('.mk-kpi__hint').exists()).toBe(false);
    expect(title(0)).toContain('健康检查共 13 项');                        // 总数进长释
    expect(cards[1].text()).toContain('3');                              // 漂移需处理：契约 1 + W4 2
    /* 2026-10-16 KPI 审计补完：标签原先只有「不一致」没有宾语（谁跟谁不一致？），
       改用术语表的限定词；两类条数（原副行「契约 N + 哈希 M」的人话版）进长释。 */
    expect(cards[1].text()).toContain('契约与哈希不一致');
    expect(cards[1].find('.mk-kpi__hint').exists()).toBe(false);
    expect(title(1)).toContain('文件与线上 1 条、编译产物 2 条');
    expect(cards[2].text()).toContain('3');                              // 对账异常：登记缺项 1 + 无生效版本 2 + 失效注册 0
    expect(cards[2].find('.mk-kpi__hint').exists()).toBe(false);
    expect(title(2)).toContain('登记总数 8 项');
    expect(cards[3].text()).toContain('2');                              // 完成度未达标
    expect(cards[3].find('.mk-kpi__hint').exists()).toBe(false);
    expect(title(3)).toContain('已上线 2/8');                             // 达成数进长释
    // 2026-10-06 审核 #102：本卡 hint 的「共 N 个技能」与相邻对账卡 hint「登记 N 项」同值同屏
    // 复读且两种叫法，已撤（登记总数单源住在页头注记 title 与对账卡 title）。
    expect(cards[3].text()).not.toContain('共 8 个技能');
    expect(title(3)).toContain('未完成上线');

    // 健康检查 13 行全部渲染；分域成组，异常组默认展开、全正常组折叠
    const rows = wrapper.findAll('.hc-check__row');
    expect(rows.length).toBe(13);
    expect(wrapper.findAll('.hc-check--error').length).toBe(2);
    expect(wrapper.findAll('.hc-check--warn').length).toBe(2);
    // 2026-10-21 用户拍板：7 张服务瓦片退役，域分组并进明细列表；页首 KPI 是唯一全局读数
    expect(wrapper.find('.hc-services').exists()).toBe(false);
    expect(wrapper.find('#hc-health .mk-card__title').text()).toBe('检查明细');
    const groups = wrapper.findAll('#hc-health details.hc-group');
    expect(groups.map((g) => g.find('.hc-group__name').text())).toEqual([
      '契约清单',
      '核心文件',
      '运行时遥测',
      '双向一致性核查',
    ]);
    // 异常域默认展开，组头给域内分布
    expect(groups[0].attributes('open')).toBeDefined();
    expect(groups[0].text()).toContain('异常 2');
    // 全正常域折叠；覆盖行是记录数不是检查项，既不冒名「正常」也不计进「观测」，
    // 行内自报「无覆盖」（2026-11-02 评审：原先组头「观测 1」+ 行内「0 无异常」两种说法）
    expect(groups[3].attributes('open')).toBeUndefined();
    expect(groups[3].text()).toContain('正常 8');
    expect(groups[3].text()).toContain('无覆盖');
    expect(groups[3].text()).not.toContain('观测');

    // 两域页签（2026-10-14 收敛：原四页签与 KPI 四卡一一对应，实测漂移/完成度两页只有
    // 一卡孤行 + 半屏死区；漂移并入健康检查、完成度并入对账，深链旧键走别名）
    const tabs = wrapper.findAll('.hc-tabs .tab');
    expect(tabs.map((t) => t.text())).toEqual(['健康检查', '技能核查']);
    expect(tabs[0].attributes('aria-selected')).toBe('true');

    // 漂移入口落到检查行（原漂移页签撤除）：W4 行给「去发布 →」，运行时遥测行给「执行日志 →」；
    // 契约漂移两项本就有「查看 →」跳编排图漂移面板，故不重复出现跳转钮
    const jumpLabels = wrapper.findAll('.hc-check__actions .mk-link').map((b) => b.text());
    expect(jumpLabels).toContain('去发布 →');
    expect(jumpLabels).toContain('执行日志 →');
    expect(wrapper.find('.hc-drift__item').exists(), '漂移页签卡片已撤').toBe(false);
    expect(wrapper.find('#hc-feed').exists(), '告警与事件卡已撤（与健康检查逐字重复）').toBe(false);

    // 点概要卡「漂移」→ 落在健康与漂移页（卡片与页签多对一）
    await cards[1].trigger('click');
    await nextTick();
    expect(wrapper.find('.hc-tabs .tab[aria-selected="true"]').text()).toBe('健康检查');

    // 对账卡 tooltip 说明同一批数据不重复计数（2026-10-14 读者视角批次：「同源」改人话）
    expect(cards[2].attributes('title')).toContain('是同一批数据');
  });

  it('无漂移时不给跨页跳转钮（入口只在真有数时出现，不悬空）', async () => {
    getSummaryMock.mockResolvedValue({
      data: { success: true, data: makeReport({ drift: { contract: 0, hash: 0, runtime: 0 } }) },
    });
    const wrapper = await mountWorkbench();
    const jumpLabels = wrapper.findAll('.hc-check__actions .mk-link').map((b) => b.text());
    expect(jumpLabels).not.toContain('去发布 →');
    expect(jumpLabels).not.toContain('执行日志 →');
    wrapper.unmount();
  });

  it('「完成度分布」构成带卡已下线（2026-10-19 用户「下线，不要了」）；结论仍在 KPI 与对账表', async () => {
    getSummaryMock.mockResolvedValue({ data: { success: true, data: makeReport() } });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
    });
    await router.push('/admin/health-center?tab=recon');
    await router.isReady();
    const wrapper = mount(HealthCenter, { global: { plugins: [router] } });
    await flushPromises();
    await nextTick();
    expect(wrapper.find('#hc-completion').exists()).toBe(false);
    expect(wrapper.find('.stageband').exists()).toBe(false);
    expect(wrapper.find('.hc-fold').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('完成度分布');
    // 信息没净丢：完成度的结论在页首 KPI（读数）与卡 title（已上线 N/N），逐条明细在下方对账表
    const kpi = wrapper.findAll('.mk-kpi').find((k) => k.find('.mk-kpi__label').text().includes('完成度未达标'));
    expect(kpi?.exists()).toBe(true);
    expect(kpi!.attributes('title')).toContain('已上线');
    expect(wrapper.find('#hc-panel-recon .sk-rec').exists()).toBe(true);
    wrapper.unmount();
  });

  it('?tab= 深链直达对应域页签（刷新/分享可还原）+ 旧键 drift/completion 走别名', async () => {
    getSummaryMock.mockResolvedValue({ data: { success: true, data: makeReport() } });
    dataSource.value = 'live';
    for (const [q, expected] of [
      ['recon', '技能核查'],
      ['completion', '技能核查'], // 旧键（2026-10-14 前是独立页签）
      ['drift', '健康检查'],        // 旧键
    ] as const) {
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
      });
      await router.push(`/admin/health-center?tab=${q}`);
      await router.isReady();
      const wrapper = mount(HealthCenter, { global: { plugins: [router] } });
      await flushPromises();
      await nextTick();
      expect(wrapper.find('.hc-tabs .tab[aria-selected="true"]').text(), `?tab=${q}`).toBe(expected);
      wrapper.unmount();
    }
  });

  it('事件投递处置卡只在有死信时出现，健康态不重复底卡（2026-12-01 去重）', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
    });
    await router.push('/admin/health-center');
    await router.isReady();

    // 健康态：检查明细里的「事件投递死信 0 正常」已说明，不再重复一张底卡
    getSummaryMock.mockResolvedValue({ data: { success: true, data: makeReport() } });
    dataSource.value = 'live';
    const healthy = mount(HealthCenter, { global: { plugins: [router] } });
    await flushPromises();
    await nextTick();
    expect(healthy.find('#hc-outbox').exists()).toBe(false);
    healthy.unmount();

    // 有死信：处置面板与检查行同页出现
    const report = makeReport();
    report.health.items.push({ ...makeItem('runtime-outbox-dead', 'warn', 3, ['event.x｜boom']), base: 'runtime' });
    getSummaryMock.mockResolvedValue({ data: { success: true, data: report } });
    const withDead = mount(HealthCenter, { global: { plugins: [router] } });
    await flushPromises();
    await nextTick();
    expect(withDead.find('#hc-outbox').exists()).toBe(true);
    expect(withDead.find('#hc-outbox').text()).toContain('事件投递');
    withDead.unmount();
  });

  it('运行时降级：列表只留人话摘要，原始 source/category 收进明细抽屉', async () => {
    const report = makeReport();
    report.health.items.push(
      { ...makeItem('runtime-degradation', 'warn', 9, ['goal/SCHEMA_VIOLATION × 5']), base: 'runtime' },
    );
    getSummaryMock.mockResolvedValue({ data: { success: true, data: report } });
    const wrapper = await mountWorkbench();

    const row = wrapper.find('#hc-check-runtime-degradation');
    expect(row.text()).toContain('返回的数据结构不符合约定 × 5');
    expect(row.text()).not.toContain('goal/schema');

    const raw = wrapper.findAll('button').find((b) => b.text() === '查看原始来源');
    expect(raw?.exists()).toBe(true);
    await raw!.trigger('click');
    await nextTick();
    const drawer = wrapper.find('#hc-raw-detail-drawer');
    expect(drawer.exists()).toBe(true);
    expect(drawer.text()).toContain('goal/SCHEMA_VIOLATION × 5');
    wrapper.unmount();
  });

  it('分域组按 tone 排序（error→warn→ok）；运行时告警行给出跳转，不再常驻修复说明', async () => {
    const report = makeReport();
    report.health.items.push(
      { ...makeItem('runtime-degradation', 'warn', 9, ['goal/SCHEMA_VIOLATION × 5']), base: 'runtime' },
      { ...makeItem('runtime-outbox-dead', 'warn', 2, ['session.wrapup｜timeout']), base: 'runtime' },
    );
    getSummaryMock.mockResolvedValue({ data: { success: true, data: report } });
    const wrapper = await mountWorkbench();

    // 夹具插入序里 ok 组（双向对账）先于 warn 组（运行时遥测）；
    // 排序后 warn 组必须排在 ok 组之前（修复前按 base 首次出现序渲染）
    const names = wrapper.findAll('#hc-health .hc-group__name').map((el) => el.text());
    expect(names[0]).toBe('契约清单');
    expect(names.indexOf('运行时遥测')).toBeLessThan(names.indexOf('双向一致性核查'));

    // 常驻 fixHint 已撤：修复说明只留在确认弹窗里
    expect(wrapper.findAll('.hc-check__fixhint')).toHaveLength(0);

    // 运行时降级 / 死信两行各给一个可点的去处
    const labels = wrapper.findAll('.hc-check__actions .mk-link').map((b) => b.text());
    expect(labels.filter((l) => l === '执行日志 →').length).toBe(2);
    expect(labels).toContain('事件投递 →');
  });

  it('概要卡点击落到具体项：异常行定位 / 核查异常与未达标落到对应筛选', async () => {
    getSummaryMock.mockResolvedValue({ data: { success: true, data: makeReport() } });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
    });
    await router.push('/admin/health-center');
    await router.isReady();
    const wrapper = mount(HealthCenter, { global: { plugins: [router] } });
    await flushPromises();
    await nextTick();
    await flushPromises();
    const cards = wrapper.findAll('.mk-kpi');

    // 已在健康页签：点「检查异常」不再空转，落到首个异常行（w4-corehash）
    await cards[0].trigger('click');
    await flushPromises();
    await nextTick();
    expect(router.currentRoute.value.query.check).toBe('w4-corehash');
    expect(wrapper.find('.hc-tabs .tab[aria-selected="true"]').text()).toBe('健康检查');

    // 「契约与哈希不一致」按行名同词，点击定位契约漂移行
    await cards[1].trigger('click');
    await flushPromises();
    await nextTick();
    expect(router.currentRoute.value.query.check).toBe('field-routing-contract');

    // 「一致性核查异常」→ 技能核查页 + 仅看异常
    await cards[2].trigger('click');
    await flushPromises();
    await nextTick();
    expect(wrapper.find('.hc-tabs .tab[aria-selected="true"]').text()).toBe('技能核查');
    expect(router.currentRoute.value.query.diff).toBe('abnormal');
    expect(filterValue(wrapper as never, '范围')).toBe('abnormal');

    // 「完成度未达标」→ 技能核查页 + 仅看未达标
    await cards[3].trigger('click');
    await flushPromises();
    await nextTick();
    expect(router.currentRoute.value.query.diff).toBe('unmet');
    expect(filterValue(wrapper as never, '范围')).toBe('unmet');
    // 未达标档排除已上线行
    const rows = wrapper.findAll('.sk-rec-table tbody tr.sk-row').map((r) => r.text());
    expect(rows.some((t) => t.includes('live-a'))).toBe(false);
    expect(rows.some((t) => t.includes('draft-b'))).toBe(true);
    wrapper.unmount();
  });

  /* 2026-12-12 走查：页首 KPI 的 0 值卡（契约与哈希 / 完成度）会带 ?check=<正常项>，
     但「只看异常」把目标行滤掉了，点击后页面毫无反应。深链必须先退出异常过滤。 */
  it('?check= 深链指向正常项时先退出「只看异常」', () => {
    expect(HealthCenterSource).toMatch(/const target = displayReport\.value\?\.health\.items\.find\(\(i\) => i\.id === id\)/)
    expect(HealthCenterSource).toMatch(/if \(target && !isHealthAbnormal\(target\) && onlyAbnormal\.value\) \{\s*onlyAbnormal\.value = false/)
  });

  it('行内明细展开：异常项默认展开，点击收起；明细截断提示', async () => {
    getSummaryMock.mockResolvedValue({ data: { success: true, data: makeReport() } });
    const wrapper = await mountWorkbench();

    // 高亮区内带 detail 的项默认展开（w4-corehash 2 条 + runtime-prompt 截断 20 条）
    const details = wrapper.findAll('.hc-check__detail');
    expect(details.length).toBe(2);
    expect(details[0].text()).toContain('core.yaml → products 哈希不一致');

    // 明细截断：runtime-prompt 25 条 → 显示 20 + 提示
    const more = wrapper.find('.hc-check__detail-more');
    expect(more.exists()).toBe(true);
    expect(more.text()).toContain('共 25 条明细，仅显示前 20 条');

    // 运行时遥测本地化：后端 `agent ×N @ ISO` → 前端 `agent ×N｜最近 本地时间`
    expect(details[1].text()).toContain('skill:teaching-opening ×12｜最近');
    expect(details[1].text()).not.toContain('@ 2026-');

    // 点击行收起明细
    const w4Row = wrapper.findAll('.hc-check__row')[0];
    await w4Row.trigger('click');
    await nextTick();
    expect(wrapper.findAll('.hc-check__detail').length).toBe(1);

    // 正常项所在的域组默认折叠，但行仍在（深链 ?check= 会先展开组）
    const okGroup = wrapper.find('#hc-group-bidirectional');
    expect(okGroup.attributes('open')).toBeUndefined();
    expect(okGroup.find('.hc-check--info').exists()).toBe(true);
  });

  it('网络失败降级：失败空态 + 重试成功后恢复', async () => {
    getSummaryMock.mockRejectedValueOnce(new Error('network down'));
    const wrapper = await mountWorkbench();
    const failedBox = wrapper.find('.mk-empty--min');
    expect(failedBox.exists()).toBe(true);
    expect(failedBox.text()).toContain('加载失败');

    getSummaryMock.mockResolvedValueOnce({ data: { success: true, data: makeReport() } });
    await wrapper.find('.mk-empty--min .mk-empty__action').trigger('click');
    await flushPromises();
    await nextTick();
    expect(wrapper.find('.mk-empty--min').exists()).toBe(false);
    expect(wrapper.findAll('.hc-check__row').length).toBe(13);
    expect(getSummaryMock).toHaveBeenCalledWith(true); // 重试走强制刷新
  });

  it('live 模式请求携带 refresh=1（?refresh=1 深链）', async () => {
    getSummaryMock.mockResolvedValue({ data: { success: true, data: makeReport() } });
    dataSource.value = 'live';
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
    });
    await router.push('/admin/health-center?refresh=1');
    await router.isReady();
    mount(HealthCenter, { global: { plugins: [router] } });
    await flushPromises();
    expect(getSummaryMock).toHaveBeenCalledWith(true);
  });
});