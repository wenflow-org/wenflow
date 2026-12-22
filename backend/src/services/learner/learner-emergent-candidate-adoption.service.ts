/**
 * A10（学习者决定版）：课堂补充发现 → 学习者采纳 → 下一次路径调整/replan 带入。
 *
 * 产品口径（2026-12-21 用户决定）：不再等教师审校/新 path version；
 * 学习者在课后/路径微调里自己决定是否纳入；采纳后由既有 path 调整（保留已完成、重排未学）
 * 在 kcMapper 输入里带入 candidateKcs，产出新 KC + truthCard(draft) + taskKcLinks。
 *
 * 本文件只做：读取可采纳候选、记录学习者本人显式审校（reviewerRole='learner'）、
 * 过滤出学习者已采纳的 candidateKcs；不做语义判断/不按字面匹配/不写课程快照。
 */
import {
  listEmergentCandidateBoard,
  listVerifiedCandidateKcs,
  recordEmergentCandidateReview,
  type CandidateKcMappingInput,
} from './emergent-kc-promotion';
import { listEmergentCandidateGraph } from './emergent-candidate-graph.service';
import { conceptGraphService } from './concept-graph.service';
import { logger } from '../../utils/logger';

export interface LearnerAdoptableEmergentCandidate {
  candidateId: string;
  label: string;
  claim: string;
  kind: string;
  quote: string;
  sessionId: string;
  taskId: string | null;
  anchorKc: string | null;
  anchorNodeId: string | null;
  anchorNodeLabel: string | null;
  state: 'pending' | 'accepted';
}

export interface LearnerAcceptEmergentCandidatesResult {
  accepted: string[];
  skipped: Array<{ candidateId: string; reason: string }>;
}

/** 学习者本人采纳的审校记录（reviewerId=登录用户；reviewerRole='learner'；不是教师审校）。 */
export function isLearnerAcceptedReview(review: { decision?: unknown; reviewerRole?: unknown } | null | undefined): boolean {
  return !!review && review.decision === 'verified' && review.reviewerRole === 'learner';
}

/**
 * 课后/路径调整可展示的候选：未审校、他人已验证（待学习者确认）、或学习者已采纳。
 * 被拒绝/暂缓的候选不展示；无 quote 的脏行不展示。只读、不写库。
 */
export async function listLearnerAdoptableCandidates(
  userId: string,
  pathId: string,
  options: { limit?: number } = {},
): Promise<LearnerAdoptableEmergentCandidate[]> {
  if (!userId || !pathId) return [];
  const board = await listEmergentCandidateBoard(userId, { pathId });
  // A10 锚点修复（2026-12-22）：可采纳列表此前没传 anchorNodes → anchorNodeId 恒 null、卡片永远显示「未匹配现有概念」。
  // 复用主图同一份 nodes（仅 id+label）做 anchorKc 的精确映射；图读取失败时 fail-open 退回未锚定，不影响候选展示。
  let anchorNodes: Array<{ id: string; label: string }> = [];
  try {
    const view = await conceptGraphService.buildGraphView(userId, { pathId });
    anchorNodes = (view.nodes || []).map((node) => ({ id: node.id, label: node.label }));
  } catch (error) {
    logger.warn('[learner-emergent-candidate-adoption] 读取概念图锚点失败，候选按未锚定展示（best-effort）', {
      userId, pathId, error: error instanceof Error ? error.message : String(error),
    });
  }
  const graph = await listEmergentCandidateGraph(userId, {
    pathId,
    anchorNodes,
    limit: Math.max(1, Math.min(60, Math.floor(Number(options.limit ?? 30) || 30))),
  });
  const graphByCandidate = new Map(graph.map((item) => [item.candidateId, item]));
  const out: LearnerAdoptableEmergentCandidate[] = [];
  for (const item of board.items) {
    const review = item.review;
    if (review && review.decision !== 'verified') continue;
    const g = graphByCandidate.get(item.candidateId);
    if (!g || !g.quote || !g.label) continue;
    out.push({
      candidateId: item.candidateId,
      label: g.label,
      claim: g.claim,
      kind: g.kind,
      quote: g.quote,
      sessionId: g.sessionId,
      taskId: g.taskId,
      anchorKc: g.anchorKc,
      anchorNodeId: g.anchorNodeId,
      anchorNodeLabel: g.anchorNodeLabel,
      state: isLearnerAcceptedReview(review) ? 'accepted' : 'pending',
    });
  }
  return out;
}

/**
 * 学习者显式采纳（只在 POST learner-accept 或路径调整提交时调用）。
 * 记录一条 reviewerId=本人、reviewerRole='learner' 的 verified 审校；已拒绝的候选不覆盖；
 * 幂等 eventId；失败不抛，逐条进 skipped。
 */
export async function acceptLearnerEmergentCandidates(input: {
  userId: string;
  pathId: string;
  candidateIds: string[];
  note?: string | null;
  now?: Date;
}): Promise<LearnerAcceptEmergentCandidatesResult> {
  const userId = String(input?.userId || '').trim();
  const pathId = String(input?.pathId || '').trim();
  const candidateIds = Array.from(new Set((Array.isArray(input?.candidateIds) ? input.candidateIds : [])
    .map((id) => (typeof id === 'string' ? id.trim() : ''))
    .filter(Boolean))).slice(0, 20);
  if (!userId || !pathId || candidateIds.length === 0) return { accepted: [], skipped: candidateIds.map((candidateId) => ({ candidateId, reason: 'missing-context' })) };
  const board = await listEmergentCandidateBoard(userId, { pathId });
  const byId = new Map(board.items.map((item) => [item.candidateId, item]));
  const accepted: string[] = [];
  const skipped: Array<{ candidateId: string; reason: string }> = [];
  for (const candidateId of candidateIds) {
    const item = byId.get(candidateId);
    if (!item) { skipped.push({ candidateId, reason: 'candidate-not-found' }); continue; }
    if (isLearnerAcceptedReview(item.review)) { accepted.push(candidateId); continue; }
    if (item.review?.decision === 'rejected') { skipped.push({ candidateId, reason: 'review-rejected' }); continue; }
    try {
      await recordEmergentCandidateReview({
        userId, pathId, candidateId, decision: 'verified',
        reviewerId: userId, reviewerRole: 'learner',
        note: input.note || 'learner-accepted-emergent-candidate',
        eventId: `kcrev:learner:${pathId}:${candidateId}`,
        now: input.now,
      });
      accepted.push(candidateId);
    } catch (error) {
      logger.warn('[emergent-candidate] 学习者采纳记录失败（该条不纳入）', { candidateId, error: error instanceof Error ? error.message : String(error) });
      skipped.push({ candidateId, reason: 'accept-failed' });
    }
  }
  return { accepted, skipped };
}

/**
 * 下一次 path 调整/replan 的输入：只带「最新审校 verified 且 reviewerRole='learner'」的候选。
 * 其它来源（教师 verified/未审校）不自动进入；避免越过学习者决定。
 */
export async function listLearnerAcceptedCandidateKcs(userId: string, pathId: string): Promise<CandidateKcMappingInput[]> {
  if (!userId || !pathId) return [];
  const board = await listEmergentCandidateBoard(userId, { pathId });
  const acceptedIds = new Set(board.items.filter((item) => isLearnerAcceptedReview(item.review)).map((item) => item.candidateId));
  if (acceptedIds.size === 0) return [];
  const all = await listVerifiedCandidateKcs(userId, { pathId });
  return all.filter((candidate) => acceptedIds.has(candidate.candidateId));
}
