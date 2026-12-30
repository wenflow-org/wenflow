# 学习者状态融合、诊断层与评估架构

> 类型：活规范（学习者维度判别、状态融合、LLM 诊断层、可配置 BKT、难度裁决与校准闭环的现行架构）｜索引见 [doc/README.md](../README.md)。
> 摘要：学习者维度判别、状态融合、LLM 诊断层、可配置 BKT、难度裁决与校准闭环的现行架构。
>
> **文档分工**
> - 本文聚焦**学习者状态融合、诊断评审、BKT 掌握度建模、难度裁决与校准闭环**（why + how）。
> - 数据契约、快照结构、信号作用域与多路径边界见 [`LEARNER_MODEL_ARCHITECTURE.md`](./LEARNER_MODEL_ARCHITECTURE.md)（what / where）。
> - 教育学与认知科学理论出处见 [`EDUCATIONAL_THEORY_MAP.md`](../pedagogy/EDUCATIONAL_THEORY_MAP.md)；Skill 协议见 [`SKILL_PROTOCOL_V4.md`](./SKILL_PROTOCOL_V4.md)。
>
> **工程约束与标注约定**
> - **零训练 / 轻基建**：不引入任何额外训练模型或向量库，全部能力由 **prompt + LLM + 既有确定性代码** 实现。
> - 凡代码中**未接线**、或仅限纯函数 / 离线测试的能力，本文均显式标注实现边界。

---

## 目录

- [1. 学习者模型维度：通用 vs 特异](#1-学习者模型维度通用-vs-特异)
  - [1.1 通用维度](#11-通用维度)
  - [1.2 本项目特异维度](#12-本项目特异维度)
  - [1.3 已实现与未实现边界](#13-已实现与未实现边界)
- [2. 三层职责与调控分工](#2-三层职责与调控分工)
  - [2.1 状态层、诊断层与呈现层](#21-状态层诊断层与呈现层)
  - [2.2 总纪律：LLM 出观测/建议，代码裁决](#22-总纪律llm-出观测建议代码裁决)
  - [2.3 LLM 参与环节与整体数据流](#23-llm-参与环节与整体数据流)
- [3. 状态分层、聚合与投影拆分](#3-状态分层聚合与投影拆分)
  - [3.1 六层数据架构与 PMC/TSB 负荷时钟](#31-六层数据架构与-pmctsb-负荷时钟)
  - [3.2 消费者投影裁剪与切分维度](#32-消费者投影裁剪与切分维度)
  - [3.3 增量更新：Delta 三态](#33-增量更新delta-三态)
- [4. 状态融合（Fusion）](#4-状态融合fusion)
  - [4.1 概念身份归并：双闸门与可回滚](#41-概念身份归并双闸门与可回滚)
  - [4.2 多源真值发现：权重公式与接线](#42-多源真值发现权重公式与接线)
  - [4.3 冲突信号处理与元认知校准](#43-冲突信号处理与元认知校准)
- [5. 诊断层：`profile-state-review`](#5-诊断层profile-state-review)
  - [5.1 定位与触发](#51-定位与触发)
  - [5.2 输入与输出契约](#52-输入与输出契约)
  - [5.3 Prompt 护栏与存储契约](#53-prompt-护栏与存储契约)
  - [5.4 洞察生命周期](#54-洞察生命周期)
- [6. 掌握度信念与校准闭环（可配置 BKT）](#6-掌握度信念与校准闭环可配置-bkt)
  - [6.1 可配置 BKT 更新公式与观测映射](#61-可配置-bkt-更新公式与观测映射)
  - [6.2 参数表、约束与纯 LLM 权衡](#62-参数表约束与纯-llm-权衡)
  - [6.3 洞察校准闭环（`insight-records`）](#63-洞察校准闭环insight-records)
  - [6.4 闭环消费与投影数据模型汇总](#64-闭环消费与投影数据模型汇总)
- [7. 评估、独立传感器与难度裁决](#7-评估独立传感器与难度裁决)
  - [7.1 掌握度判据分层](#71-掌握度判据分层)
  - [7.2 代码裁决检查点与独立成功率带](#72-代码裁决检查点与独立成功率带)
  - [7.3 独立锚题探针与延迟锚题](#73-独立锚题探针与延迟锚题)
  - [7.4 难度双向带与 `D_floor` 保底](#74-难度双向带与-d_floor-保底)
  - [7.5 观察非因果与控制边界](#75-观察非因果与控制边界)
- [8. 字段血缘、风险护栏与已知边界](#8-字段血缘风险护栏与已知边界)
  - [8.1 与字段数据旅程（逻辑图）的关系](#81-与字段数据旅程逻辑图的关系)
  - [8.2 风险与护栏](#82-风险与护栏)
  - [8.3 已知边界与未做事项](#83-已知边界与未做事项)
- [9. 代码索引与参考](#9-代码索引与参考)
  - [9.1 代码索引](#91-代码索引)
  - [9.2 学术参考](#92-学术参考)

---

## 1. 学习者模型维度：通用 vs 特异

### 1.1 通用维度

「通用」的判据：**换一个学习产品仍然需要，且不依赖本项目的教学理念**。下表右列只列出**真实接线**的代码落点。

| 通用维度 | 为什么通用（学习支持服务视角） | 本项目实现 | 代码落点 |
|---|---|---|---|
| **认知 / 知识状态** | 决定「教什么、补什么」：已掌握 / 脆弱 / 前置缺口 | 已实现 | `LearnerKnowledgeMemoryService.ts`（`globalSignals`）/ `memory_traces`（`schema.prisma`，`@@unique([userId, conceptKey])`）/ `concept-belief.service.ts` BKT |
| **元认知** | 自评准不准决定「要不要给校准反馈」；SRL 阶段决定支架 | 部分（自评准确度有；SRL 阶段未建模） | `calibration.service.ts` `computeCalibrationBias`；`types.ts` `selfAssessmentAccuracy` |
| **情感 / 动机** | 疲劳、焦虑、动机决定「还能不能上强度」 | 部分（疲劳 / 情绪有，SDT 三需求 / 成长型思维缺） | `learning-state.service.ts` LSS/LF；`types.ts` `EmotionalProfile`；缺口见 `EDUCATIONAL_THEORY_MAP.md`（归属感缺失） |
| **行为** | 节奏、求助、坚持度影响交互设计 | 部分（有字段，部分为默认值） | `types.ts` `BehavioralBaseline`（`frustrationTolerance` 与 `BehavioralBaseline` 目前为静态默认值） |
| **社会 / 归属** | 同伴与归属感影响坚持 | 未建模 | `EDUCATIONAL_THEORY_MAP.md`：归属缺失，「peer 是教学功能非关系」 |
| **时间尺度隔离**（短期状态 vs 长期特质） | 否则「今天很累」会被写进「这个人很懒」 | 已实现（显式分层） | 长期：`LearnerProfileService.ts` `getProfile`；短期：`LearnerSnapshotService.ts` `getSnapshot` 的 `dynamicState`；课内：`deriveLearningControlState`（`LearnerSnapshotService.ts`） |
| **证据 / 来源可追溯**（provenance） | 不同来源可靠性差异极大，融合前必须知道来源 | 已实现（`evidenceType` + `confidence`） | `learner_evidence`（`schema.prisma`，`evidenceKey` / `evidenceType` / `confidence`）；`confidence` 按来源赋权（code 0.95 / model-reference 0.6，`teaching-checkpoint.ts`） |
| **学习者可见 / 可控（OLM）** | 「开放学习者模型」要求学习者能看 / 纠自己的模型 | 未实现 | 无 OLM 自述仲裁；不在当前定位范围 |
| **量表 / 标准化测量**（Paas / NASA-TLX 等） | 让自评可与系统观测对照 | 未实现 | 不引入标准化量表或独立贝叶斯量表融合 |

> **维度建模判别口径**：
> 1. 是否**进入决策回路**（能改变难度 / 排程 / 支架）？只展示不进回路的维度优先级低。
> 2. 是否具备**零成本证据来源**（既有事件 / 字段可推），还是需要新基建（量表、训练模型、向量库）？后者在零训练 / 轻基建定位下不引入。

### 1.2 本项目特异维度

「特异」指**与本项目教学理念或工程约束强绑定**，换产品未必需要的维度。

| 特异维度 | 为什么特异 | 代码落点 |
|---|---|---|
| **「真实问题澄清」起点** | 命题是「学习始于对真实问题的澄清，而非选课」；画像从 goal 对话抽取，而不是先修课程 / 测评 | `goal_conversations`（`schema.prisma`）；`LearnerModelProfile` 的 `narrativeInsights`（`types.ts`） |
| **运动科学负荷隐喻 LSS/KTL/LF/LSB** | 用负荷 / 疲劳 / 平衡标度驱动课堂，是产品私有的工程启发式口径 | `learning-load.pmc.ts`（PMC/TSB 日负荷 EWMA，权威时钟）；`learning-load-verdict.ts`（相对量判据 `form` / `acwr`） |
| **预测校准闭环** | 不信 LLM 自报置信度，用「预测 vs 实际命中率」替代 | `prediction_records`（`schema.prisma`）；`PredictionCalibrationService.ts` |
| **记忆与画像分层**（用户级跨路径记忆 vs 路径级概念隔离） | 刻意让「遗忘不分路径」，但「知识结构分路径」，避免跨路径污染 | `ConceptConsolidatorService.ts`（分层边界）；`memory_traces` 无 `pathId` 唯一约束、`conceptLedger` 按 path 隔离 |
| **教学提示层 + 任务级难度裁决** | `taskDifficulty` 由代码判定后整体注入课堂 prompt，不让模型自行揣测难度 | `LearnerProjectionService.ts` `toTeachingProjection`；`TeachingContextBuilder.ts` |
| **真实 / 虚拟同表按 `userId` 隔离** | 虚拟学习者实验室是核心验证手段，必须与真实链路同构 | `schema.prisma`（真实与虚拟学习者共享业务表，按 `userId` 隔离） |
| **纯函数 + LLM、零训练 / 零新基建** | 无向量库 / 无本地小模型；LLM 只出观测，数值由代码公式给 | `EDUCATIONAL_THEORY_MAP.md`；`concept-load.service.ts`（LLM 出观测 + 代码算数值）；`concept-belief.service.ts`（不训练模型） |

### 1.3 已实现与未实现边界

- **已实现（进决策回路）**：认知 / 知识状态、元认知（自评准确度）、情感（疲劳 / 情绪）、行为（部分）、时间尺度隔离、证据来源，以及全部特异维度中的负荷标度 / 预测校准 / 记忆分层 / 难度裁决。
- **未实现（明确不做或待场景）**：SDT 归属感 / 成长型思维、OLM 自述仲裁与「自述覆盖推断」、标准化量表与贝叶斯融合、动机 / 情感进**升档**回路（软传感器结构上无升档路径，`TaskDifficultyAdjustmentService.ts`）。
- **半成品 / 死字段**：`frustrationTolerance` 为静态默认值；`BehavioralBaseline` 为 `BehavioralBaseline | null`（无观测时返回 `null`，不再回落静态默认）；`narrativeInsights` 的若干字段为 LLM 文本，未进入任何确定性判定。

---

## 2. 三层职责与调控分工

### 2.1 状态层、诊断层与呈现层

学习者画像与状态演进由三层组成：

| 层 | 回答的问题 | 承担者 | 是否 LLM |
|---|---|---|---|
| **状态层（facts）** | 在哪 / 掌握多少 / 风险几档 | 确定性聚合 + 可配置 BKT 信念更新 | 否 |
| **诊断层（why / what next）** | 为什么卡：前置缺口？疲劳？动机？粒度？ | `profile-state-review` skill（事件驱动，输入裁剪投影，输出可证伪洞察并回写） | 是 |
| **呈现层（wording）** | 怎么说给用户 | `profile-adaptive-copy`（消费洞察与裁剪投影，只上屏不回写） | 是 |

### 2.2 总纪律：LLM 出观测/建议，代码裁决

项目工程硬约束：**LLM 只出观测 / 建议，档位 / 排序 / 状态由代码裁决**。

- **LLM 侧**：产出**可证伪建议或观测**（如「这两个概念是同一个」、「该概念当前观测为掌握 / 未掌握」、「这个概念的难度档是 high」）。
- **代码侧**：负责**闸门校验、数值公式计算、落库与回滚**；模型不得自报掌握度数值或准确率（`concept-load.service.ts`、`concept-belief.service.ts`）。
- **设计取舍**：
  - **不训练模型**：掌握度采用「LLM 观测 + 可配置 BKT 公式」，参数手填 / 分档 / 离线网格校准，不做 EM 拟合。
  - **LLM 不自报掌握度置信度**：数值信念由公式给出，LLM 只给观测与归因；命中率必须带样本数 `n`，`n < 5` 不展示置信度。
  - **可证伪 + 证据引用**：每条洞察必须引用输入中存在的证据 ID，否则丢弃。
  - **有界上下文**：喂给 LLM 的永远是裁剪后的投影，而非原始快照或整条路径。
  - **幂等 + 版本化**：洞察按 hash 去重，带 `promptVersion / model / generatedAt`。

### 2.3 LLM 参与环节与整体数据流

| 环节 | LLM | 产物 / 去向 |
|---|---|---|
| `skills/profile-lesson-enrich/` | 是 | `conceptLedger / recurringConfusions / reusable·blockedFoundations / transferSignals` → `learner_evidence`（`session-knowledge-distilled`）→ 回读进 `knowledgeMemory.globalBackground` |
| `skills/teaching-turn/`（`analysis.misconceptions`） | 是 | → `services/learner/misconception-ledger.service.ts`（`suspected → confirmed → addressed`）→ 回注教学 |
| `skills/profile-learning-predict/` | 是 | `stallRisk / tone / depth` → `prediction_records` → `PredictionCalibrationService` 校准 |
| `skills/v4-aux-skills/`（`profile-state-review` handler） | 是 | 诊断洞察 + `conceptAssessments` + `falsifiableClaims` → `learner_projections`（`review` / `beliefs` / `insight-records`） |
| `skills/profile-adaptive-copy/` | 是 | dashboard / learning-state 评审**文案**（只上屏，不回写） |
| `dynamicState`（lss/ktl/lf/lsb）、`learningControlState`、`replanSignal`、`LearnerStateSummary`、`taskMastery / conceptStates` | 否 | `LearnerSnapshotService.ts`、`LearnerKnowledgeMemoryService.ts` 阈值 / 权重确定性计算 |

整体数据流架构：

```text
确定性事实：subtasks / teaching_sessions / learning_metrics / learner_evidence / misconception_ledger
        │
        ▼
LearnerSnapshotService → LearnerSnapshot
        │
        ├─ LearnerProjectionService
        │      ├─ toTeachingProjection
        │      ├─ toReplanProjection
        │      ├─ toReviewProjection（给诊断层）
        │      ├─ toPlanningProjection（给新建路径难度校准）
        │      └─ toGuidanceProjection（给呈现层）
        │
        ├─[LLM] profile-state-review ──► learner_projections/scope=review（洞察，回写）
        │                             └─► learner_projections/scope=beliefs（BKT 信念）
        │
        ├─[代码] BKT 更新（多源真值融合 → 信念）──► learner_projections/scope=beliefs
        │
        └─[校准] learner_projections/scope=insight-records（可证伪断言 → 命中率）
                 │
                 ▼
   dashboard / learning-state 呈现（读 insights）
   TeachingContextBuilder（注入 top-N active insights）
   replan（rationale 引用 insights）
```

---

## 3. 状态分层、聚合与投影拆分

### 3.1 六层数据架构与 PMC/TSB 负荷时钟

学习者状态自底向上由六层构成：

```text
① 只追加事件层   domain_event_outbox / domain_event_inbox（schema.prisma）
                 └─ LearnerEvidenceProjector.ts handle()：事件 → learner_evidence + 投影计数
② 证据台账层     learner_evidence（schema.prisma）：append-only 事实流
                 evidenceKey / evidenceType / confidence / pathId / taskId / sessionId
③ 派生投影层     learner_projections（schema.prisma）：按 (projectionKey) 幂等的 JSON blob
                 scope 示例：events / beliefs / review / concept-consolidation / concept-load / insight-records
④ 概念物化层     memory_traces（schema.prisma）：(userId × conceptKey) 唯一一行
                 masteryScore / FSRS(state, difficulty, stability) / dueAt / ktMasteryEma
⑤ 会话/路径指标   learning_metrics（schema.prisma）：LSS/KTL/LF/LSB 的时序落点
⑥ 统一快照       LearnerSnapshotService.ts getSnapshot() → LearnerSnapshot
                 缓存回写：LearnerSnapshotRefreshService.ts refresh()
```

**关键机制**：

- **可重建投影**：② `learner_evidence` 是只追加的事实源（`LearnerEvidenceProjector.ts`）；③ `learner_projections` 与 ④ `memory_traces` 均为可重建的派生投影。
- **PMC/TSB 日负荷 EWMA（权威时钟）**：⑤ 的 LSS / KTL / LF / LSB 完全由确定性 EWMA 计算，非 LLM 产出。负荷时钟为**按天**的日负荷 EWMA：当日负荷 = 该日各节课 `lss` 之和，空闲日以 `0` 参与（自然回落）；半衰期 **KTL λ = 0.95（≈ 13.5 天）**、**LF λ = 0.70（≈ 1.9 天）**（`learning-load.pmc.ts`）；读取侧无独立的跨日自然衰减（两套时钟合一）。机制判据使用**相对量**：`form = ktl − lf`、`acwr = lf / ktl`（单一真理源 `learning-load-verdict.ts`）。
- **FSRS 概念物化**：④ `memory_traces` 为概念级物化聚合，复习 / 温故结果经 FSRS 更新后落到该行（`fsrs.ts` 的 `fsrsSchedule`、`fsrsRetrievability`）。
- **无 per-skill 长期状态表**：长期学习状态的聚合键是 `conceptKey`（概念），而非 skill。skill 维度仅出现在证据的 `evidenceType`（如 `checkpoint:result`、`task:difficulty:adjustment`）与 `prompt_call_logs` 运行时统计中，以保证教的内容跨 skill 复用。

### 3.2 消费者投影裁剪与切分维度

同一份 `LearnerSnapshot` 由 `LearnerProjectionService.ts` 按消费者拆分为专用投影，避免大对象造成上下文膨胀：

| 投影方法 | 消费者 | 关键裁剪与用途 |
|---|---|---|
| `toTeachingProjection` | 教学回合（`TeachingContextBuilder.ts`） | 裁剪稳定画像、实时状态、路径位置、相关概念与 `taskDifficulty` 注入 |
| `toReplanProjection` | 路径重排（`teaching-session-end.ts`、`path-replan.service.ts`） | 供 milestone / path replan 消费的结构化风险与证据 |
| `toReviewProjection` | 状态评审诊断层（`profile-state-review`） | 只带 §5.2 digest（目标 ≤ ~2k token）；丢弃 `knowledgeMemory.currentPath.taskMastery / conceptStates` 全量 |
| `toPlanningProjection` | 新建路径难度校准（`path-generation.core.ts`） | 注入跨路径学习背景；冷启动无历史时返回 `null` |
| `toGuidanceProjection` | dashboard / learning-state 文案（`profile-adaptive-copy`） | 只带 state 摘要 + 当前任务 + top 概念；**丢弃 `learning_paths.aiPromptTemplate`（单字段 ~12.5 万字符 / ~10.9 万 token）与完整 `knowledgeMemory`** |

> 如需进一步压缩诊断与引导侧上下文，可继续收敛 `profile.narrativeInsights`、`wrapup` 与 `path.description / subject / replanReason`。

**其它切分维度**：

- **按 learner**：所有层均按 `userId` 切分；虚拟与真实学习者同表隔离（`schema.prisma`）。
- **按 concept**：`memory_traces` 唯一键 `(userId, conceptKey)`；`learner_projections` 的 `beliefs` 按 `userId:pathId` 分片（`concept-belief.service.ts` `beliefProjectionKey`）。
- **按 path**：概念 / 结构层 path 内隔离，记忆层跨 path（`ConceptConsolidatorService.ts`，作用域详见 `LEARNER_MODEL_ARCHITECTURE.md` §8）。
- **按 session / task**：`learner_evidence` 保留 `sessionId / taskId` 外键；`learning_metrics` 可落到 task。
- **按 scope**：快照 `scope` 支持 `global | path | teaching`（`LearnerSnapshotService.ts`）；`deriveLearningControlState` 用**路径级** `lessonMetrics` 判单课难易、用**全局**判节奏。

### 3.3 增量更新：Delta 三态

- **三态语义**：**缺席 = 不变，`null` = 清空，输出 = 覆盖**（对象深合并、数组替换）。
- **实现与启用范围**：`skills/goal-conversation/delta-merge.ts`，当前在 `goal-conversation` 启用（`prompts/core/goal-conversation.yaml` 配置 `deltaOutput: true`）；其余 skill 仍为整包输出（`deltaOutput: false`）。
- **防漏报守卫**：`goal-conversation` 在 Delta 模式下将 `state` 缺席视为合法并回填上一轮（`skills/goal-conversation/structured-validator.ts`、`skills/goal-conversation/index.ts`）。

---

## 4. 状态融合（Fusion）

### 4.1 概念身份归并：双闸门与可回滚

由于 `conceptKey` 来自 LLM 自由文本，同一概念存在多种表述。`ConceptConsolidatorService.ts` 实现**「LLM 出建议 + 代码执行 + 按次留档 + 可回滚」**的归并链路：

| 环节 | 机制 | 代码 |
|---|---|---|
| 候选投影 | 用户级跨 path 活跃概念，只带名字 / 次数，**不带掌握度数值**（防止 LLM 编造数字） | `ConceptConsolidatorService.buildProjection` |
| LLM 建议 | `concept-consolidator` skill 输出 `canonical / aliases / confidence / rationale` | `callSkill` |
| **越界校验** | `canonical / alias` 必须来自候选集，否则丢弃 | `ConceptConsolidatorService.ts` |
| **把握度闸门** | `confidence ≥ 0.8` 才进入 `merges`，否则降级为 `ambiguous` | `MIN_CONFIDENCE` |
| **词面闸门** | 词面相似度 `≥ 0.5` 才允许自动执行 | `MIN_LEXICAL_SIMILARITY` |
| **默认观察** | 默认 `mode: 'observe'`，不改写数据；`apply` 才执行且仅执行 `autoApplicable` | `ConceptConsolidatorService.ts` |
| **字段并合规则** | `dueAt` 取最早、`mastery` 取最高、`ktMasteryEma` 按观测加权、FSRS 取最稳固那条 | `buildMergedFields` |
| **按次凭据 + 回滚** | 每次执行写 `learner_evidence`（`evidenceType='concept:merge:applied'`），存胜出者整行 + 被删行整行；凭据落库失败**当场撤销**改动 | `recordMerge` / `rollbackMerge` |
| 节流 | 相同候选指纹 12h 内不重复调用 LLM | `ConceptConsolidatorService.ts` |

**同词异义冲突处理**：候选集附带 `pathTitles`（归属路径），跨 path 视为风险信号（`ConceptConsolidatorService.attachOriginPaths`）；不确定建议落入 `ambiguous` 挂起，不强行合并。

### 4.2 多源真值发现：权重公式与接线

`backend/src/services/learner/truth-discovery.ts` 是多源加权融合的纯函数算法（无 IO、确定性）：

- **来源权重**（`DEFAULT_SOURCE_WEIGHTS`）：
  $$\text{code\_judged}\ (0.95) > \text{structured\_choice}\ (0.75) > \text{llm\_inference}\ (0.50) > \text{self\_report}\ (0.20)$$
- **融合值与分歧度**（`discoverTruth`）：
  $$\hat{v} = \frac{\sum_i w_i v_i}{\sum_i w_i}, \qquad \text{disagreement} = \sqrt{\frac{\sum_i w_i (v_i - \hat{v})^2}{\sum_i w_i}}$$
- **元认知校准函数**：`metacognitiveCalibration(self, truth)` 输出带符号 `gap` 与 `bias`（`overconfident / accurate / underconfident`）。
- **核心原则**：按权重软加权融合（代码裁决 `0.95`、自评 `0.20`），**不做硬覆盖（「一票否决」）**——多条自评累积权重仍可能拉低融合值。

**接线现状**：
- 生产消费适配层为 `concept-truth-fusion.ts`（`adjudicateConceptTruth`），将多源主张整理为 `TruthClaim` 后调用 `discoverTruth`。
- **已接线**：`LearnerStateReviewService.ts` 将 `conceptAssessments`（LLM 诊断）与锚题代码裁决 `anchor:result` 转为 `TruthClaim`，经 `adjudicateConceptTruth` 融合后再交由 `concept-belief.applyObservations` 落 BKT 状态。
- **未接线**：分歧度 `disagreement` 过高时的自动降权与触发重测。

### 4.3 冲突信号处理与元认知校准

| 冲突场景 | 处理策略 | 代码落点 |
|---|---|---|
| 两来源对「是否掌握」不一致 | 多源加权融合、代码裁决权重最高（已接线：`adjudicateConceptTruth` → BKT）；高分歧度自动降权 / 重测未接线 | `concept-truth-fusion.ts`；`truth-discovery.ts` |
| 概念归并「像又不像」 | 把握度 / 词面双闸门 + `ambiguous` 挂起 | `ConceptConsolidatorService.ts` |
| 掌握信念与状态冲突 | BKT 信念只做**有界判定**（`belief-divergence` 建议重学），**不驱动间隔 / 难度** | `concept-belief.service.ts` |
| 锚题证伪既有信念 | 只标 `false_mastery` / `false_struggle`，**绝不静默改写**掌握度 / 难度 / BKT | `anchor-probe.ts`；`teaching-checkpoint.ts`（`recordAnchorProbeResult`） |
| 成功率带只认独立来源 | 只采 `judgedBy='code'`，排除 `model-reference` 与简答 | `independent-success-band.service.ts` |
| 知识类信号 vs 负荷类信号 | 知识类**只挡升档**、不降档；负荷类才降档 | `TaskDifficultyAdjustmentService.ts` |
| 写覆盖与可追溯性 | 概念归并可回滚；状态投影幂等；`learner_evidence` 只追加 | `ConceptConsolidatorService.ts`；`LearnerEvidenceProjector.ts` |

**线上元认知校准**：当前在运行中已接线的校准逻辑是 `calibration.service.ts` `computeCalibrationBias`——使用 `memory_traces` 的 `masteryScore`（系统评估）对比 FSRS `stability / difficulty`（复习实际表现），样本数 `< 5` 回退为 `accurate`，再将 `overconfident / underconfident` 写回画像（而非使用 `truth-discovery` 的 `selfValue` 路径）。

---

## 5. 诊断层：`profile-state-review`

### 5.1 定位与触发

- **定位**：遵循 v4 Skill 机制（`prompts/core/profile-state-review.yaml` + `skills/v4-aux-skills/` + `executeSkill` + ACTIVE prompt 编译同步 + 遥测），由 `LearnerStateReviewService.ts` 编排调用。
- **触发条件**（事件驱动）：
  - `lesson:completed`、`task:completed`（分别见 `teaching-session-end.ts`、`task-completion.service.ts`）；学习路径作业与后续作业也会调用刷新（`bootstrap/learning-path-job-dependencies.ts`、`bootstrap/followup-job-actions.ts`）。`review:completed` 目前只走 `ReviewCompletedConsumer` 写证据/痕迹并刷新快照，不触发状态评审。
  - 手动重算 `POST /api/admin/profile-learner-models/:userId/recompute` 只调用 `learnerSnapshotRefreshService.refresh`，**不触发** `profile-state-review`。
  - **幂等节流**：同一 `(userId, pathId, inputFingerprint)` 命中缓存或已存在洞察则跳过。

### 5.2 输入与输出契约

#### 输入契约（`ReviewProjection` 裁剪产物，传给技能的实际 4 个键）

```ts
interface LearnerStateReviewInput {
  learnerDigest: ReviewProjection['learnerDigest']
  knowledgeDigest: ReviewProjection['knowledgeDigest'] // 含 currentPath，无独立 pathDigest
  recentEvidence: Array<{ id: string; signal: string; concepts: string[]; at: string }>
  priorInsights: Array<{ id: string; claim: string; evidenceRefs: string[] }>
}
```

> 每个 `recentEvidence.id` 为稳定引用锚点，输出的每条洞察都必须引用其中的 ID。`reviewVersion: 1` 由服务层在落库 payload 时包装。

#### 输出契约（严格 JSON）

```ts
interface LearnerStateReviewOutput {
  insights: Array<{
    type: 'prerequisite_gap' | 'misconception' | 'fatigue' | 'motivation' | 'granularity' | 'strategy_fit'
    claim: string
    evidenceRefs: string[]                 // 必须来自输入中的 evidence id
    confidence: number                     // 0-1，LLM 自评仅作排序，非准确率
    action: string                         // 建议动作（给教学/展示）
  }>
  conceptAssessments: Array<{
    conceptKey: string
    observed: 'mastered' | 'not'           // BKT 观测（见 §6.1）
    masteryBand: 'low' | 'medium' | 'high' // 粗档，仅展示用
    rationale: string
    evidenceRefs: string[]
  }>
  falsifiableClaims: Array<{
    claim: string
    checkOn: 'next_lesson' | 'next_task' | 'next_review'
    expect: string
  }>
  narrative: string                        // 1-2 句人话总结（LBM 式）
}
```

### 5.3 Prompt 护栏与存储契约

#### Prompt 护栏（写进 `core.yaml`）

1. 只依据输入证据；**每条 `insight` 必须引用 `evidenceRefs`**；证据不足则少输出，禁止编造。
2. 掌握度只给 `low / medium / high` 与 `observed: mastered | not`，**不报精确数值**。
3. 区分「观察」与「假设」；不确定的进 `falsifiableClaims`，并给出可检验的 `expect`。
4. 输出仅 JSON，无 markdown 围栏、无解释文本；低温、必要时使用 reasoning tier。
5. 对输入中的 `priorInsights` 显式延续或推翻，不重复造新条目。

#### 存储契约：`learner_projections`（`scope="review"`）

```ts
interface LearnerReviewProjectionPayload {
  id: string
  userId: string
  pathId?: string | null
  generatedAt: string
  schemaVersion: 'profile-state-review-v1'
  reviewVersion: number
  generatedAt: string
  pathId: string | null
  source: 'rules' | 'model'
  inputFingerprint: string                    // 幂等锚
  projection: ReviewProjection
  summary: string
  insights: LearnerStateReviewInsight[]
  diagnosis: LearnerStateReviewOutput
  beliefs: Record<string, ConceptBeliefEntry>
  calibration: unknown
  claimCalibration: unknown
  truthDiscovery: unknown
  evidenceMode?: string
  evidenceDigest?: unknown
  evidenceUnavailable?: boolean
}
```

### 5.4 洞察生命周期

不新增独立状态机或 `hypothesisHash`：每次评审以**全量替换快照**写入，读侧仅取最近一次 `diagnosis.insights` 并过滤掉 `insight-calibration` 中 `outcome === 'miss'` 的 claim（`LearnerStateReviewService.ts`；`insight-calibration.service.ts` 按 `claim` 归一去重）。

---

## 6. 掌握度信念与校准闭环（可配置 BKT）

### 6.1 可配置 BKT 更新公式与观测映射

#### 更新公式（纯代码算术）

```text
观测「对」：P(L|对) = P(L)·(1−pS) / [P(L)·(1−pS) + (1−P(L))·pG]
观测「错」：P(L|错) = P(L)·pS     / [P(L)·pS     + (1−P(L))·(1−pG)]
传播：     P(L')  = P(L|obs) + (1−P(L|obs))·pT
初始：     P(L0)
```

> 无观测时**只做传播**（`P(L') = P(L) + (1−P(L))·pT`），不凭空改写。

#### 观测映射

| 来源（现行接线） | 粒度 | 映射 |
|---|---|---|
| legacy 模式：`LearnerStateReviewService`（`conceptAssessments` + `anchor:result` 经 `adjudicateConceptTruth` 融合） | 概念 | 唯一主入口（`conceptBeliefService.applyObservations`） |
| `evidenceV2` 模式：`transfer-evidence-bkt.ts` 消费 `transfer:evidence` | 概念 | 独立账本重放通道（启用 `evidenceV2` 时） |

> `review:completed`、`misconception_ledger addressed`、`subtasks.status=completed`、`teaching_sessions.knowledgeState.status` 当前**未接入** BKT 观测写入。

### 6.2 参数表、约束与纯 LLM 权衡

#### 默认参数与分档表（零训练）

| 参数 | 含义 | 默认值 | 来源 |
|---|---|---|---|
| `p(L0)` | 初始已掌握先验 | `0.30` | 默认表；LLM 建概念时给「先验难度」分档 |
| `p(T)` | 学习率（一次机会后掌握） | `0.15` | 默认；按概念类型分档 |
| `p(G)` | 猜对率（未掌握却对） | `0.25` | 由「可猜性」派生（选择题高、开放任务低） |
| `p(S)` | 失误率（掌握却错） | `0.10` | 默认；行为派生（看提示 / 时间过短上调） |

分档参考：

| 概念难度 | `p(L0)` | `p(T)` | `p(G)` | `p(S)` |
|---|---|---|---|---|
| 易 | 0.40 | 0.20 | 0.15 | 0.08 |
| 中 | 0.30 | 0.15 | 0.25 | 0.10 |
| 难 | 0.20 | 0.10 | 0.25 | 0.10 |

**约束与边界**：
- 参数以配置常量表形式落库 / 展示（不训练模型），经 `validateBktParams` 做经典约束校验（`concept-belief.service.ts`）。
- BKT 参数为未拟合先验，**仅用于有界判定**（如 `belief-divergence` 建议重学），**不直接驱动复习间隔或任务难度**。

**与纯 LLM 的权衡**：纯 LLM 实现最轻，但同输入不可复现、成本高且易漂移；可配置 BKT 仅增加一组公式与常量表，即可换取时序一致、可复现、低成本且无幻觉漂移，默认走 BKT，长期无观测时退化为 LLM 粗档直出。

### 6.3 洞察校准闭环（`insight-records`）

洞察中的可证伪断言写入 `learner_projections`（`scope="insight-records"`）：

```ts
interface InsightCalibrationPayload {
  schemaVersion: string
  generatedAt: string
  pathId: string | null
  records: Array<{
    insightType: string
    conceptKeys: string[]
    claim: string
    checkOn: 'next_lesson' | 'next_task' | 'next_review'
    expect: string
    outcome: 'pending' | 'hit' | 'miss' | 'unknown'
    checkedAt?: string | null
  }>
}
```

- **命中率计算**：`hitRate = hits / (hits + misses)`；`reliability = null` 当 `n < 5`。
- **离线参数校准**：用累积命中率通过离线小脚本对 `p(T) / p(G) / p(S)` 做网格校准（仅调标量常量，不训练模型）。
- **展示纪律**：`n < 5` 不展示置信度；校准桶须满足单调性（风险越高实际越难），非单调即视为评审失效信号。

### 6.4 闭环消费与投影数据模型汇总

| 消费者 | 消费方式 |
|---|---|
| `DashboardGuidanceSnapshotService` / `LearningStateGuidanceService` | `profile-adaptive-copy` 读取 `learner_projections`（`scope=review`）+ `toGuidanceProjection`，不再读取原始快照 |
| `TeachingContextBuilder` | 注入有界 top-N `active` insights（建议 ≤ 3）至教学场景 |
| `replan` | `replanSignal.rationale` 使用确定性中文文案模板（当前不读 `LearnerStateReviewService` 洞察） |
| Admin（`LearnerEvidenceTab.vue`） | 在「预测校准」卡展示聚合指标「建议归因命中率」（`hits / n`，`n < 5` 显示「样本不足」），不逐条展示洞察明细 |

**投影数据模型汇总**（均复用 `learner_projections` / `prediction_records` 落库模式）：
- `learner_projections`（`scope="review"`）：最新评审快照（§5.3）。
- `learner_projections`（`scope="beliefs"`）：`userId + conceptKey → { pKnowL, observations, tier, ... }`。
- `learner_projections`（`scope="insight-records"`）：可证伪断言与实证命中率（§6.3）。

---

## 7. 评估、独立传感器与难度裁决

### 7.1 掌握度判据分层

当前「学会了吗」的判据分为五层：

1. **过程层**：LSS / KTL / LF / LSB + 理解度 / 负荷（`learning-state.service.ts`）。
2. **记忆层**：`memory_traces` 的 `masteryScore` + FSRS 状态；默认目标保留率 `0.9`（`fsrs.ts`），到期时间 = `lastReview + stability` 天。
3. **结果层（最小）**：**保持率 × 间隔**曲线（`memory/retention-curve.ts` `buildRetentionCurve`），按 `elapsedDays` 分桶统计既有复习检索成功率，不新增额外测验。
4. **独立层**：代码裁决检查点 + 独立锚题探针（见 §7.2、§7.3）。
5. **未得**：标准参照后测、延迟后测与迁移测；多数路径上掌握判定仍依赖 LLM 自述。

### 7.2 代码裁决检查点与独立成功率带

- **检查点裁决**（`teaching-checkpoint.ts` `judgeCheckpointAnswer` / `resolveCheckpointJudgement`）：选择题按选项集合精确判定（`judgedBy='code'`）；简答自 2026-12-07 起停用字面要点匹配，交 rubric 模型复核（`judgedBy='model-rubric'`）；复核缺席时退回模型派生（`model-reference`）。
- **落库与反作弊**：结果落 `learner_evidence`（`evidenceType='checkpoint:result'`），置信度 `code = 0.95` / `model-rubric = 0.85` / `model-reference = 0.6`。`checkpointForMessageResult` 严格剥离 `correctOptionIds / expectedKeywords`，**答案键绝不下发客户端**。
- **独立成功率带**（`independent-success-band.service.ts`）：目标带 **`0.80 – 0.90`**、最小样本 **`6`**、回看窗口 **`14` 天**；低于下沿降档、高于上沿升档、带内或样本不足 `hold`（`evaluateSuccessBand`）。只认 `judgedBy='code'` 且**排除 `short_answer`**（简答现走 `model-rubric`，仍不进入以代码可复算为准的成功率带）。
- **接线**：`TeachingContextBuilder.ts` 读取 `resolveSuccessBandVerdict` 后传给 `decideTaskDifficulty`。

### 7.3 独立锚题探针与延迟锚题

目的：打破「教它的课也测它」的自证回路（`anchor-probe.ts`）。

**三条纪律**：
1. **代码裁决**：探针只认 `judgedBy='code'`。
2. **只标记、不改写**：`evaluateAnchorProbeOutcome` 只产出 `falsified` + `signal`（`false_mastery` / `false_struggle`），**绝不静默改写** `masteryScore` / 信念 / 难度。
3. **不与检查点抢采样**：存在未完成检查点时一律不投放。

**排期与目标选择**：
- 排期闸门 `shouldRunAnchorProbe`：**72h** 最小间隔、最少 **6** 教学轮、自上次证伪连续 **3** 个探针则退避。
- 目标选择 `selectAnchorCandidates`：只选 `mastered / struggling`（`learning` 形不成可证伪预期），假掌握优先于假挣扎，`limit ≤ 3`。
- **延迟锚题复测**：`selectDelayedAnchorCandidates`（默认延后 `ANCHOR_PROBE_DEFAULT_DELAYED_DAYS = 7` 天，可通过环境变量 `TEACHING_DELAYED_ANCHOR_DAYS` 覆盖）对已掌握 / 已完成概念做保持率复测；在 `resolveAnchorProbeTarget` 中列为**第一优先**。
- **接线**：`resolveAnchorProbeTarget` 与 `recordAnchorProbeResult`（`teaching-checkpoint.ts`，幂等落 `anchor:result`，`falsified` 仅打 warn）均由 `teaching-turn-engine.ts` 调用。`anchor:result` 证据经 `LearnerStateReviewService`（多源真值融合 `code 0.95 > llm 0.50`）**间接**回流 BKT 与 `relearnSuggestions`。

### 7.4 难度双向带与 `D_floor` 保底

`TaskDifficultyAdjustmentService.ts` `decideTaskDifficulty` 为纯函数（不 inline await LLM）：

- **基线确定**（`resolveBaselineLevel`）：优先取 `cognitiveLoad`（低 / 中 / 高 → `3 / 5 / 7`）或 `cognitiveLevel`（认知层级 → `3–8`），均缺省时取 `5`，基线不随 LLM 措辞漂移。
- **降档理由（负荷类 + 成功率带）**：`lesson_stress_high / path_load_unbalanced / fatigue_high / global_imbalance / frustration_streak` 与 `success_rate_below_band` 参与 delta，**合计最多 `−1`**（多条不叠加，与 `D_FLOOR_MAX_DROP = 1` 口径一致）。
- **知识类理由只挡升档、不降档**：`fragile / struggling / prerequisite_gaps` 不触发降档，避免学习新内容期间理由恒大于 0 导致纯阻尼陷阱。
- **升档条件**：当调用方传入 `successBand` 时（生产课堂必传，读取失败 fail-closed 给 `hold`），升档**只认 `bandAction === 'upgrade'`** 且仍受连续受挫（`frustrationActive`）拦截，**不会回落到 `canIncrease`**；仅未传入 `successBand` 时才走 `canIncrease`（无负荷类理由 + 知识类理由仅高严重度否决 + `challengeLevelCap='high'` + 上节课 `LSS ≤ 4`）。
- **`D_floor` 最小挑战保底**（`resolveDifficultyFloor`）：防止低难度自我实现预言——降档最多低于基线 **1 档** 且绝对值 **`≥ 3`**。
- **软传感只降不升**：连续受挫 `≥ 2` 轮只降档 / 挡升档，结构上无法进入 `canIncrease`。
- **留痕**：`TaskDifficultyAdjustmentLedger.ts` 落库 `task:difficulty:adjustment`。

### 7.5 观察非因果与控制边界

1. **观察性保持率曲线不是因果**：概念在何时被回顾由调度器（按稳定性 / 到期）与配额决定，与概念难度和掌握度强相关，不能将「间隔越长成功率越低」直接解读为因果（`retention-curve.ts`）；因果结论需要随机分配间隔的实验（目前未做）。
2. **跨课档位 vs 课内动态**：独立传感器 + 双向成功率带仅作用于「跨课任务难度档位」，课内微调仍在教学 skill 层（`TaskDifficultyAdjustmentLedger.ts`）。
3. **弱独立性自认**：检查点题目与答案键仍由 LLM 生成，真正独立的仅是「评判学习者作答」这一步（`teaching-checkpoint.ts`）；简答改由 `model-rubric` 语义复核（0.85），仍非代码可复算，故被独立成功率带排除（`independent-success-band.service.ts`）。
4. **策略常量非拟合结果**：BKT 先验、`D_floor`、成功率带（0.80–0.90）、归并双闸门（0.8 / 0.5）均为人工策略常量，非统计拟合参数。

---

## 8. 字段血缘、风险护栏与已知边界

### 8.1 与字段数据旅程（逻辑图）的关系

Admin 的**「字段数据旅程（逻辑图 · 字段血缘）」**（前端 `Orchestrator.vue` + `DataFlowGraph.vue`）刻画字段从哪个 skill 产出、流向哪个下游以及运行时是否真实命中：

| 字段 / 产物 | 产出方（逻辑图节点） | 落点 / 下游 |
|---|---|---|
| `checkpoint:result`（含 `judgedBy / passed`） | 教学回合代码裁决 `teaching-checkpoint.ts` | `learner_evidence` → 成功率带、锚题、审计 |
| `conceptAssessments`（LLM 诊断观测） | `profile-state-review` skill | `LearnerStateReviewService.ts` → `concept-belief`（BKT） |
| 概念归并建议 `merges / ambiguous` | `concept-consolidator` skill | `ConceptConsolidatorService.ts` 校验 / 执行 / 回滚 |
| `taskDifficulty`（`adjusted / reasons / floor`） | `TaskDifficultyAdjustmentService.ts` | `LearnerProjectionService.ts` → 课堂 prompt |
| 概念档位（`granularity / difficultyBand`） | `concept-load-estimator` skill | `concept-load.service.ts` → `learner_projections(scope=concept-load)` |
| 快照各投影（`teaching / replan / review / planning`） | `LearnerProjectionService` | 对应下游消费者 |

字段级运行时命中率由两块纯函数提供（`topology/field-hit-rates.ts`、`topology/handoff-edge-usage.ts`），当前保留供离线审计使用（原 `audit-topology` CLI 已在 2026-12 脚本清理中删除），`routes/admin/platform.ts` 生产路由无 `fieldStats` 响应。逻辑图的 `dead / drift` 统计与状态融合互证，用于暴露声明了但未产出或未被消费的状态字段。

> 2026-12-08 审计：原第三块 `topology/topology-field-stats.ts`（以及 `topology-edge-stats.ts`）生产与测试均无消费方，已删除；命中率聚合仍在上面两块里。

### 8.2 风险与护栏

| 风险 | 护栏 |
|---|---|
| LLM 幻觉 / 无证据断言 | `evidenceRefs` 硬校验 + schema 校验；无证据即丢弃 |
| 同输入结论漂移 | 低温 + 输入指纹幂等 + BKT 兜时序 + 缓存 |
| 成本 / 上下文膨胀 | 只喂裁剪投影 + 事件节流 + 缓存 |
| 仿真数据自证偏差 | 校准优先使用**真实用户**数据；虚拟学习者数据仅作冒烟验证 |
| 置信度误导 | LLM 自评不作为准确率；仅展示实证命中率（`n < 5` 隐藏） |
| 概念口径漂移 | 复用 `conceptKey` 归一化优先级（`LEARNER_MODEL_ARCHITECTURE.md` §10.3） |

### 8.3 已知边界与未做事项

1. **多源真值发现分歧度处置未接线**：`adjudicateConceptTruth` 已在 `LearnerStateReviewService.ts` 接线，但高分歧度 `disagreement` 自动降权 / 触发重测尚未接线。
2. **无 per-skill 长期状态聚合**：长期状态键为 `conceptKey`，非 skill（§3.1）。
3. **掌握判定仍高度依赖 LLM 自述**：标准后测、延迟后测与迁移测缺位；检查点仅属弱独立。
4. **保持率曲线为观测层非因果**：无随机间隔实验（§7.5）。
5. **锚题只标记不直接改写**：仅通过 `LearnerStateReviewService` 真值融合间接回流 BKT，且尚未在真实模型长跑中大规模验证。
6. **未拟合先验与政策常量**：BKT 参数、`D_floor`、成功率带与归并阈值均为策略常量，`pKnowL` 不驱动间隔 / 难度。
7. **未建模维度与静态字段**：SDT 归属 / 自主 / 胜任、成长型思维、OLM 自述仲裁与标准化量表未建模；`frustrationTolerance` 为静态默认值；`BehavioralBaseline` 为 `BehavioralBaseline | null`（无观测时返回 `null`）；`narrativeInsights` 未进入确定性判定。

---

## 9. 代码索引与参考

### 9.1 代码索引

> `schema.prisma` 指 `backend/prisma/schema.prisma`。

#### 学习者模型与诊断层

| 主题 | 文件与关键符号 |
|---|---|
| 画像维度定义（cognitive / behavioral / learning / preferences / emotional / narrative） | `backend/src/agents/profile-learner-model-agent/types.ts` |
| 画像聚合入口 | `backend/src/services/learner/LearnerProfileService.ts`（`getProfile`） |
| 快照服务 / 契约实现 | `backend/src/services/learner/LearnerSnapshotService.ts`（`getSnapshot`、`deriveLearningControlState`） |
| 知识记忆（globalSignals / conceptLedger / prerequisiteGaps） | `backend/src/services/learner/LearnerKnowledgeMemoryService.ts` |
| 状态评审诊断服务与 Skill | `backend/src/services/learner/LearnerStateReviewService.ts`、`backend/src/skills/v4-aux-skills/`（profile-state-review handler）、`prompts/core/profile-state-review.yaml` |
| 预测校准闭环 | `backend/src/services/learner/PredictionCalibrationService.ts`；`prediction_records`（`schema.prisma`） |

#### 聚合、拆分与负荷时钟

| 主题 | 文件与关键符号 |
|---|---|
| 事件 → 证据 / 投影 | `backend/src/services/learner/LearnerEvidenceProjector.ts`（`handle`） |
| 快照刷新与缓存回写 | `backend/src/services/learner/LearnerSnapshotRefreshService.ts`（`refresh`） |
| 投影拆分（teaching / replan / review / planning / guidance） | `backend/src/services/learner/LearnerProjectionService.ts` |
| 共享状态聚合 helper | `backend/src/services/learner/assemble-learning-state.ts` |
| LSS/KTL/LF/LSB 日负荷 EWMA 与判据 | `backend/src/services/learning/learning-load.pmc.ts`、`learning-load-verdict.ts`、`learning-state.service.ts` |
| Delta 三态合并 | `backend/src/skills/goal-conversation/delta-merge.ts` |
| 证据表 / 概念物化表 / 投影表 | `schema.prisma`（`learner_evidence`、`memory_traces`、`learner_projections`、`learning_metrics`） |

#### 融合与校准

| 主题 | 文件与关键符号 |
|---|---|
| 多源权重 + 加权融合 + 分歧度 | `backend/src/services/learner/truth-discovery.ts`（`DEFAULT_SOURCE_WEIGHTS`、`discoverTruth`、`metacognitiveCalibration`） |
| 生产消费适配层（已接线） | `backend/src/services/learner/concept-truth-fusion.ts`（`adjudicateConceptTruth`）；接线 `LearnerStateReviewService.ts` |
| 概念身份归并（建议 → 校验 → 执行 → 回滚） | `backend/src/services/learner/ConceptConsolidatorService.ts`（`buildProjection`、`buildMergedFields`、`recordMerge`、`rollbackMerge`、`attachOriginPaths`） |
| BKT 概念信念（只做有界判定） | `backend/src/services/learner/concept-belief.service.ts`（`applyObservations`、`validateBktParams`、`beliefProjectionKey`） |
| 线上元认知校准（mastery vs FSRS） | `backend/src/services/learner/calibration.service.ts`（`computeCalibrationBias`） |

#### 评估、传感器与难度裁决

| 主题 | 文件与关键符号 |
|---|---|
| 代码裁决检查点 | `backend/src/services/ai-teaching/teaching-checkpoint.ts`（`judgeCheckpointAnswer`、`checkpointForMessageResult`） |
| 成功率带（双向 + 样本下限） | `backend/src/services/learner/independent-success-band.service.ts`（`evaluateSuccessBand`、`resolveSuccessBandVerdict`） |
| 独立锚题探针（选择 / 排期 / 归因 / 延迟复测） | `backend/src/services/learner/anchor-probe.ts`（`selectAnchorCandidates`、`shouldRunAnchorProbe`、`evaluateAnchorProbeOutcome`、`selectDelayedAnchorCandidates`） |
| 锚题接线 | `teaching-checkpoint.ts`（`resolveAnchorProbeTarget`、`recordAnchorProbeResult`）；调用 `teaching-turn-engine.ts` |
| 难度裁决 + `D_floor` | `backend/src/services/learner/TaskDifficultyAdjustmentService.ts`（`decideTaskDifficulty`、`resolveDifficultyFloor`、`resolveBaselineLevel`） |
| 难度留痕 | `backend/src/services/learner/TaskDifficultyAdjustmentLedger.ts` |
| 保持率曲线（观测层） | `backend/src/services/memory/retention-curve.ts`（`buildRetentionCurve`） |
| FSRS 调度与可提取率 | `backend/src/services/memory/fsrs.ts`（`fsrsSchedule`、`fsrsRetrievability`） |

#### 逻辑图与字段血缘

| 主题 | 文件与关键符号 |
|---|---|
| 字段命中率 / 逻辑图贴标 / 交接边用量 | `backend/src/services/topology/field-hit-rates.ts`、`handoff-edge-usage.ts` |
| 前端逻辑图 | `frontend/src/views/admin/DataFlowGraph.vue`、`Orchestrator.vue` |

### 9.2 学术参考

- `ES-LLMS`（AIED 2026）：决策确定性、措辞交给 LLM，规则编排 + BKT + renderer。arXiv [2603.23990](https://arxiv.org/abs/2603.23990)
- `Agentic BKT`（2026）：LLM 分类 + 逐域 BKT + judge，预测效度 ≈ 3× 单 LLM。arXiv [2606.25358](https://arxiv.org/abs/2606.25358)
- `ConceptKT`（LREC 2026）：LLM 概念级缺陷诊断。arXiv [2603.24073](https://arxiv.org/abs/2603.24073)
- `Responsible-DKT`（2026）：符号规则 + 神经，低数据更优、不一致率最低。arXiv [2604.08263](https://arxiv.org/abs/2604.08263)
- `Specialised KT Outperform LLMs`（EDM 2026）：数值预测专用 KT 胜 LLM。arXiv [2603.02830](https://arxiv.org/abs/2603.02830)
- `LBM`（语言瓶颈模型）：文本化知识状态摘要。arXiv [2506.16982](https://arxiv.org/abs/2506.16982)（见 `EDUCATIONAL_THEORY_MAP.md` §4）
- `EduClaw-Bench`（2026）：30 天长程、KT 驱动模拟学习者、跨家族 LLM judge。arXiv [2608.03206](https://arxiv.org/abs/2608.03206)
- `BEAGLE`（2026）：SRL + 半马尔可夫 + 瑕疵注入 BKT + 解耦 agent。arXiv [2602.13280](https://arxiv.org/abs/2602.13280)

---

## 相关文档

- [LEARNER_MODEL_ARCHITECTURE.md](./LEARNER_MODEL_ARCHITECTURE.md)：定义学习者快照契约、信号作用域、多路径边界、刷新时机与 Admin 观察口径
- [SKILL_PROTOCOL_V4.md](./SKILL_PROTOCOL_V4.md)：Skill 协议 SSOT
- [EDUCATIONAL_THEORY_MAP.md](../pedagogy/EDUCATIONAL_THEORY_MAP.md)：教育理论基座：教学法条文的文献、证据与代码落点索引
- [设计文档索引](../README.md)：全量文档导航与格式约定
