/**
 * ExecLogs 传统分页（方案 A）交互测试：
 * 翻页请求参数（page+1 整页替换）/ 每页条数变更回第 1 页 / 筛选变更重置回第 1 页 /
 * 自动刷新保留当前页 / 总数展示
 * （./live 与 ./store 整体 mock；reloadLiveSpans 用真实 ref 驱动，DOM 断言页码状态）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import { nextTick } from 'vue';
import ExecLogs from '../ExecLogs.vue';
import { chooseFilter, filterOption, filterOptions, filterValue } from './filter-controls';
import { chooseMkSelect } from '@/components/mk/__tests__/mkSelect';
import type { TraceSpan } from '../store';
import ExecLogsSource from '../ExecLogs.vue?raw';
import {
  liveLogsPage,
  liveLogsPageSize,
  liveLogsTotal,
  liveLogsFiltered,
  liveLogStats,
  liveLogsRowsMerged,
  liveLogsLoading,
} from '../live';

const h = vi.hoisted(() => ({
  reload: vi.fn()
}));

vi.mock('../live', async () => {
  const { ref } = await import('vue');
  const liveLogsPage = ref(1);
  h.reload.mockImplementation((_query: unknown, page = 1) => {
    liveLogsPage.value = page;
    return Promise.resolve();
  });
  return {
    liveRefreshSeq: ref(0),
    liveLogsFiltered: ref([]),
    liveLogsTotal: ref(0),
    liveLogsPage,
    liveLogsPageSize: ref(30),
    liveLogsRowsMerged: ref(0),
    liveLogsLoading: ref(false),
    liveLogsError: ref(''),
    liveLogStats: ref(null),
    livePromptIndex: ref({}),
    liveLoading: ref(false),
    reloadLiveSpans: h.reload,
    fetchLogDetail: vi.fn(async () => ({ attempts: [], attemptCount: 1, maxAttempts: 1 })),
    loadPromptIndex: vi.fn(async () => {}),
    // Trace 页签（TraceWaterfall）数据源：失败状态跨页签同源用例需要它挂载
    waterfallSpans: ref([]),
    waterfallTotal: ref(0),
    waterfallLoading: ref(false),
    waterfallSyncFromBoot: vi.fn(() => {}),
    waterfallLoadMore: vi.fn(async () => {}),
    waterfallFetchTrace: vi.fn(async () => {}),
    waterfallFetchSession: vi.fn(async () => {}),
    WATERFALL_MAX_SPANS: 2000,
    totalPagesOf: (total: number, pageSize: number) => Math.max(1, Math.ceil(total / Math.max(1, pageSize)))
  };
});

vi.mock('@/api/adminApi', () => ({
  adminAgentsApi: { getLogs: vi.fn(async () => ({ data: { data: { logs: [] } } })) },
  // 2026-12-22 答案暴露日志并入执行日志第二页签：列表面板挂载时会调此 API
  adminAnswerExposureLogsApi: { list: vi.fn(async () => ({ data: { success: true, data: { items: [], count: 0 } } })) },
  // AnswerExposureLogs 引用到的常量（避免 mock 缺导出时炸在 import）
}));

vi.mock('../store', async () => {
  const { ref, reactive } = await import('vue');
  return {
    spans: ref([]),
    dataSource: ref('live'),
    isLive: ref(true),
    // 成本页共享筛选(金额条依赖;plain reactive 对象即可)
    tokenCostFilters: reactive({ days: 7, includeTest: false }),
    intent: { agentFilter: '', statusFilter: '' },
    openTrace: vi.fn(),
    openSession: vi.fn(),
    openSkillDrawer: vi.fn(),
    clearInvestigation: vi.fn(),
    // 节点筛选下拉数据源（2026-09-27 扩为注册表全集）：本测试不关注，给空映射
    liveSkillStatsMap: ref({}),
  };
});

function fakeSpan(i: number): TraceSpan {
  return { id: `s${i}`, traceId: `tr:${i}`, agent: 'a1', stage: 'a1', ts: Date.now(), title: 't', status: 'ok', kind: 'call', startMs: 0, durationMs: 10, detail: '' };
}

function findBtn(wrapper: ReturnType<typeof mount>, text: string) {
  const b = wrapper.findAll('button').find((x) => x.text().includes(text));
  if (!b) throw new Error(`button not found: ${text}`);
  return b;
}

/** 「精确 ID」钮（2026-11-07 从独立浮层收进搜索框旁；2026-10-26 起弹层只有 Trace ID / 会话 ID 两项，
    节点与时间档已提上主行）：按文本开头精确认这颗 */
function findFilterBtn(wrapper: ReturnType<typeof mount>) {
  const b = wrapper.findAll('button').find((x) => x.text().trim().startsWith('精确 ID'));
  if (!b) throw new Error('button not found: 精确 ID');
  return b;
}

async function mountExec() {
  // 合并页统一约定：?tab= 深链（可寻址），测试与真实应用一致提供 router
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
  });
  await router.push('/admin/execution-logs');
  await router.isReady();
  const w = mount(ExecLogs, { global: { plugins: [router] } });
  await flushPromises();
  return w;
}

describe('ExecLogs 传统分页（方案 A）', () => {
  beforeEach(() => {
    h.reload.mockClear();
    liveLogsPage.value = 1;
    liveLogsPageSize.value = 30;
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    window.scrollTo = vi.fn();
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('首屏查询 page=1（reloadLiveSpans 缺省页码）', async () => {
    await mountExec();
    expect(h.reload).toHaveBeenCalledTimes(1);
    expect(liveLogsPage.value).toBe(1);
  });

  it('总数展示 + 页码显示：筛选口径 total 378 → 「共 378 条」+「第 X / 13 页」', async () => {
    liveLogsTotal.value = 378;
    liveLogsFiltered.value = [fakeSpan(1), fakeSpan(2)];
    const w = await mountExec();
    await nextTick();
    expect(w.text()).toContain('共 378 条');
    expect(w.text()).toContain('第 1 / 13 页');
  });

  it('翻页：请求 page+1（整页替换而非追加）', async () => {
    liveLogsTotal.value = 378;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExec();
    await nextTick();
    await findBtn(w, '下一页').trigger('click');
    await flushPromises();
    expect(h.reload.mock.calls.at(-1)?.[1]).toBe(2);
    expect(liveLogsPage.value).toBe(2);
    await nextTick();
    expect(w.text()).toContain('第 2 / 13 页');
  });

  it('翻页后滚动回顶部（window.scrollTo 被调用）', async () => {
    liveLogsTotal.value = 378;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExec();
    await nextTick();
    await findBtn(w, '下一页').trigger('click');
    await flushPromises();
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('每页条数变更：liveLogsPageSize 更新 + 回第 1 页重查', async () => {
    liveLogsPage.value = 2;
    liveLogsTotal.value = 378;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExec();
    await nextTick();
    await chooseMkSelect(w as never, '每页条数', '50');
    expect(liveLogsPageSize.value).toBe(50);
    expect(liveLogsPage.value).toBe(1);
    expect(h.reload).toHaveBeenCalledTimes(2);
  });

  it('筛选（状态 pill）变更：服务端 status 参数 + 重置回第 1 页', async () => {
    liveLogsTotal.value = 378;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExec();
    await nextTick();
    await findBtn(w, '下一页').trigger('click');
    await flushPromises();
    expect(liveLogsPage.value).toBe(2);
    await chooseFilter(w as never, '状态', '仅失败');
    await flushPromises();
    const last = h.reload.mock.calls.at(-1)!;
    expect(last[0]).toMatchObject({ status: 'failed' });
    expect(last[1]).toBeUndefined();
    expect(liveLogsPage.value).toBe(1);
  });

  it('自动刷新保留当前页：第 2 页上等 10s → 重查参数 page=2（不再重置回第 1 页）', async () => {
    vi.useFakeTimers();
    try {
      liveLogsTotal.value = 378;
      liveLogsFiltered.value = [fakeSpan(1)];
      const w = await mountExec();
      await nextTick();
      await findBtn(w, '下一页').trigger('click');
      await flushPromises();
      expect(liveLogsPage.value).toBe(2);
      await findFilterBtn(w).trigger('click');
      await w.find('input[type="checkbox"]').setValue(true);
      await vi.advanceTimersByTime(10000);
      await flushPromises();
      expect(h.reload.mock.calls.at(-1)?.[1]).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('traceId 直达（回车）触发重查且回第 1 页', async () => {
    liveLogsTotal.value = 378;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExec();
    await nextTick();
    await findBtn(w, '下一页').trigger('click');
    await flushPromises();
    // Trace ID 收进「精确 ID」弹层（v-show 常驻 DOM，jsdom 直接可寻址）
    const input = w.find<HTMLInputElement>('input[aria-label="链路 ID"]');
    await input.setValue('tr:abc');
    await input.trigger('keydown.enter');
    await flushPromises();
    const last = h.reload.mock.calls.at(-1)!;
    expect(last[0]).toMatchObject({ traceId: 'tr:abc' });
    expect(liveLogsPage.value).toBe(1);
  });

  /* 2026-11-07 用户「把『按 ID 定位』合并进搜索框」：搜索框得真的认 ID。
     后端 keyword 只搜 input/output/error，搜 ID 必然 0 行，所以 ID 要转成 trace 检索参数。 */
  it('搜索框粘链路 ID 回车：转成 trace 检索参数，且不再同时带关键词（否则两边 AND 必然 0 行）', async () => {
    liveLogsTotal.value = 1;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExec();
    await nextTick();
    const input = w.find<HTMLInputElement>('.mk-card__head-right input');
    // 库里 traceId 不带前缀：tr:/se: 剥掉
    await input.setValue('tr:1793988614707-l9ta1th54');
    await input.trigger('keydown.enter');
    await flushPromises();
    expect(h.reload.mock.calls.at(-1)![0]).toMatchObject({ traceId: '1793988614707-l9ta1th54' });
    expect((h.reload.mock.calls.at(-1)![0] as Record<string, unknown>).keyword).toBeUndefined();
    // R18：ID 直达不再把输入值从搜索框搬走/清空（零匹配时用户仍看得见自己搜的 ID）
    expect((input.element as HTMLInputElement).value).toBe('tr:1793988614707-l9ta1th54');
    /* 没有 traceId 的记录在表格里显示为 log:<id>：保留前缀（后端按主键查）。
       独立挂载：trace 参数已生效时不再被搜索框覆盖（那是「精确定位」不该被模糊输入打断）。 */
    const w2 = await mountExec();
    await nextTick();
    const input2 = w2.find<HTMLInputElement>('.mk-card__head-right input');
    await input2.setValue('log:acl_1794047896321_8yxjf5pf');
    await input2.trigger('keydown.enter');
    await flushPromises();
    expect(h.reload.mock.calls.at(-1)![0]).toMatchObject({ traceId: 'log:acl_1794047896321_8yxjf5pf' });
    expect((input2.element as HTMLInputElement).value).toBe('log:acl_1794047896321_8yxjf5pf');
  });

  /* 2026-12-09 走查：`se:` 是会话语义，原先被剥掉塞进 traceId，后端按 traceId 列查必然 0 行，
     与「精确 ID」弹层里同名输入框的结果对不上。现在按前缀分流到 sessionId（后端查 metadata）。 */
  it('搜索框粘会话 ID 回车：转成 sessionId 参数，不塞进 traceId', async () => {
    liveLogsTotal.value = 1;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExec();
    await nextTick();
    const input = w.find<HTMLInputElement>('.mk-card__head-right input');
    await input.setValue('se:2026_2ade7a');
    await input.trigger('keydown.enter');
    await flushPromises();
    expect(h.reload.mock.calls.at(-1)![0]).toMatchObject({ sessionId: '2026_2ade7a' });
    expect((h.reload.mock.calls.at(-1)![0] as Record<string, unknown>).traceId).toBeUndefined();
    expect((input.element as HTMLInputElement).value).toBe('se:2026_2ade7a');
  });

  it('P2 Tokens 列（列设置开启）：有传输层统计 → 展示「输入 x / 输出 y」实际值（tooltip 不暴露表名）', async () => {
    localStorage.setItem('wf_exec_hidden_cols_v2', '[]') // 开启全部列(含 tokens)
    liveLogsTotal.value = 1;
    liveLogsFiltered.value = [
      { ...fakeSpan(1), promptTokens: 860, completionTokens: 204 }
    ];
    const w = await mountExec();
    await nextTick();
    const cell = w.find('.exec-tok');
    expect(cell.find('.exec-tok__num').text()).toBe('1,064');
    expect(cell.find('.mk-cell-sub').text()).toBe('输入 860 · 输出 204');
    expect(cell.attributes('title')).toContain('网关记录');
    expect(cell.attributes('title')).not.toContain('agent_call_logs');
  });

  it('P2 Tokens 列（列设置开启）：无 token 数据 → 「未统计」+ tooltip 说明（不再与 0 混淆）', async () => {
    localStorage.setItem('wf_exec_hidden_cols_v2', '[]')
    liveLogsTotal.value = 1;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExec();
    await nextTick();
    const cell = w.find('.exec-tok');
    expect(cell.find('.mk-na').text()).toBe('未统计');
    expect(cell.attributes('title')).toContain('未记录 token 用量');
  });

  it('服务端排序：点「耗时」表头 → 按 durationMs 重查并回第 1 页；再点切升序', async () => {
    liveLogsTotal.value = 1;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExec();
    liveLogsPage.value = 3;
    h.reload.mockClear();
    const th = w.findAll('th.mk-th--sortable').find((t) => t.text().includes('耗时'))!;
    expect(th.attributes('aria-sort')).toBe('none'); // 默认按时间排序
    await th.find('button').trigger('click');
    await flushPromises();
    expect(h.reload.mock.calls.at(-1)![0]).toMatchObject({ sort: 'durationMs', order: 'desc' });
    expect(liveLogsPage.value).toBe(1); // 排序变更回第 1 页
    expect(th.attributes('aria-sort')).toBe('descending');
    await th.find('button').trigger('click');
    await flushPromises();
    expect(h.reload.mock.calls.at(-1)![0]).toMatchObject({ sort: 'durationMs', order: 'asc' });
    expect(th.attributes('aria-sort')).toBe('ascending');
  });
});

/* ---------- P0 回归：测试日志筛选上移服务端 + 筛选↔URL 双向同步 ---------- */
describe('P0：testFilter 服务端化（修「只滤当前页」）与 URL 同步', () => {
  beforeEach(() => {
    h.reload.mockClear();
    liveLogsPage.value = 1;
    liveLogsPageSize.value = 30;
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    liveLogStats.value = null;
    window.scrollTo = vi.fn();
    localStorage.clear();
  });

  async function mountExecAt(url: string) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
    });
    await router.push(url);
    await router.isReady();
    const w = mount(ExecLogs, { global: { plugins: [router] } });
    await flushPromises();
    return { w, router };
  }

  it('深链 ?agent=&status=err&test=only → 服务端查询带 agentId/status=failed/sourceEntry（页码与筛选口径一致）', async () => {
    liveLogsTotal.value = 5;
    const { w, router } = await mountExecAt('/admin/execution-logs?agent=api-gateway&status=err&test=only');
    await nextTick();
    // 「仅看测试」态由「来源」下拉的当前值承载（2026-10-27 常驻 chip 退役）
    expect(filterValue(w as never, '来源')).toBe('only');
    expect(h.reload.mock.calls.at(-1)![0]).toMatchObject({
      agentId: 'api-gateway',
      status: 'failed',
      sourceEntry: 'system-canary'
    });
    // 深链参数不被筛选→URL 回写抹掉
    expect(router.currentRoute.value.query).toMatchObject({ agent: 'api-gateway', status: 'err', test: 'only' });
  });

  it('stats.canary > 0 → 「仅测试调用（N）」进来源下拉；选中后 sourceEntry 上服务端，选回全部恢复', async () => {
    liveLogStats.value = { total: 200, success: 190, timeout: 4, error: 6, canary: 5 };
    // only 态下计数 = 该查询 total（liveLogsTotal）
    liveLogsTotal.value = 5;
    const { w, router } = await mountExecAt('/admin/execution-logs');
    await nextTick();
    expect(filterOptions(w as never, '来源')).toEqual(['全部', '仅测试调用（5）']);
    await chooseFilter(w as never, '来源', '仅测试调用');
    await flushPromises();
    expect(h.reload.mock.calls.at(-1)![0]).toMatchObject({ sourceEntry: 'system-canary' });
    expect(router.currentRoute.value.query.test).toBe('only');
    expect(filterValue(w as never, '来源')).toBe('only');
    await chooseFilter(w as never, '来源', '全部');
    await flushPromises();
    expect((h.reload.mock.calls.at(-1)![0] as Record<string, unknown>).sourceEntry).toBeUndefined();
    expect(router.currentRoute.value.query.test).toBeUndefined();
  });

  it('状态筛选进 URL：点「失败」pill → ?status=err（刷新/分享可还原的故障视图）', async () => {
    liveLogsTotal.value = 378;
    liveLogsFiltered.value = [fakeSpan(1)];
    const { w, router } = await mountExecAt('/admin/execution-logs');
    await nextTick();
    await chooseFilter(w as never, '状态', '仅失败');
    await flushPromises();
    expect(h.reload.mock.calls.at(-1)![0]).toMatchObject({ status: 'failed' });
    expect(router.currentRoute.value.query.status).toBe('err');
  });
});

/* ---------- P1#24（2026-10-02 人类可读性）：时间/节点筛选提上主行，时间档补 15m/1h 自定义窗；
   2026-10-04 外部评审拍板：撤「只看失败」次按钮（与失败 pill 同源）；
   2026-10-11 用户拍板：错误摘要条（红条 + Top 归因 chip）整体退役，失败分布走健康中心 ---------- */
describe('P1#24：执行日志筛选（15m/1h 自定义窗 / 失败 pill 单源 / 摘要条已退役）', () => {
  beforeEach(() => {
    h.reload.mockClear();
    liveLogsPage.value = 1;
    liveLogsPageSize.value = 30;
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    liveLogStats.value = null;
    window.scrollTo = vi.fn();
    localStorage.clear();
  });

  function errSpan(i: number, over: Partial<TraceSpan> = {}): TraceSpan {
    return { ...fakeSpan(i), status: 'err', title: `boom ${i}`, ...over };
  }

  async function mountExecAt(url: string) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
    });
    await router.push(url);
    await router.isReady();
    const w = mount(ExecLogs, { global: { plugins: [router] } });
    await flushPromises();
    return { w, router };
  }

  it('错误摘要条已退役：有失败也不渲染红条与归因 chip', async () => {
    liveLogStats.value = { total: 100, success: 90, timeout: 2, error: 8, canary: 0 };
    liveLogsTotal.value = 2;
    liveLogsFiltered.value = [
      errSpan(1, { errorCategory: 'provider_timeout', agent: 'skill:a' }),
      errSpan(2, { errorCategory: 'rate_limit', agent: 'skill:b' }),
    ];
    const { w } = await mountExecAt('/admin/execution-logs');
    await nextTick();
    expect(w.find('.exec-alert').exists()).toBe(false);
    expect(w.findAll('.exec-err-chip').length).toBe(0);
  });

  it('小时级自定义窗（15m/1h）：不传 timeRange（后端枚举会 400），换算 startTime 下发', async () => {
    // 起点按分钟取整；固定时钟，避免测试跨越分钟边界时两次选择得到不同 startTime。
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-12-01T08:00:30.000Z').getTime());
    try {
      liveLogStats.value = { total: 5, success: 4, timeout: 0, error: 1, canary: 0 };
      liveLogsTotal.value = 1;
      liveLogsFiltered.value = [errSpan(1)];
      const { w } = await mountExecAt('/admin/execution-logs');
      await nextTick();
      await chooseFilter(w as never, '时间范围', '近 1 小时');
      await flushPromises();
      const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
      expect(q.timeRange).toBeUndefined();
      expect(typeof q.startTime).toBe('string');
      expect(new Date(q.startTime as string).getTime()).toBeLessThan(Date.now());
      // 起点取整到分钟：同档重复触发签名稳定，不绕过 applyServerQuery 去重
      await chooseFilter(w as never, '时间范围', '今天');
      await flushPromises();
      await chooseFilter(w as never, '时间范围', '近 1 小时');
      await flushPromises();
      const q2 = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
      expect(q.startTime).toBe(q2.startTime);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('「只看失败」次按钮已撤（与失败 pill 同源重复）：失败 pill 承担 status=err 过滤，再点恢复', async () => {
    liveLogStats.value = { total: 100, success: 90, timeout: 0, error: 10, canary: 0 };
    liveLogsTotal.value = 1;
    liveLogsFiltered.value = [errSpan(1)];
    const { w } = await mountExecAt('/admin/execution-logs');
    await nextTick();
    expect(w.findAll('button').some((b) => b.text().includes('只看失败'))).toBe(false);
    expect(filterOption(w as never, '状态', '仅失败')).toBeTruthy();
    await chooseFilter(w as never, '状态', '仅失败');
    await flushPromises();
    expect(h.reload.mock.calls.at(-1)![0]).toMatchObject({ status: 'failed' });
    await chooseFilter(w as never, '状态', '全部');
    await flushPromises();
    expect((h.reload.mock.calls.at(-1)![0] as Record<string, unknown>).status).toBeUndefined();
  });

  it('自定义时间段：始末换算 startTime/endTime 下发（不传 timeRange，后端枚举会 400）', async () => {
    liveLogsTotal.value = 1;
    const { w, router } = await mountExecAt('/admin/execution-logs');
    await nextTick();
    await chooseFilter(w as never, '时间范围', '自定义时间段');
    await flushPromises();
    // 切入自定义：按上一档（默认 today）回填开始输入，结束留空
    const start = w.find('input[aria-label="开始时间"]');
    const end = w.find('input[aria-label="结束时间"]');
    expect(start.exists()).toBe(true);
    expect(end.exists()).toBe(true);
    await start.setValue('2026-10-01T09:00');
    await end.setValue('2026-10-02T18:30');
    await end.trigger('change');
    await flushPromises();
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(q.timeRange).toBeUndefined();
    expect(typeof q.startTime).toBe('string');
    expect(typeof q.endTime).toBe('string');
    // 本地 09:00 → ISO 无时区漂移（parse 后回到同一本地时刻）
    const back = new Date(q.startTime as string);
    expect(back.getHours()).toBe(9);
    expect(back.getDate()).toBe(1);
    // URL 同步：range=custom + from/to
    expect(router.currentRoute.value.query.range).toBe('custom');
    expect(router.currentRoute.value.query.from).toBe('2026-10-01T09:00');
    expect(router.currentRoute.value.query.to).toBe('2026-10-02T18:30');
    w.unmount();
  });

  it('自定义时间段：开始晚于结束 = 矛盾区间，行内报错且不下发查询', async () => {
    const { w } = await mountExecAt('/admin/execution-logs');
    await nextTick();
    await chooseFilter(w as never, '时间范围', '自定义时间段');
    await flushPromises();
    const start = w.find('input[aria-label="开始时间"]');
    const end = w.find('input[aria-label="结束时间"]');
    await start.setValue('2026-10-05T10:00');
    await end.setValue('2026-10-01T10:00');
    await end.trigger('change');
    await flushPromises();
    expect(w.text()).toContain('开始时间需早于结束时间');
    // 矛盾区间不应把「开始晚于结束」这一对下发：沿用上一次已生效查询（只有开始、无结束）
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(q.endTime).toBeUndefined();
    expect(q.startTime).toBe(new Date('2026-10-05T10:00').toISOString());
    w.unmount();
  });

  it('深链 ?range=custom&from&to 落位（刷新 / 分享可还原始末）', async () => {
    const { w } = await mountExecAt('/admin/execution-logs?range=custom&from=2026-10-01T09:00&to=2026-10-02T18:30');
    await flushPromises();
    expect((w.find('input[aria-label="开始时间"]').element as HTMLInputElement).value).toBe('2026-10-01T09:00');
    expect((w.find('input[aria-label="结束时间"]').element as HTMLInputElement).value).toBe('2026-10-02T18:30');
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(q.timeRange).toBeUndefined();
    expect(typeof q.startTime).toBe('string');
    expect(typeof q.endTime).toBe('string');
    w.unmount();
  });
});

/* ---------- 页首 KPI 带（2026-10-27 由 MkStatStrip 一行三格改回 MkKpi 卡带：
   用户「执行日志的 kpi 设计和其他的都不一样」——列表页的页级读数一律
   section.mk-kpi-grid + MkKpi，MkStatStrip 只留给详情页 hero 与卡内读数槽。
   失败数只在卡头「失败」pill 角标报一次） ---------- */
describe('2026-10-04 状态条退役（ExecLogs）', () => {
  beforeEach(() => {
    h.reload.mockClear();
    liveLogsPage.value = 1;
    liveLogsPageSize.value = 30;
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    liveLogStats.value = null;
    window.scrollTo = vi.fn();
    localStorage.clear();
  });

  async function mountExecAt(url: string) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
    });
    await router.push(url);
    await router.isReady();
    const w = mount(ExecLogs, { global: { plugins: [router] } });
    await flushPromises();
    return w;
  }

  it('护栏：页头无 .mk-status；KPI 带是列表页统一的四张 MkKpi 卡（调用总数 / 成功率 / P50 / P99），来源在维度下拉', async () => {
    liveLogStats.value = { total: 200, success: 190, timeout: 4, error: 6, canary: 5 };
    liveLogsTotal.value = 378;
    liveLogsFiltered.value = [fakeSpan(1), fakeSpan(2)];
    const w = await mountExecAt('/admin/execution-logs');
    await nextTick();
    expect(w.find('.mk-status').exists()).toBe(false);
    /* 2026-11-07 用户「同组三页指标卡数量不齐」：执行日志补上第 1 张「调用总数（含失败数）」，
       与审计日志 / 健康中心统一为 4 列。 */
    expect(w.find('.mk-kpi-grid').exists()).toBe(true);
    expect(w.find('.mk-stat-strip').exists(), '页级读数不再用详情页的 MkStatStrip').toBe(false);
    const kpis = w.findAll('.mk-kpi');
    expect(kpis.map((k) => k.find('.mk-kpi__label').text().trim())).toEqual(['调用总数', '成功率', '耗时 P50', '耗时 P99']);
    /* 2026-11-08 审计：失败数 = 未成功（error 6 + timeout 4 = 10），与同屏「仅失败」胶囊、
       成功率分母、总览「失败 N 次」同口径；旧写法只数 error（6），下钻对不上（见 status=failed）。
       2026-11-09 审计（图 4）：主值只放总数，失败数拆到 valueNote（行内注记），
       主值不再整串染红——见下方「失败数走 valueNote」用例。 */
    expect(kpis[0].find('.mk-kpi__num').text()).toBe('200失败 10');
    expect(kpis[0].find('.mk-kpi__num-note').text()).toBe('失败 10');
    expect(kpis[1].find('.mk-kpi__num').text()).toContain('95%');
    expect(kpis[1].classes()).not.toContain('mk-kpi--bad');
    // 2026-10-27：常驻 chip 组退场，来源是维度下拉（计数在 option 文案里）
    expect(w.find('.mk-card__head .mk-pills').exists()).toBe(false);
    expect(filterOptions(w as never, '来源')).toEqual(['全部', '仅测试调用（5）']);
    await chooseFilter(w as never, '来源', '仅测试调用');
    await flushPromises();
    expect(h.reload.mock.calls.at(-1)![0]).toMatchObject({ sourceEntry: 'system-canary' });
  });

  it('成功率着色只跟数值走：<90% 标红；90–97% 与 Skills 同档标琥珀（2026-12-06 单源）', async () => {
    liveLogStats.value = { total: 100, success: 89, timeout: 0, error: 11, canary: 0 };
    liveLogsTotal.value = 2;
    liveLogsFiltered.value = [fakeSpan(1), fakeSpan(2)];
    const w = await mountExecAt('/admin/execution-logs');
    await nextTick();
    expect(w.findAll('.mk-kpi')[1].classes()).toContain('mk-kpi--bad');

    /* 同一 95% 在 Skills 的成功率 KPI 是琥珀：此前本页只有 <90 红一档，95% 落绿。
       阈值收敛到 rate-utils 后两页同色，这里锁住中档。 */
    liveLogStats.value = { total: 100, success: 95, timeout: 0, error: 5, canary: 0 };
    await nextTick();
    expect(w.findAll('.mk-kpi')[1].classes()).toContain('mk-kpi--warn');

    liveLogStats.value = { total: 100, success: 98, timeout: 0, error: 2, canary: 0 };
    await nextTick();
    expect(w.findAll('.mk-kpi')[1].classes()).not.toContain('mk-kpi--warn');
    expect(w.findAll('.mk-kpi')[1].classes()).not.toContain('mk-kpi--bad');
  });

  it('无日志时 KPI 卡常驻、数值为「—」（不隐藏也不给 0），成功率按 muted 不染色', async () => {
    const w = await mountExecAt('/admin/execution-logs');
    await nextTick();
    expect(w.find('.mk-status').exists()).toBe(false);
    const kpis = w.findAll('.mk-kpi');
    expect(kpis).toHaveLength(4);
    expect(kpis.map((k) => k.find('.mk-kpi__num').text())).toEqual(['—', '—', '—', '—']);
    /* 2026-11-09（图 4）：调用总数卡不再传 tone（tone 会连主值一起染色），未就绪档
       由主值「—」本身表达；成功率卡仍走 muted。 */
    expect(kpis[0].classes()).not.toContain('mk-kpi--bad');
    expect(kpis[0].find('.mk-kpi__num-note').exists()).toBe(false);
    expect(kpis[1].classes()).toContain('mk-kpi--muted');
    // 来源维度常驻可点，计数未就绪时 option 不带数字（不把未知读成 0）
    expect(filterOptions(w as never, '来源')).toEqual(['全部', '仅测试调用']);
  });
});

/* ---------- 批次 1 修复合集（EG7 加载反馈 / EG17 高级计数 / D19 合并口径） ---------- */
describe('批次 1：EG7 / EG17 / D19', () => {
  beforeEach(() => {
    h.reload.mockClear();
    liveLogsPage.value = 1;
    liveLogsPageSize.value = 30;
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    liveLogsRowsMerged.value = 0;
    liveLogStats.value = null;
    window.scrollTo = vi.fn();
    localStorage.clear();
  });

  async function mountExecAt(url: string) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
    });
    await router.push(url);
    await router.isReady();
    const w = mount(ExecLogs, { global: { plugins: [router] } });
    await flushPromises();
    return w;
  }

  it('EG7：有数据时重查（loading）→ 「更新中」角标 + aria-busy；不再整表降透明', async () => {
    liveLogsTotal.value = 378;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExecAt('/admin/execution-logs');
    await nextTick();
    expect(w.find('.exec-updating').exists()).toBe(false);
    liveLogsLoading.value = true;
    await nextTick();
    expect(w.find('.exec-updating').text()).toContain('更新中');
    // 2026-12-13 对比度复核：整表 opacity .55 会把正文压到 2.3:1，反馈交给角标 + aria-busy。
    expect(w.find('.mk-table-scroll').attributes('aria-busy')).toBe('true');
    expect(w.find('.exec-table-refreshing').exists()).toBe(false);
    liveLogsLoading.value = false;
    await nextTick();
    expect(w.find('.exec-updating').exists()).toBe(false);
  });

  it('EG17：sessionId 生效时「筛选」钮带计数徽章（收起也不丢状态）', async () => {
    liveLogsTotal.value = 1;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExecAt('/admin/execution-logs?session=sess-xyz');
    await nextTick();
    const adv = findFilterBtn(w);
    expect(adv.find('.mk-pill__count').text()).toBe('1');
  });

  it('页码器只报记录数（单位「条记录」），「行数少于记录数」的口径收在「类型」列 title', async () => {
    liveLogsTotal.value = 30;
    liveLogsFiltered.value = [fakeSpan(1)];
    liveLogsRowsMerged.value = 2;
    const w = await mountExecAt('/admin/execution-logs');
    await nextTick();
    // 页码器旁边不再出现讲系统怎么拼数据的句子；单位自身说清数的是记录
    expect(w.find('.pagination-note').exists()).toBe(false);
    expect(w.find('.mk-pagination__total').text()).toContain('共 30 条记录');
    // 2026-11-04 用户走查：页码器写「30 条记录/页」但本页只渲染更少行，此前既无注记也无 title。
    // 口径按 live.ts 的设计收在「类型」列（合并行唯一可辨来源的列，默认可见）——Hover 可得且不占版位。
    const kindTh = w.findAll('th').find((th) => th.text().trim() === '类型')!;
    expect(kindTh.attributes('title')).toContain('少于');
    // Trace 列与列菜单不再各挂一句字段解释（避免同页多口径漂移）
    const traceTh = w.findAll('th').find((th) => th.text().trim() === 'Trace')!;
    expect(traceTh.attributes('title')).toBeUndefined();
    await w.find('.mk-cols__trigger').trigger('click');
    await nextTick();
    const item = w.findAll('.mk-cols__item').find((x) => x.text().includes('Trace'))!;
    expect(item.attributes('title')).toBeUndefined();
  });

  it('空态有筛选（时间窗+节点）→ 主按钮「清空筛选」，不再给只放宽时间的「查看全部时间」（2026-12-22 R16）', async () => {
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    const w = await mountExecAt('/admin/execution-logs?range=today&agent=a1');
    await nextTick();
    const btn = w.find('.mk-empty__action');
    expect(btn.text()).toBe('清空筛选');
    await btn.trigger('click');
    await flushPromises();
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    // 清空筛选同时清掉节点与窄时间窗（回到默认近 7 天），点一次就能恢复列表
    expect(q.agentId).toBeUndefined();
    expect(q.timeRange).toBe('week');
  });

  it('只有时间窗收窄、没有其它筛选 → 仍给「查看全部时间」并只放宽时间（2026-12-22 R16）', async () => {
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    const w = await mountExecAt('/admin/execution-logs?range=today');
    await nextTick();
    const btn = w.find('.mk-empty__action');
    expect(btn.text()).toBe('查看全部时间');
    await btn.trigger('click');
    await flushPromises();
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(q.timeRange).toBe('all');
  });

  it('Trace ID 未命中 → 「清空筛选」清掉 trace（不再空转「查看全部时间」）（2026-12-22 R16）', async () => {
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    const w = await mountExecAt('/admin/execution-logs?trace=tr-zzznomatch99999999');
    await nextTick();
    expect(w.find('.mk-empty').text()).toContain('未找到');
    const btn = w.find('.mk-empty__action');
    expect(btn.text()).toBe('清空筛选');
    await btn.trigger('click');
    await flushPromises();
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(q.traceId).toBeUndefined();
    expect(q.timeRange).toBe('week');
  });

  it('会话 ID 未命中 → 「清空筛选」清掉 session 并回默认时间窗（2026-12-22 R16）', async () => {
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    const w = await mountExecAt('/admin/execution-logs?session=se-zzznomatch99999999');
    await nextTick();
    expect(w.find('.mk-empty').text()).toContain('未找到');
    const btn = w.find('.mk-empty__action');
    expect(btn.text()).toBe('清空筛选');
    await btn.trigger('click');
    await flushPromises();
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(q.sessionId).toBeUndefined();
    expect(q.timeRange).toBe('week');
  });

  it('无筛选且已是全部时间仍无日志 → 不渲染会空转的动作按钮（2026-12-22 R16）', async () => {
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    const w = await mountExecAt('/admin/execution-logs?range=all');
    await nextTick();
    expect(w.find('.mk-empty').exists()).toBe(true);
    expect(w.find('.mk-empty__action').exists()).toBe(false);
  });

  it('关键词无匹配 → 空态与工具栏同为「清空筛选」，一次清掉关键词并回默认时间窗（2026-12-21 R10 / R18）', async () => {
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    const w = await mountExecAt('/admin/execution-logs?q=zzznomatch999');
    await nextTick();
    const btn = w.find('.mk-empty__action');
    expect(btn.text()).toBe('清空筛选');
    expect(w.findAll('button').some((b) => b.text() === '清空筛选' && b.classes().includes('mk-link'))).toBe(true);
    await btn.trigger('click');
    await flushPromises();
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(q.keyword).toBeUndefined();
    expect(q.timeRange).toBe('week');
  });

  it('关键词 + 其它筛选无匹配 → CTA 同样「清空筛选」并同时清掉关键词与其它筛选（2026-12-21 R10 / R18）', async () => {
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    const w = await mountExecAt('/admin/execution-logs?q=zzznomatch999&agent=a1');
    await nextTick();
    const btn = w.find('.mk-empty__action');
    expect(btn.text()).toBe('清空筛选');
    await btn.trigger('click');
    await flushPromises();
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(q.keyword).toBeUndefined();
    expect(q.agentId).toBeUndefined();
    expect(q.timeRange).toBe('week');
  });

  it('R18：主搜索框输入 ≥16 位连字符关键词回车 → 保留输入且按关键词查（不再被搬成 Trace ID 清空）', async () => {
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    const w = await mountExecAt('/admin/execution-logs?range=all');
    await nextTick();
    const input = w.find<HTMLInputElement>('.mk-card__head-right .mk-search input');
    await input.setValue('zzz-r18-no-such-keyword');
    await input.trigger('keydown.enter');
    await flushPromises();
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(q.keyword).toBe('zzz-r18-no-such-keyword');
    expect(q.traceId).toBeUndefined();
    expect(q.sessionId).toBeUndefined();
    expect((input.element as HTMLInputElement).value).toBe('zzz-r18-no-such-keyword');
    expect(w.find('.mk-empty').text()).toContain('关键词「zzz-r18-no-such-keyword」');
    expect(w.find('.mk-empty__action').text()).toBe('清空筛选');
    // 只有用户主动点出口才清空输入
    await w.find('.mk-empty__action').trigger('click');
    await flushPromises();
    expect((input.element as HTMLInputElement).value).toBe('');
    expect((h.reload.mock.calls.at(-1)![0] as Record<string, unknown>).keyword).toBeUndefined();
  });

  it('R18：主搜索框粘贴裸 Trace ID 回车 → 仍按 traceId 查，但输入值保留在搜索框', async () => {
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    const w = await mountExecAt('/admin/execution-logs?range=all');
    await nextTick();
    const input = w.find<HTMLInputElement>('.mk-card__head-right .mk-search input');
    await input.setValue('1793988614707-l9ta1th54');
    await input.trigger('keydown.enter');
    await flushPromises();
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(q.traceId).toBe('1793988614707-l9ta1th54');
    expect(q.keyword).toBeUndefined();
    expect((input.element as HTMLInputElement).value).toBe('1793988614707-l9ta1th54');
    expect(w.find('.mk-empty').text()).toContain('未找到');
    expect(w.find('.mk-empty__action').text()).toBe('清空筛选');
  });

  it('R18：裸会话 ID（*_user_<uuid>_<uuid>）回车 → 按 sessionId 查并保留输入', async () => {
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    const sid = 'teaching_user_5cdd27b8-ff9d-4afc-b82a-d5bf623c1812_7c6205c8-99f9-4c2d-a959-5f65511ebcb8';
    const w = await mountExecAt('/admin/execution-logs?range=all');
    await nextTick();
    const input = w.find<HTMLInputElement>('.mk-card__head-right .mk-search input');
    await input.setValue(sid);
    await input.trigger('keydown.enter');
    await flushPromises();
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(q.sessionId).toBe(sid);
    expect(q.traceId).toBeUndefined();
    expect(q.keyword).toBeUndefined();
    expect((input.element as HTMLInputElement).value).toBe(sid);
  });

  it('R18：深链 ?q=<ID> 刷新/分享 → 仍按 ID 查且搜索框保留文本（不再只显示「暂无日志」）', async () => {
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    const w = await mountExecAt('/admin/execution-logs?q=1793988614707-l9ta1th54');
    await nextTick();
    const q = h.reload.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(q.traceId).toBe('1793988614707-l9ta1th54');
    expect(q.keyword).toBeUndefined();
    expect((w.find('.mk-card__head-right .mk-search input').element as HTMLInputElement).value).toBe('1793988614707-l9ta1th54');
    expect(w.find('.mk-empty').text()).toContain('未找到');
    expect(w.find('.mk-empty__action').text()).toBe('清空筛选');
  });

  it('R18：全页筛选出口文案统一为「清空筛选」（无 清除筛选/清空关键词/重置筛选 混用）', async () => {
    expect(ExecLogsSource).not.toContain('清除筛选');
    expect(ExecLogsSource).not.toContain('清空关键词');
    expect(ExecLogsSource).not.toContain('重置筛选');
    expect(ExecLogsSource).toContain('@click="clearFilter">清空筛选</button>');
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    const w = await mountExecAt('/admin/execution-logs?q=zzznomatch999&range=today');
    await nextTick();
    expect(w.find('.mk-empty__action').text()).toBe('清空筛选');
    expect(w.findAll('button').filter((b) => b.text() === '清空筛选').length).toBeGreaterThanOrEqual(2);
  });

  it('首载骨架：无行时占满卡片剩余高度，并留出分页位（避免卡底大片空白）', async () => {
    liveLogsLoading.value = true;
    liveLogsFiltered.value = [];
    const w = await mountExecAt('/admin/execution-logs');
    await nextTick();
    const skel = w.find('.exec-skel');
    expect(skel.exists()).toBe(true);
    /* 骨架不带自己的卡片外壳（2026-12-09 框套框审计）：它已经在 .mk-card--fill 里面，
       再渲染一层 .mk-card 就是卡中卡。走 flat 档（.skl-list），外壳交给宿主卡。 */
    expect(skel.find('.skl-list').exists()).toBe(true);
    expect(skel.find('.skl-card').exists()).toBe(false);
    expect(skel.find('.exec-skel__foot').exists()).toBe(true);
    // 骨架期分页器不渲染真实页码（占位由 .exec-skel__foot 承担）
    expect(w.find('.mk-pagination').exists()).toBe(false);
    liveLogsLoading.value = false;
  });

  it('Trace 不再是顶层页签：点表格蓝色 Trace ID → 抽屉直接落在调用时间线并聚合整条链路', async () => {
    liveLogsTotal.value = 1;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExecAt('/admin/execution-logs');
    await nextTick();
    // 顶层只有日志主表，没有独立 Trace 浏览 Tab
    expect(w.find('#el-tab-trace').exists()).toBe(false);
    expect(w.text()).not.toContain('Trace 链路');

    await w.find('.exec-trace').trigger('click');
    await flushPromises();
    await nextTick();

    expect(w.find('#exec-detail-drawer').exists()).toBe(true);
    expect(w.find('#exec-detail-panel-timeline').exists()).toBe(true);
    expect(w.find('.trace-chain').exists()).toBe(true);
    expect(w.find('.trace-chain').text()).toContain('链路瀑布');
  });

  it('列菜单不再逐条给字段解释；类型列默认可见（合并行的来源线索）', async () => {
    liveLogsTotal.value = 1;
    liveLogsFiltered.value = [fakeSpan(1)];
    const w = await mountExecAt('/admin/execution-logs');
    await nextTick();
    await w.find('.mk-cols__trigger').trigger('click');
    await nextTick();
    const items = w.findAll('.mk-cols__item');
    expect(items.map((i) => i.attributes('title'))).toEqual(items.map(() => undefined));
    // 类型列默认显示；模型 / 输入输出仍默认隐藏
    const kindItem = items.find((i) => i.text() === '类型')!;
    expect((kindItem.find('input').element as HTMLInputElement).checked).toBe(true);
    expect((items.find((i) => i.text() === '模型')!.find('input').element as HTMLInputElement).checked).toBe(false);
  });
});

describe('筛选总出口与 KPI 可点口径（2026-11-11 二轮走查）', () => {
  beforeEach(() => {
    h.reload.mockClear();
    liveLogsPage.value = 1;
    liveLogsPageSize.value = 30;
    liveLogsTotal.value = 10;
    liveLogsFiltered.value = [fakeSpan(1)];
    liveLogStats.value = { total: 10, success: 8, timeout: 1, error: 1, canary: 0 };
    liveLogsLoading.value = false;
  });

  it('有筛选时调用总数卡可点清空；成功率卡明确只读', async () => {
    const w = await mountExec();
    await nextTick();
    await chooseFilter(w as never, '状态', '仅失败');
    await flushPromises();
    expect(filterValue(w as never, '状态')).toBe('err');
    expect(w.findAll('button').some((b) => b.text() === '清空筛选')).toBe(true);

    let kpis = w.findAll('.mk-kpi');
    expect(kpis[0].classes()).toContain('mk-kpi--clickable');
    expect(kpis[1].classes()).not.toContain('mk-kpi--clickable');
    expect(kpis[1].attributes('title')).toContain('只读读数');

    await kpis[0].trigger('click');
    await flushPromises();
    expect(filterValue(w as never, '状态')).toBe('');
    expect(w.findAll('button').some((b) => b.text() === '清空筛选')).toBe(false);
    kpis = w.findAll('.mk-kpi');
    expect(kpis[0].classes()).not.toContain('mk-kpi--clickable');
    w.unmount();
  });
});

/* ---------- 答案暴露日志并入执行日志第二页签（2026-12-22 用户「和执行日志做不到一起？」） ---------- */
describe('执行日志 · 答案暴露日志页签', () => {
  beforeEach(() => {
    h.reload.mockClear();
    liveLogsPage.value = 1;
    liveLogsPageSize.value = 30;
    liveLogsTotal.value = 0;
    liveLogsFiltered.value = [];
    liveLogStats.value = null;
    window.scrollTo = vi.fn();
    localStorage.clear();
  });

  it('页签栏有「调用日志 / 答案暴露日志」；切到答案暴露日志只显示其面板，URL 带 ?tab=answer-exposure', async () => {
    const w = await mountExec();
    await nextTick();
    const tabs = w.findAll('.exec-view-tabs [role="tab"]').map((t) => t.text());
    expect(tabs).toEqual(['调用日志', '答案暴露日志']);
    expect(w.find('.ael-panel').exists()).toBe(false);
    // 调用日志主表和 KPI 带都在
    expect(w.find('.mk-kpi-grid').exists()).toBe(true);

    const exposureTab = w.findAll('.exec-view-tabs [role="tab"]').find((t) => t.text() === '答案暴露日志')!;
    await exposureTab.trigger('click');
    await flushPromises();
    await nextTick();

    expect(w.find('.ael-panel').exists()).toBe(true);
    expect(w.find('.ael-filters').exists()).toBe(true);
    // 调用日志的卡与 KPI 带隐藏（不卸载，切回可保留状态）
    expect(w.find('.mk-kpi-grid').isVisible()).toBe(false);
    const logCard = w.findAll('.mk-card--fill').find((c) => c.find('.exec-tabpanel').exists())!
    expect(logCard.attributes('style')).toContain('display: none');
  });

  it('深链 ?tab=answer-exposure 直接落答案暴露日志页签', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
    });
    await router.push('/admin/execution-logs?tab=answer-exposure');
    await router.isReady();
    const w = mount(ExecLogs, { global: { plugins: [router] } });
    await flushPromises();
    await nextTick();
    expect(w.find('.ael-panel').exists()).toBe(true);
    const sel = w.findAll('.exec-view-tabs [role="tab"]').filter((t) => t.attributes('aria-selected') === 'true');
    expect(sel.map((t) => t.text())).toEqual(['答案暴露日志']);
  });

  it('切回调用日志会清掉 tab 参数', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
    });
    await router.push('/admin/execution-logs?tab=answer-exposure');
    await router.isReady();
    const w = mount(ExecLogs, { global: { plugins: [router] } });
    await flushPromises();
    const logTab = w.findAll('.exec-view-tabs [role="tab"]').find((t) => t.text() === '调用日志')!;
    await logTab.trigger('click');
    await flushPromises();
    await nextTick();
    expect(router.currentRoute.value.query.tab).toBeUndefined();
    expect(w.find('.ael-panel').exists()).toBe(false);
  });
});
