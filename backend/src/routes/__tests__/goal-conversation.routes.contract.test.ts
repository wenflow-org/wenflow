const mockRequirementOrchestrator = {
  start: jest.fn(),
  step: jest.fn(),
  regenerate: jest.fn(),
  getConversation: jest.fn(),
};

jest.mock('../../coordinators/requirement.coordinator', () => ({
  __esModule: true,
  default: mockRequirementOrchestrator,
}));
jest.mock('../../middleware/auth.middleware', () => ({
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../utils/logger', () => ({ logger: { error: jest.fn() } }));
// 专题归属在路由层解析（学习者对专题无感）：真实解析器会查库，这里整体替掉。
const mockResolveLearnerTopicPack = jest.fn();
jest.mock('../../services/topic-pack/topic-pack.service', () => ({
  resolveLearnerTopicPack: (...args: unknown[]) => mockResolveLearnerTopicPack(...args),
}));

import bcrypt from 'bcryptjs';
import router from '../goal-conversation';
import { PathMutationConflictError } from '../../services/learning/path-mutation-safety';
import { toErrorPayload } from '../../core/app-error';
import prisma from '../../config/database';

type RouteHandler = (req: unknown, res: unknown, next?: unknown) => unknown

interface RouteLayer {
  route?: {
    path?: string
    methods?: Record<string, boolean | undefined>
    stack?: Array<{ handle: RouteHandler }>
  }
}

type TestResponse = {
  status: jest.Mock;
  json: jest.Mock;
  next: (err?: unknown) => void;
}

const anyObject = { asymmetricMatch: (actual: unknown) => actual !== null && typeof actual === 'object' };

function getRouteHandler(path: string, method: 'post' | 'get' = 'post'): RouteHandler {
  const stack = (router as unknown as { stack?: RouteLayer[] }).stack ?? [];
  const layer = stack.find((item) => item.route?.path === path && item.route?.methods?.[method]);
  const handle = layer?.route?.stack?.[layer.route.stack.length - 1]?.handle;
  if (!handle) throw new Error(`Route not found: ${path}`);
  return handle;
}

function createResponse(): TestResponse {
  const res: TestResponse = {
    status: jest.fn(),
    json: jest.fn(),
    next: () => {},
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  res.next = (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false);
      res.status(payload.status).json(payload.body);
    }
  };
  return res;
}

function goalResult(overrides: Record<string, unknown> = {}) {
  return {
    userVisible: '我会先了解你的学习背景。',
    internal: {
      core: {
        conversationId: 'conversation-created',
        stage: 'clarifying',
        confidence: 0.72,
        isCompleted: false,
        learningPath: null,
      },
      ext: {
        goalConversation: {
          understanding: { subject: 'TypeScript' },
          nextQuestions: ['你每周可以投入多少时间？'],
          quickReplies: ['每周五小时', '每周十小时'],
          structuredData: { level: 'beginner' },
          confirmedProposal: null,
          confidenceScores: { goal: 0.72 },
          collected: { goal: '学习 TypeScript' },
        },
      },
    },
    runtimeEnvelope: { traceId: 'runtime-1', outcome: { status: 'ok' } },
    ...overrides,
  };
}

function expectPublicGoalEnvelope(response: unknown, expected: {
  conversationId: string;
  runtimeEnvelope: unknown;
}) {
  expect(response).toEqual({
    success: true,
    data: {
      userVisible: '我会先了解你的学习背景。',
      internal: {
        core: {
          conversationId: expected.conversationId,
          stage: 'clarifying',
          confidence: 0.72,
          isCompleted: false,
          learningPath: null,
        },
        ext: {
          goalConversation: {
            understanding: { subject: 'TypeScript' },
            nextQuestions: ['你每周可以投入多少时间？'],
            quickReplies: ['每周五小时', '每周十小时'],
            structuredData: { level: 'beginner' },
            confirmedProposal: null,
            confidenceScores: { goal: 0.72 },
            collected: { goal: '学习 TypeScript' },
          },
        },
      },
      runtimeEnvelope: expected.runtimeEnvelope,
      renderHints: { quickReplies: ['每周五小时', '每周十小时'] },
      schemaVersion: 'agent-output-v1',
      meta: expect.objectContaining({ source: 'goal-conversation' }),
    },
  });
}

describe('goal-conversation public route contracts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockResolveLearnerTopicPack.mockReset();
    mockResolveLearnerTopicPack.mockResolvedValue(null);
  });

  it('projects POST /start into the public agent-output-v1 DTO', async () => {
    const result = goalResult();
    mockRequirementOrchestrator.start.mockResolvedValue(result);
    const handler = getRouteHandler('/start');
    const res = createResponse();

    await handler({
      user: { userId: 'user-1' },
      body: { input: { text: '  学习 TypeScript  ' }, contextMode: 'full' },
    }, res, res.next);

    expect(mockRequirementOrchestrator.start).toHaveBeenCalledWith('user-1', '学习 TypeScript', {
      contextMode: 'full',
    });
    expectPublicGoalEnvelope(res.json.mock.calls[0][0], {
      conversationId: 'conversation-created',
      runtimeEnvelope: result.runtimeEnvelope,
    });
  });

  // 专题对学习者无感（2026-12-13）：会话归属在路由层解析——显式 topicPackId → 入口链接的
  // slug + 口令 → 部署默认专题，取第一个成立的；解析不出 = 普通会话，下传选项不带专题。
  it('POST /start 解析出专题时，把专题 id 作为 topicPackId 交给编排器', async () => {
    mockRequirementOrchestrator.start.mockResolvedValue(goalResult());
    mockResolveLearnerTopicPack.mockResolvedValue({ scope: { id: 'pack-1' }, materialIds: ['m-1'] });
    const handler = getRouteHandler('/start');
    const res = createResponse();

    await handler({
      user: { userId: 'user-1' },
      body: { input: { text: '学习二次函数' }, topicSlug: ' adult-attachment ', topicCode: ' ab12 ' },
    }, res);

    expect(mockResolveLearnerTopicPack).toHaveBeenCalledWith({
      topicPackId: undefined,
      topicSlug: 'adult-attachment',
      topicCode: 'ab12',
    });
    expect(mockRequirementOrchestrator.start).toHaveBeenCalledWith('user-1', '学习二次函数', expect.objectContaining({
      topicPackId: 'pack-1',
    }));
  });

  it('POST /start 解析不出专题：引用照常交给解析器，下传选项不带专题', async () => {
    mockRequirementOrchestrator.start.mockResolvedValue(goalResult());
    const handler = getRouteHandler('/start');
    const res = createResponse();

    await handler({
      user: { userId: 'user-1' },
      body: { input: { text: '学习 SQL' }, topicPackId: 'pack-closed' },
    }, res);

    expect(mockResolveLearnerTopicPack).toHaveBeenCalledWith({
      topicPackId: 'pack-closed',
      topicSlug: undefined,
      topicCode: undefined,
    });
    const options = mockRequirementOrchestrator.start.mock.calls[0][2];
    expect(options.topicPackId).toBeUndefined();
    expect(options).not.toHaveProperty('topicSlug');
    expect(options).not.toHaveProperty('topicCode');
  });

  it('POST /start 非法形态的专题引用按未提供处理', async () => {
    mockRequirementOrchestrator.start.mockResolvedValue(goalResult());
    const handler = getRouteHandler('/start');
    const res = createResponse();

    await handler({
      user: { userId: 'user-1' },
      body: { input: { text: '学习 SQL' }, topicPackId: 'x'.repeat(65), topicSlug: 123, topicCode: '' },
    }, res);

    expect(mockResolveLearnerTopicPack).toHaveBeenCalledWith({
      topicPackId: undefined,
      topicSlug: undefined,
      topicCode: undefined,
    });
  });

  // #251③：分诊结论（responseTriage）服务层已经算出来并落 collectedData，但路由的
  // 白名单重建只挑 7 个 ext 字段，把它整条丢掉——前端与分诊命中率遥测拿不到本轮 mode。
  // 这里锁住「服务层给了就必须透出」，同时保持缺席时公开 DTO 形状不变（上个用例）。
  it('#251③ POST /start 信封透出 responseTriage（服务层已产出时）', async () => {
    const triage = { mode: 'learning_path', confidence: 'high', reasons: ['阻塞类型为 capability'] };
    const result = goalResult({
      internal: {
        ...goalResult().internal,
        ext: {
          goalConversation: {
            ...goalResult().internal.ext.goalConversation,
            responseTriage: triage,
          },
        },
      },
    });
    mockRequirementOrchestrator.start.mockResolvedValue(result);
    const handler = getRouteHandler('/start');
    const res = createResponse();

    await handler({
      user: { userId: 'user-1' },
      body: { input: { text: '学习 TypeScript' } },
    }, res, res.next);

    const envelope = res.json.mock.calls[0][0];
    expect(envelope.data.internal.ext.goalConversation.responseTriage).toEqual(triage);
    // 原 7 个字段不丢（透出而不是替换）
    expect(envelope.data.internal.ext.goalConversation.understanding).toEqual({ subject: 'TypeScript' });
  });

  it('#251③ GET 恢复信封同样透出 responseTriage', async () => {
    const triage = { mode: 'referral', confidence: 'high', reasons: ['平台不可判定'] };
    mockRequirementOrchestrator.getConversation.mockResolvedValue({
      id: 'gc-1',
      stage: 'completed',
      status: 'completed',
      confidence: 0.6,
      userVisible: null,
      messages: [],
      collected: {},
      understanding: {},
      nextQuestions: [],
      learningPath: null,
      responseTriage: triage,
    });
    const handler = getRouteHandler('/:conversationId', 'get');
    const res = createResponse();

    await handler({ user: { userId: 'user-1' }, params: { conversationId: 'gc-1' } }, res, res.next);

    expect(res.json.mock.calls[0][0].data.internal.ext.goalConversation.responseTriage).toEqual(triage);
  });

  it('uses the route conversation ID when POST /:conversationId/reply output omits it', async () => {
    const result = goalResult({
      internal: {
        ...goalResult().internal,
        core: {
          ...goalResult().internal.core,
          conversationId: undefined,
        },
      },
    });
    mockRequirementOrchestrator.step.mockResolvedValue(result);
    const handler = getRouteHandler('/:conversationId/reply');
    const res = createResponse();

    await handler({
      user: { userId: 'user-1' },
      params: { conversationId: 'conversation-route-reply' },
      body: {
        input: { text: '  我每周能学习十小时  ' },
        contextMode: 'full',
        confirmProposal: true,
      },
    }, res, res.next);

    expect(mockRequirementOrchestrator.step).toHaveBeenCalledWith(
      'conversation-route-reply',
      '我每周能学习十小时',
      'user-1',
      { contextMode: 'full', confirmProposal: true },
    );
    expectPublicGoalEnvelope(res.json.mock.calls[0][0], {
      conversationId: 'conversation-route-reply',
      runtimeEnvelope: result.runtimeEnvelope,
    });
  });

  it('补充说明走普通回合（step）且**不同步生成路径**，返回信封带会话 ID（审计 §1.1）', async () => {
    const result = goalResult({
      internal: {
        ...goalResult().internal,
        core: {
          ...goalResult().internal.core,
          conversationId: undefined,
        },
      },
    });
    mockRequirementOrchestrator.step.mockResolvedValue(result);
    const handler = getRouteHandler('/:conversationId/regenerate');
    const res = createResponse();

    await handler({
      user: { userId: 'user-1' },
      params: { conversationId: 'conversation-route-regenerate' },
      body: { adjustments: '  增加项目练习  ' },
    }, res, res.next);

    expect(mockRequirementOrchestrator.step).toHaveBeenCalledWith(
      'conversation-route-regenerate',
      '增加项目练习',
      'user-1',
      anyObject,
    );
    // 关键回归：用户入口不得触碰「同步生成并锁定路径」——那是虚拟侧 path-review→replan 的直调入口
    expect(mockRequirementOrchestrator.regenerate).not.toHaveBeenCalled();
    expectPublicGoalEnvelope(res.json.mock.calls[0][0], {
      conversationId: 'conversation-route-regenerate',
      runtimeEnvelope: result.runtimeEnvelope,
    });
  });

  it('补充说明：空内容 400 且不产生回合（避免空 LLM 回合）', async () => {
    const handler = getRouteHandler('/:conversationId/regenerate');
    const res = createResponse();

    await handler({ user: { userId: 'user-1' }, params: { conversationId: 'c1' }, body: {} }, res, res.next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockRequirementOrchestrator.step).not.toHaveBeenCalled();
  });

  it('补充说明的 409 透传真实冲突 code，不再一律误报「路径正在生成中」（审计 §1.2）', async () => {
    mockRequirementOrchestrator.step.mockRejectedValue(
      new PathMutationConflictError('学习路径已有学习进度，不能覆盖', 'PATH_MUTATION_HAS_LEARNING_PROGRESS')
    );
    const handler = getRouteHandler('/:conversationId/regenerate');
    const res = createResponse();

    await handler({ user: { userId: 'user-1' }, params: { conversationId: 'c1' }, body: { adjustments: '调整一下' } }, res, res.next);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: {
        message: '学习路径已有学习进度，不能覆盖',
        code: 'PATH_MUTATION_HAS_LEARNING_PROGRESS',
        status: 409,
      },
    });
  });

  it('/reply 的 409 透传真实冲突 code 与挡路课堂清单（18 号报告 N4）', async () => {
    mockRequirementOrchestrator.step.mockRejectedValue(
      new PathMutationConflictError('学习路径仍有进行中的任务，不能调整后续阶段', 'PATH_MUTATION_HAS_OPEN_SESSION', {
        sessions: [{
          sessionId: 's1', taskId: 't1', taskTitle: '任务', status: 'active', revision: 1, topic: null, updatedAt: null,
        }],
      })
    );
    const handler = getRouteHandler('/:conversationId/reply');
    const res = createResponse();

    await handler({
      user: { userId: 'user-1' },
      params: { conversationId: 'c1' },
      body: { input: { text: '确认' }, confirmProposal: true },
    }, res, res.next);

    expect(res.status).toHaveBeenCalledWith(409);
    const payload = res.json.mock.calls[0][0];
    expect(payload.error).toMatchObject({ code: 'PATH_MUTATION_HAS_OPEN_SESSION', status: 409 });
    expect(payload.error.details.sessions).toHaveLength(1);
  });

  it('projects synthetic POST /start requests into the synthetic-user-v1 DTO only', async () => {
    mockRequirementOrchestrator.start.mockResolvedValue(goalResult({
      internal: {
        ...goalResult().internal,
        core: {
          ...goalResult().internal.core,
          conversationId: undefined,
          isCompleted: true,
          learningPath: { id: 'path-1', status: 'ready', privateDetail: 'not public' },
        },
      },
    }));
    const handler = getRouteHandler('/start');
    const res = createResponse();

    await handler({
      user: { userId: 'synthetic-user-1', projection: { grantSource: 'synthetic' } },
      body: { input: { text: '学习 TypeScript' } },
    }, res, res.next);

    const response = res.json.mock.calls[0][0];
    expect(response).toEqual({
      success: true,
      data: {
        userVisible: '我会先了解你的学习背景。',
        control: {
          conversationId: null,
          stage: 'clarifying',
          isCompleted: true,
          learningPath: { id: 'path-1', status: 'ready' },
        },
        renderHints: { quickReplies: ['每周五小时', '每周十小时'] },
        schemaVersion: 'synthetic-user-v1',
      },
    });
    expect(response.data).not.toHaveProperty('internal');
    expect(response.data).not.toHaveProperty('runtimeEnvelope');
    expect(response.data).not.toHaveProperty('meta');
  });

  it('synthetic projection 注入 syntheticTopicPackId 时透传 topicPackValidation:true（D1-P1-02）', async () => {
    mockRequirementOrchestrator.start.mockResolvedValue(goalResult());
    const handler = getRouteHandler('/start');
    const res = createResponse();

    await handler({
      user: { userId: 'synthetic-user-1', projection: { grantSource: 'synthetic' } },
      syntheticTopicPackId: 'pack-draft-1',
      body: { input: { text: '学习 TypeScript' } },
    }, res, res.next);

    expect(mockRequirementOrchestrator.start).toHaveBeenCalledTimes(1);
    const [, , options] = mockRequirementOrchestrator.start.mock.calls[0] as [string, string, Record<string, unknown>];
    expect(options).toMatchObject({ topicPackId: 'pack-draft-1', topicPackValidation: true });
  });

  it('普通学习者入口不带 topicPackValidation（不因验课开关放宽发布态门槛）', async () => {
    mockRequirementOrchestrator.start.mockResolvedValue(goalResult());
    const handler = getRouteHandler('/start');
    const res = createResponse();

    await handler({
      user: { userId: 'user-1' },
      body: { input: { text: '学习 TypeScript' } },
    }, res, res.next);

    expect(mockRequirementOrchestrator.start).toHaveBeenCalledTimes(1);
    const [, , options] = mockRequirementOrchestrator.start.mock.calls[0] as [string, string, Record<string, unknown>];
    expect(options.topicPackValidation).toBeUndefined();
  });

  describe('SSE 流式', () => {
    type SseResponse = {
      status: jest.Mock;
      json: jest.Mock;
      setHeader: jest.Mock;
      flushHeaders: jest.Mock;
      write: jest.Mock;
      end: jest.Mock;
      destroyed: boolean;
      writableEnded: boolean;
      next: (err?: unknown) => void;
    };

    function createSseResponse() {
      const writes: string[] = [];
      const res: SseResponse = {
        status: jest.fn(),
        json: jest.fn(),
        setHeader: jest.fn(),
        flushHeaders: jest.fn(),
        write: jest.fn((chunk: string) => { writes.push(chunk); return true; }),
        end: jest.fn(),
        destroyed: false,
        writableEnded: false,
        next: () => {},
      };
      res.status.mockReturnValue(res);
      res.json.mockReturnValue(res);
      res.next = (err?: unknown) => {
        if (err !== undefined) {
          const payload = toErrorPayload(err, false);
          res.status(payload.status).json(payload.body);
        }
      };
      return { res, writes };
    }

    it('Accept text/event-stream 时输出 final/done 事件并转发 orchestrator', async () => {
      mockRequirementOrchestrator.start.mockResolvedValue(goalResult());
      const handler = getRouteHandler('/start');
      const { res, writes } = createSseResponse();

      await handler({
        user: { userId: 'user-1' },
        headers: { accept: 'text/event-stream' },
        body: { input: { text: '学习 TypeScript' } },
      }, res, res.next);

      expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream; charset=utf-8');
      expect(res.flushHeaders).toHaveBeenCalled();
      // SSE start 额外携带早期会话回调（前端据 conversation 事件早写 URL），其余选项不变
      expect(mockRequirementOrchestrator.start).toHaveBeenCalledWith('user-1', '学习 TypeScript', expect.objectContaining({
        contextMode: 'recent',
        onConversation: expect.any(Function),
      }));
      const joined = writes.join('');
      expect(joined).toContain('event: final\n');
      expect(joined).toContain('"userVisible":"我会先了解你的学习背景。"');
      expect(joined).toContain('event: done\ndata: {}');
      expect(res.end).toHaveBeenCalled();
    });

    it('SSE 失败时 error 事件携带 422 恢复信封', async () => {
      mockRequirementOrchestrator.start.mockRejectedValue(Object.assign(
        new Error('STRUCTURED_OUTPUT_INVALID'),
        { status: 422, code: 'STRUCTURED_OUTPUT_INVALID', result: goalResult({ userVisible: '部分产出可用' }) }
      ));
      const handler = getRouteHandler('/start');
      const { res, writes } = createSseResponse();

      await handler({
        user: { userId: 'user-1' },
        headers: { accept: 'text/event-stream' },
        body: { input: { text: '学习 TypeScript' } },
      }, res, res.next);

      const joined = writes.join('');
      expect(joined).toContain('event: error\n');
      expect(joined).toContain('STRUCTURED_OUTPUT_INVALID');
      expect(joined).toContain('"data":');
      expect(joined).toContain('"userVisible":"部分产出可用"');
      expect(res.end).toHaveBeenCalled();
    });

    it('reply 端点 SSE 同样生效（含 confirmProposal 透传）', async () => {
      mockRequirementOrchestrator.step.mockResolvedValue(goalResult());
      const handler = getRouteHandler('/:conversationId/reply');
      const { res, writes } = createSseResponse();

      await handler({
        user: { userId: 'user-1' },
        params: { conversationId: 'conversation-1' },
        headers: { accept: 'text/event-stream' },
        body: { input: { text: '每周五小时' }, confirmProposal: true },
      }, res, res.next);

      expect(mockRequirementOrchestrator.step).toHaveBeenCalledWith('conversation-1', '每周五小时', 'user-1', {
        contextMode: 'recent',
        confirmProposal: true,
      });
      const joined = writes.join('');
      expect(joined).toContain('event: final\n');
      expect(joined).toContain('event: done\ndata: {}');
      expect(res.end).toHaveBeenCalled();
    });

    it('start SSE：落完用户消息先推 conversation 事件（前端早写 URL），final 仍带同一 cid', async () => {
      const base = goalResult();
      mockRequirementOrchestrator.start.mockImplementation(async (_u: string, _g: string, opts: { onConversation?: (id: string) => void }) => {
        opts.onConversation?.('gc-early');
        return { ...base, internal: { ...base.internal, core: { ...base.internal.core, conversationId: 'gc-early' } } };
      });
      const handler = getRouteHandler('/start');
      const { res, writes } = createSseResponse();

      await handler({
        user: { userId: 'user-1' },
        headers: { accept: 'text/event-stream', 'idempotency-key': 'key-start-1' },
        body: { input: { text: '学习 TypeScript' } },
      }, res, res.next);

      const joined = writes.join('');
      const earlyAt = joined.indexOf('event: conversation\n');
      expect(earlyAt).toBeGreaterThanOrEqual(0);
      expect(earlyAt).toBeLessThan(joined.indexOf('event: final\n'));
      expect(joined).toContain('"conversationId":"gc-early"');
      expect(mockRequirementOrchestrator.start.mock.calls[0][2]).toMatchObject({ idempotencyKey: 'key-start-1' });
    });

    it('SSE 回合硬超时：下发 GOAL_TURN_TIMEOUT error 并结束响应（不靠心跳永挂）', async () => {
      jest.useFakeTimers();
      try {
        mockRequirementOrchestrator.start.mockImplementation(() => new Promise(() => {}));
        const handler = getRouteHandler('/start');
        const { res, writes } = createSseResponse();
        const pending = handler({
          user: { userId: 'user-1' },
          headers: { accept: 'text/event-stream' },
          body: { input: { text: '学习 TypeScript' } },
        }, res, res.next);
        await Promise.resolve();
        await Promise.resolve();
        jest.advanceTimersByTime(180_000);
        await pending;
        const joined = writes.join('');
        expect(joined).toContain('event: error\n');
        expect(joined).toContain('GOAL_TURN_TIMEOUT');
        expect(joined).toContain('504');
        expect(res.end).toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('GET /:conversationId · userVisible 契约（#221）', () => {
    function getSnapshot(overrides: Record<string, unknown> = {}) {
      return {
        id: 'gc-1',
        stage: 'proposing',
        status: 'active',
        confidence: 0.5,
        userVisible: null,
        messages: [],
        collected: {},
        understanding: {},
        nextQuestions: [],
        learningPath: null,
        ...overrides,
      };
    }

    it('服务层无用户可见文案时返回 null，不透出「会话详情获取成功」占位串', async () => {
      mockRequirementOrchestrator.getConversation.mockResolvedValue(getSnapshot());
      const handler = getRouteHandler('/:conversationId', 'get');
      const res = createResponse();

      await handler({ user: { userId: 'user-1' }, params: { conversationId: 'gc-1' } }, res, res.next);

      expect(res.json.mock.calls[0][0].data.userVisible).toBeNull();
    });

    it('进行中快照原样透出最后一条 AI 回复', async () => {
      mockRequirementOrchestrator.getConversation.mockResolvedValue(getSnapshot({
        userVisible: '先确认一下你平时用什么器具？',
      }));
      const handler = getRouteHandler('/:conversationId', 'get');
      const res = createResponse();

      await handler({ user: { userId: 'user-1' }, params: { conversationId: 'gc-1' } }, res, res.next);

      expect(res.json.mock.calls[0][0].data.userVisible).toBe('先确认一下你平时用什么器具？');
    });

    it('进行中快照透出 pendingTurn（尾随 user 可恢复）及非在途=failed 状态', async () => {
      mockRequirementOrchestrator.getConversation.mockResolvedValue(getSnapshot({
        messages: [{ role: 'user', content: '我零基础，大学概率论忘得差不多了。', time: '2026-12-20T00:00:00.000Z' }],
        pendingTurn: { text: '我零基础，大学概率论忘得差不多了。', idempotencyKey: 'key-reply-1', action: 'reply' },
      }));
      const handler = getRouteHandler('/:conversationId', 'get');
      const res = createResponse();

      await handler({ user: { userId: 'user-1' }, params: { conversationId: 'gc-1' } }, res, res.next);

      const data = res.json.mock.calls[0][0].data;
      expect(data.meta.messages).toHaveLength(1);
      expect(data.meta.pendingTurn).toMatchObject({
        text: '我零基础，大学概率论忘得差不多了。',
        idempotencyKey: 'key-reply-1',
        action: 'reply',
        status: 'failed',
      });
    });
  });
});

// 专题对学习者无感：上面的用例替掉了解析器；这里用真实解析器打隔离库，验证
// 「请求体里的链接 slug → 真实查库 → 专题 id 下传编排器」这一段粘合。
describe('POST /start 与真实解析器的粘合（隔离库）', () => {
  const actualResolver = jest.requireActual('../../services/topic-pack/topic-pack.service') as {
    resolveLearnerTopicPack: typeof mockResolveLearnerTopicPack;
  };

  const cleanup = async () => {
    await prisma.topic_pack_materials.deleteMany({ where: { packId: 'pack-route-1' } });
    await prisma.topic_packs.deleteMany({ where: { id: 'pack-route-1' } });
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockRequirementOrchestrator.start.mockResolvedValue(goalResult());
    mockResolveLearnerTopicPack.mockReset();
    mockResolveLearnerTopicPack.mockImplementation(actualResolver.resolveLearnerTopicPack);
    await cleanup();
  });

  afterAll(cleanup);

  it('链接 slug 查到开放中的包：专题 id 下传给编排器', async () => {
    await prisma.topic_packs.create({
      data: { id: 'pack-route-1', slug: 'route-link', title: '路由专题', status: 'active', entryEnabled: true },
    });

    const handler = getRouteHandler('/start');
    const res = createResponse();
    await handler({ user: { userId: 'user-1' }, body: { input: { text: '学习' }, topicSlug: 'route-link' } }, res);

    expect(mockRequirementOrchestrator.start).toHaveBeenCalledWith('user-1', '学习', expect.objectContaining({
      topicPackId: 'pack-route-1',
    }));
  });

  it('显式 topicPackId 指向带口令的包：缺口令不绑定，带对 topicCode 才绑定', async () => {
    const accessCodeHash = await bcrypt.hash('ab12', 4);
    await prisma.topic_packs.create({
      data: { id: 'pack-route-1', slug: 'route-link', title: '路由专题', status: 'active', entryEnabled: true, accessCodeHash },
    });

    const handler = getRouteHandler('/start');
    await handler({ user: { userId: 'user-1' }, body: { input: { text: '学习' }, topicPackId: 'pack-route-1' } }, createResponse());
    expect(mockRequirementOrchestrator.start).toHaveBeenCalledTimes(1);
    expect(mockRequirementOrchestrator.start.mock.calls[0][2].topicPackId).toBeUndefined();

    mockRequirementOrchestrator.start.mockClear();
    await handler(
      { user: { userId: 'user-1' }, body: { input: { text: '学习' }, topicPackId: 'pack-route-1', topicCode: 'ab12' } },
      createResponse(),
    );
    expect(mockRequirementOrchestrator.start).toHaveBeenCalledWith('user-1', '学习', expect.objectContaining({
      topicPackId: 'pack-route-1',
    }));
  });

  it('链接 slug 指向带口令的包：缺口令不绑定，带对 topicCode 才绑定', async () => {
    const accessCodeHash = await bcrypt.hash('ab12', 4);
    await prisma.topic_packs.create({
      data: { id: 'pack-route-1', slug: 'route-link', title: '路由专题', status: 'active', entryEnabled: true, accessCodeHash },
    });

    const handler = getRouteHandler('/start');
    await handler({ user: { userId: 'user-1' }, body: { input: { text: '学习' }, topicSlug: 'route-link' } }, createResponse());
    expect(mockRequirementOrchestrator.start.mock.calls[0][2].topicPackId).toBeUndefined();

    mockRequirementOrchestrator.start.mockClear();
    await handler(
      { user: { userId: 'user-1' }, body: { input: { text: '学习' }, topicSlug: 'route-link', topicCode: 'ab12' } },
      createResponse(),
    );
    expect(mockRequirementOrchestrator.start).toHaveBeenCalledWith('user-1', '学习', expect.objectContaining({
      topicPackId: 'pack-route-1',
    }));
  });

  it('链接指向未开入口的包、库里也没有部署默认专题：普通会话，不报错', async () => {
    await prisma.topic_packs.create({
      data: { id: 'pack-route-1', slug: 'route-link', title: '路由专题', status: 'draft', entryEnabled: false },
    });

    const handler = getRouteHandler('/start');
    const res = createResponse();
    await handler({ user: { userId: 'user-1' }, body: { input: { text: '学习' }, topicSlug: 'route-link' } }, res);

    expect(mockRequirementOrchestrator.start.mock.calls[0][2].topicPackId).toBeUndefined();
    expect(res.status).not.toHaveBeenCalledWith(500);
  });

  it('部署默认专题：请求不带任何引用也会绑定', async () => {
    const previous = process.env.DEFAULT_TOPIC_PACK_SLUG;
    process.env.DEFAULT_TOPIC_PACK_SLUG = 'route-default';
    try {
      await prisma.topic_packs.create({
        data: { id: 'pack-route-1', slug: 'route-default', title: '部署默认专题', status: 'active', entryEnabled: true },
      });
      const handler = getRouteHandler('/start');
      const res = createResponse();
      await handler({ user: { userId: 'user-1' }, body: { input: { text: '学习' } } }, res);

      expect(mockRequirementOrchestrator.start.mock.calls[0][2].topicPackId).toBe('pack-route-1');
    } finally {
      if (previous === undefined) delete process.env.DEFAULT_TOPIC_PACK_SLUG;
      else process.env.DEFAULT_TOPIC_PACK_SLUG = previous;
    }
  });
});
