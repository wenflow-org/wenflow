-- 抬升平台默认输出预算：2000/2048 → 64000（2026-12-09）。
--
-- 背景：网关在 executor 里把 `finish_reason=length` 从「当成功返回」改判为
-- `TRUNCATED_OUTPUT` 失败（截断的半个 JSON 流到业务层比直接失败更难排查）。
-- 改判之后，原先「看起来能跑」的小预算会变成整轮失败：
--   - 代码兜底（router.getFallbackConfig / getPlatformDefault）是 2000，
--   - 全新安装的 service 默认是 2048，
--   - 存量库里的持久化值实测也是 2048。
-- dev 库 4438 次成功调用中有 10 次踩到 finish_reason=length，其中 2000/2047/2048
-- 三档正是被这个量级的预算截断的。
--
-- 64000 与 prompts/core/*.yaml 里长产出技能声明值同档；真正上限仍由模型能力
-- `maxOutputTokens`（deepseek 131072 / agnes 65536）在 resolve-llm-call-params 里 clamp，
-- 所以抬这个值不会让上游收到越界请求。
--
-- 只抬不放：已经显式配成更大值（>64000）的库保持原样，不动运营的意图。
--
-- 回滚：UPDATE platform_api_configs SET defaultMaxTokens = 2048 WHERE defaultMaxTokens = 64000;
-- （无法区分原本是 2000 还是 2048，回滚统一落 2048，与历史 service 默认一致。）

-- SQLite 修改列默认值需重建表（ALTER TABLE 无法改 DEFAULT）。按 Prisma 的 12-step
-- 做法：建新表 → 搬数据 → 删旧表 → 改名 → 重建索引。platform_api_configs 无外键、无索引，
-- 结构如上一条 baseline 迁移所示。
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_platform_api_configs" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'platform',
    "apiUrl" TEXT,
    "apiKey" TEXT,
    "availableModels" TEXT,
    "defaultModel" TEXT,
    "defaultReasoningModel" TEXT,
    "defaultEvaluationModel" TEXT,
    "connectionStatus" TEXT NOT NULL DEFAULT 'unknown',
    "lastCheckedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "defaultTemperature" REAL NOT NULL DEFAULT 0.7,
    "defaultMaxTokens" INTEGER NOT NULL DEFAULT 64000,
    "defaultThinkingMode" TEXT DEFAULT 'default',
    "defaultReasoningEffort" TEXT DEFAULT 'default',
    "defaultResponseFormat" TEXT DEFAULT 'none',
    "reasoningEndpoint" TEXT,
    "lightEndpoint" TEXT,
    "chatModels" TEXT,
    "reasoningModels" TEXT,
    "lightModels" TEXT,
    "adminAccessMode" TEXT,
    "adminAllowedIps" TEXT,
    "allowPrivateNetwork" BOOLEAN,
    "privateNetworkHosts" TEXT
);

INSERT INTO "new_platform_api_configs" (
    "id", "apiUrl", "apiKey", "availableModels", "defaultModel", "defaultReasoningModel",
    "defaultEvaluationModel", "connectionStatus", "lastCheckedAt", "createdAt", "updatedAt",
    "defaultTemperature", "defaultMaxTokens", "defaultThinkingMode", "defaultReasoningEffort",
    "defaultResponseFormat", "reasoningEndpoint", "lightEndpoint", "chatModels", "reasoningModels",
    "lightModels", "adminAccessMode", "adminAllowedIps", "allowPrivateNetwork", "privateNetworkHosts"
)
SELECT
    "id", "apiUrl", "apiKey", "availableModels", "defaultModel", "defaultReasoningModel",
    "defaultEvaluationModel", "connectionStatus", "lastCheckedAt", "createdAt", "updatedAt",
    "defaultTemperature",
    -- 只抬不放：小于新兜底的抬到 64000，已更大的保持
    CASE WHEN "defaultMaxTokens" < 64000 THEN 64000 ELSE "defaultMaxTokens" END,
    "defaultThinkingMode", "defaultReasoningEffort",
    "defaultResponseFormat", "reasoningEndpoint", "lightEndpoint", "chatModels", "reasoningModels",
    "lightModels", "adminAccessMode", "adminAllowedIps", "allowPrivateNetwork", "privateNetworkHosts"
FROM "platform_api_configs";

DROP TABLE "platform_api_configs";
ALTER TABLE "new_platform_api_configs" RENAME TO "platform_api_configs";

PRAGMA foreign_keys=ON;
