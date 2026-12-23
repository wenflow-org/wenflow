/**
 * P0-1（审计 U5）：确认后新建的占位路径，aiPromptTemplate 曾经落库为 "{}"。
 *
 * 病灶：createGeneratingPlaceholderPathImpl 调用 buildPlaceholderPromptTemplatePayload 漏了 await；
 * 该方法是 async（内部 await buildGoalPathRequest），未等待就 JSON.stringify(Promise) === '{}'，
 * 于是 goalFinalPayload（含 sourceConversationId / rawGoal / visibleSummary 等交接载荷）整包丢失，
 * 后续路径生成、重生成快照、goal 判定凭证读取全部拿不到 goal 产物。
 * 本用例走真实确认链路（confirmProposal flag → 建占位路径），断言落库模板非空且含 goalFinalPayload。
 */
const mockExecuteSkill = jest.fn();
const mockRunGoalAsync = jest.fn();
const mockGenerateFromGoal = jest.fn();
const mockClaimPathCoreGeneration = jest.fn();
const mockMarkActiveGenerationFailed = jest.fn();
const mockPlatformSettingFindUnique = jest.fn();
const mockCallPrompt = jest.fn();
const mockRecordDegradation = jest.fn();
const mockLearningPathCreate = jest.fn(async ({ data }: { data: { id: string } }) => ({ id: data.id, status: 'generating' }));

interface ConversationRecord {
  id: string;
  userId: string;
  description: string;
  stage: string;
  status: string;
  revision: number;
  learningPathId: string | null;
  collectedData: string;
  [key: string]: unknown;
}

let conversationRecord: ConversationRecord;

const mockGoalFindFirst = jest.fn(async () => conversationRecord);
const mockGoalFindUnique = jest.fn(async () => conversationRecord);
const mockGoalUpdateMany = jest.fn(async ({ data }: { data?: { collectedData?: string } }) => {
  if (data?.collectedData) conversationRecord.collectedData = data.collectedData;
  return { count: 1 };
});
const mockGoalUpdate = jest.fn(async ({ data }: { data?: { collectedData?: string } }) => {
  if (data?.collectedData) conversationRecord.collectedData = data.collectedData;
  return conversationRecord;
});

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    $transaction: async (cb: (tx: unknown) => unknown) => cb({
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
    },
    learning_paths: {
      findFirst: jest.fn(async () => null),
      findUnique: jest.fn(async () => null),
      create: (...args: unknown[]) => mockLearningPathCreate(...(args as [{ data: { id: string } }])),
      updateMany: jest.fn(async () => ({ count: 1 })),
      delete: jest.fn(async () => ({ id: 'deleted' })),
    },
  },
}));
jest.mock('../../../config/system-database', () => ({
  __esModule: true,
  default: { platform_settings: { findUnique: (...args: unknown[]) => mockPlatformSettingFindUnique(...args) } },
}));
jest.mock('../../../skills', () => ({
  __esModule: true,
  executeSkill: (...args: unknown[]) => mockExecuteSkill(...args),
}));
jest.mock('../../../composers/prompt-composer', () => ({
  ...jest.requireActual('../../../composers/prompt-composer'),
  callPrompt: (...args: unknown[]) => mockCallPrompt(...args),
}));
jest.mock('../../../skills/degradation-telemetry', () => ({
  __esModule: true,
  recordDegradation: (...args: unknown[]) => mockRecordDegradation(...args),
  degradationCause: (e: unknown) => (e instanceof Error ? e.message : String(e)),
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
  assembleGoalHandoff: jest.fn(async () => null),
}));
jest.mock('../../learning/goal-path-visible-summary', () => ({
  __esModule: true,
  buildGoalPathVisibleSummary: jest.fn(() => ({ rawGoal: '月度复盘写不好' })),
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

function seedProposingConversation() {
  conversationRecord = {
    id: 'conv-1',
    userId: 'user-1',
    description: '月度复盘写不好',
    stage: 'proposing',
    status: 'active',
    revision: 1,
    learningPathId: null,
    collectedData: JSON.stringify({
      messages: [{ role: 'ai', content: '这版方向先聚焦复盘结论提炼，你看哪块要调？' }],
      understanding: { real_problem: '不知道复盘要回答哪几个问题' },
      stage: 'proposing',
      confirmedProposal: {
        learning_direction: '复盘写作',
        first_deliverable: '一份能直接用的月度复盘提纲',
        key_stages: ['S1 复盘框架', 'S2 结论提炼'],
      },
      collected: {},
    }),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  seedProposingConversation();
  mockPlatformSettingFindUnique.mockResolvedValue(null);
  mockClaimPathCoreGeneration.mockResolvedValue('run-1');
  mockMarkActiveGenerationFailed.mockResolvedValue(undefined);
  mockRunGoalAsync.mockResolvedValue(undefined);
  mockLearningPathCreate.mockImplementation(async ({ data }: { data: { id: string } }) => ({ id: data.id, status: 'generating' }));
});

describe('P0-1：确认后占位路径的 aiPromptTemplate 必须落库完整的 goalFinalPayload', () => {
  it('confirmProposal flag 新建占位路径：aiPromptTemplate 非 {}，含 goalFinalPayload.sourceConversationId', async () => {
    const result = await goalConversationService.continueConversation('conv-1', '确认并生成路径', 'user-1', { confirmProposal: true });
    expect(result.internal.core.stage).toBe('completed');
    expect(mockLearningPathCreate).toHaveBeenCalledTimes(1);

    const created = mockLearningPathCreate.mock.calls[0][0] as { data: { id: string; aiPromptTemplate: string; status: string } };
    expect(created.data.status).toBe('generating');
    expect(typeof created.data.aiPromptTemplate).toBe('string');
    const template = JSON.parse(created.data.aiPromptTemplate) as Record<string, unknown>;
    // 漏 await 时这里是 JSON.stringify(Promise) === '{}'。
    expect(template).not.toEqual({});
    expect(Object.keys(template).length).toBeGreaterThan(0);
    expect(template.source).toBe('goal');
    expect(template.mode).toBe('generate');

    // 之前整包丢失的 goalFinalPayload 必须落库，且带上来源会话与原始目标。
    const goalFinalPayload = template.goalFinalPayload as Record<string, unknown> | undefined;
    expect(goalFinalPayload).toBeDefined();
    expect(goalFinalPayload).not.toBeInstanceOf(Promise);
    expect(goalFinalPayload?.sourceConversationId).toBe('conv-1');
    expect(goalFinalPayload?.rawGoal).toBe('月度复盘写不好');
    expect(goalFinalPayload?.existingPathId).toBe(created.data.id);
    // 生成状态里的来源会话也来自 goalFinalPayload（不是 null）
    expect(template.generationStatus).toEqual(expect.objectContaining({ sourceConversationId: 'conv-1' }));
  });
});
