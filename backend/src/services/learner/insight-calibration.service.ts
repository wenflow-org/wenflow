/**
 * 洞察校准服务（Slice 3b）：给 LLM 诊断装「可证伪 + 事后核对 + 命中率」闭环（零训练）。
 *
 * 口径 v1（可解释、规则化，避免解析 LLM 自由文本）：
 * - 诊断的问题型洞察（prerequisite_gap/misconception/fatigue/motivation/granularity/strategy_fit）
 *   关联到概念（由 evidenceRefs → 证据 concepts 得到）。
 * - 「机会事件」：新的 task/lesson 完成（opportunityAt > predictedAt）。
 * - 机会到达后判定：相关概念中**仍**有任一处于 struggling/fragile → hit；否则 miss。
 *   无关联概念的记录在机会到达后标记 unknown（不计入命中率）。
 * - 命中率 = hits/(hits+misses)；样本 n<5 不引用（返回 null）。
 *
 * 存储：复用 `learner_projections`（scope='insight-records'），按 (userId,pathId) 幂等，无迁移。
 */

import prisma from '../../config/database';
import { logger } from '../../utils/logger';

export type InsightCalibrationOutcome = 'pending' | 'hit' | 'miss' | 'unknown';

export interface InsightRecord {
  id: string;
  claim: string;
  insightType: string;
  conceptKeys: string[];
  predictedAt: string;
  outcome: InsightCalibrationOutcome;
  checkedAt: string | null;
  /** 2026-11-21 可证伪断言专用（insightType='falsifiable_claim'）：检验时机，v1 仅存档供审计 */
  checkOn?: string;
  /** 2026-11-21 可证伪断言专用：期望（如「仍不稳」「已能独立完成」），结算方向由它决定 */
  expect?: string;
}

export interface InsightCalibrationPayload {
  schemaVersion: 'learner-insight-records-v1';
  generatedAt: string;
  pathId: string | null;
  records: InsightRecord[];
}

export interface InsightReliability {
  n: number;
  hits: number;
  misses: number;
  /** n<5 时为 null（样本不足，不引用） */
  hitRate: number | null;
}

export interface NewInsightRecord {
  claim: string;
  insightType: string;
  conceptKeys: string[];
  predictedAt: string;
  /** 2026-11-21 可证伪断言专用（可选）：检验时机（next_lesson|next_task|next_review），存档供审计 */
  checkOn?: string;
  /** 2026-11-21 可证伪断言专用（可选）：期望描述，决定结算方向（正向=期望变稳 / 其余=预期仍不稳） */
  expect?: string;
}

const MIN_SAMPLE = 5;

export function insightRecordsKey(userId: string, pathId?: string | null): string {
  return `learner-insight-records-v1:${userId}:${pathId || 'global'}`;
}

function normalizeKey(value: unknown): string {
  return String(value || '').trim().toLowerCase();
}

function parseJsonSafe<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function computeReliability(records: InsightRecord[]): InsightReliability {
  const hits = records.filter((r) => r.outcome === 'hit').length;
  const misses = records.filter((r) => r.outcome === 'miss').length;
  const n = hits + misses;
  return { n, hits, misses, hitRate: n >= MIN_SAMPLE ? hits / n : null };
}

/**
 * 可证伪断言的期望方向判定（口径 v1：规则化，不解析自由文本语义）。
 * - 正向期望（断言学生「已能独立完成/通过/掌握/稳了/不再卡」）：概念**已稳**才算命中；
 * - 其余（默认按「预期仍不稳/仍卡」处理，诊断断言多数是风险预告）：概念**仍不稳**才算命中。
 */
export function evaluateClaimExpectation(expectText: string | undefined, stillUnstable: boolean): boolean {
  const text = String(expectText || '').trim();
  const positive = /独立(?:完成|做)|已能|不再(?:卡|出错|混淆|卡壳)|(?:能够|可以)?独立|通过|掌握|稳定|稳了|做对|自己(?:能)?(?:做|写|取)/.test(text);
  return positive ? !stillUnstable : stillUnstable;
}

/**
 * 按 checkOn 选择结算机会点。
 * - 调用方未提供 opportunities：保持旧口径（所有 pending 统一看通用 opportunityAt）。
 * - 提供了 opportunities：next_task 只认 task，next_lesson 只认 lesson；对应机会缺失时返回
 *   null（保持 pending），避免「下一节课发生了」被当成「下一个任务也发生了」。
 * - next_review / 无 checkOn：review 专属时钟尚未接入，仍走通用 opportunityAt。
 */
function resolveOpportunityAt(
  record: Pick<InsightRecord, 'checkOn'>,
  context: {
    opportunityAt: string | null;
    opportunities?: { task?: string | null; lesson?: string | null };
  },
): string | null {
  if (!context.opportunities) return context.opportunityAt;
  if (record.checkOn === 'next_task') return context.opportunities.task ?? null;
  if (record.checkOn === 'next_lesson') return context.opportunities.lesson ?? null;
  return context.opportunityAt;
}

class InsightCalibrationService {
  async getRecords(userId: string, pathId?: string | null): Promise<InsightRecord[]> {
    const row = await prisma.learner_projections.findUnique({
      where: { projectionKey: insightRecordsKey(userId, pathId) },
      select: { payload: true },
    });
    return parseJsonSafe<InsightCalibrationPayload>(row?.payload)?.records ?? [];
  }

  async getReliability(
    userId: string,
    pathId?: string | null,
    options: { excludeInsightTypes?: string[]; onlyInsightTypes?: string[] } = {},
  ): Promise<InsightReliability> {
    const records = await this.getRecords(userId, pathId);
    const excluded = new Set(options.excludeInsightTypes ?? []);
    const only = options.onlyInsightTypes ? new Set(options.onlyInsightTypes) : null;
    const filtered = records.filter((r) => {
      if (excluded.has(r.insightType)) return false;
      return only ? only.has(r.insightType) : true;
    });
    return computeReliability(filtered);
  }

  /** 追加待核对洞察（按 claim 去重；已存在的 claim 不重复记录）。 */
  async recordInsights(userId: string, pathId: string | null, items: NewInsightRecord[]): Promise<InsightRecord[]> {
    if (!items.length) return this.getRecords(userId, pathId);
    const records = await this.getRecords(userId, pathId);
    const seen = new Set(records.map((r) => normalizeKey(r.claim)));
    for (const item of items) {
      const claim = String(item.claim || '').trim();
      if (!claim || seen.has(normalizeKey(claim))) continue;
      seen.add(normalizeKey(claim));
      records.push({
        id: `ins_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        claim,
        insightType: String(item.insightType || 'strategy_fit'),
        conceptKeys: Array.isArray(item.conceptKeys) ? item.conceptKeys.filter(Boolean) : [],
        predictedAt: item.predictedAt,
        outcome: 'pending',
        checkedAt: null,
        ...(item.checkOn ? { checkOn: String(item.checkOn) } : {}),
        ...(item.expect ? { expect: String(item.expect) } : {}),
      });
    }
    await this.save(userId, pathId, records);
    return records;
  }

  /**
   * 核对 pending 记录：机会事件到达后按「相关概念是否仍不稳」判定 hit/miss/unknown。
   * 未到机会事件的保持 pending。
   * 2026-11-21 可证伪断言（insightType='falsifiable_claim'）：同用机会事件触发，但结算方向
   * 由 expect 决定（evaluateClaimExpectation）——正向期望（「已能独立完成」）要概念**已稳**
   * 才算命中，默认（风险预告「仍不稳」）要概念**仍不稳**才算命中。
   * 2026-12-07 checkOn 分时：显式提供 `opportunities.task/lesson` 时，next_task 只认任务完成
   * 机会、next_lesson 只认课堂收束机会（另一侧未发生则保持 pending）；next_review 与无
   * checkOn 的记录仍走通用 `opportunityAt`（review 专属时钟尚未接入）。
   */
  async resolvePending(
    userId: string,
    pathId: string | null,
    context: {
      opportunityAt: string | null;
      /** 分时机会（可选）：显式提供时按 checkOn 选择对应时机；缺省保持旧的「通用机会点」口径 */
      opportunities?: { task?: string | null; lesson?: string | null };
      struggling: string[];
      fragile: string[];
    },
  ): Promise<InsightRecord[]> {
    const records = await this.getRecords(userId, pathId);
    if (!records.some((r) => r.outcome === 'pending')) return records;

    const unstable = new Set(
      [...(context.struggling || []), ...(context.fragile || [])].map(normalizeKey).filter(Boolean),
    );
    const now = new Date().toISOString();
    let changed = false;

    for (const record of records) {
      if (record.outcome !== 'pending') continue;
      const opportunityAt = resolveOpportunityAt(record, context);
      const opportunityMs = opportunityAt ? new Date(opportunityAt).getTime() : NaN;
      const predictedMs = new Date(record.predictedAt).getTime();
      const hasOpportunity = Number.isFinite(opportunityMs) && Number.isFinite(predictedMs) && opportunityMs > predictedMs;
      if (!hasOpportunity) continue;

      if (!record.conceptKeys.length) {
        record.outcome = 'unknown';
        record.checkedAt = now;
        changed = true;
        continue;
      }
      const stillUnstable = record.conceptKeys.some((key) => unstable.has(normalizeKey(key)));
      record.outcome = record.insightType === 'falsifiable_claim'
        ? (evaluateClaimExpectation(record.expect, stillUnstable) ? 'hit' : 'miss')
        : (stillUnstable ? 'hit' : 'miss');
      record.checkedAt = now;
      changed = true;
    }

    if (changed) await this.save(userId, pathId, records);
    return records;
  }

  private async save(userId: string, pathId: string | null, records: InsightRecord[]): Promise<void> {
    const payload: InsightCalibrationPayload = {
      schemaVersion: 'learner-insight-records-v1',
      generatedAt: new Date().toISOString(),
      pathId: pathId ?? null,
      records: records.slice(-200),
    };
    try {
      await prisma.learner_projections.upsert({
        where: { projectionKey: insightRecordsKey(userId, pathId) },
        create: {
          id: `lic_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
          projectionKey: insightRecordsKey(userId, pathId),
          userId,
          scope: 'insight-records',
          pathId: pathId ?? null,
          version: 1,
          payload: JSON.stringify(payload),
          generatedAt: new Date(),
        },
        update: {
          version: { increment: 1 },
          payload: JSON.stringify(payload),
          generatedAt: new Date(),
        },
      });
    } catch (error) {
      logger.warn('[insight-calibration] 落库失败（不影响主流程）', { userId, pathId, error: error instanceof Error ? error.message : String(error) });
    }
  }
}

export const insightCalibrationService = new InsightCalibrationService();
export default insightCalibrationService;
