-- CreateTable
CREATE TABLE "agent_call_logs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sourceEntry" TEXT NOT NULL DEFAULT 'platform',
    "traceId" TEXT,
    "callerAgent" TEXT,
    "userRole" TEXT NOT NULL DEFAULT 'user',
    "input" TEXT,
    "output" TEXT,
    "success" BOOLEAN NOT NULL DEFAULT false,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "tokensUsed" INTEGER,
    "error" TEXT,
    "errorCode" TEXT,
    "calledAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" TEXT,
    "executionLayer" TEXT,
    "actorType" TEXT,
    "actorId" TEXT,
    "parentExecutionId" TEXT,
    "rootExecutionId" TEXT,
    "promptCallId" TEXT,
    "providerId" TEXT,
    "providerType" TEXT,
    "routeSource" TEXT,
    "model" TEXT,
    "statusCode" INTEGER,
    "attemptCount" INTEGER,
    "maxAttempts" INTEGER,
    "promptTokens" INTEGER,
    "completionTokens" INTEGER,
    "finishReason" TEXT,
    "completionId" TEXT,
    "errorCategory" TEXT,
    "triageCategory" TEXT,
    "triageSource" TEXT,
    "triageAt" DATETIME,
    "sessionId" TEXT
);

-- CreateTable
CREATE TABLE "prompt_call_logs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "systemPromptVersion" INTEGER,
    "systemPromptVariant" TEXT,
    "systemPromptHash" TEXT NOT NULL,
    "userPayload" TEXT NOT NULL,
    "rawModelOutput" TEXT,
    "extractedJson" TEXT,
    "normalizedOutput" TEXT,
    "success" BOOLEAN NOT NULL DEFAULT false,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "promptDrift" BOOLEAN NOT NULL DEFAULT false,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "tokenUsage" TEXT,
    "routingContextHash" TEXT,
    "pathId" TEXT,
    "userId" TEXT,
    "sessionId" TEXT,
    "conversationId" TEXT,
    "traceId" TEXT,
    "parentExecutionId" TEXT,
    "promptAttemptCount" INTEGER NOT NULL DEFAULT 1,
    "llmRequestCount" INTEGER NOT NULL DEFAULT 0,
    "finalLlmRequestId" TEXT,
    "failureStage" TEXT,
    "attemptTrace" TEXT,
    "providerId" TEXT,
    "model" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "llm_execution_attempts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "llmRequestId" TEXT NOT NULL,
    "parentExecutionId" TEXT,
    "promptCallId" TEXT,
    "rootExecutionId" TEXT,
    "traceId" TEXT,
    "userId" TEXT,
    "sessionId" TEXT,
    "sourceEntry" TEXT NOT NULL DEFAULT 'platform',
    "promptAttemptNo" INTEGER NOT NULL DEFAULT 1,
    "transportAttemptNo" INTEGER NOT NULL,
    "maxAttempts" INTEGER NOT NULL,
    "providerId" TEXT,
    "providerType" TEXT,
    "routeSource" TEXT,
    "requestedModel" TEXT,
    "resolvedModel" TEXT,
    "responseModel" TEXT,
    "endpointHost" TEXT,
    "success" BOOLEAN NOT NULL DEFAULT false,
    "retryable" BOOLEAN,
    "willRetry" BOOLEAN NOT NULL DEFAULT false,
    "statusCode" INTEGER,
    "errorCategory" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "startedAt" DATETIME NOT NULL,
    "completedAt" DATETIME NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "backoffMs" INTEGER,
    "retryAfterMs" INTEGER,
    "configuredTimeoutMs" INTEGER,
    "effectiveTimeoutMs" INTEGER,
    "promptTokens" INTEGER,
    "completionTokens" INTEGER,
    "totalTokens" INTEGER,
    "finishReason" TEXT,
    "completionId" TEXT,
    "providerRequestId" TEXT,
    "messageCount" INTEGER,
    "requestBytes" INTEGER,
    "responseBytes" INTEGER,
    "ttftMs" INTEGER,
    "promptCacheHitTokens" INTEGER,
    "promptCacheMissTokens" INTEGER,
    "expiresAt" DATETIME NOT NULL,
    "metadata" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "agent_call_logs_agentId_calledAt_idx" ON "agent_call_logs"("agentId", "calledAt");

-- CreateIndex
CREATE INDEX "agent_call_logs_calledAt_idx" ON "agent_call_logs"("calledAt");

-- CreateIndex
CREATE INDEX "agent_call_logs_success_idx" ON "agent_call_logs"("success");

-- CreateIndex
CREATE INDEX "agent_call_logs_traceId_idx" ON "agent_call_logs"("traceId");

-- CreateIndex
CREATE INDEX "agent_call_logs_sourceEntry_idx" ON "agent_call_logs"("sourceEntry");

-- CreateIndex
CREATE INDEX "agent_call_logs_userId_idx" ON "agent_call_logs"("userId");

-- CreateIndex
CREATE INDEX "agent_call_logs_agentId_idx" ON "agent_call_logs"("agentId");

-- CreateIndex
CREATE INDEX "agent_call_logs_sessionId_calledAt_idx" ON "agent_call_logs"("sessionId", "calledAt");

-- CreateIndex
CREATE INDEX "agent_call_logs_parentExecutionId_calledAt_idx" ON "agent_call_logs"("parentExecutionId", "calledAt");

-- CreateIndex
CREATE INDEX "agent_call_logs_promptCallId_calledAt_idx" ON "agent_call_logs"("promptCallId", "calledAt");

-- CreateIndex
CREATE INDEX "agent_call_logs_executionLayer_calledAt_idx" ON "agent_call_logs"("executionLayer", "calledAt");

-- CreateIndex
CREATE INDEX "agent_call_logs_calledAt_success_idx" ON "agent_call_logs"("calledAt", "success");

-- CreateIndex
CREATE INDEX "agent_call_logs_executionLayer_success_idx" ON "agent_call_logs"("executionLayer", "success");

-- CreateIndex
CREATE INDEX "agent_call_logs_sourceEntry_success_idx" ON "agent_call_logs"("sourceEntry", "success");

-- CreateIndex
CREATE INDEX "agent_call_logs_providerId_calledAt_idx" ON "agent_call_logs"("providerId", "calledAt");

-- CreateIndex
CREATE INDEX "agent_call_logs_calledAt_agentId_sourceEntry_success_idx" ON "agent_call_logs"("calledAt", "agentId", "sourceEntry", "success");

-- CreateIndex
CREATE INDEX "agent_call_logs_calledAt_executionLayer_tokensUsed_success_idx" ON "agent_call_logs"("calledAt", "executionLayer", "tokensUsed", "success");

-- CreateIndex
CREATE INDEX "agent_call_logs_userId_success_executionLayer_idx" ON "agent_call_logs"("userId", "success", "executionLayer");

-- CreateIndex
CREATE INDEX "agent_call_logs_agentId_success_durationMs_calledAt_idx" ON "agent_call_logs"("agentId", "success", "durationMs", "calledAt");

-- CreateIndex
CREATE INDEX "prompt_call_logs_agentId_createdAt_idx" ON "prompt_call_logs"("agentId", "createdAt");

-- CreateIndex
CREATE INDEX "prompt_call_logs_createdAt_idx" ON "prompt_call_logs"("createdAt");

-- CreateIndex
CREATE INDEX "prompt_call_logs_agentId_createdAt_success_durationMs_idx" ON "prompt_call_logs"("agentId", "createdAt", "success", "durationMs");

-- CreateIndex
CREATE INDEX "prompt_call_logs_pathId_idx" ON "prompt_call_logs"("pathId");

-- CreateIndex
CREATE INDEX "prompt_call_logs_userId_idx" ON "prompt_call_logs"("userId");

-- CreateIndex
CREATE INDEX "prompt_call_logs_sessionId_createdAt_idx" ON "prompt_call_logs"("sessionId", "createdAt");

-- CreateIndex
CREATE INDEX "prompt_call_logs_traceId_idx" ON "prompt_call_logs"("traceId");

-- CreateIndex
CREATE INDEX "prompt_call_logs_parentExecutionId_idx" ON "prompt_call_logs"("parentExecutionId");

-- CreateIndex
CREATE INDEX "prompt_call_logs_finalLlmRequestId_idx" ON "prompt_call_logs"("finalLlmRequestId");

-- CreateIndex
CREATE INDEX "llm_execution_attempts_startedAt_id_idx" ON "llm_execution_attempts"("startedAt", "id");

-- CreateIndex
CREATE INDEX "llm_execution_attempts_traceId_startedAt_idx" ON "llm_execution_attempts"("traceId", "startedAt");

-- CreateIndex
CREATE INDEX "llm_execution_attempts_parentExecutionId_startedAt_idx" ON "llm_execution_attempts"("parentExecutionId", "startedAt");

-- CreateIndex
CREATE INDEX "llm_execution_attempts_promptCallId_promptAttemptNo_transportAttemptNo_idx" ON "llm_execution_attempts"("promptCallId", "promptAttemptNo", "transportAttemptNo");

-- CreateIndex
CREATE INDEX "llm_execution_attempts_providerId_resolvedModel_startedAt_idx" ON "llm_execution_attempts"("providerId", "resolvedModel", "startedAt");

-- CreateIndex
CREATE INDEX "llm_execution_attempts_rootExecutionId_startedAt_idx" ON "llm_execution_attempts"("rootExecutionId", "startedAt");

-- CreateIndex
CREATE INDEX "llm_execution_attempts_userId_startedAt_idx" ON "llm_execution_attempts"("userId", "startedAt");

-- CreateIndex
CREATE INDEX "llm_execution_attempts_sessionId_startedAt_idx" ON "llm_execution_attempts"("sessionId", "startedAt");

-- CreateIndex
CREATE INDEX "llm_execution_attempts_errorCategory_startedAt_idx" ON "llm_execution_attempts"("errorCategory", "startedAt");

-- CreateIndex
CREATE INDEX "llm_execution_attempts_success_errorCategory_startedAt_idx" ON "llm_execution_attempts"("success", "errorCategory", "startedAt");

-- CreateIndex
CREATE INDEX "llm_execution_attempts_userId_startedAt_success_idx" ON "llm_execution_attempts"("userId", "startedAt", "success");

-- CreateIndex
CREATE UNIQUE INDEX "llm_execution_attempts_llmRequestId_transportAttemptNo_key" ON "llm_execution_attempts"("llmRequestId", "transportAttemptNo");

