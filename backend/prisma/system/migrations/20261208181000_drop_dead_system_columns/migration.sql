-- System 库僵尸列清理（2026-12-08）：两项均为「代码零读、只落默认值」，dev 库
-- 与现网均无任何非默认值行（count 见下）。SQL 由 `prisma migrate diff` 生成，未改语义。
--
-- 1) agent_lab_configs 的 model / temperature / maxTokens / baseURL / systemPrompt：
--    该表的**活体用途**只有 extraConfig（pathAgentInputConfig / simulationAgentConfig 的 JSON），
--    由 agentConfig.service 按 agentName upsert。上述 5 列自 Agent 配置迁到 skill_model_configs /
--    platform 路由后就无人读写（count(*) 行内无非默认值）。
--    保留 apiKey：`secrets:migrate`（migrate-database-secrets.ts）仍把它当作历史位置的密钥来源。
-- 2) skill_model_configs 的 temperature / maxTokens：
--    生成参数权威源是 prompts/*.md → agent_prompts ACTIVE；本表写路径只落 0.7 / 2000 默认值
--    （upsert create），运行时 resolveRoute / resolveLlmGenerationParams 不读；管理端参数已改走
--    paramOverrides（routes/admin/skill-model-configs.ts 对裸 temperature/maxTokens 直接忽略）。
--    count(temperature != 0.7) = 0、count(maxTokens != 2000) = 0。
--
-- 暂不动的两处（有活体消费方，需产品决策另批处理）：
--   - agent_model_configs 整表：已摘出路由解析链，但 admin 清单诊断仍 findMany/count 它，
--     `secrets:migrate` 也仍从中提取 apiKey；删表需先决定诊断字段去留。
--   - skill_model_configs.fallbackChain：2026-11-04 降级链下线时明确记录「DB 列保留（不删列）」。
--   - agent_lab_configs.apiKey：见上（密钥迁移来源）。

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_agent_lab_configs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentName" TEXT NOT NULL,
    "apiKey" TEXT,
    "extraConfig" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_agent_lab_configs" ("agentName", "apiKey", "createdAt", "extraConfig", "id", "updatedAt") SELECT "agentName", "apiKey", "createdAt", "extraConfig", "id", "updatedAt" FROM "agent_lab_configs";
DROP TABLE "agent_lab_configs";
ALTER TABLE "new_agent_lab_configs" RENAME TO "agent_lab_configs";
CREATE UNIQUE INDEX "agent_lab_configs_agentName_key" ON "agent_lab_configs"("agentName");
CREATE TABLE "new_skill_model_configs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "skillId" TEXT NOT NULL,
    "tier" TEXT NOT NULL DEFAULT 'chat',
    "model" TEXT,
    "thinkingMode" TEXT,
    "reasoningEffort" TEXT,
    "endpoint" TEXT,
    "apiKey" TEXT,
    "requestTimeoutMs" INTEGER,
    "maxLogicalRetries" INTEGER,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "paramOverrides" TEXT,
    "fallbackChain" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_skill_model_configs" ("apiKey", "createdAt", "enabled", "endpoint", "fallbackChain", "id", "maxLogicalRetries", "model", "paramOverrides", "reasoningEffort", "requestTimeoutMs", "skillId", "thinkingMode", "tier", "updatedAt") SELECT "apiKey", "createdAt", "enabled", "endpoint", "fallbackChain", "id", "maxLogicalRetries", "model", "paramOverrides", "reasoningEffort", "requestTimeoutMs", "skillId", "thinkingMode", "tier", "updatedAt" FROM "skill_model_configs";
DROP TABLE "skill_model_configs";
ALTER TABLE "new_skill_model_configs" RENAME TO "skill_model_configs";
CREATE UNIQUE INDEX "skill_model_configs_skillId_key" ON "skill_model_configs"("skillId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

