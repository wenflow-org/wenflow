/** 长字段名缩写：保留前 2 段 + 末段 */
export function shortName(fieldId: string) {
  const parts = fieldId.split('.')
  if (parts.length <= 3) return fieldId
  return `${parts.slice(0, 2).join('.')}…${parts[parts.length - 1]}`
}

export const STAGE_ORDER = ['goal', 'path', 'teaching', 'profile', 'simulation'] as const
export const STAGE_LABELS: Record<string, string> = {
  goal: '澄清', path: '规划', teaching: '教学', profile: '画像', simulation: '仿真',
}

/** 数据族（fieldId 首段）→ 身份色；未收录的按稳定哈希落入调色板 */
const FAMILY_COLORS: Record<string, string> = {
  understanding: '#2f6ae0',     // 目标理解 · 蓝
  clarification: '#4f46e5',     // 澄清契约 · 靛蓝（唯一真相源，独立成族）
  confirmedProposal: '#0ea5e9', // 确认提案 · 天蓝
  confidenceScores: '#0891b2',  // 置信 · 青
  structuredData: '#2563eb',
  core: '#64748b',              // 会话核心 · 灰
  state: '#64748b',             // 回合状态 · 灰（平台状态机，非模型产出）
  normalizedInput: '#8b5cf6',   // 标准化输入 · 紫
  cognitiveCore: '#0d9488',     // 认知核心 · 青绿
  milestones: '#059669',        // 里程碑 · 绿
  path: '#16a34a',              // 路径 · 绿
  subtasks: '#65a30d',          // 子任务 · 橄榄
  previousMilestone: '#4d7c0f',
  analysis: '#e11d48',          // 学习者分析 · 玫红
  control: '#dc2626',           // 控制信号 · 红
  knowledge: '#b45309',         // 知识 · 琥珀
  pedagogy: '#d97706',          // 教学法 · 橙
  reply: '#f59e0b',             // 回复语 · 琥珀
  classroomContext: '#7c3aed',  // 课堂上下文 · 紫
  controls: '#9333ea',
  evaluation: '#db2777',        // 学习评估 · 粉
  summary: '#c026d3',           // 课后总结 · 紫红
  learner: '#a21caf',
  snapshot: '#1d4ed8',          // 学习者快照 · 靛
  profile: '#4338ca',           // 画像 · 靛蓝
  blockedFoundations: '#b45309',
  conceptLedger: '#ca8a04',
  knowledgeStateSummary: '#92400e',
  recurringConfusions: '#9a3412',
  reusableFoundations: '#a16207',
  transferSignals: '#854d0e',
  personaSeed: '#c2410c',
  consistencyNotes: '#ea580c',
  emotion: '#fb7185',
  learnerFeedback: '#f472b6',
  learnerState: '#be185d',
  memoryDelta: '#9f1239',
  masteredConcepts: '#166534',
  selfCalibration: '#3f6212',
  struggleConcepts: '#7c2d12',
  reaction: '#f43f5e',
  visibleRequestedChanges: '#e11d48',
  evidence: '#57534e',
  findings: '#78716c',
  recommendations: '#a8a29e',
  scores: '#35353a',
  verdict: '#44403c',
  debug: '#94a3b8',
}

/** 兜底调色板（未收录数据族按稳定哈希取色，同一族恒同色） */
const PALETTE = [
  '#2f6ae0', '#0d9488', '#d97706', '#7c3aed', '#e11d48',
  '#0ea5e9', '#65a30d', '#9333ea', '#b45309', '#0891b2',
  '#c026d3', '#16a34a', '#dc2626', '#2563eb',
]

/** fieldId → 数据族名（首段；无点号则整体） */
/** 字段的数据族：声明优先（fields[].family → metadata.family），缺省按 fieldId 首段 */
export function declaredFamily(f?: { family?: string | null; metadata?: { family?: string | null } | null }): string | null {
  return f?.family || f?.metadata?.family || null
}

export function familyOf(fieldId: string): string {
  const i = fieldId.indexOf('.')
  return i > 0 ? fieldId.slice(0, i) : fieldId
}

/** 稳定哈希 → 数据族色 */
export function familyHue(family: string): string {
  const known = FAMILY_COLORS[family]
  if (known) return known
  let h = 0
  for (let i = 0; i < family.length; i++) h = (h * 31 + family.charCodeAt(i)) >>> 0
  return PALETTE[h % PALETTE.length]
}
