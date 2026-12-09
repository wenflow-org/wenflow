import prisma from '../../config/database';
import systemPrisma from '../../config/system-database';
import { logger } from '../../utils/logger';
import { CallerInfo, ResolvedRoute } from './types';
import { getAgentRequestTimeoutInfo } from '../../services/agentRequestTimeout.service';
import { decryptSecret, SecretCryptoError } from '../../utils/secret-crypto';
import { endpointsMatch } from '../../utils/endpoint-identity';
import { selectModelForAlias } from './model-alias';
import { reloadLlmProvidersIfChanged, resolveModelRef, supportsVision, getModelGenerationDefaults } from '../../config/models.config';
import { resolveProviderApiKey } from '../../services/provider-secrets.service';
import { getSkillReliabilityProfile } from '../../config/skill-reliability-profiles';

const PLATFORM_KEY_CONTEXT = 'system.platform_api_configs.apiKey';
const SKILL_KEY_CONTEXT = 'system.skill_model_configs.apiKey';
const USER_KEY_CONTEXT = 'main.user_api_configs.apiKey';
const USER_AGENT_KEY_CONTEXT = 'main.user_agent_model_configs.apiKey';

/**
 * 路由层输出预算兜底（2026-12-09 由 2000 提到 64000）。
 *
 * 2000 是历史遗留值，远低于注册表里各模型的 `defaultMaxTokens`（32768）。网关在
 * `finish_reason=length` 时已改判 `TRUNCATED_OUTPUT` 失败（见 executor.ts），兜底值定得太低
 * 会把「本来写得完的回复」变成整轮失败：实测 dev 库 4438 次成功调用里有 10 次踩到
 * `finish_reason=length`，其中 2000/2047/2048 三档正是被这个量级的预算截断的。
 *
 * 64000 与 `prompts/core/*.yaml` 里长产出技能的声明值同档；真正的上限仍由模型能力
 * `maxOutputTokens` 在 `resolve-llm-call-params` 里 clamp，这里只是「没人配时的合理默认」。
 */
const DEFAULT_ROUTE_MAX_TOKENS = 64_000;

interface Config {
  providerId: string;
  endpoint: string;
  apiKey: string;
  model: string;
  /** 该模型是否声明支持图片输入（llm-providers.json `vision: true`；2026-10-18 #123） */
  vision?: boolean;
  reasoningModel?: string;
  thinkingMode?: 'default' | 'enabled' | 'disabled';
  reasoningEffort?: string;
  /** 通道级结构化输出默认（user-provider 继承 platform 通道设置；skill paramOverrides 仍可覆盖） */
  responseFormat?: 'none' | 'json_object';
  temperature: number;
  maxTokens: number;
  privateNetworkPolicy: ResolvedRoute['privateNetworkPolicy'];
}

/**
 * 学习对话链技能（2026-10-02 模型分组 A/B 拍板）：用户自有 provider 上仅这些技能用
 * 用户自己的模型（agnes 组的 A/B 靶面 = 对话学生本尊：goal 阶段对话 + learn 阶段对话）；
 * 路径/评估/收尾链技能按 skill_model_configs 绑定走 ds（好 key、质量锚定——path 生成
 * 质量锚定整条学习路径）。
 */
export const LEARN_DIALOGUE_SKILLS = new Set([
  'teaching-turn',
  'simulation-learn-turn',
  'simulation-epistemic-grounding',
  'teaching-peer-reinforcement',
  'profile-adaptive-copy',
  'profile-learning-predict',
  'simulation-goal-dialogue',
  // 2026-10-05：跑批把 ds 空出来（外部测试零影响）——这两条一并纳入用户模型优先集。
  // 只有「调用链从用户自有 provider 起步」（有 user-agent 绑定的上下文，跑批 admin 即此）
  // 才走用户模型；外部测试者无绑定 → 技能行 ds 照常生效。
  'goal-conversation',
  'teaching-opening',
  // 2026-10-10：teaching-wrapup 与上两条同境——绑定链上技能行 ds 落到无 ds 通道的分组
  //（实测「No available channel for deepseek-v4.1-flash under group 周卡」8/8 全灭，
  // wrapup 是链上唯一既被绑定又钉 ds 的环节，整晚 completed 课总结全退 fallback）。
  // 收口本就是学习对话链的一环，随链走用户模型；外部测试者无绑定不受影响。
  'teaching-wrapup',
]);

/** 解析 skill_model_configs.paramOverrides（JSON）。非对象/坏 JSON 一律视为未覆盖。 */
function parseSkillParamOverrides(raw: unknown): ResolvedRoute['skillParamOverrides'] {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const b = parsed as Record<string, unknown>;
  const num = (v: unknown): number | null | undefined => (v === null ? null : (typeof v === 'number' && Number.isFinite(v) ? v : undefined));
  const temperature = num(b.temperature);
  const topP = num(b.topP);
  const maxTokens = num(b.maxTokens);
  const maxAttempts = typeof b.maxAttempts === 'number'
    && Number.isInteger(b.maxAttempts)
    && b.maxAttempts >= 1
    && b.maxAttempts <= 5
    ? b.maxAttempts
    : undefined;
  // 'json_object' = 强制 JSON；'none' = 显式关掉通道默认（null 语义不适用，字符串枚举）
  const responseFormat = typeof b.responseFormat === 'string' && ['json_object', 'none'].includes(b.responseFormat.trim().toLowerCase())
    ? b.responseFormat.trim().toLowerCase()
    : undefined;
  if (temperature === undefined && topP === undefined && maxTokens === undefined && maxAttempts === undefined && responseFormat === undefined) return null;
  return {
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
    ...(responseFormat !== undefined ? { responseFormat } : {}),
  };
}


type PlatformConfigCache = {
  loaded: boolean;
  value: Awaited<ReturnType<APIRouter['getPlatformConfigRecord']>> | null;
};

export class APIRouter {
  /** 热重载错误只在该报错文本变化时记一次，避免每次 resolve 刷日志 */
  private lastLoggedReloadError: string | null = null;

  private resolveBaseEndpoint(): string {
    return (process.env.AI_API_URL || '').trim() || 'https://api.openai.com/v1';
  }

  /**
   * 供应商自带端点覆盖（llm-providers.json File-as-Truth）：
   * 解析后的模型所属供应商声明了 baseUrl ⇒ endpoint/apiKey 整体切到该供应商；
   * key 解析顺序 **管理台写入的密文（provider_secrets）→ apiKeyEnv 环境变量**，两处都没有 = 明确报错，
   * 不带病调用（管理台 BYOK 表单填的密钥落库，文件里只留环境变量名做兜底，见 provider-secrets.service.ts）。
   * 用户自带 provider（source user-*）不受覆盖——用户模型身份属于用户自己的供应商空间。
   */
  private async applyProviderEndpoint(route: ResolvedRoute): Promise<ResolvedRoute> {
    if (route.source === 'user-provider' || route.source === 'user-agent-override') return route;
    const ref = resolveModelRef(route.model || '');
    if (!ref) return route;
    // 限定式引用统一还原为上游字面 id：配置空间可用 provider/model，请求空间只认裸 id
    if (!ref.definition.providerEndpoint) {
      return ref.definition.id === route.model ? route : { ...route, model: ref.definition.id };
    }
    const { apiKeyEnv } = ref.definition.providerEndpoint;
    const resolved = await resolveProviderApiKey(ref.providerId, apiKeyEnv);
    if (!resolved) {
      throw new Error(
        `模型「${ref.definition.id}」所属供应商「${ref.providerId}」尚未配置密钥（管理台「模型与接入」填写，或部署环境设置 ${apiKeyEnv}）。请配置后重试。`
      );
    }
    return {
      ...route,
      model: ref.definition.id,
      endpoint: ref.definition.providerEndpoint.baseUrl,
      apiKey: resolved.apiKey,
      privateNetworkPolicy: 'runtime',
      source: 'provider-endpoint'
    };
  }

  private withRequestTimeout(route: ResolvedRoute, agentId?: string): ResolvedRoute {
    const timeoutInfo = getAgentRequestTimeoutInfo(agentId);
    return {
      ...route,
      timeoutMs: route.timeoutMs ?? timeoutInfo.requestTimeoutMs,
      timeoutSource: route.timeoutSource
        ?? (timeoutInfo.requestTimeoutSource === 'agent-override' ? 'agent-override' : 'environment-default'),
    };
  }

  private resolveModel(configModel?: string | null, aliasOverrides?: Record<string, string[]> | null): string {
    const model = (configModel || process.env.AI_MODEL || '').trim();
    if (!model) {
      throw new Error('AI model is not configured. Set admin defaultModel or AI_MODEL.');
    }
    // 逻辑别名（chat / light …）展开为具体部署；具体模型 id 原样返回
    return selectModelForAlias(model, { overrides: aliasOverrides })?.model ?? model;
  }

  /* 2026-11-04 用户「为什么还在区分默认推理和对话，没有这个了。所谓的推理，是取决于使用者
     开启的思考强度」：撤掉 resolveReasoningModel 与 resolveSkillReasoningDefault。
     平台只有一个默认模型；某个 Skill 要不要长思考由它的 thinkingMode / reasoningEffort 决定，
     而不是「推理档换一个模型」。此前 tier=reasoning 且未配模型的 Skill 会改走平台推理默认，
     那是「两档模型」的遗留——现在一律走基础路由模型。 */

  /** platform_api_configs 的别名覆盖（此前为只回显的死字段，现作为别名映射的动态来源）。 */
  private platformAliasOverrides(config: {
    chatModels?: string | null;
    reasoningModels?: string | null;
    lightModels?: string | null;
  }): Record<string, string[]> {
    const parse = (raw?: string | null): string[] => {
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
      } catch {
        return [];
      }
    };
    return {
      chat: parse(config.chatModels),
      reasoning: parse(config.reasoningModels),
      light: parse(config.lightModels)
    };
  }

  async resolve(caller: CallerInfo, userId?: string): Promise<ResolvedRoute> {
    // File-as-Truth 目录热重载：mtime 变了就地换注册表；坏文件保留上一次好目录，只记日志
    const reload = reloadLlmProvidersIfChanged();
    if (reload.error && reload.error !== this.lastLoggedReloadError) {
      this.lastLoggedReloadError = reload.error;
      logger.warn('[api-gateway] llm-providers.json 热重载失败，沿用上一次目录', { errorMessage: reload.error });
    } else if (!reload.error && this.lastLoggedReloadError) {
      this.lastLoggedReloadError = null;
      logger.info('[api-gateway] llm-providers.json 已恢复并热重载成功');
    }

    const platformCache: PlatformConfigCache = { loaded: false, value: null };

    if (caller.skillId) {
      const inheritedRoute = await this.resolveBaseRoute(caller, userId, platformCache);
      const skillRoute = await this.getSkillConfig(caller.skillId, inheritedRoute, platformCache);
      let route = skillRoute || inheritedRoute;
      // 守门 judge 必须关闭思考模式，避免审查调用因推理延长而拖慢发布链路。
      if (caller.skillId === 'semantic-freeze-judge') {
        route = { ...route, thinkingMode: 'disabled', reasoningEffort: 'default' };
      }
      // 技能级单次超时（2026-12-01）：KC 映射/评审这类 enrichment 不再等满平台 600s；
      // 只向下收敛，skill_model_configs 显式更小时以更小者为准。
      const reliability = getSkillReliabilityProfile(caller.skillId);
      if (reliability?.requestTimeoutMs) {
        route = {
          ...route,
          timeoutMs: Math.min(route.timeoutMs ?? reliability.requestTimeoutMs, reliability.requestTimeoutMs),
          timeoutSource: 'skill-override'
        };
      }
      return this.withRequestTimeout(await this.applyProviderEndpoint(route), caller.agentId);
    }

    return this.withRequestTimeout(await this.applyProviderEndpoint(await this.resolveBaseRoute(caller, userId, platformCache)), caller.agentId);
  }

  private async resolveBaseRoute(
    caller: CallerInfo,
    userId?: string,
    platformCache?: PlatformConfigCache
  ): Promise<ResolvedRoute> {
    if (userId && caller.agentId) {
      const userOverride = await this.getUserOverride(userId, caller.agentId);
      if (userOverride) {
        return this.withRequestTimeout({
          ...userOverride,
          providerType: 'openai-compatible',
          source: 'user-agent-override'
        }, caller.agentId);
      }
    }

    if (userId) {
      const userProvider = await this.getUserProvider(userId);
      if (userProvider) {
        return this.withRequestTimeout({
          ...userProvider,
          providerType: 'openai-compatible',
          source: 'user-provider'
        }, caller.agentId);
      }
    }

    // agent_model_configs 幽灵优先级已于 2026-10-08 摘除（决定 2026-09-24 落笔，
    // doc/MODEL_GATEWAY_DESIGN.md §422）：全库无业务写入方（仅历史迁移脚本），
    // 该 hop 让路由冷路径多一次查询且语义误导。表与迁移脚本保留，仅摘解析链。
    const platformDefault = await this.getPlatformDefault(platformCache);
    return this.withRequestTimeout(platformDefault, caller.agentId);
  }

  private async getSkillConfig(
    skillId: string,
    inheritedRoute: ResolvedRoute,
    platformCache?: PlatformConfigCache
  ): Promise<ResolvedRoute | null> {
    try {
      const config = await systemPrisma.skill_model_configs.findFirst({
        where: {
          skillId,
          enabled: true,
        },
      });

      if (!config) {
        return null;
      }

      const configuredEndpoint = (config.endpoint || '').trim();
      const configuredApiKey = configuredEndpoint
        ? decryptSecret(config.apiKey, SKILL_KEY_CONTEXT) || ''
        : '';
      const endpointChanged = Boolean(configuredEndpoint)
        && !endpointsMatch(configuredEndpoint, inheritedRoute.endpoint);
      const endpoint = configuredEndpoint || inheritedRoute.endpoint;
      // 用户自有端点侦测按 source 判（路由 origin 的权威标记）。2026-10-08 96d9d11b（拍板 #7）
      // 把用户端点策略从写死 public-only 改 runtime 后，旧的「策略===public-only」嗅探断链——
      // 学习对话链「用户模型权威」静默失效（router.test 当晚抓到，model 被skill行顶掉）。
      const inheritedUserEndpoint =
        inheritedRoute.source === 'user-provider' || inheritedRoute.source === 'user-agent-override';
      const apiKey = endpointChanged
        ? configuredApiKey
        : inheritedUserEndpoint
          ? inheritedRoute.apiKey
          : configuredApiKey || inheritedRoute.apiKey;
      const privateNetworkPolicy = endpointChanged ? 'runtime' : inheritedRoute.privateNetworkPolicy;
      const source = endpointChanged || (!inheritedUserEndpoint && Boolean(configuredApiKey))
        ? 'platform'
        : inheritedRoute.source;

      // 平台别名覆盖是全局的模型身份重映射:skill 显式模型同样生效(此前仅平台默认路由生效)
      // 用户自有 provider（user-provider/public-only）分层归属（2026-10-02 A/B 拍板）：
      //   学习对话链技能 → 用户自己的模型（agnes A/B 靶面）；
      //   其余技能（goal/path/评估/收尾链）→ skill 绑定照常生效（ds 好 key，质量锚定）。
      const platformRecord = platformCache?.loaded
        ? platformCache.value
        : await this.getPlatformConfigRecord();
      if (platformCache && !platformCache.loaded) {
        platformCache.loaded = true;
        platformCache.value = platformRecord;
      }
      const overrides = platformRecord ? this.platformAliasOverrides(platformRecord) : null;
      const userModelWins = inheritedUserEndpoint && LEARN_DIALOGUE_SKILLS.has(skillId);
      /* 2026-11-04：模型选择不再分档。Skill 自己写了模型就用它，没写就沿用基础路由
         （最终落到平台那一个默认模型）；要不要长思考由 thinkingMode / reasoningEffort 决定。
         此前这里还有一条「tier=reasoning 且未配模型 → 走平台推理默认」的继承分支，已随
         「默认推理模型」这个概念一并撤除。 */
      const model = userModelWins
        ? inheritedRoute.model
        : config.model
          ? this.resolveModel(config.model, overrides)
          : inheritedRoute.model;
      // 生成参数优先级（2026-10-24）：Skill 显式配置 > 最终模型的模型默认 > 平台默认。
      // 平台默认这里直接读平台行，不再用 inheritedRoute——后者可能带着「平台默认模型」的
      // 模型级默认，技能换过模型时会张冠李戴。
      const modelDefaults = getModelGenerationDefaults(model);
      const platformThinking = platformRecord ? (platformRecord.defaultThinkingMode || 'default') : inheritedRoute.thinkingMode;
      const platformEffort = platformRecord ? (platformRecord.defaultReasoningEffort || 'default') : inheritedRoute.reasoningEffort;
      const platformResponse = platformRecord
        ? this.normalizeResponseFormat(platformRecord.defaultResponseFormat)
        : inheritedRoute.responseFormat;
      return {
        ...inheritedRoute,
        providerId: `skill:${skillId}`,
        endpoint,
        apiKey,
        model,
        // 视觉能力跟随**最终生效模型**（2026-10-18 #123）：skill 绑定换过模型时，
        // 不能沿用父级路线（平台默认）的 vision 标志，否则带图请求打到无视觉模型上。
        vision: supportsVision(model),
        // 标记 skill 级是否显式指定了模型（供 resolve-llm-call-params 决定优先级）；
        // 用户自有端点上学习对话链的模型由用户的 chatModel 决定，skill 绑定未生效 → 不标 explicit
        modelExplicit: Boolean(config.model) && !userModelWins,
        thinkingMode: this.normalizeThinkingMode(config.thinkingMode || modelDefaults.thinkingMode || platformThinking),
        reasoningEffort: this.normalizeReasoningEffort(config.reasoningEffort || modelDefaults.reasoningEffort || platformEffort),
        responseFormat: modelDefaults.responseFormat
          ? this.normalizeResponseFormat(modelDefaults.responseFormat)
          : platformResponse,
        // 2026-09-28 配置体系优化：skill 级参数覆盖（paramOverrides JSON）经路由透传；
        // temperature/maxTokens 列本身仍是 deprecated 占位。
        // 上层字段级优先级见 services/resolve-llm-call-params.ts 头注释。
        skillParamOverrides: parseSkillParamOverrides(config.paramOverrides),
        // 路由仅继承上层 temperature/maxTokens，供未声明 prompt/覆盖的调用回退
        temperature: inheritedRoute.temperature,
        maxTokens: inheritedRoute.maxTokens,
        timeoutMs: config.requestTimeoutMs == null
          ? inheritedRoute.timeoutMs
          : Math.min(600_000, Math.max(10_000, config.requestTimeoutMs)),
        timeoutSource: config.requestTimeoutMs != null ? 'skill-override' : inheritedRoute.timeoutSource,
        privateNetworkPolicy,
        source,
      };
    } catch (error) {
      logger.error('[api-gateway] fetch skill config failed', {
        skillId,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      if (error instanceof SecretCryptoError) throw error;
      return null;
    }
  }

  private async getUserOverride(userId: string, agentId: string): Promise<Config | null> {
    try {
      const config = await prisma.user_agent_model_configs.findFirst({
        where: {
          userId,
          agentId,
          enabled: true
        }
      });

      if (!config) {
        return null;
      }

      const platformConfig = await this.getPlatformConfigRecord();

      const customEndpoint = (config.endpoint || '').trim();
      const customApiKey = customEndpoint
        ? decryptSecret(config.apiKey, USER_AGENT_KEY_CONTEXT) || ''
        : '';

      const model = this.resolveModel(
        config.model || platformConfig?.defaultModel,
        platformConfig ? this.platformAliasOverrides(platformConfig) : null
      );

      return {
        providerId: `user-agent:${userId}:${agentId}`,
        endpoint: customEndpoint || platformConfig?.apiUrl || this.resolveBaseEndpoint(),
        apiKey: customEndpoint
          ? customApiKey
          : this.resolvePlatformApiKey(platformConfig, platformConfig?.apiUrl || this.resolveBaseEndpoint()),
        model,
        // 与 skill 路由同口径：能力跟随最终模型声明（2026-10-18 #123）
        vision: supportsVision(model),
        thinkingMode: 'default',
        reasoningEffort: 'default',
        temperature: config.temperature ?? platformConfig?.defaultTemperature ?? 0.7,
        maxTokens: config.maxTokens ?? platformConfig?.defaultMaxTokens ?? DEFAULT_ROUTE_MAX_TOKENS,
        // 用户自选 agent 端点与平台端点同口径：跟随管理员网络策略（2026-10-08 纪元 2 拍板）
        privateNetworkPolicy: 'runtime'
      };
    } catch (error) {
      logger.error('[api-gateway] fetch user agent override failed', {
        userId,
        agentId,
        errorMessage: error instanceof Error ? error.message : String(error)
      });
      if (error instanceof SecretCryptoError) throw error;
      return null;
    }
  }

  private async getUserProvider(userId: string): Promise<Config | null> {
    try {
      const config = await prisma.user_api_configs.findUnique({
        where: { userId },
        select: {
          endpoint: true,
          apiKey: true,
          chatModel: true,
          reasoningModel: true,
          enabled: true
        }
      });

      if (!config || !config.enabled || !config.endpoint || !config.apiKey) {
        return null;
      }

      // user-provider 与平台同渠道时继承其思考模式/强度/结构化输出默认
      // （此前硬编码 'default' → 上游预思考开启，path-gen 类长任务被烧慢超时）
      let responseFormat: 'none' | 'json_object' = 'none';
      let thinkingMode: 'default' | 'enabled' | 'disabled' = 'default';
      let reasoningEffort = 'default';
      try {
        const plat = await systemPrisma.platform_api_configs.findUnique({
          where: { id: 'platform' },
          select: { defaultResponseFormat: true, defaultThinkingMode: true, defaultReasoningEffort: true }
        });
        responseFormat = this.normalizeResponseFormat(plat?.defaultResponseFormat);
        thinkingMode = this.normalizeThinkingMode(plat?.defaultThinkingMode || 'default');
        reasoningEffort = this.normalizeReasoningEffort(plat?.defaultReasoningEffort || 'default');
      } catch { /* 读不到按默认 */ }

      const userChatModel = this.resolveModel(config.chatModel);
      return {
        providerId: `user-provider:${userId}`,
        endpoint: config.endpoint,
        apiKey: decryptSecret(config.apiKey, USER_KEY_CONTEXT) || '',
        // 用户自有 provider:模型身份是用户自己的供应商空间,不套平台别名覆盖(有意豁免)
        model: userChatModel,
        // 用户自带模型不在平台注册表内 → 无声明即视为**无视觉**（保守拒绝带图请求并提示，
        // 而不是静默丢图；要在自定义端点用视觉模型，需在 llm-providers.json 里声明 vision 后加入注册表）
        vision: supportsVision(userChatModel),
        reasoningModel: config.reasoningModel ? this.resolveModel(config.reasoningModel) : undefined,
        thinkingMode,
        reasoningEffort,
        responseFormat,
        temperature: 0.7,
        maxTokens: DEFAULT_ROUTE_MAX_TOKENS,
        // 用户自有 provider：开发者自选端点（内网/外网都可以），跟随管理员网络策略
        // （allowPrivateNetwork / privateNetworkHosts 白名单），不再写死 public-only。
        // 2026-10-08 拍板：模拟真实情景——开发者自己决定走什么网络。
        privateNetworkPolicy: 'runtime'
      };
    } catch (error) {
      logger.error('[api-gateway] fetch user provider failed', {
        userId,
        errorMessage: error instanceof Error ? error.message : String(error)
      });
      if (error instanceof SecretCryptoError) throw error;
      return null;
    }
  }

  private async getPlatformConfigRecord() {
    return systemPrisma.platform_api_configs.findFirst({
      where: { id: 'platform' },
      select: {
        apiUrl: true,
        apiKey: true,
        defaultModel: true,
        defaultTemperature: true,
        defaultMaxTokens: true,
        reasoningEndpoint: true,
        lightEndpoint: true,
        chatModels: true,
        reasoningModels: true,
        lightModels: true,
        defaultThinkingMode: true,
        defaultReasoningEffort: true,
        defaultResponseFormat: true,
      }
    });
  }

  private resolvePlatformApiKey(
    config: {
      apiUrl?: string | null;
      apiKey?: string | null;
      reasoningEndpoint?: string | null;
      lightEndpoint?: string | null;
    } | null,
    targetEndpoint?: string | null
  ): string {
    const configuredApiKey = decryptSecret(config?.apiKey, PLATFORM_KEY_CONTEXT) || '';
    const configuredEndpoint = (config?.apiUrl || '').trim();
    const target = (targetEndpoint || configuredEndpoint || this.resolveBaseEndpoint()).trim();
    const configuredTargets = [
      configuredEndpoint,
      config?.reasoningEndpoint,
      config?.lightEndpoint
    ].filter((endpoint): endpoint is string => Boolean(endpoint));
    if (configuredApiKey
      && configuredEndpoint
      && configuredTargets.some(endpoint => endpointsMatch(endpoint, target))) {
      return configuredApiKey;
    }
    return endpointsMatch(target, this.resolveBaseEndpoint()) ? process.env.AI_API_KEY || '' : '';
  }

  private normalizeThinkingMode(value?: string | null): 'default' | 'enabled' | 'disabled' {
    const normalized = (value || '').trim().toLowerCase();
    if (normalized === 'enabled' || normalized === 'disabled') {
      return normalized;
    }
    if (normalized === 'on') {
      return 'enabled';
    }
    if (normalized === 'off') {
      return 'disabled';
    }
    return 'default';
  }

  /**
   * 挡位归一：只做去空白与空值回落，**不按平台词表过滤**。
   *
   * 2026-11-05 用户「应该放开允许填写挡位，和具体请求参数」：取值是上游定义的，
   * 平台这一层没有资格把 xhigh / dynamic 这类自家词改写成 default——那样它永远发不出去，
   * 而且失败是静默的。放行哪一档由 thinking-policy 按**模型声明的 reasoningEfforts** 裁，
   * 那才是知道「这台模型认什么词」的地方。
   */
  private normalizeReasoningEffort(value?: string | null): string {
    const normalized = (value || '').trim();
    return normalized || 'default';
  }

  private async getPlatformDefault(platformCache?: PlatformConfigCache): Promise<ResolvedRoute> {
    try {
      const config = platformCache?.loaded
        ? platformCache.value
        : await systemPrisma.platform_api_configs.findFirst({
            where: {
              id: 'platform'
            }
          });
      if (platformCache && !platformCache.loaded) {
        platformCache.loaded = true;
        platformCache.value = config;
      }

      if (!config) {
        return this.getFallbackConfig();
      }

      const platformModel = this.resolveModel(config.defaultModel, this.platformAliasOverrides(config));
      // 模型级生成默认优先于平台默认（2026-10-24）：模型编辑里显式设过就用它，
      // 未设（'default'/缺省）仍走平台 defaultThinkingMode / defaultReasoningEffort / defaultResponseFormat。
      const modelDefaults = getModelGenerationDefaults(platformModel);
      return {
        providerId: 'platform',
        endpoint: config.apiUrl || this.resolveBaseEndpoint(),
        apiKey: this.resolvePlatformApiKey(config, config.apiUrl || this.resolveBaseEndpoint()),
        model: platformModel,
        vision: supportsVision(platformModel),
        thinkingMode: this.normalizeThinkingMode(modelDefaults.thinkingMode || config.defaultThinkingMode || 'default'),
        reasoningEffort: this.normalizeReasoningEffort(modelDefaults.reasoningEffort || config.defaultReasoningEffort || 'default'),
        responseFormat: this.normalizeResponseFormat(modelDefaults.responseFormat ?? config.defaultResponseFormat),
        temperature: config.defaultTemperature ?? 0.7,
        maxTokens: config.defaultMaxTokens ?? DEFAULT_ROUTE_MAX_TOKENS,
        privateNetworkPolicy: 'runtime',
        providerType: 'openai-compatible',
        source: 'platform'
      };
    } catch (error) {
      logger.error('[api-gateway] fetch platform config failed', {
        errorMessage: error instanceof Error ? error.message : String(error)
      });
      if (error instanceof SecretCryptoError) throw error;
      return this.getFallbackConfig();
    }
  }

  private getFallbackConfig(): ResolvedRoute {
    const fallbackModel = this.resolveModel();
    return {
      providerId: 'env-default',
      endpoint: this.resolveBaseEndpoint(),
      apiKey: process.env.AI_API_KEY || '',
      model: fallbackModel,
      vision: supportsVision(fallbackModel),
      thinkingMode: 'default',
      reasoningEffort: 'default',
      responseFormat: 'none',
      temperature: 0.7,
      maxTokens: DEFAULT_ROUTE_MAX_TOKENS,
      privateNetworkPolicy: 'runtime',
      providerType: 'openai-compatible',
      source: 'env-fallback'
    };
  }

  private normalizeResponseFormat(value?: string | null): 'none' | 'json_object' {
    return (value || '').trim().toLowerCase() === 'json_object' ? 'json_object' : 'none';
  }
}
