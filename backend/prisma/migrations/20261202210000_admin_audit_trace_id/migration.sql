-- 操作审计关联执行日志：记录请求级 traceId（ACP 上下文 X-Trace-Id）
ALTER TABLE "admin_audit_logs" ADD COLUMN "traceId" TEXT;

CREATE INDEX "admin_audit_logs_traceId_idx" ON "admin_audit_logs"("traceId");