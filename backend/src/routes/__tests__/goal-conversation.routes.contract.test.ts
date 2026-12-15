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

import router from '../goal-conversation';
import { PathMutationConflictError } from '../../services/learning/path-mutation-safety';
import { toErrorPayload } from '../../core/app-error';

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
      expect(mockRequirementOrchestrator.start).toHaveBeenCalledWith('user-1', '学习 TypeScript', { contextMode: 'recent' });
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
  });
});
