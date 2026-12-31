import { createHash } from 'crypto';
import systemPrisma from '../../config/system-database';
import { getAgentOfSkill, listAgentManifest } from '../../core/agent-manifest';
import { getAPIGateway } from '../../gateway/api-gateway';
import { resolveChatCompletionsUrl } from '../../gateway/api-gateway/chat-protocol-adapter';
import { isModelNotFoundError } from '../../gateway/api-gateway/provider-error-classifier';
import { safeHttpRequest } from '../../utils/safe-http';

export interface PreflightTargetResult {
  targetKey: string;
  endpoint: string;
  model: string;
  providerId: string;
  ok: boolean;
  statusCode: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  latencyMs: number;
  skillCount: number;
}

export interface PreflightSkillResult {
  skillId: string;
  agentId: string | null;
  model: string | null;
  endpoint: string | null;
  providerId: string | null;
  modelExplicit: boolean;
  ok: boolean;
  status: 'ok' | 'probe_failed' | 'config_error';
  errorCode: string | null;
  errorMessage: string | null;
  latencyMs: number | null;
}

export interface ModelPreflightReport {
  checkedAt: string;
  summary: {
    totalSkills: number;
    okSkills: number;
    failedSkills: number;
    uniqueTargets: number;
    totalDurationMs: number;
  };
  targets: PreflightTargetResult[];
  skills: PreflightSkillResult[];
}

export interface PreflightProbeInput {
  endpoint: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
}

export interface PreflightProbeOutput {
  ok: boolean;
  statusCode: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  latencyMs: number;
}

export interface ModelPreflightOptions {
  timeoutMs?: number;
  probeTarget?: (input: PreflightProbeInput) => Promise<PreflightProbeOutput>;
}

interface ProbeErrorBody {
  error?: { message?: string; code?: string; type?: string };
  message?: string;
}

function sanitizeMessage(raw: string, apiKey?: string): string {
  let msg = raw.trim();
  if (apiKey && apiKey.length >= 6) {
    msg = msg.split(apiKey).join('***');
  }
  return msg.length > 300 ? `${msg.slice(0, 300)}...` : msg;
}

function extractErrorMessage(data: unknown, status: number, statusText: string): string {
  if (data && typeof data === 'object') {
    const body = data as ProbeErrorBody;
    const candidate = body.error?.message ?? body.message;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  if (typeof data === 'string' && data.trim()) {
    return data.trim();
  }
  return `HTTP ${status}${statusText ? ` ${statusText}` : ''}`;
}

function classifyHttpErrorCode(status: number, message: string): string {
  if (isModelNotFoundError(status, message)) return 'MODEL_NOT_FOUND';
  if (status === 401 || status === 403) return 'AUTH_ERROR';
  if (status === 429) return 'RATE_LIMITED';
  return `HTTP_${status}`;
}

async function defaultProbeTarget(input: PreflightProbeInput): Promise<PreflightProbeOutput> {
  const startedAt = Date.now();
  try {
    const response = await safeHttpRequest<ProbeErrorBody | string | null>(input.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${input.apiKey}`,
      },
      body: {
        model: input.model,
        max_tokens: 1,
        temperature: 0,
        messages: [{ role: 'user', content: 'ping' }],
      },
      timeoutMs: input.timeoutMs,
    });
    const latencyMs = Date.now() - startedAt;
    if (response.status >= 200 && response.status < 300) {
      return {
        ok: true,
        statusCode: response.status,
        errorCode: null,
        errorMessage: null,
        latencyMs,
      };
    }
    const rawMessage = extractErrorMessage(response.data, response.status, response.statusText);
    const errorMessage = sanitizeMessage(rawMessage, input.apiKey);
    return {
      ok: false,
      statusCode: response.status,
      errorCode: classifyHttpErrorCode(response.status, rawMessage),
      errorMessage,
      latencyMs,
    };
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    const rawMessage = error instanceof Error ? error.message : String(error);
    const errorCode = /timeout|abort|超时/i.test(rawMessage) ? 'TIMEOUT' : 'NETWORK_ERROR';
    return {
      ok: false,
      statusCode: null,
      errorCode,
      errorMessage: sanitizeMessage(rawMessage, input.apiKey),
      latencyMs,
    };
  }
}

interface ResolvedSkillEntry {
  skillId: string;
  agentId: string | null;
  targetKey?: string;
  endpoint?: string;
  model?: string;
  providerId?: string;
  apiKey?: string;
  modelExplicit: boolean;
  configError?: string;
}

interface UniqueTargetEntry {
  targetKey: string;
  endpoint: string;
  model: string;
  providerId: string;
  apiKey: string;
  skillCount: number;
}

export async function runModelRegistryPreflight(
  options: ModelPreflightOptions = {},
): Promise<ModelPreflightReport> {
  const startedAt = Date.now();
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0
    ? options.timeoutMs
    : 20_000;
  const probeTarget = options.probeTarget ?? defaultProbeTarget;

  const skillMap = new Map<string, string | null>();
  for (const entry of listAgentManifest()) {
    if (entry.kind === 'skill') {
      skillMap.set(entry.id, getAgentOfSkill(entry.id)?.id ?? null);
    }
  }

  const dbSkills = await systemPrisma.skill_model_configs.findMany({
    where: { enabled: true },
    select: { skillId: true },
  });
  for (const row of dbSkills) {
    if (!skillMap.has(row.skillId)) {
      skillMap.set(row.skillId, getAgentOfSkill(row.skillId)?.id ?? null);
    }
  }

  const sortedSkills = Array.from(skillMap.entries()).sort(([a], [b]) => a.localeCompare(b));
  const gateway = getAPIGateway();

  const resolvedSkills: ResolvedSkillEntry[] = await Promise.all(
    sortedSkills.map(async ([skillId, agentId]) => {
      try {
        const route = await gateway.resolveRoute(
          { skillId, ...(agentId ? { agentId } : {}) },
          undefined,
        );
        const endpointRaw = String(route.endpoint ?? '').trim();
        const model = String(route.model ?? '').trim();
        const apiKey = String(route.apiKey ?? '').trim();
        if (!endpointRaw || !model || !apiKey) {
          const missing: string[] = [];
          if (!endpointRaw) missing.push('endpoint');
          if (!model) missing.push('model');
          if (!apiKey) missing.push('apiKey');
          return {
            skillId,
            agentId,
            model: model || null || undefined,
            endpoint: endpointRaw || undefined,
            providerId: route.providerId || undefined,
            modelExplicit: route.modelExplicit === true,
            configError: `缺少必要路由配置：${missing.join('、')}`,
          };
        }
        const endpoint = resolveChatCompletionsUrl(endpointRaw);
        const targetKey = createHash('sha256')
          .update(`${endpoint}||${model}||${apiKey}`)
          .digest('hex')
          .slice(0, 12);
        return {
          skillId,
          agentId,
          targetKey,
          endpoint,
          model,
          providerId: route.providerId,
          apiKey,
          modelExplicit: route.modelExplicit === true,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          skillId,
          agentId,
          modelExplicit: false,
          configError: sanitizeMessage(message),
        };
      }
    }),
  );

  // Deduplicate unique (endpoint, model, apiKey) targets in memory; apiKey is never serialized.
  const targetMap = new Map<string, UniqueTargetEntry>();
  for (const item of resolvedSkills) {
    if (!item.targetKey || !item.endpoint || !item.model || !item.apiKey) continue;
    const existing = targetMap.get(item.targetKey);
    if (existing) {
      existing.skillCount += 1;
      continue;
    }
    targetMap.set(item.targetKey, {
      targetKey: item.targetKey,
      endpoint: item.endpoint,
      model: item.model,
      providerId: item.providerId ?? 'unknown',
      apiKey: item.apiKey,
      skillCount: 1,
    });
  }

  const targetEntries = Array.from(targetMap.values());
  const probeResults = await Promise.all(
    targetEntries.map(async (target): Promise<PreflightTargetResult> => {
      const res = await probeTarget({
        endpoint: target.endpoint,
        model: target.model,
        apiKey: target.apiKey,
        timeoutMs,
      });
      return {
        targetKey: target.targetKey,
        endpoint: target.endpoint,
        model: target.model,
        providerId: target.providerId,
        ok: res.ok,
        statusCode: res.statusCode,
        errorCode: res.errorCode,
        errorMessage: res.errorMessage ? sanitizeMessage(res.errorMessage, target.apiKey) : null,
        latencyMs: res.latencyMs,
        skillCount: target.skillCount,
      };
    }),
  );

  const probeByKey = new Map(probeResults.map((r) => [r.targetKey, r]));
  const skills: PreflightSkillResult[] = resolvedSkills.map((item) => {
    if (item.configError || !item.targetKey) {
      return {
        skillId: item.skillId,
        agentId: item.agentId,
        model: item.model ?? null,
        endpoint: item.endpoint ?? null,
        providerId: item.providerId ?? null,
        modelExplicit: item.modelExplicit,
        ok: false,
        status: 'config_error',
        errorCode: 'ROUTE_CONFIG_ERROR',
        errorMessage: item.configError ?? '路由解析失败',
        latencyMs: null,
      };
    }
    const probe = probeByKey.get(item.targetKey)!;
    return {
      skillId: item.skillId,
      agentId: item.agentId,
      model: item.model ?? null,
      endpoint: item.endpoint ?? null,
      providerId: item.providerId ?? null,
      modelExplicit: item.modelExplicit,
      ok: probe.ok,
      status: probe.ok ? 'ok' : 'probe_failed',
      errorCode: probe.errorCode,
      errorMessage: probe.errorMessage,
      latencyMs: probe.latencyMs,
    };
  });

  const okSkills = skills.filter((s) => s.ok).length;
  return {
    checkedAt: new Date().toISOString(),
    summary: {
      totalSkills: skills.length,
      okSkills,
      failedSkills: skills.length - okSkills,
      uniqueTargets: probeResults.length,
      totalDurationMs: Date.now() - startedAt,
    },
    targets: probeResults,
    skills,
  };
}
