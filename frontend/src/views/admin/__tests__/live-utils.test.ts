// @vitest-environment node
/**
 * live.ts 纯逻辑测试：时间格式化 / 错误文案 / 短 ID / 侧栏徽章推导
 * （数据拉取链路已被 AdminConsole 冒烟覆盖，此处只测纯函数与可推导 computed）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { timeAgo, errMsg, shortId, liveNavBadges, liveNavDots, liveOpsBadgeBreakdown, alarmNavBadges, exceptionNavBadges, liveHealthAbnormal, liveOpsPending, liveVirtualRunStats, liveVirtuals, liveSkillProfiles, liveExtraProfiles, liveAnnouncements, liveAnnouncementsLoaded, setLiveOpsPendingCounts, fetchLiveOpsPending, liveFailures, totalPagesOf, mapLogsToSpans, gatewayPairWindowMs, mergeSpanPages, recentActivityText, isVirtualsSnapshotStale } from '../live';
import { adminFeedbackApi } from '@/api/adminApi';
import { liveSpans } from '../store';
import type { TraceSpan } from '../store';

describe('live.timeAgo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-13T12:00:00').getTime());
  });
  afterEach(() => vi.useRealTimers());

  it('空值 / 非法值 → 从未', () => {
    expect(timeAgo()).toBe('从未');
    expect(timeAgo(null)).toBe('从未');
    expect(timeAgo('not-a-date')).toBe('从未');
  });

  it('未来时间 / 1 分钟内 → 刚刚', () => {
    expect(timeAgo('2026-08-13T12:00:30')).toBe('刚刚');
    expect(timeAgo('2026-08-13T11:59:40')).toBe('刚刚');
  });

  it('未来时间超过容忍窗口 → 如实给出 N 小时后 / N 天后（模拟日不再读成「刚刚」）', () => {
    // 2026-11-09 跨日核查：虚拟学习者的模拟日业务时间落在未来，原先一律「刚刚」
    expect(timeAgo('2026-08-13T15:00:00')).toBe('3 小时后');
    expect(timeAgo('2026-08-16T12:00:00')).toBe('3 天后');
  });

  it('分钟 / 小时 / 天分级', () => {
    expect(timeAgo('2026-08-13T11:55:00')).toBe('5 分钟前');
    expect(timeAgo('2026-08-13T10:00:00')).toBe('2 小时前');
    expect(timeAgo('2026-08-12T10:00:00')).toBe('昨天');
    expect(timeAgo('2026-08-08T12:00:00')).toBe('5 天前');
  });

  it('超过 30 天 → 绝对日期 YYYY-MM-DD（不再出斜杠日期）', () => {
    expect(timeAgo('2026-07-01T12:00:00')).toBe('2026-07-01');
    expect(timeAgo('2026-07-01T12:00:00')).not.toMatch(/\//);
  });
});

describe('live.errMsg', () => {
  it('axios 风格嵌套 error.message 提取', () => {
    expect(
      errMsg({ response: { data: { error: { message: '字段冲突' } } } })
    ).toBe('字段冲突');
  });

  it('字符串 error 直出', () => {
    expect(errMsg({ response: { data: { error: '权限不足' } } })).toBe('权限不足');
  });

  it('401 → admin 登录提示', () => {
    expect(errMsg({ response: { status: 401 } })).toBe('需要 admin 登录');
  });

  it('429 → 限流人话（axios 默认 message 也映射）', () => {
    expect(errMsg({ response: { status: 429, data: { error: { message: 'Request failed with status code 429' } } } })).toBe('请求过于频繁，请稍后重试');
    expect(errMsg({ message: 'Request failed with status code 429' })).toBe('请求过于频繁，请稍后重试');
  });

  it('网关黑话 → 上游服务异常（HTTP N）', () => {
    expect(
      errMsg({ response: { status: 404, data: { error: { message: 'API request failed with status 404: not found' } } } })
    ).toBe('上游服务异常（HTTP 404）');
    expect(errMsg({ message: 'API request failed with status 403' })).toBe('上游服务异常（HTTP 403）');
  });

  it('非网关消息不误伤（原文保留）', () => {
    expect(errMsg({ response: { status: 500, data: { error: { message: '数据库连接失败' } } } })).toBe('数据库连接失败');
  });

  it('普通 message / 未知 → 兜底', () => {
    expect(errMsg({ message: 'boom' })).toBe('boom');
    expect(errMsg(undefined)).toBe('网络错误');
  });
});

describe('live.shortId', () => {
  it('短 ID 原样返回', () => {
    expect(shortId('abc')).toBe('abc');
  });

  it('长 ID 头尾截断 + 省略号', () => {
    const id = 'a'.repeat(40);
    expect(shortId(id)).toBe('aaaaaaaaaaaa…aaaaaa');
    expect(shortId(id, 8, 4)).toBe('aaaaaaaa…aaaa');
  });
});

describe('live.liveNavBadges（侧栏徽章推导）', () => {
  beforeEach(() => {
    liveVirtuals.value = [];
    liveSkillProfiles.value = [];
    liveExtraProfiles.value = [];
    liveAnnouncements.value = [];
    liveAnnouncementsLoaded.value = false;
    liveSpans.value = [];
    liveOpsPending.value = { feedback: 0, loaded: false };
    liveFailures.value = {};
    liveHealthAbnormal.value = null;
    liveVirtualRunStats.value = { ...liveVirtualRunStats.value, running: 0 };
  });

  it('无动态异常时不产生任何侧栏徽章', () => {
    expect(liveNavBadges.value).toEqual({});
  });

  it('只保留待办 / 健康异常 / 执行失败三类动态角标', () => {
    liveOpsPending.value = { feedback: 2, loaded: true };
    liveHealthAbnormal.value = 6;
    liveAnnouncements.value = [
      { status: 'published' } as never,
      { status: 'draft' } as never
    ];
    liveSpans.value = [
      { status: 'err' } as TraceSpan,
      { status: 'ok' } as TraceSpan,
      { status: 'err' } as TraceSpan
    ];
    expect(liveNavBadges.value).toEqual({
      // 2 反馈 + 1 草稿公告 = 运营中心页签可见角标之和；失败路径与死信都不再计入运营角标
      'ops-hub': '3',
      'health-center': '6',
      'execution-logs': '2'
    });
  });

  /* 2026-12-21 R10：运营中心角标只能等于页签可见角标之和（反馈待处理 + 草稿公告）。
     此前还加了一路「生成失败路径」，但运营中心没有它的页签/落点 → 侧栏 3 对不上任何页签。 */
  it('运营中心角标 = 反馈待办 + 草稿公告（不含无落点的失败路径）', () => {
    liveOpsPending.value = { feedback: 2, loaded: true };
    liveAnnouncements.value = [{ status: 'published' } as never, { status: 'draft' } as never];
    expect(liveNavBadges.value['ops-hub']).toBe('3');
    expect(liveOpsPending.value).not.toHaveProperty('paths');
  });

  it('静态总数不再挂角标：虚拟学习者总数 / Skill 数量都不产生 badge', () => {
    liveVirtuals.value = [{ id: 'v1' } as never, { id: 'v2' } as never];
    liveSkillProfiles.value = [{ id: 's1' } as never, { id: 's2' } as never, { id: 's3' } as never];
    expect(liveNavBadges.value).toEqual({});
  });

  /* 2026-12-11 走查：死信只由健康中心角标承载（health.abnormal 含 runtime-outbox-dead）。
     运营中心页内没有死信落点，不能再让 ops-hub 挂一个点进去找不到的「1」。 */
  it('死信只走健康中心角标：运营待办为 0 时 ops-hub 不挂，health-center 挂 1', () => {
    liveOpsPending.value = { feedback: 0, loaded: true };
    liveHealthAbnormal.value = 1;
    expect(liveNavBadges.value).toEqual({ 'health-center': '1' });
  });

  it('虚拟学习者的运行态走绿点：running > 0 才亮，值只进 title 不进角标', () => {
    liveVirtualRunStats.value = { ...liveVirtualRunStats.value, running: 3 };
    expect(liveNavDots.value).toEqual({ 'virtual-learners': '3' });
    expect(liveNavBadges.value).toEqual({});
    liveVirtualRunStats.value = { ...liveVirtualRunStats.value, running: 0 };
    expect(liveNavDots.value).toEqual({});
  });

  /* 2026-12-21 R11：运营角标是「待处理反馈 + 草稿公告」两域之和，加载前不能拿默认 0 /
     单域数冒充真实汇总（实测 3 先出、随后变 1/消失、加载完再回 3）。 */
  it('R11：反馈待办未加载时，即使已有草稿公告也不挂 ops-hub（不出「1」这种单域假汇总）', () => {
    liveOpsPending.value = { feedback: 0, loaded: false };
    liveAnnouncements.value = [{ status: 'draft' } as never];
    liveAnnouncementsLoaded.value = true;
    expect(liveNavBadges.value['ops-hub']).toBeUndefined();
    // 反馈端真实值到达后才出完整和：3 待办 + 1 草稿 = 4
    liveOpsPending.value = { feedback: 3, loaded: true };
    expect(liveNavBadges.value['ops-hub']).toBe('4');
  });

  it('R11：反馈先到、公告还没加载完时不出半套汇总（3 不抢跑）；两端就绪才出真实和', () => {
    liveOpsPending.value = { feedback: 3, loaded: true };
    liveAnnouncements.value = [];
    liveAnnouncementsLoaded.value = false;
    expect(liveNavBadges.value).toEqual({});
    // 公告端带 1 条草稿回来 → 3 + 1 = 4（不再先出 3 再跳 4）
    liveAnnouncements.value = [{ status: 'draft' } as never];
    expect(liveNavBadges.value['ops-hub']).toBe('4');
    // 公告端已加载且为 0 草稿 → 真实值就是反馈数 3
    liveAnnouncements.value = [];
    liveAnnouncementsLoaded.value = true;
    expect(liveNavBadges.value['ops-hub']).toBe('3');
  });

  it('R11：两域 loaded 且均为 0 → 不挂角标（没有待办不需要 0 占位）', () => {
    liveOpsPending.value = { feedback: 0, loaded: true };
    liveAnnouncements.value = [];
    liveAnnouncementsLoaded.value = true;
    expect(liveNavBadges.value).toEqual({});
  });

  it('R11：setLiveOpsPendingCounts(null) 不把未加载状态改写成 loaded，也不清零已有真实值', () => {
    liveOpsPending.value = { feedback: 0, loaded: false };
    setLiveOpsPendingCounts({ feedback: null });
    expect(liveOpsPending.value).toEqual({ feedback: 0, loaded: false });
    liveOpsPending.value = { feedback: 2, loaded: true };
    setLiveOpsPendingCounts({ feedback: null });
    expect(liveOpsPending.value).toEqual({ feedback: 2, loaded: true });
    setLiveOpsPendingCounts({ feedback: 1 });
    expect(liveOpsPending.value).toEqual({ feedback: 1, loaded: true });
  });

  /* 2026-12-22 R16：侧栏 3、反馈页只看到 2 条 → title 必须能拆出「待处理反馈 2 + 草稿公告 1」，
     明细与 liveNavBadges 求和同源（同一份 liveOpsPending / liveAnnouncements）。 */
  it('R16：liveOpsBadgeBreakdown 与角标同源，能拆出反馈 N + 草稿公告 M', () => {
    liveOpsPending.value = { feedback: 2, loaded: true };
    liveAnnouncements.value = [
      { status: 'published' } as never,
      { status: 'draft' } as never,
      { status: 'draft' } as never,
    ];
    expect(liveOpsBadgeBreakdown.value).toEqual({ feedback: 2, drafts: 2 });
    expect(liveNavBadges.value['ops-hub']).toBe('4');
    // 公告草稿清零时角标 = 反馈数（与反馈页可见待办一致）
    liveAnnouncements.value = [];
    expect(liveOpsBadgeBreakdown.value).toEqual({ feedback: 2, drafts: 0 });
    expect(liveNavBadges.value['ops-hub']).toBe('2');
  });

  /* R17：用户现场「刚打开 2，随后跳 3；反馈页 2 条待处理，其他 4 页签无角标」。 */
  it('R17：公告域失败时不得拿缓存草稿凑出侧栏 3（与公告页签角标同门闩）', () => {
    liveOpsPending.value = { feedback: 2, loaded: true };
    liveAnnouncements.value = [
      { status: 'published' } as never,
      { status: 'published' } as never,
      { status: 'draft' } as never,
    ];
    liveFailures.value = { announcements: 'network' };
    expect(liveNavBadges.value['ops-hub']).toBeUndefined();
    expect(liveOpsBadgeBreakdown.value.drafts).toBe(0);
    // 恢复成功且草稿真实存在时才按 2+1 显示，且 breakdown 同步
    liveFailures.value = {};
    expect(liveNavBadges.value['ops-hub']).toBe('3');
    expect(liveOpsBadgeBreakdown.value).toEqual({ feedback: 2, drafts: 1 });
  });

  it('R17：公告首次还没加载完时，不能先出半套反馈数（不出现 2→3 跳变）', () => {
    liveOpsPending.value = { feedback: 2, loaded: true };
    liveAnnouncements.value = [];
    liveAnnouncementsLoaded.value = false;
    expect(liveNavBadges.value['ops-hub']).toBeUndefined();
    liveAnnouncements.value = [{ status: 'draft' } as never];
    liveAnnouncementsLoaded.value = true;
    expect(liveNavBadges.value['ops-hub']).toBe('3');
  });

  it('R17：晚到的 boot 反馈计数不能覆盖页内已更新的新值（防 2→3 回跳）', async () => {
    let resolveOld!: (v: unknown) => void;
    const old = new Promise((r) => { resolveOld = r; });
    const spy = vi.spyOn(adminFeedbackApi, 'list').mockImplementationOnce(() => old as never);
    const pending = fetchLiveOpsPending();
    // 页内 / Feedback 已给出较新的反馈 2；随后旧 boot 请求才返回 3
    setLiveOpsPendingCounts({ feedback: 2 });
    resolveOld({ data: { pagination: { total: 3 } } });
    await pending;
    expect(liveOpsPending.value.feedback).toBe(2);
    expect(liveOpsPending.value.loaded).toBe(true);
    // 新的 fetch 仍可正常落值
    spy.mockResolvedValueOnce({ data: { pagination: { total: 2 } } } as never);
    await fetchLiveOpsPending();
    expect(liveOpsPending.value.feedback).toBe(2);
    spy.mockRestore();
  });

  it('异常角标集合覆盖待办 / 健康 / 执行失败；执行日志仍保留报警语义', () => {
    expect(exceptionNavBadges.has('ops-hub')).toBe(true);
    expect(exceptionNavBadges.has('health-center')).toBe(true);
    expect(exceptionNavBadges.has('execution-logs')).toBe(true);
    expect(alarmNavBadges.has('execution-logs')).toBe(true);
  });
});

describe('live.totalPagesOf（传统分页总页数：筛选口径 total / 每页条数，方案 A）', () => {
  it('整除：total 恰好是 pageSize 倍数 → total/pageSize 页', () => {
    expect(totalPagesOf(90, 30)).toBe(3);
    expect(totalPagesOf(378, 30)).toBe(13);
  });

  it('有余数向上取整：默认 7 天视图 1570/30 → 53 页（旧「加载更多 52 次」的量级根源）', () => {
    expect(totalPagesOf(1570, 30)).toBe(53);
  });

  it('total 为 0 或小于 pageSize → 至少 1 页（页码器永不显示「第 0 / 0 页」）', () => {
    expect(totalPagesOf(0, 30)).toBe(1);
    expect(totalPagesOf(12, 30)).toBe(1);
  });

  it('pageSize 非法（0/负）按 1 收敛，避免除零', () => {
    expect(totalPagesOf(30, 0)).toBe(30);
    expect(totalPagesOf(60, -5)).toBe(60);
  });

  it('不同每页条数档位：378 条在 15/50/100 下的页数', () => {
    expect(totalPagesOf(378, 15)).toBe(26);
    expect(totalPagesOf(378, 50)).toBe(8);
    expect(totalPagesOf(378, 100)).toBe(4);
  });
});

describe('live.mapLogsToSpans（P1 消息列语义 + 网关配对 + 状态映射）', () => {
  it('detail 为错误摘要而非 timeAgo 相对时间（时间语义收敛到时间列）', () => {
    const spans1 = mapLogsToSpans([
      { id: '1', createdAt: '2026-08-13T11:55:00', status: 'error', errorMessage: 'RATE_LIMITED：请求过于频繁' }
    ]);
    expect(spans1[0].detail).toBe('RATE_LIMITED：请求过于频繁');
    expect(spans1[0].detail).not.toMatch(/前|昨天/);
    expect(spans1[0].status).toBe('err');
  });

  it('成功行 detail 为空串（不再出现「3 分钟前」这类相对时间）', () => {
    const spans1 = mapLogsToSpans([{ id: '2', createdAt: '2026-08-13T11:55:00', status: 'success' }]);
    expect(spans1[0].detail).toBe('');
    expect(spans1[0].status).toBe('ok');
  });

  it('timeout → warn 映射', () => {
    const spans1 = mapLogsToSpans([{ id: '3', status: 'timeout' }]);
    expect(spans1[0].status).toBe('warn');
  });

  it('skill 行 + 同 trace 时间相近的网关行 → 合并为一行且携带 gatewayDurMs', () => {
    const spans1 = mapLogsToSpans([
      { id: 'g1', traceId: 'tr:abc', createdAt: '2026-08-13T10:00:00.000', executionLayer: 'api-gateway', durationMs: 80, status: 'success' },
      { id: 's1', traceId: 'tr:abc', createdAt: '2026-08-13T10:00:00.300', executionLayer: 'skill', durationMs: 1200, status: 'success', agentId: 'skill:teaching-turn', model: 'deepseek-v4-pro' }
    ]);
    expect(spans1).toHaveLength(1);
    expect(spans1[0].gatewayDurMs).toBe(80);
    expect(spans1[0].agent).toBe('teaching-turn');
    expect(spans1[0].model).toBe('deepseek-v4-pro');
  });

  it('model / sessionId 透传到 span（供模型独立列展示）', () => {
    const spans1 = mapLogsToSpans([
      { id: 'm1', status: 'success', model: 'deepseek-v4-flash', sessionId: 'sess_1', agentId: 'skill:goal-conversation' }
    ]);
    expect(spans1[0].model).toBe('deepseek-v4-flash');
    expect(spans1[0].sessionId).toBe('sess_1');
  });

  it('P2 token 透传：agent_call_logs.promptTokens/completionTokens 映射到 span（Tokens 列实际值）', () => {
    const spans1 = mapLogsToSpans([
      { id: 't1', status: 'success', promptTokens: 860, completionTokens: 204, agentId: 'skill:goal-conversation' }
    ]);
    expect(spans1[0].promptTokens).toBe(860);
    expect(spans1[0].completionTokens).toBe(204);
  });

  it('P2 token 缺省：无 token 字段 → span 为 null（Tokens 列显示「未统计」而非 0）', () => {
    const spans1 = mapLogsToSpans([{ id: 't2', status: 'success' }]);
    expect(spans1[0].promptTokens).toBeNull();
    expect(spans1[0].completionTokens).toBeNull();
  });

  it('W2 修窗：长调用下网关与 skill 时间差远超 1500ms 仍合并（窗口随调用时长缩放）', () => {
    // 实测场景：网关 11.4s / skill 25.6s，两条记录写出时间差 4.2s > 固定窗口 1500ms
    const spans1 = mapLogsToSpans([
      { id: 'g1', traceId: 'tr:long', createdAt: '2026-08-13T10:00:00.000', executionLayer: 'api-gateway', durationMs: 11400, status: 'success' },
      { id: 's1', traceId: 'tr:long', createdAt: '2026-08-13T10:00:04.200', executionLayer: 'skill', durationMs: 25600, status: 'success', agentId: 'skill:simulation-learn-turn' }
    ]);
    expect(spans1).toHaveLength(1);
    expect(spans1[0].gatewayDurMs).toBe(11400);
    expect(spans1[0].agent).toBe('simulation-learn-turn');
  });

  it('W2 修窗：短调用仍受 1500ms 兜底窗口约束（长耗时网关行不误配短 skill 行）', () => {
    const spans1 = mapLogsToSpans([
      // 同 trace 两条调用：第一条网关 60s（skill 行缺失），第二条 skill 200ms 与前者时间差 3s
      { id: 'g1', traceId: 'tr:guard', createdAt: '2026-08-13T10:00:00.000', executionLayer: 'api-gateway', durationMs: 60000, status: 'success' },
      { id: 's1', traceId: 'tr:guard', createdAt: '2026-08-13T10:00:03.000', executionLayer: 'skill', durationMs: 200, status: 'success', agentId: 'skill:teaching-turn' }
    ]);
    // skill 行 200ms → 窗口 = max(1500, 200) = 1500ms < 3s → 不配对，两行独立
    expect(spans1).toHaveLength(2);
    expect(spans1.find((x) => x.execLayer === 'api-gateway')?.gatewayDurMs).toBeUndefined();
  });

  it('W2 修窗：window 下限 1500ms，且随两记录 durationMs 较小值缩放', () => {
    expect(gatewayPairWindowMs(200, 100)).toBe(1500);
    expect(gatewayPairWindowMs(25600, 11400)).toBe(11400);
    expect(gatewayPairWindowMs(3000, 8000)).toBe(3000);
  });

  it('preserveOrder：保留服务端行序（耗时排序不再被前端 ts 降序覆盖，FN2）', () => {
    // 服务端按 durationMs desc 返回：最大耗时在最前，但时间戳恰是最旧（会被时间降序打乱）
    const items = [
      { id: 'a', createdAt: '2026-08-13T10:00:00.000', durationMs: 9000, status: 'success' },
      { id: 'b', createdAt: '2026-08-13T10:00:30.000', durationMs: 4000, status: 'success' },
      { id: 'c', createdAt: '2026-08-13T10:00:10.000', durationMs: 1000, status: 'success' },
    ];
    // 默认行为：按时间倒序重排 → b, c, a
    expect(mapLogsToSpans(items).map((s) => s.id)).toEqual(['b', 'c', 'a']);
    // preserveOrder：保持服务端返回序 → a, b, c
    expect(mapLogsToSpans(items, { preserveOrder: true }).map((s) => s.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('live.mergeSpanPages（W1 瀑布服务端分页追加：去重 + 跨页同 trace 重算 startMs）', () => {  const span = (id: string, traceId: string, ts: number, startMs: number, durationMs: number, extra: Partial<TraceSpan> = {}): TraceSpan => ({
    id, traceId, ts, startMs, durationMs, status: 'ok' as const,
    kind: 'call' as const, agent: 'a', stage: 's', title: 't', detail: '', ...extra
  });

  it('按 span id 去重（新页覆盖旧行），样本内重复 id 不双列', () => {
    const existing = [
      span('a1', 'tr:1', 1000, 0, 100),
      span('b1', 'tr:1', 1200, 200, 50)
    ];
    const incoming = [
      span('b1', 'tr:1', 1200, 999, 55),
      span('c1', 'tr:1', 1500, 0, 80)
    ];
    const merged = mergeSpanPages(existing, incoming);
    expect(merged).toHaveLength(3);
    expect(merged.find((x) => x.id === 'b1')?.durationMs).toBe(55);
  });

  it('跨页同 trace：新页行 startMs 以该 trace 最早 ts 为起点重算（不再按页内局部起点偏移）', () => {
    const existing = [
      span('a1', 'tr:x', 10_000, 0, 100)
    ];
    const incoming = [
      span('d1', 'tr:x', 10_400, 0, 300)
    ];
    const merged = mergeSpanPages(existing, incoming);
    expect(merged.find((x) => x.id === 'a1')?.startMs).toBe(0);
    expect(merged.find((x) => x.id === 'd1')?.startMs).toBe(400);
  });
});

describe('live.recentActivityText（P2 recency：由 24h 逐小时脉搏推「最近真实调用」一句话）', () => {
  const empty24 = (): Array<{ label?: string; calls: number }> => Array.from({ length: 24 }, () => ({ calls: 0 }));

  it('取最后一个有调用的桶：label + 约 N 小时前（滚动窗口末位=当前小时）', () => {
    const pulse = empty24();
    pulse[20] = { label: '09:00', calls: 5 };
    expect(recentActivityText(pulse)).toBe('最近真实调用 09:00（约 3 小时前）');
  });

  it('当前小时有调用 → 「1 小时内」', () => {
    const pulse = empty24();
    pulse[23] = { label: '14:00', calls: 2 };
    expect(recentActivityText(pulse)).toBe('最近真实调用 14:00（1 小时内）');
  });

  it('前一小时有调用 → 「约 1 小时前」', () => {
    const pulse = empty24();
    pulse[22] = { label: '13:00', calls: 1 };
    expect(recentActivityText(pulse)).toBe('最近真实调用 13:00（约 1 小时前）');
  });

  it('无 label 桶回退下标小时（与 peak 兜底同规则）', () => {
    const pulse = empty24();
    pulse[10] = { calls: 1 };
    expect(recentActivityText(pulse)).toBe('最近真实调用 10:00（约 13 小时前）');
  });

  it('24h 全空 / 空数组 → null（调用方不渲染，不拿「—」冒充时间）', () => {
    expect(recentActivityText(empty24())).toBeNull();
    expect(recentActivityText([])).toBeNull();
  });
});

describe('live.isVirtualsSnapshotStale', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');

  it('创建/变更时间晚于快照 → 必须重拉', () => {
    expect(isVirtualsSnapshotStale(now - 5_000, now, now)).toBe(true);
  });

  it('快照在进页软 TTL 内 → 不重复请求', () => {
    expect(isVirtualsSnapshotStale(now - 30_000, now - 60_000, now)).toBe(false);
  });

  it('快照超过 60 秒 → 进页重拉一次，避免旧 KPI 当现状', () => {
    expect(isVirtualsSnapshotStale(now - 61_000, 0, now)).toBe(true);
  });

  it('从未拉过（fetchedAt=0）→ 必须重拉', () => {
    expect(isVirtualsSnapshotStale(0, 0, now)).toBe(true);
  });
});
