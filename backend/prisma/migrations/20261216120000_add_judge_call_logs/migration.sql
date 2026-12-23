-- 统一判定层调用留痕（2026-12-16）：judge_call_logs。
--
-- Judge Gateway 每次实际尝试（attempts 非空）落一行元信息：
-- judgeId / mode / ok / reason / provider / model / latencyMs / attempts / errorMessage / 归属键。
-- 不存输入原文与模型全文；写库失败仅 debug，不影响主链；测试环境默认关闭。
CREATE TABLE "judge_call_logs" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "judgeId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "provider" TEXT,
    "model" TEXT,
    "latencyMs" INTEGER NOT NULL DEFAULT 0,
    "attempts" TEXT,
    "errorMessage" TEXT,
    "sessionId" TEXT,
    "userId" TEXT,
    "pathId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "judge_call_logs_judgeId_createdAt_idx" ON "judge_call_logs"("judgeId", "createdAt");
CREATE INDEX "judge_call_logs_ok_createdAt_idx" ON "judge_call_logs"("ok", "createdAt");
CREATE INDEX "judge_call_logs_createdAt_idx" ON "judge_call_logs"("createdAt");
CREATE INDEX "judge_call_logs_sessionId_createdAt_idx" ON "judge_call_logs"("sessionId", "createdAt");
