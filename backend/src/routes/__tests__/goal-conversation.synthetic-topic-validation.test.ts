/**
 * D1-P1-02 端到端回归：synthetic projection 注入草稿专题包 id 时，路由必须把
 * topicPackValidation:true 经 requirement.coordinator 透传到 goalConversationService，
 * 否则 resolveEntryTopicPack 会把草稿/未开入口包挡掉，验课退化成无专题普通会话。
 * 这里用真实路由 + 真实 coordinator + 真实 service（只 mock DB/模型），断言落库的
 * goal_conversations.topicPackId / collectedData.topicScope / materialIds。
 */
const mockExecuteSkill = jest.fn();
const mockPackFindUnique = jest.fn();
const mockPackMaterialsFindMany = jest.fn();
const mockPlatformSettingFindUnique = jest.fn();

type ConversationWrite = {
  materialIds?: string;
  topicPackId?: string;
  collectedData?: string;
  messages?: string;
  [key: string]: unknown;
};
type ConversationRecord = {
  id: string;
  userId: string;
  description: string;
  stage: string;
  status: string;
  revision: number;
  learningPathId: string | null;
  materialIds: string;
  topicPackId: string | null;
  collectedData: string;
  messages: string;
};

let conversationRecord: ConversationRecord | null = null;
let createdData: ConversationWrite | null = null;

const mockGoalFindFirst = jest.fn(async () => conversationRecord);
const mockGoalFindUnique = jest.fn(async () => conversationRecord);
const mockGoalUpdate = jest.fn(async (args: { data?: ConversationWrite }) => {
  if (args.data?.collectedData && conversationRecord) conversationRecord.collectedData = args.data.collectedData;
  return conversationRecord;
});
const mockGoalUpdateMany = jest.fn(async () => ({ count: 1 }));
const mockGoalCreate = jest.fn(async (args: { data: ConversationWrite }) => {
  createdData = args.data;
  conversationRecord = {
    id: 'conv-created',
    userId: 'synthetic-user-1',
    description: '想学二次函数',
    stage: 'understanding',
    status: 'active',
    revision: 1,
    learningPathId: null,
    materialIds: '[]',
    topicPackId: null,
    collectedData: '{}',
    messages: '[]',
    ...args.data,
  };
  return conversationRecord;
});

const goalTxView = {
  goal_conversations: {
    findUnique: async () => conversationRecord,
    update: mockGoalUpdate,
    updateMany: mockGoalUpdateMany,
  },
};

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    $transaction: async (cb: (tx: typeof goalTxView) => unknown) => cb(goalTxView),
    goal_conversations: {
      findFirst: mockGoalFindFirst,
      findUnique: mockGoalFindUnique,
      update: mockGoalUpdate,
      updateMany: mockGoalUpdateMany,
      create: mockGoalCreate,
    },
    topic_packs: { findUnique: (...args: unknown[]) => mockPackFindUnique(...args) },
    topic_pack_materials: { findMany: (...args: unknown[]) => mockPackMaterialsFindMany(...args) },
    learning_paths: {
      findFirst: jest.fn(async () => null),
      findUnique: jest.fn(async () => null),
      create: jest.fn(async (args: { data: { id?: string } }) => ({ id: args.data.id, status: 'generating' })),
    },
  },
}));
jest.mock('../../config/system-database', () => ({
  __esModule: true,
  default: { platform_settings: { findUnique: (...args: unknown[]) => mockPlatformSettingFindUnique(...args) } },
}));
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../skills', () => ({
  __esModule: true,
  executeSkill: (...args: unknown[]) => mockExecuteSkill(...args),
}));
jest.mock('../../skills/goal-conversation', () => ({
  __esModule: true,
  goalConversationAgentDefinition: { id: 'goal-conversation' },
}));
jest.mock('../../coordinators/path.coordinator', () => ({
  __esModule: true,
  default: { runGoalAsync: jest.fn(), generateFromGoal: jest.fn() },
}));
jest.mock('../../services/field-dispatcher', () => ({
  __esModule: true,
  assembleGoalHandoff: jest.fn(async () => null),
}));
jest.mock('../../services/learning/goal-path-visible-summary', () => ({
  __esModule: true,
  buildGoalPathVisibleSummary: jest.fn(() => ({})),
}));
jest.mock('../../services/learning/learning.service', () => ({
  __esModule: true,
  default: { claimPathCoreGeneration: jest.fn(), markActiveGenerationFailed: jest.fn() },
}));
jest.mock('../../services/security/sandbox-resolver.service', () => ({
  __esModule: true,
  checkAgentSandboxRefsFromContext: jest.fn(async () => undefined),
}));
jest.mock('../../events/contracts', () => ({ __esModule: true, createDomainEvent: jest.fn((input: unknown) => input) }));
jest.mock('../../events/outbox.repository', () => ({ __esModule: true, enqueueDomainEvent: jest.fn(async () => undefined) }));
jest.mock('../../middleware/auth.middleware', () => ({
  __esModule: true,
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import router from '../goal-conversation';

type RouteHandler = (req: unknown, res: unknown, next?: unknown) => unknown;
interface RouteLayer {
  route?: { path?: string; methods?: Record<string, boolean | undefined>; stack?: Array<{ handle: RouteHandler }> };
}
function getRouteHandler(path: string, method: 'post' | 'get' = 'post'): RouteHandler {
  const stack = (router as unknown as { stack?: RouteLayer[] }).stack ?? [];
  const layer = stack.find((item) => item.route?.path === path && item.route?.methods?.[method]);
  const handle = layer?.route?.stack?.[layer.route.stack.length - 1]?.handle;
  if (!handle) throw new Error(`Route not found: ${path}`);
  return handle;
}
function createResponse() {
  const res = {
    status: jest.fn(),
    json: jest.fn(),
    next: (_err?: unknown) => {},
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

const DRAFT_PACK = {
  id: 'pack-draft-1',
  slug: 'deployment',
  title: '部署专题',
  audience: null,
  scopeInclude: null,
  scopeExclude: JSON.stringify(['竞赛题']),
  status: 'draft',
  entryEnabled: false,
  accessCodeHash: null,
};

const STOP = 'stop-after-goal-create';

beforeEach(() => {
  jest.clearAllMocks();
  conversationRecord = null;
  createdData = null;
  mockExecuteSkill.mockRejectedValue(new Error(STOP));
  mockPackFindUnique.mockResolvedValue(DRAFT_PACK);
  mockPackMaterialsFindMany.mockResolvedValue([{ materialId: 'pk-1' }, { materialId: 'pk-2' }]);
  mockPlatformSettingFindUnique.mockResolvedValue(null);
});

describe('D1-P1-02 synthetic projection + 草稿专题包', () => {
  it('draft 包仍写入 goal_conversations.topicPackId / topicScope / 包内资料', async () => {
    const handler = getRouteHandler('/start');
    const res = createResponse();

    await handler({
      user: { userId: 'synthetic-user-1', projection: { grantSource: 'synthetic' } },
      syntheticTopicPackId: 'pack-draft-1',
      body: { input: { text: '想学二次函数' } },
      headers: {},
    }, res, res.next);

    // 模型回合被 STOP 中止，但会话创建已落库：验证专题绑定真实生效
    expect(createdData).toBeTruthy();
    expect(createdData!.topicPackId).toBe('pack-draft-1');
    const collected = JSON.parse(createdData!.collectedData || '{}');
    expect(collected.topicScope).toMatchObject({
      id: 'pack-draft-1',
      slug: 'deployment',
      title: '部署专题',
      exclude: ['竞赛题'],
    });
    expect(JSON.parse(createdData!.materialIds || 'null')).toEqual(['pk-1', 'pk-2']);
  });
});
