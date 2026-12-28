/**
 * 阶段资料三轨融合解析器（2026-12-27：方向包 × C 端额外资料 × 渐进式 Path 统一架构）：
 * 供初始阶段设计、渐进式 Stage N+1 设计（stage-enrichment.design-worker）与动态重排（path-replan.redesign）共用。
 *
 * 三轨确定性融合规则：
 * 1) 轨 A — C 端个人额外资料（learner_extra，专题路径独立保底 ≤3 槽、非专题路径 ≤5 槽，永置前排不被方向包挤出）：
 *    合并 Goal 初始个人资料 + 路径中途追加的 `pathExtraMaterialIds`；融合多文档时采用 `projectionMode='semantic'`
 *    （不按阶段位次强切开头背景）。
 * 2) 轨 B — 方向包双路动态 RAG（topic_pack，填充剩余槽位至上限 10 份）：
 *    - 主路：按本阶段 `milestone.title + goal + description` 召回主线文档；
 *    - 补缺路：当渐进式 `previousStageOutcome` 含真实学习缺口（prerequisiteGaps / contractGaps / weakKcs /
 *      exitTicketGaps / prerequisitePatches / strugglingConcepts / stillLearning）时，额外从方向包全池召回 Top-2
 *      补课/先修文档；
 *    - 多文档方向包统一采用 `projectionMode='semantic'`，避免 Stage 3 新召回的 SOP 开头核心规则被三分位窗口切掉。
 * 3) 轨 C — 其余既有资料（web_reference 等）与全量章节语义排序（合并阶段目标 + 上阶段缺口查询词）。
 *
 * 兼容保证：非专题且无中途追加资料的存量路径，不改变 `projectionMode`（默认 `'window'`）与份数上限，
 * 与既有线性长教材的三分位窗口行为逐字等价。
 */
import { logger } from '../../utils/logger';
import {
  collectMaterialSectionRefs,
  extractPathExtraMaterialIds,
  extractPromptMaterials,
  extractTopicPackId,
  resolvePromptMaterialPacks,
  STAGE_MATERIAL_LIMITS,
  topicMaterialOwnerKey,
  type PromptMaterial,
  type PromptMaterialRole,
} from './material-prompt-projection';
export { extractPathExtraMaterialIds };
import { buildSectionSemanticOrder } from './material-semantic-order';
import { rankMaterialsForQuery } from './material-doc-retrieval.service';
import { buildUploadedMaterialPacksAsync } from './material-pack.builder';
import { listMaterials, readRecord, type MaterialRecord } from './material-store';

/** 上一阶段学习信号（结构化最小子集，避免反向依赖 services/learning）。 */
export interface StageMaterialPreviousOutcome {
  fragileConcepts?: string[];
  strugglingConcepts?: string[];
  prerequisiteGaps?: string[];
  stillLearning?: string[];
  contractGaps?: string[];
  weakKcs?: string[];
  exitTicketGaps?: string[];
  prerequisitePatches?: string[];
  parkingLotTopics?: string[];
}

export interface ResolveStageMaterialsParams {
  normalizedInput: unknown;
  milestone: {
    id?: string;
    stageNumber: number;
    title?: string | null;
    goal?: string | null;
    description?: string | null;
  };
  stageCount: number;
  /** 学习者账号 ID（用于按需读取中途追加到路径的 C 端个人资料）。 */
  userId?: string | null;
  /** 路径中途追加的 C 端额外资料 ID 列表（来自 aiPromptTemplate.extraMaterials.materialIds）。 */
  pathExtraMaterialIds?: string[] | null;
  /** 渐进式 Stage N+1 / 重排传入的上一阶段学习信号（驱动方向包补缺路 RAG 与章节排序）。 */
  previousStageOutcome?: StageMaterialPreviousOutcome | null;
  logPrefix?: string;
  logContext?: Record<string, unknown>;
}

const MAX_PROTECTED_LEARNER_EXTRA_SLOTS = 3;
const TOPIC_STAGE_TOTAL_CAP = 10;
const NON_TOPIC_EXTRA_STAGE_CAP = 5;

function materialIdOf(item: unknown): string {
  const id = (item as { pack?: { materialId?: unknown } } | null | undefined)?.pack?.materialId;
  return typeof id === 'string' ? id.trim() : '';
}

function originOf(item: unknown): string {
  const pack = (item as { pack?: { origin?: unknown; sourceUrl?: unknown } } | null | undefined)?.pack;
  if (typeof pack?.origin === 'string' && pack.origin.trim()) return pack.origin.trim();
  const url = typeof pack?.sourceUrl === 'string' ? pack.sourceUrl.trim() : '';
  return url.startsWith('attachment://') ? 'upload' : url ? 'web' : '';
}

function withPackFusionMeta(
  item: unknown,
  meta: { materialRole?: PromptMaterialRole; projectionMode?: 'window' | 'semantic' }
): unknown {
  if (!item || typeof item !== 'object') return item;
  const record = item as Record<string, unknown>;
  const pack = record.pack && typeof record.pack === 'object' ? (record.pack as Record<string, unknown>) : null;
  if (!pack) return item;
  return {
    ...record,
    ...(meta.projectionMode ? { projectionMode: meta.projectionMode } : {}),
    pack: {
      ...pack,
      ...(meta.materialRole ? { materialRole: meta.materialRole } : {}),
    },
  };
}

/** 剥离系统写入的固定先修标签外壳，只保留真正有信息量的缺口概念用于 RAG 召回。 */
function stripGapBoilerplate(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^先修缺口(?:（[^）]*）|\([^)]*\))?[：:\s]*/g, '')
    .replace(/^先修[：:\s]*/g, '')
    .replace(/（本课补课额度已用完）|\(本课补课额度已用完\)/g, '')
    .trim();
}

/** 从上一阶段学习信号提炼缺口补课查询词（供方向包补缺路 RAG 与章节语义排序）。 */
export function buildGapRemediationQuery(outcome?: StageMaterialPreviousOutcome | null): string {
  if (!outcome || typeof outcome !== 'object') return '';
  const terms: string[] = [];
  const seen = new Set<string>();
  const push = (list?: string[], cleanPrefix = false) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const value = cleanPrefix ? stripGapBoilerplate(raw) : String(raw || '').trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      terms.push(value);
      if (terms.length >= 10) return;
    }
  };
  // 优先级：硬先修缺口 / 契约与终检缺口 > 挣扎与薄弱概念 > 仍未掌握项
  push(outcome.prerequisitePatches, true);
  push(outcome.prerequisiteGaps);
  push(outcome.exitTicketGaps);
  push(outcome.contractGaps);
  push(outcome.weakKcs);
  push(outcome.strugglingConcepts);
  push(outcome.fragileConcepts);
  push(outcome.stillLearning);
  return terms.join('；');
}

export async function resolveStageMaterialsForMilestone(
  params: ResolveStageMaterialsParams
): Promise<PromptMaterial[] | null> {
  const {
    normalizedInput,
    milestone,
    stageCount,
    userId,
    pathExtraMaterialIds,
    previousStageOutcome,
    logPrefix = '[path-generation]',
    logContext = {},
  } = params;
  const materialWindow = {
    stageNumber: milestone.stageNumber,
    stageCount: Math.max(1, stageCount),
  };
  const stageQuery = [milestone.title, milestone.goal, milestone.description]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join('；');
  const gapQuery = buildGapRemediationQuery(previousStageOutcome);
  const combinedQuery = [stageQuery, gapQuery].filter(Boolean).join('；');

  let stageMaterialSource: unknown = normalizedInput;
  const stageTopicPackId = extractTopicPackId(normalizedInput);
  const existingPacks = resolvePromptMaterialPacks(normalizedInput);
  const cleanUserId = typeof userId === 'string' ? userId.trim() : '';
  const extraIds = Array.isArray(pathExtraMaterialIds)
    ? Array.from(new Set(pathExtraMaterialIds.map((id) => String(id || '').trim()).filter(Boolean)))
    : [];

  let customStageMaxMaterials: number | null = null;

  // --- 路径 1：存在方向包 OR 存在中途追加 C 端资料 → 启动三轨融合装配 ---
  if (stageTopicPackId || extraIds.length > 0) {
    const topicOwner = stageTopicPackId ? topicMaterialOwnerKey(stageTopicPackId) : '';
    const allTopicRecords = topicOwner
      ? listMaterials(topicOwner).filter((record) => record.origin !== 'web')
      : [];
    const topicRecordIdSet = new Set(allTopicRecords.map((record) => record.id));

    const existingById = new Map<string, unknown>();
    const existingLearnerPacks: unknown[] = [];
    const existingTopicPacks: unknown[] = [];
    const existingWebPacks: unknown[] = [];

    for (const item of existingPacks) {
      const id = materialIdOf(item);
      if (id && !existingById.has(id)) existingById.set(id, item);
      const origin = originOf(item);
      if (origin === 'web') {
        existingWebPacks.push(item);
      } else if (stageTopicPackId && id && topicRecordIdSet.has(id)) {
        existingTopicPacks.push(item);
      } else if (
        stageTopicPackId
        && (item as { pack?: { materialRole?: unknown } })?.pack?.materialRole === 'topic_pack'
      ) {
        existingTopicPacks.push(item);
      } else {
        existingLearnerPacks.push(item);
      }
    }

    // 轨 A：加载中途追加的 C 端个人额外资料（尚未在 existingById 中的部分）
    const newlyPackedLearnerItems: unknown[] = [];
    if (cleanUserId && extraIds.length > 0) {
      const missingExtraRecords: MaterialRecord[] = [];
      for (const id of extraIds) {
        if (existingById.has(id)) continue;
        const record = readRecord(cleanUserId, id);
        if (record && record.origin !== 'web' && !record.archivedAt) {
          missingExtraRecords.push(record);
        }
      }
      if (missingExtraRecords.length > 0) {
        try {
          const builtExtras = await buildUploadedMaterialPacksAsync(cleanUserId, {
            records: missingExtraRecords,
            limit: missingExtraRecords.length,
          });
          for (const packItem of builtExtras) {
            const id = materialIdOf(packItem);
            if (id) existingById.set(id, packItem);
            newlyPackedLearnerItems.push(packItem);
          }
        } catch (error) {
          logger.warn(`${logPrefix} 中途追加的 C 端资料打包失败（fail-open）`, {
            ...logContext,
            milestoneId: milestone.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    // 合并全部 C 端个人资料（2026-12-27 审计修复：中途显式追加的 pathExtraMaterialIds 享有必入下一阶段的
    // 硬保底槽位，不被历史初始资料的相关性排序淘汰；非方向包路径个人资料槽位上限放宽至 NON_TOPIC_EXTRA_STAGE_CAP=5）
    const extraIdSet = new Set(extraIds);
    const guaranteedMidPathPacks: unknown[] = [];
    const remainingInitialLearnerPacks: unknown[] = [];
    const learnerSeen = new Set<string>();
    for (const item of [...newlyPackedLearnerItems, ...existingLearnerPacks]) {
      const id = materialIdOf(item);
      if (id && learnerSeen.has(id)) continue;
      if (id) learnerSeen.add(id);
      if (id && extraIdSet.has(id)) guaranteedMidPathPacks.push(item);
      else remainingInitialLearnerPacks.push(item);
    }

    const learnerSlotBudget = stageTopicPackId ? MAX_PROTECTED_LEARNER_EXTRA_SLOTS : NON_TOPIC_EXTRA_STAGE_CAP;
    const pinnedMidPath = guaranteedMidPathPacks.slice(0, learnerSlotBudget);
    const remainingSlots = Math.max(0, learnerSlotBudget - pinnedMidPath.length);
    let selectedInitialLearner = remainingInitialLearnerPacks;
    if (remainingSlots === 0) {
      selectedInitialLearner = [];
    } else if (remainingInitialLearnerPacks.length > remainingSlots && cleanUserId) {
      const candidateRecords = remainingInitialLearnerPacks
        .map((item) => {
          const id = materialIdOf(item);
          return id ? readRecord(cleanUserId, id) : null;
        })
        .filter((record): record is MaterialRecord => Boolean(record));
      if (candidateRecords.length > remainingSlots) {
        try {
          const rankedLearner = await rankMaterialsForQuery({
            records: candidateRecords,
            query: combinedQuery || stageQuery,
            topK: remainingSlots,
            rerank: true,
          });
          selectedInitialLearner = rankedLearner
            .map((hit) => existingById.get(hit.record.id))
            .filter(Boolean);
        } catch {
          selectedInitialLearner = remainingInitialLearnerPacks.slice(0, remainingSlots);
        }
      } else {
        selectedInitialLearner = remainingInitialLearnerPacks.slice(0, remainingSlots);
      }
    } else if (remainingInitialLearnerPacks.length > remainingSlots) {
      selectedInitialLearner = remainingInitialLearnerPacks.slice(0, remainingSlots);
    }
    const protectedLearnerPacks = [...pinnedMidPath, ...selectedInitialLearner];

    // 轨 B：方向包双路动态 RAG（主目标路 + 上阶段缺口补课路）
    const selectedTopicPacks: unknown[] = [];
    let gapRecalledCount = 0;
    let newlyPackedTopicCount = 0;
    if (stageTopicPackId && allTopicRecords.length > 0) {
      try {
        const primaryTopK = gapQuery ? 4 : 6;
        const primaryHits = await rankMaterialsForQuery({
          records: allTopicRecords,
          query: stageQuery || combinedQuery,
          topK: Math.min(primaryTopK, allTopicRecords.length),
          rerank: true,
        });
        const gapHits = gapQuery
          ? await rankMaterialsForQuery({
              records: allTopicRecords,
              query: gapQuery,
              topK: Math.min(3, allTopicRecords.length),
              rerank: true,
            })
          : [];

        const orderedTopicRecords: MaterialRecord[] = [];
        const pickedTopicIds = new Set<string>();
        for (const hit of primaryHits) {
          if (pickedTopicIds.has(hit.record.id)) continue;
          pickedTopicIds.add(hit.record.id);
          orderedTopicRecords.push(hit.record);
        }
        for (const hit of gapHits) {
          if (pickedTopicIds.has(hit.record.id)) continue;
          if (gapRecalledCount >= 2) break;
          pickedTopicIds.add(hit.record.id);
          orderedTopicRecords.push(hit.record);
          gapRecalledCount += 1;
        }

        const missingTopicRecords = orderedTopicRecords.filter((record) => !existingById.has(record.id));
        const dynamicTopicPacks = missingTopicRecords.length > 0
          ? await buildUploadedMaterialPacksAsync(topicOwner, {
              records: missingTopicRecords,
              limit: missingTopicRecords.length,
            })
          : [];
        newlyPackedTopicCount = dynamicTopicPacks.length;
        for (const packItem of dynamicTopicPacks) {
          const id = materialIdOf(packItem);
          if (id) existingById.set(id, packItem);
        }
        for (const record of orderedTopicRecords) {
          const item = existingById.get(record.id);
          if (item) selectedTopicPacks.push(item);
        }
      } catch (error) {
        logger.warn(`${logPrefix} 阶段方向包双路 RAG 召回失败，回落规划资料集（fail-open）`, {
          ...logContext,
          milestoneId: milestone.id,
          error: error instanceof Error ? error.message : String(error),
        });
        selectedTopicPacks.push(...existingTopicPacks);
      }
    } else if (stageTopicPackId) {
      selectedTopicPacks.push(...existingTopicPacks);
    }

    // 三轨合流：保底 C 端个人额外资料在前 → 方向包主/补缺召回居中 → 其余已有方向包/联网参考补足
    const totalCap = stageTopicPackId ? TOPIC_STAGE_TOTAL_CAP : NON_TOPIC_EXTRA_STAGE_CAP;
    const isMultiDocFused = Boolean(stageTopicPackId && (allTopicRecords.length > 1 || protectedLearnerPacks.length > 0))
      || (protectedLearnerPacks.length > 1);
    const learnerProjectionMode: 'window' | 'semantic' = isMultiDocFused ? 'semantic' : 'window';
    const topicProjectionMode: 'window' | 'semantic' = allTopicRecords.length > 1 ? 'semantic' : 'window';

    const fused: unknown[] = [];
    const usedIds = new Set<string>();
    const pushPack = (
      item: unknown,
      role: PromptMaterialRole,
      projectionMode: 'window' | 'semantic'
    ) => {
      if (fused.length >= totalCap) return;
      const id = materialIdOf(item);
      if (id && usedIds.has(id)) return;
      if (id) usedIds.add(id);
      fused.push(withPackFusionMeta(item, { materialRole: role, projectionMode }));
    };

    for (const item of protectedLearnerPacks) {
      pushPack(item, 'learner_extra', learnerProjectionMode);
    }
    for (const item of selectedTopicPacks) {
      pushPack(item, 'topic_pack', topicProjectionMode);
    }
    for (const item of existingTopicPacks) {
      pushPack(item, 'topic_pack', topicProjectionMode);
    }
    for (const item of existingWebPacks) {
      pushPack(item, 'web_reference', 'window');
    }

    if (fused.length > 0) {
      const baseObj = (normalizedInput && typeof normalizedInput === 'object' ? normalizedInput : {}) as Record<string, unknown>;
      const baseResources = (baseObj.resources && typeof baseObj.resources === 'object' ? baseObj.resources : {}) as Record<string, unknown>;
      stageMaterialSource = {
        ...baseObj,
        resources: { ...baseResources, materials: fused },
      };
      if (!stageTopicPackId && fused.length > STAGE_MATERIAL_LIMITS.maxMaterials) {
        customStageMaxMaterials = Math.min(NON_TOPIC_EXTRA_STAGE_CAP, fused.length);
      }
      logger.info(`${logPrefix} 阶段三轨资料融合完成`, {
        ...logContext,
        milestoneId: milestone.id,
        stageNumber: milestone.stageNumber,
        topicPackId: stageTopicPackId || undefined,
        learnerExtraCount: protectedLearnerPacks.length,
        midPathExtraAdded: newlyPackedLearnerItems.length,
        topicPoolTotal: allTopicRecords.length,
        topicSelectedCount: selectedTopicPacks.length,
        gapRecalledCount,
        newlyPackedTopicCount,
        totalStageMaterials: fused.length,
      });
    }
  }

  let stageSectionOrder: Map<string, number> | null = null;
  if (process.env.STAGE_MATERIAL_SEMANTIC_ORDER !== '0') {
    try {
      const refs = collectMaterialSectionRefs(stageMaterialSource);
      if (refs.length >= 2) {
        stageSectionOrder = await buildSectionSemanticOrder({
          query: combinedQuery || stageQuery,
          sections: refs,
        });
      }
    } catch (error) {
      logger.warn(`${logPrefix} 阶段资料语义排序失败（按原位次继续）`, {
        ...logContext,
        milestoneId: milestone.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const effectiveLimits = customStageMaxMaterials
    ? { ...STAGE_MATERIAL_LIMITS, maxMaterials: customStageMaxMaterials }
    : STAGE_MATERIAL_LIMITS;

  return extractPromptMaterials(
    stageMaterialSource,
    effectiveLimits,
    materialWindow,
    stageSectionOrder,
    process.env.STAGE_MATERIAL_QUOTA_RERANK !== '0'
  );
}
