import { STAGE_LABELS } from '../dataFlow';
import type { FieldBlastRadius } from '../orchestratorSearch';

export type OrchSubPane = 'journey';
export type OrchPane = 'overview' | OrchSubPane;

export interface DriftItem {
  kind?: string;
  key?: string;
  field?: string;
}

export interface SkillNode {
  id: string;
  name: string;
  produces: string[];
}

export interface DefStep {
  step: number;
  role?: string;
  condition?: string;
  loopOver?: string;
  agentId?: string;
  resolved?: {
    displayName?: string;
    kind?: string;
    nodeKind?: string;
    unresolved?: boolean;
  };
}

export interface Stage {
  id: string;
  name: string;
  agentId: string;
  skills: SkillNode[];
  defSteps?: DefStep[];
}

export interface FlowEdge {
  id: string;
  key: string;
  nodes: string[];
  d: string;
  kind: 'start' | 'trunk' | 'base' | 'bypass';
  sx?: number;
  sy?: number;
  label?: string;
  lx?: number;
  ly?: number;
}

export const SUB_PANES: Array<{ id: OrchSubPane; label: string }> = [
  { id: 'journey', label: '字段流转' },
];

export const trunkStageIds = ['goal', 'path', 'teaching'] as const;

export const TRUNK_COPY: Record<string, { title: string; duty: string }> = {
  goal: { title: '目标澄清', duty: '澄清学习范围与交付目标' },
  path: { title: '路径规划', duty: '拆解阶段里程碑与课次' },
  teaching: { title: '课堂教学', duty: '授课、板书推演与课后总结' },
};

export const EDGE_COPY: Record<string, string> = {
  'goal-path': '确认的学习方案',
  'path-teaching': '阶段与单课任务',
};

export const TOPO_HOT: Record<string, string[]> = {
  start: ['start', 'goal'],
  goal: ['goal', 'start', 'edge:goal-path', 'path', 'profile'],
  path: ['path', 'edge:goal-path', 'edge:path-teaching', 'goal', 'teaching', 'profile'],
  teaching: ['teaching', 'edge:path-teaching', 'path', 'profile', 'simulation'],
  profile: ['profile', 'goal', 'path', 'teaching'],
  simulation: ['simulation', 'teaching'],
  'edge:goal-path': ['edge:goal-path', 'goal', 'path'],
  'edge:path-teaching': ['edge:path-teaching', 'path', 'teaching'],
};

export const FAMILY_ZH: Record<string, string> = {
  understanding: '目标理解',
  confirmedProposal: '确认方案',
  structuredData: '结构化档案',
  milestones: '学习里程碑',
  path: '路径主干',
  subtasks: '微课任务',
  knowledge: '知识点状态',
  analysis: '课堂诊断',
  pedagogy: '教学策略',
  control: '课堂控制',
  summary: '课后总结',
  evaluation: '学习评测',
  profile: '学情画像',
  learner: '学习者模型',
  adaptive: '自适应引导',
  persona: '学习者画像',
  scenario: '评测场景',
};

export const STAGE_TAB_COPY: Record<string, string> = {
  goal: '01 目标澄清',
  path: '02 路径规划',
  teaching: '03 课堂教学',
  profile: '学情与记忆',
  simulation: '仿真与评测',
};

/** 阶段前缀剥离：仅在剩余部分仍是复合词时剥离，避免把单词名剥成失去上下文的词。 */
export function shortSkillName(stageId: string, skillId: string): string {
  const bare = skillId.replace(/^skill:/, '');
  const prefix = `${stageId}-`;
  if (!bare.startsWith(prefix)) return bare;
  const rest = bare.slice(prefix.length);
  return rest.includes('-') ? rest : bare;
}

export function familyZh(name: string): string {
  return FAMILY_ZH[name] || name;
}

export function stageTabLabel(s: Stage): string {
  return STAGE_TAB_COPY[s.id] || STAGE_LABELS[s.id] || s.name || s.id;
}

export function stageTabTitle(s: Stage): string {
  return [s.name, `Agent: ${s.agentId}`, `Skill: ${s.skills.length} 个`].join('\n');
}

export function channelKey(fromId: string, idx: number): string {
  return `edge:${fromId}-${trunkStageIds[idx + 1]}`;
}

export interface LocatorChipShape {
  agentId: string;
  pathInRawOutput?: string;
  persistKey?: string;
  render?: string;
  internal?: boolean;
  accumulate?: boolean;
}

export function buildFieldLocatorText(
  br: FieldBlastRadius,
  stageId: string,
  chip: LocatorChipShape | null,
): string {
  return [
    `# 文件：prompts/orchestration/${stageId}.yaml`,
    `# 字段声明：fields[fieldId=${br.fieldId}]`,
    chip ? `# 路由声明：routings[${chip.agentId} → ${br.fieldId}]` : '',
    `# 字段说明：${br.description || '—'}`,
    `# 数据族：${br.family} · 类型：${br.valueType || '未声明'}`,
    chip ? `# 抽取路径：${chip.pathInRawOutput || '（未单独声明）'}` : '',
    chip ? `# 落库键：${chip.persistKey || '未声明'}` : '',
    chip ? `# 可见层：${chip.render === 'hidden' ? '后台隐藏' : '学习者可见'}${chip.internal ? ' · 内部字段' : ''}${chip.accumulate ? ' · 跨轮累积' : ''}` : '',
    `# 写入方：${br.writers.map((w) => `${w.stageId}/${w.stepName}`).join('、') || '（无显式写入方）'}`,
    `# 跨阶段移交：${br.handoffs.map((h) => `${h.fromStage} → ${h.toStage}`).join(', ') || '（仅阶段内）'}`,
    `# 消费方：${br.readers.map((r) => `${r.stageId}/${r.stepName}`).join('、') || '（无显式消费方）'}`,
  ].join('\n');
}

export async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}
