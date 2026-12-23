import { buildLearnerKnowledgeMemorySynthesis } from './learner-knowledge-memory.synthesis';
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { conceptRegistryService } from './concept-registry.service';
import { now } from '../../core/clock';
import { conceptGraphService } from './concept-graph.service';
// 注册表口径的归一化（比本文件的本地 normalizeConceptKey 更强：还去引号/冒号从句/尾部标点）。
// 查别名表必须用它，否则会 miss——本文件那个本地版只做 trim+空白压缩。
import { isKtGhostTrace } from '../memory/kt-ghost';
import { resolveMasteryScore } from './concept-mastery';
import { normalizeConceptKey as normalizeConceptKeyCanonical } from '../memory/concept-key';
import type { SessionWrapupArtifact } from '../../skills/teaching-wrapup';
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

/** `session-knowledge-distilled` 证据行的载荷（写入见 LessonKnowledgeEnrichmentConsumer）。 */
interface DistilledLessonKnowledgePayload {
  conceptLedger?: LearnerBackgroundConceptLedgerItem[];
  reusableFoundations?: string[];
  blockedFoundations?: string[];
  transferSignals?: LearnerTransferSignal[];
  knowledgeStateSummary?: string;
}

/** `dialogue-concepts-extracted` 证据行的载荷。 */
interface ExtractedDialogueConceptsPayload {
  recurringConfusions?: LearnerRecurringConfusion[];
  transferSignals?: LearnerTransferSignal[];
}

/** `task:completed` / `lesson:completed` 证据行的载荷中被记忆聚合读取的片段。 */
interface CompletedEvidencePayload {
  linkedConceptName?: string;
  conceptKeys?: string[];
  knowledgeState?: Array<{ name?: string; status?: string | null }>;
}

export class LearnerKnowledgeMemoryService {
  async build(input: BuildInput): Promise<LearnerKnowledgeMemory> {
    const resolvedPath = input.learningPathId
      ? await prisma.learning_paths.findUnique({
          where: { id: input.learningPathId },
          include: {
            milestones: {
              orderBy: { stageNumber: 'asc' },
              include: {
                subtasks: {
                  orderBy: { order: 'asc' },
                },
              },
            },
          },
        })
      : // 无 pathId（如 admin 证据端点场景）时自动定位用户最新 active 路径，
        // 否则 currentPath 恒空、recentEvidence/conceptLedger 等画像数据前端永远看不到。
        // 注意：#205 决定「非 active 路径不得被伪造成 currentPath」（否则学员端会给出
        // 「继续学习一条已下线路径」）。管理台要展示「他有路径、但已下线 + 真实进度」时，
        // 走 admin 详情路由的 fallback 字段（profile-learner-models.ts），不放宽这里。
        await prisma.learning_paths.findFirst({
          where: { userId: input.userId, status: 'active' },
          orderBy: { updatedAt: 'desc' },
          include: {
            milestones: {
              orderBy: { stageNumber: 'asc' },
              include: {
                subtasks: {
                  orderBy: { order: 'asc' },
                },
              },
            },
          },
        });

    // #155：无 active 路径（路径已完成/归档）或路径不属于本用户时，不再整体清零。
    // globalSignals / globalBackground 是**用户级**画像（按 userId 聚合痕迹与各路径证据），
    // 不依赖具体路径；只有 currentPath 依赖它。此前这里直接 return 空结构，导致路径完成或
    // 归档后管理端 / learner-center 的已掌握、脆弱名单凭空归零（连用户级 memory_traces 都不读）。
    const path = resolvedPath && resolvedPath.userId === input.userId ? resolvedPath : null;

    // #93：globalSignals / globalBackground 是**用户级**画像，不能只从当前路径取数——
    // 多路径学习者的跨路径概念信号、反复误解、迁移信号此前全部漏掉。
    // 取最近若干条路径参与聚合（有界，避免老路径的行数和查询成本无限增长）；
    // 当前路径若不在最近 N 条里也会被显式并入（allPaths 首位）。
    const OTHER_PATHS_LIMIT = 8;
    const otherPaths = (await prisma.learning_paths.findMany({
      where: {
        userId: input.userId,
        // #155：状态白名单——被放弃（abandoned）的路径不是用户的学习证据，不参与用户级并集；
        // active/completed/archived 仍参与（#93「完成/换目标后不失忆」）。
        status: { not: 'abandoned' },
        ...(path ? { id: { not: path.id } } : {}),
      },
      orderBy: { updatedAt: 'desc' },
      take: OTHER_PATHS_LIMIT,
      include: {
        milestones: {
          orderBy: { stageNumber: 'asc' },
          include: {
            subtasks: {
              orderBy: { order: 'asc' },
            },
          },
        },
      },
    })) ?? [];
    const allPaths = path ? [path, ...otherPaths] : otherPaths;
    const pathIds = allPaths.map((item) => item.id);
    const currentPathTaskIds = new Set(
      (path?.milestones ?? []).flatMap((milestone) => (milestone.subtasks || []).map((task) => task.id))
    );

    const [allSessions, allPersistedEvidence, memoryTraces] = await Promise.all([
      prisma.teaching_sessions.findMany({
        where: {
          userId: input.userId,
          learningPathId: { in: pathIds },
        },
        orderBy: { startTime: 'desc' },
        take: 30 * pathIds.length,
        select: {
          id: true,
          learningPathId: true,
          taskId: true,
          milestoneId: true,
          knowledgeState: true,
          wrapup: true,
          endTime: true,
          updatedAt: true,
        },
      }),
      prisma.learner_evidence.findMany({
        // 查询级类型过滤 + 列裁剪：本函数只消费 CONSUMED_EVIDENCE_TYPES 四种，
        // 旧口径取全量行后逐行 JSON.parse 再在内存丢弃，无关类型白占 take 名额与传输量。
        where: {
          userId: input.userId,
          pathId: { in: pathIds },
          evidenceType: { in: [...CONSUMED_EVIDENCE_TYPES] },
        },
        orderBy: { occurredAt: 'desc' },
        take: 50 * pathIds.length,
        select: {
          pathId: true,
          evidenceType: true,
          payload: true,
          taskId: true,
          sessionId: true,
          confidence: true,
          occurredAt: true,
        },
      }),
      // 记忆引擎 M2 读侧并轨：memory_traces（ACT-R 痕迹）并入概念信号，脆弱/到期概念显式标记
      prisma.memory_traces.findMany({
        where: { userId: input.userId },
        orderBy: { updatedAt: 'desc' },
        take: 50,
      })
    ]);

    // issue #156（复核补修）：蒸馏/对话证据的取胜时间必须取所属会话的**业务 endTime**
    // （与确定性通道 :615-617 同源：模拟/回填链路经 simulatedNowOr 落模拟日），
    // 而不是 learner_evidence.occurredAt——它由 createDomainEvent 缺省 new Date() 生成
    // （teaching-session-lifecycle.ts:1064 未传值）＝真墙钟，与本文件 :550-552 / :615-617
    // 及 anchor-probe 守卫禁止的跨时钟域比较同源违规。
    const sessionEndTimeById = new Map<string, string>();
    for (const session of allSessions) {
      if (session.endTime) sessionEndTimeById.set(session.id, session.endTime.toISOString());
    }

    const conceptSignals = new Map<string, ConceptSignal[]>();
    const recentEvidence: LearnerRecentEvidence[] = [];
    // 用户级证据（跨路径）：只喂 globalBackground 台账聚合；currentPath.recentEvidence 仍按路径取。
    const globalRecentEvidence: LearnerRecentEvidence[] = [];
    const enrichedLedger: LearnerBackgroundConceptLedgerItem[] = [];
    const enrichedConfusions: LearnerRecurringConfusion[] = [];
    const enrichedReusableFoundations: string[] = [];
    const enrichedBlockedFoundations: string[] = [];
    const enrichedTransferSignals: LearnerTransferSignal[] = [];
    /* 2026-11-11 多路径串台修复：这三类是自由文本（不是台账标签），无法按 sourcePaths 收窄；
       单独收一份**当前路径证据行产出的**名单，挂到 currentPath.scopedBackground。
       证据行带 pathId，这在现有 schema 下是可靠归属。 */
    const pathReusableFoundations: string[] = [];
    const pathBlockedFoundations: string[] = [];
    const pathConfusions: LearnerRecurringConfusion[] = [];
    // issue #194：knowledgeStateSummary 曾只写进 learner_evidence、从不进快照。
    // 证据按 occurredAt desc 取，首个非空摘要即最新一次课后状态摘要。
    // issue #198：摘要是**自由文本**，可命名其它路径的概念。它随 globalBackground 进入
    // 教学上下文并作为 profile-learning-predict 的输入（TeachingContextBuilder:446），而预测器按
    // pathId/taskId 计算——若取到别的路径的摘要，别的路径的概念会无声渗入当前路径的教学场景
    // （focusConcepts 回写 prediction_records）。故摘要必须按**当前路径**取；其它路径的摘要
    // 不参与（跨路径概念仍以 conceptLedger/recurringConfusions 等结构化字段用户级聚合）。
    let enrichedKnowledgeStateSummary: string | undefined;
    /* 蒸馏 / 对话提取也是「提到某概念的证据行」，但它们的载荷不进 globalRecentEvidence
       （那张表还喂反复困惑的 struggle 计数与 currentPath.recentEvidence，塞进去会改变
       那两个读数与教学上下文载荷）。这里单开一个只服务「台账证据条数」的倒排索引：
       key → 命中该键的蒸馏/提取行 id 集合（id 形如 d<序号>，与主索引的数字下标不相交）。 */
    const enrichedEvidenceRowIdsByKey = new Map<string, Set<string>>();
    let enrichedEvidenceRowSeq = 0;
    const recordEnrichedEvidenceRow = (
      items: Array<{ label?: string | null; conceptKey?: string | null; name?: string | null }>,
      rowId: string
    ) => {
      for (const item of items) {
        for (const key of dedupe([item?.label, item?.conceptKey, item?.name])) {
          if (!key) continue;
          let ids = enrichedEvidenceRowIdsByKey.get(key);
          if (!ids) {
            ids = new Set<string>();
            enrichedEvidenceRowIdsByKey.set(key, ids);
          }
          ids.add(rowId);
        }
      }
    };

    for (const evidence of allPersistedEvidence) {
      const evidencePathId = evidence.pathId ?? undefined;
      const isCurrentPath = evidencePathId === path?.id;
      // payload 只在确认要消费该类型后才解析（旧口径对每行先 parse 再判类型）
      if (evidence.evidenceType === 'session-knowledge-distilled') {
        const payload = parseJsonSafe<DistilledLessonKnowledgePayload>(evidence.payload, {});
        // issue #156（复核补修）：概念台账「最旧证据覆盖最新证据」。模型行本身不带时间戳
        // （profile-lesson-enrich 输出无 lastSeenAt），需用**同源业务时间**补齐才能按证据
        // 新旧取胜；此处取所属会话的 endTime（确定性通道用的是同一个 session.endTime），
        // 不用证据墙钟 occurredAt——否则与确定性通道跨时钟域比较，模拟/回填链路下回退到旧课
        // 掌握度仍可复现。查不到业务时间（会话未结束/未加载）就**不记**时间，绝不回退墙钟。
        const businessAtIso = evidence.sessionId ? sessionEndTimeById.get(evidence.sessionId) : undefined;
        if (Array.isArray(payload.conceptLedger)) {
          enrichedLedger.push(...payload.conceptLedger.map((item) => businessAtIso
            ? { ...item, firstSeenAt: item?.firstSeenAt ?? businessAtIso, lastSeenAt: businessAtIso }
            : item));
          // 台账「证据条数」把这条蒸馏证据也算上（2026-11-09）：此前证据倒排索引只收
          // task:completed / lesson:completed 两类行 ⇒ 只有蒸馏/提取证据的概念恒显 ev=0，
          // 运营读成「没证据」。行 id 用 `d<序号>` 与主索引的数字下标天然不相交。
          recordEnrichedEvidenceRow(payload.conceptLedger, `d${enrichedEvidenceRowSeq++}`);
        }
        if (Array.isArray(payload.reusableFoundations)) {
          enrichedReusableFoundations.push(...payload.reusableFoundations);
          if (isCurrentPath) pathReusableFoundations.push(...payload.reusableFoundations);
        }
        if (Array.isArray(payload.blockedFoundations)) {
          enrichedBlockedFoundations.push(...payload.blockedFoundations);
          if (isCurrentPath) pathBlockedFoundations.push(...payload.blockedFoundations);
        }
        if (Array.isArray(payload.transferSignals)) enrichedTransferSignals.push(...payload.transferSignals);
        if (!enrichedKnowledgeStateSummary
          && isCurrentPath
          && typeof payload.knowledgeStateSummary === 'string'
          && payload.knowledgeStateSummary.trim()) {
          enrichedKnowledgeStateSummary = payload.knowledgeStateSummary.trim();
        }
        continue;
      }
      if (evidence.evidenceType === 'dialogue-concepts-extracted') {
        const payload = parseJsonSafe<ExtractedDialogueConceptsPayload>(evidence.payload, {});
        if (Array.isArray(payload.recurringConfusions)) {
          // 同上：recurringConfusions 的 lastSeenAt 取所属会话业务 endTime，不用证据墙钟 occurredAt。
          const businessAtIso = evidence.sessionId ? sessionEndTimeById.get(evidence.sessionId) : undefined;
          const confusions = payload.recurringConfusions.map((item) => businessAtIso
            ? { ...item, lastSeenAt: businessAtIso }
            : item);
          enrichedConfusions.push(...confusions);
          if (isCurrentPath) pathConfusions.push(...confusions);
          recordEnrichedEvidenceRow(payload.recurringConfusions, `d${enrichedEvidenceRowSeq++}`);
        }
        if (Array.isArray(payload.transferSignals)) enrichedTransferSignals.push(...payload.transferSignals);
        continue;
      }
      if (evidence.evidenceType !== 'task:completed' && evidence.evidenceType !== 'lesson:completed') {
        continue;
      }
      const payload = parseJsonSafe<CompletedEvidencePayload>(evidence.payload, {});
      const conceptKeys = dedupe([
        payload.linkedConceptName,
        ...(Array.isArray(payload.conceptKeys) ? payload.conceptKeys : []),
        ...(Array.isArray(payload.knowledgeState) ? payload.knowledgeState.map((item) => item?.name) : [])
      ]);
      const type: LearnerRecentEvidence['type'] = evidence.evidenceType === 'task:completed'
        ? 'task-completed'
        : 'teaching-session';
      const signal: LearnerRecentEvidence['signal'] = evidence.evidenceType === 'lesson:completed'
        ? signalFromKnowledgeState(Array.isArray(payload.knowledgeState) ? payload.knowledgeState : [])
        : 'mastery';
      const recent = {
        type,
        taskId: evidence.taskId || undefined,
        sessionId: evidence.sessionId || undefined,
        conceptKeys,
        signal,
        score: evidence.confidence,
        happenedAt: evidence.occurredAt.toISOString()
      } satisfies LearnerRecentEvidence;
      globalRecentEvidence.push(recent);
      if (isCurrentPath) recentEvidence.push(recent);
    }
    // persisted 证据行到此为止：后面的会话派生证据只进「台账证据条数」，不进 struggle 计数。
    // struggle 是「反复卡点」的计数源，一节 review 课再叠一条看板 struggle 会把 1 次读成 2 次
    // （issue #172-3 的阈值语义会被抬高），故保持原口径只在 persisted 行里数。
    const persistedEvidenceCount = globalRecentEvidence.length;

    // 证据倒排索引（一次 O(E×k) 预构建）：替代台账/反复误解聚合里对每个概念的全量嵌套扫描
    // （旧口径 O(概念数×证据数×includes)。key → 命中该键的证据行下标集合，Set 保证同一条
    // 证据同时含 label 与 conceptKey 时只计一次；struggle 计数按 (证据行, 键) 记账，与旧口径一致。
    //
    // ⚠️ 位置（2026-12-04 账本核对）：本块此前紧跟在 persisted 证据循环之后，而**会话派生**的
    // teaching-session / summary / evaluation 三类证据是在下方 `for (const session of allSessions)`
    // 里才 push 的——索引先建、后到的行永远进不了索引。后果是「只写在会话 knowledgeState、
    // 却没有 lesson:completed 证据行」的概念台账恒显 0 条（实测 `货币数量论MV=PT的传导环节`
    // 掌握 79% 而证据 0 条：该课 timeout，只有教学看板，没有结课证据行）。故索引与 struggle
    // 计数必须放在所有证据 push 之后、synthesis 之前。
    const buildEvidenceIndices = () => {
      const indicesByKey = new Map<string, Set<number>>();
      const strugglesByKey = new Map<string, number>();
      for (let i = 0; i < globalRecentEvidence.length; i += 1) {
        const item = globalRecentEvidence[i];
        // struggle 只数 persisted 行（见 persistedEvidenceCount），会话看板不重复计入
        const countsForStruggle = i < persistedEvidenceCount;
        for (const key of item.conceptKeys) {
          if (!key) continue;
          let indices = indicesByKey.get(key);
          if (!indices) {
            indices = new Set<number>();
            indicesByKey.set(key, indices);
          }
          indices.add(i);
          if (countsForStruggle && item.signal === 'struggle') {
            strugglesByKey.set(key, (strugglesByKey.get(key) ?? 0) + 1);
          }
        }
      }
      return { indicesByKey, strugglesByKey };
    };
    /* 台账「证据条数」的可复算口径（2026-11-09 修）：主索引（task/lesson/session 三类证据行）
       ∪ 蒸馏/提取证据行，两个 id 空间不相交，故可放进同一个 Set 去重。 */
    let evidenceIndicesByKey = new Map<string, Set<number>>();
    let struggleCountByKey = new Map<string, number>();
    const ledgerEvidenceCount = (keys: Iterable<string>): number => {
      const ids = new Set<string>();
      for (const key of keys) {
        if (!key) continue;
        for (const index of evidenceIndicesByKey.get(key) ?? []) ids.add(`t${index}`);
        for (const rowId of enrichedEvidenceRowIdsByKey.get(key) ?? []) ids.add(rowId);
      }
      return ids.size;
    };

    const allTasks = (path?.milestones ?? []).flatMap((milestone) =>
      (milestone.subtasks || []).map((task) => ({ milestone, task }))
    );
    // 其它路径的任务只作为用户级概念台账/前置的排期事实（task-label），
    // 不进 currentPath.taskMastery / 里程碑进度。
    const otherPathTasks = otherPaths.flatMap((otherPath) =>
      otherPath.milestones.flatMap((milestone) =>
        (milestone.subtasks || []).map((task) => ({ pathId: otherPath.id, milestone, task }))
      )
    );

    for (const { milestone, task } of allTasks) {
      const objectiveConcepts = parseLearningObjectives(task.learningObjectives);
      // displayLabel 是 DISPLAY_LABEL_MAP 的兜底文案（「理解核心原理」这类认知层级 × 领域组合词），
      // 是任务的**显示文案**不是概念身份——进集合后会以同名词目的形态落进 fragile/struggling 并被
      // advisory 正文原样打印（2026-10-15 P0-2 实测：52 条 advisory 里 40 条正文含这类兜底词）。
      const conceptCandidates = dedupe(
        [task.linkedConceptName || task.coreConcept, ...objectiveConcepts].filter(isRealConceptKey)
      );

      for (const conceptKey of conceptCandidates) {
        const current = conceptSignals.get(conceptKey) || [];
        current.push({
          score: task.status === 'completed' ? 0.45 : task.status === 'in_progress' ? 0.25 : 0.1,
          status: task.status === 'completed' ? 'learning' : task.status === 'in_progress' ? 'learning' : 'pending',
          stability: task.status === 'completed' ? 'developing' : 'unknown',
          sourceType: 'task-label',
          taskId: task.id,
          milestoneId: milestone.id,
          pathId: path?.id,
          // 时钟域：只用业务写入的 completedAt（模拟链路经 simulatedNowOr/asOf 落模拟日）；
          // 绝不回退 Prisma @updatedAt（真墙钟基础设施列）——否则真/模拟时间混入 lastSeenAt，
          // 使延迟锚题跨域比较。无 completedAt = 无"接触"证据，宁可不记时间。
          seenAt: task.completedAt ? task.completedAt.toISOString() : undefined,
          label: conceptKey,
        });
        conceptSignals.set(conceptKey, current);
      }

      if (task.status === 'completed') {
        recentEvidence.push({
          type: 'task-completed',
          taskId: task.id,
          conceptKeys: conceptCandidates,
          signal: 'mastery',
          score: 0.5,
          happenedAt: (task.completedAt || task.updatedAt).toISOString(),
        });
      }
    }

    // 其它路径：只补 task-label 信号（用于用户级台账的存在性与排期事实），
    // 不进 currentPath 的 recentEvidence / taskMastery。
    for (const { pathId, milestone, task } of otherPathTasks) {
      const conceptCandidates = dedupe(
        [
          task.linkedConceptName || task.coreConcept,
          ...parseLearningObjectives(task.learningObjectives),
        ].filter(isRealConceptKey)
      );
      for (const conceptKey of conceptCandidates) {
        const current = conceptSignals.get(conceptKey) || [];
        current.push({
          score: task.status === 'completed' ? 0.45 : task.status === 'in_progress' ? 0.25 : 0.1,
          status: task.status === 'completed' ? 'learning' : task.status === 'in_progress' ? 'learning' : 'pending',
          stability: task.status === 'completed' ? 'developing' : 'unknown',
          sourceType: 'task-label',
          taskId: task.id,
          milestoneId: milestone.id,
          pathId,
          seenAt: task.completedAt ? task.completedAt.toISOString() : undefined,
          label: conceptKey,
        });
        conceptSignals.set(conceptKey, current);
      }
    }

    // #195（复核补修）：把「同一课双通道」的去重从**原始名字级**提到**概念身份级**。
    // 结构看板名与可靠摘要的知识点名先经注册表解析 canonical 身份（只读，createIfMissing:false，
    // 读侧绝不创建概念），名字不同但归并到同一 conceptId 的同一概念据此在会话内只计一次；
    // 解析不到身份时退回原有名字键比较（旧行为逐字兼容）。批量解析一次，避免逐条往返。
    const sessionConceptNames: string[] = [];
    for (const session of allSessions) {
      const rawKnowledgeState = parseJsonSafe<Array<{ name?: string }>>(session.knowledgeState, []);
      for (const point of rawKnowledgeState) if (point?.name) sessionConceptNames.push(point.name);
      const rawWrapup = parseJsonSafe<SessionWrapupArtifact | null>(session.wrapup, null);
      // 与下方 `summaryIsReliable` 同口径：降级摘要不进掌握证据，其知识点名也无需解析。
      if (rawWrapup?.status !== 'summary-only' && rawWrapup?.sources?.summary !== 'fallback') {
        const items = rawWrapup?.summary?.knowledgeItems;
        if (Array.isArray(items)) for (const item of items) if (item?.name) sessionConceptNames.push(item.name);
      }
    }
    const sessionIdentityByNorm = new Map<string, string>();
    if (sessionConceptNames.length > 0) {
      try {
        const resolved = await conceptRegistryService.resolveMany(input.userId, sessionConceptNames, { createIfMissing: false });
        for (const [norm, conceptId] of resolved) sessionIdentityByNorm.set(norm, conceptId);
      } catch (error) {
        logger.warn('[learner-knowledge] 会话概念身份解析失败（只读，best-effort）', {
          userId: input.userId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const sessionIdentityOf = (name: string | null | undefined): string | undefined => {
      const key = normalizeConceptKeyCanonical(name);
      return key ? sessionIdentityByNorm.get(key) : undefined;
    };

    for (const session of allSessions) {
      const sessionPathId = session.learningPathId ?? undefined;
      const isCurrentPath = sessionPathId === path?.id;
      const pushEvidence = (entry: LearnerRecentEvidence) => {
        globalRecentEvidence.push(entry);
        if (isCurrentPath) recentEvidence.push(entry);
      };
      const knowledgeState = parseJsonSafe<Array<{ name: string; status: 'pending' | 'learning' | 'mastered' | 'review'; progress: number }>>(
        session.knowledgeState,
        []
      );
      const wrapup = parseJsonSafe<SessionWrapupArtifact | null>(session.wrapup, null);
      const summaryPayload = wrapup?.summary || null;
      const evaluationPayload = wrapup?.evaluation || null;
      // 降级总结不得进掌握证据（#70 P-45）：summary-only / summarySource=fallback 是模板兜底产物，
      // 它的 knowledgeItems 不是模型对学习结果的判断。知识状态行（session.knowledgeState）仍保留。
      const summaryIsReliable = wrapup?.status !== 'summary-only' && wrapup?.sources?.summary !== 'fallback';
      const effectiveEndTime = session.id === input.currentSessionId && input.sessionEndTimeOverride
        ? input.sessionEndTimeOverride
        : session.endTime;
      const happenedAt = (effectiveEndTime || session.updatedAt).toISOString();
      // 时钟域：概念"最近可见"只用会话业务结束时间 endTime（模拟链路经 simulatedNowOr 落模拟日）。
      // 会话未结束（endTime=null）时不回退 updatedAt（真墙钟）——无结束时间 = 不记 seenAt；
      // 本轮收束的会话由调用方传入 sessionEndTimeOverride，避免 advisory 窗口内丢戳。
      const sessionSeenAt = effectiveEndTime ? effectiveEndTime.toISOString() : undefined;

      // #195：同一课同一概念的掌握贡献只计一次。session.knowledgeState（结构化看板）是权威源，
      // wrapup.summary.knowledgeItems（LLM 摘要）按提示词规则 6「优先复用输入 knowledgePoints 的
      // 名称/状态/progress」——二者同名时本会各推一条信号、等权落进同一个 mastery 均值（一课双计、
      // 且摘要受 ≤5 项预算截断会让同名概念权重不一致）。这里以结构化信号为准跳过同名项；
      // 摘要独有的概念在下方的「幽灵概念」判定里另行排除出掌握均值。
      // #195（复核补修）：去重键除名字外再并一层 canonical 身份（见上 `sessionIdentityOf`），
      // 覆盖「模型把看板概念改写成别名/不同写法」的名字键失配情形。
      const structuredConceptKeys = new Set<string>();
      const structuredConceptIds = new Set<string>();

      for (const point of knowledgeState) {
        const conceptKey = normalizeConceptKey(point.name);
        if (!conceptKey) continue;
        structuredConceptKeys.add(conceptKey);
        const structuredIdentity = sessionIdentityOf(point.name);
        if (structuredIdentity) structuredConceptIds.add(structuredIdentity);
        const { score, stability } = signalFromProgress(point.progress, point.status);
        const current = conceptSignals.get(conceptKey) || [];
        current.push({
          score,
          status: point.status,
          stability,
          sourceType: 'session-knowledge',
          taskId: session.taskId,
          milestoneId: session.milestoneId ?? undefined,
          pathId: sessionPathId,
          seenAt: sessionSeenAt,
          label: point.name,
        });
        conceptSignals.set(conceptKey, current);
      }

      if (knowledgeState.length > 0) {
      pushEvidence({
        type: 'teaching-session',
        taskId: session.taskId,
        sessionId: session.id,
        conceptKeys: knowledgeState.map((item) => item.name).filter(Boolean),
        signal: signalFromKnowledgeState(knowledgeState),
        score: knowledgeState.reduce((sum, item) => sum + item.progress, 0) / Math.max(1, knowledgeState.length) / 100,
        happenedAt,
      });
    }

      if (summaryIsReliable && Array.isArray(summaryPayload?.knowledgeItems)) {
        for (const item of summaryPayload.knowledgeItems) {
          const conceptKey = normalizeConceptKey(item?.name);
          if (!conceptKey) continue;
          // #195：本课已在结构化看板里记过的概念不再由摘要重复计一次。
          if (structuredConceptKeys.has(conceptKey)) continue;
          // #195（复核补修）：名字不同但 canonical 身份与看板某项相同（别名/改写）仍算同一概念。
          const itemIdentity = sessionIdentityOf(item?.name);
          if (itemIdentity && structuredConceptIds.has(itemIdentity)) continue;
          const score = typeof item.progress === 'number' ? clamp(item.progress / 100, 0, 1) : 0.5;
          const status = item.status === 'mastered' || item.status === 'review' || item.status === 'learning'
            ? item.status
            : 'learning';
          const current = conceptSignals.get(conceptKey) || [];
          current.push({
            score,
            status,
            stability: status === 'mastered' ? 'stable' : status === 'review' ? 'fragile' : 'developing',
            sourceType: 'derived',
            taskId: session.taskId,
            milestoneId: session.milestoneId ?? undefined,
            pathId: sessionPathId,
            // 与 session-knowledge 同源同口径：只认会话业务结束时间，不回退 updatedAt（真墙钟）
            seenAt: sessionSeenAt,
            label: item.name,
          });
          conceptSignals.set(conceptKey, current);
        }

        pushEvidence({
          type: 'summary',
          taskId: session.taskId,
          sessionId: session.id,
          conceptKeys: summaryPayload.knowledgeItems.map((item) => item?.name).filter(Boolean),
          signal: signalFromKnowledgeState(summaryPayload.knowledgeItems),
          happenedAt,
        });
      }

      if (evaluationPayload) {
        pushEvidence({
          type: 'evaluation',
          taskId: session.taskId,
          sessionId: session.id,
          conceptKeys: knowledgeState.map((item) => item.name).filter(Boolean),
          signal: resolveEvaluationSignal(evaluationPayload),
          score: typeof evaluationPayload.sessionKtl === 'number' ? clamp(evaluationPayload.sessionKtl / 10, 0, 1) : undefined,
          happenedAt,
        });
      }
    }

    // 记忆引擎 M2 读侧并轨：memory_traces 痕迹注入概念信号（sourceType: memory-trace）
    // 脆弱（stability=fragile）或低掌握（masteryScore<0.5）或高间隔因子（即将到期）→ review/fragile 信号
    //
    // ⚠️ 位置修正（2026-09-23）：本循环此前被写在上面 `for (const session of sessions)` 的**循环体内**
    // （brace 深度实测 337→409 均在会话循环里），导致两个后果：
    //   ① **门控错误**：该路径没有教学会话时，用户级痕迹信号**完全不参与**概念状态
    //      （痕迹是用户级、天然跨 path，不该被"这条路径有没有会话"门控）；
    //   ② **重复注入**：N 个会话就把同一条痕迹推 N 次。
    // 痕迹派生自 `memoryTraces`（与 session 无关），故移出到会话循环之后、与 tasks/sessions 平级。
    const traceNow = now().getTime();
    for (const trace of memoryTraces) {
      const conceptKey = normalizeConceptKey(trace.conceptKey);
      if (!isRealConceptKey(conceptKey)) continue;
      // #59/#60 第 1/3 条：KT 幽灵痕没有资格进掌握判定（判定口径见 services/memory/kt-ghost.ts）。
      // 它承载的是模型估计而非学习证据；此前以 masteryScore=0.3 冒充「学过一半」，直接制造 fragile。
      if (isKtGhostTrace(trace)) continue;
      const mastery = trace.masteryScore ?? 0.5;
      const extractionCount = Number(trace.extractionCount) || 0;
      const lastSeenMs = trace.lastSeenAt ? new Date(trace.lastSeenAt).getTime() : null;
      const staleForgetting = lastSeenMs !== null
        && traceNow - lastSeenMs >= FRAGILE_STALE_DAYS * 86400000;
      // 低分只有在「有足够提取次数 + 已过遗忘窗口」时才算脆弱证据；否则只是「还没学完」。
      const lowMasteryWithEvidence = mastery < 0.5
        && extractionCount >= FRAGILE_MIN_EXTRACTIONS
        && staleForgetting;
      const fragile = trace.stability === 'fragile'
        || (trace.intervalFactor ?? 1) > 4
        || lowMasteryWithEvidence;
      const mastered = !fragile && (trace.stability === 'stable' || mastery >= 0.8);
      const current = conceptSignals.get(conceptKey) || [];
      current.push({
        score: trace.masteryScore ?? 0.5,
        status: mastered ? 'mastered' : fragile ? 'review' : 'learning',
        stability: mastered ? 'stable' : fragile ? 'fragile' : 'developing',
        sourceType: 'memory-trace',
        taskId: undefined,
        milestoneId: undefined,
        // 时钟域：只用记忆引擎写入的业务 lastSeenAt（simulatedNowOr 落模拟日）。
        // KT-only 痕迹（applyKtEstimate 创建）lastSeenAt=null 表示"从未提取/从未真正见过"，
        // 不回退 updatedAt（真墙钟），否则会给已掌握概念注入未来时间戳。无 lastSeenAt = 不记时间。
        seenAt: trace.lastSeenAt ? trace.lastSeenAt.toISOString() : undefined,
        label: trace.label || trace.conceptKey,
        // 概念身份（canonical）：memory_traces 写入侧已双写，直接带过来
        conceptId: trace.conceptId ?? undefined,
      });
      conceptSignals.set(conceptKey, current);
    }

    // 全部证据行（persisted + 会话派生）都就位后再建索引，否则后 push 的会话证据不被台账计入
    // （见上方 buildEvidenceIndices 注释，2026-12-04）。
    ({ indicesByKey: evidenceIndicesByKey, strugglesByKey: struggleCountByKey } = buildEvidenceIndices());

    // 用户级概念状态（全部路径 + 用户级痕迹）；currentPath.conceptStates 是它的路径子集。
    const conceptStateRows = Array.from(conceptSignals.entries()).map(([conceptKey, allSignals]) => {
      const labels = allSignals.map((signal) => signal.label).filter(Boolean);
      const relatedTaskIds = Array.from(new Set(allSignals.map((signal) => signal.taskId).filter(Boolean) as string[]));
      const relatedMilestoneIds = Array.from(new Set(allSignals.map((signal) => signal.milestoneId).filter(Boolean) as string[]));
      const lastSeenAt = allSignals.reduce<string | undefined>((latest, signal) => {
        const seenAt = signal.seenAt;
        return seenAt && (!latest || seenAt > latest) ? seenAt : latest;
      }, undefined);
      // 掌握判定只认「真实接触证据」（会话知识 / 摘要 / 记忆痕迹）。任务标签（task-label）只是
      // "这条任务涉及此概念"的排期事实，不是学习证据：它给**全路径所有任务**（含 todo）推
      // 0.45/0.25/0.1 分值，一旦参与均分，"被后续未开课任务再提一次"就能把从未教过的概念
      // 拉破 0.55 落进 struggling——"没学过"被当成"没掌握"（2026-10-15 P0-2 实测：struggling
      // 名单里混着纯任务标签与 DISPLAY_LABEL_MAP 兜底词；口径与下方 prerequisiteGaps 回落
      // 过滤的「只认接触过且证据为负」一致）。只有标签信号的概念 = 未评估 → pending。
      const evidence = allSignals.filter((signal) => signal.sourceType !== 'task-label');
      // #195：仅由 LLM 摘要（derived）、无任何结构化看板 / 记忆痕迹接触证据的概念 = 幽灵概念。
      // teaching-wrapup 的 knowledgeItems 是模型对课堂的判断，可能造出看板里不存在的知识点。
      // 复核补修：这类概念**不再对外暴露 state**（下方 globalConceptStates / conceptStates 过滤
      // 掉 isGhost 行），因此既不入掌握均值、也不进 mastered / struggling / fragile 名单，
      // 更不会被任务级 confidence 计入（taskMastery 从 conceptStates 建倒排）。
      // 有真实接触证据（session-knowledge / memory-trace）在场时，可靠摘要仍按 #70 P-45
      // 作为补充证据参与（沿用原口径，不改 task-label/memory-trace 的既有行为）。
      const isDerivedOnly = evidence.length > 0
        && evidence.every((signal) => signal.sourceType === 'derived');
      const masteryEvidence = isDerivedOnly ? [] : evidence;

      // #59/#60 第 2 条：消灭 OR 吸收——此前任一条历史 review 会永久压住后来的 mastered。
      // 现改为「最近一条有业务时间的证据说了算」，让后来真的掌握能翻案；
      // 全部无时间戳（旧数据/测试桩）时退回保守 OR 口径（行为不变）。
      const hasReview = masteryEvidence.some((signal) => signal.status === 'review' || signal.stability === 'fragile');
      const hasMastery = masteryEvidence.some((signal) => signal.status === 'mastered' || signal.stability === 'stable');
      const hasLearning = masteryEvidence.some((signal) => signal.status === 'learning' || signal.stability === 'developing');
      const latestTimed = masteryEvidence
        .filter((signal) => typeof signal.seenAt === 'string' && signal.seenAt.length > 0)
        .sort((a, b) => String(b.seenAt).localeCompare(String(a.seenAt)))[0];

      // #195（复核补修 · 跨会话去等权）：masteryScore 与 status 同源——都取「最近一条有业务时间的
      // 证据」（同一个 latestTimed，含同一套排序与并列规则：业务时间 seenAt 字符串降序、稳定排序
      // 同时间取先入者；绝不用墙钟 occurredAt）。此前 masteryScore 是 masteryEvidence 全量信号的
      // 等权算术平均，同一概念在会话 1=0.4、会话 2=1.0 会得 0.7——与 status 的「最近一条说了算」
      // 判据不一致（旧课稀释新课），正是本条要消除的失真。无任何带业务时间的证据时（旧数据/测试桩）
      // 退回原等权均值，与上方 status 的 OR 回退口径配套，行为不变。
      // 2026-11-09 口径统一：数值解析与概念图谱共用 services/learner/concept-mastery.ts 的单一实现
      // （最新业务时间优先，全无时间戳退回等权均值），避免两页各算一套。
      const masteryScore = resolveMasteryScore(
        masteryEvidence.map((signal) => ({ masteryScore: signal.score, seenAt: signal.seenAt })),
      );

      const statusFromLatest: 'pending' | 'learning' | 'mastered' | 'review' | null = latestTimed
        ? latestTimed.status === 'review' || latestTimed.stability === 'fragile'
          ? 'review'
          : latestTimed.status === 'mastered' || latestTimed.stability === 'stable'
            ? 'mastered'
            : latestTimed.status === 'learning' || latestTimed.stability === 'developing'
              ? 'learning'
              : 'pending'
        : null;

      const status: 'pending' | 'learning' | 'mastered' | 'review' = statusFromLatest
        ?? (hasReview
          ? 'review'
          : hasMastery
            ? 'mastered'
            : hasLearning
              ? 'learning'
              : 'pending');

      const stability: 'unknown' | 'fragile' | 'developing' | 'stable' = status === 'review'
        ? 'fragile'
        : status === 'mastered'
          ? 'stable'
          : status === 'learning'
            ? 'developing'
            : 'unknown';

      const sourceType = evidence.some((signal) => signal.sourceType === 'session-knowledge')
        ? 'session-knowledge'
        : evidence.some((signal) => signal.sourceType === 'memory-trace')
          ? 'memory-trace'
          : evidence.some((signal) => signal.sourceType === 'derived')
            ? 'derived'
            : 'task-label';

      const state: LearnerConceptState = {
        conceptKey,
        label: labels[0] || conceptKey,
        // 概念身份（canonical）：优先取信号自带的（痕迹来源），缺失时由聚合后的统一解析补齐
        conceptId: allSignals.map((signal) => signal.conceptId).find(Boolean),
        sourceType,
        masteryScore,
        stability,
        status,
        relatedTaskIds,
        relatedMilestoneIds,
        lastSeenAt,
      };
      return { state, allSignals, isGhost: isDerivedOnly };
    });

    return buildLearnerKnowledgeMemorySynthesis({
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
    });
  }
}

export const learnerKnowledgeMemoryService = new LearnerKnowledgeMemoryService();

