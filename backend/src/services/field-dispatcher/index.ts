/**
 * AgentFieldDispatcher (V3 §5)
 * ============================================================
 * 字段调度引擎：根据 agent_field_routings 表，
 * 决定某编排器视角下的 envelope 应该包含哪些字段。
 *
 * 现有「硬编码 envelope」逻辑（envelopeGoalConversation /
 * buildGoalPathVisibleSummary）将逐步被本服务替代。
 *
 * 现行实现（2026-12-28 订正）：按 agent_field_routings 读取路由并抽取/装配字段——
 * getAgentRoutings / extractFieldsByPath / assembleGoalHandoff / assembleStageDesignerChannels /
 * assembleTeachingTurnChannels 等。历史上设想的 dispatchEnvelope()、feature flag 切换与
 * 双 envelope 漂移对比日志从未落地，勿据此寻找入口。
 */

import systemPrisma from '../../config/system-database';
import { getAgentManifest, getCanonicalAgentId } from '../../core/agent-manifest';

export type RenderValue = 'visible' | 'hidden';

export interface FieldRoutingRow {
  agentId: string;
  fieldId: string;
  render: RenderValue;
  handoff: string[];
  internal: boolean;
  accumulate: boolean;
  notes?: string | null;
  promptRole?: string;
  valueType?: string;
  /** 值抽取路径（field_definitions.pathInRawOutput）：字段值在产出方原始输出中的物理位置 */
  pathInRawOutput?: string | null;
}

interface CachedRoutings {
  loadedAt: number;
  /** agentId → fieldId → row */
  byAgent: Map<string, Map<string, FieldRoutingRow>>;
}

const ROUTING_CACHE_TTL_MS = 30 * 1000;
let cache: CachedRoutings | null = null;

// 5 个字段路由 stage（与 agent-manifest 的 skill category 对齐）
const STAGE_CATEGORIES = new Set(['goal', 'path', 'teaching', 'profile', 'simulation']);

/**
 * 解析路由行所属 stage（用于按 (stage, fieldId) JOIN field_definitions）：
 *   - skill：manifest category 即 stage 名（goal/path/teaching/profile/simulation）
 *   - 顶层 agent（goal-agent/path-agent/...，category='agent'）：取其成员 skill 的 category
 *   - 无法解析（非 manifest agent 等）：返回 undefined，调用方回退 fieldId 裸键（兼容）
 */
function resolveRoutingStage(agentId: string, stageCache: Map<string, string | undefined>): string | undefined {
  const canonical = getCanonicalAgentId(agentId);
  if (stageCache.has(canonical)) return stageCache.get(canonical);
  let stage: string | undefined;
  const entry = getAgentManifest(canonical);
  if (entry) {
    if (STAGE_CATEGORIES.has(entry.category)) {
      stage = entry.category;
    } else if (entry.kind === 'agent' && entry.agentMembers?.length) {
      for (const memberId of entry.agentMembers) {
        const member = getAgentManifest(memberId);
        if (member && STAGE_CATEGORIES.has(member.category)) {
          stage = member.category;
          break;
        }
      }
    }
  }
  stageCache.set(canonical, stage);
  return stage;
}

function safeParseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

async function loadRoutings(): Promise<CachedRoutings> {
  if (cache && Date.now() - cache.loadedAt < ROUTING_CACHE_TTL_MS) {
    return cache;
  }

  const [routings, fields] = await Promise.all([
    systemPrisma.agent_field_routings.findMany(),
    systemPrisma.field_definitions.findMany(),
  ]);

  // fieldMap 键：`stage\0fieldId`（跨 stage 同名互不覆盖，如 teaching/simulation 的 reply）。
  // 同时保留裸 fieldId 别名：仅当无跨 stage 同名时写入（首个 stage 生效），
  // 供无法解析 stage 的路由行回退 JOIN（兼容非 manifest agent）。
  const fieldMap = new Map<string, { promptRole: string; valueType: string; pathInRawOutput: string | null }>();
  for (const f of fields) {
    const meta = { promptRole: f.promptRole, valueType: f.valueType, pathInRawOutput: f.pathInRawOutput ?? null };
    fieldMap.set(`${f.stage}\0${f.fieldId}`, meta);
    if (!fieldMap.has(f.fieldId)) fieldMap.set(f.fieldId, meta);
  }

  const stageCache = new Map<string, string | undefined>();
  const byAgent = new Map<string, Map<string, FieldRoutingRow>>();
  for (const r of routings) {
    // 路由表主键统一为 canonical id（skill: 前缀）；裸名/历史别名经 getCanonicalAgentId 归一，
    // 修复"seed 存 skill:goal-conversation、消费方查 goal-conversation 导致查空"的历史错位
    const canonicalAgentId = getCanonicalAgentId(r.agentId);
    let inner = byAgent.get(canonicalAgentId);
    if (!inner) {
      inner = new Map();
      byAgent.set(canonicalAgentId, inner);
    }
    const stage = resolveRoutingStage(r.agentId, stageCache);
    let fieldMeta = stage ? fieldMap.get(`${stage}\0${r.fieldId}`) : undefined;
    if (!fieldMeta) fieldMeta = fieldMap.get(r.fieldId);
    inner.set(r.fieldId, {
      agentId: canonicalAgentId,
      fieldId: r.fieldId,
      render: (r.render as RenderValue) || 'visible',
      handoff: safeParseJson<string[]>(r.handoff, []),
      internal: !!r.internalFlag,
      accumulate: !!r.accumulate,
      notes: r.notes,
      promptRole: fieldMeta?.promptRole,
      valueType: fieldMeta?.valueType,
      pathInRawOutput: fieldMeta?.pathInRawOutput ?? null,
    });
  }

  cache = { loadedAt: Date.now(), byAgent };
  return cache;
}

export function clearRoutingCache(): void {
  cache = null;
}

/**
 * 获取某编排器的所有路由（含锁信息）；入参自动 canonical 化
 */
export async function getAgentRoutings(
  agentId: string
): Promise<FieldRoutingRow[]> {
  const routings = await loadRoutings();
  const inner = routings.byAgent.get(getCanonicalAgentId(agentId));
  return inner ? Array.from(inner.values()) : [];
}

// ============================================================
// 配置式值抽取与组装（V3 Dispatcher 接线，P1 goal→path 试点）
// ============================================================

/**
 * 按 field_definitions.pathInRawOutput 从产出方原始 result 中抽取字段值。
 * 路径不存在/为空值时返回 null（与旧 flattenGoalResult 的"缺字段跳过"语义一致）。
 * 未登记 pathInRawOutput 的行跳过（不猜测路径）。
 */
export function extractFieldsByPath(
  result: unknown,
  rows: Array<{ fieldId: string; pathInRawOutput?: string | null }>
): Record<string, unknown> {
  const flat: Record<string, unknown> = {};
  for (const row of rows) {
    const path = row.pathInRawOutput;
    if (!path) continue;
    const value = path.split('.').reduce<unknown>((cur, key) => (
      cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[key] : undefined
    ), result);
    if (value === undefined) continue;
    flat[row.fieldId] = value;
  }
  return flat;
}

/**
 * goal→path 配置式交接抽取器（assembleGoalHandoff）读取的路由行归属：
 * goal 阶段编排 agent（goal-agent）及其全部成员 skill。
 * 导出供门禁 / 测试对账「声明 handoff→path 的行是否落在抽取器读取范围内」（#189）。
 */
export function goalHandoffSourceAgentIds(): string[] {
  const memberIds = getAgentManifest('goal-agent')?.agentMembers ?? [];
  return ['goal-agent', ...memberIds].map(getCanonicalAgentId);
}

/**
 * 配置式跨阶段交接抽取器登记表：登记「某阶段声明 handoff→另一阶段」的行由哪个抽取器交付，
 * 以及该抽取器实际遍历的 agentId 集合。门禁据此对账：声明行必须落在读取集合内，
 * 否则该交接声明在运行时永远抽不到值（静默失效，#189）。
 * 仅登记以**阶段名**为 handoff 目标的跨阶段抽取器；skill→skill 通道
 * （path-task-design / teaching-turn）由各自在途通道承载，不在本表。
 */
export interface ConfigDrivenStageHandoff {
  /** 抽取器函数名（报错定位用） */
  extractor: string;
  /** 声明方 stage（编排文件 stage 名） */
  sourceStage: string;
  /** handoff 目标阶段名 */
  targetStage: string;
  /** 抽取器实际遍历的 agentId（canonical） */
  sourceAgentIds: () => string[];
}

export function listConfigDrivenStageHandoffs(): ConfigDrivenStageHandoff[] {
  return [
    { extractor: 'assembleGoalHandoff', sourceStage: 'goal', targetStage: 'path', sourceAgentIds: goalHandoffSourceAgentIds },
  ];
}

/**
 * 收集 goal 阶段（goal-agent 及其下辖 skill）名下的全部路由行。
 * 声明层允许 skill 行直接 handoff 到后续阶段（seed 白名单含阶段名 goal/path/…），
 * 只读 agent 名下的桥接行会让这类声明静默失效（#189）。
 */
async function loadGoalStageRows(): Promise<FieldRoutingRow[]> {
  const { byAgent } = await loadRoutings();
  const rows: FieldRoutingRow[] = [];
  for (const agentId of goalHandoffSourceAgentIds()) {
    const inner = byAgent.get(agentId);
    if (inner) rows.push(...inner.values());
  }
  return rows;
}

/**
 * goal→path 交付字段组装（V3 §5.3 getHandoffInput 的配置化实现）：
 * 读 routings 表 goal 阶段（goal-agent 及其下辖 skill）名下 handoff 含 'path' 的行，
 * 按 pathInRawOutput 从 goal skill 输出 result 抽取字段值，返回 fieldId → value 映射。
 * 仅使用路由声明，不依赖任何硬编码字段清单。
 * rowsOverride 用于测试/离线注入（缺省读 DB 路由表）。
 */
export async function assembleGoalHandoff(
  result: unknown,
  rowsOverride?: Array<{ fieldId: string; handoff: string[]; pathInRawOutput?: string | null }>
): Promise<{ fields: Record<string, unknown>; skipped: string[] }> {
  const rows = rowsOverride ?? (await loadGoalStageRows());
  const handingRows = rows.filter((row) => row.handoff.includes('path'));
  const fields = extractFieldsByPath(result, handingRows);
  const skipped = handingRows
    .filter((row) => fields[row.fieldId] === undefined)
    .map((row) => `${row.fieldId}(missing-or-unmapped)`);
  return { fields, skipped };
}

/**
 * path-task-design 跨轮上下文装配（配置式流转第三条链）：
 * 按 routings 表 path-agent 名下 handoff 含 skill:path-task-design 的编排注入行，
 * 从装配源 { milestone, previousMilestone, cognitiveCore, normalizedInput } 抽值。
 * 目前聚焦跨轮上下文（previousMilestone）；未登记路径/缺失的通道跳过。
 */
export async function assembleStageDesignerChannels(
  source: { previousMilestone?: unknown },
  rowsOverride?: Array<{ fieldId: string; handoff: string[]; pathInRawOutput?: string | null }>
): Promise<{ channels: Record<string, unknown>; skipped: string[] }> {
  const rows = rowsOverride
    ? rowsOverride
    : Array.from((await loadRoutings()).byAgent.get('path-agent')?.values() || []);
  const channelRows = rows.filter((row) => row.handoff.includes('skill:path-task-design'));
  const channels = extractFieldsByPath(source, channelRows);
  const skipped = channelRows
    .filter((row) => channels[row.fieldId] === undefined)
    .map((row) => `${row.fieldId}(missing-or-unmapped)`);
  return { channels, skipped };
}
export async function assembleTeachingTurnChannels(
  source: { session: unknown; teachingState: unknown; context: unknown },
  rowsOverride?: Array<{ fieldId: string; handoff: string[]; pathInRawOutput?: string | null }>
): Promise<{ channels: Record<string, unknown>; skipped: string[] }> {
  const rows = rowsOverride
    ? rowsOverride
    : Array.from((await loadRoutings()).byAgent.get('teaching-agent')?.values() || []);
  const channelRows = rows.filter((row) => row.handoff.includes('skill:teaching-turn'));
  const channels = extractFieldsByPath(source, channelRows);
  const skipped = channelRows
    .filter((row) => channels[row.fieldId] === undefined)
    .map((row) => `${row.fieldId}(missing-or-unmapped)`);
  return { channels, skipped };
}
