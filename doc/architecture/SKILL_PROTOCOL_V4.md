# 统一 Skill 协议 v4（规则文档）

> 类型：活规范（Skill 协议 SSOT）｜索引见 [doc/README.md](../README.md)。
> 摘要：Skill 协议的唯一真理源：core.yaml 与编排文件规范、编译链、运行时链路、版本与漂移检测。

> 版本：v4.1（现行规范）。性质：规范性协议——本文件定义"什么是合法的"，不含迁移计划。

## 1. 总则

### 1.1 四条基本原则

1. **核心文件是源代码，prompt 是编译结果。** 业务逻辑的唯一真相源（SSOT）是每个 skill 一份的 `core.yaml`；运行时 prompt 由编译链在**内存**实时生成（不落盘），人工不直接编辑线上 prompt。
2. **大模型是状态归约器（Reducer）。** 每次请求无状态：平台注入全量旧状态与新输入，模型计算当轮输出。模型不依赖历史消息维持状态；历史对话经 dialogue 池注入，仅用于语境理解。
3. **控制面与数据面分离。** 控制面 = 核心文件（运营编辑业务要素）；数据面 = 材料池组装、状态机流转、解析校验、状态合并（平台代码）。两面之间只经编译链连接。
4. **字段数据通过功能描述实现。** 字段表的功能描述列不是注释，是模型产出该字段内容的指令本身。

### 1.2 范围

- 本协议约束 **`prompts/core/` 下的全部 core skill**（分类清单见附录 A）。**以 `prompts/core/` 实际文件数为准。**
- code-only skill（handler-only 确定性组件，无 LLM prompt）豁免，不进入核心文件体系。`acceptance-evidence-evaluator`、`goal-understanding-composer`、`teaching-strategy-selector` 已整体退役，不再属于现行 code-only 清单（见附录 A）。
- 无生产调用点的注册 skill 维持现状，接入生产时必须先满足本协议（已退役的 skill 登记在 `backend/src/skills/retired-skills.ts`，见附录 A）。

## 2. 核心文件（core.yaml）

### 2.1 定位与存放

- 每个 LLM skill 一份，存放于 `prompts/core/<skillId>.yaml`，进 git，File-as-Truth。
- 核心文件只含**业务要素**。JSON 输出格式等包装指令由编译器全局注入（见 §4.3），禁止写入核心文件。

### 2.2 Schema（规范性定义）

```yaml
skillId: string              # 必填，与注册表一致
baseVersion: integer         # 必填，反向提取自哪个 prompt 版本
coreVersion: integer         # 可选，发布流水号（发布/回滚时回写本文件；不参与 coreHash）
identity: string             # 必填，角色定位与能力边界，纯文本
channels: [池名, ...]        # 必填，§3 六池子集，至少一个
stateAdvance: boolean        # 可选，默认 false；为 true 表示执行规则中含 stage 推进时机描述
inputs:                      # 可选，输入契约声明（§2.5）；ref 前缀 = 来源分类（skill 上游产物 / sandbox 编排注入 / user 用户平台）
  - name: string             #   可选，输入别名（写 Prompt 时可引用的名字，全表唯一）
    type: string             #   可选，复用 §2.3 受控词表（+ `?` 可缺省）
    ref: string              #   必填，skill:<skillId>.<fieldPath> | sandbox:<agentId>.<key> | user:<path>
    desc: string             #   可选，用途说明（自文档化，编译进产物）
    note: string             #   可选，旧版用途说明（保留兼容）
rules: [string | { when, scope?, text }, ...]  # 必填，业务执行规则，有序数组，至少一条
fields:                      # 必填，输出字段表，至少一行
  - name: string             #   必填，camelCase 或 snake_case，全表唯一
    type: 受控类型           #   必填，见 §2.3
    desc: string             #   必填，功能描述（生成指令）
    turn: boolean            #   可选，默认 false；true = 当轮消费即弃
constraints: [string | { when, scope?, text }, ...]  # 必填，业务边界约束，可为空数组
params:                      # 必填，执行参数
  temperature: number        #   必填
  maxTokens: integer         #   必填
  failurePolicy: enum        #   必填，retry | propagate（纯重试 + 明确失败）
examples: [string, ...]      # 可选，Canonical Few-Shot 典型示范（渲染于「## 执行规则」尾部）
outputMedia: enum            # 可选，json（默认）| markdown | text；决定 §4.3 注入条款分支
deltaOutput: boolean         # 可选，默认 false；试验性条款，见 §5.4（仅 outputMedia=json 时生效）
```

> **`params.maxTokens` 的运行时口径**（详规见 [MODEL_GATEWAY_DESIGN.md](MODEL_GATEWAY_DESIGN.md) §4.3）：采用**声明优先**。`services/agents/resolve-llm-call-params.ts` 以 `prompts/core/*.yaml` 中的声明值为权威意图（当前所有 core 统一声明 `64000`，由 `pipeline-coherence` 测试锁定），仅在超过目标模型硬上限时向下 clamp（不自动抬到模型硬上限）；代码侧输出下限地板为 `MIN_OUTPUT_TOKENS = 256`。运行时可通过 `skill_model_configs.paramOverrides` 显式覆盖。

### 2.3 字段类型受控词表

`string | number | boolean | enum | object | object[] | string[] | number[]`

- `enum` 的可选值必须在 `desc` 中列明（如"holistic | detail | balanced"）。
- 后缀 `?` 表示可缺省（如 `object?`）；未标 `?` 的字段模型必须产出。
- 扩展新类型属结构变更，按 §7.1 受限级处理。
- YAML flow 写法（`{ ... }` 单行）中含方括号的类型必须加引号：`type: "string[]"`、`type: "object[]"`。

### 2.4 字段语义规则

1. **平铺命名**：字段名在 prompt 内部平铺使用（如 `surface_goal`）；组装成嵌套结构（如 `state.understanding.surface_goal`）是平台数据面的事，核心文件不声明嵌套。
2. **turn 标记**：`turn: true` 字段当轮消费后丢弃（reply/questions/quickReplies 类）；未标记字段默认由平台取走（累积进 state 或持久化）。
3. **平台字段禁出**：`success`、`quality`、`stage`、`raw` 等与 SkillResult/meta 碰撞的平台包装字段禁止出现在 fields 表（stage 推进以规则文字描述，由平台状态机仲裁）。注意：`debug` 不在禁出名单——部分 skill（如 virtual-learner 模拟器）的 debug 对象本身就是模型产出的业务字段，由字段表正常声明。
4. **残留输入注记**：skill 特有输入（放不进六池的配置物料）在 rules 首条以"输入："前缀注记，不开输入侧字段表。

#### 2.4.5 条件条款与前缀缓存分层（`when` / `scope`）

对于多轮循环调用且含大量稀疏条件分支的 Skill（目前为 `teaching-turn`、`teaching-opening` 与 `path-task-design`），`rules` / `constraints` 支持结构化对象 `{ when, scope?, text }`（同时兼容旧版行内 `〔when:...〕` 字符串）：

```yaml
rules:
  - when: "scenario.materials"
    scope: session   # session | path | turn
    text: "资料包约束：引用 `scenario.materials` 时须讲清章节或条目依据。"
```

- **三层 KV 前缀缓存分流**（实现见 `backend/src/services/prompt-lab/conditional-rules.ts`）：
  1. 无 `when` 的常驻条款 → 留在 `system` 稳定前缀（跨会话/跨轮命中缓存）；
  2. `scope: session | path` → 条件成立时冻结在 `system` 尾部（整节课或整条路径 M1→M8 复用缓存）；
  3. `scope: turn` → 条件成立时注入每轮变化的 `user` 载荷尾部 `conditionalRules`（不破坏前置缓存）。
- **静态契约门禁**：`prompts:check-handoff:strict`（已纳入 `npm run audit:prompts`，即 backend 的 `prompts:audit:advisory`；不在 `check:contracts`）静态校验所有 `when` 表达式的语法合法性，并校验其中引用的每个根路径均已在 `inputs` 声明或 `RULE_KEY_SOURCES` 登记，防止字段改名导致条款静默失效。
- **适用门槛**：仅建议在「单次任务连续多轮复用前缀 + ≥30% 规则仅稀疏触发」的大型 Skill 上接入；其余中小型 Skill 保持普通字符串规则即可。

### 2.5 输入契约声明（inputs）

`inputs` 声明本 Skill 消费的输入。**ref 前缀 = 来源分类（kind）**，三分类正交于 §3 六池（内容轴）：

| 前缀 | 含义 | 运行时承载 | 对账 |
|---|---|---|---|
| `skill:<skillId>.<fieldPath>` | 上游 Skill 的**模型输出字段** | 编排层装配（handoff 交付） | 路由表 handoff 校验 |
| `sandbox:<agentId>.<key>` | **编排层注入**：确定性定帧/loopOver 上下文/状态池 | 编排代码（assemble 装配器） | 沙盘路径注册表（`prompts/agent-snapshots.md`） |
| `user:<path>` | **用户/平台注入**：对话消息、principal、运行时控制 | 执行信封（§3.2.4） | 绿灯（自文档化） |

- **编译**：确定性编译器把声明渲染进产物「使用通道」块的「输入契约声明」小节（含 name/type/desc 与来源标注；无声明则不渲染）。
- **对账（advisory→strict）**：保存/编译预览/发布时按 kind 分叉核对——`skill:` 与字段路由表（`agent_field_routings`）核对（上游路由行 fieldId 前缀匹配且 handoff 包含本 skill）；`sandbox:` 与沙盘路径注册表核对（`sandbox-path-unregistered`）；`user:` 直接通过。`prompts:check-handoff --strict` 提供 fail-fast 模式。
- **血缘**：`/core/:skillId/lineage` 返回静态注册表 ∪ 全仓 inputs 声明推导；血缘只推导 `skill:` 引用（sandbox/user 不参与 skill 血缘）。
- **沙盘说明书**：`prompts/agent-snapshots.md`（`npm --prefix backend run prompts:snapshots` 生成，纳入版本控制，CI 校验漂移）——写 Prompt 的人据此查阅各 Agent 的输入通道与合法沙盘键。
- **边界**：声明目前是文档化与对账用途，不改变运行时装配（orchestrator 仍按代码装配输入）。

**值流转现状**：运行时值流转由显式字段装配承担；原配置式运行时拼装器（`extractFieldsByPath` / `assembleGoalHandoff` / `assembleStageDesignerChannels` / `assembleTeachingTurnChannels` / `listConfigDrivenStageHandoffs`）已退役，`field-dispatcher` 只保留路由元数据读取与缓存（`getAgentRoutings` / `clearRoutingCache`，供 prompt-composer、agent-contract-view、input-handoff-check 与 goal-conversation.parser 消费）。
- `field_definitions.pathInRawOutput`：仍声明字段值在产出方原始输出中的物理位置，供字段路由表、字段血缘与自述快照展示；运行时不再按它自动抽取。
- goal→path：`buildGoalPathRequest` 产出 `visibleSummary` 透传给 Path；`buildNormalizedInputV1`（path.coordinator）按「`goalHandoffFields`（若载荷提供）优先 + visibleSummary 回退」装配。当前生产请求走 visibleSummary 通路。
- 输入通道：teaching 回合的 scenario（承载 taskKcs/cognitiveFrame/materials/taskProfile/pathProgress 等）由 `buildTeachingTurnInput` 组装成单个顶层对象注入、无单点抽取路径，故不设 routings 行，在编排文件 `prompts/orchestration/teaching.yaml` 以 fields 行声明，并在 core inputs（`sandbox:teaching.scenario`）+ 沙盘键注册表（`SANDBOX_EXTRA_KEYS`）登记；classroomEventContext / interactionProfile 属同类（不设 routings 行）。learner.learnerProjection / knowledge.state / controls.teachingControlContext / classroomContext 保留教学回合输入通道的 routings 登记，由 `buildTeachingTurnInput` 显式组装。
- 治理：`prompts:check-handoff --strict`（inputs与routings 双向对账）、`detectFieldRoutingDrift`（声明 vs DB 漂移启动 warn）、`validateFieldRoutingSeedSemantics`（handoff 白名单/组合语义 fail-fast）。

### 2.6 数据面配置（编排文件）

字段路由域（字段定义、agent 契约、路由矩阵）的**声明源**为 `prompts/orchestration/<stage>.yaml`（goal/path/teaching/profile/simulation 各一份，进 git，File-as-Truth）。本域属于 §1.1 原则 3 的**数据面**（运行时管线配置），与控制面（`prompts/core/*.yaml`，prompt 内容）经 bootstrap 编译链连接；编排文件**不修改 core.yaml 任何条款**，也不承载 prompt 文本。

> 字段路由域基于 Field / Skill / Agent 三层模型（由 Agent 持有下辖字段的 `render` / `handoff` / `internal` / `accumulate` 路由策略）；本节是其声明源的规范性定义。

#### Schema（规范性定义）

```yaml
stage: string                # 必填（loader 硬性），阶段名（goal/path/teaching/profile/simulation）
displayName: string          # 可选，阶段显示名
description: string          # 可选，阶段说明
contracts:                   # 约定必填（loader 对缺失宽容为 []），agent 契约清单
  - agentId: string          #   必填；displayName/description 由 agent-manifest 派生
fields:                      # 约定必填（loader 对缺失宽容为 []），字段定义表（fieldId 全 stage 唯一）
  - fieldId: string          #   必填
    promptRole: enum         #   必填，7 类：hard-required/soft-info/hidden-inference/public-reply/proposal-output/derived-presentation/control-signal
    valueType: string        #   必填，string/number/boolean/object/array<string> 等
    pathInRawOutput: string  #   可选，字段值在产出方原始输出中的物理抽取路径（点分）
    description: string      #   必填，字段含义
    systemLocked: boolean    #   可选，默认 false；系统锁（平台派生/需代码消费的字段，admin 创建与修改受限）
    structureLocked: boolean #   可选，默认 false；结构锁
routings:                    # 约定必填（loader 对缺失宽容为 []），路由矩阵（agentId × fieldId，键唯一）
  - agentId: string          #   必填，产出方 agent
    fieldId: string          #   必填，必须已在 fields 声明
    render: visible|hidden   #   必填
    handoff: [agentId, ...]  #   可选，默认 []=不转交；合法目标=阶段名或 manifest 中存在的 agent（skill:<id>/<stage>-agent），禁止自环
    internal: boolean        #   可选，默认 false；true=仅供 UI 消费（visible+internal 仅允许 control-signal 字段）
    accumulate: boolean      #   可选，默认 false；true=累积进 learner/state
    visibilityPreset: string #   可选，可见性预设
    notes: string            #   可选，备注
```

`promptRole` 7 类语义与字段表一致：hard-required（必出，代码消费）、soft-info（可选补充）、hidden-inference（隐式推断，prompt 不展示给前端）、public-reply（面向用户的当轮回复类）、proposal-output（收敛方案产出）、derived-presentation（派生展示，非模型直接产出）、control-signal（平台控制信号）。

#### 示例（goal.yaml 节选）

```yaml
stage: goal
displayName: Goal 阶段
description: 目标对话：澄清目标、收集背景、收敛到方向方案

contracts:
  - agentId: skill:goal-conversation
  - agentId: goal-agent

fields:
  - fieldId: understanding.surface_goal
    promptRole: hard-required
    valueType: string
    pathInRawOutput: internal.ext.goalConversation.understanding.surface_goal
    description: 用户最初表述的"想学什么"原话
    systemLocked: true
  - fieldId: userVisible
    promptRole: public-reply
    valueType: string
    pathInRawOutput: userVisible
    description: 给用户看的内容（适合 LLM 聊天 UI）

routings:
  - agentId: skill:goal-conversation
    fieldId: understanding.surface_goal
    render: visible
    handoff: [goal-agent]
    internal: false
    accumulate: true
    visibilityPreset: user-clarification
```

#### 派生链与校验

```text
prompts/orchestration/<stage>.yaml
  → loader（services/field-routing/orchestration-file.ts：解析 + 校验 promptRole/render 值域、fieldId 唯一、routing 引用字段必须在 fields 声明，fail-fast）
  → bootstrap 生成器（services/field-routing/field-routing-bootstrap.service.ts：handoff 白名单/自环拒绝、组合语义校验）
  → DB 三表 field_definitions / agent_contracts / agent_field_routings
```

- **单源化**：编排文件是字段路由唯一声明源；字段定义只走编排文件。
- **变更流程**：改字段/路由 = 改编排文件 + 跑 `npm --prefix backend run prompts:seed-routings`（或全量对账 `prompts:orchestration:sync`）；路由行的行级编辑也先回写编排文件，再同步 DB。

## 3. 输入材料池（channels）

### 3.1 六池定义（平台统一定义一次，全 skill 共享同一 Schema）

| 池 | 内容 | 语义边界 |
|---|---|---|
| `dialogue` | 当前输入 userInput + 近期对话切片 [{role, text}] | 语境理解，不充当状态载体 |
| `state` | 平台维护的主记忆快照（上一轮合并结果，含 stage） | **当前值** |
| `task` | 当前任务/场景/控制指令 | 本轮要做什么 |
| `evidence` | 客观事实轨迹：课堂证据、知识变化、课后总结、运行统计 | **历史轨迹/事件**，只读追加 |
| `learner` | 学习者画像投影 | 长期特征 |
| `path` | 路径与确认方案上下文 | 目标结构 |

state 与 evidence 的分界：**当前值归 state，历史轨迹归 evidence**（知识看板当前掌握度=state，掌握度变化记录=evidence）。

### 3.2 注入规则

1. 核心文件 `channels` 声明哪个池，平台按标准 Schema 注入哪个；未声明不注入。
2. 嵌套输入对象按**子键**拆分入池（如 teaching-turn 的 `scenario.subject`→task、`scenario.pathTitle`→path），禁止整体挂入单一池。
3. 上游 skill 的 artifact 可作为下游 skill 的 evidence 材料（如 wrapup.progress → profile-lesson-enrich），evidence Schema 显式支持该形态。
4. 以下三类**不属于材料池**，由执行信封（options/context）承载：principal（userId/sessionId）、运行时控制（maxFormatRetries/frictionBudget/confirmProposal）、prompt 调试覆盖（systemPromptOverride）。
5. stage 的枚举、推进条件、terminal 判定由平台状态机（runtimeContract.businessState 的后继者）统一定义；核心文件 rules 只描述"何时该推进"的时机判断。

## 4. 编译链

### 4.1 编译产物结构（五块模板，唯一合法结构；编译在内存发生，不落盘）

```markdown
---
agentId: skill:<skillId>
coreHash: <sha256>           # 核心文件内容哈希，漂移检测锚点
coreVersion: <integer>       # 编译自核心文件的版本号
temperature: <params.temperature>
maxTokens: <params.maxTokens>
---

## 身份
<identity>

## 使用通道
<channels 点名；stateAdvance=true 时 state 标注"（可推进）">

## 执行规则
<rules 按编号平铺>

## 输出字段
<fields 展开，每行：- name · type — desc（turn 字段尾部加"（当轮）"）>

## 边界约束
<constraints 逐条> + 编译器注入条款（见 §4.3）
```

frontmatter 只含执行参数与溯源锚点（agentId/coreHash/coreVersion/温度/maxTokens/failurePolicy），不再携带 promptContract.fields；字段唯一声明处 = 核心文件。

### 4.2 守门三查（编译产物发布前必须全过）

1. **结构合法（Lint）**：产物符合五块模板，字段表可解析，类型在受控词表内。
2. **字段冻结（Field Freeze）**：产物字段表与核心文件 fields 名/型逐一相等，编译器无权增删改。
3. **含义冻结（Semantic Freeze）**：功能描述与执行规则的业务语义与核心文件等价——规则检查 + LLM judge 双查。judge 判"等价"自动通过；判"不确定"转人工复核；判"不等价"拒绝发布。

> 编译链是**确定性渲染**：没有 LLM 编译改写环节，产物由核心文件直译（见 `routes/prompt-lab.ts` 与 `routes/prompt-lab.publish.handlers.ts` 的 publish-core）。

### 4.3 编译器全局注入条款（写入产物的边界约束块）

- `outputMedia=json`（默认）："只输出一个 JSON 对象，字段名与输出字段表完全一致，不输出表外字段与解释文字。"
- `outputMedia=markdown|text`："直接输出最终交付内容本身，不要用 JSON 包装，不要附加解释、过程说明或多余标记。"
- 核心文件 `deltaOutput: true` 且为 JSON 输出时追加："仅输出本轮新增或需要修改的字段，未变化的字段请勿输出；需要清空某字段时输出 null。"

## 5. 运行时数据链路

### 5.1 标准链路

```text
routes/services/orchestrators
  → executeSkill（统一信封，见 §5.2）
  → 材料池组装（按 channels 注入，子键拆分）
  → callPrompt（LLM 调用 + format 重试）
  → 解析 → 按字段表校验 → 归一化
  → 平台组装：turn 字段→当次消费；非 turn 字段→Merge 进 state；平台仲裁 stage/meta
  → SkillResult 返回
```

### 5.2 统一调用信封

所有 skill 调用统一为：

```ts
executeSkill(definition, {
  input: { ...材料 },                    // 按 channels 归池后的业务输入
  context: { userId, sessionId },        // principal
  options: { maxFormatRetries?, systemPromptOverride?, ... }  // 运行时控制与调试
})
```

所有 LLM skill 调用原则上走 `executeSkill` 统一入口；但存在 handler-only 直调型例外（直接 `callPrompt`，不进 `skillHandlers` / v4-aux 派发表）：`semantic-freeze-judge`、`final-alignment-reviewer`、`emergent-kc-extract`、`emergent-kc-feed-gate`、`teaching-board-design`，见 §5.6 与附录 A；另评测引擎 `services/prompt-ops/simulated-eval-engine.ts` 也按需直调 `callPrompt`。

### 5.3 标准输出包裹（SkillResult）

模型只按字段表平铺产出 JSON；平台统一包装：

```ts
type SkillResult = {
  skillId: string
  quality: 'model' | 'fallback' | 'partial' | 'failed'
  raw: string                 // LLM 原始返回，仅调试可见
  artifact: { ... }           // 模型产出字段（turn 与 state 字段平铺于此）
  meta: {                     // 平台附加，模型不可见
    phase?: string            // 平台状态机仲裁后的当前阶段
    isTerminal?: boolean
    generatedAt: string
  }
}
```

### 5.4 状态合并与 Delta 试验条款

- **默认（全量写）**：模型每轮产出字段表声明的全部非 turn 字段，平台以产出整体覆盖旧 state 对应键。
- **试验（Delta 写，`deltaOutput: true`）**：模型仅产出变动字段；平台语义为"缺席=不变，null=清空，输出=覆盖（对象深合并、数组替换）"。该条款为**逐 skill 开启的试验性能力**（试点：goal-conversation，`deltaOutput: true`）；当轮字段义务在注入条款中显式豁免（"标注（当轮）的字段每轮必须输出"）。数组当前一律替换（append 语义待证据后再议），因此注入条款要求**数组字段输出完整数组**（不要只给新增项，清空用 `[]`），避免增量输出把旧元素冲掉。

### 5.5 校验分级

- turn 字段：每轮必出，缺失即校验失败（驱动 format 重试）。
- 非 turn 字段（全量写模式）：按 `?` 标记校验必出性。
- 非 turn 字段（Delta 模式）：缺席合法，不驱动重试；类型错误仍失败。

**字段声明契约校验默认全量启用**（`services/skill-registry/skill-output-validator.ts`，经 callPrompt 在 skill 领域校验后追加）：
- 规则：按核心文件 fields 声明校验——必填缺失（`missing-required`）/类型不匹配（`type-mismatch`，受控词表）/enum 越界（`enum-out-of-range`）；`?` 可缺省；delta 模式仅验类型（缺席合法）。
- 排除名单（以 `services/skill-registry/skill-output-validator.ts` 的 `FIELD_VALIDATION_EXCLUDED_SKILLS` 为准）：平台守门 `semantic-freeze-judge`；模拟器家族 `simulation-goal-dialogue` / `simulation-learn-turn` / `simulation-persona-designer` / `simulation-referee` / `simulation-actor-audit` / `simulation-scenario-designer`（旁路特殊）。
- fields 声明即运行时校验契约：新增字段须标 `?` 或保证模型必出，否则会驱动重试（编辑分级 §7.1 的"新增字段受限级"同步生效）。

### 5.6 辅助 Skill（v4-aux-skills）调用约定与失败策略执行语义

辅助 LLM Skill（`backend/src/skills/v4-aux-skills/index.ts`，`AuxSkillId` 枚举）与主 Skill 共用同一链路：`调用点 → executeSkill / executeSkillWithResult → aux handler → callPrompt → APIGateway`。handler 必须 `requireActivePrompt: true`。

1. **入口选择**：只要输出用 `executeSkill`；需要 `quality`/`debug`/`runtimeEnvelope`（区分 model/fallback、取 tokenUsage/model）用 `executeSkillWithResult`。
2. **保留字段**（handler 从输入对象剥离，不进入 user payload）：
   - `__prompt`：PromptCallContext 透传（`requestPath`/`userId`/`retryBudget`/`assistantMessages`/...），另支持 `callerAgentId`/`callerAction` 写入 gateway caller。
   - `__fallback`：调用方显式注入的确定性兜底值（属调用方决策，非系统降级；runAux 不按 core 策略自动降级）。
   - `__onFailure`：`'throw' | 'fallback'`，覆盖 core 声明的默认策略（仅用于必须保持既有抛出契约的调用点）。
3. **失败策略执行语义**（handler 行为必须与 core `params.failurePolicy` 一致）：
   - `propagate`：失败抛错（经 executor 记录 failed span 后重抛），由调用方 try/catch 决定降级。
   - `fallback`（历史兼容）：core 不再声明该值；存量数据带该值时 runAux 防御性按 `propagate` 处理并 warn，不产出降级产物。
   - `retry`：由 callPrompt 的 retryStrategy 与逻辑重试预算承载，handler 不重复实现。
4. **failurePolicy 双词表映射**（唯一合法映射）：`core` 词表仅可写 `propagate` / `retry`（`fallback` 已退出可写词表）；`manifest` 侧对应 `blocking` / `retry`（兼容读取历史 `deterministic-fallback` / `best-effort` / `none`）。新文件不得创造其他取值。
5. **平台层例外**：`semantic-freeze-judge` 是发布流水线的 Gate #3，由 `services/prompt-lab/semantic-freeze-judge.ts` 直调 `callPrompt`，不注册进 `skillHandlers`；此外 handler-only 直调型 `final-alignment-reviewer`、`emergent-kc-extract`、`emergent-kc-feed-gate` 也由服务层直接 `callPrompt`（不进 `skillHandlers` / v4-aux 派发表）。新增直调例外须先修改本节。

## 6. 版本、发布与漂移检测

### 6.1 版本模型

- 全部核心文件（含 semantic-freeze-judge；以 `prompts/core/` 实际文件数为准）登记为基准 v1（baseVersion=1）。
- 每次编译发布产生新版本（`agent_prompts` 同 agentId 多行，version 递增；基线与实验臂共用 version 号池）。
  **ACTIVE 行集合 = 唯一基线（`variant IS NULL`）+ 若干实验臂（`variant` 非空）**，不是「单 ACTIVE」。
- **唯一基线（variant=NULL）**：每个 agent 至多一条 ACTIVE 基线，即「线上生效版本」。管理端展示的
  生效版本读数（runtime-definitions `activePrompt`、workbench-meta `activePromptId`、版本列表的
  「线上生效版本」等）取 ACTIVE 基线（`pickActivePromptPerAgent` / `pickActivePromptRow` 不传
  selectionKey 时；只有实验臂没有基线的异常数据，运行时回退最高版本行，workbench-meta 则标记为无基线/null）。
  基线内容必须与 `core.yaml`（File-as-Truth）一致。
- **实验臂（variant 非空）**：与基线**同时**为 ACTIVE，各自独立行/独立 version、独立
  `trafficWeight`（1–99 整数百分比）；同一 agent 变体键唯一、最多 4 个实验臂。实验臂**不写回文件**：
  内容要么克隆自既有版本行，要么由 `publish-core` 的 `asVariant` 直接以本次 core 编译结果落库
  （不替换基线、不改 `core.yaml`）。
- **运行时分流**：`agentConfigService.pickActivePromptRow` 按 `selectionKey` 稳定分桶——
  `bucket = sha1(agentId + "\n" + selectionKey)` 前 8 hex % 100，实验臂按 variant 键字典序累加
  `trafficWeight`，`bucket < 累计权重` 命中该臂，否则落基线；`selectionKey` 缺省/无实验臂时恒取基线
  （异常数据无基线时回退最高版本行，服务不裸奔）。`variantOverride`（评测/试跑）钉住指定变体，
  找不到时诚实回退基线。每次调用的归因落
  `prompt_call_logs.systemPromptVariant` + `systemPromptVersion`。
- DB ACTIVE **基线**行携带 `coreHash` 与 `coreVersion`；`coreVersion` 同时回写 `core.yaml`
  （文件自描述，发布流水号不参与哈希）。实验臂行的 `coreHash`/`coreVersion` 只作晋级与快照校验锚点。
- **回滚 = 目标历史版本置 ACTIVE 且以基线身份生效（清空 variant/trafficWeight）、其余基线置 ARCHIVED**，
  并恢复对应 core.yaml 快照（含 coreVersion）；回滚不触碰其他实验臂（其余实验臂继续服役，由 prompt-lab
  单独停止；若回滚目标本身是实验臂行，则该行按晋级语义转基线，旧基线被归档）。
- **发布 = 新版本成为唯一 ACTIVE 基线、旧基线置 ARCHIVED**；`publish-core` 的基线归档条件恒带
  `variant: null`，实验臂行不受发布影响；`asVariant` 发布则不归档任何基线。
- **coreHash 对账只比基线**：`check-core-hash-parity`、`core-list` 发布状态、seed/sync 等只取
  `status='ACTIVE' AND variant IS NULL` 的行与 `prompts/core/*.yaml` 比对；实验臂内容按设计可与文件不同，
  不参与哈希对账（否则带臂 skill 会长期假 red）。
- **prompt-lab 管理实验臂**（`/api/admin/prompts/lab/variants/*`，兼容旧前缀 `/api/admin/prompt-lab/variants/*`，见 `routes/prompt-lab-variants.ts`）：
  `GET /variants/:skillId` 列基线+实验臂与生效后/同 KPI 窗口指标；`POST /variants/:skillId`
  克隆源版本（默认当前基线）建臂（需已有 ACTIVE 基线）；`PATCH /variants/:id` 调权重（仅 ACTIVE 臂）；
  `POST /variants/:id/stop` 停止实验臂（ARCHIVED 留档）；`POST /variants/:id/promote` 晋级为基线
  （校验 coreSnapshot/coreHash/正文可确定性重建 → 写回 `core.yaml` → 变体转基线并清空
  variant/trafficWeight → 旧基线归档 → 其余实验臂继续服役）。`publish-core` 的 `asVariant` 也可直接
  把新 core 内容发为实验臂。

### 6.2 漂移检测（分级执法）

- **发布/同步时**：coreHash 不匹配 → 严格阻断，要求回补核心文件后重新编译。
- 上述 coreHash 判定只针对 ACTIVE **基线**行（`variant IS NULL`）；A/B 实验臂不参与文件哈希对账，
  其内容合法性由 coreSnapshot 决定（晋级/回滚时校验，见 §6.1）。
- **服务启动时**：coreHash 不匹配 → warn 并记录漂移清单，不阻断启动。
- **运行时**：不逐请求校验（保留紧急 hotfix 通道；hotfix 后必须回补核心文件并重新同步，否则下次发布被阻断）。

### 6.3 落点约定

coreHash 写入侧 = 编译发布流程（与 sourceHash 同批落库）；判定侧 = seed 同步的 metadata 结构化比较 + parity 脚本独立 coreHash 维度（均只取 ACTIVE 基线行 variant=NULL）；lint 只做存在性/格式校验，不做漂移判定。

## 7. 编辑分级与血缘

### 7.1 编辑分级（对核心文件的全部修改按三级处理）

| 级别 | 内容 | 处理 |
|---|---|---|
| 安全 | 功能描述措辞、rules、constraints、temperature | 守门三查通过即可发布 |
| 受限 | 新增字段、枚举扩展、stage 推进时机规则、类型受控词表扩展 | 提示"暂无消费者，开发接入后生效"，须开发确认 |
| 阻断 | 字段改名、改型、删除 | parity 失败，必须开发同步修改消费者后方可发布 |

### 7.2 字段血缘

平台维护字段→消费者注册表（前端组件/API/后端 service），编辑受限/阻断级内容时以运营语言展示爆炸半径（例："字段 `quickReplies` 正被 Goal 页面前端读取"）。

## 8. 术语表

| 术语 | 定义 |
|---|---|
| 核心文件 | `prompts/core/<skillId>.yaml`，业务逻辑 SSOT，唯一人工编辑入口 |
| 编排文件 | `prompts/orchestration/<stage>.yaml`，字段路由域的声明源（§2.6，数据面配置） |
| 编译结果 / Runtime Prompt | 编译链在内存生成的五块结构 prompt（不落盘），模型唯一读取文本 |
| 材料池 | §3 定义的六类标准化输入 |
| 字段表 | 核心文件 fields / 产物"输出字段"块，三要素：名称·类型·功能描述 |
| 当轮字段 | `turn: true` 字段，当次消费即弃 |
| 守门三查 | 结构合法 + 字段冻结 + 含义冻结 |
| Delta 写 | 缺席=不变、null=清空、输出=覆盖 的增量输出模式（试验） |
| 基准 v1 | 现行 prompt 在版本体系中的登记身份 |
| 基线（baseline） | ACTIVE 行中 `variant` 为空（NULL）的唯一一行，即「线上生效版本」，必须与 core.yaml 保持一致 |
| 实验臂（variant） | ACTIVE 行中 `variant` 非空的 A/B 实验版本，带 `trafficWeight`，与基线并存、不写回文件、不参与 coreHash 对账 |
| 分流桶（bucket） | `sha1(agentId + "\n" + selectionKey)` 前 8 hex % 100；按权重区间命中实验臂，否则落基线 |

## 附录 A：受约束 skill 清单与退役登记

以 `prompts/core/` 实际文件与 `prompts/skills.yaml` 注册面为准；本清单只说明分类。

**主线 core**

- conversational：goal-conversation、teaching-turn、simulation-goal-dialogue、simulation-learn-turn
- generator：path-planning、path-task-design、simulation-persona-designer、simulation-scenario-designer
- extractor：simulation-actor-audit、simulation-referee
- distiller：profile-lesson-enrich、teaching-wrapup、profile-learning-predict（预测校准闭环：`learning_metrics` 预测 vs 实际，`prediction_records` 表）
- copywriter：profile-adaptive-copy、teaching-peer-reinforcement
- 规划与资料：path-reviewer、path-kc-mapping（handler-only 的 path-material-* 见下）
- 仿真内部：simulation-epistemic-grounding、simulation-memory-curate（虚拟学习者记忆策展）

**辅助（aux，`v4-aux-skills`）**

- generator：teaching-opening、teaching-exit-ticket、teaching-retention-probe
- extractor：profile-state-review
- distiller：profile-concept-consolidate、profile-concept-load、teaching-replan-attribution

**handler-only（确定性组件 / 外挂能力 / 混合形态，不进字段路由）**

- 画像聚合（`registrationPoint: agents`，`noPromptFile: true`）：profile-learner-model（聚合学习者画像、状态与知识记忆，拉取式 API）
- 外部工具与决策能力（`noPromptFile: true`）：mcp-tool、web-search、web-fetch、decision-gate
- 课堂旁路与板书（`noPromptFile: false`，含独立 LLM 提示词）：teaching-classroom-judge（`prompts/core/teaching-classroom-judge.yaml`）、teaching-observer（`prompts/core/teaching-observer.yaml`，回合后异步旁路观测）、teaching-board-design（`registrationPoint: none`，`promptArtifact: prompts/skill.teaching-board-design.md`，无 core yaml 源）
- 资料能力（handler-only 混合形态，含 core prompt 资产 `prompts/core/path-material-collect.yaml` / `path-material-brief.yaml`）：path-material-collect、path-material-brief

**平台直调（`registrationPoint: platform-direct`，service 直调、不进业务编排链）**

- 平台直调与异步审查（`noPromptFile: false`，含独立 core YAML 资产）：`semantic-freeze-judge`（发布流水线守门，`thinkingMode: disabled`）、`final-alignment-reviewer`（课末终局一致性审查）、`emergent-kc-extract`（新涌现知识点抽取）、`emergent-kc-feed-gate`（涌现知识点回流门控）。

**code-only（无 LLM prompt 的确定性组件）**

acceptance-evidence-evaluator、goal-understanding-composer、teaching-strategy-selector：均已整体注销并清理独立目录与 Definition 导出，仅在 `backend/src/skills/retired-skills.ts` 的 `RESIDUE_ONLY_SKILLS` 保留历史 DB 残留清理名单；确定性纯函数已迁入消费方（`goal-conversation/understanding.ts`、`teaching-turn/teaching-strategy.ts`），仓库不存在 `acceptance-evidence-*` 模块。

**退役机制**

退役名单的单源是 `backend/src/skills/retired-skills.ts`：`PURGED_SKILLS`（启动即清理存量数据）、`ALL_RETIRED_SKILLS`（在其上追加仅做残留清理的项）、`RESIDUE_ONLY_SKILLS`（仅残留清理、不参与启动 purge）。`retired:check` 门禁（`backend/src/scripts/check-retired-skill-lists.ts`，已挂入 `prompts:check:all`）守卫「`PURGED ⊆ ALL`、名单 ∩ 注册集 = ∅、无 core/manifest 残留」三项不变量。`skill-author` / `skill-compiler` 于 2026-11-22 整体退役，登记在 `RESIDUE_ONLY_SKILLS`（`backend/src/skills/retired-skills.ts`）。

参照样例：`prompts/core/goal-conversation.yaml`。

---

## 相关文档

- [SKILL_DEVELOPMENT_GUIDE.md](../guides/SKILL_DEVELOPMENT_GUIDE.md)：新建/改造 Skill 的流程与规格：选型 → scaffold → 接线 → 加字段 → 门禁 → 发布 → 测试
- [AGENT_SKILL_MANUAL.md](./AGENT_SKILL_MANUAL.md)：每个顶层 Agent 与 Skill 为什么存在：功能缘由、设计意图、边界
- [设计文档索引](../README.md)：全量文档导航与格式约定
