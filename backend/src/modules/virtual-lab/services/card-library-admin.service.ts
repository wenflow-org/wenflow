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
import { getBundledCardKeys } from './card-library-load.service';

export class CardDeleteError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = 'CardDeleteError';
  }
}

export type CardCleanupScope = 'all' | 'synthetic' | 'custom' | 'stale_bundled';

export interface CardAdminRow {
  id: string;
  userId: string | null;
  presetKey: string | null;
  source: string;
  profile: string;
  tags?: string | null;
}

export interface ClearPreviewItem {
  profileId: string;
  cardKey: string | null;
  name: string;
  sourceKind: string | null;
  derivedCount: number;
}

export interface CardLibraryClearPreview {
  scope: CardCleanupScope;
  totalTemplateCards: number;
  matchedCount: number;
  deletable: ClearPreviewItem[];
  protectedCards: ClearPreviewItem[];
  bundledAvailable: boolean;
  bundledTotal: number;
}

export interface CardLibraryClearResult {
  scope: CardCleanupScope;
  totalTemplateCards: number;
  matchedCount: number;
  deletedCount: number;
  skippedProtectedCount: number;
  deletedIds: string[];
  errors: Array<{ profileId: string; error: string }>;
}

interface DeleteDeps {
  profiles: {
    findUnique(args: unknown): Promise<CardAdminRow | null>;
    count(args: unknown): Promise<number>;
    findMany?: (args: unknown) => Promise<CardAdminRow[]>;
  };
  cleanup: { cascadeDeleteProfile(id: string, operator: Record<string, unknown>): Promise<CascadeDeleteManifest> };
  getBundledKeys?: () => Set<string>;
}

/** 纯判定：抽出来便于单测，不触碰数据库。 */
export function assertCardDeletable(row: CardAdminRow, derivedCount: number): void {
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

function parseProfileSafe(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw || '{}') as Record<string, unknown>;
  } catch {
    return {};
  }
}

function cardMetaFromRow(row: CardAdminRow, parsed: Record<string, unknown>): {
  cardKey: string | null;
  name: string;
  sourceKind: string | null;
} {
  const seed = (parsed.personaSeed || {}) as Record<string, unknown>;
  const sc = (seed.scenarioCard || {}) as Record<string, unknown>;
  const directKey = typeof parsed.cardKey === 'string' && parsed.cardKey.trim()
    ? parsed.cardKey.trim()
    : (typeof sc.cardKey === 'string' && sc.cardKey.trim() ? sc.cardKey.trim() : null);
  const name = String(seed.nickname || parsed.nickname || seed.nameHint || directKey || row.id).trim();
  const sourceKind = typeof sc.sourceKind === 'string' && sc.sourceKind.trim()
    ? sc.sourceKind.trim()
    : (parsed.isSyntheticSource === true ? 'synthetic' : null);
  return { cardKey: directKey, name, sourceKind };
}

/**
 * 纯函数筛选清理清单：分离「可安全清除的身份卡」与「受派生实例保护的卡」，供干跑预览与执行共用。
 */
export function selectLibraryClearTargets(
  rows: CardAdminRow[],
  opts: { scope: CardCleanupScope; bundledKeys: Set<string> },
): Omit<CardLibraryClearPreview, 'bundledAvailable' | 'bundledTotal'> {
  const derivedCounts = new Map<string, number>();
  const parsedById = new Map<string, Record<string, unknown>>();

  for (const r of rows) {
    const parsed = parseProfileSafe(r.profile);
    parsedById.set(r.id, parsed);
    const df = parsed.derivedFrom as Record<string, unknown> | undefined;
    const srcPid = typeof df?.profileId === 'string' ? df.profileId : '';
    if (srcPid) {
      derivedCounts.set(srcPid, (derivedCounts.get(srcPid) || 0) + 1);
    }
  }

  let totalTemplateCards = 0;
  let matchedCount = 0;
  const deletable: ClearPreviewItem[] = [];
  const protectedCards: ClearPreviewItem[] = [];

  for (const r of rows) {
    if (r.userId || r.presetKey || r.source === 'builtin') continue;
    const parsed = parsedById.get(r.id) || {};
    if (parsed.derivedFrom || parsed.origin) continue;
    totalTemplateCards++;

    const { cardKey, name, sourceKind } = cardMetaFromRow(r, parsed);
    const isSynthetic = sourceKind === 'synthetic';
    const matches = opts.scope === 'all'
      || (opts.scope === 'synthetic' && isSynthetic)
      || (opts.scope === 'custom' && !isSynthetic)
      || (opts.scope === 'stale_bundled' && isSynthetic && (!cardKey || !opts.bundledKeys.has(cardKey)));
    if (!matches) continue;

    matchedCount++;
    const derivedCount = derivedCounts.get(r.id) || 0;
    const item: ClearPreviewItem = { profileId: r.id, cardKey, name, sourceKind, derivedCount };
    if (derivedCount > 0) protectedCards.push(item);
    else deletable.push(item);
  }

  return { scope: opts.scope, totalTemplateCards, matchedCount, deletable, protectedCards };
}

export class CardLibraryAdminService {
  constructor(private readonly deps: DeleteDeps = {
    profiles: prisma.virtual_learner_profiles as unknown as DeleteDeps['profiles'],
    cleanup: virtualCleanupService,
    getBundledKeys: () => getBundledCardKeys(),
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

  private async loadAllRows(): Promise<CardAdminRow[]> {
    const fn = this.deps.profiles.findMany
      ?? (prisma.virtual_learner_profiles.findMany.bind(prisma.virtual_learner_profiles) as (args: unknown) => Promise<CardAdminRow[]>);
    return fn({
      select: { id: true, userId: true, presetKey: true, source: true, profile: true, tags: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getClearPreview(scope: CardCleanupScope): Promise<CardLibraryClearPreview> {
    const rows = await this.loadAllRows();
    const bundledKeys = (this.deps.getBundledKeys ?? (() => getBundledCardKeys()))();
    const sel = selectLibraryClearTargets(rows, { scope, bundledKeys });
    return {
      ...sel,
      bundledAvailable: bundledKeys.size > 0,
      bundledTotal: bundledKeys.size,
    };
  }

  async clearCards(
    scope: CardCleanupScope,
    operator: { adminId?: string | null; adminName?: string | null } = {},
  ): Promise<CardLibraryClearResult> {
    const preview = await this.getClearPreview(scope);
    const deletedIds: string[] = [];
    const errors: Array<{ profileId: string; error: string }> = [];

    for (const item of preview.deletable) {
      try {
        await this.deps.cleanup.cascadeDeleteProfile(item.profileId, operator);
        deletedIds.push(item.profileId);
      } catch (e) {
        errors.push({ profileId: item.profileId, error: e instanceof Error ? e.message : String(e) });
      }
    }

    return {
      scope,
      totalTemplateCards: preview.totalTemplateCards,
      matchedCount: preview.matchedCount,
      deletedCount: deletedIds.length,
      skippedProtectedCount: preview.protectedCards.length,
      deletedIds,
      errors,
    };
  }

  async batchDeleteCards(
    profileIds: string[],
    operator: { adminId?: string | null; adminName?: string | null } = {},
  ): Promise<{
    deleted: string[];
    skipped: Array<{ profileId: string; reason: string }>;
    errors: Array<{ profileId: string; error: string }>;
  }> {
    const deleted: string[] = [];
    const skipped: Array<{ profileId: string; reason: string }> = [];
    const errors: Array<{ profileId: string; error: string }> = [];

    for (const profileId of profileIds) {
      try {
        await this.deleteCustomCard(profileId, operator);
        deleted.push(profileId);
      } catch (e) {
        if (e instanceof CardDeleteError && (e.statusCode === 404 || e.statusCode === 409)) {
          skipped.push({ profileId, reason: e.message });
        } else {
          errors.push({ profileId, error: e instanceof Error ? e.message : String(e) });
        }
      }
    }

    return { deleted, skipped, errors };
  }
}

export const cardLibraryAdminService = new CardLibraryAdminService();
