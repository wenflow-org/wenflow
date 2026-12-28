/**
 * 开放专题包（Open Topic Pack）—— 路由层与持久层之间共享的**纯契约与纯函数**。
 *
 * 不 import prisma、不 import 解析器：路由、服务、前端注入链都能安全引用。
 * 持久层见 `topic-pack.repo.ts`；业务流程见 `topic-pack.service.ts`。
 */

/**
 * 专题包导入（整包 JSON）的 HTTP 约定：导出包含全部资料正文（受单包 TOPIC_PACK_MATERIAL_LIMIT 份容量约束），
 * 大包可能超过全局 2MB JSON 上限。路由层在 admin 鉴权链之后使用 TOPIC_PACK_IMPORT_BODY_LIMIT 单独解析；
 * bootstrap/http-app 对同一方法+路径跳过通用 2mb 解析器。
 * 两处共用本契约，避免路径或上限漂移。
 */
export const TOPIC_PACK_IMPORT_PATH = '/api/admin/topic-packs/import';
export const TOPIC_PACK_IMPORT_BODY_LIMIT = '50mb';
export function isTopicPackImportRequest(method: string, path: string): boolean {
  return method.toUpperCase() === 'POST' && path.replace(/\/+$/, '') === TOPIC_PACK_IMPORT_PATH;
}

/** 专题资料归属目录前缀：资料落在 `topic-<packId>`，与账号/卡归属键并列且不会冲突。 */
export const TOPIC_OWNER_PREFIX = 'topic-';

export function topicOwnerKey(packId: string): string {
  const safe = String(packId || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  return `${TOPIC_OWNER_PREFIX}${safe}`;
}

/**
 * 单包资料池容量上限（2026-12-26 Topic Pack v2）：
 * 与在线上下文投影窗口（Path 12 / Stage 8 / Teaching 6–8）彻底解耦——
 * 资料池可容纳大型岗位/专题知识库（默认 100 份），在线各阶段经 L0 地图 + 文档级 RAG 按需取 Top-K。
 */
export const TOPIC_PACK_MATERIAL_LIMIT = 100;

/** slug：小写字母/数字/连字符，3–64 字符，首尾非连字符。 */
export const TOPIC_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,62})[a-z0-9]$/;

/** 覆盖/排除项单条上限与条数上限（防把整篇文章塞进声明）。 */
export const TOPIC_SCOPE_ITEM_MAX_CHARS = 200;
export const TOPIC_SCOPE_MAX_ITEMS = 20;

export const TOPIC_STATUSES = ['draft', 'active', 'archived'] as const;
export type TopicStatus = (typeof TOPIC_STATUSES)[number];

export const TOPIC_SOURCE_KINDS = ['upload', 'local_dir', 'mcp'] as const;
export type TopicSourceKind = (typeof TOPIC_SOURCE_KINDS)[number];

/**
 * 边界声明（注入 goal/path 的结构化产物）。
 * 与现有 `ClarificationContract` 并存而非替换：专题包是**上游预设边界**，
 * 用户澄清可以在其内部收窄，但不能越过排除项。
 */
export interface TopicScopeDeclaration {
  /** 专题包 id；缺省/空表示非专题请求。 */
  id: string;
  slug: string;
  title: string;
  /** 适用对象（供 goal 层对齐起点）。 */
  audience: string | null;
  /** 本轮覆盖范围。 */
  include: string[];
  /** 明确排除项：path 的硬底线。 */
  exclude: string[];
}

export interface TopicPackAtlasSummary {
  status: 'ready' | 'indexing' | 'partial';
  totalDocs: number;
  briefReadyCount: number;
  vectorReadyCount: number;
  clusterCount: number;
  uncoveredScopeItems: string[];
  updatedAt: string;
}

export interface TopicPackSummary {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  audience: string | null;
  status: TopicStatus;
  entryEnabled: boolean;
  materialCount: number;
  lastSyncedAt: string | null;
  updatedAt: string;
}

export interface TopicPackMaterialView {
  id: string;
  materialId: string;
  sourceKind: TopicSourceKind;
  displayName: string;
  sourceRef: string | null;
  charCount: number;
  headingCount: number;
  ordinal: number;
  createdAt: string;
}

export interface TopicSyncResult {
  added: string[];
  updated: string[];
  removed: string[];
  failed: Array<{ name: string; reason: string }>;
}

export function emptySyncResult(): TopicSyncResult {
  return { added: [], updated: [], removed: [], failed: [] };
}

/** slug 校验 + 统一化（去空白、小写）。返回 null 表示非法。 */
export function normalizeSlug(raw: unknown): string | null {
  const slug = String(raw ?? '').trim().toLowerCase();
  if (!slug) return null;
  return TOPIC_SLUG_PATTERN.test(slug) ? slug : null;
}

/**
 * 范围列表归一化：去空白、去掉重复、截断单条长度与总条数。
 * 输入不是数组 → `[]`（缺省无声明，不等于「空范围」语义）。
 */
export function normalizeScopeList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const text = String(item ?? '').trim().slice(0, TOPIC_SCOPE_ITEM_MAX_CHARS);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= TOPIC_SCOPE_MAX_ITEMS) break;
  }
  return out;
}

/** 存库形态：空列表存 null（便于区分「未声明」与「声明为空」）。 */
export function scopeListToColumn(list: string[]): string | null {
  return list.length > 0 ? JSON.stringify(list) : null;
}

/** 读库形态：损坏/缺省一律回落空列表，不抛。 */
export function scopeListFromColumn(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return normalizeScopeList(parsed);
  } catch {
    return [];
  }
}

export function isTopicStatus(value: unknown): value is TopicStatus {
  return typeof value === 'string' && (TOPIC_STATUSES as readonly string[]).includes(value);
}

export function isTopicSourceKind(value: unknown): value is TopicSourceKind {
  return typeof value === 'string' && (TOPIC_SOURCE_KINDS as readonly string[]).includes(value);
}

/**
 * 状态机：draft → active → archived，active ↔ archived 可回退到 draft 重新编辑。
 * 返回 null 表示合法；否则返回中文原因。
 */
export function checkStatusTransition(from: TopicStatus, to: TopicStatus): string | null {
  if (from === to) return null;
  const allowed: Record<TopicStatus, TopicStatus[]> = {
    draft: ['active', 'archived'],
    active: ['draft', 'archived'],
    archived: ['draft'],
  };
  return allowed[from].includes(to) ? null : `不能从「${from}」切换到「${to}」`;
}

/** 入口可用：必须 active 且开启入口。 */
export function isEntryOpen(pack: { status: string; entryEnabled: boolean }): boolean {
  return pack.status === 'active' && pack.entryEnabled === true;
}
