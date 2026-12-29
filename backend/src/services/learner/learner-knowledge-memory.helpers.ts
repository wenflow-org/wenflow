import { logger } from '../../utils/logger';
import { conceptRegistryService } from './concept-registry.service';
import { conceptGraphService } from './concept-graph.service';
import { normalizeConceptKey as normalizeConceptKeyCanonical } from '../../core/concept-key';
import type {
  LearnerConceptState,
  LearnerRecentEvidence,
} from '../../agents/profile-learner-model-agent/types';

export type BuildInput = {
  userId: string;
  learningPathId?: string;
  milestoneId?: string;
  taskId?: string;
  /** 正在收束的会话 id：仅用于把本次收束时刻作为该会话的业务 endTime（2026-11-11 D2）。 */
  currentSessionId?: string;
  /**
   * 本次收束的业务结束时刻。advisory 在 completeWithEvent 落 endTime 之前生成，
   * 不传时当前会话的看板信号会因 endTime=null 丢失 seenAt，被旧 0.35 痕迹压成假卡点。
   */
  sessionEndTimeOverride?: Date | null;
};

export type ConceptSignal = {
  score: number;
  status: 'pending' | 'learning' | 'mastered' | 'review';
  stability: 'unknown' | 'fragile' | 'developing' | 'stable';
  sourceType: 'task-label' | 'session-knowledge' | 'derived' | 'memory-trace';
  taskId?: string;
  milestoneId?: string;
  /** 信号来源路径。缺省 = 用户级（记忆痕迹），当前路径视图里始终保留。 */
  pathId?: string;
  seenAt?: string;
  label: string;
  /** 概念身份（canonical）。痕迹来源直接带；其它来源在聚合后统一解析（只读，不创建）。 */
  conceptId?: string;
};

export function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

/**
 * 占位概念键不是概念身份：克隆源路径会把本地序号（`concept-4`）带进 `coreConcept`，痕迹表里也有
 * 同形键。它们一旦进概念集合，就会以内部 id 形态漏进用户可见文案（2026-10-15 P0-2 实测：
 * fragile 名单与 advisory 正文出现「concept-4」）。
 */
const PLACEHOLDER_CONCEPT_KEY_RE = /^concept-\d+$/i;

/**
 * 机器 slug 不是概念身份（#59/#60 第 4 条）：模型常把分析用语写成
 * `rubric_document_alignment` / `reliability_vs_validity` / `intrinsic-vs-extrinsic-motivation`
 * 这类全 ASCII + 下划线/连字符的键，它们在名单里既不可读也无法与中文概念归并。
 * 只过滤「全 ASCII 且带分隔符」的形态：人类英文概念名通常带空格（`supply and demand`），不受影响。
 */
const MACHINE_SLUG_RE = /^[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)+$/;
const NAMESPACED_KEY_RE = /^[A-Za-z0-9]+(?::[A-Za-z0-9_-]+)+$/;

/** 卡点判定线（2026-10-15 F3/F4 定档）：证据均分低于它算「卡点」。 */
export const STRUGGLING_MASTERY_THRESHOLD = 0.55;
/**
 * 「反复困惑」的最小出现次数（#172-3）：只有 struggle 信号真实出现 >= 2 次才配叫 recurring。
 * 旧口径 `struggleCountByKey.get(label) || 1` 把只出现过一次（甚至 0 次）的信号兜底成 1，
 * 由确定性通道凭空造出一条「反复」困惑行；单次信号不是反复，不生成。
 */
export const RECURRING_CONFUSION_MIN_COUNT = 2;
/** 高严重度卡点线：低于它才允许触发「压缩/加速」这类减法动作（struggling 常态档挡不住它们）。 */
export const SEVERE_STRUGGLING_MASTERY_THRESHOLD = 0.3;
/**
 * 前置缺口掌握线（图法与旧口径回落共用，此前散落两处裸 0.45）：低于它算「掌握不稳、阻塞当前任务」。
 * 与 STRUGGLING_MASTERY_THRESHOLD(0.55) 的分工：0.55 管「学习中的概念算不算卡点」（名单/文案），
 * 0.45 管「已接触过的前置概念算不算缺口」（缺口判定）——两线不同不是笔误，缺口判定更保守。
 */
export const PREREQUISITE_GAP_MASTERY_THRESHOLD = 0.45;

/**
 * build 实际消费的 learner_evidence 类型（查询级过滤，与证据循环的分支一一对应）。
 * 其余类型（checkpoint 结果等）此前被整行取回后逐行 JSON.parse 再丢弃，白占 take 名额。
 */
export const CONSUMED_EVIDENCE_TYPES = [
  'session-knowledge-distilled',
  'dialogue-concepts-extracted',
  'task:completed',
  'lesson:completed',
] as const;

/**
 * fragile 证据门（#59/#60 第 1 条，2026-10-17）：
 * `masteryScore < 0.5` 单独不再构成「脆弱」——它曾让「刚学一半」与「真卡住」共用同一名单，
 * fragile 恒大于 0 又反过来焊死难度升档口。现在低分要配合**真实提取证据**：
 * 至少 3 次提取，且最近一次已过去 7 天（遗忘窗口），或 FSRS 已标 fragile / 间隔因子 >4。
 */
export const FRAGILE_MIN_EXTRACTIONS = 3;
export const FRAGILE_STALE_DAYS = 7;

export function isRealConceptKey(key: unknown): key is string {
  if (typeof key !== 'string') return false;
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (PLACEHOLDER_CONCEPT_KEY_RE.test(trimmed)) return false;
  if (MACHINE_SLUG_RE.test(trimmed)) return false;
  if (NAMESPACED_KEY_RE.test(trimmed)) return false;
  return true;
}

export function normalizeConceptKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized ? normalized : null;
}

/**
 * 前置缺口（L3 · S4b）：当前任务的**上游前置**里未掌握的那些。
 *
 * 链路：当前任务 canonical（优先用 subtask.conceptId，回落按名字只读解析）
 * → `upstreamClosure`（prerequisite 上游，maxDepth 2）→ 用 `conceptStates`（已带 conceptId）判掌握
 * → 未掌握者按深度定 severity（一跳 = 直接阻塞 → high；两跳 = medium）。
 *
 * 返回空数组 = 无图/无上游/全部已掌握，调用方回落旧口径（保证未回填路径零行为变化）。
 * 读侧纪律：只读解析（`createIfMissing:false`），不写库。
 */
export async function buildUpstreamPrerequisiteGaps(params: {
  userId: string;
  pathId: string;
  currentTask: { conceptId?: string | null; linkedConceptName?: string | null; coreConcept?: string | null } | null;
  conceptStates: LearnerConceptState[];
}): Promise<Array<{ conceptKey: string; label: string; reason: string; severity: 'high' | 'medium'; source: 'graph' }>> {
  const { userId, pathId, currentTask, conceptStates } = params;
  if (!userId || !currentTask) return [];
  try {
    let conceptId = currentTask.conceptId ?? null;
    if (!conceptId) {
      const name = currentTask.linkedConceptName || currentTask.coreConcept;
      if (!name) return [];
      const resolved = await conceptRegistryService.resolveConcept(userId, name, { createIfMissing: false });
      conceptId = resolved?.conceptId ?? null;
    }
    if (!conceptId) return [];

    const upstream = await conceptGraphService.upstreamClosure(userId, conceptId, { maxDepth: 2, pathId });
    if (upstream.length === 0) return [];

    const stateByConceptId = new Map<string, LearnerConceptState>();
    for (const state of conceptStates) {
      if (state.conceptId && !stateByConceptId.has(state.conceptId)) stateByConceptId.set(state.conceptId, state);
    }
    return upstream
      .map((item) => {
        const state = stateByConceptId.get(item.conceptId);
        const weak = !state
          || state.stability === 'fragile'
          || state.status === 'review'
          || state.masteryScore < PREREQUISITE_GAP_MASTERY_THRESHOLD;
        if (!weak) return null;
        return {
          conceptKey: state?.conceptKey || item.conceptId,
          label: state?.label || item.label || item.conceptId,
          reason: item.depth === 1
            ? '当前任务直接依赖该前置知识点，但历史证据显示尚未掌握。'
            : '该知识点是当前任务的间接前置（上游两跳），掌握不稳定会影响后续推进。',
          severity: (item.depth === 1 ? 'high' : 'medium') as 'high' | 'medium',
          source: 'graph' as const,
        };
      })
      .filter((gap): gap is { conceptKey: string; label: string; reason: string; severity: 'high' | 'medium'; source: 'graph' } => !!gap)
      .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1))
      .slice(0, 4);
  } catch (error) {
    logger.warn('[learner-knowledge] 上游前置缺口计算失败（best-effort，回落旧口径）', {
      userId,
      pathId,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

export function parseLearningObjectives(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const parsed = parseJsonSafe<unknown>(raw, null);
  if (Array.isArray(parsed)) {
    return parsed.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof parsed === 'string') {
    return [parsed.trim()].filter(Boolean);
  }
  if (typeof raw === 'string') {
    return [raw.trim()].filter(Boolean);
  }
  return [];
}

export function dedupe(values: Array<string | null | undefined>) {
  return Array.from(new Set(values.map((value) => normalizeConceptKey(value)).filter(Boolean) as string[]));
}

/**
 * 概念身份键（P1-16 修复，2026-10-06 审计）。
 *
 * 确定性台账的键是**中文 label**（task.linkedConceptName / 会话知识点名；displayLabel 兜底文案
 * 自 2026-10-15 起不进概念集合——它是显示文案不是概念身份），
 * 而 profile-lesson-enrich 的模型行自拟 `conceptKey`（实测 67/120 为英文 slug，如
 * `hand-over-choice` 对应 label「交出选择权降低开场抵触」）。两套键空间按精确 conceptKey
 * 永不 join → 同一概念「确定性一行 + 模型一行」并存，经 toTeachingProjection 注入课堂 prompt
 * 后，下一个授课模型看到互相矛盾的状态。
 *
 * 归并键改为：**中文 label 优先**（label 才是课堂可读身份，也是确定性台账的既有键），
 * label 缺失时才回落 conceptKey；再做机械归一化（去空白/引号/冒号从句/尾标点，与
 * 记忆层 `normalizeConceptKey` 同口径）。这样英文 slug 行与中文 label 行在同一概念上
 * 收敛为一行，杜绝双行矛盾。
 */
export function conceptIdentityKey(item: { conceptKey?: string | null; label?: string | null }): string | null {
  const label = typeof item?.label === 'string' ? item.label.trim() : '';
  const raw = label || (typeof item?.conceptKey === 'string' ? item.conceptKey.trim() : '');
  if (!raw) return null;
  return normalizeConceptKeyCanonical(raw) || raw;
}

/**
 * 台账聚合分组（读取侧 conceptId 优先 · 设计 doc/architecture/KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md §3.4 #8
 * 「按 conceptId 聚合，label 保留展示」）。
 *
 * 分组键（kcid 域，2026-10-07）：
 * - **conceptId 优先**：行可解析出身份（identityOf）时，归到该 canonical 身份名下既有的组——
 *   同一概念经注册表归并后的不同写法/键空间（痕迹键 vs 任务标签键）收敛为一行；
 * - **名字键兜底**：未挂靠行（解析不出身份）按 conceptIdentityKey（P1-16 label 优先归一化）
 *   归组——**未挂靠键的旧行为逐字兼容**；
 * - 只认「身份精确相等」或「名字键精确相等」，不做任何模糊匹配——宁缺勿错，不误并。
 *
 * 不变式：同名字键、不同 conceptId 的双锚行在本数据流中不可构造（带身份的确定性行与
 * conceptStates 一一同名且键唯一；模型行恒无身份），名字兜底归并不会越过身份边界。
 */
export function groupItemsByConceptIdentity<T extends { conceptKey?: string | null; label?: string | null }>(
  items: readonly T[],
  identityOf: (item: T) => string | undefined,
): Array<[string, T[]]> {
  const groups = new Map<string, T[]>();
  const groupKeyById = new Map<string, string>();
  for (const item of items) {
    if (!item?.conceptKey) continue; // 旧行为：无 conceptKey 的行不进台账
    const nameKey = conceptIdentityKey(item) ?? item.conceptKey;
    const conceptId = identityOf(item);
    let key = nameKey;
    if (conceptId) {
      const owner = groupKeyById.get(conceptId);
      if (owner) key = owner; // conceptId 优先：并到同身份既有组
      else groupKeyById.set(conceptId, key); // 首见身份：以名字键建组
    }
    const bucket = groups.get(key);
    if (bucket) bucket.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.entries()];
}

export function signalFromProgress(progress: number, status: 'pending' | 'learning' | 'mastered' | 'review') {
  const score = clamp(progress / 100, 0, 1);
  const stability = status === 'mastered'
    ? 'stable'
    : status === 'review'
      ? 'fragile'
      : status === 'learning'
        ? 'developing'
        : 'unknown';

  return { score, stability } as const;
}

/** 知识状态行 → 证据信号：review→struggle、mastered→mastery、其余（含 learning）→incomplete，不再把「仍在学」当掌握。 */
export function signalFromKnowledgeState(items: Array<{ status?: string | null }>): LearnerRecentEvidence['signal'] {
  if (items.some((item) => item?.status === 'review')) return 'struggle';
  if (items.some((item) => item?.status === 'mastered')) return 'mastery';
  return 'incomplete';
}

/**
 * 会话评估 → 记忆信号（2026-09-22 档位化修正）。
 *
 * LLM 现在只输出档位（low/mid/high），0-10 数值是**档位区间中点**（mid=6）。
 * 继续用 `>= 6` 会把整个 mid 档（锚点定义："有明显吃力/疲劳但引导下仍能推进"）
 * 误判成 fatigue/mastery/struggle —— 等于把"正常摩擦"升级成"异常信号"。
 * 因此改为**按档位判定**（只有 high = 8-10 才进这些桶）；legacy 数值（无档位）仍走 >= 6。
 * 判据来源：teaching-wrapup 的评分参考（三个阈值参数的唯一定义在 session-evaluation-scale）。
 */
export function resolveEvaluationSignal(evaluation: {
  sessionLf?: number | null;
  sessionKtl?: number | null;
  sessionLss?: number | null;
  metricTiers?: { sessionLf?: string; sessionKtl?: string; sessionLss?: string } | null;
}): 'fatigue' | 'mastery' | 'struggle' | 'incomplete' {
  const tiers = evaluation?.metricTiers || null;
  const isHigh = (tier: string | undefined, value: number | null | undefined): boolean =>
    tier ? tier === 'high' : (typeof value === 'number' && Number.isFinite(value) && value >= 6);
  if (isHigh(tiers?.sessionLf, evaluation?.sessionLf)) return 'fatigue';
  if (isHigh(tiers?.sessionKtl, evaluation?.sessionKtl)) return 'mastery';
  if (isHigh(tiers?.sessionLss, evaluation?.sessionLss)) return 'struggle';
  return 'incomplete';
}

