import { Router } from 'express';
import skillModelConfigService from '../../services/skill-registry/skill-model-config.service';
import { preserveConfiguredSecret, toSecretSafeResponse } from '../../utils/secret-redaction';
import { normalizeEndpointIdentity } from '../../utils/endpoint-identity';
import { getPlatformReliabilitySettings } from '../../services/agents/reliability-settings.service';
import { buildVisionBindingWarning } from '../../config/vision-capability';
import { scanAuthoritativePromptFiles } from '../../composers/prompt-files/loader';
import apiConfigService from '../../services/platform/api-config.service';
import { setAuditAction, setAuditBefore, setAuditAfter } from '../../middleware/audit-context';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { BadRequestError, isAppError, NotFoundError } from '../../core/app-error';
import { RETRY_BUDGET_HARD_LIMITS } from '../../gateway/api-gateway/retry-budget';
import type { SkillModelConfig } from '../../services/skill-registry/skill-model-config.service';

const router = Router();

const MAX_SKILL_REQUEST_TIMEOUT_MS = 600_000;
const MAX_SKILL_LOGICAL_RETRIES = RETRY_BUDGET_HARD_LIMITS.maxLogicalRetries;
const SKILL_IDS_EMPTY_MESSAGE = 'skillIds 不能为空';
const REQUEST_TIMEOUT_MESSAGE = `requestTimeoutMs 必须是 10000 到 ${MAX_SKILL_REQUEST_TIMEOUT_MS} 的整数或 null`;
const MAX_LOGICAL_RETRIES_MESSAGE = `maxLogicalRetries 必须是 0 到 ${MAX_SKILL_LOGICAL_RETRIES} 的整数或 null`;
const ENDPOINT_TYPE_MESSAGE = 'endpoint 必须是字符串或 null';

/**
 * 批量套用：skillIds 为必填非空数组（逐项 String 由 handler 完成，保持旧口径）；
 * 其余字段形状自由，参数范围/冲突/兜底链均在 handler 内校验。
 */
const bulkApplySkillModelConfigBodySchema = z.object({
  // 非数组按空数组处理（同旧 `Array.isArray(...) ? ... : []`），再落到「不能为空」文案。
  skillIds: z.preprocess(
    (value) => (Array.isArray(value) ? value : []),
    z.array(z.unknown()).min(1, SKILL_IDS_EMPTY_MESSAGE),
  ),
  endpoint: z.unknown().optional(),
  apiKey: z.unknown().optional(),
  model: z.unknown().optional(),
  clearModel: z.unknown().optional(),
  paramOverrides: z.unknown().optional(),
  tier: z.unknown().optional(),
  thinkingMode: z.unknown().optional(),
  reasoningEffort: z.unknown().optional(),
  requestTimeoutMs: z.unknown().optional(),
  maxLogicalRetries: z.unknown().optional(),
  enabled: z.unknown().optional(),
}).passthrough();

/**
 * 单技能配置更新：只把「类型 + 数值区间」搬进 schema；endpoint/apiKey 绑定、
 * 平台上限、paramOverrides 明细仍由 handler 按原顺序校验（错误文案不变）。
 */
const updateSkillModelConfigBodySchema = z.object({
  tier: z.unknown().optional(),
  model: z.unknown().optional(),
  thinkingMode: z.unknown().optional(),
  reasoningEffort: z.unknown().optional(),
  endpoint: z.string({
    error: (iss) => (iss.input === undefined ? ENDPOINT_TYPE_MESSAGE : ENDPOINT_TYPE_MESSAGE),
  }).nullable().optional(),
  apiKey: z.unknown().optional(),
  paramOverrides: z.unknown().optional(),
  requestTimeoutMs: z.number({ error: REQUEST_TIMEOUT_MESSAGE })
    .int(REQUEST_TIMEOUT_MESSAGE)
    .min(10_000, REQUEST_TIMEOUT_MESSAGE)
    .max(MAX_SKILL_REQUEST_TIMEOUT_MS, REQUEST_TIMEOUT_MESSAGE)
    .nullable()
    .optional(),
  maxLogicalRetries: z.number({ error: MAX_LOGICAL_RETRIES_MESSAGE })
    .int(MAX_LOGICAL_RETRIES_MESSAGE)
    .min(0, MAX_LOGICAL_RETRIES_MESSAGE)
    .max(MAX_SKILL_LOGICAL_RETRIES, MAX_LOGICAL_RETRIES_MESSAGE)
    .nullable()
    .optional(),
  enabled: z.unknown().optional(),
  temperature: z.unknown().optional(),
  maxTokens: z.unknown().optional(),
}).passthrough().prefault({});

/** endpoint 必须带 scheme（executor.resolveChatCompletionsUrl 才能拼出合法 URL） */
function hasValidScheme(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

const GHOST_PREFIX = 'skill:'; // 前缀行=展示名，运行时按裸 skillId 读取，写它无效

/** 参数覆盖校验：{temperature:0..2, topP:0..1, maxTokens:256..131072, maxAttempts:1..5, responseFormat:'json_object'|'none'}，null=清空 */
function validateParamOverrides(raw: unknown):
  { ok: true; value: Record<string, number | string> | null } | { ok: false; error: string } {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'paramOverrides 必须是对象或 null' };
  const b = raw as Record<string, unknown>;
  const out: Record<string, number | string> = {};
  if (b.temperature !== undefined && b.temperature !== null) {
    const v = Number(b.temperature);
    if (!Number.isFinite(v) || v < 0 || v > 2) return { ok: false, error: 'temperature 须在 0 到 2 之间' };
    out.temperature = v;
  }
  if (b.topP !== undefined && b.topP !== null) {
    const v = Number(b.topP);
    if (!Number.isFinite(v) || v <= 0 || v > 1) return { ok: false, error: 'topP 须在 0 到 1 之间' };
    out.topP = v;
  }
  if (b.maxTokens !== undefined && b.maxTokens !== null) {
    const v = Number(b.maxTokens);
    if (!Number.isInteger(v) || v < 256 || v > 131072) return { ok: false, error: 'maxTokens 须是 256 到 131072 的整数' };
    out.maxTokens = v;
  }
  if (b.maxAttempts !== undefined && b.maxAttempts !== null) {
    const v = Number(b.maxAttempts);
    if (!Number.isInteger(v) || v < 1 || v > 5) return { ok: false, error: 'maxAttempts 须是 1 到 5 的整数' };
    out.maxAttempts = v;
  }
  // 读写对称（2026-10-21）：router.parseSkillParamOverrides 一直支持 responseFormat，
  // 但写路径此前静默丢弃，导致「界面写了 json_object、运行时没生效」。
  if (b.responseFormat !== undefined && b.responseFormat !== null) {
    const v = String(b.responseFormat).toLowerCase();
    if (v !== 'json_object' && v !== 'none') {
      return { ok: false, error: "responseFormat 只能是 json_object 或 none" };
    }
    out.responseFormat = v;
  }
  return { ok: true, value: out };
}

/**
 * 配置体系（2026-09-28 起，取代 Phase 2 只读路由模式）：
 * skill_model_configs = 运行时绑定层——路由（endpoint/key）、模型（tier/model/thinking/effort）、
 * 参数覆盖（paramOverrides：temperature/topP/maxTokens，缺字段=不覆盖）。
 * 生成参数默认仍由 File-as-Truth（agent_prompts ACTIVE）提供，被覆盖时以覆盖为准，
 * 生效值与来源以 GET /:skillId 的 generationParams.sources 投影为准。
 */
function pickEditableConfig(body: Record<string, unknown>): Partial<SkillModelConfig> {
  return {
    tier: body?.tier as string | undefined,
    model: body?.model as string | null | undefined,
    thinkingMode: body?.thinkingMode as string | null | undefined,
    reasoningEffort: body?.reasoningEffort as string | null | undefined,
    endpoint: body?.endpoint as string | null | undefined,
    apiKey: body?.apiKey as string | null | undefined,
    paramOverrides: (body?.paramOverrides ?? undefined) as string | null | undefined,
    requestTimeoutMs: body?.requestTimeoutMs as number | null | undefined,
    maxLogicalRetries: body?.maxLogicalRetries as number | null | undefined,
    enabled: body?.enabled as boolean | undefined,
  };
}

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return String(error);
}

router.get('/', async (req, res, next) => {
  try {
    const configs = await skillModelConfigService.getAll();
    // 幽灵行标注：skill: 前缀行是展示名，运行时按裸 skillId 读取，写它无效
    const data = toSecretSafeResponse(configs).map((c) => ({
      ...c,
      ghost: typeof c.skillId === 'string' && c.skillId.startsWith(GHOST_PREFIX),
    }));
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
});

/**
 * 「允许平台默认」白名单（拍板 #9，2026-10-08）：近 30 天调用真 0 的技能
 * （simulation-referee/simulation-actor-audit=手动触发的 VL 审计技能），补配置行只会制造
 * 0 调用的新漂移点，故登记在此、不计入 unconfigured——skills 列表仍完整可见（审计可见性保留）。
 * 若未来其中某个进入高频主链，应先补配置行再把它移出本名单（09-28「漏配静默落旧通道」
 * 教训只针对高频主链技能）。
 */
const PLATFORM_DEFAULT_ALLOWLIST: readonly string[] = [
  'simulation-referee',
  'simulation-actor-audit',
];

/**
 * 视觉能力绑定提示见 config/vision-capability.ts（纯函数，便于单测）。
 */

/**
 * 覆盖矩阵：权威 prompt 集合（core.yaml 编译 + 无 core 源的遗留产物）（技能全集）× skill_model_configs 实际行。
 * 未配置行 = 走平台默认路由（2026-09-28 教训：7 个课后链技能曾因此静默落到旧 key）。
 */
router.get('/coverage', async (req, res, next) => {
  try {
    const files = scanAuthoritativePromptFiles();
    const skillIds = files.files
      .map(f => f.agentId)
      .filter(id => id.startsWith('skill:'))
      .map(id => id.slice('skill:'.length))
      .filter(Boolean)
      .sort();
    const rows = await skillModelConfigService.getAll();
    const byId = new Map(rows.map(r => [r.skillId, r]));
    /* 未单独配模型的 Skill 实际跑的是平台默认那一个模型（api-gateway 的解析链：
       config.model 为空 → 沿用基础路由 = 平台默认模型）。列表要能直接读出「这台模型」，
       不再显示「平台默认」这种指向配置动作的占位词（2026-11-10 用户要求）。 */
    const platformModel = (await apiConfigService.getPlatformDefault()).chatModel || null;
    const skills = skillIds.map(id => {
      const row = byId.get(id);
      const endpoint = row?.endpoint || null;
      const source = endpoint ? 'skill-channel'
        : (row?.model ? 'skill-model-only' : 'platform-default');
      const model = row?.model ?? null;
      return {
        skillId: id,
        endpoint,
        model,
        /** 运行时实际使用的模型：有覆盖用覆盖，没有就是平台默认模型 */
        effectiveModel: model || platformModel,
        /** 该值是否来自平台默认（未单独配置）；前端只说「未单独配置」，不出现「平台默认」字样 */
        inherited: !model,
        tier: row?.tier ?? 'chat',
        source,
        paramOverrides: row?.paramOverrides ? JSON.parse(row.paramOverrides) : null,
      };
    });
    res.json({
      success: true,
      data: {
        total: skills.length,
        unconfigured: skills
          .filter(s => s.source === 'platform-default' && !PLATFORM_DEFAULT_ALLOWLIST.includes(s.skillId))
          .map(s => s.skillId),
        // 白名单中当前确实走平台默认的成员（补了配置行即自然移出）
        allowlisted: skills
          .filter(s => s.source === 'platform-default' && PLATFORM_DEFAULT_ALLOWLIST.includes(s.skillId))
          .map(s => s.skillId),
        skills,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * 批量套用：对多个 skill 一次性写同一份通道/模型/参数/兜底配置。
 * 逐技能校验（与 PUT 一致：scheme/参数范围/兜底链），单个失败不影响其他，
 * 全部走操作审计（before=旧配置数组，after=新配置数组）。
 */
router.post('/bulk-apply', validateBody(bulkApplySkillModelConfigBodySchema), async (req, res, next) => {
  try {
    const body = req.body || {};
    const skillIds: string[] = Array.isArray(body.skillIds) ? body.skillIds.map(String) : [];
    if (!skillIds.length) {
      throw new BadRequestError('skillIds 不能为空');
    }
    const endpoint = typeof body.endpoint === 'string' ? normalizeEndpointIdentity(body.endpoint) : '';
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : null;
    /* 2026-10-24：清空模型覆盖（改为跟随平台默认）。与套用模型/通道互斥——
       同一请求里既清空又设置只会让结果取决于字段顺序，明确拒绝。 */
    const clearModel = body.clearModel === true;
    if (clearModel) {
      const conflicting = [
        model ? 'model' : '',
        endpoint ? 'endpoint' : '',
        apiKey ? 'apiKey' : '',
        body.paramOverrides !== undefined ? 'paramOverrides' : '',
        body.tier !== undefined ? 'tier' : '',
        body.thinkingMode !== undefined ? 'thinkingMode' : '',
      ].filter(Boolean);
      if (conflicting.length) {
        throw new BadRequestError(`清空模型覆盖不能同时修改 ${conflicting.join('、')}，请分开提交`);
      }
    }
    if (endpoint) {
      if (!hasValidScheme(endpoint)) {
        throw new BadRequestError('endpoint 必须带 http/https scheme');
      }
      if (!apiKey) {
        throw new BadRequestError('配置独立 endpoint 时必须同时提供 apiKey');
      }
    }
    const paramOverridesRaw = body.paramOverrides ?? undefined;
    let paramOverridesValue: string | null | undefined;
    if (paramOverridesRaw !== undefined) {
      const v = validateParamOverrides(paramOverridesRaw);
      if ('error' in v) throw new BadRequestError(v.error);
      paramOverridesValue = v.value === null ? null : JSON.stringify(v.value);
    }
    const before = await Promise.all(skillIds.map(id => skillModelConfigService.get(id).catch(() => null)));
    setAuditAction(res, 'skill-model-configs-bulk-apply', { targetType: 'skill-model-config', targetId: skillIds.join(',') });
    setAuditBefore(res, before);

    const results: Array<{ skillId: string; ok: boolean; error?: string }> = [];
    const after: SkillModelConfig[] = [];
    for (const skillId of skillIds) {
      try {
        // 只清模型：其余字段（thinking/超时/覆盖参数/独立通道）保持原样，
        // 否则「跟随平台默认」会顺手抹掉行为差异配置。
        const input: Partial<SkillModelConfig> = clearModel
          ? { model: null }
          : pickEditableConfig({ ...body, skillIdChecked: true });
        if (paramOverridesValue !== undefined) input.paramOverrides = paramOverridesValue;
        const saved = await skillModelConfigService.upsert(skillId, input);
        after.push(saved);
        results.push({ skillId, ok: true });
      } catch (e) {
        results.push({ skillId, ok: false, error: errorMessage(e) });
      }
    }
    setAuditAfter(res, after);
    const failed = results.filter(r => !r.ok);
    // 视觉能力提示（#123）：本次批量套用的模型（若给了）打到"会带图"的技能上却没声明 vision
    const visionWarnings = model
      ? skillIds.map((skillId) => buildVisionBindingWarning(skillId, model)).filter((warning): warning is string => !!warning)
      : [];
    res.json({
      success: failed.length === 0,
      data: {
        applied: results.filter(r => r.ok).length,
        failed: failed.length,
        results,
        warnings: visionWarnings,
      },
      message: failed.length
        ? '部分技能套用失败，详见 results'
        : clearModel
          ? '已清空模型覆盖，改为跟随平台默认'
          : '批量套用完成',
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(error);
  }
});

router.get('/:skillId', async (req, res, next) => {
  try {
    const config = await skillModelConfigService.get(req.params.skillId);
    if (!config) {
      throw new NotFoundError('配置不存在');
    }
    const { resolveLlmCallParams } = await import('../../services/agents/resolve-llm-call-params');
    const llm = await resolveLlmCallParams({
      skillId: req.params.skillId,
      includeRouteFallback: true,
    }).catch(() => null);
    res.json({
      success: true,
      data: {
        ...toSecretSafeResponse(config),
        // 生效值投影：覆盖/File-as-Truth/路由合并后的真值 + 逐字段来源（前端来源徽标唯一数据源）
        generationParams: llm
          ? {
              model: llm.model ?? null,
              temperature: llm.temperature ?? null,
              topP: llm.topP ?? null,
              maxTokens: llm.maxTokens ?? null,
              responseFormat: llm.responseFormat ?? 'none',
              sources: llm.sources,
              owner: '合并链：runtime-override > skill-override > ACTIVE Prompt > code > route',
            }
          : null,
        routingOnly: false,
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(error);
  }
});

router.put('/:skillId', validateBody(updateSkillModelConfigBodySchema), async (req, res, next) => {
  try {
    const existing = await skillModelConfigService.get(req.params.skillId);
    // 操作审计：保存前快照旧配置（apiKey 等敏感字段由审计中间件统一脱敏）
    setAuditAction(res, 'skill-model-config-update', { targetType: 'skill-model-config', targetId: req.params.skillId });
    setAuditBefore(res, existing);
    const body = req.body || {};
    if (body.temperature !== undefined || body.maxTokens !== undefined) {
      // 兼容旧客户端：忽略裸 temperature/maxTokens 写入（请改用 paramOverrides），不报 400
    }
    if (
      body.requestTimeoutMs !== undefined
      && body.requestTimeoutMs !== null
      && (!Number.isInteger(body.requestTimeoutMs) || body.requestTimeoutMs < 10_000 || body.requestTimeoutMs > MAX_SKILL_REQUEST_TIMEOUT_MS)
    ) {
      throw new BadRequestError(REQUEST_TIMEOUT_MESSAGE);
    }
    if (
      body.maxLogicalRetries !== undefined
      && body.maxLogicalRetries !== null
      && (!Number.isInteger(body.maxLogicalRetries) || body.maxLogicalRetries < 0 || body.maxLogicalRetries > MAX_SKILL_LOGICAL_RETRIES)
    ) {
      throw new BadRequestError(MAX_LOGICAL_RETRIES_MESSAGE);
    }
    if (body.maxLogicalRetries != null) {
      const reliabilitySettings = await getPlatformReliabilitySettings();
      if (body.maxLogicalRetries > reliabilitySettings.maxLogicalRetries) {
        throw new BadRequestError(`maxLogicalRetries 不能超过平台上限 ${reliabilitySettings.maxLogicalRetries}`);
      }
    }
    // 幽灵行治理：skill: 前缀行运行时不可见（按裸 skillId 读取），写入它只会造出哑配置
    if (req.params.skillId.startsWith(GHOST_PREFIX)) {
      throw new BadRequestError(`skillId 不允许 '${GHOST_PREFIX}' 前缀（前缀行是展示名，运行时读取裸 skillId 行；请改用裸名写入）`);
    }
    const endpointProvided = Object.prototype.hasOwnProperty.call(body, 'endpoint');
    if (endpointProvided && body.endpoint !== null && typeof body.endpoint !== 'string') {
      throw new BadRequestError('endpoint 必须是字符串或 null');
    }
    const endpointChanged = endpointProvided
      && normalizeEndpointIdentity(body.endpoint) !== normalizeEndpointIdentity(existing?.endpoint);
    const finalEndpoint = endpointProvided
      ? normalizeEndpointIdentity(body.endpoint)
      : normalizeEndpointIdentity(existing?.endpoint);
    if (typeof body.apiKey === 'string' && body.apiKey.trim() && !finalEndpoint) {
      throw new BadRequestError('配置独立 apiKey 时必须同时提供 endpoint');
    }
    if (endpointChanged
      && normalizeEndpointIdentity(body.endpoint)
      && !(typeof body.apiKey === 'string' && body.apiKey.trim())) {
      throw new BadRequestError('更换 endpoint 时必须提供新的 apiKey');
    }
    // endpoint scheme 校验（2026-09-28 教训：无 scheme 会在 executor 拼 URL 时炸 NETWORK_POLICY_BLOCKED）
    if (finalEndpoint && !hasValidScheme(finalEndpoint)) {
      throw new BadRequestError('endpoint 必须带 http/https scheme（如 http://host:30001）');
    }

    // 参数覆盖校验
    let paramOverridesValue: Record<string, number | string> | null | undefined;
    if (body.paramOverrides !== undefined) {
      const v = validateParamOverrides(body.paramOverrides);
      if ('error' in v) throw new BadRequestError(v.error);
      paramOverridesValue = v.value;
    }

    // 保存告警（视觉绑定提示等）；2026-11-04 之前这里还挂着兜底链校验的告警
    const warnings: string[] = [];
    const input = preserveConfiguredSecret<Partial<SkillModelConfig>>(
      pickEditableConfig(body),
      endpointChanged ? { ...(existing ?? {}), apiKey: null } : existing
    );
    if (endpointChanged && !(typeof body.apiKey === 'string' && body.apiKey.trim())) {
      input.apiKey = null;
    }
    if (paramOverridesValue !== undefined) {
      input.paramOverrides = paramOverridesValue === null ? null : JSON.stringify(paramOverridesValue);
    }
    const config = await skillModelConfigService.upsert(req.params.skillId, input);
    // 操作审计：保存后快照新配置
    setAuditAfter(res, config);
    const { resolveLlmCallParams } = await import('../../services/agents/resolve-llm-call-params');
    const llm = await resolveLlmCallParams({
      skillId: req.params.skillId,
      includeRouteFallback: true,
    }).catch(() => null);
    // 视觉能力提示（#123）：会带图的技能 + 生效模型未声明 vision → 保存时明确提示。
    // 不阻断保存（图片是可选上下文，运行时会降级纯文本），但把「配了却读不了图」提前说出来。
    const visionWarning = buildVisionBindingWarning(req.params.skillId, llm?.model ?? null);
    if (visionWarning) warnings.push(visionWarning);
    res.json({
      success: true,
      data: {
        ...toSecretSafeResponse(config),
        // 生效值投影（覆盖/File-as-Truth/路由三层合并后的真值 + 逐字段来源）
        generationParams: llm
          ? {
              model: llm.model ?? null,
              temperature: llm.temperature ?? null,
              topP: llm.topP ?? null,
              maxTokens: llm.maxTokens ?? null,
              responseFormat: llm.responseFormat ?? 'none',
              sources: llm.sources,
              owner: '合并链：runtime-override > skill-override > ACTIVE Prompt > code > route',
            }
          : null,
        warnings,
        routingOnly: false,
      },
      message: '配置已更新（paramOverrides 同表管理；生效值见 generationParams.sources）',
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(error);
  }
});

router.delete('/:skillId', async (req, res, next) => {
  try {
    await skillModelConfigService.delete(req.params.skillId);
    res.json({ success: true, message: '配置已删除' });
  } catch (error) {
    next(error);
  }
});

export default router;
