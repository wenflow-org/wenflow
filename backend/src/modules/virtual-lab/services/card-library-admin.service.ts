/**
 * 卡库管理动作（2026-12-12 走查）：自建/导入卡从页面直接删除。
 *
 * 卡库是身份池：模板卡（userId=null）可以删，但它可能是若干派生实例的来源。
 * 删除按以下顺序拦截，避免「删了模板、实例的来源指向空」：
 * - 派生实例（有 userId）不能从卡库删，必须去虚拟学习者列表；
 * - 系统预置卡（presetKey / source=builtin）不能删，随内置库同步会补回来；
 * - 已被派生的模板卡不能删，先删实例再删卡。
 */
import prisma from '../../../config/database';
import { virtualCleanupService, type CascadeDeleteManifest } from './virtual-cleanup.service';

export class CardDeleteError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = 'CardDeleteError';
  }
}

interface CardRow {
  id: string;
  userId: string | null;
  presetKey: string | null;
  source: string;
  profile: string;
}

interface DeleteDeps {
  profiles: {
    findUnique(args: unknown): Promise<CardRow | null>;
    count(args: unknown): Promise<number>;
  };
  cleanup: { cascadeDeleteProfile(id: string, operator: Record<string, unknown>): Promise<CascadeDeleteManifest> };
}

/** 纯判定：抽出来便于单测，不触碰数据库。 */
export function assertCardDeletable(row: CardRow, derivedCount: number): void {
  if (row.userId) {
    throw new CardDeleteError('这是派生实例，请到虚拟学习者列表删除', 409);
  }
  if (row.presetKey || row.source === 'builtin') {
    throw new CardDeleteError('系统预置卡不可删除', 409);
  }
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(row.profile || '{}') as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  if (parsed.derivedFrom || parsed.origin) {
    throw new CardDeleteError('这不是身份卡，不能从卡库删除', 409);
  }
  if (derivedCount > 0) {
    throw new CardDeleteError(`已有 ${derivedCount} 个派生实例，请先到虚拟学习者列表删除实例`, 409);
  }
}

export class CardLibraryAdminService {
  constructor(private readonly deps: DeleteDeps = {
    profiles: prisma.virtual_learner_profiles as unknown as DeleteDeps['profiles'],
    cleanup: virtualCleanupService,
  }) {}

  async deleteCustomCard(
    profileId: string,
    operator: { adminId?: string | null; adminName?: string | null } = {},
  ): Promise<CascadeDeleteManifest> {
    const row = await this.deps.profiles.findUnique({
      where: { id: profileId },
      select: { id: true, userId: true, presetKey: true, source: true, profile: true },
    });
    if (!row) throw new CardDeleteError('卡不存在或已删除', 404);

    /* 只数 derivedFrom 指向本卡的实例；origin 实例不携带来源卡，不计入。 */
    const derivedCount = await this.deps.profiles.count({
      where: { profile: { contains: `"profileId":"${profileId}"` } },
    });
    assertCardDeletable(row, derivedCount);
    return this.deps.cleanup.cascadeDeleteProfile(profileId, operator);
  }
}

export const cardLibraryAdminService = new CardLibraryAdminService();
