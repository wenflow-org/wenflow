/**
 * 总览 /overview/stats 脉搏聚合测试（P0-1：全量聚合替代 take:50 抽样）
 * - buildHourlyTrend 纯函数：总数=各小时和 / 时间窗过滤 / 空窗口 / 超时与错误分类
 * - 路由级：mock prisma 注入 >50 行 24h 日志，断言响应聚合数=全量行数（无 50 截断）
 */

const mockAgentCallLogs = {
  groupBy: jest.fn(),
  count: jest.fn(),
  findMany: jest.fn(),
};

const mockPrisma = {
  users: { count: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
  teaching_sessions: { findMany: jest.fn() },
  learning_paths: { count: jest.fn(), findMany: jest.fn() },
  subtasks: { count: jest.fn() },
  goal_conversations: { count: jest.fn() },
  agent_call_logs: mockAgentCallLogs,
  llm_execution_attempts: { aggregate: jest.fn(), groupBy: jest.fn(), findMany: jest.fn() },
};

jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }));

jest.mock('../../../config/telemetry-database', () => ({
  __esModule: true,
  default: jest.requireMock('../../../config/database').default,
  isTelemetryDatabaseSplit: () => false
}));
jest.mock('../../../config/system-database', () => ({
  __esModule: true,
  default: { $executeRawUnsafe: jest.fn().mockResolvedValue([]), $disconnect: jest.fn() },
}));

import { buildHourlyTrend, classifyFailureCategory, buildErrorCategoryWhere, clearOverviewStatsCache } from '../platform';
import router from '../platform';

type RouteHandler = (req: unknown, res: unknown, next?: unknown) => unknown

interface RouteLayer {
  route?: {
    path?: string
    methods?: Record<string, boolean | undefined>
    stack?: Array<{ handle: RouteHandler }>
  }
}

type QueryArgs = {
  select?: Record<string, unknown>
  where?: Record<string, unknown>
}

type TrendBucket = { total: number; timeout: number; error: number }
type FailureCategoryRow = { category: string; count: number }

type OverviewPayload = {
  agents: {
    last24h: TrendBucket[]
    last24hTotal: number
    last24hPeak: string
    totalCalls: number
    totalCallsAll: number
    todayCalls: number
    todayCallsAll: number
    todayCallsVirtual: number
    todayCallsBaseline: number
    todayEffectiveCalls: number
    todayFailed: number
    todayAborted: number
    todayUpstreamFailed: number
    todayRawFailed: number
    todaySuccessRate: string | null
    topSkills: Array<{
      agentId: string
      calls: number
      failed: number
      aborted: number
      upstreamFailed: number
      rawCalls: number
      rawFailed: number
      successRate: number | null
    }>
    trend7d: Array<{ date: string; calls: number; failed: number; aborted: number; upstreamFailed: number; rawFailed: number }>
  }
  usage: {
    failures7d: FailureCategoryRow[]
    excludedFailures7d: FailureCategoryRow[]
    failed7d: number
    rawFailed7d: number
    aborted7d: number
    upstreamFailed7d: number
    effectiveCalls7d: number
    logFailed7d: number
    calls7d: number
    calls7dAll: number
    totalTokens7d: number
    totalTokens7dAll: number
    models7d: Array<{ model: string; calls: number; tokens: number }>
    todayCostUsd: number
    todayCostCalls: number
    todayCostUsdAll: number
    /** R18：Skill 目录全量（与 /admin/skills?range=7d 累加同源） */
    skillCalls7d?: number
    skillEffectiveCalls7d?: number
    skillFailed7d?: number
    skillAborted7d?: number
    skillUpstreamFailed7d?: number
    skillCount7d?: number
  }
  users: {
    newTodayBaseline: number
    activeTodayBaseline: number
  }
}

type TestResponse = {
  status: jest.Mock
  json: jest.Mock
}

function getRouteHandler(path: string, method: 'get' | 'post'): RouteHandler {
  const stack = (router as unknown as { stack?: RouteLayer[] }).stack ?? [];
  const layer = stack.find((item) => item.route?.path === path && item.route?.methods?.[method]);
  const handler = layer?.route?.stack?.[layer.route.stack.length - 1]?.handle;
  if (!handler) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`);
  return handler;
}

function createResponse(): TestResponse {
  const res: TestResponse = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

function hourLabel(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:00`;
}

describe('buildHourlyTrend（24h 脉搏全量聚合）', () => {
  // 固定锚点（本地时区）：窗口起点 = 当前整点 - 23h
  const now = new Date(2026, 7, 13, 13, 30, 0, 0);
  const windowStart = new Date(2026, 7, 12, 14, 0, 0, 0);

  const log = (
    y: number, mo: number, d: number, h: number, mi = 0,
    success = true, errorCode: string | null = null, errorCategory: string | null = null
  ) => ({ calledAt: new Date(y, mo, d, h, mi, 0, 0), success, errorCode, errorCategory });

  beforeEach(() => jest.clearAllMocks());

  it('总数 = 各小时之和（跨 3 小时分布，含失败/超时行）', () => {
    const rows = [
      ...Array.from({ length: 42 }, (_, i) => log(2026, 7, 13, 11, 5 + (i % 50), i % 7 !== 0, 'ERR_X')),
      ...Array.from({ length: 7 }, (_, i) => log(2026, 7, 12, 15, 10 + i, i % 2 === 0, 'ATTEMPT_TIMEOUT')),
      log(2026, 7, 13, 13, 0),
    ];
    const trend = buildHourlyTrend(rows, windowStart, now);

    expect(trend).toHaveLength(24);
    expect(trend[0].label).toBe('14:00');
    expect(trend[23].label).toBe('13:00');
    const total = trend.reduce((s, b) => s + b.total, 0);
    expect(total).toBe(50);

    const h11 = trend.find((b) => b.label === '11:00');
    const h15 = trend.find((b) => b.label === '15:00');
    const h13 = trend.find((b) => b.label === '13:00');
    expect(h11?.total).toBe(42);
    expect(h11?.error).toBe(6);
    expect(h11?.timeout).toBe(0);
    expect(h15?.total).toBe(7);
    expect(h15?.timeout).toBe(3);
    expect(h13?.total).toBe(1);
  });

  it('时间窗过滤：窗口起点前 1 分钟与未来日志不计入，边界点计入', () => {
    const rows = [
      log(2026, 7, 12, 13, 59),      // 窗口前 1 分钟 → 丢弃
      log(2026, 7, 12, 14, 0),       // 恰在窗口起点 → 计入
      log(2026, 7, 13, 13, 29),      // 当前小时 → 计入
      { calledAt: new Date(2026, 7, 13, 13, 31, 0, 0), success: true, errorCode: null, errorCategory: null }, // 未来 → 丢弃
    ];
    const trend = buildHourlyTrend(rows, windowStart, now);

    const total = trend.reduce((s, b) => s + b.total, 0);
    expect(total).toBe(2);
    expect(trend[0].total).toBe(1); // 14:00 边界桶
    expect(trend[23].total).toBe(1); // 13:00 桶
  });

  it('空窗口 → 24 个全零桶，标签自 23h 前整点起', () => {
    const trend = buildHourlyTrend([], windowStart, now);

    expect(trend).toHaveLength(24);
    expect(trend.every((b) => b.total === 0 && b.error === 0 && b.timeout === 0)).toBe(true);
    expect(trend[0].label).toBe('14:00');
    expect(trend[23].label).toBe('13:00');
    expect(trend[0].time).toBe(new Date(2026, 7, 12, 14, 0, 0, 0).toISOString());
  });

  it('错误分类：errorCategory=provider_timeout 计入 timeout；普通失败计入 error；成功不计', () => {
    const rows = [
      { ...log(2026, 7, 13, 13, 0, false, 'SOME_CODE'), errorCategory: 'provider_timeout' },
      { ...log(2026, 7, 13, 12, 0, false, 'ERR_X'), errorCategory: null },
      { ...log(2026, 7, 13, 12, 1, false, 'ETIMEDOUT'), errorCategory: null },
      log(2026, 7, 13, 11, 0, true),
    ];
    const trend = buildHourlyTrend(rows, windowStart, now);

    const total = trend.reduce((s, b) => s + b.total, 0);
    expect(total).toBe(4);
    expect(trend.find((b) => b.label === '13:00')?.timeout).toBe(1);
    expect(trend.find((b) => b.label === '12:00')?.error).toBe(1);
    expect(trend.find((b) => b.label === '12:00')?.timeout).toBe(1);
    expect(trend.find((b) => b.label === '11:00')?.total).toBe(1);
    expect(trend.find((b) => b.label === '11:00')?.error).toBe(0);
  });
});

describe('classifyFailureCategory（调用级失败归因分类）', () => {
  it('有 errorCategory 列 → 直接采用（小写归一）', () => {
    expect(classifyFailureCategory({ errorCategory: 'rate_limit', errorCode: null, error: null })).toBe('rate_limit');
    expect(classifyFailureCategory({ errorCategory: 'PROVIDER_HTTP', errorCode: null, error: null })).toBe('provider_http');
  });

  it('空类别 + CALLER_ABORTED / cancel 文本 → caller_abort', () => {
    expect(classifyFailureCategory({ errorCategory: null, errorCode: 'CALLER_ABORTED', error: 'request canceled' })).toBe('caller_abort');
    expect(classifyFailureCategory({ errorCategory: null, errorCode: null, error: 'API request canceled' })).toBe('caller_abort');
  });

  it('空类别 + 超时信号 → provider_timeout', () => {
    expect(classifyFailureCategory({ errorCategory: null, errorCode: 'ETIMEDOUT', error: null })).toBe('provider_timeout');
    expect(classifyFailureCategory({ errorCategory: null, errorCode: null, error: 'deadline exceeded' })).toBe('provider_timeout');
  });

  it('空类别 + 限流信号 → rate_limit', () => {
    expect(classifyFailureCategory({ errorCategory: null, errorCode: 'RATE_LIMITED', error: null })).toBe('rate_limit');
    expect(classifyFailureCategory({ errorCategory: null, errorCode: '429', error: null })).toBe('rate_limit');
    expect(classifyFailureCategory({ errorCategory: null, errorCode: null, error: 'request throttled by upstream' })).toBe('rate_limit');
  });

  it('空类别且无已知信号 → internal', () => {
    expect(classifyFailureCategory({ errorCategory: null, errorCode: 'SKILL_EXECUTION_FAILED', error: 'boom' })).toBe('internal');
    expect(classifyFailureCategory({ errorCategory: null, errorCode: null, error: null })).toBe('internal');
  });

  it('triage 兜底（2026-10-21）：启发式落 internal 的行采用 triageCategory', () => {
    expect(classifyFailureCategory({ errorCategory: null, errorCode: 'RETRY_BUDGET_EXHAUSTED', error: 'attempts exhausted', triageCategory: 'provider_http' })).toBe('provider_http');
    expect(classifyFailureCategory({ errorCategory: null, errorCode: null, error: 'bad json', triageCategory: 'protocol' })).toBe('protocol');
  });

  it('triage 不覆盖启发式三类（T5 实测与 jev 全一致），也不覆盖网关列', () => {
    expect(classifyFailureCategory({ errorCategory: null, errorCode: 'ETIMEDOUT', error: null, triageCategory: 'rate_limit' })).toBe('provider_timeout');
    expect(classifyFailureCategory({ errorCategory: null, errorCode: 'CALLER_ABORTED', error: null, triageCategory: 'rate_limit' })).toBe('caller_abort');
    expect(classifyFailureCategory({ errorCategory: 'network', errorCode: null, error: null, triageCategory: 'rate_limit' })).toBe('network');
  });

  it('triage 非法值/大小写归一：合法词表内小写采用，词表外忽略', () => {
    expect(classifyFailureCategory({ errorCategory: null, errorCode: null, error: null, triageCategory: 'PROTOCOL' })).toBe('protocol');
    expect(classifyFailureCategory({ errorCategory: null, errorCode: null, error: null, triageCategory: 'made_up' })).toBe('internal');
    expect(classifyFailureCategory({ errorCategory: null, errorCode: null, error: null, triageCategory: null })).toBe('internal');
  });
});

describe('buildErrorCategoryWhere（/agents/logs 类别筛选，与归因同口径）', () => {
  it('空类别 → null（不筛选）', () => {
    expect(buildErrorCategoryWhere('')).toBeNull();
    expect(buildErrorCategoryWhere(null as unknown as string)).toBeNull();
  });

  it('caller_abort → 列值 OR 空类别启发式 OR triage 兜底臂', () => {
    const where = buildErrorCategoryWhere('caller_abort');
    expect(where!.OR).toHaveLength(3);
    expect(where!.OR[0]).toEqual({ errorCategory: 'caller_abort' });
    expect(where!.OR[1]).toEqual({
      errorCategory: null,
      OR: [{ errorCode: { contains: 'CALLER_ABORTED' } }, { error: { contains: 'cancel' } }],
    });
    expect(where!.OR[2]).toMatchObject({ errorCategory: null, triageCategory: 'caller_abort' });
  });

  it('provider_timeout → 列值 OR 超时信号', () => {
    const where = buildErrorCategoryWhere('provider_timeout');
    expect(where!.OR[0]).toEqual({ errorCategory: 'provider_timeout' });
    expect(where!.OR[1]).toHaveProperty('errorCategory', null);
    expect(where!.OR[1]).toHaveProperty('OR');
  });

  it('internal → 列值 OR 排除 abort/timeout/rate 的空类别行（且排除已被分诊改判的行）', () => {
    const where = buildErrorCategoryWhere('internal');
    expect(where!.OR[0]).toEqual({ errorCategory: 'internal' });
    const inner = where!.OR[1] as unknown as { AND: unknown[] };
    expect(inner.AND).toHaveLength(4);
    expect(inner.AND[0]).toEqual({ NOT: { OR: [{ errorCode: { contains: 'CALLER_ABORTED' } }, { error: { contains: 'cancel' } }] } });
    expect(inner.AND[3]).toEqual({ OR: [{ triageCategory: null }, { triageCategory: 'internal' }] });
  });

  it('未知类别 → 列值精确匹配 OR triage 兜底臂（排除启发式三信号）', () => {
    const where = buildErrorCategoryWhere('quota');
    expect(where!.OR).toHaveLength(2);
    expect(where!.OR[0]).toEqual({ errorCategory: 'quota' });
    const triageArm = where!.OR[1] as unknown as { errorCategory: unknown; triageCategory: unknown; AND: unknown[] };
    expect(triageArm).toMatchObject({ errorCategory: null, triageCategory: 'quota' });
    expect(triageArm.AND).toHaveLength(3);
  });

  it('provider_http → 列值 OR triage 兜底臂（分诊改判行可下钻）', () => {
    const where = buildErrorCategoryWhere('provider_http');
    expect(where!.OR).toHaveLength(2);
    expect(where!.OR[0]).toEqual({ errorCategory: 'provider_http' });
    expect(where!.OR[1]).toMatchObject({ errorCategory: null, triageCategory: 'provider_http' });
  });
});

describe('GET /overview/stats 脉搏全量聚合（路由级，无 50 条截断）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearOverviewStatsCache();

    mockPrisma.users.count.mockResolvedValue(0);
    // 默认一个真实用户 u1：扫描行按 userId 归属分桶（real/virtual 端内 Set 判定），
    // 注入行带 userId: 'u1' 即计入真实口径
    mockPrisma.users.findMany.mockResolvedValue([{ id: 'u1' }]);
    mockPrisma.teaching_sessions.findMany.mockResolvedValue([]);
    mockPrisma.learning_paths.count.mockResolvedValue(0);
    mockPrisma.learning_paths.findMany.mockResolvedValue([]);
    mockPrisma.subtasks.count.mockResolvedValue(0);
    mockPrisma.goal_conversations.count.mockResolvedValue(0);
    mockAgentCallLogs.groupBy.mockResolvedValue([]);
    mockAgentCallLogs.count.mockResolvedValue(0);
    mockPrisma.llm_execution_attempts.aggregate.mockResolvedValue({ _sum: { totalTokens: null }, _count: 0 });
    mockPrisma.llm_execution_attempts.groupBy.mockResolvedValue([]);
    mockPrisma.llm_execution_attempts.findMany.mockResolvedValue([]);
  });

  it('注入 120 行（>50）→ 响应 24h 总数=120、高峰=当前小时、24 桶之和=120', async () => {
    const now = new Date();
    const rows = Array.from({ length: 120 }, (_, i) => ({
      id: `trend-${i}`,
      calledAt: now,
      success: i % 3 !== 0,
      userId: 'u1',
      agentId: 'skill:demo',
      errorCode: i % 3 === 0 ? 'ATTEMPT_TIMEOUT' : null,
      errorCategory: null,
      error: null,
    }));
    // 趋势查询：窄 select（无 output）→ 全量行；wrapup 查询：select.output → 空
    mockAgentCallLogs.findMany.mockImplementation((args: QueryArgs) =>
      args?.select?.output ? Promise.resolve([]) : Promise.resolve(rows)
    );

    const handler = getRouteHandler('/overview/stats', 'get');
    const res = createResponse();
    await handler({}, res);

    expect(res.status).not.toHaveBeenCalled();
    const payload = res.json.mock.calls[0][0].data as OverviewPayload;
    const buckets = payload.agents.last24h;

    expect(buckets).toHaveLength(24);
    const sum = buckets.reduce((s, b) => s + b.total, 0);
    expect(sum).toBe(120);
    expect(payload.agents.last24hTotal).toBe(120);
    expect(payload.agents.last24hPeak).toBe(hourLabel(now));

    const current = buckets[buckets.length - 1];
    expect(current.total).toBe(120);
    expect(current.timeout).toBe(40);
    expect(current.error).toBe(0);

    // 口径统一：归因之和 == failed7d（同表同源，无「234 vs 168」式分叉）
    const attributionSum = payload.usage.failures7d.reduce((s, f) => s + f.count, 0);
    expect(attributionSum).toBe(payload.usage.failed7d);
  });

  it('失败归因（调用级）：列值类别 + 空类别启发式归并，之和恒等于 failed7d', async () => {
    const now = new Date();
    const failureRows = [
      { calledAt: now, userId: 'u1', agentId: 'skill:demo', errorCategory: 'caller_abort', errorCode: 'CALLER_ABORTED', error: 'API request canceled' },
      { calledAt: now, userId: 'u1', agentId: 'skill:demo', errorCategory: 'caller_abort', errorCode: 'CALLER_ABORTED', error: 'API request canceled' },
      { calledAt: now, userId: 'u1', agentId: 'skill:demo', errorCategory: null, errorCode: 'CALLER_ABORTED', error: 'request canceled' },
      { calledAt: now, userId: 'u1', agentId: 'skill:demo', errorCategory: null, errorCode: null, error: 'request canceled' },
      { calledAt: now, userId: 'u1', agentId: 'skill:demo', errorCategory: 'protocol', errorCode: 'INVALID_RESPONSE_SCHEMA', error: 'bad envelope' },
      { calledAt: now, userId: 'u1', agentId: 'skill:demo', errorCategory: null, errorCode: 'ETIMEDOUT', error: null },
      { calledAt: now, userId: 'u1', agentId: 'skill:demo', errorCategory: null, errorCode: 'SKILL_EXECUTION_FAILED', error: 'boom' },
      { calledAt: now, userId: 'u1', agentId: 'skill:demo', errorCategory: null, errorCode: null, error: null },
    ];
    mockAgentCallLogs.findMany.mockImplementation((args: QueryArgs) =>
      args?.select?.output ? Promise.resolve([]) : Promise.resolve(failureRows)
    );

    const handler = getRouteHandler('/overview/stats', 'get');
    const res = createResponse();
    await handler({}, res);

    const usage = res.json.mock.calls[0][0].data.usage as OverviewPayload['usage'];
    // R16：caller_abort 与上游失败不计入有效失败；rawFailed7d = 有效失败 + 中止 + 上游
    expect(usage.failed7d).toBe(3);
    expect(usage.rawFailed7d).toBe(8);
    expect(usage.aborted7d).toBe(4);
    expect(usage.upstreamFailed7d).toBe(1);
    expect(usage.effectiveCalls7d).toBe(3);
    const byCategory = Object.fromEntries(usage.failures7d.map((f) => [f.category, f.count] as [string, number]));
    expect(byCategory.caller_abort).toBeUndefined();
    expect(byCategory.protocol).toBe(1);
    expect(byCategory.provider_timeout).toBeUndefined();
    expect(byCategory.internal).toBe(2);
    expect(usage.failures7d.reduce((s, f) => s + f.count, 0)).toBe(3);
    const excluded = Object.fromEntries(usage.excludedFailures7d.map((f) => [f.category, f.count] as [string, number]));
    expect(excluded.caller_abort).toBe(4);
    expect(excluded.provider_timeout).toBe(1);
    expect(usage.excludedFailures7d.reduce((s, f) => s + f.count, 0)).toBe(5);
    // 归因不丢行：有效归因 + 剔除归因 = 原始失败
    expect(usage.failures7d.reduce((s, f) => s + f.count, 0) + usage.excludedFailures7d.reduce((s, f) => s + f.count, 0)).toBe(usage.rawFailed7d);
  });

  it('R16 caller_abort 口径统一：原始 18 = 有效 8 + 中止 10，失败 3 / 失败率 37.5% 按有效调用计（Top5 与今日成功率同源）', async () => {
    const now = new Date();
    const mk = (success: boolean, errorCategory: string | null, errorCode: string | null) => ({
      calledAt: now, success, userId: 'u1', agentId: 'skill:profile-learning-predict',
      errorCategory, errorCode, error: null, triageCategory: null,
    });
    const rows = [
      ...Array.from({ length: 5 }, () => mk(true, null, null)),
      ...Array.from({ length: 3 }, () => mk(false, 'internal', 'SKILL_EXECUTION_FAILED')),
      ...Array.from({ length: 10 }, () => mk(false, 'caller_abort', 'CALLER_ABORTED')),
    ];
    mockAgentCallLogs.findMany.mockImplementation((args: QueryArgs) =>
      args?.select?.output ? Promise.resolve([]) : Promise.resolve(rows)
    );

    const handler = getRouteHandler('/overview/stats', 'get');
    const res = createResponse();
    await handler({}, res);

    const payload = res.json.mock.calls[0][0].data as OverviewPayload;
    const usage = payload.usage;
    // 原始 18 = 有效 8 + 中止 10；失败 3 是有效调用内的失败，不含 10 条 caller_abort
    expect(usage.calls7d).toBe(18);
    expect(usage.effectiveCalls7d).toBe(8);
    expect(usage.failed7d).toBe(3);
    expect(usage.aborted7d).toBe(10);
    expect(usage.upstreamFailed7d).toBe(0);
    expect(usage.rawFailed7d).toBe(13);
    expect(usage.failures7d).toEqual([{ category: 'internal', count: 3 }]);
    expect(usage.excludedFailures7d).toEqual([{ category: 'caller_abort', count: 10 }]);
    // Top5 与 Skill 目录/详情同口径：有效调用 8 / 失败 3 / 中止 10 / 失败率 3÷8=37.5%
    expect(payload.agents.topSkills).toEqual([{
      agentId: 'skill:profile-learning-predict',
      calls: 8, failed: 3, aborted: 10, upstreamFailed: 0,
      rawCalls: 18, rawFailed: 13, successRate: 62.5,
    }]);
    // 今日 KPI 同源：原始 18 次，有效 8 次，成功 5 → 62.5%；失败 3（不是 13）
    expect(payload.agents.todayCalls).toBe(18);
    expect(payload.agents.todayEffectiveCalls).toBe(8);
    expect(payload.agents.todayFailed).toBe(3);
    expect(payload.agents.todayAborted).toBe(10);
    expect(payload.agents.todayRawFailed).toBe(13);
    expect(payload.agents.todaySuccessRate).toBe('62.5');
    // 趋势桶同口径：failed 只计有效失败，aborted 单列，rawFailed 可对账
    const todayBucket = payload.agents.trend7d[payload.agents.trend7d.length - 1];
    expect(todayBucket).toMatchObject({ failed: 3, aborted: 10, rawFailed: 13 });
  });

  /* R18 跨页口径统一：总览表尾「Skill 目录全量」= Skill 目录 35 个 Skill 的累加，
     同一 classifyFailureKind（error 文本 'API request canceled' 判 caller_abort，与目录同源），
     非虚拟账号；path-agent 等编排器只进业务层全量，不进 Top5 / Skill 目录全量。 */
  it('R18 Skill 目录全量对账：error 文本 cancel 判中止、目录外调用方不入 skillCalls7d，Top5 逐 Skill 同口径', async () => {
    const now = new Date();
    const mk = (agentId: string, success: boolean, errorCategory: string | null, errorCode: string | null, error: string | null) => ({
      calledAt: now, success, userId: 'u1', agentId, errorCategory, errorCode, error, triageCategory: null,
    });
    const rows = [
      ...Array.from({ length: 10 }, () => mk('skill:goal-conversation', true, null, null, null)),
      ...Array.from({ length: 2 }, () => mk('skill:goal-conversation', false, null, 'SKILL_EXECUTION_FAILED', 'API request canceled')),
      ...Array.from({ length: 3 }, () => mk('path-agent', true, null, null, null)),
    ];
    mockAgentCallLogs.findMany.mockImplementation((args: QueryArgs) =>
      args?.select?.output ? Promise.resolve([]) : Promise.resolve(rows)
    );

    const handler = getRouteHandler('/overview/stats', 'get');
    const res = createResponse();
    await handler({}, res);
    const payload = res.json.mock.calls[0][0].data as OverviewPayload;
    const usage = payload.usage;

    // 业务层全量（非虚拟、含编排器）：原始 15 = 有效 13 + 中止 2
    expect(usage.calls7d).toBe(15);
    expect(usage.effectiveCalls7d).toBe(13);
    expect(usage.aborted7d).toBe(2);
    // Skill 目录全量（不含 path-agent）：原始 12 = 有效 10 + 中止 2，与 /admin/skills 累加相等
    expect(usage.skillCalls7d).toBe(12);
    expect(usage.skillEffectiveCalls7d).toBe(10);
    expect(usage.skillAborted7d).toBe(2);
    expect(usage.skillUpstreamFailed7d).toBe(0);
    expect(usage.skillFailed7d).toBe(0);
    expect(usage.skillCalls7d).toBe(usage.skillEffectiveCalls7d! + usage.skillAborted7d! + usage.skillUpstreamFailed7d!);

    // Top5：goal-conversation 与目录/详情逐 Skill 同口径（原始 12 = 有效 10 + 中止 2，失败 0）
    const goal = payload.agents.topSkills.find((s) => s.agentId === 'skill:goal-conversation')!;
    expect(goal).toMatchObject({ calls: 10, failed: 0, aborted: 2, upstreamFailed: 0, rawCalls: 12, successRate: 100 });
    // path-agent 是编排器不是 Skill：不进 Top5，也不计入 Skill 目录全量（业务层全量仍含它）
    expect(payload.agents.topSkills.some((s) => s.agentId === 'path-agent')).toBe(false);
    expect(payload.agents.topSkills.map((s) => s.agentId)).toEqual(['skill:goal-conversation']);
  });

  it('R5 口径：agent/llm 统计按真实用户 id 过滤，且全量副口径字段返回', async () => {
    const now = new Date();
    // 今日 24 行：12 真实（8 成功/4 失败）+ 12 虚拟（userId=virt1，全成功）。
    // 性能批 2026-10-01 后单扫不带 userId 过滤，real/virtual 在端内 Set 分桶，
    // 因此行数据本身必须携带归属，口径由 users.findMany 的两个 id 集合决定。
    const mkRow = (i: number, userId: string) => ({
      id: `row-${userId}-${i}`,
      calledAt: now,
      success: userId === 'virt1' ? true : i % 3 !== 0,
      userId,
      agentId: 'skill:demo',
      errorCode: userId !== 'virt1' && i % 3 === 0 ? 'ATTEMPT_TIMEOUT' : null,
      errorCategory: null,
      error: null,
    });
    const rows = [
      ...Array.from({ length: 12 }, (_, i) => mkRow(i, 'real1')),
      ...Array.from({ length: 12 }, (_, i) => mkRow(i, 'virt1')),
    ];
    mockAgentCallLogs.findMany.mockImplementation((args: QueryArgs) =>
      args?.select?.output ? Promise.resolve([]) : Promise.resolve(rows)
    );
    // 用户口径：2026-10-09 起真实/虚拟集合改为「全表取回 → 按 isTestAccountUser + isVirtualLearner 判定」。
    // 两次扫描都不带 where：① 身份扫描（select 含 isVirtualLearner）→ 真实 id 集合；
    // ② 全部 id（select 只有 id）→ 与①差集构成虚拟口径（故②需带 virt2）。
    mockPrisma.users.findMany.mockImplementation((args: QueryArgs) => {
      if (args?.select?.isVirtualLearner) {
        return Promise.resolve([
          { id: 'real1', email: 'r1@example.com', name: '甲', isVirtualLearner: false },
          { id: 'real2', email: 'r2@example.com', name: '乙', isVirtualLearner: false },
          { id: 'virt1', email: 'virtual_1@test.local', name: '虚拟', isVirtualLearner: true },
        ]);
      }
      if (!args?.where) {
        return Promise.resolve([{ id: 'real1' }, { id: 'real2' }, { id: 'virt1' }, { id: 'virt2' }]);
      }
      return Promise.resolve([]);
    });
    // 全量累计（10 分钟长缓存子层）：2026-10-04 性能批后不再 groupBy（Prisma 对
    // userId IN + GROUP BY success 会退化成 success 索引全表扫），改为 6 笔等值 count 相减：
    // 真实业务 = 真实全量 − 真实 gateway；全量业务 = 全量 − gateway。
    // 数值按原 groupBy 夹具拆解：真实业务 12（8 成功）、全量业务 24。
    mockAgentCallLogs.count.mockImplementation((args?: QueryArgs) => {
      const w = args?.where || {};
      const hasUser = !!w.userId;
      const isGateway = w.executionLayer === 'api-gateway';
      if (hasUser && isGateway) return Promise.resolve(w.success === false ? 0 : 4);
      if (hasUser) return Promise.resolve(w.success === true ? 12 : 16);
      if (isGateway) return Promise.resolve(6);
      return Promise.resolve(30);
    });
    // LLM 单扫：startedAt 窗口、无 userId 过滤（端内分桶）；真实 12×2.5 万 + 虚拟 12×7.5 万
    mockPrisma.llm_execution_attempts.findMany.mockResolvedValue([
      ...Array.from({ length: 12 }, (_, i) => ({ userId: 'real1', resolvedModel: 'm1', totalTokens: 25000, startedAt: now, id: `lr-${i}` })),
      ...Array.from({ length: 12 }, (_, i) => ({ userId: 'virt1', resolvedModel: 'm1', totalTokens: 75000, startedAt: now, id: `lv-${i}` })),
    ]);
    mockPrisma.llm_execution_attempts.groupBy.mockResolvedValue([
      { userId: 'real1', resolvedModel: 'm1', _count: { _all: 12 }, _sum: { totalTokens: 300000 } },
      { userId: 'virt1', resolvedModel: 'm1', _count: { _all: 12 }, _sum: { totalTokens: 900000 } },
    ]);

    const handler = getRouteHandler('/overview/stats', 'get');
    const res = createResponse();
    await handler({}, res);

    const payload = res.json.mock.calls[0][0].data as OverviewPayload;

    // 真实用户 id 集合来自 users.findMany（REAL_USER_WHERE 过滤）
    expect(mockPrisma.users.findMany).toHaveBeenCalledWith(expect.objectContaining({ select: { id: true } }));

    // 真实口径：userId in 过滤仍注入到全量累计计数（长缓存子层，等值 count 形态）
    const agentCountWheres = mockAgentCallLogs.count.mock.calls.map((c) => c[0]?.where || {});
    const realUserCountWhere = agentCountWheres.find((w) => w.userId && !w.executionLayer);
    expect(realUserCountWhere?.userId).toEqual({ in: ['real1', 'real2'] });

    // 单扫窗口：agent/llm 都是纯时间窗（无 userId 过滤，端内分桶）
    const agentScanWhere = mockAgentCallLogs.findMany.mock.calls.find(
      (c) => (c[0] as QueryArgs | undefined)?.select && !(c[0] as QueryArgs).select?.output
    )?.[0].where;
    expect(agentScanWhere.calledAt).toBeDefined();
    expect(agentScanWhere.userId).toBeUndefined();
    const llmScan = mockPrisma.llm_execution_attempts.groupBy.mock.calls.find(
      (c) => !(c[0] as QueryArgs | undefined)?.where?.promptCacheHitTokens
    )?.[0]
      ?? mockPrisma.llm_execution_attempts.findMany.mock.calls[0]?.[0];
    expect(llmScan.where.startedAt).toBeDefined();
    expect(llmScan.where.userId).toBeUndefined();

    // P1-9 回归：subtasks 归属必须按 userId 过滤。
    // subtasks.users 关系建在 usersId 上、生产创建路径从不写入（恒 null），旧写法用 users 关系过滤恒为 0。
    const subtaskWheres = mockPrisma.subtasks.count.mock.calls.map((c) => c[0]?.where);
    expect(subtaskWheres.length).toBeGreaterThanOrEqual(2);
    for (const w of subtaskWheres) {
      expect(w.userId).toEqual({ in: ['real1', 'real2'] });
      expect(w.users).toBeUndefined();
    }

    // 主口径 = 真实（12 调用 / 30 万 tokens），全量副口径 = 含虚拟/测试（24 / 120 万）
    expect(payload.agents.totalCalls).toBe(12);
    expect(payload.agents.totalCallsAll).toBe(24);
    expect(payload.agents.todayCalls).toBe(12);
    expect(payload.agents.todayCallsAll).toBe(24);
    // 虚拟/测试账号独立口径：全量 − 真实 = 12（今日虚拟调用数与真实并行区分）
    expect(payload.agents.todayCallsVirtual).toBe(12);
    expect(payload.usage.calls7d).toBe(12);
    expect(payload.usage.calls7dAll).toBe(24);
    expect(payload.usage.totalTokens7d).toBe(300000);
    expect(payload.usage.totalTokens7dAll).toBe(1200000);
    // 失败归因行数 = 真实口径失败行（12 真实行中 i%3===0 的 4 行）
    // 这 4 行是 ATTEMPT_TIMEOUT（上游失败），R16 起不计入有效失败，单列 upstreamFailed7d
    expect(payload.usage.failed7d).toBe(0);
    expect(payload.usage.rawFailed7d).toBe(4);
    expect(payload.usage.upstreamFailed7d).toBe(4);
    expect(payload.usage.aborted7d).toBe(0);
    expect(payload.usage.effectiveCalls7d).toBe(8);
    // 今日成功率按有效调用计：8 成功 / 8 有效 = 100.0（原始 12 次中 4 次上游失败已剔除）
    expect(payload.agents.todaySuccessRate).toBe('100.0');
    expect(payload.agents.todayEffectiveCalls).toBe(8);
    expect(payload.agents.todayFailed).toBe(0);
    expect(payload.agents.todayUpstreamFailed).toBe(4);
    // 模型分布只收真实口径
    expect(payload.usage.models7d).toEqual([{ model: 'm1', calls: 12, tokens: 300000 }]);
    // KPI 趋势基线字段在位（mock 行全部落在今日 → 昨日同时刻窗口为 0）
    expect(payload.agents.todayCallsBaseline).toBe(0);
    expect(payload.users.newTodayBaseline).toBe(0);
    expect(payload.users.activeTodayBaseline).toBe(0);
  });

  /* 2026-12-06 数据复查：总览待办写「近 7 天 8 次」（非虚拟、不含网关），侧栏角标写
     「93」（全部账号、含网关）。同一件事两个数，说明里原只写「总数会更多」，读者得自己换算。
     新增 usage.logFailed7d = 执行日志「状态 → 仅失败」同判据的窗口计数：
     success:false（含超时）+ 排除 path-agent 阶段事件 + 排除 system-canary 探针。 */
  it('logFailed7d：与执行日志「仅失败」同判据（全账号、含网关），不顶替 failed7d', async () => {
    // 窗口内没有业务执行行 → failed7d = 0；日志失败行数由 count 单独给
    mockAgentCallLogs.findMany.mockImplementation(() => Promise.resolve([]));
    mockAgentCallLogs.count.mockImplementation((args: QueryArgs) =>
      args?.where?.calledAt && args.where.success === false ? Promise.resolve(93) : Promise.resolve(0)
    );

    const handler = getRouteHandler('/overview/stats', 'get');
    const res = createResponse();
    await handler({}, res);

    const usage = res.json.mock.calls[0][0].data.usage as OverviewPayload['usage'];
    expect(usage.logFailed7d).toBe(93);
    expect(usage.failed7d).toBe(0);

    const failedCount = mockAgentCallLogs.count.mock.calls.find(([a]: unknown[]) => Boolean((a as QueryArgs | undefined)?.where?.calledAt));
    expect(failedCount?.[0].where).toMatchObject({
      success: false,
      NOT: { agentId: 'path-agent' },
      sourceEntry: { not: 'system-canary' },
    });
    expect(failedCount?.[0].where.calledAt.gte).toBeInstanceOf(Date);
    expect((failedCount![0].where.calledAt.gte as Date).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('缓存去重：TTL 内二次请求命中缓存不重复计算；并发请求共享同一次在途计算', async () => {
    mockAgentCallLogs.findMany.mockImplementation((args: QueryArgs) =>
      args?.select?.output ? Promise.resolve([]) : Promise.resolve([])
    );

    const handler = getRouteHandler('/overview/stats', 'get');

    // 首次请求：真实计算（users.count 单次计算内固定 2 次：总用户 + 今日新增，作为计算次数探针）
    const res1 = createResponse();
    await handler({}, res1);
    expect(mockPrisma.users.count).toHaveBeenCalledTimes(2);

    // TTL 内二次请求：直接回缓存，不再触发任何计算，payload 与首次一致
    const res2 = createResponse();
    await handler({}, res2);
    expect(mockPrisma.users.count).toHaveBeenCalledTimes(2);
    expect(res2.json.mock.calls[0][0]).toEqual(res1.json.mock.calls[0][0]);

    // 清缓存后并发两请求：第二个共享第一个的在途 Promise，全库只发生一次真实计算
    clearOverviewStatsCache();
    mockPrisma.users.count.mockClear();
    let releaseGate!: (v: number) => void;
    const gate = new Promise<number>((resolve) => { releaseGate = resolve; });
    mockPrisma.users.count.mockImplementationOnce(() => gate);

    const resA = createResponse();
    const resB = createResponse();
    const pA = handler({}, resA);
    const pB = handler({}, resB);
    releaseGate(0);
    await Promise.all([pA, pB]);

    // 若去重失效，两个请求会各自计算一次（探针 4 次）→ 失败；共享时恰好一次计算（2 次）
    expect(mockPrisma.users.count).toHaveBeenCalledTimes(2);
    expect(resA.json.mock.calls[0][0]).toEqual(resB.json.mock.calls[0][0]);

    // 清理：不把本用例写入的缓存留给后续用例
    clearOverviewStatsCache();
  });

  it('todayCostUsd 仅计真实用户，虚拟学习者/无归属调用只进 todayCostUsdAll', async () => {
    clearOverviewStatsCache();
    mockPrisma.users.findMany.mockResolvedValue([{ id: 'real-1' }]);
    mockAgentCallLogs.groupBy.mockImplementation(async (args: QueryArgs) => {
      // 有 userId 过滤的是真实用户主口径（今日无真实用户调用 → 0）
      if (args?.where?.userId) return [];
      // 无 userId 过滤的是全量副口径（虚拟学习者产生了成本）
      return [
        {
          model: 'deepseek-v4.1-flash',
          _sum: { promptTokens: 1_000_000, completionTokens: 500_000 },
          _count: { _all: 3 },
        },
      ];
    });

    const handler = getRouteHandler('/overview/stats', 'get');
    const res = createResponse();
    await handler({}, res);

    const payload = res.json.mock.calls[0][0].data as OverviewPayload;
    expect(payload.agents.todayCalls).toBe(0);
    expect(payload.usage.todayCostUsd).toBe(0);
    expect(payload.usage.todayCostCalls).toBe(0);
    expect(payload.usage.todayCostUsdAll).toBeGreaterThan(0);

    clearOverviewStatsCache();
  });

  /* D6-02（2026-12-29 审计）：总任务数/已完成任务数按 subtasks.userId 归属过滤，
     此前 bizUserSet 来自未过滤 deletedAt 的 findRealUserIds/findNonVirtualUserIds，
     软删用户的 subtasks 仍被计入，与同页用户/路径/对话（走 statBizUserWhere）口径不一致。 */
  it('D6-02：总任务数/已完成任务数只计未软删的业务账号（与 statBizUserWhere 同源）', async () => {
    clearOverviewStatsCache();
    const users = [
      { id: 'u-active', name: '活跃', email: 'active@example.com', isVirtualLearner: false, deletedAt: null },
      { id: 'u-deleted', name: '已删账号', email: 'deleted@example.com', isVirtualLearner: false, deletedAt: new Date('2026-12-01T00:00:00Z') },
      { id: 'u-test', name: 'e2e_scope', email: 'e2e_scope@example.com', isVirtualLearner: false, deletedAt: null },
      { id: 'u-virtual', name: '虚拟', email: 'virtual_1@test.local', isVirtualLearner: true, deletedAt: null },
    ];
    mockPrisma.users.findMany.mockImplementation((args: QueryArgs) => {
      const deletedAt = args?.where?.deletedAt;
      return Promise.resolve(deletedAt === null ? users.filter((u) => u.deletedAt === null) : users);
    });

    const handler = getRouteHandler('/overview/stats', 'get');
    const res = createResponse();
    await handler({}, res);

    // 路由默认 excludeTest=true：bizUserSet 只能是未软删的真实账号 u-active
    const subtaskWheres = mockPrisma.subtasks.count.mock.calls.map((c) => c[0]?.where);
    expect(subtaskWheres.length).toBeGreaterThanOrEqual(2);
    for (const w of subtaskWheres) {
      expect(w.userId).toEqual({ in: ['u-active'] });
      expect(w.userId.in).not.toContain('u-deleted');
      expect(w.userId.in).not.toContain('u-test');
      expect(w.userId.in).not.toContain('u-virtual');
    }
  });

  it('D6-02：excludeTest=false 时任务 KPI 仍排除软删账号（非虚拟口径 + deletedAt:null）', async () => {
    clearOverviewStatsCache();
    const users = [
      { id: 'u-active', name: '活跃', email: 'active@example.com', isVirtualLearner: false, deletedAt: null },
      { id: 'u-deleted', name: '已删账号', email: 'deleted@example.com', isVirtualLearner: false, deletedAt: new Date('2026-12-01T00:00:00Z') },
      { id: 'u-test', name: 'e2e_scope', email: 'e2e_scope@example.com', isVirtualLearner: false, deletedAt: null },
      { id: 'u-virtual', name: '虚拟', email: 'virtual_1@test.local', isVirtualLearner: true, deletedAt: null },
    ];
    mockPrisma.users.findMany.mockImplementation((args: QueryArgs) => {
      const deletedAt = args?.where?.deletedAt;
      return Promise.resolve(deletedAt === null ? users.filter((u) => u.deletedAt === null) : users);
    });

    const handler = getRouteHandler('/overview/stats', 'get');
    const res = createResponse();
    await handler({ query: { excludeTest: 'false' } }, res);

    const subtaskWheres = mockPrisma.subtasks.count.mock.calls.map((c) => c[0]?.where);
    expect(subtaskWheres.length).toBeGreaterThanOrEqual(2);
    for (const w of subtaskWheres) {
      // 非虚拟口径下测试账号照常计入，但软删账号与虚拟学习者都不计入
      expect(w.userId).toEqual({ in: expect.arrayContaining(['u-active', 'u-test']) });
      expect(w.userId.in).toHaveLength(2);
      expect(w.userId.in).not.toContain('u-deleted');
      expect(w.userId.in).not.toContain('u-virtual');
    }
  });
});
