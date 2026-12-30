# 虚拟学习者设计文档（Virtual Learner Design）

> 类型：活规范（虚拟学习者的数据模型、人设/故事规范、扮演机制与评测纪律）｜索引见 [doc/README.md](../README.md)。
> 摘要：虚拟学习者的数据模型、人设/故事规范、扮演机制、记忆、评测入口与已知偏置及评测纪律。

> **定位**：`doc/virtual-lab/VIRTUAL_LEARNER_CHAIN.md` 定义了**链路契约**（故事 → Goal → Path 的传递规则与硬约束）。本文覆盖虚拟学习者的**人设与故事规范、扮演机制、记忆、生成流水线、评测跑批入口，以及作为评测语料的已知偏差与评测纪律**。
>
> **一句话结论**：虚拟学习者既是**黑盒实验对象**，也是平台自动化**评测语料**。使用虚拟学习者做回归评测时，需注意语料自身偏置（§11）并遵守评测纪律（§12）。

---

## 1. 顶层结构

```
虚拟学习者（一个虚拟用户账号）
├─ 人设 persona        33 字段（stable，跨故事不变）
├─ 故事池 storyPool[]  N 个故事（情境 → 当次学习需求）
└─ 记忆 learner-memory  已掌握 / 到期复习 / 易混淆 / 最近完成事项（跨会话累积、写入画像）

运行方式 ────── blackbox-api 单轨：黑盒实验（选故事 → Goal → Path → Learn；step / observe / evaluate / checkpoint）
```

- 模式判定：`backend/src/modules/virtual-lab/session-mode.ts` 仍识别 `'assisted' | 'blackbox-api'`；新建会话统一为 `blackbox-api`（`session-factory.ts` 单轨），无 `experiment.mode` 的历史辅助模式会话仅支持只读回看，混用/非黑盒操作会抛 `VirtualSessionModeError`。
- 关键点：系统由 LLM **扮演**学习者，与真实的 Goal / Path / 教学 agent 对话（§6）。

---

## 2. 数据模型

| 层 | 存储 | 说明 |
|---|---|---|
| 账号 | `users`（`isVirtualLearner = true`） | 生产统计（overview/stats）据此排除合成数据 |
| 人设 | `virtual_learner_profiles` + JSON `profile` | 33 字段人设 + `storyPool`；`source` = `builtin` / `custom`；`presetKey`+`presetVersion` 仅内置预设携带 |
| 会话 | `virtual_sessions` | `status` / `currentStage`(goal/path/…)、`goalConversationId`、`learningPathId`、`stageResults`(JSON，含故事全文、实验配置、自动驾驶状态)、`logs` |
| 故事 | `profile.storyPool[]`（JSON，非独立表） | 见 §4；无硬 FK，故事与Path 是软关联 |
| 记忆 | `memory_traces`（含 FSRS/ACT-R 状态）+ 画像 `knownConcepts` / `struggleConcepts` / `recentCompleted` | 见 §7 |

---

## 3. 人设规范（33 字段，稳定身份）

来源：`virtual-learners/presets.yaml`（内置手写预设）与 `simulation-persona-designer`（LLM 生成，prompt 位于 `prompts/core/simulation-persona-designer.yaml`）。

| 类别 | 字段 | 结构 |
|---|---|---|
| 身份 | `nameHint` / `age` / `occupation` / `education` / `background` | 文本 |
| 知识 | `knownConcepts` / `struggleConcepts` | string[]（各 2–4 项） |
| 学习偏好 | `learningStyle` | **enum** `reading\|watching\|doing\|listening` |
| 资源 | `availableTime` | **enum** `minimal\|moderate\|abundant` |
| 资源 | `techComfort` | **enum** `low\|medium\|high` |
| 动机 | `motivationType` / `motivationOrientation` / `personalityDrivers` | enum / 文本 / string[] |
| 人格 | `corePersonality` / `emotionalBaseline` / `emotionalTriggers` / `resiliencePattern` / `adversarialPattern` / `helpSeekingPattern` / `memoryRepairPattern` / `communicationStyle` | 文本 / string[] |
| 认知 | **`cognitiveLoadTolerance`** | **自由文本**（无枚举约束） |
| 认知 | `metacognitiveProfile` / `selfRegulationStyle` / `digitalLiteracy` | 文本 |
| 边界 | `behaviorBoundaries` / `learningPreferences` / `failurePatterns` / `priorAttempts` | string[] / 文本 |
| 预算 | `simulationBudget` | 对象（LLM 重试预算，见 §8） |
| 记忆回写 | `recentCompleted` | string[]（由 `recordCompletedArtifact` 写入） |
| 行为参数 | `personalityTraits` | `{verbosity, enthusiasm, confusionStyle, patience, questionStyle, emotionalRange}`（enum 见 scenario-designer 约束） |

### 3.1 三个结构注意事项

1. **枚举与自由文本混用**：`availableTime` 为严格枚举（代码精确匹配），`cognitiveLoadTolerance` 为自由文本（代码正则推断），二者在负荷判定中存在精度差异（§11）。
2. **字段语义重叠**：人设中 `overloadReaction` 与 `cognitiveLoadTolerance` 语义相近，当前逻辑读取后者。
3. **语料统计过滤**：做语料分布统计时需排除临时 E2E 测试账号（如名称前缀 `[from-zero]`、`[e2e-probe]`），这类账号通常不带完整人设与故事。

---

## 4. 故事规范

`storyPool[]` 每个故事的字段：

| 字段 | 作用 |
|---|---|
| `id` / `title` / `sourceType` | 标识；`sourceType` = work / study … |
| `storyOutline` / `triggerEvent` | 背景与触发事件 |
| `visibleOpening` | **学习者开口第一句**（Goal 的当次诉求，最高优先，见 chain 文档） |
| `hiddenDetails` / `misdiagnosis` | 只有学习者知道的信息 / 常见误判 |
| `pressurePoints` / `behaviorHooks` | 压力点与行为钩子 → 映射为模拟器隐性状态 |
| `problemKnowledge` | `domainFamiliarity` / `knownConcepts` / `struggleConcepts` / `selfAssessment` / `hiddenGaps` |
| `goalSeed` | `domain / goalType / surfaceGoal / realProblem / motivation / urgencyHint / constraints / expectedOutcome`（新版另含 `primaryBlockType` / `recurrence` / `blockTypeEvidence`） |
| `disclosurePlan` | 披露计划；随故事上下文（`stageResults.story`）传给模拟器 |

> 故事写入 `virtual_sessions.stageResults.story` 前，会经 `stripAuthorAnnotations(story.goalSeed)` 剥离 8 个作者/评测标注键（`primaryBlockType / blockTypeEvidence / recurrence / expect / group / focus / webSource / privateMaterialBrief`）；读侧函数为 `parseStoryContext`（`routes/virtual-learners.projections.ts`）。

---

## 5. 生成流水线（角色卡与创建路径）

建号入口统一收口在「学习者卡库」（导入卡 / 平台生成 / 预置加载）；「虚拟学习者」页负责「选角 → 派生」（`POST /api/admin/virtual-learners/cards/clone`），运行态按会话逐个推进或开启 autopilot。

| 路径 | 入口 | 产出 | 备注 |
|---|---|---|---|
| A. 学习者卡库 / 内置 preset | 管理台「学习者卡库」一键加载走 `POST /api/admin/virtual-learners/cards/library/load`（读 `virtual-learners/cards/virtual-learners-200.json`，56 张可运行卡）；`POST /api/admin/presets`（`loadBuiltinVirtualLearners`）读 `virtual-learners/presets.yaml`（9 条预置）；启动不自动同步 | 人设 + 手写故事 | 带 `presetVersion` 与 drift 检测；未实例化属预期状态 |
| B. 手动创建 | `POST /api/admin/virtual-learners` | 人设（必填 `name`） | `learningGoal` 可选 |
| C. LLM 生成人设 | `POST /generate-persona`、`POST /:id/draft-profile` | `personaSeed` | skill `simulation-persona-designer`；代码会为缺失字段补默认值以保成功率 |
| D. LLM 生成故事 | `POST /:id/draft-stories` | 1 个故事（追加进 `storyPool`） | skill `simulation-scenario-designer`；注入最近场景提示与学习者记忆摘要，`sampleType='student'` 时额外注入学生情境 |

故事维护支持 `PUT /:id/stories/:storyIndex`（注入/修改自定义故事）与 `DELETE /:id/stories/:storyIndex`。

---

## 6. 扮演机制（模拟器）

主链 skill（`prompts/skills.yaml` `simulation-agent` 下辖）：

| skill | 角色 |
|---|---|
| `simulation-goal-dialogue` | **Goal 阶段扮演学习者**（按 goal 轮次循环） |
| `simulation-learn-turn` | 教学阶段扮演学习者（按教学回合循环） |
| `simulation-memory-curate` | 课后记忆整理 |
| `simulation-referee` / `simulation-actor-audit` | 独立评估面，通过 `POST /api/admin/session-audits/sessions/:id/evaluations`（`routes/admin/session-audits.ts`）调用 |
| `simulation-epistemic-grounding` | 黑盒链的认知接地（仿真核内） |

Goal 模拟器每轮的输入（`blackbox-runner.autostep.ts` 的 goal 分支；首轮开场诉求直接取自 `story-demand`，不调用模拟器）：

```
learner: actorProfile（人设与学习目标）
story:   storyContext（故事全文）
visibleContext: { history, lastGoalAgentMessage }（只含学习者可见内容）
currentPhase: 'understanding' | 'proposal_evaluation'
previousLearnerState: stageResults.blackbox.learnerPrivateState.goal
learnerMemory: ← 长期记忆注入（见 §7）
frictionBudget
```

**摩擦预算 `frictionBudget`**（`virtual-learner-shared/schemas.ts`）：`none | low | normal | high | stress_test`，**默认 `normal`**（`triggerProbability = 0.30`，`none = 0`、`low = 0.15`）。它决定模拟器抗拒、追问、偏题、情绪波动的触发强度。会话级配置存于 `stageResults.simulationConfig.frictionBudget`；TIR 反馈（角色审计分低）可上调一档。

---

## 7. 记忆（三链统一）

`backend/src/modules/virtual-lab/learner-memory.ts`：

- **写**：课后把知识看板回写画像（`mastered → knownConcepts`；`review/learning → struggleConcepts`）；任务结算登记已完成事项（`recentCompleted`）。
- **读**：`buildLearnerMemorySnapshot(userId)` → `{mastered, dueReview（memory_traces 到期点）, recentCompleted, …}`。
- **注入点**：
  1. **Goal 模拟器**：`blackbox-runner.autostep.ts`（经 `buildLearnerMemoryForSimulator`；目标澄清时学习者可提及过往学习经历）；
  2. 教学阶段模拟器：`learnerMemoryForSimulator`；
  3. 故事生成：`buildLearnerMemoryStoryHints`（新故事可延续过往经历）。
- **评测影响**：重复运行同一虚拟学习者会产生跨会话记忆累积，做“改动前后”对照实验时须配对或使用新建学习者隔离。

---

## 8. 预算与闸门

| 层级 | 来源 | 字段 |
|---|---|---|
| 默认 | `presets.yaml · defaultBudget` | `turnChunkPerLesson=60`、`costCeiling=1500`、`maxRetriesPerStep=8`、`noProgressChunkLimit=3` |
| 角色级 | `profile.simulationBudget` | 覆盖默认 |
| 故事级 | `story.budget` | **优先于角色级** |
| 课时闸门 | `session-budget.ts` / `autopilot.service.ts` | `DEFAULT_TURN_CHUNK_PER_LESSON = 40`；按 `budget.turnChunkPerLesson ?? runtimePrefs.turnCapPerLesson ?? simulationConfig.turnCapPerLesson ?? 40` 解析，由显式 `maxTurns` 覆盖；`blackbox-runner.autostep.ts` 传给 `simulation-learn-turn` 的 `turnBudget` 固定为 `18` |

---

## 9. 评测跑批入口

| 入口 | 用途 |
|---|---|
| 管理台「虚拟学习者」 | 批量/单例调度、运行监控与卡死回收（底层模块 `backend/src/modules/virtual-lab/`）；不再有脱离平台的 CLI 跑批脚本 |
| `npm run vl:e2e` | 单人端到端烟测（`backend/src/scripts/simulate-learner-e2e.ts`：可丢弃学习者、等就绪、断点续跑、自动清理） |
| `POST /:id/start-session` | 单例运行：建会话后默认启动 autopilot（`autopilot: 'final'`）；传 `'off'` 时只建会话，由驾驶舱手动推进 |
| 黑盒接口 | `start-blackbox-session` / `blackbox-step` / `blackbox-action` / `blackbox-observe` / `blackbox-rerun`（评估独立走 `POST /api/admin/session-audits/sessions/:id/evaluations`） |
| 结果落盘 | 会话、教学与执行日志等数据库表；旧 `backend/vlab-runs/preset-run-<ts>.json` 随 `vl-preset-run.mjs` 退役，不再产生 |

**网关限流注意**：批量跑批建议保持并发 1 + 退避间隔，避免与其它高并发请求并行触发 429。

---

## 10. 与「体量链路」的接口

路径规划提示支持按负荷画像收紧体量，但该收紧只在调用方显式传入 `learnerLoadProfile` 时生效：

```
collectedData.learnerLoadProfile（Goal 会话）
   └─ buildGoalPathRequest → GoalPathRequest.learnerLoadProfile（learner-load-profile.ts 读取/归一）
        └─ buildNormalizedInputV1（path.coordinator）→ derivePlanningHints（path-planning-hints.ts）
             └─ isTightBudget 分支：milestoneRange 降一档（下界由 tightBudgetConfig.rangeReductionFloors 控制）
             └─ learnerLoadProfile 分支：不降里程碑数，仅收紧 subtaskMinutesRange（≤45 / minimal ≤25）与 subtasksPerStageRange（≤4 / 低耐受 ≤3）
                  └─ 出口收束：里程碑区间保持非单点
```

- **当前接线范围**：真实用户链路不写 `collectedData.learnerLoadProfile`；blackbox-api 虚拟链路经 `platform-user-adapter.startGoal` 只传开场文本（`input.text`），当前未写入该字段，因此跑批不会默认触发负荷收紧。人设中的 `availableTime` / `cognitiveLoadTolerance` 仍随 profile 进入 Goal/Learn 模拟器输入。
- **紧预算收紧口径**：命中紧预算分支时将里程碑数与每阶段任务数下调一档，下界由 `tightBudgetConfig.rangeReductionFloors`（`[1,2] / [1,1] / [1,2]`）决定；目标层 `keyStages` 下限为 1，`ONE_SITTING_BOUNDS`（`[1,2]/[1,2]`）支持「单点概念 → 1 阶段 1–2 节」的合法产出。
- **模型输入隔离**：`pathAgentInput.metadata.normalizedInput` 中的 `learnerLoadProfile.availableTime` 仅用于落库审计；进入 LLM 的是 `buildPromptFriendlyNormalizedInput()` 的白名单投影（`backend/src/skills/path-planning/index.ts`），不含 `learnerLoadProfile`。提示词中的「可用时间」来自 Goal 产出的 `timePerDay`。

---

## 11. 已知偏置与注意事项

### 11.1 影响度量可信度

| # | 偏置 / 局限 | 说明 |
|---|---|---|
| 1 | **负荷收紧依赖显式 `learnerLoadProfile`** | 真实用户不传该字段；当前 blackbox-api 虚拟链路也未写入（见 §10），默认不触发。若后续恢复接线，自定义语料中 `availableTime=minimal` 占比过高会系统性压低路径体量均值 |
| 2 | **内置预设负荷轴分布** | `virtual-learners/presets.yaml`（9 条：2 minimal / 4 moderate / 3 abundant），自定义 LLM 生成人设仍可能偏向 `minimal` |
| 3 | **同一学习者重复跑不独立** | 记忆会跨会话注入 Goal/教学模拟器（§7），改动前后对照需配对或新建隔离账号 |
| 4 | **`cognitiveLoadTolerance` 自由文本正则推断** | 散文描述靠正则匹配存在漏判与误判风险 |
| 5 | **`milestoneRange` 由 `scope` 颗粒度决定** | 默认 `[3,6]` + 硬上限 `HARD_MILESTONE_CAP=8`（已取消由 `pace` 决定上界） |

### 11.2 实现层已知项

| # | 事项 | 说明 |
|---|---|---|
| 6 | **单次生成 1 个故事** | `simulation-scenario-designer` 输出契约每次生成 1 条故事；需要丰富故事池时需多次调用 |
| 7 | **人设字段重叠** | `cognitiveLoadTolerance` 与 `overloadReaction` 语义重叠 |
| 8 | **`goalSeed` 兼容** | 早期故事与新版故事的 `goalSeed` 键数略有差异（新版增加 `primaryBlockType` / `recurrence` / `blockTypeEvidence`），消费方需做可选兼容 |

---

## 12. 评测纪律（跑批前必读）

1. **同一批语料、同一顺序**：改动前后必须配对（同学习者 / 同故事）。
2. **记录模型与版本**：记录每例的 `resolvedModel` 与 skill prompt 版本，避免路由或模型别名差异混入对照。
3. **跑批期间勿重启后端**：执行 `node backend/restart.mjs` 会中断全部在途会话。
4. **并发 1 + 退避**：遵循网关限流节奏，不与其它高并发活动并行。
5. **警惕量具偏置**：先检查语料的 `availableTime` 分布与故事数，避免将人设收紧误读为模型行为变化。
6. **重复跑要配对或隔离**：记忆会跨会话注入，独立实验请新建虚拟学习者。
7. **以问题解决度为判据**：不要只看里程碑数，优先用盲评（仅提供“真实问题 + 路径”）评估路径质量。

---

## 13. 设计边界

### 13.1 职责拆分

| 维度 | 决定方 | 说明 |
|---|---|---|
| **分几步 / 走哪条路**（结构） | LLM（问题语义） + 学习证据（`fragile`/`struggling`/前置缺口） | 认知负荷不决定里程碑数；动态调整链仅依赖学习证据 |
| **一次能学多久 / 多密**（强度） | 认知负荷 / 可用时间（代码给上界） | 保留 |
| **窗口多长**（horizon） | 时间节点（deadline/考试）优先；R8 形状无节点时 `maxWeeks = 52`（`hard_cap`）；仅 legacy 非 R8 数据回落 `2 / 8 / 24` | `maxWeeks` 硬上限 52 周 |

### 13.2 宏大目标与多路径边界

当前聚焦中小体量及可验收的长周期目标：

1. **窗口上限**：有明确时间节点（考试/deadline）则覆盖至节点；无节点则默认半年兜底。
2. **不可验收目标的显式反馈**：由 Goal 层识别并引导收敛为可观察结果，代码仅做结构校验，不做静默截断。
3. **单路径主线**：暂不支持并列多路径（主线/辅助线）协同调度。

---

## 附录 A：关键代码位置

| 关注点 | 文件 |
|---|---|
| 人设/故事/会话 CRUD、生成、跑批入口 | `backend/src/modules/virtual-lab/routes/virtual-learners.ts` |
| 模拟编排（Goal/Learn 扮演、记忆注入、黑盒推进） | `backend/src/modules/virtual-lab/blackbox-runner.ts` + `blackbox-runner.{autostep,commands,completion,memory,snapshot,audit,errors}.ts`；平台接口适配 `platform-user-adapter.ts`；步序拓扑 `backend/src/core/simulation.definition.ts` |
| 记忆三链统一 | `backend/src/modules/virtual-lab/learner-memory.ts` |
| 摩擦预算/隐性状态 | `backend/src/skills/virtual-learner-shared/schemas.ts` |
| 故事→诉求传递 | `backend/src/modules/virtual-lab/story-demand.ts`（另见 `doc/virtual-lab/VIRTUAL_LEARNER_CHAIN.md`） |
| 会话模式/工厂/预算 | `backend/src/modules/virtual-lab/session-{mode,factory,budget}.ts` |
| 黑盒实验 | `backend/src/modules/virtual-lab/blackbox-{runner,checkpoint}.ts` |
| 体量收敛（受 §10 影响） | `backend/src/services/learning/path-planning-hints.ts` + `backend/src/skills/path-planning/index.ts` |

---

## 相关文档

- [VIRTUAL_LEARNER_CHAIN.md](./VIRTUAL_LEARNER_CHAIN.md)：故事 → Goal → Path 的链路契约与当次诉求优先级
- [VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md](./VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md)：系统层与页面层之间日期模拟的机制契约与接口规格
- [设计文档索引](../README.md)：全量文档导航与格式约定
