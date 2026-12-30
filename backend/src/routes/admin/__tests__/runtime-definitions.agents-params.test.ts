/**
 * GET /runtime-definitions/agents 参数口径：
 * - defaultTemperature/defaultMaxTokens 读 ACTIVE 基线（variant=NULL）prompt 参数（core.yaml 编译产物），
 *   不读已删除的 manifest.defaultModelConfig；无 ACTIVE 基线时回落 definition.ts codeDefaults。
 * - A/B 实验臂不参与「默认参数」读数（pickActivePromptPerAgent 口径）。
 */
const mockListAgentManifest = jest.fn();
const mockListActiveAgentPrompts = jest.fn();

jest.mock('../../../services/agents/agent-manifest.service', () => ({
  listAgentManifest: (...args: unknown[]) => mockListAgentManifest(...args),
}));

jest.mock('../../../services/agents/agent-prompt.service', () => ({
  listActiveAgentPrompts: (...args: unknown[]) => mockListActiveAgentPrompts(...args),
  pickActivePromptPerAgent: (rows: Array<{ agentId: string; version: number; variant?: string | null }>) => {
    const baseline = new Map<string, { agentId: string; version: number; variant?: string | null }>();
    const latest = new Map<string, { agentId: string; version: number; variant?: string | null }>();
    for (const row of rows) {
      const prevLatest = latest.get(row.agentId);
      if (!prevLatest || row.version > prevLatest.version) latest.set(row.agentId, row);
      if (row.variant) continue;
      const prevBase = baseline.get(row.agentId);
      if (!prevBase || row.version > prevBase.version) baseline.set(row.agentId, row);
    }
    const out = new Map<string, { agentId: string; version: number; variant?: string | null }>();
    for (const [agentId, row] of latest) out.set(agentId, baseline.get(agentId) ?? row);
    return out;
  },
}));

jest.mock('../../../services/prompt-ops/prompt-call-log.service', () => ({
  listPromptCallLogs: jest.fn(async () => []),
}));

jest.mock('../../../services/agents/orchestration-steps.service', () => ({
  resolveStepAgent: jest.fn(() => ({ resolved: true })),
}));

jest.mock('../../../coordinators/definitions-registry', () => ({
  ORCHESTRATOR_RUNTIME_DEFINITIONS: [],
  SKILL_RUNTIME_DEFINITIONS: [
    {
      id: 'skill:goal-conversation',
      displayName: '目标对话 Skill',
      source: 'code',
      managedByCode: true,
      defaultTemperature: 0.7,
      defaultMaxTokens: 2000,
    },
    {
      id: 'skill:profile-learning-predict',
      displayName: '学习表现预测 Skill',
      source: 'code',
      managedByCode: true,
      defaultTemperature: 0.2,
      defaultMaxTokens: 1200,
    },
  ],
}));

interface RouteLayer {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
    stack: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
}

let router: { stack: RouteLayer[] };

beforeAll(() => {
  jest.isolateModules(() => {
    router = require('../runtime-definitions').default as { stack: RouteLayer[] };
  });
});

afterEach(() => {
  jest.clearAllMocks();
});

function getRouteHandler(p: string, method = 'get') {
  const layer = router.stack.find(
    (item) => item.route?.path === p && item.route?.methods?.[method],
  );
  if (!layer || !layer.route) throw new Error(`Route not found: ${method.toUpperCase()} ${p}`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

async function callAgents() {
  const handler = getRouteHandler('/agents');
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  await handler({ query: {} }, res, () => undefined);
  return res;
}

describe('GET /runtime-definitions/agents 参数权威源', () => {
  beforeEach(() => {
    mockListAgentManifest.mockReturnValue([
      {
        id: 'skill:goal-conversation',
        kind: 'skill',
        name: '目标对话 Skill',
        description: 'desc',
        category: 'goal',
        runtimeEnabled: true,
        userVisible: false,
      },
      {
        id: 'skill:profile-learning-predict',
        kind: 'skill',
        name: '学习表现预测 Skill',
        description: 'desc',
        category: 'profile',
        runtimeEnabled: true,
        userVisible: false,
      },
    ]);
    mockListActiveAgentPrompts.mockResolvedValue([
      {
        agentId: 'skill:goal-conversation',
        id: 'p-arm',
        version: 6,
        variant: 'B',
        temperature: 0.9,
        maxTokens: 1000,
      },
      {
        agentId: 'skill:goal-conversation',
        id: 'p-base',
        version: 5,
        variant: null,
        temperature: 0.35,
        maxTokens: 64000,
      },
    ]);
  });

  it('有 ACTIVE 基线时读基线 prompt 参数（忽略 A/B 实验臂与 manifest 旧值）', async () => {
    const res = await callAgents();
    const body = res.json.mock.calls[0][0];
    const goal = body.data.find((item: { id: string }) => item.id === 'skill:goal-conversation');
    expect(goal.activePrompt.id).toBe('p-base');
    expect(goal.defaultTemperature).toBe(0.35);
    expect(goal.defaultMaxTokens).toBe(64000);
    expect(goal).not.toHaveProperty('defaultModelConfig');
  });

  it('无 ACTIVE prompt 时回落 definition.ts codeDefaults', async () => {
    const res = await callAgents();
    const body = res.json.mock.calls[0][0];
    const predict = body.data.find((item: { id: string }) => item.id === 'skill:profile-learning-predict');
    expect(predict.activePrompt).toBeNull();
    expect(predict.defaultTemperature).toBe(0.2);
    expect(predict.defaultMaxTokens).toBe(1200);
  });
});
