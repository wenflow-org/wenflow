/**
 * Admin Memory Review 跨用户总览 handler（P2 #8 路由减薄：从 admin/memory-review.ts 拆出）。
 * 本模块只承载 handler 实现；路由注册与中间件挂载仍在 admin/memory-review.ts。
 */
import type { NextFunction, Request, Response } from 'express';
import {
  listExcludedUserIds,
  groupTraceCountsByUser,
  groupDueCountsByUser,
  groupUnattachedCountsByUser,
  findConsolidationAuditProjections,
  findMergeRecordEvidence,
  findUsersByIdsWithFlags,
  findTracesForStrengthAgg,
  findMemoryProjections,
  computeFragmentationMetrics,
  type FragmentationMetrics,
} from '../../services/admin/memory-review.repo';
import { isTestAccountUser, parseExcludeTest, parseUserScope } from '../../utils/test-account';
import { AppError, ForbiddenError, isAppError } from '../../core/app-error';
import { logger } from '../../utils/logger';
import { parseMergeRecord } from '../../services/learner/ConceptConsolidatorService';
import { now as clockNow } from '../../core/clock';
import {
  ensureAdmin,
  parseAudit,
  pendingReviewQueueDepth,
  isOverviewSortKey,
  strengthAggByUser,
  type OverviewSortKey,
  type StrengthAgg,
} from './memory-review.helpers';

/**
 * GET /api/admin/memory-review
 * 跨用户总览：记忆层规模 + 到期积压 + 归并审计汇总（默认按待复习量倒序）。
 * query: limit?（默认 30，上限 100）、offset?（默认 0，#41 分页）、includeVirtual?（默认排除虚拟学习者）、
 *        sort?（name / traces / due / weak / strength / lastReviewed，默认 due）、order?（asc / desc，默认 desc）。
 * 服务端分页 → 排序必须在切片前做（客户端排序只会排当前页，判例见 useTableSort 头注）。
 */
export async function getMemoryReviewOverview(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!(await ensureAdmin(req.user?.userId))) {
      throw new ForbiddenError('需要管理员权限');
    }
    const rawLimit = req.query.limit ? Number(req.query.limit) : 30;
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 30;
    /* 审核 #41（T1 硬约束「列表必须分页」）：此前只接 limit，101 位有痕迹用户里第 51 位起
       永远不可达也不可搜。增 offset（同 clamp，非负）；排序在切片前做（待复习量倒序），
       totals 仍按全量 ranked 聚合，翻页不改总量口径。 */
    const rawOffset = req.query.offset ? Number(req.query.offset) : 0;
    const offset = Number.isFinite(rawOffset) ? Math.max(rawOffset, 0) : 0;
    // 默认口径 = 全部非虚拟账号（2026-10-21 拍板：测试/审计账号只是行内备注，不再单列视角；
    // 用户明确「照常计入，只加备注」）。includeVirtual 是按 id 直查虚拟账号的逃生口（旧口径）。
    /* 排序键（2026-10-18 用户走查「跨用户总览 5 列缺排序」）：默认 due（原型口径）。
       weak / strength / lastReviewed 的读数在本页切片之后才算出，要按它们排序得先对全量用户
       做一次痕迹聚合——只在被请求时加载，默认翻页不多查一遍库。 */
    const sortKey: OverviewSortKey = isOverviewSortKey(req.query.sort) ? req.query.sort : 'due';
    const sortOrder: 'asc' | 'desc' = req.query.order === 'asc' ? 'asc' : 'desc';
    /* 跨用户总览按**真实 now** 聚合（2026-11-09 说明）：这一屏是跨账号的积压排行，账号之间有
       不同的模拟日（甚至有的没有），没有一个「当前模拟时刻」能同时适用于所有行；且默认已把虚拟
       学习者排除在外。逐账号的到期/额度在 `GET /:userId` 里按该账号的模拟时刻算（见那里的 now）。 */
    const now = clockNow();

    let baseWhere: Record<string, unknown>;
    // 默认视图排除的用户 id；审计投影与痕迹计数共用同一份排除清单（P1-5：两处口径必须同源）
    let excludedUserIds: string[] = [];
    if (String(req.query.includeVirtual || '') === 'true') {
      // 按 id 直查虚拟账号（学习者详情的记忆侧逃生口，不删数据只改默认视图）
      baseWhere = {};
    } else {
      /* 默认 = 真实账号。2026-12-05 页面改为三档 scope，本函数把三档翻译成「排除谁」
         （见 repo.listExcludedUserIds 的说明）；旧 excludeTest 仍兼容。 */
      excludedUserIds = await listExcludedUserIds(
        parseExcludeTest(req.query.excludeTest),
        req.query.scope === undefined ? undefined : parseUserScope(req.query.scope),
      );
      baseWhere = excludedUserIds.length > 0 ? { userId: { notIn: excludedUserIds } } : {};
    }
    const [traceCounts, dueCounts, audits, mergeRecords, unattachedCounts] = await Promise.all([
      groupTraceCountsByUser(baseWhere),
      groupDueCountsByUser(baseWhere, now),
      findConsolidationAuditProjections(excludedUserIds),
      // 按次留档的归并凭据（权威、长期有效）：概览必须基于它，否则"审计窗口滚出去的旧归并"在界面上消失
      findMergeRecordEvidence(),
      // outlet(D)：未挂靠散键（conceptId 为空）跨用户计数——全量口径，供 totals 聚合
      groupUnattachedCountsByUser(baseWhere),
    ]);

    const dueByUser = new Map(dueCounts.map((row) => [row.userId, row._count._all]));
    const unattachedByUser = new Map(unattachedCounts.map((row) => [row.userId, row._count._all]));
    const auditByUser = new Map(audits.map((row) => [row.userId, row]));
    // 归并凭据按用户汇总：仍可回滚 / 已回滚（凭据不删，保留审计痕迹）
    const mergesByUser = new Map<string, { rollbackable: number; rolledBack: number }>();
    for (const row of mergeRecords) {
      const record = parseMergeRecord(row.payload);
      if (!record) continue;
      const bucket = mergesByUser.get(row.userId) ?? { rollbackable: 0, rolledBack: 0 };
      if (record.rolledBackAt) bucket.rolledBack += 1;
      else bucket.rollbackable += 1;
      mergesByUser.set(row.userId, bucket);
    }
    const ranked = traceCounts
      .map((row) => {
        const audit = parseAudit(auditByUser.get(row.userId)?.payload ?? null);
        const merges = mergesByUser.get(row.userId) ?? { rollbackable: 0, rolledBack: 0 };
        return {
          userId: row.userId,
          traces: row._count._all,
          due: dueByUser.get(row.userId) ?? 0,
          merges,
          // outlet(D)：待审队列深度（人审档建议 + ambiguous 对 + 散键清理建议）
          pendingReviewQueueDepth: pendingReviewQueueDepth(audit),
          unattachedScatterKeys: unattachedByUser.get(row.userId) ?? 0,
          audit: audit
            ? {
                mode: audit.mode,
                generatedAt: audit.generatedAt,
                candidates: audit.stats.candidates,
                proposed: audit.stats.proposed,
                autoApplicable: audit.stats.autoApplicable,
                ambiguous: audit.ambiguous.length,
                drops: audit.dropCandidates.length,
                applied: audit.stats.applied,
                deleted: audit.stats.deleted,
              }
            : null,
        };
      });

    /* —— 排序（切片之前）——
       默认口径沿用原型：待复习量倒序、同量按痕迹数破平；
       姓名 / 薄弱 / 平均强度 / 最近复习需要全量读数，按需加载（见文件顶部类型与参数说明）。 */
    const allRankedIds = ranked.map((row) => row.userId);
    const sortNameById = sortKey === 'name'
      ? new Map((await findUsersByIdsWithFlags(allRankedIds)).map((u) => [u.id, u]))
      : null;
    const needsAggSort = sortKey === 'weak' || sortKey === 'strength' || sortKey === 'lastReviewed';
    const allTraceRows = needsAggSort ? await findTracesForStrengthAgg(allRankedIds) : null;
    const sortAggByUser = allTraceRows ? strengthAggByUser(allTraceRows) : null;
    const sortValueOf = (row: {
      userId: string;
      traces: number;
      due: number;
      audit: { proposed: number } | null;
      unattachedScatterKeys: number;
    }): string | number | Date | null => {
      switch (sortKey) {
        case 'name':
          return String(sortNameById?.get(row.userId)?.name || '').trim();
        case 'traces':
          return row.traces;
        case 'due':
          return row.due;
        case 'proposed':
          return row.audit?.proposed ?? 0;
        case 'scatter':
          return row.unattachedScatterKeys ?? 0;
        case 'weak':
          return sortAggByUser?.get(row.userId)?.weak ?? 0;
        case 'strength': {
          const agg = sortAggByUser?.get(row.userId);
          return agg && agg.seen > 0 ? agg.sum / agg.seen : null;
        }
        case 'lastReviewed':
          return sortAggByUser?.get(row.userId)?.last ?? null;
      }
    };
    const sortDirSign = sortOrder === 'asc' ? 1 : -1;
    ranked.sort((a, b) => {
      const va = sortValueOf(a);
      const vb = sortValueOf(b);
      const aEmpty = va === null || va === undefined || va === '';
      const bEmpty = vb === null || vb === undefined || vb === '';
      // 空值恒末尾（与客户端 useTableSort 同口径）：无强度/从未复习的用户不因翻方向跳到最前
      if (aEmpty || bEmpty) {
        if (aEmpty && bEmpty) return (b.due - a.due) || (b.traces - a.traces);
        return aEmpty ? 1 : -1;
      }
      const base = va instanceof Date && vb instanceof Date
        ? va.getTime() - vb.getTime()
        : typeof va === 'number' && typeof vb === 'number'
          ? va - vb
          : String(va).localeCompare(String(vb), 'zh');
      return base * sortDirSign || (b.due - a.due) || (b.traces - a.traces);
    });

    // 列表只返回 offset 起的 limit 条（#41 分页），但 totals 必须按全量聚合：
    // totals.users 是全量有痕迹用户数，若 traces/due 只对切片求和，
    // 用户数超过 limit 时前端的「覆盖 N 位用户」与到期比例条口径不一致（到期占比被低估）。
    const rows = ranked.slice(offset, offset + limit);

    const userIds = rows.map((row) => row.userId);
    const users = sortNameById
      // .filter(Boolean) 不收窄类型：显式类型守卫，去掉按姓名排序分支里查不到的用户（undefined）
      ? userIds.map((id) => sortNameById.get(id)).filter((row): row is NonNullable<typeof row> => Boolean(row))
      : userIds.length > 0
        ? await findUsersByIdsWithFlags(userIds)
        : [];
    const userById = new Map(users.map((row) => [row.id!, row]));

    /* 原型 renderMemory 三列（薄弱项/平均记忆强度/最近复习）的读数：强度 = FSRS 可提取率
       （retentionOf，与「记忆强度分布」卡同一算法）；从未看过（lastSeenAt 空）的痕迹
       无强度可算，不进分子分母（与分布卡「不硬造」口径一致）。 */
    // 按 weak/strength/lastReviewed 排序时全量痕迹已加载，直接复用（不再查一遍）；
    // #67：同时消费 memory scope 投影（此前只写不读）；无投影行的用户 projection=null
    const [traceAggRows, memoryProjectionRows] = await Promise.all([
      allTraceRows ? Promise.resolve(allTraceRows) : findTracesForStrengthAgg(userIds),
      findMemoryProjections(userIds),
    ]);
    const projectionByUser = new Map(memoryProjectionRows.map((row) => [row.userId, row]));
    const aggByUser = allTraceRows ? (sortAggByUser as Map<string, StrengthAgg>) : strengthAggByUser(traceAggRows);
    // outlet(D)：碎片率按该用户全部入围行计算（含 lastSeenAt 为空的行——它们同样占碎片口径），
    // 与强度三列共用一次取数，不加第二次扫描
    const fragByUser = new Map<string, FragmentationMetrics>();
    for (const userId of userIds) {
      const rows = traceAggRows.filter((t) => t.userId === userId);
      if (rows.length > 0) fragByUser.set(userId, computeFragmentationMetrics(rows));
    }
    // 跨用户合计的碎片率（2026-10-09 从零走查 F1：前端 KPI 行按 totals.fragmentation 契约绑定，
    // 此前只平铺 pendingReview/unattachedScatterKeys 两个值 → 三格 KPI 恒显「—」）。
    // duplicateLabelRatio 为痕迹加权全局比率（Σ重复痕迹/Σ痕迹），与前端 tooltip 的「痕迹占比」口径一致。
    // 2026-10-28 数据审计修复：traceAggRows 只含当前页用户时（排序键非 weak/strength/lastReviewed），
    // 全局碎片率会随 limit 变化（实测 limit≤5 得 0、limit≥10 得 0.12）——totals 级指标必须覆盖
    // ranked 全体；页外用户的痕迹补一次拉取（仅分页窗口小于全量时发生，与强度三列取数互不影响）。
    let fragRows = traceAggRows;
    if (!allTraceRows) {
      const pageUserSet = new Set(userIds);
      const missingUserIds = ranked.map((row) => row.userId).filter((id) => !pageUserSet.has(id));
      if (missingUserIds.length > 0) {
        fragRows = traceAggRows.concat(await findTracesForStrengthAgg(missingUserIds));
      }
    }
    const globalFrag = computeFragmentationMetrics(fragRows);

    const totals = {
      users: ranked.length,
      traces: ranked.reduce((sum, row) => sum + row.traces, 0),
      due: ranked.reduce((sum, row) => sum + row.due, 0),
      /* 观察过的人数必须与上面三项同源（2026-11-02 P1-5）。投影取数已按默认视图排除虚拟学习者，
         但「有记忆痕迹的用户」清单仍可能不含个别有投影却无痕迹的账号；
         这里只以 ranked 里的人为限——users/traces/due 与「需人工确认」的加总都出自这一批。 */
      usersWithAudit: ranked.filter((row) => auditByUser.has(row.userId)).length,
      proposed: 0,
      autoApplicable: 0,
      ambiguous: 0,
      applied: 0,
      deleted: 0,
      rollbackableMerges: 0,
      rolledBackMerges: 0,
      // outlet(D)：平铺两个可全量聚合的口径（既有消费方保留）；
      // 前端 KPI 行消费的 totals.fragmentation 三字段（F1 修复，与前端契约命名对齐）
      pendingReview: 0,
      unattachedScatterKeys: 0,
      fragmentation: {
        duplicateLabelRatio: globalFrag.duplicateLabelRatio,
        unattachedKeys: globalFrag.unattachedScatterKeys,
        pendingReview: 0,
      },
    };
    for (const row of ranked) {
      totals.rollbackableMerges += row.merges.rollbackable;
      totals.rolledBackMerges += row.merges.rolledBack;
      totals.pendingReview += row.pendingReviewQueueDepth;
      totals.unattachedScatterKeys += row.unattachedScatterKeys;
      totals.fragmentation.pendingReview += row.pendingReviewQueueDepth;
      if (!row.audit) continue;
      totals.proposed += row.audit.proposed;
      totals.autoApplicable += row.audit.autoApplicable;
      totals.ambiguous += row.audit.ambiguous;
      totals.applied += row.audit.applied;
      totals.deleted += row.audit.deleted;
    }

    res.json({
      success: true,
      data: {
        totals,
        // 实际生效的排序（参数非法时后端回落默认，界面不得把默认序说成用户选的那档）
        sort: { key: sortKey, order: sortOrder },
        users: rows.map((row) => {
          const agg = aggByUser.get(row.userId);
          return {
            ...row,
            name: userById.get(row.userId)?.name ?? null,
            email: userById.get(row.userId)?.email ?? null,
            isVirtualLearner: !!userById.get(row.userId)?.isVirtualLearner,
            // 行内「测试」备注（2026-10-21 拍板：测试账号照常计入，只加备注）
            isTestAccount: userById.get(row.userId)
              ? isTestAccountUser(userById.get(row.userId) as Record<string, unknown>)
              : false,
            // #67：memory 投影快照（无行 = 该用户还没有复习完成事件，不硬造 0）
            projection: (() => {
              const projection = projectionByUser.get(row.userId);
              if (!projection) return null;
              const payload = (() => {
                try { return JSON.parse(projection.payload); } catch { return null; }
              })();
              return {
                traceCount: typeof payload?.traceCount === 'number' ? payload.traceCount : null,
                dueCount: typeof payload?.dueCount === 'number' ? payload.dueCount : null,
                generatedAt: projection.generatedAt,
                version: projection.version,
              };
            })(),
            /* 薄弱 = 强度<40% 的痕迹数（原型 threshold）；平均强度 0-1，null = 无 FSRS 强度数据 */
            weak: agg?.weak ?? 0,
            avgStrength: agg && agg.seen > 0 ? Math.round((agg.sum / agg.seen) * 100) / 100 : null,
            /* 2026-11-01 外部评审 P1：`traces` 是全部记忆痕迹（含从未看过、无强度的），
               而 avgStrength 的分母 `agg.seen` 只数有 lastSeenAt 的那些——列表上「记忆痕迹 4」
               与「记忆强度 83%（=3 条的平均）」并排，读者会以为 4 条都参与了平均。
               把有强度的条数一并下发，前端才能在列表上把两个口径分开写。 */
            tracesWithStrength: agg?.seen ?? 0,
            lastReviewedAt: agg?.last ?? null,
            // outlet(D)：重复 label 比率等按用户粒度（供 adminui 渲染「概念碎片」读数）
            fragmentation: fragByUser.get(row.userId) ?? null,
          };
        }),
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin/memory-review] 总览查询失败:', error);
    next(new AppError('获取记忆与复习总览失败', { status: 500 }));
  }
}
