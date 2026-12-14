// Admin 管理 API — 健康中心 / 术语表 / 反馈
import { adminAxios } from './client';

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
