import type { AgentOutput, MilestoneOutput } from '../../agents/protocol';
import { adaptToRuntimeEnvelope } from '../../services/prompt-lab/envelope-adapter';
import { logger } from '../../utils/logger';
import { recordDegradation } from '../degradation-telemetry';
import { assessPlanningSourceHonesty } from '../../services/learning/generation/stage-subtask-quality';
import { resolvePathTopologyPolicy } from '../../services/learning/path-topology-policy';
import { auditMilestoneRationales, isClarificationEnforceEnabled } from '../../services/learning/goal-clarification-contract';
import {
  buildPromptFriendlyMaterials,
  hasTopicPackScope,
  limitsForMaterialScope,
  type PromptMaterial,
} from '../../services/materials/material-prompt-projection';
import { assessMaterialRefCoverage } from '../../services/materials/material-ref-coverage.service';
import { normalizeMaterialRefs } from '../../services/materials/material-refs';
import { formatScopeForPrompt, measureScopeCoverage, type SubjectScope } from '../../services/learning/subject-scopes';

export function normalizePromptString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Phase 3：MilestoneRationale 的重规划反馈。
 *
 * 生成后审计只能「判死」；放在 callPrompt 的 validateParsedOutput 里，模型能拿到
 * 具体缺口并重写一次（现有 retryStrategy.maxAttempts=2）。持久化前还有一道硬阻断，
 * 防止模型第二次仍不写 rationale 时把不可追溯的路径落成 active。
 */
export function readClarificationFromPathInput(input: unknown): unknown {
  const record = input as {
    metadata?: {
      normalizedInput?: { clarification?: unknown };
      clarification?: unknown;
    };
  } | null | undefined;
  return record?.metadata?.normalizedInput?.clarification
    ?? record?.metadata?.clarification
    ?? null;
}

export function readMilestonesForRationaleAudit(parsed: unknown): unknown[] {
  const record = parsed as { path?: unknown; milestones?: unknown } | null | undefined;
  const plan = (record?.path || record) as { milestones?: unknown } | null | undefined;
  return Array.isArray(plan?.milestones) ? plan.milestones : [];
}

export function normalizePromptStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => normalizePromptString(item))
    .filter((item): item is string => !!item);
}

/**
 * 学习证据投影 → 提示词友好形态（规则 53 用）。
 *
 * **断链修复（审计 §3.19 P0①）**：`learnerLearningContext` 由 `learning.service` 在新建路径时赋值，
 * 但本 skill 的输入构造函数此前不包含它 → 规则 53「按已学证据校准首版难度与前置假设」永不生效
 * （路径生成实际上没看学习者证据）。这里做形状收敛 + 上限保护，避免把整份投影塞进提示词。
 */
export function buildLearningContextForPrompt(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;
  const labels = (value: unknown, limit: number): string[] =>
    (Array.isArray(value) ? value : [])
      .map((item) => {
        if (typeof item === 'string') return normalizePromptString(item);
        if (!item || typeof item !== 'object') return null;
        const entry = item as { label?: unknown; conceptKey?: unknown; name?: unknown };
        return normalizePromptString(entry.label || entry.conceptKey || entry.name || null);
      })
      .filter((item): item is string => !!item)
      .slice(0, limit);
  const confusions = (Array.isArray(source.recurringConfusions) ? source.recurringConfusions : [])
    .slice(0, 5)
    .map((item) => {
      const entry = item && typeof item === 'object'
        ? item as { concept?: unknown; note?: unknown; count?: unknown }
        : {};
      return {
        concept: normalizePromptString(entry.concept)?.slice(0, 40) || null,
        note: normalizePromptString(entry.note)?.slice(0, 60) || null,
        count: Number(entry.count) || 0,
      };
    })
    .filter((item: { concept: string | null }) => !!item.concept);

  return {
    hasLearningHistory: source.hasLearningHistory === true,
    masteredConcepts: labels(source.masteredConcepts, 8),
    fragileConcepts: labels(source.fragileConcepts, 8),
    strugglingConcepts: labels(source.strugglingConcepts, 8),
    blockedFoundations: labels(source.blockedFoundations, 5),
    recurringConfusions: confusions,
    conceptLedgerSize: Number(source.conceptLedgerSize) || 0,
    recommendedPacing: normalizePromptString(source.recommendedPacing),
    recentTrend: normalizePromptString(source.recentTrend),
    fatigueRisk: normalizePromptString(source.fatigueRisk),
    paceMode: normalizePromptString(source.paceMode),
    challengeLevelCap: normalizePromptString(source.challengeLevelCap),
  };
}

/**
 * 契约容错归一：只修**可派生的不变量**与**字段名等价变体**，不做任何语义猜测。
 *   - `totalMilestones` 是 milestones.length 的派生量：模型漏填时补齐（不改语义）；
 *   - 概念描述字段名归一（模型偶发写成 understanding/desc）。
 * 实测（2026-09-22）：`fields contract violation: totalMilestones(missing-required)` 是生产失败之一。
 */
export function coercePathPlanningParsed(parsed: unknown, materials?: PromptMaterial[] | null): Record<string, unknown> {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed as Record<string, unknown>;
  const out: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
  if (!Number.isFinite(Number(out.totalMilestones)) && Array.isArray(out.milestones)) {
    out.totalMilestones = out.milestones.length;
  }
  // materialRefs：逐字核对（编造的引用在这里就被丢掉，不进下游）
  if (Array.isArray(out.milestones) && Array.isArray(materials) && materials.length) {
    out.milestones = out.milestones.map((milestone) => {
      if (!milestone || typeof milestone !== 'object') return milestone;
      const entry = milestone as Record<string, unknown>;
      const refs = normalizeMaterialRefs(entry.materialRefs, materials);
      const next = { ...entry };
      if (refs.length) next.materialRefs = refs;
      else delete next.materialRefs;
      return next;
    });
  }
  const core = out.cognitiveCore;
  if (core && typeof core === 'object' && !Array.isArray(core)) {
    const coreRecord = core as Record<string, unknown>;
    if (Array.isArray(coreRecord.coreConcepts)) {
      coreRecord.coreConcepts = coreRecord.coreConcepts.map((concept) => {
        if (!concept || typeof concept !== 'object') return concept;
        const entry = concept as Record<string, unknown>;
        const description = typeof entry.description === 'string' && entry.description
          ? entry.description
          : (entry.understanding || entry.desc || '');
        return { ...entry, description };
      });
    }
  }
  return out;
}

/**
 * 学时对账（只读）。学时是展示用的粗估标签，不参与阶段数 / 课数 / 任务编排
 * （path-planning 契约「时间不参与配平」）：这里不改写模型给出的任何阶段学时，只产出
 *   - 路径总学时 = 模型各阶段学时之和（骨架期展示用；阶段设计完成后由任务分钟回写）；
 *   - 一份对账报告，随生成记录落库，回答「模型计划了多少、相对参考预算差多少」。
 *
 * 这里不做的事（已退役）：按 [0.6, 1.8]×目标学时等比放大 / 压缩阶段学时，再按结构容量
 * （阶段数 × 每阶段任务上限 × 单课分钟上限）钳制。那套守恒硬执行只改标签、不动内容，
 * 实测留下过 0.17× 的扭曲（内容原样、学时被硬压），还和课数 / 分钟两张皮。
 * `wouldClamp` 沿用旧规则的分类口径，只用于复盘「旧机制本会怎么改」，不代表发生过任何改写。
 *
 * 三层学时口径（禁止混用）：
 * 1. **模型计划的学时**：path-planning 各阶段 estimatedHours 之和，展示用粗估；
 * 2. **参考预算**（planningHints.targetTotalHours）：只有显式给定时才存在（虚拟学习者场景卡、
 *    旧会话的结构化课次）；仅用于对账，不触发任何改写；
 * 3. **明确硬时间限制**：deadline——路径按主干优先级裁剪范围（提示词层处理），不折算学时。
 */

export type BudgetWouldClamp = 'capacity' | 'ceiling' | 'floor' | 'perStageCap' | 'none';

export interface BudgetConservationReport {
  /** 参考预算（显式给定）；没有则整份报告为 null */
  target: number;
  /** 旧规则口径的「计划量」：缺失学时的阶段按每阶段锚补齐后再求和，只用于分类 */
  before: number;
  /** 实际落库的路径总学时：模型原样汇总，不做任何改写 */
  after: number;
  /** 旧口径的结构容量（阶段数 × 每阶段任务上限 × 单课分钟上限 / 60），只作复盘参照 */
  capacitySum: number;
  /**
   * 旧守恒规则若仍在，本会触发的分支——只作复盘口径，不代表发生过改写：
   * capacity=结构容量顶住；ceiling=1.8× 上限；floor=0.6× 下限；
   * perStageCap=单阶段容量上界；none=带内未动。
   */
  wouldClamp: BudgetWouldClamp;
  /** 旧口径的每阶段容量上界（小时） */
  perStageCapHours: number;
  /** 逐阶段学时（一位小数）；before 与 after 恒等 */
  perStage: Array<{ stage: number; before: number; after: number }>;
}

/** 已退役的守恒带（旧规则下界 / 上限倍数），只在 wouldClamp 的复盘分类里演算。 */
const RETIRED_CONSERVATION_FLOOR = 0.6;
const RETIRED_CONSERVATION_CEILING = 1.8;

/**
 * 阶段数全局护栏（唯一硬边界）：1..8。
 * 上游 planningHints.milestoneRange 只作软提示，超出只记 warning；
 * 这里只防「0 阶段 / 失控几十阶段」这种结构性错误（2026-12-09 层权责收口）。
 */
export const MILESTONE_COUNT_HARD_CAP = 8;

export function reportBudgetConservation(
  milestones: unknown,
  hints: unknown,
): { totalAfter: number; report: BudgetConservationReport | null } {
  const round1 = (v: number) => Math.round(v * 10) / 10;
  const noop = { totalAfter: 0, report: null as BudgetConservationReport | null };
  if (!Array.isArray(milestones) || milestones.length === 0) return noop;
  const hintRecord = (hints && typeof hints === 'object' ? hints : {}) as Record<string, unknown>;
  const target = Number(hintRecord.targetTotalHours);
  const hours: number[] = milestones.map((m) => {
    const entry = m as { estimatedHours?: unknown } | null | undefined;
    const v = Number(entry?.estimatedHours);
    return Number.isFinite(v) && v > 0 ? v : 0;
  });
  const totalAfter = round1(hours.reduce((acc: number, h: number) => acc + h, 0));
  // 无参考预算（或垃圾锚）：没有对账对象，报告为 null，只汇总。
  // 垃圾锚防护（2026-09-29 R4）：target < 2h 只对 1-2 阶段的「一节课」路径成立；
  // ≥3 阶段却锚 <2h = 周期/预算推导污染（实测 rw-exam-12 target=1h）。
  const junkAnchor = Number.isFinite(target) && target > 0 && target < 2 && milestones.length >= 3;
  if (!Number.isFinite(target) || target <= 0 || junkAnchor) {
    return { totalAfter, report: null };
  }
  // ---- 以下只是旧规则的分类演算：结果只进报告，不回写 milestones ----
  const subtasksPerStageRange = hintRecord.subtasksPerStageRange as ArrayLike<unknown> | null | undefined;
  const subtaskMinutesRange = hintRecord.subtaskMinutesRange as ArrayLike<unknown> | null | undefined;
  const perStageCap = ((Number(subtasksPerStageRange?.[1]) || 8) * (Number(subtaskMinutesRange?.[1]) || 60)) / 60;
  const n = milestones.length;
  const capacitySum = perStageCap * n;
  const stageAnchor = Math.min(Number(hintRecord.targetHoursPerMilestone) || target / n, perStageCap);
  const filled = hours.map((h: number) => (h > 0 ? h : Math.max(0.5, stageAnchor)));
  const before = round1(filled.reduce((acc: number, h: number) => acc + h, 0));
  const floor = RETIRED_CONSERVATION_FLOOR * target;
  const ceiling = RETIRED_CONSERVATION_CEILING * target;
  const effectiveCeiling = Math.min(ceiling, capacitySum);
  let wouldClamp: BudgetWouldClamp = 'none';
  if (capacitySum < floor || (before > effectiveCeiling && capacitySum < ceiling)) {
    wouldClamp = 'capacity';
  } else if (before < floor && effectiveCeiling > before) {
    wouldClamp = 'floor';
  } else if (before > effectiveCeiling) {
    wouldClamp = 'ceiling';
  }
  if (wouldClamp === 'none' && filled.some((h: number) => h > perStageCap + 0.05)) {
    wouldClamp = 'perStageCap';
  }
  return {
    totalAfter,
    report: {
      target: round1(target),
      before,
      after: totalAfter,
      capacitySum: round1(capacitySum),
      wouldClamp,
      perStageCapHours: round1(perStageCap),
      perStage: hours.map((h: number, i: number) => ({ stage: i + 1, before: round1(h), after: round1(h) })),
    },
  };
}

/**
 * 兜底缺失的里程碑粗估：当 path-planning 模型只给顶层 estimatedHours、漏写各阶段
 * estimatedHours 时，把顶层粗估按缺失阶段分摊，避免后续 stage-enrichment 把路径总学时
 * 写成「只有第一阶段任务分钟」的 0.8h。只是时间锚参考，不参与阶段/任务数控制。
 */
export function fillMissingMilestoneEstimatedHours(
  milestones: unknown,
  pathEstimatedHours: unknown,
): unknown[] {
  const list = Array.isArray(milestones) ? milestones : [];
  const pathHours = Number(pathEstimatedHours);
  if (!Number.isFinite(pathHours) || pathHours <= 0 || list.length === 0) return list;
  const missingIndexes: number[] = [];
  let existing = 0;
  list.forEach((item, index) => {
    const v = Number((item as { estimatedHours?: unknown } | null)?.estimatedHours);
    if (Number.isFinite(v) && v > 0) existing += v;
    else missingIndexes.push(index);
  });
  if (missingIndexes.length === 0) return list;
  const remaining = Math.max(0, pathHours - existing);
  const each = Math.round(((remaining > 0 ? remaining : pathHours) / missingIndexes.length) * 10) / 10;
  if (!(each > 0)) return list;
  const missing = new Set(missingIndexes);
  return list.map((item, index) => (missing.has(index)
    ? { ...(item as Record<string, unknown>), estimatedHours: each }
    : item));
}

/**
 * 校验失败 → **针对性**修复提示（只用于重试那一轮）。
 *
 * 为什么需要它：通用提示（"请输出合法 JSON"）对"缺 hub""带了 subtasks"这类结构性违规
 * 没有指导性，模型第二次照样犯。实测（2026-09-22，`prompt_call_logs`）：path-planning 674 次调用里
 * `PATH_PLANNING_HUB_CONCEPT_MISSING` 19 次，是**头号失败门**；模型常把概念写成
 * `{name, understanding}` 并漏掉 `role`。因此这里给**字面骨架**，而不是再描述一遍规则。
 */
export const PATH_OUTPUT_SKELETON = '{"name":"…","summary":"…","pathDeliverable":"…","totalMilestones":N,"estimatedHours":N,'
  + '"topology":"builder",'
  + '"milestones":[{"stageNumber":1,"title":"…","description":"…","goal":"…","coreConcept":"concept-1","estimatedHours":4}],'
  + '"cognitiveCore":{"bigQuestion":"…","skeleton":["…","…"],'
  + '"coreConcepts":[{"id":"concept-1","name":"…","role":"hub","description":"…"},'
  + '{"id":"concept-2","name":"…","role":"supporting","description":"…"}],'
  // 重试轮同样受「必须产出拓扑与学科基准锚」约束：骨架漏字段会让首次校验失败的路径
  // 在修复轮丢掉 topology/domainAnchors（2026-11-19 审计）。
  + '"domainAnchors":{"canonicalModels":["…"],"canonicalArtifacts":["…"],"commonMisconceptions":["…"]}}}';

const PATH_VALIDATION_REPAIR_HINTS: Record<string, string> = {
  PATH_PLANNING_HUB_CONCEPT_MISSING:
    `上一次的 coreConcepts 里没有任何 role="hub"。概念对象的字段名**只能是** id/name/role/description（不要用 understanding 之类自造字段名）。`
    + `请严格按这个骨架重出（恰好一个 role="hub"，其余 role="supporting"）：${PATH_OUTPUT_SKELETON}`,
  PATH_PLANNING_HUB_CONCEPT_MULTIPLE:
    `上一次出现了多个 role="hub"。请严格按这个骨架重出（恰好一个 role="hub"，其余改为 "supporting"）：${PATH_OUTPUT_SKELETON}`,
  PATH_PLANNING_LEGACY_TASK_FIELDS:
    `上一次的里程碑里出现了 subtasks / tasks / acceptanceCriteria 等任务级字段。请严格按这个骨架重出（里程碑只保留 stageNumber/title/description/goal/coreConcept）：${PATH_OUTPUT_SKELETON}`,
  PATH_PLANNING_MILESTONE_CONCEPT_UNBOUND:
    `上一次的 milestone.coreConcept 引用了未声明的概念。请严格按这个骨架重出（coreConcept 只能填 coreConcepts 里已声明的 id，如 "concept-1"）：${PATH_OUTPUT_SKELETON}`,
  PATH_PLANNING_MILESTONES_MISSING:
    `上一次没有 milestones 数组。请严格按这个骨架重出：${PATH_OUTPUT_SKELETON}`,
  PATH_PLANNING_SCOPE_UNBOUND:
    '上一次的里程碑概念大多落在学习范围之外。请让每个阶段的 coreConcept 取自下面清单（可用清单里的 id），'
    + '策略、自检、复盘这类方法不要占阶段概念位，写进任务的验收标准。',
  PATH_PLANNING_META_ONLY_PATH:
    '上一次的整条路径都是「元认知/策略」本身当核心概念（自检、清单、挂起、复盘、校准这类）。'
    + '策略目标可以保留，但每个阶段的核心概念必须落在一个**学科实体**上（例如「受力分析中的摩擦力方向判定」「多数派提交与角色变更」），'
    + '把自检/清单/校准降级为任务的验收标准，而不是阶段概念。请按这个骨架重出：' + PATH_OUTPUT_SKELETON,
  PATH_PLANNING_PATH_DELIVERABLE_MISSING:
    '上一次缺少 pathDeliverable（整条路径学完能拿到的总成果）。教材/多单元路径必须写一句**覆盖全部阶段**的成果：'
    + '判断题写「能独立判断/解释哪些内容」，作品题写最终能拿出什么；不得只写第一阶段或末阶段的成果。'
    + '请按这个骨架重出：' + PATH_OUTPUT_SKELETON,
  PATH_PLANNING_DUPLICATE_LENS:
    '上一次有多个阶段复用了同一个 coreConcept。学科/教材路径里每个单元必须有自己的透镜（该单元头号误区），'
    + '不能拿同一个 hub 概念顶替多个阶段：请先数一遍核心概念个数，**概念数不得少于阶段数**，'
    + '给重复的阶段各补一条独立 coreConcept（id 形如 "concept-N"，名称写成「单元主题·本单元透镜」），'
    + 'coreConcepts 数组里也要同步补上这些新 id；若两个单元确实只能共用一副透镜，就把这两个阶段合并成一个。'
    + '请严格按这个骨架重出：' + PATH_OUTPUT_SKELETON,
  PATH_PLANNING_COGNITIVE_CORE_MISSING:
    `上一次缺少 cognitiveCore。请严格按这个骨架重出：${PATH_OUTPUT_SKELETON}`,
  PATH_PLANNING_COGNITIVE_CORE_EMPTY:
    `上一次的 cognitiveCore.coreConcepts 是空的——没有核心概念，整条路径就无法落点（阶段概念会被塌缩成同一个）。`
    + `请在 coreConcepts 里至少声明 1 个 hub 与若干支撑概念（id 形如 "concept-1"，role 只能是 hub/supporting）：${PATH_OUTPUT_SKELETON}`,
  PATH_PLANNING_NAME_MISSING:
    `上一次缺少 name（路径名称）。请补上 12-20 字的课程名（主题/机制 + 体系能力，允许一个逗号或冒号），`
    + `不得包含「入门/起步/基础/零基础/进阶/中级/高级/精通/实战」等水平词。`
    + `请严格按这个骨架重出：${PATH_OUTPUT_SKELETON}`,
  PATH_PLANNING_STAGE_COPY_TEMPLATE:
    '上一次有多个 milestone 的 description 读起来像套用同一句模板（例如都以「回到/沿着…主线」「在新场景中复用它」开头，或共享同一段长句）。'
    + '请**只重写这些重复阶段的 `description`**：用 1–2 句自然人话写清本阶段独有的对象/问题、要做的动作与带走的实际收获；'
    + '相邻阶段靠新对象与能力增量体现递进，不要复读「回到…主线」这类衔接套话，也不要只换宾语套同一句骨架；'
    + '回扣 hub 概念时用本阶段具体对象讲清「怎么沿用、用在什么新问题上」。其余字段（title/goal/coreConcept/概念/顺序）保持不变，不要为了差异化删掉阶段递进逻辑。',
};

/** 按失败原因（含「fields contract violation: xxx」这类前缀包裹）取修复提示。 */
export function buildPathValidationRepairNotice(failureReason: string): string {
  const reason = String(failureReason || '');
  if (reason.includes('totalMilestones')) {
    return `上一次缺少 totalMilestones（它必须等于 milestones 数组长度）。请严格按这个骨架重出：${PATH_OUTPUT_SKELETON}`;
  }
  const key = Object.keys(PATH_VALIDATION_REPAIR_HINTS).find((candidate) => reason.includes(candidate));
  if (key) return PATH_VALIDATION_REPAIR_HINTS[key];
  return `请只输出一个学习路径 JSON 对象，严格按这个骨架（字段名逐字一致）：${PATH_OUTPUT_SKELETON}`;
}

/**
 * 范围绑定校验（2026-10-20 根本性修复）：起了 scope 就必须有一半以上的阶段概念真的落在范围内。
 * 只校验「概念落在范围内」，不规定怎么排课——排课仍是模型的事。
 */
/**
 * 范围绑定校验（2026-10-20 根本性修复）。
 *
 * 判据不是「概念名写得像不像知识点」，而是**每个阶段有没有真的点名一个学科实体**：
 * 把 title/description/goal 拼起来，至少命中学习范围里的一条术语（全文或前 4 字）。
 * 为什么这样判：一条「理综做不完」的路径可以写出「标出卡壳时刻」「归类错误类型」这种完全自洽的阶段，
 * 但它从头到尾没有出现过任何一个物理实体——这种路径不是课，是自我复盘。
 * 反面样本（分布式课）三个阶段都点名了共识/多数派/任期/日志，判定通过。
 */
export function validateScopeBinding(
  parsed: unknown,
  scope: SubjectScope | null,
  options: { blocking?: boolean } = {},
) {
  if (!scope) return { valid: true as const };
  const parsedRecord = parsed as { milestones?: unknown } | null | undefined;
  const milestones = Array.isArray(parsedRecord?.milestones) ? parsedRecord.milestones : [];
  if (!milestones.length) return { valid: true as const };
  // 用短词（term）判命中：阶段标题写的是自然语言，不会逐字复述标签全称。
  const terms = scope.entries.map((entry) => entry.term).filter(Boolean);
  // 2026-12-18 真实新目标（飞机为什么能飞）暴露的误杀：提示词明确要求“coreConcept 只能从清单里选（可用 id）”，
  // 模型照做，给 m1/m3 绑了 force-analysis / newton-3；但这里此前只拿标题文本去匹配 term，不看 coreConcept。
  // 结果 3 阶段里只有 m2 的 goal 恰好写了“动量定理”，1/3 被判 SCOPE_UNBOUND，整条路径生成失败。
  // 绑定到范围条目 id（或该条目的 label/term）本身就是“落在范围内”的强证据，不应再要求标题重复同一词。
  const byId = new Set(scope.entries.map((entry) => entry.id));
  const byLabelOrTerm = new Set(scope.entries.flatMap((entry) => [entry.label, entry.term].filter(Boolean)));
  const namesEntity = (milestone: unknown) => {
    const entry = milestone as { title?: unknown; description?: unknown; goal?: unknown; coreConcept?: unknown } | null | undefined;
    const coreConcept = typeof entry?.coreConcept === 'string' ? entry.coreConcept.trim() : '';
    if (coreConcept && (byId.has(coreConcept) || byLabelOrTerm.has(coreConcept))) return true;
    const text = [String(entry?.title || ''), String(entry?.description || ''), String(entry?.goal || '')].join(' ');
    return terms.some((term) => text.includes(term));
  };
  const named = milestones.filter(namesEntity).length;
  // 半数以上阶段必须点名实体；一个都没有时一定失败
  const enough = named * 2 >= milestones.length;
  if (enough) return { valid: true as const };
  // 2026-12-19：LLM 输出不稳定；范围词命中是启发式，不能一刀切阻断整条路径生成。
  // 生成链路以 blocking:false 调用 → 只打 telemetry/warn；纯函数默认严格，供诊断与单测。
  if (options.blocking === false) {
    return { valid: true as const, flagged: true as const, failureReason: 'PATH_PLANNING_SCOPE_UNBOUND' };
  }
  return { valid: false as const, failureReason: 'PATH_PLANNING_SCOPE_UNBOUND' };
}

/** 导出以便回归测试（§3.19 P0①：learnerLearningContext 必须真正进入提示词） */
/**
 * 澄清契约投影（2026-11-24）：path-planning 的 prompt 载荷此前是白名单重建，
 * `clarification` 被静默裁掉，但 rationale 审计又要求引用 core/baseline/stopping
 * ——模型被要求引用一份自己看不到的契约（c02 两次 CLARIFICATION_RATIONALE_NOT_SATISFIED 的直接原因）。
 * 这里按契约结构显式投影，无值时不出现该键。
 */
export function buildPromptFriendlyClarification(clarification: unknown) {
  if (!clarification || typeof clarification !== 'object') return null;
  const source = clarification as Record<string, unknown>;
  const core: Record<string, unknown> = source.core && typeof source.core === 'object' ? source.core as Record<string, unknown> : {};
  const baseline: Record<string, unknown> = source.baseline && typeof source.baseline === 'object' ? source.baseline as Record<string, unknown> : {};
  const stopping: Record<string, unknown> = source.stopping && typeof source.stopping === 'object' ? source.stopping as Record<string, unknown> : {};
  const constraints: Record<string, unknown> | null = source.constraints && typeof source.constraints === 'object'
    ? source.constraints as Record<string, unknown>
    : null;
  return {
    core: {
      question: normalizePromptString(core.question),
      evidence: normalizePromptStringArray(core.evidence),
    },
    ...(normalizePromptString(source.motivation)
      ? { motivation: normalizePromptString(source.motivation) }
      : {}),
    ...(normalizePromptStringArray(source.painPoints).length > 0
      ? { painPoints: normalizePromptStringArray(source.painPoints) }
      : {}),
    baseline: {
      known: normalizePromptStringArray(baseline.known),
      unknown: normalizePromptStringArray(baseline.unknown),
      misconceptions: normalizePromptStringArray(baseline.misconceptions),
      evidence: normalizePromptStringArray(baseline.evidence),
    },
    stopping: {
      kind: normalizePromptString(stopping.kind),
      scope: normalizePromptString(stopping.scope),
      evidence: normalizePromptString(stopping.evidence),
      statement: normalizePromptString(stopping.statement),
    },
    ...(constraints
      ? {
          constraints: {
            ...(normalizePromptString(constraints.availableTime)
              ? { availableTime: normalizePromptString(constraints.availableTime) }
              : {}),
            timePerSessionMin: Number.isFinite(constraints.timePerSessionMin) ? constraints.timePerSessionMin : null,
            totalBudgetHours: Number.isFinite(constraints.totalBudgetHours) ? constraints.totalBudgetHours : null,
            deadline: normalizePromptString(constraints.deadline),
            environment: normalizePromptStringArray(constraints.environment),
          },
        }
      : {}),
    assumptions: normalizePromptStringArray(source.assumptions),
    blockingNeed: normalizePromptString(source.blockingNeed),
    unknowns: Array.isArray(source.unknowns)
      ? source.unknowns.map((item) => {
          const entry = item && typeof item === 'object'
            ? item as { id?: unknown; question?: unknown; planImpact?: unknown; discriminates?: unknown }
            : {};
          return {
            id: normalizePromptString(entry.id),
            question: normalizePromptString(entry.question),
            planImpact: normalizePromptString(entry.planImpact),
            discriminates: normalizePromptStringArray(entry.discriminates),
          };
        })
      : [],
  };
}

/**
 * 开放专题包边界声明 → 提示词友好投影（2026-12-07）。
 *
 * 只保留模型需要遵守的三项：专题名、适用对象、排除项。
 * `include` 不进提示词——它是给运营看的作用域说明，进提示词会诱导模型把范围当阶段清单
 * （与既有「资料目录不是课程目录」同一条教训）。
 */
export function buildPromptFriendlyTopicScope(scope: unknown) {
  if (!scope || typeof scope !== 'object') return null;
  const source = scope as Record<string, unknown>;
  const title = normalizePromptString(source.title);
  const exclude = normalizePromptStringArray(source.exclude);
  const audience = normalizePromptString(source.audience);
  if (!title && exclude.length === 0) return null;
  return {
    ...(title ? { title } : {}),
    ...(audience ? { audience } : {}),
    exclude,
  };
}

/**
 * 路径层资料投影的唯一入口：提示词与 materialRefs 逐字核对必须用同一份投影。
 *
 * 2026-12-13 修复：核对侧此前固定用默认 3 份档（`buildPromptFriendlyMaterials` 不传 limits），
 * 而提示词侧专题包已按 12 份投影 ⇒ 模型引用第 4–12 份资料时，quote 在 3 份里匹配不到，
 * 会被 `normalizeMaterialRefs` 静默丢弃。实测 10 份资料的专题包，路径只落下 1 份。
 */
export function resolvePathPromptMaterials(normalizedInput: unknown): PromptMaterial[] | null {
  const source = normalizedInput && typeof normalizedInput === 'object'
    ? normalizedInput as Record<string, unknown>
    : null;
  const rawMaterials = source?.resources && typeof source.resources === 'object'
    ? (source.resources as Record<string, unknown>).materials
    : undefined;
  return buildPromptFriendlyMaterials(
    rawMaterials,
    limitsForMaterialScope('path', hasTopicPackScope(source) ? 'topic' : 'default')
  );
}

export function buildPromptFriendlyNormalizedInput(normalizedInput: unknown) {
  if (!normalizedInput || typeof normalizedInput !== 'object') return null;
  const source = normalizedInput as Record<string, unknown>;
  const asRecord = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' ? value as Record<string, unknown> : {};

  const learnerProfile = asRecord(source.learnerProfile);
  const problemSpace = asRecord(source.problemSpace);
  const resources = asRecord(source.resources);
  const successCriteria = asRecord(source.successCriteria);
  const confirmedProposal = source.confirmedProposal && typeof source.confirmedProposal === 'object'
    ? source.confirmedProposal as Record<string, unknown>
    : null;
  const planningHints = source.planningHints && typeof source.planningHints === 'object'
    ? source.planningHints as Record<string, unknown>
    : null;
  const clarification = buildPromptFriendlyClarification(source.clarification);
  const pathTopologyHint = source.pathTopologyHint;
  const currentBaseline = asRecord(learnerProfile.currentBaseline);
  const entryState = learnerProfile.entryState;
  const intentType = normalizePromptString(learnerProfile.intentType);
  const skillNature = normalizePromptString(learnerProfile.skillNature);
  const platformJudgment = normalizePromptString(learnerProfile.platformJudgment);
  const targetDiscipline = normalizePromptString(learnerProfile.targetDiscipline);
  const applicationContext = normalizePromptString(learnerProfile.applicationContext);
  // 专题包资料按 12 份档位投影（无专题时与既有 3 份档位逐字段相同）。
  // 与 materialRefs 逐字核对共用同一入口，避免提示词看得到、核对侧却丢了。
  const materials = resolvePathPromptMaterials(source);
  const learnerLearningContext = buildLearningContextForPrompt(source.learnerLearningContext);
  const timeDimensions = source.timeDimensions && typeof source.timeDimensions === 'object'
    ? source.timeDimensions as Record<string, unknown>
    : null;
  const sessionsLengthMin = timeDimensions?.sessionsLengthMin;
  const deadlineDate = timeDimensions?.deadlineDate;
  const timeModelVersion = timeDimensions?.timeModelVersion;
  const understanding = source.understanding && typeof source.understanding === 'object'
    ? source.understanding as Record<string, unknown>
    : null;
  const adjustments = normalizePromptString(understanding?.adjustments);
  const schoolAnchor = source.schoolAnchor && typeof source.schoolAnchor === 'object'
    ? source.schoolAnchor as Record<string, unknown>
    : null;
  const topicScope = buildPromptFriendlyTopicScope(source.topicScope);
  return {
    normalizedInput: {
      version: normalizePromptString(source.version) || '1.0',
      // 拓扑强信号（2026-11-18 引入，2026-11-19 审计修复）：定帧层写在 normalizedInput 顶层，
      // 但本投影逐字段重建时漏了它 ⇒ 规则「pathTopologyHint 存在时必须采纳」永远拿不到输入。
      ...(pathTopologyHint === 'exam' || pathTopologyHint === 'exploratory'
        ? { pathTopologyHint }
        : {}),
      // 澄清契约：prompt 里的 rationale 规则必须以它为依据（2026-11-24 补投影）。
      ...(clarification ? { clarification } : {}),
      // 开放专题包边界（2026-12-07）：exclude 是硬底线，模型据此排除里程碑/任务主题。
      ...(topicScope ? { topicScope } : {}),
      learnerProfile: {
        surfaceGoal: normalizePromptString(learnerProfile.surfaceGoal),
        motivation: normalizePromptString(learnerProfile.motivation),
        urgency: normalizePromptString(learnerProfile.urgency),
        backgroundExperience: normalizePromptString(learnerProfile.backgroundExperience),
        painPoints: normalizePromptStringArray(learnerProfile.painPoints),
        learningSignal: normalizePromptString(learnerProfile.learningSignal),
        goalOrientation: normalizePromptString(learnerProfile.goalOrientation),
        constraintsAndBoundaries: normalizePromptStringArray(learnerProfile.constraintsAndBoundaries),
        suspectedPrerequisites: normalizePromptStringArray(learnerProfile.suspectedPrerequisites),
        currentBaseline: {
          level: normalizePromptString(currentBaseline.level),
          evidence: normalizePromptString(currentBaseline.evidence),
        },
        // 进入态/内容分型：定帧层已写入 learnerProfile，但本投影是逐字段白名单重建；
        // 不补进来则 path-planning 规则里的 entryState 永远读不到。无值时不出现键。
        ...(entryState === 'focused' || entryState === 'exploratory'
          ? { entryState }
          : {}),
        ...(intentType
          ? { intentType }
          : {}),
        // 技能性质 / 平台可判定性：定帧层早已把它们写在 learnerProfile 内
        // （path.coordinator.ts:403-430 生产、path-planning-hints.ts:1443-1459 透传），但本投影是
        // 逐字段白名单重建，与 schoolAnchor 同型地被静默裁掉 ⇒ path-planning 载荷里一次都不出现。
        // 无值时不出键（与定帧层同口径：判不出就按通用口径处理）。
        ...(skillNature
          ? { skillNature }
          : {}),
        ...(platformJudgment
          ? { platformJudgment }
          : {}),
        ...(targetDiscipline
          ? { targetDiscipline }
          : {}),
        ...(applicationContext
          ? { applicationContext }
          : {}),
      },
      problemSpace: {
        realProblem: normalizePromptString(problemSpace.realProblem),
        scenario: normalizePromptString(problemSpace.scenario),
        currentPainPoint: normalizePromptString(problemSpace.currentPainPoint),
      },
      resources: {
        // 时间降维（2026-11-24）：总可投入时长/周节奏不再进入生成提示词——用户自估总时长是
        // 规划谬误，且会诱导模型按小时容器注水。生成只认两条物理边界：单次坐姿上限与外部截止。
        timePerSession: normalizePromptString(resources.timePerSession),
        deadlineText: normalizePromptString(resources.deadlineText),
        // 绝对截止日（与 timeDimensions.deadlineDate 同源），供提示词直接读。
        deadlineDate: normalizePromptString(resources.deadlineDate),
        // 资料包（用户附件在前、联网采集在后）：**必须进提示词**，否则规则"路径必须长在资料上"
        // 永远拿不到资料（2026-09-22 实测：装配层送达了、投影层却把它裁掉 ⇒ 模型看不见）。
        // 无资料时不出现该键，冷启动行为不变。
        // 专题包（2026-12-07）：按 12 份档位投影，普通请求仍是既有 3 份档位。
        ...(materials
          ? { materials }
          : {}),
      },
      successCriteria: {
        observableResult: normalizePromptString(successCriteria.observableResult),
        acceptanceCheck: normalizePromptString(successCriteria.acceptanceCheck),
      },
      confirmedProposal: confirmedProposal ? {
        learningDirection: normalizePromptString(confirmedProposal.learningDirection),
        firstDeliverable: normalizePromptString(confirmedProposal.firstDeliverable),
        keyStages: normalizePromptStringArray(confirmedProposal.keyStages),
        outOfScope: normalizePromptStringArray(confirmedProposal.outOfScope),
      } : null,
      planningHints: planningHints ? {
        // 时间降维（2026-11-24）：以下字段仍由代码计算用于内部容量护栏，但**不再进入提示词**：
        // paceSignal / subtasksPerStageRange / maxWeeks / targetMilestones / targetSubtasksPerStage /
        // targetTotalHours / targetHoursPerMilestone / targetMinutesPerTask。
        // 模型只看内容体量档与自然阶段区间；课数/阶段数由认知闭环决定。
        scopeSize: planningHints.scopeSize === 'micro' || planningHints.scopeSize === 'small' || planningHints.scopeSize === 'medium' || planningHints.scopeSize === 'large'
          ? planningHints.scopeSize
          : null,
        milestoneRange: Array.isArray(planningHints.milestoneRange) ? planningHints.milestoneRange as unknown[] : null,
        conceptRange: Array.isArray(planningHints.conceptRange) ? planningHints.conceptRange as unknown[] : null,
        // 单次坐姿上限（物理盒）：只约束单节不要塞满，不参与阶段数/课数配额。
        subtaskMinutesRange: Array.isArray(planningHints.subtaskMinutesRange) ? planningHints.subtaskMinutesRange as unknown[] : null,
      } : null,
      prerequisiteCheckResults: Array.isArray(source.prerequisiteCheckResults)
        ? source.prerequisiteCheckResults.map((item) => {
            const entry = item && typeof item === 'object'
              ? item as { probeId?: unknown; targetConcept?: unknown; userAnswer?: unknown; isCorrect?: unknown }
              : {};
            return {
              probeId: normalizePromptString(entry.probeId),
              targetConcept: normalizePromptString(entry.targetConcept),
              userAnswer: normalizePromptString(entry.userAnswer),
              isCorrect: typeof entry.isCorrect === 'boolean' ? entry.isCorrect : undefined,
            };
          })
        : null,
      timeDimensions: timeDimensions
        ? {
            // 时间降维（2026-11-24）：只保留两条物理边界。旧时间字段（totalWeeks / estimatedHours /
            // sessionsPerWeek / totalSessions / calendarCapacityHours / scopeAnchorHours /
            // objectiveScopeHours）不再进入提示词，避免模型按小时容器配平。
            sessionsLengthMin: typeof sessionsLengthMin === 'number' && Number.isFinite(sessionsLengthMin) ? sessionsLengthMin : null,
            deadlineDate: typeof deadlineDate === 'string' ? deadlineDate : null,
            timeModelVersion: typeof timeModelVersion === 'number' && Number.isFinite(timeModelVersion) ? timeModelVersion : null,
          }
        : null,
      // 学习证据（规则 53 的唯一依据）：无学习历史时**不出现该键**，冷启动行为与原先完全一致
      ...(learnerLearningContext
        ? { learnerLearningContext }
        : {}),
      // 用户侧补充说明（「补充说明重新生成」）：core 规则明确要求消费
      // normalizedInput.understanding.adjustments，但本投影是逐字段白名单重建 ⇒ understanding 被静默丢。
      // 只透传这一个键（不平铺整个 understanding），保持白名单纪律。
      ...(adjustments
        ? { understanding: { adjustments } }
        : {}),
      // 校内锚（教材册次/考试范围/学校进度）：core 规则 37/47 明确以 normalizedInput.schoolAnchor 为依据
      // （阶段目标点明教材册次与单元、考试范围全集核对）。定帧层早已产出该键
      // （path-planning-hints.buildFramedNormalizedInput:1036），但本投影是逐字段白名单重建，
      // 白名单里没有它 ⇒ 决策层静默拿不到（阶段设计层能拿到，2026-10-17 实测）。
      // 无锚时不出现该键，冷启动行为不变。
      ...(schoolAnchor
        ? {
            schoolAnchor: {
              textbook: normalizePromptString(schoolAnchor.textbook),
              examScope: normalizePromptString(schoolAnchor.examScope),
              schoolPace: normalizePromptString(schoolAnchor.schoolPace),
            },
          }
        : {}),
    },
  };
}

/** 重调分区限长（token 预算）：反馈与原路径都是长文本，且会与学习者投影叠加。 */
export const REPLAN_FEEDBACK_MAX = 1200;
export const REPLAN_PREVIOUS_PLAN_MAX = 2400;

/**
 * 【被调整的原路径】渲染：只保留模型真正需要的结构信息（名称/摘要/核心概念/里程碑标题与目标），
 * 逐段限长。把旧路径 JSON 全量塞进载荷会挤掉本次生成的有效输入。
 */
export function renderPreviousPlanForPrompt(plan: unknown): string {
  if (!plan || typeof plan !== 'object') return '';
  const source = plan as Record<string, unknown>;
  const lines: string[] = [];

  const name = typeof source.name === 'string' && source.name.trim() ? source.name.trim() : null;
  if (name) lines.push(`- 原路径名：${name}`);
  const summary = typeof source.summary === 'string' && source.summary.trim() ? source.summary.trim() : null;
  if (summary) lines.push(`- 原路径摘要：${summary.slice(0, 300)}`);

  const core = source.cognitiveCore || source.cognitiveDesign;
  const coreRecord = core && typeof core === 'object' ? core as Record<string, unknown> : {};
  const coreConcepts = Array.isArray(coreRecord.coreConcepts)
    ? coreRecord.coreConcepts.map((c) => {
        const entry = c && typeof c === 'object' ? c as { name?: unknown } : {};
        return typeof entry.name === 'string' ? entry.name : '';
      }).filter(Boolean)
    : [];
  if (coreConcepts.length > 0) lines.push(`- 原核心概念：${coreConcepts.slice(0, 10).join('、')}`);

  // 路径大问题 / 答案骨架（P1）：重调时让模型看到上一版的锚，避免无声改写或丢失。
  const bigQuestion = typeof coreRecord.bigQuestion === 'string' && coreRecord.bigQuestion.trim()
    ? coreRecord.bigQuestion.trim()
    : null;
  if (bigQuestion) lines.push(`- 原路径大问题：${bigQuestion}`);
  const skeleton = Array.isArray(coreRecord.skeleton)
    ? coreRecord.skeleton
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean)
        .slice(0, 5)
    : [];
  if (skeleton.length > 0) {
    lines.push(`- 原答案骨架：\n${skeleton.map((item, index) => `  ${index + 1}. ${item}`).join('\n')}`);
  }

  const milestones = Array.isArray(source.milestones) ? source.milestones : [];
  if (milestones.length > 0) {
    const rendered = milestones.slice(0, 12).map((m, index: number) => {
      const entry = m && typeof m === 'object' ? m as { title?: unknown; name?: unknown; goal?: unknown } : {};
      const title = typeof entry.title === 'string' && entry.title.trim()
        ? entry.title.trim()
        : (typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : '(未命名阶段)');
      const goal = typeof entry.goal === 'string' && entry.goal.trim() ? ` — ${entry.goal.trim().slice(0, 120)}` : '';
      return `  ${index + 1}. ${title}${goal}`;
    });
    lines.push(`- 原里程碑（共 ${milestones.length} 个）：\n${rendered.join('\n')}`);
  }

  return lines.length > 0 ? lines.join('\n').slice(0, REPLAN_PREVIOUS_PLAN_MAX) : '';
}

/**
 * 重调分区渲染：模式/来源/冻结任务 + 【路径评审反馈】 + 【被调整的原路径】 + 学习者重调投影 + 重调要求。
 *
 * 评审反馈此前只被写进 replan 对象、**从不渲染**，也没有旧路径可对照 ⇒ 规则 #4「逐条修正评审反馈」
 * 完全失效，自动重规划退化成「同样输入的再次采样」（审计 P0 §1.3）。
 */
export function renderReplanSection(replan: unknown): string {
  if (!replan || typeof replan !== 'object') return '';
  const source = replan as Record<string, unknown>;

  const reviewerFeedback = typeof source.reviewerFeedback === 'string' && source.reviewerFeedback.trim()
    ? source.reviewerFeedback.trim().slice(0, REPLAN_FEEDBACK_MAX)
    : null;
  // 用户侧补充说明（「补充说明重新生成」route 写进 replan.reason）：core 规则要求与评审反馈同级消费，
  // 但此前从不渲染 ⇒ 用户可见功能实际无效（审计 P1 §2.2a）。
  const reason = typeof source.reason === 'string' && source.reason.trim()
    ? source.reason.trim().slice(0, REPLAN_FEEDBACK_MAX)
    : null;
  const previousPlan = renderPreviousPlanForPrompt(source.previousPlan);
  const freeze = Array.isArray(source.freezeCompletedTaskIds) && source.freezeCompletedTaskIds.length > 0
    ? source.freezeCompletedTaskIds.join('、')
    : '无';

  return `
【路径重调模式】
- 重调模式：${String(source.mode || 'overwrite')}
- 触发来源：${String(source.triggerSource || 'unknown')}
- 源路径 ID：${String(source.sourcePathId || 'unknown')}
- 冻结已完成任务：${freeze}
${reason ? `
【用户补充说明】（用户明确提出的调整要求，必须落实；与评审反馈冲突时以评审反馈为准）
${reason}
` : ''}${reviewerFeedback ? `
【路径评审反馈】（上一版被评审否决的具体结构缺陷，必须逐条修正）
${reviewerFeedback}
` : ''}${previousPlan ? `
【被调整的原路径】（这是被调整的上一版，不要从零重新采样）
${previousPlan}
` : ''}
【学习者重调投影】
${JSON.stringify(source.learnerReplanProjection || {}, null, 2)}

【重调要求】
1. 这是对现有学习路径的调整重调，不是从零忽略已有学习历史重新规划。
2. 必须显式参考学习者已稳定掌握、掌握不稳、持续吃力和前置缺口信息。
3. 不要围绕已稳定掌握内容重复铺设大量基础阶段。
4. 对掌握不稳和前置缺口内容，应通过补桥接阶段、补充任务、降低阶段跳跃度来处理。
5. 如果已完成任务被冻结，请把它们视为既有学习历史，不要简单复制同名任务来伪装重调。${reviewerFeedback ? `
6. 已提供【路径评审反馈】：必须逐条修正反馈中指出的结构缺陷，并在生成前自检中确认每条都已处理；不得无视反馈与原路径、按同样输入重新采样一遍。` : ''}`;
}


export interface PathOutput {
  id?: string;
  name: string;
  summary?: string;
  subject: string;
  totalMilestones: number;
  /** 学时/周数经 normalizeOutput 钳制：非法值置 null，由下游按 0 兜底（见 index.ts 的 clampHours/clampWeeks） */
  estimatedHours?: number | null;
  estimatedWeeks?: number | null;
  cognitiveCore?: {
    cognitiveDomain?: string;
    bigQuestion?: string;
    skeleton?: string[];
    coreConcepts?: Array<{
      id?: string;
      name?: string;
      role?: string;
      description?: string;
    }>;
  };
  cognitiveDesign?: {
    cognitiveDomain?: string;
    bigQuestion?: string;
    skeleton?: string[];
    coreConcepts?: Array<{
      id?: string;
      name?: string;
      role?: string;
      description?: string;
    }>;
  };
  _debug?: {
    rawModelOutput?: string;
    extractedJson?: string;
  };
  runtimeEnvelope?: ReturnType<typeof adaptToRuntimeEnvelope>;
  milestones: MilestoneOutput[];
}

export function validatePathPlanningOutput(
  parsed: unknown,
  /**
   * @deprecated 2026-12-09 层权责收口：阶段数不再按上游静态区间硬校验。
   * 仍接收该参数只为产出软提示（warnings），不参与 valid 判定。
   */
  expectedMilestones?: number | null,
  /**
   * @deprecated 同上：planningHints.milestoneRange 降级为给模型的软提示，
   * 代码层只保留全局 1..8 护栏（见 MILESTONE_COUNT_GLOBAL_RANGE）。
   */
  expectedMilestoneRange?: [number, number] | null,
  /**
   * @deprecated 同上：targetMilestones 不再作为精确数量契约。
   */
  forcedMilestones?: number | null
) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false as const, failureReason: 'PATH_PLANNING_OUTPUT_NOT_OBJECT' };
  }
  const source = parsed as Record<string, unknown>;

  if (typeof source.name !== 'string' || !source.name.trim()) {
    return { valid: false as const, failureReason: 'PATH_PLANNING_NAME_MISSING' };
  }

  const rawMilestones = source.milestones;
  if (!Array.isArray(rawMilestones) || rawMilestones.length === 0) {
    return { valid: false as const, failureReason: 'PATH_PLANNING_MILESTONES_MISSING' };
  }

  if (!source.cognitiveCore || typeof source.cognitiveCore !== 'object' || Array.isArray(source.cognitiveCore)) {
    return { valid: false as const, failureReason: 'PATH_PLANNING_COGNITIVE_CORE_MISSING' };
  }

  // 路径级总成果（2026-11-25）：教材/多单元路径的「走完会拿到」必须覆盖全部阶段，
  // 不能沿用目标确认时的近端 firstDeliverable（实测只写第一阶段或漏中间阶段）。
  if (source.topology === 'subject' && (typeof source.pathDeliverable !== 'string' || !source.pathDeliverable.trim())) {
    return { valid: false as const, failureReason: 'PATH_PLANNING_PATH_DELIVERABLE_MISSING' };
  }

  const cognitiveCore = source.cognitiveCore as Record<string, unknown>;
  const coreConcepts: Record<string, unknown>[] = Array.isArray(cognitiveCore.coreConcepts)
    ? cognitiveCore.coreConcepts.filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
    : [];
  // #171-3：coreConcepts 为空时，下面的 hub / 绑定 / 复用校验全部被跳过（模型可以只给一个空壳
  // cognitiveCore 就过门），落库层随后把每个阶段的 coreConcept 静默回退到 concept-1 ⇒ 全路径概念
  // 塌缩成一个。这里改硬错误：没有核心概念就没有可绑定的阶段概念。
  if (coreConcepts.length === 0) {
    return { valid: false as const, failureReason: 'PATH_PLANNING_COGNITIVE_CORE_EMPTY' };
  }
  {
    const hubCount = coreConcepts.filter((c) => c.role === 'hub').length;
    if (hubCount === 0) {
      return { valid: false as const, failureReason: 'PATH_PLANNING_HUB_CONCEPT_MISSING' };
    }
    if (hubCount > 1) {
      return { valid: false as const, failureReason: 'PATH_PLANNING_HUB_CONCEPT_MULTIPLE' };
    }
  }

  // 整条路径都是元认知（2026-10-20 实跑：理综「做不完」生成了一条 4 课全在讲「自检/清单/归类」的路径）。
  // 策略类目标合法，但阶段的核心概念必须落在学科实体上，否则整条路径没有一节课在教东西。
  const META_CONCEPT_MARKERS = /(元认知|自检|清单|挂起|复盘|策略|校准|漏判|误判|信号化|止损|转场|时间分配|答题节奏|分类判别|决策规则)/;
  {
    const concepts = coreConcepts.map((c) => String(c.name || c.description || '')).join(' ');
    // #171-3：coreConcept 现在强制绑 id（名字绑定已被拒）。阶段文本里挂的若是 id 而非概念名，
    // 必须回解成概念名才能判定「整条路径都是元认知」，否则 id 绑定会让这条守卫失效。
    const conceptNameById = new Map<string, string>();
    for (const c of coreConcepts) {
      if (typeof c.id === 'string' && c.id && typeof c.name === 'string' && c.name) {
        conceptNameById.set(c.id, c.name);
      }
    }
    const stages = Array.isArray(rawMilestones) ? rawMilestones : [];
    const metaStages = stages.filter((m) => {
      const entry = m && typeof m === 'object' ? m as Record<string, unknown> : {};
      const boundName = typeof entry.coreConcept === 'string' ? (conceptNameById.get(entry.coreConcept) || '') : '';
      const text = [entry.coreConcept || '', boundName, String(entry.title || ''), String(entry.goal || '')].join(' ');
      return META_CONCEPT_MARKERS.test(text);
    }).length;
    if (stages.length > 0 && metaStages * 2 >= stages.length && META_CONCEPT_MARKERS.test(concepts)) {
      // 2026-12-07：整条路径都是元认知的判定靠策略类词表猜语义（「复盘/清单/策略」在管理、
      // 护理、军事等学科是合法内容），线上只打遥测，不再判 invalid 触发重生成。
      logger.warn('[path-planning] 整条路径疑似元认知化（flagged-only，不重调）', {
        stages: stages.length,
        metaStages,
      });
      recordDegradation({
        source: 'skills/path-planning',
        faultCategory: 'PATH_SEMANTIC_GUARD_OBSERVED',
        severity: 'P3_NOTICE',
        impactedDimensions: ['path.metaOnly'],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: `metaStages=${metaStages}/${stages.length}`,
      });
    }
  }

  const conceptIds = new Set<string>();
  const conceptNameById = new Map<string, string>();
  let hubConceptId: string | null = null;
  for (const concept of coreConcepts) {
    if (typeof concept.id === 'string' && concept.id) {
      conceptIds.add(concept.id);
      if (typeof concept.name === 'string' && concept.name) conceptNameById.set(concept.id, concept.name);
    }
    if (concept.role === 'hub') hubConceptId = concept.id as string;
  }
  let hubReuseCount = 0;
  const milestonesArray = rawMilestones;
  // 拓扑策略：教材/多单元路径要求逐阶段换透镜（复用 hub 会把多章压成同一节课）；
  // 单作品/主线类拓扑允许 hub 回捞，不做此门。
  const topologyPolicy = resolvePathTopologyPolicy(source.topology);
  const stageLensSeen = new Map<string, number>();
  for (const milestone of milestonesArray) {
    if (!milestone || typeof milestone !== 'object') {
      return { valid: false as const, failureReason: 'PATH_PLANNING_MILESTONE_INVALID' };
    }
    const entry = milestone as Record<string, unknown>;
    if (entry.subtasks !== undefined || entry.acceptanceCriteria !== undefined) {
      return { valid: false as const, failureReason: 'PATH_PLANNING_LEGACY_TASK_FIELDS' };
    }
    // #171-3：只认已声明的概念 id。此前 `conceptNames.has(...)` 让 milestone 用概念「名字」写进
    // coreConcept 即可过校验，随后落库层把未命中 id 的阶段静默回退到 conceptIds[0]（concept-1），
    // 整条路径的概念塌缩成一个。名字绑定现在一律判未绑定。
    if (typeof entry.coreConcept === 'string' && entry.coreConcept
      && !conceptIds.has(entry.coreConcept)) {
      return { valid: false as const, failureReason: 'PATH_PLANNING_MILESTONE_CONCEPT_UNBOUND' };
    }
    // 拓扑策略要求透镜互异时：逐阶段核对（prompt「透镜互异」的代码化）。
    if (topologyPolicy.requiresUniqueStageLens && typeof entry.coreConcept === 'string' && entry.coreConcept) {
      if (stageLensSeen.has(entry.coreConcept)) {
        return {
          valid: false as const,
          failureReason: `PATH_PLANNING_DUPLICATE_LENS(concept=${entry.coreConcept}, stages=${stageLensSeen.get(entry.coreConcept)},${String(entry.stageNumber)})`,
        };
      }
      stageLensSeen.set(entry.coreConcept, Number(entry.stageNumber) || 0);
    }
    // hub 复用统计（rule 66：hub 必须被"非首阶段"milestone 显式复用，不含首阶段）
    const isFirstStage = entry.stageNumber === 1;
    if (!isFirstStage && hubConceptId && typeof entry.coreConcept === 'string') {
      const hubConcept = coreConcepts.find((c) => c.role === 'hub');
      if (hubConcept && (entry.coreConcept === hubConceptId
        || (hubConcept.name && entry.coreConcept === hubConcept.name))) {
        hubReuseCount += 1;
      }
    }
  }
  // hub 复用下限（CLT 回捞约束代码化）：milestone ≥3 时至少被 2 个非首阶段 milestone 复用，
  // milestone=2 时至少 1 个。实测历史合规率仅 ~13%（LLM 倾向每阶段挂新概念而非回捞 hub），
  // 直接阻断会打回 86% 路径破坏生产 → 当前为"警告级"审计：记录 warning 不阻断，积累数据后再决定收紧。
  const warnings: string[] = [];
  const hubRequired = milestonesArray.length >= 3 ? 2 : milestonesArray.length === 2 ? 1 : 0;
  if (topologyPolicy.requiresHubReuseInLaterStages && hubConceptId && hubRequired > 0 && hubReuseCount < hubRequired) {
    warnings.push(`PATH_PLANNING_HUB_REUSE_INSUFFICIENT(reused=${hubReuseCount}, required=${hubRequired})`);
  }

  // CLT 概念密度审计（rule 52 代码化，警告级）：
  // 每个 milestone 挂 1 个 coreConcept，因此"单阶段新概念 ≤3""相邻增量 ≤2"在单挂载
  // 结构下天然满足（每阶段只引入 1 个新概念）。真实风险在概念总量失控——整条路径的
  // 唯一概念数应落在 planningHints.conceptRange 附近，现在以 8 为外的硬上限做警告。
  const conceptRefs = milestonesArray
    .map((m) => {
      const entry = m && typeof m === 'object' ? m as Record<string, unknown> : {};
      return typeof entry.coreConcept === 'string' ? entry.coreConcept : '';
    })
    .filter((item): item is string => !!item);
  const uniqueConcepts = new Set(conceptRefs).size;
  if (uniqueConcepts > 8) {
    warnings.push(`PATH_PLANNING_CONCEPT_COUNT_HIGH(totalConcepts=${uniqueConcepts}, cap=8)`);
  }
  const stageNumbers = milestonesArray
    .map((m) => (m as { stageNumber?: unknown }).stageNumber)
    .filter((n): n is number => typeof n === 'number');
  if (stageNumbers.length === milestonesArray.length && stageNumbers.length > 0) {
    const contiguous = stageNumbers.every((n: number, i: number) => n === i + 1);
    if (!contiguous) {
      return { valid: false as const, failureReason: 'PATH_PLANNING_STAGE_NUMBER_GAP' };
    }
  }

  // 里程碑数量（2026-12-09 层权责收口）：
  // 「上游定范围、中游出首版、进课动态调」——阶段数由 cognitiveCore 与独立认知盲区自然收敛，
  // 上游的 milestoneRange / targetMilestones 只作**软提示**（写进 warnings 供复盘），
  // 不再触发整轮重试。代码层只保留全局 1..8 护栏防失控（空数组与 >8 已在上面拦过；
  // 这里显式保留常量，避免以后有人把 8 当成上游区间的一部分）。
  //
  // 为什么降级（2026-12-09 实证）：v31 下 22 次调用里 7 次重试，其中 6 次全是
  // PATH_PLANNING_MILESTONE_COUNT_OUT_OF_RANGE，而超限的 6 个 case 都是「[技能模块] +
  // 3-4 个 keyStages」——路径内容本身正确，被上游静态区间硬截断。硬压阶段数会降重试，
  // 但会把路径压扁失真；结构好坏交给 path-reviewer 审，不靠数量闸。
  const milestoneCount = milestonesArray.length;
  if (milestoneCount > MILESTONE_COUNT_HARD_CAP) {
    warnings.push(`PATH_PLANNING_MILESTONE_COUNT_ABOVE_HARD_CAP(count=${milestoneCount}, cap=${MILESTONE_COUNT_HARD_CAP})`);
  }
  const hintedCount: [number, number] | null = typeof forcedMilestones === 'number' && Number.isInteger(forcedMilestones) && forcedMilestones >= 1
    ? [forcedMilestones, forcedMilestones]
    : (Array.isArray(expectedMilestoneRange)
      && expectedMilestoneRange.length === 2
      && expectedMilestoneRange.every((n) => Number.isInteger(n))
        ? [expectedMilestoneRange[0], expectedMilestoneRange[1]]
        : (typeof expectedMilestones === 'number' && Number.isInteger(expectedMilestones) && expectedMilestones >= 1
            ? [expectedMilestones, expectedMilestones]
            : null));
  if (hintedCount) {
    const [lo, hi] = hintedCount;
    if (milestoneCount < lo || milestoneCount > hi) {
      warnings.push(`PATH_PLANNING_MILESTONE_COUNT_OUTSIDE_HINT(count=${milestoneCount}, hint=${lo}..${hi})`);
    }
  }

  const result: { valid: true; warnings?: string[] } = { valid: true as const };
  if (warnings.length > 0) result.warnings = warnings;
  return result;
}

/**
 * Path Agent 定义
 */
