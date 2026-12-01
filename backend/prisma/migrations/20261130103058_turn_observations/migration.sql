-- 回合观测旁路表（2026-11-30 teaching-observer shadow 双写）：每回合至多一行，
-- (sessionId, revision) 唯一——观测器按 revision 幂等落库，重放/重试不重复写。
-- 不写 teachingState：那是整包 JSON + operationId 门禁（TeachingSessionRepository.commitTurnState），
-- 迟到的异步写会与下一回合提交互相覆盖；独立表只追加，随会话级联删除。
-- CreateTable
CREATE TABLE "turn_observations" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "sessionId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "payload" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "turn_observations_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "teaching_sessions" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "turn_observations_sessionId_createdAt_idx" ON "turn_observations"("sessionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "turn_observations_sessionId_revision_key" ON "turn_observations"("sessionId", "revision");
