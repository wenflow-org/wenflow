# 学习者模型场景设计（新版架构）

> 📌 类型：活规范（定义学习者快照的契约、数据来源、刷新时机与 admin 观察口径）｜索引见 [doc/README.md](../README.md)。

## 1. 目标

本文档定义新版架构下的学习者模型场景，目标是：

- 为教学、路径重调、后台诊断提供统一的学习者快照（Learner Snapshot）
- 将用户长期画像、近期学习状态、路径级知识记忆从教学链路中解耦
- 保持现有路径编排器与教学编排器不变，仅新增稳定的上游状态层
- 为 milestone 级路径重排（replan）提供可消费的结构化证据

本文档覆盖：

- `profile-learner-model`（旧名 `skill:learner-model`）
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

学习者模型场景的 orchestrator 已在编排层注册：`learnerAgentRuntimeDefinition`（id `profile-agent`、`managedByCode: true`），三步链路 `profile-learner-model` → `profile-lesson-enrich` → `LearnerSnapshotRefreshService`（`backend/src/coordinators/learner.definition.ts`；已列入 `ORCHESTRATOR_RUNTIME_DEFINITIONS`）。

判断是否需要独立编排层的口径：

1. 学习者模型场景不是一个独立用户流程，而是跨路径/教学/admin 的共享上游状态层。
2. 主要工作是确定性聚合、事件触发刷新、按需读取，不是多 Agent 多阶段编排。
3. 把它做成多阶段编排会放大实现复杂度（阶段状态、失败重试、阶段日志与后台管理），所以编排链保持单线。

只有当出现以下任一需求时，才值得把刷新扩展成多子 Agent 的编排链：多个子 Agent 共同产出快照、刷新成为明显的多阶段流程、存在高成本异步批量重算、需要失败重试 / 阶段日志 / 后台运行状态管理。

### 当前形态

- 对外：`profile-learner-model`
- 对内：若干 deterministic service
- 更新方式：事件驱动刷新 + 按需读取

## 4. 在新版架构中的位置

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

- `profile-learner-model`（别名 `learner-model`、`learner-model-agent`）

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
- `behavioral`（BehavioralBaseline）
- `learning`（LearningState）
- `history`（InteractionHistory）
- `narrativeInsights`（LearnerNarrativeInsights）
- `curriculumControls`（LearnerCurriculumControls）
- `narratives`（LearnerGoalNarratives，可选：仅在有目标对话数据时存在）
- `narrativeSource`（画像叙述出处，可选，可为 null）
- `derivedInsights`（learningVelocity / optimalSessionLength / recommendedDifficulty / suggestedApproach / riskFactors / strengths）

### 6.2 LearnerDynamicState

近期学习态，来源于：

- `learning_metrics`
- 最近几次 `teaching_sessions`
- session 评估与总结

主要内容：

- `lss / ktl / lf / lsb`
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
  }
}
```

#### PathKnowledgeMemory

```ts
type PathKnowledgeMemory = {
  learningPathId: string
  pathTitle: string
  pathSummary?: string | null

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
    label: string
    sourceType: 'task-label' | 'session-knowledge' | 'derived'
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
}
```

### 6.4 LearnerTeachingHints

给 teaching 直接消费的指导信息：

- `promptEnhancement`
- `recommendedApproach`
- `emphasize`
- `avoid`
- `riskFactors`

## 7. Teaching 投影

`TeachingContextBuilder` 不应把完整 learner snapshot 直接传给 `teaching-turn`。

需要将 snapshot 裁剪为教学专用投影：

```ts
type TeachingLearnerProjection = {
  stableProfile: {
    thinkingStyle: string
    preferredStyle: string
    theoryVsPractice: string
    sessionLength: string
    confidenceLevel: string
  }

  liveState: {
    lss: number
    ktl: number
    lf: number
    lsb: number
    recentTrend: string
    recommendedPacing: string
  }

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

  teachingHints: {
    promptEnhancement: string
    recommendedApproach: string
    emphasize: string[]
    avoid: string[]
  }
}
```

## 8. AI 介入时机

不建议在每轮消息后重算完整 learner snapshot。

### 8.1 强介入节点（调用 profile-learner-model）

1. `goal:understanding:updated`

- 目标：建立或更新稳定画像
- 输出重点：`profile`、初版 `teachingHints`

2. `path:generated`

- 目标：初始化 `knowledgeMemory.currentPath`
- 输出重点：path 结构、里程碑/任务位置、concept 种子

3. `lesson:completed`

- 目标：将课堂证据写回 learner memory
- 输出重点：`dynamicState`、`conceptStates`、`taskMastery`、`recentEvidence`

4. `task:completed`

- 目标：刷新任务与里程碑推进状态
- 输出重点：`progress`、`currentPosition`、`taskMastery`

5. `path:adjusted` / future `path:replanned`

- 目标：重建 path-scoped snapshot

### 8.2 弱介入节点（不重算全量 snapshot）

1. `processStudentMessage`
2. `processPeerMessage`

此类节点仅更新 session 内 overlay，例如：

- latest analysis
- knowledgeState merge
- latest strategies
- peerTriggered

### 8.3 读取节点（只读 snapshot）

1. `TeachingContextBuilder`
2. future replan
3. admin 详情页

## 9. 计算策略

### 9.1 基本原则

- 确定性聚合为主
- LLM 辅助总结为辅

### 9.2 建议的数据优先级

1. `subtasks.status / completedAt`
2. `teaching_sessions.knowledgeState`
3. `summary / evaluation`
4. `goal_conversations`

### 9.3 Concept Key 归一化优先级

1. `coreConcept`
2. `displayLabel`
3. `learningObjectives`
4. `teaching_sessions.knowledgeState.name`

### 9.4 v1 最小判断规则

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

## 10. Admin 设计

### 10.1 设计原则

admin v1 优先做：

- 可观测
- 可解释
- 可重算

暂不做：

- 人工直接编辑 learner snapshot
- 人工直接改 concept mastery
- 人工改 teaching hints

### 10.2 页面

#### 1. Learner Models 列表页

实现于 `frontend/src/views/admin-redesign/LearnerCenter.vue`。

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

实现于 `frontend/src/views/admin-redesign/LearnerDetail.vue`。

tab：

1. Profile
2. Dynamic State
3. Knowledge Memory
4. Teaching Hints

### 10.3 v1 必要操作

1. 手动重算 snapshot
2. 查看 recent evidence
3. 查看 snapshot version / freshness / confidence

## 11. Admin API 设计

建议新增：

### 11.1 列表

`GET /api/admin/profile-learner-models`

参数：

- `userId`
- `pathId`
- `riskOnly`
- `staleOnly`
- `page`
- `limit`

### 11.2 详情

`GET /api/admin/profile-learner-models/:userId`

query：

- `pathId`
- `mode=global|path|teaching`

### 11.3 手动重算

`POST /api/admin/profile-learner-models/:userId/recompute`

body：

- `pathId?`
- `scope=global|path`

### 11.4 最近证据

`GET /api/admin/profile-learner-models/:userId/evidence`

query：

- `pathId?`
- `limit?`

## 12. 服务拆分

学习者模型场景的 orchestrator 已在编排层注册（见 §3）；支撑它的服务：

### 12.1 `LearnerSnapshotService`

职责：

- 聚合生成 `LearnerSnapshot`
- 控制 freshness / confidence / scope

### 12.2 `LearnerKnowledgeMemoryService`

职责：

- 计算 path/milestone/task/concept 级记忆
- 生成 `taskMastery / conceptStates / milestoneProgress / prerequisiteGaps`

### 12.3 `LearnerProjectionService`

职责：

- 将完整 snapshot 裁剪为 teaching/replan/admin 不同投影

当前至少包含：

- `toTeachingProjection(snapshot)`
- `toReplanProjection(snapshot)`

### 12.4 `LearnerSnapshotRefreshService`

职责：

- 响应事件触发局部或全量重算

## 13. 文件落点

### 后端 Agent

- `backend/src/agents/profile-learner-model-agent/index.ts`
- `backend/src/agents/profile-learner-model-agent/definition.ts`
- `backend/src/agents/profile-learner-model-agent/types.ts`
- `backend/src/agents/profile-learner-model-agent/profile-aggregator.ts`
- `backend/src/agents/profile-learner-model-agent/profile-aggregator.helpers.ts`
- `backend/src/agents/profile-learner-model-agent/personalization.ts`

### 后端 Service

- `backend/src/services/learner/LearnerSnapshotService.ts`
- `backend/src/services/learner/LearnerKnowledgeMemoryService.ts`
- `backend/src/services/learner/LearnerProjectionService.ts`
- `backend/src/services/learner/LearnerSnapshotRefreshService.ts`

### Teaching 接入

- `backend/src/services/ai-teaching/TeachingContextBuilder.ts`
- `backend/src/services/ai-teaching/AITeachingCoordinator.ts`
- `backend/src/skills/teaching-turn/`

### Admin API

- `backend/src/routes/admin/profile-learner-models.ts`（列表/详情页路由现为 `/admin/learner-state`，`/admin/learner-models` 与 `/admin/learner-center` 重定向至此）

### Admin 前端

- `frontend/src/views/admin-redesign/LearnerCenter.vue`
- `frontend/src/views/admin-redesign/LearnerDetail.vue`
- `frontend/src/api/adminApi.ts`
- `frontend/src/router/index.ts`

## 14. 实现范围

已实现：`LearnerSnapshot` / `TeachingLearnerProjection` 契约与 Teaching 接入、Knowledge Memory v1（`taskMastery / conceptStates / milestoneProgress / recentEvidence`）、事件刷新（`goal:understanding:updated`、`path:generated`、`lesson:completed`、`task:completed`、`path:adjusted`）、Admin 观察页（列表 / 详情 / 手动重算 / recent evidence）。

replan 消费：milestone/path replan 从 learner memory 读状态，而不是只依赖 `completedTaskIds`。`requestPathReplan()` 把 `learnerReplanProjection` 放入返回的 `request.evidence`，replan 链路消费该投影作为上游输入（契约见 PATH_PRODUCTION_REPLAN_CONTRACT.md）。

## 15. 当前决策总结

1. `profile-learner-model` 是 canonical id（旧名 `skill:learner-model`）。
2. 输出命名空间使用 `internal.ext.learner`。
3. 学习者模型主链 orchestrator 已在编排层注册（id `profile-agent`、`managedByCode: true`；链路 `profile-learner-model` → `profile-lesson-enrich` → `LearnerSnapshotRefreshService`）。
4. learner snapshot 采用“事件刷新 + 按需读取”模型。
5. admin v1 只做“只读 + 重算”，不做人工编辑。
