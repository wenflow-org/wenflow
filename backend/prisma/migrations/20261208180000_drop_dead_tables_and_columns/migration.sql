-- 僵尸表/僵尸列清理（2026-12-08）：全部条目在现网与本地库均为「零行 / 零非默认值」，
-- 且代码侧已无任何读写方（逐条证据见下）。SQL 由 `prisma migrate diff` 生成，
-- 未手改语义（SQLite 删列需重建整表，故 learning_metrics / memory_traces / subtasks 走 RedefineTables）。
--
-- 1) user_skill_configs（整表）：2026-12-08 下线用户侧 Skill 启停面后，
--    route/service/executor 闸门全部删除，只剩退役清理的 deleteMany；
--    历史写入端（POST /api/user/skills 自定义 Skill）早已删除。count = 0。
-- 2) memory_traces.decayFactor：默认 0.5，代码零读写（FSRS 调度改走 dueAt/fsrs* 列）。
--    count(decayFactor != 0.5) = 0。
-- 3) learning_metrics.depth_score：代码零读写（深度指标口径合并进 lss/ktl/lf/lsb 与 dki/mki/ski）。
--    count(depth_score != 0) = 0。
-- 4) subtasks.usersId（含到 users 的外键与 users.subtasks 反向关系）：生产创建路径只写 userId，
--    该列恒 null（count(usersId IS NOT NULL) = 0）；服务层注释与旧口径修复均记录过这一点。
--
-- 保留未删：memory_traces.intervalFactor —— 它仍被 LearnerKnowledgeMemoryService 读取
--   （fragile 判定 `intervalFactor > 4`），删列需先改判定逻辑，另批处理。
-- 回滚：本迁移不可逆（被删数据全为零值/零行）；如需恢复结构，按 schema 反向重建列并回填默认值。

-- DropIndex
DROP INDEX "user_skill_configs_userId_skillName_key";

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "user_skill_configs";
PRAGMA foreign_keys=on;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_learning_metrics" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sourceKey" TEXT,
    "userId" TEXT NOT NULL,
    "pathId" TEXT,
    "taskId" TEXT,
    "metricType" TEXT NOT NULL,
    "value" REAL NOT NULL,
    "lss" REAL DEFAULT 0,
    "ktl" REAL DEFAULT 0,
    "lf" REAL DEFAULT 0,
    "lsb" REAL DEFAULT 0,
    "metadata" TEXT,
    "committed" BOOLEAN NOT NULL DEFAULT false,
    "synthetic" BOOLEAN NOT NULL DEFAULT false,
    "metricVersion" TEXT,
    "recordedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "calculatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ktlCurrent" REAL DEFAULT 0,
    "lfCurrent" REAL DEFAULT 0,
    "lsbCurrent" REAL DEFAULT 0,
    "lssCurrent" REAL DEFAULT 0,
    "lssHistory" TEXT,
    "dki" REAL DEFAULT 0,
    "mki" REAL DEFAULT 0,
    "ski" REAL DEFAULT 0,
    CONSTRAINT "learning_metrics_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_learning_metrics" ("calculatedAt", "committed", "dki", "id", "ktl", "ktlCurrent", "lf", "lfCurrent", "lsb", "lsbCurrent", "lss", "lssCurrent", "lssHistory", "metadata", "metricType", "metricVersion", "mki", "pathId", "recordedAt", "ski", "sourceKey", "synthetic", "taskId", "userId", "value") SELECT "calculatedAt", "committed", "dki", "id", "ktl", "ktlCurrent", "lf", "lfCurrent", "lsb", "lsbCurrent", "lss", "lssCurrent", "lssHistory", "metadata", "metricType", "metricVersion", "mki", "pathId", "recordedAt", "ski", "sourceKey", "synthetic", "taskId", "userId", "value" FROM "learning_metrics";
DROP TABLE "learning_metrics";
ALTER TABLE "new_learning_metrics" RENAME TO "learning_metrics";
CREATE UNIQUE INDEX "learning_metrics_sourceKey_key" ON "learning_metrics"("sourceKey");
CREATE INDEX "learning_metrics_userId_calculatedAt_idx" ON "learning_metrics"("userId", "calculatedAt");
CREATE INDEX "learning_metrics_userId_committed_calculatedAt_idx" ON "learning_metrics"("userId", "committed", "calculatedAt");
CREATE TABLE "new_memory_traces" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "conceptKey" TEXT NOT NULL,
    "conceptId" TEXT,
    "label" TEXT,
    "masteryScore" REAL NOT NULL DEFAULT 0.5,
    "stability" TEXT NOT NULL DEFAULT 'developing',
    "lastSeenAt" DATETIME,
    "extractionCount" INTEGER NOT NULL DEFAULT 0,
    "intervalFactor" REAL NOT NULL DEFAULT 1,
    "source" TEXT,
    "dueAt" DATETIME,
    "fsrsStability" REAL,
    "fsrsDifficulty" REAL,
    "fsrsLapses" INTEGER,
    "fsrsReps" INTEGER,
    "ktMasteryEma" REAL,
    "ktEvidence" TEXT,
    "pathId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_memory_traces" ("conceptId", "conceptKey", "createdAt", "dueAt", "extractionCount", "fsrsDifficulty", "fsrsLapses", "fsrsReps", "fsrsStability", "id", "intervalFactor", "ktEvidence", "ktMasteryEma", "label", "lastSeenAt", "masteryScore", "pathId", "source", "stability", "updatedAt", "userId") SELECT "conceptId", "conceptKey", "createdAt", "dueAt", "extractionCount", "fsrsDifficulty", "fsrsLapses", "fsrsReps", "fsrsStability", "id", "intervalFactor", "ktEvidence", "ktMasteryEma", "label", "lastSeenAt", "masteryScore", "pathId", "source", "stability", "updatedAt", "userId" FROM "memory_traces";
DROP TABLE "memory_traces";
ALTER TABLE "new_memory_traces" RENAME TO "memory_traces";
CREATE INDEX "memory_traces_userId_lastSeenAt_idx" ON "memory_traces"("userId", "lastSeenAt");
CREATE INDEX "memory_traces_userId_stability_idx" ON "memory_traces"("userId", "stability");
CREATE INDEX "memory_traces_userId_dueAt_idx" ON "memory_traces"("userId", "dueAt");
CREATE INDEX "memory_traces_userId_pathId_idx" ON "memory_traces"("userId", "pathId");
CREATE INDEX "memory_traces_userId_conceptId_idx" ON "memory_traces"("userId", "conceptId");
CREATE UNIQUE INDEX "memory_traces_userId_conceptKey_key" ON "memory_traces"("userId", "conceptKey");
CREATE TABLE "new_subtasks" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "milestoneId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "taskType" TEXT NOT NULL DEFAULT 'practice',
    "estimatedMinutes" INTEGER NOT NULL DEFAULT 30,
    "acceptanceCriteria" TEXT,
    "order" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'todo',
    "completedAt" DATETIME,
    "rating" INTEGER,
    "feedback" TEXT,
    "cognitiveLoad" TEXT NOT NULL DEFAULT 'medium',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "annotationConfidence" REAL,
    "cognitiveLevel" TEXT,
    "coreConcept" TEXT,
    "displayLabel" TEXT,
    "knowledgeType" TEXT,
    "learningObjectives" TEXT,
    "transferable" BOOLEAN DEFAULT false,
    "linkedConceptId" TEXT,
    "linkedConceptName" TEXT,
    "conceptId" TEXT,
    CONSTRAINT "subtasks_milestoneId_fkey" FOREIGN KEY ("milestoneId") REFERENCES "milestones" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_subtasks" ("acceptanceCriteria", "annotationConfidence", "cognitiveLevel", "cognitiveLoad", "completedAt", "conceptId", "coreConcept", "createdAt", "description", "displayLabel", "estimatedMinutes", "feedback", "id", "knowledgeType", "learningObjectives", "linkedConceptId", "linkedConceptName", "milestoneId", "order", "rating", "status", "taskType", "title", "transferable", "updatedAt", "userId") SELECT "acceptanceCriteria", "annotationConfidence", "cognitiveLevel", "cognitiveLoad", "completedAt", "conceptId", "coreConcept", "createdAt", "description", "displayLabel", "estimatedMinutes", "feedback", "id", "knowledgeType", "learningObjectives", "linkedConceptId", "linkedConceptName", "milestoneId", "order", "rating", "status", "taskType", "title", "transferable", "updatedAt", "userId" FROM "subtasks";
DROP TABLE "subtasks";
ALTER TABLE "new_subtasks" RENAME TO "subtasks";
CREATE INDEX "subtasks_status_idx" ON "subtasks"("status");
CREATE INDEX "subtasks_userId_idx" ON "subtasks"("userId");
CREATE INDEX "subtasks_milestoneId_idx" ON "subtasks"("milestoneId");
CREATE INDEX "subtasks_knowledgeType_idx" ON "subtasks"("knowledgeType");
CREATE INDEX "subtasks_cognitiveLevel_idx" ON "subtasks"("cognitiveLevel");
CREATE INDEX "subtasks_status_completedAt_idx" ON "subtasks"("status", "completedAt");
CREATE INDEX "subtasks_conceptId_idx" ON "subtasks"("conceptId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

