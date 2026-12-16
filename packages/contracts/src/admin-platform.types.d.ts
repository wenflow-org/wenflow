/**
 * Admin 平台域共享 DTO（类型层，运行时零依赖）。
 *
 * 与 frontend/src/api/admin/platform.ts 的消费字段同构；后端真源：
 * - backend/src/routes/admin/platform.ts、platform.logs.routes.ts
 * - backend/src/routes/admin/users.ts
 * - backend/src/routes/admin/profile-learner-models.ts
 * - backend/src/routes/admin/memory-traces.ts、memory-review.ts
 * - backend/src/routes/admin/runtime-definitions.ts
 *
 * 本文件只描述前端真正发送/读取的字段；各列表/统计响应结构仍由 API 模块按既有 axios 宽松返回，
 * 不在本契约内扩展。已迁移的聚合视图 DTO（RegistrationSettings / AchievementDef 等）见 admin.types.d.ts。
 */

export interface AdminUsersQuery {
  page?: number;
  limit?: number;
  search?: string;
  role?: string;
  status?: string;
  includeTest?: boolean;
  /** 保留参数（口径开关已退役，2026-10-21）：默认 = 全部非虚拟账号 */
}

export interface AdminCreateUserRequest {
  email: string;
  password: string;
  name: string;
  role?: 'user' | 'admin';
  currentLevel?: string;
  xp?: number;
  isAdmin?: boolean;
}

export interface AdminUpdateUserRequest {
  name?: string;
  email?: string;
  isAdmin?: boolean;
  currentLevel?: string;
  xp?: number;
  password?: string;
}

export interface AdminDeletedUsersQuery {
  page?: number;
  limit?: number;
  search?: string;
}

export interface AdminReliabilitySettingsUpdateRequest {
  maxUpstreamAttempts: number;
  maxTransportRetries: number;
  maxLogicalRetries: number;
  defaultRequestTimeoutMs: number;
  retryBaseDelayMs: number;
  maxRetryAfterMs: number;
  /** 平台级 RPM 上限（后端写入 schema 已要求；旧调用方缺省时由服务端兜底/校验） */
  platformRpmLimit?: number;
  jitterEnabled: boolean;
}

export interface AdminLearnerModelsQuery {
  userId?: string;
  pathId?: string;
  staleOnly?: boolean;
  riskOnly?: boolean;
  /** 数据范围（2026-12-05）：real=真实（默认）/ test=只看测试审计 / all=全部非虚拟。 */
  scope?: 'real' | 'test' | 'all';
  /** 旧参数：默认 true 排除测试/审计账号。scope 给了就以 scope 为准。 */
  excludeTest?: boolean;
  includeTest?: boolean;
  page?: number;
  limit?: number;
}

export interface AdminLearnerModelDetailQuery {
  pathId?: string;
  mode?: 'global' | 'path' | 'teaching';
  includeTest?: boolean;
}

export interface AdminLearnerModelRecomputeRequest {
  pathId?: string;
  scope?: 'global' | 'path' | 'teaching';
}

export interface AdminLearnerModelEvidenceQuery {
  pathId?: string;
  limit?: number;
  includeTest?: boolean;
}

export interface AdminLearnerModelPredictionsQuery {
  includeTest?: boolean;
}

export interface AdminMemoryTracesQuery {
  userId?: string;
  limit?: number;
  includeVirtual?: boolean;
  /** 保留参数（口径开关已退役，2026-10-21）：只看非虚拟账号 */
  testOnly?: boolean;
}

export interface AdminMemoryReviewOverviewQuery {
  limit?: number;
  offset?: number;
  includeVirtual?: boolean;
  /** 数据范围（2026-12-05）：real=真实（默认）/ test=只看测试审计 / all=全部非虚拟。 */
  scope?: 'real' | 'test' | 'all';
  /** 旧参数：默认 true 排除测试/审计账号。scope 给了就以 scope 为准。 */
  excludeTest?: boolean;
  sort?: string;
  order?: 'asc' | 'desc';
}

export interface AdminMemoryReviewDetailQuery {
  dueSort?: string;
  dueOrder?: 'asc' | 'desc';
}

export interface AdminMemoryReviewApplyOptions {
  includeNeedsReview?: boolean;
  /** 确认执行的「需人工确认」对（a ← b） */
  ambiguous?: Array<{ a: string; b: string }>;
  /** 确认清理的散键（dropCandidates.conceptKey） */
  drops?: string[];
}

export interface AdminMemoryReviewRejectRequest {
  /** 驳回的归并建议（proposals.canonical） */
  canonicals?: string[];
  /** 驳回的「需人工确认」对（ambiguous 的 a/b） */
  ambiguous?: Array<{ a: string; b: string }>;
  /** 驳回的散键清理建议（dropCandidates.conceptKey） */
  drops?: string[];
}

export interface AdminTeachingSessionsQuery {
  page?: number;
  limit?: number;
  userId?: string;
  /** 按路径收窄（学习者详情页的路径作用域选择器）：teaching_sessions.learningPathId 单列直连 */
  pathId?: string;
  status?: string;
  /** 课堂类型：tutor=正课 / review=复习课 / extension=延伸课（后两者不结算任务） */
  mode?: 'tutor' | 'review' | 'extension';
  onlyWithAdvisory?: boolean;
  onlyMissingWrapup?: boolean;
  includeTest?: boolean;
  /** 数据范围（2026-12-05）：real=真实（默认）/ test=只看测试审计 / all=全部非虚拟。 */
  scope?: 'real' | 'test' | 'all';
  /** 旧参数：默认 true 排除测试/审计账号。scope 给了就以 scope 为准。 */
  excludeTest?: boolean;
  testOnly?: boolean;
  qaOnly?: boolean;
}

export interface AdminAgentLogsQuery {
  page?: number;
  limit?: number;
  agentName?: string;
  agentId?: string;
  traceId?: string;
  sessionId?: string;
  /** failed = 未成功（含超时，平台口径的「失败」）；error = 非超时的失败；timeout = 仅超时 */
  status?: 'success' | 'failed' | 'error' | 'timeout';
  keyword?: string;
  timeRange?: 'today' | 'yesterday' | 'week' | 'month' | 'all';
  sourceEntry?: string;
  startTime?: string;
  endTime?: string;
  errorCategory?: string;
  /** 服务端排序：白名单列（agent_call_logs 自身列）；默认 calledAt desc */
  sort?: 'calledAt' | 'durationMs';
  order?: 'asc' | 'desc';
  /** 按上游 providerId 精确过滤（如 skill:<id>）：网关行 agentId 恒为 api-gateway，
      取某 Skill 的模型名 / Token 只能走这条通道（2026-12-05 Skill 详情「最近调用」） */
  providerId?: string;
  /** 按执行层过滤（api-gateway / skill / agent） */
  executionLayer?: string;
}

export interface AdminRuntimePromptCallLogsQuery {
  limit?: number;
  agentId?: string;
  pathId?: string;
  traceId?: string;
  parentExecutionId?: string;
  status?: 'success' | 'error' | 'drift';
}
