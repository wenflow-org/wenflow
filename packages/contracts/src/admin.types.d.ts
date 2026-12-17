/**
 * Admin 核心聚合视图共享 DTO（类型层，运行时零依赖）。
 *
 * 与 frontend/src/api/admin/{health,platform,ops}.ts 的消费字段同构；后端真源：
 * - backend/src/routes/admin/health-center*.ts、glossary*.ts
 * - backend/src/routes/admin/achievements.ts、learning-content.ts、notifications.ts
 * - backend/src/routes/admin/token-cost*.ts、content-review*.ts
 *
 * 本文件只描述前端真正读取的字段；后端响应可能携带更多内部字段，不在契约内。
 */

/* ---------- 健康中心 ---------- */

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

export type HealthCompletionState = 'draft' | 'handler-ready' | 'core-ready' | 'fields-synced' | 'live';

/** 漂移摘要：三种漂移语义各自独立计数（术语统一，ADMIN_IA_AUDIT §3.2） */
export interface HealthDriftSummary {
  /** 契约漂移（编排契约声明 vs DB，health item field-routing-contract） */
  contract: number;
  /** W4 哈希漂移（core.yaml ↔ DB 两方 coreHash，health item w4-corehash） */
  hash: number;
  /** 运行时漂移（遥测 promptDrift 观测，health item runtime-prompt） */
  runtime: number;
}

/** 对账摘要：W1-W3 简版计数（与 skills-readiness 同一报告派生） */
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

/* ---------- 运营术语表 ---------- */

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

/* ---------- 平台设置 / 成就 / 学习内容 ---------- */

export interface RegistrationSettings {
  registrationEnabled: boolean;
  registerIpQuotaEnabled?: boolean;
  registerIpDailyQuota?: number;
}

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

/* ---------- 运维：通知 / 内容抽检 / 成本口径 ---------- */

/** 成本页账号口径（2026-12-02）：all=全部 / real=仅非虚拟账号 / virtual=仅虚拟学习者 */
export type TokenCostScope = 'all' | 'real' | 'virtual';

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

export interface ContentReviewItem {
  messageId: number;
  sessionId: string;
  userId: string;
  content: string;
  label: { verdict: string; note?: string; labeledAt?: string } | null;
}
