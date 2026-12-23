// Admin 管理 API — 虚拟学习者域
// 档案 / 卡库 / 会话控制 / 黑盒命令 / 会话评审。
import { AI_REQUEST_TIMEOUT } from '@/utils/api';
import { adminAxios } from './client';
import {
  clearBlackboxCommandKey,
  getOrCreateBlackboxCommandKey,
  isRetryableBlackboxCommandError,
} from './session';
// 共享 DTO 单源在 @wenflow/contracts；本模块只保留请求封装，类型同名重导出保持调用方 import 不变。
import type {
  GeneratePersonaRequest,
  VirtualLearnerListQuery,
  CreateProjectionTokenRequest,
  DraftVirtualLearnerStoriesRequest,
  StartVirtualLearnerStoryGenerationRequest,
  UpdateVirtualLearnerStoryRequest,
  UpdateVirtualLabSettingsRequest,
  CreateVirtualLearnerRequest,
  StartVirtualSessionRequest,
  VirtualSessionAutoRequest,
  VirtualSessionDayTimelineQuery,
  StartVirtualLearningRequest,
  VirtualSessionAutoLearningRequest,
  AutopilotStartRequest,
  UpdateSessionSimulationConfigRequest,
  ResetVirtualSessionClockRequest,
  AdvanceVirtualSessionDayRequest,
  TerminateVirtualSessionsRequest,
  ReclaimStaleVirtualSessionsRequest,
  VirtualLearnerCleanupCandidatesQuery,
  VirtualLearnerCardsValidateRequest,
  VirtualLearnerCardsImportRequest,
  VirtualLearnerCardsLibraryLoadOptions,
  VirtualLearnerCardsCleanupScope,
  VirtualLearnerCardsCloneRequest,
} from '@wenflow/contracts';

export type {
  SimulationFrictionBudget,
  StartVirtualSessionAutopilot,
  ProjectionTokenScope,
  VirtualLearnerCardFormat,
  VirtualLearnerCardsCleanupScope,
  AutopilotTarget,
  SimulationExperimentArm,
  SimulationAdvisoryResponse,
  GeneratePersonaRequest,
  VirtualLearnerListQuery,
  CreateProjectionTokenRequest,
  DraftVirtualLearnerStoriesRequest,
  StartVirtualLearnerStoryGenerationRequest,
  VirtualLearnerProblemKnowledge,
  VirtualLearnerStoryBudget,
  UpdateVirtualLearnerStoryRequest,
  VirtualLabDateSimulationSettings,
  UpdateVirtualLabSettingsRequest,
  VirtualLearnerProfileInput,
  VirtualLearnerPersonalityTraits,
  CreateVirtualLearnerRequest,
  StartVirtualSessionRequest,
  VirtualSessionAutoRequest,
  VirtualSessionDayTimelineQuery,
  StartVirtualLearningRequest,
  VirtualSessionAutoLearningRequest,
  AutopilotStartRequest,
  SimulationClockConfig,
  UpdateSessionSimulationConfigRequest,
  ResetVirtualSessionClockRequest,
  AdvanceVirtualSessionDayRequest,
  TerminateVirtualSessionsRequest,
  ReclaimStaleVirtualSessionsRequest,
  BatchDeleteVirtualLearnersRequest,
  VirtualLearnerCleanupCandidatesQuery,
  VirtualLearnerCardsValidateRequest,
  VirtualLearnerCardsImportRequest,
  VirtualLearnerCardsLibraryLoadOptions,
  VirtualLearnerCardsCleanupRequest,
  VirtualLearnerCardsBatchDeleteRequest,
  VirtualLearnerCardsCloneItem,
  VirtualLearnerCardsCloneRequest,
  SessionAuditsListQuery,
} from '@wenflow/contracts';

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

export const adminVirtualLearnersApi = {
  generatePersona: async (data?: GeneratePersonaRequest) => {
    // LLM 上游调用（persona-designer skill）：上游慢/限流时 30s 默认超时不够，放宽到 AI 请求超时
    return adminAxios.post('/admin/virtual-learners/generate-persona', data || {}, { timeout: AI_REQUEST_TIMEOUT });
  },

  getVirtualLearners: async (params?: VirtualLearnerListQuery) => {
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

  createProjectionToken: async (id: string, data?: CreateProjectionTokenRequest) => {
    return adminAxios.post(`/admin/virtual-learners/${id}/projection-token`, data || {});
  },

  draftVirtualLearnerStories: async (id: string, data?: DraftVirtualLearnerStoriesRequest) => {
    // LLM 上游调用（scenario-designer skill）：放宽到 AI 请求超时
    return adminAxios.post(`/admin/virtual-learners/${id}/draft-stories`, data || {}, { timeout: AI_REQUEST_TIMEOUT });
  },

  /** 后台生成一条故事（2026-12-01）：立即 202，服务端跑 LLM；前端轮询卡片的 storyGenerationStatus */
  startVirtualLearnerStoryGeneration: async (id: string, data?: StartVirtualLearnerStoryGenerationRequest) => {
    return adminAxios.post(`/admin/virtual-learners/${id}/generate-story`, data || {}, { timeout: 15000 });
  },

  deleteStory: async (profileId: string, storyIndex: number) => {
    return adminAxios.delete(`/admin/virtual-learners/${profileId}/stories/${storyIndex}`);
  },

  updateStory: async (profileId: string, storyIndex: number, data: UpdateVirtualLearnerStoryRequest) => {
    return adminAxios.put(`/admin/virtual-learners/${profileId}/stories/${storyIndex}`, data);
  },

  getVirtualLearnerStats: async () => {
    return adminAxios.get('/admin/virtual-learners/stats');
  },

  getVirtualLabSettings: async () => {
    return adminAxios.get('/admin/virtual-learners/settings');
  },

  updateVirtualLabSettings: async (data: UpdateVirtualLabSettingsRequest) => {
    return adminAxios.put('/admin/virtual-learners/settings', data);
  },

  createVirtualLearner: async (data: CreateVirtualLearnerRequest) => {
    return adminAxios.post('/admin/virtual-learners', data);
  },

  updateVirtualLearner: async (id: string, data: Record<string, unknown>) => {
    return adminAxios.put(`/admin/virtual-learners/${id}`, data);
  },

  deleteVirtualLearner: async (id: string) => {
    return adminAxios.delete(`/admin/virtual-learners/${id}`);
  },

  startVirtualSession: async (profileId: string, data?: StartVirtualSessionRequest) => {
    return adminAxios.post(`/admin/virtual-learners/${profileId}/start-session`, data || {});
  },

  startBlackboxVirtualSession: async (profileId: string, data?: StartVirtualSessionRequest) => {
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

  virtualSessionAuto: async (sessionId: string, data?: VirtualSessionAutoRequest) => {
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
    params: VirtualSessionDayTimelineQuery = {},
  ) => {
    return adminAxios.get(`/admin/virtual-learners/sessions/${sessionId}/day-timeline`, { params });
  },

  startVirtualLearning: async (sessionId: string, data?: StartVirtualLearningRequest) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/start-learning`, data);
  },

  virtualSessionLearningStep: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/teaching-step`);
  },

  virtualSessionAutoLearning: async (sessionId: string, data?: VirtualSessionAutoLearningRequest) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/auto-learning`, data);
  },

  /** 全自动模式：target='stage' 阶段级（推进完当前阶段即停）/ 'final' 全局级（直达 Path 全部完成，默认） */
  autopilotStart: async (sessionId: string, data?: AutopilotStartRequest) => {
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
    data: UpdateSessionSimulationConfigRequest
  ) => {
    return adminAxios.put(`/admin/virtual-learners/sessions/${sessionId}/simulation-config`, data);
  },

  /** 重置会话日期模拟进度（dayIndex=0、清空 history；可选重设 baseDate） */
  resetVirtualSessionClock: async (sessionId: string, data: ResetVirtualSessionClockRequest = {}) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/simulation-clock/reset`, data);
  },

  /** 推进日期模拟：按课表向前推进 days 个"上课日"（跳过非上课日）；runTasks=true 时在该模拟日真实跑课 */
  advanceVirtualSessionDay: async (sessionId: string, data: AdvanceVirtualSessionDayRequest = {}) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/advance-day`, data);
  },

  restartVirtualSessionPath: async (sessionId: string) => {
    return adminAxios.post(`/admin/virtual-learners/sessions/${sessionId}/restart-path`);
  },

  restartVirtualLearning: async (sessionId: string, data?: StartVirtualLearningRequest) => {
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
  terminateVirtualSessions: async (data: TerminateVirtualSessionsRequest) => {
    return adminAxios.post('/admin/virtual-learners/sessions/terminate', data);
  },

  /** P0-2/A2 僵尸会话回收：dryRun 默认 true（干跑确认清单）；profileIds 提供时只回收选中虚拟人 */
  reclaimStaleVirtualSessions: async (data: ReclaimStaleVirtualSessionsRequest) => {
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
  getVirtualLearnerCleanupCandidates: async (params: VirtualLearnerCleanupCandidatesQuery) => {
    return adminAxios.get('/admin/virtual-learners/cleanup/candidates', { params });
  },

  /** 学习者卡库：校验卡文档（不落库，返回逐卡 errors/warnings） */
  cardsValidate: async (data: VirtualLearnerCardsValidateRequest) => {
    return adminAxios.post('/admin/virtual-learners/cards/validate', data);
  },

  /** 学习者卡库：导入卡文档（一张卡 = 纯档案 + 故事池，不建账号；enrich 走 persona-designer 富化） */
  cardsImport: async (data: VirtualLearnerCardsImportRequest) => {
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

  /** 加载内置卡库（默认幂等补缺；update=true 时覆盖刷新已存在卡） */
  cardsLibraryLoad: async (opts?: VirtualLearnerCardsLibraryLoadOptions) => {
    return adminAxios.post('/admin/virtual-learners/cards/library/load', opts ? { update: !!opts.update } : undefined);
  },

  /** 卡库清理干跑预览（all=清空全部无实例卡 / stale_bundled=旧版已退场合成卡 / synthetic / custom） */
  cardsCleanupPreview: async (scope: VirtualLearnerCardsCleanupScope) => {
    return adminAxios.get('/admin/virtual-learners/cards/cleanup/preview', { params: { scope } });
  },

  /** 执行卡库清理/清空 */
  cardsCleanup: async (scope: VirtualLearnerCardsCleanupScope) => {
    return adminAxios.post('/admin/virtual-learners/cards/cleanup', { scope });
  },

  /** 批量删除选中的身份卡 */
  cardsBatchDelete: async (profileIds: string[]) => {
    return adminAxios.post('/admin/virtual-learners/cards/batch-delete', { profileIds });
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
  cardsClone: async (items: VirtualLearnerCardsCloneRequest['items'], note?: string) => {
    return adminAxios.post('/admin/virtual-learners/cards/clone', { items, note });
  },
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
