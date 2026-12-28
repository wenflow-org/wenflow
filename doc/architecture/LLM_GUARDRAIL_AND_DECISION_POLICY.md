# LLM 门禁与决策模型架构规范

> 类型：活规范（LLM 门禁与决策模型分工的四层边界、评审红线与微模型实验规范）｜索引见 [doc/README.md](../README.md)。
> 摘要：自然语言语义判断、确定性代码守卫与决策/微模型的分工及四层职责边界，附评审红线与实验规范。

> **定位**：本文档是 WenFlow 在「自然语言语义判断 vs 确定性代码守卫 vs 决策/微模型」分工上的**唯一架构真理源（SSOT）**，用于防止后续迭代中再次出现“用中文关键词正则替代大模型语义判断，导致吞回合、连环重生成或篡改掌握度证据”的架构漂移。

---

## 1. 核心原则：四层职责边界

| 层级 | 裁决者 | 允许承担的职责 | 明确禁止的行为 |
|---|---|---|---|
| **1. 硬边界层** | 确定性代码 | JSON 结构/必填块校验、状态机与幂等锁（`TeachingSessionRepository` / `TeachingMessageIdempotencyService`）、安全围栏（`input-fence`）、跨路径资料隔离、确定性文档结构解析、任务终态结构一致性（`validateTaskTerminalConsistency`） | **禁止**用中文关键词正则返回 `valid: false` 拒收整轮对话，或把错误中文文案耦合进 HTTP 状态码 |
| **2. 语义控制层** | 主 LLM（结构化输出） | 教学完成候选（`control.isCompletionCandidate`）、教学策略选择、板书与图示控制意图 | **禁止**在下游再用正则反向推翻/篡改主模型已产出的掌握度证据（`status` / `progress`） |
| **3. 快路径与独立判断层** | 决策模型 / 限 `max_tokens` 微模型（`fail-open`） | **提速降负担**与**独立旁路感知**：学生快捷意图分流（`student-intent`）、资料重排、复习负担估算、以及存在光环效应的独立自评/分类判断 | **禁止**堆成“主模型每次输出都要再审一遍”的串行门禁；禁止在决策模型超时/不可用时阻塞主链路 |
| **4. 文本卫生层** | 保守后处理（不拒收） | 仅做**单句/小句级剥离**（如 `dangling-figure-reference`、`stripUnsupportedRetentionClaims`）、跨端一致的归一（如 `reconcileProposingQuickReplies`）或**合并成最多 1 次**修复重试 | **禁止**整轮拒收（吞输入）、整份总结推倒换 fallback、串联多次 64k 全量重生成 |

---

## 2. 开发与代码评审红线

1. **禁止自然语言正则硬拒整轮输出**：任何对自然语言正文（`reply`、`summary`）的语义判断不得在 `validateParsedOutput` 中返回 `valid: false`；若确需防泄露或保真，优先使用**小句级手术剥离**或**warn-only 观测**，并交由结构化下游门禁（如 `completionReady` 的 soft-AND）裁决。
2. **禁止串联多次全量重生成**：同一阶段/产物存在多个质量维度检查时，必须先收集全部命中的 `repairHints`，合并后最多发起 **1 次**修复调用，且仅在问题总数严格下降时采纳。
3. **禁止关键词静默篡改掌握度证据**：正则不得直接降级 `mastered` 或封顶 `progress`；真实掌握度纠偏由结构化证据链或独立实验验证后的模型判据承担。
4. **禁止双源正则与文案耦合 HTTP**：同一语义（如 `PROPOSAL_CONFIRM_CHIP_PATTERN`）全仓只保留一处 SSOT；HTTP 错误映射优先认显式 `error.status` + 类型化 `error.code`，中文 `message.includes` 仅作无 `code` 遗留异常的兜底。
5. **禁止规则替模型做语义判断**：抽取、去重/归并、复述/新颖度/相关度、概念锚点等语义判断必须来自 LLM 输出字段；代码只做 schema/枚举完整性、出处核验、身份去重、幂等运输、字段组装与按模型字段过滤。禁止用关键词、bigram/相似度、默认分诊值作为语义兜底；模型失败时不产生该语义结论（fail-open），不得用规则补语义。现网案例与调研见 `audit-reports/learning-real-and-visual-20261217/implementation-20261217/LLM-SEMANTIC-TRANSPORT-INVESTIGATION-20261220.md`。

---

## 3. 光环效应拆分与微模型独立实验规范

### 3.1 为什么要拆分（已验证实证）
- 在全库 7,165 回合的 `selfAssessmentSignal` 实测中，让**同一个教学主模型**在判完 `understanding` 后同轮输出 `selfAssessmentSignal`，会导致严重光环效应（82% 标 `high` 的回合学生并无自评，学生说“不懂”时仍有 20.3% 被标成 `high`）。因此，自评信号不再由主模型同轮产出或由代码猜词，而是交由旁路 `teaching-observer` / calibration 链路按实际表现独立观测与对账。
- **结论**：「交给 LLM 处理」≠「全部塞进主教学模型同一次 JSON 输出」。

### 3.2 标准实验与接入流程
当某个判断既容易受主模型同轮光环效应干扰、又不适合用关键词正则写死时，按以下四步走：

1. **独立拆出微模型 / 决策模型调用**：通过限制 `max_tokens`（仅输出枚举/短 JSON，如字段描述词 + 离散选项）将分类任务与主教学 Prompt 解耦，控制单次延迟与 Token 成本。
2. **离线对比实验**：在 `backend/src/scripts/`（或虚拟学习者实验室）先跑小样本对照，对比「微模型 / 决策模型」与「现行正则」的准确率与耗时，禁止未做实验直接替换主链路规则。
3. **显式溯源字段**：照 [student-intent.ts](../../backend/src/services/ai-teaching/student-intent.ts) 模板，返回结构必须携带 `source: 'decision'`。注意 student-intent 已无词面回退，`source` 固定为 `'decision'`，precheck 为 `null` 表示「本轮没有该意图」而不是回退，不能据此计算回退比例；若新增微模型且保留非模型兜底，必须扩展来源枚举并如实记录实际来源，便于线上观测决策覆盖率与回退比例。
4. **Strict Fail-Open（仅限非语义层）**：旁路模型超时、限流或解析失败时，绝不阻塞课堂或路径主流程；但**语义判断（抽取/归并/复述/关系/相关度/锚点等）不得回退成关键词或字面相似度规则**——此时代码只让该语义层为空/不做该结论（fail-open），保留上游已有成功结果；纯结构/格式/出处核验可继续由确定性代码承担。要提高召回，应重试、多采样或另起语义复评，而不是规则补语义。

---

## 4. 现行模块落点与决策适配器

### 4.1 确定性守卫与结构化优先
- **课堂回合完成语观测**：[teaching-turn/index.ts](../../backend/src/skills/teaching-turn/index.ts) 对完成语不一致仅做 `logger.warn` 观测，不拒收整轮对话，由下游 `completionReady` 裁决。
- **课后总结保持率断言**：[teaching-wrapup/index.ts](../../backend/src/skills/teaching-wrapup/index.ts) 不做整份重生成硬拒，由 `SessionWrapupAgent.generate()` 内 `stripUnsupportedRetentionClaims` 执行小句级手术剥离。
- **阶段设计只读观测**：[stage-design-hooks.ts](../../backend/src/services/learning/generation/stage-design-hooks.ts) 把跨阶段动作族重复、验收越界、文书生产课三条质量检查收口为 `afterModel` 只读语义观察（另有 2 道确定性结构改写）；三条检查只告警/记台账，**不合并 `repairHints`、不触发修复重调**。材料自足性的语义判定失败仍由 [`skills/path-task-design/index.ts`](../../backend/src/skills/path-task-design/index.ts) 带反馈重试 1 次。
- **终态结构一致性校验**：[terminal-consistency.ts](../../backend/src/services/ai-teaching/terminal-consistency.ts) 只做 `validateTaskTerminalConsistency`（收束声称任务完成时，任务行状态必须为 `completed`；形状未知/旧调用方不判），不修改 `status`/`progress`。
- **跨阶段去重只观测**：[stage-cross-stage-dedup.ts](../../backend/src/services/learning/generation/stage-cross-stage-dedup.ts) 仅记录告警与台账、不自动删课，避免标题语义误判导致不可逆删课。
- **板书与配图结构化优先**：[board-intent.ts](../../backend/src/services/ai-teaching/board-intent.ts)（`explicitBoardAction` / `explicitAskAbout`）与 [teaching-visual.service.ts](../../backend/src/services/ai-teaching/teaching-visual.service.ts)（`explicitVisualNeed` / `explicitKindHint`）优先采信上游显式结构化意图，绕过散文线索匹配。
- **裸数字时长解析收紧**：[capacity-authority.ts](../../backend/src/services/learning/capacity-authority.ts) 的 `parseSessionMinutes` 仅在整串匹配裸数字时生效，避免将「每周 2 次 / 3 天 / 2 周」误读为分钟数。
- **单源正则与类型化错误码**：[output-consistency.ts](../../backend/src/skills/goal-conversation/output-consistency.ts) 与 [goal-conversation.parser.ts](../../backend/src/skills/goal-conversation/goal-conversation.parser.ts) 共享单一确认芯片正则；[ai-teaching.routes.helpers.ts](../../backend/src/routes/ai-teaching.routes.helpers.ts)、[FinalizationErrors.ts](../../backend/src/services/ai-teaching/FinalizationErrors.ts)、[virtual-session-http.ts](../../backend/src/core/virtual-session-http.ts) 与 [gates/telemetry.ts](../../backend/src/services/gates/telemetry.ts) 均优先识别显式 `error.code` / `status`。

### 4.2 决策适配器（候选 · 尚未接入生产）
- **论证课判别（候选）**：[teaching-argument-task.ts](../../backend/src/services/ai-teaching/teaching-argument-task.ts) 提供 `resolveArgumentClassificationTask`（环境变量开关 `TEACHING_ARGUMENT_TASK_DECISION=1`，返回带 `source: 'decision' | 'pattern'`）。**当前全仓无生产调用**，仅在单测中显式调用；生产仍由 `teaching-visual.service.ts` 的 `detectArgumentClassificationAsk` 词面判别决定是否出板书。
- **分诊第二轴（候选）**：[response-triage.ts](../../backend/src/services/learning/response-triage.ts) 提供 `resolveSupportNeedWithDecision`（环境变量开关 `RESPONSE_TRIAGE_DECISION=1`，Strict Fail-Open 退回 `normalizeSupportNeed` 结构化字段）。**当前全仓无生产调用**，生产仍走结构化字段。
- **灰度策略与红线**：上述两个开关是候选实验入口，尚未接入生产调用；开启不会改变线上行为。它们当前仍带词面/结构化 fallback，尚未满足 §2「语义判断不得回退规则」的红线；接入生产前须按 §3.2 完成对照实验，并改为语义层失败时为空/不做该结论（fail-open），不得用正则补语义。`BEHAVIOR_SWITCHES` 与 ENV 文档已标注其候选状态。

---

## 相关文档

- [SKILL_PROTOCOL_V4.md](./SKILL_PROTOCOL_V4.md)：Skill 协议 SSOT
- [MODEL_GATEWAY_DESIGN.md](./MODEL_GATEWAY_DESIGN.md)：网关 SSOT：模型注册表、路由解析、生成参数、可靠性与传输层的现行规则
- [设计文档索引](../README.md)：全量文档导航与格式约定
