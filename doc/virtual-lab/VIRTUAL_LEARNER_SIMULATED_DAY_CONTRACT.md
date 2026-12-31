# 虚拟学习者 · 日期模拟 接口契约

> 类型：活规范（系统层与页面层之间日期模拟的机制契约与接口规格）｜索引见 [doc/README.md](../README.md)。
> 摘要：系统层与页面层之间日期模拟的机制契约、时间注入点、不变式与负担评估矩阵。

> **定位**：定义「学习分散在各自然天」仿真的分工边界、接口契约、时间注入点与负担评估口径。

---

## 1. 核心机制

**不做 mock 时钟**，采用**历史日期重放 + `asOf` 读回**：

- 写入：将「第 `dayIndex` 天」的业务时间戳写为 `timestamp = baseDate + dayIndex`（`updateLearningMetrics({timestamp})`、`subtasks.completedAt`、`teaching_sessions.startTime/endTime`、`learner_evidence.occurredAt`）。
- 读取：统一按 `asOf = endOfDay(baseDate + dayIndex)`（应用时区日末）读回。
- **模拟日可进入真实未来**：`baseDate + dayIndex` 允许超过真实 `now`，支持跨日与长程模拟。
- **真实时间窗统计必须设上界**：任何面向真人运维或学习者的「近 N 天 / 今日」查询，除下界外还必须带 `lte: now`（或按 `asOf` 读回），避免将未来模拟日记录计入已发生事实。
- **隔离**：仅对 `isVirtualLearner = 1` 生效；`asOf` 上界（`calculatedAt <= asOf`）天然隔离真实行。
- **推进方向**：顺序向前（day0 → day1 → …）；审计/运维列（`createdAt` / `updatedAt`）保持真实墙钟。

参考实现：`backend/src/services/learning/learning-state.service.ts`（窗口 `lte: asOf`）。

---

## 2. 责任边界

| 归属 | 负责内容 |
|---|---|
| **系统层** | ① 各时间读取点经模拟钟注入 `asOf/now`（见 §4）；② `advance-day` 的重放执行（写当天业务时间戳并跑任务）；③ `simulationClock` 下推与 `history` 维护；④ 跨日续跑调度切口。 |
| **页面层** | ① 只读聚合 `simulated-day.service`（`getAggregatedState` / `derivePacing` / `ReviewQuotaService` / `learner_evidence` / `memory_traces`）；② 全局设置 `dateSimulation`；③ 前端 `DayTimeline` / 日程 tab / 设置区。 |

**页面层只读**：不写任何业务表；进度字段由服务端唯一维护。

---

## 3. 接口契约

### 3.1 ① `GET /api/admin/virtual-learners/sessions/:sessionId/simulation-clock`
```jsonc
{ "enabled": false, "status": "disabled|ready|in_progress",
  "timezone": "Asia/Shanghai", "baseDate": "YYYY-MM-DD",
  "dayIndex": 0, "simulatedNow": "ISO", "maxSimulatedDays": 90,
  "autoAdvance": false, "courseWeekdays": [1,2,3,4,5], "lessonsPerDay": 1 }
```

### 3.2 ② `GET /api/admin/virtual-learners/sessions/:sessionId/day-timeline?from=&to=&baseDate=`
按天返回每日聚合状态：
`dayLoad{lessons,minutes,fatigueBonus}` / `metrics{lss,ktl,lf,lsb}` / `pacing` / `perPath[]` /
`signals[]` / `tasks[]` / `difficultyAdjustments[]` / `reviewQuota{limitLoad,usedLoad,remainingLoad,usedCount}` /
`memory{traceCount,dueCount,fragileCount,stableCount,avgRetention}`。

### 3.3 ③ `POST /api/admin/virtual-learners/sessions/:sessionId/advance-day`
```jsonc
// body
{ "days": 1, "runTasks": true }
// 语义
// - 校验 requireBlackboxSession（拒绝非黑盒历史会话 409）+ isVirtualLearner + dateSimulation.enabled；否则 409
// - days 限 1..60；runTasks 默认 false，runTasks=true 时一次只能推进 1 天且当天 completedChunks <= 0 时不推进时钟并返回 reverted: true
// - 幂等：带 Idempotency-Key 请求头（或请求体 commandId，请求头优先）时，同 session 同键同请求体（days/runTasks）的重复调用回放已完成 receipt，不重复写；未带键的旧调用直通，不按 dayIndex 去重（重复调用会继续推进）
// - 写：simulationClock.dayIndex++ / simulatedNow=endOfDay(baseDate+dayIndex) / history.push({...})
// - runTasks=true 时：在模拟时钟上下文内用 baseDate+dayIndex 作为业务时间戳跑当天分配任务（重放）
```
> 实现位于 `backend/src/modules/virtual-lab/routes/virtual-learners.assisted-simulation.ts`（经 `virtual-learners.assisted-runtime.ts` 挂载），接受 `days` 与 `runTasks` 参数。

---

## 4. 时间注入点（`asOf/now`）

8 处时间读取点统一经 `backend/src/core/clock.ts`（`now()` / `simulatedNowOr()`；部分调用方以 `clockNow` 别名导入 `now`）；`simulatedNowOr()` 优先取注入的模拟钟，无模拟上下文时回落真实时钟，现网行为不变。`backend/src/modules/virtual-lab/services/simulation-clock-context.ts` 仅兼容 re-export。

| # | 位置 | 契约要求 | 实现机制 |
|---|---|---|---|
| 1 | `services/learning/goals/goal-schedule.service.ts` · `getTodaySchedule` | `asOf?: Date` | 日窗与进行中会话「已学分钟」均走 `clockNow()`（`core/clock` 的 `now`） |
| 2 | `services/learning/goals/goal-schedule.service.ts` · `planTodaySchedule` | `asOf` + 本地日界 | 台账 date 键走 `dayKeyOf(clockNow())`；`updatedAt` 等审计列保留墙钟 |
| 3 | `services/learning/tasks/task-completion.service.ts` → `tasks/streak.ts` · `advanceStreak` | `asOf` + 日界 | `data.asOf ?? new Date()`；日界用应用时区 `dayKeyOf` / `dayDiffInDays` |
| 4 | `services/memory/memory-trace.service.ts` · `recordExtraction` / `applyKtEstimate` | `now?: Date` | 写侧走 `simulatedNowOr()`；读侧 `getDueTraces({ now })` 支持显式传参 |
| 5 | `virtual-lab/learner-memory.ts` · `recordCompletedArtifact` | `now?: Date` | `completedAt: now().toISOString()`（`core/clock`） |
| 6 | `virtual-lab/learner-memory.ts` · `buildLearnerMemorySnapshot` | `now?` | 经 `getDueTraces` 缺省读取 `simulatedNowOr()` |
| 7 | `services/ai-teaching/TeachingSessionRepository.ts` · `reserve` | 显式 `startTime` | `startTime: now`（`simulatedNowOr()`），租约同源 |
| 8 | `services/ai-teaching/retention-hints.ts` · `loadRetrievabilityHints`（`teaching-session-lifecycle.ts` 仅 re-export） | `asOf` | `clockNow()` 计算 FSRS 可提取度 |

> 只读查询侧（`getCurrentState` / `getPreviousMetrics({pathId,asOf})`、`getAggregatedState({asOf})`、`buildReviewPlan({now})`）均支持按 `asOf` / `now` 读回。

---

## 5. 不变式

1. **不改 Path 契约**（`learning_paths` / `milestones` / `subtasks` schema 与 `path-status` 既有字段）。
2. **不改 `virtual-learners/presets.yaml`**。
3. `simulationClock` 存放在 `stageResults` JSON 中，不新增必填列。
4. **仅对 `isVirtualLearner=1` 生效**；真实用户零变更（依赖 `asOf` 上界）。
5. **复用权威负担口径**：`getAggregatedState().dayLoad.fatigueBonus`、`deriveReplanSignal.reasonCodes`、`decideTaskDifficulty.reasons`、`ReviewQuotaService` 为唯一口径。
6. `epistemic-grounding`（ESS 认知硬判决）**保持无时间**；时间只影响叙事与节奏，不影响认知能力判决。
7. 每日温故额度（`ReviewQuotaService`）与每日时长（学习者可用时间，权威在 `services/learning/capacity-authority.ts`）**保持独立**，各自映射既有公式。

---

## 6. 日界与会话锚点

日界统一为**应用时区本地日**（单一真理源 `backend/src/services/time/day-boundary.ts`；`getNaturalDayDiff` 走 `dayDiffInDays`，与 `getAggregatedState.dayLoad` / `ReviewQuotaService` / `resolveDayWindow` 同口径）。`baseDate` 默认取**会话创建日**，可在会话级覆盖；`advance-day` 在模拟时钟上下文内走真实会话路径（写 `baseDate + dayIndex`、按 `asOf` 读回）。

---

## 7. 技能时间感知与负担评估矩阵

### 7.1 技能时间感知与进入通道

两条技能族对模拟时间的感知方式（`prompts/core/*.yaml` + `backend/src/skills/**`）：

- **真实教学链**：
  - `teaching-wrapup`：**直接感知**，通过 `reviewHints`（FSRS 保持率）经 `simulatedNowOr()` 取模拟时刻。
  - `teaching-turn` / `profile-adaptive-copy` / `profile-learning-predict`：**间接感知**，分别经 `learnerPrediction`/`behavioralProfile`、`paceHint`/`warningCopy`、疲劳信号与概念台账体现负荷。
  - `profile-state-review` / `teaching-replan-attribution` / `teaching-peer-reinforcement` / `profile-concept-consolidate` / `profile-concept-load`：无直接时间输入（重排召回门由 `deriveReplanSignal` 阈值代码决定）。
- **虚拟学习者模拟链**：
  - `simulation-learn-turn`：技能契约接受可选 `temporalContext`（`prompts/core/simulation-learn-turn.yaml`），但现行 `blackbox-api` 单轨执行器（`blackbox-runner.autostep.ts`）**尚未接入 `getTemporalContext` 传入**；当前通过 `learnerMemory` 间接感知到期复习，受 `epistemicGrounding` 硬约束。
  - `simulation-goal-dialogue`：通过 `learnerMemory`（`dueReview` 等）间接感知。
  - `simulation-epistemic-grounding`：**保持无时间**（ESS 认知判决硬约束，保证 `sampledCorrectness` 与 persona 掌握度一致）。
  - `simulation-persona-designer` / `simulation-scenario-designer` / `simulation-memory-curate`：无时间语义；`simulation-referee` / `simulation-actor-audit` 仅读证据时间戳，不因跨日推进降低角色保真分。

**时间进入 skill 的 4 条通道**：
1. `learnerMemory`（`mastered`/`dueReview`/`struggling`/`recentCompleted`）：经 `buildLearnerMemorySnapshot` → `getDueTraces` 缺省走 `simulatedNowOr()`。
2. `teaching-wrapup.reviewHints`：`loadRetrievabilityHints` 经 `simulatedNowOr()` 计算 FSRS 可提取度。
3. `teaching-turn.analysis.loadIndex / loadBasis` + `interactionProfile`（虚拟学习者该 profile 为 `absent`）。
4. `profile-adaptive-copy` 的 `paceHint`/`warningCopy`（与负荷联动）。

### 7.2 负担 / 干预评估矩阵（按天聚合）

> 干预与动态调整指标一律从既有真实产出聚合，不新增表、不自造口径。

| 评估维度 | 来源表 / 产出 | 字段 |
|---|---|---|
| 时间负担（计划/实学） | `goal_scheduling_ledger` | `budgetMinutes / consumedMinutes / loadAvg` |
| 当日总负担 | `getAggregatedState(asOf).dayLoad` | `lessons / minutes / fatigueBonus` |
| 路径级 vs 全局 | `getAggregatedState(asOf).perPath[]` | `perPath[].metrics`（按路径隔离） |
| 认知负荷（会话级） | `learning_metrics(metricType='session_load')` | `value`（均值） / `metadata.max` / `metadata.basisDist` |
| 任务级负荷档位 | `subtasks` | `estimatedMinutes / cognitiveLoad / status / completedAt` |
| 知识负荷（跨日） | `learning_metrics` + `restoreMetrics(asOf)` | `lss / ktl / lf / lsb` |
| 干预（课内阶段路由） | 课堂事件历史（`teaching-turn-engine.evaluation.ts` 的 `determineNextStage`） | `type='intervention'` + `occurredAt` + reason |
| 降载（回合级三路由） | 会话消息 `analysis`（`teaching-turn`） | `loadIndex`（<0.3 / 0.6–0.8 / >0.85） / `loadBasis` |
| 难度调整 | `learner_evidence(evidenceType='task:difficulty:adjustment')` | `baseline / adjusted / direction / reasons[] / applied` |
| 难度调整效果 | `measureTaskDifficultyEffects` | 同类理由缓解率、`Δlsb`（执行组 vs 对照组） |
| 重排信号 | `deriveReplanSignal` | `reasonCodes[]`（`fatigue_high` 等 7 类） |
| 重排归因 | `teaching-replan-attribution` 输出 | `primaryReasonCode / recommendation / claim / checkOn` |
| 每日温故额度 | `learner_projections(scope='review-quota')` | `limitLoad / usedLoad / remainingLoad / reservedKeys` |
| 动态调整（记忆） | `buildReviewPlan(now=simulatedNow)` | `budget`（1.0/2.0/3.0） / `usedLoad / backlogCount / successRate` |
| 动态调整（状态） | `restoreMetrics(asOf)`（PMC 按天日负荷 EWMA） | `ktl / lf` 衰减 |
| 节奏 | `derivePacing(lf, ktl)` / `deriveLearningControlState` | `slow / moderate / fast`；`paceMode / challengeLevelCap` |
| 预测校准 | `profile-learning-predict` + 实收 | `stallRisk / reliability` vs 任务结果 |
| 课后主观负荷 | `teaching-wrapup.evaluation` | `sessionLss / sessionKtl / sessionLf` |

---

## 相关文档

- [VIRTUAL_LEARNER_DESIGN.md](./VIRTUAL_LEARNER_DESIGN.md)：虚拟学习者的数据模型、人设/故事规范、扮演机制与评测纪律
- [VIRTUAL_LEARNER_CHAIN.md](./VIRTUAL_LEARNER_CHAIN.md)：故事 → Goal → Path 的链路契约与当次诉求优先级
- [LEARNER_STATE_AND_EVALUATION.md](../architecture/LEARNER_STATE_AND_EVALUATION.md)：学习者维度判别、状态融合、LLM 诊断层、可配置 BKT、难度裁决与校准闭环的现行架构
- [设计文档索引](../README.md)：全量文档导航与格式约定
