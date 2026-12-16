/**
 * 卡库删除守卫（2026-12-12）：只删无账号、未被派生的自建/导入模板卡。
 */
import {
  CardDeleteError,
  CardLibraryAdminService,
  assertCardDeletable,
  selectLibraryClearTargets,
  type CardAdminRow,
} from '../card-library-admin.service';
import type { CascadeDeleteManifest } from '../virtual-cleanup.service';

const base = {
  id: 'card-1',
  userId: null as string | null,
  presetKey: null as string | null,
  source: 'custom',
  profile: JSON.stringify({ personaSeed: { nickname: '甲' }, storyPool: [] }),
};

describe('assertCardDeletable', () => {
  it('自建模板卡且无派生实例时放行', () => {
    expect(() => assertCardDeletable(base, 0)).not.toThrow();
  });

  it('派生实例不能从卡库删', () => {
    expect(() => assertCardDeletable({ ...base, userId: 'u1' }, 0)).toThrow(CardDeleteError);
  });

  it('系统预置卡不能删', () => {
    expect(() => assertCardDeletable({ ...base, presetKey: 'preset-a' }, 0)).toThrow('系统预置卡不可删除');
    expect(() => assertCardDeletable({ ...base, source: 'builtin' }, 0)).toThrow('系统预置卡不可删除');
  });

  it('已有派生实例时拦截并报数量', () => {
    expect(() => assertCardDeletable(base, 2)).toThrow('已有 2 个派生实例');
  });

  it('profile 自带 derivedFrom/origin 的实例不允许从卡库删', () => {
    expect(() => assertCardDeletable({ ...base, profile: JSON.stringify({ derivedFrom: { profileId: 'p0' } }) }, 0))
      .toThrow('这不是身份卡');
  });
});

describe('CardLibraryAdminService.deleteCustomCard', () => {
  // 本套件只关心「是否走到级联删除、带什么参数」；manifest 其余计数不参与断言。
  const cleanup = {
    cascadeDeleteProfile: jest.fn(async () => ({ profileId: 'card-1' } as CascadeDeleteManifest)),
  };

  beforeEach(() => cleanup.cascadeDeleteProfile.mockClear());

  it('通过守卫后调用级联删除并带上操作者', async () => {
    const service = new CardLibraryAdminService({
      profiles: {
        findUnique: async () => base,
        count: async () => 0,
      },
      cleanup,
    });
    await service.deleteCustomCard('card-1', { adminId: 'admin-1' });
    expect(cleanup.cascadeDeleteProfile).toHaveBeenCalledWith('card-1', { adminId: 'admin-1' });
  });

  it('卡不存在返回 404', async () => {
    const service = new CardLibraryAdminService({
      profiles: { findUnique: async () => null, count: async () => 0 },
      cleanup,
    });
    await expect(service.deleteCustomCard('nope')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('有派生实例时不进入级联删除', async () => {
    const service = new CardLibraryAdminService({
      profiles: { findUnique: async () => base, count: async () => 3 },
      cleanup,
    });
    await expect(service.deleteCustomCard('card-1')).rejects.toMatchObject({ statusCode: 409 });
    expect(cleanup.cascadeDeleteProfile).not.toHaveBeenCalled();
  });
});

describe('selectLibraryClearTargets & CardLibraryAdminService 清理/批量删除', () => {
  const synthCurrent: CardAdminRow = {
    id: 'c-syn-keep',
    userId: null,
    presetKey: null,
    source: 'synthetic',
    profile: JSON.stringify({ cardKey: 'golden-a', isSyntheticSource: true, personaSeed: { nickname: '新卡A', scenarioCard: { sourceKind: 'synthetic' } } }),
  };
  const synthStale: CardAdminRow = {
    id: 'c-syn-old',
    userId: null,
    presetKey: null,
    source: 'synthetic',
    profile: JSON.stringify({ cardKey: 'golden-B08-retired', isSyntheticSource: true, personaSeed: { nickname: '退场旧卡', scenarioCard: { sourceKind: 'synthetic' } } }),
  };
  const customFree: CardAdminRow = {
    id: 'c-cus-free',
    userId: null,
    presetKey: null,
    source: 'custom',
    profile: JSON.stringify({ cardKey: 'custom-1', personaSeed: { nickname: '自建无实例卡' } }),
  };
  const customProtected: CardAdminRow = {
    id: 'c-cus-prot',
    userId: null,
    presetKey: null,
    source: 'custom',
    profile: JSON.stringify({ cardKey: 'custom-2', personaSeed: { nickname: '已被派生卡' } }),
  };
  const derivedInst: CardAdminRow = {
    id: 'inst-1',
    userId: 'u-inst-1',
    presetKey: null,
    source: 'custom',
    profile: JSON.stringify({ cardKey: 'vl-inst', derivedFrom: { profileId: 'c-cus-prot' } }),
  };
  const builtinPreset: CardAdminRow = {
    id: 'preset-1',
    userId: null,
    presetKey: 'p-1',
    source: 'builtin',
    profile: JSON.stringify({ cardKey: 'preset-1' }),
  };

  const rows = [synthCurrent, synthStale, customFree, customProtected, derivedInst, builtinPreset];
  const bundledKeys = new Set(['golden-a']);

  it('按 scope 精准区分可清除与受派生实例保护的卡', () => {
    const all = selectLibraryClearTargets(rows, { scope: 'all', bundledKeys });
    expect(all.totalTemplateCards).toBe(4);
    expect(all.deletable.map((x) => x.profileId)).toEqual(['c-syn-keep', 'c-syn-old', 'c-cus-free']);
    expect(all.protectedCards.map((x) => x.profileId)).toEqual(['c-cus-prot']);

    const stale = selectLibraryClearTargets(rows, { scope: 'stale_bundled', bundledKeys });
    expect(stale.deletable.map((x) => x.profileId)).toEqual(['c-syn-old']);

    const custom = selectLibraryClearTargets(rows, { scope: 'custom', bundledKeys });
    expect(custom.deletable.map((x) => x.profileId)).toEqual(['c-cus-free']);
    expect(custom.protectedCards.map((x) => x.profileId)).toEqual(['c-cus-prot']);
  });

  it('clearCards 只清理 deletable 并将受保护卡计入 skippedProtectedCount', async () => {
    const cascadeDeleteProfile = jest.fn(async (id: string) => ({ profileId: id } as CascadeDeleteManifest));
    const service = new CardLibraryAdminService({
      profiles: {
        findUnique: async () => null,
        count: async () => 0,
        findMany: async () => rows,
      },
      cleanup: { cascadeDeleteProfile },
      getBundledKeys: () => bundledKeys,
    });

    const out = await service.clearCards('all', { adminId: 'a1' });
    expect(out.deletedCount).toBe(3);
    expect(out.skippedProtectedCount).toBe(1);
    expect(cascadeDeleteProfile).toHaveBeenCalledTimes(3);
    expect(out.deletedIds).toEqual(['c-syn-keep', 'c-syn-old', 'c-cus-free']);
  });

  it('batchDeleteCards 放行可删模板卡并跳过受保护/实例卡', async () => {
    const byId = new Map(rows.map((r) => [r.id, r]));
    const cascadeDeleteProfile = jest.fn(async (id: string) => ({ profileId: id } as CascadeDeleteManifest));
    const service = new CardLibraryAdminService({
      profiles: {
        findUnique: async (args: unknown) => byId.get((args as { where: { id: string } }).where.id) ?? null,
        count: async (args: unknown) => {
          const contains = ((args as { where: { profile: { contains: string } } }).where.profile.contains);
          return contains.includes('c-cus-prot') ? 1 : 0;
        },
      },
      cleanup: { cascadeDeleteProfile },
    });

    const out = await service.batchDeleteCards(['c-cus-free', 'c-cus-prot', 'derived-missing']);
    expect(out.deleted).toEqual(['c-cus-free']);
    expect(out.skipped.map((x) => x.profileId)).toEqual(['c-cus-prot', 'derived-missing']);
    expect(out.errors).toEqual([]);
  });
});
