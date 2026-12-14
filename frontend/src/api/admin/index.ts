// Admin 管理 API — 域模块聚合 barrel
import {
  adminAgentsApi,
  adminDashboardApi,
  adminLearnerModelsApi,
  adminMemoryTracesApi,
  adminPlatformSettingsApi,
  adminUsersApi,
} from './platform';
import {
  adminAgentPromptsApi,
  adminApiConfigApi,
  adminModelProvidersApi,
  adminPromptOpsApi,
  adminSkillsApi,
} from './skills';
import { adminVirtualLearnersApi } from './virtualLearners';

export * from './session';
export * from './platform';
export * from './skills';
export * from './health';
export * from './ops';
export * from './topicPacks';
export * from './virtualLearners';
export * from './security';

// ============================================================
// ========== 统一导出 ==========

/**
 * 统一导出对象（兼容旧版代码）
 *
 * 注意：各子对象展开时存在三组同名键，后者会覆盖前者。
 * 本对象末尾已按历史展开顺序显式固定生效绑定（行为不变，但不再是隐式覆盖）；
 * 被覆盖的版本只能通过具名子对象访问。新代码请直接使用具名子对象，
 * 不要依赖本扁平对象的冲突键。
 */
export const adminApi = {
  // Dashboard
  ...adminDashboardApi,

  // Platform Settings
  ...adminPlatformSettingsApi,

  // API Config
  ...adminApiConfigApi,

  // 模型供应商与模型编辑（BYOK）
  ...adminModelProvidersApi,

  // Users
  ...adminUsersApi,

  // Learner Models
  ...adminLearnerModelsApi,

  // Memory Traces
  ...adminMemoryTracesApi,

  // Agents
  ...adminAgentsApi,

  // Agent Prompts
  ...adminAgentPromptsApi,

  // Skill Model Configs
  ...adminSkillsApi,

  // Virtual Learners
  ...adminVirtualLearnersApi,

  // PromptOps
  ...adminPromptOpsApi,

  // ---- 同名冲突显式解决（与展开顺序的最终生效结果一致）----
  // getPromptVersions: 绑定语义更通用的 prompts 版本
  getPromptVersions: adminAgentPromptsApi.getPromptVersions,
};
