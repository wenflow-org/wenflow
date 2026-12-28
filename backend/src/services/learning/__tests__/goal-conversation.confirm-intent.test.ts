/**
 * goal 确认单通道（2026-11-08 确认动作减重，2026-12-07 收口）：
 *  - UI 按钮 flag（confirmProposal:true）= 唯一推进通道，直接推进，不做文本否决；
 *  - 打字一律落库走正常 goal 回合，由模型接住（调整/拒绝/提问），不触发路径生成；
 *  - 旧的文本白名单、confirmIntent hidden 布尔、拒绝否决正则、goal-confirm-adjudicator
 *    语义裁决全部退役。
 */
const mockExecuteSkill = jest.fn();
const mockRunGoalAsync = jest.fn();
const mockGenerateFromGoal = jest.fn();
const mockClaimPathCoreGeneration = jest.fn();
const mockMarkActiveGenerationFailed = jest.fn();
const mockAssembleGoalHandoff = jest.fn();
const mockPlatformSettingFindUnique = jest.fn();
const mockCallPrompt = jest.fn();
const mockRecordDegradation = jest.fn();

// 会话状态（整包读改写模拟）
interface ConversationRecord {
  id: string;
  userId: string;
  description: string;
  stage: string;
  status: string;
  revision: number;
  learningPathId: string | null;
  collectedData: string;
  messages?: string;
  [key: string]: unknown;
}

let conversationRecord: ConversationRecord;

const mockGoalFindFirst = jest.fn(async () => conversationRecord);
const mockGoalFindUnique = jest.fn(async () => conversationRecord);
const mockGoalUpdateMany = jest.fn(async ({ data }: { data?: { collectedData?: string; messages?: string; stage?: string } }) => {
  if (data?.collectedData) conversationRecord.collectedData = data.collectedData;
  if (data?.messages) conversationRecord.messages = data.messages;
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
      create: jest.fn(async ({ data }: { data: { id: string } }) => ({ id: data.id, status: 'generating' })),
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
// 确认单通道不再调用任何语义裁决；保留 callPrompt/recordDegradation mock，
// 防止任何旁路 LLM 调用打真网关（历史 fail-open 链用例已随裁决退役）。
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
  assembleGoalHandoff: (...args: unknown[]) => mockAssembleGoalHandoff(...args),
}));
// 捕获交接源：确认轮之后 path 请求里的 visibleSummary 必须带上累计 needsMaterial
type VisibleSummaryInput = { understanding?: { needsMaterial?: unknown } } | undefined;
const mockVisibleSummary = jest.fn((input?: VisibleSummaryInput) => ({
  needsMaterial: input?.understanding?.needsMaterial ?? null,
}));
jest.mock('../../learning/goal-path-visible-summary', () => ({
  __esModule: true,
  buildGoalPathVisibleSummary: (...args: [input?: VisibleSummaryInput]) => mockVisibleSummary(...args),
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

function buildAiResponse(overrides: {
  userVisible?: string;
  understanding?: Record<string, unknown>;
  confirmedProposal?: unknown;
  stage?: string;
}) {
  return {
    userVisible: overrides.userVisible ?? '这一版方向先聚焦复盘结论提炼。',
    debug: { structuredOutputValid: true },
    internal: {
      core: {
        stage: overrides.stage ?? 'proposing',
        confidence: 0.8,
        isCompleted: false,
      },
      ext: {
        goalConversation: {
          understanding: overrides.understanding ?? {},
          nextQuestions: [],
          quickReplies: [],
          collected: {},
          confirmedProposal: overrides.confirmedProposal ?? null,
        },
      },
    },
    runtimeEnvelope: null,
  };
}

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
      confirmedProposal: { learning_direction: '复盘写作', first_deliverable: '一份能直接用的月度复盘提纲', key_stages: ['S1 复盘框架', 'S2 结论提炼'] },
    }),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  seedProposingConversation();
  mockAssembleGoalHandoff.mockResolvedValue(null);
  mockPlatformSettingFindUnique.mockResolvedValue(null); // 无记录 → 默认 advisory
  mockClaimPathCoreGeneration.mockResolvedValue('run-1');
  mockMarkActiveGenerationFailed.mockResolvedValue(undefined);
});

describe('Goal 确认单通道（仅 UI 按钮 confirmProposal flag，不走打字确认）', () => {
  it('a) 无 confirmProposal flag 时，即使用户打字说「行，就照你说的办」也不建路，走正常模型回合', async () => {
    mockExecuteSkill.mockResolvedValue(buildAiResponse({
      userVisible: '好，那咱就按这个路子走；你点一下「查看并确认」把方案定下来，我就开始排路径。',
      stage: 'proposing',
      confirmedProposal: {
        learning_direction: '复盘写作',
        first_deliverable: '一份能直接用的月度复盘提纲',
        key_stages: ['S1 复盘框架', 'S2 结论提炼'],
      },
    }));

    const result = await goalConversationService.continueConversation('conv-1', '行，就照你说的办', 'user-1');

    expect(mockCallPrompt).not.toHaveBeenCalled();
    expect(mockExecuteSkill).toHaveBeenCalledTimes(1);
    expect(mockRunGoalAsync).not.toHaveBeenCalled();
    expect(result.internal.core.stage).toBe('proposing');
  });

  it('b) 调整/拒绝/提问类输入 → 落库走正常回合，由模型接住', async () => {
    mockExecuteSkill.mockResolvedValue(buildAiResponse({
      userVisible: '好，我们不着急，你想先调整哪部分？',
      stage: 'proposing',
    }));

    const result = await goalConversationService.continueConversation('conv-1', '先别，我再想想', 'user-1');

    expect(mockCallPrompt).not.toHaveBeenCalled();
    expect(mockExecuteSkill).toHaveBeenCalledTimes(1);
    expect(mockRunGoalAsync).not.toHaveBeenCalled();
    expect(result.internal.core.stage).toBe('proposing');
    // 用户与 AI 消息都落库（普通回合链路）
    const persisted = JSON.parse(conversationRecord.collectedData);
    const roles = persisted.messages.map((m: { role: string }) => m.role);
    expect(roles).toEqual(expect.arrayContaining(['user', 'ai']));
  });

  it('c) 已确认方案前再次补充/随便说点什么 → 正常走主对话回合，不触发路径生成', async () => {
    mockExecuteSkill.mockResolvedValue(buildAiResponse({
      userVisible: '收到，这版方向你可以先看看，想调随时说。',
      stage: 'proposing',
    }));

    const result = await goalConversationService.continueConversation('conv-1', '随便说点什么', 'user-1');

    expect(mockCallPrompt).not.toHaveBeenCalled();
    expect(mockExecuteSkill).toHaveBeenCalledTimes(1);
    expect(mockRunGoalAsync).not.toHaveBeenCalled();
    expect(result.internal.core.stage).toBe('proposing');
  });

  it('d-2) #162 提案内容门禁：提案不完整（缺 first_deliverable/stages<2）→ flag 也不代签，走正常回合补提案', async () => {
    seedProposingConversation();
    conversationRecord.collectedData = JSON.stringify({
      messages: [{ role: 'ai', content: '这版方向先聚焦复盘结论提炼，你看哪块要调？' }],
      understanding: { real_problem: '不知道复盘要回答哪几个问题' },
      stage: 'proposing',
      confirmedProposal: { learning_direction: '复盘写作', key_stages: ['S1'] },
    });
    mockExecuteSkill.mockResolvedValue(buildAiResponse({
      userVisible: '先把提案补完整：每次复盘先回答哪三个问题？',
      stage: 'proposing',
    }));

    const result = await goalConversationService.continueConversation('conv-1', '确认并生成路径', 'user-1', { confirmProposal: true });

    expect(mockRunGoalAsync).not.toHaveBeenCalled();
    expect(mockExecuteSkill).toHaveBeenCalledTimes(1);
    expect(result.internal.core.stage).toBe('proposing');
  });

  it('d) UI 按钮 flag → 直接推进，计量 channel=flag', async () => {
    const result = await goalConversationService.continueConversation('conv-1', '确认并生成路径', 'user-1', { confirmProposal: true });

    expect(mockCallPrompt).not.toHaveBeenCalled();
    expect(mockExecuteSkill).not.toHaveBeenCalled();
    expect(mockRunGoalAsync).toHaveBeenCalledTimes(1);
    expect(result.internal.core.stage).toBe('completed');
    const persisted = JSON.parse(conversationRecord.collectedData);
    expect(persisted.lastConfirmation).toEqual(expect.objectContaining({
      channel: 'flag',
      refusalVetoed: false,
    }));
  });

  it('d-3) stage 仍停在 understanding 但方案已完整：按钮 flag 同样推进（2026-11-17 真机 gc_1794910169154_01o30g0）', async () => {
    seedProposingConversation();
    const seeded = JSON.parse(conversationRecord.collectedData);
    seeded.stage = 'understanding';
    conversationRecord.stage = 'understanding';
    conversationRecord.collectedData = JSON.stringify(seeded);

    const result = await goalConversationService.continueConversation('conv-1', '确认并生成路径', 'user-1', { confirmProposal: true });

    expect(mockCallPrompt).not.toHaveBeenCalled();
    expect(mockExecuteSkill).not.toHaveBeenCalled();
    expect(mockRunGoalAsync).toHaveBeenCalledTimes(1);
    expect(result.internal.core.stage).toBe('completed');
    const persisted = JSON.parse(conversationRecord.collectedData);
    expect(persisted.lastConfirmation).toEqual(expect.objectContaining({ channel: 'flag' }));
  });

  it('e) answer_then_hook：UI 按钮第一次拦截计数、第二次放行', async () => {
    seedProposingConversation();
    const seeded = JSON.parse(conversationRecord.collectedData);
    seeded.responseTriage = { mode: 'answer_then_hook', confidence: 'medium', reasons: ['一次性操作'] };
    conversationRecord.collectedData = JSON.stringify(seeded);
    mockExecuteSkill.mockResolvedValue(buildAiResponse({
      userVisible: '先直接给你这一处的解法，想系统练再生成课。',
      stage: 'proposing',
      confirmedProposal: {
        learning_direction: '复盘写作',
        first_deliverable: '一份能直接用的月度复盘提纲',
        key_stages: ['S1 复盘框架', 'S2 结论提炼'],
      },
    }));

    const first = await goalConversationService.continueConversation('conv-1', '确认并生成路径', 'user-1', { confirmProposal: true });
    expect(mockRunGoalAsync).not.toHaveBeenCalled();
    expect(mockExecuteSkill).toHaveBeenCalledTimes(1);
    expect(first.internal.core.stage).toBe('proposing');
    expect(JSON.parse(conversationRecord.collectedData).answerOnlyNudges).toBe(1);
    // 首次拦截时不得把 confirmProposal=true 传给模型（否则 parser 强制 ready 再被回落）
    expect((mockExecuteSkill.mock.calls[0][1] as { confirmProposal?: boolean }).confirmProposal).toBe(false);

    const second = await goalConversationService.continueConversation('conv-1', '确认并生成路径', 'user-1', { confirmProposal: true });
    expect(mockRunGoalAsync).toHaveBeenCalledTimes(1);
    // 第二次确认直接推进，不再跑主对话回合（executeSkill 仍只有第一次那一次）
    expect(mockExecuteSkill).toHaveBeenCalledTimes(1);
    expect(second.internal.core.stage).toBe('completed');
  });

  it('f) goal→path 交接源合并累计 understanding：最后一轮未复述 needsMaterial 也不丢', async () => {
    /* 2026-12-06：配置式 assembleGoalHandoff 调用退场，path 请求改为经 visibleSummary 透传
       understanding（含 needsMaterial）。本用例钉住「累计 understanding 而不是最后一轮输出」。 */
    seedProposingConversation();
    const seeded = JSON.parse(conversationRecord.collectedData);
    seeded.understanding = {
      ...(seeded.understanding || {}),
      needsMaterial: { kind: '年报', title: '公开年报候选', origin: 'public', queries: ['巨潮资讯 年度报告'] },
    };
    conversationRecord.collectedData = JSON.stringify(seeded);
    mockVisibleSummary.mockClear();

    await goalConversationService.continueConversation('conv-1', '确认并生成路径', 'user-1', { confirmProposal: true });

    expect(mockVisibleSummary).toHaveBeenCalled();
    const summaryInput = mockVisibleSummary.mock.calls.at(-1)?.[0];
    expect(summaryInput?.understanding?.needsMaterial).toEqual(expect.objectContaining({
      title: '公开年报候选',
      origin: 'public',
    }));
  });
});
