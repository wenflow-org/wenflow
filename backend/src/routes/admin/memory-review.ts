/**
 * Admin · 记忆与复习观测（记忆层可观测）
 *
 * 覆盖本域三条链路的后台可见性：
 * 1. 到期复习点（memory_traces）规模与积压：谁积压、积压多少、预算与成功率如何；
 * 2. 课内温故计划（reviewPlanService）：本节预算/今日接几个/排队几个/判定需重学的点；
 * 3. 概念归并审计（profile-concept-consolidate，观察模式）：同义重复多少、多少可自动执行、
 *    多少需要人工看（ambiguous）、已执行/已删除多少。
 *
 * 只读 + outlet 出口（R7，「建议 → 人工确认 → 代码执行」后半环接线，2026-10-07 拍板）：
 * - GET  /:userId/candidates —— 候选读取（双档分类 auto/review + 碎片率指标）；
 * - POST /:userId/apply      —— 批量执行确认名单（canonicals/ambiguous/drops → 事务化 apply 引擎）；
 * - POST /:userId/reject     —— 驳回建议（留痕 + 移出待办 + 不再重复建议）；
 * - POST /:userId/rollback   —— 回滚指定归并（凭据还原）；
 * - POST /:userId/recompute  —— 强制重观察（observe，不动数据）。
 *
 * 2026-12-16 P2 #8 路由减薄：handler 实现迁至同目录模块，本文件只保留路由注册与中间件挂载：
 * - memory-review.schemas.ts          请求体 Zod schema
 * - memory-review.helpers.ts          权限守卫/审计解析/排序键与聚合读数
 * - memory-review.overview.handlers.ts 跨用户总览
 * - memory-review.detail.handlers.ts  概念图/单用户明细/候选读取
 * - memory-review.action.handlers.ts  apply/reject/rollback/recompute
 */
import express from 'express';
import { validateBody } from '../../core/validation';
import { authMiddleware } from '../../middleware/auth.middleware';
import {
  memoryReviewSelectionBodySchema,
  memoryReviewRollbackBodySchema,
} from './memory-review.schemas';
import { getMemoryReviewOverview } from './memory-review.overview.handlers';
import {
  getMemoryReviewConceptGraph,
  getMemoryReviewDetail,
  getMemoryReviewCandidates,
} from './memory-review.detail.handlers';
import {
  applyMemoryReview,
  rejectMemoryReview,
  rollbackMemoryReview,
  recomputeMemoryReview,
} from './memory-review.action.handlers';

const router = express.Router();
router.use(authMiddleware);

/**
 * GET /api/admin/memory-review
 * 跨用户总览：记忆层规模 + 到期积压 + 归并审计汇总（默认按待复习量倒序）。
 * query: limit?（默认 30，上限 100）、offset?（默认 0，#41 分页）、includeVirtual?（默认排除虚拟学习者）、
 *        sort?（name / traces / due / weak / strength / lastReviewed，默认 due）、order?（asc / desc，默认 desc）。
 * 服务端分页 → 排序必须在切片前做（客户端排序只会排当前页，判例见 useTableSort 头注）。
 */
router.get('/', getMemoryReviewOverview);

/**
 * GET /api/admin/memory-review/:userId/concept-graph
 * 概念图视图（前端画布用）：节点 = 该用户的概念（带掌握度/稳定性），边 = prerequisite / part_of。
 * 只读聚合，数据来自已落地的 concepts / concept_edges / memory_traces（不新增实体）。
 */
router.get('/:userId/concept-graph', getMemoryReviewConceptGraph);

/**
 * GET /api/admin/memory-review/:userId
 * 单用户明细：温故计划（预算/成功率/今日接几个/排队/需重学）+ 到期清单预览
 * + 同族重复分组（「知识点过多过杂」的直接证据）+ 归并审计全文。
 */
router.get('/:userId', getMemoryReviewDetail);

/**
 * GET /api/admin/memory-review/:userId/candidates
 * 候选读取（outlet C「GET 候选，复用现有 proposal 读取」）：数据与 detail().audit 同源
 * （proposals / ambiguous / dropCandidates 三组 + rejected 留痕），proposals 附双档分类
 * track（auto = autoApplicable 且完全同形，预闸门自动执行；review = 人审队列），
 * 并附碎片率指标（供 adminui 渲染）。
 */
router.get('/:userId/candidates', getMemoryReviewCandidates);

/**
 * POST /api/admin/memory-review/:userId/apply
 * 执行确认名单（outlet C「POST apply（批量，body 带确认列表）」——事务化 apply 引擎）：
 * - canonicals：勾选的归并建议（按 canonical 匹配，逐别名成对执行 applyKeyMerge）；
 * - ambiguous：确认的「需人工看」对（a ← b：b 并入 a）；
 * - drops：确认清理的散键（dropCandidates.conceptKey，走 applyKeyDrop）。
 * 名单由前端勾选、服务端再校验一次（只执行审计里真实存在的建议，其余落 skipped）；
 * 每条都在事务里完成全部表迁移 + 按次凭据（防重放）+ 审计快照，可经 rollback 还原。
 * includeNeedsReview：旧契约参数，兼容保留——R7 后「需人工看」项必须显式进 ambiguous 名单。
 */
router.post('/:userId/apply', validateBody(memoryReviewSelectionBodySchema), applyMemoryReview);

/**
 * POST /api/admin/memory-review/:userId/reject
 * 驳回建议（outlet C「POST reject」）：三组建议各自的主键可选携带（一次可驳一组或多组）。
 * 服务端留痕（audit.rejected）、移出待办，之后不再重复给出同一条建议。
 */
router.post('/:userId/reject', validateBody(memoryReviewSelectionBodySchema), rejectMemoryReview);

/**
 * POST /api/admin/memory-review/:userId/rollback
 * 回滚指定归并：胜出者还原成合并前整行，被删除行按整行快照重建。
 * body: { canonicals: string[] }
 */
router.post('/:userId/rollback', validateBody(memoryReviewRollbackBodySchema), rollbackMemoryReview);

/**
 * POST /api/admin/memory-review/:userId/recompute
 * 强制跑一次「概念归并观察」（observe：只记录建议，不动 memory_traces）。
 * 用于人工核对归并准确率；执行请走 apply（逐条勾选）。
 */
router.post('/:userId/recompute', recomputeMemoryReview);

export default router;
