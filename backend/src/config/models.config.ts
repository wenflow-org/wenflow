/**
 * 统一的模型配置模块（模型目录唯一真实来源，Single Source of Truth）。
 *
 * 目录本体是 **File-as-Truth 配置文件** `backend/config/llm-providers.json`
 * （供应商 → 端点/密钥环境变量 → 模型能力表），本模块负责：
 * 1. 启动加载 + schema 校验（文件存在但非法 = fail-loud 拒绝启动；文件缺失 = 内置兜底目录）；
 * 2. 把目录摊平进历史导出（AVAILABLE_MODELS / MODEL_MAP / MODEL_ALIASES / MODELS_BY_TIER），
 *    所有下游消费方（别名过滤、skill 兜底链校验、成本价目表、/api/config/available-models）
 *    **零改动**看到自定义模型；
 * 3. 热重载：文件 mtime 变化后由路由层在下次解析前触发 reload（改动无需重启，
 *    解析失败的文件保留上一次好目录并在 status 里带 error）。
 *
 * 模型引用两种写法：
 * - 裸 id（例如 `deepseek-flash`）：全局唯一，历史 DB 配置全部是这种，天然兼容；
 * - 限定式 `providerId/modelId`：需要精确指到某通道时使用（仅当 providerId 命中已注册
 *   供应商且 modelId 在其目录内才按限定式解析，否则整体按裸 id / 字面量处理——
 *   聚合网关的模型 id 自带 `/`（如 openrouter 风格）不会被误伤）。
 *
 * 规则与示例见 `config/llm-providers.json` 的 $header/$rules 与 doc/architecture/MODEL_GATEWAY_DESIGN.md §4.2。
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * 模型单价（USD / 1M tokens）。
 *
 * ⚠️ 这是**占位结构**：数值必须来自【财务权威单价源】。
 * - 不要凭经验估算，也不要把厂商页面临时价当权威值。
 * - 三个字段都可选；某字段未配置（undefined）表示"该口径金额未知"，
 *   成本计算器会返回 `usd: null / pricingKnown: false`，**不会**用 0 冒充成本。
 * - 字段**出现即必须是正有限数**（> 0：非有限数 / 负数 / 0 一律按配置非法拒绝加载，
 *   见 `asPricing`）——负值或 Infinity 会静默产出负成本 / 无穷金额，比"未知"更危险。
 * - 仅改价时才更新此表；首版不含 `effectiveFrom`（后续可增量迁到系统库 `model_pricing`）。
 */
export interface ModelPricing {
  /** 未命中缓存的输入 token 单价（USD / 1M tokens） */
  inputPer1M?: number;
  /** 命中 KV 前缀缓存的输入 token 单价（USD / 1M tokens）；缺省时按 inputPer1M 全价计（不折扣） */
  cachedInputPer1M?: number;
  /** 输出 token 单价（USD / 1M tokens） */
  outputPer1M?: number;
}

/**
 * `reasoning_effort` 的**常见**挡位词（OpenAI 兼容口径），不是白名单。
 *
 * 2026-11-05 用户「写死了五档，但是后面的请求能对上吗，应该放开允许填写挡位」：
 * 这个字段的取值本来就是**上游的定义域**，各家并不一致——OpenAI 系是
 * minimal/low/medium/high，有的只认 low/high，有的用自家词（如 xhigh / dynamic）。
 * 平台做不了「替上游认词」这件事，只做三件：逐模型声明它认哪些词、原样带着往下发、
 * 没声明的不发。所以这里只作**常见值**用于界面提示与旧数据折算，写入不按它卡。
 */
export const COMMON_REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'max'] as const;
export type CommonReasoningEffort = (typeof COMMON_REASONING_EFFORTS)[number];
/** 历史默认档位：旧布尔字段（supportsReasoningEffort: true）折算成数组时用它 */
export const LEGACY_REASONING_EFFORTS: readonly string[] = ['low', 'high', 'max'];

/**
 * 挡位词的形态校验：不带空白、以字母数字开头，允许 `._+-`（覆盖 low/high/xhigh/
 * gpt-5.1-high 这类上游写法），长度 ≤ 32。不校验「是不是我认识的词」——那是上游的事。
 */
export const REASONING_EFFORT_PATTERN = /^[a-z0-9][a-z0-9._+-]{0,31}$/i;

/**
 * 单个挡位词归一：trim + 小写。
 * 小写与同文件其它枚举字段（thinkingMode / responseFormat）同一口径——上游这几个词
 * 都是小写，界面里打成 HIGH 也按 high 存，免得存进去的值与请求里发出去的不是同一个。
 * 形态不合抛错；空串由调用方按「未声明」处理。
 */
export function normalizeEffortToken(raw: unknown, where: string): string {
  const token = typeof raw === 'string' ? raw.trim() : '';
  if (!token) return '';
  if (!REASONING_EFFORT_PATTERN.test(token)) {
    throw new Error(
      `llm-providers.json：${where} 的挡位词只能是不带空格的短词（如 low / high / max），实际 ${JSON.stringify(raw)}`,
    );
  }
  return token.toLowerCase();
}

/**
 * 模型/通道前缀缓存协议模式（2026-12-13）：
 * - 'implicit'（默认）：隐式前缀缓存（DeepSeek / Agnes / Gemini 隐式缓存，零额外字段）；
 * - 'openai_key'：请求体自动注入 OpenAI 标准 `prompt_cache_key`；
 * - 'anthropic_breakpoints'：在 system 与多轮历史边界自动标注 `cache_control: { type: 'ephemeral' }`（Claude / 兼容中转）。
 */
export type PromptCacheMode = 'implicit' | 'openai_key' | 'anthropic_breakpoints';
const VALID_PROMPT_CACHE_MODES: ReadonlySet<string> = new Set([
  'implicit',
  'openai_key',
  'anthropic_breakpoints',
]);

export interface ModelDefinition {
  id: string;
  label: string;
  tier: 'chat' | 'reasoning';
  /** 旧字段（'deepseek' | 'agnes' 展示口径）。新条目按 providerId 展示，此字段留作兼容。 */
  provider: string;
  /** 所属供应商 id（llm-providers.json 的 provider key；内置兜底为 'platform'） */
  providerId: string;
  /** 所属供应商显示名 */
  providerName?: string;
  /**
   * 供应商自带端点（provider 声明了 baseUrl 时存在）。
   * 路由层规则：模型解析落到带端点的供应商 ⇒ endpoint/apiKey 改用该供应商
   * （apiKey 从 `apiKeyEnv` 环境变量读取；user 自带 provider 的路由不受此覆盖）。
   */
  providerEndpoint?: { baseUrl: string; apiKeyEnv: string };
  supportsThinking?: boolean;
  /**
   * 这台模型接受哪几档 `reasoning_effort`（2026-11-05 用户「不同模型强度挡位也不一样啊」）。
   *
   * 为什么不再是一个布尔：挡位词表本来就是**上游**的（OpenAI 系 minimal/low/medium/high，
   * 有的模型只认 low/high，有的连这个字段都没有）。平台此前把 low/high/max 三档写死在
   * 界面与校验里，勾了「支持推理强度」就等于宣称这三档都可用——界面给的选择里可能有两档
   * 上游根本不认，而"不支持"与"支持但不认这一档"在请求体上是同一件事：发了没用。
   *
   * 现在由注册表逐模型声明：数组即支持集，空/缺省 = 不支持该字段（等价于旧的 false）。
   * 顺序即上屏顺序。**写入不按平台词表卡**（2026-11-05 用户「应该放开允许填写挡位，和具体
   * 请求参数」）：数组里的每个词就是请求体里 `reasoning_effort` 的取值，原样发出；
   * 只做形态校验（不带空白、长度 ≤ 32），因为「这个上游认不认」只有运营知道。
   */
  reasoningEfforts?: string[];
  /** 历史字段（布尔）：读入时折算成 reasoningEfforts，写回时不再产出。
   *  保留只为兼容已经落盘的旧注册表——它不知道词表，只知道「支持 / 不支持」。 */
  supportsReasoningEffort?: boolean;
  /**
   * 是否支持图片输入（OpenAI 兼容 `content: [{type:'image_url',…}]`）。
   * 网关**不提供**能力声明（`GET /v1/models` 只有 supported_endpoint_types），
   * 因此由本注册表声明；带图请求打到未声明视觉的模型会被网关明确拒绝（MODEL_VISION_UNSUPPORTED），
   * 而不是静默丢图或上游 400。声明前用 `npm run vision:probe -- --model=<id>` 实测把关。
   */
  vision?: boolean;
  /**
   * 输出 token 硬上限（上游限制）。语义 = **能力上限**，不是请求参数：
   * 只在调用方声明值越界时用于封顶（见 doc/architecture/MODEL_GATEWAY_DESIGN.md §4.3）。
   */
  maxOutputTokens?: number;
  /**
   * 调用方（prompt/code/route）**未声明**输出预算时的缺省值。
   * 未配置则回退 `GLOBAL_DEFAULT_MAX_TOKENS`。
   */
  defaultMaxTokens?: number;
  /**
   * 开启思考（`thinking:{type:'enabled'}`）时，为推理额外预留的 token 预算。
   * 与输出预算**分离**：最终 `max_tokens = 声明输出 + reasoningReserveTokens`（不超过硬上限），
   * 避免推理消耗吃光输出预算导致 `content` 为空。
   */
  reasoningReserveTokens?: number;
  /**
   * 上游是否真的执行 `thinking:{type:'disabled'}`（默认 true = 标准 OpenAI 行为）。
   * 2026-12-15 实测 newapi 上 agnes-2.5-flash / muse-ember-1.1 接受该字段但仍默认思考
   * （reasoning tokens 照烧、小预算下正文仍为空）——这类模型声明 false 后，
   * thinking-retry-policy 不再把「关思考重试」当兜底（见 doc/architecture/MODEL_GATEWAY_DESIGN.md §4.5）。
   */
  canDisableThinking?: boolean;
  /**
   * 本地并发上限（同模型同时进行的上游请求数）。未配置 = 不限（默认）。
   * 超限与上游 429 同构，交回统一退避链路；见 doc/architecture/MODEL_GATEWAY_DESIGN.md §4.6。
   */
  maxParallelRequests?: number;
  /**
   * 可选单价（USD / 1M tokens），只影响只读成本核算，**不影响模型选择/路由行为**。
   * 默认留空 = 金额未知；权威价格落地后再逐模型补齐。
   */
  pricing?: ModelPricing;
  description?: string;
  /**
   * 模型级生成默认（2026-10-24 用户拍板）：模型编辑里可单独设思考模式/强度/输出格式。
   * 'default' = 跟随平台默认（platform_api_configs 的同名字段）；显式值覆盖平台默认。
   * 运行时优先级：Skill 显式配置 > 模型默认 > 平台默认。
   */
  defaultThinkingMode?: 'default' | 'enabled' | 'disabled';
  /** 模型级默认挡位；'default' = 跟随平台默认。取值必须在本模型 reasoningEfforts 里 */
  defaultReasoningEffort?: string;
  defaultResponseFormat?: 'default' | 'none' | 'json_object';
  /** 模型级前缀缓存协议声明（覆盖所属 provider 的 promptCacheMode；缺省回落 provider / 'implicit'） */
  promptCacheMode?: PromptCacheMode;
}

/** llm-providers.json 的 provider 条目（含未 enabled 的示例条目，供总览/前端展示全貌）。 */
export interface ProviderDefinition {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  /** 推荐通道（UI 置顶标识；默认平台通道为 true） */
  recommended: boolean;
  /** 端点来源：'inherit' = 沿用平台路由解析；'own' = 供应商自带 baseUrl */
  endpointSource: 'inherit' | 'own';
  baseUrl?: string;
  apiKeyEnv?: string;
  /**
   * 上游是否接受原生 `role:'system'`（默认 true = 标准 OpenAI 语义）。
   * 声明 false 的通道由网关把 system 折叠进首条 user（见 api-gateway/executor 的兼容层）。
   * 这是**通道能力**，不是全局开关：同一平台可能同时接标准上游与会静默丢弃 system 的聚合网关。
   */
  supportsSystemRole?: boolean;
  /** 通道级前缀缓存协议声明（缺省 'implicit'；模型级同名字段优先） */
  promptCacheMode?: PromptCacheMode;
  models: ModelDefinition[];
}

export interface RegistryStatus {
  path: string;
  /** 'file' = 目录来自配置文件；'embedded-fallback' = 文件缺失，用内置兜底目录 */
  source: 'file' | 'embedded-fallback';
  mtimeMs: number | null;
  /** 最近一次热重载失败的报错（保留上一次好目录时出现）；无错为 null */
  lastError: string | null;
}

/** 注册表快照（加载/解析的统一产物；applySnapshot 原地灌进历史导出）。 */
interface RegistrySnapshot {
  models: ModelDefinition[];
  providers: ProviderDefinition[];
  aliases: Record<string, string[]>;
  defaults: { chat: string; reasoning: string };
  source: RegistryStatus['source'];
}

/** 逻辑别名 → 模型 id 列表。业务/配置只写别名（chat / reasoning / light），由别名层展开为具体模型。 */
export const MODEL_ALIASES: Record<string, string[]> = {};

/** 可用模型列表（启动时由加载器摊平填充；热重载时**原地变更**，引用永不失效）。 */
export const AVAILABLE_MODELS: ModelDefinition[] = [];

/** 按 tier 分组（对象身份不变，属性随热重载更新）。 */
export const MODELS_BY_TIER = {
  chat: [] as ModelDefinition[],
  reasoning: [] as ModelDefinition[]
};

/** 模型 ID 映射（用于快速查找；Map 身份不变，内容随热重载更新）。 */
export const MODEL_MAP = new Map<string, ModelDefinition>();

/**
 * 默认模型配置（内置兜底值）。
 * 运行时生效值走 `getModelDefaults()`（跟随配置文件）；此处仅为兼容保留的初始快照。
 */
export const DEFAULT_MODELS = {
  chat: 'deepseek-flash',
  reasoning: 'deepseek-flash'
} as const;

// ---------------------------------------------------------------------------
// 加载器内部态（不在模块顶层导出，避免外部持有过期引用）
// ---------------------------------------------------------------------------

/** 配置文件路径：env 可覆盖（测试/多部署）；每次调用时解析，改 env 后下一次 reload 即生效。 */
/** 注册表文件路径（管理台 BYOK 编辑器要按同一路径读写：导出以免两处各写一份解析逻辑） */
export function resolveConfigPath(): string {
  return (process.env.LLM_PROVIDERS_CONFIG || '').trim()
    || path.resolve(__dirname, '../../config/llm-providers.json');
}

/* 与 model-providers.service 同一口径：上游原样 ID（含 /、:）可直接登记；
   限定引用按整串查表，不靠 split，模型 id 里的 / 不会和 providerId/modelId 分隔符冲突。 */
const MODEL_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/;
const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

/** 限定式引用 `providerId/modelId` → 定义（仅命中已注册供应商+其目录内模型时才有值）。 */
const QUALIFIED_MODEL_MAP = new Map<string, ModelDefinition>();

let activeProviders: ProviderDefinition[] = [];
let activeDefaults: { chat: string; reasoning: string } = { ...DEFAULT_MODELS };
let activeSource: RegistryStatus['source'] = 'embedded-fallback';
let lastMtimeMs: number | null = null;
let lastReloadError: string | null = null;

function buildEmbeddedFallback(): RegistrySnapshot {
  /* 与 config/llm-providers.json 的平台通道保持一致：公开默认目录使用 DeepSeek 官方现行模型
     （deepseek-flash 默认、deepseek-v4-pro 可选）；
     内部中转/私有模型由部署方通过 LLM_PROVIDERS_CONFIG 或卷内配置覆盖，不写进公开兜底。 */
  const models: ModelDefinition[] = [
    {
      id: 'deepseek-flash', label: 'DeepSeek Flash', tier: 'chat', provider: 'deepseek', providerId: 'platform',
      supportsThinking: true, reasoningEfforts: ['low', 'high', 'max'], vision: true,
      maxOutputTokens: 393216, defaultMaxTokens: 32768,
      reasoningReserveTokens: 8192,
      pricing: { inputPer1M: 0.3, cachedInputPer1M: 0.006, outputPer1M: 1.2 },
      description: 'DeepSeek V4.1 Flash（官方模型 ID deepseek-flash，当前由 DeepSeek-V4.1-Flash-1214 提供服务）'
    },
    {
      id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', tier: 'reasoning', provider: 'deepseek', providerId: 'platform',
      supportsThinking: true, reasoningEfforts: ['low', 'high', 'max'], vision: false,
      maxOutputTokens: 393216, defaultMaxTokens: 32768,
      reasoningReserveTokens: 8192,
      pricing: { inputPer1M: 1.32, cachedInputPer1M: 0.044, outputPer1M: 3.96 },
      description: 'DeepSeek V4 Pro（可选，非默认）'
    }
  ];
  const platform: ProviderDefinition = {
    // 官方通道支持 system role；显式声明，避免继承通道默认折叠 system 的消息
    id: 'platform', name: '平台', enabled: true, recommended: true, endpointSource: 'inherit', supportsSystemRole: true, models
  };
  return {
    models,
    providers: [platform],
    aliases: {
      chat: ['deepseek-flash'],
      reasoning: ['deepseek-flash'],
      light: ['deepseek-flash']
    },
    defaults: { chat: 'deepseek-flash', reasoning: 'deepseek-flash' },
    source: 'embedded-fallback'
  };
}

/** 把快照**原地**灌进历史导出（数组/Map/对象身份不变，热重载后旧引用继续有效）。 */
function applySnapshot(snapshot: RegistrySnapshot): void {
  const enabledProviders = snapshot.providers.filter((p) => p.enabled);
  const allEnabledModels = enabledProviders.flatMap((p) => p.models);

  // 多通道重名允许（同一模型经平台聚合网关与用户自建供应商各服务一份是常态）：
  // 裸 id 归声明在前的启用通道（first-wins，总览告警提示歧义）；
  // 限定式 providerId/modelId 全量入限定表，跨通道精确引用不受影响。
  MODEL_MAP.clear();
  QUALIFIED_MODEL_MAP.clear();
  const seen = new Set<string>();
  const models: ModelDefinition[] = [];
  for (const m of allEnabledModels) {
    QUALIFIED_MODEL_MAP.set(`${m.providerId}/${m.id}`, m);
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    models.push(m);
    MODEL_MAP.set(m.id, m);
  }

  AVAILABLE_MODELS.length = 0;
  AVAILABLE_MODELS.push(...models);

  MODELS_BY_TIER.chat = models.filter((m) => m.tier === 'chat');
  MODELS_BY_TIER.reasoning = models.filter((m) => m.tier === 'reasoning');

  for (const key of Object.keys(MODEL_ALIASES)) delete MODEL_ALIASES[key];
  Object.assign(MODEL_ALIASES, snapshot.aliases);

  activeProviders = snapshot.providers;
  activeDefaults = snapshot.defaults;
  activeSource = snapshot.source;
}

function asNumber(value: unknown, field: string, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`llm-providers.json：${where} 的 ${field} 必须是正数，实际 ${JSON.stringify(value)}`);
  }
  return value;
}

/** pricing 允许的费率字段（USD / 1M tokens）。 */
const PRICING_FIELDS = ['inputPer1M', 'cachedInputPer1M', 'outputPer1M'] as const;

/**
 * 校验 pricing 块：整块必须是非数组对象，三个费率字段**出现即必须是正有限数**。
 *
 * 口径与 `asNumber` 一致（本文件既有 fail-loud 风格）：非有限数（NaN/Infinity）或 <= 0 直接抛错。
 * 这样坏价目不会静默流入成本核算（负成本 / Infinity 金额），而是启动时拒绝加载、
 * 热重载时保留上一次好目录并把错误记进 `getLlmRegistryStatus().lastError`。
 * 未配置的字段（undefined / `pricing` 缺失或为 null / 空对象 `{}`）= 金额未知，仍然合法。
 * 校验只读不写：返回原对象引用，价目数据与未来新增字段一律原样透传。
 */
function asPricing(value: unknown, where: string): ModelPricing {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`llm-providers.json：${where} 的 pricing 必须是对象（USD / 1M tokens 费率，如 {"inputPer1M":0.5}）`);
  }
  const p = value as Record<string, unknown>;
  for (const field of PRICING_FIELDS) {
    if (p[field] != null) asNumber(p[field], `pricing.${field}`, where);
  }
  return value as ModelPricing;
}

function parseModelEntry(providerId: string, providerName: string, endpoint: { baseUrl: string; apiKeyEnv: string } | null, modelId: string, raw: unknown): ModelDefinition {
  const where = `provider「${providerId}」模型「${modelId}」`;
  if (!MODEL_ID_PATTERN.test(modelId)) {
    throw new Error(`llm-providers.json：${where} 的 id 非法（允许 [a-zA-Z0-9._:/-]，且以字母或数字开头）`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`llm-providers.json：${where} 必须是对象`);
  }
  const b = raw as Record<string, unknown>;
  const tier = b.tier === 'reasoning' ? 'reasoning' : b.tier === 'chat' ? 'chat' : null;
  if (!tier) throw new Error(`llm-providers.json：${where} 的 tier 必须是 chat 或 reasoning`);
  const asEnum = <T extends string>(value: unknown, allowed: readonly T[], field: string): T | undefined => {
    if (value == null) return undefined;
    const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!allowed.includes(normalized as T)) {
      throw new Error(`llm-providers.json：${where} 的 ${field} 只能是 ${allowed.join(' / ')}，实际 ${JSON.stringify(value)}`);
    }
    return normalized as T;
  };
  const defaultThinkingMode = asEnum(b.defaultThinkingMode, ['default', 'enabled', 'disabled'] as const, 'defaultThinkingMode');
  const defaultResponseFormat = asEnum(b.defaultResponseFormat, ['default', 'none', 'json_object'] as const, 'defaultResponseFormat');
  /* 推理强度挡位：新写法是数组（这台模型认哪几档）；旧写法是布尔（只知「支持 / 不支持」）。
     两者都收：数组按词表校验并去重保序，布尔 true 折算成历史三档——迁移期不必手工改文件，
     读出来的 ModelDefinition 恒为数组，下游只认一种形态。 */
  const reasoningEfforts = parseReasoningEfforts(b.reasoningEfforts, b.supportsReasoningEffort, where);
  /* 模型默认挡位：'default' / 空 = 不写模型级默认（跟随平台）；其余按挡位词形态校验。
     不按平台词表卡——词表是上游的，运营填的必须能被原样发出去。 */
  const rawDefaultEffort = normalizeEffortToken(b.defaultReasoningEffort, 'defaultReasoningEffort');
  const defaultReasoningEffort = rawDefaultEffort && rawDefaultEffort.toLowerCase() !== 'default'
    ? rawDefaultEffort
    : undefined;
  const rawPromptCacheMode = typeof b.promptCacheMode === 'string' ? b.promptCacheMode.trim() : '';
  if (rawPromptCacheMode && !VALID_PROMPT_CACHE_MODES.has(rawPromptCacheMode)) {
    throw new Error(`llm-providers.json：${where} 的 promptCacheMode 非法（允许 implicit | openai_key | anthropic_breakpoints）`);
  }
  const promptCacheMode = rawPromptCacheMode ? (rawPromptCacheMode as PromptCacheMode) : undefined;
  const def: ModelDefinition = {
    id: modelId,
    label: typeof b.label === 'string' && b.label.trim() ? b.label.trim() : modelId,
    tier,
    provider: providerId,
    providerId,
    providerName,
    ...(endpoint ? { providerEndpoint: endpoint } : {}),
    ...(b.supportsThinking === true ? { supportsThinking: true } : b.supportsThinking === false ? { supportsThinking: false } : {}),
    ...(reasoningEfforts.length ? { reasoningEfforts } : {}),
    ...(b.vision === true ? { vision: true } : b.vision === false ? { vision: false } : {}),
    ...(b.maxOutputTokens != null ? { maxOutputTokens: asNumber(b.maxOutputTokens, 'maxOutputTokens', where) } : {}),
    ...(b.defaultMaxTokens != null ? { defaultMaxTokens: asNumber(b.defaultMaxTokens, 'defaultMaxTokens', where) } : {}),
    ...(b.reasoningReserveTokens != null ? { reasoningReserveTokens: asNumber(b.reasoningReserveTokens, 'reasoningReserveTokens', where) } : {}),
    ...(typeof b.canDisableThinking === 'boolean' ? { canDisableThinking: b.canDisableThinking } : {}),
    ...(b.maxParallelRequests != null ? { maxParallelRequests: asNumber(b.maxParallelRequests, 'maxParallelRequests', where) } : {}),
    ...(b.pricing != null ? { pricing: asPricing(b.pricing, where) } : {}),
    ...(typeof b.description === 'string' && b.description.trim() ? { description: b.description.trim() } : {}),
    ...(defaultThinkingMode ? { defaultThinkingMode } : {}),
    ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    ...(defaultResponseFormat ? { defaultResponseFormat } : {}),
    ...(promptCacheMode ? { promptCacheMode } : {})
  };
  if (def.reasoningEfforts?.length && def.supportsThinking !== true) {
    throw new Error(`llm-providers.json：${where} 声明了 reasoningEfforts 但未开 supportsThinking（矛盾）`);
  }
  /* 模型默认档位必须落在它自己声明的挡位里：写了 default 值却不声明该档，
     运行时那个默认永远发不出去（能力裁剪会把它挡掉），是典型的"文件里有、永远不生效"。 */
  if (def.defaultReasoningEffort && def.defaultReasoningEffort !== 'default'
    && !def.reasoningEfforts?.includes(def.defaultReasoningEffort)) {
    throw new Error(
      `llm-providers.json：${where} 的 defaultReasoningEffort=${def.defaultReasoningEffort} 不在 reasoningEfforts（${def.reasoningEfforts?.join('/') || '未声明'}）里`,
    );
  }
  return def;
}

/**
 * 解析模型的推理强度挡位声明（两种写法归一成数组）。
 * 数组 = 显式支持集（按词表校验、去重保序）；布尔 = 历史写法，true 折算成 low/high/max。
 */
export function parseReasoningEfforts(
  rawEfforts: unknown,
  rawLegacyFlag: unknown,
  where: string,
): string[] {
  if (Array.isArray(rawEfforts)) {
    const out: string[] = [];
    for (const item of rawEfforts) {
      const token = normalizeEffortToken(item, where); // where 带模型标识，报错能指到具体那台
      // 空串 = 该项没填（跳过）；同一个词写两遍只留一份，顺序即上屏顺序
      if (!token) continue;
      if (!out.includes(token)) out.push(token);
    }
    return out;
  }
  // 旧布尔字段：true = 历史默认三档；false / 缺省 = 不支持
  return rawLegacyFlag === true ? [...LEGACY_REASONING_EFFORTS] : [];
}

/**
 * 解析 llm-providers.json 文本 → 注册表快照。任何结构性问题直接抛错（带文件定位语义）。
 * 语义约定：文件存在但非法 = fail-loud；调用方（启动）不吞这个错。
 */
export function parseLlmProvidersConfig(raw: string): RegistrySnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`llm-providers.json 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('llm-providers.json：顶层必须是对象');
  }
  const root = parsed as Record<string, unknown>;
  if (!root.providers || typeof root.providers !== 'object' || Array.isArray(root.providers)) {
    throw new Error('llm-providers.json：缺少 providers 对象');
  }

  const providers: ProviderDefinition[] = [];
  for (const [providerId, value] of Object.entries(root.providers as Record<string, unknown>)) {
    if (!PROVIDER_ID_PATTERN.test(providerId)) {
      throw new Error(`llm-providers.json：provider id「${providerId}」非法（允许 [a-z0-9_-]）`);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`llm-providers.json：provider「${providerId}」必须是对象`);
    }
    const p = value as Record<string, unknown>;
    const baseUrl = typeof p.baseUrl === 'string' ? p.baseUrl.trim() : '';
    const apiKeyEnv = typeof p.apiKeyEnv === 'string' ? p.apiKeyEnv.trim() : '';
    if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
      throw new Error(`llm-providers.json：provider「${providerId}」的 baseUrl 必须以 http(s):// 开头`);
    }
    if (baseUrl && !apiKeyEnv) {
      throw new Error(`llm-providers.json：provider「${providerId}」声明了 baseUrl 就必须给 apiKeyEnv（密钥只走环境变量，严禁写进本文件）`);
    }
    if (!baseUrl && apiKeyEnv) {
      throw new Error(`llm-providers.json：provider「${providerId}」只有继承通道不应声明 apiKeyEnv`);
    }
    if (!p.models || typeof p.models !== 'object' || Array.isArray(p.models)) {
      throw new Error(`llm-providers.json：provider「${providerId}」缺少 models 对象`);
    }
    const endpoint = baseUrl ? { baseUrl, apiKeyEnv } : null;
    const models = Object.entries(p.models as Record<string, unknown>).map(([modelId, m]) =>
      parseModelEntry(providerId, String(p.name || providerId), endpoint, modelId, m)
    );
    const rawProviderCacheMode = typeof p.promptCacheMode === 'string' ? p.promptCacheMode.trim() : '';
    if (rawProviderCacheMode && !VALID_PROMPT_CACHE_MODES.has(rawProviderCacheMode)) {
      throw new Error(`llm-providers.json：provider「${providerId}」的 promptCacheMode 非法（允许 implicit | openai_key | anthropic_breakpoints）`);
    }
    const providerPromptCacheMode = rawProviderCacheMode ? (rawProviderCacheMode as PromptCacheMode) : undefined;
    // 跨 provider 重名合法（裸 id first-wins + 总览告警，见 applySnapshot）；provider 内 JSON 键天然唯一
    providers.push({
      id: providerId,
      name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : providerId,
      ...(typeof p.description === 'string' && p.description.trim() ? { description: p.description.trim() } : {}),
      enabled: p.enabled !== false,
      recommended: p.recommended === true,
      endpointSource: baseUrl ? 'own' : 'inherit',
      ...(baseUrl ? { baseUrl } : {}),
      ...(apiKeyEnv ? { apiKeyEnv } : {}),
      ...(typeof p.supportsSystemRole === 'boolean' ? { supportsSystemRole: p.supportsSystemRole } : {}),
      ...(providerPromptCacheMode ? { promptCacheMode: providerPromptCacheMode } : {}),
      models
    });
  }
  if (!providers.some((p) => p.enabled && p.models.length)) {
    throw new Error('llm-providers.json：没有任何 enabled 的 provider 提供模型（注册表为空会令全平台无法路由）');
  }

  const aliases: Record<string, string[]> = {};
  if (root.aliases != null) {
    if (typeof root.aliases !== 'object' || Array.isArray(root.aliases)) {
      throw new Error('llm-providers.json：aliases 必须是对象');
    }
    for (const [alias, members] of Object.entries(root.aliases as Record<string, unknown>)) {
      if (!/^[a-z0-9_-]+$/.test(alias)) {
        throw new Error(`llm-providers.json：别名「${alias}」非法（允许 [a-z0-9_-]）`);
      }
      if (!Array.isArray(members)) {
        throw new Error(`llm-providers.json：别名「${alias}」的成员必须是字符串数组`);
      }
      aliases[alias] = members.map((x) => String(x).trim()).filter(Boolean);
    }
  }

  const defaults: { chat: string; reasoning: string } = { chat: DEFAULT_MODELS.chat, reasoning: DEFAULT_MODELS.reasoning };
  if (root.defaults != null) {
    if (typeof root.defaults !== 'object' || Array.isArray(root.defaults)) {
      throw new Error('llm-providers.json：defaults 必须是对象');
    }
    const d = root.defaults as Record<string, unknown>;
    if (d.chat != null) {
      if (typeof d.chat !== 'string' || !d.chat.trim()) throw new Error('llm-providers.json：defaults.chat 必须是非空字符串');
      defaults.chat = d.chat.trim();
    }
    if (d.reasoning != null) {
      if (typeof d.reasoning !== 'string' || !d.reasoning.trim()) throw new Error('llm-providers.json：defaults.reasoning 必须是非空字符串');
      defaults.reasoning = d.reasoning.trim();
    }
  }

  return { models: providers.flatMap((p) => p.models), providers, aliases, defaults, source: 'file' };
}

function initFromDisk(): void {
  const configPath = resolveConfigPath();
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, 'utf-8');
  } catch {
    // 文件缺失 = 用内置兜底目录（fresh clone / 文件被挪走时后端必须能起）
    applySnapshot(buildEmbeddedFallback());
    return;
  }
  // 文件存在但非法 = fail-loud（静默回退会把运维配置错误藏起来）
  const snapshot = parseLlmProvidersConfig(raw);
  applySnapshot(snapshot);
  try { lastMtimeMs = fs.statSync(configPath).mtimeMs; } catch { lastMtimeMs = null; }
}
initFromDisk();

/**
 * 热重载：文件 mtime 变化时重读并原地更新注册表。
 * 解析失败时**保留上一次好目录**并把错误记入 status（运行中的服务不能因一次坏编辑崩溃）。
 * 由路由层在每次 resolve 前调用（stat 开销远小于一次 LLM 调用）。
 * `force` = 跳过 mtime 短路，供管理台写接口用：同一毫秒内连续两次保存时 mtime 可能不变，
 * 靠 mtime 判断会「写进去了但运行时没换」，那就成了最难查的一类不一致。
 */
export function reloadLlmProvidersIfChanged(force = false): { reloaded: boolean; error: string | null } {
  const configPath = resolveConfigPath();
  let st: fs.Stats;
  try {
    st = fs.statSync(configPath);
  } catch {
    lastReloadError = `配置文件不可读：${configPath}`;
    return { reloaded: false, error: lastReloadError };
  }
  if (!force && lastMtimeMs !== null && st.mtimeMs === lastMtimeMs && activeSource === 'file') {
    lastReloadError = null;
    return { reloaded: false, error: null };
  }
  try {
    const snapshot = parseLlmProvidersConfig(fs.readFileSync(configPath, 'utf-8'));
    applySnapshot(snapshot);
    lastMtimeMs = st.mtimeMs;
    lastReloadError = null;
    return { reloaded: true, error: null };
  } catch (e) {
    lastReloadError = e instanceof Error ? e.message : String(e);
    return { reloaded: false, error: lastReloadError };
  }
}

/** 注册表加载状态（model-registry 总览/健康检查用）。 */
export function getLlmRegistryStatus(): RegistryStatus {
  return { path: resolveConfigPath(), source: activeSource, mtimeMs: lastMtimeMs, lastError: lastReloadError };
}

/** 全部 provider 条目（含 enabled=false 的示例/停用条目，供总览与前端展示全貌）。 */
export function getProviderCatalog(): ProviderDefinition[] {
  return activeProviders;
}

/** 运行时生效的别名默认值（跟随配置文件；DEFAULT_MODELS 仅为兼容快照）。 */
export function getModelDefaults(): { chat: string; reasoning: string } {
  return { ...activeDefaults };
}

/**
 * 解析模型引用：`providerId/modelId` 限定式（仅当命中已注册供应商+目录内模型）或裸 id。
 * 未命中返回 null —— 调用方按「字面量透传」（历史行为：未知 id 原样发给上游）处理。
 */
export function resolveModelRef(ref: string): { providerId: string; modelId: string; definition: ModelDefinition } | null {
  const value = String(ref || '').trim();
  if (!value) return null;
  const slash = value.indexOf('/');
  if (slash > 0) {
    const def = QUALIFIED_MODEL_MAP.get(value);
    if (def) return { providerId: def.providerId, modelId: def.id, definition: def };
  }
  const bare = MODEL_MAP.get(value);
  if (bare) return { providerId: bare.providerId, modelId: bare.id, definition: bare };
  return null;
}

/**
 * 配置里的模型引用能否落到已注册目录：别名 → 展开成员、裸 id / `providerId/modelId` 限定式 → 命中 MAP。
 * 空值视为「未配置」返回 true（交给下游 env/兜底，不算漂移）。
 * 读 call-time 注册表，天然跟随热重载；供启动期告警与模型总览漂移检测复用（#177：
 * 平台默认/技能绑定指向目录外模型时，运行时会因无可用渠道 transport 失败且被静默兜底）。
 */
export function resolvesToRegisteredModel(
  ref: string | null | undefined,
  aliasOverrides?: Record<string, string[] | null | undefined> | null
): boolean {
  const value = String(ref ?? '').trim();
  if (!value) return true;
  if (isModelAlias(value)) {
    // getModelAliasMembers 已过滤未注册/重复项：有成员 = 至少能选中一个目录内模型
    return getModelAliasMembers(value, aliasOverrides ?? undefined).length > 0;
  }
  return resolveModelRef(value) !== null;
}

// ---------------------------------------------------------------------------
// 历史查询 API（签名与语义不变；全部读 call-time 状态，天然跟随热重载）
// ---------------------------------------------------------------------------

/** 是否为已声明的逻辑别名（大小写不敏感）。 */
export function isModelAlias(value: string): boolean {
  const key = String(value || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(MODEL_ALIASES, key);
}

/**
 * 展开别名成员：DB 覆盖优先，其次配置文件注册表；过滤未注册/重复的模型 id，保留声明顺序。
 */
export function getModelAliasMembers(
  alias: string,
  overrides?: Record<string, string[] | null | undefined> | null
): string[] {
  const key = String(alias || '').trim().toLowerCase();
  const override = overrides?.[key];
  const declared = (override && override.length ? override : MODEL_ALIASES[key]) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of declared) {
    const trimmed = typeof id === 'string' ? id.trim() : '';
    if (!trimmed || seen.has(trimmed) || !MODEL_MAP.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * 检查是否为支持 Thinking Mode 的模型
 */
export function supportsThinkingMode(modelId: string): boolean {
  const model = MODEL_MAP.get(modelId);
  return model?.supportsThinking ?? false;
}

/**
 * 模型是否声明支持图片输入（见 ModelDefinition.vision）。
 * 未登记到注册表的模型按 false 处理——带图请求宁缺勿滥，明确报错好过上游静默丢图。
 */
export function supportsVision(modelId: string): boolean {
  const model = MODEL_MAP.get(String(modelId || '').trim());
  return model?.vision === true;
}

/** 已下线/已停用模型 id：兜底目录、回显与写入校验都不得让它们复活。
 *  deepseek-v4-flash：2026-10 上游下线（官方仍可能路由到 V4.1 Flash，但不再作为目录项）；
 *  deepseek-chat / deepseek-reasoner：2026-07-24 官方停用；
 *  deepseek-v4-pro 现作为「可选」模型登记，不再列入停用名单。 */
const RETIRED_MODEL_IDS = new Set(['deepseek-v4-flash', 'deepseek-chat', 'deepseek-reasoner']);

/** 是否已下线模型 id（大小写不敏感）。 */
export function isRetiredModelId(modelId: string): boolean {
  return RETIRED_MODEL_IDS.has(String(modelId || '').trim().toLowerCase());
}

/**
 * 纯能力判定（不读模块状态），便于矩阵测试：
 * - 显式 `supportsSystemRole` 永远优先；
 * - 未声明时按端点来源：`inherit`（平台通道）默认折叠，`own`（自带 baseUrl）默认保留 system；
 * - 无 provider（未登记/用户自有模型）默认保留 system。
 */
export function providerAcceptsSystemRole(
  provider: Pick<ProviderDefinition, 'endpointSource' | 'supportsSystemRole'> | null | undefined
): boolean {
  if (!provider) return true;
  if (typeof provider.supportsSystemRole === 'boolean') return provider.supportsSystemRole;
  return provider.endpointSource === 'own';
}

/**
 * 供应商/通道路由是否接受原生 `role:'system'`（见 ProviderDefinition.supportsSystemRole）。
 *
 * 默认值按**端点来源**分：
 * - `inherit`（沿用平台通道，历史上是会静默丢弃 system 的聚合网关）→ 默认 **false**（折叠）；
 *   未显式声明的旧注册表/批跑配置因此保持 2026-09-22 事故后的安全行为；
 * - `own`（供应商自带 baseUrl，标准 OpenAI 兼容）与未登记的 providerId
 *   （用户自带模型、env 兜底、skill 覆盖）→ 默认 **true**（保留 system 角色）。
 * 显式 `supportsSystemRole` 永远优先。
 */
export function providerSupportsSystemRole(providerId: string): boolean {
  const id = String(providerId || '').trim();
  if (!id) return true;
  return providerAcceptsSystemRole(activeProviders.find((p) => p.id === id));
}

/**
 * 检查是否为 DeepSeek V4 模型（兼容旧逻辑）。
 * 语义就是「已下线的 v4-flash / v4-pro」——保留旧名供既有调用方使用。
 */
export function isDeepSeekV4Model(modelId: string): boolean {
  return isRetiredModelId(modelId);
}

/**
 * 检查是否为 DeepSeek 推理模型
 */
export function isReasoningModel(modelId: string): boolean {
  const model = MODEL_MAP.get(modelId);
  return model?.tier === 'reasoning';
}

/**
 * 获取模型的显示标签
 */
export function getModelLabel(modelId: string): string {
  return MODEL_MAP.get(modelId)?.label ?? modelId;
}

/**
 * 获取模型的输出 token 上限（上游硬限制）；未知模型返回 null（由调用方决定默认 floor）。
 */
export function getModelMaxOutputTokens(modelId: string): number | null {
  return MODEL_MAP.get(modelId)?.maxOutputTokens ?? null;
}

/** 取模型完整定义（能力注册表入口）。 */
export function getModelDefinition(modelId: string): ModelDefinition | undefined {
  return MODEL_MAP.get(modelId);
}

/** 调用方未声明输出预算时的模型级缺省值；未配置返回 null。 */
export function getModelDefaultMaxTokens(modelId: string): number | null {
  return MODEL_MAP.get(modelId)?.defaultMaxTokens ?? null;
}

/**
 * 模型级生成默认（思考模式 / 强度 / 输出格式）。
 * 未配置或值为 'default' 的字段返回 undefined，交给平台默认；运行时优先级见 ModelDefinition 注释。
 */
export function getModelGenerationDefaults(modelId: string): {
  thinkingMode?: 'enabled' | 'disabled';
  reasoningEffort?: string;
  responseFormat?: 'none' | 'json_object';
} {
  const def = MODEL_MAP.get(modelId);
  return {
    ...(def?.defaultThinkingMode && def.defaultThinkingMode !== 'default'
      ? { thinkingMode: def.defaultThinkingMode }
      : {}),
    ...(def?.defaultReasoningEffort && def.defaultReasoningEffort !== 'default'
      ? { reasoningEffort: def.defaultReasoningEffort }
      : {}),
    ...(def?.defaultResponseFormat && def.defaultResponseFormat !== 'default'
      ? { responseFormat: def.defaultResponseFormat }
      : {})
  };
}

/** 开启思考时为推理预留的额外 token 预算（与输出预算分离）；未配置返回 0。 */
export function getModelReasoningReserveTokens(modelId: string): number {
  return MODEL_MAP.get(modelId)?.reasoningReserveTokens ?? 0;
}

/** 模型声明的推理强度挡位（空数组 = 不支持该字段）。 */
export function getModelReasoningEfforts(modelId: string): string[] {
  return MODEL_MAP.get(modelId)?.reasoningEfforts ?? [];
}

/** 模型是否支持 `reasoning_effort` 字段（至少要声明一档）。 */
export function supportsReasoningEffort(modelId: string): boolean {
  return getModelReasoningEfforts(modelId).length > 0;
}

/** 模型是否接受某一具体挡位（传进来的值不在它声明的集合里 = 发了也没用）。 */
export function modelAcceptsReasoningEffort(modelId: string, effort: string): boolean {
  return getModelReasoningEfforts(modelId).includes(effort);
}

/**
 * 验证模型 ID 是否有效
 */
export function isValidModel(modelId: string): boolean {
  return MODEL_MAP.has(modelId);
}

/**
 * 获取所有模型 ID 列表（用于验证和配置）
 */
export function getAllModelIds(): string[] {
  return AVAILABLE_MODELS.map((m) => m.id);
}

/**
 * 解析模型/通道生效的前缀缓存协议模式（模型级声明 > 模型所属 provider 声明 > route provider 声明 > 'implicit'）。
 */
export function resolvePromptCacheMode(modelId: string, providerId?: string): PromptCacheMode {
  const modelRef = modelId ? resolveModelRef(modelId) : undefined;
  if (modelRef?.definition.promptCacheMode) return modelRef.definition.promptCacheMode;
  const targetProviderId = modelRef?.providerId || providerId;
  if (targetProviderId) {
    const provider = activeProviders.find((p) => p.id === targetProviderId);
    if (provider?.promptCacheMode) return provider.promptCacheMode;
  }
  return 'implicit';
}
