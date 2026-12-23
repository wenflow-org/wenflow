/**
 * 路径详情页的纯展示函数（无 Vue 状态依赖，父/子组件与 composable 共用）。
 *
 * 行为与原 V2LearningPathDetail.vue 内联实现逐条一致：阶段/任务状态判定、
 * 目标文本清洗、任务类型中文标签等。拆分只搬位置，不改口径。
 */
import type { PathStageRow, PathTaskRow } from './types';

export const TASK_REF_LIMIT = 2;

export function stageTasks(stage: PathStageRow): PathTaskRow[] {
  return (stage.subtasks || stage.tasks || []) as PathTaskRow[];
}

export function stageNo(stage: PathStageRow, si: number): number {
  return stage.stageNumber ?? stage.weekNumber ?? si + 1;
}

export function stageDoneCount(stage: PathStageRow): number {
  return stageTasks(stage).filter((t) => t.status === 'completed').length;
}

export function stageStatusRaw(stage: PathStageRow): 'done' | 'open' {
  const tasks = stageTasks(stage);
  if (tasks.length && tasks.every((t) => t.status === 'completed')) return 'done';
  return 'open';
}

export function stageStatus(stages: PathStageRow[], stage: PathStageRow, si: number): 'done' | 'current' | 'todo' {
  if (stageStatusRaw(stage) === 'done') return 'done';
  const firstOpen = stages.findIndex((s) => stageStatusRaw(s) !== 'done');
  return si === firstOpen ? 'current' : 'todo';
}

export function stageLockedOfStage(stage: PathStageRow): boolean {
  return String(stage?.status || '') === 'locked';
}

export function stageLockedOf(stages: PathStageRow[], task: PathTaskRow): boolean {
  const stage = stages.find((s) => stageTasks(s).some((t) => t.id === task.id));
  return String(stage?.status || '') === 'locked';
}

export function stageHasRunningTask(stage: PathStageRow): boolean {
  return stageTasks(stage).some((t) => t.status === 'in_progress');
}

export function objectivesOf(stage: PathStageRow): string[] {
  const raw = stage.learningObjectives;
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter((x) => typeof x === 'string' && x.trim());
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x: unknown) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function taskObjectivesOf(task: PathTaskRow): string[] {
  const raw = task?.learningObjectives;
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter((x) => typeof x === 'string' && x.trim());
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x: unknown) => typeof x === 'string' && x.trim()) : [];
    } catch {
      return raw.trim() ? [raw.trim()] : [];
    }
  }
  return [];
}

export function hasTaskGoalDetail(task: PathTaskRow): boolean {
  return !!(
    (typeof task?.description === 'string' && task.description.trim())
    || taskObjectivesOf(task).length
    || (typeof task?.acceptanceCriteria === 'string' && task.acceptanceCriteria.trim())
    || (typeof task?.coreConcept === 'string' && task.coreConcept.trim())
  );
}

export function taskGoalPreview(task: PathTaskRow): string {
  const desc = typeof task?.description === 'string' ? task.description.trim() : '';
  if (desc) return desc.length > 72 ? `${desc.slice(0, 72)}…` : desc;
  const firstObj = taskObjectivesOf(task)[0];
  if (firstObj) return firstObj.length > 72 ? `${firstObj.slice(0, 72)}…` : firstObj;
  const concept = typeof task?.coreConcept === 'string' ? task.coreConcept.trim() : '';
  return concept;
}

export function taskLockReason(stages: PathStageRow[], task: PathTaskRow): string {
  return stageLockedOf(stages, task) ? '完成上一阶段后开放' : '完成当前课次后开放';
}

export type TaskVisualClass = 'completed' | 'current' | 'locked' | 'todo';

export interface TaskClassContext {
  canLearn: boolean;
  stages: PathStageRow[];
  currentTask: PathTaskRow | null;
  allTasks: PathTaskRow[];
}

export function taskCls(task: PathTaskRow, ctx: TaskClassContext): TaskVisualClass {
  if (task.status === 'completed') return 'completed';
  if (!ctx.canLearn) return 'locked';
  if (stageLockedOf(ctx.stages, task)) return 'locked';
  if (task.status === 'in_progress') return 'current';
  if (ctx.currentTask && task.id === ctx.currentTask.id) return 'current';
  const curIdx = ctx.allTasks.findIndex((t) => t.id === ctx.currentTask?.id);
  const myIdx = ctx.allTasks.findIndex((t) => t.id === task.id);
  return curIdx >= 0 && myIdx > curIdx ? 'locked' : 'todo';
}

export function stageSubtitle(stage: PathStageRow): string {
  const desc = typeof stage?.description === 'string' ? stage.description.trim() : '';
  const goal = typeof stage?.goal === 'string' ? stage.goal.trim() : '';
  return desc || goal;
}

export const TASK_TYPE_LABELS: Record<string, string> = {
  reading: '阅读材料',
  practice: '动手练习',
  project: '项目实践',
  quiz: '小测验',
  acquire: '理清核心',
  deconstruct: '拆解案例',
  model: '模仿练习',
  execute: '动手实操',
  diagnose: '诊断纠错',
  refine: '精进训练',
  consolidate: '综合巩固',
};

export const LEGACY_DISPLAY_LABEL_MAP: Record<string, string> = {
  理解核心原理: '理清核心',
  深入分析原理: '深入拆解',
  评估概念适用性: '边界判断',
  记忆与回顾: '要点回顾',
};

export function taskKindText(task: PathTaskRow): string {
  const raw = task.displayLabel || task.taskType || task.knowledgeType;
  if (!raw) return '任务';
  const text = String(raw).trim();
  return LEGACY_DISPLAY_LABEL_MAP[text] || TASK_TYPE_LABELS[text] || text;
}

export const TOPOLOGY_LABELS: Record<string, string> = {
  exploratory: '探索起步',
  builder: '工程落地',
  exam: '应试提分',
  diagnostic: '诊断决策',
  subject: '学科贯通',
};

export const TOPOLOGY_HINTS: Record<string, string> = {
  exploratory: '这条路径以开阔视野、建立兴趣和基本概念为主',
  builder: '这条路径以动手做出可交付的成果为主',
  exam: '这条路径围绕考试题型与得分点组织',
  diagnostic: '这条路径以诊断问题、作出判断和给出处理建议为主',
  subject: '这条路径按学科体系逐章建立知识结构',
};

export function topologyLabel(pathTopology: unknown): string {
  return TOPOLOGY_LABELS[String(pathTopology || '')] || '';
}

export function topologyHint(pathTopology: unknown): string {
  return TOPOLOGY_HINTS[String(pathTopology || '')] || '';
}

const SESSION_STATUS_LABELS: Record<string, string> = {
  active: '进行中',
  paused: '已暂停',
  initializing: '准备中',
  finalizing: '收尾中',
  timeout: '已超时',
};

export function sessionStatusLabel(status?: string): string {
  return SESSION_STATUS_LABELS[status || ''] || status || '未结束';
}

/** 调整弹窗「指定阶段起」的阶段标题：没有独立标题（与「第 N 阶段」重名）时只显示序号，避免「第 1 阶段 第 1 阶段」。 */
export function stageChoiceTitle(stage: { stageNumber: number; title: string }): string {
  const fallback = `第 ${stage.stageNumber} 阶段`;
  return stage.title && stage.title !== fallback ? stage.title : '';
}
