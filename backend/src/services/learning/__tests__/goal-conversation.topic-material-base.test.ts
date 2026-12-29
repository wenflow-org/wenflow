/**
 * 专题会话的包内资料底座（专题对学习者无感，2026-12-13）在 goal-conversation.service 两处写入的回归。
 *
 * 背景：前端每个回复回合都会整包回传自己的挂载列表（没挂就是 []），continueConversation 据此覆盖
 * 会话的 materialIds。改动前「显式列表顶掉包内全集」，真实学习者从第二轮起就拿不到包内资料
 * （验课走虚拟学习者、不带 materialIds，所以验课与验收都没暴露）。这里锁住：
 * 1. 学习者通道：发起与回复都把包内资料合并为底座，个人资料在前；
 * 2. 验课通道口径不变：未声明取包内全集，显式列表照旧整包生效；
 * 3. 普通会话零变化：没有专题时列表原样落库，且不查包内资料。
 *
 * callAI 一律让 executeSkill 抛错：本轮只关心资料列表的落库写，不进入模型回合。
 */
const mockExecuteSkill = jest.fn();
const mockRunGoalAsync = jest.fn();
const mockGenerateFromGoal = jest.fn();
const mockClaimPathCoreGeneration = jest.fn();
const mockMarkActiveGenerationFailed = jest.fn();
const mockAssembleGoalHandoff = jest.fn();
const mockPlatformSettingFindUnique = jest.fn();
const mockPackFindUnique = jest.fn();
const mockPackMaterialsFindMany = jest.fn();

/** 落库写入里本测试关心的几列（其余列原样透传，不参与断言）。 */
type ConversationWrite = {
  materialIds?: string;
  topicPackId?: string;
  collectedData?: string;
  messages?: string;
  stage?: string;
  [key: string]: unknown;
};

/** 会话行的完整形状：seedConversation 与 create 桩共用。 */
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

const mockGoalFindFirst = jest.fn(async () => conversationRecord);
const mockGoalFindUnique = jest.fn(async () => conversationRecord);
const mockGoalUpdate = jest.fn(async (args: { data?: ConversationWrite }) => {
  if (args.data?.collectedData && conversationRecord) conversationRecord.collectedData = args.data.collectedData;
  return conversationRecord;
});
const mockGoalUpdateMany = jest.fn(async (args: { data?: ConversationWrite }) => {
  if (conversationRecord) {
    if (args.data?.collectedData) conversationRecord.collectedData = args.data.collectedData;
    if (args.data?.messages) conversationRecord.messages = args.data.messages;
    if (args.data?.stage) conversationRecord.stage = args.data.stage;
  }
  return { count: 1 };
});
const mockGoalCreate = jest.fn(async (args: { data: ConversationWrite }) => {
  conversationRecord = {
    id: 'conv-created',
    userId: 'user-1',
    description: '',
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

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    $transaction: async (cb: (tx: Record<string, unknown>) => unknown) => cb({
      goal_conversations: {
        findUnique: async () => conversationRecord,
        update: mockGoalUpdate,
        updateMany: mockGoalUpdateMany,
      },
    }),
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

jest.mock('../../../config/system-database', () => ({
  __esModule: true,
  default: {
    platform_settings: {
      findUnique: (...args: unknown[]) => mockPlatformSettingFindUnique(...args),
    },
  },
}));

jest.mock('../../../skills', () => ({
  __esModule: true,
  executeSkill: (...args: unknown[]) => mockExecuteSkill(...args),
}));
jest.mock('../../../skills/goal-conversation', () => ({
  __esModule: true,
  goalConversationAgentDefinition: { id: 'goal-conversation' },
}));
jest.mock('../../../coordinators/path.coordinator', () => ({
  __esModule: true,
  default: {
    runGoalAsync: (...args: unknown[]) => mockRunGoalAsync(...args),
    generateFromGoal: (...args: unknown[]) => mockGenerateFromGoal(...args),
  },
}));
jest.mock('../../field-dispatcher', () => ({
  __esModule: true,
  assembleGoalHandoff: (...args: unknown[]) => mockAssembleGoalHandoff(...args),
}));
jest.mock('../../learning/goal-path-visible-summary', () => ({
  __esModule: true,
  buildGoalPathVisibleSummary: jest.fn(() => ({})),
}));
jest.mock('../../learning/learning.service', () => ({
  __esModule: true,
  default: {
    claimPathCoreGeneration: (...args: unknown[]) => mockClaimPathCoreGeneration(...args),
    markActiveGenerationFailed: (...args: unknown[]) => mockMarkActiveGenerationFailed(...args),
  },
}));
jest.mock('../../security/sandbox-resolver.service', () => ({
  __esModule: true,
  checkAgentSandboxRefsFromContext: jest.fn(async () => undefined),
}));
jest.mock('../../../events/contracts', () => ({
  __esModule: true,
  createDomainEvent: jest.fn((input: unknown) => input),
}));
jest.mock('../../../events/outbox.repository', () => ({
  __esModule: true,
  enqueueDomainEvent: jest.fn(async () => undefined),
}));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import goalConversationService from '../goal-conversation.service';

const STOP = 'stop-after-material-write';
const PACK = {
  id: 'pack-1',
  slug: 'deployment',
  title: '部署专题',
  audience: null,
  scopeInclude: null,
  scopeExclude: JSON.stringify(['竞赛题']),
  status: 'active',
  entryEnabled: true,
  accessCodeHash: null,
};

function seedConversation(overrides: Partial<ConversationRecord> = {}) {
  conversationRecord = {
    id: 'conv-1',
    userId: 'user-1',
    description: '随便聊聊',
    stage: 'understanding',
    status: 'active',
    revision: 1,
    learningPathId: null,
    materialIds: '[]',
    topicPackId: 'pack-1',
    collectedData: JSON.stringify({
      messages: [
        { role: 'user', content: '之前说过的一句话' },
        { role: 'ai', content: '好的，我记下了' },
      ],
      understanding: {},
      stage: 'understanding',
      confidence: 0,
      collected: {},
    }),
    messages: '[]',
    ...overrides,
  };
}

/** 本轮所有带 materialIds 的落库写（update），解析成数组。 */
function materialWrites(): string[][] {
  return mockGoalUpdate.mock.calls
    .map(([args]) => args.data)
    .filter((data): data is ConversationWrite => !!data && data.materialIds !== undefined)
    .map((data) => JSON.parse(data.materialIds as string) as string[]);
}

function createdData(index = 0): ConversationWrite {
  return mockGoalCreate.mock.calls[index][0].data;
}

/** create 桩落库的资料列表（JSON 文本 → 数组）。 */
function createdIds(index = 0): string[] {
  return JSON.parse(createdData(index).materialIds ?? 'null') as string[];
}

beforeEach(() => {
  jest.clearAllMocks();
  mockExecuteSkill.mockReset();
  mockExecuteSkill.mockRejectedValue(new Error(STOP));
  seedConversation();
  mockAssembleGoalHandoff.mockResolvedValue(null);
  mockPlatformSettingFindUnique.mockResolvedValue(null);
  mockClaimPathCoreGeneration.mockResolvedValue('run-1');
  mockMarkActiveGenerationFailed.mockResolvedValue(undefined);
  mockPackFindUnique.mockResolvedValue(PACK);
  mockPackMaterialsFindMany.mockResolvedValue([{ materialId: 'pk-1' }, { materialId: 'pk-2' }]);
});

describe('continueConversation：每个回复回合都补回包内底座', () => {
  it('前端回传 []（没挂个人资料）：包内资料保留，不被空列表冲掉', async () => {
    await expect(
      goalConversationService.continueConversation('conv-1', '继续', 'user-1', { materialIds: [] })
    ).rejects.toThrow(STOP);

    expect(materialWrites()).toEqual([['pk-1', 'pk-2']]);
  });

  it('挂了个人资料：个人资料在前，包内资料补足', async () => {
    await expect(
      goalConversationService.continueConversation('conv-1', '继续', 'user-1', { materialIds: ['p-1'] })
    ).rejects.toThrow(STOP);

    expect(materialWrites()).toEqual([['p-1', 'pk-1', 'pk-2']]);
  });

  it('验课通道：显式列表照旧整包生效，不合并', async () => {
    await expect(
      goalConversationService.continueConversation('conv-1', '继续', 'user-1', {
        materialIds: ['p-1'],
        topicPackValidation: true,
      })
    ).rejects.toThrow(STOP);

    expect(materialWrites()).toEqual([['p-1']]);
  });

  it('包已被删除（包内资料为空）：按声明原样落库', async () => {
    mockPackMaterialsFindMany.mockResolvedValue([]);

    await expect(
      goalConversationService.continueConversation('conv-1', '继续', 'user-1', { materialIds: ['p-1'] })
    ).rejects.toThrow(STOP);

    expect(materialWrites()).toEqual([['p-1']]);
  });
});

describe('普通会话零变化', () => {
  it('没有专题：列表原样落库，且不查包内资料', async () => {
    seedConversation({ topicPackId: null });

    await expect(
      goalConversationService.continueConversation('conv-1', '继续', 'user-1', { materialIds: [] })
    ).rejects.toThrow(STOP);

    expect(materialWrites()).toEqual([[]]);
    expect(mockPackMaterialsFindMany).not.toHaveBeenCalled();
  });
});

describe('startConversation', () => {
  it('学习者通道绑定专题：回传 [] 时落库包内全集，并写入归属与边界快照', async () => {
    conversationRecord = null;

    await expect(
      goalConversationService.startConversation('user-1', '想学二次函数', { topicPackId: 'pack-1', materialIds: [] })
    ).rejects.toThrow(STOP);

    expect(createdIds()).toEqual(['pk-1', 'pk-2']);
    expect(createdData().topicPackId).toBe('pack-1');
    expect(JSON.parse(createdData().collectedData ?? "{}").topicScope.exclude).toEqual(['竞赛题']);
  });

  it('学习者通道 + 个人资料：个人资料在前，包内补足', async () => {
    conversationRecord = null;

    await expect(
      goalConversationService.startConversation('user-1', '想学二次函数', {
        topicPackId: 'pack-1',
        materialIds: ['p-1'],
      })
    ).rejects.toThrow(STOP);

    expect(createdIds()).toEqual(['p-1', 'pk-1', 'pk-2']);
  });

  it('验课通道口径不变：未声明取包内全集，显式列表原样生效', async () => {
    conversationRecord = null;
    await expect(
      goalConversationService.startConversation('user-1', '想学二次函数', {
        topicPackId: 'pack-1',
        topicPackValidation: true,
      })
    ).rejects.toThrow(STOP);
    expect(createdIds(0)).toEqual(['pk-1', 'pk-2']);

    conversationRecord = null;
    await expect(
      goalConversationService.startConversation('user-1', '想学二次函数', {
        topicPackId: 'pack-1',
        topicPackValidation: true,
        materialIds: ['p-1'],
      })
    ).rejects.toThrow(STOP);
    expect(createdIds(1)).toEqual(['p-1']);
  });

  it('复用未完成的同目标会话：同样写入合并后的列表', async () => {
    // 没有 AI 回复的残留会话会被复用；此时不能只补归属不补资料。
    seedConversation({
      collectedData: JSON.stringify({ messages: [{ role: 'user', content: '随便聊聊' }] }),
    });

    await expect(
      goalConversationService.startConversation('user-1', '随便聊聊', { topicPackId: 'pack-1', materialIds: [] })
    ).rejects.toThrow(STOP);

    expect(materialWrites()).toContainEqual(['pk-1', 'pk-2']);
  });

  it('复用未完成会话但本次不带专题：清掉上一次失败尝试的 topicPackId/topicScope，不沿用旧包资料', async () => {
    seedConversation({
      topicPackId: 'pack-1',
      materialIds: JSON.stringify(['pk-1', 'pk-2']),
      collectedData: JSON.stringify({
        messages: [{ role: 'user', content: '随便聊聊' }],
        collected: { pace: 'slow' },
        topicScope: { id: 'pack-1', title: '旧专题' },
      }),
    });

    await expect(
      goalConversationService.startConversation('user-1', '随便聊聊', { materialIds: [] })
    ).rejects.toThrow(STOP);

    const reuseData = mockGoalUpdate.mock.calls
      .map(([args]) => args.data as ConversationWrite | undefined)
      .find((data) => data && Object.prototype.hasOwnProperty.call(data, 'topicPackId'));
    expect(reuseData).toBeTruthy();
    expect(reuseData!.topicPackId).toBeNull();
    expect(reuseData!.materialIds).toBe('[]');
    const collected = JSON.parse(reuseData!.collectedData || '{}');
    expect(collected.topicScope).toBeUndefined();
    expect(collected.collected).toEqual({ pace: 'slow' });
  });

  it('复用未完成会话 + 专题 + 负荷画像：一次写同时保留 topicScope 与 learnerLoadProfile', async () => {
    seedConversation({
      topicPackId: null,
      materialIds: '[]',
      collectedData: JSON.stringify({
        messages: [{ role: 'user', content: '随便聊聊' }],
        collected: { pace: 'slow' },
      }),
    });

    await expect(
      goalConversationService.startConversation('user-1', '随便聊聊', {
        topicPackId: 'pack-1',
        materialIds: [],
        learnerLoadProfile: { availableTime: 'minimal', loadTolerance: 'low' },
      })
    ).rejects.toThrow(STOP);

    const reuseData = mockGoalUpdate.mock.calls
      .map(([args]) => args.data as ConversationWrite | undefined)
      .find((data) => data && Object.prototype.hasOwnProperty.call(data, 'topicPackId'));
    expect(reuseData).toBeTruthy();
    expect(reuseData!.topicPackId).toBe('pack-1');
    const collected = JSON.parse(reuseData!.collectedData || '{}');
    expect(collected.topicScope?.exclude).toEqual(['竞赛题']);
    expect(collected.learnerLoadProfile).toEqual({ availableTime: 'minimal', loadTolerance: 'low' });
    expect(collected.collected).toEqual({ pace: 'slow' });
  });

  it('没有专题：回传列表原样落库', async () => {
    conversationRecord = null;

    await expect(
      goalConversationService.startConversation('user-1', '想学 SQL', { materialIds: [] })
    ).rejects.toThrow(STOP);

    expect(createdIds()).toEqual([]);
    expect(createdData()).not.toHaveProperty('topicPackId');
  });
});

describe('验课通道：草稿/未开入口包（D1-P1-02）', () => {
  const DRAFT_PACK = { ...PACK, status: 'draft', entryEnabled: false };

  it('topicPackValidation:true → 草稿包仍写入 topicPackId / topicScope / 包内资料', async () => {
    conversationRecord = null;
    mockPackFindUnique.mockResolvedValue(DRAFT_PACK);

    await expect(
      goalConversationService.startConversation('user-1', '想学二次函数', {
        topicPackId: 'pack-1',
        topicPackValidation: true,
      })
    ).rejects.toThrow(STOP);

    // 验课必须在开放之前就能绑定专题：归属、边界快照、包资料缺一不可
    expect(createdData().topicPackId).toBe('pack-1');
    expect(JSON.parse(createdData().collectedData ?? '{}').topicScope).toMatchObject({
      id: 'pack-1',
      slug: 'deployment',
      title: '部署专题',
      exclude: ['竞赛题'],
    });
    expect(createdIds()).toEqual(['pk-1', 'pk-2']);
  });

  it('未带 topicPackValidation：草稿包按普通会话处理，不注入归属/边界/资料', async () => {
    conversationRecord = null;
    mockPackFindUnique.mockResolvedValue(DRAFT_PACK);

    await expect(
      goalConversationService.startConversation('user-1', '想学二次函数', { topicPackId: 'pack-1' })
    ).rejects.toThrow(STOP);

    expect(createdData().topicPackId).toBeUndefined();
    expect(JSON.parse(createdData().collectedData ?? '{}').topicScope).toBeUndefined();
    expect(createdData().materialIds).toBeUndefined();
  });
});
