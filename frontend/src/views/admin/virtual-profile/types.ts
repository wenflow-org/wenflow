/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：只放「虚拟学习者画像」页与子组件/组合式函数共享的类型声明，
 * 不含任何运行期逻辑与文案；模板结构、class、行为均未改动。
 */

/* ---------- 会话流水（运行记录 / 概览读数 / 模拟日程共用） ---------- */
export interface RunItem {
  time: string
  /** 原始创建时间 ISO（会话流水按日期分组用；time 是相对时间文案） */
  createdAt?: string
  stage: string
  result: string
  tone: 'ok' | 'warn' | 'bad'
  paused?: boolean
  /** 实验模式（stageResults.experiment.mode，缺省 assisted）：评审报告入口只给黑盒运行 */
  mode?: string
  sessionId?: string
  storyId?: string | null
  storyTitle?: string | null
  pathId?: string | null
  /** 这次跑到了哪（2026-10-24 用户「虚拟性这边是不是该加上一部分」）：
      运行行只给阶段条与终态看不出进度，这三个读数详情接口本来就带。 */
  taskDone?: number
  taskTotal?: number
  rounds?: number
  /** 从开始到最后一次活动（毫秒）；没有 updatedAt 时缺省 */
  durationMs?: number
  /** 当前任务标题（仅进行中的运行有） */
  currentTask?: string | null
}

export interface Detail {
  name: string
  archetype: string
  story: string
  goal: string
  level: string
  notes: string
  /** 绑定的真实账号 userId（#74：跨页进真实学习者详情 / 记忆与复习的深链契约） */
  userId: string
  /** 派生来源（profile.derivedFrom）：本档案是从哪张身份卡克隆出来的。
      非空 → 「查看来源卡」打开源卡；空 → 本档案自己就是身份卡。 */
  sourceCard?: { id: string; name: string } | null
  traits: string[]
  runs: RunItem[]
  /** 详情接口返回的原始会话条数（上限 200）：runs 只取最近 RUNS_TAB_WINDOW 条，
      本值用于卡头披露「已截断」口径（审核 2026-10-06 低 [96]） */
  runsTotal: number
  aiProfile: { label: string; value: string }[]
  /** LLM 重试预算（以虚拟学习者为单位）。costCeiling = 成本护栏真值（派生链路键），
      null 表示不限；maxRetriesTotal 为本表单历史键，二者语义相同（resolveSessionBudget 兼容） */
  simulationBudget?: {
    maxRetriesPerStep: number
    maxRetriesTotal: number
    costCeiling?: number | null
    consumedRetries?: number
  }
  /** 运行偏好（画像级持久，新会话创建时作为 simulationConfig 初始值） */
  runtimePrefs?: {
    turnCapPerLesson?: number
    frictionBudget?: string
  }
  /** 学习状态读数（LSS/KTL/LF/LSB，0-10 量纲；来自会话 runtime.knowledgeState.learning.currentState，
      即后端 teachingState。取最近一个含读数的会话；无 → undefined，模板渲染空态） */
  learningState?: {
    lss: number | null
    ktl: number | null
    lf: number | null
    lsb: number | null
  }
  /** 上述读数取自哪次会话（该会话的 createdAt）——与「学习者详情」页的学习者级聚合态不同源，
      数值天然不同，卡头据此标出处，避免两页对照被读成其中一处算错 */
  learningStateAt?: string | null
}

export interface StoryLatestRun {
  sessionId: string
  status: string
  currentStage: string
  updatedAt?: string
  createdAt?: string
}

export interface StoryProjection {
  formal?: { goal?: string | null; path?: string | null; learning?: string | null }
  test?: { goal?: string | null; path?: string | null; learning?: string | null }
}

export interface StoryItem {
  id?: string
  index?: number
  title: string
  outline: string
  status: string
  runCount?: number
  pathId?: string | null
  // 平台视角：Goal → Path → Learn 生命周期计数
  goalCount?: number
  pathCount?: number
  learnCount?: number
  runningCount?: number
  latestRun?: StoryLatestRun | null
  projection?: StoryProjection | null
  // 来自 scenario-designer 的隐藏字段（高级诊断）——保留原始对象用于折叠展示
  hiddenDetails?: string[]
  behaviorHooks?: string[]
  misdiagnosis?: string
  goalSeed?: Record<string, unknown> | null
  disclosurePlan?: Record<string, unknown> | null
  /** 后端故事原始对象（编辑回填：storyTriggerEvent/visibleOpening/pressurePoints/problemKnowledge） */
  raw?: Record<string, unknown>
}

/* ---------- 记忆与调度 ---------- */
/** 单条概念的遗忘曲线（后端 retention-series 派生） */
export interface MemoryConceptCurve {
  days: number[]
  retention: number[]
  elapsedDays: number
  currentRetention: number
}

/** 单条概念的完整记忆读数（stability 天 / lastSeenAt / extractionCount / 当前 retention + 曲线） */
export interface MemoryConcept {
  name: string
  label: string | null
  masteryScore: number
  stability: number
  stabilityLabel?: string | null
  lastSeenAt: string | null
  extractionCount: number
  retention: number
  bucket: 'due' | 'mastered' | 'other'
  curve: MemoryConceptCurve
}

export interface MemoryData {
  mastered: Array<{ name: string }>
  dueReview: Array<{ name: string; retention: number }>
  struggling: Array<{ name: string }>
  recentCompleted: Array<{
    taskId: string | null
    title: string
    artifactType: string | null
    deliverable: string | null
    completedAt: string
    memoryDelta?: string | null
    selfCalibration?: string | null
  }>
  counts: { mastered: number; dueReview: number; struggling: number; completed: number }
  /** Q2/Q8：有痕迹概念的遗忘曲线（可空，旧响应兼容） */
  concepts?: MemoryConcept[]
  asOf?: string
}

/* ---------- 页签与各 pane 的行模型 ---------- */
export type ProfileTab = 'overview' | 'stories' | 'runs' | 'timeline' | 'profile' | 'memory' | 'budget'

/** 教学闭环定位（原型 loopStrip index.html:1708-1722，五环） */
export interface LoopStage { name: string; meta: string; val: string; tone: 'active' | 'done' | 'alert' | 'idle'; title: string }

/** 学习状态读数（LSS/KTL/LF/LSB）单行 */
export interface LsmRow { label: string; pct: number; tone: 'ok' | 'warn' | 'bad'; value: string; ref: string; refTitle: string; refCls: string }

/** 能力维度评分行（原型 portrait pane 的 ranklist/meterrow） */
export interface AbilityDim { label: string; pct: number; tone: 'ok' | 'warn' | 'bad'; value: string }

/** 记忆池表行（原型 VL_MEMORYPOOL） */
export interface MemoryPoolRow { name: string; strength: number | null; tone: 'ok' | 'warn' | 'bad' | undefined; due: string; source: string }

/** 会话流水的日期分组（组内保持时间倒序） */
export interface RunDayGroup { key: string; title: string; tip: string; runs: RunItem[] }

/* ---------- 表单模型 ---------- */
/** 故事编辑表单（P2-2 前端化：复用 PUT /:id/stories/:storyIndex） */
export interface StoryEditForm {
  title: string
  storyOutline: string
  storyTriggerEvent: string
  visibleOpening: string
  pressurePoints: string
  problemKnowledge: {
    domainFamiliarity: string
    knownConcepts: string
    struggleConcepts: string
    hiddenGaps: string
    selfAssessment: string
  }
  /** 故事级预算覆盖（可留空 = 按角色级取值） */
  budget: {
    maxRetriesPerStep: string
    maxRetriesTotal: string
  }
}

/** 生成故事表单（样本 / 方向 / 数量） */
export interface GenForm { sampleType: 'general' | 'student'; count: number; direction: string }

/** 画像编辑表单 */
export interface ProfileEditForm { name: string; goal: string; level: string; notes: string }
