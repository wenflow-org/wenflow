-- 合并衔接（feat/open-topic-pack 合入 develop 的 2026-12-14 迁移之后）。
--
-- 20261214120000_schema_hygiene_updated_at_indexes 整表重建了 goal_conversations，
-- 而本分支早先（20261207120000）加的「方向归属」列 topicPackId 不在那份建表语句里——
-- 两条分支各自演进时互不知情。这里把列与索引按 schema.prisma 补回来。
--
-- 为什么用整表重建而不是 ADD COLUMN：这两条迁移有两种应用顺序——
--   先功能分支、后 develop（全新库按时间戳回放也属于这种）：重建之后列已经消失；
--   先 develop、后功能分支（已合入 develop 的环境再拉到本分支）：20261207120000
--   刚把列加回来。ADD COLUMN 在后一种顺序下会因重复列名失败，整表重建两种顺序都成立。
-- 代价：develop 那条重建已经丢掉的历史归属，这里救不回来——存量库需要在执行迁移前
-- 另行导出、执行后写回（本次合并在开发库上已照此处理）。

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_goal_conversations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "stage" TEXT NOT NULL DEFAULT 'initial',
    "description" TEXT,
    "messages" TEXT NOT NULL,
    "collectedData" TEXT,
    "materialIds" TEXT,
    "completedAt" DATETIME,
    "learningPathId" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "topicPackId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "goal_conversations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_goal_conversations" ("collectedData", "completedAt", "createdAt", "description", "id", "learningPathId", "materialIds", "messages", "revision", "stage", "status", "updatedAt", "userId") SELECT "collectedData", "completedAt", "createdAt", "description", "id", "learningPathId", "materialIds", "messages", "revision", "stage", "status", "updatedAt", "userId" FROM "goal_conversations";
DROP TABLE "goal_conversations";
ALTER TABLE "new_goal_conversations" RENAME TO "goal_conversations";
CREATE INDEX "goal_conversations_userId_status_idx" ON "goal_conversations"("userId", "status");
CREATE INDEX "goal_conversations_status_updatedAt_idx" ON "goal_conversations"("status", "updatedAt");
CREATE INDEX "goal_conversations_learningPathId_idx" ON "goal_conversations"("learningPathId");
CREATE INDEX "goal_conversations_topicPackId_idx" ON "goal_conversations"("topicPackId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
