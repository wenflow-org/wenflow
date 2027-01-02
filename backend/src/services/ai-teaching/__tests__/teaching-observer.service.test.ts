/**
 * teaching-observer.service：旁路观测的并发与容错口径
 * （doc/local/TEACHING-OBSERVER-SPLIT-PLAN-2026-11-30.md §3 的逐条断言）。
 *
 * 模型调用与落库都经依赖注入替换：这里只测编排逻辑——跳过判据、幂等、超时、
 * 失败预算、收尾 flush、落库的唯一键与缺表降级。
 */
const mockCreate = jest.fn();
const mockFindMany = jest.fn();
const mockFindUnique = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    turn_observations: {
      create: (...args: unknown[]) => mockCreate(...(args as [])),
      findMany: (...args: unknown[]) => mockFindMany(...(args as [])),
      findUnique: (...args: unknown[]) => mockFindUnique(...(args as [])),
    },
  },
}));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../skills/teaching-observer', () => ({
  observeTurn: jest.fn(),
}));

import {
  TurnObserver,
  buildObservationInput,
  getTurnObservation,
  listTurnObservations,
  persistTurnObservation,
  reconcileT1WithT2Judge,
  resolveObservationSkip,
  resolveTeachingObserverMode,
  TEACHING_OBSERVER_MAX_FAILURES,
  type EnqueueTurnObservationParams,
  type PersistTurnObservationOutcome,
  type TurnObserverDeps,
} from '../teaching-observer.service';
import type { TurnObservation, TurnObservationInput } from '../../../skills/teaching-observer';
import type { SkillExecutionResult } from '../../../skills/protocol';
import { getRequestContext, requestContextStorage } from '../../../core/request-context';

type ObserveResult = SkillExecutionResult<TurnObservation>;
type ObserveMock = jest.Mock<Promise<ObserveResult>, [TurnObservationInput]>;
type PersistMock = jest.Mock<Promise<PersistTurnObservationOutcome>, [string, number, TurnObservation]>;

function params(overrides: Partial<EnqueueTurnObservationParams> = {}): EnqueueTurnObservationParams {
  return {
    sessionId: 'sess-1',
    revision: 6,
    learnerMessage: '我先按常规观察记录处理，再重新填一遍。',
    teacherReply: '好，我们对照一遍关键动作。',
    priorMessages: [
      { role: 'assistant', content: '我们先看这个动作怎么拆。' },
      { role: 'user', content: '我觉得要先看观察记录。' },
    ],
    taskMode: 'productiveFailure',
    ...overrides,
  };
}

function ok(output: Record<string, unknown>): Promise<ObserveResult> {
  return Promise.resolve({ success: true, output: output as TurnObservation, duration: 0 });
}

/** 由实现签名推导 mock 类型，再收窄成可断言的 Mock（本仓 @types/jest 的 jest.fn 首参是返回类型，不走泛型） */
function mockObserve(implementation: (input: TurnObservationInput) => Promise<ObserveResult>): ObserveMock {
  return jest.fn(implementation) as unknown as ObserveMock;
}

function failingObserve(error: Error): ObserveMock {
  return mockObserve(() => Promise.reject(error));
}

function buildObserver(overrides: Partial<TurnObserverDeps> = {}) {
  const observe = (overrides.observe ?? mockObserve(() => ok({ selfAssessmentSignal: 'low' }))) as ObserveMock;
  const persist = (overrides.persist ?? jest.fn(
    (_sessionId: string, _revision: number, _payload: TurnObservation): Promise<PersistTurnObservationOutcome> =>
      Promise.resolve('created')
  )) as PersistMock;
  const observer = new TurnObserver({
    observe,
    persist,
    mode: () => 'shadow',
    timeoutMs: 1000,
    flushTimeoutMs: 1000,
    ...overrides,
  });
  return { observer, observe, persist };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFindMany.mockResolvedValue([]);
});

describe('模式开关', () => {
  it('TEACHING_OBSERVER_MODE 识别 shadow 与 on；未设置 / 其它取值一律 off', () => {
    expect(resolveTeachingObserverMode({ TEACHING_OBSERVER_MODE: 'shadow' })).toBe('shadow');
    expect(resolveTeachingObserverMode({ TEACHING_OBSERVER_MODE: 'on' })).toBe('on');
    expect(resolveTeachingObserverMode({})).toBe('off');
    expect(resolveTeachingObserverMode({ TEACHING_OBSERVER_MODE: 'Shadow' })).toBe('off');
    expect(resolveTeachingObserverMode({ TEACHING_OBSERVER_MODE: '1' })).toBe('off');
  });
});

describe('跳过判据（退化回合不观测）', () => {
  const clean = { failureCount: 0, inFlight: false };

  it('模式 off → 一律跳过（旁路能力默认不启用）；shadow / on 均放行', () => {
    expect(resolveObservationSkip(params(), 'off', clean)).toBe('mode-off');
    expect(resolveObservationSkip(params(), 'shadow', clean)).toBeNull();
    expect(resolveObservationSkip(params(), 'on', clean)).toBeNull();
  });

  it('恢复续讲 / 检查点作答 / 空文本 / 与上一条学习者消息相同 → 各自的跳过原因', () => {
    expect(resolveObservationSkip(params({ isResumeContinue: true }), 'shadow', clean)).toBe('resume-continue');
    expect(resolveObservationSkip(params({ isCheckpointSubmit: true }), 'shadow', clean)).toBe('checkpoint-submit');
    expect(resolveObservationSkip(params({ learnerMessage: '   \n ' }), 'shadow', clean)).toBe('empty-message');
    expect(resolveObservationSkip(
      params({
        priorMessages: [{ role: 'user', content: '  我觉得要先看观察记录。 ' }],
        learnerMessage: '我觉得要先看观察记录。',
      }),
      'shadow',
      clean
    )).toBe('duplicate-message');
  });

  it('短句但含求助 / 自评信号的回合**不**跳过（不能拿"不可观测"当判空）', () => {
    expect(resolveObservationSkip(params({ learnerMessage: '再讲一遍' }), 'shadow', clean)).toBeNull();
    expect(resolveObservationSkip(params({ learnerMessage: '好难，完全没思路' }), 'shadow', clean)).toBeNull();
  });

  it('失败预算耗尽 → failure-budget；同回合已有在途观测 → duplicate-turn', () => {
    expect(resolveObservationSkip(params(), 'shadow', { failureCount: TEACHING_OBSERVER_MAX_FAILURES, inFlight: false })).toBe('failure-budget');
    expect(resolveObservationSkip(params(), 'shadow', { failureCount: 0, inFlight: true })).toBe('duplicate-turn');
    expect(resolveObservationSkip(params(), 'shadow', { failureCount: TEACHING_OBSERVER_MAX_FAILURES - 1, inFlight: false })).toBeNull();
    // 预算可由 deps.maxFailures 覆盖（不再写死全局常量）
    expect(resolveObservationSkip(params(), 'shadow', { failureCount: 1, inFlight: false }, 1)).toBe('failure-budget');
    expect(resolveObservationSkip(params(), 'shadow', { failureCount: 0, inFlight: false }, 1)).toBeNull();
  });
});

describe('观测输入组装', () => {
  it('assistant → teacher、user → learner；system 消息不是课堂对话，先剔除再取最近 6 条', () => {
    const input = buildObservationInput(params({
      priorMessages: [
        { role: 'system', content: '课堂契约已冻结' },
        { role: 'assistant', content: '师0' },
        { role: 'assistant', content: '师1' },
        { role: 'user', content: '生1' },
        { role: 'assistant', content: '师2' },
        { role: 'user', content: '生2' },
        { role: 'assistant', content: '师3' },
        { role: 'user', content: '生3' },
      ],
      taskMode: null,
    }));
    expect(input.transcript.map((turn) => `${turn.role}:${turn.content}`)).toEqual([
      'teacher:师1', 'learner:生1', 'teacher:师2', 'learner:生2', 'teacher:师3', 'learner:生3',
    ]);
    expect('taskMode' in input).toBe(false);
  });
});

describe('TurnObserver.enqueue：登记与落库', () => {
  it('正常回合：同步返回 scheduled，后台跑完落库一次，字段原样透传', async () => {
    const { observer, observe, persist } = buildObserver();
    const result = observer.enqueue(params());
    expect(result).toEqual({ status: 'scheduled' });
    expect(observe).toHaveBeenCalledTimes(1);
    expect(observe.mock.calls[0][0]).toMatchObject({
      learnerMessage: '我先按常规观察记录处理，再重新填一遍。',
      teacherReply: '好，我们对照一遍关键动作。',
      taskMode: 'productiveFailure',
    });

    const flush = await observer.flush('sess-1');
    expect(flush).toEqual({ pending: 1, settled: 1, timedOut: false });
    expect(persist).toHaveBeenCalledWith('sess-1', 6, { selfAssessmentSignal: 'low' });
  });

  it('空观测（模型什么都没给）也算成功落库：{} 与"没跑"必须可区分', async () => {
    const { observer, persist } = buildObserver({ observe: mockObserve(() => ok({})) });
    observer.enqueue(params());
    await observer.flush('sess-1');
    expect(persist).toHaveBeenCalledWith('sess-1', 6, {});
  });

  it('同回合在途时重复入队 → duplicate-turn，只发一次请求；结束后同键可再次入队（落库靠唯一键去重）', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const observe = mockObserve(() => gate.then(() => ok({ selfAssessmentSignal: 'medium' })));
    const { observer, persist } = buildObserver({ observe });
    expect(observer.enqueue(params())).toEqual({ status: 'scheduled' });
    expect(observer.enqueue(params())).toEqual({ status: 'skipped', reason: 'duplicate-turn' });
    expect(observe).toHaveBeenCalledTimes(1);

    release();
    await observer.flush('sess-1');
    expect(persist).toHaveBeenCalledTimes(1);
    expect(observer.enqueue(params())).toEqual({ status: 'scheduled' });
    await observer.flush('sess-1');
    expect(persist).toHaveBeenCalledTimes(2);
  });

  it('入队函数绝不抛：模式开关自己炸了也只返回 skipped', () => {
    const { observer } = buildObserver({ mode: () => { throw new Error('env 读炸了'); } });
    expect(observer.enqueue(params())).toEqual({ status: 'skipped', reason: 'error' });
  });

  it('脱离父 HTTP 请求的 abortSignal 与 streamRequest，响应关闭后观测仍继续完成', async () => {
    const controller = new AbortController();
    let seenAbortSignal: AbortSignal | undefined = controller.signal;
    let seenStreamRequest: unknown = 'not-checked';
    let seenTraceId: string | undefined;

    const observe = mockObserve(async () => {
      await new Promise((r) => setTimeout(r, 15));
      const ctx = getRequestContext();
      seenAbortSignal = ctx.abortSignal;
      seenStreamRequest = ctx.streamRequest;
      seenTraceId = ctx.traceId;
      return { success: true, output: { selfAssessmentSignal: 'high' }, duration: 0 };
    });
    const { observer, persist } = buildObserver({ observe });

    requestContextStorage.run(
      {
        traceId: 'trace-turn-1',
        userId: 'u-1',
        abortSignal: controller.signal,
        streamRequest: { enabled: true },
      },
      () => {
        expect(observer.enqueue(params())).toEqual({ status: 'scheduled' });
      },
    );
    controller.abort(new Error('SSE closed'));

    await observer.flush('sess-1');
    expect(seenAbortSignal).toBeUndefined();
    expect(seenStreamRequest).toBeUndefined();
    expect(seenTraceId).toBe('trace-turn-1');
    expect(persist).toHaveBeenCalledWith('sess-1', 6, { selfAssessmentSignal: 'high' });
  });
});

describe('TurnObserver.enqueue：失败不外溢', () => {
  it('模型失败 → 不落库、计入失败预算；连续 3 次后本会话停用', async () => {
    const observe = mockObserve(() => Promise.resolve({
      success: false,
      duration: 0,
      error: { code: 'TEACHING_OBSERVER_FAILED', message: 'boom' },
    }));
    const { observer, persist } = buildObserver({ observe });
    for (let index = 0; index < TEACHING_OBSERVER_MAX_FAILURES; index += 1) {
      expect(observer.enqueue(params({ revision: 6 + index }))).toEqual({ status: 'scheduled' });
      await observer.flush('sess-1');
    }
    expect(observe).toHaveBeenCalledTimes(3);
    expect(persist).not.toHaveBeenCalled();
    expect(observer.enqueue(params({ revision: 9 }))).toEqual({ status: 'skipped', reason: 'failure-budget' });
  });

  it('模型抛异常 → 同样计入失败预算，flush 不抛；预算是"连续 3 次"，一次不够停用', async () => {
    const { observer, persist } = buildObserver({ observe: failingObserve(new Error('网络抖了')) });
    observer.enqueue(params());
    await expect(observer.flush('sess-1')).resolves.toEqual({ pending: 1, settled: 1, timedOut: false });
    expect(persist).not.toHaveBeenCalled();

    expect(observer.enqueue(params({ revision: 7 }))).toEqual({ status: 'scheduled' });
    await observer.flush('sess-1');
    expect(observer.enqueue(params({ revision: 8 }))).toEqual({ status: 'scheduled' });
    await observer.flush('sess-1');
    expect(observer.enqueue(params({ revision: 9 }))).toEqual({ status: 'skipped', reason: 'failure-budget' });
  });

  it('超时 → 按失败处理（不无限挂着），预算照计', async () => {
    jest.useFakeTimers();
    try {
      const { observer, persist } = buildObserver({
        observe: mockObserve(() => new Promise<ObserveResult>(() => undefined)),
        timeoutMs: 50,
      });
      observer.enqueue(params());
      await jest.advanceTimersByTimeAsync(60);
      // 超时已触发：在途登记已清、没有落库
      await expect(observer.flush('sess-1')).resolves.toEqual({ pending: 0, settled: 0, timedOut: false });
      expect(persist).not.toHaveBeenCalled();
      // 预算照计：三次超时后本会话停用
      observer.enqueue(params({ revision: 7 }));
      await jest.advanceTimersByTimeAsync(60);
      observer.enqueue(params({ revision: 8 }));
      await jest.advanceTimersByTimeAsync(60);
      expect(observer.enqueue(params({ revision: 9 }))).toEqual({ status: 'skipped', reason: 'failure-budget' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('成功一次即清空失败预算；落库被拒（重复 / 会话已删）不算模型故障', async () => {
    let shouldFail = true;
    const { observer, persist } = buildObserver({
      observe: mockObserve(() => (shouldFail ? Promise.reject(new Error('boom')) : ok({}))),
    });
    observer.enqueue(params({ revision: 6 }));
    await observer.flush('sess-1');
    shouldFail = false;

    persist.mockResolvedValueOnce('duplicate');
    expect(observer.enqueue(params({ revision: 7 }))).toEqual({ status: 'scheduled' });
    await observer.flush('sess-1');

    persist.mockResolvedValueOnce('dropped');
    expect(observer.enqueue(params({ revision: 8 }))).toEqual({ status: 'scheduled' });
    await observer.flush('sess-1');
    expect(persist).toHaveBeenCalledTimes(2);
    expect(observer.enqueue(params({ revision: 9 }))).toEqual({ status: 'scheduled' });
    await observer.flush('sess-1');
  });

  it('失败预算按会话隔离：另一个会话不受影响', async () => {
    const { observer } = buildObserver({ observe: failingObserve(new Error('boom')) });
    for (let index = 0; index < TEACHING_OBSERVER_MAX_FAILURES; index += 1) {
      observer.enqueue(params({ sessionId: 'sess-a', revision: 6 + index }));
    }
    await observer.flush('sess-a');
    expect(observer.enqueue(params({ sessionId: 'sess-a', revision: 9 }))).toEqual({ status: 'skipped', reason: 'failure-budget' });
    expect(observer.enqueue(params({ sessionId: 'sess-b', revision: 1 }))).toEqual({ status: 'scheduled' });
  });

  it('注入的 maxFailures 真正生效：连续失败达到自定义预算即停用', async () => {
    const { observer } = buildObserver({ observe: failingObserve(new Error('boom')), maxFailures: 1 });
    expect(observer.enqueue(params({ revision: 6 }))).toEqual({ status: 'scheduled' });
    await observer.flush('sess-1');
    expect(observer.enqueue(params({ revision: 7 }))).toEqual({ status: 'skipped', reason: 'failure-budget' });
  });
});

describe('TurnObserver.flush：收尾前等待在途观测', () => {
  it('没有在途观测 → 立即返回 0', async () => {
    const { observer } = buildObserver();
    await expect(observer.flush('sess-none')).resolves.toEqual({ pending: 0, settled: 0, timedOut: false });
  });

  it('在途观测卡住 → 到上限返回 timedOut，不抛（收尾不被观测拖死）', async () => {
    jest.useFakeTimers();
    try {
      const { observer } = buildObserver({
        observe: mockObserve(() => new Promise<ObserveResult>(() => undefined)),
        timeoutMs: 60_000,
        flushTimeoutMs: 100,
      });
      observer.enqueue(params());
      const flushPromise = observer.flush('sess-1');
      await jest.advanceTimersByTimeAsync(150);
      await expect(flushPromise).resolves.toEqual({ pending: 1, settled: 0, timedOut: true });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('落库与读侧', () => {
  it('persistTurnObservation：create 成功；唯一键冲突 = duplicate；会话已删 / 表未建 = dropped；其它错误照抛', async () => {
    mockCreate.mockResolvedValueOnce({});
    await expect(persistTurnObservation('sess-1', 6, { selfAssessmentSignal: 'high' })).resolves.toBe('created');
    expect(mockCreate).toHaveBeenCalledWith({
      data: { sessionId: 'sess-1', revision: 6, payload: JSON.stringify({ selfAssessmentSignal: 'high' }) },
    });

    for (const code of ['P2002', 'P2003', 'P2021', 'P2022']) {
      mockCreate.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
      const expected = code === 'P2002' ? 'duplicate' : 'dropped';
      await expect(persistTurnObservation('sess-1', 6, {})).resolves.toBe(expected);
    }

    mockCreate.mockRejectedValueOnce(new Error('SQLITE_BUSY'));
    await expect(persistTurnObservation('sess-1', 6, {})).rejects.toThrow('SQLITE_BUSY');
  });

  it('listTurnObservations：按 revision 升序返回、默认最近 20 条上限 100、下限 1；坏 payload 不抛', async () => {
    mockFindMany.mockResolvedValueOnce([
      { revision: 7, payload: '{"rsmAttempts":[{"method":"方法A","outcome":"stuck","evidence":""}]}', createdAt: new Date('2026-11-30T00:00:02Z') },
      { revision: 6, payload: 'not-json', createdAt: new Date('2026-11-30T00:00:01Z') },
    ]);
    const rows = await listTurnObservations('sess-1');
    expect(mockFindMany.mock.calls[0][0]).toEqual({
      where: { sessionId: 'sess-1' },
      orderBy: { revision: 'desc' },
      take: 20,
      select: { revision: true, payload: true, createdAt: true },
    });
    expect(rows.map((row) => row.revision)).toEqual([6, 7]);
    expect(rows[0].observation).toEqual({});
    expect(rows[1].observation).toEqual({ rsmAttempts: [{ method: '方法A', outcome: 'stuck', evidence: '' }] });

    await listTurnObservations('sess-1', { limit: 5000 });
    expect(mockFindMany.mock.calls[1][0].take).toBe(100);
    await listTurnObservations('sess-1', { limit: 0 });
    expect(mockFindMany.mock.calls[2][0].take).toBe(1);
  });

  it('getTurnObservation：按 (sessionId, revision) 唯一键精确取；没有则 null', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    await expect(getTurnObservation('sess-1', 6)).resolves.toBeNull();
    expect(mockFindUnique.mock.calls[0][0].where).toEqual({ sessionId_revision: { sessionId: 'sess-1', revision: 6 } });

    mockFindUnique.mockResolvedValueOnce({ revision: 6, payload: '{"selfAssessmentSignal":"low"}', createdAt: new Date() });
    const row = await getTurnObservation('sess-1', 6);
    expect(row?.observation).toEqual({ selfAssessmentSignal: 'low' });
  });

  it('reconcileT1WithT2Judge：检测 T1 虚高与 T2 过载分歧，缺失时安全回退 T1', () => {
    expect(reconcileT1WithT2Judge({ t1Understanding: 0.85, t1LoadBand: 'flow', t2Judge: null })).toEqual({
      effectivePreviousLoadBand: 'flow',
      t2RoteParaphrase: false,
      diverged: false,
      divergenceReason: null,
    });

    expect(reconcileT1WithT2Judge({
      t1Understanding: 0.85,
      t1LoadBand: 'flow',
      t2Judge: { understanding: 0.35, loadBand: 'flow', roteParaphrase: true, causalReasoning: false },
    })).toEqual({
      effectivePreviousLoadBand: 'flow',
      t2RoteParaphrase: true,
      diverged: true,
      divergenceReason: 't1-inflated-vs-t2',
    });

    expect(reconcileT1WithT2Judge({
      t1Understanding: 0.6,
      t1LoadBand: 'flow',
      t2Judge: { understanding: 0.4, loadBand: 'overload', roteParaphrase: false, causalReasoning: false },
    })).toEqual({
      effectivePreviousLoadBand: 'overload',
      t2RoteParaphrase: false,
      diverged: true,
      divergenceReason: 't2-overload',
    });
  });

  it('normalizeTurnObservation 保留布尔 teacherRevealedAnswer，缺省时不写入', () => {
    const { normalizeTurnObservation } = jest.requireActual<typeof import('../../../skills/teaching-observer')>('../../../skills/teaching-observer');
    expect(normalizeTurnObservation({
      independentJudge: {
        understanding: 0.3,
        loadBand: 'flow',
        roteParaphrase: true,
        causalReasoning: false,
        teacherRevealedAnswer: true,
      },
    }).independentJudge?.teacherRevealedAnswer).toBe(true);

    expect(normalizeTurnObservation({
      independentJudge: {
        understanding: 0.8,
        loadBand: 'flow',
        roteParaphrase: false,
        causalReasoning: true,
        teacherRevealedAnswer: false,
      },
    }).independentJudge?.teacherRevealedAnswer).toBe(false);

    const omitted = normalizeTurnObservation({
      independentJudge: {
        understanding: 0.5,
        loadBand: 'flow',
        roteParaphrase: false,
        causalReasoning: false,
      },
    }).independentJudge;
    expect(omitted && 'teacherRevealedAnswer' in omitted).toBe(false);
  });
});
