import { Router } from 'express';
import { embedTexts, rerankDocuments, EmbeddingError } from '../../services/embedding';
import { resolveInfraModelsBaseUrl, type InfraModelKind } from '../../services/embedding/infra-config';
import { inferModelType } from '../../config/model-type';
import apiConfigService from '../../services/platform/api-config.service';
import { decide } from '../../services/decision';
import {
  InfraConfigError,
  getInfraModelsView,
  loadInfraModelConfig,
  saveInfraModels,
  type InfraModelsUpdateInput,
} from '../../services/embedding/infra-config.service';
import { setAuditAction, setAuditAfter } from '../../middleware/audit-context';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, isAppError } from '../../core/app-error';

const router = Router();

/**
 * PUT / 输入透传给 infra-config.service（字段级校验与 provider 白名单都在 service），
 * 路由只保证「请求体是对象」（缺省给 `{}`），未知字段透传，避免把旧客户端字段剥掉。
 */
const infraModelsUpdateBodySchema = z.object({
  embedding: z.unknown().optional(),
  rerank: z.unknown().optional(),
  decision: z.unknown().optional(),
  required: z.unknown().optional(),
}).passthrough().prefault({});

/** 拉取清单：kind 只认三种，未知值按 embedding 处理（与 infraKindOf 同语义）。 */
const infraModelsPullBodySchema = z.object({
  kind: z.enum(['embedding', 'rerank', 'decision']).optional().catch('embedding'),
  endpoint: z.unknown().optional(),
  apiKey: z.unknown().optional(),
}).passthrough().prefault({});

/** 连通性测试：kind 同上；model 仅字符串生效，非字符串按未指定处理（handler 保留 typeof 判定）。 */
const infraModelsTestBodySchema = z.object({
  kind: z.enum(['embedding', 'rerank', 'decision']).optional().catch('embedding'),
  model: z.unknown().optional(),
}).passthrough().prefault({});

/** 只接受三种已知 kind；未知值按 embedding 处理（保持旧客户端兼容）。 */
function infraKindOf(value: unknown): InfraModelKind {
  if (value === 'rerank') return 'rerank';
  if (value === 'decision') return 'decision';
  return 'embedding';
}

/**
 * 基础设施模型（embedding / rerank / decision）配置。
 *
 * 2026-10-20 用户拍板：embedding/rerank 是平台必需基础设施，和 LLM 一样走平台配置，
 * 不是插件。2026-12-01 决策模型也迁入同一套平台模型能力，但保持可选。
 * 配置落 platform_settings.infraModels，密钥落 provider_secrets 密文；
 * 环境变量只作首次部署与回落。
 *
 * 读取是管理端「模型与接入 → 接入与模型 → 基础设施模型」卡的数据源；
 * PUT 只写配置与密钥，不触发流程；POST /test 发一次真实最小请求验证连通性。
 */
router.get('/', async (_req, res, next) => {
  try {
    res.json({ success: true, data: await getInfraModelsView() });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : String(error), { status: 500, expose: true }));
  }
});

router.put('/', validateBody(infraModelsUpdateBodySchema), async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as InfraModelsUpdateInput;
    const data = await saveInfraModels(body);
    setAuditAction(res, 'infra-models-update', { targetType: 'infra-models', targetId: 'infra-models' });
    setAuditAfter(res, {
      ...body,
      embedding: body.embedding ? { ...body.embedding, apiKey: body.embedding.apiKey ? '***' : undefined } : undefined,
      rerank: body.rerank ? { ...body.rerank, apiKey: body.rerank.apiKey ? '***' : undefined } : undefined,
      decision: body.decision ? { ...body.decision, apiKey: body.decision.apiKey ? '***' : undefined } : undefined,
    });
    res.json({ success: true, data });
  } catch (error) {
    if (error instanceof InfraConfigError) {
      next(new AppError(error.message, { status: error.status, code: error.code }));
      return;
    }
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : String(error), { status: 500, expose: true }));
  }
});

/**
 * 上游模型清单（P1 2026-11-04）：让向量 / 重排卡也能像对话模型一样「拉一份上游清单再挑」，
 * 不必手打模型 ID（用户「它每一个接口都独立的自己去拉就行了」）。
 *
 * 用**已保存**的那条连接去拉：复用时取对话卡的地址与密钥，独立服务时取它自己的配置。
 * 端点从该能力的 endpoint 反推 base——它自己是带类型路径的（`…/v1/embeddings`、`…/v1/rerank`），
 * 剥掉类型段再交给 testConnection（它按 `/v1` 约定补齐 `/models`）。
 * 返回的是上游全量清单，按用途过滤交给界面（role 判据与对话侧同一套）。
 */
router.post('/pull', validateBody(infraModelsPullBodySchema), async (req, res, next) => {
  const kind = infraKindOf(req.body?.kind);
  if (kind === 'decision') {
    // SystemOne 端点是判定协议，不提供 OpenAI 风格的 /models 清单；模型 ID 直接填写。
    next(new BadRequestError('决策模型不支持拉取清单，请直接填写模型 ID。'));
    return;
  }
  try {
    const runtime = await loadInfraModelConfig();
    const entry = runtime[kind];
    const savedEndpoint = String(entry.endpoint || '').trim();
    const savedKey = String(entry.apiKey || '').trim();
    /* 独立服务时允许带草稿连接：用户「填地址和 key → 拉取 → 选模型」是自然顺序，
       不该逼他先保存一次再拉。地址没换时留空的密钥沿用已保存的那把；
       地址换了就绝不回退（不能把旧密钥发给一个还没验证过的新端点，与接入页同一判据）。 */
    const draftEndpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
    const draftKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
    const endpoint = draftEndpoint || savedEndpoint;
    const endpointChanged = Boolean(draftEndpoint) && draftEndpoint !== savedEndpoint;
    if (endpointChanged && !draftKey) {
      throw new BadRequestError('换服务地址后需要重新填密钥再拉取。');
    }
    const apiKey = draftKey || savedKey;
    if (!endpoint || !apiKey) {
      throw new BadRequestError(
        '这条能力还没有可用连接：先填服务地址与密钥，或切到「复用对话模型的连接」。',
      );
    }
    // 剥掉类型路径段回到 base（`…/v1/embeddings` → `…/v1`），testConnection 再按约定拼 /models
    const base = resolveInfraModelsBaseUrl(endpoint);
    const result = await apiConfigService.testConnection(base, apiKey);
    if (!result.success) {
      throw new BadRequestError(result.error || '拉取模型清单失败');
    }
    res.json({
      success: true,
      data: {
        kind,
        endpoint: base,
        models: result.models ?? [],
        /* 与对话侧同一套软分类（`inferModelType`）：向量 / 重排弹窗按它筛清单，
           前端不再自己维护一份「名字里带 embedding / rerank」的词表。 */
        modelOptions: (result.models ?? []).map((id) => ({ id, inferredType: inferModelType(id) })),
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : String(error), { status: 500, expose: true }));
  }
});

router.post('/test', validateBody(infraModelsTestBodySchema), async (req, res) => {
  const kind = infraKindOf(req.body?.kind);
  /* 指定模型（2026-11-05 模型池）：一条连接可能挂着好几个模型，
     行内「测试」测的必须是**那一行**的模型，否则 B 行会显示 A 的结果。
     不传仍测当前启用项（连接级调用方保持原语义）。 */
  const requestedModel = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
  const modelOverride = requestedModel ? { model: requestedModel } : {};
  setAuditAction(res, 'infra-models-test', { targetType: 'infra-models', targetId: kind });
  try {
    if (kind === 'decision') {
      // 用一次最小 SystemOne 判定验证端点 + 密钥 + 模型；不生成文本。
      const result = await decide(
        {
          state: { 测试: '平台决策模型连通性测试' },
          questions: {
            healthy: {
              type: 'noul',
              instructions: '该服务是否正常工作？只需给出概率，不需要生成文本。',
            },
          },
          ...modelOverride,
        },
        { timeoutMs: 15_000 },
      );
      res.json({
        success: true,
        data: {
          ok: true,
          kind,
          provider: result.provider,
          model: result.model,
          answers: Object.keys(result.answers).length,
          latencyMs: result.latencyMs,
        },
      });
      return;
    }
    if (kind === 'embedding') {
      const result = await embedTexts(
        { input: ['平台基础设施连通性测试'], ...modelOverride },
        { timeoutMs: 15_000 },
      );
      res.json({
        success: true,
        data: {
          ok: true,
          kind,
          provider: result.provider,
          model: result.model,
          dimensions: result.vectors[0]?.embedding.length ?? 0,
          latencyMs: result.latencyMs,
        },
      });
      return;
    }
    const result = await rerankDocuments(
      {
        query: '学习动机',
        documents: ['自我决定理论认为胜任感、自主性与归属感影响内在动机。', '报名流程与缴费说明。'],
        ...modelOverride,
      },
      { timeoutMs: 15_000 },
    );
    res.json({
      success: true,
      data: {
        ok: true,
        kind,
        provider: result.provider,
        model: result.model,
        results: result.results.length,
        latencyMs: result.latencyMs,
      },
    });
  } catch (error) {
    res.json({
      success: true,
      data: {
        ok: false,
        kind,
        error: error instanceof Error ? error.message : String(error),
        ...(error instanceof EmbeddingError ? { code: error.code } : {}),
      },
    });
  }
});

export default router;
