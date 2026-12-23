-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_agent_contracts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "description" TEXT,
    "schemaVersion" TEXT NOT NULL DEFAULT 'v3',
    "source" TEXT NOT NULL DEFAULT 'code',
    "managedByCode" BOOLEAN NOT NULL DEFAULT true,
    "metadata" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_agent_contracts" ("agentId", "createdAt", "description", "displayName", "id", "managedByCode", "metadata", "schemaVersion", "source", "stage", "updatedAt") SELECT "agentId", "createdAt", "description", "displayName", "id", "managedByCode", "metadata", "schemaVersion", "source", "stage", "updatedAt" FROM "agent_contracts";
DROP TABLE "agent_contracts";
ALTER TABLE "new_agent_contracts" RENAME TO "agent_contracts";
CREATE UNIQUE INDEX "agent_contracts_agentId_key" ON "agent_contracts"("agentId");
CREATE INDEX "agent_contracts_stage_idx" ON "agent_contracts"("stage");
CREATE TABLE "new_agent_field_routings" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "render" TEXT NOT NULL DEFAULT 'visible',
    "handoff" TEXT,
    "internalFlag" BOOLEAN NOT NULL DEFAULT false,
    "accumulate" BOOLEAN NOT NULL DEFAULT false,
    "visibilityPreset" TEXT,
    "ordering" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT,
    "source" TEXT NOT NULL DEFAULT 'code',
    "managedByCode" BOOLEAN NOT NULL DEFAULT true,
    "systemLocked" BOOLEAN NOT NULL DEFAULT false,
    "structureLocked" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_agent_field_routings" ("accumulate", "agentId", "createdAt", "fieldId", "handoff", "id", "internalFlag", "managedByCode", "notes", "ordering", "render", "source", "structureLocked", "systemLocked", "updatedAt", "visibilityPreset") SELECT "accumulate", "agentId", "createdAt", "fieldId", "handoff", "id", "internalFlag", "managedByCode", "notes", "ordering", "render", "source", "structureLocked", "systemLocked", "updatedAt", "visibilityPreset" FROM "agent_field_routings";
DROP TABLE "agent_field_routings";
ALTER TABLE "new_agent_field_routings" RENAME TO "agent_field_routings";
CREATE INDEX "agent_field_routings_agentId_idx" ON "agent_field_routings"("agentId");
CREATE INDEX "agent_field_routings_fieldId_idx" ON "agent_field_routings"("fieldId");
CREATE UNIQUE INDEX "agent_field_routings_agentId_fieldId_key" ON "agent_field_routings"("agentId", "fieldId");
CREATE TABLE "new_agent_prompts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "systemPrompt" TEXT NOT NULL,
    "coreHash" TEXT,
    "coreVersion" INTEGER,
    "temperature" REAL,
    "maxTokens" INTEGER,
    "model" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "variant" TEXT,
    "trafficWeight" INTEGER,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "metadata" TEXT,
    "useCount" INTEGER NOT NULL DEFAULT 0,
    "avgLatency" REAL,
    "successRate" REAL,
    "publishedAt" DATETIME
);
INSERT INTO "new_agent_prompts" ("agentId", "avgLatency", "coreHash", "coreVersion", "createdAt", "createdBy", "description", "id", "maxTokens", "metadata", "model", "name", "publishedAt", "status", "successRate", "systemPrompt", "temperature", "trafficWeight", "updatedAt", "useCount", "variant", "version") SELECT "agentId", "avgLatency", "coreHash", "coreVersion", "createdAt", "createdBy", "description", "id", "maxTokens", "metadata", "model", "name", "publishedAt", "status", "successRate", "systemPrompt", "temperature", "trafficWeight", "updatedAt", "useCount", "variant", "version" FROM "agent_prompts";
DROP TABLE "agent_prompts";
ALTER TABLE "new_agent_prompts" RENAME TO "agent_prompts";
CREATE INDEX "agent_prompts_agentId_idx" ON "agent_prompts"("agentId");
CREATE INDEX "agent_prompts_status_idx" ON "agent_prompts"("status");
CREATE UNIQUE INDEX "agent_prompts_agentId_version_key" ON "agent_prompts"("agentId", "version");
CREATE TABLE "new_agent_registrations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "category" TEXT,
    "description" TEXT,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "config" TEXT,
    "inputSchema" TEXT,
    "outputSchema" TEXT,
    "capabilities" TEXT,
    "subscribes" TEXT,
    "publishes" TEXT,
    "callCount" INTEGER NOT NULL DEFAULT 0,
    "successRate" REAL NOT NULL DEFAULT 1.0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "endpoint" TEXT
);
INSERT INTO "new_agent_registrations" ("callCount", "capabilities", "category", "config", "createdAt", "description", "endpoint", "id", "inputSchema", "name", "outputSchema", "publishes", "subscribes", "successRate", "type", "updatedAt", "version") SELECT "callCount", "capabilities", "category", "config", "createdAt", "description", "endpoint", "id", "inputSchema", "name", "outputSchema", "publishes", "subscribes", "successRate", "type", "updatedAt", "version" FROM "agent_registrations";
DROP TABLE "agent_registrations";
ALTER TABLE "new_agent_registrations" RENAME TO "agent_registrations";
CREATE UNIQUE INDEX "agent_registrations_name_key" ON "agent_registrations"("name");
CREATE TABLE "new_field_definitions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "fieldId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "promptRole" TEXT NOT NULL,
    "valueType" TEXT NOT NULL DEFAULT 'string',
    "snakeName" TEXT,
    "camelName" TEXT,
    "pathInRawOutput" TEXT,
    "persistKey" TEXT,
    "description" TEXT,
    "enumValues" TEXT,
    "schemaVersion" TEXT NOT NULL DEFAULT 'v3',
    "source" TEXT NOT NULL DEFAULT 'code',
    "managedByCode" BOOLEAN NOT NULL DEFAULT true,
    "systemLocked" BOOLEAN NOT NULL DEFAULT false,
    "structureLocked" BOOLEAN NOT NULL DEFAULT false,
    "bindings" TEXT,
    "metadata" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_field_definitions" ("bindings", "camelName", "createdAt", "description", "enumValues", "fieldId", "id", "managedByCode", "metadata", "pathInRawOutput", "persistKey", "promptRole", "schemaVersion", "snakeName", "source", "stage", "structureLocked", "systemLocked", "updatedAt", "valueType") SELECT "bindings", "camelName", "createdAt", "description", "enumValues", "fieldId", "id", "managedByCode", "metadata", "pathInRawOutput", "persistKey", "promptRole", "schemaVersion", "snakeName", "source", "stage", "structureLocked", "systemLocked", "updatedAt", "valueType" FROM "field_definitions";
DROP TABLE "field_definitions";
ALTER TABLE "new_field_definitions" RENAME TO "field_definitions";
CREATE INDEX "field_definitions_stage_idx" ON "field_definitions"("stage");
CREATE INDEX "field_definitions_promptRole_idx" ON "field_definitions"("promptRole");
CREATE UNIQUE INDEX "field_definitions_stage_fieldId_key" ON "field_definitions"("stage", "fieldId");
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
    "updatedAt" DATETIME NOT NULL,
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
INSERT INTO "new_platform_api_configs" ("adminAccessMode", "adminAllowedIps", "allowPrivateNetwork", "apiKey", "apiUrl", "availableModels", "chatModels", "connectionStatus", "createdAt", "defaultEvaluationModel", "defaultMaxTokens", "defaultModel", "defaultReasoningEffort", "defaultReasoningModel", "defaultResponseFormat", "defaultTemperature", "defaultThinkingMode", "id", "lastCheckedAt", "lightEndpoint", "lightModels", "privateNetworkHosts", "reasoningEndpoint", "reasoningModels", "updatedAt") SELECT "adminAccessMode", "adminAllowedIps", "allowPrivateNetwork", "apiKey", "apiUrl", "availableModels", "chatModels", "connectionStatus", "createdAt", "defaultEvaluationModel", "defaultMaxTokens", "defaultModel", "defaultReasoningEffort", "defaultReasoningModel", "defaultResponseFormat", "defaultTemperature", "defaultThinkingMode", "id", "lastCheckedAt", "lightEndpoint", "lightModels", "privateNetworkHosts", "reasoningEndpoint", "reasoningModels", "updatedAt" FROM "platform_api_configs";
DROP TABLE "platform_api_configs";
ALTER TABLE "new_platform_api_configs" RENAME TO "platform_api_configs";
CREATE TABLE "new_prompt_eval_cases" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "messagesJson" TEXT NOT NULL,
    "previousStateJson" TEXT,
    "expectationsJson" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_prompt_eval_cases" ("agentId", "caseId", "createdAt", "createdBy", "description", "enabled", "expectationsJson", "id", "messagesJson", "name", "previousStateJson", "updatedAt") SELECT "agentId", "caseId", "createdAt", "createdBy", "description", "enabled", "expectationsJson", "id", "messagesJson", "name", "previousStateJson", "updatedAt" FROM "prompt_eval_cases";
DROP TABLE "prompt_eval_cases";
ALTER TABLE "new_prompt_eval_cases" RENAME TO "prompt_eval_cases";
CREATE INDEX "prompt_eval_cases_agentId_idx" ON "prompt_eval_cases"("agentId");
CREATE UNIQUE INDEX "prompt_eval_cases_agentId_caseId_key" ON "prompt_eval_cases"("agentId", "caseId");
CREATE TABLE "new_skill_registrations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "category" TEXT,
    "description" TEXT,
    "inputSchema" TEXT,
    "outputSchema" TEXT,
    "endpoint" TEXT,
    "callCount" INTEGER NOT NULL DEFAULT 0,
    "successRate" REAL NOT NULL DEFAULT 1.0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_skill_registrations" ("callCount", "category", "createdAt", "description", "endpoint", "id", "inputSchema", "name", "outputSchema", "successRate", "updatedAt", "version") SELECT "callCount", "category", "createdAt", "description", "endpoint", "id", "inputSchema", "name", "outputSchema", "successRate", "updatedAt", "version" FROM "skill_registrations";
DROP TABLE "skill_registrations";
ALTER TABLE "new_skill_registrations" RENAME TO "skill_registrations";
CREATE UNIQUE INDEX "skill_registrations_name_key" ON "skill_registrations"("name");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

