# Agent 沙盘说明书（自动生成，勿手改）

> 生成命令：`npm run prompts:snapshots`（backend）。本文件由字段路由 seed + core fields 声明推导，
> 供写 Prompt 的同事查阅：每个 Agent 的输入通道与输出字段，以及 `sandbox:` ref 的合法沙盘键。
> 变更后请重新生成并提交，CI 会校验产物漂移。

## 输入来源分类（ref 前缀 = kind）

| 前缀 | 含义 | 对账 |
|---|---|---|
| `skill:<skillId>.<fieldPath>` | 上游 Skill 的模型输出字段 | 校验路由表 handoff |
| `sandbox:<agentId>.<key>` | 编排层注入/确定性定帧/状态池 | 校验沙盘路径注册表（本文件） |
| `user:<path>` | 用户/平台注入（对话消息、运行时控制） | 绿灯（自文档化） |

## 目标 Agent（Goal）（goal-agent）

### 输出/交付字段

| 字段 | 类型 | handoff |
|---|---|---|
| `state.stage` | string | goal-agent |
| `state.confidence` | number | — |
| `state.conversationId` | string | goal-agent |
| `state.isCompleted` | boolean | goal-agent |
| `understanding.primary_block_type` | string | goal-agent |
| `understanding.recurrence` | string | goal-agent |
| `understanding.block_type_evidence` | string | goal-agent |
| `understanding.skill_nature` | string | goal-agent, path |
| `understanding.platform_judgment` | string | goal-agent, path |
| `understanding.targetDiscipline` | string | goal-agent, path |
| `understanding.applicationContext` | string | goal-agent, path |
| `understanding.suspected_prerequisites` | array<string> | goal-agent |
| `understanding.learning_signal` | string | goal-agent |
| `understanding.goal_orientation` | string | goal-agent |
| `understanding.cognitive_profile` | object | goal-agent |
| `understanding.emotional_profile` | object | goal-agent |
| `understanding.school_anchor` | object | goal-agent |
| `understanding.needsMaterial` | object | goal-agent, path |
| `understanding.surface_goal` | string | goal-agent |
| `understanding.real_problem` | string | goal-agent |
| `understanding.motivation` | string | goal-agent |
| `understanding.background_experience` | string | goal-agent |
| `understanding.constraints_and_boundaries` | array<string> | goal-agent |
| `understanding.pain_points` | array<string> | goal-agent |
| `understanding.scenario` | string | goal-agent |
| `understanding.current_baseline.level` | string | goal-agent |
| `understanding.current_baseline.evidence` | string | goal-agent |
| `understanding.success_criteria.observable_result` | string | goal-agent |
| `understanding.success_criteria.acceptance_check` | string | goal-agent |
| `understanding.available_resources.time_budget` | string | goal-agent |
| `understanding.available_resources.time_horizon` | string | goal-agent |
| `understanding.available_resources.time_per_session` | string | goal-agent |
| `understanding.deadline_text` | string | goal-agent |
| `understanding.deadline_date` | string | goal-agent |
| `understanding.time_dimensions` | object | goal-agent |
| `understanding.support_need` | string | goal-agent |
| `clarification.core` | object | goal-agent |
| `clarification.motivation` | string | goal-agent |
| `clarification.painPoints` | array<string> | goal-agent |
| `clarification.baseline` | object | goal-agent |
| `clarification.stopping` | object | goal-agent |
| `clarification.constraints` | object | goal-agent |
| `clarification.assumptions` | array<string> | goal-agent |
| `clarification.blockingNeed` | string | goal-agent |
| `clarification.unknowns` | array<object> | goal-agent |
| `nextAction` | enum | goal-agent |
| `proposalAction` | enum? | goal-agent |
| `confirmedProposal.learning_direction` | string | goal-agent |
| `confirmedProposal.first_deliverable` | string | goal-agent |
| `confirmedProposal.key_stages` | array<string> | goal-agent |
| `confirmedProposal.out_of_scope` | array<string> | goal-agent |
| `confirmedProposal.scope_size` | string | goal-agent |
| `userVisible` | string | — |
| `goalConversation.quickReplies` | array<string> | — |
| `goalConversation.nextQuestions` | array<string> | — |

### 合法沙盘键（sandbox: 对账注册表）

```
sandbox:goal-agent.clarification.assumptions
sandbox:goal-agent.clarification.baseline
sandbox:goal-agent.clarification.blockingNeed
sandbox:goal-agent.clarification.constraints
sandbox:goal-agent.clarification.core
sandbox:goal-agent.clarification.motivation
sandbox:goal-agent.clarification.painPoints
sandbox:goal-agent.clarification.stopping
sandbox:goal-agent.clarification.unknowns
sandbox:goal-agent.collectedData.confirmedProposal
sandbox:goal-agent.collectedData.history
sandbox:goal-agent.collectedData.latestMessage
sandbox:goal-agent.collectedData.state
sandbox:goal-agent.collectedData.topicScope
sandbox:goal-agent.collectedData.understanding
sandbox:goal-agent.confirmedProposal.first_deliverable
sandbox:goal-agent.confirmedProposal.key_stages
sandbox:goal-agent.confirmedProposal.learning_direction
sandbox:goal-agent.confirmedProposal.out_of_scope
sandbox:goal-agent.confirmedProposal.scope_size
sandbox:goal-agent.understanding.applicationContext
sandbox:goal-agent.understanding.available_resources.time_budget
sandbox:goal-agent.understanding.available_resources.time_horizon
sandbox:goal-agent.understanding.available_resources.time_per_session
sandbox:goal-agent.understanding.background_experience
sandbox:goal-agent.understanding.constraints_and_boundaries
sandbox:goal-agent.understanding.current_baseline.evidence
sandbox:goal-agent.understanding.current_baseline.level
sandbox:goal-agent.understanding.deadline_date
sandbox:goal-agent.understanding.deadline_text
sandbox:goal-agent.understanding.goal_orientation
sandbox:goal-agent.understanding.learning_signal
sandbox:goal-agent.understanding.motivation
sandbox:goal-agent.understanding.needsMaterial
sandbox:goal-agent.understanding.pain_points
sandbox:goal-agent.understanding.platform_judgment
sandbox:goal-agent.understanding.primary_block_type
sandbox:goal-agent.understanding.real_problem
sandbox:goal-agent.understanding.recurrence
sandbox:goal-agent.understanding.scenario
sandbox:goal-agent.understanding.school_anchor
sandbox:goal-agent.understanding.skill_nature
sandbox:goal-agent.understanding.success_criteria.acceptance_check
sandbox:goal-agent.understanding.success_criteria.observable_result
sandbox:goal-agent.understanding.surface_goal
sandbox:goal-agent.understanding.suspected_prerequisites
sandbox:goal-agent.understanding.targetDiscipline
sandbox:goal-agent.understanding.time_dimensions
```

## 路径 Agent（Path）（path-agent）

### 输入通道（编排注入 → 成员 skill）

| 沙盘路径 | 字段 | 类型 | 抽取路径 |
|---|---|---|---|
| `sandbox:path-agent.normalizedInput.learnerProfile.backgroundExperience` | `normalizedInput.learnerProfile.backgroundExperience` | string | — |
| `sandbox:path-agent.normalizedInput.learnerProfile.constraintsAndBoundaries` | `normalizedInput.learnerProfile.constraintsAndBoundaries` | string | — |
| `sandbox:path-agent.normalizedInput.problemSpace.realProblem` | `normalizedInput.problemSpace.realProblem` | string | — |
| `sandbox:path-agent.normalizedInput.problemSpace.scenario` | `normalizedInput.problemSpace.scenario` | string | — |
| `sandbox:path-agent.normalizedInput.problemSpace.currentPainPoint` | `normalizedInput.problemSpace.currentPainPoint` | string | — |
| `sandbox:path-agent.normalizedInput.resources.timeBudget` | `normalizedInput.resources.timeBudget` | string | — |
| `sandbox:path-agent.normalizedInput.resources.timeBudgetCadence` | `normalizedInput.resources.timeBudgetCadence` | string | — |
| `sandbox:path-agent.normalizedInput.successCriteria.observableResult` | `normalizedInput.successCriteria.observableResult` | string | — |
| `sandbox:path-agent.normalizedInput.confirmedProposal.firstDeliverable` | `normalizedInput.confirmedProposal.firstDeliverable` | string | — |
| `sandbox:path-agent.normalizedInput.confirmedProposal.keyStages` | `normalizedInput.confirmedProposal.keyStages` | string | — |
| `sandbox:path-agent.normalizedInput.planningHints.paceSignal` | `normalizedInput.planningHints.paceSignal` | string | — |
| `sandbox:path-agent.normalizedInput.planningHints.milestoneRange` | `normalizedInput.planningHints.milestoneRange` | string | — |
| `sandbox:path-agent.normalizedInput.planningHints.conceptRange` | `normalizedInput.planningHints.conceptRange` | string | — |
| `sandbox:path-agent.normalizedInput.planningHints.subtasksPerStageRange` | `normalizedInput.planningHints.subtasksPerStageRange` | string | — |
| `sandbox:path-agent.normalizedInput.planningHints.subtaskMinutesRange` | `normalizedInput.planningHints.subtaskMinutesRange` | string | — |
| `sandbox:path-agent.normalizedInput.planningHints.maxWeeks` | `normalizedInput.planningHints.maxWeeks` | number | — |
| `sandbox:path-agent.previousMilestone` | `previousMilestone` | object | previousMilestone |

### 输出/交付字段

| 字段 | 类型 | handoff |
|---|---|---|
| `normalizedInput.learnerProfile.backgroundExperience` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.learnerProfile.constraintsAndBoundaries` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.problemSpace.realProblem` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.problemSpace.scenario` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.problemSpace.currentPainPoint` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.resources.timeBudget` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.resources.timeBudgetCadence` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.successCriteria.observableResult` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.confirmedProposal.firstDeliverable` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.confirmedProposal.keyStages` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.planningHints.paceSignal` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.planningHints.milestoneRange` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.planningHints.conceptRange` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.planningHints.subtasksPerStageRange` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.planningHints.subtaskMinutesRange` | string | skill:path-planning, skill:path-task-design |
| `normalizedInput.planningHints.maxWeeks` | number | skill:path-planning, skill:path-task-design |
| `previousMilestone` | object | skill:path-task-design |
| `path.id` | string | path-agent |
| `path.name` | string | path-agent |
| `path.summary` | string | path-agent |
| `path.totalMilestones` | number | path-agent |
| `cognitiveCore.cognitiveDomain` | string | path-agent, skill:path-task-design, skill:path-kc-mapping |
| `cognitiveCore.coreConcepts` | array<object> | path-agent, skill:path-task-design, skill:path-kc-mapping |
| `milestones.stageNumber` | number | skill:path-task-design, path-agent, skill:path-kc-mapping, skill:path-reviewer |
| `milestones.title` | string | skill:path-task-design, path-agent, skill:path-kc-mapping, skill:path-reviewer |
| `milestones.coreConcept` | string | skill:path-task-design, path-agent, skill:path-kc-mapping, skill:path-reviewer |
| `milestones.goal` | string | skill:path-task-design, path-agent, skill:path-kc-mapping, skill:path-reviewer |
| `milestones.estimatedHours` | number | skill:path-task-design, path-agent, skill:path-kc-mapping, skill:path-reviewer |
| `subtasks.title` | string | path-agent |
| `subtasks.type` | string | path-agent |
| `subtasks.estimatedMinutes` | number | path-agent |
| `subtasks.acceptanceCriteria` | string | path-agent |
| `subtasks.linkedConcept` | string | path-agent |
| `subtasks.knowledgeType` | string | path-agent |
| `subtasks.cognitiveLevel` | string | path-agent |
| `subtasks.transferable` | boolean | path-agent |
| `subtasks.description` | string | path-agent |
| `subtasks.materialRefs` | array<object> | path-agent |
| `score` | number | path-agent |
| `dimensions` | object | path-agent |
| `issues` | object[] | path-agent |
| `passed` | boolean | path-agent |
| `replanInstructions` | string? | path-agent |
| `conceptKcs` | object[] | path-agent |
| `taskKcLinks` | object[] | path-agent |
| `kcGraph` | object | path-agent |

### 合法沙盘键（sandbox: 对账注册表）

```
sandbox:path-agent.allPreviousStageTasks
sandbox:path-agent.candidateKcs
sandbox:path-agent.cognitiveCore
sandbox:path-agent.existingKcs
sandbox:path-agent.finalAlignmentReviewPacket
sandbox:path-agent.materials
sandbox:path-agent.milestones
sandbox:path-agent.milestones.goal
sandbox:path-agent.milestones.title
sandbox:path-agent.normalizedInput
sandbox:path-agent.normalizedInput.confirmedProposal
sandbox:path-agent.normalizedInput.confirmedProposal.firstDeliverable
sandbox:path-agent.normalizedInput.confirmedProposal.keyStages
sandbox:path-agent.normalizedInput.learnerProfile.backgroundExperience
sandbox:path-agent.normalizedInput.learnerProfile.constraintsAndBoundaries
sandbox:path-agent.normalizedInput.learnerProfile.surfaceGoal
sandbox:path-agent.normalizedInput.pathTopologyHint
sandbox:path-agent.normalizedInput.planningHints.conceptRange
sandbox:path-agent.normalizedInput.planningHints.maxWeeks
sandbox:path-agent.normalizedInput.planningHints.milestoneRange
sandbox:path-agent.normalizedInput.planningHints.paceSignal
sandbox:path-agent.normalizedInput.planningHints.subtaskMinutesRange
sandbox:path-agent.normalizedInput.planningHints.subtasksPerStageRange
sandbox:path-agent.normalizedInput.problemSpace.currentPainPoint
sandbox:path-agent.normalizedInput.problemSpace.realProblem
sandbox:path-agent.normalizedInput.problemSpace.scenario
sandbox:path-agent.normalizedInput.resources.timeBudget
sandbox:path-agent.normalizedInput.resources.timeBudgetCadence
sandbox:path-agent.normalizedInput.successCriteria.observableResult
sandbox:path-agent.normalizedInput.topicScope
sandbox:path-agent.normalizedInput.understanding.adjustments
sandbox:path-agent.path.name
sandbox:path-agent.path.summary
sandbox:path-agent.pathStageMap
sandbox:path-agent.pathTopology
sandbox:path-agent.planningHints
sandbox:path-agent.prerequisiteTree
sandbox:path-agent.previousMilestone
sandbox:path-agent.previousStageOutcome
sandbox:path-agent.repairHints
sandbox:path-agent.replan
sandbox:path-agent.schoolAnchor
sandbox:path-agent.subtasks
sandbox:path-agent.subtasks.acceptanceCriteria
sandbox:path-agent.subtasks.title
sandbox:path-agent.supplementRequest
```

## 教学 Agent（Teaching）（teaching-agent）

### 输入通道（编排注入 → 成员 skill）

| 沙盘路径 | 字段 | 类型 | 抽取路径 |
|---|---|---|---|
| `sandbox:teaching-agent.learner.learnerProjection` | `learner.learnerProjection` | object | context.learnerProjection |
| `sandbox:teaching-agent.knowledge.state` | `knowledge.state` | object | session.knowledgeState |
| `sandbox:teaching-agent.controls.teachingControlContext` | `controls.teachingControlContext` | object | teachingState.teachingControlContext |
| `sandbox:teaching-agent.classroomContext` | `classroomContext` | object | teachingState.classroomContext |
| `sandbox:teaching-agent.knowledgeStateSummary` | `knowledgeStateSummary` | string | — |

### 输出/交付字段

| 字段 | 类型 | handoff |
|---|---|---|
| `reply` | string | teaching-agent, skill:teaching-peer-reinforcement |
| `analysis.levelScore` | number | teaching-agent |
| `analysis.confusionPoints` | array<string> | teaching-agent |
| `analysis.engagement` | number | teaching-agent |
| `analysis.emotionalState` | string | teaching-agent |
| `analysis.loadIndex` | number | teaching-agent |
| `analysis.loadBasis` | string | teaching-agent |
| `analysis.misconceptions` | array<object> | teaching-agent |
| `analysis.ktEstimate` | object | teaching-agent |
| `analysis.selfAssessmentSignal` | string | teaching-agent |
| `analysis.helpSeekingType` | string | teaching-agent |
| `analysis.rsmAttempts` | array<object> | teaching-agent |
| `knowledge.confirmCheck` | object | teaching-agent |
| `control.warmupOutcomes` | array<object> | teaching-agent |
| `control.supplement` | object | teaching-agent |
| `visualIntent` | object? | — |
| `analysis.cognitiveLevel` | string | teaching-agent, skill:teaching-peer-reinforcement |
| `analysis.understanding` | number | teaching-agent, skill:teaching-peer-reinforcement |
| `knowledge.currentPoint` | string | teaching-agent |
| `knowledge.points` | array<object> | teaching-agent |
| `pedagogy.strategies` | array<string> | teaching-agent |
| `control.isCompletionCandidate` | boolean | teaching-agent |
| `control.shouldTriggerPeer` | boolean | teaching-agent |
| `control.checkpoint` | object | teaching-agent |
| `control.completionCandidateEvidence` | object | teaching-agent |
| `learner.learnerProjection` | object | skill:teaching-turn |
| `knowledge.state` | object | skill:teaching-turn |
| `controls.teachingControlContext` | object | skill:teaching-turn |
| `classroomContext` | object | skill:teaching-turn |
| `knowledgeStateSummary` | string | skill:profile-learning-predict |
| `message` | string | teaching-agent |
| `followUpQuestions` | string[]? | teaching-agent |
| `summary.topicSummary` | string | teaching-agent |
| `summary.knowledgeSummary` | string | teaching-agent |
| `summary.knowledgeItems` | array<object> | teaching-agent |
| `summary.learningEvaluation` | string | teaching-agent |
| `summary.practiceAdvice` | string | teaching-agent |
| `summary.keyTakeaways` | array<string> | teaching-agent |
| `summary.actionPlan` | array<string> | teaching-agent |
| `summary.evaluationHighlights` | object | teaching-agent |
| `summary.metricInterpretation` | object | teaching-agent |
| `summary.summaryVersion` | string | teaching-agent |
| `evaluation.sessionLss` | object | teaching-agent |
| `evaluation.sessionKtl` | object | teaching-agent |
| `evaluation.sessionLf` | object | teaching-agent |
| `evaluation.confidence` | number | teaching-agent |
| `evaluation.reasoning` | string | teaching-agent |

### 合法沙盘键（sandbox: 对账注册表）

```
sandbox:teaching-agent.analysis.confusionPoints
sandbox:teaching-agent.analysis.ktEstimate
sandbox:teaching-agent.analysis.misconceptions
sandbox:teaching-agent.analysis.understanding
sandbox:teaching-agent.board.schema
sandbox:teaching-agent.classroomContext
sandbox:teaching-agent.classroomEventContext
sandbox:teaching-agent.controls.teachingControlContext
sandbox:teaching-agent.estimatedMinutes
sandbox:teaching-agent.evaluation.sessionKtl
sandbox:teaching-agent.evaluation.sessionLf
sandbox:teaching-agent.evaluation.sessionLss
sandbox:teaching-agent.knowledge.points
sandbox:teaching-agent.knowledge.state
sandbox:teaching-agent.knowledgeState
sandbox:teaching-agent.knowledgeStateSummary
sandbox:teaching-agent.lastLessonRecap
sandbox:teaching-agent.learner.learnerProjection
sandbox:teaching-agent.learner.persona
sandbox:teaching-agent.learnerPrediction
sandbox:teaching-agent.learningSignal
sandbox:teaching-agent.learningState
sandbox:teaching-agent.lessonReport
sandbox:teaching-agent.pedagogy.strategies
sandbox:teaching-agent.priorLearningContext
sandbox:teaching-agent.scenario
sandbox:teaching-agent.scenario.taskMaterial
sandbox:teaching-agent.school.anchor
sandbox:teaching-agent.session.evidence
sandbox:teaching-agent.session.info
sandbox:teaching-agent.session.knowledgeContext
sandbox:teaching-agent.session.knowledgeState
sandbox:teaching-agent.session.messages
sandbox:teaching-agent.session.mode
sandbox:teaching-agent.session.structure
sandbox:teaching-agent.session.topic
sandbox:teaching-agent.session.wrapup
sandbox:teaching-agent.singleBoardPlanned
sandbox:teaching-agent.summary.knowledgeItems
sandbox:teaching-agent.task.material
sandbox:teaching-agent.task.profile
sandbox:teaching-agent.taskContext
sandbox:teaching-agent.teachingState.classroomContext
sandbox:teaching-agent.teachingState.classroomEventHistory
sandbox:teaching-agent.teachingState.teachingControlContext
```

## 学习者 Agent（Profile）（profile-agent）

### 输出/交付字段

| 字段 | 类型 | handoff |
|---|---|---|
| `conceptLedger` | object[] | — |
| `reusableFoundations` | string[] | — |
| `blockedFoundations` | string[] | — |
| `transferSignals` | object[] | — |
| `recurringConfusions` | object[] | — |
| `knowledgeStateSummary` | string | — |
| `snapshot.dynamicState` | object | — |
| `snapshot.learningControlState` | object | — |
| `snapshot.replanSignal` | object | — |
| `snapshot.teachingHints` | object | — |
| `snapshot.knowledgeMemory.currentPath` | object | — |
| `snapshot.knowledgeMemory.globalSignals` | object | — |
| `profile.curriculumControls` | object | — |
| `headline` | string | — |
| `subtitle` | string | — |
| `todayActions` | object[] | — |
| `nextStep` | string | — |
| `pathHint` | string | — |
| `paceHint` | string | — |
| `warningCopy` | string | — |
| `rationale` | string | — |
| `stallRisk` | number | — |
| `predictedTone` | string | — |
| `toneDetail` | string? | — |
| `suggestedDepth` | string | — |
| `depthDetail` | string? | — |
| `focusConcepts` | string[] | — |

### 合法沙盘键（sandbox: 对账注册表）

```
sandbox:profile-agent.blockedFoundations
sandbox:profile-agent.conceptLedger
sandbox:profile-agent.curriculumControls
sandbox:profile-agent.narrativeInsights
sandbox:profile-agent.profile.curriculumControls
sandbox:profile-agent.profile.narrativeInsights
sandbox:profile-agent.recurringConfusions
sandbox:profile-agent.reusableFoundations
sandbox:profile-agent.snapshot.dynamicState
sandbox:profile-agent.snapshot.knowledgeMemory.currentPath
sandbox:profile-agent.snapshot.knowledgeMemory.globalSignals
sandbox:profile-agent.snapshot.learningControlState
sandbox:profile-agent.snapshot.replanSignal
sandbox:profile-agent.snapshot.teachingHints
sandbox:profile-agent.transferSignals
```

## simulation-agent（simulation-agent）

### 合法沙盘键（sandbox: 对账注册表）

```
sandbox:simulation-agent.actorProfile
sandbox:simulation-agent.avoidDomains
sandbox:simulation-agent.candidateDomains
sandbox:simulation-agent.candidatePersonas
sandbox:simulation-agent.closurePanel
sandbox:simulation-agent.conceptProgress
sandbox:simulation-agent.control
sandbox:simulation-agent.currentPhase
sandbox:simulation-agent.currentTask
sandbox:simulation-agent.existingKnown
sandbox:simulation-agent.existingPersonaSeed
sandbox:simulation-agent.existingStoryPool
sandbox:simulation-agent.existingStruggle
sandbox:simulation-agent.experimentSummary
sandbox:simulation-agent.forcedCorrectness
sandbox:simulation-agent.friction
sandbox:simulation-agent.frictionBudget
sandbox:simulation-agent.goalState
sandbox:simulation-agent.heldMisconception
sandbox:simulation-agent.knowledgeSnapshot
sandbox:simulation-agent.knownConcepts
sandbox:simulation-agent.learner
sandbox:simulation-agent.learnerMemory
sandbox:simulation-agent.learnerPrivateState
sandbox:simulation-agent.learnerState
sandbox:simulation-agent.memoryRecall
sandbox:simulation-agent.metricCompleteness
sandbox:simulation-agent.overloadSignal
sandbox:simulation-agent.pathProposal
sandbox:simulation-agent.pendingCheckpoint
sandbox:simulation-agent.persona
sandbox:simulation-agent.personaAnchorHint
sandbox:simulation-agent.preferredDomains
sandbox:simulation-agent.preferredGoalTypes
sandbox:simulation-agent.preferredLevels
sandbox:simulation-agent.preferredMotivations
sandbox:simulation-agent.previousLearnerState
sandbox:simulation-agent.previousReaction
sandbox:simulation-agent.publicTrace
sandbox:simulation-agent.recentPersonaHints
sandbox:simulation-agent.recentScenarioHints
sandbox:simulation-agent.refereeTrace
sandbox:simulation-agent.samplingDirectives
sandbox:simulation-agent.story
sandbox:simulation-agent.storyMeta
sandbox:simulation-agent.struggleConcepts
sandbox:simulation-agent.task
sandbox:simulation-agent.temporalContext
sandbox:simulation-agent.turnBudget
sandbox:simulation-agent.turnIndex
sandbox:simulation-agent.turnSequence
sandbox:simulation-agent.visibleContext
```

---
> 本文件由 `npm run prompts:snapshots` 生成。