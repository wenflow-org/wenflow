/**
 * 阶段资料投影共享解析器（2026-12-26 Topic Pack v2）：
 * 供初始阶段设计（stage-enrichment.design-worker）与动态重排（path-replan.redesign）复用同一套逻辑：
 * 1) 大规模专题包（池内资料数 > 路径已打包份数，如 48 vs 12）按本阶段目标做二次文档级 RAG，
 *    将最相关的 Top-6 份按需打包并入本阶段投影（稳压单次 Prompt ≤10 份）；
 * 2) 窗口内章节语义排序（#119 优化项 2，STAGE_MATERIAL_SEMANTIC_ORDER=0 可关）；
 * 3) 覆盖约束语义重排（#119 优化项 3，STAGE_MATERIAL_QUOTA_RERANK=0 可关）。
 * 非专题路径（extractTopicPackId === null）完全跳过步骤 1，行为与既有逻辑逐字等价。
 */
import { logger } from '../../../utils/logger';
import {
  collectMaterialSectionRefs,
  extractPromptMaterials,
  extractTopicPackId,
  resolvePromptMaterialPacks,
  STAGE_MATERIAL_LIMITS,
  type PromptMaterial,
} from '../../materials/material-prompt-projection';
import { buildSectionSemanticOrder } from '../../materials/material-semantic-order';
import { rankMaterialsForQuery } from '../../materials/material-doc-retrieval.service';
import { buildUploadedMaterialPacksAsync } from '../../materials/material-pack.builder';
import { listMaterials } from '../../materials/material-store';
import { topicOwnerKey } from '../../topic-pack/topic-pack.contract';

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
  logPrefix?: string;
  logContext?: Record<string, unknown>;
}

export async function resolveStageMaterialsForMilestone(
  params: ResolveStageMaterialsParams
): Promise<PromptMaterial[] | null> {
  const { normalizedInput, milestone, stageCount, logPrefix = '[path-generation]', logContext = {} } = params;
  const materialWindow = {
    stageNumber: milestone.stageNumber,
    stageCount: Math.max(1, stageCount),
  };
  const stageQuery = [milestone.title, milestone.goal, milestone.description]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join('；');

  let stageMaterialSource: unknown = normalizedInput;
  const stageTopicPackId = extractTopicPackId(normalizedInput);
  if (stageTopicPackId) {
    const topicOwner = topicOwnerKey(stageTopicPackId);
    const allTopicRecords = listMaterials(topicOwner).filter((record) => record.origin !== 'web');
    const existingPacks = resolvePromptMaterialPacks(normalizedInput);
    if (allTopicRecords.length > existingPacks.length) {
      try {
        const stageHits = await rankMaterialsForQuery({
          records: allTopicRecords,
          query: stageQuery,
          topK: 6,
          rerank: true,
        });
        const existingById = new Map<string, unknown>();
        for (const item of existingPacks) {
          const id = String((item as { pack?: { materialId?: unknown } } | null | undefined)?.pack?.materialId || '').trim();
          if (id) existingById.set(id, item);
        }
        const missingRecords = stageHits
          .map((hit) => hit.record)
          .filter((record) => !existingById.has(record.id));
        const dynamicPacks = missingRecords.length > 0
          ? await buildUploadedMaterialPacksAsync(topicOwner, { records: missingRecords, limit: missingRecords.length })
          : [];
        for (const packItem of dynamicPacks) {
          const id = String(packItem?.pack?.materialId || '').trim();
          if (id) existingById.set(id, packItem);
        }
        const prioritized: unknown[] = [];
        const usedIds = new Set<string>();
        for (const hit of stageHits) {
          const item = existingById.get(hit.record.id);
          if (item && !usedIds.has(hit.record.id)) {
            prioritized.push(item);
            usedIds.add(hit.record.id);
          }
        }
        for (const item of existingPacks) {
          const id = String((item as { pack?: { materialId?: unknown } } | null | undefined)?.pack?.materialId || '').trim();
          if (id && usedIds.has(id)) continue;
          prioritized.push(item);
          if (id) usedIds.add(id);
          if (prioritized.length >= 10) break;
        }
        if (prioritized.length > 0) {
          const baseObj = (normalizedInput && typeof normalizedInput === 'object' ? normalizedInput : {}) as Record<string, unknown>;
          const baseResources = (baseObj.resources && typeof baseObj.resources === 'object' ? baseObj.resources : {}) as Record<string, unknown>;
          stageMaterialSource = {
            ...baseObj,
            resources: { ...baseResources, materials: prioritized },
          };
          logger.info(`${logPrefix} 阶段二次文档级 RAG 召回专题包资料`, {
            ...logContext,
            milestoneId: milestone.id,
            stageNumber: milestone.stageNumber,
            poolTotal: allTopicRecords.length,
            newlyPacked: dynamicPacks.length,
            stageMaterialCount: prioritized.length,
          });
        }
      } catch (error) {
        logger.warn(`${logPrefix} 阶段二次 RAG 召回失败，回落规划资料集（fail-open）`, {
          ...logContext,
          milestoneId: milestone.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  let stageSectionOrder: Map<string, number> | null = null;
  if (process.env.STAGE_MATERIAL_SEMANTIC_ORDER !== '0') {
    try {
      const refs = collectMaterialSectionRefs(stageMaterialSource);
      if (refs.length >= 2) {
        stageSectionOrder = await buildSectionSemanticOrder({
          query: stageQuery,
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

  return extractPromptMaterials(
    stageMaterialSource,
    STAGE_MATERIAL_LIMITS,
    materialWindow,
    stageSectionOrder,
    process.env.STAGE_MATERIAL_QUOTA_RERANK !== '0'
  );
}
