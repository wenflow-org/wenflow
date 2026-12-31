# 学习者模型架构设计

> 类型：活规范（定义学习者快照契约、信号作用域、多路径边界、刷新时机与 Admin 观察口径）｜索引见 [doc/README.md](../README.md)。
> 摘要：学习者快照契约、信号作用域、多路径边界、刷新时机与 Admin 观察口径的架构定义。
>
> **文档分工**：本文聚焦**数据契约、信号作用域、快照与投影架构**（what / where）；状态融合、诊断层、`profile-state-review`、BKT、难度裁决与校准闭环见 [`LEARNER_STATE_AND_EVALUATION.md`](./LEARNER_STATE_AND_EVALUATION.md)；概念身份与图谱物化细节见 [`KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md`](./KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md)。

## 1. 目标

本文档定义学习者模型的架构与数据契约，目标是：

- 为教学、路径重调、后台诊断提供统一的学习者快照（Learner Snapshot）
- 将用户长期画像、近期学习状态、路径级知识记忆从教学链路中解耦
- 保持现有路径编排器与教学编排器不变，仅新增稳定的上游状态层
- 为 milestone 级路径重排（replan）提供可消费的结构化证据

本文档覆盖：

- `profile-learner-model`
- `LearnerSnapshot`
- `TeachingContextBuilder` 的 learner 接入
- learner snapshot 的后台观察与重算入口

本文档不覆盖：

- 具体 prompt 文案
- 最终 UI 视觉稿
- milestone replan 算法细节

## 2. 场景定位

`profile-learner-model` 是一个上游状态 Agent，不直接负责：

- 生成课堂回复
- 生成路径结构
- 直接改写路径

它的职责是将以下数据源聚合为统一快照：

- `goal_conversations`
- `learning_metrics`
- `teaching_sessions`
- `learning_paths / milestones / subtasks`

输出给：

- `TeachingContextBuilder`
- path/milestone replan
- admin 观察与诊断

## 3. 是否需要编排器

学习者模型场景的 orchestrator 已在编排层注册：`learnerAgentRuntimeDefinition`（id `profile-agent`、`managedByCode: true`）。实际 steps 为 `LearnerEvidenceProjector` → `LearnerProfileService` → `LearnerSnapshotRefreshService` → `skill:profile-lesson-enrich`（前三个为确定性 service；最后一步只在 `lesson:completed` 登记课后知识增强事件，由独立泳道消费）；`profile-learner-model` 是拉取式 API，不在 steps 内（`backend/src/coordinators/learner.definition.ts`；已列入 `ORCHESTRATOR_RUNTIME_DEFINITIONS`）。

判断是否需要独立编排层的口径：

1. 学习者模型场景不是一个独立用户流程，而是跨路径/教学/admin 的共享上游状态层。
2. 主要工作是确定性聚合、事件触发刷新、按需读取，不是多 Agent 多阶段编排。
3. 把它做成多阶段编排会放大实现复杂度（阶段状态、失败重试、阶段日志与后台管理），所以编排链保持单线。

只有当出现以下任一需求时，才值得把刷新扩展成多子 Agent 的编排链：多个子 Agent 共同产出快照、刷新成为明显的多阶段流程、存在高成本异步批量重算、需要失败重试 / 阶段日志 / 后台运行状态管理。

### 3.1 当前形态

- 对外：`profile-learner-model`
- 对内：若干 deterministic service
- 更新方式：事件驱动刷新 + 按需读取

## 4. 在系统架构中的位置

```text
goal_conversations
learning_metrics
teaching_sessions
learning_paths / milestones / subtasks
        ↓
profile-learner-model
        ↓
LearnerSnapshot
        ↓
TeachingContextBuilder
        ↓
teaching-agent
        ↓
teaching-turn / teaching-peer-reinforcement / teaching-wrapup
```

## 5. Agent 约定

### 5.1 Canonical Agent Id

- `profile-learner-model`

### 5.2 输出命名空间

- `internal.ext.learner`

### 5.3 统一输出外壳

遵循 `agent-output-v1`：

- `success`
- `userVisible`
- `internal.core`
- `internal.ext.learner`
- `schemaVersion`
- `metadata`

## 6. LearnerSnapshot 契约

```ts
type LearnerSnapshot = {
  snapshotVersion: 'learner-snapshot-v1'

  scope: {
    userId: string
    learningPathId?: string
    milestoneId?: string
    taskId?: string
    mode: 'global' | 'path' | 'teaching'
  }

  freshness: {
    generatedAt: string
    confidence: number
    basedOn: {
      latestGoalConversationAt?: string
      latestMetricAt?: string
      latestTeachingSessionAt?: string
      latestTaskCompletionAt?: string
      latestPathUpdateAt?: string
    }
  }

  profile: LearnerModelProfile
  profileSources?: ProfileFieldSources
  dynamicState: LearnerDynamicState
  learningControlState: LearnerLearningControlState
  replanSignal: LearnerReplanSignal
  knowledgeMemory: LearnerKnowledgeMemory
  teachingHints: LearnerTeachingHints
}
```

### 6.1 LearnerModelProfile

长期相对稳定，来源于：

- `goal_conversations`

主要内容（对应 `LearnerModelProfile`，见 `backend/src/agents/profile-learner-model-agent/types.ts`）：

- `cognitive`（CognitiveProfile）
- `preferences`（LearningPreferences）
- `emotional`（EmotionalProfile）
- `behavioral`（`BehavioralBaseline | null`：EMA 基线数据源已退役，无观测时为 null）
- `learning`（LearningState）
- `history`（InteractionHistory）
- `narrativeInsights`（LearnerNarrativeInsights）
- `curriculumControls`（LearnerCurriculumControls）
- `narratives`（LearnerGoalNarratives，可选：仅在有目标对话数据时存在）
- `narrativeSource`（画像叙述出处，可选，可为 null）
- `personaCapturedAt`（人设字段采集时点，可选，可为 null）
- `derivedInsights`（learningVelocity / optimalSessionLength / recommendedDifficulty / suggestedApproach / riskFactors / strengths）

### 6.2 LearnerDynamicState

近期学习态，来源于：

- `learning_metrics`
- 最近几次 `teaching_sessions`
- session 评估与总结

主要内容：

- `lss / ktl / lf / lsb`
- `lessonScopePathId` / `lessonMetrics`（课内判断所用的路径级指标；缺省时 `lessonMetrics` 等于全局 `metrics`）
- `recentTrend`
- `fatigueRisk`
- `confidenceTrend`
- `recentSessionQuality`
- `recommendedPacing`
- `recommendedInteraction`

### 6.3 LearnerKnowledgeMemory

这是学习者模型场景的核心。

主要回答：

1. 用户当前在整条路径中的哪里
2. 当前里程碑推进到了哪里
3. 哪些任务完成但掌握不稳
4. 哪些知识点稳定、脆弱、或持续卡住

```ts
type LearnerKnowledgeMemory = {
  currentPath?: PathKnowledgeMemory
  globalSignals: {
    masteredConcepts: string[]
    fragileConcepts: string[]
    strugglingConcepts: string[]
    severeStrugglingConcepts: string[]
  }
  globalBackground: LearnerGlobalBackgroundKnowledge
}
```

#### PathKnowledgeMemory

```ts
type PathKnowledgeMemory = {
  learningPathId: string
  pathTitle: string
  pathSummary?: string | null
  deadline?: string | null
  startedAt?: string | null

  progress: {
    totalMilestones: number
    completedMilestones: number
    totalTasks: number
    completedTasks: number
  }

  currentPosition: {
    milestoneId: string
    stageNumber: number
    milestoneTitle: string
    milestoneGoal?: string | null
    taskId?: string
    taskTitle?: string
    taskOrder?: number
    totalTasksInMilestone?: number
    completedTasksInMilestone?: number
  }

  milestoneProgress: Array<{
    milestoneId: string
    stageNumber: number
    title: string
    goal?: string | null
    totalTasks: number
    completedTasks: number
    masteryState: 'unknown' | 'partial' | 'stable' | 'at-risk'
  }>

  taskMastery: Array<{
    taskId: string
    milestoneId: string
    title: string
    status: 'todo' | 'in_progress' | 'completed'
    masteryState: 'unknown' | 'learning' | 'developing' | 'stable' | 'fragile'
    confidence: number
    lastEvidenceAt?: string
  }>

  conceptStates: Array<{
    conceptKey: string
    conceptId?: string
    label: string
    sourceType: 'task-label' | 'session-knowledge' | 'derived' | 'memory-trace'
    masteryScore: number
    stability: 'unknown' | 'fragile' | 'developing' | 'stable'
    status: 'pending' | 'learning' | 'mastered' | 'review'
    relatedTaskIds: string[]
    relatedMilestoneIds: string[]
    lastSeenAt?: string
  }>

  prerequisiteGaps: Array<{
    conceptKey: string
    label: string
    reason: string
    severity: 'low' | 'medium' | 'high'
  }>

  recentEvidence: Array<{
    type: 'task-completed' | 'teaching-session' | 'summary' | 'evaluation'
    taskId?: string
    sessionId?: string
    conceptKeys: string[]
    signal: 'mastery' | 'struggle' | 'fatigue' | 'incomplete'
    score?: number
    happenedAt: string
  }>

  // 路径自己的教学基础 / 反复困惑（按证据行 pathId 收窄，避免多路径串台）
  scopedBackground?: {
    reusableFoundations: string[]
    blockedFoundations: string[]
    recurringConfusions: LearnerRecurringConfusion[]
  }
}
```

> 字段定义以 `backend/src/agents/profile-learner-model-agent/types.ts` 的 `LearnerPathKnowledgeMemory` 为准；`deadline` / `startedAt` 缺失时不启用落后判据，`scopedBackground` 为旧快照兼容字段（前端缺失时回落 `globalBackground`）。

### 6.4 LearnerTeachingHints

给 teaching 直接消费的指导信息：

- `promptEnhancement`
- `recommendedApproach`
- `emphasize`
- `avoid`
- `riskFactors`

## 7. Teaching 投影

`TeachingContextBuilder` 不应把完整 learner snapshot 直接传给 `teaching-turn`。

需要将 snapshot 裁剪为教学专用投影。字段白名单的唯一事实源是 `backend/src/agents/profile-learner-model-agent/types.ts` 的 `TeachingLearnerProjection`，裁剪逻辑在 `backend/src/services/learner/LearnerProjectionService.ts` 的 `toTeachingProjection(snapshot, options)`；本节与其保持逐字段一致：

```ts
type TeachingLearnerProjection = {
  stableProfile: {
    theoryVsPractice: string
    sessionLength: string
    confidenceLevel: string
    selfAssessmentAccuracy?: 'overconfident' | 'accurate' | 'underconfident'
  }

  liveState: {
    lss: number
    ktl: number
    lf: number
    lsb: number
    recentTrend: string
    recommendedPacing: string
    fatigueRisk: 'low' | 'medium' | 'high'
  }

  replanSignal: LearnerReplanSignal

  pathContext: {
    pathTitle: string
    pathSummary?: string | null
    currentMilestoneTitle: string
    currentStageNumber: number
    currentTaskOrder: number
    totalTasksInMilestone: number
    completedPrerequisiteTasks: string[]
  }

  relevantKnowledge: {
    mastered: string[]
    fragile: string[]
    struggling: string[]
  }

  backgroundKnowledge: {
    blockedFoundations: string[]
    recentConceptLedger: LearnerBackgroundConceptLedgerItem[]
    recurringConfusions: LearnerRecurringConfusion[]
    transferSignals: LearnerTransferSignal[]
  }

  learningControlState: LearnerLearningControlState

  taskDifficulty?: {
    baseline: number
    adjusted: number
    direction: 'decrease' | 'keep' | 'increase'
    delta: number
    cap: number
    capSource: 'low' | 'medium' | 'high'
    reasons: string[]
    evidence: Record<string, unknown>
  }

  teachingHints: {
    promptEnhancement: string
    recommendedApproach: string
    emphasize: string[]
    avoid: string[]
    riskFactors: string[]
  }
}
```

投影语义要点：

- **stableProfile**：只取 `preferences.theoryVsPractice` / `preferences.sessionLength`、`emotional.confidenceLevel` 与可选的 `cognitive.selfAssessmentAccuracy`。`thinkingStyle` / `preferredStyle` 不在 `TeachingLearnerProjection` 契约中（也不在 `LearnerModelProfile` 中），不应再写入本文档或消费方。
- **liveState**：`lss/ktl/lf/lsb` 取自 `dynamicState.metrics`（全局聚合）；同时携带 `fatigueRisk`（#183），课堂「该减速」规则依赖它才能生效。
- **replanSignal**：与 `toReplanProjection().signal` 同源（`LearnerReplanSignal`：#183），使「该重排」结论随课堂载荷送达下一课，而非只进 dashboard 文案与路径重排。
- **backgroundKnowledge**：用户级跨路径聚合（`globalBackground`），投影按 `recentConceptLedger ≤ 12`、`recurringConfusions ≤ 8`、`transferSignals ≤ 8` 截断后透传（台账行 1:1 透传，不做名字再归并）。`reusableFoundations` 已于 2026-12-09 从课堂投影摘除（仅画像展示/profile-agent 消费），课堂侧不读；`knowledgeStateSummary` 也不进课堂投影。
- **learningControlState**：整体透传（`paceMode` / `conceptLoad` / `reviewPriority` / `challengeLevelCap` / `checkpointNeed` / `controlFlags` / `shouldAvoidNewConcepts` / `shouldPreferConsolidation`）。`shouldOfferBreak` 已退役，不再是投影字段。
- **taskDifficulty**：可选字段，仅当调用方传入 `TaskDifficultyAdjustment` 时出现；未传时整个键缺省。
- **teachingHints**：含 `riskFactors`（#183，画像判定的风险因子）。
- **不进入投影**：完整 `profile`（`cognitive` / `behavioral` / `history` / `narratives` / `derivedInsights` 等）、`dynamicState` 的 `confidenceTrend` / `recentSessionQuality` / `recommendedInteraction` / `lessonMetrics`、`knowledgeMemory.currentPath` 的 `taskMastery` / `milestoneProgress` / `conceptStates` / `prerequisiteGaps` / `recentEvidence`、`globalSignals.severeStrugglingConcepts` 与 `scope` / `freshness` 外壳。

## 8. 信号作用域与多路径边界

当同一用户并行或先后学习多条路径时，学习者模型必须明确区分**跨路径共享的用户级信号**、**路径内隔离的路径级信号**与**短暂的教学现场级信号**，避免跨路径污染或低估真实负荷。

数据流总入口：`LearnerSnapshotService.getSnapshot()` → `LearnerKnowledgeMemoryService.build({ userId, learningPathId? })`，产出 `LearnerKnowledgeMemory = { currentPath?, globalSignals, globalBackground }`，再经 `LearnerProjectionService` 裁剪为教学、重规划与新建路径上下文（`toPlanningProjection()` 产出 `learnerLearningContext` 注入 `path-generation.core.ts`）。分域依据为 `build()` 中各数据源实际使用的过滤键（`userId` vs `pathId`）。

### 8.1 信号分域表

#### 用户级（跨路径共享）

| 信号 | 出处 | 跨路径依据 |
|---|---|---|
| 认知负荷四指标 `lss/ktl/lf/lsb`（聚合） | `learningStateService.getAggregatedState(userId, { asOf })` | 每路径取最新后再取 `max` + 当日课量疲劳加成；疲劳属于学习者本人，按路径割裂会低估真实负荷 |
| 记忆痕迹 `memory_traces`（ACT-R / FSRS） | `build()` 按 `userId` 查询（无 `pathId`）→ 注入 `conceptStates`（`sourceType='memory-trace'`） | 概念在任一路径学过，在其他路径中同样具备记忆痕迹 |
| 概念身份 `concepts` / `concept_aliases` | 主键 `(userId, aliasNorm)` | 概念身份归属学习者本人 |
| 误解台账 `misconception_ledger` | 按 `userId` 聚合 | 同一误解在跨路径场景下仍需警惕 |
| 每日温故额度 / 复习排程 | `ReviewQuotaService` 按 `userId` 排程 | 复习配额按人分配，不按路径切分 |

#### 路径级（仅当前路径内）

| 信号 | 出处 |
|---|---|
| `currentPath.{milestoneProgress, taskMastery, recentEvidence}` | `teaching_sessions` / `learner_evidence` 均按 `pathId: path.id` 过滤 |
| `currentPath.conceptStates` 的任务 / 会话来源信号 | 由当前路径的 `subtasks` / `teaching_sessions` 生成 |
| `prerequisiteGaps`（上游闭包） | `upstreamClosure(..., { pathId })`，沿当前路径 `prerequisite` 边向上游遍历 |
| `dynamicState.lessonMetrics` | `resolveLessonState(userId, lessonScopePathId)` |
| `replanSignal` | 针对当前路径（`scope: next_milestone / downstream_path`） |
| 路径级难度基线 | `decideTaskDifficulty(...lessonMetrics...)` |

#### 教学现场级（短暂，不跨课）

- `teachingHints`（`promptEnhancement` / `emphasize` / `avoid` / `riskFactors`）
- `learningControlState` 中的 `checkpointNeed`（`shouldOfferBreak` 已退役）
- `recommendedInteraction`（`hintTiming` / `encouragement` / `challenge`）

### 8.2 跨路径并集消费机制

1. **`globalBackground`（用户级跨路径并集）**：`conceptLedger` / `recurringConfusions` / `blockedFoundations` / `transferSignals` 来自用户级全部路径的 `learner_evidence`（`pathId: { in: pathIds }`，其中 `pathIds` = 当前路径 + 最近 8 条其它路径）。`sourcePaths` 由「概念 → 出现路径」倒排累积多路径，因此路径 B 中被阻塞的基础概念也会在路径 A 中发出提醒。
2. **`globalSignals`（用户级概念状态并集）**：`masteredConcepts` / `fragileConcepts` / `strugglingConcepts` 由用户级 `globalConceptStates`（全部路径 + 用户级记忆痕迹）推导，而非仅限 `currentPath` 子集；路径 B 中经课堂蒸馏掌握的概念同样会进入路径 A 的 `globalSignals`，`currentPath.conceptStates` 为其路径子集。
3. **缺省 `learningPathId` 兜底**：`build()` 未传入 `learningPathId` 时，按 `updatedAt desc` 取最新一条 `active` 路径。该兜底仅决定 `currentPath` 的归属，不影响 `globalSignals` 与 `globalBackground` 的用户级并集取数。

### 8.3 概念图谱消费与多路径隔离边界

1. **1-hop 邻域与前置缺口闭包**：`neighboringConcepts` 取当前概念的 1-hop 图邻居（`prerequisite` / `part_of`，按关系优先级确定排序，前置优先，不依赖数据库行序）。任务概念属于 `concept` 级，`kcGraph.edges` 属于 `kc→kc` 级，两者通过物化时的概念级前置投影（`source='prerequisite-projection'`）衔接；`prerequisiteGaps` 沿该投影后的 `prerequisite` 边向上游取闭包（物化时跳过自环、互为反向的一对只保留一条，缺 `kcId → coreConcept` 映射时仅写 KC 级边）。
2. **教学上下文「本课知识范围」三槽位**：`buildTaskKnowledgeSeeds` 取 `kcAnnotation.taskKcLinks`（缺失时回落任务自身 canonical 概念）；`LearnerPrerequisiteGap.source` 区分 `graph`（真实上游前置）与 `fallback`（图缺失时的本课薄弱概念）；`pickPrerequisiteConcepts` 对 `source==='graph'` 直接采用（上游概念与本课概念天然不同名，不做名字子串匹配）；`supportingConcepts` 同时排除 `primary` 与 `prerequisite`，保证三槽位互不重复且 `prerequisite` 仅在存在真实上游缺口时非空。
3. **用户级图谱边与跨路径复用前提**：`concept_edges` 物化 KC 级前置边时，同步写入 `scope='user'`、`pathId=null` 的用户级边（`concept-graph.service.ts`），使多路径图谱在结构上可连通。跨路径概念复用的前提是建立跨路径共享的概念身份；在共享概念身份尚未打通时，用户级图谱表现为按路径隔离的若干不连通簇。
4. **重跑超集不变式**：`kc-mapper` 重跑会在 `concept_edges` 中累积旧版本覆盖前的边，因此图物化校验采用逐路径**超集不变式**（物化行数 ≥ stored 数，确保物化未漏），并将多出的历史行数单独观测。

## 9. AI 介入时机

不建议在每轮消息后重算完整 learner snapshot。现行事件链由 `LearnerEvidenceProjector` / `LearnerProfileService` / `LearnerSnapshotRefreshService` 等确定性服务处理（见 `backend/src/events/learner-event-consumer.ts`），不会在事件里调用拉取式的 `profile-learner-model`；`profile-learner-model` 按 `action` 拉取快照/写增量。

### 9.1 事件刷新节点

1. `goal:understanding:updated`（`PROFILE_ONLY_EVENT_TYPES`）：**仅投影证据 + 清画像缓存**，跳过快照重算
2. `path:created` / `path:generated`：初始化 `knowledgeMemory.currentPath` 并刷新快照
3. `lesson:completed`：将课堂证据写回 learner memory 并刷新快照
4. `task:completed`：刷新任务与里程碑推进状态（带 `data.sessionId` 的教学完成事件跳过快照重算，由收尾链路统一处理）
5. `path:adjusted` / `path:completed`：重建或收尾 path-scoped snapshot

### 9.2 弱介入节点（不重算全量 snapshot）

1. `processStudentMessage`
2. `processPeerMessage`

此类节点仅更新 session 内 overlay，例如：

- latest analysis
- knowledgeState merge
- latest strategies
- peerTriggered

### 9.3 读取节点（只读 snapshot）

1. `TeachingContextBuilder`
2. 路径重排（replan）
3. admin 详情页

## 10. 计算策略

### 10.1 基本原则

- 确定性聚合为主
- LLM 辅助总结为辅

### 10.2 建议的数据优先级

1. `subtasks.status / completedAt`
2. `teaching_sessions.knowledgeState`
3. `summary / evaluation`
4. `goal_conversations`

### 10.3 Concept Key 归一化优先级

1. `coreConcept`
2. `displayLabel`
3. `learningObjectives`
4. `teaching_sessions.knowledgeState.name`

### 10.4 v1 最小判断规则

#### taskMastery

- `todo` -> `unknown`
- `in_progress` -> `learning`
- `completed` 且近期无负面信号 -> `stable`
- `completed` 但近期理解低或 `review` 偏高 -> `fragile`

#### milestoneProgress.masteryState

- 全未完成 -> `unknown`
- 有完成但概念稳定度低 -> `partial`
- 大部分完成且概念稳定 -> `stable`
- 已推进但近期 concept fragility/struggle 较多 -> `at-risk`

#### prerequisiteGaps

若当前 task/milestone 所需 concept 在已完成任务或近期 session 中缺少稳定证据，且近期出现持续 confusion/low understanding，则标记为 prerequisite gap。

## 11. Admin 设计

### 11.1 设计原则

admin v1 优先做：

- 可观测
- 可解释
- 可重算

暂不做：

- 人工直接编辑 learner snapshot
- 人工直接改 concept mastery
- 人工改 teaching hints

### 11.2 页面

#### 1. Learner Models 列表页

实现于 `frontend/src/views/admin/LearnerCenter.vue`。

展示：

- user
- active path
- snapshot freshness
- confidence
- recent trend
- fatigue risk
- current milestone
- current task
- top fragile concepts
- top struggling concepts

#### 2. Learner Model 详情页

实现于 `frontend/src/views/admin/LearnerDetail.vue`。

tab（现行 6 个中文页签）：

1. 概览（`overview`）
2. 画像（`profile`）
3. 证据（`evidence`）
4. 图谱（`graph`）
5. 教学会话（`sessions`）
6. 记忆与调度（`memory`）

### 11.3 v1 必要操作

1. 手动重算 snapshot
2. 查看 recent evidence
3. 查看 snapshot version / freshness / confidence

## 12. Admin API 设计

### 12.1 列表

`GET /api/admin/profile-learner-models`

参数：

- `userId`
- `pathId`
- `riskOnly`
- `staleOnly`
- `page`
- `limit`

- `GET /api/admin/profile-learner-models` 参数补充现行作用域：`scope`（`real|test|all`）、`includeTest`、`excludeTest`。
- `GET /api/admin/profile-learner-models/:userId/predictions`：获取该学习者的预测与校准明细。

### 12.2 详情

`GET /api/admin/profile-learner-models/:userId`

query：

- `pathId`
- `mode=global|path|teaching`

### 12.3 手动重算

`POST /api/admin/profile-learner-models/:userId/recompute`

body：

- `pathId?`
- `scope=global|path`

### 12.4 最近证据

`GET /api/admin/profile-learner-models/:userId/evidence`

query：

- `pathId?`
- `includeTest?`（`listDomainEvidence` 固定返回最近 30 条，不读取 `limit`）

## 13. 服务拆分

学习者模型场景的 orchestrator 已在编排层注册（见 §3）；支撑它的服务：

### 13.1 `LearnerSnapshotService`

职责：

- 聚合生成 `LearnerSnapshot`
- 控制 freshness / confidence / scope

### 13.2 `LearnerKnowledgeMemoryService`

职责：

- 计算 path/milestone/task/concept 级记忆
- 生成 `taskMastery / conceptStates / milestoneProgress / prerequisiteGaps`

### 13.3 `LearnerProjectionService`

职责：

- 将完整 snapshot 裁剪为 teaching/replan/admin 不同投影

当前至少包含：

- `toTeachingProjection(snapshot)`
- `toReplanProjection(snapshot)`
- `toPlanningProjection(snapshot)`（新建路径时的难度校准证据）

### 13.4 `LearnerSnapshotRefreshService`

职责：

- 响应事件触发局部或全量重算

## 14. 文件落点

### 14.1 后端 Agent

- `backend/src/agents/profile-learner-model-agent/index.ts`
- `backend/src/agents/profile-learner-model-agent/definition.ts`
- `backend/src/agents/profile-learner-model-agent/types.ts`
- `backend/src/agents/profile-learner-model-agent/profile-aggregator.ts`
- `backend/src/agents/profile-learner-model-agent/profile-aggregator.helpers.ts`
- `backend/src/agents/profile-learner-model-agent/personalization.ts`

### 14.2 后端 Service

- `backend/src/services/learner/LearnerSnapshotService.ts`
- `backend/src/services/learner/LearnerKnowledgeMemoryService.ts`
- `backend/src/services/learner/LearnerProjectionService.ts`
- `backend/src/services/learner/LearnerSnapshotRefreshService.ts`

### 14.3 Teaching 接入

- `backend/src/services/ai-teaching/TeachingContextBuilder.ts`
- `backend/src/services/ai-teaching/AITeachingCoordinator.ts`
- `backend/src/skills/teaching-turn/`

### 14.4 Admin API

- `backend/src/routes/admin/profile-learner-models.ts`（前端路由 `/admin/learner-state`）

### 14.5 Admin 前端

- `frontend/src/views/admin/LearnerCenter.vue`
- `frontend/src/views/admin/LearnerDetail.vue`
- `frontend/src/api/adminApi.ts`
- `frontend/src/router/index.ts`

## 15. 实现范围

已实现：`LearnerSnapshot` / `TeachingLearnerProjection` 契约与 Teaching 接入、Knowledge Memory v1（`taskMastery / conceptStates / milestoneProgress / recentEvidence`）、事件刷新（`goal:understanding:updated`、`path:generated`、`lesson:completed`、`task:completed`、`path:adjusted`）、Admin 观察页（列表 / 详情 / 手动重算 / recent evidence）。

replan 消费：milestone/path replan 从 learner memory 读状态，而不是只依赖 `completedTaskIds`。`requestPathReplan()` 把 `learnerReplanProjection` 放入返回的 `request.evidence`，replan 链路消费该投影作为上游输入（契约见 PATH_PRODUCTION_REPLAN_CONTRACT.md）。

## 16. 当前决策总结

1. `profile-learner-model` 是 canonical id。
2. 输出命名空间使用 `internal.ext.learner`。
3. 学习者模型主链 orchestrator 已在编排层注册（id `profile-agent`、`managedByCode: true`；实际 steps：`LearnerEvidenceProjector` → `LearnerProfileService` → `LearnerSnapshotRefreshService` → `skill:profile-lesson-enrich`；`profile-learner-model` 是拉取式 API，不在 steps 内）。
4. learner snapshot 采用“事件刷新 + 按需读取”模型。
5. admin v1 只做“只读 + 重算”，不做人工编辑。

---

## 相关文档

- [LEARNER_STATE_AND_EVALUATION.md](./LEARNER_STATE_AND_EVALUATION.md)：学习者维度判别、状态融合、LLM 诊断层、可配置 BKT、难度裁决与校准闭环的现行架构
- [KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md](./KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md)：概念身份注册表、概念边表与调控接入的现行规则
- [设计文档索引](../README.md)：全量文档导航与格式约定
