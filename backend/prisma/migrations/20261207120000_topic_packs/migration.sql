-- 开放专题包（Open Topic Pack，2026-12-07）：B 端「运营中心 → 专题与资料」。
--
-- 设计：资料本体不进 DB——沿用现网文件系统资料管线（services/materials/material-store.ts，
-- 归属键决定目录），专题资料落 `topic-<packId>` 归属目录；本迁移只建两张索引表：
--   topic_packs            — 专题声明与边界（名称/受众/覆盖/排除/状态/入口口令）
--   topic_pack_materials   — 资料索引（materialId 指向文件记录，带来源与内容哈希供 diff 重扫）
-- 另给 goal_conversations 增 topicPackId：会话归属专题，用于按专题聚合会话数与成本。

CREATE TABLE "topic_packs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "audience" TEXT,
    "scopeInclude" TEXT,
    "scopeExclude" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "accessCodeHash" TEXT,
    "entryEnabled" BOOLEAN NOT NULL DEFAULT false,
    "lastSyncedAt" DATETIME,
    "createdBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "topic_packs_slug_key" ON "topic_packs"("slug");
CREATE INDEX "topic_packs_status_updatedAt_idx" ON "topic_packs"("status", "updatedAt");

CREATE TABLE "topic_pack_materials" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "packId" TEXT NOT NULL,
    "materialId" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "sourceRef" TEXT,
    "contentHash" TEXT,
    "ordinal" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "topic_pack_materials_packId_fkey" FOREIGN KEY ("packId") REFERENCES "topic_packs" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "topic_pack_materials_packId_materialId_key" ON "topic_pack_materials"("packId", "materialId");
CREATE INDEX "topic_pack_materials_packId_ordinal_idx" ON "topic_pack_materials"("packId", "ordinal");
CREATE INDEX "topic_pack_materials_sourceKind_idx" ON "topic_pack_materials"("sourceKind");

-- 会话归属专题（可空：普通会话与存量会话不受影响）。
ALTER TABLE "goal_conversations" ADD COLUMN "topicPackId" TEXT;
CREATE INDEX "goal_conversations_topicPackId_idx" ON "goal_conversations"("topicPackId");
