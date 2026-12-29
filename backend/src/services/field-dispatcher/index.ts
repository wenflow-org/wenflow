/**
 * AgentFieldDispatcher
 * ============================================================
 * 字段路由元数据读取与缓存：按 agent_field_routings 与 field_definitions 表
 * 提供 getAgentRoutings / clearRoutingCache（供 prompt-composer、agent-contract-view、
 * input-handoff-check 与 goal-conversation.parser 消费）。
 *
 * 2026-12-29：原计划的运行时拼装器（extractFieldsByPath / assembleGoalHandoff /
 * assembleStageDesignerChannels / assembleTeachingTurnChannels / listConfigDrivenStageHandoffs）
 * 生产调用为零，已退役删除。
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
