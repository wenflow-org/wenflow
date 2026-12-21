/**
 * Admin · Token 成本统计路由测试
 * - 纯函数：agentDisplayName（manifest 名称映射）/ parseMetadataSkillId
 * - 路由级：mock 服务层聚合函数（2026-10-04 SQL 聚合改造后，DB 侧由
 *   aggregateWindow / aggregateTokenGroups 提供聚合结果，route 只做装配）
 *
 * 数据口径（2026-08 实测）：token 只在 api-gateway 层行（tokensUsed>0），
 * skill 归因在 metadata.skillId（SQL json_extract 取值）；调用/失败计数来自全量行。
 */

jest.mock('../../../services/cost/token-cost.service', () => ({
  __esModule: true,
  listUsersBasicInfo: jest.fn(),
  aggregateWindow: jest.fn(),
  aggregateTokenGroups: jest.fn(),
  aggregateCachedTokensByUserModel: jest.fn(),
  aggregateDailyTokenGroups: jest.fn(),
  aggregateDailyCachedByModel: jest.fn(),
  listUserIdsByScope: jest.fn(),
}));

import { agentDisplayName, parseMetadataSkillId, __clearTokenCacheForTests } from '../token-cost';
import router from '../token-cost';
import {
  listUsersBasicInfo,
  aggregateWindow,
  aggregateTokenGroups,
  aggregateCachedTokensByUserModel,
  aggregateDailyTokenGroups,
  aggregateDailyCachedByModel,
  listUserIdsByScope,
} from '../../../services/cost/token-cost.service';
import { dayKeyOf, addDaysToDayKey } from '../../../services/time/day-boundary';
import * as modelsConfig from '../../../config/models.config';

const mockListUsersBasicInfo = listUsersBasicInfo as jest.Mock;
const mockAggregateWindow = aggregateWindow as jest.Mock;
const mockAggregateTokenGroups = aggregateTokenGroups as jest.Mock;
const mockAggregateCached = aggregateCachedTokensByUserModel as jest.Mock;
const mockDailyGroups = aggregateDailyTokenGroups as jest.Mock;
const mockDailyCached = aggregateDailyCachedByModel as jest.Mock;
const mockListUserIds = listUserIdsByScope as jest.Mock;

interface RouterLayer {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
    stack?: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
}

interface MockResponse {
  status: jest.Mock;
  json: jest.Mock;
}

interface TrendPoint {
  date: string;
  tokens: number;
  failed: number;
  usd?: number | null;
  pricingKnown?: boolean;
}

function getRouteHandler(path: string, method: 'get' | 'post') {
  const stack = (router as unknown as { stack: RouterLayer[] }).stack;
  const layer = stack.find((item) => item.route?.path === path && item.route?.methods?.[method]);
  if (!layer?.route?.stack) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function createResponse(): MockResponse {
  const res: MockResponse = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

function createRequest(query: Record<string, unknown> = {}) {
  return { query, user: { userId: 'admin-1' } };
}

/** 分组聚合行（= SQL (skillId,userId,model) GROUP BY 的产出；prompt/completion 默认 80/20 拆分） */
function group(
  skillId: string | null,
  userId: string | null,
  model: string | null,
  params: { tokens: number; calls?: number; failed?: number; promptTokens?: number; completionTokens?: number },
) {
  const prompt = params.promptTokens ?? Math.floor(params.tokens * 0.8);
  return {
    skillId,
    userId,
    model,
    calls: params.calls ?? 1,
    failed: params.failed ?? 0,
    tokens: params.tokens,
    promptTokens: prompt,
    completionTokens: params.completionTokens ?? params.tokens - prompt,
  };
}

const ZERO_WINDOW = { calls: 0, failed: 0, tokens: 0 };

/** 窗口聚合 mock：总量（toMs=null）用 totals；每个本地日窗用 dayValue（只给「今天」填值） */
function mockWindow(totals: { calls: number; failed: number; tokens: number } = ZERO_WINDOW, dayValue?: Partial<typeof ZERO_WINDOW>) {
  mockAggregateWindow.mockImplementation(async (fromMs: number, toMs: number | null) => {
    if (toMs == null) return totals;
    const label = dayKeyOf(new Date(fromMs));
    if (label === dayKeyOf(new Date())) return { ...ZERO_WINDOW, ...(dayValue ?? {}) };
    return { ...ZERO_WINDOW };
  });
}

function mockEmptyTokenGroups() {
  mockAggregateTokenGroups.mockResolvedValue([]);
}

beforeEach(() => {
  mockAggregateCached.mockResolvedValue([]);
  mockDailyGroups.mockResolvedValue([]);
  mockDailyCached.mockResolvedValue([]);
  mockListUserIds.mockImplementation(async (scope: string) =>
    scope === 'real' ? ['u-real'] : scope === 'virtual' ? ['u-virtual'] : null
  );
});

describe('agentDisplayName（manifest 名称映射）', () => {
  it('manifest 收录的 agentId 返回可读名', () => {
    const name = agentDisplayName('path-agent');
    expect(typeof name).toBe('string');
    expect(name.length).toBeGreaterThan(0);
  });

  it('skill: 前缀剥离', () => {
    expect(agentDisplayName('skill:unknown-skill')).toBe('unknown-skill');
  });

  it('裸 skillId 也能命中 manifest（调用日志前缀不统一）', () => {
    // 同库既有 `skill:teaching-turn` 也有裸 `teaching-turn`，两者必须同显中文名
    const withPrefix = agentDisplayName('skill:teaching-turn');
    expect(agentDisplayName('teaching-turn')).toBe(withPrefix);
    expect(withPrefix).not.toBe('teaching-turn');
  });

  it('未知 id 原样返回', () => {
    expect(agentDisplayName('random-id')).toBe('random-id');
  });
});

describe('parseMetadataSkillId', () => {
  it('解析合法 metadata', () => {
    expect(parseMetadataSkillId('{"skillId":"teaching-turn"}')).toBe('teaching-turn');
  });

  it('null / 空 / 非法 JSON 返回 null', () => {
    expect(parseMetadataSkillId(null)).toBeNull();
    expect(parseMetadataSkillId('')).toBeNull();
    expect(parseMetadataSkillId('not-json')).toBeNull();
    expect(parseMetadataSkillId('{"skillId":null}')).toBeNull();
  });
});

describe('GET /token-cost/summary', () => {
  beforeEach(() => { jest.clearAllMocks(); __clearTokenCacheForTests(); });

  it('缓存命中：同 key 二次请求不重复查库（TTL 5min 内存缓存）', async () => {
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([group('teaching-turn', 'u1', 'm1', { tokens: 100 })]);

    const handler = getRouteHandler('/summary', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);
    const callsAfterFirst = mockAggregateTokenGroups.mock.calls.length + mockAggregateWindow.mock.calls.length;

    // 二次请求：缓存命中，聚合查询不再被调用
    const res2 = createResponse();
    await handler(createRequest({ days: '7' }), res2);
    expect(mockAggregateTokenGroups.mock.calls.length + mockAggregateWindow.mock.calls.length).toBe(callsAfterFirst);
    expect(res2.json.mock.calls[0][0].data.totals.tokens).toBe(100);
  });

  it('摘要带时间口径：generatedAt / todayKey / timeZone 与后端日键同源', async () => {
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([group('teaching-turn', 'u1', 'm1', { tokens: 100 })]);
    const handler = getRouteHandler('/summary', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);
    const body = res.json.mock.calls[0][0];
    expect(typeof body.data.generatedAt).toBe('string');
    expect(body.data.timeZone).toBeTruthy();
    expect(body.data.todayKey).toBe(dayKeyOf(new Date(body.data.generatedAt)));
    expect(body.data.trend[body.data.trend.length - 1].date).toBe(body.data.todayKey);
  });

  it('注册表版本变化即失效缓存（配完单价不必等 TTL，金额立刻按新单价算）', async () => {
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([group('teaching-turn', 'u1', 'm1', { tokens: 100 })]);

    let mtimeMs = 111;
    const spy = jest
      .spyOn(modelsConfig, 'getLlmRegistryStatus')
      .mockImplementation(() => ({ path: 'llm-providers.json', source: 'file', mtimeMs, lastError: null }));

    const handler = getRouteHandler('/summary', 'get');
    await handler(createRequest({ days: '7' }), createResponse());
    const callsAfterFirst = mockAggregateTokenGroups.mock.calls.length + mockAggregateWindow.mock.calls.length;

    // 同一版本：命中缓存
    await handler(createRequest({ days: '7' }), createResponse());
    expect(mockAggregateTokenGroups.mock.calls.length + mockAggregateWindow.mock.calls.length).toBe(callsAfterFirst);

    // 注册表被写（单价新增/修改）：版本变了，必须重算而不是继续吐旧金额
    mtimeMs = 222;
    await handler(createRequest({ days: '7' }), createResponse());
    expect(mockAggregateTokenGroups.mock.calls.length + mockAggregateWindow.mock.calls.length).toBeGreaterThan(callsAfterFirst);
    spy.mockRestore();
  });

  it('总量 / 调用数 / prompt·completion / 按天趋势', async () => {
    // 窗口总量：3 次调用（含 1 失败）；今天窗内 3 次调用 1 失败
    mockWindow({ calls: 3, failed: 1, tokens: 300 }, { calls: 3, failed: 1, tokens: 300 });
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'm1', { tokens: 300, calls: 2 }),
    ]);

    const handler = getRouteHandler('/summary', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);

    const body = res.json.mock.calls[0][0];
    expect(body.success).toBe(true);
    expect(body.data.totals.tokens).toBe(300);
    expect(body.data.totals.promptTokens).toBe(240); // 0.8 拆分
    expect(body.data.totals.completionTokens).toBe(60);
    expect(body.data.totals.calls).toBe(3);
    expect(body.data.totals.failed).toBe(1);
    /* 2026-12-02：「近 7 天」= 恰好 7 个本地日（含今天），柱数不再多画一天。
       窗口 = [今天 00:00 − 6×24h, now] */
    expect(body.data.trend).toHaveLength(7);
    expect(body.data.trend[0].date).toBe(addDaysToDayKey(dayKeyOf(new Date()), -6));
    expect(body.data.trend[body.data.trend.length - 1].date).toBe(dayKeyOf(new Date()));
    const trend = body.data.trend as TrendPoint[];
    const sum = trend.reduce((s: number, t: TrendPoint) => s + t.tokens, 0);
    expect(sum).toBe(300);
    const failedDay = trend.find((t: TrendPoint) => t.failed > 0);
    expect(failedDay).toBeDefined();
  });

  it('账号口径三档：默认 all；real/virtual 原样下传聚合层；非法值回落 all', async () => {
    mockWindow();
    mockEmptyTokenGroups();
    const handler = getRouteHandler('/summary', 'get');

    await handler(createRequest({ days: '7' }), createResponse());
    for (const call of mockAggregateWindow.mock.calls) {
      expect(call[2]).toBeNull();
    }
    expect(mockAggregateTokenGroups.mock.calls[0][1]).toBeNull();

    mockAggregateWindow.mockClear();
    mockAggregateTokenGroups.mockClear();
    const realRes = createResponse();
    await handler(createRequest({ days: '7', scope: 'real' }), realRes);
    expect(mockAggregateWindow.mock.calls[0][2]).toEqual(['u-real']);
    expect(mockAggregateTokenGroups.mock.calls[0][1]).toEqual(['u-real']);
    expect(realRes.json.mock.calls[0][0].data.scope).toBe('real');

    mockAggregateWindow.mockClear();
    mockAggregateTokenGroups.mockClear();
    const virtualRes = createResponse();
    await handler(createRequest({ days: '7', scope: 'virtual' }), virtualRes);
    expect(mockAggregateWindow.mock.calls[0][2]).toEqual(['u-virtual']);
    expect(mockAggregateTokenGroups.mock.calls[0][1]).toEqual(['u-virtual']);
    expect(virtualRes.json.mock.calls[0][0].data.scope).toBe('virtual');

    mockAggregateWindow.mockClear();
    mockAggregateTokenGroups.mockClear();
    __clearTokenCacheForTests(); // 默认 all 与非法值同键：清掉首轮缓存才会真正重算
    const invalidRes = createResponse();
    await handler(createRequest({ days: '7', scope: 'nope' }), invalidRes);
    expect(mockAggregateWindow.mock.calls[0][2]).toBeNull();
    expect(invalidRes.json.mock.calls[0][0].data.scope).toBe('all');
  });

  it('趋势带逐日成本：按当天 model 行计价的 usd 随 trend 下发', async () => {
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'deepseek-v4.1-flash', { tokens: 1000 }),
    ]);
    const today = dayKeyOf(new Date());
    mockDailyGroups.mockResolvedValue([
      { day: today, model: 'deepseek-v4.1-flash', calls: 1, promptTokens: 800, completionTokens: 200 },
    ]);

    const handler = getRouteHandler('/summary', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);

    const body = res.json.mock.calls[0][0];
    const trend = body.data.trend as TrendPoint[];
    const todayRow = trend.find((t: TrendPoint) => t.date === today);
    expect(todayRow).toBeTruthy();
    // deepseek-v4-flash 在仓库单价表里有配置 → 当天金额是数字而非 null
    expect(typeof todayRow.usd).toBe('number');
    expect(todayRow.pricingKnown).toBe(true);
  });

  /* R12（2026-12-21 用户走查）：已定价调用 87 次 / 全部已定价 vs 总调用 214（含 42 失败）——
     差额 127 是无 Token 行（85 成功 + 42 失败），必须由聚合显式给出，不能靠前端文案猜。 */
  it('调用构成同型 214/42/87/85：nonTokenCalls=127、nonTokenFailed=42、无 Token 成功=85', async () => {
    mockWindow({ calls: 214, failed: 42, tokens: 1500 });
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'deepseek-v4.1-flash', { tokens: 1000, calls: 50 }),
      group('goal-conversation', 'u2', 'deepseek-v4.1-flash', { tokens: 500, calls: 37 }),
    ]);

    const handler = getRouteHandler('/summary', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);
    const t = res.json.mock.calls[0][0].data.totals;

    expect(t.calls).toBe(214);
    expect(t.failed).toBe(42);
    expect(t.pricedCalls).toBe(87);
    expect(t.callsMissingPricing).toBe(0);
    // 三分账恒等式：总调用 = 已定价 + 未定价 + 无 Token
    expect(t.tokenCalls).toBe(87);
    expect(t.nonTokenCalls).toBe(127);
    expect(t.calls - t.pricedCalls - t.callsMissingPricing).toBe(t.nonTokenCalls);
    // 失败是总调用的子集：本窗口失败全在无 Token 行；成功 172 - 已定价 87 = 无 Token 成功 85
    expect(t.tokenFailed).toBe(0);
    expect(t.nonTokenFailed).toBe(42);
    expect(t.calls - t.failed - t.pricedCalls).toBe(85);
  });

  it('真实形态 3100/319：已定价 1500 + 未定价 167 + 无 Token 1433，失败 319 均无 Token', async () => {
    mockWindow({ calls: 3100, failed: 319, tokens: 1_100_000 });
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'deepseek-v4.1-flash', { tokens: 1_000_000, calls: 1500 }),
      group('goal-conversation', 'u2', 'model-without-price-r12', { tokens: 100_000, calls: 167 }),
    ]);

    const handler = getRouteHandler('/summary', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);
    const t = res.json.mock.calls[0][0].data.totals;

    expect(t.pricedCalls).toBe(1500);
    expect(t.callsMissingPricing).toBe(167);
    expect(t.tokenCalls).toBe(1667);
    expect(t.nonTokenCalls).toBe(1433);
    expect(t.tokenFailed).toBe(0);
    expect(t.nonTokenFailed).toBe(319);
    expect(t.nonTokenCalls - t.nonTokenFailed).toBe(1114); // 无 Token 成功
  });

  it('零差额（1d/virtual 形态 9/0/9/0）：nonTokenCalls=0，不虚报缺口', async () => {
    mockWindow({ calls: 9, failed: 0, tokens: 900 });
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'deepseek-v4.1-flash', { tokens: 900, calls: 9 }),
    ]);

    const handler = getRouteHandler('/summary', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '1', scope: 'virtual' }), res);
    const t = res.json.mock.calls[0][0].data.totals;
    expect(t.pricedCalls).toBe(9);
    expect(t.callsMissingPricing).toBe(0);
    expect(t.nonTokenCalls).toBe(0);
    expect(t.nonTokenFailed).toBe(0);
  });

  it('失败中既有带 Token 也有无 Token：nonTokenFailed = failed − tokenFailed，不把带 Token 失败算进无 Token', async () => {
    mockWindow({ calls: 10, failed: 3, tokens: 500 });
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'deepseek-v4.1-flash', { tokens: 400, calls: 4, failed: 1 }),
      group('goal-conversation', 'u2', 'model-without-price-r12', { tokens: 100, calls: 1, failed: 0 }),
    ]);

    const handler = getRouteHandler('/summary', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);
    const t = res.json.mock.calls[0][0].data.totals;
    expect(t.tokenCalls).toBe(5);
    expect(t.tokenFailed).toBe(1);
    expect(t.nonTokenCalls).toBe(5);
    expect(t.nonTokenFailed).toBe(2);
  });
});

describe('GET /token-cost/by-skill', () => {
  beforeEach(() => { jest.clearAllMocks(); __clearTokenCacheForTests(); });

  it('按 metadata.skillId 聚合：token 降序 + 失败计数 + 可读名', async () => {
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'm1', { tokens: 1000, calls: 2, failed: 1 }),
      group('simulation-learn-turn', 'u1', 'm1', { tokens: 500 }),
    ]);

    const handler = getRouteHandler('/by-skill', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '30' }), res);

    const body = res.json.mock.calls[0][0];
    expect(body.success).toBe(true);
    expect(body.data.items).toHaveLength(2);
    expect(body.data.items[0].key).toBe('teaching-turn');
    expect(body.data.items[0].tokens).toBe(1000);
    expect(body.data.items[0].calls).toBe(2);
    expect(body.data.items[0].failed).toBe(1);
    expect(body.data.items[1].key).toBe('simulation-learn-turn');
    expect(body.data.items[1].tokens).toBe(500);
  });

  it('无 skillId 的 token 行归入「未归因」', async () => {
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([
      group(null, 'system', 'm1', { tokens: 20, promptTokens: 10, completionTokens: 10 }),
    ]);

    const handler = getRouteHandler('/by-skill', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);

    const body = res.json.mock.calls[0][0];
    expect(body.data.items[0].key).toBe('未归因');
    expect(body.data.items[0].tokens).toBe(20);
  });
});

describe('GET /token-cost/by-user', () => {
  beforeEach(() => { jest.clearAllMocks(); __clearTokenCacheForTests(); });

  it('top N 排行 + 用户名邮箱补全', async () => {
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'm1', { tokens: 700 }),
      group('goal-conversation', 'u2', 'm1', { tokens: 300 }),
    ]);
    mockListUsersBasicInfo.mockResolvedValue([{ id: 'u1', name: '张三', email: 'zhang@test.com' }]);

    const handler = getRouteHandler('/by-user', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7', limit: '20' }), res);

    const body = res.json.mock.calls[0][0];
    expect(body.success).toBe(true);
    expect(body.data.items).toHaveLength(2);
    expect(body.data.items[0].key).toBe('u1');
    expect(body.data.items[0].tokens).toBe(700);
    expect(body.data.items[0].name).toBe('张三');
    expect(body.data.items[0].email).toBe('zhang@test.com');
  });

  it('q 过滤：按昵称/邮箱命中，且搜索面覆盖全量（不受 limit 截断）', async () => {
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'm1', { tokens: 900 }),
      group('teaching-turn', 'u2', 'm1', { tokens: 800 }),
      group('teaching-turn', 'u3', 'm1', { tokens: 700 }),
    ]);
    mockListUsersBasicInfo.mockResolvedValue([
      { id: 'u1', name: '甲', email: 'a@test.com' },
      { id: 'u2', name: '乙', email: 'b@test.com' },
      { id: 'u3', name: '测试账号丙', email: 'c@test.com' },
    ]);

    const handler = getRouteHandler('/by-user', 'get');
    const res = createResponse();
    // limit=1，但按昵称命中的是排名第 3 的 u3 → 证明搜索在全量 byUser 上过滤，而非只搜 Top-limit
    await handler(createRequest({ days: '7', limit: '1', q: '测试账号' }), res);

    const body = res.json.mock.calls[0][0];
    expect(body.data.items).toHaveLength(1);
    expect(body.data.items[0].key).toBe('u3');
    expect(body.data.items[0].name).toBe('测试账号丙');
  });
});

describe('GET /token-cost/by-model', () => {
  beforeEach(() => { jest.clearAllMocks(); __clearTokenCacheForTests(); });

  it('按 model 聚合排行', async () => {
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'deepseek-v4-flash', { tokens: 800 }),
      group('goal-conversation', 'u2', 'gpt-4o', { tokens: 200 }),
    ]);

    const handler = getRouteHandler('/by-model', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);

    const body = res.json.mock.calls[0][0];
    expect(body.success).toBe(true);
    expect(body.data.items).toHaveLength(2);
    expect(body.data.items[0].key).toBe('deepseek-v4-flash');
    expect(body.data.items[0].tokens).toBe(800);
  });
});

describe('GET /token-cost · 成本字段与 pricingStatus', () => {
  beforeEach(() => { jest.clearAllMocks(); __clearTokenCacheForTests(); });

  it('summary 响应：新增成本字段 + 顶层 pricingStatus；单价未配置时 usd=null（不用 0 冒充）', async () => {
    /* 单价已按真实价格写进仓库的 llm-providers.json，这里要守住的是「未配置」分支，
       所以临时清空单价表（computeCallCostUsd 内部直接调用查价函数，spy 不到），
       结束后恢复，而不是依赖文件当前是否已配价 */
    const priceTable = [...modelsConfig.AVAILABLE_MODELS];
    modelsConfig.AVAILABLE_MODELS.length = 0;
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'deepseek-v4-flash', { tokens: 1000 }),
      group('teaching-turn', 'u1', 'agnes-3.0-flash', { tokens: 500 }),
    ]);

    const handler = getRouteHandler('/summary', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);

    const body = res.json.mock.calls[0][0];
    expect(body.success).toBe(true);
    // 顶层 pricingStatus：查不到单价 → 出现过的模型都进待补清单
    expect(body.pricingStatus.configuredModels).toEqual([]);
    expect(body.pricingStatus.missingPricingModels).toEqual(['deepseek-v4-flash', 'agnes-3.0-flash']);
    // totals 成本字段
    expect(body.data.totals.usd).toBeNull();
    expect(body.data.totals.pricingKnown).toBe(false);
    expect(body.data.totals.callsMissingPricing).toBe(2);
    expect(body.data.totals.pricedCalls).toBe(0);
    // 既有字段语义/名字不变
    expect(body.data.totals.tokens).toBe(1500);
    expect(body.data.totals.calls).toBe(0);
    modelsConfig.AVAILABLE_MODELS.push(...priceTable);
  });

  it('by-model 条目：携带 usd/pricingKnown/callsMissingPricing/pricedCalls', async () => {
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'deepseek-v4-flash', { tokens: 800 }),
      group('teaching-turn', 'u1', 'deepseek-v4-flash', { tokens: 200 }),
    ]);

    const handler = getRouteHandler('/by-model', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);

    const body = res.json.mock.calls[0][0];
    expect(body.pricingStatus.missingPricingModels).toEqual(['deepseek-v4-flash']);
    // 同 model 两组 → 同一个桶：prompt 640+160 / completion 200+0…（组级 80/20 拆分）
    const item = body.data.items[0];
    expect(item.key).toBe('deepseek-v4-flash');
    expect(item.usd).toBeNull();
    expect(item.pricingKnown).toBe(false);
    expect(item.callsMissingPricing).toBe(2);
    expect(item.pricedCalls).toBe(0);
    expect(item.calls).toBe(2);
    expect(item.promptTokens).toBe(800); // floor(800*0.8)=640 + floor(200*0.8)=160
    expect(item.completionTokens).toBe(200); // (800-640) + (200-160)
  });

  /* 2026-12-05 走查：页面「模型用量排行」只显「输入 21.7M · 输出 2.0M」，
     拿配置单价（输入 0.3 / 输出 1.2）手算必然对不上账——差额是缓存命中按 0.006 折掉的部分。
     路由必须把「命中多少 token」「三段金额」「当前生效单价」原样带出，页面才能给明算式。 */
  it('by-model 条目：带 cachedPromptTokens / 三段金额 / 当前生效单价', async () => {
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([
      // 定价模型（deepseek-v4.1-flash：输入 0.3 / 缓存 0.006 / 输出 1.2 USD per 1M）
      group('teaching-turn', 'u1', 'deepseek-v4.1-flash', { tokens: 1000, promptTokens: 800, completionTokens: 200 }),
    ]);
    mockAggregateCached.mockResolvedValue([{ userId: 'u1', model: 'deepseek-v4.1-flash', cachedTokens: 400 }]);

    const handler = getRouteHandler('/by-model', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);

    const item = res.json.mock.calls[0][0].data.items[0];
    // 400 命中缓存全部计入该行（唯一 group，占比 100%）
    expect(item.cachedPromptTokens).toBe(400);
    // 三段金额：未命中 400×0.3/1M + 命中 400×0.006/1M + 输出 200×1.2/1M
    expect(item.uncachedInputUsd).toBeCloseTo(0.00012, 12);
    expect(item.cachedInputUsd).toBeCloseTo(0.0000024, 12);
    expect(item.outputUsd).toBeCloseTo(0.00024, 12);
    // 三段之和 = 该行总额（页面明算式要与成本列对得上）
    expect(item.usd).toBeCloseTo(0.0003624, 12);
    // 行内 tooltip 的单价来源：与配置一致
    expect(item.pricing).toEqual({ inputPer1M: 0.3, cachedInputPer1M: 0.006, outputPer1M: 1.2 });
  });

  it('by-model 条目：未定价模型 pricing=null（页面显「未定价 · 去配置」而不是静默 0）', async () => {
    mockWindow();
    mockAggregateTokenGroups.mockResolvedValue([
      group('teaching-turn', 'u1', 'no-such-model', { tokens: 100 }),
    ]);

    const handler = getRouteHandler('/by-model', 'get');
    const res = createResponse();
    await handler(createRequest({ days: '7' }), res);

    const item = res.json.mock.calls[0][0].data.items[0];
    expect(item.pricing).toBeNull();
    expect(item.usd).toBeNull();
    expect(item.cachedPromptTokens).toBe(0);
  });
});
