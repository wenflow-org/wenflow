// Admin 管理 API
import { setAuthFlashMessage } from '@/utils/authFlash';
import { clearUserLocalState } from '@/utils/sessionCleanup';
import { AI_REQUEST_TIMEOUT } from '@/utils/api';
import { createApiClient } from '@/utils/http';
const ADMIN_SESSION_REQUEST_TIMEOUT_MS = 10000;
/* token-cost 四个端点是全表聚合慢查询（冷载实测 7 天窗 ~11.6s、90 天窗 ~21.7s；
   负载下可超默认 30s 被 axios abort——走查 F8-3 的 net::ERR_ABORTED @30007ms）。
   分析页非操作面，单点放宽到 2min；其余 admin 请求保持 30s 默认不变。 */
const TOKEN_COST_REQUEST_TIMEOUT_MS = 120000;

/**
 * 管理员会话标记：token 已通过 HttpOnly Cookie 下发，JS 侧只记录"已登录"标记（非敏感）
 */
export const ADMIN_SESSION_KEY = 'wenflow_admin_session';
export const ADMIN_SESSION_CLEAR_EVENT_KEY = 'wenflow_admin_session_cleared';

const adminSessionTabId = createCommandId();

function isProtectedAdminPathname(pathname: string): boolean {
  const normalizedPath = pathname.toLowerCase().replace(/\/+$/, '') || '/';
  if (normalizedPath !== '/admin' && !normalizedPath.startsWith('/admin/')) return false;

  return normalizedPath !== '/admin/login';
}

let adminProtectedLocationResolver = () => isProtectedAdminPathname(window.location.pathname);

export function setAdminProtectedLocationResolver(resolver: () => boolean): void {
  adminProtectedLocationResolver = resolver;
}

export function isAdminSessionClearBroadcast(value: string | null): boolean {
  if (!value) return false;

  try {
    return JSON.parse(value).source !== adminSessionTabId;
  } catch {
    return true;
  }
}

export const hasAdminSession = (): boolean =>
  localStorage.getItem(ADMIN_SESSION_KEY) === '1'
  || sessionStorage.getItem(ADMIN_SESSION_KEY) === '1';

function createCommandId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `cmd_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

/**
 * 黑盒命令 Idempotency-Key 会话级缓存（P0-1 死锁修复）：
 * 同一 (sessionId, commandKey) 的命令在终态（成功或不可重试失败）前复用同一 key，
 * 使后端 barrier 允许的「同 key 重试对账」路径可用；终态后清除，下一次操作使用新 key
 * （step/observe 类每次操作都是新命令，不会误复用上一次的 key）。
 * 仅内存缓存：页面刷新后丢失 key 时，由后端自动对账 barrier（tryResolveOrderingBarrier）兜底。
 */
const BLACKBOX_COMMAND_KEY_CACHE_LIMIT = 200;
const blackboxCommandKeyCache = new Map<string, string>();

export function getOrCreateBlackboxCommandKey(sessionId: string, commandKey: string): string {
  const cacheKey = `${sessionId}::${commandKey}`;
  let value = blackboxCommandKeyCache.get(cacheKey);
  if (value) {
    // LRU 触达续期：删后重插使其移到 Map 尾部（Map 迭代序=插入序，头部即最久未用）
    blackboxCommandKeyCache.delete(cacheKey);
    blackboxCommandKeyCache.set(cacheKey, value);
    return value;
  }
  if (blackboxCommandKeyCache.size >= BLACKBOX_COMMAND_KEY_CACHE_LIMIT) {
    // LRU 逐出最旧一条（原 clear() 整表清空会把仍在途命令的 key 一并清掉——
    // 这些命令重试时后端无法按同 key 对账，幂等屏障形同虚设）
    const oldest = blackboxCommandKeyCache.keys().next().value;
    if (oldest !== undefined) blackboxCommandKeyCache.delete(oldest);
  }
  value = createCommandId();
  blackboxCommandKeyCache.set(cacheKey, value);
  return value;
}

export function clearBlackboxCommandKey(sessionId: string, commandKey: string): void {
  blackboxCommandKeyCache.delete(`${sessionId}::${commandKey}`);
}

/** 测试辅助：清空缓存，避免用例间 key 泄漏 */
export function resetBlackboxCommandKeyCache(): void {
  blackboxCommandKeyCache.clear();
}

/** 命令是否已达成终态判定：可重试失败（503 / retryable=true）保留 key，成功与不可重试失败清除 key */
export function isRetryableBlackboxCommandError(error: unknown): boolean {
  const response = (error as { response?: { status?: number; data?: { retryable?: unknown } } })?.response;
  return response?.data?.retryable === true || response?.status === 503;
}

/** 黑盒写命令统一发送：同一逻辑命令复用同一 Idempotency-Key，直到命令终态 */
async function sendBlackboxCommand(
  path: string,
  sessionId: string,
  commandKey: string,
  body: unknown,
  expectedTraceCount: number
) {
  const idempotencyKey = getOrCreateBlackboxCommandKey(sessionId, commandKey);
  try {
    const response = await adminAxios.post(path, body, {
      headers: {
        'Idempotency-Key': idempotencyKey,
        'X-Expected-Trace-Count': String(expectedTraceCount)
      }
    });
    clearBlackboxCommandKey(sessionId, commandKey);
    return response;
  } catch (error) {
    if (!isRetryableBlackboxCommandError(error)) clearBlackboxCommandKey(sessionId, commandKey);
    throw error;
  }
}

/** 黑盒命令标识：action 按动作内容（含会话绑定），step/observe 按类型（后端 barrier 按 key 去重） */
function blackboxActionCommandKey(action: Record<string, unknown>): string {
  return `action:${JSON.stringify(action)}`;
}

let unauthorizedRedirect: Promise<void> | null = null;

/**
 * 后端「管理员会话被吊销/过期」的原文（admin.middleware.ts）。
 * 与「管理员权限已失效」同为 403，必须按文案区分：前者清会话跳登录，后者是账号被撤权。
 */
const ADMIN_SESSION_REVOKED_MESSAGE = '会话已吊销或过期';

function isAdminLogoutRequest(url?: string): boolean {
  return url === '/admin-auth/logout';
}

/** 清除失效会话并跳转登录页；重复调用只执行一次，避免重复广播。 */
export function handleAdminAuthenticationFailure(): void {
  if (unauthorizedRedirect) return;

  unauthorizedRedirect = Promise.resolve().then(() => {
    try {
      clearAdminSession();
    } catch (error) {
      console.error('[admin-session-clear-error]', error);
    }
    setAuthFlashMessage('管理员登录状态已过期，请重新登录。');
    // 保留回跳地址，重新登录后可返回原页面
    const redirect = encodeURIComponent(
      window.location.pathname + window.location.search + window.location.hash
    );
    window.location.replace(`/admin/login?redirect=${redirect}`);
  });
}

// 会话认证依赖 HttpOnly Cookie（withCredentials），无需在请求头注入 Token。
// 实例经 utils/http.ts 工厂创建（拦截器单实现；admin 画像：原样返回 response、
// 401 受保护路径守卫重定向、错误/取消统一归一化—— errMsg 等消费形态兼容）。
const adminAxios = createApiClient({
  timeout: 30000, // 30秒超时
  isAuthEndpoint: isAdminLogoutRequest,
  handleUnauthorized: async () => {
    // 登录页自身/登出请求的 401 不触发；受保护管理路径上的 401 清除会话并跳登录
    if (adminProtectedLocationResolver()) {
      handleAdminAuthenticationFailure();
    }
  },
  /**
   * 会话吊销的 403（2026-12-05 视觉复核实锤）。
   *
   * 后端在管理员会话被吊销/过期时返回 403 + `会话已吊销或过期`（admin.middleware.ts），
   * 而「管理员权限已失效」也是 403。两者必须分开：前者要清会话跳登录，后者是账号被撤权。
   * 这里只认前者——按后端给的那句原文匹配，不猜状态码；文案若改，这里同步失败会退化成
   * 「停在空页」，所以同时给 admin.middleware 的 __tests__ 锁住这句原文。
   */
  handleSessionRevoked: async (error) => {
    const data = error.response?.data as { error?: { message?: string } | string } | undefined
    const message = typeof data?.error === 'string' ? data.error : data?.error?.message
    if (message !== ADMIN_SESSION_REVOKED_MESSAGE) return
    if (!adminProtectedLocationResolver()) return
    handleAdminAuthenticationFailure()
  },
});

// 导出 axios 实例供其他模块使用
export { adminAxios };

/** 清除管理员会话的所有本地标记，并默认通知其他标签页 */
export function clearAdminSession(notifyOtherTabs = true): void {
  localStorage.removeItem('admin_user');
  sessionStorage.removeItem('admin_user');
  localStorage.removeItem(ADMIN_SESSION_KEY);
  sessionStorage.removeItem(ADMIN_SESSION_KEY);
  // 管理员登出同步清除投影令牌（真实凭据，防止残留放行受保护路由）
  clearUserLocalState();

  if (notifyOtherTabs) {
    try {
      localStorage.setItem(ADMIN_SESSION_CLEAR_EVENT_KEY, JSON.stringify({
        source: adminSessionTabId,
        nonce: createCommandId()
      }));
    } catch (error) {
      console.error('[admin-session-clear-broadcast-error]', error);
    }
  }
}

/** 记录管理员会话标记（remember 决定存 localStorage 还是 sessionStorage） */
export function markAdminSession(remember: boolean): void {
  localStorage.removeItem(ADMIN_SESSION_KEY);
  sessionStorage.removeItem(ADMIN_SESSION_KEY);
  const storage = remember ? localStorage : sessionStorage;
  storage.setItem(ADMIN_SESSION_KEY, '1');
}

/**
 * 认证 API
 */
export const adminAuthApi = {
  /**
   * 管理员登录
   */
  login: async (data: { name: string; password: string; remember?: boolean }) => {
    return adminAxios.post('/admin-auth/login', data);
  },

  /**
   * 获取当前管理员信息；会话校验使用短超时，避免 BFCache 恢复时长时间隐藏页面
   */
  getMe: async () => {
    return adminAxios.get('/admin-auth/me', { timeout: ADMIN_SESSION_REQUEST_TIMEOUT_MS });
  },

  /**
   * 登出：以后端成功清除 HttpOnly Cookie 为准，确认后才清除并广播本地会话
   */
  logout: async (): Promise<void> => {
    const response = await adminAxios.post(
      '/admin-auth/logout',
      undefined,
      { timeout: ADMIN_SESSION_REQUEST_TIMEOUT_MS }
    );
    if (response.data?.success !== true) {
      throw new Error('管理员登出未获得服务端确认');
    }
    clearAdminSession();
  },
};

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
// V3 字段路由（AGENT_IO_DESIGN_V3 §3）
// ============================================================

/**
 * Skill 工作台综合元数据 API
 * 一次拉回：skill manifest + 隶属 Agent + 模型配置 + prompt 版本 + 字段契约 + 调用统计
 * 完成度扩展：completion 字段；不在 manifest 但户口簿有登记的
 * skill 降级返回 draft 态（data.draft=true + completion + displayName/description），不再 404。
 */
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

export const adminSkillWorkbenchApi = {
  getMeta: async (skillId: string) => {
    const canonicalSkillId = skillId.startsWith('skill:') ? skillId : `skill:${skillId}`;
    // 返回体结构：{ success, data: SkillWorkbenchMeta }；data.completion 为可选新增字段，
    // 404 降级分支 data.draft=true。既有调用方（SkillDetail / 编排图）用
    // `res?.data?.data ?? res?.data` 取值，保持返回类型宽松不破坏。
    return adminAxios.get(`/admin/skills/${encodeURIComponent(canonicalSkillId)}/workbench-meta`);
  },
};

/**
 * 字段路由中心 API（agent 管辖 skill 的字段归属/流向/编辑）
 */
export const adminFieldRoutingsApi = {
  getStages: async () => adminAxios.get('/admin/field-routings/stages'),

  getLineage: async () => adminAxios.get('/admin/field-routings/lineage'),

  /** promptRole 词表（轻量，仅两行速查用；编排文件弹窗不拉阶段数据） */
  getRoleMeta: async () => adminAxios.get('/admin/field-routings/role-meta'),

  getStageDetail: async (stage: string) =>
    adminAxios.get(`/admin/field-routings/stages/${encodeURIComponent(stage)}`),

  /** skill 维度字段路由读取（M1 统一编辑）：产出行 + fields + core 状态投影（analyzeCoreFieldsSync 单 skill） */
  getSkillRoutings: async (skillId: string) =>
    adminAxios.get(`/admin/field-routings/skill/${encodeURIComponent(skillId)}`),

  getChanges: async (params?: { stage?: string; fieldId?: string; limit?: number }) =>
    adminAxios.get('/admin/field-routings/changes', { params }),

  getDrift: async (params?: { kind?: 'contract' | 'field' | 'routing'; stage?: string }) =>
    adminAxios.get('/admin/field-routings/drift', { params }),

  getGateTelemetry: async () => adminAxios.get('/admin/field-routings/gate-telemetry'),

  /** 近 N 天每阶段的真实调用量 / 失败数（编排总览的活态脉搏）。
   *  与 gate-telemetry 的 byStage.calls 不同源：后者是进程内计数、重启清零。 */
  getStagePulse: async (days = 7) =>
    adminAxios.get('/admin/field-routings/stage-pulse', { params: { days } }),

  getOrchestrationFile: async (stage: string) =>
    adminAxios.get(`/admin/field-routings/orchestration/${encodeURIComponent(stage)}`),

  saveOrchestrationFile: async (stage: string, content: string) =>
    adminAxios.put(`/admin/field-routings/orchestration/${encodeURIComponent(stage)}`, { content }),

  syncOrchestrationFile: async (stage: string) =>
    adminAxios.post(`/admin/field-routings/orchestration/${encodeURIComponent(stage)}/sync`),

  /**
   * 清理孤儿行（P2 补全）：编排文件声明删除 → DB 孤儿行清理。
   * dryRun 默认 true（只报告不删）；dryRun=false 才执行删除（删除前写
   * node_config_changes 审计，changeType='orchestration-prune'）。
   */
  pruneOrchestrationFile: async (stage: string, dryRun = true) =>
    adminAxios.post(`/admin/field-routings/orchestration/${encodeURIComponent(stage)}/prune`, { dryRun }),

  /**
   * 行级编辑路由行（2026-08 编排图页重构恢复）：仅允许编辑路由行属性
   * （render/handoff/internal/accumulate/visibilityPreset/notes），
   * 后端会同步回写编排文件（File-as-Truth 单源化保持）并写审计。
   */
  patchRouting: async (agentId: string, fieldId: string, data: {
    render?: 'visible' | 'hidden';
    handoff?: string[];
    internal?: boolean;
    accumulate?: boolean;
    visibilityPreset?: string | null;
    notes?: string | null;
  }) =>
    adminAxios.patch(
      `/admin/field-routings/routings/${encodeURIComponent(agentId)}/${encodeURIComponent(fieldId)}`,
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
export const adminApiConfigApi = {
  getConfig: async () => {
    return adminAxios.get('/admin/api-config');
  },

  updateConfig: async (data: {
    apiUrl: string;
    apiKey: string;
    availableModels: string | string[];
    defaultModel: string;
    defaultEvaluationModel: string;
    defaultThinkingMode?: string;
    defaultReasoningEffort?: string;
  }) => {
    return adminAxios.put('/admin/api-config', data);
  },

  /**
   * 重置为默认配置：删除 platform 配置行（服务地址 / 密钥 / 模型路由等全部回默认）。
   * 高风险不可撤销——前端须二次确认后调用。
   */
  resetConfig: async () => {
    return adminAxios.post('/admin/api-config/reset');
  },

  testConnection: async (data: { apiUrl: string; apiKey: string }) => {
    return adminAxios.post('/admin/api-config/test', data);
  },

  updateNetworkPolicy: async (data: {
    adminAccessMode: 'loopback' | 'private' | 'any';
    adminAllowedIps: string[];
    allowPrivateNetwork: boolean;
    privateNetworkHosts: string[];
  }) => {
    return adminAxios.put('/admin/api-config/network-policy', data);
  },

  /**
   * 模型配置总览（只读）：能力注册表 / 别名映射 / 默认解析 / 配置漂移告警。
   * 模型目录的唯一写源 = File-as-Truth 配置文件 llm-providers.json（doc/MODEL_GATEWAY_DESIGN.md §4.2）。
   * 2026-11-04 用户「去掉降级这个功能，不要」：降级链 / 部署冷却两项已随降级整条下线。
   */
  getModelRegistry: async () => {
    return adminAxios.get('/admin/model-registry');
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
  get: async () => adminAxios.get('/admin/model-providers'),

  create: async (data: {
    id: string;
    name?: string;
    description?: string;
    enabled?: boolean;
    baseUrl: string;
    apiKeyEnv?: string;
    apiKey?: string;
    /** null = 未声明（按端点来源推导） */
    supportsSystemRole?: boolean | null;
  }) => adminAxios.post('/admin/model-providers', data),

  update: async (providerId: string, data: {
    name?: string;
    description?: string;
    enabled?: boolean;
    baseUrl?: string;
    apiKey?: string;
    /** null = 清除声明，回到按端点来源推导 */
    supportsSystemRole?: boolean | null;
  }) => adminAxios.patch(`/admin/model-providers/${encodeURIComponent(providerId)}`, data),

  remove: async (providerId: string) => adminAxios.delete(`/admin/model-providers/${encodeURIComponent(providerId)}`),

  addModel: async (providerId: string, data: Record<string, unknown>) =>
    adminAxios.post(`/admin/model-providers/${encodeURIComponent(providerId)}/models`, data),

  /** 批量引入（模型选择器确认）：一次写盘，任一 id 冲突整批拒绝 */
  addModels: async (providerId: string, models: Array<Record<string, unknown>>) =>
    adminAxios.post(`/admin/model-providers/${encodeURIComponent(providerId)}/models/bulk`, { models }),

  updateModel: async (providerId: string, modelId: string, data: Record<string, unknown>) =>
    adminAxios.patch(`/admin/model-providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}`, data),

  removeModel: async (providerId: string, modelId: string) =>
    adminAxios.delete(`/admin/model-providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}`),

  /** 真实调用一次（用该供应商自己的地址与密钥），回显原文与耗时 */
  test: async (providerId: string, data: { modelId?: string; prompt?: string }) =>
    adminAxios.post(`/admin/model-providers/${encodeURIComponent(providerId)}/test`, data)
};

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

/**
 * 基础设施模型（embedding / rerank / decision）：平台模型能力，不随插件启停。
 * embedding/rerank 必需，decision 可选；配置落 platform_settings，密钥落 provider_secrets 密文。
 */
export const adminInfraModelsApi = {
  get: async () => adminAxios.get('/admin/infra-models'),
  update: async (data: InfraModelsUpdateInput) => adminAxios.put('/admin/infra-models', data),
  /** 测试连通性：传 model 就测那一行（模型池里逐行测），不传测当前启用项 */
  test: async (kind: InfraModelKind, model?: string) =>
    adminAxios.post('/admin/infra-models/test', model ? { kind, model } : { kind }),
  /** 用这条能力的连接向上游拉模型清单（P1 2026-11-04）：向量 / 重排不必手打模型 ID。
   *  独立服务可带草稿连接：填地址与密钥后直接拉，不必先保存一次。
   *  决策端点是 SystemOne 协议，不走这里。 */
  pull: async (data: { kind: 'embedding' | 'rerank'; endpoint?: string; apiKey?: string }) =>
    adminAxios.post('/admin/infra-models/pull', data)
};

// ============================================================
// 健康中心（漂移/健康提醒聚合，编排图页顶部健康区数据源）
// 契约：GET /api/admin/health-center（60s 缓存，refresh=1 强制）、
//       POST /api/admin/health-center/fix（body: { id }，仅 fixable 类）
// ============================================================

export type HealthCenterItemId =
  | 'w4-corehash'
  | 'field-routing-contract'
  | 'field-routing'
  | 'contract-parity'
  | 'orchestration-steps'
  | 'snapshots'
  | 'yaml-crosscheck'
  | 'params-consistency'
  | 'fields-sync'
  | 'w1-active'
  | 'w2-registration'
  | 'w3-wiring'
  | 'override-record'
  | 'runtime-prompt'
  | 'runtime-degradation'
  | 'runtime-outbox-dead';

/** 基准元数据：谁是真源（DRIFT_BASELINE_SURVEY §4.1） */
export type HealthCenterBase =
  | 'file:core.yaml'
  | 'file:manifest'
  | 'file:orchestration'
  | 'file:skills.yaml'
  | 'bidirectional'
  | 'db:managed'
  | 'runtime';

/** 语义分级：决定修复语义 */
export type HealthCenterSemantics = 'baseline-drift' | 'consistency' | 'override-record' | 'runtime-info';

export type HealthSeverity = 'ok' | 'warn' | 'error' | 'info';

export interface HealthCenterItem {
  id: HealthCenterItemId;
  label: string;
  base: HealthCenterBase;
  semantics: HealthCenterSemantics;
  severity: HealthSeverity;
  status: string;
  count: number;
  detail: string[];
  cause: string;
  /** 正常态的行内说明（异常态才读 cause）。后端逐项声明，前端不再拿 cause 当常驻副标题。 */
  okNote: string;
  action: 'fixable' | 'manual' | 'none';
  fixHint: string;
  source: string;
}

export interface HealthCenterSummary {
  total: number;
  baselineDrift: number;
  consistency: number;
  overrideRecord: number;
  fixable: number;
}

export interface HealthCenterReport {
  generatedAt: string;
  summary: HealthCenterSummary;
  items: HealthCenterItem[];
}

export interface HealthCenterFixResult {
  id: HealthCenterItemId;
  fixed: boolean;
  backupDir: string | null;
  gitCommitHint: string;
  before: HealthCenterItem;
  after: HealthCenterItem;
  auditId?: string;
}

// ============================================================
// 巡检工作台聚合（G1：GET /api/admin/health-center/summary）
// 一次请求返回五分组：健康 13 项 / 漂移三义 / 对账 W1-W5 / 完成度五档 / 全局统计
// ============================================================

export type HealthCompletionState = 'draft' | 'handler-ready' | 'core-ready' | 'fields-synced' | 'live';

/** 漂移摘要：三种漂移语义各自独立计数（术语统一，ADMIN_IA_AUDIT §3.2） */
export interface HealthDriftSummary {
  /** 契约漂移（编排契约声明 vs DB，health item field-routing-contract） */
  contract: number;
  /** W4 哈希漂移（core → 产物 → DB 哈希，health item w4-corehash） */
  hash: number;
  /** 运行时漂移（遥测 promptDrift 观测，health item runtime-prompt） */
  runtime: number;
}

/** 对账摘要：W1-W5 简版计数（与 skills-readiness 同一报告派生） */
export interface HealthReconciliationSummary {
  /** 户口簿活跃 skill 总数（对账对象） */
  total: number;
  /** W2 缺注册：户口簿登记但 skill_registrations 无行 */
  missingRegistration: number;
  /** W2 幽灵注册：注册表行不在户口簿活跃集 */
  zombieRegistration: number;
  /** W1 缺 ACTIVE：户口簿登记（有 prompt 文件）但无 ACTIVE prompt */
  missingActive: number;
  /** W1 幽灵 ACTIVE：agent_prompts ACTIVE 的 skill 不在户口簿活跃集 */
  zombieActive: number;
  /** W1 僵尸技能 ACTIVE 残留（保留注册零调用） */
  zombieSkillActive: number;
  /** W3 接线差集：steps 引用缺户口簿登记 + 户口簿登记缺 steps 引用 */
  unwired: number;
}

/** 完成度摘要：五档分布计数（明细仍走 /skills/reconciliation） */
export interface HealthCompletionSummary {
  distribution: Record<HealthCompletionState, number>;
  /** 已达 live 档的 skill 数 */
  live: number;
}

/** 全局统计 */
export interface HealthGlobalSummary {
  /** skill 总数（户口簿活跃集） */
  total: number;
  aux: number;
  mainline: number;
  handlerOnly: number;
  /** 异常 skill 数：任一已评估的完成度检查项不过 */
  abnormalSkills: number;
}

export interface HealthCenterSummaryReport {
  generatedAt: string;
  health: {
    summary: HealthCenterSummary;
    items: HealthCenterItem[];
    /** 异常检查项数（severity=error/warn，不含 info 观测项） */
    abnormal: number;
  };
  drift: HealthDriftSummary;
  reconciliation: HealthReconciliationSummary;
  completion: HealthCompletionSummary;
  global: HealthGlobalSummary;
}

export const adminHealthCenterApi = {
  /**
   * 统一健康清单；refresh=true 时绕过 60s 缓存强制重算。
   */
  get: async (refresh = false) => {
    return adminAxios.get<{ success: boolean; data: HealthCenterReport }>('/admin/health-center', {
      params: refresh ? { refresh: 1 } : {},
    });
  },

  /**
   * 巡检聚合（G1 一页式巡检工作台）：健康 13 项 + 漂移 + 对账 + 完成度 + 全局统计；
   * refresh=true 时绕过 60s 缓存强制重算（?refresh=1）。
   */
  getSummary: async (refresh = false) => {
    return adminAxios.get<{ success: boolean; data: HealthCenterSummaryReport }>(
      '/admin/health-center/summary',
      { params: refresh ? { refresh: 1 } : {} },
    );
  },

  /**
   * 一键修复（仅 fixable：w4-corehash / field-routing / snapshots）；
   * manual 类后端返回 409 + 指引。
   */
  fix: async (id: HealthCenterItemId) => {
    return adminAxios.post<{ success: boolean; data: HealthCenterFixResult }>('/admin/health-center/fix', { id });
  },
};

/**
 * 运营术语表（全局「这是什么」抽屉数据源）
 * 后端从 yaml-vocabulary（promptRole 人话）+ glossary-content（概念/完成度/文档）派生
 */
export interface GlossaryTerm {
  term: string;
  def: string;
  category: 'concept' | 'flow' | 'status' | 'health';
  where?: string;
}

export interface GlossaryPayload {
  promptRoles: Array<{ id: string; label: string; hint: string }>;
  completionStates: Array<{ status: string; label: string; short: string; hint: string }>;
  semantics: Array<{ id: string; label: string; hint: string }>;
  stages: Array<{ id: string; label: string; hint: string }>;
  terms: GlossaryTerm[];
  docs: Array<{ title: string; path: string; desc: string }>;
  vocabularyVersion: string;
}

export const adminGlossaryApi = {
  get: async () => {
    return adminAxios.get<{ success: boolean; data: GlossaryPayload }>('/admin/glossary');
  },
};

/**
 * 用户反馈中心（前台教学反馈的收集与处理）
 */
export const adminFeedbackApi = {
  list: async (params?: {
    page?: number;
    limit?: number;
    maxRating?: number;
    status?: 'new' | 'triaged' | 'resolved' | 'dismissed';
    userId?: string;
    taskId?: string;
    /** includeTest=true 是按 id 直查虚拟账号的逃生口（不是页面视角）；默认全部非虚拟账号 */
    includeTest?: boolean;
  }) => {
    return adminAxios.get('/admin/feedback', { params });
  },
  getDetail: async (feedbackId: string) => {
    return adminAxios.get(`/admin/feedback/${encodeURIComponent(feedbackId)}`);
  },
  update: async (
    feedbackId: string,
    payload: {
      status?: 'new' | 'triaged' | 'resolved' | 'dismissed';
      assigneeAdminId?: string | null;
      internalNote?: string | null;
    }
  ) => {
    return adminAxios.patch(`/admin/feedback/${encodeURIComponent(feedbackId)}`, payload);
  },
  getTrend: async (days = 30) => {
    return adminAxios.get('/admin/feedback/trend', { params: { days } });
  }
};

/**
 * Token 成本统计（LLM 用量与成本透视）
 */
/** 成本页账号口径（2026-12-02）：all=全部 / real=仅非虚拟账号 / virtual=仅虚拟学习者 */
export type TokenCostScope = 'all' | 'real' | 'virtual'

export const adminTokenCostApi = {
  /** 总览：总量 / 调用数 / 失败数 / prompt·completion 拆分 / 按天趋势（含逐日金额） */
  getSummary: async (params?: { days?: number; scope?: TokenCostScope }) => {
    return adminAxios.get('/admin/token-cost/summary', {
      params,
      timeout: TOKEN_COST_REQUEST_TIMEOUT_MS,
    });
  },
  /** per-agent（skill）token 排行 */
  getBySkill: async (params?: { days?: number; scope?: TokenCostScope }) => {
    return adminAxios.get('/admin/token-cost/by-skill', {
      params,
      timeout: TOKEN_COST_REQUEST_TIMEOUT_MS,
    });
  },
  /** per-user token 排行（q=按 用户ID/昵称/邮箱 服务端搜索） */
  getByUser: async (params?: { days?: number; scope?: TokenCostScope; limit?: number; q?: string }) => {
    return adminAxios.get('/admin/token-cost/by-user', {
      params,
      timeout: TOKEN_COST_REQUEST_TIMEOUT_MS,
    });
  },
  /** per-model token 排行 */
  getByModel: async (params?: { days?: number; scope?: TokenCostScope }) => {
    return adminAxios.get('/admin/token-cost/by-model', {
      params,
      timeout: TOKEN_COST_REQUEST_TIMEOUT_MS,
    });
  },
};

/**
 * Goal 会话管理（目标对话 → 路径生成源头）
 */
export const adminGoalConversationsApi = {
  list: async (params?: {
    page?: number; limit?: number; status?: string; userId?: string;
    includeTest?: boolean;
    /** 数据范围（2026-12-05）：real=真实（默认）/ test=只看测试审计 / all=全部非虚拟。
     *  页头三段器直接传这一档；后端 buildListScopeWhere 与 KPI 同源解析。 */
    scope?: 'real' | 'test' | 'all';
    /** 旧参数：默认 true 排除测试/审计账号。scope 给了就以 scope 为准。 */
    excludeTest?: boolean;
  }) => {
    return adminAxios.get('/admin/goal-conversations', { params });
  },
  getDetail: async (id: string) => {
    return adminAxios.get(`/admin/goal-conversations/${encodeURIComponent(id)}`);
  },
  remove: async (id: string) => {
    return adminAxios.delete(`/admin/goal-conversations/${encodeURIComponent(id)}`);
  },
  regeneratePath: async (id: string) => {
    // LLM 上游调用（Path 重生成）：放宽到 AI 请求超时
    return adminAxios.post(`/admin/goal-conversations/${encodeURIComponent(id)}/regenerate-path`, undefined, { timeout: AI_REQUEST_TIMEOUT });
  },
  getStats: async (includeTest?: boolean, testOnly?: boolean, qaOnly?: boolean, excludeTest?: boolean, scope?: 'real' | 'test' | 'all') => {
    return adminAxios.get('/admin/goal-conversations/stats/overview', {
      params: { includeTest, testOnly: testOnly || undefined, qaOnly: qaOnly || undefined, excludeTest, scope },
    });
  }
};

/**
 * 开放专题包管理（运营中心 → 专题与资料）
 *
 * 资料三源：upload（后台直传）/ localDir（服务器目录挂载 + 重扫）/ mcp（知识库同步快照）。
 * 所有同步端点返回 `{ added, updated, removed, failed[] }`，前端按此展示逐文件结果。
 */
export const adminTopicPacksApi = {
  list: async (params: { page?: number; limit?: number; status?: string; keyword?: string } = {}) => {
    return adminAxios.get('/admin/topic-packs', { params });
  },
  stats: async () => {
    return adminAxios.get('/admin/topic-packs/stats');
  },
  sourceCapabilities: async () => {
    return adminAxios.get('/admin/topic-packs/source-capabilities');
  },
  detail: async (id: string) => {
    return adminAxios.get(`/admin/topic-packs/${encodeURIComponent(id)}`);
  },
  create: async (data: Record<string, unknown>) => {
    return adminAxios.post('/admin/topic-packs', data);
  },
  update: async (id: string, data: Record<string, unknown>) => {
    return adminAxios.put(`/admin/topic-packs/${encodeURIComponent(id)}`, data);
  },
  remove: async (id: string) => {
    return adminAxios.delete(`/admin/topic-packs/${encodeURIComponent(id)}`);
  },
  setAccessCode: async (id: string, code: string) => {
    return adminAxios.put(`/admin/topic-packs/${encodeURIComponent(id)}/access-code`, { code });
  },
  materials: async (id: string) => {
    return adminAxios.get(`/admin/topic-packs/${encodeURIComponent(id)}/materials`);
  },
  uploadMaterials: async (id: string, files: File[]) => {
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);
    // 解析在服务端（officeparser + 文本层闸门），大文件给足时间
    return adminAxios.post(`/admin/topic-packs/${encodeURIComponent(id)}/materials/upload`, form, {
      timeout: 120_000,
    });
  },
  syncLocalDir: async (id: string, path: string) => {
    return adminAxios.post(`/admin/topic-packs/${encodeURIComponent(id)}/materials/sync-local`, { path }, {
      timeout: 120_000,
    });
  },
  syncMcp: async (id: string, data: { toolId: string; params?: Record<string, unknown>; titlePrefix?: string }) => {
    return adminAxios.post(`/admin/topic-packs/${encodeURIComponent(id)}/materials/sync-mcp`, data, {
      timeout: 120_000,
    });
  },
  detachMaterial: async (id: string, materialId: string) => {
    return adminAxios.delete(
      `/admin/topic-packs/${encodeURIComponent(id)}/materials/${encodeURIComponent(materialId)}`
    );
  },
  reorderMaterials: async (id: string, materialIds: string[]) => {
    return adminAxios.put(`/admin/topic-packs/${encodeURIComponent(id)}/materials/order`, { materialIds });
  },
  sessions: async (id: string) => {
    return adminAxios.get(`/admin/topic-packs/${encodeURIComponent(id)}/sessions`);
  },
  /** 启动验课（异步）：立即返回 runId，随后用 validationRun 轮询。 */
  startValidation: async (id: string, data: { profileIds?: string[]; count?: number } = {}) => {
    return adminAxios.post(`/admin/topic-packs/${encodeURIComponent(id)}/validate`, data);
  },
  validationRun: async (id: string, runId: string) => {
    return adminAxios.get(
      `/admin/topic-packs/${encodeURIComponent(id)}/validate/${encodeURIComponent(runId)}`
    );
  },
  validations: async (id: string, limit = 10) => {
    return adminAxios.get(`/admin/topic-packs/${encodeURIComponent(id)}/validations`, { params: { limit } });
  },
  /** 导出：声明 + 资料正文 + 校验和。 */
  exportPack: async (id: string) => {
    return adminAxios.get(`/admin/topic-packs/${encodeURIComponent(id)}/export`, { timeout: 120_000 });
  },
  /** 导入：总是建新包（draft），返回 packId 与逐份结果。 */
  importPack: async (bundle: unknown) => {
    return adminAxios.post('/admin/topic-packs/import', bundle, { timeout: 120_000 });
  },
};

/**
 * 平台公告管理
 */
export const adminAnnouncementsApi = {
  list: async () => {
    return adminAxios.get('/admin/announcements');
  },
  create: async (data: Record<string, unknown>) => {
    return adminAxios.post('/admin/announcements', data);
  },
  update: async (id: string, data: Record<string, unknown>) => {
    return adminAxios.put(`/admin/announcements/${encodeURIComponent(id)}`, data);
  },
  publish: async (id: string) => {
    return adminAxios.put(`/admin/announcements/${encodeURIComponent(id)}/publish`);
  },
  archive: async (id: string) => {
    return adminAxios.put(`/admin/announcements/${encodeURIComponent(id)}/archive`);
  },
  remove: async (id: string) => {
    return adminAxios.delete(`/admin/announcements/${encodeURIComponent(id)}`);
  }
};

/**
 * 平台 MCP 工具管理（外挂能力页）
 */
export const adminMcpApi = {
  list: async () => {
    return adminAxios.get('/admin/mcp');
  },
  createTool: async (data: Record<string, unknown>) => {
    return adminAxios.post('/admin/mcp/tools', data);
  },
  updateTool: async (id: string, data: Record<string, unknown>) => {
    return adminAxios.put(`/admin/mcp/tools/${encodeURIComponent(id)}`, data);
  },
  removeTool: async (id: string) => {
    return adminAxios.delete(`/admin/mcp/tools/${encodeURIComponent(id)}`);
  },
  testTool: async (id: string) => {
    return adminAxios.post(`/admin/mcp/tools/${encodeURIComponent(id)}/test`);
  },
  /** 列出真 MCP server 发现到的工具（transport='mcp'）；refresh=true 强制重取 */
  listMcpTools: async (id: string, refresh = false) => {
    return adminAxios.get(`/admin/mcp/tools/${encodeURIComponent(id)}/mcp-tools`, {
      params: refresh ? { refresh: 1 } : undefined
    });
  }
};

/**
 * 插件启停（2026-10-24）：插件 = 能力 bundle，停用后成员 Skill 在统一分发点被拦截。
 * 状态落 platform_settings.pluginStates；缺省全启用。
 */
export const adminPluginsApi = {
  list: async () => {
    return adminAxios.get('/admin/plugins');
  },
  setEnabled: async (pluginId: string, enabled: boolean) => {
    return adminAxios.put(`/admin/plugins/${encodeURIComponent(pluginId)}`, { enabled });
  },
  /**
   * 插件外部服务配置（2026-10-24「联网是配置模型吗」）：
   * 联网 = 搜索 / 抓取 provider；决策 = 判定模型端点；生图 = 生图端点与模型。
   * 与 Skill 的 LLM 模型绑定无关。
   */
  getConfig: async () => {
    return adminAxios.get('/admin/plugins/config');
  },
  saveConfig: async (
    pluginId: string,
    providers: Record<string, Record<string, string | null> & { clearKey?: boolean }>,
    /** 通道优先级（channelId → providerId 顺序）；不传 = 不动已保存的顺序 */
    orders?: Record<string, string[]>
  ) => {
    return adminAxios.put(`/admin/plugins/config/${encodeURIComponent(pluginId)}`, {
      providers,
      ...(orders ? { orders } : {})
    });
  },
  /**
   * 单个 provider 的连通性测试（2026-11-07）：只探点名的这一家、不进降级链，
   * 失败时后端把上游原文放在 error 里（网关 / 额度 / 鉴权各有各的说法，前端不再包装）。
   */
  testProvider: async (pluginId: string, providerId: string) => {
    return adminAxios.post(
      `/admin/plugins/config/${encodeURIComponent(pluginId)}/providers/${encodeURIComponent(providerId)}/test`
    );
  }
};

/**
 * Agent Prompt 管理 API - 版本管理
 */
export const adminAgentPromptsApi = {
  /**
   * 获取 Prompt 版本列表
   */
  getPromptVersions: async (params?: { agentId?: string; status?: string }) => {
    return adminAxios.get('/admin/agent-prompts', { params });
  },

  /**
   * 对比两个 Prompt 版本
   */
  comparePrompts: async (a: string, b: string) => {
    return adminAxios.get('/admin/agent-prompts/compare', { params: { a, b } });
  },
};

/**
 * Skill 模型配置 API
 */
export const adminSkillsApi = {
  getSkills: async (params?: { range?: 'all' | '24h' | '7d' | '30d' }) => {
    return adminAxios.get('/admin/skills', { params });
  },

  getSkillModelConfig: async (skillId: string) => {
    return adminAxios.get(`/admin/skill-model-configs/${skillId}`);
  },

  updateSkillModelConfig: async (skillId: string, data: {
    tier?: string;
    model?: string | null;
    thinkingMode?: string;
    reasoningEffort?: string;
    paramOverrides?: Record<string, number> | null;
    requestTimeoutMs?: number | null;
    maxLogicalRetries?: number | null;
    enabled?: boolean;
  }) => {
    return adminAxios.put(`/admin/skill-model-configs/${skillId}`, data);
  },

  /** 覆盖矩阵：注册表技能 × 实际路由（含未配置=平台默认的技能） */
  getSkillModelCoverage: async () => {
    return adminAxios.get('/admin/skill-model-configs/coverage');
  },

  /** 批量套用同一份通道/模型/参数配置到多个 skill（2026-11-04 起不再有备用链字段） */
  bulkApplySkillModelConfig: async (data: {
    skillIds: string[];
    endpoint?: string;
    apiKey?: string;
    model?: string;
    tier?: string;
    paramOverrides?: Record<string, number> | null;
    /** 只清空模型覆盖（改为跟随平台默认），其余字段保持不变；与套用字段互斥 */
    clearModel?: boolean;
  }) => {
    return adminAxios.post('/admin/skill-model-configs/bulk-apply', data);
  },

  deleteSkillModelConfig: async (skillId: string) => {
    return adminAxios.delete(`/admin/skill-model-configs/${skillId}`);
  },

  testSkill: async (skillId: string, input: unknown) => {
    return adminAxios.post(`/admin/skills/${encodeURIComponent(skillId)}/test`, input);
  },

  /** 试跑（带临时参数覆盖）：overrides 只作用于本次执行，不写线上配置（2026-12-03） */
  trialSkill: async (
    skillId: string,
    body: { input: unknown; overrides?: { model?: string; temperature?: number; maxTokens?: number } }
  ) => {
    return adminAxios.post(`/admin/skills/${encodeURIComponent(skillId)}/trial`, body);
  },

  /** 试跑页「填入示例输入」：取该 Skill 最近一次成功真实调用的载荷（无则 data=null，前端用契约骨架兜底） */
  getSampleInput: async (skillId: string) => {
    return adminAxios.get(`/admin/skills/${encodeURIComponent(skillId)}/sample-input`);
  },

  /* 2026-11-04：`probeSkillChannel` 与 `modelProbe` 一并撤除——前者指向的
     /skill-model-configs/:id/probe 路由本就不存在（兜底链校验删掉后更无出处），
     后者是 Skill 运行时页「模型测试」的唯一调用方，而那块已从该页撑出去
     （连通性测试在平台「模型与接入」页每个模型上都有）。 */

  getEffectiveSkillPrompt: async (skillId: string) => {
    return adminAxios.get(`/admin/skills/${encodeURIComponent(skillId)}/effective-prompt`);
  },

  /**
   * 技能四向对账：户口簿 / manifest / gateway 注册 / ACTIVE prompt
   * 全量逐 skill 状态 + 完成度投影 + 差集标记（Skills.vue 对账面板数据源）。
   */
  getReconciliation: async () => {
    return adminAxios.get<{ success: boolean; data: SkillReconciliationReport }>('/admin/skills/reconciliation');
  },
};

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

export const adminVirtualLearnersApi = {
  generatePersona: async (data?: {
    preferredLevels?: string[];
    candidatePersonas?: string[];
    existingPersonaSeed?: Record<string, unknown>;
    /** 样本类型：'student' 生成传统学生样本（课纲/考试节点/学期节奏/家长同伴环境） */
    sampleType?: string;
  }) => {
    // LLM 上游调用（persona-designer skill）：上游慢/限流时 30s 默认超时不够，放宽到 AI 请求超时
    return adminAxios.post('/admin/virtual-learners/generate-persona', data || {}, { timeout: AI_REQUEST_TIMEOUT });
  },

  getVirtualLearners: async (params?: { page?: number; limit?: number }) => {
    return adminAxios.get('/admin/virtual-learners', { params });
  },

  getVirtualLearner: async (id: string) => {
    return adminAxios.get(`/admin/virtual-learners/${id}`);
  },

  getVirtualLearnerStories: async (id: string) => {
    return adminAxios.get(`/admin/virtual-learners/${id}/stories`);
  },

  getVirtualLearnerMemory: async (id: string) => {
    return adminAxios.get(`/admin/virtual-learners/${id}/memory`);
  },

  createProjectionToken: async (id: string, data?: { storyId?: string; virtualSessionId?: string; scope?: 'dashboard' | 'full' }) => {
    return adminAxios.post(`/admin/virtual-learners/${id}/projection-token`, data || {});
  },

  draftVirtualLearnerStories: async (id: string, data?: {
    /** 样本类型：'student' 生成传统学生故事 */
    sampleType?: string;
    /** 生成方向（可选）：具体学科 / 考试节点 / 情境，后端转成 scenario-designer 约束 */
    direction?: string;
  }) => {
    // LLM 上游调用（scenario-designer skill）：放宽到 AI 请求超时
    return adminAxios.post(`/admin/virtual-learners/${id}/draft-stories`, data || {}, { timeout: AI_REQUEST_TIMEOUT });
  },

  /** 后台生成一条故事（2026-12-01）：立即 202，服务端跑 LLM；前端轮询卡片的 storyGenerationStatus */
  startVirtualLearnerStoryGeneration: async (id: string, data?: {
    sampleType?: string;
    direction?: string;
  }) => {
    return adminAxios.post(`/admin/virtual-learners/${id}/generate-story`, data || {}, { timeout: 15000 });
  },

  deleteStory: async (profileId: string, storyIndex: number) => {
    return adminAxios.delete(`/admin/virtual-learners/${profileId}/stories/${storyIndex}`);
  },

  updateStory: async (profileId: string, storyIndex: number, data: {
    title?: string;
    storyOutline?: string;
    storyTriggerEvent?: string;
    visibleOpening?: string;
    pressurePoints?: string[];
    problemKnowledge?: {
      domainFamiliarity?: 'low' | 'medium' | 'high';
      knownConcepts?: string[];
      struggleConcepts?: string[];
      hiddenGaps?: string[];
      selfAssessment?: string;
    };
    /** 故事级预算覆盖（可选，缺省继承角色级） */
    budget?: {
      maxRetriesPerStep?: number;
      maxRetriesTotal?: number;
    };
  }) => {
    return adminAxios.put(`/admin/virtual-learners/${profileId}/stories/${storyIndex}`, data);
  },

  getVirtualLearnerStats: async () => {
    return adminAxios.get('/admin/virtual-learners/stats');
  },

  getVirtualLabSettings: async () => {
    return adminAxios.get('/admin/virtual-learners/settings');
  },

  updateVirtualLabSettings: async (data: {
    virtualLearnerRpmLimit?: number;
    autopilotConcurrencyLimit?: number;
    dateSimulation?: {
      enabled?: boolean;
      timezone?: string;
      defaultPaceDaysPerAdvance?: number;
      maxSimulatedDays?: number;
      pauseOnIntervention?: boolean;
      autoAdvanceEnabled?: boolean;
    };
  }) => {
    return adminAxios.put('/admin/virtual-learners/settings', data);
  },

  createVirtualLearner: async (data: {
    name: string;
    learningGoal?: string;
    knowledgeLevel?: string;
    profile?: {
      age?: number;
      occupation?: string;
      education?: string;
      background?: string;
      corePersonality?: string;
      emotionalBaseline?: string;
      helpSeekingPattern?: string;
      adversarialPattern?: string;
      metacognitiveProfile?: string;
      cognitiveLoadTolerance?: string;
      memoryRepairPattern?: string;
    };
    simulationTemperature?: number;
    personalityTraits?: {
      verbosity?: string;
      enthusiasm?: string;
      confusionStyle?: string;
      patience?: string;
      questionStyle?: string;
      emotionalRange?: string;
    };
    notes?: string;
  }) => {
    return adminAxios.post('/admin/virtual-learners', data);
  },

  updateVirtualLearner: async (id: string, data: Record<string, unknown>) => {
    return adminAxios.put(`/admin/virtual-learners/${id}`, data);
  },

  deleteVirtualLearner: async (id: string) => {
    return adminAxios.delete(`/admin/virtual-learners/${id}`);
  },

  startVirtualSession: async (profileId: string, data?: {
    storyId?: string;
    storyIndex?: number;
    frictionBudget?: 'none' | 'low' | 'normal' | 'high' | 'stress_test';
    autopilot?: 'off' | 'final';
  }) => {
    return adminAxios.post(`/admin/virtual-learners/${profileId}/start-session`, data || {});
  },

  startBlackboxVirtualSession: async (profileId: string, data?: {
    storyId?: string;
    storyIndex?: number;
    frictionBudget?: 'none' | 'low' | 'normal' | 'high' | 'stress_test';
    autopilot?: 'off' | 'final';
  }) => {
    return adminAxios.post(`/admin/virtual-learners/${profileId}/start-blackbox-session`, data || {});
  },

  getVirtualSession: async (sessionId: string) => {
    return adminAxios.get(`/admin/virtual-learners/sessions/${sessionId}`);
  },

  /** 真实会话控制台同构端点（teaching_sessions / goal_conversations）：只读，结构对齐 stageResults 契约 */
  getRealSessionConsole: async (sessionId: string) => {
    return adminAxios.get(`/admin/session-console/${sessionId}`);
  },

  /** 单份学习者资料全文（正文不进控制台列表载荷，点开才取；按会话反查归属，超长截断） */
  getRealSessionMaterial: async (sessionId: string, materialId: string) => {
    return adminAxios.get(
      `/admin/session-console/material/${encodeURIComponent(sessionId)}/${encodeURIComponent(materialId)}`,
    );
  },

  getVirtualSessionTeachingDetail: async (sessionId: string, teachingSessionId?: string) => {
    return adminAxios.get(`/admin/virtual-learners/sessions/${sessionId}/teaching-detail`, {
      params: teachingSessionId ? { teachingSessionId } : undefined,
    });
  },

  virtualSessionStep: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/step`);
  },

  executeBlackboxVirtualAction: async (sessionId: string, action: Record<string, unknown>, expectedTraceCount: number) => {
    return sendBlackboxCommand(
      `/admin/virtual-learners/sessions/${sessionId}/blackbox-action`,
      sessionId,
      blackboxActionCommandKey(action),
      action,
      expectedTraceCount
    );
  },

  rerunBlackboxVirtualSession: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/blackbox-rerun`, {});
  },

  virtualSessionAuto: async (sessionId: string, data?: { maxRounds?: number }) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/auto`, data);
  },

  virtualSessionAdvancePath: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/advance-path`);
  },

  reviewVirtualSessionPath: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/review-path`);
  },

  acceptVirtualSessionPath: async (sessionId: string, options: { force?: boolean } = {}) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/accept-path`, {
      force: options.force === true,
    });
  },

  replanVirtualSessionPath: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/replan-path`);
  },

  getVirtualSessionPathStatus: async (sessionId: string) => {
    return adminAxios.get(`/admin/virtual-learners/sessions/${sessionId}/path-status`);
  },

  /** 会话模拟时钟（日期模拟，只读）：默认关（enabled=false） */
  getVirtualSessionSimulationClock: async (sessionId: string) => {
    return adminAxios.get(`/admin/virtual-learners/sessions/${sessionId}/simulation-clock`);
  },

  /** 会话按天时间线（日期模拟，只读聚合）：负担/状态/干预/难度调整/温故额度/记忆 */
  getVirtualSessionDayTimeline: async (
    sessionId: string,
    params: { from?: number; to?: number; baseDate?: string } = {},
  ) => {
    return adminAxios.get(`/admin/virtual-learners/sessions/${sessionId}/day-timeline`, { params });
  },

  startVirtualLearning: async (sessionId: string, data?: { taskId?: string }) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/start-learning`, data);
  },

  virtualSessionLearningStep: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/teaching-step`);
  },

  virtualSessionAutoLearning: async (sessionId: string, data?: { maxMilestones?: number; maxTurns?: number }) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/auto-learning`, data);
  },

  /** 全自动模式：target='stage' 阶段级（推进完当前阶段即停）/ 'final' 全局级（直达 Path 全部完成，默认） */
  autopilotStart: async (sessionId: string, data?: { target?: 'stage' | 'final'; maxTurns?: number }) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/autopilot/start`, data || {});
  },
  autopilotStop: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/autopilot/stop`);
  },
  autopilotStatus: async (sessionId: string) => {
    return adminAxios.get(`/admin/virtual-learners/sessions/${sessionId}/autopilot`);
  },

  virtualSessionWrapup: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/wrapup`);
  },

  /* 批量新建（服务端队列）2026-10-25 退役：建号只在卡库（导入卡 / 平台生产 / 预置一键加载），
     虚拟学习者页只做「选角 → 派生」（cardsClone）。端点与组件同步删除，不留死接口。 */

  updateSessionSimulationConfig: async (
    sessionId: string,
    data: {
      frictionBudget?: 'none' | 'low' | 'normal' | 'high' | 'stress_test';
      model?: string | null;
      simulationClock?: { baseDate?: string; enabled?: boolean; autoAdvance?: boolean };
      /** #85 双臂标签；null 清除 */
      experimentArm?: 'A' | 'B' | null;
      /** 延伸学探针（#124）；null 清除 */
      extensionProbe?: boolean | null;
      /** 建议处置采样；null 清除 */
      advisoryResponse?: 'keep' | 'later' | 'preview' | null;
    }
  ) => {
    return adminAxios.put(`/admin/virtual-learners/sessions/${sessionId}/simulation-config`, data);
  },

  /** 重置会话日期模拟进度（dayIndex=0、清空 history；可选重设 baseDate） */
  resetVirtualSessionClock: async (sessionId: string, data: { baseDate?: string } = {}) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/simulation-clock/reset`, data);
  },

  /** 推进日期模拟：按课表向前推进 days 个"上课日"（跳过非上课日）；runTasks=true 时在该模拟日真实跑课 */
  advanceVirtualSessionDay: async (sessionId: string, data: { days?: number; runTasks?: boolean } = {}) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/advance-day`, data);
  },

  restartVirtualSessionPath: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/restart-path`);
  },

  restartVirtualLearning: async (sessionId: string, data?: { taskId?: string }) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/restart-learning`, data);
  },

  stopVirtualLearning: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/stop-learning`);
  },

  /** 暂停会话（温和暂停，非紧急停止） */
  pauseVirtualSession: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/pause`);
  },

  /** 恢复暂停的会话 */
  resumeVirtualSession: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/resume`);
  },

  getVirtualSessionLogs: async (sessionId: string) => {
    return adminAxios.get(`/admin/virtual-learners/sessions/${sessionId}/logs`);
  },

  deleteVirtualSession: async (sessionId: string) => {
    return adminAxios.delete(`/admin/virtual-learners/sessions/${sessionId}`);
  },

  /**
   * A1 批量终止：非终态会话统一标记 abandoned（dryRun 默认 true 只报告）。
   * sessionIds 与 profileIds 至少其一（profileIds = 该虚拟人全部非终态会话）。
   */
  terminateVirtualSessions: async (data: { sessionIds?: string[]; profileIds?: string[]; dryRun?: boolean }) => {
    return adminAxios.post('/admin/virtual-learners/sessions/terminate', data);
  },

  /** P0-2/A2 僵尸会话回收：dryRun 默认 true（干跑确认清单）；profileIds 提供时只回收选中虚拟人 */
  reclaimStaleVirtualSessions: async (data: { dryRun?: boolean; profileIds?: string[] }) => {
    return adminAxios.post('/admin/virtual-learners/sessions/reclaim-stale', data);
  },

  /** A3 批量删除虚拟学习者：级联删除 profile + 全部虚拟数据 */
  batchDeleteVirtualLearners: async (profileIds: string[]) => {
    return adminAxios.post('/admin/virtual-learners/batch-delete', { profileIds });
  },

  /**
   * 按创建时间清理的候选清单（2026-11-09 改服务端全量）：
   * 年龄 > keepDays 且当前没有在推进的会话的实例全集；`exempt.running` / `exempt.withinKeepWindow`
   * 由服务端按实例总数算出（此前前端只算当前载入页，超过一页的实例被静默漏删）。
   */
  getVirtualLearnerCleanupCandidates: async (params: { keepDays: number }) => {
    return adminAxios.get('/admin/virtual-learners/cleanup/candidates', { params });
  },

  /** 学习者卡库：校验卡文档（不落库，返回逐卡 errors/warnings） */
  cardsValidate: async (data: { content: string; format?: 'yaml' | 'json' }) => {
    return adminAxios.post('/admin/virtual-learners/cards/validate', data);
  },

  /** 学习者卡库：导入卡文档（一张卡 = 纯档案 + 故事池，不建账号；enrich 走 persona-designer 富化） */
  cardsImport: async (data: { content: string; format?: 'yaml' | 'json'; enrich?: boolean; update?: boolean }) => {
    // enrich=true 时逐卡调用 persona-designer skill，上游慢：放宽到 AI 请求超时
    return adminAxios.post('/admin/virtual-learners/cards/import', data, { timeout: AI_REQUEST_TIMEOUT });
  },

  /** 学习者卡库：导出全部自建卡（yaml 文本） */
  cardsExport: async () => {
    return adminAxios.get('/admin/virtual-learners/cards/export');
  },

  /** 卡墙索引（2026-10-05 卡库改版）：身份卡展示摘要 + 分计 */
  cardsIndex: async () => {
    return adminAxios.get('/admin/virtual-learners/cards/index');
  },

  /** 内置卡库探测（2026-12-04）：是否可用 + 张数，供卡库空态与页头决定「加载」入口 */
  cardsLibraryInfo: async () => {
    return adminAxios.get('/admin/virtual-learners/cards/library');
  },

  /** 加载内置卡库（幂等补缺：已有的卡跳过，不覆盖运营改过的卡） */
  cardsLibraryLoad: async () => {
    return adminAxios.post('/admin/virtual-learners/cards/library/load');
  },

  /** 卡详情（卡墙点卡抽屉）：人设/故事池/预算/资料/来源/账号全字段 */
  cardsDetail: async (profileId: string) => {
    return adminAxios.get(`/admin/virtual-learners/cards/${encodeURIComponent(profileId)}/detail`);
  },

  /** 删除自建/导入卡：仅无账号、未被派生的模板卡；预置/已派生由后端 409 说明原因 */
  cardsDelete: async (profileId: string) => {
    return adminAxios.delete(`/admin/virtual-learners/cards/${encodeURIComponent(profileId)}`);
  },

  /**
   * 平台预置（virtual-learners/presets.yaml）总览（#91）：逐条定义 + 对齐到的实例状态
   * （not-loaded / current / upgradable / rolled-back / drifted）与汇总计数。只读。
   */
  presetsOverview: async () => {
    return adminAxios.get('/admin/presets');
  },

  /** 平台预置一键加载（#91）：幂等同步定义 → 实例，返回同步结果 + 新快照 */
  presetsLoad: async () => {
    return adminAxios.post('/admin/presets');
  },

  /** 卡的任务清单（2026-10-16 卡→虚拟学习者创建面板）：逐卡给故事池任务 id + 标题 */
  cardsTasks: async (profileIds: string[]) => {
    return adminAxios.get('/admin/virtual-learners/cards/tasks', {
      params: { ids: profileIds.join(',') },
    });
  },

  /** 卡 → 虚拟学习者（2026-10-16 卡=身份模板）：批量派生出新账号 + 新档案，故事池只带勾选的任务 */
  cardsClone: async (items: Array<{ profileId: string; storyIds?: string[] }>, note?: string) => {
    return adminAxios.post('/admin/virtual-learners/cards/clone', { items, note });
  },
};

// ============================================================
// V3.6 · Prompt 运营开发与评估中心
// ============================================================

export const adminPromptOpsApi = {
  getAgentOverview: async () => {
    return adminAxios.get('/admin/prompt-ops/agent-overview');
  },

  getProtocolView: async () => {
    return adminAxios.get('/admin/prompt-ops/protocol-view');
  },

  // 沙盘契约视图（只读）：5 个顶层 agent 的输入通道 / 输出字段 / 合法沙盘键


  getSkillRulesOverview: async () => {
    return adminAxios.get('/admin/prompt-ops/skill-rules-overview');
  },

  // skill 目录 (agent.skill.字段 三级树, 用于可视化字段选择器)
  getSkillCatalog: async () => {
    return adminAxios.get('/admin/prompt-ops/skill-catalog');
  },

  // ===== 评估运行（run-eval） =====
  runEval: async (payload: {
    agentId: string;
    promptVersionId?: string | null;
    promptVersion?: number | null;
    customPrompt?: string;
    model?: string;
    repeatCount?: number;
    caseIds?: string[];
    adhocCases?: Array<{
      id?: string;
      name?: string;
      messages: Array<{ role: string; content: string }>;
      previousState?: unknown;
      inputPayload?: unknown;
      expectations?: unknown;
    }>;
  }) => {
    // 评估需真实调用 LLM，单次常 >30s；若不覆盖 adminAxios 默认 30s 超时会在后端已成功时误报失败（QA ISSUE-004）
    return adminAxios.post('/admin/prompt-ops/run-eval', payload, { timeout: AI_REQUEST_TIMEOUT });
  },

};

// ============================================================
// V3.7 · Prompt Lab API（v2 源文件体系已退役；保留 manifest 平台层与编译约定）
// ============================================================
// V4 · Prompt 工作台 API（核心文件编辑 / 编译预览 / 发布 / 版本回滚 / 血缘）
// ============================================================
export const adminPromptWorkbenchApi = {
  getCoreList: async () => {
    return adminAxios.get('/admin/prompt-lab/core-list');
  },

  getCore: async (skillId: string) => {
    return adminAxios.get(`/admin/prompt-lab/core/${encodeURIComponent(skillId)}`);
  },

  saveCore: async (skillId: string, content: string) => {
    return adminAxios.put(`/admin/prompt-lab/core/${encodeURIComponent(skillId)}`, { content });
  },

  /** 表单模式保存：结构化 JSON → 服务端确定性序列化为 YAML（与 raw 共用校验/分级/备份路径） */
  saveCoreForm: async (skillId: string, core: Record<string, unknown>) => {
    return adminAxios.put(`/admin/prompt-lab/core/${encodeURIComponent(skillId)}`, { mode: 'form', core });
  },

  compileCore: async (payload: { skillId: string; semanticJudge?: boolean; confirmUncertain?: boolean }) => {
    return adminAxios.post('/admin/prompt-lab/compile-core', payload);
  },

  publishCore: async (payload: {
    skillId: string;
    confirmUncertain?: boolean;
    developerApproval?: { reference: string };
    /** A/B：把本次 core.yaml 新内容直接发布为实验臂（不替换基线、不写 skill.md） */
    asVariant?: { variant: string; weight: number };
  }) => {
    return adminAxios.post('/admin/prompt-lab/publish-core', payload);
  },

  getCoreVersions: async (skillId: string) => {
    return adminAxios.get(`/admin/prompt-lab/core/${encodeURIComponent(skillId)}/versions`);
  },

  rollbackCore: async (skillId: string, version: number) => {
    return adminAxios.post(`/admin/prompt-lab/core/${encodeURIComponent(skillId)}/rollback`, { version });
  },

  /** A/B 实验变体（2026-10-01）：基线 + 实验臂 + 近 7 天调用指标 */
  getPromptVariants: async (skillId: string) => {
    return adminAxios.get(`/admin/prompt-lab/variants/${encodeURIComponent(skillId)}`);
  },
  createPromptVariant: async (skillId: string, payload: { variant: string; weight: number; sourceVersion?: number }) => {
    return adminAxios.post(`/admin/prompt-lab/variants/${encodeURIComponent(skillId)}`, payload);
  },
  updatePromptVariantWeight: async (id: string, weight: number) => {
    return adminAxios.patch(`/admin/prompt-lab/variants/${encodeURIComponent(id)}`, { weight });
  },
  stopPromptVariant: async (id: string) => {
    return adminAxios.post(`/admin/prompt-lab/variants/${encodeURIComponent(id)}/stop`, {});
  },
  promotePromptVariant: async (id: string) => {
    return adminAxios.post(`/admin/prompt-lab/variants/${encodeURIComponent(id)}/promote`, {});
  },

  getCoreLineage: async (skillId: string) => {
    return adminAxios.get(`/admin/prompt-lab/core/${encodeURIComponent(skillId)}/lineage`);
  },

  /**
   * 加字段向导原子追加（M1 统一编辑，UNIFIED_EDITING_DESIGN §4.3）：
   * core.yaml fields + 编排 fields/routings 双写 + 落库 + fields-sync 复检 + 审计。
   * 409 = 重名（去既有编辑面）；422 = 校验/复检违规（后端中文 message 直接展示）。
   */
  addSkillField: async (skillId: string, payload: {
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
  }) => {
    return adminAxios.post(`/admin/prompt-lab/core/${encodeURIComponent(skillId)}/field`, payload);
  },

  /**
   * 改字段原子 API（M3）：PATCH /core/:skillId/field/:name。
   * 双文件联动修改 + sync 全量对账落库（managedByCode=false 行跳过报告）+ 审计 + 复检。
   * 幂等：无变化 → changed=false。404 = 字段不存在；409 = systemLocked / 消费中。
   */
  updateSkillField: async (skillId: string, name: string, payload: {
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
  }) => {
    return adminAxios.patch(`/admin/prompt-lab/core/${encodeURIComponent(skillId)}/field/${encodeURIComponent(name)}`, payload);
  },

  /**
   * 删字段原子 API（M3）：DELETE /core/:skillId/field/:name。
   * 双文件联动删除 + DB 行清理 + 审计 + 复检。409 = systemLocked / 仍被下游消费。
   */
  deleteSkillField: async (skillId: string, name: string) => {
    return adminAxios.delete(`/admin/prompt-lab/core/${encodeURIComponent(skillId)}/field/${encodeURIComponent(name)}`);
  }
};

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

// ============================================================
// V5 · 审计日志与会话安全（P3）
// 契约：GET /api/admin/audit-logs（scope=operation|login）、GET /api/admin/audit-logs/stats、
// GET /api/admin/sessions、DELETE /api/admin/sessions/:id、POST /api/admin/sessions/revoke-all
// ============================================================

export interface AuditLogQuery {
  page?: number;
  limit?: number;
  /** operation=操作审计（admin_audit_logs，默认）；login=登录审计（login_attempts） */
  scope?: 'operation' | 'login';
  /** 登录审计的维度（scope=login 时生效）：admin=管理端 / user=用户端 */
  loginScope?: 'admin' | 'user';
  adminId?: string;
  adminName?: string;
  action?: string;
  targetType?: string;
  keyword?: string;
  success?: boolean;
  /** 动作大类：system=系统/安全变更（排除仿真路径）；simulation=仿真操控 */
  category?: 'system' | 'simulation';
  timeRange?: 'today' | 'yesterday' | 'week' | 'month' | 'all';
  startTime?: string;
  endTime?: string;
  /** 服务端排序：白名单列（operation/login 两个 scope 共有列）；默认 createdAt desc */
  sort?: 'createdAt' | 'success';
  order?: 'asc' | 'desc';
}

export const adminAuditApi = {
  /**
   * 审计日志分页查询：scope=operation 返回 data.logs（admin_audit_logs 行）；
   * scope=login 返回 data.attempts（login_attempts 行）；两者均带 data.pagination。
   */
  getAuditLogs: async (params: AuditLogQuery = {}) => {
    return adminAxios.get('/admin/audit-logs', { params });
  },

  /**
   * 审计统计（状态条「N 条 · 失败 M 条」），筛选参数与 getAuditLogs 一致；
   * 返回 data.stats = { total, failed }
   */
  getAuditStats: async (params: AuditLogQuery = {}) => {
    return adminAxios.get('/admin/audit-logs/stats', { params });
  },
};

export interface AdminSessionQuery {
  adminId?: string;
  status?: 'active' | 'revoked' | 'expired';
}

export const adminSessionsApi = {
  /**
   * 管理员会话列表（含 adminName/adminEmail 联查）；status 枚举与后端一致。
   */
  getAdminSessions: async (params?: AdminSessionQuery) => {
    return adminAxios.get('/admin/sessions', { params });
  },

  /** 强制下线指定会话（禁止下线自己的当前会话，后端返回 409） */
  revokeAdminSession: async (sessionId: string) => {
    return adminAxios.delete(`/admin/sessions/${encodeURIComponent(sessionId)}`);
  },

  /** 批量吊销：指定 adminId（缺省为全部）的活跃会话；excludeCurrent=true 保留请求者当前会话 */
  revokeAllAdminSessions: async (payload: { adminId?: string; excludeCurrent?: boolean }) => {
    return adminAxios.post('/admin/sessions/revoke-all', payload);
  },

  /** 清理已结束会话（已吊销 / 已过期）：只删历史行，登录审计不受影响 */
  cleanupAdminSessions: async (payload: { adminId?: string }) => {
    return adminAxios.post('/admin/sessions/cleanup', payload);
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

// ============================================================
// 会话评审（裁判）独立面
// ============================================================

/**
 * 会话评审（裁判）独立面 — 2026-09-27 从 adminVirtualLearnersApi 迁出。
 * VL 页面不再有评审入口/徽章；此命名空间供独立评审工具/脚本与将来的独立面板使用。
 */
export const adminSessionAuditsApi = {
  /** 最近可评审的会话（已终止 + blackbox-api）：评审页空态的入口列表。
   *  报告存在性随行下发（hasReferee/hasActor）：已有报告直接走 getStoredReports 打开；
   *  未生成才走 generateEvaluations（同一份幂等逻辑，不重复计费）。 */
  listAuditableSessions: async (limit = 20) => {
    return adminAxios.get('/admin/session-audits/sessions', { params: { limit } })
  },
  /** 只读已落库的最新双报告：已有报告的会话点开/深链进来直接进报告，不再走生成。 */
  getStoredReports: async (sessionId: string) => {
    return adminAxios.get(`/admin/session-audits/sessions/${sessionId}/reports`)
  },
  /** 双评估：referee 终局评审 + actor 角色保真审计（报告按 fingerprint 幂等复用）。
   *  2026-11-22 审计：后端同步跑两次 LLM 评估，30s 默认超时会让首跑前端必断、后端却继续
   *  落报告（用户重试才读得到「复用已有报告」）——与 generatePersona 同判例改 5min。
   *  2026-11-22 隔离环境实测首跑 3m58s，贴着 300s 一线：给专属余量 480s，慢网首跑
   *  不再吃超时丢整批报告；服务端幂等，超时重试不重复计费。 */
  generateEvaluations: async (sessionId: string) => {
    return adminAxios.post(`/admin/session-audits/sessions/${sessionId}/evaluations`, undefined, { timeout: 480000 });
  },
  /** 后台生成状态（2026-12-12）：running / done / failed / idle；配合 POST 202 轮询。 */
  getEvaluationStatus: async (sessionId: string) => {
    return adminAxios.get(`/admin/session-audits/sessions/${sessionId}/evaluations/status`, { timeout: 15000 });
  }
};

// 「批量实验」前端 API 封装与后端路由/调度器均已下线（2026-11）：运行态并入 virtual-learners、
// 资产输入归学习者卡库；存量实例靠 profile.origin 标记识别。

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

// ============================================================
// 运维工具（admin 后台：时间推进模拟 / outbox 死信重放）
// 后端：backend/src/routes/admin/devtools.ts
// ============================================================

export const adminDevtoolsApi = {
  /** outbox 死信清单（终态死信：worker 不再拾取，需人工确认后重放） */
  getOutboxDead: async () => {
    return adminAxios.get<{ success: boolean; data: { deadCount: number; items: Array<{ id: string; eventType: string; userId: string | null; aggregateId: string | null; attemptCount: number; lastError: string | null; occurredAt: string }> } }>(
      '/admin/devtools/outbox/dead'
    );
  },

  /** 死信重放（eventType 可选；缺省全部；force 用于确认根因已修复后放行毒丸） */
  requeueOutboxDead: async (eventType?: string, force?: boolean) => {
    return adminAxios.post('/admin/devtools/outbox/requeue-dead', { eventType, ...(force ? { force: true } : {}) });
  },
};

// ============================================================
// 站内通知管理（admin 后台：全员/定向推送）
// 后端：backend/src/routes/admin/notifications.ts
// ============================================================

export interface NotificationItem {
  id: string;
  userId: string;
  title: string;
  body: string | null;
  kind: string;
  link: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
  user: { id: string; name: string; email: string } | null;
}

export const adminNotificationsApi = {
  list: async (params?: { page?: number; limit?: number; userId?: string; kind?: string; unreadOnly?: boolean; sort?: 'createdAt' | 'isRead'; order?: 'asc' | 'desc' }) => {
    return adminAxios.get<{ success: boolean; data: { items: NotificationItem[]; pagination: { total: number; page: number; limit: number }; unreadTotal: number } }>(
      '/admin/notifications',
      { params }
    );
  },
  send: async (payload: { title: string; body?: string; kind?: string; scope: 'all' | 'user'; userId?: string; link?: string }) => {
    return adminAxios.post('/admin/notifications', payload);
  },
  remove: async (id: string) => {
    return adminAxios.delete(`/admin/notifications/${encodeURIComponent(id)}`);
  },
  /** 管理员把一条通知标记为已读（2026-11-11 管理台困惑测试 #10） */
  markRead: async (id: string) => {
    return adminAxios.patch(`/admin/notifications/${encodeURIComponent(id)}/read`);
  },
};

/* ===== 运营可观测（2026-10-21）：洞察可靠性 / 内容抽检 ===== */

export interface ContentReviewItem {
  messageId: number
  sessionId: string
  userId: string
  content: string
  label: { verdict: string; note?: string; labeledAt?: string } | null
}

export const adminOpsApi = {
  insightReliability: async (userId: string, pathId?: string) => {
    return adminAxios.get<{ success: boolean; data: { n: number; hits: number; misses: number; hitRate: number | null } }>(
      '/admin/ops/insight-reliability',
      { params: { userId, ...(pathId ? { pathId } : {}) } }
    )
  },
}

export const adminContentReviewApi = {
  list: async (params?: { days?: number; rate?: number; realOnly?: boolean; limit?: number }) => {
    return adminAxios.get<{ success: boolean; data: {
      windowDays: number
      rate: number
      sampled: number
      labeled: number
      coverage: number
      incorrect: number
      unsure: number
      correct: number
      errorRate: number | null
      outsideSample: number
      items: ContentReviewItem[]
    } }>('/admin/content-review', { params })
  },
  label: async (payload: { messageId: number; verdict: 'correct' | 'incorrect' | 'unsure'; note?: string }) => {
    return adminAxios.post('/admin/content-review/label', payload)
  },
}
