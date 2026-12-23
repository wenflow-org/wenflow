/* eslint-disable @typescript-eslint/no-explicit-any -- mock Prisma 返回行 / 宽泛断言需要松散类型 */
/**
 * R15 中优：生成中列表卡标题不再是空洞「个性化学习路径」。
 * 根因之一是 GET /learning/paths 未投影目标主题：占位路径的 title/name 固定占位名，
 * 目标原文只在绑定的 goal_conversations.collectedData（understanding.surface_goal）；
 * core 完成后 description 又被 AI 摘要覆盖。这里锁定列表的 goalTitle 投影口径。
 */
const mockPrisma: Record<string, any> = {
  learning_paths: { findMany: jest.fn() },
  goal_conversations: { findMany: jest.fn() },
};

jest.mock('../../../../config/database', () => ({ __esModule: true, default: mockPrisma }));
jest.mock('../../../../config/telemetry-database', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import {
  extractGoalTitleFromConversation,
  getUserLearningPaths,
} from '../path-views.queries';

const GOAL = '我想系统学习一些教学方法，pbl或者苏格拉底啊等等等';

function placeholderRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    userId: 'u1',
    title: '个性化学习路径',
    name: '个性化学习路径',
    description: GOAL,
    subject: '综合',
    status: 'generating',
    difficulty: 'beginner',
    estimatedHours: 0,
    totalMilestones: 0,
    completedMilestones: 0,
    aiGenerated: true,
    aiPromptTemplate: null,
    createdAt: new Date('2026-12-21T00:00:00Z'),
    updatedAt: new Date('2026-12-21T00:00:00Z'),
    deadline: null,
    deadlineText: null,
    replanMode: null,
    replanReason: null,
    replanTriggerSource: null,
    sourcePathId: null,
    activeGenerationRunId: null,
    activeGenerationRun: null,
    milestones: [],
    pinnedAt: null,
    ...extra,
  };
}

function conversationRow(pathId: string, collectedData: string | null, description: string | null = GOAL) {
  return { learningPathId: pathId, description, collectedData, updatedAt: new Date('2026-12-21T00:00:00Z') };
}

describe('extractGoalTitleFromConversation', () => {
  it('优先 understanding.surface_goal，其次 collected.surface_goal / understanding.goal / description', () => {
    expect(extractGoalTitleFromConversation({
      description: '会话描述',
      collectedData: JSON.stringify({ understanding: { surface_goal: GOAL, goal: '内部目标' }, collected: { surface_goal: '槽位目标' } }),
    })).toBe(GOAL);
    expect(extractGoalTitleFromConversation({
      description: '会话描述',
      collectedData: JSON.stringify({ understanding: {}, collected: { surface_goal: '槽位目标' } }),
    })).toBe('槽位目标');
    expect(extractGoalTitleFromConversation({
      description: '会话描述',
      collectedData: JSON.stringify({ understanding: { goal: '内部目标' } }),
    })).toBe('内部目标');
  });

  it('collectedData 为空/坏 JSON/无可用字段时回退会话 description；都空返回空串', () => {
    expect(extractGoalTitleFromConversation({ description: '会话描述', collectedData: null })).toBe('会话描述');
    expect(extractGoalTitleFromConversation({ description: '会话描述', collectedData: '{bad json' })).toBe('会话描述');
    expect(extractGoalTitleFromConversation({ description: '   ', collectedData: '{}' })).toBe('');
    expect(extractGoalTitleFromConversation({ description: null, collectedData: '[]' })).toBe('');
  });
});

describe('getUserLearningPaths：goalTitle 目标主题投影', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('占位路径从绑定目标会话的 understanding.surface_goal 投影 goalTitle（不依赖会被摘要覆盖的 description）', async () => {
    mockPrisma.learning_paths.findMany.mockResolvedValue([
      placeholderRow('lp_placeholder', { description: '适合已知道 PBL 的学习者，按平台默认节奏推进。' }),
    ]);
    mockPrisma.goal_conversations.findMany.mockResolvedValue([
      conversationRow('lp_placeholder', JSON.stringify({ understanding: { surface_goal: GOAL } })),
    ]);
    const list: any[] = await getUserLearningPaths('u1');
    expect(list[0].goalTitle).toBe(GOAL);
    // 正式标题字段不被投影覆盖（完成态/正式标题口径不变）
    expect(list[0].title).toBe('个性化学习路径');
    const where = mockPrisma.goal_conversations.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ learningPathId: { in: ['lp_placeholder'] } });
  });

  it('无 collectedData 时回退会话 description；无绑定会话的路径 goalTitle=null（前端回退 description）', async () => {
    mockPrisma.learning_paths.findMany.mockResolvedValue([
      placeholderRow('lp_a'),
      placeholderRow('lp_b'),
    ]);
    mockPrisma.goal_conversations.findMany.mockResolvedValue([
      conversationRow('lp_a', null, GOAL),
    ]);
    const list: any[] = await getUserLearningPaths('u1');
    const byId = new Map(list.map((p) => [p.id, p]));
    expect(byId.get('lp_a').goalTitle).toBe(GOAL);
    expect(byId.get('lp_b').goalTitle).toBeNull();
  });

  it('目标会话读取失败只降级：列表照常返回，goalTitle=null，不阻塞', async () => {
    mockPrisma.learning_paths.findMany.mockResolvedValue([placeholderRow('lp_a')]);
    mockPrisma.goal_conversations.findMany.mockRejectedValue(new Error('db down'));
    const list: any[] = await getUserLearningPaths('u1');
    expect(list).toHaveLength(1);
    expect(list[0].goalTitle).toBeNull();
  });

  it('空列表不查 goal_conversations', async () => {
    mockPrisma.learning_paths.findMany.mockResolvedValue([]);
    const list: any[] = await getUserLearningPaths('u1');
    expect(list).toEqual([]);
    expect(mockPrisma.goal_conversations.findMany).not.toHaveBeenCalled();
  });
});