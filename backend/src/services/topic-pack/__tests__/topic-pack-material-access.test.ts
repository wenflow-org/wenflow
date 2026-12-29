/**
 * 口令包资料读取回退授权（D6-03 / D5-13）。
 * 回归点：知道 materialId 不能绕过专题包入口口令；口令包仅放行「已实际进入过」的学习者。
 */
const mockPrisma = {
  topic_packs: { findUnique: jest.fn(), count: jest.fn() },
  topic_pack_materials: { findMany: jest.fn(), count: jest.fn(), findUnique: jest.fn() },
  goal_conversations: { findFirst: jest.fn() },
};

jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }));

import { topicOwnerKey } from '../topic-pack.contract';
import { resolveTopicPackMaterialForLearner } from '../topic-pack.service';

function packRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pack-1',
    slug: 'quadratic',
    title: '专题',
    summary: null,
    audience: null,
    scopeInclude: '[]',
    scopeExclude: '[]',
    status: 'active',
    entryEnabled: true,
    accessCodeHash: null,
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSyncedAt: null,
    _count: { materials: 1 },
    ...overrides,
  };
}

describe('resolveTopicPackMaterialForLearner（专题资料跨目录授权，D6-03）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.topic_pack_materials.findMany.mockResolvedValue([{ packId: 'pack-1' }]);
    mockPrisma.goal_conversations.findFirst.mockResolvedValue(null);
  });

  it('无口令的开放包：学习者可直接读取专题资料', async () => {
    mockPrisma.topic_packs.findUnique.mockResolvedValue(packRow());
    await expect(resolveTopicPackMaterialForLearner('user-1', 'mat-1')).resolves.toEqual({
      packId: 'pack-1',
      ownerKey: topicOwnerKey('pack-1'),
    });
    expect(mockPrisma.goal_conversations.findFirst).not.toHaveBeenCalled();
  });

  it('口令包即使入口开放：未进入过的学习者不能仅凭 materialId 读取', async () => {
    mockPrisma.topic_packs.findUnique.mockResolvedValue(packRow({ accessCodeHash: 'bcrypt-hash' }));
    await expect(resolveTopicPackMaterialForLearner('user-1', 'mat-1')).resolves.toBeNull();
    expect(mockPrisma.goal_conversations.findFirst).toHaveBeenCalledWith({
      where: { userId: 'user-1', topicPackId: 'pack-1' },
      select: { id: true },
    });
  });

  it('口令包：已实际进入过（有绑定该包的目标对话）的学习者仍可读取', async () => {
    mockPrisma.topic_packs.findUnique.mockResolvedValue(packRow({ accessCodeHash: 'bcrypt-hash' }));
    mockPrisma.goal_conversations.findFirst.mockResolvedValue({ id: 'conv-1' });
    await expect(resolveTopicPackMaterialForLearner('user-1', 'mat-1')).resolves.toEqual({
      packId: 'pack-1',
      ownerKey: topicOwnerKey('pack-1'),
    });
  });

  it('口令包未开入口：有绑定对话可读，无绑定对话拒绝', async () => {
    mockPrisma.topic_packs.findUnique.mockResolvedValue(packRow({ accessCodeHash: 'bcrypt-hash', entryEnabled: false }));
    await expect(resolveTopicPackMaterialForLearner('user-1', 'mat-1')).resolves.toBeNull();

    mockPrisma.goal_conversations.findFirst.mockResolvedValue({ id: 'conv-1' });
    await expect(resolveTopicPackMaterialForLearner('user-1', 'mat-1')).resolves.toEqual({
      packId: 'pack-1',
      ownerKey: topicOwnerKey('pack-1'),
    });
  });

  it('无口令但未开放的包：无绑定对话拒绝，有绑定对话可读（保留既有回退）', async () => {
    mockPrisma.topic_packs.findUnique.mockResolvedValue(packRow({ entryEnabled: false }));
    await expect(resolveTopicPackMaterialForLearner('user-1', 'mat-1')).resolves.toBeNull();

    mockPrisma.goal_conversations.findFirst.mockResolvedValue({ id: 'conv-1' });
    await expect(resolveTopicPackMaterialForLearner('user-1', 'mat-1')).resolves.toEqual({
      packId: 'pack-1',
      ownerKey: topicOwnerKey('pack-1'),
    });
  });

  it('资料不属于任何专题包或包不存在：返回 null', async () => {
    mockPrisma.topic_pack_materials.findMany.mockResolvedValue([]);
    await expect(resolveTopicPackMaterialForLearner('user-1', 'mat-x')).resolves.toBeNull();

    mockPrisma.topic_pack_materials.findMany.mockResolvedValue([{ packId: 'pack-missing' }]);
    mockPrisma.topic_packs.findUnique.mockResolvedValue(null);
    await expect(resolveTopicPackMaterialForLearner('user-1', 'mat-x')).resolves.toBeNull();
  });
});
