-- 该表此前由 degradation-telemetry.ts 惰性建表（可能已存在于存量库），这里补迁移并归一索引名。
-- CreateTable
DROP INDEX IF EXISTS "idx_degradation_events_source_at";
DROP INDEX IF EXISTS "idx_degradation_events_category";
CREATE TABLE IF NOT EXISTS "degradation_events" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "source" TEXT NOT NULL,
    "faultCategory" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "impactedDimensions" TEXT,
    "mitigationApplied" TEXT,
    "rootCauseMessage" TEXT,
    "at" TEXT NOT NULL,
    "createdAt" BIGINT NOT NULL
);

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
CREATE TABLE "new_goal_scheduling_ledger" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "goalId" TEXT,
    "date" TEXT NOT NULL,
    "budgetMinutes" INTEGER NOT NULL DEFAULT 30,
    "consumedMinutes" REAL NOT NULL DEFAULT 0,
    "plannedTasks" TEXT,
    "loadAvg" REAL,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_goal_scheduling_ledger" ("budgetMinutes", "consumedMinutes", "createdAt", "date", "goalId", "id", "loadAvg", "plannedTasks", "status", "updatedAt", "userId") SELECT "budgetMinutes", "consumedMinutes", "createdAt", "date", "goalId", "id", "loadAvg", "plannedTasks", "status", "updatedAt", "userId" FROM "goal_scheduling_ledger";
DROP TABLE "goal_scheduling_ledger";
ALTER TABLE "new_goal_scheduling_ledger" RENAME TO "goal_scheduling_ledger";
CREATE INDEX "goal_scheduling_ledger_userId_date_idx" ON "goal_scheduling_ledger"("userId", "date");
CREATE UNIQUE INDEX "goal_scheduling_ledger_userId_goalId_date_key" ON "goal_scheduling_ledger"("userId", "goalId", "date");
CREATE TABLE "new_learning_goals" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "pathId" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "plannedMinutesPerDay" INTEGER,
    "cognitiveBandwidth" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "learning_goals_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_learning_goals" ("cognitiveBandwidth", "createdAt", "description", "id", "pathId", "plannedMinutesPerDay", "priority", "status", "title", "updatedAt", "userId") SELECT "cognitiveBandwidth", "createdAt", "description", "id", "pathId", "plannedMinutesPerDay", "priority", "status", "title", "updatedAt", "userId" FROM "learning_goals";
DROP TABLE "learning_goals";
ALTER TABLE "new_learning_goals" RENAME TO "learning_goals";
CREATE INDEX "learning_goals_userId_status_idx" ON "learning_goals"("userId", "status");
CREATE TABLE "new_teaching_message_operations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'processing',
    "resultJson" TEXT,
    "revision" INTEGER,
    "errorCode" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "teaching_message_operations_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "teaching_sessions" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_teaching_message_operations" ("createdAt", "errorCode", "id", "idempotencyKey", "kind", "requestHash", "resultJson", "revision", "sessionId", "status", "updatedAt") SELECT "createdAt", "errorCode", "id", "idempotencyKey", "kind", "requestHash", "resultJson", "revision", "sessionId", "status", "updatedAt" FROM "teaching_message_operations";
DROP TABLE "teaching_message_operations";
ALTER TABLE "new_teaching_message_operations" RENAME TO "teaching_message_operations";
CREATE INDEX "teaching_message_operations_status_updatedAt_idx" ON "teaching_message_operations"("status", "updatedAt");
CREATE UNIQUE INDEX "teaching_message_operations_sessionId_idempotencyKey_key" ON "teaching_message_operations"("sessionId", "idempotencyKey");
CREATE TABLE "new_teaching_sessions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "learningPathId" TEXT,
    "milestoneId" TEXT,
    "subject" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "taskType" TEXT NOT NULL DEFAULT 'practice',
    "mode" TEXT NOT NULL DEFAULT 'tutor',
    "status" TEXT NOT NULL DEFAULT 'active',
    "messages" TEXT,
    "knowledgeState" TEXT,
    "teachingState" TEXT,
    "wrapup" TEXT,
    "advisory" TEXT,
    "startTime" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endTime" DATETIME,
    "duration" INTEGER,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "openKey" TEXT,
    "operationId" TEXT,
    "operationKind" TEXT,
    "operationLeaseExpiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "teaching_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_teaching_sessions" ("advisory", "createdAt", "duration", "endTime", "id", "knowledgeState", "learningPathId", "messages", "milestoneId", "mode", "openKey", "operationId", "operationKind", "operationLeaseExpiresAt", "revision", "startTime", "status", "subject", "taskId", "taskType", "teachingState", "topic", "updatedAt", "userId", "wrapup") SELECT "advisory", "createdAt", "duration", "endTime", "id", "knowledgeState", "learningPathId", "messages", "milestoneId", "mode", "openKey", "operationId", "operationKind", "operationLeaseExpiresAt", "revision", "startTime", "status", "subject", "taskId", "taskType", "teachingState", "topic", "updatedAt", "userId", "wrapup" FROM "teaching_sessions";
DROP TABLE "teaching_sessions";
ALTER TABLE "new_teaching_sessions" RENAME TO "teaching_sessions";
CREATE UNIQUE INDEX "teaching_sessions_openKey_key" ON "teaching_sessions"("openKey");
CREATE INDEX "teaching_sessions_userId_taskId_status_idx" ON "teaching_sessions"("userId", "taskId", "status");
CREATE INDEX "teaching_sessions_status_updatedAt_idx" ON "teaching_sessions"("status", "updatedAt");
CREATE INDEX "teaching_sessions_operationLeaseExpiresAt_idx" ON "teaching_sessions"("operationLeaseExpiresAt");
CREATE INDEX "teaching_sessions_status_idx" ON "teaching_sessions"("status");
CREATE INDEX "teaching_sessions_taskId_idx" ON "teaching_sessions"("taskId");
CREATE INDEX "teaching_sessions_userId_idx" ON "teaching_sessions"("userId");
CREATE INDEX "teaching_sessions_userId_createdAt_idx" ON "teaching_sessions"("userId", "createdAt");
CREATE INDEX "teaching_sessions_startTime_idx" ON "teaching_sessions"("startTime");
CREATE INDEX "teaching_sessions_learningPathId_idx" ON "teaching_sessions"("learningPathId");
CREATE TABLE "new_user_api_configs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "endpoint" TEXT,
    "apiKey" TEXT,
    "chatModel" TEXT,
    "reasoningModel" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "user_api_configs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_user_api_configs" ("apiKey", "chatModel", "createdAt", "enabled", "endpoint", "id", "reasoningModel", "updatedAt", "userId") SELECT "apiKey", "chatModel", "createdAt", "enabled", "endpoint", "id", "reasoningModel", "updatedAt", "userId" FROM "user_api_configs";
DROP TABLE "user_api_configs";
ALTER TABLE "new_user_api_configs" RENAME TO "user_api_configs";
CREATE UNIQUE INDEX "user_api_configs_userId_key" ON "user_api_configs"("userId");
CREATE TABLE "new_virtual_operation_receipts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'processing',
    "resultJson" TEXT,
    "errorJson" TEXT,
    "contextJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "completedAt" DATETIME
);
INSERT INTO "new_virtual_operation_receipts" ("completedAt", "contextJson", "createdAt", "errorJson", "id", "kind", "requestHash", "requestKey", "resultJson", "scope", "scopeId", "status", "updatedAt") SELECT "completedAt", "contextJson", "createdAt", "errorJson", "id", "kind", "requestHash", "requestKey", "resultJson", "scope", "scopeId", "status", "updatedAt" FROM "virtual_operation_receipts";
DROP TABLE "virtual_operation_receipts";
ALTER TABLE "new_virtual_operation_receipts" RENAME TO "virtual_operation_receipts";
CREATE INDEX "virtual_operation_receipts_scope_scopeId_kind_status_idx" ON "virtual_operation_receipts"("scope", "scopeId", "kind", "status");
CREATE INDEX "virtual_operation_receipts_status_updatedAt_idx" ON "virtual_operation_receipts"("status", "updatedAt");
CREATE UNIQUE INDEX "virtual_operation_receipts_scope_scopeId_kind_requestKey_key" ON "virtual_operation_receipts"("scope", "scopeId", "kind", "requestKey");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "degradation_events_source_createdAt_idx" ON "degradation_events"("source", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "degradation_events_faultCategory_idx" ON "degradation_events"("faultCategory");

-- CreateIndex
CREATE INDEX "domain_event_outbox_scheduledAt_idx" ON "domain_event_outbox"("scheduledAt");

-- CreateIndex
CREATE INDEX "user_sessions_expiresAt_revokedAt_idx" ON "user_sessions"("expiresAt", "revokedAt");

-- CreateIndex
CREATE INDEX "virtual_sessions_updatedAt_idx" ON "virtual_sessions"("updatedAt");

