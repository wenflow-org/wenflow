/* eslint-disable @typescript-eslint/no-explicit-any */
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { conceptRegistryService } from './concept-registry.service';
import { conceptGraphService } from './concept-graph.service';
// 注册表口径的归一化（比本文件的本地 normalizeConceptKey 更强：还去引号/冒号从句/尾部标点）。
// 查别名表必须用它，否则会 miss——本文件那个本地版只做 trim+空白压缩。
import { isKtGhostTrace } from '../memory/kt-ghost';
import { resolveMasteryScore } from './concept-mastery';
import { normalizeConceptKey as normalizeConceptKeyCanonical } from '../memory/concept-key';
import type {
  LearnerBackgroundConceptLedgerItem,
  LearnerGlobalBackgroundKnowledge,
  LearnerConceptState,
  LearnerKnowledgeMemory,
  LearnerPathKnowledgeMemory,
  LearnerRecentEvidence,
  LearnerRecurringConfusion,
  LearnerTaskMastery,
  LearnerTransferSignal,
} from '../../agents/profile-learner-model-agent/types';

import {
  type BuildInput,
  type ConceptSignal,
  STRUGGLING_MASTERY_THRESHOLD,
  RECURRING_CONFUSION_MIN_COUNT,
  SEVERE_STRUGGLING_MASTERY_THRESHOLD,
  PREREQUISITE_GAP_MASTERY_THRESHOLD,
  FRAGILE_MIN_EXTRACTIONS,
  FRAGILE_STALE_DAYS,
  CONSUMED_EVIDENCE_TYPES,
  parseJsonSafe,
  clamp,
  isRealConceptKey,
  normalizeConceptKey,
  buildUpstreamPrerequisiteGaps,
  parseLearningObjectives,
  dedupe,
  conceptIdentityKey,
  groupItemsByConceptIdentity,
  signalFromProgress,
  signalFromKnowledgeState,
  resolveEvaluationSignal,
} from './learner-knowledge-memory.helpers';
export * from './learner-knowledge-memory.helpers';

interface SynthesisTask {
  id: string;
  title: string;
  status: string;
  order: number;
  linkedConceptName?: string | null;
  coreConcept?: string | null;
  learningObjectives?: string | null;
  conceptId?: string | null;
}

interface SynthesisMilestone {
  id: string;
  stageNumber: number;
  title: string;
  goal?: string | null;
  status: string;
  subtasks: SynthesisTask[];
}

interface SynthesisPath {
  id: string;
  title?: string | null;
  name?: string | null;
  deadline?: Date | string | null;
  createdAt?: Date | string | null;
  milestones: SynthesisMilestone[];
}

interface ConceptStateRow {
  state: LearnerConceptState;
  allSignals: ConceptSignal[];
  isGhost: boolean;
}

interface LearnerKnowledgeMemorySynthesisParams {
  recentEvidence: LearnerRecentEvidence[];
  pathConfusions: LearnerRecurringConfusion[];
  input: BuildInput;
  path: SynthesisPath | null;
  resolvedPath: SynthesisPath | null;
  conceptStateRows: ConceptStateRow[];
  conceptSignals: Map<string, ConceptSignal[]>;
  traceNow: number;
  allTasks: Array<{ milestone: SynthesisMilestone; task: SynthesisTask }>;
  ledgerEvidenceCount: (keys: Iterable<string>) => number;
  struggleCountByKey: Map<string, number>;
  enrichedLedger: LearnerBackgroundConceptLedgerItem[];
  enrichedConfusions: LearnerRecurringConfusion[];
  enrichedTransferSignals: LearnerTransferSignal[];
  enrichedBlockedFoundations: string[];
  enrichedReusableFoundations: string[];
  enrichedKnowledgeStateSummary?: string;
  pathReusableFoundations: string[];
  pathBlockedFoundations: string[];
  [key: string]: unknown;
}

export async function buildLearnerKnowledgeMemorySynthesis(params: LearnerKnowledgeMemorySynthesisParams): Promise<LearnerKnowledgeMemory> {
  const {
    input,
    path,
    resolvedPath,
    conceptStateRows,
    conceptSignals,
    traceNow,
    allTasks,
    recentEvidence,
    ledgerEvidenceCount,
    struggleCountByKey,
    enrichedLedger,
    enrichedConfusions,
    enrichedTransferSignals,
    enrichedBlockedFoundations,
    enrichedReusableFoundations,
    enrichedKnowledgeStateSummary,
    pathReusableFoundations,
    pathBlockedFoundations,
    pathConfusions,
  } = params;
    // #195（复核补修）：幽灵概念（仅由 LLM 摘要支撑、无结构化接触证据）不对外暴露 state——
    // globalConceptStates / conceptStates 均剔除，故 taskMastery 倒排、globalSignals 名单、
    // 确定性概念台账都不会再出现它们（task 级 confidence 也因此不再把幽灵计入）。
    const globalConceptStates: LearnerConceptState[] = conceptStateRows
      .filter((row) => !row.isGhost)
      .map((row) => row.state);
    // 当前路径视图：本路径产出的信号 + 用户级痕迹（pathId 缺省）参与过的概念；
    // 只在其它路径出现过的概念不进 currentPath（不影响 taskMastery / 前置缺口）。
    const conceptStates: LearnerConceptState[] = conceptStateRows
      .filter((row) => !row.isGhost && row.allSignals.some((signal) => signal.pathId === undefined || signal.pathId === path?.id))
      .map((row) => row.state);

    // #195（复核补修）：幽灵名此前会经 currentPath.recentEvidence[].conceptKeys 漏出（摘要证据
    // 条目原样携带 knowledgeItems 名），等于绕过上面 state 的过滤。按同一幽灵名单剔除：事件条目
    // 本身保留（它确实发生过），只去掉幽灵概念名。归一化口径与 conceptKey 一致。
    const ghostConceptKeys = new Set(
      conceptStateRows.filter((row) => row.isGhost).map((row) => row.state.conceptKey)
    );
    const stripGhostConceptKeys = (conceptKeys: string[]): string[] =>
      conceptKeys.filter((key) => {
        const normalized = normalizeConceptKey(key);
        return !normalized || !ghostConceptKeys.has(normalized);
      });

    // 概念身份补齐（只读）：来源不含痕迹的信号（会话知识/摘要/任务标签）没有 conceptId，
    // 用注册表按归一化键解析一次（`createIfMissing:false` —— **读侧绝不创建概念**）。
    // 解析失败/未命中一律留 undefined，读侧各处「conceptId 优先，空则回落 conceptKey」。
    // 身份补齐跑在用户级集合上（globalConceptStates 是 conceptStates 的超集），
    // 路径子集共享同一批 state 对象，补一次两边都生效。
    const missingIdentity = globalConceptStates.filter((state) => !state.conceptId).map((state) => state.label || state.conceptKey);
    if (missingIdentity.length > 0) {
      try {
        const resolved = await conceptRegistryService.resolveMany(input.userId, missingIdentity, { createIfMissing: false });
        if (resolved.size > 0) {
          for (const state of globalConceptStates) {
            if (state.conceptId) continue;
            state.conceptId = resolved.get(normalizeConceptKeyCanonical(state.label || state.conceptKey)) ?? undefined;
          }
        }
      } catch (error) {
        logger.warn('[learner-knowledge] 概念身份补齐失败（只读，best-effort）', {
          userId: input.userId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // 任务→概念倒排索引（一次预构建）：taskMastery 旧口径对每个任务全量扫描 conceptStates
    // （O(任务数×概念数×includes)），现在按 taskId / conceptKey 两次 Map 命中完成匹配。
    const conceptsByTaskId = new Map<string, LearnerConceptState[]>();
    const conceptStateByKey = new Map<string, LearnerConceptState>();
    for (const concept of conceptStates) {
      conceptStateByKey.set(concept.conceptKey, concept);
      for (const taskId of concept.relatedTaskIds) {
        const list = conceptsByTaskId.get(taskId);
        if (list) list.push(concept);
        else conceptsByTaskId.set(taskId, [concept]);
      }
    }

    const taskMastery: LearnerTaskMastery[] = allTasks.map(({ milestone, task }) => {
      const objectiveConcepts = parseLearningObjectives(task.learningObjectives);
      const conceptCandidates = dedupe(
        [task.linkedConceptName || task.coreConcept, ...objectiveConcepts].filter(isRealConceptKey)
      );

      const matched = new Map<string, LearnerConceptState>();
      for (const concept of conceptsByTaskId.get(task.id) ?? []) matched.set(concept.conceptKey, concept);
      for (const key of conceptCandidates) {
        const concept = conceptStateByKey.get(key);
        if (concept) matched.set(concept.conceptKey, concept);
      }
      const matchingConcepts = Array.from(matched.values());

      const avgScore = matchingConcepts.length > 0
        ? clamp(matchingConcepts.reduce((sum, concept) => sum + concept.masteryScore, 0) / matchingConcepts.length, 0, 1)
        : task.status === 'completed'
          ? 0.5
          : task.status === 'in_progress'
            ? 0.3
            : 0.1;

      const hasFragile = matchingConcepts.some((concept) => concept.stability === 'fragile');
      const hasStable = matchingConcepts.some((concept) => concept.stability === 'stable');
      const hasDeveloping = matchingConcepts.some((concept) => concept.stability === 'developing');

      const masteryState: 'unknown' | 'learning' | 'developing' | 'stable' | 'fragile' = task.status === 'completed'
        ? hasFragile
          ? 'fragile'
          : hasStable
            ? 'stable'
            : hasDeveloping
              ? 'developing'
              : 'developing'
        : task.status === 'in_progress'
          ? 'learning'
          : 'unknown';

      return {
        taskId: task.id,
        milestoneId: milestone.id,
        title: task.title,
        status: task.status as 'todo' | 'in_progress' | 'completed',
        masteryState,
        confidence: avgScore,
        lastEvidenceAt: matchingConcepts.reduce<string | undefined>((latest, concept) => {
          const seenAt = concept.lastSeenAt;
          return seenAt && (!latest || seenAt > latest) ? seenAt : latest;
        }, undefined),
      };
    });

    const milestoneProgress = (path?.milestones ?? []).map((milestone) => {
      const tasks = taskMastery.filter((task) => task.milestoneId === milestone.id);
      const completedTasks = tasks.filter((task) => task.status === 'completed').length;
      const fragileCount = tasks.filter((task) => task.masteryState === 'fragile').length;
      const stableCount = tasks.filter((task) => task.masteryState === 'stable').length;

      const masteryState: 'unknown' | 'partial' | 'stable' | 'at-risk' = tasks.length === 0
        ? 'unknown'
        : fragileCount > 0
          ? 'at-risk'
          : stableCount >= Math.max(1, Math.ceil(tasks.length / 2))
            ? 'stable'
            : completedTasks > 0
              ? 'partial'
              : 'unknown';

      return {
        milestoneId: milestone.id,
        stageNumber: milestone.stageNumber,
        title: milestone.title,
        goal: milestone.goal,
        totalTasks: tasks.length,
        completedTasks,
        masteryState,
      };
    });

    const currentMilestone = path
      ? path.milestones.find((milestone) => milestone.id === input.milestoneId)
        || path.milestones.find((milestone) => milestone.subtasks.some((task) => task.id === input.taskId))
        || path.milestones.find((milestone) => milestone.status === 'active')
        || path.milestones[0]
      : undefined;

    const currentTask = currentMilestone?.subtasks.find((task) => task.id === input.taskId);
    const currentTaskOrder = currentTask && currentMilestone
      ? currentMilestone.subtasks.findIndex((task) => task.id === currentTask.id) + 1
      : undefined;

    const completedPrerequisiteTasks = allTasks
      .filter(({ milestone, task }) => {
        if (!input.taskId) return task.status === 'completed';
        if (!currentMilestone) return task.status === 'completed';
        if (milestone.stageNumber < currentMilestone.stageNumber) return task.status === 'completed';
        if (milestone.id === currentMilestone.id && currentTask && task.order < currentTask.order) return task.status === 'completed';
        return false;
      })
      .map(({ task }) => task.title)
      .slice(-5);

    // #93：globalSignals 是用户级视角（跨路径并集），不用 currentPath 子集。
    // #172-2 一致性过滤：mastered 与 fragile / blocked 名单必须互斥。确定性与模型蒸馏是两套
    // 独立来源，同一概念身份可能被一侧判「已掌握」、另一侧判「高风险/阻塞」。已掌握是更强的正面
    // 结论，这里在名单组装处统一排除（conceptId 优先、归一化名字兜底），避免下游路径规划同时看到
    // 「可复用地基」与「阻塞地基」自相矛盾。台账行本身仍按 #156 的「最新证据取胜」口径保留。
    const masteredConcepts = globalConceptStates
      .filter((concept) => concept.stability === 'stable' || concept.status === 'mastered')
      .map((concept) => concept.label);
    const masteredConceptIds = new Set(
      globalConceptStates
        .filter((concept) => concept.stability === 'stable' || concept.status === 'mastered')
        .map((concept) => concept.conceptId)
        .filter((id): id is string => !!id),
    );
    const masteredRefKeys = new Set<string>(
      masteredConcepts.map((label) => normalizeConceptKey(label)).filter(Boolean) as string[],
    );
    /** 名单项/台账行以名字或概念键引用概念时，判断该身份是否已被判为 mastered。 */
    const isMasteredRef = (ref: string | null | undefined, conceptId?: string | null): boolean => {
      if (conceptId && masteredConceptIds.has(conceptId)) return true;
      const normalized = normalizeConceptKey(ref);
      return !!normalized && masteredRefKeys.has(normalized);
    };
    const fragileConcepts = globalConceptStates
      .filter((concept) => concept.stability === 'fragile' || concept.status === 'review')
      .filter((concept) => !isMasteredRef(concept.label, concept.conceptId))
      .map((concept) => concept.label);
    // 卡点两档（2026-10-15 P0-2 F3/F4）：<0.55 = 卡点（名单/文案用）；<0.3 = 高严重度卡点
    //（加速/压缩这类"减法"动作的判据用——刚学完的概念天然 <0.55，只挡真没学会的）。
    const strugglingConcepts = globalConceptStates
      .filter((concept) => concept.status === 'learning' && concept.masteryScore < STRUGGLING_MASTERY_THRESHOLD)
      .map((concept) => concept.label);
    const severeStrugglingConcepts = globalConceptStates
      .filter((concept) => concept.status === 'learning' && concept.masteryScore < SEVERE_STRUGGLING_MASTERY_THRESHOLD)
      .map((concept) => concept.label);

    const currentTaskConcepts = currentTask
      ? dedupe(
          [
            currentTask.linkedConceptName || currentTask.coreConcept,
            ...parseLearningObjectives(currentTask.learningObjectives),
          ].filter(isRealConceptKey)
        )
      : [];

    // 前置缺口（L3 接入，语义修正）：
    // 旧口径算的是"**当前概念自己**没掌握"，那不是缺口——缺口是"**当前任务依赖的上游前置**没掌握"。
    // 新口径：当前任务的 canonical → 沿 prerequisite 边向上游闭包 → 取其中未掌握者。
    // **图缺失/无上游时回落旧口径**，保证未回填路径行为与改造前逐字一致。
    const graphGaps = path
      ? await buildUpstreamPrerequisiteGaps({
          userId: input.userId,
          pathId: path.id,
          currentTask: currentTask ?? null,
          conceptStates,
        })
      : [];
    const prerequisiteGaps = graphGaps.length > 0
      ? graphGaps
      : currentTaskConcepts
        .map((conceptKey) => conceptStates.find((concept) => concept.conceptKey === conceptKey || concept.label === conceptKey))
        // 只认「接触过且证据为负」的概念。反例（2026-09-29 全库实测 242/242 完课建议恒为
        // priority=high + resequence 的根因之一）：
        //   - 任务概念标签signal 会给**每个任务**（含 todo）推一条 score=0.1/status=pending 的记录，
        //     于是"这课还没上"被当成"前置没掌握"，缺口恒非空；
        //   - 上游结构里 `!state` 也曾被算缺口，等于"没见过"=没掌握。
        // status==='pending' 表示没有任何接触证据（无会话、无痕迹、无完成记录），那不是缺口，是没开始。
        .filter((concept) => concept && concept.status !== 'pending'
          && (concept.stability === 'fragile' || concept.status === 'review' || concept.masteryScore < PREREQUISITE_GAP_MASTERY_THRESHOLD))
        .slice(0, 4)
        .map((concept) => ({
          conceptKey: concept?.conceptKey || 'unknown',
          label: concept?.label || '未识别知识点',
          reason: '当前任务依赖该知识点，但历史证据显示掌握仍不稳定或掌握度偏低。',
          severity: concept?.stability === 'fragile' ? 'high' as const : 'medium' as const,
          source: 'fallback' as const,
        }));

    const currentPath: LearnerPathKnowledgeMemory | undefined = path
      ? {
          learningPathId: path.id,
          pathTitle: path.title || path.name || '未命名路径',
          pathSummary: null,
          // P1.6 落后触发器的时间判据输入：外部截止（L1 硬锚）与路径起点（时间进度分母）。
          // 无 deadline 的路径 deadline=null，判据整体不启用（行为与原先一致）。
          deadline: path.deadline ? new Date(path.deadline).toISOString() : null,
          startedAt: path.createdAt ? new Date(path.createdAt).toISOString() : null,
          progress: {
            totalMilestones: path.milestones.length,
            completedMilestones: milestoneProgress.filter((milestone) => milestone.completedTasks === milestone.totalTasks && milestone.totalTasks > 0).length,
            totalTasks: taskMastery.length,
            completedTasks: taskMastery.filter((task) => task.status === 'completed').length,
          },
          currentPosition: {
            milestoneId: currentMilestone?.id || '',
            stageNumber: currentMilestone?.stageNumber || 1,
            milestoneTitle: currentMilestone?.title || '当前阶段',
            milestoneGoal: currentMilestone?.goal,
            taskId: currentTask?.id,
            taskTitle: currentTask?.title,
            taskOrder: currentTaskOrder || 1,
            totalTasksInMilestone: currentMilestone?.subtasks.length || 0,
            completedTasksInMilestone: currentMilestone?.subtasks.filter((task) => task.status === 'completed').length || 0,
          },
          milestoneProgress,
          taskMastery,
          conceptStates,
          prerequisiteGaps,
          recentEvidence: Array.from(new Map(
            recentEvidence
              .map((item) => ({ ...item, conceptKeys: stripGhostConceptKeys(item.conceptKeys) }))
              .sort((a, b) => new Date(b.happenedAt).getTime() - new Date(a.happenedAt).getTime())
              .map((item) => [`${item.type}:${item.sessionId || item.taskId || item.happenedAt}`, item])
          ).values()).slice(0, 20),
        }
      : undefined;

    // 概念 → 出现过的路径（globalBackground 是用户级台账，sourcePaths 必须如实跨路径）。
    const pathIdsByConceptKey = new Map<string, string[]>();
    for (const [conceptKey, signals] of conceptSignals.entries()) {
      pathIdsByConceptKey.set(
        conceptKey,
        dedupe(signals.map((signal) => signal.pathId).filter(Boolean) as string[]),
      );
    }

    const deterministicConceptLedger: LearnerBackgroundConceptLedgerItem[] = globalConceptStates
      .map((concept) => {
        // #172-2：familiarity 与 misconceptionRisk 必须同源（都只认 stability），否则同一行会出现
        // 「understood + misconceptionRisk=high」（issue 实测 136 条投影中 116 条）。
        // stable→stable / developing|fragile→practiced / 其它→seen；risk: fragile→high / developing→medium。
        const familiarity: LearnerBackgroundConceptLedgerItem['familiarity'] = concept.stability === 'stable'
          ? 'stable'
          : concept.stability === 'developing' || concept.stability === 'fragile'
            ? 'practiced'
            : 'seen';
        // 迁移就绪三档是**工程启发式映射**，不是标准化测量（2026-11-09 核查）：学习科学里没有
        // 「可迁移/待巩固/不宜迁移」的公认分类，对外应理解为「就绪度粗分」而非效度已验的测量。
        const transferReadiness: LearnerBackgroundConceptLedgerItem['transferReadiness'] = concept.stability === 'stable'
          ? 'high'
          : concept.stability === 'developing'
            ? 'medium'
            : 'low';
        const misconceptionRisk: LearnerBackgroundConceptLedgerItem['misconceptionRisk'] = concept.stability === 'fragile'
          ? 'high'
          : concept.stability === 'developing'
            ? 'medium'
            : 'low';
        // 证据计数走倒排索引（label 与 conceptKey 命中的下标并集去重，等价于旧的
        // globalRecentEvidence.filter(item => conceptKeys.includes(label) || includes(key)).length）；
        // 2026-11-09 起并入蒸馏/对话提取证据行（只有蒸馏证据的概念不再恒显 ev=0）。
        const evidenceCount = ledgerEvidenceCount([concept.label, concept.conceptKey]);
        return {
          conceptKey: concept.conceptKey,
          label: concept.label,
          familiarity,
          transferReadiness,
          misconceptionRisk,
          /* 数值掌握度（2026-11-09 补）：三档 familiarity 看不出「0.9 掉到 0.35」的退化。
             `concept.masteryScore` 已由 resolveMasteryScore 按业务时间取最新信号算出（见上游
             #195），此处只是把它带出去，不再另算一份口径。 */
          masteryScore: clamp(concept.masteryScore, 0, 1),
          firstSeenAt: concept.lastSeenAt,
          lastSeenAt: concept.lastSeenAt,
          sourcePaths: pathIdsByConceptKey.get(concept.conceptKey)?.length
            ? pathIdsByConceptKey.get(concept.conceptKey) as string[]
            : path ? [path.id] : [],
          sourceTasks: concept.relatedTaskIds,
          evidenceCount,
        };
      });
    // issue #156：此处旧实现 `.slice(0, 40)` 在**合并前**截断确定性台账，模型独有概念只能吃
    // 60 条里剩余的 20 个额度，且排序是任务插入序而非证据新旧。改为不截断，交给合并后的
    // 「按 lastSeenAt 排序 + slice(0,60)」（见下方 conceptLedger），口径统一为「越新越优先」。

    // #172-3：单次困惑不是「反复困惑」。旧口径用 `|| 1` 把 0/1 次兜底成 1，凭空造出「多次」；
    // 现只保留真实出现 >= RECURRING_CONFUSION_MIN_COUNT 次的概念，count 取真实值。
    //
    // 计数源（复核补修）：两条通道有重叠——会话知识看板既进 conceptSignals，也经 pushEvidence
    // 进 globalRecentEvidence；且同一 canonical 的不同写法（概念丙/概念丁）必须合起来算一次反复。
    // 故按**概念身份**聚合 conceptSignals 的 fragile/review 条数，与证据侧 struggle 次数取 max
    // （不是相加，避免同一件事数两遍）。仍是「≥2 次才叫反复、1 次不生成」，只去掉 `|| 1` 兜底。
    const identityOfRow = (row: { state: { conceptId?: string; conceptKey: string; label: string } }): string =>
      row.state.conceptId ?? row.state.conceptKey ?? row.state.label;
    const confusionCountByIdentity = new Map<string, number>();
    const identityByLabel = new Map<string, string>();
    for (const row of conceptStateRows) {
      const identity = identityOfRow(row);
      identityByLabel.set(row.state.label, identity);
      identityByLabel.set(row.state.conceptKey, identity);
      const confusionSignals = row.allSignals.filter(
        (signal) => signal.stability === 'fragile' || signal.status === 'review'
      );
      if (confusionSignals.length === 0) continue;
      confusionCountByIdentity.set(identity, (confusionCountByIdentity.get(identity) ?? 0) + confusionSignals.length);
    }
    const deterministicConfusions: LearnerRecurringConfusion[] = fragileConcepts
      .map((label) => ({
        label,
        // 两通道有重叠（会话看板同进 conceptSignals 与 globalRecentEvidence），故取 max 而非相加或单选：
        // ① 概念信号侧（痕迹 + 看板）条数，② 证据行 struggle 次数；哪个更能代表「真实发生了几次」取哪个。
        count: Math.max(
          confusionCountByIdentity.get(identityByLabel.get(label) ?? label) ?? 0,
          struggleCountByKey.get(label) ?? 0,
        ),
      }))
      .filter(({ count }) => count >= RECURRING_CONFUSION_MIN_COUNT)
      .slice(0, 12)
      .map(({ label, count }) => ({
        conceptKey: label,
        label,
        pattern: '近期多次出现 review / fragile 信号，后续新目标与新路径中应视为不稳定前置。',
        confidence: 0.7,
        count,
        lastSeenAt: globalConceptStates.find((concept) => concept.label === label)?.lastSeenAt,
      }));

    const deterministicTransferSignals: LearnerTransferSignal[] = deterministicConceptLedger
      .filter((concept) => concept.transferReadiness !== 'low')
      .slice(0, 20)
      .map((concept) => ({
        conceptKey: concept.conceptKey,
        label: concept.label,
        readiness: concept.transferReadiness,
        confidence: concept.transferReadiness === 'high' ? 0.8 : 0.6,
        lastSeenAt: concept.lastSeenAt,
      }));

    // 概念身份反查表（只读、精确等值）：台账行 → 注册表 conceptId。
    // 确定性行由 **globalConceptStates** 派生（2026-10-24 修正：旧实现从路径子集 conceptStates
    // 建表，而台账行来自全局超集——只在其它路径出现过的概念即使已解析出 conceptId 也查不到
    // 身份，conceptId 优先归并静默退化为名字键），反查表必须从同一超集构建；
    // 模型行（learner_evidence payload）不带身份 → undefined = 未挂靠 → 聚合退回名字键（旧行为）。
    const conceptIdByLedgerKey = new Map<string, string>();
    for (const state of globalConceptStates) {
      if (!state.conceptId) continue;
      if (!conceptIdByLedgerKey.has(state.conceptKey)) conceptIdByLedgerKey.set(state.conceptKey, state.conceptId);
      if (state.label && !conceptIdByLedgerKey.has(state.label)) conceptIdByLedgerKey.set(state.label, state.conceptId);
    }
    const identityOfLedgerItem = (item: { conceptKey?: string | null; label?: string | null }): string | undefined =>
      (item?.conceptKey ? conceptIdByLedgerKey.get(item.conceptKey) : undefined)
      ?? (item?.label ? conceptIdByLedgerKey.get(item.label) : undefined);

    // 台账聚合：conceptId 优先归并（同一 canonical 的痕迹键/任务标签键收敛为一行），名字键兜底
    const seenMs = (value?: string): number | null => {
      if (!value) return null;
      const ms = new Date(value).getTime();
      return Number.isFinite(ms) ? ms : null;
    };
    const ledgerMap = new Map<string, LearnerBackgroundConceptLedgerItem>();
    // issue #156（复核补修）：`familiarity/transferReadiness/misconceptionRisk` 必须由**证据时间最新**
    // 的那一行决定，而不是数组位置。旧合并体把 deterministicConceptLedger 恒排在前、模型行恒在后 →
    // 模型行无条件覆盖确定性行，于是「更新的 session knowledgeState / memory_trace」反被「更旧的
    // 模型蒸馏行」改写（新课 mastered→stable 被旧课 seen 覆盖，lastSeenAt 却取新课 → 自相矛盾）。
    // 组内按 lastSeenAt 选赢家（无任何时间戳时退回数组末位 = 既有「模型行优先」口径），
    // firstSeenAt 取最早、lastSeenAt 取最晚；比较的 lastSeenAt 全部是**业务时间**（确定性行=
    // session.endTime/trace.lastSeenAt、模型行=所属会话 endTime），同源可比较，不含墙钟。
    // label/conceptKey 仍走原有身份归并口径（P1-16 契约：
    // 合并后保留模型 slug 键），集合字段两侧求并、evidenceCount 取大。
    const enrichedLedgerAsc = [...enrichedLedger].sort(
      (a, b) => (seenMs(a.lastSeenAt) ?? Number.NEGATIVE_INFINITY) - (seenMs(b.lastSeenAt) ?? Number.NEGATIVE_INFINITY),
    );
    for (const [key, group] of groupItemsByConceptIdentity<LearnerBackgroundConceptLedgerItem>(
      [...deterministicConceptLedger, ...enrichedLedgerAsc],
      identityOfLedgerItem,
    )) {
      let merged = group[0];
      let firstSeenAt = group[0].firstSeenAt;
      let lastSeenAt = group[0].lastSeenAt;
      for (let i = 1; i < group.length; i += 1) {
        const item = group[i];
        merged = {
          ...merged,
          ...item,
          sourcePaths: dedupe([...(merged.sourcePaths || []), ...(item.sourcePaths || [])]),
          sourceTasks: dedupe([...(merged.sourceTasks || []), ...(item.sourceTasks || [])]),
          // evidenceCount 不在此合并：组内所有行归并完后由下方的可复算计数统一覆盖
          // （旧口径 Math.max 会让模型自报值抬高读数）。
        };
        const curFirst = seenMs(firstSeenAt);
        const itemFirst = seenMs(item.firstSeenAt);
        if (itemFirst !== null && (curFirst === null || itemFirst < curFirst)) firstSeenAt = item.firstSeenAt;
        const curLast = seenMs(lastSeenAt);
        const itemLast = seenMs(item.lastSeenAt);
        if (itemLast !== null && (curLast === null || itemLast > curLast)) lastSeenAt = item.lastSeenAt;
      }
      // 赢家：时间戳最大者；并列取数组靠后者（保持「无时间戳时模型行优先」的既有口径）。
      let winner = group[group.length - 1];
      for (const item of group) {
        const winnerLast = seenMs(winner.lastSeenAt);
        const itemLast = seenMs(item.lastSeenAt);
        if (itemLast !== null && (winnerLast === null || itemLast >= winnerLast)) winner = item;
      }
      // 证据条数**只认可复算值**（2026-11-09 运营字段真值核查）：
      // 模型自报的 evidenceCount 在提示词里只有一个结构占位（`"evidenceCount": 0`），
      // 没有任何计数规则；实测同一输入连跑 3 次对同一概念给出 3/2/17，且旧合并口径
      // `Math.max(确定性, 模型)` 让它只能抬高、不能压低。改为：把组内所有身份键
      // （slug / 中文 label）在证据倒排索引里的命中行求并集，用**真实证据行数**覆盖。
      // 模型独有概念（输入里没有对应证据行）因此得 0——没有可核对证据就是 0。
      const groupKeys = new Set<string>();
      for (const item of group) {
        if (item.conceptKey) groupKeys.add(item.conceptKey);
        if (item.label) groupKeys.add(item.label);
      }
      merged = {
        ...merged,
        familiarity: winner.familiarity ?? merged.familiarity,
        transferReadiness: winner.transferReadiness ?? merged.transferReadiness,
        misconceptionRisk: winner.misconceptionRisk ?? merged.misconceptionRisk,
        evidenceCount: ledgerEvidenceCount(groupKeys),
        /* 数值掌握度只认确定性通道的测量值（2026-11-09 补）：组内有数就按业务时间取最新那条，
           组内一个数都没有（纯模型行）→ 字段缺省而不是 0，避免把「没测到」读成「测出来是 0」。 */
        masteryScore: (() => {
          const measured = group.filter((item) => Number.isFinite(Number(item.masteryScore)));
          if (!measured.length) return undefined;
          return resolveMasteryScore(measured.map((item) => ({
            masteryScore: Number(item.masteryScore),
            seenAt: item.lastSeenAt,
          })));
        })(),
        firstSeenAt,
        lastSeenAt,
      };
      ledgerMap.set(key, merged);
    }
    // issue #156：确定性台账此前在合并前就 slice(0,40)，模型独有概念只能吃 60 条里剩余的额度，
    // 且排序是任务插入序而非证据新旧。改为先合并、再按 lastSeenAt（越新越靠前）排序截断到 60
    // ——注意：无 lastSeenAt 的行排在最末，>60 时可能被挤出（旧实现靠 slice(0,40) 保确定性行）。
    const conceptLedger = Array.from(ledgerMap.values())
      .sort((a, b) => (seenMs(b.lastSeenAt) ?? Number.NEGATIVE_INFINITY) - (seenMs(a.lastSeenAt) ?? Number.NEGATIVE_INFINITY))
      .slice(0, 60);

    // 反复误解聚合：与台账同口径（conceptId 优先归并，名字键兜底；pattern 同样取最新证据）
    const confusionMap = new Map<string, LearnerRecurringConfusion>();
    const enrichedConfusionsAsc = [...enrichedConfusions].sort(
      (a, b) => (seenMs(a.lastSeenAt) ?? Number.NEGATIVE_INFINITY) - (seenMs(b.lastSeenAt) ?? Number.NEGATIVE_INFINITY),
    );
    for (const [key, group] of groupItemsByConceptIdentity<LearnerRecurringConfusion>(
      [...deterministicConfusions, ...enrichedConfusionsAsc],
      identityOfLedgerItem,
    )) {
      let merged = group[0];
      let lastSeenAt = group[0].lastSeenAt;
      for (let i = 1; i < group.length; i += 1) {
        const item = group[i];
        merged = {
          ...merged,
          ...item,
          confidence: Math.max(merged.confidence || 0, item.confidence || 0),
          count: Math.max(merged.count || 0, item.count || 0),
        };
        const curLast = seenMs(lastSeenAt);
        const itemLast = seenMs(item.lastSeenAt);
        if (itemLast !== null && (curLast === null || itemLast > curLast)) lastSeenAt = item.lastSeenAt;
      }
      // issue #156：pattern 同样取最新证据、lastSeenAt 取 max，别停在旧课。
      let winner = group[group.length - 1];
      for (const item of group) {
        const winnerLast = seenMs(winner.lastSeenAt);
        const itemLast = seenMs(item.lastSeenAt);
        if (itemLast !== null && (winnerLast === null || itemLast >= winnerLast)) winner = item;
      }
      confusionMap.set(key, {
        ...merged,
        pattern: winner.pattern ?? merged.pattern,
        lastSeenAt,
      });
    }
    /* 「反复困惑」按语义至少复现 2 次；只发生 1 次的误解仍进证据/模式记录，
       但不进这个分组（2026-12-01 用户走查：列表里出现「1 次」与组名矛盾）。 */
    const recurringConfusions = Array.from(confusionMap.values())
      .filter((item) => Number(item.count || 0) >= 2)
      .slice(0, 20);

    // 迁移信号聚合：与台账同口径（conceptId 优先归并，名字键兜底；组内仍按置信度/就绪度取优替换）
    const readinessRank = { low: 0, medium: 1, high: 2 } as const;
    const transferMap = new Map<string, LearnerTransferSignal>();
    for (const [key, group] of groupItemsByConceptIdentity<LearnerTransferSignal>(
      [...deterministicTransferSignals, ...enrichedTransferSignals],
      identityOfLedgerItem,
    )) {
      let merged = group[0];
      for (let i = 1; i < group.length; i += 1) {
        const item = group[i];
        if ((item.confidence || 0) > merged.confidence || readinessRank[item.readiness] > readinessRank[merged.readiness]) {
          merged = item;
        }
      }
      transferMap.set(key, merged);
    }
    const transferSignals = Array.from(transferMap.values()).slice(0, 30);

    // #172-2：blockedFoundations 是「已掌握 vs 阻塞」的第二处双源矛盾入口——它把台账里
    // misconceptionRisk='high' 的行与模型自带 blockedFoundations 自由文本名单并集。台账行可能由
    // 模型行取胜（familiarity='stable' 却仍带 high risk），模型名单也可能把已掌握概念写回来。
    // 与上方 fragileConcepts 同口径过滤：先补齐「台账自认已掌握」的键，再按 mastered 身份剔除。
    for (const row of conceptLedger) {
      if (row.familiarity !== 'stable') continue;
      for (const ref of [row.label, row.conceptKey]) {
        const normalized = normalizeConceptKey(ref);
        if (normalized) masteredRefKeys.add(normalized);
      }
    }
    const blockedFoundations = dedupe([
      ...conceptLedger.filter((concept) => concept.misconceptionRisk === 'high').map((concept) => concept.label),
      ...enrichedBlockedFoundations
    ]).filter((label) => !isMasteredRef(label, conceptIdByLedgerKey.get(label))).slice(0, 20);

    const globalBackground: LearnerGlobalBackgroundKnowledge = {
      conceptLedger,
      recurringConfusions,
      reusableFoundations: dedupe([
        ...conceptLedger.filter((concept) => concept.transferReadiness === 'high').map((concept) => concept.label),
        ...enrichedReusableFoundations
      ]).slice(0, 20),
      blockedFoundations,
      transferSignals,
      ...(enrichedKnowledgeStateSummary ? { knowledgeStateSummary: enrichedKnowledgeStateSummary } : {}),
    };

    const currentPathScoped = currentPath
      ? {
          ...currentPath,
          scopedBackground: {
            reusableFoundations: dedupe(pathReusableFoundations).slice(0, 20),
            blockedFoundations: dedupe(pathBlockedFoundations).slice(0, 20),
            recurringConfusions: Array.from(
              new Map(pathConfusions.map((item) => [String(item.label || item.conceptKey || ''), item])).values(),
            ).filter((item) => Number(item.count || 0) >= 2).slice(0, 20),
          },
        }
      : undefined;

    return {
      ...(currentPathScoped ? { currentPath: currentPathScoped } : {}),
      globalSignals: {
        masteredConcepts,
        fragileConcepts,
        strugglingConcepts,
        severeStrugglingConcepts,
      },
      globalBackground,
    };
}
