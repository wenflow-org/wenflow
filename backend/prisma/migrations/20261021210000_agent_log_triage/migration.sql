-- 决策模型日志分诊兜底列（2026-10-21，T5 补测 PASS 后落地）
-- errorCategory 为空的失败行由 log-triage.service 按签名批量过 jev，
-- triageCategory 记细分根因（GatewayFailureCategory 词表），triageSource 记产出通道，
-- triageAt 记写入时间。可空列，SQLite 加列零回表。

ALTER TABLE `agent_call_logs` ADD COLUMN `triageCategory` TEXT;
ALTER TABLE `agent_call_logs` ADD COLUMN `triageSource` TEXT;
ALTER TABLE `agent_call_logs` ADD COLUMN `triageAt` DATETIME;
