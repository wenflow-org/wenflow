import systemPrisma from '../config/system-database';
import { getRequestContext, runWithContext } from '../gateway/api-gateway/context';
import { getAgentOfSkill } from '../services/agents/agent-manifest.service';
import { logger } from '../utils/logger';
import { redactLogValue } from '../utils/secret-redaction';
import { telemetryWriter } from '../services/metrics/telemetry-writer.service';
import { SkillDefinition, SkillExecutionResult } from './protocol';
import type { SkillExecutionOptions } from './protocol';
import {
  buildSkillContextEnvelope,
  normalizeContextEnvelope,
} from './context-envelope';
import {
  createRuntimeRetryBudget,
  getEffectiveLogicalRetryLimit
} from '../services/agents/reliability-settings.service';
import { getSkillReliabilityProfile } from '../config/skill-reliability-profiles';
import { isUpstreamFailureCategory } from '../gateway/api-gateway/upstream-failure';
import {
  ToolApprovalRequiredError,
  isToolApprovalRequired,
  runAfterToolHooks,
  runBeforeToolHooks,
  runErrorToolHooks,
  type ToolExecutionInfo,
} from './tool-execution-hooks';

/**
 * Skill handler 函数类型：输入形状由各 handler 自行声明，统一入口只要求可调用。
 * bivarianceHack 允许具体入参的 handler 赋给该类型（与 skills/index.ts 同口径）。
 */
export type SkillHandler = {
  bivarianceHack(input: unknown): Promise<unknown>;
}['bivarianceHack'];

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function errorField(error: unknown, key: string): unknown {
  return asRecord(error)[key];
}

function errorStringField(error: unknown, key: string): string | undefined {
  const value = errorField(error, key);
  return typeof value === 'string' ? value : undefined;
}

function normalizeSkillId(definition: SkillDefinition | { id?: string; name?: string }): string {
  const rawId = definition.id || definition.name;
  if (!rawId) throw new Error('Skill definition is missing id or name');
  return rawId.replace(/^skill:/, '');
}

/**
 * 是否为「调用方主动取消」（HTTP 断开 / 前端切页 / withTimeoutSignal 超时取消）。
 * 这类错误不代表 Skill 逻辑失败，不应计入技能成功率，也不应触发重试。
 */
function isCallerAbort(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if (String(errorField(error, 'code') || '') === 'CALLER_ABORTED') return true;
  if (String(errorField(error, 'name') || '') === 'AbortError') return true;
  return /aborted by caller/i.test(String(errorField(error, 'message') || ''));
}

/**
 * 是否为**上游/基础设施类**失败（限流、上游 HTTP、网络、上游超时）。
 * 与 {@link isCallerAbort} 同口径：这类错误不代表 Skill 逻辑失败，不应计入技能成功率——
 * 否则一次上游故障（含 #177 的「目录外模型无可用渠道」）会把整列 skill 打成 0 失败，
 * 污染健康度面板。类别集合复用网关既有的「上游不稳定」判定（upstream-failure），
 * 不再维护第二份清单；网关终止错误 `RETRY_BUDGET_EXHAUSTED` 会继承最后一次真实失败的
 * category，故本判定同样覆盖它。认证/配额/协议/配置类失败仍照常计入。
 */
function isUpstreamFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return isUpstreamFailureCategory(errorField(error, 'category') as Parameters<typeof isUpstreamFailureCategory>[0]);
}

function summarizeSkillPayload(value: unknown, depth = 0): unknown {
  if (depth > 3) return '[max-depth]';
  if (value == null) return value;
  if (typeof value === 'string') {
    return value.length > 160 ? `${value.slice(0, 160)}...` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return {
      count: value.length,
      sample: value.slice(0, 2).map((item) => summarizeSkillPayload(item, depth + 1)),
    };
  }
  if (typeof value === 'object') {
    // 深度预算：depth>=2 的对象不再展开键名树（10×10×10 会展开出数百键），
    // 仅保留对象形状摘要，防巨型日志
    if (depth >= 2) return '[max-depth]';
    const entries = Object.entries(value)
      .slice(0, 10)
      .map(([key, item]) => [key, summarizeSkillPayload(item, depth + 1)]);
    return Object.fromEntries(entries);
  }
  return String(value);
}

function summarizeSkillLogPayload(
  skillId: string,
  value: unknown,
  direction: 'input' | 'output'
): unknown {
  const record = asRecord(value);
  if (skillId === 'mcp-tool') {
    if (direction === 'input') {
      return {
        toolId: typeof record.toolId === 'string' ? record.toolId : null,
        params: '[REDACTED]'
      };
    }
    const result = record.result;
    return {
      toolId: typeof record.toolId === 'string' ? record.toolId : null,
      source: typeof record.source === 'string' ? record.source : null,
      resultType: result === null ? 'null' : Array.isArray(result) ? 'array' : typeof result
    };
  }
  return redactLogValue(summarizeSkillPayload(value));
}

function normalizeHandlerResult(result: unknown, durationMs: number): SkillExecutionResult {
  const candidate = asRecord(result);
  if (result && typeof result === 'object' && typeof candidate.success === 'boolean') {
    if (!candidate.success) {
      const error = candidate.error;
      const errorRecord = asRecord(error);
      return {
        success: false,
        error: typeof error === 'object' && error
          ? {
              code: String(errorRecord.code || 'SKILL_EXECUTION_FAILED'),
              message: String(errorRecord.message || 'Skill execution failed'),
              details: errorRecord.details,
            }
          : {
              code: 'SKILL_EXECUTION_FAILED',
              message: typeof error === 'string' ? error : 'Skill execution failed',
            },
        duration: durationMs,
      };
    }

    if (Object.prototype.hasOwnProperty.call(candidate, 'output')) {
      // quality 是 canonical 降级标记；cached 为兼容派生字段，双向桥接
      const quality = (candidate.quality ?? (candidate.cached === true ? 'fallback' : undefined)) as SkillExecutionResult['quality'];
      const cached = candidate.cached ?? (quality === 'fallback' || quality === 'failed' ? true : undefined);
      return {
        success: true,
        output: candidate.output,
        duration: durationMs,
        cached: cached as boolean | undefined,
        runtimeEnvelope: candidate.runtimeEnvelope as SkillExecutionResult['runtimeEnvelope'],
        quality,
        ...(candidate.debug !== undefined ? { debug: candidate.debug as SkillExecutionResult['debug'] } : {}),
      };
    }
  }

  return {
    success: true,
    output: result,
    duration: durationMs,
  };
}

function resolveExecutionUserId(
  input: unknown,
  inheritedUserId?: string,
  explicitContextEnvelope?: unknown
): string | undefined {
  if (inheritedUserId) return inheritedUserId;
  const explicitUserId = normalizeContextEnvelope(explicitContextEnvelope)?.principal?.userId;
  if (explicitUserId) return explicitUserId;
  const record = asRecord(input);
  const nestedInput = asRecord(record.input);
  const candidates = [
    asRecord(record.context).userId,
    asRecord(nestedInput.context).userId,
    asRecord(record.pluginContext).userId,
    asRecord(record.metadata).userId,
    asRecord(nestedInput.metadata).userId,
    record.userId,
  ];
  const found = candidates.find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  return found?.trim();
}

export async function executeSkillHandler(
  definition: SkillDefinition | { id?: string; name?: string },
  input: unknown,
  handler: SkillHandler,
  options: SkillExecutionOptions = {}
): Promise<SkillExecutionResult> {
  const skillId = normalizeSkillId(definition);
  const startedAt = Date.now();
  const parentContext = getRequestContext();
  // 调用方已取消：立即短路，不进入 handler / 重试 / 统计。
  // 否则「取消 → 外层重试 → 每次立即失败」会产生 CALLER_ABORTED 风暴并污染技能成功率（QA skill 调查 P3）。
  const entryAbortSignal = options.abortSignal || parentContext.abortSignal;
  if (entryAbortSignal?.aborted) {
    throw Object.assign(new Error('Skill execution aborted by caller'), {
      code: 'CALLER_ABORTED',
    });
  }
  const executionLogId = `acl_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const parentAgent = getAgentOfSkill(`skill:${skillId}`)?.id;
  const userId = resolveExecutionUserId(input, parentContext.userId, options.contextEnvelope);
  const inheritedRetryBudget = parentContext.retryBudget;
  const baseRetryBudget = inheritedRetryBudget || await createRuntimeRetryBudget();
  // 技能级可靠性预算（2026-12-01）：KC 映射/开场这类 enrichment 不再继承平台的 5 次上游重试，
  // 避免一次上游抖动被放大成 20+ 分钟。只向下收敛，显式配置更小时以更小者为准。
  const reliabilityProfile = getSkillReliabilityProfile(skillId);
  const retryBudget = reliabilityProfile
    ? {
        ...baseRetryBudget,
        limits: {
          maxUpstreamAttempts: Math.min(
            baseRetryBudget.limits.maxUpstreamAttempts,
            reliabilityProfile.maxUpstreamAttempts ?? baseRetryBudget.limits.maxUpstreamAttempts
          ),
          maxTransportRetries: Math.min(
            baseRetryBudget.limits.maxTransportRetries,
            reliabilityProfile.maxTransportRetries ?? baseRetryBudget.limits.maxTransportRetries
          ),
          maxLogicalRetries: Math.min(
            baseRetryBudget.limits.maxLogicalRetries,
            reliabilityProfile.maxLogicalRetries ?? baseRetryBudget.limits.maxLogicalRetries
          )
        },
        // 计数仍与父预算共享，避免嵌套调用各算各的
        used: baseRetryBudget.used
      }
    : baseRetryBudget;
  const logicalRetryLimit = await getEffectiveLogicalRetryLimit(
    skillId,
    retryBudget.limits.maxLogicalRetries
  );
  const agentId = parentContext.agentId || parentAgent;
  // #185：交接边的 callerAgent = **当前执行所在的 agent 边界**，不是 skill 的静态归属，
  // 也不是上层写进来的「运行来源」。
  //   - 上层已用 runInAgentScope 进入某 agent 边界（教学链、仿真链…）→ 以该 agent 为准：
  //     教学链调用 profile 阶段的 profile-learning-predict 记 teaching-agent，而不是它的静态 owner
  //     profile-agent（归属扁平化会写出 profile-agent -> skill:profile-learning-predict 这种假边）。
  //   - 没有边界时 retreat 到该 skill 的归属 agent（顶层直接调用，归属即调用方）。
  //   - autopilot / blackbox 的 'simulation-agent'、batch-experiment 的任务名、acp-context 的
  //     X-Caller-Agent 是「本次运行从哪来」，不再冒充调用方（否则 simulation-agent 会盖住整条
  //     真实教学链，实测写出 simulation-agent -> teaching-wrapup 幽灵边），改为落到
  //     rootCallerAgent 保留追溯；无归属的 handler-only/aux skill 则记为「调用方未知」(null)。
  const callerAgent = parentContext.agentScope || parentAgent;
  const rootCallerAgent = parentContext.rootCallerAgent || parentContext.callerAgent || callerAgent;
  const agentScope = parentContext.agentScope || parentAgent;
  const parentExecutionId = parentContext.executionLogId;
  const rootExecutionId = parentContext.rootExecutionId || parentContext.executionLogId || executionLogId;
  const contextEnvelope = buildSkillContextEnvelope({
    parent: { ...parentContext, userId },
    input,
    explicit: options.contextEnvelope,
    skillId,
    agentId,
    callerAgent,
    executionLogId,
    parentExecutionId,
    rootExecutionId,
    retryBudget,
  });
  const executionContext = {
    ...parentContext,
    userId,
    agentId,
    callerAgent,
    agentScope,
    rootCallerAgent,
    skillId,
    executionLogId,
    parentExecutionId,
    rootExecutionId,
    retryBudget,
    logicalRetryLimit,
    sessionId: parentContext.sessionId || contextEnvelope.session?.sessionId,
    conversationId: parentContext.conversationId || contextEnvelope.session?.conversationId,
    pathId: parentContext.pathId || contextEnvelope.session?.pathId,
    taskId: parentContext.taskId || contextEnvelope.session?.taskId,
    locale: contextEnvelope.locale,
    contextEnvelope,
    // 调用方显式取消信号优先于请求级信号（如 withTimeoutSignal 的超时取消）
    abortSignal: options.abortSignal || parentContext.abortSignal,
  };

  return runWithContext(executionContext, async () => {
    logger.debug('[skill-executor] 开始执行', {
      skillId,
      inputSummary: summarizeSkillLogPayload(skillId, input, 'input') as string,
    });

    try {
      // 用户侧 Skill 启停闸门已于 2026-12-08 撤销：`user_skill_configs` 无任何写入路径
      // （原 /api/user/skills 已下线），行永不存在 → 每次执行都白查一次主库。
      // 表随 schema 清理轮迁移摘除。

      // 工具执行闸门（2026-10-21）：审批命中而未带 approved 时拒绝执行。
      // 默认审批名单为空 → 与改造前完全一致。
      if (isToolApprovalRequired(skillId) && options.approved !== true) {
        throw new ToolApprovalRequiredError(skillId);
      }

      const hookInfo: ToolExecutionInfo = {
        skillId,
        userId,
        executionLogId,
        sessionId: executionContext.sessionId,
        input,
        inputSummary: summarizeSkillLogPayload(skillId, input, 'input') as string,
      };
      const veto = await runBeforeToolHooks(hookInfo);
      if (veto) {
        throw Object.assign(new Error(veto.message), {
          code: veto.code,
          status: veto.status,
          details: veto.details,
        });
      }

      const rawResult = options.timeout && options.timeout > 0
        ? await withSkillTimeout(handler(input), options.timeout, skillId)
        : await handler(input);
      const durationMs = Date.now() - startedAt;
      const result = normalizeHandlerResult(rawResult, durationMs);

      if (!result.success) {
        // 结构化失败：调用方可按业务语义降级（如把错误回灌给模型/换备用工具）。
        if (options.allowStructuredFailure === true) {
          await recordSkillStats(skillId, false, durationMs);
          await runAfterToolHooks(hookInfo, result);
          return result;
        }
        throw Object.assign(new Error(result.error?.message || `Skill ${skillId} execution failed`), {
          code: result.error?.code,
          details: result.error?.details,
        });
      }

      await runAfterToolHooks(hookInfo, result);

      await recordSkillStats(skillId, true, durationMs);
      void recordSkillSpan(
        executionLogId,
        skillId,
        executionContext,
        parentContext.skillId,
        input,
        result.output,
        durationMs,
        true,
        undefined,
        undefined
      );

      logger.info('[skill-executor] 执行完成', {
        skillId,
        durationMs,
        outputSummary: summarizeSkillLogPayload(skillId, result.output, 'output'),
      });

      return result;
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      if (error && typeof error === 'object') {
        (error as { skillDurationMs?: number }).skillDurationMs = durationMs;
      }
      // 调用方取消 / 上游基础设施故障不算技能失败：仍记 span 供观测，但不计入 successRate，
      // 否则客户端超时/切页、单次上游 5xx（含无可用渠道的目录外模型）会把技能成功率拉低
      // （QA skill 调查 P3 / #177 健康度面板污染）。
      if (!isCallerAbort(error) && !isUpstreamFailure(error)) {
        await recordSkillStats(skillId, false, durationMs);
      }
      void recordSkillSpan(
        executionLogId,
        skillId,
        executionContext,
        parentContext.skillId,
        input,
        null,
        durationMs,
        false,
        skillId === 'mcp-tool'
          ? String(errorField(error, 'code') || 'MCP_TOOL_EXECUTION_FAILED')
          : String(errorField(error, 'message') || String(error)),
        errorStringField(error, 'code'),
        errorStringField(error, 'category')
      );
      logger.error('[skill-executor] 执行失败', {
        skillId,
        durationMs,
        error: skillId === 'mcp-tool'
          ? String(errorField(error, 'code') || 'MCP_TOOL_EXECUTION_FAILED')
          : String(errorField(error, 'message') || String(error)),
      });
      await runErrorToolHooks({
        skillId,
        userId,
        executionLogId,
        sessionId: executionContext.sessionId,
        input,
      }, error);
      throw error;
    }
  });
}

/**
 * 工具执行硬超时（2026-10-21）：`SkillExecutionOptions.timeout` 此前从未被读取。
 * 超时抛 `SKILL_TIMEOUT`，与调用方取消（CALLER_ABORTED）区分开：前者计入失败率，
 * 后者不计。
 */
function withSkillTimeout<T>(promise: Promise<T>, timeoutMs: number, skillId: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Object.assign(new Error(`Skill ${skillId} exceeded ${timeoutMs}ms timeout`), {
        code: 'SKILL_TIMEOUT',
        status: 504,
      }));
    }, timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}

async function recordSkillStats(skillId: string, success: boolean, durationMs: number): Promise<void> {
  try {
    const current = await systemPrisma.skill_registrations.findUnique({
      where: { name: skillId },
      select: { callCount: true, successRate: true }
    });

    if (!current) return;

    const nextCallCount = current.callCount + 1;
    const previousSuccesses = current.successRate * current.callCount;
    const nextSuccessRate = (previousSuccesses + (success ? 1 : 0)) / nextCallCount;

    await systemPrisma.skill_registrations.update({
      where: { name: skillId },
      data: {
        callCount: nextCallCount,
        successRate: nextSuccessRate,
        updatedAt: new Date()
      }
    });
  } catch (error) {
    logger.warn('[skill-executor] 更新 Skill 统计失败', {
      skillId,
      success,
      durationMs,
      error: errorStringField(error, 'message') || String(error)
    });
  }
}

async function recordSkillSpan(
  executionLogId: string,
  skillId: string,
  ctx: ReturnType<typeof getRequestContext>,
  parentSkillId: string | undefined,
  input: unknown,
  output: unknown,
  durationMs: number,
  success: boolean,
  errorMessage?: string,
  errorCode?: string,
  errorCategory?: string
): Promise<void> {
  try {
    const inputStr = JSON.stringify(summarizeSkillLogPayload(skillId, input, 'input')).slice(0, 1000);
    const outputStr = output === undefined || output === null
      ? null
      : JSON.stringify(summarizeSkillLogPayload(skillId, output, 'output')).slice(0, 1000);
    await telemetryWriter.createAgentCall({
      id: executionLogId,
      agentId: `skill:${skillId}`,
      userId: ctx.userId || 'system',
      sourceEntry: ctx.sourceEntry || 'platform',
      traceId: ctx.traceId || null,
      callerAgent: ctx.callerAgent || null,
      userRole: ctx.userRole || 'user',
      input: inputStr,
      output: outputStr,
      success,
      durationMs,
      error: success ? null : (errorMessage || 'SKILL_EXECUTION_FAILED'),
      errorCode: success ? null : (errorCode || 'SKILL_EXECUTION_FAILED'),
      // #177：skill 层行也带上真实失败类别（网关错误对象自带 category）——成功率口径据此判上游失败，
      // 不再靠 errorCode 猜；旧行无 category 时口径按 code 回退（见 skill-runtime-contract.service）。
      errorCategory: success ? null : (errorCategory || null),
      executionLayer: 'skill',
      actorType: 'skill',
      actorId: skillId,
      parentExecutionId: ctx.parentExecutionId || null,
      rootExecutionId: ctx.rootExecutionId || executionLogId,
      metadata: JSON.stringify({
        layer: 'skill-executor',
        skillId,
        parentSkillId: parentSkillId || null,
        actorType: 'skill',
        actorId: skillId,
        contextEnvelopeVersion: ctx.contextEnvelope?.schemaVersion || null,
        sessionId: ctx.sessionId || ctx.contextEnvelope?.session?.sessionId || null,
        conversationId: ctx.conversationId || ctx.contextEnvelope?.session?.conversationId || null,
        pathId: ctx.pathId || ctx.contextEnvelope?.session?.pathId || null,
        taskId: ctx.taskId || ctx.contextEnvelope?.session?.taskId || null,
        language: ctx.contextEnvelope?.locale?.language || null,
        timeZone: ctx.contextEnvelope?.locale?.timeZone || null,
        experimentId: ctx.experimentId || null,
        runId: ctx.runId || null,
        // #185：运行来源（autopilot / blackbox / 客户端）不再写进 callerAgent（那是交接边口径），
        // 保留在 metadata 供追溯，避免「运行来源」信息丢失。
        rootCallerAgent: ctx.rootCallerAgent || null,
      }),
    });
  } catch {
    // 调试日志失败不影响主流程。
  }
}
