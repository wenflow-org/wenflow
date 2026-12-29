import { hydrateTeachingSessionMessages } from './teaching-session-message-store';
import type { TeachingMessageStoreClient } from './teaching-session-message-store';

export class TeachingSessionConflictError extends Error {
  readonly status = 409;
  readonly retryable = true;
  readonly category = 'conflict';

  constructor(
    message: string,
    readonly code: string
  ) {
    super(message);
    this.name = 'TeachingSessionConflictError';
  }
}

export class FinalizationOperationError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly retryable: boolean,
    readonly category: 'validation' | 'conflict' | 'lease' | 'upstream' | 'persistence'
  ) {
    super(message);
    this.name = 'FinalizationOperationError';
  }
}

export function isTeachingSessionConflictError(error: unknown): error is TeachingSessionConflictError {
  if (error instanceof TeachingSessionConflictError) return true;
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { status?: unknown; code?: unknown };
  return candidate.status === 409
    && typeof candidate.code === 'string'
    && candidate.code.startsWith('TEACHING_');
}

export interface TeachingSessionMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  /** 前端交互特征（认知负荷量测 · 前端情报层）：随消息落库，供后续轮次对比 */
  meta?: Record<string, number> | null;
  analysis?: Record<string, unknown>;
  strategies?: string[];
  knowledgePoint?: string | null;
  knowledgePoints?: TeachingKnowledgePointState[];
  // promptDebug/peerDebug 已停写（2026-10-08 数据还债 B1：调试信封占 tsm payload 99.75%、
  // 日增 465MB，且与 prompt_call_logs 冗余）——存量行由 teaching-storage-reclaim.ts 清洗，
  // 字段保留为可选以兼容历史 payload 反序列化，新消息不再携带。
  /** @deprecated 仅历史数据兼容，勿写入 */
  promptDebug?: Record<string, unknown> | null;
  peerTriggered?: boolean;
  peerMessage?: string | null;
  peerStrategy?: string | null;
  peerFollowUpQuestions?: string[];
  /** @deprecated 仅历史数据兼容，勿写入 */
  peerDebug?: Record<string, unknown> | null;
  /** 检查点合成消息标记：不参与学生行为证据统计 */
  checkpoint?: boolean;
  /**
   * 该作答属于哪个检查点（2026-12-08 外部走查 P0-2）。
   *
   * 此前只有 `checkpoint: true`，读侧无法把「我的答案：…」这句配回具体题目，评估页只能按时间
   * 猜「提交前最近一条学员消息」——重问换了题面之后，猜出来的就成了**原题的答案**，会被当成
   * 对重问题的作答展示给学员。补一个 id 即可精确配对；id 不含答案键、不含作答原文
   *（简答原文仍按隐私取舍不落库），因此不触碰那条取舍。
   * 存量消息没有该字段，读侧需回退旧的按时间邻近逻辑。
   */
  checkpointId?: string;
  /** 伴学对话消息标记：不属于正式教学回合 */
  peer?: boolean;
  /**
   * 教学配图（owner 口径 2026-09-23：图片是一种特殊的文字）——**内联在消息流里**，
   * 由老师给的一段文字描述生成（`prompt` 即原文，可回溯）。文本脱离图仍成立。
   */
  images?: TeachingImage[];
  /**
   * 课堂结构图（2026-09-27 双通道重构）——**内联在消息流里**，老师给的 mermaid 源码，
   * 由前端确定性渲染。与 images 的本质区别：不是生成物而是代码——零乱码、毫秒渲染、
   * **图内可写中文标签**（标签即教学信息）。
   */
  diagrams?: TeachingDiagram[];
  /**
   * 位置线图（2026-09-27 双通道重构 Scope B）——**内联在消息流里**，老师给的结构化数值域 +
   * 对象/区间/参考线，由前端确定性渲染成 SVG。真实语料实证：追及题的学习对象本身就是
   * "把文字关系摆成一条位置线"，这类空间关系 mermaid 的节点-边表达不了。
   */
  figures?: TeachingFigure[];
  /**
   * 本轮学习者可见的白板指针（2026-11-13 课堂评审）：任务级白板（sessionArtifacts.board）
   * 在非重渲染轮不随消息下发 figures，但教师仍会指认板面——记录 revision/kind/focusId/conceal，
   * 配合 sessionArtifacts.boardHistory 可回放「当时学习者看到的是什么」
   * （评审面 referee/课堂评审据此定位被指对象，替代不可证的「板上左栏」口头指认）。
   */
  boardState?: { revision: number; kind: string | null; focusId: string | null; conceal: string | null } | null;
  /**
   * 出图来源与动机（2026-10-21）：区分「模型自己判断要画」与「编排层给了出图时机」，
   * 并记下编排层的判定理由。评审时靠它回答「这张图为什么出现」；
   * 模型自己给的理由在 `figure.why`，两者互不替代。
   */
  figureSource?: {
    trigger: 'model' | 'opportunity' | 'board';
    reason: 'ascii-structure' | 'position-description' | 'time-order' | 'structure-content' | 'task-structure' | 'recap-cadence' | null;
    /** 编排层建议的图型（模型可改） */
    kindHint: string | null;
    /** 代码判据的一句话说明（谁让它画的） */
    ruleWhy?: string | null;
    /** 命中的原文片段（凭什么判它是出图时机） */
    matched?: string[];
  } | null;
  /** 教师补充材料卡片（批次 E）：本轮晋升或同轮同步复调交付的公开网络资料窗口，随消息持久落库供刷新恢复 */
  supplementaryMaterial?: {
    materialId: string;
    title: string;
    topic: string;
    sourceUrl?: string | null;
    publishedAt?: string | null;
    excerpt?: string;
  } | null;
}

/**
 * 教学配图（owner 口径 2026-09-23：图片是一种特殊的文字）。
 * 由老师给的一段**文字描述**生成——`prompt` 即那段文字的最终形态，可回溯"图 = 哪段文字"。
 */
export interface TeachingImage {
  url: string;
  caption: string | null;
  prompt: string;
  provider: string;
  model: string;
  kind: string | null;
  createdAt: string;
}

/**
 * 课堂结构图（2026-09-27 双通道重构，owner 终审：扩散生图停用，结构类走代码渲染）。
 * 老师给的 mermaid 源码（出口过滤见 skill normalizeDiagram），前端 securityLevel:'strict' 渲染。
 */
export interface TeachingDiagram {
  engine: string;
  code: string;
  caption: string | null;
}

/**
 * 教学图（确定性 SVG 渲染载荷）：位置线 / 二维网格 / 命中矩阵 / 对照 / 象限 / 多对多 / 棋盘。
 * 规格由 skill normalizeFigure 逐字段裁剪（白名单 + 上限），前端只做坐标计算——
 * 渲染是纯函数，无生成、无乱码、无联网。
 */
export interface TeachingFigure {
  /** 归一化后恒为 'svg' */
  engine: string;
  /** 图型：position-line / grid / matrix / compare / quadrant / bipartite / board / bins / balance / ladder */
  kind: string;
  /** 学科调色板（服务端按 subject 盖章）：只影响色相与材质，不改变几何与语义 */
  palette?: string;
  /** position-line 专用（kind='position-line' 时存在） */
  axis?: {
    min: number;
    max: number;
    unit: string | null;
    ticks: Array<{ at: number; label: string | null }>;
  };
  marks?: Array<{ at: number; label: string; dir: 'right' | 'left' | 'none' }>;
  spans?: Array<{ from: number; to: number; label: string }>;
  guides?: Array<{ at: number; label: string | null }>;
  /** 其余图型的规格（kind≠'position-line' 时存在） */
  spec?: Record<string, unknown>;
  /** 模型自己给的一句话出图理由（≤60 字，归一化保留）：为什么用这张图 / 为什么这个形状 */
  why?: string | null;
  caption: string | null;
  /** 2026-10-28 接线：这是任务级共享白板的快照，不是一次性配图；不计入会话图配额/同骨架去重 */
  board?: boolean;
  /** 白板版本号（同一块板 update 时递增，便于前端/复盘识别） */
  boardRevision?: number;
}

export interface TeachingKnowledgePointState {
  name: string;
  /**
   * 可选稳定身份键（KC 身份迁移遗留项的写入侧收口，2026-10-19）：模型本轮从
   * `scenario.taskKcs[].kcId` 原样回填的 KC 局部序号。knowledgeState 是 JSON 列，
   * 字段级增补、无 schema 迁移（同 evidenceSource 先例）；结算链据此把记忆痕迹
   * 锚定到同一概念身份（memory-trace.service resolveConceptIdSafe），
   * 缺失时不写、行为与引入前逐字一致（回落自由文本概念名）。
   */
  kcId?: string | null;
  status: 'pending' | 'learning' | 'mastered' | 'review';
  progress: number;
}export interface TeachingSessionRecord {
  id: string;
  userId: string;
  taskId: string;
  learningPathId?: string | null;
  milestoneId?: string | null;
  subject: string;
  topic: string;
  taskType: string;
  mode: string;
  status: string;
  messages: TeachingSessionMessage[];
  knowledgeState: TeachingKnowledgePointState[];
  teachingState: Record<string, unknown> | null;
  wrapup: Record<string, unknown> | null;
  advisory: Record<string, unknown> | null;
  startTime: Date;
  endTime: Date | null;
  duration: number | null;
  revision: number;
  openKey: string | null;
  operationId: string | null;
  operationKind: string | null;
  operationLeaseExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TeachingSessionOperationClaim {
  operationId: string;
  session: TeachingSessionRecord;
  /** 消息快照基线（水合后的权威消息条数）：commit 校验后仅落 slice(baseCount) 新增 */
  messagesBaseCount: number;
}

export interface TeachingLearningStateCommit {
  userId: string;
  expectedRevision: number;
  sourceKey: string;
  data: Record<string, unknown>;
}

export type TeachingFinalizationClaim =
  | { status: 'completed'; operationId: string; session: TeachingSessionRecord; result: Record<string, unknown> | null }
  | { status: 'processing'; operationId: string; session: TeachingSessionRecord }
  | { status: 'claimed'; operationId: string; leaseOwner: string; session: TeachingSessionRecord };

export interface CreateTeachingSessionInput {
  id: string;
  userId: string;
  taskId: string;
  learningPathId?: string | null;
  milestoneId?: string | null;
  subject: string;
  topic: string;
  taskType: string;
  mode?: string;
  messages?: TeachingSessionMessage[];
  knowledgeState?: TeachingKnowledgePointState[];
  teachingState?: Record<string, unknown> | null;
}

export function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 教师补充槽 materialId 抢救合并（全量测试报告 #28 竞态）：后台采集完成回写槽位与回合提交
 *（整包重写 teachingState）无锁竞争——回合「读取早于回写、提交晚于回写」的顺序会把刚回写的
 * id 覆盖掉。合并只在「外发槽位是同一笔 requested 且缺 materialId、库中同笔槽位已有 materialId」
 * 时生效，其余键一律不动。
 */
type SupplementSlot = {
  status?: unknown;
  materialId?: unknown;
  requestedAt?: unknown;
  sourceUrl?: unknown;
};

function readSupplementSlot(value: Record<string, unknown> | null | undefined): SupplementSlot | null {
  const artifacts = value?.sessionArtifacts;
  if (!artifacts || typeof artifacts !== 'object') return null;
  const slot = (artifacts as { supplement?: unknown }).supplement;
  if (!slot || typeof slot !== 'object') return null;
  return slot as SupplementSlot;
}

export function mergeSupplementMaterialId(
  outgoing: Record<string, unknown> | null | undefined,
  current: Record<string, unknown> | null | undefined
): boolean {
  if (!outgoing) return false;
  const outSlot = readSupplementSlot(outgoing);
  if (!outSlot || outSlot.status !== 'requested' || outSlot.materialId) return false;
  const curSlot = readSupplementSlot(current);
  if (!curSlot || curSlot.status !== 'requested' || !curSlot.materialId) return false;
  if (String(curSlot.requestedAt || '') !== String(outSlot.requestedAt || '')) return false;
  outgoing.sessionArtifacts = {
    ...(outgoing.sessionArtifacts as Record<string, unknown>),
    supplement: {
      ...outSlot,
      materialId: curSlot.materialId,
      sourceUrl: curSlot.sourceUrl ?? outSlot.sourceUrl ?? null,
    },
  };
  return true;
}

/**
 * 收束落库的 teachingState 合并（D3-01，2026-12-29）。
 *
 * 背景：`completeWithEventImpl` 旧实现直接写回 endSession 在 claim 时拿到的快照，
 * 而收束窗口（wrapup LLM 数十秒~数分钟）内异步板书 `patchSessionBoard`、补充材料
 * `patchSessionSupplementMaterial` 可能已把 `sessionArtifacts.board` /
 * `supplement.materialId` / `boardHistory` 写进当前行——快照整包覆盖会静默丢掉这些回写。
 *
 * 这里在事务内以「当前行」为底、叠加本次收束要写的字段（claim 快照 + 终评指标 +
 * 新 endReason），并把当前行里的异步写字段抢救回本次写出的 sessionArtifacts。
 * 只覆盖本轮拥有的键，其余保持当前行；结束态清理（pendingCheckpoint）合并后重新执行。
 */
export function mergeFinalizationTeachingState(
  outgoing: Record<string, unknown> | null | undefined,
  current: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  const out = outgoing && typeof outgoing === 'object' && !Array.isArray(outgoing) ? outgoing : {};
  const cur = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
  const asArtifacts = (value: unknown): Record<string, unknown> => (
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  );
  const outArtifacts = asArtifacts(out.sessionArtifacts);
  const curArtifacts = asArtifacts(cur.sessionArtifacts);
  const mergedArtifacts: Record<string, unknown> = { ...curArtifacts, ...outArtifacts };

  // 板书：异步 patchSessionBoard 只会写更高 revision；当前行更新（revision 更大）时保留当前行。
  const curBoard = asArtifacts(curArtifacts.board);
  const outBoard = asArtifacts(outArtifacts.board);
  if (Object.keys(curBoard).length > 0) {
    const curRevision = typeof curBoard.revision === 'number' ? curBoard.revision : null;
    const outRevision = typeof outBoard.revision === 'number' ? outBoard.revision : null;
    if (outRevision === null || (curRevision !== null && curRevision >= outRevision)) {
      mergedArtifacts.board = curArtifacts.board;
    }
  }
  // 板书 revision 历史：当前行更长（收束窗口内被追加）时保留当前行。
  if (
    Array.isArray(curArtifacts.boardHistory)
    && (!Array.isArray(outArtifacts.boardHistory)
      || curArtifacts.boardHistory.length >= (outArtifacts.boardHistory as unknown[]).length)
  ) {
    mergedArtifacts.boardHistory = curArtifacts.boardHistory;
  }
  // 结束态清理（与 mergeFinalTeachingState 同口径）：以当前行为底时需重新清掉旧 pending。
  delete mergedArtifacts.pendingCheckpoint;

  const merged: Record<string, unknown> = { ...cur, ...out, sessionArtifacts: mergedArtifacts };
  // 补充材料 materialId：同一笔 requested 槽位、当前行已回写 → 抢救进本次提交。
  mergeSupplementMaterialId(merged, cur);
  delete merged.pendingCheckpoint;
  delete merged.lastCheckpointTurn;
  return merged;
}

type TeachingSessionRow = {
  id: string;
  userId: string;
  taskId: string;
  learningPathId?: string | null;
  milestoneId?: string | null;
  subject: string;
  topic: string;
  taskType: string;
  mode: string;
  status: string;
  messages: string | null;
  knowledgeState: string | null;
  teachingState: string | null;
  wrapup: string | null;
  advisory: string | null;
  startTime: Date;
  endTime: Date | null;
  duration: number | null;
  revision: number | null;
  openKey: string | null;
  operationId: string | null;
  operationKind: string | null;
  operationLeaseExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export function mapRecord(record: TeachingSessionRow): TeachingSessionRecord {
  return {
    id: record.id,
    userId: record.userId,
    taskId: record.taskId,
    learningPathId: record.learningPathId,
    milestoneId: record.milestoneId,
    subject: record.subject,
    topic: record.topic,
    taskType: record.taskType,
    mode: record.mode,
    status: record.status,
    messages: parseJsonSafe(record.messages, []),
    knowledgeState: parseJsonSafe(record.knowledgeState, []),
    teachingState: parseJsonSafe(record.teachingState, null),
    wrapup: parseJsonSafe(record.wrapup, null),
    advisory: parseJsonSafe(record.advisory, null),
    startTime: record.startTime,
    endTime: record.endTime,
    duration: record.duration,
    revision: record.revision || 0,
    openKey: record.openKey || null,
    operationId: record.operationId || null,
    operationKind: record.operationKind || null,
    operationLeaseExpiresAt: record.operationLeaseExpiresAt || null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function buildOpenKey(userId: string, taskId: string): string {
  return `${userId}:${taskId}`;
}

/**
 * 行 → 记录 + 消息子表水合（大 JSON 增量化 #2）。
 * - 单会话读点（getById/claim）：始终水合——claim 的快照基线必须取自权威侧表；
 * - 列表读点（listByUser 等）：懒规则（列解析为空才查侧表），省 N×1 查询。
 * 旧会话（列有内容、侧表无行）解析结果即权威，行为与子表化前一致。
 *
 * 事务内调用必须传 `db: tx`（SQLite connection_limit=1）：用全局 prisma 会在事务占着
 * 唯一连接时永远等不到连接，直到事务超时报 P2028。
 */
export async function mapRecordHydrated(
  record: TeachingSessionRow,
  options: { lazy?: boolean; db?: TeachingMessageStoreClient } = {}
): Promise<TeachingSessionRecord> {
  const session = mapRecord(record);
  if (!options.lazy || session.messages.length === 0) {
    await hydrateTeachingSessionMessages(session, options.db);
  }
  return session;
}

export function isUniqueConstraintError(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'P2002';
}

