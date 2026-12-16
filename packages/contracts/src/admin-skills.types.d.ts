/**
 * Admin 技能/编排/Prompt 域共享 DTO（类型层，运行时零依赖）。
 *
 * 与 frontend/src/api/admin/skills.ts 的消费字段同构；后端真源：
 * - backend/src/routes/admin/skills.ts
 * - backend/src/routes/admin/skills.diagnostics.routes.ts
 * - backend/src/routes/admin/field-routings.ts
 * - backend/src/routes/admin/api-config.ts
 * - backend/src/routes/admin/model-providers.ts
 * - backend/src/routes/admin/skill-model-configs.ts
 * - backend/src/routes/admin/infra-models.ts
 * - backend/src/routes/admin/prompt-ops.ts
 * - backend/src/routes/prompt-lab.ts、prompt-lab-variants.ts
 *
 * 本文件只描述前端真正发送/读取的字段；后端响应可能携带更多内部字段，不在契约内。
 * 纯开放 `Record<string, unknown>` 请求体（模型新增/编辑、表单 core 保存等）保留在 API 模块原地。
 */

/* ---------- Skill 完成度 / 工作台 ---------- */

export interface SkillCompletionGateDetail {
  ok: boolean;
  detail: string;
}

export interface SkillCompletionItem {
  id: string;
  label: string;
  ok: boolean | null;
  hint?: string;
}

export interface SkillCompletion {
  status: 'draft' | 'handler-ready' | 'core-ready' | 'fields-synced' | 'live';
  gates: {
    draft: SkillCompletionGateDetail;
    handlerReady: SkillCompletionGateDetail;
    coreReady: SkillCompletionGateDetail;
    fieldsSynced: SkillCompletionGateDetail;
    live: SkillCompletionGateDetail;
  };
  items: SkillCompletionItem[];
  warnings: string[];
}

export interface SkillWorkbenchMeta {
  skill?: {
    id: string;
    name: string;
    description: string;
    category: string;
    aliases: string[];
    ioContractVersion?: string;
    noPromptFile: boolean;
  };
  parentAgent?: { id: string; name: string; monitoringGroup?: string } | null;
  completion?: SkillCompletion;
  /** 404 降级分支：不在 manifest 但户口簿有登记的 skill */
  draft?: boolean;
  displayName?: string;
  description?: string | null;
  activePromptId?: string | null;
  [key: string]: unknown;
}

export interface SkillReconciliationRow {
  skillId: string;
  kind: 'mainline' | 'aux' | 'handler-only';
  displayName: string | null;
  stage: string | null;
  parentAgent: string | null;
  book: boolean;
  manifest: boolean;
  registered: boolean;
  active: boolean;
  noPromptFile: boolean;
  registrationExempt: boolean;
  /** 注册点（豁免徽章的悬停说明用）：agents / platform-direct / none / skillHandlers… */
  registrationPoint?: string | null;
  diff: 'unregistered' | 'active-missing' | null;
  completion: SkillCompletion;
}

export interface SkillReconciliationReport {
  generatedAt: string;
  summary: {
    total: number;
    registered: number;
    active: number;
    byStatus: Record<string, number>;
    unregistered: number;
    activeMissing: number;
    orphanRegistrations: number;
    /** 退役技能注册行（「不动历史数据」保留、不计异常，与健康中心 zombieRegistration 同口径） */
    orphanRetiredExempt?: number;
  };
  items: SkillReconciliationRow[];
  orphanRegistrations: Array<{ name: string }>;
  orphanRetiredExempt?: Array<{ name: string }>;
}

/* ---------- 字段路由 / 平台配置 / 模型供应商 ---------- */

export interface FieldRoutingPatchRequest {
  render?: 'visible' | 'hidden';
  handoff?: string[];
  internal?: boolean;
  accumulate?: boolean;
  visibilityPreset?: string | null;
  notes?: string | null;
}

export interface ApiConfigUpdateRequest {
  apiUrl: string;
  apiKey: string;
  availableModels: string | string[];
  defaultModel: string;
  defaultEvaluationModel: string;
  defaultThinkingMode?: string;
  defaultReasoningEffort?: string;
}

export interface ApiConfigTestRequest {
  apiUrl: string;
  apiKey: string;
}

export interface NetworkPolicyUpdateRequest {
  adminAccessMode: 'loopback' | 'private' | 'any';
  adminAllowedIps: string[];
  allowPrivateNetwork: boolean;
  privateNetworkHosts: string[];
}

export interface ModelProviderCreateRequest {
  id: string;
  name?: string;
  description?: string;
  enabled?: boolean;
  baseUrl: string;
  apiKeyEnv?: string;
  apiKey?: string;
  /** null = 未声明（按端点来源推导） */
  supportsSystemRole?: boolean | null;
}

export interface ModelProviderUpdateRequest {
  name?: string;
  description?: string;
  enabled?: boolean;
  baseUrl?: string;
  apiKey?: string;
  /** null = 清除声明，回到按端点来源推导 */
  supportsSystemRole?: boolean | null;
}

export interface ModelProviderTestRequest {
  modelId?: string;
  prompt?: string;
}

/* ---------- 基础设施模型 ---------- */

export type InfraModelKind = 'embedding' | 'rerank' | 'decision';
export type InfraProviderView = 'bge' | 'startlux' | 'custom';

export interface InfraModelEntryView {
  kind: InfraModelKind;
  provider: InfraProviderView;
  connectionMode: 'inherit' | 'own';
  endpoint: string;
  /** 当前启用的模型（运行时只认这一个）；空串 = 尚未选择 */
  model: string;
  /** 已配置的模型池（含启用项）：一条连接可配多个，⋯ 里切换启用 / 删除 */
  models: string[];
  /** 模型显示名称（id → 名称，2026-11-05）：与对话模型的「显示名称」同一件事，没起名就只显示 id */
  labels: Record<string, string>;
  apiKeyEnv: string;
  timeoutMs: number;
  batchSize: number | null;
  dimensions: number | null;
  /** 仅 decision 的自建 SystemOne 端点使用 */
  authStyle?: 'bearer' | 'raw' | 'header';
  /** decision 恒为 false（可选能力） */
  required: boolean;
  configured: boolean;
  configSource: 'db' | 'env';
  keySource: 'db' | 'env' | 'inherit' | 'platform' | 'none';
  keyHint: string | null;
}

export interface InfraModelsView {
  required: boolean;
  /** 平台通道地址（沿用连接时展示「复用主通道」） */
  platformBaseUrl: string;
  embedding: InfraModelEntryView;
  rerank: InfraModelEntryView;
  /** 可选：未配置不影响平台主链 */
  decision: InfraModelEntryView;
  warnings: string[];
}

export interface InfraModelsUpdateInput {
  embedding?: Partial<Omit<InfraModelEntryView, 'kind' | 'required' | 'configured' | 'configSource' | 'keySource' | 'keyHint'>> & {
    apiKey?: string;
    clearKey?: boolean;
  };
  rerank?: Partial<Omit<InfraModelEntryView, 'kind' | 'required' | 'configured' | 'configSource' | 'keySource' | 'keyHint'>> & {
    apiKey?: string;
    clearKey?: boolean;
  };
  decision?: Partial<Omit<InfraModelEntryView, 'kind' | 'required' | 'configured' | 'configSource' | 'keySource' | 'keyHint'>> & {
    apiKey?: string;
    clearKey?: boolean;
  };
  required?: boolean;
}

export interface InfraModelsTestRequest {
  kind: InfraModelKind;
  model?: string;
}

export interface InfraModelsPullRequest {
  kind: 'embedding' | 'rerank';
  endpoint?: string;
  apiKey?: string;
}

/* ---------- Skill 列表 / 模型配置 ---------- */

export interface AdminSkillListQuery {
  range?: 'all' | '24h' | '7d' | '30d';
}

export interface SkillModelConfigUpdateRequest {
  tier?: string;
  model?: string | null;
  thinkingMode?: string;
  reasoningEffort?: string;
  paramOverrides?: Record<string, number> | null;
  requestTimeoutMs?: number | null;
  maxLogicalRetries?: number | null;
  enabled?: boolean;
}

export interface SkillModelConfigBulkApplyRequest {
  skillIds: string[];
  endpoint?: string;
  apiKey?: string;
  model?: string;
  tier?: string;
  paramOverrides?: Record<string, number> | null;
  /** 只清空模型覆盖（改为跟随平台默认），其余字段保持不变；与套用字段互斥 */
  clearModel?: boolean;
}

export interface SkillTrialRequest {
  input: unknown;
  overrides?: { model?: string; temperature?: number; maxTokens?: number };
}

/* ---------- Prompt 运营评估 ---------- */

export interface PromptOpsAdhocCase {
  id?: string;
  name?: string;
  messages: Array<{ role: string; content: string }>;
  previousState?: unknown;
  inputPayload?: unknown;
  expectations?: unknown;
}

export interface PromptOpsRunEvalRequest {
  agentId: string;
  promptVersionId?: string | null;
  promptVersion?: number | null;
  customPrompt?: string;
  model?: string;
  repeatCount?: number;
  caseIds?: string[];
  adhocCases?: PromptOpsAdhocCase[];
}

export interface PromptVersionListQuery {
  agentId?: string;
  status?: string;
}

/* ---------- Prompt 工作台（核心文件 / 字段 / 变体） ---------- */

export interface PromptWorkbenchCompileRequest {
  skillId: string;
  semanticJudge?: boolean;
  confirmUncertain?: boolean;
}

export interface PromptWorkbenchPublishRequest {
  skillId: string;
  confirmUncertain?: boolean;
  developerApproval?: { reference: string };
  /** A/B：把本次 core.yaml 新内容直接发布为实验臂（不替换基线、不写 skill.md） */
  asVariant?: { variant: string; weight: number };
}

export interface PromptWorkbenchVariantCreateRequest {
  variant: string;
  weight: number;
  sourceVersion?: number;
}

export interface SkillFieldAddRequest {
  name: string;
  type: string;
  role?: string;
  render?: string;
  handoff?: string[];
  internal?: boolean;
  accumulate?: boolean;
  turn?: boolean;
  visibilityPreset?: string;
  locked?: 'system' | 'structure';
  desc: string;
  persistKey?: string;
  pathInRawOutput?: string;
}

export interface SkillFieldUpdateRequest {
  type?: string;
  role?: string;
  render?: string;
  handoff?: string[];
  internal?: boolean;
  accumulate?: boolean;
  turn?: boolean;
  visibilityPreset?: string;
  locked?: 'system' | 'structure' | '';
  desc?: string;
  persistKey?: string;
  pathInRawOutput?: string;
}
