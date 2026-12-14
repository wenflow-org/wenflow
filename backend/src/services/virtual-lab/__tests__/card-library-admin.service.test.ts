/**
 * 卡库删除守卫（2026-12-12）：只删无账号、未被派生的自建/导入模板卡。
 */
import { CardDeleteError, CardLibraryAdminService, assertCardDeletable } from '../card-library-admin.service';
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
