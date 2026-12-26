/**
 * 路径详情页的轻量视图类型。
 *
 * 后端 /learning/paths/:id 的载荷比 @wenflow/contracts 的 LearningPath 多出若干
 * 视图字段（kcs / materialRefs / pathTopology…）。这里按页面实际消费的字段声明，
 * 避免继续用 Record<string, any> 传播未类型化数据。
 */
import type { GenerationLifecycleDTO, ReplanSnapshotSummary } from '@/api/learning';

export interface PathTaskKc {
  kcId?: string | null;
  name?: string | null;
}

export interface PathMaterialRef {
  materialId?: string | null;
  sectionTitle?: string | null;
  quote?: string | null;
  sourceUrl?: string | null;
}

export interface PathTaskRow {
  id: string;
  title?: string;
  displayLabel?: string | null;
  description?: string | null;
  taskType?: string | null;
  knowledgeType?: string | null;
  status?: string | null;
  milestoneId?: string | null;
  coreConcept?: string | null;
  acceptanceCriteria?: string | null;
  learningObjectives?: string[] | string | null;
  kcs?: PathTaskKc[] | null;
  materialRefs?: PathMaterialRef[] | null;
}

export interface PathStageRow {
  id?: string;
  stageNumber?: number;
  weekNumber?: number;
  title?: string;
  name?: string;
  description?: string | null;
  goal?: string | null;
  status?: string | null;
  learningObjectives?: string[] | string | null;
  subtasks?: PathTaskRow[] | null;
  tasks?: PathTaskRow[] | null;
}

export interface PathMaterialSummary {
  materialId?: string | null;
  title?: string | null;
  sourceUrl?: string | null;
  sections?: Array<{ title?: string | null }> | null;
  chapterHeadings?: string[] | null;
  brief?: { toc?: Array<{ title?: string | null }> | null } | null;
}

export interface PathSceneSummary {
  title?: string;
  summary?: string;
  intent?: string;
  problemBackground?: string | null;
  timeBudget?: string | null;
  timeHorizon?: string | null;
}

export interface PathReplanLineage {
  sourcePathId?: string | null;
  replanMode?: string | null;
  triggerSource?: string | null;
  reason?: string | null;
}

export interface PathDetailRecord {
  id?: string;
  title?: string;
  name?: string;
  description?: string;
  summary?: string | null;
  status?: string | null;
  createdAt?: string;
  updatedAt?: string;
  deadlineText?: string | null;
  /** 预计投入（小时，按任务分钟汇总归一；0/null 表示还没算出，不展示） */
  estimatedHours?: number | null;
  /** 任务分钟汇总的原始值（审计口径），页面不用 */
  estimatedHoursRaw?: number | null;
  milestones?: PathStageRow[] | null;
  weeks?: PathStageRow[] | null;
  stages?: PathStageRow[] | null;
  materials?: PathMaterialSummary[] | null;
  sceneSummary?: PathSceneSummary | string | null;
  generationLifecycle?: GenerationLifecycleDTO | null;
  kcStatus?: { status?: string | null } | null;
  learningProgress?: { percent?: number } | null;
  adjustmentPolicy?: {
    allowedModes?: Array<'expand' | 'compress' | 'replan'>;
    recommendedMode?: 'expand' | 'compress' | 'replan' | null;
  } | null;
  replanLineage?: PathReplanLineage | null;
  firstDeliverable?: string | null;
  deliverableFromLastStage?: boolean | null;
  pathTopology?: string | null;
  canStartLearning?: boolean;
}

export type ReplanSnapshot = ReplanSnapshotSummary;

export interface PathStageStripEntry {
  index: number;
  number: number;
  title: string;
  status: 'done' | 'current' | 'todo' | 'locked';
}
