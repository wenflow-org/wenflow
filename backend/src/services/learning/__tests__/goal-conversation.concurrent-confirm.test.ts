/**
 * D2-01 回归：并发普通回合 vs 确认。
 *
 * 病灶：确认链路用 conversation.revision 做 CAS；普通 /reply 回合也会推进 revision。
 * CAS 失配后旧实现无条件走 resolveConcurrentConfirmation，在 latest.learningPathId 为空时
 * 仍构造 completed + path_bound 信封（假成功），且确认文本随 CAS 事务回滚被静默吞掉。
 * 修复后：落败方用最新 revision 重试一次绑定；仍失配且赢家未绑路径时返回非终局可重试信封，
 * 并把确认文本补落库。
 */
const mockExecuteSkill = jest.fn();
const mockRunGoalAsync = jest.fn();
const mockClaimPathCoreGeneration = jest.fn();
const mockMarkActiveGenerationFailed = jest.fn();
const mockAssembleGoalHandoff = jest.fn();
const mockPlatformSettingFindUnique = jest.fn();

interface ConversationRow {
  id: string;
  userId: string;
  description: string;
  stage: string;
  status: string;
  revision: number;
  learningPathId: string | null;
  materialIds: string | null;
  topicPackId: string | null;
  collectedData: string;
  messages: string;
  completedAt?: Date | null;
}

let conversationRecord: ConversationRow;
const pathStore = new Map<string, { id: string; status: string }>();

/** win=正常成功；lose-once=首个 CAS 输给普通回合、重试成功；always-lose=普通回合持续抢先 */
type CasOutcome = 'win' | 'lose-once' | 'always-lose';
let casOutcome: CasOutcome = 'win';
let casLosses = 0;

type RowPatch = {
  collectedData?: unknown;
  messages?: unknown;
  learningPathId?: unknown;
  status?: unknown;
  stage?: unknown;
  completedAt?: unknown;
  revision?: unknown;
};

function applyRowUpdate(data: RowPatch | undefined) {
  if (!data) return;
  if (data.collectedData !== undefined) conversationRecord.collectedData = data.collectedData as string;
  if (data.messages !== undefined) conversationRecord.messages = data.messages as string;
  if (data.learningPathId !== undefined) conversationRecord.learningPathId = data.learningPathId as string | null;
  if (data.status !== undefined) conversationRecord.status = data.status as string;
  if (data.stage !== undefined) conversationRecord.stage = data.stage as string;
  if (data.completedAt !== undefined) conversationRecord.completedAt = data.completedAt as Date;
  if (data.revision && typeof data.revision === 'object') conversationRecord.revision += 1;
}

/** 模拟另一标签页的普通回合：只推进 revision + 追加一条普通用户消息，不绑定路径 */
function simulateConcurrentNormalTurn() {
  conversationRecord.revision += 1;
  const data = JSON.parse(conversationRecord.collectedData || '{}') as { messages?: unknown[] };
  data.messages = [...(Array.isArray(data.messages) ? data.messages : []), { role: 'user', content: '另一标签页的普通消息' }];
  conversationRecord.collectedData = JSON.stringify(data);
}

const mockGoalUpdate = jest.fn(async ({ data }: { data: RowPatch }) => {
  applyRowUpdate(data);
  return conversationRecord;
});
const mockGoalUpdateMany = jest.fn(async ({ where, data }: { where: { revision?: number }; data: RowPatch }) => {
  if (where.revision !== undefined) {
    const shouldLose = casOutcome === 'always-lose' || (casOutcome === 'lose-once' && casLosses === 0);
    if (shouldLose) {
      casLosses += 1;
      simulateConcurrentNormalTurn();
      return { count: 0 };
    }
  }
  applyRowUpdate(data);
  return { count: 1 };
});
const mockGoalFindUnique = jest.fn(async () => conversationRecord);
// 入口读取是「事务外快照」：并发写推进 revision 后，调用方手里的 conversation.revision 必须仍是旧值。
const mockGoalFindFirst = jest.fn(async () => ({ ...conversationRecord }));

const goalTxView = {
  goal_conversations: {
    findUnique: async () => conversationRecord,
    update: mockGoalUpdate,
    updateMany: mockGoalUpdateMany,
  },
};

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    $transaction: async (cb: (tx: typeof goalTxView) => unknown) => cb(goalTxView),
    goal_conversations: {
      findFirst: mockGoalFindFirst,
      findUnique: mockGoalFindUnique,
      update: mockGoalUpdate,
      updateMany: mockGoalUpdateMany,
    },
    learning_paths: {
      findFirst: jest.fn(async ({ where }: { where: { id?: string } }) => pathStore.get(where?.id ?? '') || null),
      findUnique: jest.fn(async ({ where }: { where: { id?: string } }) => pathStore.get(where?.id ?? '') || null),
      create: jest.fn(async ({ data }: { data: { id: string; status?: string } }) => {
        const row = { id: data.id, status: data.status || 'generating' };
        pathStore.set(data.id, row);
        return row;
      }),
      delete: jest.fn(async ({ where }: { where: { id: string } }) => {
        pathStore.delete(where.id);
        return {};
      }),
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
    generateFromGoal: jest.fn(),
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

const UNDERSTANDING = {
  surface_goal: '学会手冲咖啡',
  real_problem: '想系统学注水手法、粉水比与萃取判断这些知识',
  platform_judgment: 'judgeable_output',
  skill_nature: 'knowledge_structure',
  primary_block_type: 'capability',
  recurrence: 'recurring',
  block_type_evidence: '想掌握注水手法与粉水比的可验证方法',
};

const CONFIRMABLE_PROPOSAL = {
  learning_direction: '先掌握注水手法与粉水比，再练萃取判断',
  first_deliverable: '一杯按参数冲出的手冲咖啡与记录',
  key_stages: ['器具与参数认知', '注水手法练习', '萃取判断复盘'],
  out_of_scope: [],
};

function seedConversation() {
  conversationRecord = {
    id: 'conv-1',
    userId: 'user-1',
    description: '学会手冲咖啡',
    stage: 'proposing',
    status: 'active',
    revision: 10,
    learningPathId: null,
    materialIds: null,
    topicPackId: null,
    collectedData: JSON.stringify({
      messages: [
        { role: 'user', content: '学会手冲咖啡' },
        { role: 'ai', content: '方案如下，请确认。' },
      ],
      understanding: UNDERSTANDING,
      stage: 'proposing',
      confidence: 0.82,
      collected: {},
      confirmedProposal: CONFIRMABLE_PROPOSAL,
    }),
    messages: '[]',
  };
}

function persistedMessages(): Array<{ role: string; content: string }> {
  return (JSON.parse(conversationRecord.collectedData || '{}') as { messages?: Array<{ role: string; content: string }> }).messages ?? [];
}

beforeEach(() => {
  jest.clearAllMocks();
  pathStore.clear();
  casOutcome = 'win';
  casLosses = 0;
  seedConversation();
  mockAssembleGoalHandoff.mockResolvedValue(null);
  mockPlatformSettingFindUnique.mockResolvedValue(null);
  mockClaimPathCoreGeneration.mockResolvedValue('run-1');
  mockMarkActiveGenerationFailed.mockResolvedValue(undefined);
});

describe('D2-01 并发普通回合 vs 确认', () => {
  it('普通回合先推进 revision：确认用最新 revision 重试一次绑定成功，确认文本落库', async () => {
    casOutcome = 'lose-once';

    const result = await goalConversationService.continueConversation(
      'conv-1', '确认并生成路径', 'user-1', { confirmProposal: true }
    );

    const core = result.internal.core as {
      stage: string; isCompleted: boolean; learningPath: { id: string } | null; terminalKind?: string;
    };
    expect(core.stage).toBe('completed');
    expect(core.isCompleted).toBe(true);
    expect(core.learningPath).toEqual({ id: expect.any(String), status: 'generating' });
    // 路径真的绑上了（不是假完成）
    expect(conversationRecord.learningPathId).toBe(core.learningPath!.id);
    expect(conversationRecord.status).toBe('completed');
    expect(JSON.parse(conversationRecord.collectedData || '{}').terminalKind).toBe('path_bound');
    // CAS 确实经历了「旧 revision 失配 → 新 revision 成功」
    const casRevisions = (mockGoalUpdateMany.mock.calls as unknown as Array<[{ where: { revision?: number } }]>)
      .map(([args]) => args.where.revision)
      .filter((rev) => rev !== undefined);
    expect(casRevisions).toEqual([10, 11]);
    // 确认文本没有随首次 CAS 事务回滚被吞掉
    expect(persistedMessages()).toContainEqual(expect.objectContaining({ role: 'user', content: '确认并生成路径' }));
    expect(mockRunGoalAsync).toHaveBeenCalledTimes(1);
  });

  it('普通回合持续抢先（两次 CAS 都失配）：返回非终局可重试信封，不假报 completed/path_bound，确认文本仍落库', async () => {
    casOutcome = 'always-lose';

    const result = await goalConversationService.continueConversation(
      'conv-1', '确认并生成路径', 'user-1', { confirmProposal: true }
    );

    const core = result.internal.core as {
      stage: string; isCompleted: boolean; learningPath: { id: string } | null; terminalKind?: string;
    };
    // 关键：绝不能是 completed + path_bound 的假终态
    expect(core.isCompleted).toBe(false);
    expect(core.stage).not.toBe('completed');
    expect(core.stage).not.toBe('ready');
    expect(core.terminalKind).toBeUndefined();
    expect(core.learningPath).toBeNull();
    expect(conversationRecord.learningPathId).toBeNull();
    expect(result.userVisible).toContain('再确认一次');
    // 确认文本补落库（不随 CAS 事务回滚被吞）
    expect(persistedMessages()).toContainEqual(expect.objectContaining({ role: 'user', content: '确认并生成路径' }));
    // 没有投递任何路径生成
    expect(mockRunGoalAsync).not.toHaveBeenCalled();
  });
});
