// Admin 管理 API — Skill / 编排 / Prompt 域
// 工作台 / 字段路由 / 拓扑 / API 配置 / 模型供应商 / 基础设施模型 / Prompt 运营与工作台。
import { AI_REQUEST_TIMEOUT } from '@/utils/api';
import { adminAxios } from './client';
// 共享 DTO 单源在 @wenflow/contracts；本模块只保留请求封装，类型同名重导出保持调用方 import 不变。
import type {
  AdminSkillListQuery,
  ApiConfigTestRequest,
  ApiConfigUpdateRequest,
  FieldRoutingPatchRequest,
  InfraModelKind,
  InfraModelsPullRequest,
  InfraModelsTestRequest,
  InfraModelsUpdateInput,
  ModelProviderCreateRequest,
  ModelProviderTestRequest,
  ModelProviderUpdateRequest,
  NetworkPolicyUpdateRequest,
  PromptOpsRunEvalRequest,
  PromptVersionListQuery,
  PromptWorkbenchCompileRequest,
  PromptWorkbenchPublishRequest,
  PromptWorkbenchVariantCreateRequest,
  SkillFieldAddRequest,
  SkillFieldUpdateRequest,
  SkillModelConfigBulkApplyRequest,
  SkillModelConfigUpdateRequest,
  SkillReconciliationReport,
  SkillTrialRequest,
} from '@wenflow/contracts';

export type {
  SkillCompletionGateDetail,
  SkillCompletionItem,
  SkillCompletion,
  SkillWorkbenchMeta,
  SkillReconciliationRow,
  SkillReconciliationReport,
  FieldRoutingPatchRequest,
  ApiConfigUpdateRequest,
  ApiConfigTestRequest,
  NetworkPolicyUpdateRequest,
  ModelProviderCreateRequest,
  ModelProviderUpdateRequest,
  ModelProviderTestRequest,
  InfraModelKind,
  InfraProviderView,
  InfraModelEntryView,
  InfraModelsView,
  InfraModelsUpdateInput,
  InfraModelsTestRequest,
  InfraModelsPullRequest,
  AdminSkillListQuery,
  SkillModelConfigUpdateRequest,
  SkillModelConfigBulkApplyRequest,
  SkillTrialRequest,
  PromptOpsAdhocCase,
  PromptOpsRunEvalRequest,
  PromptVersionListQuery,
  PromptWorkbenchCompileRequest,
  PromptWorkbenchPublishRequest,
  PromptWorkbenchVariantCreateRequest,
  SkillFieldAddRequest,
  SkillFieldUpdateRequest,
} from '@wenflow/contracts';

// ============================================================
// V3 字段路由（AGENT_IO_DESIGN_V3 §3）
// ============================================================

/**
 * Skill 工作台综合元数据 API
 * 一次拉回：skill manifest + 隶属 Agent + 模型配置 + prompt 版本 + 字段契约 + 调用统计
 * 完成度扩展：completion 字段；不在 manifest 但户口簿有登记的
 * skill 降级返回 draft 态（data.draft=true + completion + displayName/description），不再 404。
 */
export const adminSkillWorkbenchApi = {
  getMeta: async (skillId: string) => {
    const canonicalSkillId = skillId.startsWith('skill:') ? skillId : `skill:${skillId}`;
    // 返回体结构：{ success, data: SkillWorkbenchMeta }；data.completion 为可选新增字段，
    // 404 降级分支 data.draft=true。既有调用方（SkillDetail / 编排图）用
    // `res?.data?.data ?? res?.data` 取值，保持返回类型宽松不破坏。
    return adminAxios.get(`/admin/prompts/skills/${encodeURIComponent(canonicalSkillId)}/workbench-meta`);
  },
};

/**
 * 字段路由中心 API（agent 管辖 skill 的字段归属/流向/编辑）
 */
export const adminFieldRoutingsApi = {
  getStages: async () => adminAxios.get('/admin/prompts/field-routings/stages'),

  getLineage: async () => adminAxios.get('/admin/prompts/field-routings/lineage'),

  /** promptRole 词表（轻量，仅两行速查用；编排文件弹窗不拉阶段数据） */
  getRoleMeta: async () => adminAxios.get('/admin/prompts/field-routings/role-meta'),

  getStageDetail: async (stage: string) =>
    adminAxios.get(`/admin/prompts/field-routings/stages/${encodeURIComponent(stage)}`),

  /** skill 维度字段路由读取（M1 统一编辑）：产出行 + fields + core 状态投影（analyzeCoreFieldsSync 单 skill） */
  getSkillRoutings: async (skillId: string) =>
    adminAxios.get(`/admin/prompts/field-routings/skill/${encodeURIComponent(skillId)}`),

  getChanges: async (params?: { stage?: string; fieldId?: string; limit?: number }) =>
    adminAxios.get('/admin/prompts/field-routings/changes', { params }),

  getDrift: async (params?: { kind?: 'contract' | 'field' | 'routing'; stage?: string }) =>
    adminAxios.get('/admin/prompts/field-routings/drift', { params }),

  getGateTelemetry: async () => adminAxios.get('/admin/prompts/field-routings/gate-telemetry'),

  /** 近 N 天基础设施决策模型（judge_call_logs）调用量 / 成功率 / 延迟聚合 */
  getJudgeTelemetry: async (days = 7) =>
    adminAxios.get('/admin/prompts/field-routings/judge-telemetry', { params: { days } }),

  /** 近 N 天每阶段的真实调用量 / 失败数（编排总览的活态脉搏）。
   *  与 gate-telemetry 的 byStage.calls 不同源：后者是进程内计数、重启清零。 */
  getStagePulse: async (days = 7) =>
    adminAxios.get('/admin/prompts/field-routings/stage-pulse', { params: { days } }),

  getOrchestrationFile: async (stage: string) =>
    adminAxios.get(`/admin/prompts/field-routings/orchestration/${encodeURIComponent(stage)}`),

  saveOrchestrationFile: async (stage: string, content: string) =>
    adminAxios.put(`/admin/prompts/field-routings/orchestration/${encodeURIComponent(stage)}`, { content }),

  syncOrchestrationFile: async (stage: string) =>
    adminAxios.post(`/admin/prompts/field-routings/orchestration/${encodeURIComponent(stage)}/sync`),

  /**
   * 清理孤儿行（P2 补全）：编排文件声明删除 → DB 孤儿行清理。
   * dryRun 默认 true（只报告不删）；dryRun=false 才执行删除（删除前写
   * node_config_changes 审计，changeType='orchestration-prune'）。
   */
  pruneOrchestrationFile: async (stage: string, dryRun = true) =>
    adminAxios.post(`/admin/prompts/field-routings/orchestration/${encodeURIComponent(stage)}/prune`, { dryRun }),

  /**
   * 行级编辑路由行（2026-08 编排图页重构恢复）：仅允许编辑路由行属性
   * （render/handoff/internal/accumulate/visibilityPreset/notes），
   * 后端会同步回写编排文件（File-as-Truth 单源化保持）并写审计。
   */
  patchRouting: async (agentId: string, fieldId: string, data: FieldRoutingPatchRequest) =>
    adminAxios.patch(
      `/admin/prompts/field-routings/routings/${encodeURIComponent(agentId)}/${encodeURIComponent(fieldId)}`,
      data
    ),
};

/**
 * Agent 拓扑可视化 API
 * 返回 5 Agent + 22 Skill 的节点图数据（纯定义视图：清单 + 隶属边 + 生效模型配置；
 * 2026-09-28 拆除调用次数统计层，不再聚合 prompt_call_logs）
 */
export const adminAgentTopologyApi = {
  getTopology: async () => adminAxios.get('/admin/agents/topology'),
};

/**
 * 平台 API 管理
 */
import type { ModelPreflightReport } from './modelPreflight';

export type { ModelPreflightTargetResult, ModelPreflightSkillResult, ModelPreflightReport } from './modelPreflight';

export const adminApiConfigApi = {
  getConfig: async () => {
    return adminAxios.get('/admin/models/api-config');
  },

  updateConfig: async (data: ApiConfigUpdateRequest) => {
    return adminAxios.put('/admin/models/api-config', data);
  },

  /**
   * 重置为默认配置：删除 platform 配置行（服务地址 / 密钥 / 模型路由等全部回默认）。
   * 高风险不可撤销——前端须二次确认后调用。
   */
  resetConfig: async () => {
    return adminAxios.post('/admin/models/api-config/reset');
  },

  testConnection: async (data: ApiConfigTestRequest) => {
    return adminAxios.post('/admin/models/api-config/test', data);
  },

  updateNetworkPolicy: async (data: NetworkPolicyUpdateRequest) => {
    return adminAxios.put('/admin/models/api-config/network-policy', data);
  },

  /**
   * 模型配置总览（只读）：能力注册表 / 别名映射 / 默认解析 / 配置漂移告警。
   * 模型目录的唯一写源 = File-as-Truth 配置文件 llm-providers.json（doc/architecture/MODEL_GATEWAY_DESIGN.md §4.2）。
   * 2026-11-04 用户「去掉降级这个功能，不要」：降级链 / 部署冷却两项已随降级整条下线。
   */
  getModelRegistry: async () => {
    return adminAxios.get('/admin/models/registry');
  },

  /**
   * 全量 Skill 路由预检（只读探测，0 重试）：解析每个启用 Skill 的真实上游路由并按唯一 (endpoint, model) 去重实测。
   */
  runModelRegistryPreflight: async (): Promise<{ success: boolean; data: ModelPreflightReport }> => {
    /* adminAxios 原样返回 AxiosResponse；本方法的返回类型与消费方（ModelChainHealthCard）
       约定的是响应体 { success, data }。这里必须显式解包，否则 report.value 会拿到
       整个 { success, data }，模板读 report.summary 直接 TypeError，界面永远停在「检测中…」。 */
    const res = await adminAxios.post<{ success: boolean; data: ModelPreflightReport }>('/admin/models/registry/preflight');
    return res.data;
  },

  /**
   * 模型目录（File-as-Truth，llm-providers.json）：可用模型（带 providerId/providerName/
   * 供应商端点）+ 供应商清单 + 别名默认值。供各模型选择器按供应商分组。
   */
  getModelCatalog: async () => {
    return adminAxios.get('/config/available-models');
  }
};

/**
 * 模型供应商与模型编辑（BYOK，2026-10-18）
 *
 * 真源仍是 `backend/config/llm-providers.json`：这里的每个写接口都由后端做校验、备份、
 * 原子写与热重载（services/admin/model-providers.service.ts），写成功即回吐最新视图，
 * 前端不必再拉一次列表。表单里填的密钥落 system.db 密文表，不进配置文件。
 */
export const adminModelProvidersApi = {
  /** 注册表原始条目（供应商 + 模型）+ 密钥摘要（尾部 4 位）+ 文件是否可写 */
  get: async () => adminAxios.get('/admin/models/providers'),

  create: async (data: ModelProviderCreateRequest) => adminAxios.post('/admin/models/providers', data),

  update: async (providerId: string, data: ModelProviderUpdateRequest) => adminAxios.patch(`/admin/models/providers/${encodeURIComponent(providerId)}`, data),

  remove: async (providerId: string) => adminAxios.delete(`/admin/models/providers/${encodeURIComponent(providerId)}`),

  addModel: async (providerId: string, data: Record<string, unknown>) =>
    adminAxios.post(`/admin/models/providers/${encodeURIComponent(providerId)}/models`, data),

  /** 批量引入（模型选择器确认）：一次写盘，任一 id 冲突整批拒绝 */
  addModels: async (providerId: string, models: Array<Record<string, unknown>>) =>
    adminAxios.post(`/admin/models/providers/${encodeURIComponent(providerId)}/models/bulk`, { models }),

  updateModel: async (providerId: string, modelId: string, data: Record<string, unknown>) =>
    adminAxios.patch(`/admin/models/providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}`, data),

  removeModel: async (providerId: string, modelId: string) =>
    adminAxios.delete(`/admin/models/providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}`),

  /** 真实调用一次（用该供应商自己的地址与密钥），回显原文与耗时 */
  test: async (providerId: string, data: ModelProviderTestRequest) =>
    adminAxios.post(`/admin/models/providers/${encodeURIComponent(providerId)}/test`, data)
};

/**
 * 基础设施模型（embedding / rerank / decision）：平台模型能力，不随插件启停。
 * embedding/rerank 必需，decision 可选；配置落 platform_settings，密钥落 provider_secrets 密文。
 */
export const adminInfraModelsApi = {
  get: async () => adminAxios.get('/admin/models/infra'),
  update: async (data: InfraModelsUpdateInput) => adminAxios.put('/admin/models/infra', data),
  /** 测试连通性：传 model 就测那一行（模型池里逐行测），不传测当前启用项 */
  test: async (kind: InfraModelKind, model?: string) =>
    adminAxios.post('/admin/models/infra/test', (model ? { kind, model } : { kind }) as InfraModelsTestRequest),
  /** 用这条能力的连接向上游拉模型清单（P1 2026-11-04）：向量 / 重排不必手打模型 ID。
   *  独立服务可带草稿连接：填地址与密钥后直接拉，不必先保存一次。
   *  决策端点是 SystemOne 协议，不走这里。 */
  pull: async (data: InfraModelsPullRequest) =>
    adminAxios.post('/admin/models/infra/pull', data)
};

/**
 * Agent Prompt 管理 API - 版本管理
 */
export const adminAgentPromptsApi = {
  /**
   * 获取 Prompt 版本列表
   */
  getPromptVersions: async (params?: PromptVersionListQuery) => {
    return adminAxios.get('/admin/prompts/agent-prompts', { params });
  },

  /**
   * 对比两个 Prompt 版本
   */
  comparePrompts: async (a: string, b: string) => {
    return adminAxios.get('/admin/prompts/agent-prompts/compare', { params: { a, b } });
  },
};

/**
 * Skill 模型配置 API
 */
export const adminSkillsApi = {
  getSkills: async (params?: AdminSkillListQuery) => {
    return adminAxios.get('/admin/prompts/skills', { params });
  },

  getSkillModelConfig: async (skillId: string) => {
    return adminAxios.get(`/admin/models/skill-configs/${skillId}`);
  },

  updateSkillModelConfig: async (skillId: string, data: SkillModelConfigUpdateRequest) => {
    return adminAxios.put(`/admin/models/skill-configs/${skillId}`, data);
  },

  /** 覆盖矩阵：注册表技能 × 实际路由（含未配置=平台默认的技能） */
  getSkillModelCoverage: async () => {
    return adminAxios.get('/admin/models/skill-configs/coverage');
  },

  /** 批量套用同一份通道/模型/参数配置到多个 skill（2026-11-04 起不再有备用链字段） */
  bulkApplySkillModelConfig: async (data: SkillModelConfigBulkApplyRequest) => {
    return adminAxios.post('/admin/models/skill-configs/bulk-apply', data);
  },

  deleteSkillModelConfig: async (skillId: string) => {
    return adminAxios.delete(`/admin/models/skill-configs/${skillId}`);
  },

  testSkill: async (skillId: string, input: unknown) => {
    return adminAxios.post(`/admin/prompts/skills/${encodeURIComponent(skillId)}/test`, input);
  },

  /** 试跑（带临时参数覆盖）：overrides 只作用于本次执行，不写线上配置（2026-12-03） */
  trialSkill: async (
    skillId: string,
    body: SkillTrialRequest
  ) => {
    return adminAxios.post(`/admin/prompts/skills/${encodeURIComponent(skillId)}/trial`, body);
  },

  /** 试跑页「填入示例输入」：取该 Skill 最近一次成功真实调用的载荷（无则 data=null，前端用契约骨架兜底） */
  getSampleInput: async (skillId: string) => {
    return adminAxios.get(`/admin/prompts/skills/${encodeURIComponent(skillId)}/sample-input`);
  },

  /* 2026-11-04：`probeSkillChannel` 与 `modelProbe` 一并撤除——前者指向的
     /models/skill-configs/:id/probe 路由本就不存在（兜底链校验删掉后更无出处），
     后者是 Skill 运行时页「模型测试」的唯一调用方，而那块已从该页撑出去
     （连通性测试在平台「模型与接入」页每个模型上都有）。 */

  getEffectiveSkillPrompt: async (skillId: string) => {
    return adminAxios.get(`/admin/prompts/skills/${encodeURIComponent(skillId)}/effective-prompt`);
  },

  /**
   * 技能四向对账：户口簿 / manifest / gateway 注册 / ACTIVE prompt
 * 全量逐 skill 状态 + 完成度投影 + 差集标记（Skills.vue「已上线」KPI / 批量模型配置数据源；健康中心 2026-12-18 起不再内嵌展示）。
   */
  getReconciliation: async () => {
    return adminAxios.get<{ success: boolean; data: SkillReconciliationReport }>('/admin/prompts/skills/reconciliation');
  },
};

// ============================================================
// V3.6 · Prompt 运营开发与评估中心
// ============================================================

export const adminPromptOpsApi = {
  getAgentOverview: async () => {
    return adminAxios.get('/admin/prompts/ops/agent-overview');
  },

  getProtocolView: async () => {
    return adminAxios.get('/admin/prompts/ops/protocol-view');
  },

  // 沙盘契约视图（只读）：5 个顶层 agent 的输入通道 / 输出字段 / 合法沙盘键


  getSkillRulesOverview: async () => {
    return adminAxios.get('/admin/prompts/ops/skill-rules-overview');
  },

  // skill 目录 (agent.skill.字段 三级树, 用于可视化字段选择器)
  getSkillCatalog: async () => {
    return adminAxios.get('/admin/prompts/ops/skill-catalog');
  },

  // ===== 评估运行（run-eval） =====
  runEval: async (payload: PromptOpsRunEvalRequest) => {
    // 评估需真实调用 LLM，单次常 >30s；若不覆盖 adminAxios 默认 30s 超时会在后端已成功时误报失败（QA ISSUE-004）
    return adminAxios.post('/admin/prompts/ops/run-eval', payload, { timeout: AI_REQUEST_TIMEOUT });
  },

};

// ============================================================
// V3.7 · Prompt Lab API（v2 源文件体系已退役；保留 manifest 平台层与编译约定）
// ============================================================
// V4 · Prompt 工作台 API（核心文件编辑 / 编译预览 / 发布 / 版本回滚 / 血缘）
// ============================================================
export const adminPromptWorkbenchApi = {
  getCoreList: async () => {
    return adminAxios.get('/admin/prompts/lab/core-list');
  },

  getCore: async (skillId: string) => {
    return adminAxios.get(`/admin/prompts/lab/core/${encodeURIComponent(skillId)}`);
  },

  saveCore: async (skillId: string, content: string) => {
    return adminAxios.put(`/admin/prompts/lab/core/${encodeURIComponent(skillId)}`, { content });
  },

  /** 表单模式保存：结构化 JSON → 服务端确定性序列化为 YAML（与 raw 共用校验/分级/备份路径） */
  saveCoreForm: async (skillId: string, core: Record<string, unknown>) => {
    return adminAxios.put(`/admin/prompts/lab/core/${encodeURIComponent(skillId)}`, { mode: 'form', core });
  },

  compileCore: async (payload: PromptWorkbenchCompileRequest) => {
    return adminAxios.post('/admin/prompts/lab/compile-core', payload);
  },

  publishCore: async (payload: PromptWorkbenchPublishRequest) => {
    return adminAxios.post('/admin/prompts/lab/publish-core', payload);
  },

  getCoreVersions: async (skillId: string) => {
    return adminAxios.get(`/admin/prompts/lab/core/${encodeURIComponent(skillId)}/versions`);
  },

  rollbackCore: async (skillId: string, version: number) => {
    return adminAxios.post(`/admin/prompts/lab/core/${encodeURIComponent(skillId)}/rollback`, { version });
  },

  /** A/B 实验变体（2026-10-01）：基线 + 实验臂 + 近 7 天调用指标 */
  getPromptVariants: async (skillId: string, range?: string) => {
    return adminAxios.get(`/admin/prompts/lab/variants/${encodeURIComponent(skillId)}`, range ? { params: { range } } : undefined);
  },
  createPromptVariant: async (skillId: string, payload: PromptWorkbenchVariantCreateRequest) => {
    return adminAxios.post(`/admin/prompts/lab/variants/${encodeURIComponent(skillId)}`, payload);
  },
  updatePromptVariantWeight: async (id: string, weight: number) => {
    return adminAxios.patch(`/admin/prompts/lab/variants/${encodeURIComponent(id)}`, { weight });
  },
  stopPromptVariant: async (id: string) => {
    return adminAxios.post(`/admin/prompts/lab/variants/${encodeURIComponent(id)}/stop`, {});
  },
  promotePromptVariant: async (id: string) => {
    return adminAxios.post(`/admin/prompts/lab/variants/${encodeURIComponent(id)}/promote`, {});
  },

  getCoreLineage: async (skillId: string) => {
    return adminAxios.get(`/admin/prompts/lab/core/${encodeURIComponent(skillId)}/lineage`);
  },

  /**
   * 加字段向导原子追加（M1 统一编辑，UNIFIED_EDITING_DESIGN §4.3）：
   * core.yaml fields + 编排 fields/routings 双写 + 落库 + fields-sync 复检 + 审计。
   * 409 = 重名（去既有编辑面）；422 = 校验/复检违规（后端中文 message 直接展示）。
   */
  addSkillField: async (skillId: string, payload: SkillFieldAddRequest) => {
    return adminAxios.post(`/admin/prompts/lab/core/${encodeURIComponent(skillId)}/field`, payload);
  },

  /**
   * 改字段原子 API（M3）：PATCH /core/:skillId/field/:name。
   * 双文件联动修改 + sync 全量对账落库（managedByCode=false 行跳过报告）+ 审计 + 复检。
   * 幂等：无变化 → changed=false。404 = 字段不存在；409 = systemLocked / 消费中。
   */
  updateSkillField: async (skillId: string, name: string, payload: SkillFieldUpdateRequest) => {
    return adminAxios.patch(`/admin/prompts/lab/core/${encodeURIComponent(skillId)}/field/${encodeURIComponent(name)}`, payload);
  },

  /**
   * 删字段原子 API（M3）：DELETE /core/:skillId/field/:name。
   * 双文件联动删除 + DB 行清理 + 审计 + 复检。409 = systemLocked / 仍被下游消费。
   */
  deleteSkillField: async (skillId: string, name: string) => {
    return adminAxios.delete(`/admin/prompts/lab/core/${encodeURIComponent(skillId)}/field/${encodeURIComponent(name)}`);
  }
};
