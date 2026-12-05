/* eslint-disable @typescript-eslint/no-explicit-any -- 动态路径规划载荷校验与归一化 */
import type { AgentOutput, MilestoneOutput } from '../../agents/protocol';
import { adaptToRuntimeEnvelope } from '../../services/prompt-lab/envelope-adapter';
import { logger } from '../../utils/logger';
import { assessPlanningSourceHonesty } from '../../services/learning/generation/stage-subtask-quality';
import { resolvePathTopologyPolicy } from '../../services/learning/path-topology-policy';
import { auditMilestoneRationales, isClarificationEnforceEnabled } from '../../services/learning/goal-clarification-contract';
import { buildPromptFriendlyMaterials, type PromptMaterial } from '../../services/materials/material-prompt-projection';
import { assessMaterialRefCoverage } from '../../services/materials/material-ref-coverage.service';
import { normalizeMaterialRefs } from '../../services/materials/material-refs';
import { formatScopeForPrompt, measureScopeCoverage, type SubjectScope } from '../../services/learning/subject-scopes';

export function normalizePromptString(value: any): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Phase 3：MilestoneRationale 的重规划反馈。
 *
 * 生成后审计只能「判死」；放在 callPrompt 的 validateParsedOutput 里，模型能拿到
 * 具体缺口并重写一次（现有 retryStrategy.maxAttempts=2）。持久化前还有一道硬阻断，
 * 防止模型第二次仍不写 rationale 时把不可追溯的路径落成 active。
 */
export function readClarificationFromPathInput(input: any): unknown {
  return input?.metadata?.normalizedInput?.clarification
    ?? input?.metadata?.clarification
    ?? null;
}

export function readMilestonesForRationaleAudit(parsed: any): unknown[] {
  const plan = parsed?.path || parsed;
  return Array.isArray(plan?.milestones) ? plan.milestones : [];
}

export function normalizePromptStringArray(value: any): string[] {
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
export function buildLearningContextForPrompt(raw: any): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const labels = (value: any, limit: number): string[] =>
    (Array.isArray(value) ? value : [])
      .map((item) => normalizePromptString(item?.label || item?.conceptKey || item?.name || (typeof item === 'string' ? item : null)))
      .filter((item): item is string => !!item)
      .slice(0, limit);
  const confusions = (Array.isArray(raw.recurringConfusions) ? raw.recurringConfusions : [])
    .slice(0, 5)
    .map((item: any) => ({
      concept: normalizePromptString(item?.concept)?.slice(0, 40) || null,
      note: normalizePromptString(item?.note)?.slice(0, 60) || null,
      count: Number(item?.count) || 0,
    }))
    .filter((item: { concept: string | null }) => !!item.concept);

  return {
    hasLearningHistory: raw.hasLearningHistory === true,
    masteredConcepts: labels(raw.masteredConcepts, 8),
    fragileConcepts: labels(raw.fragileConcepts, 8),
    strugglingConcepts: labels(raw.strugglingConcepts, 8),
    blockedFoundations: labels(raw.blockedFoundations, 5),
    recurringConfusions: confusions,
    conceptLedgerSize: Number(raw.conceptLedgerSize) || 0,
    recommendedPacing: normalizePromptString(raw.recommendedPacing),
    recentTrend: normalizePromptString(raw.recentTrend),
    fatigueRisk: normalizePromptString(raw.fatigueRisk),
    paceMode: normalizePromptString(raw.paceMode),
    challengeLevelCap: normalizePromptString(raw.challengeLevelCap),
  };
}

/**
 * 契约容错归一：只修**可派生的不变量**与**字段名等价变体**，不做任何语义猜测。
 *   - `totalMilestones` 是 milestones.length 的派生量：模型漏填时补齐（不改语义）；
 *   - 概念描述字段名归一（模型偶发写成 understanding/desc）。
 * 实测（2026-09-22）：`fields contract violation: totalMilestones(missing-required)` 是生产失败之一。
 */
export function coercePathPlanningParsed(parsed: any, materials?: PromptMaterial[] | null) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
  const out: any = { ...parsed };
  if (!Number.isFinite(Number(out.totalMilestones)) && Array.isArray(out.milestones)) {
    out.totalMilestones = out.milestones.length;
  }
  // materialRefs：逐字核对（编造的引用在这里就被丢掉，不进下游）
  if (Array.isArray(out.milestones) && Array.isArray(materials) && materials.length) {
    out.milestones = out.milestones.map((milestone: any) => {
      if (!milestone || typeof milestone !== 'object') return milestone;
      const refs = normalizeMaterialRefs(milestone.materialRefs, materials);
      const next = { ...milestone };
      if (refs.length) next.materialRefs = refs;
      else delete next.materialRefs;
      return next;
    });
  }
  const core = out.cognitiveCore;
  if (core && typeof core === 'object' && !Array.isArray(core) && Array.isArray(core.coreConcepts)) {
    core.coreConcepts = core.coreConcepts.map((concept: any) => {
      if (!concept || typeof concept !== 'object') return concept;
      const description = typeof concept.description === 'string' && concept.description
        ? concept.description
        : (concept.understanding || concept.desc || '');
      return { ...concept, description };
    });
  }
  return out;
}

/**
 * 量级守恒硬执行（2026-09-28 P0，真实案例驱动）。
 *
 * 背景：模型系统性欠填学时——mastery-eng（每天 30min × 半年 = 90h）实际产出 37h，
 * 低于守恒下限 0.6×90=54h，且多数阶段低于每阶段锚 7h；提示词规则 30 的
 * 「连续多个阶段贴下限视为变相砍预算」被无视。与 9/27「收缩比 0.07-0.26」同根。
 *
 * 规则（确定性代码，不再信任模型自觉）：
 * - sum(milestone.estimatedHours) < 0.6×targetTotalHours → 按比例放大；
 * - sum > 1.8×targetTotalHours → 按比例缩小；
 * - 放大/缩小的上界受**结构容量**钳制：阶段数 × 每阶段任务上限（subtasksPerStageRange[1]）
 *   × 单课分钟上界（subtaskMinutesRange[1]，已按用户会话档校准）；
 * - 容量 < 0.6×预算 → 只放大到容量，`report.clampReason = 'capacity'` 留痕。
 *   **不再向用户拼「容量说明」**（2026-11-25 实跑）：那段文案把「坐学次数/阶段结构容量」
 *   这类内部口径印在路径摘要里，还会拿日历预算反过来责怪一份 4-5 小时就能学完的设计
 *   「装不下 12 小时」，并误称「其余主题另行安排」。用户侧只保留真实内容与路径级说明。
 *   取舍：欠填时仍可能被放大到容量（历史法考 56h 案例的兜底），但不写内部算术。
 *
 * 直接原地改写 milestone.estimatedHours（一位小数）；下游 stage-enrichment 按改写后的
 * 阶段学时逐阶段反推任务数，守恒由此传导为课数。
 */

/**
 * 守恒执行层的决策留痕（2026-09-29 I6-2）。
 *
 * 为什么需要：实审能判「norm 掉到带下」，判不了是 `enforceBudgetConservation`、
 * `clampStageTasksToHints` 还是结构容量上限压的——三者都会改学时/课数，且此前
 * report 只进日志（还只在有 gapNote 时打），路径落库后无从复核。
 * 现在本报告随 path-planning 输出落进 `aiPromptTemplate._generation.budgetConservation`。
 */

/**
 * 三层学时口径（2026-11-21，禁止混用）：
 * 1. **规划目标带**（本常量）：提示词让模型自检的 aim band，来自内容体量锚；
 *    不是对学习者的硬承诺，也不是代码判死的边界。
 * 2. **平台确定性校正容差**（PLATFORM_BUDGET_CORRECTION_BAND）：代码在落库前兜底
 *    放大/缩小的容差；只用于「模型明显欠填/超填」的确定性校正，不写成用户文案。
 * 3. **明确硬时间限制**：用户明说的总可投入时间或 deadline——这是硬约束，路径不得超出，
 *    也不得反向按日历容量铺满（见 path-planning-hints 的 objectiveScopeHours 口径）。
 */
export const PLANNING_TARGET_BAND = { min: 0.7, max: 1.2 } as const;
export const PLATFORM_BUDGET_CORRECTION_BAND = { min: 0.6, max: 1.8 } as const;

export interface BudgetConservationReport {
  target: number;
  before: number;
  after: number;
  capacitySum: number;
  scaled: boolean;
  /**
   * 夹的来源：capacity=结构容量顶住（装不下）；ceiling=1.8× 上限；floor=0.6× 下限；
   * perStageCap=单阶段容量上界夹（某阶段学时 > perStageCap 被压到上界）；
   * none=**未触发校正**（落带内）。
   * ⚠ 读法：`none` 不等于「容量够」。本字段只回答「谁动了学时」，容量是否装得下要看
   * hints.capacityDeficit（实测 1.3h 目标 / 1h 容量：缺口 25% 但 before 落带内 → none）。
   */
  clampReason: 'capacity' | 'ceiling' | 'floor' | 'perStageCap' | 'none';
  /** 每阶段容量上界（小时）= 每阶段任务上界 × 单任务分钟上界 / 60 */
  perStageCapHours: number;
  /** 逐阶段夹前→夹后（一位小数），用于核对「哪几个阶段被顶到容量」 */
  perStage: Array<{ stage: number; before: number; after: number }>;
}

export function enforceBudgetConservation(
  milestones: any,
  hints: any,
): { totalAfter: number; report: BudgetConservationReport | null } {
  const round1 = (v: number) => Math.round(v * 10) / 10;
  const noop = { totalAfter: 0, report: null as any };
  if (!Array.isArray(milestones) || milestones.length === 0) return noop;
  const target = Number(hints?.targetTotalHours);
  // 垃圾锚防护（2026-09-29 R4）：target < 2h 只对 1-2 阶段的「一节课」路径成立
  // （path-planning 规则 43：一次性操作 estimatedHours ≤ 1）。≥3 阶段却锚 <2h
  // = 周期/预算推导污染（实测 rw-exam-12 target=1h 把模型 70h 合规输出夹到 4.9h），
  // 此时按模型原样汇总，不执行守恒。
  const junkAnchor = Number.isFinite(target) && target > 0 && target < 2 && milestones.length >= 3;
  if (!Number.isFinite(target) || target <= 0 || junkAnchor) {
    // 无预算锚（或垃圾锚）：只汇总，不做校正（保持历史行为）
    const sum = milestones.reduce((acc: number, m: any) => acc + (Number(m?.estimatedHours) || 0), 0);
    return { totalAfter: round1(sum), report: null };
  }
  const perStageCap = ((Number(hints?.subtasksPerStageRange?.[1]) || 8) * (Number(hints?.subtaskMinutesRange?.[1]) || 60)) / 60;
  const n = milestones.length;
  const capacitySum = perStageCap * n;
  const stageAnchor = Math.min(Number(hints?.targetHoursPerMilestone) || target / n, perStageCap);
  // 缺失/非法学时先补到每阶段锚（不允许 0 学时阶段参与守恒）
  const hours = milestones.map((m: any) => {
    const v = Number(m?.estimatedHours);
    return Number.isFinite(v) && v > 0 ? v : Math.max(0.5, stageAnchor);
  });
  const before = hours.reduce((a: number, b: number) => a + b, 0);
  const floor = PLATFORM_BUDGET_CORRECTION_BAND.min * target;
  const ceiling = PLATFORM_BUDGET_CORRECTION_BAND.max * target;
  const effectiveCeiling = Math.min(ceiling, capacitySum);
  let clampReason: BudgetConservationReport['clampReason'] = 'none';
  // 放大用「按剩余空间比例」的迭代重分配：均匀因子会在部分阶段已顶容量时填不到 target
  // （实测 37h→56h 目标只到 49h，因为 7h 顶格阶段吃不了因子）。收缩用均匀因子即可。
  let work = [...hours];
  if (before < floor && effectiveCeiling > before) {
    const desired = Math.min(target, effectiveCeiling);
    for (let pass = 0; pass < 6; pass++) {
      const sum = work.reduce((a: number, b: number) => a + b, 0);
      if (sum >= desired - 0.05) break;
      const headroom = work.reduce((a: number, h: number) => a + Math.max(0, perStageCap - h), 0);
      if (headroom <= 0.01) break;
      const deficit = Math.min(desired - sum, headroom);
      work = work.map((h: number) => h + deficit * (Math.max(0, perStageCap - h) / headroom));
    }
  } else if (before > effectiveCeiling) {
    const factor = effectiveCeiling / before;
    work = work.map((h: number) => Math.max(0.5, h * factor));
  }
  // 夹的来源判定（先容量、后上下限）：容量顶住时，放大到不了 target、收缩也由容量决定，
  // 都归 'capacity'——否则会把「装不下」误记成「模型超填被 1.8× 压」。
  if (capacitySum < floor || (before > effectiveCeiling && capacitySum < ceiling)) {
    clampReason = 'capacity';
  } else if (before < floor && effectiveCeiling > before) {
    clampReason = 'floor';
  } else if (before > effectiveCeiling) {
    clampReason = 'ceiling';
  }
  const after = work.map((h: number) => round1(Math.max(0.5, Math.min(perStageCap, h))));
  // 逐阶段上界夹（上方 Math.min(perStageCap, h)）此前不计入 clampReason——实测
  // lp_1791817016486_mot0ov1：stage4 14h→12h 被夹、总量 60→58，clampReason 却是 'none'
  // （记账失真）。总量原因已有判定时保留（更强），仅在未触发时补记逐阶段夹。
  if (clampReason === 'none' && hours.some((h: number) => h > perStageCap + 0.05)) {
    clampReason = 'perStageCap';
  }
  milestones.forEach((m: any, i: number) => {
    if (m && typeof m === 'object') m.estimatedHours = after[i];
  });
  const totalAfter = round1(after.reduce((a: number, b: number) => a + b, 0));
  return {
    totalAfter,
    report: {
      target: round1(target),
      before: round1(before),
      after: totalAfter,
      capacitySum: round1(capacitySum),
      scaled: Math.abs(totalAfter - before) > 0.05,
      clampReason,
      perStageCapHours: round1(perStageCap),
      perStage: hours.map((h: number, i: number) => ({
        stage: i + 1,
        before: round1(h),
        after: after[i],
      })),
    },
  };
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
  + '"milestones":[{"stageNumber":1,"title":"…","description":"…","goal":"…","coreConcept":"concept-1"}],'
  + '"cognitiveCore":{"coreConcepts":[{"id":"concept-1","name":"…","role":"hub","description":"…"},'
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
export function validateScopeBinding(parsed: any, scope: SubjectScope | null) {
  if (!scope) return { valid: true as const };
  const milestones = Array.isArray(parsed?.milestones) ? parsed.milestones : [];
  if (!milestones.length) return { valid: true as const };
  // 用短词（term）判命中：阶段标题写的是自然语言，不会逐字复述标签全称
  const terms = scope.entries.map((entry) => entry.term).filter(Boolean);
  const namesEntity = (milestone: any) => {
    const text = [String(milestone?.title || ''), String(milestone?.description || ''), String(milestone?.goal || '')].join(' ');
    return terms.some((term) => text.includes(term));
  };
  const named = milestones.filter(namesEntity).length;
  // 半数以上阶段必须点名实体；一个都没有时一定失败
  const enough = named * 2 >= milestones.length;
  if (enough) return { valid: true as const };
  return { valid: false as const, failureReason: 'PATH_PLANNING_SCOPE_UNBOUND' };
}

/** 导出以便回归测试（§3.19 P0①：learnerLearningContext 必须真正进入提示词） */
/**
 * 澄清契约投影（2026-11-24）：path-planning 的 prompt 载荷此前是白名单重建，
 * `clarification` 被静默裁掉，但 rationale 审计又要求引用 core/baseline/stopping
 * ——模型被要求引用一份自己看不到的契约（c02 两次 CLARIFICATION_RATIONALE_NOT_SATISFIED 的直接原因）。
 * 这里按契约结构显式投影，无值时不出现该键。
 */
export function buildPromptFriendlyClarification(clarification: any) {
  if (!clarification || typeof clarification !== 'object') return null;
  const core = clarification.core && typeof clarification.core === 'object' ? clarification.core : {};
  const baseline = clarification.baseline && typeof clarification.baseline === 'object' ? clarification.baseline : {};
  const stopping = clarification.stopping && typeof clarification.stopping === 'object' ? clarification.stopping : {};
  const constraints = clarification.constraints && typeof clarification.constraints === 'object' ? clarification.constraints : null;
  return {
    core: {
      question: normalizePromptString(core.question),
      evidence: normalizePromptStringArray(core.evidence),
    },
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
            timePerSessionMin: Number.isFinite(constraints.timePerSessionMin) ? constraints.timePerSessionMin : null,
            totalBudgetHours: Number.isFinite(constraints.totalBudgetHours) ? constraints.totalBudgetHours : null,
            deadline: normalizePromptString(constraints.deadline),
            environment: normalizePromptStringArray(constraints.environment),
          },
        }
      : {}),
    assumptions: normalizePromptStringArray(clarification.assumptions),
    blockingNeed: normalizePromptString(clarification.blockingNeed),
    unknowns: Array.isArray(clarification.unknowns)
      ? clarification.unknowns.map((item: any) => ({
          id: normalizePromptString(item?.id),
          question: normalizePromptString(item?.question),
          planImpact: normalizePromptString(item?.planImpact),
          discriminates: normalizePromptStringArray(item?.discriminates),
        }))
      : [],
  };
}

export function buildPromptFriendlyNormalizedInput(normalizedInput: any) {
  if (!normalizedInput || typeof normalizedInput !== 'object') return null;

  const learnerProfile = normalizedInput.learnerProfile && typeof normalizedInput.learnerProfile === 'object'
    ? normalizedInput.learnerProfile
    : {};
  const problemSpace = normalizedInput.problemSpace && typeof normalizedInput.problemSpace === 'object'
    ? normalizedInput.problemSpace
    : {};
  const resources = normalizedInput.resources && typeof normalizedInput.resources === 'object'
    ? normalizedInput.resources
    : {};
  const successCriteria = normalizedInput.successCriteria && typeof normalizedInput.successCriteria === 'object'
    ? normalizedInput.successCriteria
    : {};
  const confirmedProposal = normalizedInput.confirmedProposal && typeof normalizedInput.confirmedProposal === 'object'
    ? normalizedInput.confirmedProposal
    : null;
  const planningHints = normalizedInput.planningHints && typeof normalizedInput.planningHints === 'object'
    ? normalizedInput.planningHints
    : null;
  const clarification = buildPromptFriendlyClarification(normalizedInput.clarification);
  return {
    normalizedInput: {
      version: normalizePromptString(normalizedInput.version) || '1.0',
      // 拓扑强信号（2026-11-18 引入，2026-11-19 审计修复）：定帧层写在 normalizedInput 顶层，
      // 但本投影逐字段重建时漏了它 ⇒ 规则「pathTopologyHint 存在时必须采纳」永远拿不到输入。
      ...(normalizedInput.pathTopologyHint === 'exam' || normalizedInput.pathTopologyHint === 'exploratory'
        ? { pathTopologyHint: normalizedInput.pathTopologyHint }
        : {}),
      // 澄清契约：prompt 里的 rationale 规则必须以它为依据（2026-11-24 补投影）。
      ...(clarification ? { clarification } : {}),
      learnerProfile: {
        surfaceGoal: normalizePromptString(learnerProfile.surfaceGoal),
        motivation: normalizePromptString(learnerProfile.motivation),
        urgency: normalizePromptString(learnerProfile.urgency),
        backgroundExperience: normalizePromptString(learnerProfile.backgroundExperience),
        painPoints: normalizePromptStringArray(learnerProfile.painPoints),
        learningSignal: normalizePromptString(learnerProfile.learningSignal),
        goalOrientation: normalizePromptString(learnerProfile.goalOrientation),
        constraintsAndBoundaries: normalizePromptStringArray(learnerProfile.constraintsAndBoundaries),
        currentBaseline: {
          level: normalizePromptString(learnerProfile.currentBaseline?.level),
          evidence: normalizePromptString(learnerProfile.currentBaseline?.evidence),
        },
        // 进入态/内容分型：定帧层已写入 learnerProfile，但本投影是逐字段白名单重建；
        // 不补进来则 path-planning 规则里的 entryState 永远读不到。无值时不出现键。
        ...(learnerProfile.entryState === 'focused' || learnerProfile.entryState === 'exploratory'
          ? { entryState: learnerProfile.entryState }
          : {}),
        ...(normalizePromptString(learnerProfile.intentType)
          ? { intentType: normalizePromptString(learnerProfile.intentType) }
          : {}),
        // 技能性质 / 平台可判定性：定帧层早已把它们写在 learnerProfile 内
        // （path.coordinator.ts:403-430 生产、path-planning-hints.ts:1443-1459 透传），但本投影是
        // 逐字段白名单重建，与 schoolAnchor 同型地被静默裁掉 ⇒ path-planning 载荷里一次都不出现。
        // 无值时不出键（与定帧层同口径：判不出就按通用口径处理）。
        ...(normalizePromptString(learnerProfile.skillNature)
          ? { skillNature: normalizePromptString(learnerProfile.skillNature) }
          : {}),
        ...(normalizePromptString(learnerProfile.platformJudgment)
          ? { platformJudgment: normalizePromptString(learnerProfile.platformJudgment) }
          : {}),
        ...(normalizePromptString(learnerProfile.targetDiscipline)
          ? { targetDiscipline: normalizePromptString(learnerProfile.targetDiscipline) }
          : {}),
        ...(normalizePromptString(learnerProfile.applicationContext)
          ? { applicationContext: normalizePromptString(learnerProfile.applicationContext) }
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
        ...(buildPromptFriendlyMaterials(resources.materials)
          ? { materials: buildPromptFriendlyMaterials(resources.materials) }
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
        milestoneRange: Array.isArray(planningHints.milestoneRange) ? planningHints.milestoneRange : null,
        conceptRange: Array.isArray(planningHints.conceptRange) ? planningHints.conceptRange : null,
        // 单次坐姿上限（物理盒）：只约束单节不要塞满，不参与阶段数/课数配额。
        subtaskMinutesRange: Array.isArray(planningHints.subtaskMinutesRange) ? planningHints.subtaskMinutesRange : null,
      } : null,
      prerequisiteCheckResults: Array.isArray(normalizedInput.prerequisiteCheckResults)
        ? normalizedInput.prerequisiteCheckResults.map((item: any) => ({
            probeId: normalizePromptString(item?.probeId),
            targetConcept: normalizePromptString(item?.targetConcept),
            userAnswer: normalizePromptString(item?.userAnswer),
            isCorrect: typeof item?.isCorrect === 'boolean' ? item.isCorrect : undefined,
          }))
        : null,
      timeDimensions: normalizedInput.timeDimensions && typeof normalizedInput.timeDimensions === 'object'
        ? {
            // 时间降维（2026-11-24）：只保留两条物理边界。旧时间字段（totalWeeks / estimatedHours /
            // sessionsPerWeek / totalSessions / calendarCapacityHours / scopeAnchorHours /
            // objectiveScopeHours）不再进入提示词，避免模型按小时容器配平。
            sessionsLengthMin: Number.isFinite(normalizedInput.timeDimensions.sessionsLengthMin) ? normalizedInput.timeDimensions.sessionsLengthMin : null,
            deadlineDate: typeof normalizedInput.timeDimensions.deadlineDate === 'string' ? normalizedInput.timeDimensions.deadlineDate : null,
            timeModelVersion: Number.isFinite(normalizedInput.timeDimensions.timeModelVersion) ? normalizedInput.timeDimensions.timeModelVersion : null,
          }
        : null,
      // 学习证据（规则 53 的唯一依据）：无学习历史时**不出现该键**，冷启动行为与原先完全一致
      ...(buildLearningContextForPrompt(normalizedInput.learnerLearningContext)
        ? { learnerLearningContext: buildLearningContextForPrompt(normalizedInput.learnerLearningContext) }
        : {}),
      // 用户侧补充说明（「补充说明重新生成」）：core 规则明确要求消费
      // normalizedInput.understanding.adjustments，但本投影是逐字段白名单重建 ⇒ understanding 被静默丢。
      // 只透传这一个键（不平铺整个 understanding），保持白名单纪律。
      ...(normalizePromptString(normalizedInput.understanding?.adjustments)
        ? { understanding: { adjustments: normalizePromptString(normalizedInput.understanding?.adjustments) } }
        : {}),
      // 校内锚（教材册次/考试范围/学校进度）：core 规则 37/47 明确以 normalizedInput.schoolAnchor 为依据
      // （阶段目标点明教材册次与单元、考试范围全集核对）。定帧层早已产出该键
      // （path-planning-hints.buildFramedNormalizedInput:1036），但本投影是逐字段白名单重建，
      // 白名单里没有它 ⇒ 决策层静默拿不到（阶段设计层能拿到，2026-10-17 实测）。
      // 无锚时不出现该键，冷启动行为不变。
      ...(normalizedInput.schoolAnchor && typeof normalizedInput.schoolAnchor === 'object'
        ? {
            schoolAnchor: {
              textbook: normalizePromptString(normalizedInput.schoolAnchor.textbook),
              examScope: normalizePromptString(normalizedInput.schoolAnchor.examScope),
              schoolPace: normalizePromptString(normalizedInput.schoolAnchor.schoolPace),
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
export function renderPreviousPlanForPrompt(plan: any): string {
  if (!plan || typeof plan !== 'object') return '';
  const lines: string[] = [];

  const name = typeof plan.name === 'string' && plan.name.trim() ? plan.name.trim() : null;
  if (name) lines.push(`- 原路径名：${name}`);
  const summary = typeof plan.summary === 'string' && plan.summary.trim() ? plan.summary.trim() : null;
  if (summary) lines.push(`- 原路径摘要：${summary.slice(0, 300)}`);

  const core = plan.cognitiveCore || plan.cognitiveDesign;
  const coreConcepts = Array.isArray(core?.coreConcepts)
    ? core.coreConcepts.map((c: any) => (typeof c?.name === 'string' ? c.name : '')).filter(Boolean)
    : [];
  if (coreConcepts.length > 0) lines.push(`- 原核心概念：${coreConcepts.slice(0, 10).join('、')}`);

  const milestones = Array.isArray(plan.milestones) ? plan.milestones : [];
  if (milestones.length > 0) {
    const rendered = milestones.slice(0, 12).map((m: any, index: number) => {
      const title = typeof m?.title === 'string' && m.title.trim()
        ? m.title.trim()
        : (typeof m?.name === 'string' && m.name.trim() ? m.name.trim() : '(未命名阶段)');
      const goal = typeof m?.goal === 'string' && m.goal.trim() ? ` — ${m.goal.trim().slice(0, 120)}` : '';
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
export function renderReplanSection(replan: any): string {
  if (!replan || typeof replan !== 'object') return '';

  const reviewerFeedback = typeof replan.reviewerFeedback === 'string' && replan.reviewerFeedback.trim()
    ? replan.reviewerFeedback.trim().slice(0, REPLAN_FEEDBACK_MAX)
    : null;
  // 用户侧补充说明（「补充说明重新生成」route 写进 replan.reason）：core 规则要求与评审反馈同级消费，
  // 但此前从不渲染 ⇒ 用户可见功能实际无效（审计 P1 §2.2a）。
  const reason = typeof replan.reason === 'string' && replan.reason.trim()
    ? replan.reason.trim().slice(0, REPLAN_FEEDBACK_MAX)
    : null;
  const previousPlan = renderPreviousPlanForPrompt(replan.previousPlan);
  const freeze = Array.isArray(replan.freezeCompletedTaskIds) && replan.freezeCompletedTaskIds.length > 0
    ? replan.freezeCompletedTaskIds.join('、')
    : '无';

  return `
【路径重调模式】
- 重调模式：${replan.mode || 'overwrite'}
- 触发来源：${replan.triggerSource || 'unknown'}
- 源路径 ID：${replan.sourcePathId || 'unknown'}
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
${JSON.stringify(replan.learnerReplanProjection || {}, null, 2)}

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
    coreConcepts?: Array<{
      id?: string;
      name?: string;
      role?: string;
      description?: string;
    }>;
  };
  cognitiveDesign?: {
    cognitiveDomain?: string;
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
  parsed: any,
  expectedMilestones?: number | null,
  expectedMilestoneRange?: [number, number] | null,
  /**
   * planningHints.targetMilestones 的强制值（2026-10-29 提示词口径对齐）：
   * 存在时它优先于 milestoneRange——否则 prompt 说「强制」而 validator 按区间放行，
   * 模型会稳定输出区间内的数（实测 target=2/range=[4,6] → 模型出 4，校验通过）。
   */
  forcedMilestones?: number | null
) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false as const, failureReason: 'PATH_PLANNING_OUTPUT_NOT_OBJECT' };
  }

  if (typeof parsed.name !== 'string' || !parsed.name.trim()) {
    return { valid: false as const, failureReason: 'PATH_PLANNING_NAME_MISSING' };
  }

  if (!Array.isArray(parsed.milestones) || parsed.milestones.length === 0) {
    return { valid: false as const, failureReason: 'PATH_PLANNING_MILESTONES_MISSING' };
  }

  if (!parsed.cognitiveCore || typeof parsed.cognitiveCore !== 'object' || Array.isArray(parsed.cognitiveCore)) {
    return { valid: false as const, failureReason: 'PATH_PLANNING_COGNITIVE_CORE_MISSING' };
  }

  // 路径级总成果（2026-11-25）：教材/多单元路径的「走完会拿到」必须覆盖全部阶段，
  // 不能沿用目标确认时的近端 firstDeliverable（实测只写第一阶段或漏中间阶段）。
  if (parsed?.topology === 'subject' && (typeof parsed.pathDeliverable !== 'string' || !parsed.pathDeliverable.trim())) {
    return { valid: false as const, failureReason: 'PATH_PLANNING_PATH_DELIVERABLE_MISSING' };
  }

  const coreConcepts = Array.isArray(parsed.cognitiveCore.coreConcepts)
    ? parsed.cognitiveCore.coreConcepts.filter((c: any) => c && typeof c === 'object')
    : [];
  // #171-3：coreConcepts 为空时，下面的 hub / 绑定 / 复用校验全部被跳过（模型可以只给一个空壳
  // cognitiveCore 就过门），落库层随后把每个阶段的 coreConcept 静默回退到 concept-1 ⇒ 全路径概念
  // 塌缩成一个。这里改硬错误：没有核心概念就没有可绑定的阶段概念。
  if (coreConcepts.length === 0) {
    return { valid: false as const, failureReason: 'PATH_PLANNING_COGNITIVE_CORE_EMPTY' };
  }
  {
    const hubCount = coreConcepts.filter((c: any) => c.role === 'hub').length;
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
    const concepts = coreConcepts.map((c: any) => String(c?.name || c?.description || '')).join(' ');
    // #171-3：coreConcept 现在强制绑 id（名字绑定已被拒）。阶段文本里挂的若是 id 而非概念名，
    // 必须回解成概念名才能判定「整条路径都是元认知」，否则 id 绑定会让这条守卫失效。
    const conceptNameById = new Map<string, string>();
    for (const c of coreConcepts) {
      if (typeof c?.id === 'string' && c.id && typeof c?.name === 'string' && c.name) {
        conceptNameById.set(c.id, c.name);
      }
    }
    const stages = Array.isArray(parsed.milestones) ? parsed.milestones : [];
    const metaStages = stages.filter((m: any) => {
      const boundName = typeof m?.coreConcept === 'string' ? (conceptNameById.get(m.coreConcept) || '') : '';
      const text = [m?.coreConcept || '', boundName, String(m?.title || ''), String(m?.goal || '')].join(' ');
      return META_CONCEPT_MARKERS.test(text);
    }).length;
    if (stages.length > 0 && metaStages * 2 >= stages.length && META_CONCEPT_MARKERS.test(concepts)) {
      return { valid: false as const, failureReason: 'PATH_PLANNING_META_ONLY_PATH' };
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
    if (concept.role === 'hub') hubConceptId = concept.id;
  }
  let hubReuseCount = 0;
  const milestonesArray = parsed.milestones;
  // 拓扑策略：教材/多单元路径要求逐阶段换透镜（复用 hub 会把多章压成同一节课）；
  // 单作品/主线类拓扑允许 hub 回捞，不做此门。
  const topologyPolicy = resolvePathTopologyPolicy(parsed?.topology);
  const stageLensSeen = new Map<string, number>();
  for (const milestone of milestonesArray) {
    if (!milestone || typeof milestone !== 'object') {
      return { valid: false as const, failureReason: 'PATH_PLANNING_MILESTONE_INVALID' };
    }
    if (milestone.subtasks !== undefined || milestone.acceptanceCriteria !== undefined) {
      return { valid: false as const, failureReason: 'PATH_PLANNING_LEGACY_TASK_FIELDS' };
    }
    // #171-3：只认已声明的概念 id。此前 `conceptNames.has(...)` 让 milestone 用概念「名字」写进
    // coreConcept 即可过校验，随后落库层把未命中 id 的阶段静默回退到 conceptIds[0]（concept-1），
    // 整条路径的概念塌缩成一个。名字绑定现在一律判未绑定。
    if (typeof milestone.coreConcept === 'string' && milestone.coreConcept
      && !conceptIds.has(milestone.coreConcept)) {
      return { valid: false as const, failureReason: 'PATH_PLANNING_MILESTONE_CONCEPT_UNBOUND' };
    }
    // 拓扑策略要求透镜互异时：逐阶段核对（prompt「透镜互异」的代码化）。
    if (topologyPolicy.requiresUniqueStageLens && typeof milestone.coreConcept === 'string' && milestone.coreConcept) {
      if (stageLensSeen.has(milestone.coreConcept)) {
        return {
          valid: false as const,
          failureReason: `PATH_PLANNING_DUPLICATE_LENS(concept=${milestone.coreConcept}, stages=${stageLensSeen.get(milestone.coreConcept)},${milestone.stageNumber})`,
        };
      }
      stageLensSeen.set(milestone.coreConcept, Number(milestone.stageNumber) || 0);
    }
    // hub 复用统计（rule 66：hub 必须被"非首阶段"milestone 显式复用，不含首阶段）
    const isFirstStage = milestone.stageNumber === 1;
    if (!isFirstStage && hubConceptId && typeof milestone.coreConcept === 'string') {
      const hubConcept = coreConcepts.find((c: any) => c.role === 'hub');
      if (hubConcept && (milestone.coreConcept === hubConceptId
        || (hubConcept.name && milestone.coreConcept === hubConcept.name))) {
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
    .map((m: any) => (typeof m?.coreConcept === 'string' ? m.coreConcept : ''))
    .filter(Boolean);
  const uniqueConcepts = new Set(conceptRefs).size;
  if (uniqueConcepts > 8) {
    warnings.push(`PATH_PLANNING_CONCEPT_COUNT_HIGH(totalConcepts=${uniqueConcepts}, cap=8)`);
  }
  const stageNumbers = parsed.milestones.map((m: any) => m && m.stageNumber).filter((n: any) => typeof n === 'number');
  if (stageNumbers.length === parsed.milestones.length && stageNumbers.length > 0) {
    const contiguous = stageNumbers.every((n: number, i: number) => n === i + 1);
    if (!contiguous) {
      return { valid: false as const, failureReason: 'PATH_PLANNING_STAGE_NUMBER_GAP' };
    }
  }

  // 里程碑数量：targetMilestones 是**强制值**（与 prompt 规则 46 同口径）；
  // 它缺失时才用区间（数量由 LLM 在区间内决定），再无区间则退回精确校验。
  const milestoneCount = parsed.milestones.length;
  const forcedCount = typeof forcedMilestones === 'number' && Number.isInteger(forcedMilestones) && forcedMilestones >= 1
    ? forcedMilestones
    : null;
  if (forcedCount !== null) {
    if (milestoneCount !== forcedCount) {
      return {
        valid: false as const,
        failureReason: `PATH_PLANNING_MILESTONE_COUNT_MISMATCH(expected=${forcedCount}, got=${milestoneCount})`,
      };
    }
  } else if (Array.isArray(expectedMilestoneRange) && expectedMilestoneRange.length === 2) {
    const [lo, hi] = expectedMilestoneRange;
    if (Number.isInteger(lo) && Number.isInteger(hi) && (milestoneCount < lo || milestoneCount > hi)) {
      return {
        valid: false as const,
        failureReason: `PATH_PLANNING_MILESTONE_COUNT_OUT_OF_RANGE(expected=${lo}..${hi}, got=${milestoneCount})`,
      };
    }
  } else if (typeof expectedMilestones === 'number' && Number.isInteger(expectedMilestones) && expectedMilestones >= 1) {
    if (milestoneCount !== expectedMilestones) {
      return {
        valid: false as const,
        failureReason: `PATH_PLANNING_MILESTONE_COUNT_MISMATCH(expected=${expectedMilestones}, got=${milestoneCount})`,
      };
    }
  }

  const result: { valid: true; warnings?: string[] } = { valid: true as const };
  if (warnings.length > 0) result.warnings = warnings;
  return result;
}

/**
 * Path Agent 定义
 */
