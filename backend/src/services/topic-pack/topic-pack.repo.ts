import prisma from '../../config/database';
import type { Prisma } from '@prisma/client';

/**
 * 开放专题包仓储（`routes/admin/topic-packs.ts` 的取数层）。
 * 只做 SQL 读写，不写业务判断；状态机/校验在 `topic-pack.service.ts`。
 */

export function listTopicPacks(where: Prisma.topic_packsWhereInput, skip: number, take: number) {
  return prisma.topic_packs.findMany({
    where,
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    skip,
    take,
    include: {
      _count: { select: { materials: true } },
    },
  });
}

export function countTopicPacks(where: Prisma.topic_packsWhereInput) {
  return prisma.topic_packs.count({ where });
}

export function findTopicPackById(id: string) {
  return prisma.topic_packs.findUnique({
    where: { id },
    include: { _count: { select: { materials: true } } },
  });
}

export function findTopicPackBySlug(slug: string) {
  return prisma.topic_packs.findUnique({ where: { slug } });
}

export function createTopicPack(args: Prisma.topic_packsCreateArgs) {
  return prisma.topic_packs.create(args);
}

export function updateTopicPack(args: Prisma.topic_packsUpdateArgs) {
  return prisma.topic_packs.update(args);
}

export function deleteTopicPack(id: string) {
  return prisma.topic_packs.delete({ where: { id } });
}

export function touchTopicPackSyncedAt(id: string, at: Date) {
  return prisma.topic_packs.update({ where: { id }, data: { lastSyncedAt: at } });
}

/** 单包资料索引（含 materialId 之外的全部索引字段）。 */
export function listPackMaterialRows(packId: string) {
  return prisma.topic_pack_materials.findMany({
    where: { packId },
    orderBy: [{ ordinal: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
}

export function countPackMaterials(packId: string) {
  return prisma.topic_pack_materials.count({ where: { packId } });
}

export function findPackMaterialRow(packId: string, materialId: string) {
  return prisma.topic_pack_materials.findUnique({
    where: { packId_materialId: { packId, materialId } },
  });
}

export function upsertPackMaterialRow(
  packId: string,
  data: Prisma.topic_pack_materialsUncheckedCreateInput
) {
  return prisma.topic_pack_materials.upsert({
    where: { packId_materialId: { packId, materialId: data.materialId } },
    create: data,
    update: {
      sourceKind: data.sourceKind,
      displayName: data.displayName,
      sourceRef: data.sourceRef ?? null,
      contentHash: data.contentHash ?? null,
    },
  });
}

export function deletePackMaterialRow(packId: string, materialId: string) {
  return prisma.topic_pack_materials.delete({
    where: { packId_materialId: { packId, materialId } },
  });
}

export function deletePackMaterialRowsByMaterialIds(packId: string, materialIds: string[]) {
  if (materialIds.length === 0) return Promise.resolve({ count: 0 });
  return prisma.topic_pack_materials.deleteMany({
    where: { packId, materialId: { in: materialIds } },
  });
}

export function updatePackMaterialOrdinal(packId: string, materialId: string, ordinal: number) {
  return prisma.topic_pack_materials.update({
    where: { packId_materialId: { packId, materialId } },
    data: { ordinal },
  });
}

/** 专题概况读数：包数 / 启用数 / 资料总数 / 有入口的包数。 */
export async function getTopicPackStats() {
  const [total, active, entryOpen, materialTotal] = await Promise.all([
    prisma.topic_packs.count({ where: { status: { not: 'archived' } } }),
    prisma.topic_packs.count({ where: { status: 'active' } }),
    prisma.topic_packs.count({ where: { status: 'active', entryEnabled: true } }),
    prisma.topic_pack_materials.count(),
  ]);
  return { total, active, entryOpen, materialTotal };
}

/** 专题下的会话聚合（按 goal_conversations.topicPackId）。 */
export async function aggregatePackSessions(packId: string) {
  const [total, completed] = await Promise.all([
    prisma.goal_conversations.count({ where: { topicPackId: packId } }),
    prisma.goal_conversations.count({
      where: { topicPackId: packId, learningPathId: { not: null } },
    }),
  ]);
  return { total, withPath: completed };
}

/** 一次性取多个包的资料数（列表页避免 N+1）。 */
export async function countMaterialsByPackIds(packIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (packIds.length === 0) return map;
  const grouped = await prisma.topic_pack_materials.groupBy({
    by: ['packId'],
    where: { packId: { in: packIds } },
    _count: { _all: true },
  });
  for (const row of grouped) {
    map.set(row.packId, row._count?._all ?? 0);
  }
  return map;
}

/** 按 materialId 反查所属专题包 ID（跨目录授权读取用）。 */
export async function findPackIdsByMaterialId(materialId: string): Promise<string[]> {
  const rows = await prisma.topic_pack_materials.findMany({
    where: { materialId },
    select: { packId: true },
    take: 5,
  });
  return rows.map((row) => row.packId);
}

/** 判断学习者是否已有绑定到某专题包的目标对话。 */
export async function hasUserGoalConversationForPack(userId: string, packId: string): Promise<boolean> {
  const row = await prisma.goal_conversations.findFirst({
    where: { userId, topicPackId: packId },
    select: { id: true },
  });
  return Boolean(row);
}
