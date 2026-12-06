# LLM 门禁与决策模型架构规范

> **定位**：本文档是 WenFlow 在「自然语言语义判断 vs 确定性代码守卫 vs 决策/微模型」分工上的**唯一架构真理源（SSOT）**，用于防止后续迭代中再次出现“用中文关键词正则替代大模型语义判断，导致吞回合、连环重生成或篡改掌握度证据”的架构漂移。

---

## 一、核心原则：四层职责边界

| 层级 | 裁决者 | 允许承担的职责 | 明确禁止的行为 |
|---|---|---|---|
| **1. 硬边界层** | 确定性代码 | JSON 结构/必填块校验、状态机与幂等锁（`TeachingSessionRepository` / `TeachingMessageIdempotencyService`）、安全围栏（`input-fence`）、跨路径资料隔离、确定性文档结构解析、任务终态结构一致性（`validateTaskTerminalConsistency`） | **禁止**用中文关键词正则返回 `valid: false` 拒收整轮对话，或把错误中文文案耦合进 HTTP 状态码 |
| **2. 语义控制层** | 主 LLM（结构化输出） | 教学完成候选（`control.isCompletionCandidate`）、教学策略选择、板书与图示控制意图 | **禁止**在下游再用正则反向推翻/篡改主模型已产出的掌握度证据（`status` / `progress`） |
| **3. 快路径与独立判断层** | 决策模型 / 限 `max_tokens` 微模型（`fail-open`） | **提速降负担**与**独立旁路感知**：学生快捷意图分流（`student-intent`）、资料重排、复习负担估算、以及存在光环效应的独立自评/分类判断 | **禁止**堆成“主模型每次输出都要再审一遍”的串行门禁；禁止在决策模型超时/不可用时阻塞主链路 |
| **4. 文本卫生层** | 保守后处理（不拒收） | 仅做**单句/小句级剥离**（如 `dangling-figure-reference`、`stripUnsupportedRetentionClaims`）、跨端一致的归一（如 `reconcileProposingQuickReplies`）或**合并成最多 1 次**修复重试 | **禁止**整轮拒收（吞输入）、整份总结推倒换 fallback、串联多次 64k 全量重生成 |

---

## 二、开发与代码评审红线

1. **禁止自然语言正则硬拒整轮输出**：任何对自然语言正文（`reply`、`summary`）的语义判断不得在 `validateParsedOutput` 中返回 `valid: false`；若确需防泄露或保真，优先使用**小句级手术剥离**或**warn-only 观测**，并交由结构化下游门禁（如 `completionReady` 的 soft-AND）裁决。
2. **禁止串联多次全量重生成**：同一阶段/产物存在多个质量维度检查时，必须先收集全部命中的 `repairHints`，合并后最多发起 **1 次**修复调用，且仅在问题总数严格下降时采纳。
3. **禁止关键词静默篡改掌握度证据**：正则不得直接降级 `mastered` 或封顶 `progress`；仅允许打观测标记（`terminalConsistencyFlagged`），真实掌握度纠偏由结构化证据链或独立实验验证后的模型判据承担。
4. **禁止双源正则与文案耦合 HTTP**：同一语义（如 `PROPOSAL_CONFIRM_CHIP_PATTERN`）全仓只保留一处 SSOT；HTTP 错误映射优先认显式 `error.status` + 类型化 `error.code`，中文 `message.includes` 仅作无 `code` 遗留异常的兜底。

---

## 三、光环效应拆分与微模型独立实验规范

### 为什么要拆分（已验证实证）
- 在 `self-assessment-signal` 的全库 7,165 回合实测中（见 [self-assessment-signal.ts](../../backend/src/services/ai-teaching/self-assessment-signal.ts)），让**同一个教学主模型**在判完 `understanding` 后同轮输出 `selfAssessmentSignal`，会导致严重光环效应（82% 标 `high` 的回合学生并无自评，学生说“不懂”时仍有 20.3% 被标成 `high`）。
- **结论**：「交给 LLM 处理」≠「全部塞进主教学模型同一次 JSON 输出」。

### 标准实验与接入流程
当某个判断既容易受主模型同轮光环效应干扰、又不适合用关键词正则写死时，按以下四步走：

1. **独立拆出微模型 / 决策模型调用**：通过限制 `max_tokens`（仅输出枚举/短 JSON，如字段描述词 + 离散选项）将分类任务与主教学 Prompt 解耦，控制单次延迟与 Token 成本。
2. **离线对比实验**：在 `backend/src/scripts/`（或虚拟学习者实验室 / `offline:eval`）先跑小样本对照，对比「微模型 / 决策模型」与「现行正则」的准确率与耗时，禁止未做实验直接替换主链路规则。
3. **显式溯源字段**：照 [student-intent.ts](../../backend/src/services/ai-teaching/student-intent.ts) 模板，返回结构必须携带 `source: 'decision' | 'pattern'`（或 `'micro_model' | 'pattern'`），便于线上观测决策覆盖率与回退比例。
4. **Strict Fail-Open**：旁路模型超时、限流或解析失败时，立即无感退回轻量规则兜底，绝不阻塞课堂或路径主流程。

---

## 四、分批治理台账

### 第一批（已落地：确定性减法与解耦）
- **课堂回合完成语硬拒降级**：[teaching-turn/index.ts](../../backend/src/skills/teaching-turn/index.ts) 移除 `TEACHING_TURN_REPLY_COMPLETION_MISMATCH` 硬拒，改为 `logger.warn` 观测，交由下游 `completionReady` 裁决。
- **课后总结保持率断言**：[teaching-wrapup/index.ts](../../backend/src/skills/teaching-wrapup/index.ts) 移除整份重生成硬拒，保留 `SessionWrapupAgent.generate()` 内 `stripUnsupportedRetentionClaims` 的小句级手术剥离。
- **阶段设计三合一合并修复**：[stage-enrichment.design-worker.ts](../../backend/src/services/learning/generation/stage-enrichment.design-worker.ts) 将跨阶段动作族、验收越界、文书生产课三条修复合并为最多 1 次 `executeSkill` 重调。
- **终态证据保护**：[terminal-consistency.ts](../../backend/src/services/ai-teaching/terminal-consistency.ts) 停止以 `CONTRADICTION_MARKERS` 改写 `status`/`progress`，改为 `terminalConsistencyFlagged: true` 观测标记。
- **单源与类型化收口**：[output-consistency.ts](../../backend/src/skills/goal-conversation/output-consistency.ts) 与 [goal-conversation.parser.ts](../../backend/src/skills/goal-conversation/goal-conversation.parser.ts) 合并确认芯片正则；[ai-teaching.routes.helpers.ts](../../backend/src/routes/ai-teaching.routes.helpers.ts) 优先识别显式 `error.code`。

### 第二批（已落地基础能力 + 开关灰度中）
- **`parseSessionMinutes` 裸数字兜底修复**：[capacity-authority.ts](../../backend/src/services/learning/capacity-authority.ts) 收紧裸数字正则至整串匹配 `^(${NUM})$`，避免「每周 2 次 / 3 天 / 2 周」被误读成 2/3 分钟。
- **论证课判别决策适配器**：[teaching-argument-task.ts](../../backend/src/services/ai-teaching/teaching-argument-task.ts) 新增 `resolveArgumentClassificationTask`（开关 `TEACHING_ARGUMENT_TASK_DECISION=1`，Strict Fail-Open 退回 `isArgumentClassificationTask`，带 `source: 'decision' | 'pattern'`）。
- **独立自评信号决策适配器（防光环效应）**：[self-assessment-signal.ts](../../backend/src/services/ai-teaching/self-assessment-signal.ts) 新增 `resolveSelfAssessmentSignal`（仅传学生原话、不传老师回复或 `understanding` 分数，开关 `SELF_ASSESSMENT_DECISION=1`，Strict Fail-Open 退回 `deriveSelfAssessmentSignal`）。
- **已退役评估器默认关停**：[teaching-turn.normalizers.ts](../../backend/src/skills/teaching-turn/teaching-turn.normalizers.ts) 默认关闭已退役的 44 条正则 `acceptance-evidence-evaluator` 每轮计算（仅 `ENABLE_RETIRED_ACCEPTANCE_EVIDENCE=1` 时启用）。

### 第三批（已落地：非破坏性去重、板书结构化优先与错误码解耦）
- **跨阶段去重默认改为非破坏性观测**：[stage-cross-stage-dedup.ts](../../backend/src/services/learning/generation/stage-cross-stage-dedup.ts) 默认 `mode='observe'`（记录告警与台账但不删课；仅显式传参或 `CROSS_STAGE_DEDUP_MODE=drop` 时删除）。
- **板书意图结构化字段优先**：[board-intent.ts](../../backend/src/services/ai-teaching/board-intent.ts) 新增 `explicitBoardAction` 与 `explicitAskAbout`，上游给出结构化意图时直接采信，绕开 `SCENE_WORDS`/`VARIANT_WORDS` 散文猜词。
- **其余中文错误映射类型化收口**：[FinalizationErrors.ts](../../backend/src/services/ai-teaching/FinalizationErrors.ts) 与 [virtual-session-http.ts](../../backend/src/routes/admin/virtual-session-http.ts) 均改为显式 `error.code` / `status` 优先于中文 `message.includes`。

### 第四批（已落地：遥测类型化、配图结构化优先与分诊第二轴适配器）
- **门控遥测错误分类类型化**：[gates/telemetry.ts](../../backend/src/services/gates/telemetry.ts) 的 `fallbackOf` 优先识别 `DECISION_DISABLED` / `DECISION_PROVIDER_NOT_CONFIGURED` / `AbortError` / `ETIMEDOUT` 等结构化错误码，不再被中文文案抢先覆盖。
- **配图时机结构化优先**：[teaching-visual.service.ts](../../backend/src/services/ai-teaching/teaching-visual.service.ts) 的 `buildVisualOpportunity` 新增 `explicitVisualNeed` / `explicitKindHint` 显式结构化覆盖，可绕过散文线索猜词。
- **分诊第二轴决策适配器**：[response-triage.ts](../../backend/src/services/learning/response-triage.ts) 新增 `resolveSupportNeedWithDecision`（开关 `RESPONSE_TRIAGE_DECISION=1`，Strict Fail-Open 退回结构化字段）。

### 后续待离线实验放量（可按业务节奏推进）
- **灰度实验与放量**：对已建好的 3 个决策适配器（`TEACHING_ARGUMENT_TASK_DECISION`、`SELF_ASSESSMENT_DECISION`、`RESPONSE_TRIAGE_DECISION`）在虚拟学习者实验室 / `offline:eval` 上跑对照实验后开启；
- **其余可延续项**：`student-intent.ts` 收编剩余 `REPEAT` 快捷意图，以及 `virtual-lab` 仿真偏置词表（仅影响评测读数）。
