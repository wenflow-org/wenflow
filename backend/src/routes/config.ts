import { Router } from 'express';
import {
  AVAILABLE_MODELS,
  MODELS_BY_TIER,
  getProviderCatalog,
  getModelDefaults,
  reloadLlmProvidersIfChanged
} from '../config/models.config';

const router = Router();

/**
 * GET /api/config/available-models
 * 获取所有可用的模型列表（含供应商维度）。
 *
 * 目录来自 File-as-Truth（config/llm-providers.json，经 models.config 加载，支持热重载）；
 * models 条目自带 providerId/providerName/providerEndpoint，前端选择器按供应商分组。
 * providers 仅返回 enabled 的条目（示例/停用条目走管理端 model-registry 总览）。
 *
 * 这是**无需认证**的公开端点：providers 只回展示用字段。上游 `baseUrl`、密钥环境变量名
 * `apiKeyEnv`、`keyConfigured` 属于内部拓扑/凭据存在性信息，只走管理端 model-registry。
 */
type PublicProviderSource = ReturnType<typeof getProviderCatalog>[number];

/** 公开供应商视图：只保留模型选择器需要的展示字段，绝不透出上游端点或密钥环境变量名。 */
export function toPublicProvider(p: PublicProviderSource) {
  return {
    id: p.id,
    name: p.name,
    description: p.description ?? null,
    recommended: p.recommended,
    endpointSource: p.endpointSource,
    modelIds: p.models.map((m) => m.id)
  };
}

router.get('/available-models', (req, res) => {
  // 读路径同样触发热重载检查：改完 llm-providers.json 刷新选择器即可见，无需等下一次 LLM 调用
  reloadLlmProvidersIfChanged();
  const providers = getProviderCatalog()
    .filter((p) => p.enabled)
    .map(toPublicProvider);
  res.json({
    success: true,
    data: {
      models: AVAILABLE_MODELS,
      providers,
      defaults: getModelDefaults(),
      byTier: {
        chat: MODELS_BY_TIER.chat,
        reasoning: MODELS_BY_TIER.reasoning
      }
    }
  });
});

/**
 * GET /api/config/model-ids
 * 获取所有模型 ID（用于验证）
 */
router.get('/model-ids', (req, res) => {
  res.json({
    success: true,
    data: AVAILABLE_MODELS.map((m) => m.id)
  });
});

export default router;
