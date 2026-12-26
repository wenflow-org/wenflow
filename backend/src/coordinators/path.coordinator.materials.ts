import { logger } from '../utils/logger';
import prisma from '../config/database';
import { enqueueBackgroundJob } from '../services/jobs/background-job.service';
import { captureBackgroundJobContext, runWithBackgroundJobContext, type BackgroundJobTraceContext } from '../services/jobs/background-job.context';
import { registerBackgroundJobHandler, type BackgroundJobHandler } from '../services/jobs/background-job.worker';
import learningService from '../services/learning/learning.service';
import { resolvePathTopologyPolicy } from '../services/learning/path-topology-policy';
import { buildFramedNormalizedInput, type LearnerLoadProfile, type TriageHint } from '../services/learning/path-planning-hints';
import {
  buildUploadedMaterialPacks,
  buildUploadedMaterialPacksAsync,
  buildPackFromMaterial,
  buildPackFromMaterialAsync,
  MAX_UPLOAD_MATERIAL_PACKS,
  MAX_TOPIC_PACK_MATERIALS,
} from '../services/materials/material-pack.builder';
import {
  listMaterials,
  readMaterial,
  readRecord,
  readRecordFromOwners,
  type MaterialRecord,
} from '../services/materials/material-store';
import { topicOwnerKey } from '../services/topic-pack/topic-pack.contract';
import { ensureMaterialQualityVerdicts } from '../services/materials/material-quality-check.service';
import { materialRecordHasPhraseHit, selectMaterialsRanked } from '../services/materials/material-selection.service';
import { applyMaterialRerankGate } from '../services/materials/material-rerank.service';
import { applyMaterialFitGate } from '../services/materials/material-fit.service';
import { rankMaterialsForQuery } from '../services/materials/material-doc-retrieval.service';
import { partitionMaterialNeeds } from '../services/materials/material-need-origin';
import { findWebRecordByTitle, normalizeTitleForMatch } from '../services/materials/material-web-ingest.service';
import { isPluginEnabledSync } from '../services/plugins/plugin-states.service';
import { patchPathsWithAsyncMaterials, type AsyncMaterialPatch } from '../services/materials/material-async-collect.service';
import { collectBriefsWithDeadline } from '../services/materials/path-material-brief.service';
import {
  assertPathGenerationAllowed,
  evaluateGoalTriageEvidence,
  PathGenerationBlockedError,
  type GoalTriageEvidence,
} from '../services/learning/path-generation-gate';
import { resolveGoalTriageEvidenceForPathId } from '../services/learning/goal-triage-evidence';
import { parsePathPromptTemplate } from '../services/learning/learning.helpers';
import type { ResponseTriage } from '../services/learning/response-triage';
import {
  assertClarificationReadyForPath,
  auditMilestoneRationales,
  ClarificationRequiredError,
  isClarificationEnforceEnabled,
  type ClarificationContract,
} from '../services/learning/goal-clarification-contract';
import {
  getPathAgentInputConfig,
  type PathAgentInputConfig
} from '../services/agents/agent-config.service';
import type { GoalPathTimeBudgetCadence, GoalPathVisibleSummary } from '../services/learning/goal-path-visible-summary';
import { normalizeSchoolAnchorShape, normalizeSkillNature, normalizePlatformJudgment } from '../services/learning/goal-path-visible-summary';
import { normalizeDeadlineDate } from '../services/learning/deadline-date';
import { isDeadlineExplicitlyUnspecified, deriveRelativeDeadline, parseAbsoluteDeadline } from '../services/learning/deadline-text';
import { resolveCapacity, clampSessionLength } from '../services/learning/capacity-authority';
import type { MaterialNeed, MaterialPackResult } from '../skills/path-material-collect/types';
import type { PathSceneFramingNormalizedInput } from '../services/learning/learning.types';

import type { NormalizedPathInputV1, GoalPathRequest, PathGenerationInput, GoalFinalPayload } from './path.coordinator.types';

interface PathMaterialsHost {
  dispatchAsyncMaterialCollection: (
    collector: typeof import('../skills/path-material-collect'),
    userId: string,
    needs: MaterialNeed[],
    placeholders: MaterialPackResult[]
  ) => void;
  widenCollectedWebPacks: (userId: string, results: MaterialPackResult[]) => Promise<MaterialPackResult[]>;
  buildNormalizedInputV1: (
    handoffFields: Record<string, unknown> | null,
    visibleSummary: GoalPathVisibleSummary | null | undefined,
    rawGoal: string | null | undefined,
    learnerLoadProfile: LearnerLoadProfile | null,
    triageHint: TriageHint | null,
    clarification: ClarificationContract | null
  ) => NormalizedPathInputV1;
  resolveUploadedMaterialPacks: (userId: unknown, records?: MaterialRecord[], limit?: number) => Promise<MaterialPackResult[]>;
  resolveMaterialPacks: (userId: unknown, needsMaterial: unknown, mode: 'sync' | 'async') => Promise<MaterialPackResult[] | null>;
  pickFirstDefined: (source: Record<string, unknown>, paths: string[]) => unknown;
  normalizeString: (value: unknown) => string | null;
  getValueByPath: (source: Record<string, unknown>, path: string) => unknown;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

export function isMaterialCollectionEnabled(): boolean {
  return process.env.MATERIAL_COLLECTION_DISABLED !== '1';
}

/**
 * 资料包口径开关（2026-10-17）。默认走语义化打包（`buildPackFromMaterialAsync`：
 * 跨全文 tldr + 按位置分层的 48 条原文要点）；设 `MATERIAL_PACK_SEMANTIC_DISABLED=1`
 * 回退到旧的头部/锚点口径——既是灰度回滚开关，也是 goal→path A/B 的对照组。
 */
export function isSemanticMaterialPackEnabled(): boolean {
  return process.env.MATERIAL_PACK_SEMANTIC_DISABLED !== '1';
}

/**
 * 总超时上限（毫秒）：到点即 fail-open 跳过，避免 path 生成被检索拖死。env 可覆盖，封顶 180s。
 * 默认 90s（2026-09-26 多案例实测对齐 async）：阶段实测 = 搜索 ~4s + 抓取 ~8s（4/5 成功）
 * + 抽取 22-30s/**条候选串行**——60s 只够"第一条抽取一次成功"，第一条 not_found 再试
 * 第二条必爆（五案例 E2E 中 3/5 超时即此因）。90s 容纳"抓取顺利 + 两条候选"；
 * 生产 async 本就走同一预算（后台），不阻塞 path 生成。
 */
export function resolveMaterialCollectionTimeoutMs(): number {
  const raw = Number(process.env.MATERIAL_COLLECTION_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw > 0) return Math.min(raw, 180_000);
  // 2026-10-28 R4 外部评审：c20 下 90s 有 34/77 次采集超时；用户已接受路径生成变慢，
  // 同步注入把默认预算提到 150s（仍为 fail-open，超时后路径照常生成）。
  return 150_000;
}

/** 单次生成最多采集几条 need（防批量/恶意大量声明拖慢 path 生成）。 */
export const MATERIAL_COLLECTION_MAX_NEEDS = 3;

/** 后台采集预算（活的 path 批次 B）：与同步预算同档，脱离关键路径后仍保留 fail-open。 */
export const MATERIAL_COLLECT_ASYNC_BUDGET_MS = 150_000;
/** 占位 marker（与 material-async-collect.service 的 prefix 必须一致；回填按 marker 原位替换）。 */
export const ASYNC_COLLECT_MARKER = '__async_collect__';

/** 带超时的 promise：到点 reject（可选触发 onTimeout，如 abort 下游 signal），成功/失败都清定时器。 */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, onTimeout?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      try { onTimeout?.(); } catch { /* abort 失败不影响 fail-open */ }
      reject(new Error(`MATERIAL_COLLECTION_TIMEOUT:${timeoutMs}ms`));
    }, timeoutMs);
    const unrefTimer = timer as unknown as { unref?: () => void };
    if (typeof unrefTimer.unref === 'function') unrefTimer.unref();
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}



export function admitCollectedWebPackImpl(this: unknown, result: MaterialPackResult): MaterialPackResult {
    if (!result?.pack || result.status !== 'partial') return result;
    const covered = Array.isArray(result.coverage?.covered) ? result.coverage.covered.length : 0;
    const missing = Array.isArray(result.coverage?.missing) ? result.coverage.missing.length : 0;
    // 口径（2026-12-07）：covered/missing 两边都是「期望主题」，covered=0 表示一条目标主题都没覆盖，
    // 同样属于「缺口多于已覆盖」。旧判据 `covered > 0 && missing > covered` 在主题口径下会漏掉
    // 「0 覆盖」这一档；expectedTopics 为空时 missing=0，不触发。
    if (missing > 0 && missing > covered) {
      return {
        status: 'not_found',
        pack: null,
        provenance: [],
        coverage: result.coverage,
        notes: [
          ...(result.notes || []),
          `采集仅覆盖零星局部（covered=${covered} / missing=${missing}），按未命中丢弃，不进入路径`,
        ],
      };
    }
    return result;
  }

  /**
   * 库中联网资料 → pack（语义化打包；fail-open，任何失败回退采集）。
   * 独立函数（不依赖 coordinator this）：后台队列 handler 在进程重启后也能复用同一口径。
   */
export async function buildWebRecordPackQuietly(
    userId: string,
    recordId: string
  ): Promise<MaterialPackResult | null> {
    try {
      const material = readMaterial(userId, recordId);
      if (!material) return null;
      return isSemanticMaterialPackEnabled()
        ? await buildPackFromMaterialAsync(material.record, material.markdown)
        : buildPackFromMaterial(material.record, material.markdown);
    } catch (error) {
      logger.warn('[path-coordinator] 库中联网资料打包失败，回退采集（fail-open）', {
        recordId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** 采集后按入库正文宽化单条 pack（独立函数版本；供 sync 链路与 durable handler 共用）。 */
export async function widenCollectedWebPackWithLibrary(
    userId: string,
    result: MaterialPackResult
  ): Promise<MaterialPackResult> {
    const materialId = typeof result?.pack?.materialId === 'string' ? result.pack.materialId : '';
    if (!materialId) return result;
    const rebuilt = await buildWebRecordPackQuietly(userId, materialId);
    if (!rebuilt?.pack) return result;
    return {
      ...result,
      pack: {
        // 以入库正文重建的宽包为主体（章节/要点都是可逐字核对的原文片段）
        ...rebuilt.pack,
        // 采集链判定过的书目字段优先：搜索结果的书名/来源分级/发布时间比入库记录更完整
        title: result.pack?.title || rebuilt.pack.title,
        publisher: result.pack?.publisher ?? rebuilt.pack.publisher,
        sourceTier: result.pack?.sourceTier ?? rebuilt.pack.sourceTier,
        sourceUrl: result.pack?.sourceUrl || rebuilt.pack.sourceUrl,
        publishedAt: result.pack?.publishedAt ?? rebuilt.pack.publishedAt ?? null,
        license: result.pack?.license ?? rebuilt.pack.license,
        tldr: result.pack?.tldr || rebuilt.pack.tldr,
      },
      // 引文台账跟随宽化后的要点（一一对应，逐字引文）
      provenance: rebuilt.provenance?.length ? rebuilt.provenance : result.provenance,
      // 覆盖缺口以采集链的 coverage.missing 为准（重建包恒为空，不能拿它冒充覆盖完整）
      coverage: result.coverage,
      notes: [
        ...(result.notes || []),
        `资料包已按入库正文重建章节树（sections=${rebuilt.pack.sections.length}，keyPoints=${rebuilt.pack.keyPoints.length}；采集摘要保留为 tldr）`,
      ],
    };
  }

export async function widenCollectedWebPackImpl(this: unknown, userId: string, result: MaterialPackResult): Promise<MaterialPackResult> {
    return widenCollectedWebPackWithLibrary(userId, result);
  }

  /**
   * 资料采集（goal→path 接线缝，最小侵入 + fail-open）：
   *   - 开关：`MATERIAL_COLLECTION_DISABLED=1` 关闭；未声明 needsMaterial 时**零调用**（连模块都不 import）；
   *   - 库优先（活的 path 批次 A）：need 对应的联网资料已在用户库（标题归一匹配）→ 直接用库打包，
   *     **跳过本次采集**——path 重建零联网消费；未命中的 need 才走采集；
   *   - 模式（活的 path 批次 B）：sync=等待采集完成（preview 诊断口径）；async=生产链路
   *     **path 不等联网**——立即返回 pending 占位，真实采集进后台（预算放宽 90s），
   *     完成后等活跃 generation run 清空，再按 marker 回填 template（幂等）；
   *   - 依赖：动态 import path-material-collect，避免把 search/fetch/prompt 依赖注入 path.coordinator 的静态图；
   *   - 超时/失败：fail-open，绝不阻塞路径生成。
   */
export async function resolveMaterialPacksImpl(this: unknown, 
    userId: unknown,
    needsMaterial: unknown,
    mode: 'sync' | 'async' = 'sync'
  ): Promise<MaterialPackResult[] | null> {
    const host = this as PathMaterialsHost;
    if (!needsMaterial) return null;
    if (!isMaterialCollectionEnabled()) return null;

    // 联网插件停用 = 外部检索一律不发（与 executeSkill 的 plugin-gate 同口径）。
    // path 侧是直接 import 调用的内部入口，不经过 executeSkill，必须在入口自检；
    // 否则管理员关掉「联网」后，goal→path 仍会把查询与用户上下文发到第三方搜索。
    if (!isPluginEnabledSync('web')) {
      logger.info('[path-coordinator] 联网插件已停用，跳过资料采集（管理员开关）', {
        userId: typeof userId === 'string' ? userId.trim() : null,
      });
      return null;
    }

    const collectorUserId = typeof userId === 'string' ? userId.trim() : '';

    let collector: typeof import('../skills/path-material-collect');
    try {
      collector = await import('../skills/path-material-collect');
    } catch (error) {
      logger.warn('[path-coordinator] path-material-collect 加载失败，跳过资料采集（fail-open）', {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }

    if (!collector.hasMaterialNeed({ needsMaterial })) return null;

    const needs = (Array.isArray(needsMaterial) ? needsMaterial : [needsMaterial])
      .slice(0, MATERIAL_COLLECTION_MAX_NEEDS) as MaterialNeed[];

    // 来源域分流（2026-10-28 Frontier R1/R2：私有材料 26 次联网 0 成功）：
    // private 不发起检索（公网注定搜不到），由 goal 请用户上传；public 才交给 path-material-collect。
    const { publicNeeds, privateNeeds } = partitionMaterialNeeds(needs);
    if (privateNeeds.length > 0) {
      logger.info('[path-coordinator] 私有资料跳过联网采集（等待用户上传/按手上原文设计）', {
        userId: collectorUserId || null,
        privateTitles: privateNeeds.map((need) => need?.title).filter(Boolean),
        publicCount: publicNeeds.length,
      });
    }
    if (publicNeeds.length === 0) return null;

    // 库优先：已入库的联网资料直接复用（零网络、零 LLM），只对未命中的 need 采集
    const results: MaterialPackResult[] = [];
    const pendingNeeds: MaterialNeed[] = [];
    for (const need of publicNeeds) {
      const libraryRecord = collectorUserId ? findWebRecordByTitle(collectorUserId, String(need?.title || '')) : null;
      if (libraryRecord) {
        const cached = await buildWebRecordPackQuietly(collectorUserId, libraryRecord.id);
        if (cached) {
          results.push({
            ...cached,
            notes: [...(cached.notes || []), '复用库中联网资料（按标题匹配），跳过本次采集（path 重建零重采）'],
          });
          continue;
        }
      }
      pendingNeeds.push(need);
    }

    if (pendingNeeds.length === 0) {
      return results.length > 0 ? results : null;
    }

    // 批次 B：生产链路不等联网——占位 + 后台采集回填
    if (mode === 'async') {
      if (!collectorUserId) return null;
      const placeholders: MaterialPackResult[] = pendingNeeds.map((need) => ({
        status: 'pending' as const,
        pack: null,
        provenance: [],
        coverage: { covered: [], missing: [] },
        notes: [
          '联网资料后台采集中，就绪后自动补充到本路径',
          `${ASYNC_COLLECT_MARKER}:${normalizeTitleForMatch(String(need?.title || ''))}`,
        ],
      }));
      host.dispatchAsyncMaterialCollection(collector, collectorUserId, pendingNeeds, placeholders);
      return results.length > 0 ? [...results, ...placeholders] : placeholders;
    }

    const timeoutMs = resolveMaterialCollectionTimeoutMs();
    const controller = new AbortController();
    const startedAt = Date.now();
    try {
      const collectedRaw = await withTimeout(
        collector.collectMaterialForGoal(pendingNeeds, { signal: controller.signal, userId: collectorUserId || undefined }),
        timeoutMs,
        () => controller.abort()
      );
      // 首采与库优复用同口径（见 widenCollectedWebPacks）：否则同一份资料第一次生成只有
      // 5 章节/6 要点，第二次却能看到 24/24——路径质量取决于缓存状态而非资料本身。
      const collected = await host.widenCollectedWebPacks(
        collectorUserId,
        Array.isArray(collectedRaw) ? collectedRaw : []
      );
      const merged = [...results, ...collected];
      return merged.length > 0 ? merged : null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('[path-coordinator] 资料采集失败，已跳过（fail-open，不阻塞路径生成）', {
        needs: pendingNeeds.map((need) => need?.title).filter(Boolean),
        durationMs: Date.now() - startedAt,
        error: message,
      });
      return [
        ...results,
        {
          status: 'not_found' as const,
          pack: null,
          provenance: [],
          coverage: { covered: [], missing: [] },
          notes: [`资料采集失败，已跳过（fail-open）：${message}`],
        },
      ];
    }
  }

  /**
   * 后台采集（批次 B）：预算放宽 90s（脱离 20s 关键路径）；采集（含入库，批次 A）完成后，
   * 等活跃 generation run 清空（不与生成事务竞争 template 写），再按 marker 把近期路径里的
   * pending 占位**原位替换**为真实 pack。重启丢任务=可接受（下次生成库优先命中，资料不丢）。
   *
   * Phase 2.4：改为 durable 队列（material.web-collect），重启后可恢复；handler 见本文件底部。
   * 每次 path 生成请求都是独立业务动作（库优先只按“本次是否已入库”跳过），因此**不设 dedupeKey**——
   * 用固定 key 会把后续生成对同一标题的再次采集永久挡掉。
   */
export function dispatchAsyncMaterialCollectionImpl(this: unknown, 
    _collector: typeof import('../skills/path-material-collect'),
    userId: string,
    needs: MaterialNeed[],
    _placeholders: MaterialPackResult[]
  ): void {
    void enqueueBackgroundJob({
      jobType: MATERIAL_WEB_COLLECT_JOB_TYPE,
      payload: {
        userId,
        needs,
        context: captureBackgroundJobContext(),
      } satisfies MaterialWebCollectJobPayload,
      maxAttempts: 3,
    }).catch((error) => {
      // 入队失败保持 fail-open：路径生成不因资料采集排队失败而失败。
      logger.warn('[path-coordinator] 后台联网采集入队失败（fail-open，资料下次生成经库优先补齐）', {
        userId,
        needs: needs.map((need) => need?.title).filter(Boolean),
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

/** 后台联网采集任务类型（Phase 2.4）。 */
export const MATERIAL_WEB_COLLECT_JOB_TYPE = 'material.web-collect';

export interface MaterialWebCollectJobPayload {
  userId: string;
  needs: MaterialNeed[];
  context?: BackgroundJobTraceContext;
}

/** 宽化 + 准入（与 coordinator 内 sync/async 链路同口径的独立版本）。 */
async function widenCollectedWebPacksWithLibrary(
  userId: string,
  results: MaterialPackResult[]
): Promise<MaterialPackResult[]> {
  const widened = await Promise.all(results.map((result) => widenCollectedWebPackWithLibrary(userId, result)));
  return widened.map((result) => admitCollectedWebPackImpl(result));
}

/**
 * `material.web-collect` handler：采集 → 宽化 → 按 marker 原位回填。
 * - 采集失败保持原 fail-open：回填 not_found 后正常完成（不重试，避免 150s 采集预算被反复消耗）；
 * - 其它意外错误向上抛，由队列指数退避重试。
 */
export async function runMaterialWebCollectionJob(
  payload: MaterialWebCollectJobPayload
): Promise<void> {
  const { userId, needs } = payload;
  await runWithBackgroundJobContext(payload.context, async () => {
    const startedAt = Date.now();
    let collected: MaterialPackResult[];
    try {
      const collector = await import('../skills/path-material-collect');
      const collectedRaw = await withTimeout(
        collector.collectMaterialForGoal(needs, { userId }),
        MATERIAL_COLLECT_ASYNC_BUDGET_MS,
        () => undefined
      );
      collected = Array.isArray(collectedRaw) ? collectedRaw : [];
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('[path-coordinator] 后台联网采集失败（fail-open，资料下次生成经库优先补齐）', {
        userId,
        needs: needs.map((need) => need?.title).filter(Boolean),
        durationMs: Date.now() - startedAt,
        error: message,
      });
      // 2026-10-28 R4 外部评审：失败也回填 not_found，否则占位永远停在「采集中」
      // （本轮 34 次 90s 超时 → 46 条 pending 长期挂起）。回填后学习者至少能看到
      // 「没采到 + 原因」，下次生成走库优先重试。
      const failedPatches: AsyncMaterialPatch[] = needs
        .map((need) => ({
          needTitle: String(need?.title || '').trim(),
          result: {
            status: 'not_found' as const,
            pack: null,
            provenance: [],
            coverage: { covered: [], missing: [String(need?.title || '').trim()].filter(Boolean) },
            notes: [`后台联网采集失败（fail-open）：${message}`],
          },
        }))
        .filter((patch) => patch.needTitle);
      if (failedPatches.length > 0) {
        await patchPathsWithAsyncMaterialsFailOpen(userId, failedPatches);
      }
      return;
    }
    // 后台回填同样宽化（与同步链路同口径）：否则异步路径回填进 template 的仍是 5 章节/6 要点。
    const widened = await widenCollectedWebPacksWithLibrary(userId, collected);
    // not_found 也要回填：否则 pending 占位永远停在「资料采集中」，
    // 学习者与后续分析都无法区分「还在采」与「没采到」。
    const patches: AsyncMaterialPatch[] = widened
      .map((result, index) => ({ needTitle: String(needs[index]?.title || '').trim(), result }))
      .filter((patch) => patch.needTitle);
    if (patches.length === 0) {
      logger.info('[path-coordinator] 后台联网采集无结果可回填（fail-open）', {
        userId,
        durationMs: Date.now() - startedAt,
      });
      return;
    }
    logger.info('[path-coordinator] 后台联网采集完成，回填结果', {
      userId,
      statuses: patches.map((patch) => patch.result?.status),
      durationMs: Date.now() - startedAt,
    });
    await patchPathsWithAsyncMaterialsFailOpen(userId, patches);
  });
}

/** 回填走 materials 域 service（coordinator 无 DB 直连边界）；失败保持 fail-open。 */
async function patchPathsWithAsyncMaterialsFailOpen(
  userId: string,
  patches: AsyncMaterialPatch[]
): Promise<void> {
  try {
    await patchPathsWithAsyncMaterials(userId, patches);
  } catch (error) {
    logger.warn('[path-coordinator] 后台资料回填失败（fail-open）', {
      userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** 由 bootstrap 调用；未注册时 worker 对 material.web-collect 直接落 failed。 */
export function registerMaterialCollectionBackgroundJobHandlers(): void {
  const handler: BackgroundJobHandler<MaterialWebCollectJobPayload> = runMaterialWebCollectionJob;
  registerBackgroundJobHandler(MATERIAL_WEB_COLLECT_JOB_TYPE, handler);
}
export async function patchPathsWithAsyncMaterialsImpl(this: unknown, userId: string, patches: AsyncMaterialPatch[]): Promise<void> {
    try {
      await patchPathsWithAsyncMaterials(userId, patches);
    } catch (error) {
      logger.warn('[path-coordinator] 后台资料回填失败（fail-open）', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

export async function buildNormalizedGoalInputImpl(this: unknown, 
    input: GoalPathRequest,
    config: PathAgentInputConfig,
    collectionMode: 'sync' | 'async' = 'sync'
  ): Promise<PathGenerationInput> {
    const host = this as PathMaterialsHost;
    const goalFinalPayload: GoalFinalPayload = {
      sourceConversationId: input.sourceConversationId,
      existingPathId: input.existingPathId,
      rawGoal: input.rawGoal,
      visibleSummary: input.visibleSummary || null,
      conversationHistory: input.conversationHistory || [],
      finalUserVisible: typeof input.finalUserVisible === 'string' ? input.finalUserVisible : null,
      // 用户侧补充说明（path 页面"补充说明重新生成"）
      adjustments: typeof input.adjustments === 'string' && input.adjustments.trim() ? input.adjustments.trim() : null,
      // 前置知识探测结果（goal 层 prerequisiteCheckResults 透传）
      prerequisiteCheckResults: input.prerequisiteCheckResults || null,
      // 澄清契约（2026-11-20 Phase 2）：goal 的第一性输入，直接进 normalizedInput
      clarification: input.clarification || null,
      // goal→path 配置式值流转（routings 表抽取；装配时优先于 visibleSummary）
      goalHandoffFields: input.goalHandoffFields || undefined,
    };

    const source: Record<string, unknown> = {
      rawGoal: goalFinalPayload.rawGoal,
      visibleSummary: goalFinalPayload.visibleSummary || null,
      understanding: {
        real_problem: goalFinalPayload.visibleSummary?.realProblem || null,
        surface_goal: goalFinalPayload.visibleSummary?.surfaceGoal || null,
        motivation: goalFinalPayload.visibleSummary?.motivation || null,
        urgency: goalFinalPayload.visibleSummary?.urgency || null,
        background_experience: goalFinalPayload.visibleSummary?.backgroundExperience || null,
        learning_signal: goalFinalPayload.visibleSummary?.learningSignal || null,
        pain_points: goalFinalPayload.visibleSummary?.painPoints || [],
        constraints_and_boundaries: goalFinalPayload.visibleSummary?.constraintsAndBoundaries || [],
        scenario: goalFinalPayload.visibleSummary?.scenario || null,
        current_pain_point: goalFinalPayload.visibleSummary?.currentPainPoint || null,
        // 用户侧补充说明：重规划时的最高优先级输入（用户明确说"哪里不合适"）
        adjustments: goalFinalPayload.adjustments,
        background: {
          current_level: goalFinalPayload.visibleSummary?.currentBaseline?.level || null,
          available_time: goalFinalPayload.visibleSummary?.resources?.timeBudget || null,
        },
        current_baseline: goalFinalPayload.visibleSummary?.currentBaseline || null,
        available_resources: {
          time_budget: goalFinalPayload.visibleSummary?.resources?.timeBudget || null,
          time_horizon: goalFinalPayload.visibleSummary?.resources?.timeHorizon || null,
          time_per_session: goalFinalPayload.visibleSummary?.resources?.timePerSession || null,
        },
        deadline_text: goalFinalPayload.visibleSummary?.resources?.deadlineText || null,
        success_criteria: {
          observable_result: goalFinalPayload.visibleSummary?.successCriteria?.observableResult || null,
          acceptance_check: goalFinalPayload.visibleSummary?.successCriteria?.acceptanceCheck || null,
        },
      },
      collected: {
        level: goalFinalPayload.visibleSummary?.currentBaseline?.level || null,
        timePerDay: goalFinalPayload.visibleSummary?.resources?.timeBudget || null,
      },
      conversationHistory: goalFinalPayload.conversationHistory || [],
    };

    const visibleSummary = goalFinalPayload.visibleSummary;
    const normalizedInputV1 = host.buildNormalizedInputV1(
      goalFinalPayload.goalHandoffFields || null,
      visibleSummary,
      goalFinalPayload.rawGoal,
      input.learnerLoadProfile ?? null,
      input.triageHint ?? null,
      goalFinalPayload.clarification ?? null
    );
    if (goalFinalPayload.prerequisiteCheckResults?.length) {
      normalizedInputV1.prerequisiteCheckResults = goalFinalPayload.prerequisiteCheckResults;
    }
    // 用户侧补充说明：core 规则要求消费 normalizedInput.understanding.adjustments，
    // 但 buildNormalizedInputV1 不产出 understanding ⇒ 该规则永无输入（审计 P1 §2.2a/§2.2c）。
    // 只补这一个键，不把整个 understanding 塞进 normalizedInput。
    if (goalFinalPayload.adjustments) {
      normalizedInputV1.understanding = {
        ...(normalizedInputV1.understanding || {}),
        adjustments: goalFinalPayload.adjustments,
      };
    }

    // goal→path 资料采集：goal 声明了 needsMaterial 才触发（缺省零调用）；采集失败 fail-open。
    // 来源优先配置式 handoff（若后续登记路由），否则 visibleSummary 白名单透传（understanding.needsMaterial）。
    // 2026-11-23 契约收紧：**path 不再自行从目标文本派生采集需求**。此前
    // deriveMaterialNeedsFromGoalText 会在 goal 明确判定「不需要资料」后，用正则+前 24 字切片
    // 偷偷发起公网搜索（Case 2 实证：一句 learningDirection 被截成「这条路径先聚焦一件事：让模型从学」
    // 当检索词，抓回一篇大模型训练技术文，整条教育心理学路径被绑架）。联网备课的唯一触发权威
    // 是 goal 显式产出的 needsMaterial（或用户显式挂载的资料）；path 侧不再有第二判断。
    const handoffFields = goalFinalPayload.goalHandoffFields ?? undefined;
    const visibleSummaryRecord = visibleSummary as unknown as Record<string, unknown> | null | undefined;
    const needsMaterial = handoffFields?.['understanding.needsMaterial']
      ?? handoffFields?.needsMaterial
      ?? visibleSummaryRecord?.needsMaterial
      ?? null;
    // 附件理解摘要（path-material-brief）惰性就绪：path 是长流程，值得等 brief（有预算上限）——
    // path-planning 拿到 brief 的 naturalDivisions/目录后才知道「这一堆怎么切分学习」。
    // fail-open：生成失败/超时的附件照常以 pack 进路径（brief=null），下次生成再补。
    const uploadUserId = typeof input.userId === 'string' ? input.userId.trim() : '';
    const goalFinalPayloadRecord = goalFinalPayload as unknown as Record<string, unknown>;
    const understandingRecord = asRecord(goalFinalPayloadRecord.understanding);
    const materialSelectionQuery = [
      understandingRecord.surface_goal,
      understandingRecord.real_problem,
      visibleSummary?.surfaceGoal,
      visibleSummary?.realProblem,
      asRecord(visibleSummary?.confirmedProposal).goal,
    ]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .join(' ');
    // 显式挂载分支（资料跟路径生成走）：请求携带 materialIds 数组（含 []）时只按给定 id
    // 直取记录建 pack——顺序保留、所有权随 readRecord 校验、缺失/非上传来源忽略，
    // **不做**资料库排序与 rerank 闸；[] 表示用户显式不挂载，零扫描零注入。
    // undefined（存量会话 / VL / 直连 POST /paths/generate）=沿用资料库自动扫库语义。
    const explicitMaterialIds = Array.isArray(input.materialIds)
      ? input.materialIds.map((id) => String(id || '').trim()).filter(Boolean)
      : null;
    // 开放专题包（2026-12-07）：资料落在 `topic-<packId>` 归属目录，不在学习者账号目录。
    // 显式挂载按 `[学习者 userId, 专题归属键]` 顺序回退读取（前者优先，同 id 时以学习者自己的为准）。
    const topicPackId = typeof input.topicPackId === 'string' ? input.topicPackId.trim() : '';
    const topicOwner = topicPackId ? topicOwnerKey(topicPackId) : '';
    const materialOwnerKeys = uploadUserId
      ? topicOwner
        ? [uploadUserId, topicOwner]
        : [uploadUserId]
      : topicOwner
        ? [topicOwner]
        : [];
    // 专题在线规划窗口：12 份（与 100 份资料池上限解耦）；普通请求仍 3 份。
    const packLimit = topicPackId ? MAX_TOPIC_PACK_MATERIALS : MAX_UPLOAD_MATERIAL_PACKS;
    let gatedSelected: MaterialRecord[];
    if (explicitMaterialIds !== null) {
      const picked: MaterialRecord[] = [];
      const missing: string[] = [];
      for (const id of explicitMaterialIds) {
        if (picked.some((record) => record.id === id)) continue;
        const record = readRecordFromOwners(materialOwnerKeys, id);
        if (record && record.origin !== 'web') picked.push(record);
        else missing.push(id);
      }
      if (picked.length > packLimit) {
        // 2026-12-26 Topic Pack v2：大规模专题包（如 48–100 份）在 Path Planning 阶段用文档级 RAG
        // 选出最契合当前收敛目标的 Top-12 份（个人资料优先保留 ≤3 份），避免 82k 超大 Prompt 与 429；
        // 各阶段任务设计会在 Stage 层再对全池做二次按里程碑召回。
        const personalDocs = uploadUserId
          ? picked.filter((record) => record.userId === uploadUserId).slice(0, MAX_UPLOAD_MATERIAL_PACKS)
          : [];
        const personalSet = new Set(personalDocs.map((record) => record.id));
        const poolDocs = picked.filter((record) => !personalSet.has(record.id));
        const slots = Math.max(1, packLimit - personalDocs.length);
        const ranked = await rankMaterialsForQuery({
          records: poolDocs,
          query: materialSelectionQuery,
          topK: slots,
          rerank: true,
        });
        gatedSelected = [...personalDocs, ...ranked.map((hit) => hit.record)];
        logger.info('[path-coordinator] 大规模专题包文档级 RAG 选材（Path 窗口收窄）', {
          topicPackId: topicPackId || undefined,
          poolSize: picked.length,
          selectedCount: gatedSelected.length,
          selected: gatedSelected.map((record) => record.name),
          query: materialSelectionQuery.slice(0, 120),
        });
      } else {
        gatedSelected = picked;
      }
      if (uploadUserId || topicOwner) {
        logger.info('[path-coordinator] 资料挂载', {
          mode: explicitMaterialIds.length === 0 ? 'explicit-empty' : 'explicit',
          requested: explicitMaterialIds.length,
          selected: gatedSelected.map((record) => record.name),
          missing,
          topicPackId: topicPackId || undefined,
          query: materialSelectionQuery.slice(0, 120),
        });
      }
    } else {
      // 资料库选择：先排序（现有 quality=reject 已在 selectMaterials 里排除），再只给选中的
      // 少数资料补离线质检——上传后的异步判定可能还没落盘；不能对所有库文件并发打模型。
      const uploadRecords = uploadUserId ? listMaterials(uploadUserId) : [];
      const uploadSelection = uploadUserId
        ? await selectMaterialsRanked({
            userId: uploadUserId,
            query: materialSelectionQuery,
            limit: MAX_UPLOAD_MATERIAL_PACKS,
            includeWeb: false,
            records: uploadRecords,
          })
        : {
            selected: [] as MaterialRecord[],
            omitted: [] as MaterialRecord[],
            total: 0,
            strategy: 'recent' as const,
            hasPhraseHit: false,
          };
      if (uploadSelection.selected.length > 0) {
        const checked = await ensureMaterialQualityVerdicts(uploadUserId, uploadSelection.selected);
        const byId = new Map(checked.map((record) => [record.id, record]));
        uploadSelection.selected = uploadSelection.selected
          .map((record) => byId.get(record.id) ?? record)
          .filter((record) => record.quality?.action !== 'reject');
      }
      // 注入 rerank 闸门（2026-10-21 评测：bge-reranker-v2-m3 误杀≤2% 时拦 57.1%；
      // 阈值 MATERIAL_RERANK_GATE_MIN_SCORE 缺省 0.29；未配置/失败 fail-open 全放行）。
      const rerankGate = await applyMaterialRerankGate({
        query: materialSelectionQuery,
        records: uploadSelection.selected,
      });
      // 绝对适配门（2026-12-01）：rerank 只做相对排序、单候选还会直接放行；这里用决策模型
      // 判「这份资料是否真的服务目标」，把「库里只有一份无关资料 → 每条路径都注入」的洞补上。
      // 只作用于自动选材；显式挂载（materialIds）不经过本分支。
      const fitGate = await applyMaterialFitGate({
        query: materialSelectionQuery,
        records: rerankGate.kept,
      });
      gatedSelected = fitGate.kept;
      // 2026-10-21 离线对比裁决（doc/local/RESOURCE-LIBRARY-OPT-2026-10-20/INJECTION-GATE-COMPARISON.md）：
      // 片段闸门拿去过滤注入会误杀"学科相关但措辞无 4 字重叠"的真引用资料（60 条真实路径里 9/15），
      // 故这里只记录不过滤——无片段命中的名单进日志供观测。
      const noPhraseHit = gatedSelected.filter(
        (record) => !materialRecordHasPhraseHit(materialSelectionQuery, record)
      );
      if (uploadUserId && uploadSelection.total > 0) {
        logger.info('[path-coordinator] 资料库选择', {
          total: uploadSelection.total,
          selected: gatedSelected.map((record) => record.name),
          omitted: uploadSelection.omitted.map((record) => record.name),
          gateDropped: rerankGate.dropped.map((record) => record.name),
          gateApplied: rerankGate.applied,
          fitDropped: fitGate.dropped.map((record) => ({
            name: record.name,
            score: Number(fitGate.scores[record.id]?.toFixed(3)),
          })),
          fitApplied: fitGate.applied,
          fitReason: fitGate.reason,
          noPhraseHit: noPhraseHit.map((record) => record.name),
          strategy: uploadSelection.strategy,
          query: materialSelectionQuery.slice(0, 120),
        });
      }
    }

    // 附件 brief 惰性就绪（两条分支同需求）：到点未就绪的照常以 pack 进路径（brief=null）。
    if (gatedSelected.length > 0) {
      try {
        await collectBriefsWithDeadline(gatedSelected, 90_000);
      } catch (error) {
        logger.warn('[path-coordinator] 附件 brief 就绪失败（fail-open）', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // 附件是主线：用户上传的资料优先进入路径（本地读盘，无网络、无 LLM）
    const uploadedPacks = await host.resolveUploadedMaterialPacks(input.userId, gatedSelected, packLimit);
    const uploadedMaterialIds = new Set(
      uploadedPacks.map((pack: MaterialPackResult) => pack.pack?.materialId).filter((id: string | null | undefined): id is string => !!id)
    );
    // 联网采集只用于补信息（goal 声明 needsMaterial 才触发）。
    // 显式**非空**挂载（materialIds 列表）时**不触发联网采集**：列表即本次路径的资料全集，
    // 否则用户明确“只学这两章”仍会被外部检索结果顶掉/混入（2026-11-24 真数据回测实证）。
    // 显式空数组（C 端新对话默认）只表示「不注入本地资料」：goal 若声明了 public needsMaterial，
    // 仍应联网补公开资料。旧逻辑把 [] 也当资料全集锁死，导致 C 端新目标永远不触发联网采料
    // （2026-12-12 走查：needsMaterial 已声明，库中 0 条联网资料，路径无任何资料引用）。
    const webCollectionAllowed = explicitMaterialIds === null || explicitMaterialIds.length === 0;
    const collectedPacks = (webCollectionAllowed
      ? (await host.resolveMaterialPacks(input.userId, needsMaterial, collectionMode) || [])
      : []).filter(
      (pack: MaterialPackResult) => !(pack.pack?.materialId && uploadedMaterialIds.has(pack.pack.materialId))
    );
    const materialPacks = [...uploadedPacks, ...collectedPacks];

    // 死占位惰性清理（2026-10-26 评审 #8）：回填窗口（15 分钟）外仍带 marker 的 pending
    // 占位永远不会被回填（重启丢后台任务/采集失败后 marker 永挂）——每次走到资料装配
    // 就顺手把该用户的死占位降级，不引入定时器。fire-and-forget，不阻塞生成。
    if (typeof input.userId === 'string' && input.userId.trim()) {
      void import('../services/materials/material-async-collect.service')
        .then(({ deactivateStaleAsyncPlaceholders }) => deactivateStaleAsyncPlaceholders(input.userId as string))
        .catch((error) => {
          logger.warn('[path-coordinator] 死占位惰性清理失败（fail-open）', {
            userId: input.userId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }

    // 单一挂载点：定帧层（buildFramedNormalizedInput）负责归一化与字段透传，
    // materials 由本处统一合入（附件在前、联网在后），下游 path-planning 按序消费。
    const framedNormalizedInput = buildFramedNormalizedInput(normalizedInputV1) || normalizedInputV1;
    if (materialPacks.length > 0 && framedNormalizedInput && typeof framedNormalizedInput === 'object') {
      const framedRecord = framedNormalizedInput as unknown as { resources?: Record<string, unknown> };
      framedRecord.resources = { ...(framedRecord.resources || {}), materials: materialPacks };
    }
    // 专题标记与边界声明：投影层按 `topicPackId` 升到 12 份档位，path-planning 按 `topicScope.exclude` 守硬边界。
    // 普通请求两个键都不写 → 提示词载荷与今天逐键相同。
    if (topicPackId && framedNormalizedInput && typeof framedNormalizedInput === 'object') {
      framedNormalizedInput.topicPackId = topicPackId;
      if (input.topicScope && typeof input.topicScope === 'object') {
        framedNormalizedInput.topicScope = input.topicScope;
      }
    }

    // L2 声明化装配（只读对账）：状态池形状由 sandbox-resolver 的 path provider 声明，
    // 本链只提供确定性定帧结果。缺键打 warn，不阻断。
    void (async () => {
      try {
        const { checkAgentSandboxRefsFromContext } = await import('../services/security/sandbox-resolver.service');
        await checkAgentSandboxRefsFromContext(
          'path-planning',
          'path',
          { normalizedInputV1 },
          { warnContext: { sourceConversationId: input.sourceConversationId || null } }
        );
      } catch {
        // 对账失败不影响主流程
      }
    })();

    const description = (host.pickFirstDefined(source, config.normalizedInput.descriptionSources)
      || normalizedInputV1.problemSpace.realProblem
      || normalizedInputV1.learnerProfile.surfaceGoal
      || goalFinalPayload.rawGoal) as string;
    // 目标学科优先（2026-11-23 槽位拆分）：subject 是路径的学科身份，不能被子目标/应用背景顶替
    const subject = host.normalizeString(visibleSummary?.targetDiscipline)
      || host.pickFirstDefined(source, config.normalizedInput.subjectSources);
    const skillLevel = (host.pickFirstDefined(source, config.normalizedInput.skillLevelSources)
      || normalizedInputV1.learnerProfile.currentBaseline.level
      || 'beginner') as string;
    // #106：可用时间统一由 capacity-authority 定权威与兜底（不再由协调器按配置链自行拼接，
    // 也不再出现 1 小时 这类第四处默认值）。优先级顺序（understanding → collected →
    // visibleSummary）也由 resolver 持有，协调器只提供结构化输入。
    const capacity = resolveCapacity({
      timeDimensions: normalizedInputV1.timeDimensions ?? null,
      understanding: {
        available_resources: {
          time_budget: host.getValueByPath(source, 'understanding.available_resources.time_budget'),
          time_per_session: host.getValueByPath(source, 'understanding.available_resources.time_per_session'),
        },
        background: {
          available_time: host.getValueByPath(source, 'understanding.background.available_time'),
        },
      },
      collected: { timePerDay: host.getValueByPath(source, 'collected.timePerDay') },
      visibleSummary: {
        resources: {
          timeBudget: host.getValueByPath(source, 'visibleSummary.resources.timeBudget'),
          timePerWeek: host.getValueByPath(source, 'visibleSummary.resources.timePerWeek'),
          timePerSession: host.getValueByPath(source, 'visibleSummary.resources.timePerSession'),
        },
      },
      // 已归一的扁平值仅作最后兜底（与结构化来源同值时不会改变结果）
      timeBudget: normalizedInputV1.resources.timeBudget || normalizedInputV1.resources.timePerWeek,
      timePerSession: normalizedInputV1.resources.timePerSession,
    });
    const availableTime = capacity.display;
    const deadlineRaw = host.pickFirstDefined(source, config.normalizedInput.deadlineTextSources);

    let deadline: Date | undefined;
    let deadlineText: string | undefined;

    // P0.1 绝对日期（TIME-TRUST-SCHEME-20261001）：goal 对话模型解析出的外部截止锚
    // （understanding.deadline_date，YYYY-MM-DD）是 L1 硬锚，优先采用——「三个月后考试」
    // 由此落成确定日期而不是相对推算。下方 deadlineTextSources + 相对表述正则推算
    // 保留为「无模型日期时的兜底」，行为与原先一致。
    // R8：handoff 的 understanding.deadline_date 优先，其次 visibleSummary，再次 timeDimensions.deadlineDate（镜像）。
    const modelDeadlineDate = normalizeDeadlineDate(
      host.getValueByPath(source, 'understanding.deadline_date')
        ?? visibleSummary?.resources?.deadlineDate
        ?? normalizedInputV1.timeDimensions?.deadlineDate,
    );
    if (modelDeadlineDate) {
      deadline = new Date(`${modelDeadlineDate}T00:00:00`);
    }

    if (deadlineRaw instanceof Date) {
      deadline = deadline ?? deadlineRaw;
    } else if (typeof deadlineRaw === 'string' && deadlineRaw.trim()) {
      // #57：文本自述「未明确」时不得据其中的相对表述（如「未明确，先按 3 个月规划」里的
      // 「3 个月」）推算硬截止日——那会把模型给的默认节奏伪装成学习者的外部锚，
      // 后续 deadline 驱动的重排会拿一个凭空日期判「进度落后」（实测 5 条非空 deadline 里 3 条如此）。
      // 文本仍保留用于展示。解析口径见 services/learning/deadline-text.ts。
      if (!isDeadlineExplicitlyUnspecified(deadlineRaw)) {
        const absolute = parseAbsoluteDeadline(deadlineRaw);
        if (absolute) deadline = deadline ?? absolute;
        else if (!deadline) deadline = deriveRelativeDeadline(deadlineRaw) ?? undefined;
      }
      deadlineText = deadlineRaw;
    }

    return {
      source: input.source || 'goal',
      mode: input.mode || 'generate',
      userId: input.userId,
      sourceConversationId: input.sourceConversationId,
      existingPathId: input.existingPathId,
      generationRunId: input.generationRunId,
      createdPlaceholder: input.createdPlaceholder,
      description,
      subject: typeof subject === 'string' && subject.trim() ? subject.trim() : undefined,
      deadline,
      deadlineText,
      systemPromptOverrides: input.systemPromptOverrides,
      clarification: input.clarification ?? null,
      userProfile: {
        skillLevel,
        currentSkillLevel: skillLevel,
        timePerDay: availableTime,
        // structuredData 的 routings 声明 handoff:[path]（goal-agent 行），
        // 配置式交接取用优先、旧直连字段回退——与同函数内 needsMaterial 同款取用顺序。
        structuredData: handoffFields?.['structuredData'] ?? input.structuredData ?? null,
        confirmedProposal: config.normalizedInput.includeConfirmedProposal ? input.visibleSummary?.confirmedProposal || null : null,
        conversationHistory: config.normalizedInput.includeConversationHistory ? input.conversationHistory || [] : [],
        normalizedInput: framedNormalizedInput as unknown as PathSceneFramingNormalizedInput,
        goalFinalPayload: {
          source: 'goal',
          mode: 'generate',
          sourceConversationId: goalFinalPayload.sourceConversationId || null,
          existingPathId: goalFinalPayload.existingPathId || null,
          rawGoal: goalFinalPayload.rawGoal,
          finalUserVisible: goalFinalPayload.finalUserVisible || null,
          visibleSummary: goalFinalPayload.visibleSummary || null,
          conversationHistory: goalFinalPayload.conversationHistory || [],
          prerequisiteCheckResults: goalFinalPayload.prerequisiteCheckResults || null,
          // 澄清契约随 goalFinalPayload 持久化，异步生成/重试仍能读到
          clarification: goalFinalPayload.clarification || null,
          // 持久化 handoff 字段，支持异步生成/重试/重生成时仍走配置式装配
          goalHandoffFields: goalFinalPayload.goalHandoffFields || null,
        },
      }
    };
  }

