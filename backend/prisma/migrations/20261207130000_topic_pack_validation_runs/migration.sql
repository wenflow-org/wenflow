-- 开放专题包 · 三期：验课运行表（2026-12-07）。
--
-- 一次验课 = 1 个专题包 + N 个虚拟学习者画像（默认 2，取不同 goalType）。
-- 只记结论与归属：路径/教学正文仍在 learning_paths / virtual_sessions；
-- 成本仍在 agent_call_logs。resultsJson / summaryJson 是每次运行的快照，供抽屉直接展示。

CREATE TABLE "topic_pack_validation_runs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "packId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "requestedBy" TEXT,
    "personaCount" INTEGER NOT NULL DEFAULT 2,
    "profileIds" TEXT,
    "resultsJson" TEXT,
    "summaryJson" TEXT,
    "error" TEXT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "topic_pack_validation_runs_packId_fkey" FOREIGN KEY ("packId") REFERENCES "topic_packs" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "topic_pack_validation_runs_packId_startedAt_idx" ON "topic_pack_validation_runs"("packId", "startedAt");
CREATE INDEX "topic_pack_validation_runs_status_startedAt_idx" ON "topic_pack_validation_runs"("status", "startedAt");
