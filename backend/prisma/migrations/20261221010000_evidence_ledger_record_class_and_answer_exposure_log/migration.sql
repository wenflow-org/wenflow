-- 证据账记录分类（C4）+ 答案暴露独立日志（C7），2026-12-21。
-- additive：recordClass 默认 'event'；transfer:evidence 等已知 evidence 类型回填为 'evidence'，
-- 旧对话派生/聚合类回填为 'artifact'；其余（task:completed/path:* 等状态迁移）保持 'event'。
ALTER TABLE "learner_evidence" ADD COLUMN "recordClass" TEXT NOT NULL DEFAULT 'event';

CREATE INDEX "learner_evidence_ledger_idx" ON "learner_evidence"("pathId", "recordClass", "evidenceType", "occurredAt");

UPDATE "learner_evidence" SET "recordClass" = 'evidence'
WHERE "evidenceType" IN ('transfer:evidence', 'anchor:result', 'checkpoint:result', 'retention:probe-result');

UPDATE "learner_evidence" SET "recordClass" = 'artifact'
WHERE "evidenceType" IN ('dialogueEvidence', 'session:outcome', 'dialogue-concepts-extracted', 'session-knowledge-distilled', 'lessonReport', 'wrapup', 'recentEvidence');

CREATE TABLE "answer_exposure_log" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "pathId" TEXT,
    "taskId" TEXT,
    "sessionId" TEXT NOT NULL,
    "messageId" INTEGER NOT NULL,
    "mode" TEXT NOT NULL,
    "decisionSource" TEXT NOT NULL,
    "cap" TEXT NOT NULL,
    "lexicalCap" TEXT NOT NULL,
    "semanticCap" TEXT,
    "semanticOk" BOOLEAN,
    "exposureUnavailable" BOOLEAN NOT NULL DEFAULT false,
    "payload" TEXT NOT NULL,
    "occurredAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "answer_exposure_log_eventId_key" ON "answer_exposure_log"("eventId");
CREATE UNIQUE INDEX "answer_exposure_log_sessionId_messageId_key" ON "answer_exposure_log"("sessionId", "messageId");
CREATE INDEX "answer_exposure_log_userId_pathId_occurredAt_idx" ON "answer_exposure_log"("userId", "pathId", "occurredAt");
CREATE INDEX "answer_exposure_log_sessionId_idx" ON "answer_exposure_log"("sessionId");
