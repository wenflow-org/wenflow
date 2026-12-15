// API配置管理服务 - 持久化版本
import { logger } from '../../utils/logger';
import { safeHttpRequest } from '../../utils/safe-http';
import systemPrisma from '../../config/system-database';
import { getAPIGateway } from '../../gateway/api-gateway';
import { decryptSecret, encryptSecret, SecretCryptoError } from '../../utils/secret-crypto';
import { endpointsMatch, resolveEndpointBoundSecret } from '../../utils/endpoint-identity';
import { isPlaceholderApiKey } from '../../utils/api-key-placeholder';
import { inferModelType } from '../../config/model-type';

const prisma = systemPrisma;

export interface APIConfig {
  apiUrl: string;
  apiKey: string;
  availableModels: string[];
  /** 平台默认模型：没单独指定模型的 Skill 都走它。平台只有这一个默认——
      2026-11-04 起不再有 defaultReasoningModel，推理与否由该 Skill 的思考模式 / 推理强度决定。 */
  defaultModel: string;
  defaultEvaluationModel: string;
  defaultTemperature?: number;
  defaultMaxTokens?: number;
  /** 平台默认思考模式：default(跟随模型/上游) | enabled | disabled */
  defaultThinkingMode?: string;
  /** 平台默认思考强度：default | minimal | low | medium | high | max（实际哪几档能发由模型声明的
   *  reasoningEfforts 决定，见 gateway/api-gateway/thinking-policy.ts） */
  defaultReasoningEffort?: string;
  /** 平台默认结构化输出：none（默认，行为不变）| json_object（json 媒介技能解码层强制 JSON） */
  defaultResponseFormat?: string;
  reasoningEndpoint?: string;
  lightEndpoint?: string;
  chatModels?: string[];
  reasoningModels?: string[];
  lightModels?: string[];
  /** 连接健康快照（由管理台「连接并拉取 / 重新拉取」写入，随连接域保存） */
  connectionStatus?: string;
  lastCheckedAt?: Date | string | null;
}

const defaultConfig: APIConfig = {
  apiUrl: process.env.AI_API_URL || '',
  apiKey: process.env.AI_API_KEY || '',
  availableModels: [],
  defaultModel: process.env.AI_MODEL || '',
  // 评估默认的 env 种子：随 AI_MODEL_REASONING 一起退役（2026-11-04），改由平台默认模型兜底。
  // 仅影响全新安装的初值——已有库里 defaultEvaluationModel 是持久化值，getConfig 优先取它。
  defaultEvaluationModel: process.env.AI_MODEL || '',
  defaultTemperature: 0.7,
  // 2026-12-09 由 2048 提到 64000：2048 是历史遗留的极小预算，配合网关把
  // finish_reason=length 改判 TRUNCATED_OUTPUT 失败后，长回复会被整轮判失败。
  // 这里只影响**全新安装**的初值；已有库以持久化值为准（迁移另行抬升存量）。
  defaultMaxTokens: 64000,
  defaultThinkingMode: 'default',
  defaultReasoningEffort: 'default',
  defaultResponseFormat: 'none',
  reasoningEndpoint: undefined,
  lightEndpoint: undefined,
  chatModels: [],
  reasoningModels: [],
  lightModels: [],
};

function safeParseStringArray(raw: string | null | undefined, field: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch (error) {
    logger.warn(`[apiConfig] ${field} JSON 解析失败，已忽略该列避免整份配置回退`, {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/**
 * #142：文档占位 key（sk-your-api-key 等）按「未配置」处理——返回空串，
 * 使 apiKeyConfigured:false、/readyz 报 warning、真实调用走「未配置」失败而非神秘 401。
 * 非空占位只告警一次（getConfig 是热路径，每次 readyz/请求都打日志会刷屏）；
 * 只写「占位值」字样，绝不输出 key 内容。空串静默放行（本就是未配置）。
 */
let warnedPlaceholderKey = false;
function normalizeConfiguredApiKey(value: string): string {
  if (!isPlaceholderApiKey(value)) return value;
  if (value.trim()) {
    if (!warnedPlaceholderKey) {
      warnedPlaceholderKey = true;
      logger.warn('[api-config] AI_API_KEY 为文档占位值（如 sk-your-api-key），已按「未配置」处理；请填入真实密钥（.env 或管理端）');
    }
    return '';
  }
  return '';
}

class APIConfigService {
  /**
   * 获取当前配置（从数据库读取）
   */
  async getConfig(): Promise<APIConfig> {
    try {
      const dbConfig = await prisma.platform_api_configs.findUnique({
        where: { id: 'platform' },
      });

      if (dbConfig) {
        const configuredEndpoint = (dbConfig.apiUrl || '').trim();
        const apiUrl = configuredEndpoint || defaultConfig.apiUrl;
        const configuredApiKey = decryptSecret(dbConfig.apiKey, 'system.platform_api_configs.apiKey') || '';
        const resolvedApiKey = configuredEndpoint
          ? configuredApiKey
            || (endpointsMatch(configuredEndpoint, defaultConfig.apiUrl) ? defaultConfig.apiKey : '')
          : defaultConfig.apiKey;
        return {
          apiUrl,
          apiKey: normalizeConfiguredApiKey(resolvedApiKey),
          availableModels: dbConfig.availableModels 
            ? dbConfig.availableModels.split(',').filter(m => m.trim()) 
            : defaultConfig.availableModels,
          defaultModel: dbConfig.defaultModel || defaultConfig.defaultModel,
          defaultEvaluationModel: dbConfig.defaultEvaluationModel || defaultConfig.defaultEvaluationModel,
          defaultTemperature: dbConfig.defaultTemperature ?? defaultConfig.defaultTemperature,
          defaultMaxTokens: dbConfig.defaultMaxTokens ?? defaultConfig.defaultMaxTokens,
          defaultThinkingMode: dbConfig.defaultThinkingMode || defaultConfig.defaultThinkingMode,
          defaultReasoningEffort: dbConfig.defaultReasoningEffort || defaultConfig.defaultReasoningEffort,
          defaultResponseFormat: dbConfig.defaultResponseFormat === 'json_object' ? 'json_object' : 'none',
          reasoningEndpoint: dbConfig.reasoningEndpoint || undefined,
          lightEndpoint: dbConfig.lightEndpoint || undefined,
          chatModels: safeParseStringArray(dbConfig.chatModels, 'chatModels'),
          reasoningModels: safeParseStringArray(dbConfig.reasoningModels, 'reasoningModels'),
          lightModels: safeParseStringArray(dbConfig.lightModels, 'lightModels'),
        };
      }

      return {
        ...defaultConfig,
        // #142：env 兜底 key 同样过滤占位值（首部署照抄 .env.example 的主路径）
        apiKey: normalizeConfiguredApiKey(defaultConfig.apiKey),
      };
    } catch (error) {
      logger.error('获取 API 配置失败:', error);
      if (error instanceof SecretCryptoError) throw error;
      return {
        ...defaultConfig,
        apiKey: normalizeConfiguredApiKey(defaultConfig.apiKey),
      };
    }
  }

  /**
   * 更新 API 配置（保存到数据库）
   */
  async updateConfig(newConfig: Partial<APIConfig>): Promise<APIConfig> {
    try {
      const currentConfig = await this.getConfig();
      const mergedConfig = {
        ...currentConfig,
        ...newConfig,
      };
      // #142：管理端误存占位值（照抄文档模板）时按空处理——不持久化假 key，
      // 保存响应的 apiKeyConfigured 也如实报未配置。
      if (isPlaceholderApiKey(mergedConfig.apiKey)) mergedConfig.apiKey = '';
      const parsedLastCheckedAt = mergedConfig.lastCheckedAt
        ? new Date(mergedConfig.lastCheckedAt)
        : undefined;
      const validLastCheckedAt = parsedLastCheckedAt && !Number.isNaN(parsedLastCheckedAt.getTime())
        ? parsedLastCheckedAt
        : undefined;

      await prisma.platform_api_configs.upsert({
        where: { id: 'platform' },
        update: {
          apiUrl: mergedConfig.apiUrl,
          apiKey: encryptSecret(mergedConfig.apiKey, 'system.platform_api_configs.apiKey'),
          availableModels: mergedConfig.availableModels.join(',') || null,
          defaultModel: mergedConfig.defaultModel,
          defaultEvaluationModel: mergedConfig.defaultEvaluationModel,
          defaultTemperature: mergedConfig.defaultTemperature,
          defaultMaxTokens: mergedConfig.defaultMaxTokens,
          defaultThinkingMode: mergedConfig.defaultThinkingMode || 'default',
          defaultReasoningEffort: mergedConfig.defaultReasoningEffort || 'default',
          defaultResponseFormat: (mergedConfig.defaultResponseFormat || 'none').trim().toLowerCase() === 'json_object' ? 'json_object' : 'none',
          reasoningEndpoint: mergedConfig.reasoningEndpoint || null,
          lightEndpoint: mergedConfig.lightEndpoint || null,
          chatModels: mergedConfig.chatModels ? JSON.stringify(mergedConfig.chatModels) : null,
          reasoningModels: mergedConfig.reasoningModels ? JSON.stringify(mergedConfig.reasoningModels) : null,
          lightModels: mergedConfig.lightModels ? JSON.stringify(mergedConfig.lightModels) : null,
          ...(typeof mergedConfig.connectionStatus === 'string'
            ? { connectionStatus: mergedConfig.connectionStatus }
            : {}),
          ...(validLastCheckedAt ? { lastCheckedAt: validLastCheckedAt } : {}),
          updatedAt: new Date(),
        },
        create: {
          id: 'platform',
          apiUrl: mergedConfig.apiUrl,
          apiKey: encryptSecret(mergedConfig.apiKey, 'system.platform_api_configs.apiKey'),
          availableModels: mergedConfig.availableModels.join(',') || null,
          defaultModel: mergedConfig.defaultModel,
          defaultEvaluationModel: mergedConfig.defaultEvaluationModel,
          defaultTemperature: mergedConfig.defaultTemperature,
          defaultMaxTokens: mergedConfig.defaultMaxTokens,
          defaultThinkingMode: mergedConfig.defaultThinkingMode || 'default',
          defaultReasoningEffort: mergedConfig.defaultReasoningEffort || 'default',
          defaultResponseFormat: (mergedConfig.defaultResponseFormat || 'none').trim().toLowerCase() === 'json_object' ? 'json_object' : 'none',
          reasoningEndpoint: mergedConfig.reasoningEndpoint || null,
          lightEndpoint: mergedConfig.lightEndpoint || null,
          chatModels: mergedConfig.chatModels ? JSON.stringify(mergedConfig.chatModels) : null,
          reasoningModels: mergedConfig.reasoningModels ? JSON.stringify(mergedConfig.reasoningModels) : null,
          lightModels: mergedConfig.lightModels ? JSON.stringify(mergedConfig.lightModels) : null,
          ...(typeof mergedConfig.connectionStatus === 'string'
            ? { connectionStatus: mergedConfig.connectionStatus }
            : {}),
          ...(validLastCheckedAt ? { lastCheckedAt: validLastCheckedAt } : {})
        },
      });

      logger.info('API 配置已保存到数据库:', {
        apiUrl: mergedConfig.apiUrl,
        availableModels: mergedConfig.availableModels.length,
        defaultModel: mergedConfig.defaultModel,
      });
      getAPIGateway().invalidateCache();

      return mergedConfig;
    } catch (error) {
      logger.error('保存 API 配置失败:', error);
      throw error;
    }
  }

  /**
   * 重置为默认配置
   */
  async resetConfig(): Promise<APIConfig> {
    try {
      await prisma.platform_api_configs.delete({
        where: { id: 'platform' },
      });

      logger.info('API 配置已重置为默认值');
      getAPIGateway().invalidateCache();
      return { ...defaultConfig, apiKey: normalizeConfiguredApiKey(defaultConfig.apiKey) };
    } catch (error) {
      logger.error('重置 API 配置失败:', error);
      return { ...defaultConfig, apiKey: normalizeConfiguredApiKey(defaultConfig.apiKey) };
    }
  }

  /**
   * 获取 OpenAI 兼容的客户端配置
   */
  async getOpenAIConfig() {
    const config = await this.getConfig();
    const normalizedBase = String(config.apiUrl || '').trim().replace(/\/$/, '');

    return {
      baseURL: normalizedBase.endsWith('/v1') ? normalizedBase : `${normalizedBase}/v1`,
      apiKey: config.apiKey,
    };
  }

  /**
   * 测试 API 连接
   */
  async testConnection(testUrl?: string, testKey?: string): Promise<{ 
    success: boolean; 
    models?: string[]; 
    /** 每个上游模型的软分类（对话 / 向量 / 重排 / 其它）：前端「推荐对话」视图据此过滤 */
    modelOptions?: Array<{ id: string; inferredType: ReturnType<typeof inferModelType> }>;
    error?: string;
    modelsCount?: number;
  }> {
    const config = await this.getConfig();
    const url = String(testUrl || config.apiUrl || '').trim();
    const key = resolveEndpointBoundSecret(url, testKey, config.apiUrl, config.apiKey);

    if (!url || !key) {
      return { 
        success: false, 
        error: '服务地址或 API Key 未配置' 
      };
    }

    try {
      const normalizedBase = String(url).trim().replace(/\/$/, '');
      const modelsEndpoint = normalizedBase.endsWith('/v1')
        ? `${normalizedBase}/models`
        : `${normalizedBase}/v1/models`;

      const response = await safeHttpRequest<{ data?: Array<{ id: string }> }>(modelsEndpoint, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${key}`,
        },
      });

      if (response.status >= 200 && response.status < 300) {
        const data = response.data;
        const models = data.data?.map(m => m.id) || [];
        
        logger.info('API 连接测试成功', {
          url: url,
          modelsCount: models.length,
        });

        return { 
          success: true, 
          models,
          modelOptions: models.map((id) => ({ id, inferredType: inferModelType(id) })),
          modelsCount: models.length 
        };
      } else {
        const errorMsg = `HTTP ${response.status}: ${response.statusText}`;
        logger.error('API 连接测试失败:', errorMsg);

        return { 
          success: false, 
          error: errorMsg 
        };
      }
    } catch (error: unknown) {
      const message = error instanceof Error
        ? error.message
        : error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
          ? (error as { message: string }).message
          : String(error);
      logger.error('API 连接测试错误:', message);
      return { 
        success: false, 
        error: message 
      };
    }
  }

  /**
   * 获取平台默认配置（不暴露完整 apiKey）
   */
  async getPlatformDefault(): Promise<{
    endpoint: string;
    apiKeyStatus: string;
    chatModel: string;
    evaluationModel: string;
    availableModels: string[];
    connectionStatus: string;
    lastCheckedAt: Date | null;
  }> {
    const config = await this.getConfig();
    const dbConfig = await prisma.platform_api_configs.findUnique({
      where: { id: 'platform' },
    });

    return {
      endpoint: config.apiUrl,
      apiKeyStatus: config.apiKey ? '已配置' : '未配置',
      chatModel: config.defaultModel,
      evaluationModel: config.defaultEvaluationModel,
      availableModels: config.availableModels,
      connectionStatus: dbConfig?.connectionStatus || 'unknown',
      lastCheckedAt: dbConfig?.lastCheckedAt || null,
    };
  }
}

export default new APIConfigService();
