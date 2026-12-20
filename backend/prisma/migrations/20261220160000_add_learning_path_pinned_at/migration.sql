-- 路径卡片用户级操作（2026-12-20）：置顶时间。NULL = 未置顶；归档路径由用户/管理员置 archived 时清空。
-- 仅新增可空列 + 普通索引，SQLite 就地 ALTER（无需整表重建）；Postgres 方言对应 TIMESTAMP(3)。
ALTER TABLE "learning_paths" ADD COLUMN "pinnedAt" DATETIME;

CREATE INDEX "learning_paths_userId_pinnedAt_idx" ON "learning_paths"("userId", "pinnedAt");
