/**
 * 基础设施模型配置（embedding / rerank / decision）的纯数据层。
 *
 * 定位（2026-10-20 用户拍板，2026-12-01 扩展到 decision）：
 * embedding/rerank 是平台必需的基础设施模型；decision 是可选的语义判定能力。
 * 三者都像 LLM 一样需要 provider / endpoint / key / model / timeout，只是不参与对话路由。
 * 配置真源 = `platform_settings.infraModels`（JSON），密钥走 `provider_secrets` 密文；
 * 环境变量只作为首次部署与回落来源。
 *
 * decision 的 provider 是 StartLux / 自建 SystemOne 端点，不是 bge；它始终保持可选，
 * `required` 只约束 embedding/rerank。
 *
 * 本文件不碰数据库，只负责默认值、合并与校验，便于单测。
 */

export type InfraModelKind = 'embedding' | 'rerank' | 'decision';
export type InfraProvider = 'bge' | 'startlux' | 'custom';
export type DecisionAuthStyle = 'bearer' | 'raw' | 'header';
/** inherit = 沿用平台通道的 base URL 与密钥；own = 本条目独立配置地址与密钥 */
export type InfraConnectionMode = 'inherit' | 'own';

export const INFRA_SETTING_KEY = 'infraModels';

/** 每种能力允许的 provider；decision 不走 bge，embedding/rerank 也不走 StartLux。 */
export const INFRA_PROVIDERS: Record<InfraModelKind, readonly InfraProvider[]> = {
  embedding: ['bge'],
  rerank: ['bge'],
  decision: ['startlux', 'custom'],
};

/** provider_secrets.providerId：与 LLM 供应商分开命名，避免未来同名冲突 */
export const INFRA_PROVIDER_IDS: Record<InfraModelKind, string> = {
  embedding: 'infra-embedding',
  rerank: 'infra-rerank',
  decision: 'infra-decision',
};

/** decision 有多个 provider，密文键按 provider 分开；其余能力仍是一条连接一把 key。 */
export function infraProviderSecretId(kind: InfraModelKind, provider: InfraProvider): string {
  return kind === 'decision' ? `${INFRA_PROVIDER_IDS.decision}:${provider}` : INFRA_PROVIDER_IDS[kind];
}

export interface InfraModelEntry {
  provider: InfraProvider;
  /** 连接方式；inherit 时 endpoint 仅作切换回 own 的留档，运行时不使用 */
  connectionMode: InfraConnectionMode;
  endpoint: string;
  /**
   * 当前启用的模型：运行时只认这一个。
   * 与 `models` 的关系是「池子里的一个」——切换模型只改这一个字段，不动池子。
   */
  model: string;
  /**
   * 已配置的模型池（含启用中的那个）。
   * 2026-11-05 用户「我拉去了四个，配置了四个，那我可以选择其中一个作为启用吧」：
   * 一条连接可以配多个模型，其中一个是启用态。此前只存单个 model，换一个就等于把
   * 上一个丢掉，运营还得重新拉清单重挑。
   */
  models: string[];
  /**
   * 模型显示名称（id → 名称，2026-11-05 用户「模型id和模型名称不能改吗」）。
   * 与对话模型的 `displayName` 同一件事：id 是键（不可改名），名称是给人看的那一栏。
   * 只存池子里还在的 id——归一化时按池子裁剪，空串即删除该条。
   */
  labels: Record<string, string>;
  apiKeyEnv: string;
  timeoutMs: number;
  /** 仅 embedding 使用；rerank / decision 固定 null */
  batchSize: number | null;
  /** 仅 embedding 有向量维度；其余固定 null */
  dimensions: number | null;
  /** 仅 decision 的自建 SystemOne 端点使用；StartLux 固定 bearer */
  authStyle?: DecisionAuthStyle;
}

export interface InfraModelsConfig {
  embedding: InfraModelEntry;
  rerank: InfraModelEntry;
  /** 可选能力：未配置时调用方 fail-open，不影响平台启动 */
  decision: InfraModelEntry;
  /** 基建必需：缺失不阻断主流程（fail-open），但健康面必须告警；不约束 decision */
  required: boolean;
}

import { DEFAULT_EMBEDDING_MODEL } from '../../core/embedding-model';
export { DEFAULT_EMBEDDING_MODEL };
export const DEFAULT_RERANK_MODEL = 'BAAI/bge-reranker-v2-m3';
export const DEFAULT_DECISION_MODEL = 'startlux-decision-27b-autothink';
export const DEFAULT_DECISION_URL = 'https://decision.startlux.com/v1/systemone';
export const DEFAULT_INFRA_TIMEOUT_MS = 20_000;
export const DEFAULT_DECISION_TIMEOUT_MS = 8_000;
export const DEFAULT_EMBEDDING_BATCH_SIZE = 32;
export const MAX_INFRA_TIMEOUT_MS = 120_000;
export const MAX_EMBEDDING_BATCH_SIZE = 128;
export const MAX_EMBEDDING_DIMENSIONS = 16_384;
/** 显示名称长度上限：它是给人看的一行字，不是第二份标识 */
export const MAX_MODEL_LABEL_LENGTH = 64;

/**
 * 沿用平台连接时，按类型从平台 base URL 推导端点。
 * 与对话侧同一套 `/v1` 约定：`.../v1` 只补类型路径，裸域名补 `/v1/...`。
 * 非标准网关请切到 own 模式直接填完整地址。
 */
export function resolveInfraEndpoint(baseUrl: string, kind: InfraModelKind): string {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  // decision 是完整的 SystemOne 端点，不能按平台通道拼类型路径。
  if (kind === 'decision') return base;
  const suffix = kind === 'embedding' ? '/embeddings' : '/rerank';
  return /\/v1$/i.test(base) ? `${base}${suffix}` : `${base}/v1${suffix}`;
}

/**
 * 从「这条能力的端点」反推上游 base URL（供拉模型清单用）。
 *
 * 为什么要反推：向量 / 重排卡也要能像对话模型一样「向上游拉一份清单再挑」，
 * 而它自己的端点是带类型路径的（`…/v1/embeddings`、`…/v1/rerank`，见 resolveInfraEndpoint）。
 * 剥掉末尾的类型段就回到 base，再交给既有「按 `/v1` 约定补 `/models`」的逻辑，
 * 不必为这条能力另写一套 URL 规则。
 */
export function resolveInfraModelsBaseUrl(endpoint: string): string {
  const trimmed = String(endpoint || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '').replace(/\/(embeddings?|reranks?|reranking)$/i, '');
}

function positiveInt(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

/** decision 的默认密钥环境变量；切换 provider 时也用它校正 apiKeyEnv。 */
export function decisionApiKeyEnv(provider: InfraProvider): string {
  return provider === 'custom' ? 'DECISION_CUSTOM_API_KEY' : 'STARTLUX_DECISION_API_KEY';
}

function decisionAuthStyle(raw: unknown): DecisionAuthStyle {
  const value = String(raw || '').trim().toLowerCase();
  return value === 'raw' || value === 'header' ? value : 'bearer';
}

/** 首次部署/未落库时的默认配置：全部来自环境变量（历史行为） */
export function defaultInfraModelsConfig(env: NodeJS.ProcessEnv = process.env): InfraModelsConfig {
  const embeddingModel = (env.EMBEDDING_MODEL || '').trim() || DEFAULT_EMBEDDING_MODEL;
  const rerankModel = (env.RERANK_MODEL || '').trim() || DEFAULT_RERANK_MODEL;
  const decisionProvider: InfraProvider = String(env.DECISION_PROVIDER || '').trim().toLowerCase() === 'custom'
    ? 'custom'
    : 'startlux';
  const customDecision = decisionProvider === 'custom';
  const decisionEndpoint = customDecision
    ? (env.DECISION_CUSTOM_URL || '').trim()
    : (env.STARTLUX_DECISION_URL || '').trim() || DEFAULT_DECISION_URL;
  const decisionModel = customDecision
    ? (env.DECISION_CUSTOM_MODEL || '').trim()
    : (env.STARTLUX_DECISION_MODEL || '').trim() || DEFAULT_DECISION_MODEL;
  return {
    embedding: {
      provider: 'bge',
      connectionMode: 'own',
      endpoint: (env.EMBEDDING_API_URL || '').trim(),
      model: embeddingModel,
      models: [embeddingModel],
      labels: {},
      apiKeyEnv: 'EMBEDDING_API_KEY',
      timeoutMs: positiveInt(env.EMBEDDING_TIMEOUT_MS) ?? DEFAULT_INFRA_TIMEOUT_MS,
      batchSize: positiveInt(env.EMBEDDING_BATCH_SIZE) ?? DEFAULT_EMBEDDING_BATCH_SIZE,
      dimensions: null,
    },
    rerank: {
      provider: 'bge',
      connectionMode: 'own',
      endpoint: (env.RERANK_API_URL || '').trim(),
      model: rerankModel,
      models: [rerankModel],
      labels: {},
      // 当前 BGE 网关两接口共用一把 key；独立 key 用 RERANK_API_KEY，缺省回落 embedding key
      apiKeyEnv: 'RERANK_API_KEY',
      timeoutMs: positiveInt(env.EMBEDDING_TIMEOUT_MS) ?? DEFAULT_INFRA_TIMEOUT_MS,
      batchSize: null,
      dimensions: null,
    },
    decision: {
      provider: decisionProvider,
      connectionMode: 'own',
      endpoint: decisionEndpoint,
      model: decisionModel,
      models: decisionModel ? [decisionModel] : [],
      labels: {},
      apiKeyEnv: decisionApiKeyEnv(decisionProvider),
      timeoutMs: positiveInt(env.DECISION_TIMEOUT_MS) ?? DEFAULT_DECISION_TIMEOUT_MS,
      batchSize: null,
      dimensions: null,
      authStyle: customDecision ? decisionAuthStyle(env.DECISION_CUSTOM_AUTH_STYLE) : 'bearer',
    },
    required: true,
  };
}

function mergeText(base: string, value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : base;
}

function mergeInt(base: number | null, value: unknown): number | null {
  const n = positiveInt(value);
  return n ?? base;
}

/**
 * 模型池归一化：去空、去重、保持顺序，并保证启用项一定在池子里。
 * 池子与 `model` 是「集合 + 当前项」的关系，两者不一致时以合并结果为准，
 * 不把矛盾写进库里（否则界面上会出现「启用中的模型不在列表里」）。
 */
export function normalizeModelPool(models: readonly unknown[], active: string): string[] {
  const seen = new Set<string>();
  const pool: string[] = [];
  for (const raw of models) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    pool.push(id);
  }
  const activeId = String(active || '').trim();
  if (activeId && !seen.has(activeId)) pool.push(activeId);
  return pool;
}

/**
 * 旧记录补池子（2026-11-05）：模型池上线前落库的记录只有单个 `model`。
 * 读库时先把它当成「只配了一个模型」的池子再合并——不补的话，合并阶段
 * 会把默认配置里的 bge-m3 也算进池子，凭空多出一个没配过的模型。
 */
export function migrateLegacyModelPool(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  for (const kind of ['embedding', 'rerank', 'decision'] as const) {
    const entry = out[kind];
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    if (Array.isArray(record.models)) continue;
    const model = typeof record.model === 'string' ? record.model.trim() : '';
    out[kind] = { ...record, models: model ? [model] : [] };
  }
  return out;
}

/**
 * 显示名称归一化：按池子裁剪（删了模型不留孤儿名称），空串即删除该条。
 * 给了 `labels` 就按「整份」理解（与 `models` 同一口径）——否则清空某个名字
 * 与「没改」在请求体上长得一样，界面里删得掉、库里删不掉。
 * 没给 `labels` 时保留已有值：PUT 是 partial 合并，改超时不该把名字弄丢。
 */
function mergeLabels(
  pool: readonly string[],
  input: unknown,
  base: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  const given = input && typeof input === 'object' ? input as Record<string, unknown> : null;
  for (const id of pool) {
    const raw = given ? given[id] : base[id];
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (name) out[id] = name.slice(0, MAX_MODEL_LABEL_LENGTH);
  }
  return out;
}

function mergeEntry(kind: InfraModelKind, base: InfraModelEntry, input: Partial<InfraModelEntry> | undefined): InfraModelEntry {
  if (!input) return base;
  const allowed = INFRA_PROVIDERS[kind];
  const provider = input.provider && allowed.includes(input.provider as InfraProvider)
    ? input.provider as InfraProvider
    : base.provider;
  const providerChanged = provider !== base.provider;
  /* 池子与启用项一起解：两条更新路径都要能用——
     ① 界面提交 `{ models, model }`（加模型 / 切启用 / 删模型；models = [] 即清空池子）；
     ② 只提交 `{ model }`（旧客户端、只切模型）：池子沿用，新模型补进池里。
     不变量：空池 ⟺ 未选择模型；启用项一定在池子里。
     换 provider 时旧地址/模型属于上一家，未显式给出的一律清空，避免带着 StartLux
     的端点去调自建 provider。 */
  const explicitPool = Array.isArray(input.models) ? input.models : null;
  // 空串等同于「没给」：与其他字段的合并口径一致（空值回落到已有值，不清空启用项）
  const requestedModel = typeof input.model === 'string' && input.model.trim() ? input.model.trim() : null;
  let active = requestedModel ?? (providerChanged ? '' : base.model);
  let pool = normalizeModelPool(explicitPool ?? (providerChanged ? [] : [...base.models]), '');
  if (active && !pool.includes(active)) {
    // 显式给了池子就以池子为准（切到一个池外 id = 落回池中第一个）；没给池子就把新模型补进池
    if (explicitPool) active = pool[0] ?? '';
    else pool = [...pool, active];
  }
  if (!pool.length) active = '';
  const connectionMode = kind === 'decision'
    ? 'own'
    : (input.connectionMode === 'inherit' || input.connectionMode === 'own'
      ? input.connectionMode
      : base.connectionMode);
  // decision 换 provider 时同步默认密钥环境变量名；显式传入的 apiKeyEnv 仍优先。
  const apiKeyEnv = kind === 'decision' && providerChanged && !input.apiKeyEnv
    ? decisionApiKeyEnv(provider)
    : mergeText(base.apiKeyEnv, input.apiKeyEnv);
  return {
    provider,
    connectionMode,
    endpoint: providerChanged && typeof input.endpoint !== 'string'
      ? ''
      : mergeText(base.endpoint, input.endpoint),
    model: active,
    models: pool,
    labels: mergeLabels(pool, input.labels, base.labels),
    apiKeyEnv,
    timeoutMs: mergeInt(base.timeoutMs, input.timeoutMs) ?? base.timeoutMs,
    batchSize: kind === 'embedding' ? mergeInt(base.batchSize, input.batchSize) : null,
    dimensions: kind === 'embedding'
      ? (input.dimensions === null ? null : mergeInt(base.dimensions, input.dimensions))
      : null,
    ...(kind === 'decision'
      ? { authStyle: input.authStyle ? decisionAuthStyle(input.authStyle) : (base.authStyle ?? 'bearer') }
      : {}),
  };
}

/** 平台配置覆盖默认值；只覆盖显式给出的字段，空字符串/非法数字回落到默认 */
export function mergeInfraModelsConfig(
  base: InfraModelsConfig,
  input: Partial<{
    embedding: Partial<InfraModelEntry>;
    rerank: Partial<InfraModelEntry>;
    decision: Partial<InfraModelEntry>;
    required: boolean;
  }> | null | undefined,
): InfraModelsConfig {
  if (!input) return base;
  return {
    embedding: mergeEntry('embedding', base.embedding, input.embedding),
    rerank: mergeEntry('rerank', base.rerank, input.rerank),
    decision: mergeEntry('decision', base.decision, input.decision),
    required: typeof input.required === 'boolean' ? input.required : base.required,
  };
}

/** 返回错误消息数组；空数组 = 合法 */
export function validateInfraModelsConfig(config: InfraModelsConfig): string[] {
  const errors: string[] = [];
  for (const kind of ['embedding', 'rerank', 'decision'] as const) {
    const entry = config[kind];
    const where = kind === 'embedding' ? '向量化' : kind === 'rerank' ? '重排' : '决策';
    if (!INFRA_PROVIDERS[kind].includes(entry.provider)) {
      errors.push(`${where}：当前只支持 ${INFRA_PROVIDERS[kind].join(' / ')} provider`);
    }
    /* 未填服务地址 = 尚未配置，是合法状态：三个模型各自独立可选，
       允许先配向量化、之后再配重排 / 决策（消费方对缺失项 fail-open）。
       decision 必须独立连接，不能沿用对话通道；own 模式仍按原规则校验。 */
    const inherit = kind !== 'decision' && entry.connectionMode === 'inherit';
    if (kind === 'decision' && entry.connectionMode !== 'own') {
      errors.push('决策：必须使用独立服务地址，不能沿用对话模型连接');
    }
    if (!inherit && !entry.endpoint) {
      continue;
    }
    /* 池子与启用项是一体的：有池子就必须有一个启用项；池子空 = 「还没选模型」，
       是合法态（界面写「未选择模型」），不再当作配置错误。 */
    if (entry.models.length || entry.model) {
      if (!entry.model) {
        errors.push(`${where}：模型 id 不能为空`);
      } else if (!entry.models.includes(entry.model)) {
        errors.push(`${where}：启用的模型「${entry.model}」不在已配置的模型里`);
      }
      if (new Set(entry.models).size !== entry.models.length) {
        errors.push(`${where}：模型列表里有重复项`);
      }
    }
    if (!inherit) {
      if (!/^https?:\/\//i.test(entry.endpoint)) {
        errors.push(`${where}：服务地址必须以 http:// 或 https:// 开头`);
      }
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.apiKeyEnv)) {
        errors.push(`${where}：密钥环境变量名只能包含字母、数字和下划线`);
      }
    }
    if (!Number.isInteger(entry.timeoutMs) || entry.timeoutMs < 1_000 || entry.timeoutMs > MAX_INFRA_TIMEOUT_MS) {
      errors.push(`${where}：超时必须是 1000-${MAX_INFRA_TIMEOUT_MS} 之间的整数毫秒`);
    }
    if (kind === 'decision' && entry.authStyle !== undefined
      && entry.authStyle !== 'bearer' && entry.authStyle !== 'raw' && entry.authStyle !== 'header') {
      errors.push('决策：鉴权方式只能是 bearer / raw / header');
    }
    if (kind === 'embedding') {
      if (entry.batchSize === null || !Number.isInteger(entry.batchSize) || entry.batchSize < 1 || entry.batchSize > MAX_EMBEDDING_BATCH_SIZE) {
        errors.push(`向量化：批量大小必须是 1-${MAX_EMBEDDING_BATCH_SIZE} 之间的整数`);
      }
    }
    if (entry.dimensions !== null && (!Number.isInteger(entry.dimensions) || entry.dimensions < 1 || entry.dimensions > MAX_EMBEDDING_DIMENSIONS)) {
      errors.push(`${where}：向量维度必须是 1-${MAX_EMBEDDING_DIMENSIONS} 之间的整数，或留空由上游返回`);
    }
  }
  return errors;
}

/** 仅保留可落库字段：绝不让 apiKey 进入 platform_settings */
export function toPersistedInfraModelsConfig(config: InfraModelsConfig): InfraModelsConfig {
  return {
    embedding: { ...config.embedding, models: [...config.embedding.models], labels: { ...config.embedding.labels } },
    rerank: { ...config.rerank, models: [...config.rerank.models], labels: { ...config.rerank.labels } },
    decision: { ...config.decision, models: [...config.decision.models], labels: { ...config.decision.labels } },
    required: config.required,
  };
}
