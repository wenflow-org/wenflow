/**
 * 基础设施模型配置服务（embedding / rerank / decision）。
 *
 * 真源：`platform_settings.infraModels`（JSON，非密钥字段）+ `provider_secrets`（密钥密文）。
 * 环境变量只作首次部署与回落。运行时读取是同步的（`readBgeConfig`），因此这里维护一份
 * 进程内快照：启动时 `loadInfraModelConfig()` 水合，管理端保存后再水合一次。
 *
 * embedding/rerank 是平台必需基础设施；decision 是可选能力，缺失时调用方 fail-open。
 * 三者都按平台模型能力管理（provider/endpoint/key/model/timeout），不是独立插件流程。
 */
import systemPrisma from '../../config/system-database';
import { setRuntimeEmbeddingModelId } from '../../core/embedding-model';
import apiConfigService from '../platform/api-config.service';
import { logger } from '../../utils/logger';
import {
  INFRA_PROVIDER_IDS,
  INFRA_SETTING_KEY,
  decisionApiKeyEnv,
  defaultInfraModelsConfig,
  infraProviderSecretId,
  mergeInfraModelsConfig,
  migrateLegacyModelPool,
  resolveInfraEndpoint,
  toPersistedInfraModelsConfig,
  validateInfraModelsConfig,
  type InfraModelEntry,
  type InfraModelKind,
  type InfraModelsConfig,
} from './infra-config';
import {
  deleteProviderSecret,
  providerSecretSummary,
  resolveProviderApiKey,
  setProviderSecret,
} from '../security/provider-secrets.service';

export interface InfraModelRuntimeEntry extends InfraModelEntry {
  apiKey: string;
}

export interface InfraModelsRuntimeConfig {
  embedding: InfraModelRuntimeEntry;
  rerank: InfraModelRuntimeEntry;
  decision: InfraModelRuntimeEntry;
  required: boolean;
  source: 'db' | 'env';
}

export interface InfraModelView extends InfraModelEntry {
  kind: InfraModelKind;
  /** decision 恒为 false：它是可选能力，缺失不触发健康告警。 */
  required: boolean;
  configured: boolean;
  configSource: 'db' | 'env';
  keySource: 'db' | 'env' | 'inherit' | 'platform' | 'none';
  keyHint: string | null;
}

export interface InfraModelsView {
  required: boolean;
  /** 平台通道地址：沿用连接时卡片用它展示「复用主通道」。 */
  platformBaseUrl: string;
  embedding: InfraModelView;
  rerank: InfraModelView;
  decision: InfraModelView;
  warnings: string[];
}

export interface InfraModelStatus {
  required: boolean;
  source: 'db' | 'env';
  embedding: { configured: boolean; model: string; endpoint: string };
  rerank: { configured: boolean; model: string; endpoint: string };
  decision: { configured: boolean; model: string; endpoint: string; provider: string };
}

export interface InfraModelsUpdateInput {
  embedding?: Partial<InfraModelEntry> & { apiKey?: string | null; clearKey?: boolean };
  rerank?: Partial<InfraModelEntry> & { apiKey?: string | null; clearKey?: boolean };
  decision?: Partial<InfraModelEntry> & { apiKey?: string | null; clearKey?: boolean };
  required?: boolean;
}

export class InfraConfigError extends Error {
  readonly status = 400;
  readonly code = 'INFRA_CONFIG_INVALID';

  constructor(message: string) {
    super(message);
    this.name = 'InfraConfigError';
  }
}

let runtimeCache: InfraModelsRuntimeConfig | null = null;
let lastConfigErrors: string[] = [];

function envKey(name: string): string {
  return String(process.env[name] || '').trim();
}

function buildRuntime(
  config: InfraModelsConfig,
  source: 'db' | 'env',
  embeddingKey: string,
  rerankKey: string,
  decisionKey: string,
): InfraModelsRuntimeConfig {
  return {
    embedding: { ...config.embedding, apiKey: embeddingKey },
    rerank: { ...config.rerank, apiKey: rerankKey || embeddingKey },
    decision: { ...config.decision, apiKey: decisionKey },
    required: config.required,
    source,
  };
}

/** 自建 SystemOne 端点可以无鉴权；StartLux / embedding / rerank 仍要求 key。 */
function isConfigured(kind: InfraModelKind, entry: InfraModelRuntimeEntry): boolean {
  if (!entry.endpoint) return false;
  if (kind === 'decision') return entry.provider === 'custom' || Boolean(entry.apiKey);
  return Boolean(entry.apiKey);
}

function missingOf(runtime: InfraModelsRuntimeConfig): string[] {
  const missing: string[] = [];
  if (!isConfigured('embedding', runtime.embedding)) missing.push('embedding（向量化）');
  if (!isConfigured('rerank', runtime.rerank)) missing.push('rerank（重排）');
  return missing;
}

async function readStoredConfig(): Promise<{ config: InfraModelsConfig | null; errors: string[] }> {
  try {
    const row = await systemPrisma.platform_settings.findUnique({ where: { key: INFRA_SETTING_KEY } });
    if (!row?.value) return { config: null, errors: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      return { config: null, errors: ['存储的基础设施配置不是合法 JSON'] };
    }
    return {
      config: mergeInfraModelsConfig(
        defaultInfraModelsConfig(),
        /* 旧记录只有单个 model、没有 models 池：先补成「只配了一个模型」的池子再合并，
           否则默认配置里的 bge-m3 会被算进池子，凭空多出一个没配过的模型（2026-11-05）。 */
        migrateLegacyModelPool(parsed) as Parameters<typeof mergeInfraModelsConfig>[1],
      ),
      errors: [],
    };
  } catch (error) {
    return {
      config: null,
      errors: [`平台设置暂时不可读，已回落环境变量：${error instanceof Error ? error.message : String(error)}`],
    };
  }
}

/** 旧 decision 插件配置 → infraModels.decision 的字段补丁（直接读原始 JSON，不依赖插件目录）。 */
function legacyDecisionPatch(legacyPluginProvidersRaw?: string | null): Partial<InfraModelEntry> {
  const asRecord = (val: unknown): Record<string, unknown> | null =>
    val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
  let decisionEntry: Record<string, unknown> | null = null;
  if (legacyPluginProvidersRaw) {
    try {
      const parsed = asRecord(JSON.parse(legacyPluginProvidersRaw));
      decisionEntry = asRecord(parsed?.decision);
    } catch {
      decisionEntry = null;
    }
  }
  const orders = asRecord(decisionEntry?.orders);
  const order = Array.isArray(orders?.decision) ? orders.decision : [];
  const provider = order[0] === 'custom' ? 'custom' : 'startlux';
  const isCustom = provider === 'custom';
  const providerBlock = asRecord(decisionEntry?.[provider]);
  const fields = asRecord(providerBlock?.fields) ?? {};
  const endpoint = typeof fields.url === 'string' ? fields.url.trim() : '';
  const model = typeof fields.model === 'string' ? fields.model.trim() : '';
  const authStyle = typeof fields.authStyle === 'string' ? fields.authStyle.trim() : '';
  return {
    provider,
    connectionMode: 'own',
    apiKeyEnv: decisionApiKeyEnv(provider),
    ...(endpoint ? { endpoint } : {}),
    ...(model ? { model, models: [model] } : {}),
    ...(isCustom
      ? { authStyle: authStyle === 'raw' || authStyle === 'header' ? authStyle : 'bearer' }
      : { authStyle: 'bearer' }),
  };
}

/**
 * 一次性迁移：旧 `pluginProviders.decision`（含 provider_secrets 里的旧密文）
 * → 平台模型能力 `infraModels.decision`。
 *
 * 幂等：只在新配置里还没有 decision 时执行；已有 decision 就完全不动。
 * 只复制**已落库**的旧密文，不把环境变量里的 key 写进数据库。任何失败只记日志，
 * 因为 decision 始终是可选能力，迁移失败也不影响主链。
 */
export async function migrateDecisionConfigFromPlugin(): Promise<void> {
  try {
    const row = await systemPrisma.platform_settings.findUnique({ where: { key: INFRA_SETTING_KEY } });
    let parsed: unknown = null;
    if (row?.value) {
      try {
        parsed = JSON.parse(row.value);
      } catch {
        logger.warn('[infra-models] 现有基础设施配置不是合法 JSON，跳过决策模型迁移');
        return;
      }
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      && (parsed as Record<string, unknown>).decision) {
      return;
    }

    const base = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? mergeInfraModelsConfig(
          defaultInfraModelsConfig(),
          migrateLegacyModelPool(parsed) as Parameters<typeof mergeInfraModelsConfig>[1],
        )
      : defaultInfraModelsConfig();
    const legacyPluginRow = await systemPrisma.platform_settings
      .findUnique({ where: { key: 'pluginProviders' } })
      .catch(() => null);
    const merged = mergeInfraModelsConfig(base, { decision: legacyDecisionPatch(legacyPluginRow?.value) });
    const errors = validateInfraModelsConfig(merged);
    if (errors.length) {
      logger.warn('[infra-models] 决策模型迁移配置非法，已跳过', { errors });
      return;
    }

    await systemPrisma.platform_settings.upsert({
      where: { key: INFRA_SETTING_KEY },
      update: { value: JSON.stringify(toPersistedInfraModelsConfig(merged)) },
      create: { key: INFRA_SETTING_KEY, value: JSON.stringify(toPersistedInfraModelsConfig(merged)) },
    });

    const provider = merged.decision.provider;
    const legacySecret = await resolveProviderApiKey(`plugin:decision:${provider}`);
    if (legacySecret?.source === 'db' && legacySecret.apiKey) {
      await setProviderSecret(
        infraProviderSecretId('decision', provider),
        legacySecret.apiKey,
        merged.decision.apiKeyEnv,
      );
    }
    logger.info('[infra-models] 已迁移旧决策插件配置', {
      provider,
      keyMigrated: legacySecret?.source === 'db',
    });
  } catch (error) {
    logger.warn('[infra-models] 决策模型迁移失败（可选能力，不阻断启动）', {
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 从平台设置水合运行时快照。DB 不可用/配置非法时回落环境变量，不抛错——
 * 基础设施不可用应由消费方 fail-open，而不是拖垮启动。
 */
export async function loadInfraModelConfig(): Promise<InfraModelsRuntimeConfig> {
  const defaults = defaultInfraModelsConfig();
  const stored = await readStoredConfig();
  let config = defaults;
  let source: 'db' | 'env' = 'env';
  lastConfigErrors = [];

  if (stored.config) {
    const errors = validateInfraModelsConfig(stored.config);
    if (errors.length) {
      lastConfigErrors = errors;
      logger.warn('[infra-models] 存储配置非法，已回落环境变量', { errors });
    } else {
      config = stored.config;
      source = 'db';
    }
  } else if (stored.errors.length) {
    lastConfigErrors = stored.errors;
  }

  const platform = await apiConfigService.getConfig().catch(() => null);
  const platformBase = platform?.apiUrl || '';
  const platformKey = platform?.apiKey || '';
  const embeddingInherit = config.embedding.connectionMode === 'inherit';
  const rerankInherit = config.rerank.connectionMode === 'inherit';
  /* 沿用平台连接：端点按类型从平台 base URL 推导，密钥用平台密钥；
     own 模式保持原解析顺序（DB 密文 → 环境变量 → 重排回落向量 key）。 */
  const runtimeConfig: InfraModelsConfig = {
    ...config,
    embedding: embeddingInherit
      ? { ...config.embedding, endpoint: resolveInfraEndpoint(platformBase, 'embedding') }
      : config.embedding,
    rerank: rerankInherit
      ? { ...config.rerank, endpoint: resolveInfraEndpoint(platformBase, 'rerank') }
      : config.rerank,
  };

  const [embeddingSecret, rerankSecret, decisionSecret] = await Promise.all([
    resolveProviderApiKey(INFRA_PROVIDER_IDS.embedding, config.embedding.apiKeyEnv),
    resolveProviderApiKey(INFRA_PROVIDER_IDS.rerank, config.rerank.apiKeyEnv),
    resolveProviderApiKey(
      infraProviderSecretId('decision', config.decision.provider),
      config.decision.apiKeyEnv,
    ),
  ]);
  const embeddingKey = embeddingInherit
    ? platformKey
    : (embeddingSecret?.apiKey || envKey(config.embedding.apiKeyEnv));
  // 当前 BGE 网关两接口共用一把 key：独立 key 缺失时沿用 embedding key
  const rerankKey = rerankInherit
    ? (platformKey || embeddingKey)
    : (rerankSecret?.apiKey || envKey(config.rerank.apiKeyEnv) || embeddingKey);
  const decisionKey = decisionSecret?.apiKey || envKey(config.decision.apiKeyEnv);

  runtimeCache = buildRuntime(runtimeConfig, source, embeddingKey, rerankKey, decisionKey);
  setRuntimeEmbeddingModelId(runtimeCache.embedding.model);
  if (config.required) {
    const missing = missingOf(runtimeCache);
    if (missing.length) {
      logger.warn('[infra-models] 平台必需基础设施未完整配置', {
        missing,
        source,
        hint: '在「模型与接入 → 接入与模型 → 基础设施模型」补充地址/密钥，或配置相应的环境变量',
      });
    }
  }
  return runtimeCache;
}

/**
 * 使进程内基础设施模型快照失效（2026-12-28）。
 * 平台 API 配置变更后，inherit 模式解析出的 embedding/rerank 端点与密钥必须重新水合，
 * 否则业务侧 readBgeConfig 会继续命中旧 runtimeCache。
 */
export function invalidateInfraModelConfigCache(): void {
  runtimeCache = null;
  setRuntimeEmbeddingModelId(null);
  lastConfigErrors = [];
}

/**
 * 重新水合基础设施模型快照；失败时保留旧快照，避免退回纯 env 默认值。
 * 若 embedding 的端点或模型发生变更，惰性清空 embedding LRU 缓存，防止混用不同维度向量。
 */
export async function reloadInfraModelConfig(): Promise<InfraModelsRuntimeConfig> {
  const prevEmbeddingEndpoint = runtimeCache?.embedding.endpoint;
  const prevEmbeddingModel = runtimeCache?.embedding.model;
  const prevCache = runtimeCache;
  const prevErrors = [...lastConfigErrors];
  try {
    const next = await loadInfraModelConfig();
    if (
      prevCache
      && (prevEmbeddingEndpoint !== next.embedding.endpoint || prevEmbeddingModel !== next.embedding.model)
    ) {
      const { clearEmbeddingCache } = await import('./embedding.service');
      clearEmbeddingCache();
    }
    return next;
  } catch (error) {
    runtimeCache = prevCache;
    setRuntimeEmbeddingModelId(prevCache?.embedding.model ?? null);
    lastConfigErrors = prevErrors;
    logger.warn('[infra-config] reload failed, keeping previous runtime snapshot', {
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    if (prevCache) return prevCache;
    return getInfraModelConfigSync();
  }
}

/** 同步读取运行时快照；尚未水合时按环境变量兜底（保持 readBgeConfig 同步契约） */
export function getInfraModelConfigSync(): InfraModelsRuntimeConfig {
  if (runtimeCache) return runtimeCache;
  const config = defaultInfraModelsConfig();
  const embeddingKey = envKey(config.embedding.apiKeyEnv);
  const rerankKey = envKey(config.rerank.apiKeyEnv) || embeddingKey;
  const decisionKey = envKey(config.decision.apiKeyEnv);
  return buildRuntime(config, 'env', embeddingKey, rerankKey, decisionKey);
}

/** 供模型注册表/健康面使用的同步状态（不查库） */
export function getInfraModelStatus(): InfraModelStatus {
  const runtime = getInfraModelConfigSync();
  return {
    required: runtime.required,
    source: runtime.source,
    embedding: {
      configured: isConfigured('embedding', runtime.embedding),
      model: runtime.embedding.model,
      endpoint: runtime.embedding.endpoint,
    },
    rerank: {
      configured: isConfigured('rerank', runtime.rerank),
      model: runtime.rerank.model,
      endpoint: runtime.rerank.endpoint,
    },
    decision: {
      configured: isConfigured('decision', runtime.decision),
      model: runtime.decision.model,
      endpoint: runtime.decision.endpoint,
      provider: runtime.decision.provider,
    },
  };
}

async function toView(
  runtime: InfraModelsRuntimeConfig,
  kind: InfraModelKind,
): Promise<InfraModelView> {
  const entry = runtime[kind];
  const embeddingSummary = kind === 'rerank'
    ? await providerSecretSummary(INFRA_PROVIDER_IDS.embedding, runtime.embedding.apiKeyEnv)
    : null;
  const ownSummary = await providerSecretSummary(
    infraProviderSecretId(kind, entry.provider),
    entry.apiKeyEnv,
  );
  const inherited = kind === 'rerank' && ownSummary.keySource === 'none' && embeddingSummary?.keySource !== 'none';
  return {
    kind,
    required: kind !== 'decision' && runtime.required,
    provider: entry.provider,
    connectionMode: entry.connectionMode,
    endpoint: entry.endpoint,
    model: entry.model,
    models: [...entry.models],
    labels: { ...entry.labels },
    apiKeyEnv: entry.apiKeyEnv,
    timeoutMs: entry.timeoutMs,
    batchSize: entry.batchSize,
    dimensions: entry.dimensions,
    ...(kind === 'decision' ? { authStyle: entry.authStyle ?? 'bearer' } : {}),
    configured: isConfigured(kind, entry),
    configSource: runtime.source,
    keySource: entry.connectionMode === 'inherit'
      ? 'platform'
      : (inherited ? 'inherit' : ownSummary.keySource),
    keyHint: entry.connectionMode === 'inherit'
      ? null
      : (ownSummary.keyHint || (inherited ? embeddingSummary?.keyHint ?? null : null)),
  };
}

/** 管理端 GET：配置 + 密钥来源 + 必需项缺口 */
export async function getInfraModelsView(): Promise<InfraModelsView> {
  const runtime = await loadInfraModelConfig();
  const [embedding, rerank, decision, platform] = await Promise.all([
    toView(runtime, 'embedding'),
    toView(runtime, 'rerank'),
    toView(runtime, 'decision'),
    apiConfigService.getConfig().catch(() => null),
  ]);
  const warnings = [...lastConfigErrors];
  if (runtime.required) {
    if (!embedding.configured) warnings.push('向量化未配置：资料语义召回会退回结构化路径。');
    if (!rerank.configured) warnings.push('重排未配置：语义召回会退回余弦序。');
  }
  return {
    required: runtime.required,
    platformBaseUrl: platform?.apiUrl ?? '',
    embedding,
    rerank,
    decision,
    warnings,
  };
}

/** 管理端 PUT：只写非密钥配置到 platform_settings，密钥写 provider_secrets 密文 */
export async function saveInfraModels(input: InfraModelsUpdateInput): Promise<InfraModelsView> {
  const base = (await readStoredConfig()).config ?? defaultInfraModelsConfig();
  const merged = mergeInfraModelsConfig(base, {
    embedding: input.embedding,
    rerank: input.rerank,
    decision: input.decision,
    required: input.required,
  });
  const errors = validateInfraModelsConfig(merged);
  if (errors.length) {
    throw new InfraConfigError(errors.join('；'));
  }

  for (const kind of ['embedding', 'rerank', 'decision'] as const) {
    const patch = input[kind];
    if (!patch) continue;
    const secretId = infraProviderSecretId(kind, merged[kind].provider);
    const apiKey = typeof patch.apiKey === 'string' ? patch.apiKey.trim() : '';
    if (apiKey) {
      await setProviderSecret(secretId, apiKey, merged[kind].apiKeyEnv);
    }
    if (patch.clearKey) {
      await deleteProviderSecret(secretId);
    }
  }

  const prevEmbeddingEndpoint = runtimeCache?.embedding.endpoint;
  const prevEmbeddingModel = runtimeCache?.embedding.model;

  await systemPrisma.platform_settings.upsert({
    where: { key: INFRA_SETTING_KEY },
    update: { value: JSON.stringify(toPersistedInfraModelsConfig(merged)) },
    create: { key: INFRA_SETTING_KEY, value: JSON.stringify(toPersistedInfraModelsConfig(merged)) },
  });

  const view = await getInfraModelsView();
  if (
    runtimeCache
    && (prevEmbeddingEndpoint !== runtimeCache.embedding.endpoint || prevEmbeddingModel !== runtimeCache.embedding.model)
  ) {
    const { clearEmbeddingCache } = await import('./embedding.service');
    clearEmbeddingCache();
  }
  return view;
}

/** 测试用：清掉进程内快照，让下一次读取重新按 env 兜底 */
export function resetInfraModelConfigCacheForTests(): void {
  invalidateInfraModelConfigCache();
}
