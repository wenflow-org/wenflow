/**
 * ReviewCompletedConsumer —— 复习结果事件消费者（断链修复 P0-1/2）
 *
 * 背景：复习课收束后，复习结果此前只通过 applyReviewExtraction 旁路直写
 * memory_traces（fire-and-forget，失败静默丢失，不进事件链，不可追溯）。
 * 本消费者把复习结果沉淀为可追溯、可重放、幂等的领域数据：
 *   - learner_evidence：复习观测（review:completed 类型）。实际消费方是复习调度
 *     （review-plan.service：成功率/间隔）与管理端画像明细（profile-learner-models.repo）；**不**在
 *     快照画像聚合（LearnerKnowledgeMemoryService）的白名单里——那里复习课掌握度由
 *     session.knowledgeState 承担。未来 BKT 亦以此为数据源。
 *   - memory_traces：复习调度数据源（rating 语义：mastered→Good、推进→Hard、未推进→Again）
 *
 * 幂等：domain_event_inbox 记录（consumerId=review-completed-consumer-v1 + eventId 唯一）。
 * 事件级幂等之外，再加**稳定键幂等**（FIX 报告 §5-7 残留修复）：一次课堂收束失败/二次收束
 * （end_only 后再 complete_task、超时兜底叠加直连回写等）会对同一会话重复入队 review:completed，
 * 两条事件的 eventId 与 occurredAt 都不同——事件级幂等拦不住。故按「会话 + 概念」稳定键
 * （见 `reviewEvidenceKeyForConcept`）对每个 reviewItem 恰好应用一次；重复条目直接跳过。
 *
 * 概念身份（#94 写入侧稳定键，2026-10-19）：本消费者此前完全按自由文本 conceptKey 写行、
 * **从不写 conceptId**（复习来源的痕迹长期停在第 40+ 行注释所说的「未挂靠」）。现在按
 * item.kcId（看板透传的 KC 局部序号）先做锚定解析——`resolveConceptIdSafe`：命中稳定键即
 * 用其身份（措辞漂移不分叉）、未命中或缺失回落文本名（现行为）；解析失败 → create 落
 * conceptId=null（未挂靠）、update 不触碰既有值（绝不写回 null）。锚定在**事务外**完成：
 * 注册表走独立连接写 concepts/concept_aliases，SQLite 写事务期间再写库会争锁。
 * 事件 payload：
 *   {
 *     sessionId, mode: 'review', reviewItems: [
 *       { conceptKey, kcId?, label, status, progress, masteryScore, rating: 'again'|'hard'|'good'|'easy' }
 *     ]
 *   }
 */
import { createHash } from 'crypto';
import prisma from '../../config/database';
import { withTransaction } from '../../utils/with-transaction';
import type { DurableDomainEvent } from '../../events/contracts';
import { logger } from '../../utils/logger';
import { clamp01 } from '../memory/actr';
import { fsrsSchedule, fsrsStateFromLegacy, FSRS_MIN_STABILITY, type FsrsGradeCode, type FsrsMemoryState } from '../memory/fsrs';
import { resolveConceptIdSafe, mapKnowledgeStatusToMastery } from '../memory/memory-trace.service';
import { isPlaceholderConceptKey, normalizeConceptKey } from '../../core/concept-key';
import { getActiveForConcepts, type ActiveMisconceptionLookupClient } from './misconception-ledger.service';
import { recordDegradation, degradationCause } from '../../skills/degradation-telemetry';
import { getSimulatedAsOf, runWithSimulatedClock } from '../../core/clock';
import { resolveUserSimulatedNow } from '../../core/simulation-clock-resolver';
import { inferReviewProvenance, resolveActorTypeForUser } from './evidence-provenance';

const CONSUMER_ID = 'review-completed-consumer-v1';

/**
 * 单条复习结果的稳定身份：`review:result:<conceptKey>`（与写入 learner_evidence 的 evidenceKey 同源）。
 * 配合会话 id 构成「同一会话 × 同一概念」的稳定键——跨事件（eventId 不同）去重用。
 */
function reviewEvidenceKeyForConcept(conceptKey: string): string {
  return `review:result:${conceptKey}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** 活跃误解对稳定性的惩罚（与旧直写路径 bumpReviewInterval 同值）：下次复习更早，做对比式纠错 */
export const MISCONCEPTION_STABILITY_MULTIPLIER = 0.85;

/** rating → FSRS grade（again=Again, hard=Hard, good=Good, easy=Easy） */
const RATING_TO_GRADE: Record<ReviewRating, FsrsGradeCode> = {
  again: 1,
  hard: 2,
  good: 3,
  easy: 4,
};

export type ReviewRating = 'again' | 'hard' | 'good' | 'easy';

export interface ReviewCompletedItem {
  conceptKey: string;
  label?: string | null;
  /**
   * 可选稳定身份键（#94 写入侧稳定键，2026-10-19）：复习课采集项从看板透传的 KC 局部序号
   * （模型对 `scenario.taskKcs[].kcId` 的原样回填）。写入侧据此锚定概念身份
   * （`resolveConceptIdSafe`：先稳定键、未命中回落文本名）；缺失/未解析出即落「未挂靠」
   * 语义（conceptId 不写），行为与引入前一致。
   */
  kcId?: string | null;
  status: string;
  progress: number;
  masteryScore: number;
  rating: ReviewRating;
}

export interface ReviewCompletedPayload {
  sessionId: string;
  mode: string;
  /**
   * 事件发生会话所属路径（#157）：消费侧据此刷新「路径」作用域的画像快照。
   * 旧事件（引入前入队）无此字段 → 消费侧回落 global 作用域。
   */
  pathId?: string | null;
  /**
   * 独立作答身份（外部评审 P1.1，2026-11-22）：延迟保持探针的事件仍带原课堂 sessionId，
   * 但 48–72h 后的真实新作答不能被「同一会话同一概念只记一次」的课堂稳定键吞掉。
   * 带 reviewAttemptId 的事件只与**同一身份**的既有证据行去重（防重放）；
   * 旧事件（无该字段）保持原口径。行身份（evidenceKey=`review:result:<conceptKey>`）不变，
   * attemptId 写进 payload——概念归并/复习计划等按 evidenceKey 家族读取的下游不受影响。
   */
  reviewAttemptId?: string | null;
  reviewItems: ReviewCompletedItem[];
}

/** applyReview 的应用结果：让生产方（如延迟保持探针）能区分「真应用」与「被去重/为空」。 */
export interface ReviewApplySummary {
  totalItems: number;
  appliedItems: number;
  skippedDuplicateItems: number;
  skippedNegativeInterval: number;
}

const EMPTY_APPLY_SUMMARY: ReviewApplySummary = {
  totalItems: 0,
  appliedItems: 0,
  skippedDuplicateItems: 0,
  skippedNegativeInterval: 0,
};

type ReviewEventData = Omit<ReviewCompletedPayload, 'sessionId' | 'reviewItems' | 'mode'> & {
  sessionId?: string;
  mode?: string;
  reviewItems: ReviewCompletedItem[];
};

/** 事件载荷在持久化层是 Record<string, unknown>：按审查过的形状精确收窄，回归到 ReviewCompletedPayload 语义 */
function parseReviewEventData(value: unknown): ReviewEventData {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    sessionId: typeof record.sessionId === 'string' ? record.sessionId : undefined,
    mode: typeof record.mode === 'string' ? record.mode : undefined,
    reviewAttemptId: typeof record.reviewAttemptId === 'string' ? record.reviewAttemptId : null,
    reviewItems: Array.isArray(record.reviewItems) ? (record.reviewItems as ReviewCompletedItem[]) : [],
  };
}

function parseEvidenceAttemptId(payload: string | null | undefined): string {
  try {
    const parsed = payload ? JSON.parse(payload) : null;
    return typeof parsed?.reviewAttemptId === 'string' ? parsed.reviewAttemptId : '';
  } catch {
    return '';
  }
}

/** knowledgeState status → rating（与 SessionFinalizationService.applyReviewExtraction 语义对齐） */
export function mapReviewStatusToRating(
  status: string,
  progress: number,
): { rating: ReviewRating; masteryScore: number } {
  // 复习链路与课堂结算必须共用同一份 mastery 映射（2026-11-11 P0）：
  // 此前 learning 在课堂写 0.35、在复习链路写 0.5，同一状态两套分数且不单调。
  const mappedStatus = status === 'mastered'
    ? 'mastered'
    : status === 'learning'
      ? 'learning'
      : status === 'pending'
        ? 'pending'
        : 'review';
  const { masteryScore } = mapKnowledgeStatusToMastery(mappedStatus, progress);
  switch (status) {
    case 'mastered':
      return { rating: Number(progress) >= 100 ? 'easy' : 'good', masteryScore };
    case 'learning':
      return { rating: 'hard', masteryScore };
    default:
      return { rating: 'again', masteryScore };
  }
}

export class ReviewCompletedConsumer {
  /**
   * M-15（夜间审计）：消费者跑在 outbox worker 后台上文，无模拟钟 ALS。本消费者自身
   * 全部按 event.occurredAt 落库（C4 纪律），但事件载荷不带模拟日/实例钟信息——这里按
   * 实例（userId）当前模拟时刻叠绑 ALS 上下文，保证消费链内任何 now 类读取（含未来
   * 新增写入点与链上 helper）与实例的模拟口径一致。未启用日期模拟的实例解析为 null
   * → 原样直调，真实用户/未开启日期模拟行为零变化；已在模拟钟上下文内不覆盖。
   */
  async handle(event: DurableDomainEvent): Promise<ReviewApplySummary> {
    if (!event.userId) return EMPTY_APPLY_SUMMARY;
    if (getSimulatedAsOf()) return this.applyReview(event);
    const asOf = await resolveUserSimulatedNow(event.userId);
    if (!asOf) return this.applyReview(event);
    return await runWithSimulatedClock(asOf, () => this.applyReview(event));
  }

  async applyReview(event: DurableDomainEvent): Promise<ReviewApplySummary> {
    // handle() 已挡掉没有 userId 的事件；这里再收窄一次是因为 applyReview 也会被直接调用，
    // 且 event.userId 的类型收窄进不了下方的事务回调。
    const userId = event.userId;
    if (!userId) return EMPTY_APPLY_SUMMARY;
    const data = parseReviewEventData(event.data);
    const items = Array.isArray(data.reviewItems) ? data.reviewItems : [];
    if (items.length === 0) return { ...EMPTY_APPLY_SUMMARY, totalItems: 0 };

    // D4-01：用户已被删除（虚拟学习者级联 / 软删硬清理）时不再为已删用户写证据/记忆/投影。
    // 删除事务与在途 outbox 消费存在竞态，消费侧入口的存在性复核是最终防线。
    const userExists = await prisma.users.findUnique({ where: { id: userId }, select: { id: true } });
    if (!userExists) {
      logger.info('[ReviewCompletedConsumer] 用户已不存在，跳过复习结果消费', {
        userId,
        eventId: event.id,
      });
      return { ...EMPTY_APPLY_SUMMARY, totalItems: items.length };
    }

    // #94 写入侧稳定键：概念锚定解析必须在**事务外**做（注册表用独立连接写 concepts/
    // concept_aliases；SQLite 写事务期间再写库会争锁）。best-effort：读不到路径/解析失败
    // 一律退回文本名（map 里没有该键 → conceptId 不写 = 「未挂靠」），绝不影响复习落库。
    const anchorPath = await this.readSessionPathIdForAnchor(data.sessionId);
    const conceptAnchors = anchorPath.known
      ? await this.resolveConceptAnchors(userId, items, anchorPath.pathId)
      : new Map<string, string | null>();
    const actorType = await resolveActorTypeForUser(userId);
    const reviewProvenance = inferReviewProvenance(event, data);

    /* 2026-11-22 E2E 实证修复：这里原来是 `await`（无 return）——withTransaction 的回调
       返回值被整段丢弃，applyReview 恒为 undefined，retention-probe 的
       downgraded = summary.appliedItems > 0 读 undefined 抛错、永远报「未降级」，
       P1.1 的诚实口径在生产路径上是断的（单测两套桩都没覆盖真实返回路径，GUI 走查抓到）。
       withTransaction<R> 本就透传回调结果（utils/with-transaction.ts:192），补 return 即可。 */
    return await withTransaction(async (tx) => {
      const consumed = await tx.domain_event_inbox.findUnique({
        where: { consumerId_eventId: { consumerId: CONSUMER_ID, eventId: event.id } }
      });
      if (consumed) return { ...EMPTY_APPLY_SUMMARY, totalItems: items.length };

      // 本次复习发生的路径（会话 → 路径）：只在**首次创建**痕迹时写入，
      // 已有痕迹保留最早来源（originPathTitle = "最早出现的路径"）
      const sessionPathId = data.sessionId
        ? (await tx.teaching_sessions.findUnique({
            where: { id: data.sessionId },
            select: { learningPathId: true },
          }))?.learningPathId ?? null
        : null;
      // B1/Q3：本轮有多少条目的"误解干扰"读取降级（数据不全时仍写证据，但显式打标）
      let degradedItems = 0;

      let skippedNegativeInterval = 0;
      // 稳定键幂等：同一会话同一概念只应用一次（重复收束/重投的第二个事件在这里被拦下）
      let skippedDuplicateItems = 0;
      let appliedItems = 0;
      // 独立作答身份（外部评审 P1.1）：探针事件带原课堂 sessionId 但必须独立于课堂温故应用。
      const attemptId = typeof data.reviewAttemptId === 'string' ? data.reviewAttemptId.trim() : '';
      const seenInEvent = new Set<string>();
      for (const item of items) {
        const rawConceptKey = String(item.conceptKey || '').trim();
        if (!rawConceptKey) continue;
        // 概念键归一化必须与主写入路径（memory-trace.service recordExtraction）同口径：
        // 旧实现拿原始文本查/写 memory_traces，名称含「」、冒号从句或尾标点时查不到原 trace，
        // 于是从空卡重排并新建第二条行。raw 仅用于兼容读取与留痕，身份一律用归一键。
        const conceptKey = normalizeConceptKey(rawConceptKey);
        if (!conceptKey) continue;
        // #109：路径骨架 concept-N 不是概念身份——本消费者直写 memory_traces（不经过
        // recordExtraction 的护栏），必须在这里同样丢弃，否则复习事件仍是占位行的生成源。
        if (isPlaceholderConceptKey(conceptKey)) continue;

        // 事件内重复（同一事件里同名概念重复出现）：只处理第一条
        const evidenceKey = reviewEvidenceKeyForConcept(conceptKey);
        if (seenInEvent.has(evidenceKey)) {
          skippedDuplicateItems += 1;
          continue;
        }
        seenInEvent.add(evidenceKey);

        // 跨事件重复：learner_evidence 里已有的 (sessionId, evidenceKey) 行决定是否跳过。
        // 带 reviewAttemptId 的事件只与**同一作答身份**的行去重（防重放）——否则 48–72h 后
        // 的真实探针作答会被课堂温故的稳定键吞掉；旧事件（无该字段）保持原口径：
        // 该会话该概念已有任何复习证据行即跳过。行身份不变（见 ReviewCompletedPayload 注释）。
        if (data.sessionId) {
          const priorRows = await tx.learner_evidence.findMany({
            where: {
              userId: userId,
              sessionId: data.sessionId,
              evidenceKey,
              evidenceType: 'review:completed',
            },
            select: { payload: true },
            take: 20,
          });
          const alreadyApplied = attemptId
            ? priorRows.some((row) => parseEvidenceAttemptId(row.payload) === attemptId)
            : priorRows.length > 0;
          if (alreadyApplied) {
            skippedDuplicateItems += 1;
            continue;
          }
        }

        // 现有记忆状态：既是 FSRS 前值，也是 elapsedDays 的来源（必须在写证据前读到）。
        // 兼容读取：历史上本消费者曾按原始文本写过行，归一键查不到时回退读 raw 键，
        // 保证这些行被继续更新（而不是从空卡重排 + 新建重复行）。
        const existing = await tx.memory_traces.findUnique({
          where: { userId_conceptKey: { userId: userId, conceptKey } }
        }) ?? (rawConceptKey !== conceptKey
          ? await tx.memory_traces.findUnique({
              where: { userId_conceptKey: { userId: userId, conceptKey: rawConceptKey } }
            })
          : null);
        // 距**上一次接触**的间隔（天）：这是"保持率 × 间隔"曲线的横轴。
        // 此前证据里只有结果、没有间隔 → 无法回答"隔多久还记不记得"，也就无法本地校准调度参数。
        // 无前次记录（首次）为 null，不参与曲线；前次记录缺 lastSeenAt（列可空）同理。
        const elapsedDays = existing && existing.lastSeenAt
          ? Math.round(((event.occurredAt.getTime() - existing.lastSeenAt.getTime()) / DAY_MS) * 100) / 100
          : null;
        // 负间隔守卫（2026-09-29）：事件 occurredAt 早于 lastSeenAt = 乱序事件
        // （旧代码曾以 "Invalid delta_t" 拒绝并死信，重构后校验随旧路径消失——
        //   负间隔写进证据会污染记忆保持率曲线）。跳过该条的记忆写入，仅计数上报。
        if (elapsedDays !== null && elapsedDays < 0) {
          skippedNegativeInterval += 1;
          continue;
        }

        // 语义干扰矩阵（2026-09-17 自旧直写路径 bumpReviewInterval 下移，保持"单一写入者"）：
        // 活跃误解 → 稳定性 ×0.85、到期更早。复习课与课内温故两条来路行为一致。
        // 读取失败：结构化降级 + 在证据载荷里标记 degraded（数据不全），但不改变 FSRS 领域语义
        // （退化为"无干扰"的保底行为，与旧 .catch(()=>[]) 一致）。
        let activeMisconceptions: Awaited<ReturnType<typeof getActiveForConcepts>> = [];
        let misconceptionLookupDegraded = false;
        try {
          // SQLite connection_limit=1：本回调已持有唯一连接，必须复用 tx；
          // 用全局 prisma 会等不到连接直到事务超时（P2028）。
          activeMisconceptions = await getActiveForConcepts(userId, [conceptKey], 1, {
            rethrowOnError: true,
            db: tx as unknown as ActiveMisconceptionLookupClient,
          });
        } catch (error) {
          misconceptionLookupDegraded = true;
          degradedItems += 1;
          recordDegradation({
            source: 'learner/ReviewCompletedConsumer',
            faultCategory: 'DB_READ_FAILED',
            severity: 'P2_DEGRADED',
            impactedDimensions: ['memoryTraces.interference', `concept:${conceptKey}`],
            mitigationApplied: 'skip-misconception-interference',
            rootCauseMessage: degradationCause(error),
          });
        }
        const interferenceMultiplier = activeMisconceptions.length > 0 ? MISCONCEPTION_STABILITY_MULTIPLIER : 1;

        // #94：本条的概念身份（事务外已解析；null = 未挂靠，写入侧照旧不写 conceptId）
        const anchoredConceptId = conceptAnchors.get(conceptKey) ?? null;

        // 1) 复习观测 → learner_evidence（可追溯、可重放；消费方为复习调度与管理端
        //    画像明细，未来 BKT 亦复用）
        const conceptHash = createHash('sha256').update(conceptKey).digest('hex').slice(0, 12);
        await tx.learner_evidence.create({
          data: {
            id: `lev_${event.id}_${conceptKey.slice(0, 24)}_${conceptHash}`,
            eventId: event.id,
            evidenceKey,
            userId: userId,
            sessionId: data.sessionId || null,
            evidenceType: 'review:completed',
            // 来源路径与 memory_traces.pathId 同源（会话 → 路径）：概念归并的归属路径
            // （attachOriginPaths / pathTitles）读的是 learner_evidence.pathId，此前只写了
            // sessionId 没写 pathId，归属路径永远取不到——复习证据是路径上下文的一手来源。
            pathId: sessionPathId,
            actorType,
            sourceType: reviewProvenance.sourceType,
            scorerType: reviewProvenance.scorerType,
            measurementType: reviewProvenance.measurementType,
            payload: JSON.stringify({
              conceptKey,
              // 归一化前的原始文本随证据留痕：便于回溯「合并了哪些写法」
              ...(rawConceptKey !== conceptKey ? { rawConceptKey } : {}),
              // #94：稳定键随证据留痕（可回溯"这条复习是按哪个 KC 锚定的"）
              ...(typeof item.kcId === 'string' && item.kcId.trim() ? { kcId: item.kcId.trim() } : {}),
              // 独立作答身份随行（外部评审 P1.1）：同一 evidenceKey 家族里区分课堂温故与探针作答
              ...(attemptId ? { reviewAttemptId: attemptId } : {}),
              ...(typeof event.source === 'string' && event.source ? { source: event.source } : {}),
              ...(typeof data.mode === 'string' && data.mode ? { mode: data.mode } : {}),
              rating: item.rating,
              status: item.status,
              progress: item.progress,
              masteryScore: item.masteryScore,
              elapsedDays,
              // B1：读取降级时显式标记，供下游识别"干扰项缺失 ≠ 没有误解"
              ...(misconceptionLookupDegraded ? { degraded: true } : {})
            }),
            confidence: item.rating === 'again' ? 0.6 : 0.9,
            occurredAt: event.occurredAt
          }
        });

        // 2) 调度数据源 → memory_traces（FSRS-6 DSR 调度：按成绩更新稳定性/难度/到期时间）
        // C4 时钟漏点（架构审计 2026-10-07）：调度基准必须是**事件发生时刻**而非处理时刻——
        // 本消费者跑在 outbox.worker 进程级 setInterval 下，ALS 模拟时钟结构性不可达；
        // 事件 occurredAt 由生产侧（warmup-writeback）带模拟时入队，elapsedDays 守卫同源。
        const now = event.occurredAt;
        const grade = RATING_TO_GRADE[item.rating];
        const prev: FsrsMemoryState | null = existing
          ? (existing.fsrsStability !== null && existing.fsrsStability !== undefined
            ? {
                stability: existing.fsrsStability,
                difficulty: existing.fsrsDifficulty ?? 5,
                reps: existing.fsrsReps ?? existing.extractionCount,
                lapses: existing.fsrsLapses ?? 0,
                lastReviewAt: existing.lastSeenAt,
              }
            : fsrsStateFromLegacy(existing.masteryScore, existing.extractionCount, existing.lastSeenAt))
          : null;
        const result = fsrsSchedule(prev, grade, now);
        // 干扰惩罚会把极小稳定性（FSRS 地板 0.001）压到地板以下（×0.85 → 0.00085）。
        // 落库值必须夹回地板：ts-fsrs 下一次读到 < S_MIN 的状态会抛 Invalid memory state，
        // 整条事件重试到死信，该概念的调度永久停摆（2026-10-21 实测 2 条事件 / 29 次重试）。
        const adjustedStability = Math.max(FSRS_MIN_STABILITY, result.state.stability * interferenceMultiplier);
        const dueAt = new Date(now.getTime() + Math.round(result.intervalDays * interferenceMultiplier) * DAY_MS);
        // #158：复习落库的 stability 不能再「没到 mastered 一律 fragile」——那会让一次「复习了但只到
        // hard」（status=learning）直接绕过 LearnerKnowledgeMemoryService 的脆弱证据门
        // （extractionCount≥3 且已过 7 天），把「刚学一半」判成 fragile / misconceptionRisk:high。
        // 与课内 canonical 映射（mapKnowledgeStatusToMastery）同口径：mastered→stable、
        // learning→developing；只有本次真未答出（rating=again）才维持 fragile。
        const traceStability = item.rating === 'again'
          ? 'fragile'
          : item.status === 'mastered' ? 'stable' : 'developing';
        const traceUpdate = {
          label: item.label ?? undefined,
          // #94：只在解析成功时覆盖（未解析出不得把已锚定的行写回 null，同写入主链契约）
          ...(anchoredConceptId !== null ? { conceptId: anchoredConceptId } : {}),
          masteryScore: clamp01(item.masteryScore),
          stability: traceStability,
          lastSeenAt: now,
          extractionCount: { increment: 1 },
          source: 'review-event',
          dueAt,
          fsrsStability: adjustedStability,
          fsrsDifficulty: result.state.difficulty,
          fsrsReps: result.state.reps,
          fsrsLapses: result.state.lapses,
        } as const;
        // 命中历史 raw 键行：按 id 更新，保持原行身份、也不引入第二次键迁移风险；
        // 其余情况（归一行已存在 / 首次写入）走归一键 upsert。
        if (existing && existing.conceptKey !== conceptKey) {
          await tx.memory_traces.update({
            where: { id: existing.id },
            data: traceUpdate,
          });
        } else {
          await tx.memory_traces.upsert({
            where: {
              userId_conceptKey: { userId: userId, conceptKey }
            },
            create: {
              id: `mt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
              userId: userId,
              conceptKey,
              // #94：解析成功 → 锚定身份必填；未解析出 → null（「未挂靠」的现有列表达，同写入主链契约）
              conceptId: anchoredConceptId,
              label: item.label ?? null,
              masteryScore: clamp01(item.masteryScore),
              stability: traceStability,
              lastSeenAt: now,
              extractionCount: 1,
              source: 'review-event',
              pathId: sessionPathId,
              dueAt,
              fsrsStability: adjustedStability,
              fsrsDifficulty: result.state.difficulty,
              fsrsLapses: result.state.lapses,
              fsrsReps: result.state.reps,
            },
            update: traceUpdate,
          });
        }
        appliedItems += 1;
      }

      // B2 memory scope 投影写入器（拍板 #14，2026-10-08）：learner_projections 的 memory scope
      // 此前全库 0 行——它是唯一没有写入器的 scope，读投影保持率的监测面看到的永远是空
      // （FORGETTING-CURVE day7-14「投影层断裂」实锤）。复习事件落账后把该学习者的记忆面
      // 快照写成投影行：痕迹总数/到期数/逐痕迹 FSRS 状态（cap 100，读方可本地复算保持率）。
      // C4 纪律：generatedAt/lastEventAt 用事件 occurredAt（模拟时），不跟处理墙钟。
      // upsert 幂等：事件重放/重复收束只刷新同一行。projectionKey 惯例同 learner-snapshot-v1。
      const [traceRows, traceCount, dueCount] = await Promise.all([
        tx.memory_traces.findMany({
          where: { userId: userId },
          orderBy: { lastSeenAt: 'desc' },
          take: 100,
          select: {
            conceptKey: true, label: true, masteryScore: true, stability: true,
            lastSeenAt: true, dueAt: true, extractionCount: true,
            fsrsStability: true, fsrsDifficulty: true, fsrsReps: true, fsrsLapses: true,
            pathId: true,
          },
        }),
        tx.memory_traces.count({ where: { userId: userId } }),
        tx.memory_traces.count({ where: { userId: userId, dueAt: { lte: event.occurredAt } } }),
      ]);
      const projectionKey = `memory-projection-v1:${userId}`;
      const projectionPayload = JSON.stringify({
        schemaVersion: 'memory-projection-v1',
        traceCount,
        dueCount,
        traces: traceRows.map((trace) => ({
          conceptKey: trace.conceptKey,
          label: trace.label,
          masteryScore: trace.masteryScore,
          stability: trace.stability,
          lastSeenAt: trace.lastSeenAt?.toISOString() ?? null,
          dueAt: trace.dueAt?.toISOString() ?? null,
          extractionCount: trace.extractionCount,
          // FSRS 原生状态随行带出：读方不回查即可复算保持率/排间隔
          fsrs: {
            stability: trace.fsrsStability,
            difficulty: trace.fsrsDifficulty,
            reps: trace.fsrsReps,
            lapses: trace.fsrsLapses,
          },
          pathId: trace.pathId,
        })),
        lastReviewEventId: event.id,
        lastReviewSessionId: data.sessionId ?? null,
      });
      // #67：没有痕迹时不写空投影（此前 traceCount=0 也会 upsert 一行空 payload，
      // 读侧无法区分「从未复习」与「复习了但没有痕迹」）。事件照常消费。
      if (traceCount > 0) {
        await tx.learner_projections.upsert({
          where: { projectionKey },
          create: {
            id: `lspm_${event.id}`,
            projectionKey,
            userId: userId,
            scope: 'memory',
            pathId: sessionPathId,
            version: 1,
            payload: projectionPayload,
            lastEventId: event.id,
            lastEventAt: event.occurredAt,
            generatedAt: event.occurredAt,
          },
          update: {
            version: { increment: 1 },
            payload: projectionPayload,
            lastEventId: event.id,
            lastEventAt: event.occurredAt,
            generatedAt: event.occurredAt,
          },
        });
      }

      await tx.domain_event_inbox.create({
        data: {
          id: `inbox_${CONSUMER_ID}_${event.id}`,
          consumerId: CONSUMER_ID,
          eventId: event.id
        }
      });

      logger.info('[ReviewCompletedConsumer] 复习结果已落库', {
        userId: userId,
        sessionId: data.sessionId,
        itemCount: items.length,
        ...(degradedItems > 0 ? { degradedItems } : {}),
        ...(skippedNegativeInterval > 0 ? { skippedNegativeInterval } : {}),
        ...(skippedDuplicateItems > 0 ? { skippedDuplicateItems } : {}),
        ...(attemptId ? { reviewAttemptId: attemptId } : {}),
      });
      return {
        totalItems: items.length,
        appliedItems,
        skippedDuplicateItems,
        skippedNegativeInterval,
      };
    }, { label: 'learner.review-completed-consumer' });
  }

  /**
   * #94：为锚定解析取会话路径（事务外用独立连接；best-effort）。
   * `known=false` = 读失败/无会话 → 本次**禁用锚定**（宁缺勿错：不拿无路径键凭空建第二个身份，
   * 回落文本名 = 引入前行为）；`known=true, pathId=null` = 确实没有路径 → 与写入主链
   * （recordExtraction 的 pathId=null 分支）同键，锚定照常。
   */
  private async readSessionPathIdForAnchor(
    sessionId: string | undefined,
  ): Promise<{ known: boolean; pathId: string | null }> {
    if (!sessionId) return { known: false, pathId: null };
    try {
      const session = await prisma.teaching_sessions.findUnique({
        where: { id: sessionId },
        select: { learningPathId: true },
      });
      return { known: true, pathId: session?.learningPathId ?? null };
    } catch (error) {
      logger.warn('[ReviewCompletedConsumer] 锚定路径读取失败（本次禁用 kcId 锚定）', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { known: false, pathId: null };
    }
  }

  /** #94：逐条解析概念身份（同 conceptKey 只解析一次）；返回 conceptKey → conceptId（null = 未解析出） */
  private async resolveConceptAnchors(
    userId: string,
    items: ReviewCompletedItem[],
    pathId: string | null,
  ): Promise<Map<string, string | null>> {
    const anchors = new Map<string, string | null>();
    for (const item of items) {
      // 与消费循环同口径：锚定表按归一键建立，否则含引号/从句的条目永远取不到 conceptId。
      const conceptKey = normalizeConceptKey(String(item?.conceptKey || '').trim());
      if (!conceptKey || anchors.has(conceptKey)) continue;
      const kcId = typeof item.kcId === 'string' && item.kcId.trim() ? item.kcId.trim() : null;
      anchors.set(conceptKey, await resolveConceptIdSafe(userId, conceptKey, pathId, kcId));
    }
    return anchors;
  }
}

export const reviewCompletedConsumer = new ReviewCompletedConsumer();
