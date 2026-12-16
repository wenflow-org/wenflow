/**
 * 纯档案卡启动会话时补建 owner（2026-12-04 座舱盲盒修复的连带缺陷）。
 *
 * 2026-10-29 拍板「卡库不是账号，只是档案」：卡导入只建 `virtual_learner_profiles`（userId=null）。
 * 但 `virtual_sessions.userId` 是必填外键，从卡墙直接发起实验会 prisma 校验失败 500
 * （`Argument 'users' is missing`），前端只显示「启动失败」，运营看不出是数据形态问题。
 *
 * 这里钉住两条：①无 owner 时补一个虚拟账号并写回档案；②已有 owner 时不重复建账号。
 */

const mockProfileFindUnique = jest.fn();
const mockProfileUpdate = jest.fn(async (_args?: unknown) => ({}));
const mockUserCreate = jest.fn(async (_args?: unknown) => ({ id: 'u-new' }));
const mockSessionCreate = jest.fn(async (args: { data: Record<string, unknown> }) => ({
  id: args.data.id,
  ...args.data
}));

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    virtual_learner_profiles: {
      findUnique: (args: unknown) => mockProfileFindUnique(args),
      update: (args: unknown) => mockProfileUpdate(args),
    },
    users: { create: (args: unknown) => mockUserCreate(args) },
    virtual_sessions: { create: (args: { data: Record<string, unknown> }) => mockSessionCreate(args) }
  }
}));
jest.mock('../blackbox-runner', () => ({
  __esModule: true,
  default: { createExperimentState: jest.fn(async () => ({})) }
}));
jest.mock('../../../services/platform/virtual-session-log-store', () => ({
  appendSessionLogs: jest.fn(async () => undefined)
}));

import { createSessionForProfile } from '../session-factory';

/** 单故事档案：storyPool 只有一条，createSessionForProfile 可自动选中 */
function profileRow(over: Record<string, unknown> = {}) {
  return {
    id: 'p-1',
    userId: null,
    profile: JSON.stringify({
      personaSeed: { nickname: 'carol（28岁连锁药店店长）' },
      storyPool: [{ id: 'story-1', title: '门店库存周转', visibleOpening: '盘完账还是不知道压了多少钱' }]
    }),
    learningGoal: '搞懂库存周转',
    knowledgeLevel: 'beginner',
    knownConcepts: null,
    struggleConcepts: null,
    personalityTraits: null,
    tags: null,
    notes: null,
    simulationPrompt: null,
    simulationModel: null,
    simulationTemperature: 0.8,
    source: 'custom',
    presetKey: null,
    presetVersion: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over
  };
}

describe('createSessionForProfile：纯档案卡补建 owner 账号', () => {
  beforeEach(() => {
    mockProfileFindUnique.mockReset();
    mockProfileUpdate.mockReset().mockResolvedValue({});
    mockUserCreate.mockReset().mockResolvedValue({ id: 'u-new' });
    mockSessionCreate.mockReset().mockImplementation(async (args: { data: Record<string, unknown> }) => ({
      id: args.data.id,
      ...args.data
    }));
  });

  it('userId 为 null 时补建虚拟账号、写回档案，并用它建会话', async () => {
    mockProfileFindUnique.mockResolvedValue(profileRow());

    const session = await createSessionForProfile('p-1', { storyId: 'story-1' });
    if (!session) throw new Error('createSessionForProfile 应返回会话');

    expect(mockUserCreate).toHaveBeenCalledTimes(1);
    const created = mockUserCreate.mock.calls[0][0] as unknown as {
      data: { isVirtualLearner: boolean; email: string; name: string; isAdmin: boolean };
    };
    expect(created.data.isVirtualLearner).toBe(true);
    expect(created.data.isAdmin).toBe(false);
    expect(created.data.email).toMatch(/^virtual_[0-9a-f]{8}@test\.local$/);
    // 卡面名带批次括号时取括号内的人设短语，不把 ID 写进 users.name
    expect(created.data.name).toBe('28岁连锁药店店长');

    // 写回档案，后续启动复用同一账号
    expect(mockProfileUpdate).toHaveBeenCalledWith({
      where: { id: 'p-1' },
      data: { userId: 'u-new' }
    });

    const sessionData = (mockSessionCreate.mock.calls[0][0] as unknown as { data: Record<string, unknown> }).data;
    expect(sessionData.userId).toBe('u-new');
    expect(session.id).toBe(sessionData.id);
  });

  it('已有 userId 时不建账号、不改档案', async () => {
    mockProfileFindUnique.mockResolvedValue(profileRow({ userId: 'u-existing' }));

    await createSessionForProfile('p-1', { storyId: 'story-1' });

    expect(mockUserCreate).not.toHaveBeenCalled();
    expect(mockProfileUpdate).not.toHaveBeenCalled();
    const sessionData = (mockSessionCreate.mock.calls[0][0] as unknown as { data: Record<string, unknown> }).data;
    expect(sessionData.userId).toBe('u-existing');
  });
});
