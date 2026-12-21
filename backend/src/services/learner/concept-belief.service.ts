/**
 * 概念信念服务（Slice 3a）：零训练、可配置参数的 BKT 时序更新。
 *
 * 设计约束（doc/architecture/LEARNER_STATE_AND_EVALUATION.md）：不训练模型。
 * - 观测来自 truth-discovery 融合后的判定（LearnerStateReviewService）：LLM 诊断
 *   （profile-state-review 的 conceptAssessments）与**代码裁决锚题**等多源主张按来源权重融合
 *   （code_judged 0.95 > llm_inference 0.50），代码裁决优先、LLM 不静默覆盖；无证据的概念不产生观测
 * - 代码用 BKT 公式做时序信念更新（4 个可配置标量，按需分档）
 * - 落 `learner_projections`（scope='beliefs'），按 (userId, pathId) 幂等
 *
 * **角色与诚实边界（2026-09-17，审计 §4.2(3) / §7 P1-3）**：
 * - 参数是**未拟合的先验**（不是拟合结果），已补经典约束校验（`validateBktParams`，启动即校验分档表）；
 * - 观测是 LLM 的语义判断，**不满足 BKT 的"单技能二值作答"假设** ⇒ 不宜作为调度真值；
 * - 因此 pKnowL **不驱动间隔/难度**，只用于一个**有界判定**：与状态背离时的重学建议
 *   （见 `review-plan.service` 的 `belief-divergence`：状态说掌握、信念说没掌握 → 建议回路径重学）。
 */

import prisma from '../../config/database';
import { logger } from '../../utils/logger';

export interface BktParams {
  /** 初始已掌握先验 */
  pL0: number;
  /** 学习率：一次机会后从未掌握→掌握 */
  pT: number;
  /** 猜对：未掌握却答对 */
  pG: number;
  /** 失误：掌握却答错 */
  pS: number;
}

/** 默认参数表（零训练）。按概念难度分档见 BKT_PARAM_TIERS。 */
export const DEFAULT_BKT_PARAMS: BktParams = { pL0: 0.3, pT: 0.15, pG: 0.25, pS: 0.1 };

/**
 * 概念难度分档参数（零训练，人工设定档位；档位来自 LLM 判定的 difficultyBand，数值仍由代码给）。
 *
 * 语义依据（BKT 四参数含义，不是拟合结果，属"可调先验"）：
 * - 简单点（easy）：起点先验更高（pL0 0.4）、学一次就通的比例更高（pT 0.2）、
 *   猜对概率更低（pG 0.15，「蒙对」在事实型单点上更少见）、失误率略低（pS 0.08）
 *   → 单次答对的后验明显更高（好消息更硬）。
 * - 难点（hard）：起点先验更低（pL0 0.2）、学习率更低（pT 0.1，一次机会不足以跨越）、
 *   但噪声更大（pG 0.35 猜中空间大、pS 0.15 会了也可能错）→ **单次观测在两个方向都更弱**：
 *   答对后验更低（不信"一次答对"），答错后验也更高（不因"一次答错"就判没掌握）。
 *   净效果：难点的信念更新更保守，需要更多次观测才会被推满。
 * - medium / unknown：沿用默认表。
 *
 * 这一步的价值：同一个好消息对难点的证据强度本来就弱于对简单点，
 * 不分档会把"难点上蒙对一次"当成"已掌握"。
 */
export const BKT_PARAM_TIERS: Record<'easy' | 'medium' | 'hard', BktParams> = {
  easy: { pL0: 0.4, pT: 0.2, pG: 0.15, pS: 0.08 },
  medium: DEFAULT_BKT_PARAMS,
  // 难点档位（2026-09-17 约束修正）：原为 pG 0.35 / pS 0.15，**违反经典参数约束**
  // （Baker 等建议 pG<0.5、pS<0.5；Corbett & Anderson 1995 更严：pG<0.3、pS<0.1，且 pG+pS<1）。
  // 现收敛到 pG 0.25 / pS 0.1："难点噪声更大"的意图改由更低的 pT（0.1）与 pL0（0.2）承担——
  // 即"一次机会不足以跨越、起点先验更低"，而不是靠违规的猜对/失误率。
  hard: { pL0: 0.2, pT: 0.1, pG: 0.25, pS: 0.1 },
};

/**
 * BKT 参数约束校验（零训练先验的护栏）。
 * 违反约束不会抛错（历史信念已按旧参数算过），但会记一条 warn 供排查——
 * 审计 §4.2(3) 指出参数既未拟合、又未校验，这里是"至少把校验补上"的那一半。
 */
export function validateBktParams(params: BktParams, label: string): string[] {
  const issues: string[] = [];
  const { pL0, pT, pG, pS } = params;
  for (const [name, value] of Object.entries({ pL0, pT, pG, pS })) {
    if (!Number.isFinite(value) || value < 0 || value > 1) issues.push(`${name} 不在 0-1：${value}`);
  }
  if (pG + pS >= 1) issues.push(`pG+pS≥1（不可辨识）：${pG}+${pS}`);
  if (pG >= 0.3) issues.push(`pG≥0.3 超出 Corbett & Anderson 1995 建议：${pG}`);
  if (pS > 0.1) issues.push(`pS>0.1 超出 Corbett & Anderson 1995 建议：${pS}`);
  if (issues.length > 0) logger.warn('[bkt] 参数违反经典约束（零训练先验）', { label, issues });
  return issues;
}

// 启动即校验分档参数表：违反约束在启动日志里 warn（而不是静默使用违规参数）
for (const [tier, params] of Object.entries(BKT_PARAM_TIERS)) validateBktParams(params, `tier:${tier}`);

/** 难度档位 → BKT 参数（unknown/null 走 medium） */
export function resolveBktParamsForDifficulty(
  difficultyBand: 'low' | 'medium' | 'high' | 'unknown' | null | undefined,
): { params: BktParams; tier: 'easy' | 'medium' | 'hard' } {
  if (difficultyBand === 'low') return { params: BKT_PARAM_TIERS.easy, tier: 'easy' };
  if (difficultyBand === 'high') return { params: BKT_PARAM_TIERS.hard, tier: 'hard' };
  return { params: BKT_PARAM_TIERS.medium, tier: 'medium' };
}

export interface ConceptObservation {
  conceptKey: string;
  observed: boolean;
  /** 证据驱动观测的幂等键（transfer:evidence.id 等）：同一 evidenceId 只应用一次（P2 evidence reducer）。 */
  evidenceId?: string;
  /** 该概念的参数（按难度分档）；缺省用默认表 */
  params?: BktParams;
  /** 该概念使用的难度档位（写进信念便于事后审计"这条信念是按哪档算的"） */
  tier?: 'easy' | 'medium' | 'hard';
}

export interface ConceptBelief {
  pKnowL: number;
  observations: number;
  lastObservedAt: string;
  /** 该信念最近一次更新所用的难度档位（可审计） */
  tier?: 'easy' | 'medium' | 'hard';
}

/** 单条证据观测的账本条目：支持 evidence 被重判后撤销并按剩余账本重放（P2 C4 回退/对账）。 */
export interface ConceptBeliefEvidenceEntry {
  evidenceId: string;
  conceptKey: string;
  observed: boolean;
  tier: 'easy' | 'medium' | 'hard';
  params: BktParams;
  appliedAt: string;
  pKnowLBefore: number;
  pKnowLAfter: number;
}

/** 证据账本应用前的信念快照：撤销全部证据观测时回到这个基线（保护更早的非证据观测/旧信念）。 */
export interface ConceptBeliefEvidenceBase {
  pKnowL: number;
  observations: number;
  lastObservedAt?: string;
  tier?: 'easy' | 'medium' | 'hard';
  existed: boolean;
}

export interface ConceptBeliefsPayload {
  schemaVersion: 'learner-concept-beliefs-v1';
  generatedAt: string;
  pathId: string | null;
  params: BktParams;
  beliefs: Record<string, ConceptBelief>;
  /** 已应用过的 evidenceId 账本；缺省（旧投影）视为空。仅 evidence reducer 写入。 */
  appliedEvidenceIds?: string[];
  /** 证据观测明细账本（按应用顺序）；缺省（旧投影）无法精确回退，只会保留 appliedEvidenceIds。 */
  appliedEvidenceLedger?: ConceptBeliefEvidenceEntry[];
  /** 各概念在首次被证据观测前的基线快照（用于回退/重放）。 */
  appliedEvidenceBase?: Record<string, ConceptBeliefEvidenceBase>;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * 单次 BKT 更新：先按观测更新后验，再按学习率传播。
 * P(L|对) = P(L)(1−pS) / [P(L)(1−pS) + (1−P(L))pG]
 * P(L|错) = P(L)pS    / [P(L)pS    + (1−P(L))(1−pG)]
 * P(L')   = P(L|obs) + (1−P(L|obs))·pT
 */
export function updateBelief(pKnowL: number, observed: boolean, params: BktParams = DEFAULT_BKT_PARAMS): number {
  const prior = clamp01(pKnowL);
  const { pT, pG, pS } = params;
  const numerator = observed ? prior * (1 - pS) : prior * pS;
  const denominator = observed
    ? prior * (1 - pS) + (1 - prior) * pG
    : prior * pS + (1 - prior) * (1 - pG);
  const posterior = denominator > 0 ? numerator / denominator : prior;
  return clamp01(posterior + (1 - posterior) * pT);
}

export function beliefProjectionKey(userId: string, pathId?: string | null): string {
  return `learner-concept-beliefs-v1:${userId}:${pathId || 'global'}`;
}

function parseJsonSafe<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** applyObservations 乐观锁重试上限（并发写同一 (userId, pathId) 时重读重放的次数） */
const APPLY_OBSERVATIONS_MAX_ATTEMPTS = 3;

class ConceptBeliefService {
  async getBeliefs(userId: string, pathId?: string | null): Promise<ConceptBeliefsPayload | null> {
    const row = await prisma.learner_projections.findUnique({
      where: { projectionKey: beliefProjectionKey(userId, pathId) },
      select: { payload: true },
    });
    return parseJsonSafe<ConceptBeliefsPayload>(row?.payload);
  }

  /**
   * 用一批观测更新信念并落库；无观测时原样返回现有信念。
   * 新概念用 pL0 初始化。
   *
   * 并发口径（2026-10-24 修）：整包 payload 的读-改-写此前无任何并发保护——同一
   * (userId, pathId) 的两个并发会话各自读旧包、各自整包写回，后写者覆盖前写者的全部
   * 概念更新（version 自增但从不校验，是装饰性的）。现在按 version 做乐观锁：
   * 条件更新不命中（version 已被并发方推进）则重读最新包重放本批观测，至多 3 次。
   */
  async applyObservations(
    userId: string,
    pathId: string | null,
    observations: ConceptObservation[],
    options: { params?: BktParams; reconcileEvidenceIds?: string[] } = {},
  ): Promise<ConceptBeliefsPayload | null> {
    const params = options.params ?? DEFAULT_BKT_PARAMS;
    const now = new Date().toISOString();
    const projectionKey = beliefProjectionKey(userId, pathId);
    const hasReconcileEligibility = Array.isArray(options.reconcileEvidenceIds);

    for (let attempt = 0; attempt < APPLY_OBSERVATIONS_MAX_ATTEMPTS; attempt += 1) {
      const currentRow = await prisma.learner_projections.findUnique({
        where: { projectionKey },
        select: { payload: true, version: true },
      });
      const current = parseJsonSafe<ConceptBeliefsPayload>(currentRow?.payload);
      const beliefs: Record<string, ConceptBelief> = { ...(current?.beliefs ?? {}) };
      const appliedEvidenceIds = new Set<string>(Array.isArray(current?.appliedEvidenceIds) ? current.appliedEvidenceIds : []);
      let ledger: ConceptBeliefEvidenceEntry[] = Array.isArray(current?.appliedEvidenceLedger)
        ? current.appliedEvidenceLedger
          .filter((entry) => entry && typeof entry.evidenceId === 'string' && typeof entry.conceptKey === 'string')
          .map((entry) => ({ ...entry }))
        : [];
      const bases: Record<string, ConceptBeliefEvidenceBase> = { ...(current?.appliedEvidenceBase ?? {}) };
      let appliedCount = 0;
      let reconciledCount = 0;

      // 1) 对账：evidence 被重判（cued/disputed/superseded/wrongConcept 等）后不再 eligible →
      //    撤销曾应用的观测，并按「基线 + 剩余账本」重放该概念的信念（不靠反向公式猜）。
      if (hasReconcileEligibility) {
        const eligibleIds = new Set((options.reconcileEvidenceIds ?? []).map((id) => String(id)));
        const stale = ledger.filter((entry) => !eligibleIds.has(entry.evidenceId));
        if (stale.length > 0) {
          const staleIds = new Set(stale.map((entry) => entry.evidenceId));
          const affected = new Set(stale.map((entry) => entry.conceptKey));
          ledger = ledger.filter((entry) => !staleIds.has(entry.evidenceId));
          for (const id of staleIds) appliedEvidenceIds.delete(id);
          for (const conceptKey of affected) {
            const remaining = ledger.filter((entry) => entry.conceptKey === conceptKey);
            const base = bases[conceptKey];
            if (remaining.length === 0) {
              if (base?.existed) {
                beliefs[conceptKey] = {
                  pKnowL: base.pKnowL,
                  observations: base.observations,
                  lastObservedAt: base.lastObservedAt ?? now,
                  ...(base.tier ? { tier: base.tier } : {}),
                };
              } else {
                delete beliefs[conceptKey];
              }
              delete bases[conceptKey];
              continue;
            }
            let prior = base ? base.pKnowL : (remaining[0].params?.pL0 ?? params.pL0);
            let tier: ConceptBelief['tier'] = base?.tier ?? remaining[0].tier;
            for (const entry of remaining) {
              prior = updateBelief(prior, entry.observed === true, entry.params ?? params);
              tier = entry.tier ?? tier;
            }
            beliefs[conceptKey] = {
              pKnowL: prior,
              observations: (base?.observations ?? 0) + remaining.length,
              lastObservedAt: remaining[remaining.length - 1].appliedAt,
              ...(tier ? { tier } : {}),
            };
          }
          reconciledCount += stale.length;
        }
      }

      for (const observation of observations) {
        const conceptKey = String(observation?.conceptKey || '').trim();
        if (!conceptKey) continue;
        const evidenceId = typeof observation?.evidenceId === 'string' ? observation.evidenceId.trim() : '';
        // 同一 evidenceId 只允许改变一次信念：重放/重试/重复 review 不得再次 +observation。
        if (evidenceId && appliedEvidenceIds.has(evidenceId)) continue;
        // 按概念难度分档：观测可自带参数（由调用方按 LLM 判定的难度档位解析），否则用批次参数
        const conceptParams = observation.params ?? params;
        const previousBelief = beliefs[conceptKey];
        const before = previousBelief?.pKnowL ?? conceptParams.pL0;
        const nextTier = observation.tier ?? previousBelief?.tier;
        const after = updateBelief(before, observation.observed === true, conceptParams);
        // 仅对带 evidenceId 的证据观测记基线/明细；旧式无 evidenceId 调用行为不变。
        if (evidenceId && !bases[conceptKey]) {
          bases[conceptKey] = {
            pKnowL: before,
            observations: previousBelief?.observations ?? 0,
            ...(previousBelief?.lastObservedAt ? { lastObservedAt: previousBelief.lastObservedAt } : {}),
            ...(previousBelief?.tier ? { tier: previousBelief.tier } : {}),
            existed: !!previousBelief,
          };
        }
        beliefs[conceptKey] = {
          pKnowL: after,
          observations: (previousBelief?.observations ?? 0) + 1,
          lastObservedAt: now,
          ...(nextTier ? { tier: nextTier } : {}),
        };
        if (evidenceId) {
          appliedEvidenceIds.add(evidenceId);
          ledger.push({
            evidenceId,
            conceptKey,
            observed: observation.observed === true,
            tier: nextTier ?? 'medium',
            params: { ...conceptParams },
            appliedAt: now,
            pKnowLBefore: before,
            pKnowLAfter: after,
          });
        }
        appliedCount += 1;
      }

      // 全部观测都因 evidenceId 已应用而跳过：不写新版本、不虚增 observations（返回原载荷）。
      if (appliedCount === 0 && reconciledCount === 0 && current) return current;

      const payload: ConceptBeliefsPayload = {
        schemaVersion: 'learner-concept-beliefs-v1',
        generatedAt: now,
        pathId: pathId ?? null,
        params,
        beliefs,
        ...(appliedEvidenceIds.size > 0 ? { appliedEvidenceIds: Array.from(appliedEvidenceIds) } : {}),
        ...(ledger.length > 0 ? { appliedEvidenceLedger: ledger } : {}),
        ...(Object.keys(bases).length > 0 ? { appliedEvidenceBase: bases } : {}),
      };

      try {
        if (!currentRow) {
          // 首建：并发首建撞 projectionKey 唯一约束 → 重读重放
          await prisma.learner_projections.create({
            data: {
              id: `lcb_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
              projectionKey,
              userId,
              scope: 'beliefs',
              pathId: pathId ?? null,
              version: 1,
              payload: JSON.stringify(payload),
              generatedAt: new Date(now),
            },
          });
          return payload;
        }
        // 乐观锁写回：version 不匹配（并发方已推进）时 count=0 → 重读重放
        const updated = await prisma.learner_projections.updateMany({
          where: { projectionKey, version: currentRow.version },
          data: {
            version: { increment: 1 },
            payload: JSON.stringify(payload),
            generatedAt: new Date(now),
          },
        });
        if (updated.count === 1) return payload;
      } catch (error) {
        if ((error as { code?: string } | null)?.code === 'P2002') continue; // 并发首建冲突：重读重放
        logger.warn('[concept-belief] 落库失败（不影响主流程）', { userId, pathId, error: error instanceof Error ? error.message : String(error) });
        return payload;
      }
    }

    logger.warn('[concept-belief] 乐观锁重试耗尽，本批写入放弃（下次观测会重放）', {
      userId,
      pathId,
      attempts: APPLY_OBSERVATIONS_MAX_ATTEMPTS,
    });
    return null;
  }
}

export const conceptBeliefService = new ConceptBeliefService();
export default conceptBeliefService;
