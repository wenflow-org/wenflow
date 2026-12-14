// Admin 管理 API — 平台域
// 总览统计 / 平台设置 / 用户 / 学习者模型 / 记忆复习 / 课堂 / Agent / 运行时定义 / 成就 / 学习内容。
import { adminAxios } from './client';

/**
 * 平台统计 API
 */
export const adminDashboardApi = {
  /**
   * 获取平台统计数据。
   *
   * excludeTest（2026-12-05 口径走查）：业务量（用户 / 路径 / 任务 / 对话 / 课后总结样本）
   * 与五张业务列表页同口径——默认 true = 排除测试/审计账号。调用量、token、成本
   * 属系统运行观测，后端始终按非虚拟口径算，不受此参数影响。
   * 不传时后端 parseExcludeTest 缺省 true，与列表页默认一致。
   */
  getStats: async (excludeTest?: boolean) => {
    return adminAxios.get('/admin/overview/stats', {
      params: excludeTest === undefined ? undefined : { excludeTest },
    });
  },

  /**
   * 完课量按轨道/通道拆分（#105 读侧接入；2026-11-04 口径对齐 #186）：
   * 数据 = learner_evidence 已投影收束事件。total/byTrack/bySource 同源同口径（非虚拟），
   * 三项轨道相加即 total；虚拟学习者单列 virtualCount（不计入）；历史无 track 行归 legacy（未标记）。
   * 返回 { total, byTrack, bySource, virtualCount, pathCompletions }。
   */
  getClosureSummary: async () => {
    return adminAxios.get('/admin/overview/closure');
  },

  /**
   * 获取活动日志
   */
  getActivity: async (limit?: number, excludeTest?: boolean) => {
    return adminAxios.get('/admin/activity', { params: { limit, excludeTest: excludeTest ? '1' : undefined } });
  },
};

/**
 * 平台开关设置 API
 */
export interface RegistrationSettings {
  registrationEnabled: boolean;
  registerIpQuotaEnabled?: boolean;
  registerIpDailyQuota?: number;
}

export const adminPlatformSettingsApi = {
  getRegistrationSetting: async (): Promise<{ data: { data: RegistrationSettings } }> => {
    return adminAxios.get('/admin/settings/registration');
  },

  updateRegistrationSetting: async (data: Partial<RegistrationSettings>): Promise<{ data: { data: RegistrationSettings } }> => {
    return adminAxios.put('/admin/settings/registration', data);
  },

  getReliabilitySettings: async () => {
    return adminAxios.get('/admin/settings/reliability');
  },

  updateReliabilitySettings: async (data: {
    maxUpstreamAttempts: number;
    maxTransportRetries: number;
    maxLogicalRetries: number;
    defaultRequestTimeoutMs: number;
    retryBaseDelayMs: number;
    maxRetryAfterMs: number;
    jitterEnabled: boolean;
  }) => {
    return adminAxios.put('/admin/settings/reliability', data);
  }
};

/**
 * 用户管理 API
 */
export const adminUsersApi = {
  /**
   * 获取用户列表
   */
  getUsers: async (params?: {
    page?: number; limit?: number; search?: string; role?: string; status?: string;
    includeTest?: boolean;
    /** 保留参数（口径开关已退役，2026-10-21）：默认 = 全部非虚拟账号 */
  }) => {
    return adminAxios.get('/admin/users', { params });
  },

  /**
   * 获取用户详情
   */
  getUser: async (userId: string) => {
    return adminAxios.get(`/admin/users/${userId}`);
  },

  createUser: async (data: {
    email: string;
    password: string;
    name: string;
    role?: 'user' | 'admin';
    currentLevel?: string;
    xp?: number;
    isAdmin?: boolean;
  }) => {
    return adminAxios.post('/admin/users', data);
  },

  deleteUser: async (userId: string) => {
    return adminAxios.delete(`/admin/users/${userId}`);
  },

  batchDeleteUsers: async (ids: string[]) => {
    return adminAxios.post('/admin/users/batch-delete', { ids });
  },

  updateUser: async (
    userId: string,
    data: {
      name?: string;
      email?: string;
      isAdmin?: boolean;
      currentLevel?: string;
      xp?: number;
      password?: string;
    }
  ) => {
    return adminAxios.patch(`/admin/users/${userId}`, data);
  },

  /** 解除登录锁定（2026-12-01）：清账号失败桶并写 ADMIN_UNLOCK 审计标记。 */
  unlockLogin: async (userId: string) => {
    return adminAxios.post(`/admin/users/${userId}/unlock-login`);
  },

  /**
   * 更新用户角色
   */
  updateUserRole: async (userId: string, role: 'user' | 'admin') => {
    return adminAxios.patch(`/admin/users/${userId}/role`, { role });
  },
};

export const adminLearnerModelsApi = {
  list: async (params?: {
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
  }) => {
    return adminAxios.get('/admin/profile-learner-models', { params });
  },

  getDetail: async (userId: string, params?: {
    pathId?: string;
    mode?: 'global' | 'path' | 'teaching';
    includeTest?: boolean;
  }) => {
    return adminAxios.get(`/admin/profile-learner-models/${userId}`, { params });
  },

  recompute: async (userId: string, data?: {
    pathId?: string;
    scope?: 'global' | 'path' | 'teaching';
  }) => {
    return adminAxios.post(`/admin/profile-learner-models/${userId}/recompute`, data || {});
  },

  getEvidence: async (userId: string, params?: {
    pathId?: string;
    limit?: number;
    includeTest?: boolean;
  }) => {
    return adminAxios.get(`/admin/profile-learner-models/${userId}/evidence`, { params });
  },

  getPredictions: async (userId: string, params?: {
    includeTest?: boolean;
  }) => {
    return adminAxios.get(`/admin/profile-learner-models/${userId}/predictions`, { params });
  }
};

export const adminMemoryTracesApi = {
  list: async (params?: {
    userId?: string;
    limit?: number;
    includeVirtual?: boolean;
    /** 保留参数（口径开关已退役，2026-10-21）：只看非虚拟账号 */
    testOnly?: boolean;
  }) => {
    return adminAxios.get('/admin/memory-traces', { params });
  }
};

/**
 * 记忆与复习观测（记忆层）：到期积压 + 课内温故计划 + 概念归并审计。
 * 只读；recompute 走 observe（只记录建议，不动 memory_traces）。
 * R7 概念本体治理批：apply/reject/candidates 给「建议 → 人工确认 → 代码执行」后半环接线
 * （outlet 域：apply 引擎 + 自动档 + 预闸门 + 碎片率指标）。
 */
export const adminMemoryReviewApi = {
  /** 跨用户总览。sort/order = 服务端排序（name / traces / due / weak / strength / lastReviewed），
   *  在切片之前生效（分页列表只在当前页排会误导）。 */
  overview: async (params?: {
    limit?: number; offset?: number;
    includeVirtual?: boolean;
    /** 数据范围（2026-12-05）：real=真实（默认）/ test=只看测试审计 / all=全部非虚拟。 */
    scope?: 'real' | 'test' | 'all';
    /** 旧参数：默认 true 排除测试/审计账号。scope 给了就以 scope 为准。 */
    excludeTest?: boolean;
    sort?: string; order?: 'asc' | 'desc';
  }) => {
    return adminAxios.get('/admin/memory-review', { params });
  },
  /**
   * 单用户明细。dueSort/dueOrder = 到期清单预览的排序（记忆强度 / 掌握 / 提取次数 / 到期），
   * **由后端在截断前生效**（卡片只发前 20 条，客户端排序只会在那 20 条里换序）。
   */
  detail: async (userId: string, params?: { dueSort?: string; dueOrder?: 'asc' | 'desc' }) => {
    return adminAxios.get(`/admin/memory-review/${userId}`, { params });
  },
  /* 重观察会逐条过记忆痕迹（LLM 归并审计），真实账号 18 条痕迹实测约 35s——超过
     全站 30s 默认超时，前端先报「请求超时」而服务端仍在后台跑完，运营以为操作失败。
     这条是低频人工动作，给足 3 分钟；页面侧按钮持续显示「观察中…」。 */
  recompute: async (userId: string) => {
    /* 第二个参数必须给空对象：传 null 会被序列化成 JSON 字面量 `null`，
       后端 body-parser 严格模式只收对象/数组，直接 400（实测）。 */
    return adminAxios.post(`/admin/memory-review/${userId}/recompute`, {}, { timeout: 180_000 });
  },
  /**
   * 待审建议读取（R7 outlet 域契约「GET 候选，复用现有 proposal 读取」）。
   * ⚠ 假设（outlet 路由本批并行开发、尚未落地）：路径 = GET /admin/memory-review/:userId/candidates，
   * data 形状与 detail().audit 同源——proposals / ambiguous / dropCandidates 三组（ConceptConsolidationAudit）。
   * 页面当前消费 detail().audit（同源数据，后端已有），此绑定供候选独立刷新位使用。
   */
  candidates: async (userId: string) => {
    return adminAxios.get(`/admin/memory-review/${userId}/candidates`);
  },
  /**
   * 执行选中的建议（服务端按建议留快照/凭据，可回滚）。
   * R7 outlet 域契约「POST apply（批量，body 带确认列表）」：确认列表 = 勾选的归并规范键
   * + 确认的 ambiguous 对 + 确认清理的散键。
   * ⚠ 假设：outlet 扩展同一 POST /:userId/apply 承载 ambiguous / drops 两类确认项
   * （现有后端只处理 canonicals，多传字段会被忽略并落 skipped，不会误执行）。
   */
  apply: async (
    userId: string,
    canonicals: string[],
    options?: {
      includeNeedsReview?: boolean;
      /** 确认执行的「需人工确认」对（a ← b） */
      ambiguous?: Array<{ a: string; b: string }>;
      /** 确认清理的散键（dropCandidates.conceptKey） */
      drops?: string[];
    }
  ) => {
    return adminAxios.post(`/admin/memory-review/${userId}/apply`, {
      canonicals,
      ...(options?.includeNeedsReview ? { includeNeedsReview: true } : {}),
      ...(options?.ambiguous?.length ? { ambiguous: options.ambiguous } : {}),
      ...(options?.drops?.length ? { drops: options.drops } : {})
    });
  },
  /**
   * 驳回建议（R7 outlet 域契约「POST reject」）：服务端留痕，之后不再重复给出同一条建议。
   * ⚠ 假设（outlet 路由未落地）：路径 = POST /admin/memory-review/:userId/reject，
   * body 按三组建议各自的主键可选携带（一次可驳一组或多组）。
   */
  reject: async (
    userId: string,
    payload: {
      /** 驳回的归并建议（proposals.canonical） */
      canonicals?: string[];
      /** 驳回的「需人工确认」对（ambiguous 的 a/b） */
      ambiguous?: Array<{ a: string; b: string }>;
      /** 驳回的散键清理建议（dropCandidates.conceptKey） */
      drops?: string[];
    }
  ) => {
    return adminAxios.post(`/admin/memory-review/${userId}/reject`, payload);
  },
  /** 回滚指定归并（胜出者还原 + 被删行重建；alias 凭据按 canonical 一并还原） */
  rollback: async (userId: string, canonicals: string[]) => {
    return adminAxios.post(`/admin/memory-review/${userId}/rollback`, { canonicals });
  },
  /** 概念图视图（画布用）：节点 = 概念（带掌握度/稳定性），边 = prerequisite / part_of */
  conceptGraph: async (userId: string, params?: { pathId?: string }) => {
    return adminAxios.get(`/admin/memory-review/${userId}/concept-graph`, { params });
  }
};

export const adminTeachingSessionsApi = {
  list: async (params?: {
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
  }) => {
    return adminAxios.get('/admin/teaching-sessions', { params });
  }
};

export const adminAgentsApi = {
  /**
   * 获取 Agent 日志
   */
  getLogs: async (params?: {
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
  }) => {
    return adminAxios.get('/admin/agents/logs', { params });
  },

  getLogDetail: async (id: string) => {
    return adminAxios.get(`/admin/agents/logs/${encodeURIComponent(id)}`);
  },
};

export const adminRuntimeDefinitionsApi = {
  getAgentDefinitions: async () => {
    return adminAxios.get('/admin/runtime-definitions/agents');
  },


  getOrchestratorDefinitions: async () => {
    return adminAxios.get('/admin/runtime-definitions/orchestrators');
  },


  getPromptCallLogs: async (params?: {
    limit?: number;
    agentId?: string;
    pathId?: string;
    traceId?: string;
    parentExecutionId?: string;
    status?: 'success' | 'error' | 'drift';
  }) => {
    return adminAxios.get('/admin/runtime-definitions/prompt-call-logs', { params });
  },

};

// ============================================================
// V6 · 用户软删除 Phase 2：恢复 / 已删列表 / 含已删详情
// 说明：现有 adminUsersApi.getUsers/getUser 未扩展参数，这里以独立函数末尾追加，
//       不触碰既有代码；后端 GET /admin/users 支持 status=deleted，
//       GET /admin/users/:id 支持 includeDeleted=1（见 backend/src/routes/admin/users.ts）
// ============================================================

/** 恢复已软删用户（POST /admin/users/:id/restore；目标不存在 404、未软删 409） */
export const restoreUser = async (userId: string) => {
  return adminAxios.post(`/admin/users/${encodeURIComponent(userId)}/restore`);
};

/** 已删用户列表（status=deleted 反转软删筛选，供「已删除」筛选 pill 使用） */
export const getDeletedUsers = async (params?: { page?: number; limit?: number; search?: string }) => {
  return adminAxios.get('/admin/users', { params: { ...params, status: 'deleted' } });
};

/** 含已软删用户在内的详情（includeDeleted=1；详情页恢复入口的数据源） */
export const getUserIncludingDeleted = async (userId: string) => {
  return adminAxios.get(`/admin/users/${encodeURIComponent(userId)}`, { params: { includeDeleted: '1' } });
};

// ============================================================
// 成就管理（admin 后台：成就定义 / 解锁记录 / 发放与撤回 / 重检）
// 后端：backend/src/routes/admin/achievements.ts
// ============================================================

export interface AchievementDef {
  id: string;
  type: string;
  name: string;
  description: string;
  icon: string;
  xpReward: number;
  requirement: { type: string; value: number | string };
  unlockCount: number;
}

export interface AchievementRecord {
  id: string;
  userId: string;
  type: string;
  title: string;
  description: string | null;
  iconUrl: string | null;
  xpReward: number;
  completed: boolean;
  earnedAt: string | null;
  createdAt: string;
  user: { id: string; name: string; email: string; isVirtualLearner: boolean } | null;
}

export const adminAchievementsApi = {
  getDefinitions: async () => {
    return adminAxios.get<{ success: boolean; data: AchievementDef[] }>('/admin/achievements/definitions');
  },
  getRecords: async (params?: { page?: number; limit?: number; userId?: string; includeTest?: boolean; sort?: 'earnedAt' | 'xpReward'; order?: 'asc' | 'desc' }) => {
    return adminAxios.get<{ success: boolean; data: { records: AchievementRecord[]; pagination: { total: number; page: number; limit: number } } }>(
      '/admin/achievements/records',
      { params }
    );
  },
  grant: async (userId: string, achievementId: string) => {
    return adminAxios.post('/admin/achievements/grant', { userId, achievementId });
  },
  revoke: async (recordId: string) => {
    return adminAxios.post('/admin/achievements/revoke', { recordId });
  },
};

// ============================================================
// 内容管理（admin 后台：学习路径治理）
// 后端：backend/src/routes/admin/learning-content.ts
// ============================================================

export interface LearningPathRow {
  id: string;
  title: string;
  subject: string;
  status: string;
  difficulty: string;
  estimatedHours: number | null;
  totalMilestones: number;
  completedMilestones: number;
  /** 子任务口径进度（2026-10-31 外部评审 P1-2）：与学员概览/座舱 Path 步点同源；旧部署缺省回退里程碑口径 */
  totalTasks?: number;
  completedTasks?: number;
  aiGenerated: boolean;
  createdAt: string;
  updatedAt: string;
  /** 真墙钟「最近活动」（后端派生；updatedAt 会被虚拟学习者的模拟钟写成未来日期，列表按此排序/展示） */
  lastActivityAt?: string | null;
  deadline: string | null;
  user: { id: string; name: string; email: string; isVirtualLearner: boolean } | null;
  milestoneStatuses: string[];
  milestoneCount: number;
}

export interface LearningContentStats {
  total: number;
  byStatus: Record<string, number>;
  bySubject: Array<{ subject: string; count: number }>;
  totalMilestones: number;
  totalTasks: number;
}

export const adminLearningContentApi = {
  listPaths: async (params?: {
    page?: number;
    limit?: number;
    status?: string;
    subject?: string;
    keyword?: string;
    /** 按学习者收窄（学习者详情页的路径作用域选择器要列出「这个人名下的路径」） */
    userId?: string;
    includeTest?: boolean;
    /** 数据范围（2026-12-05）：real=真实（默认）/ test=只看测试审计 / all=全部非虚拟。 */
    scope?: 'real' | 'test' | 'all';
    /** 旧参数：默认 true 排除测试/审计账号。scope 给了就以 scope 为准。 */
    excludeTest?: boolean;
    testOnly?: boolean;
    qaOnly?: boolean;
  }) => {
    return adminAxios.get<{ success: boolean; data: { paths: LearningPathRow[]; pagination: { total: number; page: number; limit: number } } }>(
      '/admin/learning-content/paths',
      { params }
    );
  },
  getPathDetail: async (id: string) => {
    return adminAxios.get(`/admin/learning-content/paths/${encodeURIComponent(id)}`);
  },
  archivePath: async (id: string) => {
    return adminAxios.post(`/admin/learning-content/paths/${encodeURIComponent(id)}/archive`);
  },
  restorePath: async (id: string) => {
    return adminAxios.post(`/admin/learning-content/paths/${encodeURIComponent(id)}/restore`);
  },
  // 重试路径生成（failed/生成停滞的运营救援）：后端按 learningPathId 找最新虚拟会话代发；
  // 守卫拒绝时 HTTP 200 + success:false（error 为中文原因字符串），调用方须检查 res.data.success
  retryGeneration: async (id: string) => {
    return adminAxios.post<{ success: boolean; data?: { success: boolean; retryType?: string; runId?: string; error?: string }; error?: string }>(
      `/admin/learning-content/paths/${encodeURIComponent(id)}/retry-generation`
    );
  },
  deletePath: async (id: string) => {
    return adminAxios.delete(`/admin/learning-content/paths/${encodeURIComponent(id)}`);
  },
  getStats: async (includeTest?: boolean, testOnly?: boolean, qaOnly?: boolean, excludeTest?: boolean, scope?: 'real' | 'test' | 'all') => {
    return adminAxios.get<{ success: boolean; data: LearningContentStats }>('/admin/learning-content/stats', {
      params: { includeTest, testOnly: testOnly || undefined, qaOnly: qaOnly || undefined, excludeTest, scope },
    });
  },
};
