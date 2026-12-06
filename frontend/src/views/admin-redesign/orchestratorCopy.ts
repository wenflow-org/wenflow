/**
 * 编排图与检视抽屉共用的中文业务词表与描述清洗工具。
 * 用于把英文键、前端文案键与研发/Prompt 内部注释转化为运营可读的中文业务口径。
 */

export const STAGE_ZH: Record<string, string> = {
  goal: '01 目标澄清',
  path: '02 路径规划',
  teaching: '03 课堂教学',
  profile: '学情与记忆底座',
  simulation: '仿真与评测',
}

export function stageZh(id: string): string {
  return STAGE_ZH[id] || id
}

export const EDGE_ZH: Record<string, string> = {
  'goal-path': '确认的学习方案',
  'path-teaching': '阶段与单课任务',
}

export function edgeZh(fromId: string, toId: string): string {
  return EDGE_ZH[`${fromId}-${toId}`] || `${stageZh(fromId)} → ${stageZh(toId)}`
}

export const FAMILY_ZH: Record<string, string> = {
  understanding: '目标理解',
  confirmedProposal: '确认方案',
  structuredData: '结构化档案',
  core: '核心数据',
  conceptLedger: '概念掌握情况',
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
  diagnostics: '学情诊断',
  memory: '学习记忆',
  review: '复习排期',
  mastery: '掌握度',
  errorPattern: '错因模式',
  signals: '行为信号',
  session: '会话状态',
  plan: '学习计划',
  lesson: '单课内容',
  teaching: '课堂交互',
  turn: '对话轮次',
  board: '板书内容',
  reinforcement: '巩固练习',
  wrapup: '课后总结',
  rubric: '评测标准',
  metrics: '评测指标',
  dialogue: '仿真对话',
  meta: '元信息',
  context: '上下文',
  user: '学习者信息',
  goal: '学习目标',
  assessment: '诊断评估',
  feedback: '反馈建议',
  recommendation: '推荐策略',
  overview: '学习概览',
  progress: '学习进度',
  schedule: '学习排期',
  concepts: '核心概念',
  mistakes: '错题记录',
  hints: '引导提示',
}

export function familyZh(name: string): string {
  return FAMILY_ZH[name] || name
}

const UI_COPY_FAMILY_EXACT = new Set([
  'headline',
  'subtitle',
  'emptyStateCopy',
  'warningCopy',
  'todayActions',
  'ctaText',
  'ctaLabel',
  'greeting',
  'encouragement',
  'badge',
  'banner',
  'tips',
  'nextAction',
  'actionLabel',
  'title',
  'summaryText',
])

/**
 * 判断数据族是否属于前端界面展示文案键（用于在抽屉中折叠归类为「界面展示文案」）。
 */
export function isUiCopyFamily(family: string): boolean {
  if (!family) return false
  if (UI_COPY_FAMILY_EXACT.has(family)) return true
  return /(Copy|Text|Headline|Subtitle|Banner|Greeting|Actions?)$/i.test(family)
}

/**
 * 清洗字段描述中透出的 Prompt/研发内部注释（如括号里的前端隐藏说明、enum 契约枚举与默认值注记）。
 */
export function cleanFieldDescription(desc?: string, fallback?: string): string {
  const raw = (desc || '').trim()
  if (!raw) return fallback || ''

  const cleaned = raw
    // 剔除包含内部/前端/prompt/契约/enum/默认/兜底等研发注释的括号内容
    .replace(/[（(][^）)]*(?:prompt|前端|后端|内部|enum|契约|不展示|默认|兜底|字段名|兼容)[^）)]*[）)]/gi, '')
    // 剔除尾部或独立的 enum / 契约值 / 默认值说明
    .replace(/(?:^|[；;。\s])(?:enum\s+[a-z0-9_|/\s-]+|契约值[：:][^；;。]*|默认值[：:][^；;。]*|不展示给前端[^；;。]*)/gi, '')
    // 清理多余分隔符与首尾标点
    .replace(/\s{2,}/g, ' ')
    .replace(/^[；;，,。.:\s]+|[；;，,\s]+$/g, '')
    .trim()

  if (!cleaned) return fallback || raw
  return cleaned
}
