-- 课堂前置判定留痕（2026-12-09）：teaching-precheck 的影子期数据。
--
-- 动机：precheck 默认 shadow 模式 → resolveTeachingPrecheckForTurn 直接返回 null，
-- 判定结果此前只进进程内计数 + 日志（recordGateTelemetry 不落表），进程重启即归零。
-- 于是 turn-move 的 8 个 precheck 分支到底有没有触发过、触发率多少，没有任何可查证据。
--
-- 每回合至多一行，(sessionId, revision) 唯一——与 operationId 门禁的回合提交对齐，
-- 重放/重试不重复写；随会话级联删除。
--
-- precheck 为 null 的行也要记（skipped 说明原因：预筛未命中 / off / 未配置 / 超时 / 异常）：
-- 「没判定」本身是分布的一部分，只看判成功的行会把覆盖率算虚高。
CREATE TABLE "teaching_precheck_logs" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "sessionId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "mode" TEXT NOT NULL,
    "precheck" TEXT,
    "baseline" TEXT,
    "inputChars" INTEGER NOT NULL DEFAULT 0,
    "latencyMs" INTEGER,
    "skipped" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "teaching_precheck_logs_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "teaching_sessions" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "teaching_precheck_logs_sessionId_revision_key" ON "teaching_precheck_logs"("sessionId", "revision");
CREATE INDEX "teaching_precheck_logs_sessionId_createdAt_idx" ON "teaching_precheck_logs"("sessionId", "createdAt");
CREATE INDEX "teaching_precheck_logs_mode_createdAt_idx" ON "teaching_precheck_logs"("mode", "createdAt");
