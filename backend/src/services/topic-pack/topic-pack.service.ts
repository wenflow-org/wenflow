import bcrypt from 'bcryptjs';
import { logger } from '../../utils/logger';
import { readRecordFromOwners } from '../materials/material-store';
import {
  checkStatusTransition,
  isEntryOpen,
  isTopicStatus,
  normalizeScopeList,
  normalizeSlug,
  scopeListFromColumn,
  scopeListToColumn,
  topicOwnerKey,
  type TopicPackMaterialView,
  type TopicPackSummary,
  type TopicScopeDeclaration,
  type TopicSourceKind,
  type TopicStatus,
} from './topic-pack.contract';
import {
  countMaterialsByPackIds,
  countTopicPacks,
  createTopicPack as createTopicPackRow,
  deleteTopicPack as deleteTopicPackRow,
  findTopicPackById,
  findTopicPackBySlug,
  getTopicPackStats,
  listPackMaterialRows,
  listTopicPacks,
  updateTopicPack as updateTopicPackRow,
} from './topic-pack.repo';

/** 业务错误：路由层按 status 映射响应码。 */
export class TopicPackError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'TopicPackError';
    this.status = status;
  }
}

const ACCESS_CODE_SALT_ROUNDS = 10;
const ACCESS_CODE_MIN_CHARS = 4;

export interface TopicPackInput {
  slug?: unknown;
  title?: unknown;
  summary?: unknown;
  audience?: unknown;
  scopeInclude?: unknown;
  scopeExclude?: unknown;
  status?: unknown;
  entryEnabled?: unknown;
}

export interface TopicPackListQuery {
  page?: unknown;
  limit?: unknown;
  status?: unknown;
  keyword?: unknown;
}

function toSummary(
  row: Awaited<ReturnType<typeof findTopicPackById>>,
  materialCount: number
): TopicPackSummary {
  if (!row) throw new TopicPackError('专题包不存在', 404);
  if (!isTopicStatus(row.status)) throw new TopicPackError('专题包状态异常', 500);
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    audience: row.audience,
    status: row.status,
    entryEnabled: row.entryEnabled,
    materialCount,
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function normalizeTitle(raw: unknown): string {
  const title = String(raw ?? '').trim();
  if (!title) throw new TopicPackError('专题名称不能为空');
  if (title.length > 80) throw new TopicPackError('专题名称不能超过 80 字');
  return title;
}

function normalizeOptionalText(raw: unknown, max: number, label: string): string | null {
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  if (text.length > max) throw new TopicPackError(`${label}不能超过 ${max} 字`);
  return text;
}

export async function listTopicPacksForAdmin(query: TopicPackListQuery) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const status = typeof query.status === 'string' && query.status.trim() ? query.status.trim() : undefined;
  if (status && !isTopicStatus(status)) throw new TopicPackError('状态参数非法');
  const keyword = typeof query.keyword === 'string' ? query.keyword.trim() : '';

  const where = {
    ...(status ? { status } : {}),
    ...(keyword
      ? {
          OR: [
            { title: { contains: keyword } },
            { slug: { contains: keyword } },
            { summary: { contains: keyword } },
          ],
        }
      : {}),
  };

  const [rows, total] = await Promise.all([
    listTopicPacks(where, (page - 1) * limit, limit),
    countTopicPacks(where),
  ]);
  const counts = await countMaterialsByPackIds(rows.map((row) => row.id));
  return {
    items: rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      title: row.title,
      summary: row.summary,
      audience: row.audience,
      status: row.status,
      entryEnabled: row.entryEnabled,
      materialCount: counts.get(row.id) ?? row._count?.materials ?? 0,
      lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
      updatedAt: row.updatedAt.toISOString(),
    })),
    pagination: { total, page, limit },
  };
}

export async function getTopicPackStatsForAdmin() {
  return getTopicPackStats();
}

export async function getTopicPackDetail(id: string) {
  const row = await findTopicPackById(id);
  if (!row) throw new TopicPackError('专题包不存在', 404);
  if (!isTopicStatus(row.status)) throw new TopicPackError('专题包状态异常', 500);
  return {
    ...toSummary(row, row._count?.materials ?? 0),
    scopeInclude: scopeListFromColumn(row.scopeInclude),
    scopeExclude: scopeListFromColumn(row.scopeExclude),
    hasAccessCode: Boolean(row.accessCodeHash),
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function createTopicPack(input: TopicPackInput, adminId: string | null) {
  const slug = normalizeSlug(input.slug);
  if (!slug) throw new TopicPackError('标识需为 3–64 位小写字母/数字/连字符，且首尾不是连字符');
  const existing = await findTopicPackBySlug(slug);
  if (existing) throw new TopicPackError('该标识已被占用', 409);

  const status = input.status === undefined ? 'draft' : input.status;
  if (!isTopicStatus(status)) throw new TopicPackError('状态非法');

  const row = await createTopicPackRow({
    data: {
      slug,
      title: normalizeTitle(input.title),
      summary: normalizeOptionalText(input.summary, 300, '简介'),
      audience: normalizeOptionalText(input.audience, 120, '适用对象'),
      scopeInclude: scopeListToColumn(normalizeScopeList(input.scopeInclude)),
      scopeExclude: scopeListToColumn(normalizeScopeList(input.scopeExclude)),
      status,
      entryEnabled: input.entryEnabled === true,
      createdBy: adminId,
    },
  });
  logger.info('[topic-pack] 创建专题包', { id: row.id, slug: row.slug, by: adminId });
  return getTopicPackDetail(row.id);
}

export async function updateTopicPack(id: string, input: TopicPackInput) {
  const row = await findTopicPackById(id);
  if (!row) throw new TopicPackError('专题包不存在', 404);

  const data: Record<string, unknown> = {};
  if (input.title !== undefined) data.title = normalizeTitle(input.title);
  if (input.summary !== undefined) data.summary = normalizeOptionalText(input.summary, 300, '简介');
  if (input.audience !== undefined) data.audience = normalizeOptionalText(input.audience, 120, '适用对象');
  if (input.scopeInclude !== undefined) data.scopeInclude = scopeListToColumn(normalizeScopeList(input.scopeInclude));
  if (input.scopeExclude !== undefined) data.scopeExclude = scopeListToColumn(normalizeScopeList(input.scopeExclude));
  if (input.entryEnabled !== undefined) data.entryEnabled = input.entryEnabled === true;

  if (input.slug !== undefined) {
    const slug = normalizeSlug(input.slug);
    if (!slug) throw new TopicPackError('标识需为 3–64 位小写字母/数字/连字符，且首尾不是连字符');
    if (slug !== row.slug) {
      const clash = await findTopicPackBySlug(slug);
      if (clash) throw new TopicPackError('该标识已被占用', 409);
      data.slug = slug;
    }
  }

  if (input.status !== undefined) {
    if (!isTopicStatus(input.status) || !isTopicStatus(row.status)) {
      throw new TopicPackError('状态非法');
    }
    const reason = checkStatusTransition(row.status, input.status);
    if (reason) throw new TopicPackError(reason, 409);
    data.status = input.status;
  }

  if (Object.keys(data).length === 0) return getTopicPackDetail(id);
  await updateTopicPackRow({ where: { id }, data });
  logger.info('[topic-pack] 更新专题包', { id, fields: Object.keys(data) });
  return getTopicPackDetail(id);
}

export async function deleteTopicPack(id: string) {
  const row = await findTopicPackById(id);
  if (!row) throw new TopicPackError('专题包不存在', 404);
  await deleteTopicPackRow(id);
  logger.info('[topic-pack] 删除专题包', { id, slug: row.slug });
  return { id };
}

/** 设置/清除访问口令。`code` 为空串表示清除；返回是否已设置。 */
export async function setTopicPackAccessCode(id: string, code: unknown): Promise<{ hasAccessCode: boolean }> {
  const row = await findTopicPackById(id);
  if (!row) throw new TopicPackError('专题包不存在', 404);
  const text = String(code ?? '').trim();
  if (!text) {
    await updateTopicPackRow({ where: { id }, data: { accessCodeHash: null } });
    return { hasAccessCode: false };
  }
  if (text.length < ACCESS_CODE_MIN_CHARS) {
    throw new TopicPackError(`访问口令至少 ${ACCESS_CODE_MIN_CHARS} 位`);
  }
  if (text.length > 64) throw new TopicPackError('访问口令不能超过 64 位');
  const hash = await bcrypt.hash(text, ACCESS_CODE_SALT_ROUNDS);
  await updateTopicPackRow({ where: { id }, data: { accessCodeHash: hash } });
  return { hasAccessCode: true };
}

async function verifyAccessCode(packId: string, code: unknown): Promise<boolean> {
  const row = await findTopicPackById(packId);
  if (!row) return false;
  if (!row.accessCodeHash) return true;
  const text = String(code ?? '').trim();
  if (!text) return false;
  try {
    return await bcrypt.compare(text, row.accessCodeHash);
  } catch {
    return false;
  }
}

/**
 * C 端入口：按 slug 返回**安全子集**（不含 accessCodeHash / createdBy / 内部 id 之外的信息）。
 *
 * 404 条件：不存在 / 非 active / 入口未开。口令开启时必须 `?code=` 正确，否则 403。
 */
export async function getPublicTopicPack(slugRaw: unknown, code?: unknown) {
  const slug = normalizeSlug(slugRaw);
  if (!slug) throw new TopicPackError('专题不存在', 404);
  const row = await findTopicPackBySlug(slug);
  if (!row || !isEntryOpen(row)) throw new TopicPackError('专题不存在', 404);

  if (row.accessCodeHash) {
    const ok = await verifyAccessCode(row.id, code);
    if (!ok) throw new TopicPackError('访问口令不正确', 403);
  }

  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    audience: row.audience,
    scopeInclude: scopeListFromColumn(row.scopeInclude),
    scopeExclude: scopeListFromColumn(row.scopeExclude),
    materialCount: await countMaterialsForPack(row.id),
  };
}

async function countMaterialsForPack(packId: string): Promise<number> {
  const counts = await countMaterialsByPackIds([packId]);
  return counts.get(packId) ?? 0;
}

/** 专题包 → 注入 goal/path 的边界声明。 */
export async function buildTopicScopeDeclaration(packId: string): Promise<TopicScopeDeclaration | null> {
  const row = await findTopicPackById(packId);
  if (!row) return null;
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    audience: row.audience,
    include: scopeListFromColumn(row.scopeInclude),
    exclude: scopeListFromColumn(row.scopeExclude),
  };
}

/** 专题包内全部资料 id（按 ordinal 顺序）。供 goal 会话未显式指定 materialIds 时自动挂载。 */
export async function resolveTopicPackMaterialIds(packId: string): Promise<string[]> {
  const rows = await listPackMaterialRows(packId);
  return rows.map((row) => row.materialId).filter(Boolean);
}

/**
 * 解析入口传来的 topicPackId：存在、active、entryEnabled 三者齐备才认。
 * 返回声明（含资料 id）；不满足返回 null（调用方按普通会话处理，不报错）。
 */
export async function resolveEntryTopicPack(
  topicPackId: unknown
): Promise<{ scope: TopicScopeDeclaration; materialIds: string[] } | null> {
  const id = typeof topicPackId === 'string' ? topicPackId.trim() : '';
  if (!id) return null;
  const row = await findTopicPackById(id);
  if (!row || !isEntryOpen(row)) return null;
  return {
    scope: {
      id: row.id,
      slug: row.slug,
      title: row.title,
      audience: row.audience,
      include: scopeListFromColumn(row.scopeInclude),
      exclude: scopeListFromColumn(row.scopeExclude),
    },
    materialIds: await resolveTopicPackMaterialIds(row.id),
  };
}

/**
 * 验课专用解析：**不**要求入口已开放。
 *
 * 入口解析（resolveEntryTopicPack）把「active + entryEnabled」当硬门槛是对的——未开放的包
 * 不能让学习者进。但验课恰恰要在开放**之前**跑：草稿/未开入口的包若被同一门槛挡住，
 * 验课跑出来的是一段与专题无关的普通会话，却会显示「已完成」——最坏的假阳性。
 * 所以这里只排除「不存在 / 已归档」，其余一律注入。
 */
export async function resolveTopicPackForValidation(
  topicPackId: unknown
): Promise<{ scope: TopicScopeDeclaration; materialIds: string[] } | null> {
  const id = typeof topicPackId === 'string' ? topicPackId.trim() : '';
  if (!id) return null;
  const row = await findTopicPackById(id);
  if (!row || row.status === 'archived') return null;
  return {
    scope: {
      id: row.id,
      slug: row.slug,
      title: row.title,
      audience: row.audience,
      include: scopeListFromColumn(row.scopeInclude),
      exclude: scopeListFromColumn(row.scopeExclude),
    },
    materialIds: await resolveTopicPackMaterialIds(row.id),
  };
}

/** 入口返回给 C 端的资料 chips（id + 名称 + 字号，供挂载器预填）。 */
export async function getPublicTopicPackMaterials(slugRaw: unknown, code?: unknown): Promise<{
  pack: { id: string; slug: string; title: string };
  materials: Array<{ id: string; name: string; ext: string; charCount: number }>;
}> {
  const slug = normalizeSlug(slugRaw);
  if (!slug) throw new TopicPackError('专题不存在', 404);
  const row = await findTopicPackBySlug(slug);
  if (!row || !isEntryOpen(row)) throw new TopicPackError('专题不存在', 404);
  if (row.accessCodeHash) {
    const ok = await verifyAccessCode(row.id, code);
    if (!ok) throw new TopicPackError('访问口令不正确', 403);
  }
  const materials = await listPackMaterialViews(row.id);
  return {
    pack: { id: row.id, slug: row.slug, title: row.title },
    materials: materials.map((m) => ({
      id: m.materialId,
      name: m.displayName,
      ext: extOf(m.displayName),
      charCount: m.charCount,
    })),
  };
}

function extOf(name: string): string {
  const dot = String(name || '').lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

export async function listPackMaterialViews(packId: string): Promise<TopicPackMaterialView[]> {
  const owner = topicOwnerKey(packId);
  const rows = await listPackMaterialRows(packId);
  return rows.map((row) => {
    const record = readRecordFromOwners([owner], row.materialId);
    return {
      id: row.id,
      materialId: row.materialId,
      sourceKind: (row.sourceKind as TopicSourceKind) || 'upload',
      displayName: row.displayName,
      sourceRef: row.sourceRef,
      charCount: record?.charCount ?? 0,
      headingCount: record?.structure?.headingCount ?? 0,
      ordinal: row.ordinal,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

export type { TopicPackMaterialView, TopicPackSummary, TopicScopeDeclaration, TopicStatus, TopicSourceKind };
