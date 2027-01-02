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
  clarification: '澄清契约',
  nextAction: '推进动作',
  confirmedProposal: '确认方案',
  structuredData: '结构化档案',
  core: '核心数据',
  state: '回合状态',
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
  prediction: '学习表现预测',
  /* 2026-12-10：学情与记忆出口里剩下的几个扁平键——它们各自成族（没有命名空间可切），
     但不该在中文族名里裸着。加中文标签即可，不必给 yaml 补 family。 */
  blockedFoundations: '阻碍基础',
  recurringConfusions: '反复卡点',
  reusableFoundations: '可复用基础',
  transferSignals: '可迁移信号',
  knowledgeStateSummary: '本课知识状态',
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
  goalConversation: '目标对话',
  userVisible: '学习者可见回复',
  confidenceScores: '置信度评分',
  normalizedInput: '标准化输入',
  cognitiveCore: '认知核心',
  classroomContext: '课堂上下文',
  reply: '回复语',
  controls: '控制信号',
  snapshot: '学习者快照',
  /* 2026-12-12 走查（引擎编排）：01–05 全部阶段的字段族扫了一遍，把仍在筛选下拉 /
     图例 / 分组头里裸着的英文键补齐。这些键多是 skill 的扁平输出（没有命名空间
     可切），按 2026-12-10 的口径只加中文标签，不改 yaml 的 family 声明。 */
  proposalAction: '方案动作',
  conceptKcs: '概念 KC 分解',
  dimensions: '五维档位',
  issues: '评审问题',
  kcGraph: 'KC 依赖图',
  passed: '评审结论',
  previousMilestone: '前一里程碑',
  replanInstructions: '重规划指令',
  score: '综合参考分',
  taskKcLinks: '任务 KC 关联',
  topology: '路径拓扑',
  checkpointAnswer: '检查点作答',
  consistencyNotes: '一致性校验',
  debug: '调试信息',
  emotion: '学习者情绪',
  epistemicGrounding: '认知判决',
  evidence: '证据',
  findings: '问题发现',
  learnerFeedback: '学习者反馈',
  learnerState: '学习者状态',
  masteredConcepts: '自认已掌握',
  memoryDelta: '记忆增量',
  personaSeed: '人物设定',
  reaction: '路径反应',
  recommendations: '改进建议',
  scores: '维度评分',
  selfCalibration: '自评校准',
  selfCalibrationBias: '校准判决',
  struggleConcepts: '自认未掌握',
  transferEvidence: '迁移证据',
  verdict: '裁定结论',
  visibleRequestedChanges: '可见修改项',
  followUpQuestions: '后续追问',
  message: '伴学回复',
  visualIntent: '视觉意图',
}

export function familyZh(name: string): string {
  return FAMILY_ZH[name] || name
}

/**
 * aux 型 skill 的产物去向（2026-12-09）。
 *
 * 这类 skill 在 `prompts/skills.yaml` 登记为 `kind: aux`，按既有设计**不进字段路由**
 * （11 条 aux 同此口径）。所以连线图上它们是 0 输入 0 产出——这是如实的，不是漏声明。
 * 但字面「0 产出」会被读成「它什么都没做」，而它们的产物其实直接进了课堂。
 *
 * 文案口径：卡片只有 300px 宽（缩放到 26% 时更窄），说明必须**一行说得完**。
 * 所以这里只写「产物是什么 → 去了哪」，细节（文件/字段/判分入口）留给 title 与代码。
 */
/* 2026-12-10 用户走查：「不登记为路由字段」写在卡上像在自我否定——YAML 里这两条
   inputs 明明白白声明了消费（opening: sandbox:teaching.scenario + taskMaterial；
   exit-ticket: taskMaterial + sandbox:teaching.board.schema），只是 aux 按设计
   不进路由表（stateAdvance: false），所以图上不画线。产物去向与输入来源拆成两行：
   单行仍受 40 字约束（见 aux-step-display.test.ts），两行都读得完。 */
export const AUX_PRODUCT_NOTE: Record<string, string> = {
  'skill:teaching-opening': '产物直进课堂首屏消息（开场白 + 引导问）',
  'skill:teaching-exit-ticket': '终检题写入 session 产物，经课堂消息下发',
}

/** 未收录的 aux 给一句通用说明（不编造具体去向） */
export const AUX_PRODUCT_NOTE_FALLBACK =
  'aux 型 skill：按既有设计不进字段路由，产物由调用方直接消费'

export function auxProductNote(agentId: string): string {
  return AUX_PRODUCT_NOTE[agentId] || AUX_PRODUCT_NOTE_FALLBACK
}

/**
 * 第二行：aux 卡声明的输入来源（2026-12-10）。
 *
 * 这些引用抄自 skill YAML 的 `inputs[].ref`（teaching-opening: sandbox:teaching.scenario /
 * taskMaterial；teaching-exit-ticket: taskMaterial / sandbox:teaching.board.schema），
 * 由编排层直接注入、没有路由行 —— 所以图上没有入边是如实的，但**没有入边不等于没有输入**。
 *
 * 未收录的 aux 返回空串（宁可不显示，也不编造输入来源）。
 */
export const AUX_CONSUME_NOTE: Record<string, string> = {
  'skill:teaching-opening': '输入由编排层注入：scenario / 画像 / 任务目标',
  'skill:teaching-exit-ticket': '输入由编排层注入：taskMaterial / 板面口径',
}

export function auxConsumeNote(agentId: string): string {
  return AUX_CONSUME_NOTE[agentId] || ''
}

/**
 * 业务相位（2026-12-09）：编排定义 `step.phase` 的展示口径。
 *
 * 背景：03 教学阶段的 8 张卡原本平铺成一条左→右的链，读起来像「按 1..8 顺序各跑一遍」。
 * 真实的执行体是 `LearnStage` 状态机：开场一次、回合循环 N 次、收尾一次。编排定义现在
 * 显式声明每步属于哪个相位，画布据此在卡上方画相位带——这是「业务流程」而不是「步骤清单」。
 *
 * `repeat` 是该相位的运行次数口径，直接写在带上，避免运营去猜「这几张卡到底跑几次」。
 * 未收录的相位原样显示原文（不编造）。
 */
export const PHASE_META: Record<string, { label: string; repeat: string; hint: string }> = {
  build: {
    label: '装配',
    repeat: '每回合前置',
    hint: '进入回合前先装配上下文：学习者快照、当前任务、画像信号与控制项',
  },
  open: {
    label: '开场',
    repeat: '一次',
    hint: '会话开始时生成开场白与引导问，产物直接进首屏消息',
  },
  loop: {
    label: '回合循环',
    repeat: '每条学生消息重进',
    hint: '学生每说一句就重跑一遍：教学回合 →（条件）伴学补强 / 检查点裁决 / 出口测验',
  },
  close: {
    label: '收尾',
    repeat: '一次',
    hint: '会话结束时总结课堂、刷新学习者投影，并生成只记录不执行的重规划建议',
  },
  /* 仿真链（05）：它陪跑的就是 01/02/03 那三段，相位名用「跑到了哪一段」，
     与主链三张图的阶段名对齐，而不是另起一套 sim 术语。 */
  claim: {
    label: '陪跑澄清',
    repeat: '按目标对话轮次',
    hint: '虚拟学习者扮演学生，把 01 目标澄清整段真实跑一遍',
  },
  plan: {
    label: '陪跑规划',
    repeat: '一次',
    hint: '目标收敛后跑 02 路径规划；legacy 路径评审只在旧版 assisted 运行详情里触发',
  },
  teach: {
    label: '陪跑教学',
    repeat: '按教学回合',
    hint: '跑 03 课堂教学：虚拟学习者每回合作答，交给真实教学 Agent 推进',
  },
  grade: {
    label: '评测与沉淀',
    repeat: '会话结束后',
    hint: '裁判与保真度审计走独立面（/api/admin/session-audits，仅黑盒 API 会话），课后记忆沉淀在任一链路完成时触发',
  },
}

export function phaseMeta(phase?: string): { label: string; repeat: string; hint: string } {
  if (!phase) return { label: '', repeat: '', hint: '' }
  return PHASE_META[phase] || { label: phase, repeat: '', hint: '' }
}

const TIMING_META: Record<string, { label: string; tone: string; hint: string }> = {
  'T0-sync': {
    label: 'T0 前置同步',
    tone: 't0',
    hint: '回合前轻量同步判决（阻塞首字，要求极快）',
  },
  'T1-stream': {
    label: 'T1 主流式',
    tone: 't1',
    hint: '主教学流式回复与内联微交互（决定首字与对话体感）',
  },
  'T2-async': {
    label: 'T2 异步旁路',
    tone: 't2',
    hint: '主回复之后异步执行（不阻塞首字与输入，结果按需补推或落库）',
  },
}

/** 回合内时间线标签（T0-sync / T1-stream / T2-async） */
export function timingMeta(timing?: string): { label: string; tone: string; hint: string } {
  if (!timing) return { label: '', tone: 'default', hint: '' }
  return TIMING_META[timing] || { label: timing, tone: 'default', hint: '' }
}

/**
 * 相位行的**展示分组**（2026-12-10 用户走查：「纵向泳道切出大片死黑」）。
 *
 * build 与 open 各自只有 1 张卡，分行时每行右边空掉三分之二的画布。两者都发生在
 * 「进入课堂」这一刻（装配上下文 → 生成开场白），合成一行后是 3 张卡并排、总行数
 * 4→3，而节奏差异（装配每回合 / 开场一次）仍写在行头的 repeat 里——**合的是行，
 * 不是语义**：卡片自身的 phase 不变，dataFlow 里的相位判定照旧。
 *
 * 只并相邻的同组行：build 若被别的相位隔开，不会跨过去并（那样卡片顺序会失真）。
 */
export const PHASE_LANE_GROUP: Record<string, string> = {
  build: 'enter',
  open: 'enter',
}

const LANE_META: Record<string, { label: string; repeat: string; hint: string }> = {
  enter: {
    label: '进入课堂',
    repeat: '装配每回合 · 开场一次',
    hint: '进入回合前先装配上下文（学习者快照 / 当前任务 / 画像信号 / 控制项），会话开始时生成开场白与引导问；两者都落在「进入课堂」这一刻，并作一行展示',
  },
}

/** 相位 → 展示分组（未登记的原样返回，等于不分组） */
export function laneGroupOf(phase?: string): string {
  if (!phase) return ''
  return PHASE_LANE_GROUP[phase] || phase
}

/** 行头文案：优先取分组口径，未登记的退回 phaseMeta（不编造） */
export function laneMeta(group?: string): { label: string; repeat: string; hint: string } {
  if (!group) return { label: '', repeat: '', hint: '' }
  return LANE_META[group] || phaseMeta(group)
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
    /* 契约里偶尔留了 markdown 强调（`**代码确定性合成**`）：那是写给编辑器的，
       渲染到卡片/抽屉里就变成两个星号夹着中文。先剥掉。 */
    .replace(/\*\*/g, '')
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

/**
 * 字段的中文短名：取描述的第一句（到括号/花括号/方括号/逗号/冒号为止）。
 *
 * 抽屉曾用机器码当 H1（`control.checkpoint`），描述里的中文名根本没露出来；
 * 而描述本身是契约原文，动辄带结构清单和日期注记，不能整句当标题。
 * 例：「检查点（question/type/…），间隔满足时可选输出」→「检查点」。
 */
export function fieldTitle(desc?: string, fallback?: string): string {
  const raw = (desc || '').replace(/\*\*/g, '').trim()
  const head = raw.split(/[（([{，,；;：:]/)[0].trim()
  const title = head || (fallback || '').trim()
  if (!title) return ''
  return title.length > 24 ? `${title.slice(0, 24)}…` : title
}

/**
 * 把描述里「纯英文字段名用 / 或 | 连起来」的括号抽出来 → 结构清单。
 *
 * `检查点（question/type/options/hint/correctOptionIds/expectedKeywords）` 里那串括号
 * 对读契约的人有用，对读业务的人是噪声：抽屉里单独排成「包含字段」胶囊，正文只留人话。
 * 只认**全 ASCII 字段名**的括号——含中文说明的括号是注记，不能当结构拆掉。
 */
export function splitFieldStructure(desc?: string): { text: string; fields: string[] } {
  const raw = (desc || '').trim()
  if (!raw) return { text: '', fields: [] }
  let fields: string[] = []
  const text = raw.replace(/[（(]([^）)]+)[）)]/g, (whole, inner: string) => {
    const token = String(inner).trim()
    if (!/^[A-Za-z_][\w.]*(\s*[/|]\s*[A-Za-z_][\w.]*)+$/.test(token)) return whole
    fields = token.split(/[/|]/).map((t) => t.trim()).filter(Boolean)
    return ''
  })
  return {
    text: text.replace(/\s{2,}/g, ' ').replace(/^[，,；;。\s]+|[，,；;。\s]+$/g, '').trim(),
    fields,
  }
}

export interface FieldConstraintInfo {
  enumValues: string[]
  notes: string[]
  /** 形如「后端由 clarification 派生兼容」的兼容字段来源；非约束，单独展示 */
  derivedFrom: string | null
}

/**
 * 从字段描述中提取结构化约束（枚举取值、格式要求、默认值与契约规则），
 * 供阶段详情表与字段检视抽屉独立展示。
 * 「后端由 X 派生兼容」单独归入 derivedFrom：它是来源说明，不该混进契约与格式。
 */
export function extractFieldConstraints(desc?: string): FieldConstraintInfo {
  const raw = (desc || '').trim()
  if (!raw) return { enumValues: [], notes: [], derivedFrom: null }

  const enumSet = new Set<string>()
  const noteSet = new Set<string>()
  const derived = raw.match(/后端由\s*([A-Za-z0-9_./]+)\s*(?:派生兼容|派生)/)
  const derivedFrom = derived ? derived[1].replace(/^它|^此/g, '') : null

  // 提取 `enum a|b|c` 或管道符枚举（至少 2 个英文标识）
  const enumMatches = raw.matchAll(/(?:enum\s+)?([a-z0-9_-]+(?:\|[a-z0-9_-]+)+)/gi)
  for (const m of enumMatches) {
    for (const token of m[1].split('|')) {
      const t = token.trim()
      if (t) enumSet.add(t)
    }
  }

  // 提取括号内包含格式/契约/默认/范围等约束的注记
  const parenMatches = raw.matchAll(/[（(]([^）)]+)[）)]/g)
  for (const m of parenMatches) {
    const inner = m[1].trim()
    if (derived && inner.includes(derived[0])) continue
    if (/(?:YYYY|MM|DD|enum|契约|默认|兜底|范围|格式|必须|不展示|不可|仅|大于|小于|至少|最多|prompt|前端)/i.test(inner)) {
      const cleanedInner = inner.replace(/(?:enum\s+)?[a-z0-9_-]+(?:\|[a-z0-9_-]+)+/gi, '').replace(/^[；;，,\s]+|[；;，,\s]+$/g, '').trim()
      if (cleanedInner) noteSet.add(cleanedInner)
    }
  }

  // 提取独立分句中的契约值/默认值/取值说明
  const clauseMatches = raw.matchAll(/(?:契约值|默认值|取值|格式|范围)[：:]\s*([^；;。]+)/gi)
  for (const m of clauseMatches) {
    const c = m[1].trim()
    if (c) noteSet.add(c)
  }

  return {
    enumValues: [...enumSet],
    notes: [...noteSet],
    derivedFrom,
  }
}
