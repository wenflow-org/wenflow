/**
 * 启动兜底：分诊守门哨兵故事（story.goalSeed.expectPlan=false，2026-12-17）。
 *
 * 卡墙/内置卡库已排除 4 张 triage 哨兵，但历史派生实例或直接 API 调用仍可能指定哨兵故事。
 * 这里钉住 createSessionForProfile：默认 400 TRIAGE_STORY_NOT_RUNNABLE；显式 allowTriageStory=true 才放行；
 * 普通故事（expectPlan=true / 未声明）不受影响。
 */

const mockProfileFindUnique = jest.fn();
const mockProfileUpdate = jest.fn(async (_args?: unknown) => ({}));
const mockUserCreate = jest.fn(async (_args?: unknown) => ({ id: 'u-new' }));
const mockSessionCreate = jest.fn(async (args: { data: Record<string, unknown> }) => ({
  id: args.data.id,
  ...args.data,
}));

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    virtual_learner_profiles: {
      findUnique: (args: unknown) => mockProfileFindUnique(args),
      update: (args: unknown) => mockProfileUpdate(args),
    },
    users: { create: (args: unknown) => mockUserCreate(args) },
    virtual_sessions: { create: (args: { data: Record<string, unknown> }) => mockSessionCreate(args) },
  },
}));
jest.mock('../blackbox-runner', () => ({
  __esModule: true,
  default: { createExperimentState: jest.fn(async () => ({})) },
}));
jest.mock('../../../services/platform/virtual-session-log-store', () => ({
  appendSessionLogs: jest.fn(async () => undefined),
}));

import { createSessionForProfile, isTriageStory } from '../session-factory';

function profileRow(goalSeed: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
  return {
    id: 'p-1',
    userId: 'u-1',
    profile: JSON.stringify({
      personaSeed: { nickname: '分诊样例' },
      storyPool: [{ id: 'story-1', title: '分诊故事', visibleOpening: '开场', goalSeed }],
    }),
    learningGoal: '分诊样例',
    knowledgeLevel: 'beginner',
    knownConcepts: null,
    struggleConcepts: null,
    personalityTraits: null,
    ...over,
  };
}

beforeEach(() => {
  mockProfileFindUnique.mockReset();
  mockProfileUpdate.mockReset().mockResolvedValue({});
  mockUserCreate.mockReset().mockResolvedValue({ id: 'u-new' });
  mockSessionCreate.mockReset().mockImplementation(async (args: { data: Record<string, unknown> }) => ({
    id: args.data.id,
    ...args.data,
  }));
});

describe('isTriageStory 判据', () => {
  it('goalSeed.expectPlan === false 才是哨兵；true / 缺省 / 非对象都安全', () => {
    expect(isTriageStory({ goalSeed: { expectPlan: false } })).toBe(true);
    expect(isTriageStory({ goalSeed: { expectPlan: true } })).toBe(false);
    expect(isTriageStory({ goalSeed: {} })).toBe(false);
    expect(isTriageStory({})).toBe(false);
    expect(isTriageStory(null)).toBe(false);
    expect(isTriageStory(undefined)).toBe(false);
  });
});

describe('createSessionForProfile：分诊哨兵故事默认拒绝启动', () => {
  it('默认抛 400 TRIAGE_STORY_NOT_RUNNABLE，且不建会话', async () => {
    mockProfileFindUnique.mockResolvedValue(profileRow({ expectPlan: false }));

    await expect(createSessionForProfile('p-1', { storyId: 'story-1' })).rejects.toMatchObject({
      status: 400,
      code: 'TRIAGE_STORY_NOT_RUNNABLE',
      message: '这个故事是分诊守门样例，不会生成学习路径，不能作为普通实验运行',
    });
    expect(mockSessionCreate).not.toHaveBeenCalled();
  });

  it('单故事自动选中（不传 storyId）也拒绝', async () => {
    mockProfileFindUnique.mockResolvedValue(profileRow({ expectPlan: false }));

    await expect(createSessionForProfile('p-1', {})).rejects.toMatchObject({
      status: 400,
      code: 'TRIAGE_STORY_NOT_RUNNABLE',
    });
    expect(mockSessionCreate).not.toHaveBeenCalled();
  });

  it('显式 allowTriageStory: true 才放行（golden-eval / 手工评测）', async () => {
    mockProfileFindUnique.mockResolvedValue(profileRow({ expectPlan: false }));

    const session = await createSessionForProfile('p-1', { storyId: 'story-1', allowTriageStory: true });
    if (!session) throw new Error('allowTriageStory 放行后应返回会话');
    expect(mockSessionCreate).toHaveBeenCalledTimes(1);
    expect(session.storyContext?.goalSeed).toMatchObject({ expectPlan: false });
  });

  it('普通故事（expectPlan=true / 未声明）照常启动，不受影响', async () => {
    mockProfileFindUnique.mockResolvedValue(profileRow({ expectPlan: true }));
    const withTrue = await createSessionForProfile('p-1', { storyId: 'story-1' });
    expect(withTrue).toBeTruthy();

    mockProfileFindUnique.mockResolvedValue(profileRow({}));
    const noFlag = await createSessionForProfile('p-1', { storyId: 'story-1' });
    expect(noFlag).toBeTruthy();
    expect(mockSessionCreate).toHaveBeenCalledTimes(2);
  });

  it('allowTriageStory=false 等同默认拒绝', async () => {
    mockProfileFindUnique.mockResolvedValue(profileRow({ expectPlan: false }));
    await expect(createSessionForProfile('p-1', { storyId: 'story-1', allowTriageStory: false })).rejects.toMatchObject({
      code: 'TRIAGE_STORY_NOT_RUNNABLE',
    });
    expect(mockSessionCreate).not.toHaveBeenCalled();
  });
});
