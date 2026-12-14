-- Phase 2.4：重型后台任务队列（取代进程内存 runBackgroundTask / 裸 .catch()）
CREATE TABLE "background_jobs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobType" TEXT NOT NULL,
    "dedupeKey" TEXT,
    "payloadJson" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextRunAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" DATETIME,
    "heartbeatAt" DATETIME,
    "lockOwner" TEXT,
    "lastError" TEXT,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "background_jobs_dedupeKey_key" ON "background_jobs"("dedupeKey");
CREATE INDEX "background_jobs_status_nextRunAt_idx" ON "background_jobs"("status", "nextRunAt");
CREATE INDEX "background_jobs_jobType_status_nextRunAt_idx" ON "background_jobs"("jobType", "status", "nextRunAt");
CREATE INDEX "background_jobs_lockedUntil_idx" ON "background_jobs"("lockedUntil");
