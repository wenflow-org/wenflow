/**
 * 开放专题包（平台方向）共享 DTO（类型层，运行时零依赖）。
 *
 * 与 frontend/src/api/admin/topicPacks.ts 的消费字段同构；后端真源：
 * - backend/src/routes/admin/topic-packs.ts
 * - backend/src/services/topic-pack/topic-pack.contract.ts
 */

export interface TopicPackListQuery {
  page?: number;
  limit?: number;
  status?: string;
  keyword?: string;
  /** 精确按 slug 查找（优先于模糊 keyword；用于主方向定位避免翻页漏检） */
  slug?: string;
}

export interface TopicPackSyncMcpRequest {
  toolId: string;
  params?: Record<string, unknown>;
  titlePrefix?: string;
}

export interface TopicPackStartValidationRequest {
  profileIds?: string[];
  count?: number;
}

/** 专题包 L0 全景地图与离线索引状态摘要（与后端 TopicPackAtlasSummary 同构）。 */
export interface TopicPackAtlasSummary {
  status: 'ready' | 'indexing' | 'partial';
  totalDocs: number;
  briefReadyCount: number;
  vectorReadyCount: number;
  clusterCount: number;
  uncoveredScopeItems: string[];
  updatedAt: string;
}

export type TopicPackValidationScenarioRole =
  | 'novice_urgent'
  | 'experienced_systematic'
  | 'boundary_probe';

export interface TopicPackValidationPersonaResult {
  profileId: string;
  name: string;
  goalType: string;
  scenarioRole?: TopicPackValidationScenarioRole;
  openingPreview?: string;
  sessionId: string | null;
  status: 'pending' | 'goal_not_converged' | 'path_ready' | 'path_timeout' | 'failed';
  pathTitle: string | null;
  stageCount: number;
  taskCount: number;
  kcStatus?: 'complete' | 'degraded' | 'unknown';
  referencedMaterials: number;
  referencedMaterialIds?: string[];
  injectedMaterials?: number;
  materialCount: number;
  canaryHits: Array<{ term: string; where: string }>;
  usd: number | null;
  error: string | null;
}

export interface TopicPackValidationSummary {
  personaCount: number;
  pathReady: number;
  canaryHits: number;
  personasWithRefs: number;
  uniqueReferencedMaterials?: number;
  kcDegradedCount?: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalUsd: number | null;
}

export interface TopicPackValidationRun {
  id: string;
  packId: string;
  status: 'running' | 'completed' | 'failed';
  finishedAt: string | null;
  error?: string | null;
  results: TopicPackValidationPersonaResult[];
  summary: TopicPackValidationSummary | null;
}
