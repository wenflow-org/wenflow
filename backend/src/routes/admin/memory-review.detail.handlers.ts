/**
 * Admin Memory Review 只读明细类 handler（P2 #8 路由减薄：从 admin/memory-review.ts 拆出）。
 * 覆盖：概念图 / 单用户明细 / 候选读取。
 * 本模块只承载 handler 实现；路由注册与中间件挂载仍在 admin/memory-review.ts。
 */
import type { NextFunction, Request, Response } from 'express';
import {
  findUserMemoryProfile,
  listUserMemoryTraces,
  findUserIdOnly,
  computeFragmentationMetrics,
} from '../../services/admin/memory-review.repo';
import { AppError, ForbiddenError, NotFoundError, isAppError } from '../../core/app-error';
import { logger } from '../../utils/logger';
import { normalizeConceptKey } from '../../services/memory/memory-trace.service';
import { reviewPlanService } from '../../services/memory/review-plan.service';
import { resolveUserSimulatedNow } from '../../core/simulation-clock-resolver';
import {
  conceptConsolidatorService,
  type AppliedConceptAliasMerge,
  type AppliedConceptMerge,
} from '../../services/learner/ConceptConsolidatorService';
import { conceptGraphService } from '../../services/learner/concept-graph.service';
import {
  listEmergentCandidateGraph,
  type EmergentCandidateGraphItem,
} from '../../services/learner/emergent-candidate-graph.service';
import { now as clockNow } from '../../core/clock';
import {
  ensureAdmin,
  retentionOf,
  pendingReviewQueueDepth,
  DUE_SORT_KEYS,
  type DueSortKey,
} from './memory-review.helpers';

/**
 * GET /api/admin/memory-review/:userId/concept-graph
 * 概念图视图（前端画布用）：节点 = 该用户的概念（带掌握度/稳定性），边 = prerequisite / part_of。
 * 只读聚合，数据来自已落地的 concepts / concept_edges / memory_traces（不新增实体）。
 */
export async function getMemoryReviewConceptGraph(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!(await ensureAdmin(req.user?.userId))) throw new ForbiddenError('需要管理员权限');
    const { userId } = req.params;
    const pathId = typeof req.query.pathId === 'string' && req.query.pathId.trim() ? req.query.pathId.trim() : null;
    const view = await conceptGraphService.buildGraphView(userId, { pathId });
    // 涌现候选只读 overlay：失败 fail-open 返回空数组并记 warn，绝不破坏主图响应。
    let emergentCandidates: EmergentCandidateGraphItem[] = [];
    try {
      emergentCandidates = await listEmergentCandidateGraph(userId, { pathId, anchorNodes: view.nodes });
    } catch (error) {
      logger.warn('[admin/memory-review] 涌现候选 overlay 读取失败，已降级为空列表', {
        userId,
        pathId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    res.json({
      success: true,
      data: {
        ...view,
        emergentCandidates,
        meta: { ...view.meta, emergentCandidateCount: emergentCandidates.length },
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('读取概念图失败:', error);
    next(new AppError('读取概念图失败', { status: 500 }));
  }
}

/**
 * GET /api/admin/memory-review/:userId
 * 单用户明细：温故计划（预算/成功率/今日接几个/排队/需重学）+ 到期清单预览
 * + 同族重复分组（「知识点过多过杂」的直接证据）+ 归并审计全文。
 */
export async function getMemoryReviewDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!(await ensureAdmin(req.user?.userId))) {
      throw new ForbiddenError('需要管理员权限');
    }
    const { userId } = req.params;
    const user = await findUserMemoryProfile(userId);
    if (!user) {
      throw new NotFoundError('用户不存在');
    }

    /* 模拟钟单点（2026-11-09）：虚拟学习者的记忆池此前按**真实今天**判到期/可提取率/今日额度，
       而它自己的模拟日可能在真实今天之后（跨日推进过的实例）——同一页面上「复习到期」与
       学习进度各说一套。这里解析该用户的模拟时刻（会话钟 > 画像钟 > 无 = 真实墙钟），
       显式下传给计划与到期清单；非虚拟账号解析为 null，行为与现状完全一致。 */
    const simulatedAsOf = await resolveUserSimulatedNow(userId).catch(() => null);
    const now = simulatedAsOf ?? clockNow();

    const [plan, traces, audit] = await Promise.all([
      reviewPlanService.buildReviewPlan(userId, { now }).catch(() => null),
      listUserMemoryTraces(userId),
      conceptConsolidatorService.getAudit(userId).catch(() => null),
    ]);
    // 归并凭据视图（按次留档，权威）：界面据此判断"还能不能回滚"，
    // 而不是看审计 blob 的滚动窗口——窗口外的旧归并同样可以回滚。
    const mergeCredentials: AppliedConceptMerge[] = await conceptConsolidatorService
      .listAppliedMerges(userId, { includeRolledBack: true })
      .catch(() => [] as AppliedConceptMerge[]);
    const toMergeView = (merge: AppliedConceptMerge) => ({
      mergeId: merge.mergeId ?? null,
      canonical: merge.canonical,
      aliases: merge.aliases,
      appliedAt: merge.appliedAt,
      rolledBackAt: merge.rolledBackAt ?? null,
      deletedRows: merge.deletedRows.length,
    });
    const credentialIds = new Set(mergeCredentials.map((merge) => merge.mergeId));
    const appliedMerges = {
      rollbackable: mergeCredentials.filter((merge) => !merge.rolledBackAt).map(toMergeView),
      rolledBack: mergeCredentials.filter((merge) => merge.rolledBackAt).map(toMergeView),
      /** 本改动之前执行的旧归并：凭据只在审计窗口内（仍可回滚，但没有长期留档） */
      legacyWindowOnly: (audit?.appliedMerges ?? [])
        .filter((merge) => !merge.mergeId || !credentialIds.has(merge.mergeId))
        .map(toMergeView),
    };

    // alias 式归并（S3 非破坏策略）：凭据独立留档，回滚语义不同（还原 conceptId + 删别名，不重建行）
    const aliasCredentials: AppliedConceptAliasMerge[] = await conceptConsolidatorService
      .listAppliedAliasMerges(userId, { includeRolledBack: true })
      .catch(() => [] as AppliedConceptAliasMerge[]);
    const toAliasView = (merge: AppliedConceptAliasMerge) => ({
      aliasMergeId: merge.aliasMergeId ?? null,
      canonical: merge.canonical,
      aliases: merge.aliases,
      appliedAt: merge.appliedAt,
      rolledBackAt: merge.rolledBackAt ?? null,
      repointedRows: merge.touchedRows.length,
    });
    const aliasCredentialIds = new Set(aliasCredentials.map((item) => item.aliasMergeId));
    const appliedAliasMerges = {
      rollbackable: aliasCredentials.filter((item) => !item.rolledBackAt).map(toAliasView),
      rolledBack: aliasCredentials.filter((item) => item.rolledBackAt).map(toAliasView),
      legacyWindowOnly: (audit?.appliedAliasMerges ?? [])
        .filter((item) => !item.aliasMergeId || !aliasCredentialIds.has(item.aliasMergeId))
        .map(toAliasView),
    };

    // 到期清单与可提取率同基准：`now` 在入口解析（该用户的模拟时刻，非虚拟账号 = 真实墙钟）
    const dueTraces = traces
      .filter((trace) => trace.dueAt && trace.dueAt <= now && trace.extractionCount > 0)
      .map((trace) => ({
        conceptKey: trace.conceptKey,
        label: trace.label || trace.conceptKey,
        retention: retentionOf(trace, now),
        masteryScore: trace.masteryScore,
        extractionCount: trace.extractionCount,
        dueAt: trace.dueAt,
        lastSeenAt: trace.lastSeenAt,
        source: trace.source,
        /* 强度来源标注（B5-F3-3）：true = 显式落库 fsrsStability，retention 为 FSRS 可提取率；
           false = 旧痕迹（无 FSRS 状态），retentionOf 走 fsrsStateFromLegacy 回退估算。
           与 summary.withFsrsState 同口径判断——两处数字来源不同，界面据此各自标注，
           避免「有 FSRS 状态 1」与「20 行都带记忆强度」读起来自相矛盾。 */
        fsrsScheduled: trace.fsrsStability !== null && trace.fsrsStability !== undefined,
      }));

    /* 到期清单预览的排序（2026-10-18 用户走查「排序呢」）：卡片只发前 20 条，
       所以排序必须发生在截断之前——客户端排那 20 条只会在这 20 条里换序，
       读起来像「按掌握排序」其实不是（useTableSort 头注明的截断列表禁用判例）。
       键与界面列一一对应：记忆强度 / 掌握 / 提取次数 / 到期；未知值回落默认（不 400：
       深链里带个旧键不该让整页读不出来），回显 applied 供界面如实标注当前口径。 */
    const dueSortKey = DUE_SORT_KEYS.includes(req.query.dueSort as DueSortKey)
      ? (req.query.dueSort as DueSortKey)
      : 'retention';
    const dueSortOrder = req.query.dueOrder === 'desc' ? 'desc' : 'asc';
    const dueSortOf: Record<DueSortKey, (row: (typeof dueTraces)[number]) => number> = {
      retention: (row) => row.retention,
      mastery: (row) => row.masteryScore,
      extractions: (row) => row.extractionCount,
      due: (row) => new Date(row.dueAt as Date).getTime(),
    };
    const dueSortFactor = dueSortOrder === 'desc' ? -1 : 1;
    const sortedDueTraces = [...dueTraces].sort((a, b) => (dueSortOf[dueSortKey](a) - dueSortOf[dueSortKey](b)) * dueSortFactor);

    // 同族分组：按归一化键归族，只看 size > 1（重复/近义就是「过多过杂」的直接证据）
    const families = new Map<string, Array<typeof traces[number]>>();
    for (const trace of traces) {
      const family = normalizeConceptKey(trace.conceptKey);
      if (!family) continue;
      const bucket = families.get(family) ?? [];
      bucket.push(trace);
      families.set(family, bucket);
    }
    const duplicatedFamilies = Array.from(families.entries())
      .filter(([, bucket]) => bucket.length > 1)
      .map(([family, bucket]) => ({
        family,
        size: bucket.length,
        members: bucket.map((trace) => ({
          conceptKey: trace.conceptKey,
          extractionCount: trace.extractionCount,
          masteryScore: trace.masteryScore,
          lastSeenAt: trace.lastSeenAt,
        })),
      }))
      .sort((a, b) => b.size - a.size)
      .slice(0, 30);

    res.json({
      success: true,
      data: {
        user,
        summary: {
          traces: traces.length,
          due: dueTraces.length,
          duplicatedFamilies: duplicatedFamilies.length,
          duplicatedTraces: duplicatedFamilies.reduce((sum, family) => sum + family.size, 0),
          neverExtracted: traces.filter((trace) => trace.extractionCount === 0).length,
          withFsrsState: traces.filter((trace) => trace.fsrsStability !== null).length,
          /* B5-F3-3：无 FSRS 状态、但看过（lastSeenAt 非空）→ 记忆强度由 fsrsStateFromLegacy
             回退估算的痕迹数。与 withFsrsState 是两种来源，界面各自标注，
             避免「有 FSRS 状态 1」与到期预览 20 行都带记忆强度读起来自相矛盾。 */
          strengthFromLegacy: traces.filter(
            (trace) => (trace.fsrsStability === null || trace.fsrsStability === undefined) && trace.lastSeenAt !== null
          ).length,
        },
        reviewPlan: plan,
        duePreview: sortedDueTraces.slice(0, 20),
        /* 回显实际生效的排序（父级保持既有字段形状，只加不删）——界面卡头据此标注口径，
           参数非法回落默认时也不会把默认序说成用户选的那一档 */
        dueSort: { key: dueSortKey, order: dueSortOrder },
        duplicatedFamilies,
        audit,
        appliedMerges,
        appliedAliasMerges,
        // outlet(D)：碎片率（重复 label 比率 / 未挂靠散键数 / 待审队列深度），供 adminui 渲染
        fragmentation: {
          ...computeFragmentationMetrics(traces),
          pendingReviewQueueDepth: pendingReviewQueueDepth(audit),
        },
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin/memory-review] 明细查询失败:', error);
    next(new AppError('获取记忆与复习明细失败', { status: 500 }));
  }
}

/**
 * GET /api/admin/memory-review/:userId/candidates
 * 候选读取（outlet C「GET 候选，复用现有 proposal 读取」）：数据与 detail().audit 同源
 * （proposals / ambiguous / dropCandidates 三组 + rejected 留痕），proposals 附双档分类
 * track（auto = autoApplicable 且完全同形，预闸门自动执行；review = 人审队列），
 * 并附碎片率指标（供 adminui 渲染）。
 */
export async function getMemoryReviewCandidates(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!(await ensureAdmin(req.user?.userId))) {
      throw new ForbiddenError('需要管理员权限');
    }
    const { userId } = req.params;
    const user = await findUserIdOnly(userId);
    if (!user) {
      throw new NotFoundError('用户不存在');
    }
    const [candidates, traces] = await Promise.all([
      conceptConsolidatorService.listCandidates(userId).catch(() => null),
      listUserMemoryTraces(userId),
    ]);
    const auditForDepth = candidates
      ? { proposals: candidates.proposals, ambiguous: candidates.ambiguous, dropCandidates: candidates.dropCandidates, rejected: candidates.rejected }
      : null;
    res.json({
      success: true,
      data: {
        ...(candidates ?? {
          generatedAt: null,
          mode: null,
          proposals: [],
          ambiguous: [],
          dropCandidates: [],
          rejected: [],
          stats: null,
        }),
        fragmentation: {
          ...computeFragmentationMetrics(traces),
          pendingReviewQueueDepth: pendingReviewQueueDepth(auditForDepth),
        },
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin/memory-review] 候选读取失败:', error);
    next(new AppError('读取候选失败', { status: 500 }));
  }
}
