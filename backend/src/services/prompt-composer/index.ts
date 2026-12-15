/**
 * Prompt Template Composer (V3 §6 P1.5)
 * ============================================================
 * 从 orchestrator_field_routings 表渲染一段「字段路由 supplement」，
 * 拼到 skill 的 system prompt 末尾。
 *
 * 设计原则：
 *   1. 不替换原 prompt 主体（避免一次性大改）
 *   2. 只追加一段"运行时字段契约"，admin 改路由会立即生效
 *   3. supplement 的 promptRole 分组：
 *      - hard-required → "必填字段"
 *      - soft-info → "可选信息字段"
 *      - hidden-inference → "隐藏推断（不要展示给用户）"
 *      - public-reply → "面向用户的回复字段"
 *      - proposal-output → "方向方案产物"
 *      - control-signal → "控制信号"
 *   4. render: hidden 的字段，supplement 中明确写"不在用户可见输出中暴露"
 */

import {
  getAgentRoutings,
  type FieldRoutingRow,
} from '../field-dispatcher';
import { createHash } from 'crypto';
import { logger } from '../../utils/logger';
import { PROMPT_ROLE_META } from '../prompt-lab/yaml-vocabulary';

const SUPPLEMENT_BANNER = '═══ 字段路由 SUPPLEMENT（运行时由路由表自动渲染，admin 可调）═══';
const SUPPLEMENT_END_BANNER = '═══ SUPPLEMENT 结束 ═══';

// supplement 渲染缓存：路由表经 field-dispatcher 30s TTL 缓存，渲染文本与之同周期缓存，
// 避免每轮对话重复拼接；admin 改表后最多 30s 生效（与路由表缓存一致）。
const SUPPLEMENT_RENDER_TTL_MS = 30_000;
interface SupplementRenderCacheEntry {
  loadedAt: number;
  text: string;
  fieldsCovered: number;
  routingHash: string | null;
}
const supplementRenderCache = new Map<string, SupplementRenderCacheEntry>();

/**
 * 路由快照指纹：由路由行关键字段（fieldId/promptRole/valueType/pathInRawOutput/handoff）
 * 确定性导出。用于：
 *  - supplement 渲染缓存 key
 *  - prompt_call_logs.routingContextHash（admin 改表后 hash 变化，版本归因可见）
 */
export async function getRoutingSnapshotHash(agentId: string): Promise<string | null> {
  try {
    const rows = await getAgentRoutings(agentId);
    if (!rows.length) return null;
    const snapshot = rows
      .map((r) => ({
        fieldId: r.fieldId,
        promptRole: r.promptRole || null,
        valueType: r.valueType || null,
        pathInRawOutput: r.pathInRawOutput || null,
        handoff: [...(r.handoff || [])].sort(),
        render: r.render,
        internal: r.internal,
        accumulate: r.accumulate,
      }))
      .sort((a, b) => (a.fieldId < b.fieldId ? -1 : 1));
    return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex').slice(0, 16);
  } catch {
    return null;
  }
}

/**
 * promptRole 分组标签（渲染进 LLM supplement）。
 * 单源：yaml-vocabulary.PROMPT_ROLE_META（本处只做格式包装，不写第二份人话文案）。
 */
const ROLE_GROUP_LABELS: Record<string, string> = Object.fromEntries(
  PROMPT_ROLE_META.map((m) => [m.id, `【${m.label}（${m.hint}）】`]),
);

const ROLE_DISPLAY_ORDER: string[] = PROMPT_ROLE_META.map((m) => m.id);

interface RoutingGroupItem {
  fieldId: string;
  render: 'visible' | 'hidden';
  internal: boolean;
  accumulate: boolean;
  handoff: string[];
  notes?: string | null;
  valueType?: string;
}

function groupRoutings(rows: FieldRoutingRow[]): Map<string, RoutingGroupItem[]> {
  const map = new Map<string, RoutingGroupItem[]>();
  for (const r of rows) {
    const role = r.promptRole || 'unknown';
    if (!map.has(role)) map.set(role, []);
    map.get(role)!.push({
      fieldId: r.fieldId,
      render: r.render,
      internal: r.internal,
      accumulate: r.accumulate,
      handoff: r.handoff || [],
      notes: r.notes,
      valueType: r.valueType,
    });
  }
  return map;
}

function renderRoutingItem(item: RoutingGroupItem): string {
  const tags: string[] = [];
  if (item.render === 'hidden') tags.push('hidden');
  if (item.internal) tags.push('internal');
  if (item.accumulate) tags.push('累积到 learnerProfile');
  if (item.handoff.length) tags.push(`移交→${item.handoff.join('/')}`);
  const tagStr = tags.length ? ` [${tags.join('，')}]` : '';
  const typeStr = item.valueType ? `（${item.valueType}）` : '';
  const noteStr = item.notes ? ` —— ${item.notes}` : '';
  // 时间条件三选一（2026-11-17）：规则 23 允许无期限自由学习按单次 25 分钟静默落档，
  // 但这里此前只渲染 time_budget 一个必填字段，模型据此不敢进 proposing。文案与
  // hasThinProposalPayload 的判定保持同源。
  if (item.fieldId === 'understanding.available_resources.time_budget') {
    return `  • understanding.available_resources.time_budget / time_horizon / time_per_session${typeStr}（任一即可；无期限自由学习未提时间时按单次 25 分钟 default 落档即满足）${tagStr}${noteStr}`;
  }
  return `  • ${item.fieldId}${typeStr}${tagStr}${noteStr}`;
}

/**
 * 渲染 supplement 文本
 */
export function renderSupplementText(
  rows: FieldRoutingRow[]
): { text: string; fieldsCovered: number } {
  if (!rows.length) {
    return { text: '', fieldsCovered: 0 };
  }
  const groups = groupRoutings(rows);
  const lines: string[] = [];
  lines.push('');
  lines.push(SUPPLEMENT_BANNER);
  lines.push('');
  lines.push('以下是平台「字段路由表」当前的契约。请严格遵守：');
  lines.push('  - 必填字段：不可缺失，缺则强制回退到 understanding 阶段');
  lines.push('  - 隐藏字段：可在内部状态里推断累积，但不要在面向用户的回复中明文展示');
  lines.push('  - 控制信号：必须按枚举/范围给出');
  lines.push('');

  for (const role of ROLE_DISPLAY_ORDER) {
    const items = groups.get(role);
    if (!items?.length) continue;
    lines.push(ROLE_GROUP_LABELS[role]);
    for (const item of items) {
      lines.push(renderRoutingItem(item));
    }
    lines.push('');
  }

  lines.push('【输出 JSON 必须包含的顶层结构】');
  lines.push('  - reply (string)：面向用户的自然语言回复');
  lines.push('  - state.stage / state.confidence / state.done：控制信号');
  lines.push('  - understanding：所有 understanding.* 字段（包括 hidden 的，仅状态层使用）');
  lines.push('  - confirmedProposal：proposal-output 字段（proposing/ready 阶段）');
  lines.push('  - nextQuestions / quickReplies：public-reply 字段');
  lines.push('');
  lines.push(SUPPLEMENT_END_BANNER);

  return { text: lines.join('\n'), fieldsCovered: rows.length };
}

/**
 * 取得字段路由 supplement 纯文本（KV 前缀缓存友好化）：
 * 供调用方以"user payload JSON 外前缀文本"注入（system 保持纯静态）。
 * 复用 30s 渲染缓存；无 supplement 时返回 null。
 */
export async function getSupplementTextForAgent(agentId: string): Promise<{ text: string | null }> {
  const now = Date.now();
  const cached = supplementRenderCache.get(agentId);
  if (!cached || now - cached.loadedAt >= SUPPLEMENT_RENDER_TTL_MS) {
    const rows = await getAgentRoutings(agentId);
    const routingHash = await getRoutingSnapshotHash(agentId);
    const { text, fieldsCovered } = renderSupplementText(rows);
    supplementRenderCache.set(agentId, {
      loadedAt: now,
      text,
      fieldsCovered,
      routingHash,
    });
  }
  const entry = supplementRenderCache.get(agentId)!;
  return { text: entry.text || null };
}

/** 测试/管理端用：清空 supplement 渲染缓存 */
export function clearSupplementRenderCache(agentId?: string): void {
  if (agentId) {
    supplementRenderCache.delete(agentId);
  } else {
    supplementRenderCache.clear();
  }
}

/**
 * Feature flag
 */
export function isPromptSupplementEnabled(): boolean {
  const v = process.env.WENFLOW_PROMPT_SUPPLEMENT;
  if (typeof v !== 'string') return true;
  const lo = v.trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(lo);
}
