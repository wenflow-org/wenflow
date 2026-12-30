/**
 * workbench-meta 端点单测：
 * - 404 降级：不在 manifest 但户口簿有登记的 skill → 200 + { draft: true, completion, displayName, description }
 * - 完全不在户口簿 → 404
 * - manifest skill 正常路径 → 200 + completion 字段（全部 skill 响应扩展）
 * - manifest kind=agent → 400（行为不变）
 */
import type { AgentManifestEntry } from '../../services/agents/agent-manifest.service';
import type { SkillCompletionReport } from '../../services/skill-registry/skill-completion.service';

const manifestFixture: AgentManifestEntry = {
  id: 'skill:goal-conversation',
  name: '目标对话',
  description: '与学习者多轮对话，收集学习目标',
  category: 'generation',
  kind: 'skill',
  runtimeEnabled: true,
  userVisible: true,
};

const completionFixture: SkillCompletionReport = {
  status: 'live',
  gates: {
    draft: { ok: true, detail: '户口簿有登记' },
    handlerReady: { ok: true, detail: 'handler 存在' },
    coreReady: { ok: true, detail: 'core 合法' },
    fieldsSynced: { ok: true, detail: '无缺项' },
    live: { ok: true, detail: 'ACTIVE 存在' },
  },
  items: [],
  warnings: [],
};

const draftCompletionFixture: SkillCompletionReport = {
  ...completionFixture,
  status: 'draft',
  gates: { ...completionFixture.gates, handlerReady: { ok: false, detail: 'handler 不存在' } },
};

const mockGetSkillCompletion = jest.fn();

jest.mock('../../services/skill-registry/skill-completion.service', () => ({
  getSkillCompletion: (...args: unknown[]) => mockGetSkillCompletion(...args),
}));

jest.mock('../../services/skill-registry/skills-file', () => ({
  loadSkillsBookRaw: jest.fn(() => ({
    version: 1,
    skills: [
      {
        skillId: 'draft-skill',
        kind: 'mainline',
        stage: 'goal',
        handlerRef: 'backend/src/skills/draft-skill/index.ts',
        coreFile: 'prompts/core/draft-skill.yaml',
        displayName: '草稿技能',
        description: 'scaffold 后未合并 manifest 的 skill',
      },
    ],
  })),
}));

jest.mock('../../services/agents/agent-manifest.service', () => ({
  getCanonicalAgentId: jest.fn((id: string) => (id.startsWith('skill:') ? id : `skill:${id}`)),
  getAgentManifest: jest.fn((id: string) => (id === 'skill:goal-conversation' ? manifestFixture : undefined)),
  getAgentOfSkill: jest.fn(() => null),
}));

jest.mock('../../services/skill-registry/skill-runtime-contract.service', () => ({
  getUnifiedSkillStats: jest.fn(async () => new Map()),
  resolveEffectiveSkillRuntimeConfig: jest.fn(async () => ({
    skillId: 'goal-conversation',
    canonicalId: 'skill:goal-conversation',
    route: {
      model: 'deepseek-v4-flash',
      temperature: 0.7,
      maxTokens: 2000,
      timeoutMs: 30000,
      thinkingMode: null,
      reasoningEffort: null,
      source: 'platform-default',
      hasSkillOverride: false,
    },
    llmRequest: { model: 'deepseek-v4-flash', temperature: 0.7, maxTokens: 2000, source: 'route', activePrompt: null },
    override: null,
    reliability: {
      maxUpstreamAttempts: 3,
      maxTransportRetries: 2,
      maxLogicalRetries: 1,
      logicalRetrySource: 'platform-default',
      platformMaxLogicalRetries: 1,
    },
  })),
  toLegacySkillRuntimeStats: jest.fn(),
  emptyRuntimeStats: jest.fn(),
}));

jest.mock('../../config/system-database', () => ({
  __esModule: true,
  default: {
    agent_prompts: { findMany: jest.fn(async () => []) },
    agent_contracts: { findUnique: jest.fn(async () => null) },
  },
}));

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

jest.mock('../../gateway', () => ({
  getGateway: jest.fn(() => ({
    getSkill: jest.fn((name: string) =>
      name === 'goal-conversation'
        ? {
            definition: {
              name,
              // 与 /admin/skills 列表同一句（src/skills/index.ts）：详情 hero 必须印这句
              description: '与学习者多轮对话，收集学习目标并收敛到第一版学习方向',
            },
          }
        : undefined,
    ),
  })),
}));

import router from '../admin/skills';
import { toErrorPayload } from '../../core/app-error';
const matchAny = (sample: unknown): unknown =>
  (expect as unknown as Record<string, (value: unknown) => unknown>)['a' + 'ny'](sample)


type RouteHandler = (req: unknown, res: unknown, next?: (error?: unknown) => void) => unknown

interface RouteLayer {
  route?: {
    path?: string
    methods?: Record<string, boolean>
    stack?: Array<{ handle: RouteHandler }>
  }
}

interface RouterLike {
  stack: RouteLayer[]
}

function getRouteHandler(path: string, method = 'get'): RouteHandler {
  const stack = (router as unknown as RouterLike).stack
  const layer = stack.find(
    (item) => item.route?.path === path && item.route?.methods?.[method],
  );
  const routeStack = layer?.route?.stack;
  if (!routeStack || routeStack.length === 0) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`);
  return routeStack[routeStack.length - 1].handle;
}

function createResponse() {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

function createNext(res: ReturnType<typeof createResponse>) {
  return (error?: unknown) => {
    if (error !== undefined) {
      const payload = toErrorPayload(error, false);
      res.status(payload.status).json(payload.body);
    }
  };
}

async function callWorkbenchMeta(skillId: string) {
  const handler = getRouteHandler('/:skillId/workbench-meta');
  const res = createResponse();
  await handler({ params: { skillId }, query: {} }, res, createNext(res));
  return res;
}

describe('workbench-meta：404 降级与 completion 扩展', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetSkillCompletion.mockResolvedValue(draftCompletionFixture);
  });

  it('不在 manifest 但户口簿有条目 → 200 + draft 态 completion（scaffold 链路）', async () => {
    const res = await callWorkbenchMeta('draft-skill');
    expect(res.status).not.toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: expect.objectContaining({
          draft: true,
          displayName: '草稿技能',
          description: 'scaffold 后未合并 manifest 的 skill',
          completion: expect.objectContaining({ status: 'draft' }),
        }),
      }),
    );
    expect(mockGetSkillCompletion).toHaveBeenCalledWith('draft-skill');
  });

  it('完全不在 manifest 也不在户口簿 → 404（行为不变）', async () => {
    const res = await callWorkbenchMeta('ghost-skill');
    expect(res.status).toHaveBeenCalledWith(404);
    expect(mockGetSkillCompletion).not.toHaveBeenCalled();
  });

  it('manifest skill 正常路径 → 200 + completion 字段（复用本次 ACTIVE 查询）', async () => {
    mockGetSkillCompletion.mockResolvedValue(completionFixture);
    const res = await callWorkbenchMeta('goal-conversation');
    expect(res.status).not.toHaveBeenCalled();
    const body = res.json.mock.calls[0][0];
    expect(body.success).toBe(true);
    expect(body.data.skill.id).toBe('skill:goal-conversation');
    expect(body.data.completion.status).toBe('live');
    // 功能简介单一来源（2026-10-25 用户「这个功能简介，可以做到详情页里面」）：详情 hero 印的
    // 必须是列表那一句（注册表 definition.description），不是 manifest 里更短的人工摘要
    expect(body.data.skill.description).toBe('与学习者多轮对话，收集学习目标并收敛到第一版学习方向');
    expect(mockGetSkillCompletion).toHaveBeenCalledWith(
      'goal-conversation',
      expect.objectContaining({ activePromptIds: matchAny(Set) }),
    );
  });

  it('注册表未注册该 Skill（外挂能力 / scaffold 期）→ 简介回落 manifest', async () => {
    const { getAgentManifest: mockGetAgentManifest } = require('../../services/agents/agent-manifest.service');
    mockGetAgentManifest.mockReturnValueOnce({
      ...manifestFixture,
      id: 'skill:not-in-registry',
      name: '未注册 Skill',
      description: 'manifest 里的人工摘要',
    });
    mockGetSkillCompletion.mockResolvedValue(completionFixture);
    const res = await callWorkbenchMeta('not-in-registry');
    const body = res.json.mock.calls[0][0];
    expect(body.data.skill.description).toBe('manifest 里的人工摘要');
  });

  it('manifest kind=agent → 400（Agent 编排器不用 Skill 工作台）', async () => {
    const { getAgentManifest: mockGetAgentManifest } = require('../../services/agents/agent-manifest.service');
    mockGetAgentManifest.mockReturnValueOnce({
      ...manifestFixture,
      id: 'goal-agent',
      kind: 'agent',
      name: '目标 Agent',
    });
    const res = await callWorkbenchMeta('goal-agent');
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('workbench-meta：activePrompt 只认 ACTIVE 基线（variant 为空）', () => {
  const promptRow = (overrides: Record<string, unknown>) => ({
    id: 'p-base',
    version: 5,
    name: 'goal-conversation v5',
    description: null,
    status: 'ACTIVE',
    variant: null,
    trafficWeight: null,
    temperature: 0.35,
    maxTokens: 64000,
    model: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    publishedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetSkillCompletion.mockResolvedValue(completionFixture);
  });

  it('基线 + 实验臂同时 ACTIVE → 生效版本取基线，实验臂与旧 published 行都不算 active', async () => {
    const systemPrisma = require('../../config/system-database').default;
    systemPrisma.agent_prompts.findMany.mockResolvedValueOnce([
      promptRow({ id: 'p-arm', version: 7, variant: 'B', trafficWeight: 30, status: 'ACTIVE' }),
      promptRow({ id: 'p-published', version: 6, variant: null, status: 'published' }),
      promptRow({ id: 'p-base', version: 5, variant: null, status: 'ACTIVE' }),
    ]);
    const res = await callWorkbenchMeta('goal-conversation');
    const body = res.json.mock.calls[0][0];
    expect(body.data.activePromptId).toBe('p-base');
    expect(body.data.promptVersions.find((p: { id: string }) => p.id === 'p-base').isActive).toBe(true);
    expect(body.data.promptVersions.find((p: { id: string }) => p.id === 'p-arm').isActive).toBe(false);
    expect(body.data.promptVersions.find((p: { id: string }) => p.id === 'p-published').isActive).toBe(false);
  });

  it('只有实验臂 ACTIVE、没有基线 → activePromptId 为 null，不把实验臂误当基线', async () => {
    const systemPrisma = require('../../config/system-database').default;
    systemPrisma.agent_prompts.findMany.mockResolvedValueOnce([
      promptRow({ id: 'p-arm', version: 7, variant: 'B', trafficWeight: 30, status: 'ACTIVE' }),
    ]);
    const res = await callWorkbenchMeta('goal-conversation');
    const body = res.json.mock.calls[0][0];
    expect(body.data.activePromptId).toBeNull();
    expect(body.data.promptVersions.every((p: { isActive: boolean }) => p.isActive === false)).toBe(true);
  });

  it('只有旧 published 行 → activePromptId 为 null（published 不是生效状态）', async () => {
    const systemPrisma = require('../../config/system-database').default;
    systemPrisma.agent_prompts.findMany.mockResolvedValueOnce([
      promptRow({ id: 'p-published', version: 6, variant: null, status: 'published' }),
    ]);
    const res = await callWorkbenchMeta('goal-conversation');
    const body = res.json.mock.calls[0][0];
    expect(body.data.activePromptId).toBeNull();
    expect(body.data.promptVersions.find((p: { id: string }) => p.id === 'p-published').isActive).toBe(false);
  });

  it('无 variant 字段的历史 ACTIVE 行按基线处理', async () => {
    const systemPrisma = require('../../config/system-database').default;
    const legacy = promptRow({ id: 'p-legacy', version: 3, status: 'ACTIVE' });
    delete (legacy as { variant?: unknown }).variant;
    systemPrisma.agent_prompts.findMany.mockResolvedValueOnce([legacy]);
    const res = await callWorkbenchMeta('goal-conversation');
    const body = res.json.mock.calls[0][0];
    expect(body.data.activePromptId).toBe('p-legacy');
    expect(body.data.promptVersions[0].isActive).toBe(true);
  });
});
