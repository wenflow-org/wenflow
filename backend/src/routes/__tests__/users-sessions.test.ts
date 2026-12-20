process.env.JWT_SECRET = 'test-jwt-secret-with-at-least-thirty-two-characters';

type RouteHandler = (...args: unknown[]) => unknown;
const routes: Record<string, RouteHandler> = {};

interface MockResponse {
  headers: Record<string, string>;
  body: unknown;
  setHeader(name: string, value: string): void;
  json(payload: unknown): MockResponse;
  send(payload: unknown): MockResponse;
}

interface SessionRow {
  id: string;
  durationMinutes: number;
  [key: string]: unknown;
}

interface ParsedSessionState {
  pendingCheckpoint: { question?: string; options?: unknown; [key: string]: unknown };
  lastRuntimeEnvelope: { artifact: { control: { checkpoint: Record<string, unknown> } } };
  classroomContext: { risk: { confusionPoints: string[] } };
  checkpointHistory: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

interface SessionDetailRow {
  messages: string;
  parsedState: ParsedSessionState;
  teachingState: string;
  durationMinutes: number;
  [key: string]: unknown;
}

interface SessionsBody {
  data: SessionDetailRow[];
  total?: number;
}

jest.mock('express', () => ({
  __esModule: true,
  default: {
    Router: () => ({
      get: (path: string, handler: RouteHandler) => {
        routes[`GET ${path}`] = handler;
      },
      post: jest.fn(),
      put: jest.fn(),
      patch: jest.fn(),
      delete: jest.fn(),
      use: jest.fn(),
    }),
  },
}));

const teachingSessionMocks = { findMany: jest.fn(), count: jest.fn() };
const subtaskMocks = { findMany: jest.fn() };

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    teaching_sessions: teachingSessionMocks,
    subtasks: subtaskMocks,
  },
}));

jest.mock('../../services/learner/LearnerSnapshotRefreshService', () => ({
  learnerSnapshotRefreshService: { refresh: jest.fn() },
}));

/** 旁表消息水合（时长同源修复 2026-10-31）：默认无消息，按用例覆写 */
const mockLoadMessages = jest.fn(async (_ids: string[]) => new Map<string, unknown>());
jest.mock('../../services/ai-teaching/teaching-session-message-store', () => ({
  loadTeachingMessagesForIds: (ids: string[]) => mockLoadMessages(ids),
}));

import '../users';

function createResponse(): MockResponse {
  return {
    headers: {},
    body: undefined,
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    send(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
}

async function callSessions(query: Record<string, unknown>) {
  const req = { user: { userId: 'user-1' }, query };
  const res = createResponse();
  await routes['GET /me/sessions'](req, res, jest.fn());
  return res;
}

describe('GET /me/sessions（学习历史：分页 + 内部会话过滤）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    teachingSessionMocks.findMany.mockResolvedValue([]);
    teachingSessionMocks.count.mockResolvedValue(0);
    subtaskMocks.findMany.mockResolvedValue([]);
  });

  it('page=2 时用 skip 偏移（此前后端忽略 page，「加载更多」永远拿回同一页）', async () => {
    await callSessions({ page: '2', limit: '30' });
    expect(teachingSessionMocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 30, take: 30 }));
  });

  it('page 缺省/非法时回到第一页（skip 0）', async () => {
    await callSessions({ limit: '30' });
    expect(teachingSessionMocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 0, take: 30 }));
    teachingSessionMocks.findMany.mockClear();
    await callSessions({ page: 'abc', limit: '10' });
    expect(teachingSessionMocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 0, take: 10 }));
  });

  it('默认只过滤 superseded（discarded 是用户「重新开始」的真实学习，计入）', async () => {
    await callSessions({});
    const expectedWhere = { userId: 'user-1', status: { notIn: ['superseded'] } };
    expect(teachingSessionMocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expectedWhere }));
    expect(teachingSessionMocks.count).toHaveBeenCalledWith({ where: expectedWhere });
  });

  it('includeInternal=1 时不过滤（需要原始全量时显式开启）', async () => {
    await callSessions({ includeInternal: '1' });
    const call = teachingSessionMocks.findMany.mock.calls[0][0];
    expect(call.where.status).toBeUndefined();
  });

  it('durationMinutes 用统一口径：跨天未收束会话封顶 30 分钟（此前会出现两万分钟）', async () => {
    teachingSessionMocks.findMany.mockResolvedValue([
      { id: 's1', taskId: null, status: 'timeout', duration: null, startTime: new Date('2026-01-01T00:00:00Z'), endTime: new Date('2026-01-18T00:00:00Z'), teachingState: null },
      { id: 's2', taskId: null, status: 'completed', duration: 42, startTime: new Date('2026-01-02T00:00:00Z'), endTime: new Date('2026-01-02T05:00:00Z'), teachingState: null },
    ]);
    const res = await callSessions({});
    const items = (res.body as { data: SessionRow[] }).data;
    expect(items.find((i) => i.id === 's1')?.durationMinutes).toBe(30); // 17 天 → 封顶 30
    expect(items.find((i) => i.id === 's2')?.durationMinutes).toBe(42); // 有 duration 列则优先
  });

  it('无 duration 的会话先补旁表消息再算时长，且有 duration 的会话不触发水合', async () => {
    // 事故：暂停会话在列表侧算 0 分钟、/learning/stats 侧水合后算 9 分钟，
    // 同一页出现「累计 63 分钟」与「本月 54 分钟」两个总数（2026-10-31 复验）。
    teachingSessionMocks.findMany.mockResolvedValue([
      {
        id: 'p1',
        userId: 'user-1',
        status: 'paused',
        duration: null,
        startTime: new Date('2026-11-01T03:36:09Z'),
        endTime: null,
        messages: null,
        teachingState: null,
        taskId: null,
      },
    ]);
    teachingSessionMocks.count.mockResolvedValue(1);
    mockLoadMessages.mockResolvedValue(new Map());

    const res = await callSessions({});
    expect(mockLoadMessages).toHaveBeenCalledWith(['p1']);
    // 旁表也没有消息 → 仍按「无学习证据 = 0」，不许猜
    expect((res.body as { data: SessionRow[] }).data[0].durationMinutes).toBe(0);

    // 有 duration 的会话直接走列值，不做多余查询
    mockLoadMessages.mockClear();
    teachingSessionMocks.findMany.mockResolvedValue([
      {
        id: 's9',
        userId: 'user-1',
        status: 'completed',
        duration: 42,
        startTime: new Date('2026-11-01T03:36:09Z'),
        endTime: new Date('2026-11-01T04:18:09Z'),
        messages: null,
        teachingState: null,
        taskId: null,
      },
    ]);
    const res2 = await callSessions({});
    expect(mockLoadMessages).not.toHaveBeenCalled();
    expect((res2.body as { data: SessionRow[] }).data[0].durationMinutes).toBe(42);
  });

  it('fields=calendar 只回聚合列：不下发课堂正文，也不查任务标题', async () => {
    teachingSessionMocks.findMany.mockResolvedValue([
      {
        id: 'c1',
        userId: 'user-1',
        taskId: 't1',
        status: 'completed',
        duration: 25,
        startTime: new Date('2026-11-01T03:00:00Z'),
        endTime: new Date('2026-11-01T03:25:00Z'),
        messages: JSON.stringify([{ role: 'assistant', content: '很长的课堂正文' }]),
        teachingState: JSON.stringify({ pendingCheckpoint: { correctOptionIds: ['B'] } }),
        subject: '数学',
      },
    ]);
    teachingSessionMocks.count.mockResolvedValue(1);
    const res = await callSessions({ limit: '500', fields: 'calendar' });
    const items = (res.body as { data: Array<Record<string, unknown>> }).data;
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      id: 'c1', taskId: 't1',
      startTime: new Date('2026-11-01T03:00:00Z'),
      endTime: new Date('2026-11-01T03:25:00Z'),
      duration: 25, status: 'completed', durationMinutes: 25,
    });
    // 学习台/学习状态/个人中心只用日期×时长：任务标题与课堂正文都不该再进响应
    expect(subtaskMocks.findMany).not.toHaveBeenCalled();
    expect((res.body as { total?: number }).total).toBe(1);
  });

  it('fields=calendar：无 duration 且无任何消息的会话 → 0 分钟（空会话不计学习日）', async () => {
    teachingSessionMocks.findMany.mockResolvedValue([
      {
        id: 'empty',
        userId: 'user-1',
        taskId: null,
        status: 'timeout',
        duration: 0,
        // 30 秒墙钟：旧兜底会 round 成 1 分钟并计入连续学习天数
        startTime: new Date('2026-11-02T03:00:00Z'),
        endTime: new Date('2026-11-02T03:00:30Z'),
        messages: null,
        teachingState: null,
        updatedAt: new Date('2026-11-02T03:00:30Z'),
      },
    ]);
    teachingSessionMocks.count.mockResolvedValue(1);
    mockLoadMessages.mockResolvedValue(new Map([['empty', null]]));

    const res = await callSessions({ limit: '500', fields: 'calendar' });
    expect((res.body as { data: SessionRow[] }).data[0].durationMinutes).toBe(0);
  });
});

/**
 * #240：检查点答案键绝不下发。本端点此前把整行 `...session` 原样下发，三条通道都会漏：
 *  - `parsedState`（teachingState 解析后，含 lastRuntimeEnvelope 的模型原始输出）；
 *  - `teachingState` 原始字符串列（`...session` 直接带出）；
 *  - `messages` 列（存量行 promptDebug 里的模型原始输出）。
 * 真实库实测 19/39 会话命中，其中一个是 status=timeout（可恢复）会话的**当下待答**简答题。
 */
describe('GET /me/sessions：检查点答案键绝不下发（#240）', () => {
  const checkpoint = {
    id: 'cp-1',
    title: '理解检查',
    type: 'single_choice' as const,
    question: '同格式日志中，级别值从 ERROR 变成 INFO 表示什么？',
    options: [{ id: 'A', text: '更严重' }, { id: 'B', text: '更轻微' }],
    correctOptionIds: ['B'],
    expectedKeywords: ['级别更低'],
  };

  const legacyMessages = [
    { role: 'assistant', content: '作答吧', timestamp: '2026-10-01T10:00:00.000Z' },
    {
      role: 'user',
      content: 'B',
      timestamp: '2026-10-01T10:01:00.000Z',
      // 存量行真实形态：结构化副本 + 模型原始输出的**字符串**副本
      promptDebug: {
        normalizedOutput: { control: { checkpoint } },
        rawModelOutput: JSON.stringify({ control: { checkpoint } }),
        attempts: [{ rawOutput: JSON.stringify({ control: { checkpoint } }) }],
      },
    },
  ];

  const countAnswerKeys = (value: unknown) =>
    (JSON.stringify(value).match(/correctOptionIds|expectedKeywords/g) || []).length;

  beforeEach(() => {
    jest.clearAllMocks();
    teachingSessionMocks.count.mockResolvedValue(1);
    subtaskMocks.findMany.mockResolvedValue([]);
    mockLoadMessages.mockResolvedValue(new Map());
  });

  it('三条通道（parsedState / teachingState 列 / messages 列）均剥离，整包 grep = 0', async () => {
    teachingSessionMocks.findMany.mockResolvedValue([
      {
        id: 's1',
        userId: 'user-1',
        status: 'timeout',
        duration: 10,
        startTime: new Date('2026-10-01T09:59:00Z'),
        endTime: null,
        taskId: null,
        messages: JSON.stringify(legacyMessages),
        teachingState: JSON.stringify({
          pendingCheckpoint: checkpoint,
          lastRuntimeEnvelope: { artifact: { control: { checkpoint } } },
        }),
      },
    ]);

    const res = await callSessions({});
    const body = res.body as SessionsBody;
    expect(countAnswerKeys(body)).toBe(0);
    const row = body.data[0];
    expect(row.parsedState.pendingCheckpoint).not.toHaveProperty('correctOptionIds');
    expect(row.parsedState.lastRuntimeEnvelope.artifact.control.checkpoint).not.toHaveProperty('correctOptionIds');
    expect(row.teachingState).not.toMatch(/correctOptionIds|expectedKeywords/);
    expect(row.messages).not.toMatch(/correctOptionIds|expectedKeywords|promptDebug/);
  });

  it('旁表水合后（messages 是数组形态）同样剥离——两种形态都必须过同一份投影', async () => {
    teachingSessionMocks.findMany.mockResolvedValue([
      {
        id: 'p1', userId: 'user-1', status: 'paused', duration: null,
        startTime: new Date('2026-10-01T09:59:00Z'), endTime: null, taskId: null,
        messages: null,
        teachingState: JSON.stringify({ pendingCheckpoint: checkpoint }),
      },
    ]);
    mockLoadMessages.mockResolvedValue(new Map([['p1', legacyMessages]]));

    const res = await callSessions({});
    expect(countAnswerKeys(res.body)).toBe(0);
    const row = (res.body as SessionsBody).data[0];
    expect(row.messages).not.toMatch(/correctOptionIds|expectedKeywords|promptDebug/);
  });

  it('只剥答案键：题面/选项/学员作答/时长照旧（页面消费的字段一个不少）', async () => {
    teachingSessionMocks.findMany.mockResolvedValue([
      {
        id: 's2', userId: 'user-1', status: 'completed', duration: 42,
        startTime: new Date('2026-10-01T09:59:00Z'), endTime: new Date('2026-10-01T10:41:00Z'), taskId: null,
        messages: JSON.stringify(legacyMessages),
        teachingState: JSON.stringify({
          pendingCheckpoint: checkpoint,
          checkpointHistory: [
            {
              checkpointId: 'cp-0',
              question: '历史题',
              options: [{ id: 'A', text: '选项 A' }, { id: 'B', text: '选项 B' }],
              selectedOptionIds: ['B'],
              submittedOptionIds: ['B'],
              passed: true,
              correctOptionIds: ['B'],
            },
          ],
          classroomContext: { risk: { confusionPoints: ['类型判断'] } },
        }),
      },
    ]);

    const res = await callSessions({});
    const row = (res.body as SessionsBody).data[0];
    expect(row.durationMinutes).toBe(42);
    // 学习历史页用它拼摘要（frontend/src/views/learner/V2LearningHistory.vue:301）
    const parsedMessages = JSON.parse(row.messages);
    expect(parsedMessages).toHaveLength(2);
    expect(parsedMessages[1].content).toBe('B');
    // 仪表盘用它画课堂时间线（frontend/src/views/learner/V2Dashboard.vue:1138）
    expect(row.parsedState.classroomContext.risk.confusionPoints).toEqual(['类型判断']);
    expect(row.parsedState.pendingCheckpoint.question).toBe(checkpoint.question);
    expect(row.parsedState.pendingCheckpoint.options).toEqual(checkpoint.options);
    // 评估页回放依赖的学员选择与对错
    expect(row.parsedState.checkpointHistory[0]).toEqual({
      checkpointId: 'cp-0',
      question: '历史题',
      options: [{ id: 'A', text: '选项 A' }, { id: 'B', text: '选项 B' }],
      selectedOptionIds: ['B'],
      submittedOptionIds: ['B'],
      passed: true,
    });
  });
});

/**
 * 学习历史「整月节奏」一致性（2026-12-20 P1）：
 * 月请求带 startDate/endDate 时不能把进行中（paused/active、endTime 与 duration 为空）的会话排除；
 * 已学分钟按旁表消息估算，与列表/学习状态/streak 的 durationMinutes 同口径（30 分钟）。
 * 日期键按调用方 tz（浏览器本地日）解析，跨时区用户月区间与列表的 localDateKey 归组同源。
 */
describe('GET /me/sessions：整月区间 + 进行中会话 + 调用方时区', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    teachingSessionMocks.count.mockResolvedValue(1);
    subtaskMocks.findMany.mockResolvedValue([]);
  });

  it('进行中会话（endTime/duration 为空）不会被整月区间排除，已学 30 分钟照常返回', async () => {
    const start = new Date('2026-12-19T16:00:00.000Z');
    teachingSessionMocks.findMany.mockResolvedValue([
      {
        id: 'live30', userId: 'user-1', taskId: null, status: 'paused',
        duration: null, startTime: start, endTime: null,
        updatedAt: new Date('2026-12-19T16:30:00.000Z'),
        messages: null, teachingState: null, topic: '进行中30分钟',
      },
    ]);
    // 每 7 分钟一条消息（升至 28 分钟）+ 末条后 2 分钟收尾 = 30 分钟（estimateActiveMinutes 同口径）
    mockLoadMessages.mockResolvedValue(new Map([['live30', [0, 7, 14, 21, 28].map((m, i) => ({
      role: i % 2 === 0 ? 'assistant' : 'user',
      content: 'probe ' + i,
      timestamp: new Date(start.getTime() + m * 60000).toISOString(),
    }))]]));

    const res = await callSessions({ startDate: '2026-12-01', endDate: '2026-12-31', tz: 'Asia/Shanghai', limit: '500' });
    const findCall = teachingSessionMocks.findMany.mock.calls[0][0];
    // where 只排除 superseded；不按 status=completed 或 endTime 非空过滤
    expect(findCall.where.status).toEqual({ notIn: ['superseded'] });
    expect(findCall.where.startTime).toEqual({
      gte: new Date('2026-11-30T16:00:00.000Z'),
      lte: new Date('2026-12-31T15:59:59.999Z'),
    });
    expect(findCall.where.startTime.gte.getTime()).toBeLessThanOrEqual(start.getTime());
    const row = (res.body as SessionsBody).data[0];
    expect(row.status).toBe('paused');
    expect(row.endTime).toBeNull();
    expect(row.durationMinutes).toBe(30);
    expect((res.body as { total?: number }).total).toBe(1);
  });

  it('tz 参数：按浏览器本地日界解析（洛杉矶 12 月 = 本地 12-01 00:00 → 12-31 23:59:59.999）', async () => {
    teachingSessionMocks.findMany.mockResolvedValue([]);
    await callSessions({ startDate: '2026-12-01', endDate: '2026-12-31', tz: 'America/Los_Angeles' });
    const la = teachingSessionMocks.findMany.mock.calls[0][0].where.startTime;
    expect(la.gte).toEqual(new Date('2026-12-01T08:00:00.000Z')); // 本地 12-01 00:00 PST
    expect(la.lte).toEqual(new Date('2027-01-01T07:59:59.999Z')); // 本地 12-31 23:59:59.999 PST
    // 本地 11-30 23:30 的会话（UTC 12-01 07:30）在洛杉矶的 12 月之外，但在上海时区的 12 月之内
    const boundary = new Date('2026-12-01T07:30:00.000Z');
    expect(boundary.getTime() < la.gte.getTime()).toBe(true);
    teachingSessionMocks.findMany.mockClear();
    await callSessions({ startDate: '2026-12-01', endDate: '2026-12-31', tz: 'Asia/Shanghai' });
    const sh = teachingSessionMocks.findMany.mock.calls[0][0].where.startTime;
    expect(sh.gte.getTime()).toBeLessThanOrEqual(boundary.getTime());
  });

  it('tz 缺省或非法时退回应用时区 Asia/Shanghai（旧调用方口径不变）', async () => {
    teachingSessionMocks.findMany.mockResolvedValue([]);
    await callSessions({ startDate: '2026-12-01', endDate: '2026-12-31' });
    expect(teachingSessionMocks.findMany.mock.calls[0][0].where.startTime).toEqual({
      gte: new Date('2026-11-30T16:00:00.000Z'),
      lte: new Date('2026-12-31T15:59:59.999Z'),
    });
    teachingSessionMocks.findMany.mockClear();
    await callSessions({ startDate: '2026-12-01', endDate: '2026-12-31', tz: 'Mars/Olympus' });
    expect(teachingSessionMocks.findMany.mock.calls[0][0].where.startTime).toEqual({
      gte: new Date('2026-11-30T16:00:00.000Z'),
      lte: new Date('2026-12-31T15:59:59.999Z'),
    });
  });
});
