/**
 * 专题验课通道的包解析（2026-12-07 实测回归）。
 *
 * 背景：验课必须在**开放之前**跑。若复用入口解析（active + entryEnabled）的硬门槛，
 * 草稿包的验课会静默退化成「普通会话」却仍显示「已完成」——最坏的假阳性。
 * 这里锁死两条：入口通道保持严格，验课通道只排除归档。
 */
const mockPrisma = {
  topic_packs: { findUnique: jest.fn() },
  topic_pack_materials: { findMany: jest.fn(), count: jest.fn(), findUnique: jest.fn() },
};

jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }));

import {
  resolveEntryTopicPack,
  resolveTopicPackForValidation,
} from '../topic-pack.service';

function packRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pack-1',
    slug: 'quadratic',
    title: '二次函数专题',
    summary: null,
    audience: '初三学生',
    scopeInclude: JSON.stringify(['二次函数图像']),
    scopeExclude: JSON.stringify(['竞赛题']),
    status: 'draft',
    entryEnabled: false,
    accessCodeHash: null,
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSyncedAt: null,
    _count: { materials: 1 },
    ...overrides,
  };
}

describe('专题包解析：入口通道 vs 验课通道', () => {
  beforeEach(() => jest.clearAllMocks());

  it('入口通道（C 端）：草稿包一律不注入', async () => {
    mockPrisma.topic_packs.findUnique.mockResolvedValue(packRow());
    expect(await resolveEntryTopicPack('pack-1')).toBeNull();
  });

  it('入口通道：active 但入口未开仍不注入', async () => {
    mockPrisma.topic_packs.findUnique.mockResolvedValue(packRow({ status: 'active', entryEnabled: false }));
    expect(await resolveEntryTopicPack('pack-1')).toBeNull();
  });

  it('入口通道：active + 入口开 → 注入边界与资料', async () => {
    mockPrisma.topic_packs.findUnique.mockResolvedValue(packRow({ status: 'active', entryEnabled: true }));
    mockPrisma.topic_pack_materials.findMany.mockResolvedValue([{ materialId: 'm-1' }]);
    const resolved = await resolveEntryTopicPack('pack-1');
    expect(resolved?.scope.exclude).toEqual(['竞赛题']);
    expect(resolved?.materialIds).toEqual(['m-1']);
  });

  it('验课通道：草稿包也注入（开放前才有得验）', async () => {
    mockPrisma.topic_packs.findUnique.mockResolvedValue(packRow());
    mockPrisma.topic_pack_materials.findMany.mockResolvedValue([{ materialId: 'm-1' }, { materialId: 'm-2' }]);
    const resolved = await resolveTopicPackForValidation('pack-1');
    expect(resolved?.scope.title).toBe('二次函数专题');
    expect(resolved?.scope.exclude).toEqual(['竞赛题']);
    expect(resolved?.materialIds).toEqual(['m-1', 'm-2']);
  });

  it('验课通道：设了口令也照常注入（不经过 resolveLearnerTopicPack，验课无需口令）', async () => {
    mockPrisma.topic_packs.findUnique.mockResolvedValue(packRow({ status: 'active', entryEnabled: true, accessCodeHash: 'hash' }));
    mockPrisma.topic_pack_materials.findMany.mockResolvedValue([{ materialId: 'm-1' }]);
    const resolved = await resolveTopicPackForValidation('pack-1');
    expect(resolved?.scope.id).toBe('pack-1');
    expect(resolved?.materialIds).toEqual(['m-1']);
  });

  it('验课通道：归档包不注入（下线内容不再验）', async () => {
    mockPrisma.topic_packs.findUnique.mockResolvedValue(packRow({ status: 'archived' }));
    expect(await resolveTopicPackForValidation('pack-1')).toBeNull();
  });

  it('两条通道都不认空 id / 不存在', async () => {
    mockPrisma.topic_packs.findUnique.mockResolvedValue(null);
    expect(await resolveEntryTopicPack('')).toBeNull();
    expect(await resolveTopicPackForValidation('missing')).toBeNull();
  });
});