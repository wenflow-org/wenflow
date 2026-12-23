/**
 * 字段血缘注册表（SKILL_PROTOCOL_V4 §7.2）+ 编辑分级判定（§7.1）
 *
 * 血缘为静态注册（来源：v4 预改造调查 表 B），展示字段的消费者与爆炸半径；
 * 运营编辑核心文件时按三级分类：安全（可发布）/ 受限（需开发确认）/ 阻断（parity 拦截）。
 */

import type { CoreFile } from './core-file-loader';
import { scanCoreFiles } from './core-file-loader';
import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import { PROMPTS_ROOT } from './prompt-paths';

export interface FieldLineageEntry {
  skillId: string;
  /** 字段名；'*' 表示该 skill 全部输出字段 */
  field: string;
  consumers: string[];
  note?: string;
}

/** 内置兜底注册表：必须与 prompts/field-lineage.yaml 内容一致（prompts:lineage:check 校验） */
export const FIELD_LINEAGE: FieldLineageEntry[] = [
  { skillId: 'goal-conversation', field: 'reply', consumers: ['frontend: GoalConversation.vue（对话气泡）', 'frontend: v2/useGoalLive.ts'] },
  { skillId: 'goal-conversation', field: 'nextQuestions', consumers: ['frontend: GoalConversation.vue（追问提示；core 新字段为 nextAction，兼容旧名）'] },
  { skillId: 'goal-conversation', field: 'quickReplies', consumers: ['frontend: GoalConversation.vue renderHints', 'frontend: useGoalLive ×2', 'frontend: constants/fieldBindings/goal.ts'] },
  { skillId: 'goal-conversation', field: 'state', consumers: ['backend: goal-conversation.service resolveStage/Confidence（阶段推进）', 'backend: runtimeEnvelope businessState'] },
  { skillId: 'goal-conversation', field: 'understanding', consumers: ['backend: goal-conversation.service updateCollectedData（主记忆持久化）', 'backend: learning.service（path-planning 输入）'] },
  { skillId: 'goal-conversation', field: 'confirmedProposal', consumers: ['backend: learning.service（path-planning confirmedProposal）', 'frontend: GoalConversation.vue（方案确认卡）'] },
  { skillId: 'goal-conversation', field: 'confidenceScores', consumers: ['backend: prompt-stability 观测（debug）'] },
  { skillId: 'goal-conversation', field: 'needsMaterial', consumers: ['backend: material-collector（采集输入来源·goal→path 接线缝）', 'backend: path.coordinator（透传/落盘到 normalizedInput.resources，接口预留未接线）'] },
  { skillId: 'path-material-collect', field: '*', consumers: ['backend: path-planning（用资料大纲/要点设计路径）', 'backend: teaching 层按需引用选段（接口预留，未接线）'] },
  { skillId: 'teaching-turn', field: 'reply', consumers: ['frontend: LearningPage.vue（aiResponse）', 'backend: AITeachingCoordinator（消息持久化）'] },
  { skillId: 'teaching-turn', field: 'analysis', consumers: ['frontend: LearningPage.vue', 'frontend: CognitiveStatePanel.vue（confusionPoints）'] },
  { skillId: 'teaching-turn', field: 'knowledge', consumers: ['backend: AITeachingCoordinator reconcileTeachingKnowledgeState（看板回灌）', 'frontend: LearningPage.vue（knowledgePoints）'] },
  { skillId: 'teaching-turn', field: 'pedagogy', consumers: ['frontend: LearningPage.vue（strategies）'] },
  { skillId: 'teaching-turn', field: 'control', consumers: ['backend: AITeachingCoordinator（课堂收束判断）', 'backend: peerTriggerService.shouldTrigger（同伴触发）'] },
  { skillId: 'teaching-turn', field: 'visualIntent', consumers: ['backend: teaching-turn-engine（visualIntent 归一化后交绘图节点）'] },
  { skillId: 'teaching-turn', field: 'diagram', consumers: ['backend: teaching-turn-engine（防答案泄漏硬闸后随消息落库）', 'backend: routes/ai-teaching.routes buildMessageResultData（白名单下发）', 'frontend: TeachingDiagram.vue（mermaid 渲染）', 'frontend: V2LearningPage.vue（实况 + 历史两条映射）'] },
  { skillId: 'teaching-turn', field: 'figure', consumers: ['backend: teaching-turn-engine（防答案泄漏硬闸后随消息落库）', 'backend: routes/ai-teaching.routes buildMessageResultData（白名单下发）', 'frontend: TeachingFigure.vue（确定性 SVG 渲染）', 'frontend: V2LearningPage.vue（实况 + 历史两条映射）'] },
  { skillId: 'teaching-wrapup', field: 'summary', consumers: ['frontend: CompletionCard.vue', 'backend: learner.coordinator / profile-lesson-enrich consumer（回灌蒸馏器）'] },
  { skillId: 'teaching-wrapup', field: 'evaluation', consumers: ['backend: AITeachingCoordinator.endSession（持久化）', 'frontend: LearningEvaluationPage.vue'] },
  { skillId: 'teaching-peer-reinforcement', field: 'message', consumers: ['frontend: LearningPage.vue（peerMessage）'] },
  { skillId: 'teaching-peer-reinforcement', field: 'followUpQuestions', consumers: ['frontend: LearningPage.vue'] },
  { skillId: 'profile-adaptive-copy', field: '*', consumers: ['frontend: Dashboard.vue（引导文案）', 'frontend: V2Dashboard.vue（nextStep）'] },
  { skillId: 'profile-lesson-enrich', field: '*', consumers: ['backend: profile-lesson-enrich consumer（learner_evidence 表）'] },
  { skillId: 'path-planning', field: '*', consumers: ['backend: learning.service persistGeneratedPath（learning_paths/milestones 表）', 'frontend: LearningPaths.vue / LearningPathDetail.vue（间接）'] },
  { skillId: 'path-task-design', field: 'subtasks', consumers: ['backend: learning.service（subtasks.create / replan 重建）', 'frontend: LearningPathDetail.vue（间接）'] },
  { skillId: 'simulation-goal-dialogue', field: '*', consumers: ['backend: simulation.coordinator（stageResults.goal）'] },
  { skillId: 'simulation-learn-turn', field: '*', consumers: ['backend: simulation.coordinator / quick-learn.service（transcript/report）'] },
  { skillId: 'simulation-path-evaluate', field: '*', consumers: ['backend: simulation.coordinator（stageResults.path_review）'] },
  { skillId: 'simulation-persona-designer', field: 'personaSeed', consumers: ['backend: admin virtual-learners 路由（persona 持久化）'] },
  { skillId: 'simulation-scenario-designer', field: '*', consumers: ['backend: admin virtual-learners 路由'] },
  { skillId: 'simulation-referee', field: '*', consumers: ['backend: blackbox-runner（refereeReports）', 'frontend: SessionCockpit.vue / MockSessionCockpit.vue'] },
  { skillId: 'simulation-actor-audit', field: '*', consumers: ['backend: blackbox-runner（actorAuditReports）', 'frontend: SessionCockpit.vue'] },
];

/** 查询某 skill 的血缘条目（文件优先，静态表兜底；按 mtime 缓存） */
export function getFieldLineage(skillId: string): FieldLineageEntry[] {
  return loadLineageEntries().filter((entry) => entry.skillId === skillId);
}

/**
 * §2.5 声明式血缘：静态注册表 ∪ 全仓 core inputs 声明推导。
 * 凡 core Y 的 inputs 引用 skill:X.fieldPath，即记为 X 该字段的消费者 skill:Y（inputs 声明）。
 */
export function getFieldLineageWithDeclarations(skillId: string): FieldLineageEntry[] {
  const merged = new Map<string, FieldLineageEntry>();
  for (const entry of getFieldLineage(skillId)) {
    merged.set(entry.field, { ...entry, consumers: [...entry.consumers] });
  }

  const { files } = scanCoreFiles();
  for (const core of files) {
    if (core.skillId === skillId || !core.inputs?.length) continue;
    for (const input of core.inputs) {
      // 血缘只推导 skill: 上游产物引用；sandbox（编排注入）/user（用户平台）不参与 skill 血缘
      if (input.kind !== 'skill' || input.skill !== skillId) continue;
      const consumer = `skill:${core.skillId}（inputs 声明）`;
      const existing = merged.get(input.fieldPath);
      if (existing) {
        if (!existing.consumers.includes(consumer)) existing.consumers.push(consumer);
      } else {
        merged.set(input.fieldPath, { skillId, field: input.fieldPath, consumers: [consumer] });
      }
    }
  }
  return Array.from(merged.values());
}

/** 全量字段血缘（prompts/field-lineage.yaml ∪ 全仓 core inputs 声明推导） */
export function getAllFieldLineage(): FieldLineageEntry[] {
  const merged = new Map<string, FieldLineageEntry>();
  for (const entry of loadLineageEntries()) {
    const key = `${entry.skillId}::${entry.field}`;
    merged.set(key, { ...entry, consumers: [...entry.consumers] });
  }

  const { files } = scanCoreFiles();
  for (const core of files) {
    if (!core.inputs?.length) continue;
    for (const input of core.inputs) {
      if (input.kind !== 'skill' || input.skill === core.skillId) continue;
      const key = `${input.skill}::${input.fieldPath}`;
      const consumer = `skill:${core.skillId}（inputs 声明）`;
      const existing = merged.get(key);
      if (existing) {
        if (!existing.consumers.includes(consumer)) existing.consumers.push(consumer);
      } else {
        merged.set(key, { skillId: input.skill, field: input.fieldPath, consumers: [consumer] });
      }
    }
  }
  return Array.from(merged.values());
}

// 路径解析统一走 prompt-paths：容器内 backend 摊平到 /app，不能写死四级相对路径
const LINEAGE_FILE = path.join(PROMPTS_ROOT, 'field-lineage.yaml');
let lineageCache: { mtimeMs: number; entries: FieldLineageEntry[] } | null = null;

function isValidEntry(value: unknown): value is FieldLineageEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.skillId === 'string' &&
    typeof entry.field === 'string' &&
    Array.isArray(entry.consumers) &&
    entry.consumers.every((c) => typeof c === 'string')
  );
}

/** 血缘文件（prompts/field-lineage.yaml）可编辑；失效或缺席时回退内置静态表 */
function loadLineageEntries(): FieldLineageEntry[] {
  try {
    const stat = fs.statSync(LINEAGE_FILE);
    if (lineageCache && lineageCache.mtimeMs === stat.mtimeMs) {
      return lineageCache.entries;
    }
    const parsed = yaml.load(fs.readFileSync(LINEAGE_FILE, 'utf-8')) as Record<string, unknown>;
    const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
    if (entries.length > 0 && entries.every(isValidEntry)) {
      lineageCache = { mtimeMs: stat.mtimeMs, entries: entries as FieldLineageEntry[] };
      return lineageCache.entries;
    }
  } catch {
    // 文件缺席或损坏 → 静态表兜底
  }
  return FIELD_LINEAGE;
}

export type CoreEditLevel = 'safe' | 'restricted' | 'blocked';

export interface CoreEditClassification {
  level: CoreEditLevel;
  messages: string[];
}

/** §7.1 编辑分级：比较新旧核心文件的字段表结构差异 */
export function classifyCoreEdit(oldCore: CoreFile | null, newCore: CoreFile): CoreEditClassification {
  if (!oldCore) {
    return { level: 'safe', messages: ['首次创建核心文件'] };
  }
  const messages: string[] = [];
  let level: CoreEditLevel = 'safe';

  const newFields = new Map(newCore.fields.map((field) => [field.name, field.type]));
  for (const oldField of oldCore.fields) {
    const newType = newFields.get(oldField.name);
    if (newType === undefined) {
      level = 'blocked';
      messages.push(`字段 ${oldField.name} 被删除（阻断级：需开发同步消费者后方可发布）`);
    } else if (newType !== oldField.type) {
      level = 'blocked';
      messages.push(`字段 ${oldField.name} 类型变更 ${oldField.type} → ${newType}（阻断级）`);
    }
  }
  const oldNames = new Set(oldCore.fields.map((field) => field.name));
  for (const field of newCore.fields) {
    if (!oldNames.has(field.name)) {
      if (level !== 'blocked') level = 'restricted';
      messages.push(`新增字段 ${field.name}（受限级：暂无消费者，开发接入后生效）`);
    }
  }

  if (messages.length === 0) {
    messages.push('文案级修改（安全级：守门三查通过即可发布）');
  }
  return { level, messages };
}
